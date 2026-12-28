// How the shell behaves (docs/spec/pipescope-screens.md, "Colour and theme" and "On every page"):
// the theme follows the device and the footer overrides it, every colour and typeface comes from
// theme.css, panels load and fail on their own, and the "nothing there" page names the address; and
// "This is wrong" under an explanation reaches the owner's reports list (#127).
import { execFileSync } from "node:child_process";
import { expect, type Locator, type Page } from "@playwright/test";
import { and, desc, eq } from "drizzle-orm";
import { createDb, programVersions, strategyIdls } from "terminal-db";
import { test } from "./reader";
import { MarketLaunch, MarketsPage, StrategiesList, StrategyExplanation, StrategyVersions } from "terminal-api/contract";
import { BUILT_BY } from "../../../apps/terminal-web/src/brand";
import { EXPLAINED_STRATEGY } from "./explanation";
import { KEEPER_SIGNATURE, postKeeperHeartbeat, seedKeeperRecords, TEST_KEEPER_WALLET } from "./keeper";
import { API } from "./target";
import { LOAD_MARKETS } from "./marketLoad";
import { expectNoTradePanel, openTab } from "./marketTabs";

/** The strategies whose metadata gives no name that Aviary names from a published source (PIPESCOPE-208, #253, #275). */
const NAMED_BY_AVIARY: Record<string, string> = {
  ETrmUegraeyB7B6fXBfANmV7w9aEwM3wUEUzFHqo5zAb: "Pipeline UBC",
  yRptCdde1du1JYR2DcNFtLC1fkp5Asd6rE3XSvZoUFx: "Pipeline's example constant-product pool",
  "4ajWF6Y3wsxXUbvvaEu7ZcA2RosB1YfaXcqot8kguwJD": "Pool4",
  "2TmcmquxnCB8AHoLmLJFYxZnVQdm9pREMEsmHqByQq7G": "Gacha curve",
  "4scUVyL9JbLjvkppBk8PYNGRPMCQfp7ppdBFkthDYPLA": "Launch curve",
  "4LHmX6x7xgB2eNeuRsuF3U3huhFoyfYeddRLzsBwzvPc": "Perp-backed curve",
};

// The theme's own values (docs/spec/pipescope-screens.md, "Colour and theme"), as the browser computes them.
const PAPER = { light: "rgb(244, 246, 249)", dark: "rgb(10, 15, 26)" };
const AUTHOR = { light: "rgb(122, 43, 140)", dark: "rgb(221, 169, 236)" };

const paper = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);

test.describe("a launch cancelled while its page is open (#457)", () => {
  // A refunding curve's market in the recorded fixtures, its launch read answered as a cancelled one's: devnet's
  // cancelled launch is newer than the recording, and the deployed suite opens that one itself. The curve is
  // of 1.4's layout, which Pipeline UBC 1.5 strands (#471), so the stand-in is answered as one 1.5 still reads.
  const MARKET = "89abfmksRM6SGH58Ffp2CJTQgMgFRyeRY53KHQduXpHS";

  test("loses its trade box, progress and refund, and says it was cancelled, with no reload", async ({ page }) => {
    let cancelled = false;
    await page.route(`${API}/v1/markets/${MARKET}/launch`, async (route) => {
      const response = await route.fetch();
      const read = MarketLaunch.parse(await response.json());
      const l = read.launch!;
      const launch = cancelled
        ? { ...l, stranded: false, stage: "cancelled", status: "cancelled", raised: "0", progress: "0", progress_ppm: 0, sold: "0", opened_at: null, deadline_at: null, refund: null }
        : { ...l, stranded: false, stage: "awaiting-funds", status: "awaiting-funds", raised: "0", progress: "0", progress_ppm: 0, sold: "0", opened_at: null, deadline_at: null, refund: null };
      await route.fulfill({ response, json: { ...read, launch } });
    });
    await page.goto(`/markets/${MARKET}`);
    await openTab(page, "Launch");
    const panel = page.getByRole("region", { name: "Launch", exact: true });
    await expect(panel.getByText(/^Not open yet /)).toBeVisible();
    const tradeBox = page.getByRole("button", { name: "Switch the two sides" });
    await expect(tradeBox).toBeVisible();
    await expect(page.getByRole("region", { name: "This market cannot be traded" })).toHaveCount(0);

    cancelled = true;
    await expect(page.getByRole("region", { name: "This market cannot be traded" })).toBeVisible({ timeout: 30_000 });
    await expect(panel.getByText(/^Cancelled This launch of an existing token was cancelled before it opened, for good/)).toBeVisible();
    await expect(panel.getByRole("progressbar")).toHaveCount(0);
    await expect(panel.locator("[data-curve], [data-step], [data-quote]")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Cancelled", exact: true })).toBeVisible();
    await expect(tradeBox).toHaveCount(0);
    await expectNoTradePanel(page);
  });
});

test.describe("the theme", () => {
  test("follows the device's setting", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/devnet");
    expect(await paper(page)).toBe(PAPER.light);
    await page.emulateMedia({ colorScheme: "dark" });
    expect(await paper(page)).toBe(PAPER.dark);
    await expect(page.getByRole("radio", { name: "Device" })).toBeChecked();
  });

  test("is chosen in the footer, light, dark or the device's, and the choice holds on the next page", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/devnet");
    await page.getByRole("radio", { name: "Dark" }).check();
    expect(await paper(page)).toBe(PAPER.dark);

    await page.goto("/");
    expect(await paper(page)).toBe(PAPER.dark);
    await expect(page.getByRole("radio", { name: "Dark" })).toBeChecked();

    await page.emulateMedia({ colorScheme: "dark" });
    await page.getByRole("radio", { name: "Light" }).check();
    expect(await paper(page)).toBe(PAPER.light);

    await page.getByRole("radio", { name: "Device" }).check();
    expect(await paper(page)).toBe(PAPER.dark);
    await page.reload();
    expect(await paper(page)).toBe(PAPER.dark);
    await expect(page.getByRole("radio", { name: "Device" })).toBeChecked();
  });

  test("sets Aviary's words in Archivo, an AI's in Literata and an author's in purple italic", async ({ page }) => {
    // A strategy page with an explanation (#127): its name is its author's, its explanation an AI's
    // and the explanation's label code's; the footer's legend of the three is gone since #295.
    const served = StrategyExplanation.parse(await (await page.request.get(`${API}/v1/strategies/${EXPLAINED_STRATEGY}/explanation`)).json());
    const { strategies } = StrategiesList.parse(await (await page.request.get(`${API}/v1/strategies`)).json());
    const name = strategies.find((s) => s.program === EXPLAINED_STRATEGY)!.name!;
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto(`/strategies/${EXPLAINED_STRATEGY}`);
    const panel = page.getByRole("region", { name: "Explanation" });
    await expect(panel).toHaveAttribute("aria-busy", "false");
    const style = (el: Locator) =>
      el.evaluate((node) => {
        const s = getComputedStyle(node);
        return { family: s.fontFamily.split(",")[0]!.replaceAll('"', ""), colour: s.color, italic: s.fontStyle };
      });
    const label = panel.getByText(/^Written by an AI on /);
    const ai = panel.getByText(served.explanation!.summary[0]!.text, { exact: true });
    const author = page.getByRole("heading", { level: 1 }).getByText(name, { exact: true });
    expect(await style(label)).toMatchObject({ family: "Archivo", italic: "normal" });
    expect(await style(ai)).toMatchObject({ family: "Literata", italic: "normal" });
    expect(await style(author)).toEqual({ family: "Archivo", colour: AUTHOR.light, italic: "italic" });
    await page.emulateMedia({ colorScheme: "dark" });
    expect((await style(author)).colour).toBe(AUTHOR.dark);
  });
});

