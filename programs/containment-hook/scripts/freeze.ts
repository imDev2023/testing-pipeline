// The freeze gate's decisions (docs/spec/containment-hook.md, "Upgrade policy"; HOOK-51 as changed
// by #316, hardening findings H016 to H018 of #74, Round 2 findings R2T-07 to R2T-09 and R2-B),
// kept free of any RPC so they are tested on their own (freeze.test.ts): whether a contained mint's
// transfer hook fields agree with its config, whether a config says what `bind` wrote (its home
// market on the tax AMM or the buy wall AMM, vault, fee account, quote mint, terms, bumps and
// validation account; HOOK-57 for a buy wall home), what the BPF upgradeable loader's accounts say
// about a program's upgrade authority, bytes and deploy slot, whether the hook, the tax AMM and the
// buy wall AMM are frozen together, the loader's `SetAuthority` instruction that freezes a
// program, and which recorded contained mints must still have their configs.

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { AccountRole, address, getAddressDecoder, getAddressEncoder, getProgramDerivedAddress, isAddress, type Address, type Instruction } from '@solana/kit';
import { findAssociatedTokenPda, TOKEN_2022_PROGRAM_ADDRESS } from '@solana-program/token-2022';

import { findConfigPda, findExtraAccountMetasPda, findUnlockPda, MAX_UNLOCK_DEADLINE_SECS, type Config } from './client/index.ts';

/** The address Token-2022 stores for an unset transfer hook program or authority. */
export const UNSET = '11111111111111111111111111111111';
export const BPF_UPGRADEABLE_LOADER = 'BPFLoaderUpgradeab1e11111111111111111111111' as Address;

/** A mint's transfer hook extension, or undefined when the mint carries none. */
export type MintHook = { programId: string; authority: string } | undefined;

export type MintVerdict = { ok: true; state: 'contained' | 'unlocked' } | { ok: false; reason: string };

/**
 * Judges one contained mint against its hook config. While the config's `unlocked_at` is none,
 * the mint's transfer hook program must be the hook and its authority the mint's unlock PDA
 * ["unlock", mint] under the hook, so only the hook's own `unlock` can ever change them; once
 * `unlocked_at` is set, both must be unset, as `unlock` leaves them. Anything else means the
 * fields were changed some other way, such as by an upgraded hook signing as the unlock PDA,
 * which a later freeze would not undo.
 */
export function judgeMint({ hook, unlockPda, mintHook, unlockedAt }: { hook: string; unlockPda: string; mintHook: MintHook; unlockedAt: bigint | null }): MintVerdict {
    if (mintHook === undefined) return { ok: false, reason: 'the mint carries no transfer hook extension' };
    const { programId, authority } = mintHook;
    if (unlockedAt === null) {
        const problems: string[] = [];
        if (programId !== hook) problems.push(`its transfer hook program is ${programId === UNSET ? 'unset' : programId}, not the hook ${hook}`);
        if (authority !== unlockPda) problems.push(`its transfer hook authority is ${authority === UNSET ? 'unset' : authority}, not its unlock PDA ${unlockPda}`);
        return problems.length > 0 ? { ok: false, reason: `contained (unlocked_at none), but ${problems.join(' and ')}` } : { ok: true, state: 'contained' };
    }
    const problems: string[] = [];
    if (programId !== UNSET) problems.push(`its transfer hook program is still ${programId}`);
    if (authority !== UNSET) problems.push(`its transfer hook authority is still ${authority}`);
    return problems.length > 0 ? { ok: false, reason: `unlocked at ${unlockedAt}, but ${problems.join(' and ')}` } : { ok: true, state: 'unlocked' };
}

/** The loader's `UpgradeableLoaderState` tags, a little-endian u32 at the start of each account. */
const PROGRAM_TAG = 2;
const PROGRAM_DATA_TAG = 3;
/** `SetAuthority`, the loader instruction's tag. */
const SET_AUTHORITY = 4;

/** The program data account a program account of the upgradeable loader points at. */
export function programDataAddressOf(programAccount: Uint8Array): Address {
    if (programAccount.length < 36 || new DataView(programAccount.buffer, programAccount.byteOffset).getUint32(0, true) !== PROGRAM_TAG) {
        throw new Error('not an upgradeable loader Program account');
    }
    return getAddressDecoder().decode(programAccount.subarray(4, 36));
}

/** The upgrade authority a program data account records, or null when the program is frozen. */
export function upgradeAuthorityOf(programData: Uint8Array): Address | null {
    // Tag (4), the slot it was last deployed in (8), then an Option<Pubkey>: a tag byte and 32 bytes.
    if (programData.length < 13 || new DataView(programData.buffer, programData.byteOffset).getUint32(0, true) !== PROGRAM_DATA_TAG) {
        throw new Error('not an upgradeable loader ProgramData account');
    }
    const tag = programData[12];
    if (tag === 0) return null;
    if (tag !== 1 || programData.length < 45) throw new Error(`ProgramData's upgrade authority option has tag ${tag}`);
    return getAddressDecoder().decode(programData.subarray(13, 45));
}

/**
 * The loader's `SetAuthority` with no new authority: it removes the program's upgrade
 * authority for good, signed by the current one (what `solana program set-upgrade-authority
 * --final` sends).
 */
