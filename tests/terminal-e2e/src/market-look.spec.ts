// The market page as #264's newcomer test found it on the redesigned deployment, fixed in #289, checked
// at 1440, 1280, 390 and 360 px in the light and the dark theme: a trade column that scrolled on its own
// and cut off the strategy's card, stats wrapping over two lines, a note centred among left-aligned
// text, Canary's marks in two rows and Trades scrolling sideways on a phone, an axis label under the
// last price's tag, prices in Trades written to two precisions, and words in the trade box a newcomer
// could not read.
import { expect, type Locator, type Page, type TestInfo } from "@playwright/test";
import { test } from "./reader";
import { openCosts, openTab } from "./marketTabs";
import { screenshot } from "./screenshot";
import { CANARY_MARKETS, taxDemoAttestation } from "./canary";
import { expectNothingMovedAsItLoaded, LOAD_MARKETS, openMarketWatchingItLoad } from "./marketLoad";

// The buy wall AMM's demo market, the guide's first trade, where the newcomer met every item: a fee
// range, a day's range, Canary's sixteen marks and a page of trades.
const MARKET = "7BctWoaSumdxkMBCXxMum59NV5CZJBvC33SCrcGa5CAK";

const widthOf = (testInfo: TestInfo) => testInfo.project.use.viewport?.width ?? 1440;
/** The market page has two columns above 1080 px (theme.css), where the trade column stays in view. */
const twoColumns = (testInfo: TestInfo) => widthOf(testInfo) > 1080;
/** Three stats to a row beside the trade box (theme.css, --market-stat-columns, #398), two at 720 px and narrower. */
const phone = (testInfo: TestInfo) => widthOf(testInfo) <= 720;

/** The text of an element as it is drawn, line by line: its characters grouped by the line each overlaps, a smaller unit beside a figure on the figure's line. */
function linesOf(target: Locator): Promise<string[]> {
  return target.evaluate((el) => {
    const lines: { top: number; bottom: number; text: string }[] = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent ?? "";
      for (let i = 0; i < text.length; i++) {
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const rect = range.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) continue;
        const middle = (rect.top + rect.bottom) / 2;
        const line = lines.find((l) => middle > l.top && middle < l.bottom);
        if (line) {
          line.text += text[i];
          line.top = Math.min(line.top, rect.top);
          line.bottom = Math.max(line.bottom, rect.bottom);
        } else lines.push({ top: rect.top, bottom: rect.bottom, text: text[i]! });
      }
    }
    return lines.sort((a, b) => a.top - b.top).map((l) => l.text.replace(/\s+/g, " ").trim()).filter(Boolean);
  });
}

/** The window as the reader sees it, saved beside the page's screenshots for the PR. */
async function viewShot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const body = await page.screenshot({ path: `${import.meta.dirname}/../screenshots/${testInfo.project.name}/${name}.png`, animations: "disabled" });
  await testInfo.attach(name, { body, contentType: "image/png" });
}

/** No label of the chart's price axis is drawn under the last price's tag (#289), as the chart reports what it drew (data-axis). */
async function expectAxisClearOfTag(page: Page): Promise<void> {
  const chart = page.locator("[data-axis]");
  await expect(chart).toBeAttached();
  const axis = JSON.parse((await chart.getAttribute("data-axis"))!) as { tag: number | null; clearance: number; labels: { label: string; y: number | null }[] };
  expect(axis.tag).not.toBeNull();
  expect(axis.labels.filter((l) => l.label !== "").length).toBeGreaterThan(1);
  for (const { label, y } of axis.labels) if (label !== "" && y !== null) expect(Math.abs(y - axis.tag!), label).toBeGreaterThanOrEqual(axis.clearance);
}

/** Where an element is in the window. */
const boxOf = async (target: Locator) => (await target.boundingBox())!;

async function openMarket(page: Page): Promise<void> {
  await page.goto(`/markets/${MARKET}`);
  await expect(page.getByRole("heading", { name: /^Price in .* before fees$/ })).toBeVisible();
  await expect(page.locator("[data-axis]")).toBeAttached();
  await expect(page.getByRole("region", { name: "Trades" }).getByRole("table")).toBeVisible();
  await expect(page.locator("section[aria-labelledby='market-strategy']").getByRole("term").filter({ hasText: /^Markets$/ })).toBeAttached();
  await page.evaluate(() => document.fonts.ready);
}

