// Every page built so far, on Aviary's hosted devnet deployment (#192; PIPESCOPE-96): at 1440, 1280,
// 390 and 360 px in the light and the dark theme, each page loads from `terminal-web-devnet`, reads
// devnet's real data through `terminal-api-devnet`, wears the shell, stays inside the window, asks
// nothing of any origin but the deployment's two, and has its screenshot saved for the PR.
//
// Unlike src/pages.spec.ts it seeds nothing: the deployment's database is Neon, the record of what
// the indexer read from devnet, so each page waits only for what real data always shows.
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { CanaryResults, Holdings, MarketsPage, SearchResults, StrategiesList, TelegramHandles, TraderTradesPage, type Market } from "terminal-api/contract";
import { aviaryStrategyName, PUBLIC_API } from "terminal-api/config";
import { PUBLIC_READS, staleExample } from "terminal-api/public-reads";
import { API_EXAMPLES } from "../../../apps/terminal-web/src/content/apiExamples";
import { CP_MARKET, CP_TOKEN, THREE_MINT_MARKET } from "./markets";
import { sentenceFaults } from "./sentenceFaults";
import { TEST_TRADER } from "./wallet";
import { screenshot } from "./screenshot";
import { expectShell } from "./shell";
import { DEPLOYED_API, DEPLOYED_ORIGINS } from "./deployedTarget";
import { GUIDE_SHOTS } from "../../../apps/terminal-web/src/content/guide-shots";
import { openCosts, openTab, type MarketTabName } from "./marketTabs";
import { earningsShown } from "./earnings";
import { TELEGRAM_LINKS } from "./telegram";
import { expectNothingMovedAsItLoaded, LOAD_MARKETS, openMarketWatchingItLoad } from "./marketLoad";

// Our products' devnet demo markets and strategies (deployments/devnet-demo-*.json), devnet's
// Counterflow strategy, which is none of ours, and an address that is no market.
const BUY_WALL_MARKET = "7BctWoaSumdxkMBCXxMum59NV5CZJBvC33SCrcGa5CAK";
const BUY_WALL_AMM = "BmXEmoN2PubGxDFae8BzxKZv4ZPaXULWYVGGLHsZg4V6";
const TAX_MARKET = "4oPAw2WtnusKZxW8aprTc1Ldk3MyhiQdBeRFmfGhFJ9c";
const TAX_AMM = "J4sA9oSJKgJukRid3ZzuYppHtUT8gu1psW57J9xonW9t";
/** The commit the tax AMM's metadata names as its `source`: the lead its verified build was made from, which the page shows. */
const TAX_AMM_COMMIT: string = JSON.parse(readFileSync(`${import.meta.dirname}/../../../programs/tax-amm/metadata.json`, "utf8")).source.commit;
const LENDING_MARKET = "AMJ4eVWMgqc9hZMmKDipbvwU6EQkmAvhUf4F42dNSDuu";
const CONTAINED_MARKET = "6eqVrhnojqZpW9bZCpYYYRUnxuNUeStTXinNuA6f4yQ3";
const COUNTERFLOW = "9jd6k8HQkcU2jxe2AcTZVLDGccbo3S8Py6e6E6Aee7QP";
const SNIPER_TAX = "EZwLuZ8mSiBoeKtbHwQK4kxCqqj4JuureT1kHpTK3i6b";
const WSOL = "So11111111111111111111111111111111111111112";
const LENDING_AMM = "Ewbh5n8pSFuq1ebQkLajDEFjXbX44m3ngPxznfjH1KtG";
const UNKNOWN_ADDRESS = "6efYq3Jt7k2bQxW9pLm4nR8sV1uZcA5dHgE2oTiwdnYp";
// Pipeline UBC launches on devnet (#274; deployments/devnet-demo-ubc-launch.json): one on its curve (since
// 2026-12-04, #305), one that graduated while its page was open, and MetalLegBob's one refunding after its
// deadline; and the launch curve's market on its curve, which rises ten thousand times (#305).
const LAUNCH_ON_CURVE = "6PXEuK7hL2FcvAvqsEH9oWRwxomSQwNZCsVFL8hpCPy2";
const LAUNCH_CURVE_ON_CURVE = "DAWRtFaUTuRWrH3SVtJetCvYBbvYvkR4tneMqtCwZsEf";
const LAUNCH_GRADUATED = "quWES5sJMR146x6A8m8g2C47DFV6nBTwepVWoG5xhuz";
const LAUNCH_GRADUATED_INTO = "CEDKkMhFM2KjEfgEmDV7g8BrGvX9SZbtRQfNkSFMJ27N";
const LAUNCH_REFUNDING = "89abfmksRM6SGH58Ffp2CJTQgMgFRyeRY53KHQduXpHS";
// Two more from #457 (deployments/devnet-demo-ubc-refunds.json): an existing token's launch cancelled before it
// opened, and a curve past its deadline that nobody has redeemed, with launch fees and a gift in its vault.
const LAUNCH_CANCELLED = "7wqMAdRc5Q3UrH2BWhHTsizpptuVdw22dbCJFHf9F4Gn";
const LAUNCH_PAST_DEADLINE = { market: "Gdxi2ceztERMFj8kGdfn3GtAUkSdp3PtpV6DznB3DRUQ", raised: "8342800", sold: "472868771000267" };