test.describe("panels", () => {
  test("a panel that cannot load says what could not be loaded and offers to try again, and the page stays", async ({ page }) => {
    await page.route(`${API}/v1/markets*`, (route) => route.abort("connectionrefused"));
    await page.goto("/");
    await expect(page.getByRole("main").getByRole("alert")).toHaveText(/^Could not load the markets and strategies\. .+'s API did not answer\.Try again$/);
    await expect(page.getByRole("heading", { name: "New on Pipeline" })).toBeVisible();
    await expect(page.getByRole("contentinfo")).toBeVisible();

    await page.unroute(`${API}/v1/markets*`);
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByRole("region", { name: "Markets" }).getByRole("row").nth(1)).toBeVisible();
  });

  test("a refused read shows the wait the API named", async ({ page }) => {
    await page.route(`${API}/v1/strategies`, (route) =>
      route.fulfill({
        status: 429,
        headers: { "content-type": "application/json", "access-control-allow-origin": "*", "retry-after": "60" },
        body: JSON.stringify({ error: "Too many requests from your address. Try again in 60 seconds.", retryAfterSeconds: 60 }),
      }),
    );
    await page.goto("/");
    await expect(page.getByRole("main").getByRole("alert")).toHaveText("Could not load the markets and strategies. Too many requests from your address. Try again in 60 seconds.Try again");
  });
});

