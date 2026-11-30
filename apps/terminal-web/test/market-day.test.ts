// A market's last 24 hours as the market page's head says them (#263): the last trade's price, its
// change over the day and the day's range, from the API's hour candles, newest last.
import { describe, expect, it } from "vitest";
import type { Candle } from "terminal-api/contract";
import { dayFigures } from "@/marketDay";

const HOUR = 3_600_000;
const NOW = Date.parse("2026-11-29T12:30:00Z");
/** An hour candle `hoursAgo` hours before the hour now forming. */
const candle = (hoursAgo: number, open: number, high: number, low: number, close: number): Candle => ({
  start: new Date(Date.parse("2026-11-29T12:00:00Z") - hoursAgo * HOUR).toISOString(),
  open: String(open),
  high: String(high),
  low: String(low),
  close: String(close),
  volume_base: "1",
  volume_quote: "1",
  trades: 1,
});

describe("a market's day", () => {
  it("changes from the last price before the day to the last trade's, and ranges over the day's candles", () => {
    const day = dayFigures([candle(30, 1, 1, 1, 2), candle(20, 2, 3, 1.5, 2.5), candle(0, 2.5, 2.6, 2.4, 2.2)], 3600, NOW);
    expect(day).toEqual({ price: 2.2, change: { ratio: 2.2 / 2 - 1, since: "day" }, range: { low: 1.5, high: 3 } });
  });

  it("counts every hour that overlaps the last 24 hours, so a trade the day's volume counts is in its range, and nothing earlier", () => {
    // At 12:30 the day starts at 12:30 yesterday: the hour from 12:00 yesterday overlaps it, the one from 11:00 does not.
    const day = dayFigures([candle(25, 1, 9, 0.1, 4), candle(24, 4, 5, 3, 5)], 3600, NOW);
    expect(day.change).toEqual({ ratio: 5 / 4 - 1, since: "day" });
    expect(day.range).toEqual({ low: 3, high: 5 });
  });

  it("with no trade in the day, has no range and no change: the price stands as it was", () => {
    expect(dayFigures([candle(40, 1, 1, 1, 1), candle(30, 1, 2, 1, 2)], 3600, NOW)).toEqual({ price: 2, change: { ratio: 0, since: "day" }, range: null });
  });

  it("for a market whose first trade is in the day, changes from that trade's price", () => {
    expect(dayFigures([candle(5, 2, 2, 2, 2), candle(1, 2, 3, 2, 3)], 3600, NOW).change).toEqual({ ratio: 0.5, since: "first trade" });
  });

  it("with no trades at all, has nothing to say", () => {
    expect(dayFigures([], 3600, NOW)).toEqual({ price: null, change: null, range: null });
  });
});
