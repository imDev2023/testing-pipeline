// A market's last 24 hours as the market page's head says them (#263, the approved mock-up's head and
// stat strip): the last trade's price, how it changed over the day and the day's range, worked out
// from the API's hour candles of the market's own pair (GET /v1/markets/{market}/candles, newest
// last), which hold only hours with swaps. The day is every hour that overlaps the last 24 hours, so
// every trade the API's rolling 24-hour volume counts (`stats_24h`) is inside the day's range.
import type { Candle, Market } from "terminal-api/contract";

/** How many of the newest hour candles the head reads: the day's 25 at most (24 hours overlap 25 hour candles), and the one before them, whose close is the price the day started at. */
export const DAY_CANDLES = 26;

/** The API's read of a market's day: its newest DAY_CANDLES hour candles, in its own pair. */
export function dayPath(market: Pick<Market, "address" | "base_mint" | "quote_mint">): string {
  return `/v1/markets/${market.address}/candles?interval=1h&limit=${DAY_CANDLES}&base=${market.base_mint}&quote=${market.quote_mint}`;
}

/** The hour candles as read, and when: the day is the 24 hours before that read. */
export type Day = { candles: Candle[]; seconds: number; at: number };
const DAY_MS = 24 * 3_600_000;

export type DayFigures = {
  /** The last trade's price, before fees; null before any swap. */
  price: number | null;
  /**
   * The change to that price: from the last price before the day, or, for a market whose first trade
   * is in the day, from that trade's; null before any swap.
   */
  change: { ratio: number; since: "day" | "first trade" } | null;
  /** The lowest and highest prices the day's swaps went through; null with no swap in the day. */
  range: { low: number; high: number } | null;
};

export function dayFigures(candles: readonly Candle[], seconds: number, now: number): DayFigures {
  const last = candles.at(-1);
  if (!last) return { price: null, change: null, range: null };
  const length = seconds * 1000;
  const dayStarts = now - DAY_MS;
  const inDay = candles.filter((c) => Date.parse(c.start) + length > dayStarts);
  const before = candles.filter((c) => Date.parse(c.start) + length <= dayStarts).at(-1);
  const price = Number(last.close);
  const change = before ? { ratio: price / Number(before.close) - 1, since: "day" as const } : { ratio: price / Number(inDay[0]!.open) - 1, since: "first trade" as const };
  const range = inDay.length ? { low: Math.min(...inDay.map((c) => Number(c.low))), high: Math.max(...inDay.map((c) => Number(c.high))) } : null;
  return { price, change, range };
}
