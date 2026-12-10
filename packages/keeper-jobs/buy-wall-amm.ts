// The buy wall AMM's five keeper jobs (docs/spec/keeper-runner.md, "The jobs";
// docs/spec/pool4-for-solana.md, "Keeper jobs"), built from its generated client:
//
// - `place_wall`, after each transaction on a market and in every sweep, once `idle_sol` or the
//   wall's `converted` reaches `WALL_THRESHOLD`; refused with `SwapThisSlot` in a slot a swap
//   already ran in, which means "try again in a later slot" (POOL4-50). Its keeper tip is paid
//   into the caller's own wrapped-SOL account, created in the same transaction if missing.
// - `settle`, in the hourly pass, once anything is retired; the runner sends it at most once
//   every SETTLE_INTERVAL on each market. Nobody signs it but the fee payer (POOL4-38).
// - `pay_rewards`, in the daily pass, once any rewards are owed, into the rewards recipient's
//   associated token account, created at the caller's expense if missing. The only live
//   transfer hook a seeded market's token can have is the containment hook's (the seed refuses
//   any other, POOL4-48); for a token with a live hook the job passes the hook's accounts,
//   resolved from its validation account, after the action's own (HOOK-60). A contained
//   token's home market never owes a wallet rewards while contained, since `bind` takes only a
//   market whose reward share is 0 or goes to its stake pool (HOOK-71), so this is what any
//   other caller of the job would need, not a case the runner meets.
// - `stream_rewards`, in the daily pass, in place of `pay_rewards` for a market whose rewards
//   recipient is its stake pool (POOL4-62): it moves the rewards owed into the stake vault, where
//   they stream to stakers. The runner reads the rewards recipient's account beside the market
//   state (`watches`), and the market streams when that account is a stake pool of the market's
//   token; the program refuses `pay_rewards` for it with `RewardsAreStaked` and `stream_rewards`
//   for any other with `RewardsNotStaked`, each taken for nothing to do. It is not due while the
//   token is contained, whose hook refuses the move into the stake vault until the unlock
//   (`DestinationOwnerCanChange`, HOOK-60): the runner reads the token's mint beside the market
//   state too, and the token is contained while its transfer hook program is the containment
//   hook; the unlock clears it for good, and the rewards owed meanwhile stream from then on.
// - `sweep_fees { slot }`, in the daily pass, one transaction per slot owed anything: slot 0 to
//   the fee recipient, slot 1 to DESIGNER_RECIPIENT and slot 2 to SUITE_TREASURY, each into the
//   wallet's wrapped-SOL account, created at the caller's expense if missing. Slot 1 waits
//   while DESIGNER_RECIPIENT is unset, which the program refuses with `RecipientUnset`, taken
//   for nothing to do.
//
// A payout into an account that does not exist yet creates it at the caller's expense, so the
// runner skips one whose ledger is worth less than that account's rent while it is missing
// (docs/spec/pool4-for-solana.md, "For the keeper runner"; SUITE-54); rewards are valued at
// the market's price.
//
// Every job waits for the seed: before it, the program refuses each with `MarketNotOpen`.

import { fetchEncodedAccount, type Address, type EncodedAccount, type GetAccountInfoApi, type ReadonlyUint8Array, type Rpc } from '@solana/kit';
import { findAssociatedTokenPda, getCreateAssociatedTokenIdempotentInstruction, TOKEN_PROGRAM_ADDRESS } from '@solana-program/token';
import { decodeMint, extension, getMintDecoder, getTokenSize, resolveExtraAccountMetasForExecute } from '@solana-program/token-2022';
import {
    BUY_WALL_AMM_ERROR__NOTHING_OWED,
    BUY_WALL_AMM_ERROR__NOTHING_TO_SETTLE,
    BUY_WALL_AMM_ERROR__RECIPIENT_UNSET,
    BUY_WALL_AMM_ERROR__REWARDS_ARE_STAKED,
    BUY_WALL_AMM_ERROR__REWARDS_NOT_STAKED,
    BUY_WALL_AMM_ERROR__SWAP_THIS_SLOT,
    BUY_WALL_AMM_ERROR__WALL_BELOW_THRESHOLD,
    BUY_WALL_AMM_PROGRAM_ADDRESS,
    DESIGNER_RECIPIENT,
    findStakeVaultPda,
    findVaultAuthorityPda,
    getMarketStateDecoder,
    getStakePoolDecoder,
    getStakePoolSize,
    getStreamRewardsInstruction,
    getMarketStateSize,
    getPayRewardsInstruction,
    getPlaceWallInstruction,
    getSettleInstruction,
    getSweepFeesInstruction,
    MARKET_STATE_DISCRIMINATOR,
    PAY_REWARDS_DISCRIMINATOR,
    PLACE_WALL_DISCRIMINATOR,
    STAKE_POOL_DISCRIMINATOR,
    STREAM_REWARDS_DISCRIMINATOR,
    SETTLE_DISCRIMINATOR,
    SUITE_TREASURY,
    SWEEP_FEES_DISCRIMINATOR,
    WALL_THRESHOLD,
} from 'buy-wall-amm-scripts/client/index.ts';
import { CONTAINMENT_HOOK_PROGRAM_ADDRESS } from 'containment-hook-scripts/client/index.ts';

