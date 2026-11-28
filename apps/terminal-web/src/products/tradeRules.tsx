"use client";

// What a strategy's own rules add to the trade box (#235), keyed by its program through the products'
// registry: the directions that may fix their output, a note under a balance where the balance is not
// what it stands for, and a hook to read the product's state again after a swap. A market of any
// other strategy has none, and its trade box stays exact in.
import { createContext, useContext, type ReactNode } from "react";

export type TradeRules = {
  /** Whether a swap paying `pay` for `receive` may fix what arrives instead of what leaves. */
  exactOut(pay: string, receive: string): boolean;
  /** A note under the wallet's balance of `mint`, where the balance is not what it stands for; null for none. */
  balanceNote(mint: string): ReactNode | null;
  /** Called once a swap through the box has landed. */
  onTraded(): void;
};

const TradeRulesContext = createContext<TradeRules | null>(null);

export const TradeRulesProvider = TradeRulesContext.Provider;

/** The trade rules of the market on this page, or null when its strategy has none. */
export const useTradeRules = (): TradeRules | null => useContext(TradeRulesContext);