test.describe("the feed", () => {
  test("says how many markets and strategies there are, as the API counts them, on its head and its tabs", async ({ page, request }) => {
    const { total } = MarketsPage.parse(await (await request.get(`${API}/v1/markets?limit=1`)).json());
    const { strategies } = StrategiesList.parse(await (await request.get(`${API}/v1/strategies`)).json());
    await page.goto("/");
    const n = (x: number) => x.toLocaleString("en-US");
    await expect(page.getByText(`${n(total)} markets on ${n(strategies.length)} strategies, newest first.`, { exact: false })).toBeVisible();
    const tabs = page.getByRole("navigation", { name: "Show" });
    await expect(tabs.getByRole("link", { name: `Markets ${n(total)}` })).toHaveAttribute("aria-current", "page");
    await expect(tabs.getByRole("link", { name: `Strategies ${n(strategies.length)}` })).toBeVisible();
  });

  test("lists the newest market first, and its row opens the market", async ({ page, request }) => {
    const { markets } = MarketsPage.parse(await (await request.get(`${API}/v1/markets?limit=1`)).json());
    await page.goto("/");
    const first = page.getByRole("region", { name: "Markets" }).getByRole("row").nth(1);
    await expect(first).toContainText(`market ${markets[0]!.address.slice(0, 4)}...${markets[0]!.address.slice(-4)}`);
    // The whole row opens the market, not only its first cell: a click where it says when the market was created.
    // The welcome sits above the feed (#233), so the row is scrolled to before its point is taken.
    await first.getByText(/ago$/).scrollIntoViewIfNeeded();
    const created = (await first.getByText(/ago$/).boundingBox())!;
    await page.mouse.click(created.x + created.width / 2, created.y + created.height / 2);
    await expect(page).toHaveURL(`/markets/${markets[0]!.address}`);
    // The head's link: the facts panel below carries its own Explorer links for the market and its mints.
    const head = page.getByRole("main").locator("header").first();
    await expect(head.getByRole("link", { name: "Explorer" })).toHaveAttribute("href", `https://explorer.solana.com/address/${markets[0]!.address}?cluster=devnet`);
  });

  test("a market's strategy opens the strategy, from inside the market's row", async ({ page, request }) => {
    const { markets } = MarketsPage.parse(await (await request.get(`${API}/v1/markets?limit=1`)).json());
    await page.goto("/");
    const first = page.getByRole("region", { name: "Markets" }).getByRole("row").nth(1);
    await first.getByRole("link", { name: `${markets[0]!.strategy.slice(0, 4)}...${markets[0]!.strategy.slice(-4)}` }).click();
    await expect(page).toHaveURL(`/strategies/${markets[0]!.strategy}`);
    // Its page is headed by the name its valid metadata gives, or without one the name Aviary lists it
    // under (PIPESCOPE-208), or "Strategy".
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(markets[0]!.strategy_name ?? NAMED_BY_AVIARY[markets[0]!.strategy] ?? "Strategy");
  });

  test("loads the markets 50 at a time, and the next 50 on asking", async ({ page }) => {
    await page.goto("/");
    const rows = page.getByRole("region", { name: "Markets" }).getByRole("row");
    await expect(rows).toHaveCount(51);
    await page.getByRole("button", { name: "Show 50 more markets" }).click();
    await expect(rows).toHaveCount(101);
  });

  test("sorts by a column of figures from its head, as the API sorts, on every page, kept in the address (#262)", async ({ page, request }) => {
    await page.goto("/");
    const markets = page.getByRole("region", { name: "Markets" });
    const head = (name: string) => markets.getByRole("columnheader", { name: new RegExp(`^${name}`) });
    await expect(head("Age")).toHaveAttribute("aria-sort", "descending");
    for (const [name, query, address] of [
      ["Liquidity", "sort=liquidity&order=desc", "/?sort=liquidity"],
      ["Volume, 24h", "sort=volume&order=desc", "/?sort=volume"],
      ["Canary", "sort=canary&order=desc", "/?sort=canary"],
    ] as const) {
      await head(name).getByRole("link").click();
      await expect(page).toHaveURL(address);
      await expect(head(name)).toHaveAttribute("aria-sort", "descending");
      // Both pages the feed shows are the API's first hundred in its order.
      await page.getByRole("button", { name: "Show 50 more markets" }).click();
      await expect(markets.locator("tbody tr")).toHaveCount(100);
      const { markets: want } = MarketsPage.parse(await (await request.get(`${API}/v1/markets?limit=100&${query}`)).json());
      const shown = await markets.locator("tbody tr").evaluateAll((rows) => rows.map((r) => r.querySelector("a")?.getAttribute("href")));
      expect(shown, name).toEqual(want.map((m) => `/markets/${m.address}`));
    }
    // Its head again: the other order; then the age's head, newest first again, which the address leaves out.
    await head("Canary").getByRole("link").click();
    await expect(page).toHaveURL("/?sort=canary&order=asc");
    await expect(head("Canary")).toHaveAttribute("aria-sort", "ascending");
    await page.reload();
    await expect(head("Canary")).toHaveAttribute("aria-sort", "ascending");
    await head("Age").getByRole("link").click();
    await expect(page).toHaveURL("/");
    // The line under the filters still says nothing is hidden: a sort is no filter.
    await expect(markets.locator("p[aria-live]")).toHaveText(/^All [\d,]+ markets are listed\. Nothing is curated or hidden\.$/);
  });

  test("names each trust flag a row's icons stand for, with Pipeline's description, on hover and on focus (#262)", async ({ page }) => {
    const { markets, flags_present } = MarketsPage.parse(await (await fetch(`${API}/v1/markets?limit=50`)).json());
    // The newest market with a flag: a market whose strategy and mints carry none shows "none".
    const flagged = markets.find((m) => m.flags.length)!;
    await page.goto("/");
    const row = page.getByRole("region", { name: "Markets" }).getByRole("row").filter({ has: page.locator(`a[href="/markets/${flagged.address}"]`) });
    const flags = row.getByRole("button", { name: /^Trust flags: / });
    await expect(flags).toHaveAccessibleName(`Trust flags: ${flagged.flags.join(", ")}`);
    const tip = row.getByRole("tooltip").filter({ hasText: flagged.flags[0]! });
    await expect(tip).toBeHidden();
    await flags.hover();
    await expect(tip).toBeVisible();
    for (const flag of flagged.flags) await expect(tip).toContainText(`${flag} ${flags_present.find((f) => f.flag === flag)!.description}`);
    await page.mouse.move(0, 0);
    await expect(tip).toBeHidden();
    await page.keyboard.press("Tab");
    await flags.focus();
    await expect(tip).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(tip).toBeHidden();
  });

  test("names every trust flag icon in a key above each list, in words seen without hovering, each described in a tip (#288)", async ({ page }) => {
    const { markets, flags_present: marketFlags } = MarketsPage.parse(await (await fetch(`${API}/v1/markets?limit=50`)).json());
    const { strategies, flags_present: strategyFlags } = StrategiesList.parse(await (await fetch(`${API}/v1/strategies`)).json());
    for (const [path, region, facts, rows] of [
      ["/", "Markets", marketFlags, markets],
      ["/?tab=strategies", "Strategies", strategyFlags, strategies],
    ] as const) {
      await page.goto(path);
      const key = page.getByRole("region", { name: region }).getByRole("list").filter({ has: page.locator("[data-flag-name]") });
      // Each flag a row shown has, in the API's order: its icon, then its name as Pipeline's SDK writes it.
      const shown = new Set(rows.flatMap((r) => r.flags));
      const keyed = facts.filter((f) => shown.has(f.flag));
      await expect(key.locator("[data-flag-name]")).toHaveText(keyed.map((f) => f.flag));
      // Pipeline's description in a tip, on hover and on focus.
      const first = keyed[0]!;
      const item = key.getByRole("button", { name: first.flag });
      await expect(item.locator(`[data-flag="${first.flag}"]`)).toBeVisible();
      const tip = key.getByRole("tooltip").filter({ hasText: first.description });
      await item.hover();
      await expect(tip).toBeVisible();
      await page.mouse.move(0, 0);
      await expect(tip).toBeHidden();
      await item.focus();
      await expect(tip).toBeVisible();
      await page.keyboard.press("Escape");
    }
  });

  test("draws a strategy's range in its outcome's colour, shape and word where Canary's bands put its lowest return in fail or warn (#288)", async ({ page }) => {
    await page.goto("/?tab=strategies");
    const rows = page.getByRole("region", { name: "Strategies" }).locator("tbody tr");
    const canaryOf = (program: string) => rows.filter({ has: page.locator(`a[href="/strategies/${program}"]`) }).locator("td").nth(3);
    // Pipeline's example of an outside builder, 48.6% back: a fail; the tax AMM's demo market, 91.4%: a warn (the recorded Canary records, src/canary.ts).
    await expect(canaryOf("9mAV3pMKXx67poy98jHizWM6TEeKJ5g48ZeD83xFa1UF").locator('[data-outcome="fail"]')).toHaveText("fail");
    await expect(canaryOf("9mAV3pMKXx67poy98jHizWM6TEeKJ5g48ZeD83xFa1UF")).toContainText(/fail\s*48\.6% back/);
    await expect(canaryOf("J4sA9oSJKgJukRid3ZzuYppHtUT8gu1psW57J9xonW9t").locator('[data-outcome="warn"]')).toHaveText("warn");
    // In the pass band, the number alone, as a market's row with nothing flagged.
    await expect(canaryOf("EZwLuZ8mSiBoeKtbHwQK4kxCqqj4JuureT1kHpTK3i6b").locator("[data-outcome]")).toHaveCount(0);
  });

  test("keeps the tab in the page's address, so the strategies can be linked", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("navigation", { name: "Show" }).getByRole("link", { name: /^Strategies/ }).click();
    await expect(page).toHaveURL("/?tab=strategies");
    await page.reload();
    await expect(page.getByRole("region", { name: "Strategies" }).getByRole("row").nth(1)).toBeVisible();
    await page.getByRole("region", { name: "Strategies" }).getByRole("row").nth(1).click();
    await expect(page).toHaveURL(/\/strategies\/[1-9A-HJ-NP-Za-km-z]{32,44}$/);
  });
});

