// The freeze gate's decisions (HOOK-51; Round 2 findings R2T-07 to R2T-09 and R2-B of #74):
// which contained mints and configs it accepts before and after the freeze, how it reads the BPF
// upgradeable loader's accounts, and which recorded mints must still have their configs.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { address, getAddressDecoder, getAddressEncoder, type Address } from '@solana/kit';

import { findConfigPda, findExtraAccountMetasPda, getConfigDecoder } from './client/index.ts';
import {
    BPF_UPGRADEABLE_LOADER,
    BUY_WALL_LAYOUT_VERSIONS,
    chainFacts,
    configFields,
    deploySlotOf,
    elfNamesId,
    executableHash,
    freezeInstruction,
    judgeCompiledIds,
    judgeConfig,
    judgeMint,
    judgePrograms,
    judgeTestedTogether,
    listed,
    MAX_UNLOCK_DEADLINE_SECS,
    mintsOfDemoRecord,
    mintsOfGateReport,
    mintsOfSnapshot,
    missingRecorded,
    missingRecordedRefusals,
    orphanValidations,
    programDataAddressOf,
    recordedMints,
    containedMintsOfRecord,
    recordedSourcesOnDevnet,
    reuseByAddress,
    UNSET,
    upgradeAuthorityOf,
    VALIDATION_DATA,
    type ConfigChain,
    type ConfigFields,
} from './freeze.ts';

const HOOK = 'aueUqJKZDZmb2vX3rJEn3ZfYQpx6DTxtfSWMccXdkjv';
const UNLOCK_PDA = 'CaDvbcDT6Aw8mXwK6ZcFPdh2UJwxJ1GGEawd2cubRL2c';
const WALLET = 'Gf8tq5uEsLqAtiWSkxJqUfSMXYKHCct9UeWunLEuWsPe';
// Any program other than the hook: SPL Token.
const OTHER_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';

const judge = (mintHook: Parameters<typeof judgeMint>[0]['mintHook'], unlockedAt: bigint | null) => judgeMint({ hook: HOOK, unlockPda: UNLOCK_PDA, mintHook, unlockedAt });
const refused = (verdict: ReturnType<typeof judgeMint>, reason: RegExp) => {
    assert.equal(verdict.ok, false);
    assert.match((verdict as { reason: string }).reason, reason);
};

test('a contained mint whose hook is the hook and authority its unlock PDA passes', () => {
    assert.deepEqual(judge({ programId: HOOK, authority: UNLOCK_PDA }, null), { ok: true, state: 'contained' });
});

test('an unlocked mint with both hook fields unset passes', () => {
    assert.deepEqual(judge({ programId: UNSET, authority: UNSET }, 1_797_000_000n), { ok: true, state: 'unlocked' });
});

test('a contained mint whose hook authority was repointed is refused', () => {
    refused(judge({ programId: HOOK, authority: WALLET }, null), new RegExp(`authority is ${WALLET}, not its unlock PDA`));
});

test('a contained mint whose hook program was repointed is refused', () => {
    refused(judge({ programId: OTHER_PROGRAM, authority: UNLOCK_PDA }, null), new RegExp(`program is ${OTHER_PROGRAM}, not the hook`));
});

test('a mint cleared while its config says contained is refused', () => {
    refused(judge({ programId: UNSET, authority: UNSET }, null), /contained \(unlocked_at none\), but its transfer hook program is unset.*and its transfer hook authority is unset/);
});

test('an unlocked mint with either hook field still set is refused', () => {
    refused(judge({ programId: HOOK, authority: UNSET }, 1n), /unlocked at 1, but its transfer hook program is still/);
    refused(judge({ programId: UNSET, authority: WALLET }, 1n), new RegExp(`authority is still ${WALLET}`));
    refused(judge({ programId: HOOK, authority: UNLOCK_PDA }, 1n), /program is still.*and its transfer hook authority is still/);
});

test('a mint with no transfer hook extension is refused', () => {
    refused(judge(undefined, null), /no transfer hook extension/);
    refused(judge(undefined, 1n), /no transfer hook extension/);
});

const bytes = (value: string) => new Uint8Array(getAddressEncoder().encode(value as Address));

function loaderAccount(tag: number, body: Uint8Array) {
    const data = new Uint8Array(4 + body.length);
    new DataView(data.buffer).setUint32(0, tag, true);
    data.set(body, 4);
    return data;
}

test('the program account names its program data account', () => {
    assert.equal(programDataAddressOf(loaderAccount(2, bytes(WALLET))), WALLET);
    assert.throws(() => programDataAddressOf(loaderAccount(3, bytes(WALLET))), /not an upgradeable loader Program account/);
});

test('the program data account gives the upgrade authority, or null once frozen', () => {
    const slot = new Uint8Array(8).fill(7);
    const upgradeable = loaderAccount(3, new Uint8Array([...slot, 1, ...bytes(WALLET), 0xaa, 0xbb]));
    assert.equal(upgradeAuthorityOf(upgradeable), WALLET);
    const frozen = loaderAccount(3, new Uint8Array([...slot, 0, ...new Uint8Array(32), 0xaa]));
    assert.equal(upgradeAuthorityOf(frozen), null);
    assert.throws(() => upgradeAuthorityOf(loaderAccount(2, bytes(WALLET))), /not an upgradeable loader ProgramData account/);
    assert.throws(() => upgradeAuthorityOf(loaderAccount(3, new Uint8Array([...slot, 2, ...bytes(WALLET)]))), /option has tag 2/);
});

test('the freeze instruction is the loader SetAuthority with no new authority', () => {
    const instruction = freezeInstruction(WALLET as Address, HOOK as Address);
    assert.equal(instruction.programAddress, BPF_UPGRADEABLE_LOADER);
    assert.deepEqual([...instruction.data!], [4, 0, 0, 0]);
    assert.deepEqual(
        instruction.accounts!.map(({ address }) => address),
        [WALLET, HOOK],
    );
});

// R2T-07: what each config says, judged against the chain (judgeConfig), on a real devnet config
// from the release gate's committed fixture and on that config with each field changed.

const here = fileURLToPath(new URL('.', import.meta.url));
const FIXTURE = join(here, '../tests/fixtures/release-gate/devnet');
// The tax AMM's id, written once in the workspace: read from the devnet deploy record.
const DEVNET_PROGRAMS = JSON.parse(readFileSync(join(here, '../../../deployments/devnet.json'), 'utf8')).programs;
const TAX_AMM = DEVNET_PROGRAMS['tax-amm'].programId as string;
// The buy wall AMM's id, from the same record.
const BUY_WALL_AMM = DEVNET_PROGRAMS['buy-wall-amm'].programId as string;

