// The buy wall AMM's four keeper jobs: each due rule at its boundaries, and the transaction
// each builds (docs/spec/keeper-runner.md, "The jobs"; docs/spec/pool4-for-solana.md,
// "Keeper jobs").

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { AccountRole, address, generateKeyPairSigner, getBase64Decoder, none, some, type Address, type GetAccountInfoApi, type Rpc } from '@solana/kit';
import { findAssociatedTokenPda, getMintEncoder as getSplMintEncoder, TOKEN_PROGRAM_ADDRESS } from '@solana-program/token';
import { extension, getExtraAccountMetasEncoder, getMintEncoder as getToken2022MintEncoder, TOKEN_2022_PROGRAM_ADDRESS } from '@solana-program/token-2022';
import { CONTAINMENT_HOOK_PROGRAM_ADDRESS, findConfigPda, findExtraAccountMetasPda, findUnlockPda } from 'containment-hook-scripts/client/index.ts';
import {
    getMarketStateDecoder,
    getMarketStateEncoder,
    getMarketStateSize,
    BUY_WALL_AMM_ERROR__NOTHING_OWED,
    BUY_WALL_AMM_ERROR__RECIPIENT_UNSET,
    BUY_WALL_AMM_ERROR__REWARDS_ARE_STAKED,
    BUY_WALL_AMM_ERROR__REWARDS_NOT_STAKED,
    findStakePoolPda,
    findStakeVaultPda,
    getStakePoolDecoder,
    getStakePoolEncoder,
    getStakePoolSize,
    STAKE_POOL_DISCRIMINATOR,
    BUY_WALL_AMM_PROGRAM_ADDRESS,
    DESIGNER_RECIPIENT,
    findVaultAuthorityPda,
    MARKET_STATE_DISCRIMINATOR,
    SUITE_TREASURY,
    WALL_THRESHOLD,
    type MarketState,
} from 'buy-wall-amm-scripts/client/index.ts';

import { buyWallAmm, buyWallAmmWith } from './buy-wall-amm.ts';

const Q = 1n << 64n;
const TOKEN = address('4gqiCkoxxD72nbXGc7XtxQx4UjBHD3KiJyXpMvEZ6u8c');
const WRAPPED_SOL = address('So11111111111111111111111111111111111111112');
const MARKET_STATE = address('GJaWKKtnFXs8CiVDz3WqFwK6hdAZ2VLwh4vpBbEAb9EU');
const TOKEN_VAULT = address('ACrn3UD4DLgyCKbNMiqx6Vcs2d49RSbHdbLJ82uw61s8');
const SOL_VAULT = address('C5bB3UT6vFGWCqaguWnnhCR9cqn75XYM2PfQqRGR7X3w');
const FEE_RECIPIENT = address('FJ1PJovxT4Njfn3fkufxcKeCF8XtsPRAFLKadZZYXgDB');
const REWARDS_RECIPIENT = address('J4sA9oSJKgJukRid3ZzuYppHtUT8gu1psW57J9xonW9t');
/** The rent of a plain token account (165 bytes), and of a Token-2022 associated token account (170, with ImmutableOwner). */
const TOKEN_ACCOUNT_RENT = 2_039_280n;
const TOKEN_2022_ACCOUNT_RENT = 2_074_080n;
/** A Token-2022 associated token account of a mint with a transfer hook, cleared or not, carries TransferHookAccount too (175 bytes). */
const HOOKED_ACCOUNT_RENT = 2_108_880n;

/** A little-endian unsigned integer of `bytes` bytes. */
function le(value: bigint, bytes: number): Uint8Array {
    const out = new Uint8Array(bytes);
    for (let i = 0; i < bytes; i++) out[i] = Number((value >> BigInt(8 * i)) & 0xffn);
    return out;
}

