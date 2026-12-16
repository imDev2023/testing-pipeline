// Each product's own fee on one of its markets (#398, PIPESCOPE-328; docs/spec/pipescope-screens.md,
// "What a swap pays"), named as its panel names it: from the read its panel makes in the browser
// (./ownFees), and since #425 from a read of the market's state alone, which the page makes on the
// server (`GET /v1/markets/{market}/state` naming no other account), so the stat strip and the trade
// box draw the fee with the page and nothing moves when the panel's read arrives. Plain functions with
// no hook, so the server can call them; each is null for a state that is no market of its product's.
import { getBase64Encoder } from "@solana/kit";
import type { MarketRead } from "terminal-api/contract";
import { readPool } from "terminal-api/counterflow/pool";
import { readBuyWallState } from "terminal-api/products/buy-wall";
import { getLendingAmmMarketDecoder, LENDING_AMM_MARKET_DISCRIMINATOR } from "lending-amm-scripts/client/index.ts";
import type { OwnFee } from "@/feeTotal";

const base64 = getBase64Encoder();

/** The market state's bytes in a read, the first account; null when it has none. */
const stateBytes = (read: Pick<MarketRead, "accounts">): Uint8Array | null => {
  const data = read.accounts[0]?.data;
  return data ? new Uint8Array(base64.encode(data)) : null;
};

/** A buy wall market's fee, "Fee" in its panel: one rate on every swap, in SOL (docs/spec/pool4-for-solana.md, The fee). */
export function buyWallOwnFee(read: Pick<MarketRead, "accounts">): OwnFee | null {
  const bytes = stateBytes(read);
  const state = bytes ? readBuyWallState(bytes) : null;
  return state ? { kind: "rate", name: "market fee", bps: Number(state.feeBps) } : null;
}

/** A lending market's LP fee, on every swap's input. */
export const lendingOwnFee = (panel: { lp_fee_bps: number }): OwnFee => ({ kind: "rate", name: "LP fee", bps: panel.lp_fee_bps });

/** A lending market's LP fee from its state. */
export function lendingOwnFeeOfState(read: Pick<MarketRead, "accounts">): OwnFee | null {
  const bytes = stateBytes(read);
  if (!bytes || !LENDING_AMM_MARKET_DISCRIMINATOR.every((b, i) => bytes[i] === b)) return null;
  try {
    return lendingOwnFee({ lp_fee_bps: getLendingAmmMarketDecoder().decode(bytes).lpFeeBps });
  } catch {
    return null;
  }
}

/** A Counterflow pool's pool fee, on the quote side of every trade. */
export const counterflowOwnFee = (view: { fee_bps: number }): OwnFee => ({ kind: "rate", name: "pool fee", bps: view.fee_bps });

/** A Counterflow pool's pool fee from its state, read as the program loads it. */
export function counterflowOwnFeeOfState(read: Pick<MarketRead, "accounts">): OwnFee | null {
  const bytes = stateBytes(read);
  const pool = bytes ? readPool(bytes) : null;
  return pool?.ok ? counterflowOwnFee({ fee_bps: Number(pool.pool.feeBps) }) : null;
}
