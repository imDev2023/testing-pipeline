// The welcome on the home page and the how-to guide (#233; docs/spec/pipescope-screens.md, "Welcome
// and guide"): the welcome's one first step opens the guide, the header links to it from every page,
// each step's screenshot shows in the theme the page is in, and every link of either opens a page of
// Aviary's that exists. The pages themselves, at every width and in both themes, are in pages.spec.ts.
import { expect, type Page } from "@playwright/test";
import { test } from "./reader";
import { GUIDE_SHOTS } from "../../../apps/terminal-web/src/content/guide-shots";
import { CANARY_MARKETS } from "./canary";

/** How many screenshots the guide shows, one of each in the page's theme: a step's own, and its example's (#245). */
const SHOTS = Object.keys(GUIDE_SHOTS).length;

/** The screenshots the page shows, one a step, each scrolled to so it loads, with the theme each is of. */
async function shownShots(page: Page): Promise<string[]> {
  const shown = page.locator("[data-theme-shot]:visible img");
  await expect(shown).toHaveCount(SHOTS);
  const themes: string[] = [];
  for (const img of await shown.all()) {
    await img.scrollIntoViewIfNeeded();
    await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
    themes.push((await img.locator("xpath=..").getAttribute("data-theme-shot")) ?? "");
  }
  return themes;
}

test.describe("the welcome", () => {
  test("is the home page's heading, says what Aviary is, and its one first step opens the guide", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Aviary");
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    await expect(page.getByText(/^Trade them from your own wallet, on Solana devnet\. Before you do, Canary, Aviary's own safety check, /)).toBeVisible();
    // The feed is still the page's business, under the welcome.
    await expect(page.getByRole("heading", { name: "New on Pipeline", level: 2 })).toBeVisible();
    await page.getByRole("link", { name: "Start with the guide" }).click();
    await expect(page).toHaveURL(/\/guide$/);
    await expect(page.getByRole("heading", { name: "How to use Aviary", level: 1 })).toBeVisible();
  });
});

test.describe("the guide", () => {
  test("is linked from the header of every page, which marks it as the current page there", async ({ page }) => {
    await page.goto("/fees");
    await page.getByRole("navigation", { name: "Pages" }).getByRole("link", { name: "Guide" }).click();
    await expect(page).toHaveURL(/\/guide$/);
    await expect(page.getByRole("navigation", { name: "Pages" }).getByRole("link", { name: "Guide" })).toHaveAttribute("aria-current", "page");
  });

  test("shows each step's screenshot in the device's theme, and in the theme the footer chooses", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/guide");
    expect(await shownShots(page)).toEqual(Array(SHOTS).fill("light"));
    await page.emulateMedia({ colorScheme: "dark" });
    expect(await shownShots(page)).toEqual(Array(SHOTS).fill("dark"));
    await page.emulateMedia({ colorScheme: "dark" });
    await page.getByRole("radio", { name: "Light" }).check();
    expect(await shownShots(page)).toEqual(Array(SHOTS).fill("light"));
    await page.getByRole("radio", { name: "Device" }).check();
  });

  test("its contents jump to each step and part", async ({ page }) => {
    await page.goto("/guide");
    const contents = page.getByRole("navigation", { name: "On this page" });
    await contents.getByRole("link", { name: "Trade through the trade box" }).click();
    await expect(page).toHaveURL(/#trade$/);
    await expect(page.getByRole("heading", { name: /Trade through the trade box/ })).toBeInViewport();
    await contents.getByRole("link", { name: "Words you will meet" }).click();
    await expect(page.getByRole("heading", { name: "Words you will meet" })).toBeInViewport();
  });

  test("every link on it and on the welcome opens a page of Aviary's that exists, or leaves for the place it names", async ({ page, request }) => {
    const links = new Set<string>();
    for (const path of ["/", "/guide"]) {
      await page.goto(path);
      const scope = path === "/" ? page.getByRole("region", { name: /^Aviary: / }) : page.getByRole("article");
      for (const href of await scope.locator("a[href]").evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).href))) links.add(href);
    }
    const own = [...links].filter((href) => new URL(href).origin === new URL(page.url()).origin && !new URL(href).hash);
    expect(own.length).toBeGreaterThan(8);
    for (const href of own) expect((await request.get(href)).status(), href).toBe(200);
    const away = [...links].filter((href) => new URL(href).origin !== new URL(page.url()).origin).map((href) => new URL(href).origin);
    expect(new Set(away)).toEqual(new Set(["https://github.com", "https://faucet.solana.com"]));
  });
});