type Fields = {
    status?: number;
    idleSol?: bigint;
    sqrtPrice?: bigint;
    wallLiquidity?: bigint;
    wallTop?: bigint;
    wallSolPlaced?: bigint;
    retiredTokens?: bigint;
    rewardsOwed?: bigint;
    feesRecipient?: bigint;
    feesDesigner?: bigint;
    feesSuite?: bigint;
    rewardsRecipient?: Address;
};

/** An open buy wall market's account bytes, at price 1, with only the given ledgers set. */
function marketBytes(fields: Fields = {}): Uint8Array {
    const empty = new Uint8Array(getMarketStateSize());
    empty.set(MARKET_STATE_DISCRIMINATOR);
    const base: MarketState = getMarketStateDecoder().decode(empty);
    const state: MarketState = {
        ...base,
        layoutVersion: 1,
        status: fields.status ?? 2,
        tokenMint: TOKEN,
        wsolMint: WRAPPED_SOL,
        tokenVault: TOKEN_VAULT,
        solVault: SOL_VAULT,
        feeRecipient: FEE_RECIPIENT,
        rewardsRecipient: fields.rewardsRecipient ?? REWARDS_RECIPIENT,
        feeBps: le(100n, 2),
        sqrtPrice: le(fields.sqrtPrice ?? Q, 16),
        wallLiquidity: le(fields.wallLiquidity ?? 0n, 16),
        wallTop: le(fields.wallTop ?? 0n, 16),
        wallSolPlaced: le(fields.wallSolPlaced ?? 0n, 8),
        idleSol: le(fields.idleSol ?? 0n, 8),
        retiredTokens: le(fields.retiredTokens ?? 0n, 8),
        rewardsOwed: le(fields.rewardsOwed ?? 0n, 8),
        feesRecipient: le(fields.feesRecipient ?? 0n, 8),
        feesDesigner: le(fields.feesDesigner ?? 0n, 8),
        feesSuite: le(fields.feesSuite ?? 0n, 8),
    };
    return new Uint8Array(getMarketStateEncoder().encode(state));
}

const job = (name: string) => buyWallAmm.jobs.find((j) => j.name === name) ?? assert.fail(`no ${name} job`);
const due = (name: string, fields: Fields) => job(name).due(buyWallAmm.decode(marketBytes(fields)));
const dueKeys = (name: string, fields: Fields) => due(name, fields).map((unit) => unit.key);

/**
 * A wall placed at price 1 with `placed` lamports, at a price where it has spent `spent` of
 * them: W = placed (so it holds W x min(s, top) / Q lamports), and s lowered until it holds
 * `placed - spent`.
 */
function wallThatSpent(placed: bigint, spent: bigint): Fields {
    return { wallLiquidity: placed, wallTop: Q, wallSolPlaced: placed, sqrtPrice: ((placed - spent) * Q) / placed };
}

describe('place_wall', () => {
    test('is due once idle SOL reaches WALL_THRESHOLD, and not one lamport before', () => {
        assert.deepEqual(dueKeys('place_wall', { idleSol: WALL_THRESHOLD - 1n }), []);
        assert.deepEqual(dueKeys('place_wall', { idleSol: WALL_THRESHOLD }), ['place_wall']);
    });

    test("is due once the wall's converted SOL reaches WALL_THRESHOLD, and not one lamport before", () => {
        // A power of two, so the price lands exactly where the wall holds `placed - spent`.
        const placed = 1n << 26n;
        assert.deepEqual(dueKeys('place_wall', wallThatSpent(placed, WALL_THRESHOLD - 1n)), []);
        assert.deepEqual(dueKeys('place_wall', wallThatSpent(placed, WALL_THRESHOLD)), ['place_wall']);
    });

    test('is checked after each transaction and in every sweep', () => {
        assert.equal(job('place_wall').pass, 'sweep');
    });
});

describe('settle', () => {
    test('is due once a single token unit is retired, and not with none', () => {
        assert.deepEqual(dueKeys('settle', { retiredTokens: 0n }), []);
        assert.deepEqual(dueKeys('settle', { retiredTokens: 1n }), ['settle']);
    });

    test('runs in the hourly pass', () => {
        assert.equal(job('settle').pass, 'hourly');
    });
});

