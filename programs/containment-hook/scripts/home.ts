// A contained token's home market, as the hook reads its unlock goal's counter: a tax market's
// `tax_collected`, or a buy wall market's `fees_collected`, the u128 at byte 261 of a 1,024-byte
// market state at layout version 1, the only one the hook reads (docs/spec/containment-hook.md,
// "Unlock goal", "Home markets on the buy wall AMM", HOOK-58, HOOK-59). Anything else is
// unreadable, and the hook leaves such a token to its deadline.

import type { Address, ReadonlyUint8Array } from '@solana/kit';

import type { Home } from './args.ts';
import { BUY_WALL_AMM_PROGRAM_ADDRESS, getMarketStateDecoder, getMarketStateSize, MARKET_STATE_DISCRIMINATOR } from '../../buy-wall-amm/scripts/client/index.ts';
import { getTaxMarketDecoder, getTaxMarketSize, TAX_AMM_PROGRAM_ADDRESS, TAX_MARKET_DISCRIMINATOR } from '../../tax-amm/scripts/client/index.ts';

/** The only buy wall market state layout the hook reads. */
const BUY_WALL_LAYOUT_VERSION = 1;

/** The strategy program of each home. */
export const HOME_PROGRAM: Record<Home, Address> = { tax: TAX_AMM_PROGRAM_ADDRESS, 'buy-wall': BUY_WALL_AMM_PROGRAM_ADDRESS };

const startsWith = (data: ReadonlyUint8Array, prefix: ReadonlyUint8Array) => data.length >= prefix.length && prefix.every((byte, i) => data[i] === byte);

/** A little-endian unsigned integer, as the zero-copy buy wall market state stores each. */
function le(bytes: ReadonlyUint8Array): bigint {
    let value = 0n;
    for (let i = bytes.length - 1; i >= 0; i--) value = (value << 8n) | BigInt(bytes[i]!);
    return value;
}

/** What the home market whose state account is owned by `owner` and holds `data` has collected towards the goal, or undefined if the hook could not read it. */
export function goalCounter(owner: Address, data: ReadonlyUint8Array): { home: Home; collected: bigint } | undefined {
    if (owner === TAX_AMM_PROGRAM_ADDRESS && data.length === getTaxMarketSize() && startsWith(data, TAX_MARKET_DISCRIMINATOR)) {
        return { home: 'tax', collected: getTaxMarketDecoder().decode(data).taxCollected };
    }
    if (owner === BUY_WALL_AMM_PROGRAM_ADDRESS && data.length === getMarketStateSize() && startsWith(data, MARKET_STATE_DISCRIMINATOR)) {
        const state = getMarketStateDecoder().decode(data);
        if (state.layoutVersion !== BUY_WALL_LAYOUT_VERSION) return undefined;
        return { home: 'buy-wall', collected: le(state.feesCollected) };
    }
    return undefined;
}
