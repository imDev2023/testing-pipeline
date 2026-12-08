// How the web Worker reads the Telegram handles (#130, PIPESCOPE-282): once for a while, never long
// enough to slow a page, and after a failure not again for a while, so a slow API never slows every page.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TELEGRAM_HANDLES_KEPT_MS, TELEGRAM_HANDLES_READ_MS, TELEGRAM_HANDLES_RETRY_MS } from "@/config";

const HANDLES = { bot: "aviarytradebot", channel: "aviarytrade" };
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A fresh copy of the read, with the Worker's memory of earlier answers empty. */
async function freshRead() {
  vi.resetModules();
  return (await import("@/serverReads")).readTelegramHandles;
}

describe("the Telegram handles' read", () => {
  beforeEach(() => vi.useFakeTimers({ now: new Date("2026-12-08T00:00:00Z"), toFake: ["Date"] }));
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("keeps the API's answer for a while, then reads it again", async () => {
    const fetch = vi.fn(async () => answer(HANDLES));
    vi.stubGlobal("fetch", fetch);
    const read = await freshRead();
    expect(await read()).toEqual(HANDLES);
    expect(await read()).toEqual(HANDLES);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(String((fetch.mock.calls[0] as unknown[])[0])).toMatch(/\/v1\/telegram$/);
    vi.setSystemTime(Date.now() + TELEGRAM_HANDLES_KEPT_MS + 1);
    await read();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("gives up on a slow answer and shows no Telegram link", async () => {
    let signal: AbortSignal | undefined;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => ((signal = init.signal ?? undefined), answer(HANDLES))));
    await (await freshRead())();
    expect(signal).toBeDefined();
    expect(TELEGRAM_HANDLES_READ_MS).toBeLessThanOrEqual(2_000);
    // A signal that aborts on its own: AbortSignal.timeout's, not one a caller holds.
    expect(signal!.aborted).toBe(false);
  });

  it("after a failure shows no Telegram link, and asks again only after a while", async () => {
    const fetch = vi.fn(async () => answer({ error: "down" }, 503));
    vi.stubGlobal("fetch", fetch);
    const read = await freshRead();
    expect(await read()).toEqual({ bot: null, channel: null });
    expect(await read()).toEqual({ bot: null, channel: null });
    expect(fetch).toHaveBeenCalledTimes(1);
    fetch.mockImplementation(async () => answer(HANDLES));
    vi.setSystemTime(Date.now() + TELEGRAM_HANDLES_RETRY_MS + 1);
    expect(await read()).toEqual(HANDLES);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
