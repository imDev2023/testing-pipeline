"use client";

// A market's own fee, which its head and trade box add to Pipeline's and Aviary's (#398,
// PIPESCOPE-328): its product's reading of the market (./registry, `useOwnFee`); while that is read, or
// when it fails, the fee the page drew with itself from its server read of the market's state (#425,
// `DrawnOwnFee`); else its strategy's card's, a range or words, or for a strategy with no card "not read".
import { createContext, createElement, useContext, type ReactNode } from "react";
import type { Market } from "terminal-api/contract";
import { cardFor } from "@/content/strategyCards";
import { STATS } from "@/content/strategyPage";
import type { OwnFee } from "@/feeTotal";
import { PRODUCT_PANELS } from "./registry";

const useNoRead = (): null => null;

/** The last own fee each market's page showed, kept while its product reads it again. */
const lastShown = new Map<string, OwnFee>();

/** The card's own fee for a strategy's markets. */
export function cardOwnFee(strategy: string): OwnFee {
  const card = cardFor(strategy);
  return card.kind === "generic" || card.fee.kind === "none" ? STATS.genericFee : card.fee;
}

const DrawnContext = createContext<OwnFee | null>(null);

/** The market's own fee as the page read it on the server (`ownFeeOf` in ./registry), null when it read none; for everything under it. */
export function DrawnOwnFee({ value, children }: { value: OwnFee | null; children: ReactNode }) {
  return createElement(DrawnContext.Provider, { value }, children);
}

/**
 * The market's own fee, undefined while its product first reads it and the page drew none; a read again
 * (after a trade, or a lending market's for a newly connected wallet) keeps the last one shown, so the
 * figure never blanks, and a read that fails keeps what is shown, the fee the page drew among it.
 */
export function useMarketOwnFee(market: Market): OwnFee | undefined {
  // A page's strategy never changes, so each page calls the same hook on every render.
  const useOwnFee = PRODUCT_PANELS[market.strategy]?.useOwnFee ?? useNoRead;
  const read = useOwnFee(market);
  const drawn = useContext(DrawnContext);
  const before = lastShown.get(market.address) ?? drawn ?? undefined;
  if (read === undefined) return before;
  const shown = read ?? before ?? cardOwnFee(market.strategy);
  lastShown.set(market.address, shown);
  return shown;
}
