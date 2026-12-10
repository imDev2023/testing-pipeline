"use client";

// Each product's own fee on one of its markets (#398, PIPESCOPE-324; docs/spec/pipescope-screens.md,
// "What a swap pays"), which the market's head and trade box add to Pipeline's fee and Aviary's: read
// from the read its panel already makes, so the page reads nothing more, and named as its panel names
// it. A hook answers undefined while that read is under way and null when it failed or holds no state
// of the product's, and the page then falls back to the strategy's card.
import { getBase64Encoder } from "@solana/kit";
import type { Market, MarketRead } from "terminal-api/contract";
import type { CounterflowMarket } from "terminal-api/counterflow";
import type { LendingPanel } from "terminal-api/lending-amm";
import { readBuyWallState } from "terminal-api/products/buy-wall";
import { useWallet } from "@/components/wallet/WalletProvider";
import type { Loaded } from "@/components/Panel";
import type { OwnFee } from "@/feeTotal";
import { useBuyWallState } from "./buyWall/useBuyWallRead";
import { useCounterflow } from "./counterflow/live";
import { useLendingPanel } from "./lendingAmm/usePanel";
import { useTaxOwnFee } from "./taxAmm/taxRead";

const base64 = getBase64Encoder();

/** A buy wall market's fee, "Fee" in its panel: one rate on every swap, in SOL (docs/spec/pool4-for-solana.md, The fee). */
export function buyWallOwnFee(read: Pick<MarketRead, "accounts">): OwnFee | null {
  const data = read.accounts[0]?.data;
  const state = data ? readBuyWallState(new Uint8Array(base64.encode(data))) : null;
  return state ? { kind: "rate", name: "market fee", bps: Number(state.feeBps) } : null;
}

/** A lending market's LP fee, on every swap's input. */
export const lendingOwnFee = (panel: Pick<LendingPanel, "lp_fee_bps">): OwnFee => ({ kind: "rate", name: "LP fee", bps: panel.lp_fee_bps });

/** A Counterflow pool's pool fee, on the quote side of every trade. */
export const counterflowOwnFee = (view: Pick<CounterflowMarket, "fee_bps">): OwnFee => ({ kind: "rate", name: "pool fee", bps: view.fee_bps });

/** A read's own fee: undefined while it is under way, null when it failed. */
function ofRead<T>(state: Loaded<T>, fee: (data: T) => OwnFee | null): OwnFee | null | undefined {
  if (state.status === "loading") return undefined;
  return state.status === "loaded" ? fee(state.data) : null;
}

export function useBuyWallOwnFee(market: Market): OwnFee | null | undefined {
  return ofRead(useBuyWallState(market).state, buyWallOwnFee);
}

export function useLendingOwnFee(market: Market): OwnFee | null | undefined {
  const { account } = useWallet();
  return ofRead(useLendingPanel(market.address, account?.address ?? null).state, lendingOwnFee);
}

export function useCounterflowOwnFee(): OwnFee | null | undefined {
  const live = useCounterflow();
  return live ? ofRead(live.state, counterflowOwnFee) : null;
}

export { useTaxOwnFee };