// What the second newcomer test must not meet again (#245): each market the guide links named as its
// page heads it, Canary's results reached by a link straight to them, the card's toggle in the guide's
// words, and a subscripted price written out under the market's latest price.
test.describe("the guide and the market pages say the same", () => {
  test("each market the guide links is named as its page heads it, pair and strategy", async ({ page }) => {
    await page.goto("/guide");
    const named = [
      { step: "trade", link: page.locator("#trade").getByRole("link", { name: /^\w{4}\.\.\.\w{4} \/ SOL$/ }), strategy: "Aviary Buy Wall AMM" },
      { step: "keeper", link: page.locator("#keeper").getByRole("link", { name: /^\w{4}\.\.\.\w{4} \/ SOL \(Aviary Tax AMM\)$/ }), strategy: "Aviary Tax AMM" },
    ];
    for (const { step, link, strategy } of named) {
      const pair = (await link.innerText()).replace(/ \(.*\)$/, "");
      const href = (await link.getAttribute("href"))!;
      const market = await page.context().newPage();
      await market.goto(href);
      await expect(market.getByRole("heading", { level: 1 }), step).toHaveText(pair);
      // The strategy's chip in the page's head (#263).
      await expect(market.getByRole("main").locator("header").getByRole("link", { name: strategy }).first(), step).toBeVisible();
      await market.close();
    }
  });

  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    test(`its link straight to What Canary saw lands on it at ${viewport.width} px, though the facts panel draws it after its own read`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.goto("/guide");
      await page.locator("#trade").getByRole("link", { name: "what Canary saw on it" }).click();
      await expect(page).toHaveURL(/\/markets\/\w+#what-canary-saw$/);
      const saw = page.getByRole("region", { name: "What Canary saw" });
      await expect(saw).toBeInViewport();
      // Still there once the chart and the trades above it have loaded and grown.
      await page.waitForLoadState("networkidle");
      await page.waitForTimeout(1_000);
      await expect(saw).toBeInViewport();
      // Opened from an address typed or shared, not only from the guide: a fresh load of the same address.
      const address = page.url();
      await page.goto("/fees");
      await page.goto(address);
      await expect(saw).toBeInViewport();
      await page.waitForLoadState("networkidle");
      await page.waitForTimeout(1_000);
      await expect(saw).toBeInViewport();
    });
  }

  test("Canary's card's link to every check opens Canary's checks and brings What Canary saw into view, from another tab (#263)", async ({ page }) => {
    // A market the suite's setup stores Canary's results for (src/canary.ts), so its card has the link.
    await page.goto(`/markets/${CANARY_MARKETS.outside_builder}#facts`);
    await expect(page.getByRole("tab", { name: "Facts" })).toHaveAttribute("aria-selected", "true");
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.getByRole("link", { name: /^All \d+ checks$/ }).click();
    await expect(page.getByRole("tab", { name: /^Canary's checks/ })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("region", { name: "What Canary saw" })).toBeInViewport();
  });

  test("a landing on What Canary saw lets go once the reader scrolls by other means, and a mangled anchor is ignored", async ({ page }) => {
    await page.goto("/guide");
    const href = (await page.locator("#trade").getByRole("link", { name: "what Canary saw on it" }).getAttribute("href"))!;
    await page.goto(href);
    const saw = page.getByRole("region", { name: "What Canary saw" });
    await expect(saw).toBeInViewport();
    // A scroll that fires no wheel, key or pointer event, as a drag of the scrollbar, then the page growing: the reader keeps the top.
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.evaluate(() => document.body.append(Object.assign(document.createElement("div"), { style: "height: 400px" })));
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    // A fragment that is not valid percent-encoding leaves the page as it is, with no error.
    await page.goto(`${href.replace(/#.*$/, "")}#%E0%A4%A`);
    await expect(saw).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(/ \/ SOL$/);
  });

  test("the guide names the card's toggle on a market page in the card's own words", async ({ page }) => {
    await page.goto("/guide");
    const href = (await page.locator("#trade").getByRole("link", { name: /^\w{4}\.\.\.\w{4} \/ SOL$/ }).getAttribute("href"))!;
    const toggle = page.locator("#browse").getByText(/under How this strategy works/);
    await expect(toggle).toBeVisible();
    await page.goto(href);
    // The strategy's card beside the trade box (#263), drawn in the page's streamed part, which is briefly on the page twice while it streams in.
    await expect(page.locator("section[aria-labelledby='market-strategy'] [data-card] > details > summary").filter({ visible: true })).toHaveText("How this strategy works");
  });

  test("a market whose latest price is written with a subscript says it in full under it, and on pointing", async ({ page }) => {
    await page.goto("/guide");
    const href = (await page.locator("#trade").getByRole("link", { name: /^\w{4}\.\.\.\w{4} \/ SOL$/ }).getAttribute("href"))!;
    await page.goto(href);
    const spelled = page.getByText(/^That is 0\.0{4,}\d+: the small \d+ counts the zeros after the decimal point\.$/);
    await expect(spelled).toBeVisible();
    const full = (await spelled.innerText()).match(/^That is (0\.0+\d+):/)![1]!;
    await expect(page.locator(`[title="${full}"]`).first()).toHaveText(/^0\.0[₀-₉]+\d+$/);
  });
});