export function freezeInstruction(programData: Address, currentAuthority: Address): Instruction {
    const data = new Uint8Array(4);
    new DataView(data.buffer).setUint32(0, SET_AUTHORITY, true);
    return {
        programAddress: BPF_UPGRADEABLE_LOADER,
        accounts: [
            { address: programData, role: AccountRole.WRITABLE },
            { address: currentAuthority, role: AccountRole.READONLY_SIGNER },
        ],
        data,
    };
}


// ---------------------------------------------------------------------------------------------
// R2T-07: what each config says, against the chain
// ---------------------------------------------------------------------------------------------

/** The config version the gate reads (programs/containment-hook/src/state.rs, CONFIG_VERSION). */
export const CONFIG_VERSION = 1;
// The longest a binding may wait for its deadline comes from the generated client, which the
// hook publishes in its IDL, so the value lives once, in the program's config module.
export { MAX_UNLOCK_DEADLINE_SECS };
/** Pipeline's router. */
export const ROUTER_PROGRAM = 'PiPEf4fFBpYXCtgfiWgVWzZNXnq2wZ7bnXidJCTwf34' as Address;

/**
 * The validation account's whole data, as `bind` writes it for every mint
 * (programs/containment-hook/src/state.rs, VALIDATION_DATA): one type-length-value entry for the
 * transfer hook interface's `Execute` holding one extra account, the config, a read-only PDA of the
 * hook from the seeds ["config", <Execute's account 1, the mint>]. freeze.test.ts checks it
 * against a devnet validation account.
 */
export const VALIDATION_DATA = (() => {
    const data = new Uint8Array(51);
    data.set([105, 37, 101, 197, 75, 251, 102, 26], 0); // Execute's discriminator
    data.set([39, 0, 0, 0], 8); // the value's length: the count and one 35-byte extra account
    data.set([1, 0, 0, 0], 12); // one extra account
    data[16] = 1; // a PDA of the hook program
    data.set([1, 6, ...new TextEncoder().encode('config')], 17); // the literal seed "config"
    data.set([3, 1], 25); // then account 1's key, the mint; not a signer, not writable
    return data;
})();

/** The router `Market` account's discriminator and offsets (programs/containment-hook/src/router.rs). */
const MARKET_DISCRIMINATOR = [219, 190, 213, 55, 0, 227, 198, 154];
const MAX_MARKET_MINTS = 4;
const MARKET = { strategy: 8, marketState: 40, mintCount: 72, mints: 73, vaults: 73 + 32 * MAX_MARKET_MINTS, len: 73 + 64 * MAX_MARKET_MINTS + 1 + 32 + 8 + 2 };

/** Wrapped SOL, a buy wall market's quote mint. */
export const WRAPPED_SOL = 'So11111111111111111111111111111111111111112' as Address;

/**
 * A buy wall market state (docs/spec/pool4-for-solana.md, "Byte offsets", layout version 1, frozen
 * since its first deployment): its size, its discriminator and the offsets of the fields the gate
 * checks, written here apart from the program, as the spec freezes them.
 */
export const BUY_WALL_STATE = {
    size: 1024,
    discriminator: new TextEncoder().encode('BWMARKET'),
    layoutVersion: 8,
    tokenMint: 45,
    wsolMint: 77,
    tokenVault: 109,
};
/**
 * The buy wall market state layout versions the hook reads: src/buy_wall_market.rs's
 * KNOWN_VERSIONS, which freeze.test.ts holds this list to (C047 of #374).
 */
export const BUY_WALL_LAYOUT_VERSIONS = [1];

/** The fields of a router `Market` the gate checks a config against. */
export type RouterMarket = { strategy: Address; marketState: Address; mints: Address[]; vaults: Address[] };

/** Reads a router `Market` account's data, or null unless it carries the discriminator and is long enough. */
export function readRouterMarket(data: Uint8Array): RouterMarket | null {
    if (data.length < MARKET.len || !MARKET_DISCRIMINATOR.every((byte, i) => data[i] === byte)) return null;
    const count = data[MARKET.mintCount]!;
    if (count > MAX_MARKET_MINTS) return null;
    const key = (at: number) => getAddressDecoder().decode(data.subarray(at, at + 32));
    const range = (start: number) => Array.from({ length: count }, (_, i) => key(start + 32 * i));
    return { strategy: key(MARKET.strategy), marketState: key(MARKET.marketState), mints: range(MARKET.mints), vaults: range(MARKET.vaults) };
}

/** A config's fields as the gate judges them. */
export type ConfigFields = {
    version: number;
    mint: string;
    market: string;
    marketState: string;
    vault: string;
    feeAccount: string;
    quoteMint: string;
    unlockGoal: bigint;
    unlockDeadline: bigint;
    boundAt: bigint;
    configBump: number;
    extraAccountMetasBump: number;
    unlockBump: number;
    unlockedAt: bigint | null;
};

export function configFields(config: Config): ConfigFields {
    const { discriminator: _, unlockedAt, ...fields } = config;
    return { ...fields, unlockedAt: unlockedAt.__option === 'Some' ? unlockedAt.value : null };
}

