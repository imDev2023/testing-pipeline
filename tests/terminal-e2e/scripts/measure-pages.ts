// `node scripts/measure-pages.ts <web URL> <control URL> <path>...`: the Postgres bytes one view of
// each page moves (#279), read from terminal-api's measuring proxy (apps/terminal-api/scripts/
// measure-transfer.ts, whose control port is the second argument). Each page is opened in headless
// Chromium, as a visitor would, waited on until its network is quiet and a few seconds more, and the
// bytes the API's routes moved meanwhile are printed by route. Run it against a local run with no
// other reader: the indexer's jobs are counted apart, under their own consumers.
import { chromium } from "@playwright/test";

type Totals = { byConsumer: Record<string, { bytes: number }> };

const [web, control, ...paths] = process.argv.slice(2);
if (!web || !control || !paths.length) {
  console.error("usage: node scripts/measure-pages.ts <web URL> <control URL> <path>...");
  process.exit(2);
}

const routeBytes = async (): Promise<Record<string, number>> => {
  const totals = (await (await fetch(`${control}/totals`)).json()) as Totals;
  return Object.fromEntries(Object.entries(totals.byConsumer).filter(([name]) => name.startsWith("api:")).map(([name, c]) => [name, c.bytes]));
};

const browser = await chromium.launch();
const results: { path: string; bytes: number; routes: Record<string, number> }[] = [];
try {
  for (const path of paths) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const before = await routeBytes();
    await page.goto(`${web}${path}`, { waitUntil: "networkidle", timeout: 120_000 });
    // The live room's first messages and any read a client component starts after the first paint.
    await page.waitForTimeout(5_000);
    await page.close();
    // A request's database client closes after its response (waitUntil): give it a moment.
    await new Promise((r) => setTimeout(r, 1_000));
    const after = await routeBytes();
    const routes: Record<string, number> = {};
    for (const [name, bytes] of Object.entries(after)) {
      const moved = bytes - (before[name] ?? 0);
      if (moved) routes[name] = moved;
    }
    const bytes = Object.values(routes).reduce((a, b) => a + b, 0);
    results.push({ path, bytes, routes });
    console.log(`${path}: ${bytes} bytes`);
    for (const [name, moved] of Object.entries(routes).sort((a, b) => b[1] - a[1])) console.log(`  ${moved}\t${name}`);
  }
} finally {
  await browser.close();
}
console.log(JSON.stringify(results));