import type { JobUnit, KeeperJob, KeeperProduct, Watched } from './index.ts';

/** The market state's `status` once seeded (`STATUS_OPEN` in the program's state.rs). */
const STATUS_OPEN = 2;
const Q = 1n << 64n;
/** The all-zero key: DESIGNER_RECIPIENT while it is unset. */
const DEFAULT_ADDRESS = '11111111111111111111111111111111' as Address;

/** What the jobs read of a buy wall market state, its integers decoded. */
export type BuyWallMarket = {
    open: boolean;
    tokenMint: Address;
    wsolMint: Address;
    tokenVault: Address;
    solVault: Address;
    feeRecipient: Address;
    rewardsRecipient: Address;
    feeBps: bigint;
    /** Q64.64. */
    sqrtPrice: bigint;
    wallLiquidity: bigint;
    /** Q64.64. */
    wallTop: bigint;
    wallSolPlaced: bigint;
    idleSol: bigint;
    retiredTokens: bigint;
    rewardsOwed: bigint;
    /**
     * Whether the rewards recipient is a stake pool of the market's token, as its account read
     * beside the market state says: the market then streams its reward share to stakers.
     */
    rewardsStaked: boolean;
    /**
     * Whether the token is contained, as its mint read beside the market state says: its
     * transfer hook program is the containment hook, which the unlock clears for good. A mint
     * the runner could not read counts as not contained.
     */
    contained: boolean;
    /** The three fee slots' ledgers: the fee recipient's, the designer's and the suite's. */
    fees: readonly [bigint, bigint, bigint];
};

/** A little-endian unsigned integer, as the zero-copy market state stores each. */
function le(bytes: ReadonlyUint8Array): bigint {
    let value = 0n;
    for (let i = bytes.length - 1; i >= 0; i--) value = (value << 8n) | BigInt(bytes[i]!);
    return value;
}

/**
 * The SOL the placed wall has spent buying tokens, `wall_sol_placed - floor(W x min(s, top) /
 * Q)`, or 0 with no wall: the program's `wall::converted`, to the lamport.
 */
export function converted(market: BuyWallMarket): bigint {
    if (market.wallLiquidity === 0n) return 0n;
    const price = market.sqrtPrice < market.wallTop ? market.sqrtPrice : market.wallTop;
    const held = (market.wallLiquidity * price) / Q;
    return market.wallSolPlaced > held ? market.wallSolPlaced - held : 0n;
}


/**
 * The rent-exempt balance of an account of `size` bytes: (128 + size) bytes at 3,480 lamports
 * a byte-year, for two years, the cluster's rent since genesis.
 */
const rentExempt = (size: bigint) => (128n + size) * 3_480n * 2n;

/**
 * The size of a wallet's associated token account for `mint`, as the program's
 * `vaults.rs::token_account_len` reckons a token account: 165 bytes under SPL Token; under
 * Token-2022 the associated token program adds ImmutableOwner, and a mint with a TransferHook
 * extension, cleared or not, gives its accounts TransferHookAccount (the only account
 * extension a mint the seed allows can require, programs/mint-rules).
 */
function associatedAccountSize(mint: EncodedAccount): bigint {
    if (mint.programAddress === TOKEN_PROGRAM_ADDRESS) return 165n;
    const { extensions } = decodeMint(mint).data;
    const hooked = extensions.__option === 'Some' && extensions.value.some((found) => found.__kind === 'TransferHook');
    return BigInt(getTokenSize([extension('ImmutableOwner', {}), ...(hooked ? [extension('TransferHookAccount', { transferring: false })] : [])]));
}

/** The token's mint account, which says its program (SPL Token or Token-2022) and extensions. */
async function mintOf(rpc: Rpc<GetAccountInfoApi>, mint: Address): Promise<EncodedAccount> {
    const account = await fetchEncodedAccount(rpc, mint, { commitment: 'confirmed' });
    if (!account.exists) throw new Error(`the token mint ${mint} does not exist`);
    return account;
}

