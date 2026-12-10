// `node scripts/count-words.ts <web URL> [--compare before.json] [--out after.json] [--dump dir] [path...]`:
// the words visible on each Aviary page at 1440 px (#308), so a cut in its copy can be measured before
// and after.
//
// Each page is opened in headless Chromium at 1440 x 900 in the light theme, waited on until its
// network is quiet (or 20 s, since the live room keeps a socket open) and a few seconds more, and the
// text a visitor can see is read from `document.body.innerText`, which leaves out hidden elements,
// closed tabs and closed details; a closed menu counts only its chosen option, and text kept for screen
// readers only is left out. Words are counted as src/wordCount.ts says. Two counts are kept:
// every word on the page, and the words outside tables (`prose`), since a table's rows are data that
// grows with the market (the feed's markets, a market's trades) rather than copy.
// With --dump <dir>, each page's visible text is written there too, one file a page.
// With --compare, each page is printed beside its counts in an earlier run's JSON, with the change.
// With no paths, the default set below is measured: home, the feed's Strategies tab, a market page and
// a strategy page for each of our products and two of Pipeline's own, and every other page.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";
import { countWords, wordChange } from "../src/wordCount.ts";

type Count = { path: string; words: number; prose: number; tokens: number };

const DEFAULT_PATHS = [
  "/",
  "/?tab=strategies",
  // Markets: the tax AMM's, the buy wall AMM's, the lending AMM's and the single-use example's demo
  // markets (deployments/devnet-demo-*.json), and one of Pipeline's UBC curves.
  "/markets/4oPAw2WtnusKZxW8aprTc1Ldk3MyhiQdBeRFmfGhFJ9c",
  "/markets/7BctWoaSumdxkMBCXxMum59NV5CZJBvC33SCrcGa5CAK",
  "/markets/5kH9btnjERok6J9vUiKLVVvairUNnuicuWYKXNCMi1dc",
  "/markets/3TNXT3XY8AQhUmqvrV7dDQgWtFFMB7nkmWx89LGa4BW1",
  "/markets/EDdmaxYGUUtCEwfgeoX9hVwA8hcgw6q2D8AEcazxveYR",
  // Strategies: the tax AMM, the buy wall AMM, the lending AMM, the single-use example, Pipeline's
  // UBC and Counterflow (deployments/devnet.json and the feed's Strategies tab).
  "/strategies/J4sA9oSJKgJukRid3ZzuYppHtUT8gu1psW57J9xonW9t",
  "/strategies/BmXEmoN2PubGxDFae8BzxKZv4ZPaXULWYVGGLHsZg4V6",
  "/strategies/Ewbh5n8pSFuq1ebQkLajDEFjXbX44m3ngPxznfjH1KtG",
  "/strategies/Be4trfNGcoMLtGdskcGBR63N2GF1tVEncWDK11xegRXx",
  "/strategies/ETrmUegraeyB7B6fXBfANmV7w9aEwM3wUEUzFHqo5zAb",
  "/strategies/9jd6k8HQkcU2jxe2AcTZVLDGccbo3S8Py6e6E6Aee7QP",
  "/create",
  "/wallet",
  "/keeper",
  "/search",
  "/guide",
  "/guide/strategies",
  "/fees",
  "/devnet",
  "/single-use",
  "/api",
];

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const value = args[i + 1];
  args.splice(i, 2);
  return value;
};
const compare = flag("--compare");
const out = flag("--out");
const dump = flag("--dump");
const [given0, ...given] = args;
const web = given0?.replace(/\/+$/, "");
if (!web) {
  console.error("usage: node scripts/count-words.ts <web URL> [--compare before.json] [--out after.json] [--dump dir] [path...]");
  process.exit(2);
}
const paths = given.length ? given : DEFAULT_PATHS;
const before = new Map<string, Count>(
  compare ? (JSON.parse(readFileSync(compare, "utf8")) as Count[]).map((c) => [c.path, c]) : [],
);

if (dump) mkdirSync(dump, { recursive: true });
const column = (n: number | string, width = 6) => String(n).padStart(width);
const browser = await chromium.launch();
const results: Count[] = [];
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
  console.log(`${column("words")} ${column("prose")} ${column("tokens")}  page`);
  for (const path of paths) {
    const page = await context.newPage();
    const response = await page.goto(`${web}${path}`, { waitUntil: "load", timeout: 120_000 });
    // A page that is not there (a demo market recreated at a new address) would count as a cut.
    if (!response?.ok()) throw new Error(`${path} answered ${response?.status() ?? "nothing"}: measure only pages that exist`);
    await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => undefined);
    // Client components' reads that start after the first paint (the market page's panels, the feed).
    await page.waitForTimeout(4_000);
    const { text, tables } = await page.evaluate(() => {
      // A closed menu shows only its chosen option, though innerText carries all of them.
      for (const select of document.querySelectorAll("select")) {
        for (const option of [...select.options]) if (!option.selected) option.remove();
      }
      // Text kept for screen readers only (clipped to nothing, or a 1 px box) is not visible either.
      for (const el of document.querySelectorAll<HTMLElement>("body *")) {
        const style = getComputedStyle(el);
        const box = el.getBoundingClientRect();
        if (style.clipPath === "inset(50%)" || (box.width <= 1 && box.height <= 1 && style.overflow === "hidden")) el.remove();
      }
      return {
        text: document.body.innerText,
        // Only tables drawn: a hidden one's innerText is its whole text, which the body's never counted.
        tables: [...document.querySelectorAll("table")].filter((t) => t.getClientRects().length > 0).map((t) => t.innerText).join("\n"),
      };
    });
    await page.close();
    if (dump) writeFileSync(`${dump}/${path.replace(/[^a-z0-9]+/gi, "_").replace(/^_|_$/g, "") || "home"}.txt`, text);
    const all = countWords(text);
    const count = { path, words: all.words, prose: all.words - countWords(tables).words, tokens: all.tokens };
    results.push(count);
    const was = before.get(path);
    const change = was ? `  (was ${was.words} ${wordChange(count.words, was.words)}, prose ${was.prose} ${wordChange(count.prose, was.prose)})` : "";
    console.log(`${column(count.words)} ${column(count.prose)} ${column(count.tokens)}  ${path}${change}`);
  }
} finally {
  await browser.close();
}
const sum = (key: "words" | "prose", of: (c: Count) => Count | undefined = (c) => c) =>
  results.reduce((a, c) => a + (of(c)?.[key] ?? 0), 0);
const was = (c: Count) => before.get(c.path);
const totals = before.size
  ? `  (was ${sum("words", was)} ${wordChange(sum("words"), sum("words", was))}, prose ${sum("prose", was)} ${wordChange(sum("prose"), sum("prose", was))})`
  : "";
console.log(`${column(sum("words"))} ${column(sum("prose"))} ${column("")}  in all${totals}`);
if (out) writeFileSync(out, `${JSON.stringify(results, null, 2)}\n`);