test.describe("keyboard and motion", () => {
  test("the first Tab reaches the skip link, which shows a focus ring", async ({ page }) => {
    await page.goto("/devnet");
    await page.keyboard.press("Tab");
    const focused = page.locator(":focus");
    await expect(focused).toHaveText("Skip to the page");
    await expect(focused).toBeInViewport();
    const outline = await focused.evaluate((el) => getComputedStyle(el).outlineStyle + " " + getComputedStyle(el).outlineWidth);
    expect(outline).toBe("solid 2px");
  });

  test("every control can be reached by keyboard and shows where the focus is", async ({ page }) => {
    await page.goto("/devnet");
    const reached = new Set<string>();
    // Through the page to the footer's theme control, its last stop, however many stops come before it.
    for (let i = 0; i < 40 && ![...reached].some((r) => r.startsWith("input:device:")); i++) {
      await page.keyboard.press("Tab");
      const name = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el || el === document.body) return null;
        const style = getComputedStyle(el);
        const ring = style.outlineStyle !== "none" && style.outlineWidth !== "0px";
        return `${el.tagName.toLowerCase()}:${(el.textContent || (el as HTMLInputElement).value || "").trim()}:${ring}`;
      });
      if (name) reached.add(name);
    }
    for (const control of [`a:Built by ${BUILT_BY.handle}:true`, "a:Feed:true", "a:Solana's faucet:true", "a:Circle's faucet:true", "button:Copy:true", "a:Explorer:true", "a:Devnet help:true"]) {
      expect([...reached]).toContain(control);
    }
    // The theme control's radios are one stop, as radios are: its checked option takes the focus.
    expect([...reached].some((r) => r.startsWith("input:device:"))).toBe(true);
  });

  test("nothing moves for a reader who asked for reduced motion", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/devnet");
    const durations = await page.locator("button, a").evaluateAll((els) => els.map((el) => parseFloat(getComputedStyle(el).transitionDuration)));
    expect(durations.every((d) => d <= 0.001)).toBe(true);
  });
});

test.describe("nothing there", () => {
  test("an address that is no market or strategy gets a page saying so, with the address and a link to the feed", async ({ page }) => {
    const address = "6efYq3Jt7k2bQxW9pLm4nR8sV1uZcA5dHgE2oTiwdnYp";
    for (const path of [`/markets/${address}`, `/strategies/${address}`]) {
      const response = await page.goto(path);
      expect(response?.status()).toBe(404);
      await expect(page.getByRole("heading", { name: "Nothing at this address" })).toBeVisible();
      await expect(page.getByText(address)).toBeVisible();
      await expect(page.getByRole("link", { name: "Explorer" })).toHaveAttribute("href", `https://explorer.solana.com/address/${address}?cluster=devnet`);
      await page.getByRole("link", { name: "Go to the feed" }).click();
      await expect(page).toHaveURL("/");
    }
  });
});

test.describe("a strategy's page", () => {
  // The buy wall AMM's strategy: upgraded once on devnet, with its demo market.
  const STRATEGY = "BmXEmoN2PubGxDFae8BzxKZv4ZPaXULWYVGGLHsZg4V6";

  test("lists its markets in the feed's table without the strategy column", async ({ page, request }) => {
    const { markets, total } = MarketsPage.parse(await (await request.get(`${API}/v1/markets?strategy=${STRATEGY}`)).json());
    expect(total).toBeGreaterThan(0);
    await page.goto(`/strategies/${STRATEGY}`);
    const section = page.getByRole("region", { name: /^Its markets/ });
    await expect(section.getByRole("heading")).toHaveText(`Its markets ${total}`);
    await expect(section.getByRole("columnheader")).toHaveText(["Market", "Liquidity", "Volume, 24h", "24h", "Canary", "Trust flags", "Age"]);
    // Its newest ten, as the page's card first loads them (#264's STRATEGY_MARKETS_PER_LOAD), under the table's head.
    await expect(section.getByRole("row")).toHaveCount(Math.min(markets.length, 10) + 1);
    await section.getByRole("row").nth(1).getByRole("link").first().click();
    await expect(page).toHaveURL(`/markets/${markets[0]!.address}`);
  });

  test("lists its versions newest first with their slots and transactions, the newest marked as the one the page is for", async ({ page, request }) => {
    const { versions } = StrategyVersions.parse(await (await request.get(`${API}/v1/strategies/${STRATEGY}/versions`)).json());
    expect(versions.length).toBeGreaterThanOrEqual(2);
    await page.goto(`/strategies/${STRATEGY}`);
    const rows = page.getByRole("region", { name: /^Version history/ }).getByRole("row");
    await expect(rows).toHaveCount(versions.length + 1);
    for (const [i, v] of versions.entries()) {
      const row = rows.nth(i + 1);
      await expect(row).toContainText(v.deploy_slot.toLocaleString("en-US"));
      await expect(row).toContainText(i === 0 ? "Current: this page's results and explanation are for it." : "Replaced by an upgrade.");
      await expect(row.getByRole("link")).toHaveAttribute("href", `https://explorer.solana.com/tx/${v.signature}?cluster=devnet`);
    }
  });
});

