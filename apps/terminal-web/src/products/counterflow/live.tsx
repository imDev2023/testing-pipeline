"use client";

// A Counterflow market page's one read of its pool (#235): `GET /v1/markets/{market}/counterflow`, with
// the connected wallet's BEAR, shared by the Counterflow panel, its part of the facts and the trade box,
// which takes from it the directions that may fix their output and what a BEAR balance on a pool with
// rent stands for. It is read again after each swap through the box, and every COUNTERFLOW_REFRESH_MS
// while the page is open, so capacity and rent stay current.
import { createContext, useCallback, useContext, useEffect, useMemo, type ReactNode } from "react";
import { CounterflowMarket } from "terminal-api/counterflow";
import type { Market } from "terminal-api/contract";
import { getFromApi } from "@/api";
import { COUNTERFLOW_REFRESH_MS } from "@/config";
import { formatAmount, formatTokenAmount } from "@/format";
import { useLoad, type Loaded } from "@/components/Panel";
import { useWallet } from "@/components/wallet/WalletProvider";
import { TradeRulesProvider, type TradeRules } from "../tradeRules";
import { fractionNumber, isRentBear, plainMintName, takesExactOut } from "./view";

type Live = { state: Loaded<CounterflowMarket>; retry: () => void; refresh: () => void; trader: string | null };

const CounterflowRead = createContext<Live | null>(null);

/** The page's Counterflow read; null outside a Counterflow market page. */
export const useCounterflow = (): Live | null => useContext(CounterflowRead);

export function CounterflowLive({ market, children }: { market: Market; children: ReactNode }) {
  const { account } = useWallet();
  const trader = account?.address ?? null;
  const load = useCallback(
    (signal: AbortSignal) => getFromApi(`/v1/markets/${market.address}/counterflow${trader ? `?trader=${trader}` : ""}`, CounterflowMarket, { signal }),
    [market.address, trader],
  );
  const { state, retry, refresh } = useLoad(load);
  useEffect(() => {
    const timer = setInterval(refresh, COUNTERFLOW_REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);
  const view = state.status === "loaded" ? state.data : null;
  const live = useMemo(() => ({ state, retry, refresh, trader }), [state, retry, refresh, trader]);
  const rules = useMemo<TradeRules>(
    () => ({
      exactOut: (pay, receive) => takesExactOut(view, pay, receive),
      balanceNote: (mint) => {
        const holding = view?.rent?.holding;
        if (!view || !holding || !isRentBear(view, mint)) return null;
        return (
          <span data-units={holding.units} data-value={holding.value_quote}>
            Stands for {formatAmount(fractionNumber({ numerator: holding.starting_atoms.numerator, denominator: String(BigInt(holding.starting_atoms.denominator) * 10n ** BigInt(view.decimals.bear)) }))}{" "}
            {plainMintName(market, mint)} at the starting rate, about {formatTokenAmount(BigInt(holding.value_quote), view.decimals.quote)} {plainMintName(market, view.roles.quote)} now
          </span>
        );
      },
      onTraded: refresh,
    }),
    [view, market, refresh],
  );
  return (
    <CounterflowRead.Provider value={live}>
      <TradeRulesProvider value={rules}>{children}</TradeRulesProvider>
    </CounterflowRead.Provider>
  );
}