/** What the chain says about one config's mint and home market, as `bind` checked it. */
export type ConfigChain = {
    /** The tax AMM the gate freezes (--tax-amm). */
    taxAmm: string;
    /** The buy wall AMM the gate freezes (--buy-wall-amm). */
    buyWallAmm: string;
    /** The owner of the account at the config's market, or null when it does not exist. */
    marketOwner: string | null;
    /** That account read as a router Market, or null when it is not one. */
    market: RouterMarket | null;
    /** The router's PDA ["market", strategy, market state] of the Market read, or null. */
    marketPda: string | null;
    /** The owner of the account at the config's market state, or null when it does not exist. */
    marketStateOwner: string | null;
    /** That account's data, or null when it does not exist. */
    marketStateData: Uint8Array | null;
    /** The market's fee account for the mint, derived as the router derives it, or null. */
    feeAccount: string | null;
    /** The canonical bumps of the config, validation account and unlock PDAs of the mint. */
    bumps: { config: number; extraAccountMetas: number; unlock: number };
    /** The validation account's data, or null when it does not exist. */
    validationData: Uint8Array | null;
};

/**
 * Everything derived for a config's chain facts (PDAs and the fee account), from the accounts the
 * gate read: the market's owner and data, the market state's owner and data and the validation
 * account's data.
 */
export async function chainFacts({
    hook,
    taxAmm,
    buyWallAmm,
    mint,
    market,
    marketState,
    validationData,
}: {
    hook: Address;
    taxAmm: Address;
    buyWallAmm: Address;
    mint: Address;
    market: { owner: string; data: Uint8Array } | null;
    marketState: { owner: string; data: Uint8Array } | null;
    validationData: Uint8Array | null;
}): Promise<ConfigChain> {
    const read = market && market.owner === ROUTER_PROGRAM ? readRouterMarket(market.data) : null;
    let marketPda: string | null = null;
    let feeAccount: string | null = null;
    if (read) {
        const encode = getAddressEncoder();
        [marketPda] = await getProgramDerivedAddress({ programAddress: ROUTER_PROGRAM, seeds: ['market', encode.encode(read.strategy), encode.encode(read.marketState)] });
        const [feeAuthority] = await getProgramDerivedAddress({ programAddress: ROUTER_PROGRAM, seeds: ['fees', encode.encode(marketPda as Address)] });
        [feeAccount] = await findAssociatedTokenPda({ owner: feeAuthority, mint, tokenProgram: TOKEN_2022_PROGRAM_ADDRESS });
    }
    const [, config] = await findConfigPda({ mint }, { programAddress: hook });
    const [, extraAccountMetas] = await findExtraAccountMetasPda({ mint }, { programAddress: hook });
    const [, unlock] = await findUnlockPda({ mint }, { programAddress: hook });
    return {
        taxAmm,
        buyWallAmm,
        marketOwner: market?.owner ?? null,
        market: read,
        marketPda,
        marketStateOwner: marketState?.owner ?? null,
        marketStateData: marketState?.data ?? null,
        feeAccount,
        bumps: { config, extraAccountMetas, unlock },
        validationData,
    };
}

/**
 * Judges one config against the chain, checking what `bind` checks and wrote
 * (programs/containment-hook/src/instructions/bind.rs): version 1; its market a router Market at
 * its PDA, on the tax AMM or the buy wall AMM, trading its mint against one quote mint; its market
 * state the one the Market records, owned by the strategy the Market runs on; on a buy wall home
 * (HOOK-57), the market state whole (1,024 bytes, `BWMARKET`, a layout version the hook reads) and
 * holding the contained mint, wrapped SOL and the config's vault, and the Market trading the mint
 * first against wrapped SOL; its vault the Market's vault for the mint; its fee account
 * the market's, derived as the router derives it; its quote mint the Market's other mint; a goal
 * above zero; a deadline after the binding and at most MAX_UNLOCK_DEADLINE_SECS after it; its three
 * bumps canonical; an unlock time, when set, not before the binding; and its validation account's
 * data the hook's VALIDATION_DATA. Returns every problem, none when the config holds. A hook
 * upgraded before the freeze could rewrite any of these (R2T-07), such as repointing the fee
 * account to an attacker's account, which Execute would then let the token leave through.
 */
