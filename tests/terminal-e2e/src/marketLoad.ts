// A market page as it loads (#417, #425): no part of the page moves once drawn. On hosted, before #417,
// the head's price came from a read the browser made after the first paint, and its one-line placeholder
// grew into the price's one to three lines, so the pair's heading, the stat strip and the trade box
// dropped 20.8 px 0.4 s to 0.9 s after the page was drawn; since #417 the page reads the day on the
// server and draws the price with itself (PIPESCOPE-337). Before #425 three more parts still arrived
// after the first paint: a product's own fee grew the stat strip's row 18 px, the chart drawn in the
// browser moved a phone's trade box down about 300 px, and the trade box's own content shrank 52 px.
import { expect, type Page, type Request } from "@playwright/test";

/**
 * The devnet markets the check opens, each in the recorded fixtures and on hosted: a market of each of
 * our products, Counterflow's, and one with no trade; between them the head's three price shapes.
 */
export const LOAD_MARKETS = [
  // A market with no swap yet, of a strategy with no product panel: "No trade yet, so no price", one line.
  { what: "a market with no trade", market: "3XCi6cGC4QxTSy2u7JWUKihCjXvR3QypRPjkE7xhRJNU" },
  // Devnet's Counterflow market, X at about 0.1 QUOTE: the figure and what it is, two lines.
  { what: "Counterflow's market", market: "FNdAWctSKcRJ5n2AzxpgbqSKxrJbYHLHq7SiRxwGBpGo" },
  // The buy wall AMM's demo market, about 0.0₅9 SOL: the figure, what it is, and the price spelled out, three lines.
  { what: "the buy wall AMM's demo market", market: "7BctWoaSumdxkMBCXxMum59NV5CZJBvC33SCrcGa5CAK" },
  // The tax AMM's demo market (deployments/devnet-demo-tax-amm.json).
  { what: "the tax AMM's demo market", market: "4oPAw2WtnusKZxW8aprTc1Ldk3MyhiQdBeRFmfGhFJ9c" },
  // The lending AMM's demo market (deployments/devnet-demo-lending-amm.json).
  { what: "the lending AMM's demo market", market: "AMJ4eVWMgqc9hZMmKDipbvwU6EQkmAvhUf4F42dNSDuu" },
  // A contained token's home market, a tax AMM market with the containment hook's card (deployments/devnet-demo-containment-hook.json).
  { what: "a contained token's home market", market: "6eqVrhnojqZpW9bZCpYYYRUnxuNUeStTXinNuA6f4yQ3" },
] as const;

/**
 * How long each read the browser makes of the API waits in the test: longer than any page takes to
 * draw, so a part the page waits on in the browser arrives well after its first paint, as on hosted.
 */
const BROWSER_READ_DELAY_MS = 2_000;
/**
 * How long the page must go with no read of the API under way, none starting or answering, before the
 * check reads what moved: longer than the live room waits before it reads the forming candle again
 * after its catch-up (LIVE_CANDLE_REFRESH_MS in terminal-web's config, 1 s), so a read the page has
 * scheduled but not yet made is seen under way, with time left for its answer to be drawn.
 */
const QUIET_MS = 3_000;
/** Less than a device pixel at 2x: a move smaller than this is rounding, not a move. */
const TOLERANCE_PX = 0.5;

type Sample = { at: number; part: string; top: number; left: number; width: number; height: number; busy: string | null };
/** A layout shift as Chromium reports it: when, and what moved, by tag, class and first words. */
type Shift = { at: number; sources: string[] };
type Seen = { samples: Sample[]; shifts: Shift[] };

/** A read the browser makes of the API (the live room's WebSocket is no read: it opens and stays open). */
const isRead = (url: string) => /\/v1\//.test(new URL(url).pathname);
/** The reads each watched page has under way, each request once however many ask the same URL, and when one last started or ended. */
const readsUnderWay = new WeakMap<Page, { requests: Set<Request>; lastChange: number }>();
/**
 * A page drawn on the server and then in the browser differently: React's hydration errors, which a
 * production build reports by number (418 to 425), and after which it draws the page again in the browser.
 */
