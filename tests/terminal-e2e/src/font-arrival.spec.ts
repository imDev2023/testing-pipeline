// No text moves when Aviary's fonts arrive (#424), on the home page, a market page and a strategy page, at
// every width and in both themes (the width projects of playwright.config.ts, and of
// playwright.deployed.config.ts on hosted): on a first visit, on a second with the fonts in the cache, and
// on a first visit whose fonts arrive only after the page has been drawn (src/fontArrival.ts).
import { expect, test as base } from "@playwright/test";
import { expectNoTextMovedAsTheFontsArrived, fontFilesFetched, fontsTheTextIsDrawnIn, openWatchingTheFonts, type Visit } from "./fontArrival";
import { readerAddress } from "./reader";

/** The buy wall AMM's devnet demo market and its strategy, in the recorded fixtures and on hosted. */
const MARKET = "7BctWoaSumdxkMBCXxMum59NV5CZJBvC33SCrcGa5CAK";
const STRATEGY = "BmXEmoN2PubGxDFae8BzxKZv4ZPaXULWYVGGLHsZg4V6";

const PAGES = [
  { name: "the home page", path: "/" },
  { name: "a market page", path: `/markets/${MARKET}` },
  { name: "a strategy page", path: `/strategies/${STRATEGY}` },
];

const VISITS: { visit: Visit; title: string }[] = [
  { visit: "first", title: "on a first visit" },
  { visit: "second", title: "on a second visit, its fonts in the cache" },
  { visit: "late", title: "on a first visit whose fonts arrive after the page is drawn" },
];

/**
 * Each test reads the local run's API as a reader of its own (src/reader.ts); on hosted, where Cloudflare
 * refuses a request that brings its own client address, as the project.
 */
const test = base.extend({
  extraHTTPHeaders: async ({ extraHTTPHeaders, baseURL }, use, testInfo) =>
    use(baseURL && new URL(baseURL).hostname === "localhost" ? { ...extraHTTPHeaders, "cf-connecting-ip": readerAddress(testInfo) } : extraHTTPHeaders),
});

for (const { name, path } of PAGES) {
  for (const { visit, title } of VISITS) {
    test(`no text on ${name} moves when the fonts arrive ${title}`, async ({ page }) => {
      await openWatchingTheFonts(page, path, visit);
      await expectNoTextMovedAsTheFontsArrived(page, visit);
      // A font that came late is not swapped in; with the fonts in the cache the page is drawn in Aviary's
      // own. A first visit may be drawn in either, as a loaded machine can miss the block period, so it
      // only notes which.
      const drawnIn = await fontsTheTextIsDrawnIn(page);
      if (visit === "late") expect(drawnIn.ours).toEqual([]);
      else if (visit === "second") {
        // The fonts in the cache are taken from it without asking the server (public/_headers, #440).
        const files = await fontFilesFetched(page);
        expect(files.length, "the page asked for its fonts").toBeGreaterThan(0);
        expect(files.filter((f) => f.bytesOverTheNetwork > 0), "font files asked of the server again").toEqual([]);
        expect(drawnIn).toEqual({ ours: expect.arrayContaining(["Archivo", "JetBrains Mono"]), others: [] });
      } else test.info().annotations.push({ type: "drawn in", description: JSON.stringify(drawnIn) });
    });
  }
}
