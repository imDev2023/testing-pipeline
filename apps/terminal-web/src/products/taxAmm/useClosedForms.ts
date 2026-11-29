"use client";

// Which of the tax AMM's metadata forms a market closes, for Actions (#250, PIPESCOPE-201): read from
// the market's state through the API's one-slot read, the very read the tax panel asks for.
import { useCallback, useMemo } from "react";
import { MarketRead, type Market } from "terminal-api/contract";
import { getFromApi } from "@/api";
import { useLoad } from "@/components/Panel";
import type { ClosedForms } from "../registry";
import { taxClosedForms, taxStatePath } from "./panel";

export function useTaxClosedForms(market: Market): ClosedForms {
  const path = taxStatePath(market);
  const load = useCallback((signal: AbortSignal) => getFromApi(path, MarketRead, { signal }), [path]);
  const { state } = useLoad(load);
  const data = state.status === "loaded" ? (state.data.accounts[0]?.data ?? null) : null;
  return useMemo(() => taxClosedForms(data), [data]);
}
