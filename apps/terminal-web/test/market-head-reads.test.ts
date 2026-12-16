// The market page's head reads on the server (#417, PIPESCOPE-334): the day's hour candles and the fee
// rates, read with the page so its price is drawn with it, each given MARKET_HEAD_READ_MS at most, so a
// slow answer never holds the page; the browser then reads them after the paint, as before #417.
import { afterEach, describe, expect, it, vi } from "vitest";
import { MARKET_HEAD_READ_MS } from "@/config";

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
    expect(Date.now() - started).toBeLessThan(MARKET_HEAD_READ_MS + 1_000);
    expect(MARKET_HEAD_READ_MS).toBeLessThanOrEqual(2_000);
  });
});