/**
 * How many markets of each strategy the Canary sentence check reads (#279, PIPESCOPE-246): a market's
 * full results are tens of kilobytes from Neon, and reading every market's on every deploy spent the
 * free plan's transfer; the sentences are built per check and per strategy, so a few markets of each
 * strategy, those whose rows lead with a result first, cover what all of them would.
 */
const CANARY_SENTENCE_MARKETS_PER_STRATEGY = 2;

/** The facts panel or section has loaded: each part's heading is there. */
const factsReady = async (page: Page, parts: string[]) => {
  await openTab(page, "Facts");
  const facts = page.getByRole("region", { name: "Facts" });
  for (const part of parts) await expect(facts.getByRole("heading", { name: part, exact: true })).toBeVisible();
};

/** A strategy page's side card of its program's facts (#264), with its trust flags and its instructions beyond Pipeline's own. */
const programReady = async (page: Page) => {
  const program = page.getByRole("region", { name: "Its program", exact: true });
  await expect(program.getByRole("term").filter({ hasText: /^Upgrade authority$/ })).toBeVisible();
  for (const part of ["Its trust flags", "Instructions beyond Pipeline's own"]) await expect(program.getByRole("heading", { name: part, exact: true })).toBeVisible();
};

/** A market page with its facts and its forms loaded, and its product's panel when it has one, each in its tab (#263); shown on Trades, the tab it opens on, or on the product's. */
const marketReady = (panel?: MarketTabName) => async (page: Page) => {
  await expect(page.getByRole("link", { name: "Explorer" }).first()).toBeVisible();
  await factsReady(page, ["This market", "Its strategy", "Its mints"]);
  await openTab(page, "Actions");
  await expect(page.getByRole("region", { name: "Actions" })).toHaveAttribute("aria-busy", "false");
  await openTab(page, panel ?? "Trades");
  // The tab names the panel, whose own heading is said only to screen readers, so its first part's heading is looked for.
  if (panel) await expect(page.getByRole("region", { name: panel, exact: true }).getByRole("heading", { level: 3 }).first()).toBeVisible();
};

