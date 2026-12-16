// Text as Aviary's fonts arrive (#424): no text on a page moves when its typefaces finish loading. Until
// #424, theme.css declared Archivo, Literata and JetBrains Mono with font-display: swap and nothing
// preloaded them, so every page was drawn in the fallback fonts first and its text moved by 0.6 to 3.8 px,
// and a right-aligned price 8.7 px sideways, when the fonts arrived (#417's measure on the market page).
//
// The watch starts before the page's first paint: each frame, where every element holding text is and how
// big it is, and when each of Aviary's fonts finished loading. A page is watched three ways:
// - `first`: a first visit, nothing in the browser's cache;
// - `second`: the same page opened again, its fonts in the cache;
// - `late`: a first visit whose fonts are held back until the page has been drawn and has stood still,
//   as on a slow connection, then let through.
import { expect, type Page, type Route } from "@playwright/test";

export type Visit = "first" | "second" | "late";

/** Less than a device pixel at 2x: a change smaller than this is rounding, not a move. */
const TOLERANCE_PX = 0.5;
/**
 * The frames that a font's arrival moves text in: a typeface finished loading is drawn in the next frame
 * or two, so a move from FONT_WINDOW_BEFORE_MS before a font finished to FONT_WINDOW_AFTER_MS after it
 * is the font's doing (the font-loaded event can be dispatched just after the frame that used the font).
 */
const FONT_WINDOW_BEFORE_MS = 20;
const FONT_WINDOW_AFTER_MS = 150;
/** How long the page must stand still, nothing on it moving, before a held font is let through. */
const STILL_MS = 1_000;
/** How long the page is watched after its fonts have arrived. */
const WATCH_AFTER_FONTS_MS = 1_500;

/** A move, and whether text was added, removed or changed in the same frame (the page was updated). */
type Move = { at: number; what: string; from: string; to: string; updated: boolean };
type Watch = { frames: number; firstFrameAt: number; lastMoveAt: number; fontsAt: number[]; moves: Move[] };

/** Every request for one of Aviary's font files. */
const FONT_FILE = /\.woff2(\?.*)?$/;

/**
 * Installs the watch on `page` for the next document it opens: every frame, each element drawn with text
 * of its own, where it is on the page and how big; a move is any change of place or size of an element
 * whose text stayed the same (an element whose text changed was updated, not moved by a font).
 */
