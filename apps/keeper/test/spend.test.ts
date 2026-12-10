// Today's spend, put to each market by the accounts of the transactions that spent it
// (docs/spec/keeper-runner.md, "Spending caps").

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { address, type Address, type Signature } from '@solana/kit';
import type { AnyKeeperProduct, KeeperJob } from 'keeper-jobs';

import type { Chain, LandedTransaction } from '../src/chain.ts';

import { chargedAccounts, rebuildSpend, Spend } from '../src/spend.ts';

const KEEPER = address('8qTRTAXmbpVCFmKRNH5nkF2XGb1HpSDhjeqkyaqMvQC2');
const MARKET = address('FJ1PJovxT4Njfn3fkufxcKeCF8XtsPRAFLKadZZYXgDB');
const OTHER = address('53NMZDSkxjVeKBKPbGeDm9W9n1SaLHJbXSTF2uzvN1LC');

test('a market found after the spend was rebuilt still gets its share, so its cap is not reset', () => {
    const known = new Set<Address>();
    const spend = new Spend('2026-11-20', (account) => known.has(account));
    spend.add([KEEPER, MARKET], 2_044_280n);
    spend.add([KEEPER, OTHER], 5_000n);
    spend.add([KEEPER], 5_000n);
    assert.equal(spend.total, 2_054_280n);
    assert.equal(spend.of(MARKET), 0n);
    // Discovery succeeds in a later pass.
    known.add(MARKET);
    known.add(OTHER);
    assert.equal(spend.of(MARKET), 2_044_280n);
    assert.equal(spend.of(OTHER), 5_000n);
    assert.deepEqual(Object.fromEntries(spend.byMarket()), { [MARKET]: 2_044_280n, [OTHER]: 5_000n });
});

// A job refused in the slot it landed in with a "try again in a later slot" code, as
// `place_wall` is when a swap reaches the slot first, counts in the day's total but towards no
// market's cap, so a market swapped in every slot cannot use up its own cap and keep its wall
// from being placed (finding C018 of #374, answer 2a; docs/spec/keeper-runner.md, "Spending caps").
describe('a landed "try again in a later slot" refusal', () => {
    const PROGRAM = address('BmXEmoN2PubGxDFae8BzxKZv4ZPaXULWYVGGLHsZg4V6');
    const LATER = 6_001;
    const OTHER_REFUSAL = 6_002;
    const DISCRIMINATOR = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const job: KeeperJob<null> = {
        name: 'place_wall',
        pass: 'sweep',
        discriminator: DISCRIMINATOR,
        due: () => [],
        build: async () => [],
        refusals: { nothingToDo: [], laterSlot: [LATER] },
    };
    const product: AnyKeeperProduct = { name: 'wall', programAddress: PROGRAM, isMarket: () => true, decode: () => null, jobs: [job] };
    const BUDGET = address('ComputeBudget111111111111111111111111111111');

    /** A landed transaction of the keeper: a priority fee, then the job on MARKET, refused with `code` by `refusedBy` (or not refused). */
    function landedJob(code: number | null, refusedBy: Address | null = PROGRAM, fee = 5_000n): LandedTransaction {
        return {
            signature: 'x' as Signature,
            blockTime: 1_765_324_800,
            feePayer: KEEPER,
            fee,
            payerLamportsBefore: 1_000_000n,
            payerLamportsAfter: 1_000_000n - fee,
            accountKeys: [KEEPER, MARKET, PROGRAM, BUDGET],
            instructions: [
                { programAddress: BUDGET, accounts: [], data: new Uint8Array([3]) },
                { programAddress: PROGRAM, accounts: [KEEPER, MARKET], data: DISCRIMINATOR },
            ],
            failed: code !== null,
            customError: code,
            failedInstruction: code === null ? null : 1,
            refusedBy: code === null ? null : refusedBy,
            error: code === null ? null : `custom program error: ${code}`,
            logs: [],
        };
    }

    test('is put to no market, while a landed success or any other refusal is put to its market', () => {
        assert.deepEqual(chargedAccounts(landedJob(LATER), [product]), []);
        assert.deepEqual(chargedAccounts(landedJob(null), [product]), [KEEPER, MARKET, PROGRAM, BUDGET]);
        assert.deepEqual(chargedAccounts(landedJob(OTHER_REFUSAL), [product]), [KEEPER, MARKET, PROGRAM, BUDGET]);
        // The same number from another program is not the job's own refusal (SUITE-62).
        assert.deepEqual(chargedAccounts(landedJob(LATER, BUDGET), [product]), [KEEPER, MARKET, PROGRAM, BUDGET]);
    });

    test("counts in today's total but not in its market's share when the spend is rebuilt after a restart", async () => {
        const transactions = [landedJob(LATER, PROGRAM, 7_000n), landedJob(null, PROGRAM, 5_000n)];
        const chain = {
            signaturesSince: async () => transactions.map((_, i) => `${i}` as Signature),
            transaction: async (signature: Signature) => transactions[Number(signature)]!,
        } as unknown as Chain;
        const { spend } = await rebuildSpend(chain, KEEPER, 1_765_324_800_000 + 60_000, (account) => account === MARKET, 0, [product]);
        assert.equal(spend.total, 12_000n);
        assert.equal(spend.of(MARKET), 5_000n);
    });
});
