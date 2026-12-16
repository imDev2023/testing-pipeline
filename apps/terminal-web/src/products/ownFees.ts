"use client";

// Each product's own fee on one of its markets (#398, PIPESCOPE-328; docs/spec/pipescope-screens.md,
// "What a swap pays"), which the market's head and trade box add to Pipeline's fee and Aviary's: read
// from the read its panel already makes, and named as its panel names it (./ownFeeOf). A hook answers
// undefined while that read is under way and null when it failed or holds no state of the product's;
// the page then shows the fee it drew with itself (#425), else the strategy's card's (../marketFee).
import type { Market } from "terminal-api/contract";
import { useWallet } from "@/components/wallet/WalletProvider";
import type { Loaded } from "@/components/Panel";
import type { OwnFee } from "@/feeTotal";
import { useBuyWallState } from "./buyWall/useBuyWallRead";
import { useCounterflow } from "./counterflow/live";
import { useLendingPanel } from "./lendingAmm/usePanel";
import { buyWallOwnFee, counterflowOwnFee, lendingOwnFee } from "./ownFeeOf";
import { useTaxOwnFee } from "./taxAmm/taxRead";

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
