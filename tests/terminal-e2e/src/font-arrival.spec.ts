// No text moves when Aviary's fonts arrive (#424), on the home page, a market page and a strategy page, at
// every width and in both themes (the width projects of playwright.config.ts, and of
// playwright.deployed.config.ts on hosted): on a first visit, on a second with the fonts in the cache, and
// on a first visit whose fonts arrive only after the page has been drawn (src/fontArrival.ts).
import { expect, test as base } from "@playwright/test";
import { expectNoTextMovedAsTheFontsArrived, fontsTheTextIsDrawnIn, openWatchingTheFonts, type Visit } from "./fontArrival";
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
      // Drawn in Aviary's own fonts when they were there in time; a font that came late is not swapped in.
      const drawnIn = await fontsTheTextIsDrawnIn(page);
      if (visit === "late") expect(drawnIn.ours).toEqual([]);
      else expect(drawnIn).toEqual({ ours: expect.arrayContaining(["Archivo", "JetBrains Mono"]), others: [] });
    });
  }
}
