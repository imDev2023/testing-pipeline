// Price direction (PIPESCOPE-74, docs/spec/pipescope-screens.md, "Price direction"): which mint a
// price is quoted in, worked out here once and returned with every market and trade, so the pages
// and the Telegram bot never work it out themselves and cannot disagree.
import { QUOTE_MINT_ORDER } from "./config";
import { COUNTERFLOW } from "./products/counterflow/config";

/**
 * Strategies whose mints have roles by their place in the market (#235, PIPESCOPE-183): a Counterflow
 * market's QUOTE is mint 0, its X mint 1 and its BEAR mint 2, read from the market and never from a launch
 * page, so its price is X's in QUOTE and each trade is quoted in the earlier of its two mints.
 */
const BY_PLACE = new Set<string>([COUNTERFLOW.program]);

/** The quote mint among `candidates`: the first of the quote mint order present, else the one latest in the market's own order. */
function quoteAmong(candidates: readonly string[], marketOrder: readonly string[]): string {
  const preferred = QUOTE_MINT_ORDER.find((mint) => candidates.includes(mint));
  if (preferred) return preferred;
  return [...candidates].sort((a, b) => marketOrder.indexOf(a) - marketOrder.indexOf(b)).at(-1)!;
}

/** A market's default pair: its quote mint by the rule over all its mints, and its first other mint as the base. */
export function marketPair(mints: readonly string[], strategy?: string): { quote: string; base: string } {
  if (strategy && BY_PLACE.has(strategy) && mints.length >= 2) return { quote: mints[0]!, base: mints[1]! };
  const quote = quoteAmong(mints, mints);
  return { quote, base: mints.find((mint) => mint !== quote)! };
}

/**
 * A trade's pair, by the rule over its two mints, and its side: a buy of the base when the trader
 * paid in the quote mint, a sell when they received it.
 */
export function tradePair(marketMints: readonly string[], input: string, output: string, strategy?: string): { quote: string; base: string; side: "buy" | "sell" } {
  const quote = strategy && BY_PLACE.has(strategy) ? (marketMints.indexOf(input) < marketMints.indexOf(output) ? input : output) : quoteAmong([input, output], marketMints);
  return quote === input ? { quote, base: output, side: "buy" } : { quote, base: input, side: "sell" };
}

/** The strategies whose markets have a mint that shorts another (`shortOf`): Counterflow's. */
export const SHORTING_STRATEGIES: readonly string[] = [COUNTERFLOW.program];

/** The mint the mint at `index` shorts by the market's roles: a Counterflow market's BEAR shorts its X; null for any other. */
export function shortOf(strategy: string, mints: readonly string[], index: number): string | null {
  if (!SHORTING_STRATEGIES.includes(strategy) || mints.length !== 3 || index !== COUNTERFLOW.bearMintIndex) return null;
  return mints[COUNTERFLOW.xMintIndex]!;
}
