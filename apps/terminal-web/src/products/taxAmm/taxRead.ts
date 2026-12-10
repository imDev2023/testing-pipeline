"use client";

// The one read of each tax market's state on a page (#250): the market's state with its vaults at one
// slot, through the API's one-slot read, which the tax panel reads (`useTaxRead`) and Actions shares,
// to know which of the strategy's metadata forms the market closes (PIPESCOPE-204). Read again after a
// payout of the panel's, or a transaction of Actions', confirms (`refreshTax`).
import { useMemo } from "react";
import { MarketRead, type Market } from "terminal-api/contract";
import { getFromApi } from "@/api";
import type { Loaded } from "@/components/Panel";
import type { ClosedForms } from "../registry";
import { sharedRead } from "../sharedRead";
import type { OwnFee } from "@/feeTotal";
import { taxClosedForms, taxOwnFee, taxStatePath } from "./panel";

const taxRead = sharedRead((market: Market) => getFromApi(taxStatePath(market), MarketRead));

/** Reads the market's state again for its panel and Actions: after one of their transactions confirms. */
export const refreshTax = taxRead.refresh;

/** The latest read of a tax market's state, read on arrival: the tax panel's. */
export function useTaxRead(market: Market): { state: Loaded<MarketRead>; retry: () => void } {
  return taxRead.useRead(market, true);
}

/** Which of the tax AMM's metadata forms the market closes, from the panel's read, null until it has one. */
export function useTaxClosedForms(market: Market): ClosedForms | null {
  const { state } = taxRead.useRead(market);
  return useMemo(() => taxClosedForms(state), [state]);
}

/** The market's buy and sell taxes from the panel's read, as its head and trade box add them (#398): undefined while it is read, null when it failed. */
export function useTaxOwnFee(market: Market): OwnFee | null | undefined {
  const { state } = taxRead.useRead(market);
  return useMemo(() => (state.status === "loading" ? undefined : state.status === "loaded" ? taxOwnFee(state.data) : null), [state]);
}