describe('pay_rewards', () => {
    test('is due once a single token unit of rewards is owed, and not with none', () => {
        assert.deepEqual(dueKeys('pay_rewards', { rewardsOwed: 0n }), []);
        assert.deepEqual(dueKeys('pay_rewards', { rewardsOwed: 1n }), ['pay_rewards']);
    });

    test('runs in the daily pass', () => {
        assert.equal(job('pay_rewards').pass, 'daily');
    });
});

describe('sweep_fees', () => {
    const DESIGNER = address('9rYtQM57An5FRiVMkE5aZVRMtq5i1uwN3iiAEjRoywCt');
    const designerSet = buyWallAmmWith({ designerRecipient: DESIGNER });
    const sweepsWith = (product: typeof buyWallAmm, fields: Fields) =>
        product.jobs.find((j) => j.name === 'sweep_fees')!.due(product.decode(marketBytes(fields)));

    test('is due for each fee slot once a single lamport is owed in it, and not with none, one transaction per slot', () => {
        assert.deepEqual(due('sweep_fees', {}), []);
        assert.deepEqual(dueKeys('sweep_fees', { feesRecipient: 1n }), ['sweep_fees:0']);
        assert.deepEqual(dueKeys('sweep_fees', { feesSuite: 1n }), ['sweep_fees:2']);
        assert.deepEqual(
            due('sweep_fees', { feesRecipient: 5n, feesSuite: 7n }).map(({ slot, owed }) => [slot, owed]),
            [
                [0, 5n],
                [2, 7n],
            ],
        );
    });

    test('skips slot 1 while DESIGNER_RECIPIENT is unset, as the deployed program has it', () => {
        assert.equal(DESIGNER_RECIPIENT, address('11111111111111111111111111111111'));
        assert.deepEqual(dueKeys('sweep_fees', { feesDesigner: 1_000_000n }), []);
        assert.deepEqual(dueKeys('sweep_fees', { feesRecipient: 1n, feesDesigner: 1_000_000n, feesSuite: 1n }), ['sweep_fees:0', 'sweep_fees:2']);
    });

    test('pays slot 1 once DESIGNER_RECIPIENT is set, from a single lamport', () => {
        assert.deepEqual(sweepsWith(designerSet, { feesDesigner: 0n }), []);
        assert.deepEqual(sweepsWith(designerSet, { feesDesigner: 1n }).map((unit) => unit.key), ['sweep_fees:1']);
        assert.deepEqual(
            sweepsWith(designerSet, { feesRecipient: 1n, feesDesigner: 1n, feesSuite: 1n }).map((unit) => unit.slot),
            [0, 1, 2],
        );
    });

    test('runs in the daily pass', () => {
        assert.equal(job('sweep_fees').pass, 'daily');
    });

    test("takes the program's RecipientUnset for nothing to do, so a client ahead of the deployed build waits rather than fails", () => {
        assert.ok(job('sweep_fees').refusals.nothingToDo.includes(BUY_WALL_AMM_ERROR__RECIPIENT_UNSET));
        assert.ok(job('sweep_fees').refusals.nothingToDo.includes(BUY_WALL_AMM_ERROR__NOTHING_OWED));
    });
});

describe('a market waiting for its seed', () => {
    test('has no job due, whatever its ledgers say', () => {
        const everything: Fields = { status: 1, idleSol: WALL_THRESHOLD, retiredTokens: 1n, rewardsOwed: 1n, feesRecipient: 1n, feesSuite: 1n };
        for (const { name } of buyWallAmm.jobs) assert.deepEqual(due(name, everything), [], name);
    });
});