/** The token's program, SPL Token or Token-2022, as the mint's owner says. */
const tokenProgramOf = async (rpc: Rpc<GetAccountInfoApi>, mint: Address): Promise<Address> => (await mintOf(rpc, mint)).programAddress;

/**
 * The live transfer hook program in a mint's bytes, or null: an SPL Token mint (82 bytes, no
 * extensions), a Token-2022 mint with no transfer hook, or one whose hook is cleared (no
 * program), as the containment hook's unlock leaves it.
 */
function liveHookIn(data: ReadonlyUint8Array): Address | null {
    let extensions;
    try {
        ({ extensions } = getMintDecoder().decode(data));
    } catch {
        return null;
    }
    if (extensions.__option !== 'Some') return null;
    for (const found of extensions.value) {
        if (found.__kind === 'TransferHook') return found.programId === DEFAULT_ADDRESS ? null : found.programId;
    }
    return null;
}

/**
 * Why a payout of `worth` lamports into `account` should wait, or null: it waits only while the
 * account is missing, so the payout would create it, and `worth` is less than its rent.
 */
async function worthTheRent(rpc: Rpc<GetAccountInfoApi>, account: Address, size: bigint, worth: bigint): Promise<string | null> {
    if ((await fetchEncodedAccount(rpc, account, { commitment: 'confirmed' })).exists) return null;
    const rent = rentExempt(size);
    return worth < rent ? `it would create ${account}, whose rent of ${rent} lamports is more than the ${worth} lamports it would pay` : null;
}

const PLACE_WALL = 'place_wall';
const SETTLE = 'settle';
const PAY_REWARDS = 'pay_rewards';
const SWEEP_FEES = 'sweep_fees';
const STREAM_REWARDS = 'stream_rewards';

const placeWall: KeeperJob<BuyWallMarket> = {
    name: PLACE_WALL,
    discriminator: PLACE_WALL_DISCRIMINATOR,
    pass: 'sweep',

    due(market) {
        if (!market.open) return [];
        const work = converted(market) > market.idleSol ? converted(market) : market.idleSol;
        return work >= WALL_THRESHOLD ? [{ job: PLACE_WALL, key: PLACE_WALL, owed: work }] : [];
    },

    async build({ marketState, state, payer }) {
        // The caller's own wrapped-SOL account takes the tip; the market's SOL vault is plain SPL Token.
        const [tipAccount] = await findAssociatedTokenPda({ owner: payer.address, mint: state.wsolMint, tokenProgram: TOKEN_PROGRAM_ADDRESS });
        const [vaultAuthority] = await findVaultAuthorityPda({ marketState });
        return [
            getCreateAssociatedTokenIdempotentInstruction({ payer, ata: tipAccount, owner: payer.address, mint: state.wsolMint }),
            getPlaceWallInstruction({ caller: payer, marketState, solVault: state.solVault, tipAccount, wsolMint: state.wsolMint, vaultAuthority }),
        ];
    },

    refusals: { nothingToDo: [BUY_WALL_AMM_ERROR__WALL_BELOW_THRESHOLD], laterSlot: [BUY_WALL_AMM_ERROR__SWAP_THIS_SLOT] },
};

const settle: KeeperJob<BuyWallMarket> = {
    name: SETTLE,
    discriminator: SETTLE_DISCRIMINATOR,
    pass: 'hourly',

    due(market) {
        return market.open && market.retiredTokens > 0n ? [{ job: SETTLE, key: SETTLE, owed: market.retiredTokens }] : [];
    },

    async build({ rpc, marketState, state }) {
        const [vaultAuthority] = await findVaultAuthorityPda({ marketState });
        const tokenProgram = await tokenProgramOf(rpc, state.tokenMint);
        return [getSettleInstruction({ marketState, tokenVault: state.tokenVault, tokenMint: state.tokenMint, vaultAuthority, tokenProgram })];
    },

    refusals: { nothingToDo: [BUY_WALL_AMM_ERROR__NOTHING_TO_SETTLE], laterSlot: [] },
};

