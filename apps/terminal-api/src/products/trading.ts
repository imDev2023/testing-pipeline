// What a strategy's own rules change in Aviary's trading path, keyed by its program (#235): which
// directions take a fixed output, which quotes are priced at a second of the clock, the least slippage
// such a quote needs, and the strategy's own words for its refusals. Every other strategy keeps
// Aviary's defaults: exact in only, a quote not tied to the clock, and Aviary's own sentences.
import type { Rpc, SolanaRpcApi } from "@solana/kit";
import type { Failure } from "../contract";
import type { TradeMarket } from "../trading/market";
import { COUNTERFLOW } from "./counterflow/config";
import { counterflowSentence } from "./counterflow/refusals";
import { counterflowTrading } from "./counterflow/trading";

export type TradeContext = {
  /** Why Aviary quotes and builds no swap on this market at all, or null when it may. */
  refusal: string | null;
  /** Whether a swap from mint index `input` to `output` may fix its output; a refusal's sentence when it may not. */
  exactOut(input: number, output: number): { ok: true } | { ok: false; sentence: string };
  /** Whether the strategy prices this direction at the second of the cluster's clock it runs at. */
  clocked(input: number, output: number): boolean;
  /** The least slippage, in basis points, a swap in this direction is built with. */
  minSlippageBps(input: number, output: number): number;
  /** The strategy's own sentence for a failure of a trade paying with mint index `input` (null when unknown), or null to keep Aviary's. */
  explain(failure: Failure, trade: { input: number | null }): string | null;
};

export type ProductTrading = {
  /** Reads what the rules need for one quote or swap, with the integrator fee's rate on a payment in `inputMint`. */
  read(rpc: Rpc<SolanaRpcApi>, market: TradeMarket, options: { integratorBps: (mint: string) => number }): Promise<TradeContext>;
};

const EXACT_IN_ONLY = "Aviary trades this market with a fixed input amount only.";

/** Aviary's defaults, for every strategy no product module names. */
export const DEFAULT_TRADE_CONTEXT: TradeContext = {
  refusal: null,
  exactOut: () => ({ ok: false, sentence: EXACT_IN_ONLY }),
  clocked: () => false,
  minSlippageBps: () => 0,
  explain: () => null,
};

export const PRODUCT_TRADING: Readonly<Record<string, ProductTrading>> = {
  [COUNTERFLOW.program]: counterflowTrading,
};

/** The trading rules of `market`'s strategy, read for this quote or swap. */
export async function tradeContext(rpc: Rpc<SolanaRpcApi>, market: TradeMarket, options: { integratorBps: (mint: string) => number }): Promise<TradeContext> {
  const product = PRODUCT_TRADING[market.view.strategyProgram];
  return product ? product.read(rpc, market, options) : DEFAULT_TRADE_CONTEXT;
}

/**
 * The strategy's own words for a failure of a transaction that already landed, where no state was read
 * with it: the market's recorded `supports_exact_out` is all the context there is.
 */
export function landedExplain(strategy: string | null, supportsExactOut: boolean | null): ((failure: Failure) => string | null) | undefined {
  if (strategy !== COUNTERFLOW.program) return undefined;
  return (failure) => counterflowSentence(failure, { supportsExactOut: supportsExactOut ?? false, capacityLeft: null, inputToken: null });
}