test.describe("the keeper page", () => {
  test.beforeAll(async () => {
    await seedKeeperRecords();
    await postKeeperHeartbeat();
  });

  test("shows the keeper wallet, the runner running, today's spend against the caps and the jobs with their transactions", async ({ page }) => {
    await page.goto("/keeper");
    await expect(page.getByRole("heading", { name: "Keeper", level: 1 })).toBeVisible();
    await expect(page.getByRole("status")).toHaveText(/^Running\. Its last pass, a sweep, ended (just now|\d+s ago|1m ago)\.$/);

    const wallet = page.getByRole("region", { name: "Keeper wallet" });
    await expect(wallet.getByText(TEST_KEEPER_WALLET.slice(0, 22))).toBeVisible();
    await expect(wallet.getByRole("link", { name: "Explorer" })).toHaveAttribute("href", `https://explorer.solana.com/address/${TEST_KEEPER_WALLET}?cluster=devnet`);
    await expect(wallet.getByText(/^(\d[\d.,]*|0) SOL$/)).toBeVisible();

    const spent = page.getByRole("region", { name: "Spent today" });
    await expect(spent.getByText("0.000025 SOL of 0.1 SOL DAILY_CAP")).toBeVisible();
    await expect(spent.getByText("0.000005 SOL of 0.003 SOL MAX_TX_COST")).toBeVisible();

    const waiting = page.getByRole("region", { name: "Held and parked" });
    await expect(waiting.getByRole("row", { name: /distribute, slot 2 .* Held by MARKET_DAILY_CAP/ })).toBeVisible();

    const latest = page.getByRole("region", { name: "Latest jobs" });
    await expect(latest.getByRole("row")).toHaveCount(1 + 6);
    const signature = latest.getByRole("link", { name: `${KEEPER_SIGNATURE.slice(0, 4)}...${KEEPER_SIGNATURE.slice(-4)}` });
    await expect(signature).toHaveAttribute("href", `https://explorer.solana.com/tx/${KEEPER_SIGNATURE}?cluster=devnet`);
    await expect(signature).toHaveAttribute("title", KEEPER_SIGNATURE);

    const passes = page.getByRole("region", { name: "Passes" });
    await expect(passes.getByRole("row", { name: /^Daily .* sent 4$/ })).toBeVisible();
    await expect(passes.getByRole("row", { name: /^Sweep .* sent 1, held 1$/ })).toBeVisible();
  });

  test("says the runner looks stopped once its last pass is older than its sweep interval and a few minutes", async ({ page }) => {
    await page.route(`${API}/keeper`, async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      body.liveness = { state: "looks-stopped", lastPass: { pass: "sweep", at: new Date(Date.now() - 42 * 60_000).toISOString() }, stoppedAfterMs: 900_000, sweepIntervalMs: 600_000 };
      await route.fulfill({ response, json: body });
    });
    await page.goto("/keeper");
    await expect(page.getByRole("status")).toHaveText(
      "Looks stopped. Its last pass, a sweep, ended 42m ago, and it sweeps every 10 minutes. Due jobs wait meanwhile, and anyone may send them.",
    );
  });

  test("keeps the wallet and the runner's state when the records cannot be read, and says so in each panel that needs them", async ({ page }) => {
    await page.route(`${API}/keeper`, async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      Object.assign(body, { records: { ok: false, error: "the database did not answer" }, recent: [], waiting: [] });
      await route.fulfill({ response, json: body });
    });
    await page.goto("/keeper");
    await expect(page.getByRole("region", { name: "Keeper wallet" }).getByText("Balance", { exact: true })).toBeVisible();
    for (const name of ["Spent today", "Held and parked", "Latest jobs"]) {
      await expect(page.getByRole("region", { name }).getByRole("alert")).toContainText("The runner's records could not be read: the database did not answer.");
    }
  });
});