async function installWatch(page: Page): Promise<void> {
  await page.addInitScript(
    ({ tolerance }) => {
      const watch: Watch = { frames: 0, firstFrameAt: 0, lastMoveAt: 0, fontsAt: [], moves: [] };
      Object.assign(window, { __fontWatch: watch });
      document.fonts.addEventListener("loadingdone", () => watch.fontsAt.push(performance.now()));
      const named = (el: Element) => `${el.tagName.toLowerCase()}${el.className && typeof el.className === "string" ? `.${el.className.split(" ")[0]}` : ""} "${(el.textContent ?? "").trim().slice(0, 40)}"`;
      const box = (r: { left: number; top: number; width: number; height: number }) => `${r.width.toFixed(1)} x ${r.height.toFixed(1)} at (${r.left.toFixed(1)}, ${r.top.toFixed(1)})`;
      let last = new Map<Element, { left: number; top: number; width: number; height: number; text: string }>();
      const sample = () => {
        const at = performance.now();
        const now = new Map<Element, { left: number; top: number; width: number; height: number; text: string }>();
        if (document.body) {
          for (const el of document.body.querySelectorAll("*")) {
            if (![...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim())) continue;
            const rect = el.getBoundingClientRect();
            if (rect.width === 0 && rect.height === 0) continue;
            now.set(el, { left: rect.left + window.scrollX, top: rect.top + window.scrollY, width: rect.width, height: rect.height, text: el.textContent ?? "" });
          }
        }
        if (now.size > 0) {
          if (watch.frames === 0) watch.firstFrameAt = at;
          watch.frames += 1;
          // The page was updated in this frame: text added, taken away or changed.
          let updated = [...now.keys()].some((el) => !last.has(el));
          const moves: Omit<Move, "updated">[] = [];
          for (const [el, was] of last) {
            const is = now.get(el);
            if (!is || is.text !== was.text) {
              updated = true;
              continue;
            }
            const moved = Math.abs(is.left - was.left) > tolerance || Math.abs(is.top - was.top) > tolerance;
            const resized = Math.abs(is.width - was.width) > tolerance || Math.abs(is.height - was.height) > tolerance;
            if (moved || resized) moves.push({ at, what: named(el), from: box(was), to: box(is) });
          }
          for (const move of moves) watch.moves.push({ ...move, updated });
          // A value that only changes its text (a clock, an age) moves nothing, so the page can still stand still.
          if (moves.length > 0) watch.lastMoveAt = at;
        }
        last = now;
        requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    },
    { tolerance: TOLERANCE_PX },
  );
}

const read = (page: Page) => page.evaluate(() => (window as unknown as { __fontWatch: Watch }).__fontWatch);

/**
 * Opens `path` as `visit` says, watching it from before its first paint, and returns once its fonts have
 * arrived and it has been watched WATCH_AFTER_FONTS_MS longer.
 */
export async function openWatchingTheFonts(page: Page, path: string, visit: Visit): Promise<void> {
  if (visit === "second") {
    // The first visit puts the fonts in the browser's cache; the watch is on the second.
    await page.goto(path);
    await page.evaluate(() => document.fonts.ready);
  }
  const held: Route[] = [];
  let holding = visit === "late";
  if (visit === "late") await page.route(FONT_FILE, (route) => (holding ? void held.push(route) : route.continue()));
  await installWatch(page);
  await page.goto(path, { waitUntil: "commit" });
  if (visit === "late") {
    // Drawn, and standing still: nothing moved for STILL_MS, with the fonts still on their way.
    await page.waitForFunction(
      (still) => {
        const watch = (window as unknown as { __fontWatch: Watch }).__fontWatch;
        return watch.frames > 0 && performance.now() - Math.max(watch.lastMoveAt, watch.firstFrameAt) > still;
      },
      STILL_MS,
      { timeout: 45_000, polling: 100 },
    );
    expect(held.length, "the page asked for its fonts before it stood still").toBeGreaterThan(0);
    holding = false;
    await page.evaluate(() => ((window as unknown as { __fontsLetThrough: number }).__fontsLetThrough = performance.now()));
    for (const route of held.splice(0)) await route.continue().catch(() => undefined);
  }
  // Loaded, its preloaded fonts with it, before the fonts are waited for: right after the navigation
  // commits, no stylesheet has declared a font yet and document.fonts.ready settles at once, so a page
  // slow to paint was read before its first frame (#440).
  await page.waitForLoadState("load");
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(WATCH_AFTER_FONTS_MS);
}

/**
 * The font files the page asked for, each with the bytes it took over the network (Resource Timing's
 * transferSize, which the fonts give since they are on the page's own origin): 0 for a file the browser
 * took from its cache without asking the server, the size of the answer's headers for one it asked again
 * (a 304), and the whole file for one it fetched.
 */
export async function fontFilesFetched(page: Page): Promise<{ file: string; bytesOverTheNetwork: number }[]> {
  return page.evaluate(
    (pattern) =>
      performance
        .getEntriesByType("resource")
        .filter((entry) => new RegExp(pattern).test(entry.name))
        .map((entry) => ({ file: entry.name.split("/").pop()!, bytesOverTheNetwork: (entry as PerformanceResourceTiming).transferSize })),
    FONT_FILE.source,
  );
}

/**
 * After `openWatchingTheFonts`: expects that no text moved when the fonts arrived. For a `late` visit,
 * nothing may move once the held fonts are let through; otherwise nothing may move in the frames around
 * the moment each font finished loading. Either way a frame that also updated the page's text (content
 * streamed in or read by the browser, which moves what follows it) is no font's doing and is let be.
 */
export async function expectNoTextMovedAsTheFontsArrived(page: Page, visit: Visit): Promise<void> {
  const watch = await read(page);
  expect(watch.frames, "the page was drawn while it was watched").toBeGreaterThan(0);
  let byFonts: Move[];
  if (visit === "late") {
    const letThrough = await page.evaluate(() => (window as unknown as { __fontsLetThrough: number }).__fontsLetThrough);
    byFonts = watch.moves.filter((m) => !m.updated && m.at >= letThrough);
  } else {
    // A frame that also added, took away or changed text moved what follows the update; a font's arrival changes no text.
    byFonts = watch.moves.filter((m) => !m.updated && watch.fontsAt.some((t) => m.at >= t - FONT_WINDOW_BEFORE_MS && m.at <= t + FONT_WINDOW_AFTER_MS));
  }
  const shown = byFonts.slice(0, 20).map((m) => `${m.at.toFixed(0)} ms: ${m.what} went from ${m.from} to ${m.to}`);
  expect(
    shown,
    `text that moved as the fonts arrived (${byFonts.length} moves; first frame at ${watch.firstFrameAt.toFixed(0)} ms, fonts loaded at ${watch.fontsAt.map((t) => t.toFixed(0)).join(", ") || "none"} ms)`,
  ).toEqual([]);
}

/** Aviary's typefaces as the platform names them: each named instance of Archivo's axes ("Archivo SemiBold"), Literata's and JetBrains Mono's. */
const OURS = /^(Archivo|Literata|JetBrains Mono)\b/;

/**
 * The fonts Chromium drew the page's text in, as its DevTools protocol reports them for each element with
 * text of its own: Aviary's, by family, and the others an element's words were drawn in wholly, with its
 * first words (a glyph that Aviary's cut of a font leaves out, such as an arrow, is drawn from the next
 * font in line, which is not counted). With font-display: optional, a font is used from
 * the page's first paint or not at all in that page view.
 */
export async function fontsTheTextIsDrawnIn(page: Page): Promise<{ ours: string[]; others: string[] }> {
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("DOM.enable");
    await cdp.send("CSS.enable");
    const { root } = await cdp.send("DOM.getDocument", { depth: -1 });
    const { nodeIds } = await cdp.send("DOM.querySelectorAll", { nodeId: root.nodeId, selector: "body *" });
    const ours = new Set<string>();
    const others = new Map<string, string>();
    for (const nodeId of nodeIds) {
      const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId }).catch(() => ({ fonts: [] }));
      if (fonts.length === 0) continue;
      const mine = fonts.filter(({ familyName }) => OURS.test(familyName));
      for (const { familyName } of mine) ours.add(familyName.match(OURS)![1]!);
      if (mine.length > 0) continue;
      const { outerHTML } = await cdp.send("DOM.getOuterHTML", { nodeId });
      const text = outerHTML.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
      // A mark with no letter or figure, such as "▼", is a glyph left out of Aviary's cut.
      if (!/[\p{L}\p{N}]/u.test(text)) continue;
      for (const { familyName } of fonts) if (!others.has(familyName)) others.set(familyName, text.slice(0, 60));
    }
    return { ours: [...ours].sort(), others: [...others].map(([family, text]) => `${family}: "${text}"`) };
  } finally {
    await cdp.detach();
  }
}