const HYDRATION_ERROR = /hydrat|react\.dev\/errors\/4(18|19|2[0-5])\b|React error #4(18|19|2[0-5])\b/i;
/** The hydration errors each watched page reported. */
const hydrationErrors = new WeakMap<Page, string[]>();

/**
 * Opens a market's page watching it from before its first paint: each frame, where each part of the
 * page is and how big, once it is drawn, and every layout shift Chromium reports. The parts are the
 * pair's heading, the head's price, each item of the overview (the stat strip, the notices, Canary's
 * card), the chart and its drawing, the trade box and each item in it, the strategy's card and the tabs.
 * Every read the browser makes of the API is held back BROWSER_READ_DELAY_MS, so a page that still waits
 * on one shows it.
 */
export async function openMarketWatchingItLoad(page: Page, market: string): Promise<void> {
  const reading = { requests: new Set<Request>(), lastChange: Date.now() };
  readsUnderWay.set(page, reading);
  const changed = (request: Request, under: boolean) => {
    if (!isRead(request.url())) return;
    if (under) reading.requests.add(request);
    else reading.requests.delete(request);
    reading.lastChange = Date.now();
  };
  const errors: string[] = [];
  hydrationErrors.set(page, errors);
  page.on("console", (m) => m.type() === "error" && HYDRATION_ERROR.test(m.text()) && errors.push(m.text().slice(0, 300)));
  page.on("pageerror", (e) => HYDRATION_ERROR.test(e.message) && errors.push(e.message.slice(0, 300)));
  page.on("request", (r) => changed(r, true));
  page.on("requestfinished", (r) => changed(r, false));
  page.on("requestfailed", (r) => changed(r, false));
  await page.route((url) => isRead(url.href), async (route) => {
    await new Promise((resolve) => setTimeout(resolve, BROWSER_READ_DELAY_MS));
    await route.continue().catch(() => undefined);
  });
  await page.addInitScript(() => {
    const seen: Seen = { samples: [], shifts: [] };
    Object.assign(window, { __load: seen });
    // What a part or a shift's source is, named well enough to find in the page: its tag, its class and its first words.
    const words = (el: Element) => (el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 40);
    const named = (node: Node | null) => (node instanceof Element ? `${node.tagName.toLowerCase()}.${node.className} "${words(node)}"` : (node?.nodeName ?? "?"));
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as (PerformanceEntry & { hadRecentInput: boolean; sources: { node: Node | null; previousRect: DOMRectReadOnly; currentRect: DOMRectReadOnly }[] })[]) {
        if (entry.hadRecentInput) continue;
        seen.shifts.push({ at: entry.startTime, sources: entry.sources.map((s) => `${named(s.node)} from ${s.previousRect.y.toFixed(1)} to ${s.currentRect.y.toFixed(1)}`) });
      }
    }).observe({ type: "layout-shift", buffered: true });
    const section = (labelledBy: (heading: string) => boolean) =>
      [...document.querySelectorAll("section[aria-labelledby]")].find((s) => labelledBy(document.getElementById(s.getAttribute("aria-labelledby")!)?.textContent?.trim() ?? "")) ?? null;
    const tradeBox = () => section((heading) => heading === "Swap");
    // Each element keeps the name it was first seen under, so one that moves is followed, not mistaken for another.
    const names = new WeakMap<Element, string>();
    const nameOf = (el: Element, part: string) => {
      let name = names.get(el);
      if (!name) {
        name = `${part} "${words(el)}"`;
        names.set(el, name);
      }
      return name;
    };
    const parts = (): [string, Element][] => {
      const found: [string, Element | null][] = [
        ["heading", document.querySelector("header h1")],
        ["price", document.querySelector("header [aria-busy]")],
        ["chart", document.querySelector('section[aria-labelledby="panel-price"]')],
        ["trade box", tradeBox()],
        ["strategy card", document.querySelector('section[aria-labelledby="market-strategy"]')],
        ["tabs", document.querySelector('[role="tablist"][aria-label="This market"]')],
      ];
      const items = (parent: Element | null, part: string) => [...(parent?.children ?? [])].map((el): [string, Element] => [nameOf(el, part), el]);
      return [
        ...(found.filter(([, el]) => el) as [string, Element][]),
        ...items(document.querySelector("[data-market-overview]"), "overview item"),
        ...items(document.querySelector('section[aria-labelledby="panel-price"]'), "chart item"),
        ...items(tradeBox(), "trade box item"),
      ];
    };
    const sample = () => {
      const at = performance.now();
      for (const [part, el] of parts()) {
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) continue;
        seen.samples.push({ at, part, top: rect.top + window.scrollY, left: rect.left + window.scrollX, width: rect.width, height: rect.height, busy: el.getAttribute("aria-busy") });
      }
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  await page.goto(`/markets/${market}`);
}