/** The curve's shape on the Launch tab (#305): its chart with its three marks, its point now named for whether it still trades on its line, and example buys only while it does. */
const curveDrawn = (onLine: boolean) => async (page: Page) => {
  await marketReady("Launch")(page);
  const curve = page.getByRole("region", { name: "Launch", exact: true }).getByRole("region", { name: "The curve", exact: true });
  const chart = curve.getByRole("img", { name: /^The curve's price against tokens sold, on a log scale, rising [\d.,]+ times/ });
  await expect(chart).toBeVisible();
  for (const mark of ["start", "now", "graduation"]) await expect(chart.locator(`[data-mark="${mark}"]`)).toBeVisible();
  await expect(curve.locator('[data-key="now"] dt')).toHaveText(onLine ? "Now" : "Where it stopped");
  if (onLine) await expect(curve.locator('li[data-buy="rest"]')).toBeVisible();
  else await expect(curve.locator("li[data-buy]")).toHaveCount(0);
};

const PAGES: { name: string; path: string; status: number; ready: (page: Page) => Promise<unknown> }[] = [
  {
    name: "feed",
    path: "/",
    status: 200,
    ready: async (page) => {
      await expect(page.getByRole("link", { name: "Start with the guide" })).toBeVisible();
      await expect(page.getByRole("region", { name: "Markets" }).getByRole("row").nth(1)).toBeVisible();
    },
  },
  {
    // The feed's launch filter (#274): graduated launches only, each with its stage beside its address.
    name: "feed-launch-graduated",
    path: "/?launch=graduated",
    status: 200,
    ready: async (page) => {
      await expect(page.getByText(/^Showing [\d,]+ of [\d,]+ markets\./)).toBeVisible();
      await expect(page.getByRole("region", { name: "Markets" }).getByRole("button", { name: /^Graduated$/ }).first()).toBeVisible();
    },
  },
  { name: "feed-strategies", path: "/?tab=strategies", status: 200, ready: (page) => expect(page.getByRole("region", { name: "Strategies" }).getByRole("row").nth(1)).toBeVisible() },
  { name: "market", path: `/markets/${CP_MARKET}`, status: 200, ready: marketReady() },
  // A trade link (#130, PIPESCOPE-54): the trade box filled from the address and quoted as if typed.
  {
    name: "market-trade-link",
    path: `/markets/${CP_MARKET}?in=${WSOL}&out=${CP_TOKEN}&amount=0.1`,
    status: 200,
    ready: async (page) => {
      await marketReady()(page);
      const box = page.getByRole("region", { name: "Swap" });
      await expect(box.getByLabel("You pay, fees included")).toHaveValue("0.1");
      await expect(box.getByLabel("Mint to receive")).toHaveValue(CP_TOKEN);
      // Quoted as if typed: the breakdown, unfolded, has the expected output.
      await openCosts(page);
      const costs = page.getByRole("region", { name: "What this swap costs" });
      await expect(costs.locator("dl > div").filter({ has: page.locator("dt", { hasText: /^Expected output/ }) }).locator("dd")).toHaveText(/^[\d.,]+[KMB]? /);
    },
  },
  { name: "market-three-mints", path: `/markets/${THREE_MINT_MARKET}`, status: 200, ready: marketReady() },
  { name: "market-buy-wall", path: `/markets/${BUY_WALL_MARKET}`, status: 200, ready: marketReady("Buy wall AMM") },
  { name: "market-tax", path: `/markets/${TAX_MARKET}`, status: 200, ready: marketReady("Taxes") },
  { name: "market-lending", path: `/markets/${LENDING_MARKET}`, status: 200, ready: marketReady("Lending AMM") },
  { name: "market-contained", path: `/markets/${CONTAINED_MARKET}`, status: 200, ready: marketReady("Containment") },
  // A curve launch's Launch tab (#274): on its curve, graduated with its new market linked, and refunding with its rate.
  { name: "market-launch-on-curve", path: `/markets/${LAUNCH_ON_CURVE}`, status: 200, ready: curveDrawn(true) },
  { name: "market-launch-curve", path: `/markets/${LAUNCH_CURVE_ON_CURVE}`, status: 200, ready: curveDrawn(true) },
  {
    name: "market-launch-graduated",
    path: `/markets/${LAUNCH_GRADUATED}`,
    status: 200,
    ready: async (page) => {
      await curveDrawn(false)(page);
      await expect(page.getByRole("region", { name: "Launch", exact: true }).getByRole("link", { name: `market ${LAUNCH_GRADUATED_INTO.slice(0, 4)}...${LAUNCH_GRADUATED_INTO.slice(-4)}` })).toHaveAttribute("href", `/markets/${LAUNCH_GRADUATED_INTO}`);
    },
  },
  {
    name: "market-launch-refunding",
    path: `/markets/${LAUNCH_REFUNDING}`,
    status: 200,
    ready: async (page) => {
      await curveDrawn(false)(page);
      await expect(page.getByRole("region", { name: "Launch", exact: true }).getByText(/ SOL per token$/)).toBeVisible();
    },
  },
  {
    // Its rate before the first redemption is the quote raised over the tokens sold, not its vault, which holds launch fees and a gift too (#457).
    name: "market-launch-past-deadline",
    path: `/markets/${LAUNCH_PAST_DEADLINE.market}`,
    status: 200,
    ready: async (page) => {
      await curveDrawn(false)(page);
      const panel = page.getByRole("region", { name: "Launch", exact: true });
      await expect(panel.locator(`[data-quote="${LAUNCH_PAST_DEADLINE.raised}"][data-tokens="${LAUNCH_PAST_DEADLINE.sold}"]`)).toBeVisible();
      await expect(panel.getByText(/^What the first redemption would fix now: the quote raised, over the tokens the curve sold\./)).toBeVisible();
    },
  },
  {
    // A launch cancelled before it opened (#457): its stage, no progress, curve or refund, and no trade box.
    name: "market-launch-cancelled",
    path: `/markets/${LAUNCH_CANCELLED}`,
    status: 200,
    ready: async (page) => {
      await expect(page.getByRole("region", { name: "This market cannot be traded" })).toBeVisible();
      await openTab(page, "Launch");
      const panel = page.getByRole("region", { name: "Launch", exact: true });
      await expect(panel.getByText(/^Cancelled This launch of an existing token was cancelled before it opened, for good/)).toBeVisible();
      await expect(panel.getByRole("progressbar")).toHaveCount(0);
      await expect(panel.locator("[data-curve], [data-step], [data-quote]")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Cancelled", exact: true })).toBeVisible();
    },
  },
  {
    // Our tax AMM, whose devnet deployment the hosted deployment verified from its metadata's source (#128):
    // the repository as the author's plain text, the commit its metadata's source names, and Aviary's own run.
    name: "strategy-verified",
    path: `/strategies/${TAX_AMM}`,
    status: 200,
    ready: async (page) => {
      await expect(page.getByRole("region", { name: /^Its markets/ }).getByRole("row").last()).toBeVisible();
      await programReady(page);
      const build = page
        .getByRole("region", { name: "Its program", exact: true })
        .locator("dl > div")
        .filter({ has: page.locator("dt", { hasText: /^Verified build$/ }) })
        .locator("dd");
      await expect(build).toContainText(`github.com/imDev2023/testing-pipeline at commit ${TAX_AMM_COMMIT.slice(0, 7)}`);
      await expect(build.locator("code")).toHaveAttribute("title", TAX_AMM_COMMIT);
      await expect(build.getByRole("link")).toHaveCount(1);
      await expect(build.getByRole("link", { name: "Aviary's build" })).toHaveAttribute("href", /^https:\/\/github\.com\/imDev2023\/testing-pipeline\/actions\/runs\/\d+$/);
      await expect(page.locator('dl[aria-label="Key facts"] [data-stat="build"] dd')).toHaveText(["Verified", `built from commit ${TAX_AMM_COMMIT.slice(0, 7)}`]);
    },
  },
  {
    name: "strategy",
    path: `/strategies/${BUY_WALL_AMM}`,
    status: 200,
    ready: async (page) => {
      await expect(page.getByRole("region", { name: /^Its markets/ }).getByRole("row").last()).toBeVisible();
      await expect(page.getByRole("region", { name: /^Version history/ }).getByRole("row").last()).toBeVisible();
      await programReady(page);
    },
  },
  { name: "create", path: "/create", status: 200, ready: (page) => expect(page.getByRole("region", { name: "Choose a strategy" }).getByRole("listitem").first()).toBeVisible() },
  // Each create form with what its settings earn (#306), on the deployment's own volume and fees.
  {
    name: "create-tax-launch",
    path: `/create?strategy=${TAX_AMM}`,
    status: 200,
    ready: async (page) => {
      await expect(page.getByRole("region", { name: "Launch a tax market" })).toBeVisible();
      await earningsShown(page, ["The suite share", "Tax recipient 1"]);
    },
  },
  {
    name: "create-buy-wall",
    path: `/create?strategy=${BUY_WALL_AMM}`,
    status: 200,
    ready: async (page) => {
      await expect(page.getByRole("region", { name: "The create form" }).getByRole("textbox").first()).toBeVisible();
      await earningsShown(page, ["Fee recipient", "Buy wall", "Designer share", "Suite share"]);
    },
  },
  {
    name: "create-form",
    path: `/create?strategy=${COUNTERFLOW}`,
    status: 200,
    ready: async (page) => {
      const form = page.getByRole("region", { name: "The create form" });
      await form.getByRole("textbox", { name: /^quote_mint a mint/ }).fill(WSOL);
      await form.getByRole("textbox", { name: /\bfee_bps u16\b/ }).fill("30");
      await earningsShown(page, ["Pool fee"], { lines: [/^Counterflow's pool fee is the same on a trade of BEAR/] });
    },
  },
  {
    name: "create-lending",
    path: `/create?strategy=${LENDING_AMM}`,
    status: 200,
    ready: async (page) => {
      await expect(page.getByLabel("LP fee, in basis points", { exact: false })).toHaveValue("30");
      await earningsShown(page, ["LP fee"]);
    },
  },
  {
    // The protocol's share read from Sniper Tax Launch's settings account on devnet.
    name: "create-sniper-tax",
    path: `/create?strategy=${SNIPER_TAX}`,
    status: 200,
    ready: async (page) => {
      const form = page.getByRole("region", { name: "The create form" });
      await form.getByRole("textbox", { name: /^quote_mint an address/ }).fill(WSOL);
      await form.getByRole("textbox", { name: /\btax_start_bps u16\b/ }).fill("9900");
      await form.getByRole("textbox", { name: /\btax_end_bps u16\b/ }).fill("100");
      await form.getByRole("textbox", { name: /\btax_duration_secs u32\b/ }).fill("90");
      await earningsShown(page, ["Creator's share of the tax", "Protocol's share of the tax, 30%"], { lines: [/^Each buy's tax starts at 99% and falls in a straight line to 1% over the first 90 seconds/] });
    },
  },
  { name: "wallet", path: "/wallet", status: 200, ready: (page) => expect(page.getByText(/^Connect a wallet to see what it holds that trades on Pipeline/)).toBeVisible() },
  { name: "search", path: "/search?q=e", status: 200, ready: (page) => expect(page.getByRole("region", { name: /^Mints/ })).toBeVisible() },
  { name: "search-nothing-typed", path: "/search", status: 200, ready: (page) => expect(page.getByRole("list", { name: "Examples" })).toBeVisible() },
  { name: "fees", path: "/fees", status: 200, ready: (page) => expect(page.getByRole("heading", { name: "An example" })).toBeVisible() },
  {
    name: "guide",
    path: "/guide",
    status: 200,
    ready: async (page) => {
      const shown = page.locator("[data-theme-shot]:visible img");
      // One a step and one a step's example (#245), as the shots module the guide draws them from lists them.
      await expect(shown).toHaveCount(Object.keys(GUIDE_SHOTS).length);
      for (const img of await shown.all()) {
        await img.scrollIntoViewIfNeeded();
        await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
      }
      await page.evaluate(() => window.scrollTo(0, 0));
    },
  },
  { name: "strategy-guide", path: "/guide/strategies", status: 200, ready: (page) => expect(page.locator("#each-strategy > section").last()).toBeVisible() },
  { name: "devnet-help", path: "/devnet", status: 200, ready: (page) => expect(page.getByRole("heading", { name: "Get devnet USDC" })).toBeVisible() },
  // The public API page (#276): every read in the API's catalog, the last part the routes left off.
  { name: "api", path: "/api", status: 200, ready: (page) => expect(page.getByRole("heading", { name: "Not on this page" })).toBeVisible() },
  // The single-use AMM offering page (#339): its last card, the decisions it rests on, each linked to the register.
  { name: "single-use", path: "/single-use", status: 200, ready: (page) => expect(page.getByRole("region", { name: "The decisions it rests on" }).getByRole("link", { name: "SINGLE-13" })).toBeVisible() },
  { name: "keeper", path: "/keeper", status: 200, ready: (page) => expect(page.getByRole("heading", { level: 1 })).toBeVisible() },
  { name: "nothing-there", path: `/markets/${UNKNOWN_ADDRESS}`, status: 404, ready: (page) => expect(page.getByText(UNKNOWN_ADDRESS)).toBeVisible() },
  { name: "no-page", path: "/no-such-page", status: 404, ready: (page) => expect(page.getByRole("heading", { name: "No page here" })).toBeVisible() },
];

for (const { name, path, status, ready } of PAGES) {
  test(`${name} on the deployment wears the shell, stays inside the window and calls only the deployment's origins`, async ({ page }, testInfo) => {
    const requested: string[] = [];
    page.on("request", (request) => requested.push(request.url()));
    const failed: string[] = [];
    page.on("response", (response) => {
      if (response.status() >= 400 && !response.request().isNavigationRequest()) failed.push(`${response.status()} ${response.url()}`);
    });

    const response = await page.goto(path);
    expect(response?.status()).toBe(status);
    await ready(page);
    await page.waitForLoadState("networkidle");
    await page.evaluate(() => document.fonts.ready);

    await expectShell(page, requested, DEPLOYED_ORIGINS);
    // Nothing the page asked for was refused, a 429 from the API's per-IP limits included.
    expect(failed).toEqual([]);
    await screenshot(page, testInfo, name);
  });
}

// ---- #244: what the newcomer test found, checked on the deployment's own data ----

const apiJson = async (path: string) => {
  const response = await fetch(`${DEPLOYED_API}${path}`);
  expect(response.status, path).toBe(200);
  return response.json();
};

async function allMarkets(): Promise<Market[]> {
  const all: Market[] = [];
  let before: string | null = null;
  do {
    const page: MarketsPage = MarketsPage.parse(await apiJson(`/v1/markets?limit=100${before ? `&before=${encodeURIComponent(before)}` : ""}`));
    all.push(...page.markets);
    before = page.next;
  } while (before);
  return all;
}

// Data checks, not looks: run once, at the first width and theme.
const once = () => test.skip(test.info().project.name !== "deployed-1440-light", "a check of the deployment's data, run in one project");

/** Whether a record was written by Canary 0.5.2 or later, whose sentences #244 rewrote (CANARY-51); older records keep their words until a run replaces them. */
const rewritten = (harness: string) => {
  const [major = 0, minor = 0, patch = 0] = (harness.match(/^canary\/(\d+)\.(\d+)\.(\d+)$/)?.slice(1) ?? []).map(Number);
  return major > 0 || minor > 5 || (minor === 5 && patch >= 2);
};

/** A few markets of each strategy with Canary results, those whose rows lead with a result first, then by address. */
function canarySample(all: readonly Market[]): Market[] {
  const byStrategy = new Map<string, Market[]>();
  for (const m of all) if (m.canary) byStrategy.set(m.strategy, [...(byStrategy.get(m.strategy) ?? []), m]);
  return [...byStrategy.values()].flatMap((own) =>
    [...own].sort((a, b) => Number(Boolean(b.canary?.lead)) - Number(Boolean(a.canary?.lead)) || a.address.localeCompare(b.address)).slice(0, CANARY_SENTENCE_MARKETS_PER_STRATEGY),
  );
}

test("no Canary sentence on a sample of each strategy's markets prints a raw number, names a mint by its place, or reads a range from a value to itself", async () => {
  once();
  test.setTimeout(15 * 60_000);
  const faults: string[] = [];
  let sentences = 0;
  let older = 0;
  const markets = canarySample(await allMarkets());
  for (const market of markets) {
    const canary = CanaryResults.parse(await apiJson(`/v1/markets/${market.address}/canary`));
    const results = canary.results.filter((r) => rewritten(r.harness));
    older += canary.results.length - results.length;
    // The row's phrase is built from the results when read, so it is checked only once every result is rewritten.
    const phrase = canary.summary?.lead && results.length === canary.results.length ? [canary.summary.lead.phrase] : [];
    const words = [...results.flatMap((r) => [r.reason, ...r.steps.flatMap((g) => g.steps.map((s) => s.label))]), ...phrase];
    sentences += words.length;
    for (const sentence of words) for (const fault of sentenceFaults(sentence)) faults.push(`${market.address}: ${fault} in "${sentence}"`);
  }
  console.log(`${markets.length} markets, ${sentences} sentences and labels from canary/0.5.2 or later, ${faults.length} faults; ${older} older results not checked`);
  expect(sentences).toBeGreaterThan(0);
  expect(faults.slice(0, 20)).toEqual([]);
});

test("the strategies' rows never read a range of returns from a value to itself", async ({ page }) => {
  once();
  await page.goto("/?tab=strategies");
  const rows = page.getByRole("region", { name: "Strategies" }).getByRole("row");
  await expect(rows.nth(1)).toBeVisible();
  for (const text of await rows.allInnerTexts()) expect(sentenceFaults(text).filter((f) => f.startsWith("a range")), text).toEqual([]);
});

test("wrapped SOL's facts say its mint keeps no supply, never a supply of 0", async ({ page }) => {
  once();
  await page.goto(`/markets/${CP_MARKET}`);
  await factsReady(page, ["Its mints"]);
  const sol = page.getByRole("region", { name: "Facts" }).getByLabel("Mint So11111111111111111111111111111111111111112");
  await expect(sol.getByRole("definition").filter({ hasText: /^None kept: wrapped SOL is SOL held in token accounts/ })).toBeVisible();
  await expect(sol.getByText("Decimals, supply")).toHaveCount(0);
});

test("the test trader's holdings list each token under markets named by a pair that holds it", async () => {
  once();
  const holdings = Holdings.parse(await apiJson(`/v1/traders/${TEST_TRADER}/holdings`));
  for (const h of holdings.holdings) for (const pair of h.markets) expect([pair.base_mint, pair.quote_mint], `${h.mint} under ${pair.address}`).toContain(h.mint);
});

// The public API page (#276): each example request the page shows, on the hosted deployment's address
// as the page prints it, asked of the deployment under test (the hosted one unless E2E_DEPLOYED_API
// names another), answers 200 with what its route's schema accepts, never a stale copy, with the same
// fields at its top as the example answer the page prints, and nothing an upgrade has staled (#440: a
// version no longer current, a market stranded or unreadable). Every example is asked, and each one that
// fails is named with why, so one run says which examples to move.
test("every example request on the API page is answered by the hosted deployment as the page shows", async ({ page }) => {
  once();
  test.setTimeout(5 * 60_000);
  await page.goto("/api");
  const shown = await page.locator("[data-example-request]").evaluateAll((codes) =>
    codes.map((code) => ({ route: code.closest("[data-route]")?.getAttribute("data-route") ?? "", url: (code.textContent ?? "").trim() })),
  );
  expect(shown.map((s) => s.route).sort()).toEqual(PUBLIC_READS.map((read) => read.path).sort());
  const faults: string[] = [];
  for (const { route, url } of shown) {
    const read = PUBLIC_READS.find((r) => r.path === route)!;
    const fault = (why: string) => faults.push(`${url}: ${why}`);
    // The page shows the example this commit's catalog names: an example moved since the deploy waits for the next one.
    if (url !== `${PUBLIC_API.url}${read.example}`) fault(`the page shows it, but this commit's catalog asks ${read.example}: deploy the web app`);
    const response = await fetch(`${DEPLOYED_API}${read.example}`);
    if (response.status !== 200) {
      fault(`answered ${response.status}`);
      continue;
    }
    const answer: { json: { safeParse(body: unknown): { success: boolean; error?: unknown } } } | { image: true } = read.answer;
    const example = API_EXAMPLES.answers[read.example];
    if ("json" in answer) {
      const body = (await response.json()) as Record<string, unknown>;
      const parsed = answer.json.safeParse(body);
      if (!parsed.success) fault(`its answer is not one its schema accepts: ${String(parsed.error)}`);
      if ("stale" in body) fault("answered from the last good copy (stale)");
      for (const why of staleExample(body)) fault(why);
      if (example?.kind !== "json") fault("the page shows no example answer for it");
      else {
        const fields = Object.keys(body).sort().join(", ");
        const recorded = Object.keys(example.body as object).sort().join(", ");
        if (fields !== recorded) fault(`its answer's fields (${fields}) are not the example's (${recorded}): record the examples again`);
      }
    } else {
      if (!response.headers.get("content-type")?.startsWith("image/")) fault(`answered ${response.headers.get("content-type")}, not an image`);
      if (example?.kind !== "image") fault("the page shows no example image for it");
    }
  }
  expect(faults, "examples on the API page that the deployment does not answer as the page shows").toEqual([]);
  console.log(`${shown.length} example requests answered by ${DEPLOYED_API}`);
});

// ---- #275: the strategies with a card whose metadata gives no name, named by Aviary from a published source ----

/** The four #275 named (PIPESCOPE-208), each under the name `AVIARY_STRATEGY_NAMES` gives it. */
const NAMED_BY_AVIARY_275 = ["2TmcmquxnCB8AHoLmLJFYxZnVQdm9pREMEsmHqByQq7G", "4scUVyL9JbLjvkppBk8PYNGRPMCQfp7ppdBFkthDYPLA", "4LHmX6x7xgB2eNeuRsuF3U3huhFoyfYeddRLzsBwzvPc", "4ajWF6Y3wsxXUbvvaEu7ZcA2RosB1YfaXcqot8kguwJD"].map((program) => ({ program, name: aviaryStrategyName(program)! }));

const short = (address: string) => `${address.slice(0, 4)}...${address.slice(-4)}`;

test("each strategy Aviary names from a published source shows its name in its page's heading and title, search and the feed's rows, and no wallet row lists it by address", async ({ page }) => {
  once();
  test.setTimeout(10 * 60_000);
  for (const { program, name } of NAMED_BY_AVIARY_275) expect(name, program).toBeTruthy();
  // The API has no name from their metadata: the name shown is Aviary's.
  const { strategies } = StrategiesList.parse(await apiJson("/v1/strategies"));
  for (const { program } of NAMED_BY_AVIARY_275) expect(strategies.find((s) => s.program === program), program).toMatchObject({ name: null });

  // The feed's markets, every page of them loaded; the rows are read from the feed itself, since its
  // first page is a shared copy (#283) that a market created a moment ago may not be in yet.
  await page.goto("/");
  const feed = page.getByRole("region", { name: "Markets" });
  const rows = feed.locator("tbody tr");
  await expect(rows.first()).toBeVisible();
  const more = page.getByRole("button", { name: /^Show \d+ more markets$/ });
  while (await more.isVisible()) {
    const before = await rows.count();
    await more.click();
    await expect.poll(() => rows.count()).toBeGreaterThan(before);
  }
  for (const { program, name } of NAMED_BY_AVIARY_275) {
    // Each row of its markets names it, set plainly and marked "named by Aviary" with why in its tip (#401), and there is at least one.
    const own = rows.filter({ has: page.locator(`[title="${program}"]`) });
    expect(await own.count(), `${name}'s rows in the feed`).toBeGreaterThan(0);
    for (const row of await own.all()) {
      await expect(row.getByText(name, { exact: true }), name).toBeVisible();
      const mark = row.getByRole("button", { name: "named by Aviary" });
      await mark.hover();
      await expect(row.getByRole("tooltip")).toHaveText("Metadata unavailable: Aviary names it from a published source.");
      // Closed before the next row's: an open tip lies over the mark of the row under it.
      await page.mouse.move(0, 0);
      await expect(page.getByRole("tooltip")).toHaveCount(0);
    }
  }

  // Its row in the feed's strategies tab.
  await page.goto("/?tab=strategies");
  const tab = page.getByRole("region", { name: "Strategies" });
  for (const { program, name } of NAMED_BY_AVIARY_275) {
    const row = tab.locator("tr", { has: page.locator(`[title="${program}"]`) });
    await expect(row.getByText(name, { exact: true }), name).toBeVisible();
    await expect(row.getByText("Named by Aviary; metadata unavailable", { exact: true })).toBeVisible();
  }

  // The wallet names markets by their pairs and no strategy (docs/spec/pipescope-screens.md, Wallet page),
  // so no row of the test trader's holdings or swaps lists any of them by address (#275, as settled on the ticket).
  const wallet = JSON.stringify([
    Holdings.parse(await apiJson(`/v1/traders/${TEST_TRADER}/holdings`)),
    TraderTradesPage.parse(await apiJson(`/v1/traders/${TEST_TRADER}/trades?limit=40`)),
  ]);
  for (const { program, name } of NAMED_BY_AVIARY_275) expect(wallet, `${name} in the wallet's rows`).not.toContain(program);

  for (const { program, name } of NAMED_BY_AVIARY_275) {
    // Its page's heading and the browser's title.
    await page.goto(`/strategies/${program}`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(name);
    await expect(page).toHaveTitle(`${name} (${short(program)}) · Aviary`);
    // Search finds it by its name, in the API and on the page.
    const found = SearchResults.parse(await apiJson(`/v1/search?q=${encodeURIComponent(name)}`));
    expect(found.strategies.results.map((s) => s.program), name).toContain(program);
    await page.goto(`/search?q=${encodeURIComponent(name)}`);
    const item = page.getByRole("region", { name: /^Strategies/ }).getByRole("listitem").filter({ hasText: short(program) });
    await expect(item.getByText(name, { exact: true })).toBeVisible();
    await expect(item.getByText("Named by Aviary; metadata unavailable", { exact: true })).toBeVisible();
  }
});

// ---- #130: arriving from Telegram, on the deployment ----

test("the deployment links to Telegram exactly as far as its API names handles: with none, nowhere", async ({ page }) => {
  once();
  const handles = TelegramHandles.parse(await apiJson("/v1/telegram"));
  for (const path of ["/", `/markets/${CP_MARKET}`, `/strategies/${TAX_AMM}`]) {
    await page.goto(path);
    await expect(page.getByRole("contentinfo")).toBeVisible();
    const expected = [
      ...(handles.bot ? [`https://t.me/${handles.bot}`] : []),
      ...(handles.channel ? [`https://t.me/${handles.channel}`] : []),
      ...(handles.bot && path !== "/" ? [`https://t.me/${handles.bot}?start=${path.split("/").pop()}`] : []),
    ];
    await expect.poll(async () => (await page.locator(TELEGRAM_LINKS).evaluateAll((links) => links.map((a) => a.getAttribute("href")))).sort(), { message: path }).toEqual(expected.sort());
    // Aviary's own Telegram words, never a token's or a strategy's text, which devnet's users write.
    if (!handles.bot) await expect(page.getByRole("link", { name: "Get alerts in Telegram" })).toHaveCount(0);
    if (!handles.bot && !handles.channel) await expect(page.getByRole("contentinfo").getByText("Official on Telegram:")).toHaveCount(0);
  }
});

test("on a phone with no wallet, a trade link's page offers the three wallets' browse links", async ({ browser }, testInfo) => {
  const { viewport, colorScheme } = testInfo.project.use;
  test.skip((viewport?.width ?? 1440) > 390, "a phone's width");
  const phone = await browser.newContext({
    viewport,
    colorScheme,
    isMobile: true,
    hasTouch: true,
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Telegram-iOS/11.4",
  });
  try {
    const page = await phone.newPage();
    await page.goto(`/markets/${CP_MARKET}?in=${WSOL}&out=${CP_TOKEN}&amount=0.1`);
    const menu = page.getByRole("menu", { name: "Choose a wallet" });
    await expect(async () => {
      if (!(await menu.isVisible())) await page.getByRole("banner").getByRole("button", { name: "Connect wallet" }).click();
      await expect(menu.getByRole("menuitem", { name: "Open in Phantom" })).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 30_000 });
    const url = new URL(page.url());
    const encoded = `${encodeURIComponent(url.href)}?ref=${encodeURIComponent(url.origin)}`;
    await expect(menu.getByRole("menuitem")).toHaveCount(3);
    await expect(menu.getByRole("menuitem", { name: "Open in Phantom" })).toHaveAttribute("href", `https://phantom.com/ul/browse/${encoded}`);
    await expect(menu.getByRole("menuitem", { name: "Open in Solflare" })).toHaveAttribute("href", `https://solflare.com/ul/v1/browse/${encoded}`);
    await expect(menu.getByRole("menuitem", { name: "Open in Backpack" })).toHaveAttribute("href", `https://backpack.app/ul/v1/browse/${encoded}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    const body = await page.screenshot({ path: `${import.meta.dirname}/../screenshots/${testInfo.project.name}/phone-chooser.png`, animations: "disabled" });
    await testInfo.attach("phone-chooser", { body, contentType: "image/png" });
  } finally {
    await phone.close();
  }
});

// #417, #425: no part of a market page moves once drawn while the page loads, on a market of each of our
// products, Counterflow's and one with no trade, at every width and in both themes.
for (const { what, market } of LOAD_MARKETS) {
  test(`no part of the market page moves once drawn while it loads: ${what} (#425)`, async ({ page }) => {
    await openMarketWatchingItLoad(page, market);
    await expectNothingMovedAsItLoaded(page);
  });
}