/** An RPC that serves only the accounts given, as `getAccountInfo` answers them. */
function rpcWith(accounts: Map<Address, { owner: Address; data: Uint8Array }>): Rpc<GetAccountInfoApi> {
    return {
        getAccountInfo: (account: Address) => ({
            send: async () => {
                const found = accounts.get(account);
                return {
                    context: { slot: 1n },
                    value: found && {
                        owner: found.owner,
                        data: [getBase64Decoder().decode(found.data), 'base64'],
                        executable: false,
                        lamports: 1_000_000n,
                        space: BigInt(found.data.length),
                    },
                };
            },
        }),
    } as unknown as Rpc<GetAccountInfoApi>;
}

const mintArgs = { mintAuthority: null, supply: 1_000_000n, decimals: 6, isInitialized: true, freezeAuthority: null };
/** The token as a mint of each kind: SPL Token, Token-2022, and Token-2022 with a cleared transfer hook (a contained token after unlock). */
const MINTS = {
    spl: { owner: TOKEN_PROGRAM_ADDRESS, data: new Uint8Array(getSplMintEncoder().encode(mintArgs)) },
    token2022: { owner: TOKEN_2022_PROGRAM_ADDRESS, data: new Uint8Array(getToken2022MintEncoder().encode({ ...mintArgs, extensions: none() })) },
    clearedHook: {
        owner: TOKEN_2022_PROGRAM_ADDRESS,
        data: new Uint8Array(
            getToken2022MintEncoder().encode({
                ...mintArgs,
                extensions: some([extension('TransferHook', { authority: address('11111111111111111111111111111111'), programId: address('11111111111111111111111111111111') })]),
            }),
        ),
    },
};
type MintKind = keyof typeof MINTS;

/** The token as a mint of `kind`, and whichever other accounts exist (as plain token accounts). */
const chainWith = (kind: MintKind | Address, existing: Address[] = []) => {
    const mint = kind === TOKEN_PROGRAM_ADDRESS ? MINTS.spl : kind === TOKEN_2022_PROGRAM_ADDRESS ? MINTS.token2022 : MINTS[kind as MintKind];
    return rpcWith(
        new Map([[TOKEN, mint], ...existing.map((account): [Address, { owner: Address; data: Uint8Array }] => [account, { owner: TOKEN_PROGRAM_ADDRESS, data: new Uint8Array(165) }])]),
    );
};

async function built(name: string, fields: Fields, rpc = chainWith(TOKEN_PROGRAM_ADDRESS), product = buyWallAmm) {
    const payer = await generateKeyPairSigner();
    const state = product.decode(marketBytes(fields));
    const target = product.jobs.find((j) => j.name === name)!;
    const units = target.due(state);
    const input = { rpc, marketState: MARKET_STATE, state, unit: units[0]!, payer };
    return { payer, units, input, job: target, instructions: await target.build(input) };
}

const ataOf = async (owner: Address, mint: Address, tokenProgram: Address = TOKEN_PROGRAM_ADDRESS) =>
    (await findAssociatedTokenPda({ owner, mint, tokenProgram }))[0];
const accountsOf = (instruction: { accounts?: readonly { address: Address; role: AccountRole }[] }) => (instruction.accounts ?? []).map((meta) => meta.address);