export function judgeConfig(config: ConfigFields, chain: ConfigChain): string[] {
    const problems: string[] = [];
    if (config.version !== CONFIG_VERSION) problems.push(`config version ${config.version}, while the gate reads version ${CONFIG_VERSION}`);
    const { market } = chain;
    if (chain.marketOwner === null) problems.push(`its market ${config.market} does not exist`);
    else if (chain.marketOwner !== ROUTER_PROGRAM) problems.push(`its market ${config.market} is not owned by the router (owner ${chain.marketOwner})`);
    else if (market === null) problems.push(`its market ${config.market} is not a router Market`);
    if (market) {
        if (chain.marketPda !== config.market) problems.push(`its market ${config.market} is not at its PDA ${chain.marketPda}`);
        if (market.strategy !== chain.taxAmm && market.strategy !== chain.buyWallAmm) {
            problems.push(`its market runs on ${market.strategy}, not the tax AMM ${chain.taxAmm} or the buy wall AMM ${chain.buyWallAmm}`);
        }
        if (market.strategy === chain.buyWallAmm && (market.mints.length !== 2 || market.mints[0] !== config.mint || market.mints[1] !== WRAPPED_SOL)) {
            problems.push(`its buy wall market trades ${market.mints.join(', ')}, not the mint ${config.mint} against wrapped SOL`);
        }
        const index = market.mints.indexOf(config.mint as Address);
        if (market.mints.length !== 2 || index < 0) {
            problems.push(`its market does not trade the mint against one quote mint (it trades ${market.mints.join(', ')})`);
        } else {
            if (config.vault !== market.vaults[index]) problems.push(`its vault ${config.vault} is not the vault the Market records, ${market.vaults[index]}`);
            if (config.quoteMint !== market.mints[1 - index]) problems.push(`its quote mint ${config.quoteMint} is not the Market's other mint, ${market.mints[1 - index]}`);
        }
        if (config.marketState !== market.marketState) problems.push(`its market state ${config.marketState} is not the one the Market records, ${market.marketState}`);
        if (config.feeAccount !== chain.feeAccount) problems.push(`its fee account ${config.feeAccount} is not the market's fee account for the mint, ${chain.feeAccount}`);
    }
    // The market state's owner is the strategy its Market runs on; without a Market read, a tax
    // home is assumed, as every config was before buy wall homes (#316).
    const buyWallHome = market?.strategy === chain.buyWallAmm;
    const [strategy, strategyName] = buyWallHome ? [chain.buyWallAmm, 'buy wall AMM'] : [chain.taxAmm, 'tax AMM'];
    if (chain.marketStateOwner === null) problems.push(`its market state ${config.marketState} does not exist`);
    else if (chain.marketStateOwner !== strategy) problems.push(`its market state is owned by ${chain.marketStateOwner}, not the ${strategyName} ${strategy}`);
    else if (buyWallHome) problems.push(...judgeBuyWallState(config, chain.marketStateData));
    if (config.unlockGoal === 0n) problems.push('its unlock goal is 0');
    if (config.unlockDeadline <= config.boundAt) problems.push(`its deadline ${config.unlockDeadline} is not after the binding at ${config.boundAt}`);
    else if (config.unlockDeadline - config.boundAt > MAX_UNLOCK_DEADLINE_SECS) problems.push(`its deadline ${config.unlockDeadline} is more than MAX_UNLOCK_DEADLINE_SECS (${MAX_UNLOCK_DEADLINE_SECS} s) after the binding at ${config.boundAt}`);
    if (config.unlockedAt !== null && config.unlockedAt < config.boundAt) problems.push(`it was unlocked at ${config.unlockedAt}, before the binding at ${config.boundAt}`);
    const bumps: [string, number, number][] = [
        ['config bump', config.configBump, chain.bumps.config],
        ['validation account bump', config.extraAccountMetasBump, chain.bumps.extraAccountMetas],
        ['unlock bump', config.unlockBump, chain.bumps.unlock],
    ];
    for (const [name, recorded, canonical] of bumps) if (recorded !== canonical) problems.push(`its ${name} ${recorded} is not the canonical ${canonical}`);
    if (chain.validationData === null) problems.push('it has no validation account');
    else if (chain.validationData.length !== VALIDATION_DATA.length || !VALIDATION_DATA.every((byte, i) => chain.validationData![i] === byte)) {
        problems.push("its validation account's data is not the hook's VALIDATION_DATA");
    }
    return problems;
}

/**
 * A buy wall home's market state as `bind` checked it (HOOK-57, HOOK-59): exactly 1,024 bytes,
 * starting with `BWMARKET`, at a layout version the hook reads, and holding the contained mint,
 * wrapped SOL and the config's vault, so the counter the unlock reads is that market's.
 */
export function judgeBuyWallState(config: ConfigFields, data: Uint8Array | null): string[] {
    if (data === null) return [`its market state ${config.marketState} has no data`];
    if (data.length !== BUY_WALL_STATE.size) return [`its market state is ${data.length} bytes, not a buy wall market state's ${BUY_WALL_STATE.size}`];
    if (!BUY_WALL_STATE.discriminator.every((byte, i) => data[i] === byte)) return ['its market state does not start with BWMARKET'];
    const problems: string[] = [];
    const version = data[BUY_WALL_STATE.layoutVersion]!;
    if (!BUY_WALL_LAYOUT_VERSIONS.includes(version)) problems.push(`its market state is at layout version ${version}, while the hook reads version ${BUY_WALL_LAYOUT_VERSIONS.join(', ')}`);
    const key = (at: number) => getAddressDecoder().decode(data.subarray(at, at + 32));
    if (key(BUY_WALL_STATE.tokenMint) !== config.mint) problems.push(`its market state's token mint is ${key(BUY_WALL_STATE.tokenMint)}, not the contained mint ${config.mint}`);
    if (key(BUY_WALL_STATE.wsolMint) !== WRAPPED_SOL) problems.push(`its market state's quote mint is ${key(BUY_WALL_STATE.wsolMint)}, not wrapped SOL`);
    if (key(BUY_WALL_STATE.tokenVault) !== config.vault) problems.push(`its market state's token vault is ${key(BUY_WALL_STATE.tokenVault)}, not the config's vault ${config.vault}`);
    return problems;
}