const payRewards: KeeperJob<BuyWallMarket> = {
    name: PAY_REWARDS,
    discriminator: PAY_REWARDS_DISCRIMINATOR,
    pass: 'daily',

    due(market) {
        return market.open && market.rewardsOwed > 0n && !market.rewardsStaked ? [{ job: PAY_REWARDS, key: PAY_REWARDS, owed: market.rewardsOwed }] : [];
    },

    async build({ rpc, marketState, state, payer }) {
        const mint = await mintOf(rpc, state.tokenMint);
        const tokenProgram = mint.programAddress;
        const [recipientTokenAccount] = await findAssociatedTokenPda({ owner: state.rewardsRecipient, mint: state.tokenMint, tokenProgram });
        const [vaultAuthority] = await findVaultAuthorityPda({ marketState });
        const payRewards = getPayRewardsInstruction({
            payer,
            marketState,
            tokenVault: state.tokenVault,
            tokenMint: state.tokenMint,
            rewardsRecipient: state.rewardsRecipient,
            recipientTokenAccount,
            vaultAuthority,
            tokenProgram,
        });
        // A live hook's accounts go after the action's own, which the program forwards to the
        // token program's transfer (HOOK-60, "Hook accounts callers must pass").
        const hook = liveHookIn(mint.data);
        if (hook === null) return [payRewards];
        const tail = await resolveExtraAccountMetasForExecute({
            rpc,
            transferHookProgramAddress: hook,
            source: state.tokenVault,
            mint: state.tokenMint,
            destination: recipientTokenAccount,
            owner: vaultAuthority,
            amount: state.rewardsOwed,
        });
        return [{ ...payRewards, accounts: [...payRewards.accounts, ...tail] }];
    },

    async skipReason({ rpc, state }) {
        const mint = await mintOf(rpc, state.tokenMint);
        const [account] = await findAssociatedTokenPda({ owner: state.rewardsRecipient, mint: state.tokenMint, tokenProgram: mint.programAddress });
        // A token unit is worth (s / Q)^2 lamports at the market's price.
        return worthTheRent(rpc, account, associatedAccountSize(mint), (state.rewardsOwed * state.sqrtPrice * state.sqrtPrice) / (Q * Q));
    },

    // RewardsAreStaked: the recipient became the stake pool after the read; stream_rewards moves it.
    refusals: { nothingToDo: [BUY_WALL_AMM_ERROR__NOTHING_OWED, BUY_WALL_AMM_ERROR__REWARDS_ARE_STAKED], laterSlot: [] },
};

const streamRewards: KeeperJob<BuyWallMarket> = {
    name: STREAM_REWARDS,
    discriminator: STREAM_REWARDS_DISCRIMINATOR,
    pass: 'daily',

    due(market) {
        return market.open && market.rewardsOwed > 0n && market.rewardsStaked && !market.contained ? [{ job: STREAM_REWARDS, key: STREAM_REWARDS, owed: market.rewardsOwed }] : [];
    },

    async build({ rpc, marketState, state }) {
        const tokenProgram = await tokenProgramOf(rpc, state.tokenMint);
        const [vaultAuthority] = await findVaultAuthorityPda({ marketState });
        const [stakeVault] = await findStakeVaultPda({ marketState });
        // The program checks that the rewards recipient is this market's own stake pool.
        return [
            getStreamRewardsInstruction({
                marketState,
                stakePool: state.rewardsRecipient,
                tokenVault: state.tokenVault,
                stakeVault,
                tokenMint: state.tokenMint,
                vaultAuthority,
                tokenProgram,
            }),
        ];
    },

    refusals: { nothingToDo: [BUY_WALL_AMM_ERROR__NOTHING_OWED, BUY_WALL_AMM_ERROR__REWARDS_NOT_STAKED], laterSlot: [] },
};

/** The program-wide wallets the fee slots pay, as the deployed build fixes them. */
export type BuyWallConstants = { designerRecipient: Address };