describe('what each job sends', () => {
    test("place_wall tips the caller's own wrapped-SOL account, creating it in the same transaction if missing", async () => {
        const { payer, instructions } = await built('place_wall', { idleSol: WALL_THRESHOLD });
        const tipAccount = await ataOf(payer.address, WRAPPED_SOL);
        assert.equal(instructions.length, 2);
        const [create, place] = instructions;
        // The associated token program's CreateIdempotent (1): a no-op when the account exists.
        assert.equal(create!.programAddress, address('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'));
        assert.deepEqual([...create!.data!], [1]);
        assert.deepEqual(accountsOf(create!).slice(0, 4), [payer.address, tipAccount, payer.address, WRAPPED_SOL]);
        assert.equal(place!.programAddress, BUY_WALL_AMM_PROGRAM_ADDRESS);
        const [vaultAuthority] = await findVaultAuthorityPda({ marketState: MARKET_STATE });
        assert.deepEqual(accountsOf(place!), [payer.address, MARKET_STATE, SOL_VAULT, tipAccount, WRAPPED_SOL, vaultAuthority, TOKEN_PROGRAM_ADDRESS]);
    });

    test("settle burns through the token's own program, signed by nobody but the fee payer", async () => {
        for (const tokenProgram of [TOKEN_PROGRAM_ADDRESS, TOKEN_2022_PROGRAM_ADDRESS]) {
            const { instructions } = await built('settle', { retiredTokens: 1n }, chainWith(tokenProgram));
            assert.equal(instructions.length, 1);
            const [vaultAuthority] = await findVaultAuthorityPda({ marketState: MARKET_STATE });
            assert.deepEqual(accountsOf(instructions[0]!), [MARKET_STATE, TOKEN_VAULT, TOKEN, vaultAuthority, tokenProgram]);
            assert.ok(instructions[0]!.accounts!.every((meta) => meta.role !== AccountRole.READONLY_SIGNER && meta.role !== AccountRole.WRITABLE_SIGNER));
        }
    });

    test("pay_rewards pays the rewards recipient's associated token account of the token's program", async () => {
        for (const tokenProgram of [TOKEN_PROGRAM_ADDRESS, TOKEN_2022_PROGRAM_ADDRESS]) {
            const { payer, instructions } = await built('pay_rewards', { rewardsOwed: 1n }, chainWith(tokenProgram));
            const accounts = accountsOf(instructions[0]!);
            assert.equal(accounts[0], payer.address);
            assert.equal(accounts[4], REWARDS_RECIPIENT);
            assert.equal(accounts[5], await ataOf(REWARDS_RECIPIENT, TOKEN, tokenProgram));
            assert.ok(accounts.includes(tokenProgram));
        }
    });

    test("sweep_fees pays each slot's wallet's wrapped-SOL account: the fee recipient, the designer, the suite treasury", async () => {
        const DESIGNER = address('9rYtQM57An5FRiVMkE5aZVRMtq5i1uwN3iiAEjRoywCt');
        const product = buyWallAmmWith({ designerRecipient: DESIGNER });
        const state = product.decode(marketBytes({ feesRecipient: 1n, feesDesigner: 1n, feesSuite: 1n }));
        const sweep = product.jobs.find((j) => j.name === 'sweep_fees')!;
        const payer = await generateKeyPairSigner();
        const wallets = [FEE_RECIPIENT, DESIGNER, SUITE_TREASURY];
        for (const unit of sweep.due(state)) {
            const [instruction] = await sweep.build({ rpc: chainWith(TOKEN_PROGRAM_ADDRESS), marketState: MARKET_STATE, state, unit, payer });
            const accounts = accountsOf(instruction!);
            assert.equal(accounts[4], wallets[unit.slot!]);
            assert.equal(accounts[5], await ataOf(wallets[unit.slot!]!, WRAPPED_SOL));
            // The slot is the instruction's one argument, after its 8-byte discriminator.
            assert.equal(instruction!.data![8], unit.slot);
        }
    });
});