// ---------------------------------------------------------------------------------------------
// R2T-08 and R2T-09: which bytes are frozen, and the three programs together
// ---------------------------------------------------------------------------------------------

/** A ProgramData account's header: the tag (4), the deploy slot (8) and the authority option (1 + 32). */
const PROGRAM_DATA_HEADER = 45;

function programDataBody(programData: Uint8Array): Uint8Array {
    if (programData.length < PROGRAM_DATA_HEADER || new DataView(programData.buffer, programData.byteOffset).getUint32(0, true) !== PROGRAM_DATA_TAG) {
        throw new Error('not an upgradeable loader ProgramData account');
    }
    return programData.subarray(PROGRAM_DATA_HEADER);
}

/**
 * A program's executable hash from its ProgramData account, as `solana-verify get-program-hash`
 * gives it and `scripts/deploy-devnet.sh` records it in deployments/<cluster>.json: the SHA-256 of
 * the bytes after the 45-byte header, without the trailing zeros the account pads them with.
 */
export function executableHash(programData: Uint8Array): string {
    const body = programDataBody(programData);
    let end = body.length;
    while (end > 0 && body[end - 1] === 0) end--;
    return createHash('sha256').update(body.subarray(0, end)).digest('hex');
}

/** The slot a ProgramData account says its program was last deployed in. */
export function deploySlotOf(programData: Uint8Array): bigint {
    programDataBody(programData);
    return new DataView(programData.buffer, programData.byteOffset).getBigUint64(4, true);
}

