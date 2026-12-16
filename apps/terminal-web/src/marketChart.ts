// The chart a market page shows (docs/spec/pipescope-screens.md, Market page: Chart and Trades): its
// candle length and which way round its pair is, from the page's address (`?interval`, `?flip=1`), so a
// chart can be linked as it is shown, and the API's read of its candles. The page reads it on the
// server, so the chart is drawn with the page (#425), and MarketLive in the browser when the reader
// picks another length or flips the pair.
import type { Market } from "terminal-api/contract";
import { CHART_INTERVALS, CHART_OPENS_AT } from "./config";

export type ChartInterval = (typeof CHART_INTERVALS)[number];
export type ChartView = { interval: ChartInterval; flipped: boolean };

/** The candle length the page's address asks for (`?interval`): an unknown one is the one the chart opens at. */
export const chartIntervalOf = (value: string | null): ChartInterval => (CHART_INTERVALS.includes(value as ChartInterval) ? (value as ChartInterval) : CHART_OPENS_AT);

/** The chart the page's address asks for: its length, and the pair the other way round with `?flip=1`. */
export function chartViewOf(params: { get(name: string): string | null }): ChartView {
  return { interval: chartIntervalOf(params.get("interval")), flipped: params.get("flip") === "1" };
}

/** The chart's pair: the market's, or the other way round when flipped. */
export function chartPair(market: Pick<Market, "base_mint" | "quote_mint">, flipped: boolean): { base: string; quote: string } {
  return flipped ? { base: market.quote_mint, quote: market.base_mint } : { base: market.base_mint, quote: market.quote_mint };
}

/** The API's read of the chart's candles; MarketLive writes the same path out in place, and the market page's load check (tests/terminal-e2e/src/marketLoad.ts) fails when the two differ. */
export function chartPath(market: Pick<Market, "address" | "base_mint" | "quote_mint">, { interval, flipped }: ChartView): string {
  const pair = chartPair(market, flipped);
  return `/v1/markets/${market.address}/candles?interval=${interval}&base=${pair.base}&quote=${pair.quote}`;
}