describe('a payout into an account that does not exist yet', () => {
    // A payout creates a missing account at the caller's expense, so it waits until what it
    // pays is worth that rent (docs/spec/pool4-for-solana.md, "For the keeper runner").
    const skip = async (name: string, fields: Fields, rpc: Rpc<GetAccountInfoApi>) => {
        const { job: target, input } = await built(name, fields, rpc);
        return target.skipReason!(input);
    };

    test('sweep_fees waits while the ledger is worth less than the rent, and goes from exactly the rent', async () => {
        const missing = chainWith(TOKEN_PROGRAM_ADDRESS);
        assert.match((await skip('sweep_fees', { feesRecipient: TOKEN_ACCOUNT_RENT - 1n }, missing)) ?? '', /rent/);
        assert.equal(await skip('sweep_fees', { feesRecipient: TOKEN_ACCOUNT_RENT }, missing), null);
    });

    test('sweep_fees pays any amount into an account that exists', async () => {
        const exists = chainWith(TOKEN_PROGRAM_ADDRESS, [await ataOf(FEE_RECIPIENT, WRAPPED_SOL)]);
        assert.equal(await skip('sweep_fees', { feesRecipient: 1n }, exists), null);
    });

    test("pay_rewards values the rewards at the market's price against the rent of the token program's account", async () => {
        // At price 1 a token unit is worth a lamport; at price 4 (sqrt 2) four.
        const missing = chainWith(TOKEN_PROGRAM_ADDRESS);
        assert.match((await skip('pay_rewards', { rewardsOwed: TOKEN_ACCOUNT_RENT - 1n }, missing)) ?? '', /rent/);
        assert.equal(await skip('pay_rewards', { rewardsOwed: TOKEN_ACCOUNT_RENT }, missing), null);
        assert.match((await skip('pay_rewards', { rewardsOwed: TOKEN_ACCOUNT_RENT / 4n - 1n, sqrtPrice: 2n * Q }, missing)) ?? '', /rent/);
        assert.equal(await skip('pay_rewards', { rewardsOwed: TOKEN_ACCOUNT_RENT / 4n, sqrtPrice: 2n * Q }, missing), null);
        const missing2022 = chainWith(TOKEN_2022_PROGRAM_ADDRESS);
        assert.match((await skip('pay_rewards', { rewardsOwed: TOKEN_2022_ACCOUNT_RENT - 1n }, missing2022)) ?? '', /rent/);
        assert.equal(await skip('pay_rewards', { rewardsOwed: TOKEN_2022_ACCOUNT_RENT }, missing2022), null);
        const missingHooked = chainWith('clearedHook');
        assert.match((await skip('pay_rewards', { rewardsOwed: HOOKED_ACCOUNT_RENT - 1n }, missingHooked)) ?? '', /rent of 2108880/);
        assert.equal(await skip('pay_rewards', { rewardsOwed: HOOKED_ACCOUNT_RENT }, missingHooked), null);
    });

    test('pay_rewards pays any amount into an account that exists', async () => {
        const exists = chainWith(TOKEN_PROGRAM_ADDRESS, [await ataOf(REWARDS_RECIPIENT, TOKEN)]);
        assert.equal(await skip('pay_rewards', { rewardsOwed: 1n }, exists), null);
    });
});

/** A stake pool's bytes for `token`, as `open_staking` writes one. */
function stakePoolBytes(token: Address): Uint8Array {
    const empty = new Uint8Array(getStakePoolSize());
    empty.set(STAKE_POOL_DISCRIMINATOR);
    return new Uint8Array(getStakePoolEncoder().encode({ ...getStakePoolDecoder().decode(empty), layoutVersion: 1, tokenMint: token }));
}