// The feed's filters (docs/spec/pipescope-screens.md, Feed, "Filters"; PIPESCOPE-05, PIPESCOPE-72):
// each one changes the page's address, the address reopens the same filters, and the line under them
// counts what the API counts, with each filter on and with them together.
test.describe("the feed's filters", () => {
  type Counts = { total: number; matching: number; no_sol_side: number };
  const counted = async (query: string): Promise<Counts> => MarketsPage.parse(await (await fetch(`${API}/v1/markets?limit=1${query ? `&${query}` : ""}`)).json());
  const line = (page: Page) => page.getByRole("region", { name: "Markets" }).locator("p[aria-live]");
  const n = (value: number) => value.toLocaleString("en-US");

  test("start off, listing every market, and each one alone counts what the API counts", async ({ page }) => {
    await page.goto("/");
    const all = await counted("");
    await expect(line(page)).toHaveText(`All ${n(all.total)} markets are listed. Nothing is curated or hidden.`);

    const bar = page.getByRole("form", { name: "Filter the markets" });
    const cases: [string, () => Promise<unknown>, string, string][] = [
      ["liquidity", () => bar.getByLabel("Liquidity").selectOption("0.1"), "liquidity=0.1", "min_sol_liquidity=100000000"],
      ["volume", () => bar.getByLabel("Volume, 24 hours").selectOption("0.01"), "volume=0.01", "min_sol_volume_24h=10000000"],
      ["created", () => bar.getByLabel("Created").selectOption("168"), "created=7d", "created_within=604800"],
    ];
    for (const [name, choose, address, query] of cases) {
      await page.goto("/");
      await choose();
      await expect(page).toHaveURL(`/?${address}`);
      const want = await counted(query);
      const sol = name === "created" ? "" : ` The ${n(want.no_sol_side)} ${want.no_sol_side === 1 ? "market" : "markets"} with no SOL side ${want.no_sol_side === 1 ? "is" : "are"} left out while a liquidity or volume filter is on.`;
      await expect(line(page), name).toHaveText(`Showing ${n(want.matching)} of ${n(want.total)} markets.${sol} Clear the filters`);
    }
  });

  test("hide markets with a flag chosen among those present, each with Pipeline's description", async ({ page }) => {
    await page.goto("/");
    await page.getByText("Hide markets with").click();
    const { flags_present } = MarketsPage.parse(await (await fetch(`${API}/v1/markets?limit=1`)).json());
    const boxes = page.getByRole("group", { name: /These are Pipeline's trust flags/ }).getByRole("checkbox");
    await expect(boxes).toHaveCount(flags_present.length);
    const flag = flags_present.find((f) => f.flag === "metadata-unreachable")!;
    // In the filter's own words; the key's tip above the list holds the same description (#288).
    await expect(page.getByRole("form", { name: "Filter the markets" }).getByText(flag.description, { exact: true })).toBeVisible();
    const box = page.getByRole("checkbox", { name: new RegExp(`^${flag.flag} `) });
    await box.check();
    await expect(page).toHaveURL("/?hide=metadata-unreachable");
    await expect(box).toBeChecked();
    const want = await counted("hide=metadata-unreachable");
    await expect(line(page)).toHaveText(`Showing ${n(want.matching)} of ${n(want.total)} markets. Clear the filters`);
    // The summary names the flag hidden, and no row of the table carries it.
    await expect(page.getByRole("form", { name: "Filter the markets" }).locator("summary")).toContainText("metadata-unreachable");
    await expect(page.getByRole("region", { name: "Markets" }).locator("tbody").getByText("metadata-unreachable", { exact: true })).toHaveCount(0);
  });

  test("reopen from a filtered feed's address exactly as they were, with the right counts, and clear with the link", async ({ page }) => {
    const address = "/?liquidity=0.1&volume=0.01&created=7d&hide=metadata-unreachable%2Cmint-authority";
    await page.goto(address);
    const bar = page.getByRole("form", { name: "Filter the markets" });
    await expect(bar.getByLabel("Liquidity")).toHaveValue("0.1");
    await expect(bar.getByLabel("Volume, 24 hours")).toHaveValue("0.01");
    await expect(bar.getByLabel("Created")).toHaveValue("168");
    await expect(bar.getByText("2 flags", { exact: true })).toBeVisible();
    const want = await counted("min_sol_liquidity=100000000&min_sol_volume_24h=10000000&created_within=604800&hide=metadata-unreachable,mint-authority");
    await expect(line(page)).toContainText(`Showing ${n(want.matching)} of ${n(want.total)} markets.`);
    const rows = page.getByRole("region", { name: "Markets" }).locator("tbody tr");
    if (want.matching === 0) await expect(page.getByText("No market matches these filters. Loosen one, or clear them all.")).toBeVisible();
    else await expect(rows).toHaveCount(Math.min(want.matching, 50));

    await page.reload();
    await expect(bar.getByLabel("Liquidity")).toHaveValue("0.1");
    await page.getByRole("link", { name: "Clear the filters" }).click();
    await expect(page).toHaveURL("/");
    await expect(line(page)).toHaveText(/^All [\d,]+ markets are listed\. Nothing is curated or hidden\.$/);
  });

  test("that leave nothing say so", async ({ page }) => {
    // Every devnet strategy is upgradeable, so hiding that flag leaves no market.
    await page.goto("/?hide=upgradeable");
    await expect(page.getByText("No market matches these filters. Loosen one, or clear them all.")).toBeVisible();
    await expect(line(page)).toHaveText(/^Showing 0 of [\d,]+ markets\. Clear the filters$/);
  });
});

// Strategy names and trust flags (docs/spec/pipescope.md, "Listing"): a strategy with valid metadata
// is named in the author's style beside its short address, one without is listed under its address.
test.describe("strategy names", () => {
  test("come from valid metadata in the author's style, or are the short address with \"Metadata unavailable\"", async ({ page }) => {
    const { strategies } = StrategiesList.parse(await (await fetch(`${API}/v1/strategies`)).json());
    const named = strategies.find((s) => s.name)!;
    // One no published source names: the strategies Aviary names (PIPESCOPE-208) are checked below.
    const unnamed = strategies.find((s) => s.metadata.status === "unreachable" && !(s.program in NAMED_BY_AVIARY))!;
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/?tab=strategies");
    const table = page.getByRole("region", { name: "Strategies" });
    const name = table.getByText(named.name!, { exact: true }).first();
    expect(await name.evaluate((el) => [getComputedStyle(el).color, getComputedStyle(el).fontStyle])).toEqual([AUTHOR.light, "italic"]);
    const row = table.locator("tr", { has: page.locator(`[title="${unnamed.program}"]`) });
    await expect(row.getByText("Metadata unavailable", { exact: true })).toBeVisible();
  });

  test("of a strategy without metadata whose published source names it are that name, set plainly and marked as Aviary's (PIPESCOPE-208)", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/?tab=strategies");
    const table = page.getByRole("region", { name: "Strategies" });
    for (const [program, name] of Object.entries(NAMED_BY_AVIARY)) {
      const row = table.locator("tr", { has: page.locator(`[title="${program}"]`) });
      const shown = row.getByText(name, { exact: true });
      await expect(shown).toBeVisible();
      expect(await shown.evaluate((el) => getComputedStyle(el).fontStyle)).toBe("normal");
      await expect(row.getByText("Named by Aviary; metadata unavailable", { exact: true })).toBeVisible();
    }
  });

  test("of our own three strategies are their metadata's, fetched from GitHub, where documents are text/plain (PIPESCOPE-36)", async ({ page }) => {
    const ours = { J4sA9oSJKgJukRid3ZzuYppHtUT8gu1psW57J9xonW9t: "Aviary Tax AMM", BmXEmoN2PubGxDFae8BzxKZv4ZPaXULWYVGGLHsZg4V6: "Aviary Buy Wall AMM", Ewbh5n8pSFuq1ebQkLajDEFjXbX44m3ngPxznfjH1KtG: "Aviary Lending AMM" };
    const { strategies } = StrategiesList.parse(await (await fetch(`${API}/v1/strategies`)).json());
    for (const [program, name] of Object.entries(ours)) expect(strategies.find((s) => s.program === program), program).toMatchObject({ name, metadata: { status: "valid" }, flags: ["upgradeable"] });
    await page.goto("/?tab=strategies");
    for (const name of Object.values(ours)) await expect(page.getByRole("region", { name: "Strategies" }).getByText(name, { exact: true })).toBeVisible();
  });

  test("of our own three strategies link their Anchor IDLs, which Aviary keeps with each one's current version, as published, for Canary's snapshot (CANARY-68, CANARY-74)", async () => {
    const { db, close } = createDb(process.env.DATABASE_URL!);
    try {
      for (const program of ["J4sA9oSJKgJukRid3ZzuYppHtUT8gu1psW57J9xonW9t", "BmXEmoN2PubGxDFae8BzxKZv4ZPaXULWYVGGLHsZg4V6", "Ewbh5n8pSFuq1ebQkLajDEFjXbX44m3ngPxznfjH1KtG"]) {
        // Kept after the metadata fetch that follows the indexer's first runs.
        await expect
          .poll(async () => {
            const [newest] = await db.select({ deploySlot: programVersions.deploySlot }).from(programVersions).where(eq(programVersions.program, program)).orderBy(desc(programVersions.deploySlot)).limit(1);
            if (!newest) return null;
            const [kept] = await db.select().from(strategyIdls).where(and(eq(strategyIdls.program, program), eq(strategyIdls.deploySlot, newest.deploySlot)));
            return kept ? { status: kept.status, url: kept.url, address: kept.idl && (JSON.parse(kept.idl) as { address?: string }).address } : null;
          }, { message: program, timeout: 60_000 })
          .toEqual({ status: "valid", url: expect.stringMatching(/^https:\/\/raw\.githubusercontent\.com\/imDev2023\/testing-pipeline\/[0-9a-f]{40}\/programs\/[a-z-]+\/idl\/[a-z_]+\.json$/), address: program });
      }
    } finally {
      await close();
    }
  });
});

test.describe("\"This is wrong\"", () => {
  test("sends a report against the explanation's key, which `pnpm explainer:reports` lists with the key and the note", async ({ page }) => {
    const served = StrategyExplanation.parse(await (await page.request.get(`${API}/v1/strategies/${EXPLAINED_STRATEGY}/explanation`)).json());
    const key = served.explanation!.key;
    await page.goto(`/strategies/${EXPLAINED_STRATEGY}`);
    const panel = page.getByRole("region", { name: "Explanation" });
    await panel.getByRole("button", { name: "This is wrong" }).click();
    const note = `End-to-end report ${Date.now()}: the second sentence <b>names</b> the wrong authority.`;
    await panel.getByLabel("What is wrong with this explanation? (optional)").fill(note);
    await panel.getByRole("button", { name: "Send report" }).click();
    await expect(panel.getByRole("status")).toHaveText(/^Report sent\. It reaches .+'s owner with this explanation's key, which names the strategy version, the prompt and the model it came from\.$/);
    await expect(panel.getByRole("button", { name: "This is wrong" })).toHaveCount(0);

    const listed = execFileSync("pnpm", ["--silent", "explainer:reports"], { cwd: `${import.meta.dirname}/../../..`, encoding: "utf8", env: process.env });
    const line = listed.split("\n").findIndex((l) => l.includes(`key ${key} (done) of ${EXPLAINED_STRATEGY}`));
    expect(line).toBeGreaterThan(-1);
    expect(listed.split("\n")[line + 1]!.trim()).toBe(JSON.stringify(note));
  });
});

// #401, from #308's newcomer test (findings 6 and 8).
test.describe("Create market's chosen form (#401)", () => {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    test(`choosing a strategy brings its create form into view and focuses it, under a way on for a creator with no token, at ${viewport.width} px`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.goto("/create");
      const choice = page.getByRole("region", { name: "Choose a strategy" }).getByRole("listitem").filter({ hasText: "Counterflow" });
      await choice.getByRole("button", { name: "Open its create form" }).click();
      await expect(choice.getByRole("button", { name: "Its create form is below" })).toHaveAttribute("aria-pressed", "true");
      const chosen = page.getByRole("region", { name: "Create a market with Counterflow" });
      await expect(chosen).toBeFocused();
      const form = chosen.getByRole("region", { name: "The create form" });
      await expect(form.getByRole("textbox").first()).toBeVisible();
      // The form's top is in the window once it has loaded, and stays there.
      await expect.poll(async () => (await chosen.boundingBox())?.y ?? -1).toBeGreaterThanOrEqual(0);
      const box = (await chosen.boundingBox())!;
      expect(box.y).toBeLessThan(viewport.height / 3);
      await expect(chosen.getByText("Every create form takes tokens that already exist, and Aviary makes none. No token yet?")).toBeInViewport();
      await chosen.getByRole("link", { name: "The guide says how to make one on devnet." }).click();
      await expect(page).toHaveURL(/\/guide#create$/);
      await expect(page.locator("#create")).toContainText("spl-token create-token --url devnet");
    });
  }
});