/** Items as an English list: "a", "a and b", "a, b and c". */
export function listed(items: string[]): string {
    return items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

export type ProgramsVerdict = { ok: true; frozen: boolean } | { ok: false; reason: string };

/**
 * Judges the programs' upgrade authorities together (the hook, the tax AMM and the buy wall AMM):
 * all upgradeable or all frozen. Any mix is the state HOOK-51 exists to prevent (an upgradeable
 * strategy can forge the counter a frozen hook's unlock reads, the tax AMM's tax collected or the
 * buy wall AMM's fees collected, and an upgradeable hook can repoint a mint despite frozen
 * strategies).
 */
export function judgePrograms(programs: { name: string; authority: string | null }[]): ProgramsVerdict {
    const frozen = programs.filter(({ authority }) => authority === null);
    if (frozen.length === 0) return { ok: true, frozen: false };
    if (frozen.length === programs.length) return { ok: true, frozen: true };
    const upgradeable = programs.filter(({ authority }) => authority !== null);
    return {
        ok: false,
        reason: `${listed(frozen.map(({ name }) => `the ${name}`))} ${frozen.length === 1 ? 'is' : 'are'} frozen but ${listed(upgradeable.map(({ name, authority }) => `the ${name} is still upgradeable by ${authority}`))}`,
    };
}

// ---------------------------------------------------------------------------------------------
// C023 of #374: the three builds frozen are the three tested together, each naming the others
// ---------------------------------------------------------------------------------------------

/** The three programs the gate freezes, by role. */
export type Three<T> = { hook: T; taxAmm: T; buyWallAmm: T };

const NAMES: Three<string> = { hook: 'containment hook', taxAmm: 'tax AMM', buyWallAmm: 'buy wall AMM' };

/** The ELF a ProgramData account holds: the bytes after its 45-byte header. */
export function programElf(programData: Uint8Array): Uint8Array {
    return programDataBody(programData);
}

/** `lddw`'s opcode: the SBF instruction that loads a 64-bit immediate over two 8-byte slots. */
const LDDW = 0x18;

/** Whether `elf` holds `pattern` anywhere. */
function holds(elf: Uint8Array, pattern: Uint8Array): boolean {
    return Buffer.from(elf.buffer, elf.byteOffset, elf.length).indexOf(Buffer.from(pattern.buffer, pattern.byteOffset, pattern.length)) >= 0;
}

/**
 * Whether a program's ELF names `id`: its 32 bytes in a row, as a constant in read-only data
 * or an instruction's account list, or loaded eight bytes at a time by four `lddw`
 * instructions, as the SBF compiler emits an id the program compares inline (the hook's
 * strategy ids). An `lddw` is `18 <registers> 00 00 <low 4 bytes> 00 00 00 00 <high 4 bytes>`;
 * each eight bytes of the id must be loaded by one somewhere in the ELF.
 */
export function elfNamesId(elf: Uint8Array, id: Address): boolean {
    const key = new Uint8Array(getAddressEncoder().encode(id));
    if (holds(elf, key)) return true;
    const haystack = Buffer.from(elf.buffer, elf.byteOffset, elf.length);
    return [0, 1, 2, 3].every((i) => {
        // From the low half on: the low half, the second slot's zero opcode, registers and
        // offset, then the high half; the opcode and the zero offset sit before it.
        const loaded = new Uint8Array([...key.subarray(8 * i, 8 * i + 4), 0, 0, 0, 0, ...key.subarray(8 * i + 4, 8 * i + 8)]);
        for (let at = haystack.indexOf(loaded); at >= 0; at = haystack.indexOf(loaded, at + 1)) {
            if (at >= 4 && elf[at - 4] === LDDW && elf[at - 2] === 0 && elf[at - 1] === 0) return true;
        }
        return false;
    });
}

/**
 * The refusals of builds that do not name each other (C023 of #374): the hook must name the
 * tax AMM and the buy wall AMM it is frozen beside, the ids it binds home markets and reads
 * counters by, and each strategy the hook, the id its seed's transfer hook rule allows. A
 * build of another cluster's ids, or of an address re-keyed since, would be frozen unable to
 * serve the others for good.
 */
export function judgeCompiledIds(ids: Three<Address>, elfs: Three<Uint8Array>): string[] {
    const wants: [keyof Three<unknown>, keyof Three<unknown>][] = [
        ['hook', 'taxAmm'],
        ['hook', 'buyWallAmm'],
        ['taxAmm', 'hook'],
        ['buyWallAmm', 'hook'],
    ];
    return wants
        .filter(([build, named]) => !elfNamesId(elfs[build], ids[named]))
        .map(([build, named]) => `the ${NAMES[build]} build does not name the ${NAMES[named]} ${ids[named]}, so the two would be frozen unable to serve each other`);
}

/**
 * The refusals of three builds not shown to be tested together (C023 of #374, R2-02 of its
 * round 2): the hook gate's report must have passed, be of this hook, have been made on this
 * cluster (its `genesis_hash` the cluster's `genesis`), have read a config of every contained
 * mint the freeze gate's census reads now (`censusMints`: every config the hook owns and every
 * recorded contained mint), and have run the hook, the tax AMM and the buy wall AMM builds being
 * frozen (its `candidate`, `tax_amm` and `buy_wall_amm`); and a buy wall gate record of the buy
 * wall AMM build being frozen that names the containment hook its contained market ran with
 * (`contained_hook_sha256`) must exist, the newest such record naming this hook. Excused steps
 * of the report are allowed: the hook gate excuses a step of a cluster's config only when the
 * deployed hook fails it identically, and its own fresh markets carry the coverage.
 * `buyWallGateRecords` is null when the cluster has no buy wall gate records.
 */
export function judgeTestedTogether({
    ids,
    hashes,
    genesis,
    censusMints,
    hookGateReport,
    buyWallGateRecords,
}: {
    ids: Three<Address>;
    hashes: Three<string>;
    genesis: string;
    censusMints: Iterable<string>;
    hookGateReport: { source: string; report: unknown } | null;
    buyWallGateRecords: { source: string; records: unknown } | null;
}): string[] {
    const refusals: string[] = [];
    if (hookGateReport === null) {
        refusals.push('no hook gate report was given or recorded for this cluster, so nothing shows the three builds were tested together');
    } else {
        const { source, report } = hookGateReport;
        if (report === null || typeof report !== 'object' || Array.isArray(report)) {
            refusals.push(`${source} is not a hook gate report`);
        } else {
            const r = report as Record<string, unknown>;
            if (r.passed !== true) refusals.push(`the hook gate report ${source} did not pass`);
            // An override that weakens what the report shows (code review of #374): with
            // HOOK_GATE_ALLOW_STALE_BUY_WALL the fresh buy wall market ran on the tree's build,
            // not the cluster's the report names, and with HOOK_GATE_ALLOW_FEWER the census
            // missed recorded configs, so neither shows the three builds ran together on this
            // cluster's contained tokens.
            const overrides = (r.overrides ?? {}) as Record<string, unknown>;
            for (const [field, name] of [
                ['allow_stale_buy_wall', 'HOOK_GATE_ALLOW_STALE_BUY_WALL'],
                ['allow_fewer', 'HOOK_GATE_ALLOW_FEWER'],
            ] as const) {
                const why = overrides[field];
                if (why !== undefined && why !== null && why !== false) {
                    refusals.push(`the hook gate report ${source} was made with ${name} (${String(why)}), so it does not show the three builds ran together on this cluster's contained tokens; run the hook gate again without it`);
                }
            }
            if (r.program !== ids.hook) refusals.push(`the hook gate report ${source} is of ${String(r.program)}, not the containment hook ${ids.hook}`);
            if (typeof r.genesis_hash !== 'string') refusals.push(`the hook gate report ${source} names no genesis hash, so nothing shows it was made on this cluster; run the hook gate again`);
            else if (r.genesis_hash !== genesis) refusals.push(`the hook gate report ${source} was made on the cluster of genesis hash ${r.genesis_hash}, not this one's, ${genesis}; run the hook gate on this cluster`);
            if (!Array.isArray(r.configs)) {
                refusals.push(`the hook gate report ${source} lists no configs, so nothing shows it read this cluster's contained mints; run the hook gate again`);
            } else {
                const read = new Set(mintsOfGateReport(r));
                const unread = [...new Set(censusMints)].filter((mint) => !read.has(mint));
                if (unread.length > 0) {
                    refusals.push(
                        `the hook gate report ${source} read no config${unread.length === 1 ? '' : 's'} of the contained mint${unread.length === 1 ? '' : 's'} ${listed(unread)}, which the census reads now, so the hook gate never ran ${unread.length === 1 ? 'its' : 'their'} unlock path with these builds; run the hook gate again`,
                    );
                }
            }
            const ran: [string, keyof Three<unknown>][] = [
                ['candidate', 'hook'],
                ['tax_amm', 'taxAmm'],
                ['buy_wall_amm', 'buyWallAmm'],
            ];
            for (const [field, role] of ran) {
                const value = r[field];
                if (typeof value !== 'string') refusals.push(`the hook gate report ${source} names no ${NAMES[role]} build (no ${field}), so it did not run the three together; run the hook gate again`);
                else if (value !== hashes[role]) refusals.push(`the hook gate report ${source} ran the ${NAMES[role]} build ${value}, not ${hashes[role]}, the build to be frozen; run the hook gate again on the three builds`);
            }
        }
    }
    if (buyWallGateRecords === null) {
        refusals.push('there are no buy wall gate records for this cluster, so nothing shows the buy wall AMM was tested with this hook; run the buy wall gate');
    } else {
        const { source, records } = buyWallGateRecords;
        if (!Array.isArray(records)) {
            refusals.push(`${source} is not a list of buy wall gate records`);
        } else {
            const naming = records
                .map((record) => record as Record<string, unknown>)
                .filter((record) => record.program === ids.buyWallAmm && record.candidate_sha256 === hashes.buyWallAmm && typeof record.contained_hook_sha256 === 'string')
                .sort((a, b) => Number(a.recorded_at) - Number(b.recorded_at));
            const newest = naming.at(-1);
            if (!newest) {
                refusals.push(
                    `no buy wall gate record of the buy wall AMM build ${hashes.buyWallAmm} in ${source} names the containment hook its contained market ran with, so nothing shows the buy wall AMM was tested with this hook; run the buy wall gate`,
                );
            } else if (newest.contained_hook_sha256 !== hashes.hook) {
                refusals.push(
                    `the newest buy wall gate record of build ${hashes.buyWallAmm} in ${source} ran its contained market with the containment hook ${String(newest.contained_hook_sha256)}, not ${hashes.hook}, the build to be frozen; run the buy wall gate again`,
                );
            }
        }
    }
    return refusals;
}

// ---------------------------------------------------------------------------------------------
// R2-B: every contained mint ever recorded still has its config
// ---------------------------------------------------------------------------------------------

/** Each recorded mint and the records that name it, in the order given. */
export function recordedMints(sources: { source: string; mints: string[] }[]): Map<string, string[]> {
    const recorded = new Map<string, string[]>();
    for (const { source, mints } of sources) {
        for (const mint of mints) {
            const named = recorded.get(mint) ?? [];
            if (!named.includes(source)) named.push(source);
            recorded.set(mint, named);
        }
    }
    return recorded;
}

/** A recorded mint without a config in the census: the mint, when it is an address, and why. */
export type MissingRecorded = { mint: Address | null; message: string };

/**
 * A refusal for each recorded mint without a config in the census: an upgraded hook could repoint
 * a mint's hook fields and close its config, which a census of live configs alone would not see.
 * A record naming something that is not an address is refused too, with no mint to look up.
 */
export function missingRecorded(recorded: Map<string, string[]>, configMints: Set<string>): MissingRecorded[] {
    return [...recorded]
        .filter(([mint]) => !configMints.has(mint))
        .map(([mint, sources]) => {
            const message = `mint ${mint}, recorded in ${sources.join(' and ')}, has no config in the census`;
            try {
                return { mint: address(mint), message };
            } catch {
                return { mint: null, message };
            }
        });
}

/**
 * [`missingRecorded`]'s refusals, each saying whether the mint's config PDA under `hook` exists
 * (`configExists`, the cluster's answer), so a census that missed a live config reads apart from
 * a config that was closed.
 */
export async function missingRecordedRefusals(
    recorded: Map<string, string[]>,
    configMints: Set<string>,
    hook: Address,
    configExists: (configPda: Address) => Promise<boolean>,
): Promise<string[]> {
    const refusals: string[] = [];
    for (const { mint, message } of missingRecorded(recorded, configMints)) {
        if (mint === null) {
            refusals.push(`${message} (and is not an address, so it has no config PDA)`);
            continue;
        }
        const [configPda] = await findConfigPda({ mint }, { programAddress: hook });
        refusals.push(`${message} (its config PDA ${configPda} ${(await configExists(configPda)) ? 'exists, so the census missed it' : 'does not exist'})`);
    }
    return refusals;
}

/**
 * The validation accounts of the census that no config's mint derives (`configValidations`, one
 * per config read, whether the gate accepted the config or refused it), sorted: the orphans. A
 * config refused early keeps its validation account out of this list, so it is not reported
 * twice.
 */
export function orphanValidations(validations: Set<string>, configValidations: string[]): string[] {
    const claimed = new Set(configValidations);
    return [...validations].filter((validation) => !claimed.has(validation)).sort();
}

/**
 * `key`, or the signer among `known` with its address: kit refuses two signer objects with one
 * address in a transaction, so a `--payer` naming an `--authority` reuses the authority's.
 */
export function reuseByAddress<T extends { address: string }>(key: T, known: readonly T[]): T {
    return known.find((candidate) => candidate.address === key.address) ?? key;
}

/** The contained mints `launch.ts` recorded in deployments/<cluster>-demo-containment-hook.json. */
export function mintsOfDemoRecord(record: { record?: unknown }): string[] {
    const rows = Array.isArray(record.record) ? record.record : [];
    return rows.filter((row): row is [string, string] => Array.isArray(row) && row[0] === 'mint' && typeof row[1] === 'string').map((row) => row[1]);
}

/** The mints of the configs a release gate report (deployments/release-gate/containment-hook/*.json) read. */
export function mintsOfGateReport(report: { configs?: unknown }): string[] {
    const configs = Array.isArray(report.configs) ? report.configs : [];
    return configs.map((config) => (config as { mint?: unknown }).mint).filter((mint): mint is string => typeof mint === 'string');
}

/**
 * The mints of the hook configs in a release gate snapshot folder's account files (the solana CLI's
 * account JSON; the committed fixture tests/fixtures/release-gate/devnet/): accounts the hook owns
 * of a config's 237 bytes, the mint at offset 9. Files that are not account records are skipped.
 */
export function mintsOfSnapshot(records: unknown[], hook: string): string[] {
    const mints: string[] = [];
    for (const record of records) {
        const account = (record as { account?: { owner?: unknown; data?: unknown } }).account;
        if (!account || account.owner !== hook || !Array.isArray(account.data) || typeof account.data[0] !== 'string') continue;
        const data = new Uint8Array(Buffer.from(account.data[0], 'base64'));
        if (data.length === 237) mints.push(getAddressDecoder().decode(data.subarray(9, 41)));
    }
    return mints.sort();
}

/** Every string anywhere in a JSON value, its object keys left out. */
function stringsOf(value: unknown, into = new Set<string>()): Set<string> {
    if (typeof value === 'string') into.add(value);
    else if (Array.isArray(value)) for (const item of value) stringsOf(item, into);
    else if (value !== null && typeof value === 'object') for (const item of Object.values(value)) stringsOf(item, into);
    return into;
}

/**
 * The contained mints a record names, whatever its shape (C044 of #374): every address it
 * names together with that address's config PDA ["config", mint] under `hook`, which only a
 * contained mint has, and, in a record that names the hook itself, each `["mint", <mint>]` row
 * the launch and contained-token scripts write. Sorted.
 */
export async function containedMintsOfRecord(record: unknown, hook: Address): Promise<string[]> {
    const strings = stringsOf(record);
    const mints = new Set<string>();
    if (strings.has(hook)) for (const mint of mintsOfDemoRecord(record as { record?: unknown })) mints.add(mint);
    for (const candidate of strings) {
        if (!isAddress(candidate) || mints.has(candidate)) continue;
        const [config] = await findConfigPda({ mint: candidate }, { programAddress: hook });
        if (strings.has(config)) mints.add(candidate);
    }
    return [...mints].sort();
}

/** Every JSON file under `dir` (relative to `root`) whose name starts with `devnet`, sorted. */
function devnetRecords(root: string, dir: string): string[] {
    if (!existsSync(join(root, dir))) return [];
    return readdirSync(join(root, dir), { withFileTypes: true })
        .flatMap((entry) => {
            const path = `${dir}/${entry.name}`;
            if (entry.isDirectory()) return devnetRecords(root, path);
            return entry.name.startsWith('devnet') && entry.name.endsWith('.json') ? [path] : [];
        })
        .sort();
}

/**
 * The records of contained mints on devnet (R2-B, C044 of #374), read from the repository at
 * `root`: every devnet record in deployments/ (the launch records, Aviary's runs, a buy wall
 * home's record whatever it is called, and the hook gate's census reports), each read for the
 * contained mints it names (containedMintsOfRecord, and a census report's configs), and the
 * release gate's committed fixture.
 */
export async function recordedSourcesOnDevnet(root: string, hook: string): Promise<{ source: string; mints: string[] }[]> {
    const json = (path: string) => JSON.parse(readFileSync(join(root, path), 'utf8'));
    const sources = [];
    for (const path of devnetRecords(root, 'deployments')) {
        const record = json(path);
        // A census report also names the gate's own fresh mints with their configs (its fresh
        // markets and binds), which live only in the gate's VM, so only its configs' mints are
        // recorded mints (code review of #374).
        const mints = path.startsWith('deployments/release-gate/containment-hook/')
            ? new Set(mintsOfGateReport(record))
            : new Set(await containedMintsOfRecord(record, address(hook)));
        if (mints.size > 0) sources.push({ source: path, mints: [...mints].sort() });
    }
    // The committed fixture: the configs its manifest lists when it has one, else every account file.
    const fixture = 'programs/containment-hook/tests/fixtures/release-gate/devnet';
    const manifest = join(root, fixture, 'manifest.json');
    const files = existsSync(manifest)
        ? (json(`${fixture}/manifest.json`).configs as string[]).map((config) => `${config}.json`)
        : readdirSync(join(root, fixture)).filter((name) => name.endsWith('.json'));
    sources.push({ source: `${fixture}/`, mints: mintsOfSnapshot(files.map((name) => json(`${fixture}/${name}`)), hook) });
    return sources;
}