describe('a market that streams its reward share to stakers (docs/spec/pool4-for-solana.md, "Staking")', () => {
    /** The market state, with its rewards recipient's account as the runner reads it beside the state. */
    async function streaming(recipientData: Uint8Array | null, fields: Fields = {}) {
        const [pool] = await findStakePoolPda({ marketState: MARKET_STATE });
        const data = marketBytes({ rewardsRecipient: pool, ...fields });
        assert.deepEqual(buyWallAmm.watches!(data), [pool, TOKEN]);
        const state = buyWallAmm.decode(data, new Map([[pool, recipientData]]));
        return { pool, state, keys: (name: string) => job(name).due(state).map((unit) => unit.key) };
    }

    test('watches the rewards recipient, and nothing for a market with none', () => {
        assert.deepEqual(buyWallAmm.watches!(marketBytes()), [REWARDS_RECIPIENT, TOKEN]);
        assert.deepEqual(buyWallAmm.watches!(marketBytes({ rewardsRecipient: address('11111111111111111111111111111111') })), [TOKEN]);
    });

    test('is due stream_rewards in place of pay_rewards once a single unit is owed, and neither with none', async () => {
        const { keys } = await streaming(stakePoolBytes(TOKEN), { rewardsOwed: 1n });
        assert.deepEqual(keys('stream_rewards'), ['stream_rewards']);
        assert.deepEqual(keys('pay_rewards'), []);
        const { keys: none } = await streaming(stakePoolBytes(TOKEN), { rewardsOwed: 0n });
        assert.deepEqual([...none('stream_rewards'), ...none('pay_rewards')], []);
        assert.equal(job('stream_rewards').pass, 'daily');
    });

    test('a recipient that is a wallet, a stake pool not yet open, or a pool of another token is paid with pay_rewards', async () => {
        const wallet = buyWallAmm.decode(marketBytes({ rewardsOwed: 1n }), new Map([[REWARDS_RECIPIENT, null]]));
        assert.deepEqual(job('pay_rewards').due(wallet).map((unit) => unit.key), ['pay_rewards']);
        assert.deepEqual(job('stream_rewards').due(wallet), []);
        for (const data of [null, stakePoolBytes(WRAPPED_SOL), new Uint8Array(165)]) {
            const { keys } = await streaming(data, { rewardsOwed: 1n });
            assert.deepEqual(keys('stream_rewards'), []);
            assert.deepEqual(keys('pay_rewards'), ['pay_rewards']);
        }
    });

    test('stream_rewards moves the share from the token vault into the stake vault, signed by nobody but the fee payer', async () => {
        const { pool, state } = await streaming(stakePoolBytes(TOKEN), { rewardsOwed: 5n });
        const target = job('stream_rewards');
        const payer = await generateKeyPairSigner();
        for (const tokenProgram of [TOKEN_PROGRAM_ADDRESS, TOKEN_2022_PROGRAM_ADDRESS]) {
            const [instruction] = await target.build({ rpc: chainWith(tokenProgram), marketState: MARKET_STATE, state, unit: target.due(state)[0]!, payer });
            const [vaultAuthority] = await findVaultAuthorityPda({ marketState: MARKET_STATE });
            const [stakeVault] = await findStakeVaultPda({ marketState: MARKET_STATE });
            assert.equal(instruction!.programAddress, BUY_WALL_AMM_PROGRAM_ADDRESS);
            assert.deepEqual(accountsOf(instruction!), [MARKET_STATE, pool, TOKEN_VAULT, stakeVault, TOKEN, vaultAuthority, tokenProgram]);
            assert.ok(instruction!.accounts!.every((meta) => meta.role !== AccountRole.READONLY_SIGNER && meta.role !== AccountRole.WRITABLE_SIGNER));
        }
    });

    test('takes the refusals that mean the other payout applies, or nothing is owed, for nothing to do', () => {
        assert.ok(job('stream_rewards').refusals.nothingToDo.includes(BUY_WALL_AMM_ERROR__NOTHING_OWED));
        assert.ok(job('stream_rewards').refusals.nothingToDo.includes(BUY_WALL_AMM_ERROR__REWARDS_NOT_STAKED));
        assert.ok(job('pay_rewards').refusals.nothingToDo.includes(BUY_WALL_AMM_ERROR__REWARDS_ARE_STAKED));
    });
});

