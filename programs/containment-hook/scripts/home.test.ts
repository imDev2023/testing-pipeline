// What a contained token's home market has collected towards its unlock goal, read as the hook
// reads it: a tax market's `tax_collected`, or a buy wall market's `fees_collected`
// (docs/spec/containment-hook.md, "Unlock goal", "Home markets on the buy wall AMM").

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { address } from '@solana/kit';

import { goalCounter } from './home.ts';
import { BUY_WALL_AMM_PROGRAM_ADDRESS, getMarketStateDecoder, getMarketStateEncoder, getMarketStateSize, MARKET_STATE_DISCRIMINATOR } from '../../buy-wall-amm/scripts/client/index.ts';
import { getTaxMarketDecoder, getTaxMarketEncoder, getTaxMarketSize, TAX_AMM_PROGRAM_ADDRESS, TAX_MARKET_DISCRIMINATOR } from '../../tax-amm/scripts/client/index.ts';

/** A little-endian unsigned integer of `bytes` bytes. */
function le(value: bigint, bytes: number): Uint8Array {
    const out = new Uint8Array(bytes);
    for (let i = 0; i < bytes; i++) out[i] = Number((value >> BigInt(8 * i)) & 0xffn);
    return out;
}

/** A buy wall market state at layout `version` that has collected `fees` lamports of fees. */
function buyWallMarket(fees: bigint, version = 1): Uint8Array {
    const empty = new Uint8Array(getMarketStateSize());
    empty.set(MARKET_STATE_DISCRIMINATOR);
    return new Uint8Array(getMarketStateEncoder().encode({ ...getMarketStateDecoder().decode(empty), layoutVersion: version, feesCollected: le(fees, 16) }));
}

function taxMarket(collected: bigint): Uint8Array {
    const empty = new Uint8Array(getTaxMarketSize());
    empty.set(TAX_MARKET_DISCRIMINATOR);
    return new Uint8Array(getTaxMarketEncoder().encode({ ...getTaxMarketDecoder().decode(empty), taxCollected: collected }));
}

test("a buy wall market counts its fees_collected, all 16 bytes of it", () => {
    assert.deepEqual(goalCounter(BUY_WALL_AMM_PROGRAM_ADDRESS, buyWallMarket(12_345_678n)), { home: 'buy-wall', collected: 12_345_678n });
    const wide = (1n << 64n) + 7n;
    assert.deepEqual(goalCounter(BUY_WALL_AMM_PROGRAM_ADDRESS, buyWallMarket(wide)), { home: 'buy-wall', collected: wide });
});

test('a tax market counts its tax_collected', () => {
    assert.deepEqual(goalCounter(TAX_AMM_PROGRAM_ADDRESS, taxMarket(54_635_805n)), { home: 'tax', collected: 54_635_805n });
});

test('anything else is unreadable, as the hook leaves it to the deadline: another owner, a wrong size or discriminator, a layout version the hook does not read', () => {
    const other = address('11111111111111111111111111111111');
    assert.equal(goalCounter(other, buyWallMarket(1n)), undefined);
    assert.equal(goalCounter(BUY_WALL_AMM_PROGRAM_ADDRESS, buyWallMarket(1n).slice(0, 1_000)), undefined);
    const wrongKind = buyWallMarket(1n);
    wrongKind[0] = wrongKind[0]! ^ 1;
    assert.equal(goalCounter(BUY_WALL_AMM_PROGRAM_ADDRESS, wrongKind), undefined);
    assert.equal(goalCounter(BUY_WALL_AMM_PROGRAM_ADDRESS, buyWallMarket(1n, 2)), undefined);
    assert.equal(goalCounter(TAX_AMM_PROGRAM_ADDRESS, buyWallMarket(1n)), undefined);
    assert.equal(goalCounter(BUY_WALL_AMM_PROGRAM_ADDRESS, taxMarket(1n)), undefined);
});