test.describe("the feed's marks say what they are without a hover (#401)", () => {
  test("a name Aviary gives says so on its row, and its tip says why", async ({ page }) => {
    await page.goto("/");
    const mark = page.getByRole("region", { name: "Markets" }).getByRole("button", { name: "named by Aviary" }).first();
    await expect(mark).toBeVisible();
    const tip = page.getByRole("tooltip").filter({ hasText: "Metadata unavailable: Aviary names it from a published source." }).first();
    await mark.hover();
    await expect(tip).toBeVisible();
    // A click pins the tip and opens nothing: the mark is outside the strategy's link (#401's review).
    await mark.click();
    await page.mouse.move(0, 0);
    await expect(tip).toBeVisible();
    await expect(page).toHaveURL(/\/$/);
    expect(await mark.evaluate((el) => el.closest("a"))).toBeNull();
  });

  test("a traded row's 24 hour line says in its tip what it shows, and how many hours a short one covers", async ({ page, request }) => {
    const { markets } = MarketsPage.parse(await (await request.get(`${API}/v1/markets?limit=50`)).json());
    const traded = markets.find((m) => m.price_24h.change_pct !== null);
    test.skip(!traded, "no market on the first page was traded in the last 24 hours");
    await page.goto("/");
    const row = page.getByRole("region", { name: "Markets" }).getByRole("row").filter({ has: page.locator(`a[href="/markets/${traded!.address}"]`) });
    // A change of 1,000% or more is written whole ("+1,234%").
    const line = row.getByRole("button", { name: /^[+-]?[\d,]+(\.\d)?%( over \d+ h)?$/ });
    // The page reads the market again, perhaps in the next hour, when the line covers one hour more.
    const hours = traded!.price_24h.points.length - traded!.price_24h.points.findIndex((p) => p !== null);
    if (hours < traded!.price_24h.points.length - 1) await expect(line).toContainText(new RegExp(`over (${hours}|${hours + 1}) h`));
    await line.hover();
    await expect(row.getByRole("tooltip")).toContainText(/^(Up|Down|Unchanged)/);
  });
});

// #417 (PIPESCOPE-337): a market page draws its day with itself, and the browser reads it once more
// behind what is shown each time the page is put on screen, since the page may be older than it looks
// (a prefetch, or a page Back restored from the router's cache). The live room is kept from opening:
// once open it resyncs and reads the day itself, which would hide whether the page does when the room
// is away.
/** Keeps a market page's live room from opening: once open it resyncs, and reads what a test counts. */
async function keepTheRoomAway(page: Page): Promise<void> {
  await page.addInitScript(() => {
    // A live room that never opens.
    class Unopened extends EventTarget {
      readyState = 0;
      onopen = null;
      onmessage = null;
      onclose = null;
      onerror = null;
      send(): void {}
      close(): void {}
    }
    Object.assign(window, { WebSocket: Unopened });
  });
}