describe("a contained token's home market (docs/spec/pool4-for-solana.md, \"For the keeper runner\"; HOOK-60)", () => {
    const UNSET = address('11111111111111111111111111111111');

    /** The token as a Token-2022 mint whose transfer hook is `programId` with `authority`. */
    function hookedMint(programId: Address, authority: Address): Uint8Array {
        return new Uint8Array(getToken2022MintEncoder().encode({ ...mintArgs, extensions: some([extension('TransferHook', { authority, programId })]) }));
    }

    /** The containment hook's validation account for the token, naming its config as the one extra account. */
    async function validationAccount() {
        const [validation] = await findExtraAccountMetasPda({ mint: TOKEN });
        const [config] = await findConfigPda({ mint: TOKEN });
        const data = new Uint8Array(getExtraAccountMetasEncoder().encode([{ config: { __kind: 'Literal', address: config }, isSigner: false, isWritable: false }]));
        return { validation, config, data };
    }

    /** The market state with a stake pool as its rewards recipient, decoded with the pool and the mint as the runner reads them. */
    async function streamingWith(mint: Uint8Array | null) {
        const [pool] = await findStakePoolPda({ marketState: MARKET_STATE });
        const data = marketBytes({ rewardsRecipient: pool, rewardsOwed: 1n });
        assert.deepEqual(buyWallAmm.watches!(data), [pool, TOKEN]);
        return buyWallAmm.decode(data, new Map([[pool, stakePoolBytes(TOKEN)], [TOKEN, mint]]));
    }

    test("watches the token's mint, whose transfer hook says whether the token is contained", () => {
        assert.deepEqual(buyWallAmm.watches!(marketBytes()), [REWARDS_RECIPIENT, TOKEN]);
        assert.deepEqual(buyWallAmm.watches!(marketBytes({ rewardsRecipient: UNSET })), [TOKEN]);
    });

    test('does not send stream_rewards while the token is contained, which the hook refuses, and sends it once the token is unlocked', async () => {
        const [unlockPda] = await findUnlockPda({ mint: TOKEN });
        const contained = await streamingWith(hookedMint(CONTAINMENT_HOOK_PROGRAM_ADDRESS, unlockPda));
        assert.equal(contained.contained, true);
        assert.deepEqual(job('stream_rewards').due(contained), []);
        // The unlock clears both of the hook's fields for good.
        const unlocked = await streamingWith(hookedMint(UNSET, UNSET));
        assert.equal(unlocked.contained, false);
        assert.deepEqual(job('stream_rewards').due(unlocked).map((unit) => unit.key), ['stream_rewards']);
        // A plain mint, or one the runner could not read, is not contained.
        for (const mint of [MINTS.token2022.data, null]) assert.deepEqual(job('stream_rewards').due(await streamingWith(mint)).map((unit) => unit.key), ['stream_rewards']);
    });

    test("pay_rewards on a token with a live transfer hook passes the hook's accounts, resolved from its validation account, after the action's own", async () => {
        const [unlockPda] = await findUnlockPda({ mint: TOKEN });
        const { validation, config, data } = await validationAccount();
        const rpc = rpcWith(
            new Map([
                [TOKEN, { owner: TOKEN_2022_PROGRAM_ADDRESS, data: hookedMint(CONTAINMENT_HOOK_PROGRAM_ADDRESS, unlockPda) }],
                [validation, { owner: CONTAINMENT_HOOK_PROGRAM_ADDRESS, data }],
            ]),
        );
        const { instructions } = await built('pay_rewards', { rewardsOwed: 1n }, rpc);
        const accounts = accountsOf(instructions[0]!);
        assert.deepEqual(accounts.slice(-3), [config, CONTAINMENT_HOOK_PROGRAM_ADDRESS, validation]);
        assert.ok(instructions[0]!.accounts!.slice(-3).every((meta) => meta.role === AccountRole.READONLY));
        // Its own accounts come first, unchanged (each call has its own payer, first).
        const { instructions: plain } = await built('pay_rewards', { rewardsOwed: 1n }, chainWith(TOKEN_2022_PROGRAM_ADDRESS));
        assert.deepEqual(accounts.slice(1, -3), accountsOf(plain[0]!).slice(1));
    });

    test('pay_rewards on a token whose hook is cleared passes no hook accounts', async () => {
        const { instructions } = await built('pay_rewards', { rewardsOwed: 1n }, chainWith('clearedHook'));
        const { instructions: plain } = await built('pay_rewards', { rewardsOwed: 1n }, chainWith(TOKEN_2022_PROGRAM_ADDRESS));
        assert.deepEqual(accountsOf(instructions[0]!).slice(1), accountsOf(plain[0]!).slice(1));
    });
});
