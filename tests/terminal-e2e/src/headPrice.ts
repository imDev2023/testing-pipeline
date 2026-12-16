// The market page's head price as it loads (#417): no part of the page moves once drawn when the head's
// price arrives. On hosted, before #417, the price came from a read the browser made after the first
// paint, and its one-line placeholder grew into the price's one to three lines, so the pair's heading,
// the stat strip and the trade box dropped 20.8 px 0.4 s to 0.9 s after the page was drawn. Since #417
// the page reads the day on the server and draws the price with itself (PIPESCOPE-332).
import { expect, type Page } from "@playwright/test";

/** The devnet markets of the head's three price shapes, each in the recorded fixtures and on hosted. */
export const PRICE_SHAPES = [
  // A market with no swap yet, of a strategy with no product panel (so the recorded fixtures need no read of its state): "No trade yet, so no price", one line.
  { shape: "no trade", market: "3XCi6cGC4QxTSy2u7JWUKihCjXvR3QypRPjkE7xhRJNU" },
  // Devnet's Counterflow market, X at about 0.1 QUOTE: the figure and what it is, two lines.
  { shape: "a price", market: "FNdAWctSKcRJ5n2AzxpgbqSKxrJbYHLHq7SiRxwGBpGo" },
  // The buy wall AMM's demo market, about 0.0₅9 SOL: the figure, what it is, and the price spelled out, three lines.
  { shape: "a price spelled out", market: "7BctWoaSumdxkMBCXxMum59NV5CZJBvC33SCrcGa5CAK" },
] as const;

/** How long the browser's own reads of a market's day wait in the test: longer than any page takes to draw, so a price the page waits on arrives well after its first paint, as on hosted. */
const DAY_READ_DELAY_MS = 2_000;
/** How long the page is watched after its price and trade box are drawn, for anything still on its way. */
const SETTLE_MS = 2_500;
/** Less than a device pixel at 2x: a move smaller than this is rounding, not a move. */
const TOLERANCE_PX = 0.5;

type Sample = { at: number; part: string; top: number; left: number; width: number; height: number; busy: string | null };
/** A layout shift as Chromium reports it: when, and what moved, by tag, class and first words. */
type Shift = { at: number; sources: string[] };
type Seen = { samples: Sample[]; shifts: Shift[]; fontsAt: number };

/**
 * Opens a market's page watching it from before its first paint: each frame, where the pair's heading,
 * the head's price, the stat strip and the trade box are on the page and how big, once each is drawn,
 * and when Aviary's fonts last finished loading. The browser's reads of the day's hour candles are held
 * back DAY_READ_DELAY_MS, so a page that still waits on one shows it.
 */
export async function openMarketWatchingTheHead(page: Page, market: string): Promise<void> {
  await page.route(/\/v1\/markets\/[^/]+\/candles\?interval=1h&limit=26&/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, DAY_READ_DELAY_MS));
    await route.continue().catch(() => undefined);
  });
  await page.addInitScript(() => {
    const seen: Seen = { samples: [], shifts: [], fontsAt: 0 };
    Object.assign(window, { __head: seen });
    document.fonts.addEventListener("loadingdone", () => (seen.fontsAt = performance.now()));
    // What moved, named well enough to find in the page: its tag, its class and its first words.
    const named = (node: Node | null) => {
      if (!(node instanceof Element)) return node?.nodeName ?? "?";
      return `${node.tagName.toLowerCase()}.${node.className}${node.textContent ? ` "${node.textContent.trim().slice(0, 40)}"` : ""}`;
    };
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as (PerformanceEntry & { sources: { node: Node | null; previousRect: DOMRectReadOnly; currentRect: DOMRectReadOnly }[] })[])
        seen.shifts.push({ at: entry.startTime, sources: entry.sources.map((s) => `${named(s.node)} ${s.previousRect.y.toFixed(1)} to ${s.currentRect.y.toFixed(1)}`) });
    }).observe({ type: "layout-shift", buffered: true });
    const parts: Record<string, () => Element | null> = {
      heading: () => document.querySelector("header h1"),
      price: () => document.querySelector("header [aria-busy]"),
      strip: () => document.querySelector("[data-market-overview]"),
      // The trade box: the section headed "Swap".
      "trade box": () => [...document.querySelectorAll("section[aria-labelledby]")].find((s) => document.getElementById(s.getAttribute("aria-labelledby")!)?.textContent?.trim() === "Swap") ?? null,
    };
    const sample = () => {
      const at = performance.now();
      for (const [part, find] of Object.entries(parts)) {
        const el = find();
        if (!el) continue;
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
 * After `openMarketWatchingTheHead`: waits until the head's price has loaded and the trade box is drawn,
 * watches SETTLE_MS longer, and expects
 * - the price drawn with the page, loaded in the first frame it is in;
 * - from the moment Aviary's fonts have all loaded (until then text is drawn in the fallback fonts,
 *   font-display: swap, which moves text by a pixel or so on every page and is not the price's doing),
 *   the price never changing its place or size, so it moves nothing, and the heading, the price, the
 *   stat strip and, where it stands beside the strip (`tradeBoxBeside`, above 1080 px), the trade box
 *   staying where they were.
 */
export async function expectNothingMovedAsThePriceArrived(page: Page, { tradeBoxBeside }: { tradeBoxBeside: boolean }): Promise<void> {
  await expect(page.locator("header [aria-busy]")).toHaveAttribute("aria-busy", "false");
  await expect(page.getByRole("region", { name: "Swap", exact: true })).toBeVisible();
  await page.waitForTimeout(SETTLE_MS);
  const { samples, shifts, fontsAt } = await page.evaluate(() => (window as unknown as { __head: Seen }).__head);
  const price = samples.filter((s) => s.part === "price");
  expect.soft(price[0]?.busy, "the head's price is drawn with the page, loaded in its first frame").toBe("false");
  const moves: string[] = [];
  for (const part of ["heading", "price", "strip", ...(tradeBoxBeside ? ["trade box"] : [])]) {
    const mine = samples.filter((s) => s.part === part && s.at > fontsAt);
    expect(mine.length, `${part} was drawn after the fonts loaded`).toBeGreaterThan(0);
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
  const shown = moves.length ? shifts.map((s) => `${s.at.toFixed(0)} ms: ${s.sources.join("; ")}`) : [];
  expect(moves, `parts of the page that moved once drawn, the fonts loaded at ${fontsAt.toFixed(0)} ms; the layout shifts Chromium saw:\n${shown.join("\n")}`).toEqual([]);
}
