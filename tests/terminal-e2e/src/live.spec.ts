// Live updates (docs/spec/pipescope-architecture.md, Indexer "Live source" and Live rooms;
// docs/spec/pipescope-screens.md, "What the prototype did not show"): with the market page open, a
// swap sent by a script appears in Trades, in the forming candle and on the feed's row within seconds;
// a page that reconnects after missing trades shows them all, once; and the indexer's socket is open
// only while someone watches. src/live.ts says how a swap lands under each E2E_RPC.
import { mkdirSync, writeFileSync } from "node:fs";
import { expect, type Page } from "@playwright/test";
import { test } from "./reader";
import { CANDLES, SHARED_ANSWERS, VOLUME_WINDOW_SECONDS } from "terminal-api/config";
import { Candles, LiveMessage, Market, TradesPage } from "terminal-api/contract";
import { createDb, trades as tradesTable } from "terminal-db";
import { rebuildCandles, writtenCandles } from "terminal-indexer";
import { landSwap, LIVE_MARKET } from "./live";
import { API, RPC_MODE } from "./target";

type Live = { open: boolean; rooms: string[]; closesAt: string | null; changedAt: string | null; reason: string | null };
const live = async (): Promise<Live> => ((await (await fetch(`${API}/v1/indexer`)).json()) as { live: Live }).live;
const api = async <T>(path: string, parse: (body: unknown) => T): Promise<T> => parse(await (await fetch(`${API}${path}`)).json());

