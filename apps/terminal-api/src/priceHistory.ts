// A market's last 24 hours of price, for the feed's sparkline and change (#262; PRICE_24H in
// ./config): read from the chart's own hour candles, so the line and the chart never disagree, for a
// page of markets in one query.
import { and, eq, inArray, lt, sql } from "drizzle-orm";
import { candles, type Db } from "terminal-db";
import { pairOrder } from "terminal-indexer";
import { PRICE_24H } from "./config";
import type { Market } from "./contract";
import { decimalOf } from "./prices";

/** A market's pair and its mints' decimals, as its view knows them. */
export type PricedPair = { market: string; base: string; quote: string; baseDecimals: number | null; quoteDecimals: number | null };

/** A price kept as an amount of the quote mint for one of the base mint, both in smallest units. */
type Units = { quote: bigint; base: bigint };

const pow10 = (n: number) => 10n ** BigInt(n);

/** The price in tokens, written to the sparkline's digits. */
const written = (p: Units, { baseDecimals, quoteDecimals }: PricedPair): string | null =>
  baseDecimals === null || quoteDecimals === null ? null : decimalOf(p.quote * pow10(baseDecimals), p.base * pow10(quoteDecimals), PRICE_24H.significantDigits);

/** The change in percent from `from` to `to`, signed, written to the sparkline's digits; decimals cancel. */
export function changePercent(from: Units, to: Units): string {
  // (to / from - 1) * 100, with each price a quote amount over a base amount.
  const numerator = (to.quote * from.base - to.base * from.quote) * 100n;
  const denominator = to.base * from.quote;
  if (numerator === 0n) return "0";
  const size = decimalOf(numerator < 0n ? -numerator : numerator, denominator, PRICE_24H.significantDigits);
  return numerator < 0n ? `-${size}` : size;
}

/** Each market's `price_24h` at `nowSeconds`, by market. */
export async function priceHistories(database: Db, pairs: readonly PricedPair[], nowSeconds: number): Promise<Map<string, Market["price_24h"]>> {
  const { candleSeconds, hours } = PRICE_24H;
  const firstStart = Math.floor(nowSeconds / candleSeconds) * candleSeconds - (hours - 1) * candleSeconds;
  const none = (): Market["price_24h"] => ({ points: Array<string | null>(hours).fill(null), change_pct: null });
  const out = new Map(pairs.map((p) => [p.market, none()]));
  if (!pairs.length) return out;
  const addresses = pairs.map((p) => p.market);
  const columns = { market: candles.market, mintA: candles.mintA, mintB: candles.mintB, start: candles.start, openA: candles.openA, openB: candles.openB, closeA: candles.closeA, closeB: candles.closeB };
  const ofPages = and(inArray(candles.market, addresses), eq(candles.seconds, candleSeconds));
  const [within, before] = await Promise.all([
    database.select(columns).from(candles).where(and(ofPages, sql`${candles.start} >= ${BigInt(firstStart)}`)),
    // The last candle of each pair before the window: the price carried in.
    database
      .selectDistinctOn([candles.market, candles.mintA, candles.mintB], columns)
      .from(candles)
      .where(and(ofPages, lt(candles.start, BigInt(firstStart))))
      .orderBy(candles.market, candles.mintA, candles.mintB, sql`${candles.start} desc`),
  ]);
  for (const pair of pairs) {
    const [mintA, mintB] = pairOrder(pair.base, pair.quote);
    const quoteIsA = mintA === pair.quote;
    const units = (a: string, b: string): Units => (quoteIsA ? { quote: BigInt(a), base: BigInt(b) } : { quote: BigInt(b), base: BigInt(a) });
    const ofPair = (r: (typeof within)[number]) => r.market === pair.market && r.mintA === mintA && r.mintB === mintB;
    const carried = before.find(ofPair);
    const byStart = new Map(within.filter(ofPair).map((r) => [Number(r.start), r]));
    let last: Units | null = carried ? units(carried.closeA, carried.closeB) : null;
    let opened: Units | null = last;
    const points: (string | null)[] = [];
    for (let i = 0; i < hours; i++) {
      const c = byStart.get(firstStart + i * candleSeconds);
      if (c) {
        opened ??= units(c.openA, c.openB);
        last = units(c.closeA, c.closeB);
      }
      points.push(last && written(last, pair));
    }
    out.set(pair.market, { points, change_pct: byStart.size && opened && last ? changePercent(opened, last) : null });
  }
  return out;
}