/** `sweep_fees`, for a build whose DESIGNER_RECIPIENT is `designerRecipient`. */
function sweepFees({ designerRecipient }: BuyWallConstants): KeeperJob<BuyWallMarket> {
    /** The wallet a fee slot pays, or null while it has none (slot 1 before DESIGNER_RECIPIENT is set). */
    const slotWallet = (market: BuyWallMarket, slot: number): Address | null =>
        slot === 0 ? market.feeRecipient : slot === 1 ? (designerRecipient === DEFAULT_ADDRESS ? null : designerRecipient) : SUITE_TREASURY;

    return {
        name: SWEEP_FEES,
        discriminator: SWEEP_FEES_DISCRIMINATOR,
        pass: 'daily',

        due(market) {
            if (!market.open) return [];
            const units: JobUnit[] = [];
            market.fees.forEach((owed, slot) => {
                if (owed > 0n && slotWallet(market, slot) !== null) units.push({ job: SWEEP_FEES, key: `${SWEEP_FEES}:${slot}`, slot, owed });
            });
            return units;
        },

        async build({ marketState, state, unit, payer }) {
            const slot = unit.slot!;
            const recipient = slotWallet(state, slot);
            if (recipient === null) throw new Error(`fee slot ${slot} has no wallet to pay while DESIGNER_RECIPIENT is unset`);
            const [recipientTokenAccount] = await findAssociatedTokenPda({ owner: recipient, mint: state.wsolMint, tokenProgram: TOKEN_PROGRAM_ADDRESS });
            const [vaultAuthority] = await findVaultAuthorityPda({ marketState });
            return [
                getSweepFeesInstruction({ payer, marketState, solVault: state.solVault, wsolMint: state.wsolMint, recipient, recipientTokenAccount, vaultAuthority, slot }),
            ];
        },

        async skipReason({ rpc, state, unit }) {
            const recipient = slotWallet(state, unit.slot!);
            if (recipient === null) return null;
            const [account] = await findAssociatedTokenPda({ owner: recipient, mint: state.wsolMint, tokenProgram: TOKEN_PROGRAM_ADDRESS });
            // Wrapped SOL is an SPL Token mint, so its accounts are plain ones.
            return worthTheRent(rpc, account, 165n, state.fees[unit.slot!]!);
        },

        // RecipientUnset: slot 1 of a build whose DESIGNER_RECIPIENT is unset, when this client
        // was generated from a later build that sets it; the slot waits, as on that build.
        refusals: { nothingToDo: [BUY_WALL_AMM_ERROR__NOTHING_OWED, BUY_WALL_AMM_ERROR__RECIPIENT_UNSET], laterSlot: [] },
    };
}

/** Whether `data`, an account's bytes, is a stake pool of `token` (its discriminator, size and mint). */
function isStakePoolOf(data: Uint8Array | null | undefined, token: Address): boolean {
    if (!data || data.length !== getStakePoolSize() || !STAKE_POOL_DISCRIMINATOR.every((byte, i) => data[i] === byte)) return false;
    return getStakePoolDecoder().decode(data).tokenMint === token;
}

/** Whether `data`, the token's mint as read beside the market state, is a contained token's: its transfer hook program is the containment hook. */
const isContained = (data: Uint8Array | null | undefined): boolean => !!data && liveHookIn(data) === CONTAINMENT_HOOK_PROGRAM_ADDRESS;

/**
 * The accounts the due rules read beside the market state: the rewards recipient, whose
 * account says whether the market streams to stakers (none for a market with no recipient),
 * and the token's mint, whose transfer hook says whether the token is contained.
 */
function watches(data: Uint8Array): readonly Address[] {
    const { rewardsRecipient, tokenMint } = getMarketStateDecoder().decode(data);
    return rewardsRecipient === DEFAULT_ADDRESS ? [tokenMint] : [rewardsRecipient, tokenMint];
}

function decode(data: Uint8Array, watched?: Watched): BuyWallMarket {
    const state = getMarketStateDecoder().decode(data);
    return {
        open: state.status === STATUS_OPEN,
        tokenMint: state.tokenMint,
        wsolMint: state.wsolMint,
        tokenVault: state.tokenVault,
        solVault: state.solVault,
        feeRecipient: state.feeRecipient,
        rewardsRecipient: state.rewardsRecipient,
        feeBps: le(state.feeBps),
        sqrtPrice: le(state.sqrtPrice),
        wallLiquidity: le(state.wallLiquidity),
        wallTop: le(state.wallTop),
        wallSolPlaced: le(state.wallSolPlaced),
        idleSol: le(state.idleSol),
        retiredTokens: le(state.retiredTokens),
        rewardsOwed: le(state.rewardsOwed),
        rewardsStaked: isStakePoolOf(watched?.get(state.rewardsRecipient), state.tokenMint),
        contained: isContained(watched?.get(state.tokenMint)),
        fees: [le(state.feesRecipient), le(state.feesDesigner), le(state.feesSuite)],
    };
}

/** The buy wall AMM's entry for a build with the given wallets: tests pass a set DESIGNER_RECIPIENT. */
export function buyWallAmmWith(constants: BuyWallConstants): KeeperProduct<BuyWallMarket> {
    return {
        name: 'buy-wall-amm',
        programAddress: BUY_WALL_AMM_PROGRAM_ADDRESS,
        isMarket(data) {
            return data.length === getMarketStateSize() && MARKET_STATE_DISCRIMINATOR.every((byte, i) => data[i] === byte);
        },
        watches,
        decode,
        jobs: [placeWall, settle, payRewards, streamRewards, sweepFees(constants)],
    };
}

/** The buy wall AMM's entry, with the wallets the generated client reads from the program's IDL. */
export const buyWallAmm = buyWallAmmWith({ designerRecipient: DESIGNER_RECIPIENT });