/** A row of Trades, by its transaction. */
const tradeRows = (page: Page, signature: string) => page.getByRole("region", { name: "Trades" }).getByRole("row").filter({ has: page.locator(`a[title="${signature}"]`) });
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** A time as the pages write it: "23 Nov 2026, 12:15 UTC". */
const utc = (iso: string) => {
  const d = new Date(iso);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${two(d.getUTCHours())}:${two(d.getUTCMinutes())} UTC`;
};
const swapCount = (page: Page) => page.getByText(/^Built from Pipeline's swap events on this market: [\d,]+ swaps? so far\./);

/**
 * The page's WebSockets, counted, and a switch that sends every new one to an address with no room,
 * so a test can take the page off its room while trades land.
 */
async function controlLiveRooms(page: Page) {
  await page.addInitScript(() => {
    const Native = window.WebSocket;
    const opened: WebSocket[] = [];
    const control = { blocked: false, opened, drop: () => opened.forEach((s) => s.close()) };
    (window as unknown as { __live: typeof control }).__live = control;
    window.WebSocket = class extends Native {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(control.blocked ? String(url).replace("/v1/live/", "/v1/no-live-room/") : url, protocols);
        opened.push(this);
      }
    };
  });
}

type Indexer = { reconciledAt: string | null; lastError: string | null; live: Live };
const indexer = async (): Promise<Indexer> => (await (await fetch(`${API}/v1/indexer`)).json()) as Indexer;

/**
 * Runs `shown`, the wait for a landed swap's row, and records where the time went (#252), whether or
 * not the row came in time: from `sending` until `landSwap` resolved, the swap confirmed and its slot read (`landed`), until the API first
 * served it, and until the page showed it, and whether a reconciliation that finished in between
 * brought it rather than the live socket. It goes into the test's annotations and into
 * test-results/live-latency.json, which a run's report keeps.
 */
async function timed(signature: string, sending: number, shown: () => Promise<void>) {
  // A missed row waits up to a minute more for the API, to record whether the swap was indexed at all.
  test.setTimeout(test.info().timeout + 60_000);
  const landed = Date.now();
  const before = await indexer();
  let served: number | null = null;
  let stop = false;
  const polling = (async () => {
    while (!stop && served === null) {
      const { trades } = await api(`/v1/markets/${LIVE_MARKET}/trades?limit=10`, (b) => TradesPage.parse(b));
      if (trades.some((t) => t.signature === signature)) served = Date.now();
      else await new Promise((done) => setTimeout(done, 200));
    }
  })().catch(() => undefined);
  let row: number | null = null;
  try {
    await shown();
    row = Date.now();
  } finally {
    // The API's answer may still be on its way when the row is shown: a few seconds more for it.
    await Promise.race([polling, new Promise((done) => setTimeout(done, row === null ? 60_000 : 5_000))]);
    stop = true;
    // The record never hides the test's own failure: a record that cannot be made is skipped.
    await record(before).catch((e: unknown) => console.error("the live latency record could not be made", e));
  }

  async function record(before: Indexer) {
    const after = await indexer();
    const reconciled = after.reconciledAt !== before.reconciledAt ? Date.parse(after.reconciledAt!) : null;
    const timing = {
      signature,
      mode: RPC_MODE,
      at: new Date(landed).toISOString(),
      confirm_ms: landed - sending,
      api_ms: served === null ? null : served - landed,
      row_ms: row === null ? null : row - landed,
      // A reconciliation that finished after the swap landed and no later than the API served it brought the swap there.
      by_reconciliation: served !== null && reconciled !== null && reconciled >= landed && reconciled <= served + 1_000,
      socket: { before: before.live, after: after.live },
      indexer_error: after.lastError,
    };
    test.info().annotations.push({ type: "live latency", description: JSON.stringify(timing) });
    mkdirSync(test.info().project.outputDir, { recursive: true });
    writeFileSync(`${test.info().project.outputDir}/live-latency.json`, `${JSON.stringify(timing, null, 2)}\n`);
  }
}

test.describe.configure({ mode: "serial" });

test("a swap sent by a script appears in Trades, in the forming candle and on the feed's row within seconds", async ({ page, context }) => {
  const feed = await context.newPage();
  // Every update of this market the feed's room sends the feed page.
  const feedUpdates: number[] = [];
  feed.on("websocket", (socket) =>
    socket.on("framereceived", ({ payload }) => {
      const message = LiveMessage.safeParse(JSON.parse(String(payload)));
      if (message.success && message.data.events.some((e) => e.type === "market" && e.market.address === LIVE_MARKET)) feedUpdates.push(Date.now());
    }),
  );
  await feed.goto("/");
  const feedRow = feed.getByRole("region", { name: "Markets" }).getByRole("row").filter({ has: feed.locator(`a[href="/markets/${LIVE_MARKET}"]`) });
  // On live devnet the market, created on 2026-11-23, is past the newest 50 (187 markets on 2026-12-08): the feed shows 50 more until its row is there.
  await expect(feed.getByRole("region", { name: "Markets" }).getByRole("row").nth(1)).toBeVisible();
  for (let more = 0; (await feedRow.count()) === 0 && more < 20; more++) {
    const rows = await feed.getByRole("region", { name: "Markets" }).getByRole("row").count();
    await feed.getByRole("button", { name: "Show 50 more markets" }).click();
    await expect(feed.getByRole("region", { name: "Markets" }).getByRole("row")).not.toHaveCount(rows);
  }
  await expect(feedRow).toBeVisible();

  await page.goto(`/markets/${LIVE_MARKET}`);
  await expect(page.getByRole("region", { name: "Trades" }).getByRole("table")).toBeVisible();
  await expect(swapCount(page)).toBeVisible();
  const before = await api(`/v1/markets/${LIVE_MARKET}`, (b) => Market.parse(b));
  const swapsBefore = (await api(`/v1/markets/${LIVE_MARKET}/candles?interval=15m`, (b) => Candles.parse(b))).trade_count;
  await expect(swapCount(page)).toContainText(`${swapsBefore.toLocaleString("en-US")} swap`);

  // Both pages have joined their rooms, so the indexer holds its socket.
  await expect.poll(live).toMatchObject({ open: true, rooms: expect.arrayContaining(["feed", `market:${LIVE_MARKET}`]) });

  const updatesBefore = feedUpdates.length;
  const sending = Date.now();
  const { signature } = await landSwap("live");

  // Trades: at the top, within seconds; how long each step took goes into the test's results (#252).
  await timed(signature, sending, () => expect(tradeRows(page, signature)).toHaveCount(1, { timeout: 20_000 }));
  await expect(page.getByRole("region", { name: "Trades" }).getByRole("row").nth(1)).toContainText("Buy");
  await expect(page.getByRole("region", { name: "Trades" }).getByRole("row").nth(1).locator(`a[title="${signature}"]`)).toBeVisible();

  // The forming candle: the chart's latest candle is the API's, the swap in it.
  await expect(swapCount(page)).toContainText(`${(swapsBefore + 1).toLocaleString("en-US")} swap`, { timeout: 10_000 });
  const forming = (await api(`/v1/markets/${LIVE_MARKET}/candles?interval=15m`, (b) => Candles.parse(b))).candles.at(-1)!;
  // The chart's legend: Open, High, Low and Close together, never another line that says "open" and "closed" (#250's closed forms).
  const legend = page.locator("p").filter({ hasText: "Open" }).filter({ hasText: "High" }).filter({ hasText: "Low" }).filter({ hasText: "Close" }).locator("span");
  await expect(legend.first()).toHaveText(utc(forming.start));
  await expect(legend.last()).toHaveText(`${forming.trades} ${forming.trades === 1 ? "trade" : "trades"}`);

  // The feed's row: its room sent the market again, and the row counts the swap in its last 24
  // hours if it landed within them. The API counts from its own clock, so a recorded swap (CI's
  // fixtures) leaves the window a day after its recording and is then rightly not counted.
  await expect.poll(() => feedUpdates.length, { timeout: 10_000 }).toBeGreaterThan(updatesBefore);
  const { trades: [landed] } = await api(`/v1/markets/${LIVE_MARKET}/trades?limit=1`, (b) => TradesPage.parse(b));
  expect(landed?.signature).toBe(signature);
  const inWindow = Date.parse(landed!.block_time!) >= Date.now() - VOLUME_WINDOW_SECONDS * 1000;
  // The market's answer is shared (#283): the indexer keeps the view it read for the rooms after the swap as
  // its copy, which reaches every reader within an isolate's hold. `before` may be a copy read up to its
  // period earlier, its 24 hours anchored then, so the swap's view is checked against the trades in the
  // 24 hours now, not against `before` plus one.
  let after = before;
  await expect
    .poll(async () => JSON.stringify((after = await api(`/v1/markets/${LIVE_MARKET}`, (b) => Market.parse(b)))) !== JSON.stringify(before), {
      timeout: (SHARED_ANSWERS.isolateSeconds + 10) * 1000,
    })
    .toBe(true);
  const recent = await api(`/v1/markets/${LIVE_MARKET}/trades?limit=200`, (b) => TradesPage.parse(b));
  const inDay = recent.trades.filter((t) => t.block_time !== null && Date.parse(t.block_time) >= Date.now() - VOLUME_WINDOW_SECONDS * 1000).length;
  // A swap can leave the 24 hours in the seconds between the two reads.
  expect(Math.abs(after.stats_24h.trades - inDay), `${after.stats_24h.trades} trades in the market's 24 hours, ${inDay} listed`).toBeLessThanOrEqual(1);
  if (inWindow) expect(after.stats_24h.trades).toBeGreaterThan(0);
  const trades = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "trade" : "trades"}`;
  await expect(feedRow).toContainText(after.stats_24h.trades === 0 ? "none" : trades(after.stats_24h.trades), { timeout: 10_000 });
  // The head takes the market as the room sent it with the swap, never reading the shared answer again.
  if (after.stats_24h.trades > 0) await expect(page.locator('[data-stat="volume"]').first()).toContainText(trades(after.stats_24h.trades), { timeout: 10_000 });
});

test("a page that reconnects after missing trades shows them all, once", async ({ page }) => {
  await controlLiveRooms(page);
  await page.goto(`/markets/${LIVE_MARKET}`);
  await expect(page.getByRole("region", { name: "Trades" }).getByRole("table")).toBeVisible();
  await expect.poll(live).toMatchObject({ rooms: expect.arrayContaining([`market:${LIVE_MARKET}`]) });

  // Off its room, the page misses a swap, which the indexer still takes.
  await page.evaluate(() => {
    const control = (window as unknown as { __live: { blocked: boolean; drop: () => void } }).__live;
    control.blocked = true;
    control.drop();
  });
  const { signature } = await landSwap("missed");
  await expect.poll(async () => (await api(`/v1/markets/${LIVE_MARKET}/trades?limit=5`, (b) => TradesPage.parse(b))).trades.some((t) => t.signature === signature), { timeout: 20_000 }).toBe(true);
  await expect(tradeRows(page, signature)).toHaveCount(0);

  // Back on its room, it resyncs from the last trade it saw.
  await page.evaluate(() => void ((window as unknown as { __live: { blocked: boolean } }).__live.blocked = false));
  await expect(tradeRows(page, signature)).toHaveCount(1, { timeout: 30_000 });
  // Each trade once: every transaction link in the table names a different signature.
  const signatures = await page.getByRole("region", { name: "Trades" }).locator('a[href*="/tx/"]').evaluateAll((links) => links.map((a) => a.getAttribute("title")));
  expect(signatures).toContain(signature);
  expect(new Set(signatures).size).toBe(signatures.length);
});

test("the indexer's socket stays open while a page watches and starts its 3-minute close when the last one leaves", async ({ page }) => {
  await page.goto(`/markets/${LIVE_MARKET}`);
  await expect.poll(live).toMatchObject({ open: true, rooms: expect.arrayContaining([`market:${LIVE_MARKET}`]), closesAt: null });
  await page.goto("/devnet");
  const left = Date.now();
  await expect.poll(async () => (await live()).rooms, { timeout: 30_000 }).toEqual([]);
  const { open, closesAt } = await live();
  expect(open).toBe(true);
  expect(Date.parse(closesAt!) - left).toBeGreaterThan(170_000);
  expect(Date.parse(closesAt!) - left).toBeLessThan(190_000);
});

test("a rebuild of every candle from trades equals the candles folded live", async () => {
  const { db, close } = createDb(process.env.DATABASE_URL!);
  try {
    const pairs = await db.selectDistinct({ market: tradesTable.market, input: tradesTable.inputMint, output: tradesTable.outputMint }).from(tradesTable);
    const seen = new Set<string>();
    for (const { market, input, output } of pairs) {
      const key = [market, ...[input, output].sort()].join(":");
      if (seen.has(key)) continue;
      seen.add(key);
      for (const { seconds, keepDays } of CANDLES) {
        // Candles past their retention may have been dropped by the daily job; the rest are kept forever.
        const kept = (c: { start: number }) => keepDays === null || c.start >= Date.now() / 1000 - keepDays * 86_400 + 3_600;
        const written = (await writtenCandles(db, market, [input, output], seconds)).filter(kept);
        expect((await rebuildCandles(db, market, [input, output], seconds)).filter(kept), `${key} ${seconds}s`).toEqual(written);
      }
    }
    expect(seen.has([LIVE_MARKET, ...["So11111111111111111111111111111111111111112", (await api(`/v1/markets/${LIVE_MARKET}`, (b) => Market.parse(b))).base_mint].sort()].join(":"))).toBe(true);
  } finally {
    await close();
  }
});