function fixtureAccount(address: string): { owner: string; data: Uint8Array } {
    const record = JSON.parse(readFileSync(join(FIXTURE, `${address}.json`), 'utf8'));
    return { owner: record.account.owner, data: new Uint8Array(Buffer.from(record.account.data[0], 'base64')) };
}

/** The fixture's first still-contained config, decoded, with the chain facts the gate reads for it. */
async function fixtureCase(): Promise<{ config: ConfigFields; chain: ConfigChain }> {
    const configs = readdirSync(FIXTURE)
        .filter((name) => name.endsWith('.json'))
        .map((name) => JSON.parse(readFileSync(join(FIXTURE, name), 'utf8')))
        .filter((record) => record.account?.owner === HOOK && record.account.space === 237)
        .map((record) => new Uint8Array(Buffer.from(record.account.data[0], 'base64')))
        .map((data) => configFields(getConfigDecoder().decode(data)))
        .filter((config) => config.unlockedAt === null);
    const config = configs[0]!;
    const market = fixtureAccount(config.market);
    const state = fixtureAccount(config.marketState);
    const validation = (await findExtraAccountMetasPda({ mint: config.mint as Address }, { programAddress: HOOK as Address }))[0];
    const chain = await chainFacts({
        hook: HOOK as Address,
        taxAmm: TAX_AMM as Address,
        buyWallAmm: BUY_WALL_AMM as Address,
        mint: config.mint as Address,
        market: { owner: market.owner, data: market.data },
        marketState: state,
        validationData: fixtureAccount(validation).data,
    });
    return { config, chain };
}

test('a real devnet config agrees with the chain', async () => {
    const { config, chain } = await fixtureCase();
    assert.deepEqual(judgeConfig(config, chain), []);
});

test('the validation data is the hook VALIDATION_DATA, as devnet holds it', async () => {
    const { chain } = await fixtureCase();
    assert.deepEqual([...chain.validationData!], [...VALIDATION_DATA]);
    assert.equal(VALIDATION_DATA.length, 51);
});

const changed = async (change: (c: ConfigFields, chain: ConfigChain) => void, problem: RegExp) => {
    const { config, chain } = await fixtureCase();
    change(config, chain);
    const problems = judgeConfig(config, chain);
    assert.ok(problems.some((p) => problem.test(p)), `expected ${problem} in ${JSON.stringify(problems)}`);
};