test("the market page reads as the newcomer test asked: a column that never scrolls on its own, stats on one line, prices to one precision, Trades and Canary's marks inside a phone", async ({ page }, testInfo) => {
  await openMarket(page);
  const tradeBox = page.getByRole("region", { name: "Swap", exact: true });
  const strategyCard = page.locator("section[aria-labelledby='market-strategy']");
  const column = strategyCard.locator("xpath=..");

  await test.step("the trade column never scrolls on its own, stays in view and its foot can be reached", async () => {
    const own = await column.evaluate((el) => ({ overflow: getComputedStyle(el).overflowY, scroll: el.scrollHeight, client: el.clientHeight }));
    expect(own.overflow).toBe("visible");
    expect(own.scroll).toBeLessThanOrEqual(own.client + 1);
    if (!twoColumns(testInfo)) return;
    const view = page.viewportSize()!;
    // The gap the column keeps from the window's edges, as the page reads it (Market.module.css, --aside-gap).
    const gap = await column.evaluate((el) => parseFloat(getComputedStyle(el).getPropertyValue("--aside-gap")));
    expect(gap).toBeGreaterThan(0);
    // At the top of the page the trade box is whole in view beside the stat strip (#398).
    const box = await boxOf(tradeBox);
    expect(box.y).toBeGreaterThanOrEqual(0);
    // Half way down the trades, the column is still in view: its top at the gap, or, taller than the window, its foot.
    await page.getByRole("region", { name: "Trades" }).getByRole("row").nth(10).scrollIntoViewIfNeeded();
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    const held = await boxOf(column);
    const fits = held.height <= view.height - 2 * gap;
    if (fits) expect(Math.round(held.y)).toBe(gap);
    else expect(Math.round(held.y + held.height)).toBe(view.height - gap);
    // Every line of the strategy's card can be read in the window, its last fact included ("Markets 4" was cut off).
    const last = strategyCard.getByRole("definition").last();
    const shown = await boxOf(last);
    expect(shown.y).toBeGreaterThanOrEqual(0);
    expect(shown.y + shown.height).toBeLessThanOrEqual(view.height);
    await viewShot(page, testInfo, "market-289-column-held");
    // Scrolling up a little brings a taller column's top back by as much, up to the gap, without waiting for the top of the page.
    await page.mouse.move(view.width / 3, view.height / 2);
    await page.mouse.wheel(0, -40);
    await expect.poll(async () => Math.round((await boxOf(column)).y)).toBe(fits ? gap : Math.min(gap, Math.round(held.y) + 40));
    await page.evaluate(() => window.scrollTo(0, 0));
  });

  await test.step("every stat keeps its figure to one line where the strip is one row or three, and a range breaks only before 'to'", async () => {
    for (const key of ["liquidity", "volume", "range", "round-trip", "fees", "created"]) {
      const figure = page.locator(`[data-stat="${key}"] dd`).first();
      const lines = await linesOf(figure);
      if (!phone(testInfo)) expect(lines, `${key}: ${lines.join(" / ")}`).toHaveLength(1);
      else if (key === "range" || key === "fees") {
        expect(lines.length, `${key}: ${lines.join(" / ")}`).toBeLessThanOrEqual(2);
        if (lines.length === 2) expect(lines[1], `${key}: ${lines.join(" / ")}`).toMatch(/^to /);
      }
    }
    // A day at one price is that price, never the same price twice.
    const range = (await linesOf(page.locator('[data-stat="range"] dd').first())).join(" ");
    const ends = range.split(" to ");
    if (ends.length === 2) expect(ends[0]).not.toBe(ends[1]);
  });

  await test.step("the trade box's closing line keeps to the box's left edge, in plain words", async () => {
    const closing = tradeBox.getByText(/^Your swap trades with this market alone and is simulated before you sign; /);
    await expect(closing).toBeVisible();
    expect(await closing.evaluate((el) => getComputedStyle(el).textAlign)).toMatch(/^(start|left)$/);
    const left = (await boxOf(closing)).x;
    const slippage = (await boxOf(tradeBox.getByText(/^Slippage you accept/))).x;
    expect(Math.abs(left - slippage)).toBeLessThanOrEqual(1);
    await expect(tradeBox).not.toContainText(/one hop|exact in/);
  });

  await test.step("Trades never scroll sideways in their frame; on a phone a trade is three short lines in two rows of cells, its transaction kept and its trader left to it", async () => {
    await openTab(page, "Trades");
    const trades = page.getByRole("region", { name: "Trades" });
    const frame = trades.getByRole("table").locator("xpath=..");
    const sizes = await frame.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
    expect(sizes.scroll).toBeLessThanOrEqual(sizes.client);
    const rows = trades.locator("tbody tr");
    expect(await rows.count()).toBeGreaterThan(5);
    if (phone(testInfo)) {
      for (const row of (await rows.all()).slice(0, 8)) {
        const tops = await row.locator("td").evaluateAll((cells) => [...new Set(cells.filter((c) => c.getBoundingClientRect().height > 0).map((c) => Math.round(c.getBoundingClientRect().top)))]);
        expect(tops.length).toBeLessThanOrEqual(2);
        await expect(row.locator('[data-cell="tx"] a').first()).toBeVisible();
        await expect(row.locator('[data-cell="trader"]')).toBeHidden();
      }
      await trades.scrollIntoViewIfNeeded();
      await viewShot(page, testInfo, "market-289-trades");
    }
  });

  // Counterflow's wrapped SOL market trades tokens named from another, "Short X", the longest names in the suite (#235); on wide
  // screens its table may scroll in its frame, as any listing whose columns do not fit does (pipescope-screens.md, Tables).
  await test.step("on a phone, Trades of a market with long token names never scroll sideways either", async () => {
    if (!phone(testInfo)) return;
    await page.goto(`/markets/${CANARY_MARKETS.counterflow}`);
    const trades = page.getByRole("region", { name: "Trades" });
    await expect(trades.locator("tbody tr").first()).toBeVisible();
    const sizes = await trades.getByRole("table").locator("xpath=..").evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
    expect(sizes.scroll).toBeLessThanOrEqual(sizes.client);
    await openMarket(page);
  });

  await test.step("every price in Trades is written to four significant figures", async () => {
    const trades = page.getByRole("region", { name: "Trades" });
    // A price cell's text is its column's name for a screen reader, a phone's "price" and the price.
    const prices = await trades.locator('[data-cell="price"]').evaluateAll((cells) => cells.map((c) => (c.textContent ?? "").replace(/^Price/, "").replace(/^price /, "").trim()));
    // Four significant figures: a subscript price's digits, a decimal's digits after its leading zeros, and a whole number's digits up to the zeros that only round it ("12,350").
    const significant = (price: string) => {
      const small = /^0\.0[₀-₉]+(\d+)$/.exec(price);
      if (small) return small[1]!.length;
      const plain = price.replace(/[,MB]/g, "");
      if (!plain.includes(".")) return plain.length > 4 && /^0+$/.test(plain.slice(4)) ? 4 : plain.length;
      return plain.replace(/^0\.0*/, "").replace(".", "").length;
    };
    const written = prices.filter((p) => p !== "not read");
    expect(written.length).toBeGreaterThan(5);
    for (const price of written) expect(significant(price), price).toBe(4);
  });

  await test.step("the chart's axis draws no label under the last price's tag", () => expectAxisClearOfTag(page));

  await page.evaluate(() => window.scrollTo(0, 0));
  await screenshot(page, testInfo, "market-289");

  // Canary's records are stored for six markets in the suite (src/canary.ts): the tax AMM's demo market shows all sixteen marks of the
  // checks about the market as it is; its If an authority acts part has none (CANARY-72).
  await test.step("Canary's marks keep to one line", async () => {
    await page.goto(`/markets/${CANARY_MARKETS.tax_demo}`);
    const marks = page.getByRole("list", { name: "Each check's outcome" }).getByRole("listitem");
    await expect(marks).toHaveCount(16);
    const tops = new Set(await marks.evaluateAll((items) => items.map((li) => Math.round(li.getBoundingClientRect().top))));
    expect([...tops]).toHaveLength(1);
    await page.getByRole("region", { name: "Canary" }).scrollIntoViewIfNeeded();
    await viewShot(page, testInfo, "market-289-canary");
  });

  // The tax demo market's attestation is seeded at its true address (src/canary.ts, #318); the outside builder's market has none.
  await test.step("Canary's card links the market's attestation on-chain, and says nothing of one where none was written", async () => {
    // The card is the region its lead heading names ("Canary: …").
    const card = page.locator('section[aria-labelledby="canary-card-lead"]');
    const link = card.getByRole("link", { name: "Attested on-chain" });
    await expect(link).toHaveAttribute("href", `https://explorer.solana.com/address/${await taxDemoAttestation()}?cluster=devnet`);
    // The seeded attestation holds the recorded run of 23 Nov 2026, so it expired two days later (CANARY-57).
    await expect(card).toContainText(/Attested on-chain as of slot [\d,]+, verifiable without Aviary; it expired on 25 Nov 2026, and no newer run has been attested\./);
    await card.scrollIntoViewIfNeeded();
    await viewShot(page, testInfo, "market-318-attestation");
    await page.goto(`/markets/${CANARY_MARKETS.outside_builder}`);
    await expect(page.locator("#canary-card-lead")).toBeVisible();
    await expect(page.getByRole("link", { name: "Attested on-chain" })).toHaveCount(0);
  });

  // On the hosted deployment the tax demo market's one-minute chart drew its tag "0.0₄1023" over the label "0.0₄102".
  await test.step("the tax demo market's one-minute axis draws no label under its tag", async () => {
    await page.goto(`/markets/${CANARY_MARKETS.tax_demo}?interval=1m`);
    await expectAxisClearOfTag(page);
    await page.getByRole("img", { name: /^Price chart/ }).scrollIntoViewIfNeeded();
    await viewShot(page, testInfo, "market-289-chart-tag");
  });
});