test.describe("a market page's drawn day (#417)", () => {
  /** Opens a market's page with the live room away, and returns the browser's reads of the day as they are made. */
  async function openWithTheRoomAway(page: Page): Promise<string[]> {
    await keepTheRoomAway(page);
    const reads: string[] = [];
    page.on("request", (request) => {
      if (/\/v1\/markets\/[^/]+\/candles\?interval=1h&limit=26&/.test(request.url())) reads.push(request.url());
    });
    await page.goto(`/markets/${LOAD_MARKETS[1].market}`);
    await expect(page.locator("header [aria-busy]")).toHaveAttribute("aria-busy", "false");
    await expect(page.getByRole("region", { name: "Swap", exact: true })).toBeVisible();
    await expect.poll(() => reads.length, { message: "the browser read the drawn day once behind it" }).toBe(1);
    return reads;
  }

  /** Leaves for the feed by the crumbs and comes Back, which restores the market page from the router's cache. */
  async function awayAndBack(page: Page): Promise<void> {
    await page.getByRole("navigation", { name: "Where you are" }).getByRole("link", { name: "Markets", exact: true }).click();
    await expect(page).toHaveURL(/\/$/);
    await page.goBack();
    await expect(page.locator("header [aria-busy]")).toHaveAttribute("aria-busy", "false");
  }

  test("is read once behind it, and again when Back restores the page", async ({ page }) => {
    const reads = await openWithTheRoomAway(page);
    await awayAndBack(page);
    await expect.poll(() => reads.length, { message: "the browser read again the day Back restored" }).toBe(2);
  });

  test("drawn again by a refresh is shown, and read once behind it", async ({ page }) => {
    const reads = await openWithTheRoomAway(page);
    // The page drawn again on the server, as the containment panel asks when a token unlocks.
    const drawnAgain = page.waitForResponse((response) => response.request().headers()["rsc"] === "1" && new URL(response.url()).pathname.startsWith("/markets/"));
    await page.evaluate(() => (window as unknown as { next: { router: { refresh(): void } } }).next.router.refresh());
    await drawnAgain;
    await expect.poll(() => reads.length, { message: "the browser read the day the refresh drew once behind it" }).toBe(2);
    await expect(page.locator("header [aria-busy]")).toHaveAttribute("aria-busy", "false");
  });
});

// #425: a market page draws its chart and its first page of trades with itself, and the browser reads
// only what is newer behind them, never them whole again: the chart from its last candle on, the trades
// after the newest shown. A new candle length or Flip is read in the browser, and the page is not drawn
// again on the server, which would read everything it draws. The live room is kept from opening, since
// once open it resyncs and reads them too.
test.describe("a market page's drawn chart and trades (#425)", () => {
  // Devnet's Counterflow market, which has trades.
  const MARKET = LOAD_MARKETS[1].market;
  type Read = { url: URL; rsc: boolean };

  /** Opens the market's page with the live room away, and returns the browser's reads of its candles and trades and its server redraws, as they are made. */
  async function openWatchingReads(page: Page): Promise<Read[]> {
    await keepTheRoomAway(page);
    const reads: Read[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      const rsc = request.headers()["rsc"] === "1" && url.pathname.startsWith("/markets/");
      if (rsc || /\/v1\/markets\/[^/]+\/(candles|trades)$/.test(url.pathname)) reads.push({ url, rsc });
    });
    await page.goto(`/markets/${MARKET}`);
    await expect(page.getByRole("region", { name: "Swap", exact: true })).toBeVisible();
    return reads;
  }
  // The chart's reads, not the head's day (hour candles too, with a limit: src/marketDay.ts in terminal-web).
  const chartReads = (reads: Read[], interval: string) => reads.filter((r) => r.url.pathname.endsWith("/candles") && r.url.searchParams.get("interval") === interval && !r.url.searchParams.has("limit"));
  const tradeReads = (reads: Read[]) => reads.filter((r) => r.url.pathname.endsWith("/trades"));

  test("are read in the browser only from what is shown on", async ({ page }) => {
    const reads = await openWatchingReads(page);
    await expect.poll(() => chartReads(reads, "15m").length, { message: "the browser read the drawn chart behind it" }).toBe(1);
    await expect.poll(() => tradeReads(reads).length, { message: "the browser read the drawn trades behind them" }).toBe(1);
    await page.waitForTimeout(1_000);
    expect(chartReads(reads, "15m").map((r) => r.url.searchParams.has("from"))).toEqual([true]);
    expect(tradeReads(reads).map((r) => r.url.searchParams.has("after"))).toEqual([true]);
    // Drawn, not loading, from the first paint: the chart's drawing and the Trades tab's rows.
    await expect(page.getByText("Loading the chart…")).toHaveCount(0);
    await expect(page.getByRole("tabpanel").getByRole("table")).toBeVisible();
  });

  test("of another length or flipped are read in the browser, and the page is not drawn again on the server", async ({ page }) => {
    const reads = await openWatchingReads(page);
    await expect.poll(() => chartReads(reads, "15m").length).toBe(1);
    await page.getByRole("group", { name: "Candle length" }).getByRole("button", { name: "1h", exact: true }).click();
    await expect(page).toHaveURL(/\?interval=1h$/);
    await expect.poll(() => chartReads(reads, "1h").length, { message: "the browser read the hour candles whole" }).toBe(1);
    expect(chartReads(reads, "1h")[0]!.url.searchParams.has("from")).toBe(false);
    await page.getByRole("link", { name: "Flip" }).click();
    await expect(page).toHaveURL(/\?interval=1h&flip=1$/);
    await expect.poll(() => chartReads(reads, "1h").length, { message: "the browser read the flipped hour candles" }).toBe(2);
    const [base, quote] = ["base", "quote"].map((name) => chartReads(reads, "1h").map((r) => r.url.searchParams.get(name)));
    expect(base![1]).toBe(quote![0]);
    expect(quote![1]).toBe(base![0]);
    await expect(page.getByRole("heading", { name: /^Price in .* for one .*, before fees$/ })).toBeVisible();
    await page.waitForTimeout(1_000);
    expect(reads.filter((r) => r.rsc), "the page drawn again on the server").toEqual([]);
  });
});