/**
 * After `openMarketWatchingItLoad`: waits until the head's price has loaded, the trade box is drawn and
 * the page has gone QUIET_MS with no read of the API under way, and expects
 * - the head's price drawn with the page, loaded in the first frame it is in;
 * - from the first paint on, no part of the page moving, and the price never changing its size, so it
 *   moves nothing (a part drawn later is first seen where it is drawn);
 * - no layout shift reported by Chromium, which catches whatever else moved in view;
 * - no hydration error: the page the browser takes over is the one the server drew.
 * Since #424 the fonts never swap in after the first paint (src/font-arrival.spec.ts), so nothing here
 * waits for them.
 */
export async function expectNothingMovedAsItLoaded(page: Page): Promise<void> {
  const reading = readsUnderWay.get(page)!;
  await expect(page.locator("header [aria-busy]")).toHaveAttribute("aria-busy", "false");
  await expect(page.getByRole("region", { name: "Swap", exact: true })).toBeVisible();
  await expect
    .poll(() => reading.requests.size === 0 && Date.now() - reading.lastChange >= QUIET_MS, { message: `the browser's reads of the API answered, and none for ${QUIET_MS} ms`, timeout: 60_000 })
    .toBe(true);
  const { samples, shifts } = await page.evaluate(() => (window as unknown as { __load: Seen }).__load);
  const price = samples.filter((s) => s.part === "price");
  expect.soft(price[0]?.busy, "the head's price is drawn with the page, loaded in its first frame").toBe("false");
  for (const part of ["heading", "price", "chart", "trade box", "strategy card", "tabs"]) expect(samples.some((s) => s.part === part), `${part} was drawn`).toBe(true);
  const moves: string[] = [];
  for (const part of new Set(samples.map((s) => s.part))) {
    const mine = samples.filter((s) => s.part === part);
    // Every move, each from where the part last was, and for the price every change of size too.
    let at = mine[0]!;
    for (const sample of mine) {
      const moved = Math.abs(sample.top - at.top) > TOLERANCE_PX || Math.abs(sample.left - at.left) > TOLERANCE_PX;
      const resized = part === "price" && (Math.abs(sample.width - at.width) > TOLERANCE_PX || Math.abs(sample.height - at.height) > TOLERANCE_PX);
      if (!moved && !resized) continue;
      moves.push(`${part} went from ${at.width.toFixed(1)} x ${at.height.toFixed(1)} at (${at.left.toFixed(1)}, ${at.top.toFixed(1)}) to ${sample.width.toFixed(1)} x ${sample.height.toFixed(1)} at (${sample.left.toFixed(1)}, ${sample.top.toFixed(1)}) at ${sample.at.toFixed(0)} ms`);
      at = sample;
    }
  }
  const shown = shifts.map((s) => `${s.at.toFixed(0)} ms: ${s.sources.join("; ")}`);
  expect({ moves, shifts: shown }, "parts of the page that moved once drawn, and the layout shifts Chromium saw").toEqual({ moves: [], shifts: [] });
  expect(hydrationErrors.get(page), "the page the browser took over differed from the one the server drew").toEqual([]);
}