/** The rates a fee's words name, "Pipeline 0.25% + market fee 1% + Aviary 0.5% when paying in SOL or USDC", in basis points, in order. */
const ratesIn = (words: string) => [...words.matchAll(/(\d+(?:\.\d+)?)%/g)].map((m) => Math.round(Number(m[1]) * 100));
/** A figure of one rate or a range, "1.25% to 1.75%", as its two ends in basis points. */
const endsOf = (figure: string): [number, number] => {
  const rates = ratesIn(figure);
  return [rates[0]!, rates.at(-1)!];
};

// #308's newcomer test, the items left for #398: the head's Fees left out the strategy's own fee, so the buy wall's "Fee 1% of
// each swap" and its strategy page's "0.25% + 0.25% to 3%" did not add up with it; and on a laptop the trade box sat below the
// stats, the upgrade notice, Canary's card and the chart.
test("the market page's fees add up from the same parts everywhere, and its trade box is in view on landing at desktop widths (#398)", async ({ page }, testInfo) => {
  await openMarket(page);
  await page.evaluate(() => window.scrollTo(0, 0));
  const tradeBox = page.getByRole("region", { name: "Swap", exact: true });
  // Canary's card, labelled by its lead result once Canary has run the market, else named "Canary" (CanaryCard.tsx).
  const canaryCard = page.locator('section[aria-labelledby="canary-card-lead"], section[aria-label="Canary"]').first();
  const chart = page.locator("section[aria-labelledby='panel-price']");

  await test.step("on a laptop the whole trade box, its button included, is in the first view beside the stat strip, Canary's card still in view; a phone keeps strip, Canary, chart, trade box", async () => {
    const view = page.viewportSize()!;
    const box = await boxOf(tradeBox);
    const button = await boxOf(tradeBox.getByRole("button", { name: "Connect wallet" }));
    const stats = await boxOf(page.locator('[data-stat="fees"]').locator("xpath=ancestor::dl[1]"));
    const canary = await boxOf(canaryCard);
    const drawn = await boxOf(chart);
    if (twoColumns(testInfo)) {
      expect(button.y + button.height, "the trade box's button is in the first view").toBeLessThanOrEqual(view.height);
      expect(Math.abs(box.y - stats.y), "the trade box starts level with the stat strip").toBeLessThanOrEqual(1);
      expect(box.x, "beside it").toBeGreaterThan(stats.x + stats.width);
      expect(canary.y, "Canary's card is in the first view too").toBeLessThan(view.height);
      const notice = page.getByText(/^Upgraded on /);
      if (await notice.count()) expect((await boxOf(notice.first())).y).toBeLessThan(canary.y);
    } else {
      expect(stats.y).toBeLessThan(canary.y);
      expect(canary.y).toBeLessThan(drawn.y);
      expect(drawn.y).toBeLessThan(box.y);
    }
    await viewShot(page, testInfo, "market-398-first-view");
  });

  await test.step("the head's Fees add Pipeline's fee, the market's own and Aviary's, from a sale to a buy paid in SOL, its parts under it", async () => {
    const fees = page.locator('[data-stat="fees"]');
    await expect(fees.locator("dd").nth(1)).toHaveText(/^Pipeline \d+(\.\d+)?% \+ market fee \d+(\.\d+)?% \+ Aviary \d+(\.\d+)?% when paying in SOL or USDC$/);
    const [pipeline, own, aviary] = ratesIn((await fees.locator("dd").nth(1).textContent())!);
    expect(endsOf((await fees.locator("dd").first().textContent())!)).toEqual([pipeline! + own!, pipeline! + own! + aviary!]);

    await test.step("the trade box's line is the same total for the swap shown, a buy paying SOL, and a sale's without Aviary's", async () => {
      const line = page.getByRole("region", { name: "What this swap costs" }).locator("summary");
      await expect(line).toHaveText(new RegExp(`in fees$`));
      expect(ratesIn((await line.textContent())!)).toEqual([pipeline! + own! + aviary!]);
      await openCosts(page);
      await expect(page.getByRole("region", { name: "What this swap costs" }).getByRole("term").filter({ hasText: /^Market fee, / })).toHaveText(`Market fee, ${own! / 100}%`);
      await tradeBox.getByRole("group", { name: "Buy or sell" }).getByRole("button", { name: "Sell" }).click();
      await expect.poll(async () => ratesIn((await line.textContent())!)).toEqual([pipeline! + own!]);
    });

    await test.step("the buy wall's panel says the same market fee", async () => {
      await openTab(page, "Buy wall AMM");
      await expect(page.getByRole("tabpanel").filter({ hasText: "of each swap" }).first()).toContainText(`${own! / 100}% of each swap`);
    });
  });

  await test.step("the strategy page adds the same parts for any of its markets: Pipeline's fee, the markets' own fees and Aviary's", async () => {
    await page.goto("/strategies/BmXEmoN2PubGxDFae8BzxKZv4ZPaXULWYVGGLHsZg4V6");
    const fees = page.locator('[data-stat="fees"]');
    await expect(fees.locator("dd").nth(1)).toHaveText("Pipeline 0.25% + market fee 0.25% to 3% + Aviary 0.5% when paying in SOL or USDC");
    await expect(fees.locator("dd").first()).toHaveText("0.5% to 3.75%");
  });

  await test.step("a tax market adds its buy tax to a buy and its sell tax to a sale, as its Taxes panel shows them", async () => {
    await page.goto(`/markets/${CANARY_MARKETS.tax_demo}`);
    const note = page.locator('[data-stat="fees"] dd').nth(1);
    await expect(note).toHaveText(/^Pipeline 0\.25% \+ buy tax \d+(\.\d+)?% or sell tax \d+(\.\d+)?% \+ Aviary 0\.5% when paying in SOL or USDC$/);
    const [, buy, sell] = ratesIn((await note.textContent())!);
    // The buy tax is paid on a swap paying with the tax side; Aviary's fee on one paying with SOL, whichever side that is.
    const ends = endsOf((await page.locator('[data-stat="fees"] dd').first().textContent())!);
    const sorted = (pair: number[]) => [...pair].sort((a, b) => a - b);
    expect([sorted([25 + buy! + 50, 25 + sell!]), sorted([25 + buy!, 25 + sell! + 50])]).toContainEqual(ends);
    await openTab(page, "Taxes");
    await expect(page.getByRole("tabpanel").filter({ hasText: "Buy tax" }).first()).toContainText(`${buy! / 100}%`);
  });
});

// #417, #425: no part of a market page moves once drawn while the page loads, on a market of each of our
// products, Counterflow's and one with no trade, at every width and in both themes.
for (const { what, market } of LOAD_MARKETS) {
  test(`no part of the market page moves once drawn while it loads: ${what} (#425)`, async ({ page }) => {
    await openMarketWatchingItLoad(page, market);
    await expectNothingMovedAsItLoaded(page);
  });
}