test('a config whose fee account is not the market fee account is refused', () => changed((c) => (c.feeAccount = WALLET), /fee account .* not the market's fee account/));
test('a config whose vault is not the market vault is refused', () => changed((c) => (c.vault = WALLET), /vault .* not the vault the Market records/));
test('a config whose market state is not the Market one is refused', () => changed((c) => (c.marketState = WALLET), /market state .* not the one the Market records/));
test('a config whose quote mint is not the market other mint is refused', () => changed((c) => (c.quoteMint = WALLET), /quote mint .* not the Market's other mint/));
test('a config whose market does not trade its mint is refused', () => changed((c) => (c.mint = WALLET), /does not trade the mint/));
test('a market not owned by the router is refused', () => changed((_, chain) => (chain.marketOwner = WALLET), /not owned by the router/));
test('a market that is not a router Market is refused', () => changed((_, chain) => (chain.market = null), /not a router Market/));
test('a market off its PDA is refused', () => changed((_, chain) => (chain.marketPda = WALLET), /not at its PDA/));
test('a market on another strategy than the tax AMM is refused (R2T-08)', () => changed((_, chain) => (chain.taxAmm = WALLET), /runs on .* not the tax AMM .* or the buy wall AMM/));
test('a market state not owned by the tax AMM is refused (R2T-08)', () => changed((_, chain) => (chain.marketStateOwner = WALLET), /market state is owned by .* not the tax AMM/));
test('a zero goal is refused', () => changed((c) => (c.unlockGoal = 0n), /unlock goal is 0/));
test('a deadline past 90 days after the binding is refused', () => changed((c) => (c.unlockDeadline = c.boundAt + MAX_UNLOCK_DEADLINE_SECS + 1n), /deadline .* more than MAX_UNLOCK_DEADLINE_SECS/));
test('a deadline at or before the binding is refused', () => changed((c) => (c.unlockDeadline = c.boundAt), /deadline .* not after the binding/));
test('a deadline exactly 90 days after the binding passes', async () => {
    const { config, chain } = await fixtureCase();
    config.unlockDeadline = config.boundAt + MAX_UNLOCK_DEADLINE_SECS;
    assert.deepEqual(judgeConfig(config, chain), []);
});
test('an unlock time before the binding is refused', () => changed((c) => (c.unlockedAt = c.boundAt - 1n), /unlocked at .* before the binding/));
test('a config of another version is refused', () => changed((c) => (c.version = 2), /version 2/));
test('a non-canonical bump is refused', async () => {
    await changed((c) => (c.configBump = (c.configBump + 1) % 256), /config bump/);
    await changed((c) => (c.extraAccountMetasBump = (c.extraAccountMetasBump + 1) % 256), /validation account bump/);
    await changed((c) => (c.unlockBump = (c.unlockBump + 1) % 256), /unlock bump/);
});
test('a validation account other than the canonical list is refused', async () => {
    await changed((_, chain) => (chain.validationData = Uint8Array.from(VALIDATION_DATA, (b, i) => (i === 50 ? 1 : b))), /validation account's data is not the hook's VALIDATION_DATA/);
    await changed((_, chain) => (chain.validationData = null), /no validation account/);
});

// R2T-08: the executable hash and the deploy slot read from a program data account.

test('the executable hash is the SHA-256 of the program after the header, trailing zeros trimmed', () => {
    const header = loaderAccount(3, new Uint8Array([...new Uint8Array(8).fill(9), 1, ...bytes(WALLET)]));
    assert.equal(header.length, 45);
    const programData = new Uint8Array([...header, ...new TextEncoder().encode('abc'), 0, 0, 0, 0]);
    // printf abc | shasum -a 256
    assert.equal(executableHash(programData), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    assert.equal(deploySlotOf(programData), 0x0909090909090909n);
    assert.throws(() => executableHash(loaderAccount(2, bytes(WALLET))), /not an upgradeable loader ProgramData account/);
});

// R2T-09: the two programs are frozen together or not at all.

test('judgePrograms accepts all three upgradeable or all three frozen, and refuses any other mix (HOOK-51 as changed by #316)', () => {
    const programs = (hook: string | null, taxAmm: string | null, buyWallAmm: string | null) => [
        { name: 'containment hook', authority: hook },
        { name: 'tax AMM', authority: taxAmm },
        { name: 'buy wall AMM', authority: buyWallAmm },
    ];
    assert.deepEqual(judgePrograms(programs(WALLET, WALLET, WALLET)), { ok: true, frozen: false });
    assert.deepEqual(judgePrograms(programs(null, null, null)), { ok: true, frozen: true });
    // Two of three frozen: the buy wall AMM could still forge the fees counter a frozen hook reads.
    const two = judgePrograms(programs(null, null, WALLET));
    assert.equal(two.ok, false);
    assert.match((two as { reason: string }).reason, /the containment hook and the tax AMM are frozen but the buy wall AMM is still upgradeable/);
    // One frozen, two upgradeable.
    const one = judgePrograms(programs(WALLET, WALLET, null));
    assert.equal(one.ok, false);
    assert.match((one as { reason: string }).reason, /the buy wall AMM is frozen but the containment hook is still upgradeable by \w+ and the tax AMM is still upgradeable/);
});

test('judgePrograms accepts both upgradeable or both frozen, and refuses a half-frozen pair', () => {
    const programs = (hook: string | null, taxAmm: string | null) => [
        { name: 'containment hook', authority: hook },
        { name: 'tax AMM', authority: taxAmm },
    ];
    assert.deepEqual(judgePrograms(programs(WALLET, WALLET)), { ok: true, frozen: false });
    assert.deepEqual(judgePrograms(programs(null, null)), { ok: true, frozen: true });
    const half = judgePrograms(programs(null, WALLET));
    assert.equal(half.ok, false);
    assert.match((half as { reason: string }).reason, /the containment hook is frozen but the tax AMM is still upgradeable/);
    const otherHalf = judgePrograms(programs(WALLET, null));
    assert.match((otherHalf as { reason: string }).reason, /the tax AMM is frozen but the containment hook is still upgradeable/);
});

test('lists read as English', () => {
    assert.equal(listed(['the hook']), 'the hook');
    assert.equal(listed(['the hook', 'the tax AMM']), 'the hook and the tax AMM');
    assert.equal(listed(['the hook', 'the tax AMM', 'the buy wall AMM']), 'the hook, the tax AMM and the buy wall AMM');
});

// R2-B: every contained mint ever recorded still has its config.

test('recorded mints are gathered from every record and named by where they came from', () => {
    const recorded = recordedMints([
        { source: 'a.json', mints: [WALLET, HOOK] },
        { source: 'b.json', mints: [WALLET] },
    ]);
    assert.deepEqual(recorded.get(WALLET), ['a.json', 'b.json']);
    assert.deepEqual(recorded.get(HOOK), ['a.json']);
});

test('a recorded mint with no config in the census is refused, naming it and its records', () => {
    const recorded = recordedMints([{ source: 'deployments/devnet-demo-containment-hook.json', mints: [WALLET, HOOK] }]);
    assert.deepEqual(missingRecorded(recorded, new Set([HOOK])), [
        { mint: WALLET, message: `mint ${WALLET}, recorded in deployments/devnet-demo-containment-hook.json, has no config in the census` },
    ]);
    assert.deepEqual(missingRecorded(recorded, new Set([HOOK, WALLET])), []);
    // Zero configs while records list contained tokens is a refusal per mint.
    assert.equal(missingRecorded(recorded, new Set()).length, 2);
});

test('a recorded mint with no config gives a refusal naming its config PDA, not a throw', async () => {
    // The refusal's text has a comma after the mint; the gate once took the mint back out of it
    // with split(' ')[1], so findConfigPda threw on "<mint>," and every refusal was lost.
    const recorded = recordedMints([
        { source: 'a.json', mints: [WALLET] },
        { source: 'b.json', mints: [WALLET, 'not-a-mint'] },
    ]);
    const [configPda] = await findConfigPda({ mint: address(WALLET) }, { programAddress: address(HOOK) });
    const asked: Address[] = [];
    const refusals = await missingRecordedRefusals(recorded, new Set(), address(HOOK), async (pda) => {
        asked.push(pda);
        return false;
    });
    assert.deepEqual(asked, [configPda]);
    assert.deepEqual(refusals, [
        `mint ${WALLET}, recorded in a.json and b.json, has no config in the census (its config PDA ${configPda} does not exist)`,
        'mint not-a-mint, recorded in b.json, has no config in the census (and is not an address, so it has no config PDA)',
    ]);
    const found = await missingRecordedRefusals(recordedMints([{ source: 'a.json', mints: [WALLET] }]), new Set(), address(HOOK), async () => true);
    assert.deepEqual(found, [`mint ${WALLET}, recorded in a.json, has no config in the census (its config PDA ${configPda} exists, so the census missed it)`]);
});

test('the records give their mints: the demo record, a release gate report and the fixture', () => {
    assert.deepEqual(mintsOfDemoRecord({ record: [['mint', WALLET], ['market', HOOK], ['token 1', 'x'], ['mint', OTHER_PROGRAM]] }), [WALLET, OTHER_PROGRAM]);
    assert.deepEqual(mintsOfGateReport({ configs: [{ mint: WALLET }, { mint: null }, { mint: HOOK }] }), [WALLET, HOOK]);
    const fixtureMints = mintsOfSnapshot(
        readdirSync(FIXTURE).filter((name) => name.endsWith('.json')).map((name) => JSON.parse(readFileSync(join(FIXTURE, name), 'utf8'))),
        HOOK,
    );
    assert.equal(fixtureMints.length, 6);
    const demo = mintsOfDemoRecord(JSON.parse(readFileSync(join(here, '../../../deployments/devnet-demo-containment-hook.json'), 'utf8')));
    assert.equal(demo.length, 3);
    for (const mint of demo) assert.ok(fixtureMints.includes(mint), `${mint} is in the fixture`);
});

// The census: a validation account is an orphan only when no config's mint derives it.

test("a refused config's validation account is not also reported as an orphan", () => {
    const [refusedConfigs, accepted, orphan] = ['Va1idation1111111111111111111111111111111111', 'Va1idation2222222222222222222222222222222222', 'Va1idation3333333333333333333333333333333333'];
    // The census holds three validation accounts; the configs' mints derive the first two,
    // one of a config the gate refused early (its version, its address), one it accepted.
    assert.deepEqual(orphanValidations(new Set([orphan, accepted, refusedConfigs]), [refusedConfigs, accepted]), [orphan]);
    assert.deepEqual(orphanValidations(new Set([accepted]), [accepted]), []);
});

// --freeze: the payer may be one of the authorities, and kit refuses two signer objects with
// one address, so the payer reuses the authority's.

test('a payer naming an authority reuses its signer', () => {
    const authority = { address: WALLET, from: '--authority' };
    const other = { address: HOOK, from: '--authority' };
    const samePayer = { address: WALLET, from: '--payer' };
    assert.equal(reuseByAddress(samePayer, [other, authority]), authority);
    const ownPayer = { address: UNLOCK_PDA, from: '--payer' };
    assert.equal(reuseByAddress(ownPayer, [other, authority]), ownPayer);
});

// HOOK-57: a config whose home is a buy wall market, judged against the chain as a tax home's is.
// Devnet holds none yet, so the case is made here: the fixture's contained config moved onto a
// buy wall Market and market state written at the spec's byte offsets
// (docs/spec/pool4-for-solana.md, "Byte offsets").

const WRAPPED_SOL = 'So11111111111111111111111111111111111111112';
const MARKET_DISCRIMINATOR = [219, 190, 213, 55, 0, 227, 198, 154];
const BUY_WALL = { size: 1024, layoutVersion: 8, tokenMint: 45, wsolMint: 77, tokenVault: 109 };
// Addresses of the made-up market state and vaults: 32 bytes of one value each.
const filled = (byte: number) => getAddressDecoder().decode(new Uint8Array(32).fill(byte));
const BW_MARKET_STATE = filled(0xb1);
const BW_TOKEN_VAULT = filled(0xb2);
const BW_SOL_VAULT = filled(0xb3);

/** A router Market account's data: `strategy` trading `mints` from `vaults`, `state` its market state. */
function routerMarketData(strategy: string, state: string, mints: string[], vaults: string[]): Uint8Array {
    const data = new Uint8Array(73 + 64 * 4 + 1 + 32 + 8 + 2);
    data.set(MARKET_DISCRIMINATOR, 0);
    data.set(bytes(strategy), 8);
    data.set(bytes(state), 40);
    data[72] = mints.length;
    mints.forEach((mint, i) => data.set(bytes(mint), 73 + 32 * i));
    vaults.forEach((vault, i) => data.set(bytes(vault), 73 + 32 * 4 + 32 * i));
    return data;
}

/** A buy wall market state's data, version 1, holding `mint`, wrapped SOL and the token vault. */
function buyWallStateData(mint: string): Uint8Array {
    const data = new Uint8Array(BUY_WALL.size);
    data.set(new TextEncoder().encode('BWMARKET'), 0);
    data[BUY_WALL.layoutVersion] = 1;
    data.set(bytes(mint), BUY_WALL.tokenMint);
    data.set(bytes(WRAPPED_SOL), BUY_WALL.wsolMint);
    data.set(bytes(BW_TOKEN_VAULT), BUY_WALL.tokenVault);
    return data;
}

type BuyWallParts = { strategy: string; mints: string[]; vaults: string[]; state: { owner: string; data: Uint8Array } };

/** The fixture's contained config bound to a buy wall home made from `parts` (each default a valid one). */
async function buyWallCase(edit: (parts: BuyWallParts) => void = () => {}): Promise<{ config: ConfigFields; chain: ConfigChain }> {
    const { config } = await fixtureCase();
    const parts: BuyWallParts = {
        strategy: BUY_WALL_AMM,
        mints: [config.mint, WRAPPED_SOL],
        vaults: [BW_TOKEN_VAULT, BW_SOL_VAULT],
        state: { owner: BUY_WALL_AMM, data: buyWallStateData(config.mint) },
    };
    edit(parts);
    const validation = (await findExtraAccountMetasPda({ mint: config.mint as Address }, { programAddress: HOOK as Address }))[0];
    const chain = await chainFacts({
        hook: HOOK as Address,
        taxAmm: TAX_AMM as Address,
        buyWallAmm: BUY_WALL_AMM as Address,
        mint: config.mint as Address,
        market: { owner: 'PiPEf4fFBpYXCtgfiWgVWzZNXnq2wZ7bnXidJCTwf34', data: routerMarketData(parts.strategy, BW_MARKET_STATE, parts.mints, parts.vaults) },
        marketState: parts.state,
        validationData: fixtureAccount(validation).data,
    });
    // As `bind` wrote it for that home: its Market at its PDA, the state, the vault, the fee
    // account the router derives and wrapped SOL as the quote mint.
    config.market = chain.marketPda!;
    config.marketState = BW_MARKET_STATE;
    config.vault = BW_TOKEN_VAULT;
    config.feeAccount = chain.feeAccount!;
    config.quoteMint = WRAPPED_SOL;
    return { config, chain };
}

const buyWallRefused = async (edit: (parts: BuyWallParts) => void, problem: RegExp) => {
    const { config, chain } = await buyWallCase(edit);
    const problems = judgeConfig(config, chain);
    assert.ok(problems.some((p) => problem.test(p)), `expected ${problem} in ${JSON.stringify(problems)}`);
};

test('a config whose home is a buy wall market agrees with the chain (HOOK-57)', async () => {
    const { config, chain } = await buyWallCase();
    assert.deepEqual(judgeConfig(config, chain), []);
});
test('a buy wall market state of another size is refused', () =>
    buyWallRefused((p) => (p.state.data = Uint8Array.from([...p.state.data, 0])), /market state is 1025 bytes, not a buy wall market state's 1024/));
test('a buy wall market state without the BWMARKET discriminator is refused', () =>
    buyWallRefused((p) => (p.state.data[0] = 0x41), /market state does not start with BWMARKET/));
test('a buy wall market state at a layout version the hook does not read is refused', () =>
    buyWallRefused((p) => (p.state.data[BUY_WALL.layoutVersion] = 2), /market state is at layout version 2, while the hook reads version 1/));
test('a buy wall market whose market state is owned by another program is refused', () =>
    buyWallRefused((p) => (p.state.owner = TAX_AMM), /market state is owned by .* not the buy wall AMM/));
test('a buy wall market quoted in another mint than wrapped SOL is refused', () =>
    buyWallRefused((p) => (p.mints = [p.mints[0]!, OTHER_PROGRAM]), /buy wall market trades .* not .* against wrapped SOL/));
test('a buy wall market with its token second is refused', () =>
    buyWallRefused((p) => {
        p.mints = [WRAPPED_SOL, p.mints[0]!];
        p.vaults = [BW_SOL_VAULT, BW_TOKEN_VAULT];
    }, /buy wall market trades .* not .* against wrapped SOL/));
test('a buy wall market state holding another token mint or vault is refused', async () => {
    await buyWallRefused((p) => p.state.data.set(bytes(WALLET), BUY_WALL.tokenMint), /market state's token mint is .* not the contained mint/);
    await buyWallRefused((p) => p.state.data.set(bytes(WALLET), BUY_WALL.wsolMint), /market state's quote mint is .* not wrapped SOL/);
    await buyWallRefused((p) => p.state.data.set(bytes(WALLET), BUY_WALL.tokenVault), /market state's token vault is .* not the config's vault/);
});
test('a buy wall market state that does not exist is refused', async () => {
    const { config, chain } = await buyWallCase();
    chain.marketStateOwner = null;
    chain.marketStateData = null;
    assert.ok(judgeConfig(config, chain).some((p) => /market state .* does not exist/.test(p)));
});
test('a market on a third strategy is refused, naming both strategies', () =>
    buyWallRefused((p) => (p.strategy = OTHER_PROGRAM), /runs on .* not the tax AMM .* or the buy wall AMM/));

// The release gate's synthetic buy wall fixture (tests/fixtures/release-gate/synthetic-buy-wall/),
// when it exists: every config in it agrees with its own accounts as the gate would read them.
const SYNTHETIC = join(here, '../tests/fixtures/release-gate/synthetic-buy-wall');
test('every config of the synthetic buy wall release gate fixture agrees with its accounts', { skip: !existsSync(join(SYNTHETIC, 'manifest.json')) && 'the fixture is not there' }, async () => {
    const manifest = JSON.parse(readFileSync(join(SYNTHETIC, 'manifest.json'), 'utf8'));
    const account = (address: string) => {
        const path = join(SYNTHETIC, `${address}.json`);
        if (!existsSync(path)) return null;
        const record = JSON.parse(readFileSync(path, 'utf8'));
        return { owner: record.account.owner as string, data: new Uint8Array(Buffer.from(record.account.data[0], 'base64')) };
    };
    let buyWallHomes = 0;
    for (const address of manifest.configs as string[]) {
        const config = configFields(getConfigDecoder().decode(account(address)!.data));
        const validation = (await findExtraAccountMetasPda({ mint: config.mint as Address }, { programAddress: HOOK as Address }))[0];
        const state = account(config.marketState);
        if (state?.owner === BUY_WALL_AMM) buyWallHomes++;
        const chain = await chainFacts({
            hook: HOOK as Address,
            taxAmm: TAX_AMM as Address,
            buyWallAmm: BUY_WALL_AMM as Address,
            mint: config.mint as Address,
            market: account(config.market),
            marketState: state,
            validationData: account(validation)?.data ?? null,
        });
        assert.deepEqual(judgeConfig(config, chain), [], `config ${address}`);
    }
    assert.ok(buyWallHomes > 0, 'the fixture holds a buy wall home');
});

// C044 (#374): the freeze gate reads every contained mint the repository records, not one
// demo file and the latest census.

const ROOT = join(here, '../../..');

test('sos_c044 every contained mint a devnet record names is a recorded source, the 0.1.1 and Aviary runs among them', async () => {
    const recorded = recordedMints(await recordedSourcesOnDevnet(ROOT, HOOK));
    // The six the review found outside every source the gate read: the launch script's run of
    // release 0.1.1 and contained.ts's trades, and the Aviary run's two tokens.
    const skipped = [
        '3atHKsakN3R7inNbzPr7QESziKCqYfECzMMn7mV4QLxj',
        'Fx78hi14vU8w7W27PkNLfuhkA7qG5e2i9XBxvgdk9vo1',
        'EQoeDhoBRGq8MK3MHAAiemXoshtePcDuriV49mtwtqKQ',
        '2mJB5AmTpcLKT9c5V8mQSiZxu1BqatqEyHpzSdpthqpD',
        'CZBmorSG2sf69MwCE2fTnQCUrqpWKPP6cWQWwgSE1iRe',
        '71UT1HcBf1VE6y6phQaVBy3GZgnijEvRJ2xPv4QGR99i',
    ];
    for (const mint of skipped) assert.ok(recorded.has(mint), `${mint} is a recorded contained mint`);
    // Among its sources: each gated deploy's census report names it as well (#375's did).
    assert.ok(recorded.get('3atHKsakN3R7inNbzPr7QESziKCqYfECzMMn7mV4QLxj')!.includes('deployments/devnet-demo-containment-hook-0.1.1.json'));
    // Every mint row of every devnet record that names the hook, and every config of the
    // hook's census reports, is among them.
    for (const name of readdirSync(join(ROOT, 'deployments')).filter((name) => name.startsWith('devnet') && name.endsWith('.json'))) {
        const text = readFileSync(join(ROOT, 'deployments', name), 'utf8');
        if (!text.includes(HOOK)) continue;
        for (const mint of mintsOfDemoRecord(JSON.parse(text))) assert.ok(recorded.has(mint), `${mint} of ${name} is a recorded contained mint`);
    }
    // Nothing that is not a contained mint: the quote mints and wrapped SOL the records name.
    assert.ok(!recorded.has('So11111111111111111111111111111111111111112'));
    assert.ok(!recorded.has('AsFVjoTckjT6uHixGsB88hwWpGnMXYLjVcCJQkxSyoMu'), "the Aviary run's quote mint is not contained");
});

test('sos_c044 a record of any name that names a mint and its config is read, as a buy wall home record will be', async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'freeze-c044-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, 'programs/containment-hook/tests/fixtures/release-gate/devnet'), { recursive: true });
    mkdirSync(join(root, 'deployments'));
    const [config] = await findConfigPda({ mint: address(WALLET) }, { programAddress: address(HOOK) });
    // A shape no reader knew: the mint and its config under keys of their own, nested.
    writeFileSync(
        join(root, 'deployments/devnet-demo-buy-wall-home.json'),
        JSON.stringify({ cluster: 'devnet', token: { contained: WALLET, hook_config: config, quote: 'So11111111111111111111111111111111111111112' } }),
    );
    // A record naming a mint without its config, and not naming the hook, is not a containment record.
    writeFileSync(join(root, 'deployments/devnet-demo-tax-amm.json'), JSON.stringify({ record: [['mint', OTHER_PROGRAM]] }));
    const recorded = recordedMints(await recordedSourcesOnDevnet(root, HOOK));
    assert.deepEqual([...recorded], [[WALLET, ['deployments/devnet-demo-buy-wall-home.json']]]);
});

test('a census report names only its configs as recorded mints, never the fresh mints of the gate (code review of #374)', async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'freeze-fresh-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, 'programs/containment-hook/tests/fixtures/release-gate/devnet'), { recursive: true });
    mkdirSync(join(root, 'deployments/release-gate/containment-hook'), { recursive: true });
    const [freshConfig] = await findConfigPda({ mint: address(UNLOCK_PDA) }, { programAddress: address(HOOK) });
    const fresh = { config: freshConfig, mint: UNLOCK_PDA };
    writeFileSync(
        join(root, 'deployments/release-gate/containment-hook/devnet-530000000-0123abcd.json'),
        JSON.stringify({ program: HOOK, configs: [reportConfig(WALLET)], fresh_markets: [fresh], binds: [{ name: 'bind a fresh mint', outcome: fresh }] }),
    );
    const recorded = recordedMints(await recordedSourcesOnDevnet(root, HOOK));
    assert.deepEqual([...recorded.keys()], [WALLET]);
});

// C023 (#374): before --freeze, the three builds must be the ones tested together, and each
// must name the others' ids.

const HASH = { hook: 'a'.repeat(64), taxAmm: 'b'.repeat(64), buyWallAmm: 'c'.repeat(64) };
const IDS = { hook: HOOK as Address, taxAmm: TAX_AMM as Address, buyWallAmm: BUY_WALL_AMM as Address };
const HOOK_REPORT = 'deployments/release-gate/containment-hook/devnet.json';
const BUY_WALL_RECORDS = 'deployments/release-gate/buy-wall-amm/devnet.json';
// The cluster the freeze runs on, and the contained mints its census reads there (every
// config the hook owns and every recorded contained mint).
const GENESIS = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
const CENSUS = [WALLET, UNLOCK_PDA];

/** One config of a hook gate report, as release_gate.rs's Reading::report writes it. */
const reportConfig = (mint: string, steps: Record<string, unknown>[] = []) => ({ config: OTHER_PROGRAM, mint, state: 'contained', steps });

/** A passing hook gate report of the three builds on GENESIS covering CENSUS, as release_gate.rs writes it, with `edit` applied. */
function hookReport(edit: (report: Record<string, unknown>) => void = () => {}) {
    const report: Record<string, unknown> = {
        genesis_hash: GENESIS,
        program: HOOK,
        candidate: HASH.hook,
        deployed: null,
        tax_amm: HASH.taxAmm,
        buy_wall_amm: HASH.buyWallAmm,
        passed: true,
        configs: CENSUS.map((mint) => reportConfig(mint)),
    };
    edit(report);
    return { source: HOOK_REPORT, report };
}

/** A buy wall gate record of `candidate`, as the buy wall gate appends it. */
const buyWallRecord = (candidate: string, recordedAt: number, containedHook?: string) => ({
    program: BUY_WALL_AMM,
    recorded_at: recordedAt,
    candidate_sha256: candidate,
    deployed_sha256: null,
    own_market: true,
    ...(containedHook === undefined ? {} : { contained_hook_sha256: containedHook }),
});

/** The buy wall gate's records holding one record of the buy wall build that ran with this hook. */
const NAMING_RECORDS = [buyWallRecord(HASH.buyWallAmm, 1, HASH.hook)];

const tested = (hookGateReport: ReturnType<typeof hookReport> | null, records: unknown[] | null = NAMING_RECORDS, { genesis = GENESIS, census = CENSUS } = {}) =>
    judgeTestedTogether({ ids: IDS, hashes: HASH, genesis, censusMints: census, hookGateReport, buyWallGateRecords: records === null ? null : { source: BUY_WALL_RECORDS, records } });

const refusedWith = (refusals: string[], problem: RegExp) => assert.ok(refusals.some((r) => problem.test(r)), `expected ${problem} in ${JSON.stringify(refusals)}`);

test('sos_c023 the freeze accepts three builds the hook gate ran together, and a buy wall record naming that hook', () => {
    assert.deepEqual(tested(hookReport()), []);
    // A newer record without the contained hook (a gate before #373) names no hook to compare.
    assert.deepEqual(tested(hookReport(), [...NAMING_RECORDS, buyWallRecord(HASH.buyWallAmm, 2)]), []);
    // Records of other builds are not this one's.
    assert.deepEqual(tested(hookReport(), [...NAMING_RECORDS, buyWallRecord('d'.repeat(64), 2, 'e'.repeat(64))]), []);
    // A report that read more configs than the census holds now still covers it.
    assert.deepEqual(tested(hookReport(), NAMING_RECORDS, { census: [WALLET] }), []);
});

test('sos_c023 the freeze refuses a buy wall build the hook gate did not run with', () => {
    refusedWith(tested(hookReport((r) => (r.buy_wall_amm = 'd'.repeat(64)))), new RegExp(`${HOOK_REPORT} ran the buy wall AMM build d{64}, not ${HASH.buyWallAmm}, the build to be frozen`));
});

test('sos_c023 the freeze refuses a hook or tax AMM build the hook gate did not run with', () => {
    refusedWith(tested(hookReport((r) => (r.candidate = 'd'.repeat(64)))), new RegExp(`ran the containment hook build d{64}, not ${HASH.hook}`));
    refusedWith(tested(hookReport((r) => (r.tax_amm = 'd'.repeat(64)))), new RegExp(`ran the tax AMM build d{64}, not ${HASH.taxAmm}`));
});

test('sos_c023 the freeze refuses without a passing hook gate report of this hook that names all three builds', () => {
    refusedWith(tested(null), /no hook gate report.*nothing shows the three builds were tested together/);
    refusedWith(tested(hookReport((r) => (r.passed = false))), new RegExp(`${HOOK_REPORT} did not pass`));
    refusedWith(tested(hookReport((r) => (r.program = WALLET))), new RegExp(`${HOOK_REPORT} is of ${WALLET}, not the containment hook ${HOOK}`));
    // A report from before #316 names no buy wall AMM build.
    refusedWith(tested(hookReport((r) => delete r.buy_wall_amm)), new RegExp(`${HOOK_REPORT} names no buy wall AMM build`));
    refusedWith(tested({ source: HOOK_REPORT, report: [] as unknown as Record<string, unknown> }), /is not a hook gate report/);
});

test('sos_r2_02 the freeze refuses a hook gate report of another cluster', () => {
    const local = 'Hb6mPiW3s1sqfsQAg8rBq3ZtBvbwJzPkqQUgHfVvLBDW';
    refusedWith(tested(hookReport((r) => (r.genesis_hash = local))), new RegExp(`${HOOK_REPORT} was made on the cluster of genesis hash ${local}, not this one's, ${GENESIS}`));
    // The same report on the local validator it was made on passes.
    assert.deepEqual(tested(hookReport((r) => (r.genesis_hash = local)), NAMING_RECORDS, { genesis: local }), []);
    refusedWith(tested(hookReport((r) => delete r.genesis_hash)), new RegExp(`${HOOK_REPORT} names no genesis hash`));
});

test('sos_r2_02 the freeze refuses a hook gate report whose configs miss a contained mint the census reads now', () => {
    const later = OTHER_PROGRAM;
    refusedWith(
        tested(hookReport(), NAMING_RECORDS, { census: [...CENSUS, later] }),
        new RegExp(`${HOOK_REPORT} read no config of the contained mint ${later}, which the census reads now, so the hook gate never ran its unlock path with these builds; run the hook gate again`),
    );
    refusedWith(tested(hookReport((r) => (r.configs = []))), new RegExp(`read no configs of the contained mints ${WALLET} and ${UNLOCK_PDA}`));
    refusedWith(tested(hookReport((r) => delete r.configs)), new RegExp(`${HOOK_REPORT} lists no configs`));
});

test('sos_r2_02 an excused step in the hook gate report does not refuse the freeze', () => {
    // The hook gate excuses a cluster-config step the deployed hook fails identically, and its
    // own fresh markets carry the coverage; the report still passed.
    const excused = { step: 'buy', passed: false, result: 'failed in the tax AMM', excused: 'the deployed hook fails it the same way' };
    assert.deepEqual(tested(hookReport((r) => (r.configs = CENSUS.map((mint) => reportConfig(mint, [excused]))))), []);
});

test('sos_r2_02 the freeze refuses without a buy wall gate record of this build that names a contained hook', () => {
    const none = new RegExp(`no buy wall gate record of the buy wall AMM build ${HASH.buyWallAmm} in ${BUY_WALL_RECORDS} names the containment hook its contained market ran with, so nothing shows the buy wall AMM was tested with this hook; run the buy wall gate`);
    refusedWith(tested(hookReport(), []), none);
    // A record without the contained hook (a gate before #373) names no hook.
    refusedWith(tested(hookReport(), [buyWallRecord(HASH.buyWallAmm, 1)]), none);
    // Records of other builds, or of this build under another program id, are not this one's.
    refusedWith(tested(hookReport(), [buyWallRecord('d'.repeat(64), 2, HASH.hook)]), none);
    refusedWith(tested(hookReport(), [{ ...buyWallRecord(HASH.buyWallAmm, 2, HASH.hook), program: WALLET }]), none);
    refusedWith(tested(hookReport(), null), /no buy wall gate records for this cluster, so nothing shows the buy wall AMM was tested with this hook; run the buy wall gate/);
});

test('sos_c023 the freeze refuses a hook the buy wall gate record does not name', () => {
    const other = 'e'.repeat(64);
    refusedWith(
        tested(hookReport(), [buyWallRecord(HASH.buyWallAmm, 1, HASH.hook), buyWallRecord(HASH.buyWallAmm, 2, other)]),
        new RegExp(`the newest buy wall gate record of build ${HASH.buyWallAmm} in ${BUY_WALL_RECORDS} ran its contained market with the containment hook ${other}, not ${HASH.hook}`),
    );
    // The newest record naming a hook decides, as the buy wall gate's covering record does.
    assert.deepEqual(tested(hookReport(), [buyWallRecord(HASH.buyWallAmm, 1, other), buyWallRecord(HASH.buyWallAmm, 2, HASH.hook), buyWallRecord(HASH.buyWallAmm, 3)]), []);
    refusedWith(tested(hookReport(), { not: 'a list' } as unknown as unknown[]), new RegExp(`${BUY_WALL_RECORDS} is not a list of buy wall gate records`));
});

// The ids each build compiles in. The hook compares the strategies' ids inline, and the SBF
// compiler loads such a constant eight bytes at a time with `lddw`; these 112 bytes are the
// hook build of da6033e comparing an account with the tax AMM's id (containment_hook.so at
// 0xc620): four lddw (18 02 00 00 <low half> 00 00 00 00 <high half>), each followed by a jne.
const LDDW_TAX_AMM = Uint8Array.from(
    Buffer.from(
        '7927000000000000' + '18020000fd94223e00000000967f65135d27130000000000' + '18020000defec00a00000000248346395d26100000000000' + '1802000032c6f4790000000075a2de335d200d0000000000' + '18020000c464d93e00000000770e1cdf5d250a0000000000' + 'b702000000000000',
        'hex',
    ),
);

const elf = (...parts: Uint8Array[]) => {
    const out = new Uint8Array(64 + parts.reduce((n, p) => n + p.length + 7, 0));
    let at = 64;
    for (const part of parts) {
        out.set(part, at);
        at += part.length + 7;
    }
    return out;
};
const lddwOf = (id: string) => {
    const key = bytes(id);
    const out = new Uint8Array(4 * 24);
    for (let i = 0; i < 4; i++) {
        out.set([0x18, 0x01, 0, 0, ...key.subarray(8 * i, 8 * i + 4), 0, 0, 0, 0, ...key.subarray(8 * i + 4, 8 * i + 8)], 24 * i);
        out.set([0x5d, 0x12, 0x10, 0, 0, 0, 0, 0], 24 * i + 16);
    }
    return out;
};

test('sos_c023 an id is found in an ELF as 32 bytes in a row or as four lddw immediates, as the compiler emits it', () => {
    assert.equal(elfNamesId(LDDW_TAX_AMM, TAX_AMM as Address), true, 'the real lddw sequence');
    assert.equal(elfNamesId(LDDW_TAX_AMM, BUY_WALL_AMM as Address), false);
    assert.equal(elfNamesId(elf(bytes(HOOK)), HOOK as Address), true);
    assert.equal(elfNamesId(elf(lddwOf(BUY_WALL_AMM)), BUY_WALL_AMM as Address), true);
    // One of the four eight-byte parts is not the id's.
    const partial = lddwOf(BUY_WALL_AMM);
    partial[24 * 3 + 4] = partial[24 * 3 + 4]! ^ 1;
    assert.equal(elfNamesId(elf(partial), BUY_WALL_AMM as Address), false);
    assert.equal(elfNamesId(elf(bytes(HOOK).subarray(0, 31)), HOOK as Address), false);
});

const ELFS = { hook: elf(LDDW_TAX_AMM, lddwOf(BUY_WALL_AMM)), taxAmm: elf(bytes(HOOK)), buyWallAmm: elf(bytes(HOOK)) };

test('sos_c023 the freeze accepts builds that name each other', () => {
    assert.deepEqual(judgeCompiledIds(IDS, ELFS), []);
});

test('sos_c023 the freeze refuses a hook ELF without the buy wall AMM id', () => {
    refusedWith(judgeCompiledIds(IDS, { ...ELFS, hook: elf(LDDW_TAX_AMM) }), new RegExp(`the containment hook build does not name the buy wall AMM ${BUY_WALL_AMM}`));
    refusedWith(judgeCompiledIds(IDS, { ...ELFS, hook: elf(lddwOf(BUY_WALL_AMM)) }), new RegExp(`the containment hook build does not name the tax AMM ${TAX_AMM}`));
});

test('sos_c023 the freeze refuses a strategy ELF without the hook id', () => {
    refusedWith(judgeCompiledIds(IDS, { ...ELFS, taxAmm: elf(bytes(WALLET)) }), new RegExp(`the tax AMM build does not name the containment hook ${HOOK}`));
    refusedWith(judgeCompiledIds(IDS, { ...ELFS, buyWallAmm: elf(bytes(WALLET)) }), new RegExp(`the buy wall AMM build does not name the containment hook ${HOOK}`));
});

// The workspace's own builds, when built (scripts/build-programs.sh): each names the others.
const DEPLOY = join(ROOT, 'programs/target/deploy');
const BUILDS = ['containment_hook', 'tax_amm', 'buy_wall_amm'].map((name) => join(DEPLOY, `${name}.so`));
test('sos_c023 the workspace builds name each other', { skip: !BUILDS.every((path) => existsSync(path)) && 'the programs are not built' }, () => {
    const [hook, taxAmm, buyWallAmm] = BUILDS.map((path) => new Uint8Array(readFileSync(path)));
    assert.deepEqual(judgeCompiledIds(IDS, { hook: hook!, taxAmm: taxAmm!, buyWallAmm: buyWallAmm! }), []);
});

// C047 (#374): the gate's buy wall layout versions are the hook's. The offsets stay written
// apart from the program (HOOK-63), so a moved field is caught; the version list must equal
// what the frozen hook reads, which src/buy_wall_market.rs's KNOWN_VERSIONS is, tied there at
// compile time to the buy wall AMM's deployed versions.

test("sos_c047 the freeze gate's buy wall layout versions are the hook's KNOWN_VERSIONS", () => {
    const source = readFileSync(join(here, '../src/buy_wall_market.rs'), 'utf8');
    const declared = /const KNOWN_VERSIONS: \[u8; (\d+)\] = \[([\d,\s]*)\];/.exec(source);
    assert.ok(declared, 'src/buy_wall_market.rs declares KNOWN_VERSIONS as `const KNOWN_VERSIONS: [u8; N] = [...];`; if its form changed, change this test with it');
    const known = declared[2]!.split(',').map((v) => v.trim()).filter(Boolean).map(Number);
    assert.equal(known.length, Number(declared[1]));
    assert.deepEqual(BUY_WALL_LAYOUT_VERSIONS, known);
});

test('the freeze refuses a hook gate report made with an override that weakens what it shows (code review of #374)', () => {
    // HOOK_GATE_ALLOW_STALE_BUY_WALL ran the fresh buy wall market on the tree's build, not the
    // cluster's, though the report names the cluster's: nothing shows the three ran together.
    refusedWith(tested(hookReport((r) => (r.overrides = { allow_empty: null, allow_fewer: null, allow_stale_buy_wall: 'devnet lags' }))), /HOOK_GATE_ALLOW_STALE_BUY_WALL/);
    // HOOK_GATE_ALLOW_FEWER let a census miss recorded configs.
    refusedWith(tested(hookReport((r) => (r.overrides = { allow_empty: null, allow_fewer: 'a config closed', allow_stale_buy_wall: null }))), /HOOK_GATE_ALLOW_FEWER/);
    // A report with every override unset, or none recorded at all, still passes.
    assert.deepEqual(tested(hookReport((r) => (r.overrides = { allow_empty: null, allow_fewer: null, allow_stale_buy_wall: null }))), []);
    assert.deepEqual(tested(hookReport()), []);
});

// R2-07 of #374: a buy wall home's launch record names each contained mint beside its config PDA,
// as the tax home's does, so the freeze gate and the hook gate find it among the recorded mints.
test("a buy wall home's launch record names each mint with its config, so the gates count it as recorded (R2-07)", async () => {
    const mint = 'BuEgAYx8JGB2euHy3tU9HKC8Gg4sP6rapwwPKUkoJxCP';
    const [config] = await findConfigPda({ mint: address(mint) }, { programAddress: address(HOOK) });
    // The rows launch.ts writes for a buy wall home, the hook's address among them; a record
    // without it is found by the config alone.
    const rows = [
        ['home', 'a buy wall AMM market'],
        ['mint', mint],
        ['market', '52CBN9HBADXnp5n3LVwXXtNptFNzmGPLZ4ZxC1XLoai1'],
        ['market state', '85XW5jFLB5ahiQvdYnvxsk6bxLgPbeJ34UYNFjqNoLHB'],
        ['config', config],
        ['stake pool (rewards recipient)', 'GKH9dANhnyTpY1hjAUnfNbwFCeLHBwdZabWrbzXti37j'],
    ];
    assert.deepEqual(await containedMintsOfRecord({ cluster: 'devnet', record: [['containment hook program', HOOK], ...rows] }, address(HOOK)), [mint]);
    assert.deepEqual(await containedMintsOfRecord({ cluster: 'devnet', record: rows }, address(HOOK)), [mint]);
    assert.deepEqual(await containedMintsOfRecord({ cluster: 'devnet', record: rows.filter(([label]) => label !== 'config') }, address(HOOK)), []);
});
