"use client";

// A market's own fee, which its head and trade box add to Pipeline's and Aviary's (#398,
// PIPESCOPE-324): its product's reading of the market (./registry, `useOwnFee`), or while there is
// none its strategy's card's, a range or words, or for a strategy with no card "not read".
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

/**
 * The market's own fee, undefined while its product first reads it; a read again (after a trade, or a
 * lending market's for a newly connected wallet) keeps the last one shown, so the figure never blanks.
 */
export function useMarketOwnFee(market: Market): OwnFee | undefined {
  // A page's strategy never changes, so each page calls the same hook on every render.
  const useOwnFee = PRODUCT_PANELS[market.strategy]?.useOwnFee ?? useNoRead;
  const read = useOwnFee(market);
  if (read === undefined) return lastShown.get(market.address);
  const shown = read ?? cardOwnFee(market.strategy);
  lastShown.set(market.address, shown);
  return shown;
}
