// The market page's server reads (#417, PIPESCOPE-337; #425): the day's hour candles and the fee rates,
// read with the page so its price is drawn with it, and since #425 the chart, the first page of trades
// and a product's own fee, so nothing moves when they arrive; each is given MARKET_PAGE_READ_MS at
// most, so a slow answer never holds the page, and the browser then reads it after the paint.
import { afterEach, describe, expect, it, vi } from "vitest";
import { CHART_OPENS_AT, MARKET_PAGE_READ_MS, MARKET_TRADES_SHOWN } from "@/config";
import { chartPath, chartViewOf } from "@/marketChart";
import { buyWallOwnFee } from "@/products/ownFeeOf";
import { BUY_WALL, DEMO, demoRead } from "./fixtures/buyWall";

const MARKET = { address: "7BctWoaSumdxkMBCXxMum59NV5CZJBvC33SCrcGa5CAK", base: "9qTA6qhsFwpvDvqMmiQifnQK53ijsoFXYLpH2fJembd7", quote: "So11111111111111111111111111111111111111112" };
const CANDLES = {
  market: MARKET.address,
  interval: "1h",
  seconds: 3600,
  base_mint: MARKET.base,
  quote_mint: MARKET.quote,
  trade_count: 1,
  candles: [{ start: "2026-12-16T03:00:00.000Z", open: "0.00001", high: "0.00001", low: "0.00001", close: "0.00001", volume_base: "1", volume_quote: "1", trades: 1 }],
};
const answer = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
/** An API that never answers: the read waits until its own deadline gives up. */
const silent = vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_, reject) => init.signal?.addEventListener("abort", () => reject(init.signal!.reason))));

async function reads() {
  vi.resetModules();
  return await import("@/serverReads");
}

describe("the market head's server reads", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("read the day in the market's own pair, with when it was read", async () => {
    const fetch = vi.fn(async () => answer(CANDLES));
    vi.stubGlobal("fetch", fetch);
    const before = Date.now();
    const day = await (await reads()).readMarketDay(MARKET.address, MARKET.base, MARKET.quote);
    expect(String((fetch.mock.calls[0] as unknown[])[0])).toMatch(new RegExp(`/v1/markets/${MARKET.address}/candles\\?interval=1h&limit=26&base=${MARKET.base}&quote=${MARKET.quote}$`));
    expect(day).toEqual({ ok: true, value: { candles: CANDLES.candles, seconds: 3600, at: expect.any(Number) } });
    expect(day.ok && day.value.at).toBeGreaterThanOrEqual(before);
  });

  it("give up on a slow answer, so the page is drawn without them", async () => {
    vi.stubGlobal("fetch", silent);
    const { readMarketDay, readMarketHeadFees } = await reads();
    const started = Date.now();
    const [day, fees] = await Promise.all([readMarketDay(MARKET.address, MARKET.base, MARKET.quote), readMarketHeadFees()]);
    expect(day.ok).toBe(false);
    expect(fees.ok).toBe(false);
    expect(Date.now() - started).toBeLessThan(MARKET_PAGE_READ_MS + 1_000);
    expect(MARKET_PAGE_READ_MS).toBeLessThanOrEqual(2_000);
  });
});

describe("the market page's chart, trades and own fee, read with it (#425)", () => {
  afterEach(() => vi.unstubAllGlobals());
  const market = { address: MARKET.address, base_mint: MARKET.base, quote_mint: MARKET.quote };
  const TRADES = { trades: [], next: null };
  const urlOf = (fetch: ReturnType<typeof vi.fn>, call = 0) => String((fetch.mock.calls[call] as unknown[])[0]);

  it("read the chart the page's address asks for: its length and which way round", () => {
    expect(chartViewOf(new URLSearchParams(""))).toEqual({ interval: CHART_OPENS_AT, flipped: false });
    expect(chartViewOf(new URLSearchParams("interval=1h&flip=1"))).toEqual({ interval: "1h", flipped: true });
    expect(chartViewOf(new URLSearchParams("interval=7y&flip=yes"))).toEqual({ interval: CHART_OPENS_AT, flipped: false });
    expect(chartPath(market, { interval: "1h", flipped: false })).toBe(`/v1/markets/${MARKET.address}/candles?interval=1h&base=${MARKET.base}&quote=${MARKET.quote}`);
    expect(chartPath(market, { interval: "1h", flipped: true })).toBe(`/v1/markets/${MARKET.address}/candles?interval=1h&base=${MARKET.quote}&quote=${MARKET.base}`);
  });

  it("read the chart's candles and its count of swaps, under the path they answer", async () => {
    const fetch = vi.fn(async () => answer({ ...CANDLES, interval: "15m", seconds: 900 }));
    vi.stubGlobal("fetch", fetch);
    const path = chartPath(market, { interval: "15m", flipped: false });
    const chart = await (await reads()).readMarketChart(path);
    expect(urlOf(fetch)).toMatch(new RegExp(`${path.replace(/[?]/g, "\\?")}$`));
    expect(chart).toEqual({ ok: true, value: { path, candles: CANDLES.candles, tradeCount: 1 } });
  });

  it("read the first page of trades as the Trades tab shows it", async () => {
    const fetch = vi.fn(async () => answer(TRADES));
    vi.stubGlobal("fetch", fetch);
    const trades = await (await reads()).readMarketTrades(MARKET.address);
    expect(urlOf(fetch)).toMatch(new RegExp(`/v1/markets/${MARKET.address}/trades\\?limit=${MARKET_TRADES_SHOWN}$`));
    expect(trades).toEqual({ ok: true, value: TRADES });
  });

  it("read a product market's own fee from its state alone, and no other market's", async () => {
    const fetch = vi.fn(async () => answer({ ...demoRead, accounts: demoRead.accounts.slice(0, 1) }));
    vi.stubGlobal("fetch", fetch);
    const { readMarketOwnFee } = await reads();
    expect(await readMarketOwnFee(DEMO.market, BUY_WALL)).toEqual(buyWallOwnFee(demoRead));
    expect(urlOf(fetch)).toMatch(new RegExp(`/v1/markets/${DEMO.market}/state$`));
    expect(await readMarketOwnFee(MARKET.address, "TestPane1111111111111111111111111111111111")).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("give up on a slow answer, so the page is drawn without them", async () => {
    vi.stubGlobal("fetch", silent);
    const { readMarketChart, readMarketTrades, readMarketOwnFee } = await reads();
    const started = Date.now();
    const [chart, trades, fee] = await Promise.all([readMarketChart(chartPath(market, { interval: "15m", flipped: false })), readMarketTrades(MARKET.address), readMarketOwnFee(DEMO.market, BUY_WALL)]);
    expect(chart.ok).toBe(false);
    expect(trades.ok).toBe(false);
    expect(fee).toBeNull();
    expect(Date.now() - started).toBeLessThan(MARKET_PAGE_READ_MS + 1_000);
  });
});
