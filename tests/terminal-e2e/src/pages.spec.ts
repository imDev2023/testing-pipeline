// Every page this ticket adds, at 1440, 390 and 360 px in the light and the dark theme
// (PIPESCOPE-96): it wears the shell, nothing scrolls sideways, it requests nothing from any origin but
// Aviary's own, fonts included, and its screenshot is saved for the PR.
import { expect, type Locator, type Page } from "@playwright/test";
import { test } from "./reader";
import { postKeeperHeartbeat, seedKeeperRecords } from "./keeper";
import { screenshot } from "./screenshot";
import { CP_MARKET, readAsUnstranded, REFUSING_MARKET, THREE_MINT_MARKET } from "./markets";
import { CANARY_CURVE_STRATEGY, CANARY_MARKETS, CANARY_TAX_STRATEGY, canaryRecordsStale } from "./canary";
import { VERIFIED_COMMIT, VERIFIED_PATH, VERIFIED_RUN_URL, VERIFIED_STRATEGY } from "./verifiedBuild";
import { EXPLAINED_MARKET, EXPLAINED_STRATEGY, HOSTILE_TEXT } from "./explanation";
import { ORGANIC_MARKET, seedOrganicTrading } from "./organic";
import { controlKinds, controlStates, isBelow, markerlessDisclosures, overflowingTips, stretchedText } from "./look";
import { expectShell } from "./shell";
import { OWN_ORIGINS, WAIT_SCALE } from "./target";
import { connectTestWallet, installTestWallet } from "./wallet";
import { expectNoTradePanel, marketTab, openCosts, openTab } from "./marketTabs";
import { earningsShown } from "./earnings";
import { GUIDE_SHOTS } from "../../../apps/terminal-web/src/content/guide-shots";


const UNKNOWN_ADDRESS = "6efYq3Jt7k2bQxW9pLm4nR8sV1uZcA5dHgE2oTiwdnYp";

// A market and a strategy of devnet's, both in the recorded fixtures: the buy wall AMM's demo market and its strategy.
const MARKET = "7BctWoaSumdxkMBCXxMum59NV5CZJBvC33SCrcGa5CAK";
const STRATEGY = "BmXEmoN2PubGxDFae8BzxKZv4ZPaXULWYVGGLHsZg4V6";
// A strategy whose metadata link does not answer, and a market whose token has a transfer hook and a transfer fee.
const STRATEGY_UNAVAILABLE = "yRptCdde1du1JYR2DcNFtLC1fkp5Asd6rE3XSvZoUFx";
const MARKET_HOOKED = "8XUe71aQTkUrP8SZfL2Z6PuXgdzYe9szTLEqiExrVyMW";
// Aviary's token-image check market on devnet (deployments/devnet-demo-token-image.json): its token names an image Aviary keeps.
const MARKET_TOKEN_IMAGE = "4DZbJgcdZyZUoYxKsN8atmMjTipBQ3zd6Yjzkp2i5HsR";
// Markets whose strategy's metadata is unreachable, fails Pipeline's validator, or holds Pipeline's old
// `actions` section (PIPESCOPE-141); and the tax AMM's demo market (deployments/devnet-demo-tax-amm.json),
// whose tax side is wrapped SOL, and the suite share's wallet, whose slot anyone may pay out.
const MARKET_METADATA_UNREACHABLE = "ChLMN5jumUA3E9WBmoXUNma3SJk4sgUmWpzhAS2ifv69";
const MARKET_METADATA_INVALID = "CmDa9bCsmeDHNUp2KYv9DEGMA2nhQcxCkwQoZ7GfagVh";
const MARKET_OLD_ACTIONS = "EdMom6pkDgCgXZFSmrEadPRnZDEyqbAg9xDVKrnusSQT";
const TAX_MARKET = "4oPAw2WtnusKZxW8aprTc1Ldk3MyhiQdBeRFmfGhFJ9c";
const SUITE_TREASURY = "CbqE9TtDJf67xFnXybBrzV6Tg4Mw71hX2VhWcm4R9VZF";
const TAX_AMM = "J4sA9oSJKgJukRid3ZzuYppHtUT8gu1psW57J9xonW9t";
// Devnet's Counterflow strategy, whose metadata has a create form and which is none of ours.
const COUNTERFLOW = "9jd6k8HQkcU2jxe2AcTZVLDGccbo3S8Py6e6E6Aee7QP";
const SNIPER_TAX = "EZwLuZ8mSiBoeKtbHwQK4kxCqqj4JuureT1kHpTK3i6b";
const LENDING_AMM = "Ewbh5n8pSFuq1ebQkLajDEFjXbX44m3ngPxznfjH1KtG";
// Counterflow's wrapped SOL market and its BEAR, and its rent test market (#235; its guide's devnet markets).
const COUNTERFLOW_WSOL_MARKET = "21kzC1K8g5yTNCNBwYEsnoTqKXpQNSw9xg9V4kRqX8w4";
const COUNTERFLOW_WSOL_BEAR = "5wvbwKUQ4UXezPEZKxZ6QAcd2UrzW9fMrKRj6m9dHC9N";
const COUNTERFLOW_RENT_MARKET = "MUhEFhnK7dnoDdZFhRAobBZEcFKJdCLxX5Q1gDFWjvF";
const WSOL_MINT = "So11111111111111111111111111111111111111112";
// Aviary's image-check token (deployments/devnet-demo-token-image.json), which the tax AMM's launch form reads.
const TOKEN_IMAGE_CHECK = "6jtEmUreNsX6B7xwnqjB4D3bSASwTZTweL16bk8xHD7D";
// A market no swap has gone through, and one with a single swap, whose lone candle the chart still draws.
const MARKET_WITHOUT_TRADES = "DH7QCdTHGsjHcsm7SgXYRgdQvX34VT8oMQkFWVoCe3SQ";
const MARKET_WITH_ONE_TRADE = "7Vh9qtYfzaiu4nYwQGaBBZ4JpB1cXM4MoJakjXcpVLcz";
// Pipeline UBC launches in the recorded fixtures (#274): one graduated into Pipeline's example pool, one
// refunding after its deadline, and one whose curve an earlier version wrote, which Aviary cannot read.
const LAUNCH_GRADUATED = "C3iX1FDoRCC94bDYcHf1UADeJ52UigXhnQpANNcQ5QhF";
const LAUNCH_GRADUATED_INTO = "DAVFWEMBuNXSShXGqWj8ACuaApj5ckDxR2pbyP9mus9n";
const LAUNCH_REFUNDING = "89abfmksRM6SGH58Ffp2CJTQgMgFRyeRY53KHQduXpHS";
const LAUNCH_UNREADABLE = "DsCpSaT1HSSEgyYcH6xQToM623z9vpQ2hoqiQBFpEuVj";
// The launch curve's market on its curve in the recorded fixtures (#305): a curve that rises ten thousand times.
const LAUNCH_ON_CURVE = "DAWRtFaUTuRWrH3SVtJetCvYBbvYvkR4tneMqtCwZsEf";
/** An address as the pages shorten it: its first and last four characters. */
const short = (address: string) => `${address.slice(0, 4)}...${address.slice(-4)}`;
// The lending AMM's demo market (#87), with its panel and its history (#88).
const MARKET_LENDING = "AMJ4eVWMgqc9hZMmKDipbvwU6EQkmAvhUf4F42dNSDuu";

/** A token image has loaded and has a picture: one that failed is complete too, so its width says. */
const imageLoaded = (img: Locator) => expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);

/** The guide (#233) has loaded with each step's screenshot in the page's theme, each scrolled to so it loads. */
const guideReady = async (page: Page) => {
  await expect(page.getByRole("heading", { name: "How to use Aviary", level: 1 })).toBeVisible();
  const shown = page.locator("[data-theme-shot]:visible img");
  await expect(shown).toHaveCount(Object.keys(GUIDE_SHOTS).length);
  for (const img of await shown.all()) {
    await img.scrollIntoViewIfNeeded();
    await imageLoaded(img);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
};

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
  // No build of its source matched, and the facts say so in words (#290, #128).
  await expect(program.locator("dl > div").filter({ has: page.locator("dt", { hasText: /^Verified build$/ }) }).locator("dd")).toHaveText("Not verified: no build of its source matched");
};

/** The strategy's forms under Actions have loaded: its forms, or why it has none. */
const actionsReady = async (page: Page) => {
  await openTab(page, "Actions");
  await expect(page.getByRole("region", { name: "Actions" })).toHaveAttribute("aria-busy", "false");
};

/** A market page is ready once its chart, or the panel that stands in for it, its trades, its forms and its facts have loaded; it is left on Trades, the tab it opens on. */
const marketReady = (chart: "chart" | "none") => async (page: Page) => {
  await expect(page.getByRole("link", { name: "Explorer" }).first()).toBeVisible();
  await factsReady(page, ["This market", "Its strategy", "Its mints"]);
  await actionsReady(page);
  await openTab(page, "Trades");
  const trades = page.getByRole("region", { name: "Trades" });
  if (chart === "chart") {
    await expect(page.getByText(/^From [\d,]+ swaps? through Pipeline on this market so far, /)).toBeVisible();
    await expect(trades.getByRole("table")).toBeVisible();
    // Which price the head shows, and what Trades' figures count (#243); the 24 h change beside it, when the day has trades (#263).
    await expect(page.getByText(/, last trade's price before fees$/)).toBeVisible();
    // Trades is a table with its head on wide screens and three short lines a trade on a phone, where its head is not drawn (#289); its cells keep their columns' names for a screen reader.
    await expect(trades.locator("thead th", { hasText: /^Paid, fees included$/ })).toBeAttached();
    await expect(trades.locator("tbody td").filter({ hasText: /^Paid, fees included/ }).first()).toBeAttached();
    await expect(trades.getByText(/^Paid includes each fee taken from what was paid, Pipeline's and any integrator's/)).toBeVisible();
  } else {
    await expect(page.getByText("No swap has gone through Pipeline on this market yet, so there is no price to chart.")).toBeVisible();
    await expect(trades.getByText("No swap has gone through Pipeline on this market yet.")).toBeVisible();
  }
};

/**
 * A Counterflow market's page (#235): ready once its Counterflow panel has read the pool, and with the
 * test wallet on the wrapped SOL market, a Short of a fixed amount of BEAR quoted, its cost ending with
 * the most that can leave the wallet.
 */
const counterflowReady = (then: "read" | "rent" | "exact-out") => async (page: Page) => {
  await marketReady("chart")(page);
  await openTab(page, "Counterflow");
  const panel = page.getByRole("region", { name: "Counterflow" });
  await expect(panel.getByText(/^Read from the pool at slot [\d,]+,/)).toBeVisible();
  for (const part of ["Roles", "Prices", "Shorts", ...(then === "rent" ? ["Rent"] : [])]) await expect(panel.getByRole("heading", { name: part, exact: true })).toBeVisible();
  await factsReady(page, ["Counterflow's risks", "Counterflow's trust flags"]);
  if (then !== "exact-out") return;
  // The market's liquidity, every vault in the pair's order with each token named and its BEAR's words where
  // they stand (#250), here since the feed's row shows the quote side alone (#262).
  await expect(page.getByRole("region", { name: "Facts" }).locator('dt:text-is("Liquidity") + dd').first()).toHaveText(
    /^[\d.,]+[MB]? CYkR\.\.\.5W7Z\s+[\d.,]+[MB]?\s*SOL\s+Short CYkR\.\.\.5W7Z none held: the pool mints it for each buy and burns it on each sale$/,
  );
  await connectTestWallet(page, page.getByRole("banner").getByRole("button", { name: "Connect wallet" }));
  await swapBox(page).getByLabel("Mint to receive").selectOption(COUNTERFLOW_WSOL_BEAR);
  await swapBox(page).getByRole("group", { name: "The amount you type fixes" }).getByRole("button", { name: "What you receive" }).click();
  await swapBox(page).getByLabel("You receive, exactly").fill("1000");
  await openCosts(page);
  await expect(page.getByRole("region", { name: "What this swap costs" }).getByText("Leaves your wallet, at most, after 1% slippage")).toBeVisible();
  await expect(swapBox(page).getByRole("button", { name: "Review swap" })).toBeEnabled();
};

/** The trade box on Pipeline's example market, 0.1 SOL typed: quoted, and with the test wallet, reviewed or failed. */
const swapBox = (page: Page) => page.getByRole("region", { name: "Swap" });
const typed = (amount: string, wallet: "connect" | "none", then: "quote" | "review" | "failed" | "refused") => async (page: Page) => {
  await marketReady("chart")(page);
  if (wallet === "connect") await connectTestWallet(page, page.getByRole("banner").getByRole("button", { name: "Connect wallet" }));
  await swapBox(page).getByLabel("You pay, fees included").fill(amount);
  if (then === "refused") return void (await expect(swapBox(page).getByText(/^No quote: /)).toBeVisible());
  await openCosts(page);
  await expect(page.getByRole("region", { name: "What this swap costs" }).getByText("Leaves your wallet")).toBeVisible();
  await expect(swapBox(page).getByRole("button", { name: wallet === "connect" ? "Review swap" : "Connect wallet" })).toBeEnabled();
  if (then === "quote") return;
  await swapBox(page).getByRole("button", { name: "Review swap" }).click();
  const review = page.getByRole("region", { name: "Review this swap" });
  if (then === "review") await expect(review.getByRole("button", { name: "Sign in wallet" })).toBeEnabled();
  else {
    await expect(review.getByText("The simulation failed, so there is nothing to sign.")).toBeVisible();
    await review.getByText(/^The program's last \d+ log lines?$/).click();
  }
};

/** Skips a page test whose Canary records were not seeded (./canary), before it reads anything of them, as a card's or a strategy page's test does. */
const skipUnlessSeeded = async (records: keyof typeof CANARY_MARKETS) => {
  const stale = await canaryRecordsStale(records);
  test.skip(stale !== null, `${stale}: not seeded on this run, so there is nothing of theirs to check`);
};

/**
 * What Canary saw has loaded on a market page, with its mark beside its heading. A market whose page
 * shows the stored records (src/canary.ts) names them, and its test is skipped, saying why, when they
 * were not seeded: on live devnet, once its strategy has been upgraded since they were taken.
 */
const canaryReady = async (page: Page, records?: keyof typeof CANARY_MARKETS) => {
  if (records) {
    const stale = await canaryRecordsStale(records);
    test.skip(stale !== null, `${stale}: not seeded on this run, so there is nothing of theirs to check`);
  }
  await openTab(page, "Canary's checks");
  const saw = page.getByRole("region", { name: "What Canary saw" });
  await expect(saw.getByText(/^Canary traded a private copy of this market on /)).toBeVisible();
  await expect(saw.getByRole("heading", { name: "What Canary saw" }).locator('[data-canary="mark"]')).toBeVisible();
};

/** One of a market page's action forms, by its author's label, opened. */
const actionForm = async (page: Page, label: string) => {
  await openTab(page, "Actions");
  const form = page.locator("details").filter({ has: page.locator("summary").getByText(label, { exact: true }) });
  if ((await form.getAttribute("open")) === null) await form.locator("summary").click();
  return form;
};

/** The tax AMM's demo market with the test wallet: an action's form filled and simulated, its review passed or refused. */
const actionReviewed = (label: string, inputs: Record<string, string>, args: Record<string, string>, then: "passed" | "refused") => async (page: Page) => {
  await marketReady("chart")(page);
  await connectTestWallet(page, page.getByRole("banner").getByRole("button", { name: "Connect wallet" }));
  const form = await actionForm(page, label);
  for (const [name, value] of Object.entries(inputs)) await form.getByRole("textbox", { name: new RegExp(`^${name} an? `) }).fill(value);
  for (const [name, value] of Object.entries(args)) await form.getByRole("textbox", { name: new RegExp(` ${name} (u8|u16|u64|pubkey)`) }).fill(value);
  await form.getByRole("button", { name: "Simulate this action" }).click();
  const review = form.getByRole("region", { name: "Review this action" });
  if (then === "passed") {
    await expect(review.getByText(/This is what signing would change in your wallet:$/)).toBeVisible({ timeout: 30_000 * WAIT_SCALE });
    await expect(review.getByRole("button", { name: "Sign in wallet" })).toBeEnabled();
  } else {
    await expect(review.getByText("The simulation failed, so there is nothing to sign.")).toBeVisible({ timeout: 30_000 * WAIT_SCALE });
    await review.getByText(/^The program's last \d+ log lines?$/).click();
  }
  await form.scrollIntoViewIfNeeded();
};

/** The tax AMM's panel on a tax market's page (#75) has read the market: its rates, its slots and its liquidity. */
const taxPanelReady = (then: "read" | "payout") => async (page: Page) => {
  await marketReady("chart")(page);
  await openTab(page, "Taxes");
  const panel = page.getByRole("region", { name: "Taxes" });
  await expect(panel.getByText(/^Read from the market's state at slot [\d,]+\./)).toBeVisible();
  for (const part of ["Rates", "Where every tax goes", "Collected and owed", "Liquidity"]) await expect(panel.getByRole("heading", { name: part, exact: true })).toBeVisible();
  await expect(panel.getByText(/^The keeper runner/).first()).toBeVisible();
  if (then === "read") return;
  await connectTestWallet(page, page.getByRole("banner").getByRole("button", { name: "Connect wallet" }));
  await panel.getByRole("button", { name: "Pay out the suite share" }).click();
  const review = panel.getByRole("region", { name: "Review: pay out the suite share" });
  await expect(review.getByText(/This is what signing would change in your wallet:$/)).toBeVisible({ timeout: 30_000 * WAIT_SCALE });
  await expect(review.getByRole("button", { name: "Sign in wallet" })).toBeEnabled();
  await review.scrollIntoViewIfNeeded();
};

/** The tax AMM's launch form on the create page (#75), filled with Aviary's image-check token against SOL: its facts and the whole split shown. */
const taxLaunchFilled = async (page: Page) => {
  const launch = page.getByRole("region", { name: "Launch a tax market" });
  await connectTestWallet(page, page.getByRole("banner").getByRole("button", { name: "Connect wallet" }));
  await launch.getByLabel("Its mint, by address").fill(TOKEN_IMAGE_CHECK);
  await expect(launch.getByLabel("The token's facts")).toBeVisible();
  await launch.getByLabel("Tax recipient 1's share, in percent").fill("60");
  await launch.getByRole("button", { name: "Add a recipient" }).click();
  await launch.getByLabel("Tax recipient 2", { exact: true }).fill(SUITE_TREASURY);
  await launch.getByLabel("Tax recipient 2's share, in percent").fill("40");
  await launch.getByLabel(/^Amount of /).first().fill("100000");
  await launch.getByLabel("Amount of SOL").fill("0.5");
  // The suite share and the two recipients; at narrow widths the table's head is hidden, so only rows with cells count.
  await expect(launch.getByRole("table", { name: "The whole split of every tax, before you sign" }).getByRole("row").filter({ has: page.getByRole("cell") })).toHaveCount(3);
  await expect(launch.getByRole("button", { name: "Simulate the launch" })).toBeEnabled();
  await earningsShown(page, ["The suite share", "Tax recipient 1", "Tax recipient 2"]);
};

/**
 * The containment hook in Aviary (#76), on contained tokens our launch script put on devnet
 * (deployments/devnet-demo-containment-hook*.json): demo token 3, still contained until 22 Dec 2026,
 * whose panel shows the goal, the deadline and no Unlock button, whose trade box says the rule before
 * a buy and whose facts carry both hook flags; and the home markets of tokens unlocked by the goal and
 * by the deadline, whose facts carry neither.
 */
const CONTAINED_MARKET = "6eqVrhnojqZpW9bZCpYYYRUnxuNUeStTXinNuA6f4yQ3";
const CONTAINED_MINT = "2e1iecsWF5aHFsuKCgUi5j5DW7wXyWRnsBMTkDHBmcXR";
const UNLOCKED_BY_GOAL_MARKET = "8kiwknCnG7bYCpPPM2QUhdftsYxQwK6LmRnAhYUJotNX";
const CONTAINED_RULE = "This token can only be bought and sold in this market until it unlocks, and cannot be sent to another wallet.";

/** The facts panel's part for a market's first mint, the token. */
const tokenFacts = (page: Page) => page.getByRole("region", { name: "Facts" }).getByRole("region", { name: "Its mints" });

const containmentReady = (state: "contained" | "goal" | "deadline") => async (page: Page) => {
  await marketReady("chart")(page);
  await openTab(page, "Containment");
  const panel = page.getByRole("region", { name: "Containment", exact: true });
  await expect(panel.getByText(/^Read from the chain at slot [\d,]+\./)).toBeVisible();
  // Before the unlock is due, and once unlocked, there is no Unlock button.
  await expect(panel.getByRole("button", { name: /unlock/i })).toHaveCount(0);
  if (state === "contained") {
    await expect(panel.getByText(`Contained ${CONTAINED_RULE}`)).toBeVisible();
    await expect(panel.getByRole("progressbar", { name: "Tax collected against the goal" })).toBeVisible();
    // The time left is its two largest units, the hours left out when they are zero ("in 23 days"), as
    // they are for an hour each day before 22:01 UTC (#261 met it).
    await expect(panel.getByText(/^22 Dec 2026, 22:01 UTC, in \d+ days?(?: \d+ hours?)?$/)).toBeVisible();
    for (const part of ["The unlock", "Who could reach the goal cheaply", "Supply"]) await expect(panel.getByRole("heading", { name: part, exact: true })).toBeVisible();
    await expect(panel.getByText("Weak terms")).toBeVisible();
    // The trade box opens on a buy of the token, so the rule sits above its button.
    await expect(swapBox(page).getByRole("note").filter({ hasText: CONTAINED_RULE })).toBeVisible();
    await openTab(page, "Facts");
    await expect(tokenFacts(page).getByText("transfer-hook", { exact: true })).toBeVisible();
    await expect(tokenFacts(page).getByText("transfer-hook-authority", { exact: true })).toBeVisible();
  } else {
    await expect(panel.getByText(state === "goal" ? /^Unlocked on 23 Nov 2026, 16:53 UTC, by reaching its goal(\.|, booked by \d+ swaps? from \d+ traders?: anyone can pay the tax that reaches a goal, an insider included\.)/ : /^Unlocked on 23 Nov 2026, 16:52 UTC, by its deadline\./)).toBeVisible();
    await expect(panel.getByText(CONTAINED_RULE)).toHaveCount(0);
    await expect(swapBox(page).getByText(CONTAINED_RULE)).toHaveCount(0);
    await openTab(page, "Facts");
    await expect(tokenFacts(page).getByText("transfer-hook", { exact: true })).toHaveCount(0);
    await expect(tokenFacts(page).getByText("transfer-hook-authority", { exact: true })).toHaveCount(0);
  }
  await openTab(page, "Containment");
  await panel.scrollIntoViewIfNeeded();
};

/** The tax AMM's launch form refusing a contained token's mint, before any signature (#76). */
const taxLaunchRefusesContained = async (page: Page) => {
  const launch = page.getByRole("region", { name: "Launch a tax market" });
  await connectTestWallet(page, page.getByRole("banner").getByRole("button", { name: "Connect wallet" }));
  await launch.getByLabel("Its mint, by address").fill(CONTAINED_MINT);
  await expect(launch.getByLabel("The token's facts")).toBeVisible();
  await expect(launch.getByRole("alert").filter({ hasText: /transfer hook is Aviary's containment hook, so this form cannot launch it/ })).toBeVisible();
  await expect(launch.getByRole("button", { name: "Simulate the launch" })).toBeDisabled();
};

/** The explanation panel, once it has loaded. */
const explanation = async (page: Page) => {
  await openTab(page, "Explanation");
  const panel = page.getByRole("region", { name: "Explanation" });
  await expect(panel).toHaveAttribute("aria-busy", "false");
  return panel;
};

/**
 * The curve's shape on the Launch tab (#305): its chart, inside the panel at every width, with its first
 * token, its point now (or where it stopped) and graduation keyed with their prices, the rise in words,
 * and example buys only while it trades on its line.
 */
const curveShown = async (panel: Locator, { onLine, rise, stranded = false }: { onLine: boolean; rise: RegExp; stranded?: boolean }) => {
  const curve = panel.getByRole("region", { name: "The curve", exact: true });
  const chart = curve.getByRole("img", { name: /^The curve's price against tokens sold, on a log scale, rising [\d.,]+ times/ });
  await expect(chart).toBeVisible();
  for (const mark of ["start", "now", "graduation"]) await expect(chart.locator(`[data-mark="${mark}"]`)).toBeVisible();
  // The chart and every mark keep inside the panel, whatever the width.
  const [box, inside] = [await panel.boundingBox(), await chart.boundingBox()];
  expect(inside!.x).toBeGreaterThanOrEqual(box!.x);
  expect(inside!.x + inside!.width).toBeLessThanOrEqual(box!.x + box!.width + 0.5);
  const key = curve.locator("dl");
  await expect(key.locator('[data-key="start"] dd')).toHaveText(/^\S+ \S+/);
  await expect(key.locator('[data-key="now"] dt')).toHaveText(onLine ? "Now" : "Where it stopped");
  await expect(key.locator('[data-key="graduation"] dd')).toHaveText(/^\S+ \S+/);
  await expect(curve.getByText(rise)).toBeVisible();
  if (!onLine) await expect(curve.locator("li[data-buy]")).toHaveCount(0);
  else {
    expect(await curve.locator("li[data-buy]").count()).toBeGreaterThanOrEqual(2);
    await expect(curve.locator('li[data-buy="rest"]')).toContainText("buys every token left and graduates it");
  }
  // A stranded curve's page has no trade box to name (#471).
  await expect(curve.getByText(stranded ? /^This is a picture of the curve from its account, not a quote\.$/ : /not a quote: the trade box quotes the router\.$/)).toBeVisible();
};

/** An explanation is shown under its code-written label, with its unknowns open and its points closed. */
const explained = async (page: Page) => {
  const panel = await explanation(page);
  await expect(panel.getByText(/^Written by an AI on \d{1,2} [A-Z][a-z]{2} \d{4} from on-chain data and Canary results for this strategy version \(deployed in slot [\d,]+\)\. It can be wrong\. It is not an audit, a safety rating or advice\.$/)).toBeVisible();
  await expect(panel.getByRole("heading", { name: "What the evidence does not settle" })).toBeVisible();
  await expect(panel.locator("details").filter({ has: page.getByText(/^Read the full explanation \(\d+ points?\)$/) })).not.toHaveAttribute("open");
  await expect(panel.getByRole("button", { name: "This is wrong" })).toBeVisible();
  return panel;
};

/**
 * A citation, clicked, opens the evidence and marks the row it names, in view with the focus on it
 * (#400: it names the item, never its id, which only the evidence list keeps).
 */
const chipShowsRow = async (page: Page, chip: Locator) => {
  const name = (await chip.textContent())!;
  const id = (await chip.getAttribute("aria-controls"))!;
  expect(name).not.toMatch(/^[PFCSA]\d{1,2}$/);
  // As tall to the touch as every other control: 44 px on phones, 32 px wider (--control-min-height).
  const reach = (page.viewportSize()?.width ?? 0) <= 720 ? 20 : 14;
  await chip.scrollIntoViewIfNeeded();
  const hits = await chip.evaluate((el, dy) => {
    const r = el.getClientRects()[0]!;
    // The name is a span inside the button, above every citation's hit area: either is this citation.
    return [-dy, dy].map((d) => el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2 + d)));
  }, reach);
  expect(hits).toEqual([true, true]);
  await chip.click();
  const row = page.locator(`[id="${id}"]`);
  await expect(row).toHaveAttribute("data-marked", "true");
  await expect(row).toBeInViewport();
  await expect(row).toBeFocused();
  await expect(page.locator("[data-marked]")).toHaveCount(1);
  // The row keeps the id the model knew it by, which Aviary's own items cite ("The label in A10 ...").
  await expect(row.locator("code")).toHaveText(id.replace("explanation-evidence-", ""));
};

/** An explanation's text says which words are the AI's and shows no raw evidence id outside the evidence list (#400). */
const saysWhoWrote = async (panel: Locator) => {
  await expect(panel.getByText(/The AI's sentences are set in the larger serif type, each followed in brackets by the evidence it cites\.$/)).toBeVisible();
  // Read with the evidence list closed: only it keeps the ids, as what the model read.
  expect(await panel.innerText()).not.toMatch(/\b[PFCSA]\d{1,2}\b/);
};

/** A version with no explanation says so, with the line on when one is written. */
const unexplained = async (page: Page) => {
  const panel = await explanation(page);
  await expect(panel.getByText("No explanation for this version yet.", { exact: true })).toBeVisible();
  await expect(panel.getByText("One is written for each strategy version, only after its cost is approved; opening a page never makes one.")).toBeVisible();
  await expect(panel.getByRole("button", { name: "This is wrong" })).toHaveCount(0);
};

/** The wallet page with the test wallet connected from its own button: every panel loaded, and with "unwrap" its unwrap reviewed. */
const walletReady = (then: "connected" | "unwrap") => async (page: Page) => {
  await connectTestWallet(page, page.getByRole("main").getByRole("button", { name: "Connect wallet" }));
  await expect(page.getByRole("region", { name: "What you hold that trades on Pipeline" }).getByRole("table")).toBeVisible();
  await expect(page.getByRole("region", { name: "Your swaps through Pipeline" }).getByRole("table")).toBeVisible();
  const unwrap = page.getByRole("region", { name: "Wrapped SOL" });
  await expect(unwrap.getByRole("button", { name: "Unwrap" })).toBeVisible();
  if (then === "connected") return;
  await unwrap.getByRole("button", { name: "Unwrap" }).click();
  await expect(unwrap.getByRole("button", { name: "Sign in wallet" })).toBeEnabled();
};

const PAGES: { name: string; path: string; status: number; ready: (page: Page) => Promise<unknown>; wallet?: boolean; setup?: (page: Page) => Promise<void> }[] = [
  {
    name: "feed",
    path: "/",
    status: 200,
    ready: async (page: Page) => {
      const markets = page.getByRole("region", { name: "Markets" });
      await expect(markets.getByRole("row").nth(1)).toBeVisible();
      // What the second newcomer test met (#250): a refusal said in plain words, its error's name apart as
      // code; since #262 the row says "refuses trades" beside its outcome, and the rest in the tip, on hover.
      const refusing = markets.getByRole("row").filter({ hasText: "jDUy...9BZe" });
      const canary = refusing.getByRole("button", { name: /^not run refuses trades$/ });
      await expect(canary).toBeVisible();
      await expect(refusing).toContainText("the market refuses every trade: it is not open for trading in its current state");
      await expect(refusing).not.toContainText("(WrongStatus)");
      await canary.hover();
      const tip = refusing.getByRole("tooltip");
      await expect(tip).toBeVisible();
      await expect(tip.locator("code", { hasText: /^WrongStatus \(6004\)$/ })).toBeVisible();
      await page.mouse.move(0, 0);
      await expect(tip).toBeHidden();
      // A Counterflow market's liquidity on its quote side, its token named (#262); the market page's facts list every vault.
      const counterflow = markets.getByRole("row").filter({ hasText: "21kz...X8w4" });
      await expect(counterflow.getByRole("cell").nth(2)).toHaveText(/^[\d.,]+[MB]? SOL$/);
    },
  },
  {
    name: "feed-filtered",
    path: "/?liquidity=0.1&hide=metadata-unreachable",
    status: 200,
    ready: (page: Page) => expect(page.getByText(/^Showing [\d,]+ of [\d,]+ markets\./)).toBeVisible(),
  },
  {
    // The feed's launch filter (#274): only graduated launches, each row's stage a word with its sentence in the tip.
    name: "feed-launch-graduated",
    path: "/?launch=graduated",
    status: 200,
    ready: async (page: Page) => {
      await expect(page.getByText(/^Showing [\d,]+ of [\d,]+ markets\./)).toBeVisible();
      await expect(page.getByLabel("Launch")).toHaveValue("graduated");
      const markets = page.getByRole("region", { name: "Markets" });
      const row = markets.getByRole("row").filter({ hasText: short(LAUNCH_GRADUATED) });
      const chip = row.getByRole("button", { name: /^Graduated$/ });
      await expect(chip).toBeVisible();
      await chip.hover();
      await expect(row.getByRole("tooltip")).toHaveText("Graduated into a new market.");
      await page.mouse.move(0, 0);
      await expect(markets.getByRole("button", { name: /^Refunding$/ })).toHaveCount(0);
    },
  },
  {
    // Refunding launches (#274): those whose refunds opened, the first redemption made or not; never a
    // stranded one, which nobody can redeem any more (#471). Every UBC curve recorded is of 1.4's layout,
    // stranded since Pipeline UBC 1.5, so the recorded refunding one is left out.
    name: "feed-launch-refunding",
    path: "/?launch=refunding",
    status: 200,
    ready: async (page: Page) => {
      await expect(page.getByText(/^Showing [\d,]+ of [\d,]+ markets\./)).toBeVisible();
      await expect(page.getByLabel("Launch")).toHaveValue("refunding");
      const markets = page.getByRole("region", { name: "Markets" });
      await expect(markets.getByRole("row").filter({ hasText: short(LAUNCH_REFUNDING) })).toHaveCount(0);
      await expect(markets.getByRole("button", { name: /^(Graduated|Stranded)$/ })).toHaveCount(0);
    },
  },
  {
    // A graduated launch's page (#274): its stage in the head, and in the Launch tab its raise, its stages and the market it graduated into.
    name: "market-launch-graduated",
    path: `/markets/${LAUNCH_GRADUATED}`,
    status: 200,
    ready: async (page: Page) => {
      // The head's chip, the one button so named on the page.
      await expect(page.getByRole("button", { name: /^Graduated$/ })).toBeVisible();
      await openTab(page, "Launch");
      const panel = page.getByRole("region", { name: "Launch", exact: true });
      await expect(panel.getByText(/^Graduated This launch graduated/)).toBeVisible();
      await expect(panel.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "100");
      await expect(panel.getByRole("link", { name: `market ${short(LAUNCH_GRADUATED_INTO)}` })).toHaveAttribute("href", `/markets/${LAUNCH_GRADUATED_INTO}`);
      await expect(panel.locator('li[data-reached="true"]')).toHaveCount(4);
      await expect(panel.getByText(/^Aviary's reading of the curve's account, as its indexer read it at slot [\d,]+/)).toBeVisible();
      // Recorded before Pipeline UBC 1.5, its curve is of 1.4's layout, stranded since (#471), though its new market trades on its own.
      await expect(panel.getByText(/^Version 1\.5 of Pipeline UBC cannot read this curve/)).toBeVisible();
      await curveShown(panel, { onLine: false, rise: /rises 12\.[23] times/, stranded: true });
    },
  },
  {
    // A stranded launch's page (#471): a curve of 1.4's layout, refunding when Pipeline UBC 1.5 stranded it. Its
    // chip and Launch tab say it is stranded, its tab keeps the rate its first redemption fixed and what was
    // redeemed but says nobody can redeem any more, and a panel takes the trade box's place.
    name: "market-launch-stranded",
    path: `/markets/${LAUNCH_REFUNDING}`,
    status: 200,
    ready: async (page: Page) => {
      await expect(page.getByRole("button", { name: /^Stranded$/ })).toBeVisible();
      await expect(page.getByRole("region", { name: "This market cannot be traded" })).toContainText("written by an earlier version of Pipeline UBC");
      await expect(page.getByRole("button", { name: "Switch the two sides" })).toHaveCount(0);
      await expectNoTradePanel(page);
      await openTab(page, "Launch");
      const panel = page.getByRole("region", { name: "Launch", exact: true });
      await expect(panel.getByText(/^Stranded This curve was launched under Pipeline UBC 1\.4 or earlier/)).toBeVisible();
      await expect(panel.getByText(/ SOL per token$/)).toBeVisible();
      await expect(panel.getByText("Fixed for good by the first redemption: the quote shared out over the tokens the curve sold.")).toBeVisible();
      await expect(panel.getByText(/^Nobody can redeem any more/)).toBeVisible();
      await expect(panel.getByText(/^To claim, a holder calls the curve program's redeem/)).toHaveCount(0);
      await expect(panel.locator("[data-step]")).toHaveCount(0);
      await expect(panel.getByRole("link", { name: /version 1\.4, the last that read this curve/ })).toBeVisible();
      await curveShown(panel, { onLine: false, rise: /rises 12\.[23] times/, stranded: true });
    },
  },
  {
    // A curve on its line (#305): its shape drawn with where it stands now, and what example buys would move its price to.
    name: "market-launch-curve",
    path: `/markets/${LAUNCH_ON_CURVE}`,
    status: 200,
    ready: async (page: Page) => {
      await openTab(page, "Launch");
      const panel = page.getByRole("region", { name: "Launch", exact: true });
      await expect(panel.getByText(/^On its curve The buy that takes the last curve token/)).toBeVisible();
      await curveShown(panel, { onLine: true, rise: /rises 10,000 times/ });
    },
  },
  {
    // A launch Aviary cannot read (#274): no figure, and why.
    name: "market-launch-unreadable",
    path: `/markets/${LAUNCH_UNREADABLE}`,
    status: 200,
    ready: async (page: Page) => {
      await openTab(page, "Launch");
      const panel = page.getByRole("region", { name: "Launch", exact: true });
      await expect(panel.getByText(/^This curve's account was written by an earlier version of its program.*draws no curve/)).toBeVisible();
      await expect(panel.getByRole("progressbar")).toHaveCount(0);
      await expect(panel.getByRole("region", { name: "The curve", exact: true })).toHaveCount(0);
    },
  },
  { name: "feed-strategies", path: "/?tab=strategies", status: 200, ready: (page: Page) => expect(page.getByRole("region", { name: "Strategies" }).getByRole("row").nth(1)).toBeVisible() },
  { name: "market", path: `/markets/${MARKET}`, status: 200, ready: marketReady("chart") },
  { name: "market-flipped", path: `/markets/${MARKET}?flip=1&interval=1h`, status: 200, ready: marketReady("chart") },
  {
    // The buy wall AMM's panel and its forms (#57), on its demo market: every part read from the market's state at one slot.
    name: "market-buy-wall",
    path: `/markets/${MARKET}`,
    status: 200,
    ready: async (page: Page) => {
      await marketReady("chart")(page);
      await openTab(page, "Buy wall AMM");
      const panel = page.getByRole("region", { name: "Buy wall AMM", exact: true });
      // How the market works in a trader's words first, Pool4's designers named once with who they are (#399).
      // As shown: the slot's tip, which says why the panel reads the state and not the vaults, stays closed.
      await expect(panel.locator("p", { hasText: "When a sell leaves" })).toHaveText(/^When a sell leaves this market holding more tokens than its limit, the extra is cut out without moving the price: .* A port of Pool4, which IMD and Adam designed for Uniswap on Ethereum\. Read at slot [\d,]+\.$/, { useInnerText: true });
      await expect(panel.getByText(/IMD/)).toHaveCount(1);
      for (const part of ["Price and the buy wall", "The token limit", "Burns and rewards", "The fee", "Set at creation", "Staking"]) await expect(panel.getByRole("heading", { name: part, exact: true })).toBeVisible();
      // The buy wall AMM's terms behind plain words, each in a tip on hover that names it (#399, POOL4-73).
      for (const [plain, term] of [
        ["Wall buys at", "The wall's top: "],
        ["Next wall at most", "The wall's floor: a limit for the next placement of the wall, not for the wall already placed."],
        ["Waiting for the wall", "Idle SOL: "],
        ["Limit now", "The inventory cap: "],
        ["Held for sale", "What the curve holds: "],
        ["Lowest limit", "The cap floor: "],
        ["Falls at most", "The cap decay: "],
        ["Can fall now", "The allowance built up: "],
        ["Waiting to burn", "Retired tokens: "],
        ["Reward share", "Paid only on cut tokens that the limit's own fall matched"],
      ] as const) {
        const trigger = panel.getByRole("button", { name: plain, exact: true });
        const tip = panel.getByRole("tooltip").filter({ hasText: term });
        await expect(tip).toBeHidden();
        await trigger.hover();
        await expect(tip).toBeVisible();
        await page.mouse.move(0, 0);
        await expect(tip).toBeHidden();
      }
      // What a newcomer met as a wall of terms (#308's newcomer test, finding 3) is no longer in view.
      const inView = (await panel.innerText()).replace(/\s+/g, " ");
      for (const term of ["trims", "trimmed", "Retired, owed and burned", "Cap decay", "Allowance built up", "a limit for the next placement, not the placed wall", "Inventory cap", "Idle SOL"]) expect(inView).not.toContain(term);
      // Staking (#327): this market's reward share goes to a wallet and its stake pool was never opened.
      const staking = panel.getByRole("region", { name: "Staking", exact: true });
      await expect(staking.getByText("A wallet, 7GDw...ibjd, not stakers: the rewards recipient may hand its role to the market's stake pool, for good")).toBeVisible();
      // Release 0.2.1 opens staking only once the reward share streams to stakers (RewardsNotStaked, #363).
      await expect(staking.getByText("Not open: staking opens once the rewards recipient hands its role to the stake pool, and then anyone may open it under Actions, paying its rent")).toBeVisible();
      await expect(staking.getByRole("link", { name: "Actions" })).toHaveAttribute("href", "#actions");
      // The panel's price is the curve's now, which a quote starts from, unlike the head's last trade (#243).
      await expect(panel.locator("dt", { hasText: /^Price now$/ })).toBeVisible();
      await expect(panel.getByText("per token at this slot, where the next trade starts; a quote moves along the curve from here for its size")).toBeVisible();
      await expect(panel.getByText("No wallet yet: it waits in the market until the program names one")).toBeVisible();
      // Where the wall buys and how high the next may go say which is which (#250, #399): the floor limits the next placement, not the placed wall.
      await expect(panel.locator("dt", { hasText: /^Wall buys at/ }).locator("+ dd")).toHaveText(/^\S+ SOL or less$/);
      await expect(panel.locator("dt", { hasText: /^Next wall at most/ }).locator("+ dd")).toContainText(/this limit rises about 4% a day toward the price/);
      // The seed, done on this market, is closed: no pass and nothing to simulate (#250).
      await openTab(page, "Actions");
      const seed = page.getByRole("region", { name: "Actions" }).locator("details").filter({ has: page.getByRole("heading", { name: "Seed the market" }) });
      await seed.locator("summary").click();
      await expect(seed.getByText("closed", { exact: true })).toBeVisible();
      await expect(seed.getByText("Not on this market: This market was seeded on 20 Nov 2026, 04:13 UTC by 9rYt...ywCt, and a buy wall market is seeded only once.")).toBeVisible();
      await expect(seed.getByText("pass", { exact: true })).toHaveCount(0);
      await expect(seed.getByRole("button")).toHaveCount(0);
      await expect(seed.getByRole("textbox")).toHaveCount(0);
      const forms = page.getByRole("region", { name: "Buy wall AMM: keeper jobs and roles" });
      await expect(forms.getByRole("heading", { name: "Keeper jobs due" })).toBeVisible();
      // Whether a job is due is devnet's state at the moment: none due, or each due job with its button, "Simulate this job" or, with no wallet connected, "Connect wallet".
      await expect(forms.getByText(/^No keeper job is due on this market now\.$|^Simulate this job$|^Connect wallet$/).first()).toBeVisible();
    },
  },
  { name: "market-hooked", path: `/markets/${MARKET_HOOKED}`, status: 200, ready: async (page: Page) => factsReady(page, ["This market", "Its strategy", "Its mints"]) },
  { name: "market-one-trade", path: `/markets/${MARKET_WITH_ONE_TRADE}`, status: 200, ready: marketReady("chart") },
  {
    name: "market-token-image",
    path: `/markets/${MARKET_TOKEN_IMAGE}`,
    status: 200,
    ready: async (page: Page) => {
      await marketReady("chart")(page);
      await imageLoaded(page.getByRole("heading", { level: 1 }).locator("img"));
    },
  },
  {
    name: "market-lending",
    path: `/markets/${MARKET_LENDING}`,
    status: 200,
    ready: async (page: Page) => {
      await marketReady("chart")(page);
      await openTab(page, "Lending AMM");
      const panel = page.getByRole("region", { name: "Lending AMM", exact: true });
      await expect(panel.getByText(/^Read from the market state and Kamino's reserve at slot [\d,]+\./)).toBeVisible();
      for (const part of ["Lent side", "Buffer", "Kamino reserve", "LP shares"]) await expect(panel.getByRole("heading", { name: part, exact: true })).toBeVisible();
      // Its events are stored by the strategies' reconciliation, every five minutes, which the suite's setup does not wait for; the API's tests and the devnet run check what it lists.
      await expect(page.getByRole("region", { name: "Lending AMM history" })).toHaveAttribute("aria-busy", "false");
      await openTab(page, "Actions");
      await expect(page.getByRole("region", { name: "Actions" }).getByRole("heading", { name: "Add liquidity", exact: true })).toBeVisible();
    },
  },
  {
    name: "market-forms-unavailable",
    path: `/markets/${MARKET_METADATA_UNREACHABLE}`,
    status: 200,
    ready: async (page: Page) => {
      await marketReady("chart")(page);
      await openTab(page, "Actions");
      await expect(page.getByText("No forms. Aviary builds a strategy's forms from its metadata, and this strategy's metadata is unavailable: the link could not be fetched.")).toBeVisible();
      await page.getByRole("region", { name: "Actions" }).getByText("What fetching the link found").click();
    },
  },
  {
    name: "market-forms-invalid",
    path: `/markets/${MARKET_METADATA_INVALID}`,
    status: 200,
    ready: async (page: Page) => {
      await marketReady("chart")(page);
      await openTab(page, "Actions");
      await expect(page.getByText(/this strategy's metadata is unavailable: the document did not pass Pipeline's validator\.$/)).toBeVisible();
      await page.getByRole("region", { name: "Actions" }).getByText("What Pipeline's validator said").click();
    },
  },
  {
    name: "market-forms-old-actions",
    path: `/markets/${MARKET_OLD_ACTIONS}`,
    status: 200,
    ready: async (page: Page) => {
      await marketReady("chart")(page);
      await openTab(page, "Actions");
      await expect(page.getByText("These forms come from the metadata's older actions section, which Pipeline no longer reads.")).toBeVisible();
    },
  },
  {
    // The tax AMM's seed on its open demo market (#250): closed, saying why, never with a pass.
    name: "market-forms-closed",
    path: `/markets/${TAX_MARKET}`,
    status: 200,
    ready: async (page: Page) => {
      await marketReady("chart")(page);
      await openTab(page, "Actions");
      const actions = page.getByRole("region", { name: "Actions" });
      const seed = actions.locator("details").filter({ has: page.getByRole("heading", { name: "Seed liquidity" }) });
      await expect(seed).not.toHaveAttribute("open");
      // The first form that can run opens instead.
      await expect(actions.locator("details[open]").first().getByRole("heading")).toHaveText("Pay out a tax slot");
      await seed.locator("summary").click();
      await expect(seed.getByText("closed", { exact: true })).toBeVisible();
      await expect(seed.getByText("Not on this market: This market is already seeded and open, and a tax market is seeded only once, before its first swap.")).toBeVisible();
      await expect(seed.getByRole("button")).toHaveCount(0);
      await expect(seed.getByRole("textbox")).toHaveCount(0);
    },
  },
  {
    name: "market-forms-review",
    path: `/markets/${TAX_MARKET}`,
    status: 200,
    ready: actionReviewed("Pay out a tax slot", { tax_mint: WSOL_MINT, recipient: SUITE_TREASURY }, { slot: "5" }, "passed"),
    wallet: true,
  },
  {
    name: "market-forms-refused",
    path: `/markets/${TAX_MARKET}`,
    status: 200,
    ready: actionReviewed("Change the taxes", {}, { buy_tax_bps: "600", sell_tax_bps: "900" }, "refused"),
    wallet: true,
  },
  {
    // The buy wall AMM's own create form (#57): IMD's launch values filled in, the whole fee split beside them.
    name: "create-buy-wall",
    path: `/create?strategy=${STRATEGY}`,
    status: 200,
    ready: async (page: Page) => {
      const form = page.getByRole("region", { name: "The create form" });
      await expect(form.getByRole("textbox", { name: /\bfee_bps u16\b/ })).toHaveValue("100");
      await expect(form.getByRole("textbox", { name: /\breward_share_bps u16\b/ })).toHaveValue("1500");
      await expect(form.getByRole("region", { name: "The whole fee split" }).getByText("0.1% of each swap (10% of the fee)").first()).toBeVisible();
      await expect(form.getByText("Enter the token's mint above to fill in the seed.")).toBeVisible();
      await earningsShown(page, ["Fee recipient", "Buy wall", "Designer share", "Suite share"]);
    },
  },
  // The tax AMM in Aviary (#75): the tax panel on its demo market, a slot's payout reviewed from it, and the launch form filled.
  { name: "market-tax-panel", path: `/markets/${TAX_MARKET}`, status: 200, ready: taxPanelReady("read") },
  { name: "market-tax-payout-review", path: `/markets/${TAX_MARKET}`, status: 200, ready: taxPanelReady("payout"), wallet: true },
  { name: "create-tax-launch", path: `/create?strategy=${TAX_AMM}`, status: 200, ready: taxLaunchFilled, wallet: true },
  // The containment hook in Aviary (#76): a contained token's home market, tokens unlocked by the goal and by the deadline, and the launch form refusing a contained token.
  { name: "market-contained", path: `/markets/${CONTAINED_MARKET}`, status: 200, ready: containmentReady("contained") },
  { name: "market-unlocked-goal", path: `/markets/${UNLOCKED_BY_GOAL_MARKET}`, status: 200, ready: containmentReady("goal") },
  { name: "market-unlocked-deadline", path: `/markets/${MARKET_WITH_ONE_TRADE}`, status: 200, ready: containmentReady("deadline") },
  { name: "create-tax-launch-contained", path: `/create?strategy=${TAX_AMM}`, status: 200, ready: taxLaunchRefusesContained, wallet: true },
  { name: "create", path: "/create", status: 200, ready: (page: Page) => expect(page.getByRole("region", { name: "Choose a strategy" }).getByRole("listitem").first()).toBeVisible() },
  {
    // A strategy not ours, so its metadata's create form shows: devnet's Counterflow (our products show their own, PIPESCOPE-162).
    name: "create-form",
    path: `/create?strategy=${COUNTERFLOW}`,
    status: 200,
    ready: async (page: Page) => {
      const form = page.getByRole("region", { name: "The create form" });
      await form.getByRole("textbox", { name: /^quote_mint a mint/ }).fill(WSOL_MINT);
      await expect(form.getByLabel("The facts of quote_mint")).toBeVisible();
      await form.getByRole("textbox", { name: /\bfee_bps u16\b/ }).fill("30");
      await earningsShown(page, ["Pool fee"], { lines: [/^Counterflow's pool fee is the same on a trade of BEAR/] });
    },
  },
  {
    // The lending AMM's own create form (#88), with what its LP fee earns (#306).
    name: "create-lending",
    path: `/create?strategy=${LENDING_AMM}`,
    status: 200,
    ready: async (page: Page) => {
      await expect(page.getByLabel("LP fee, in basis points", { exact: false })).toHaveValue("30");
      await earningsShown(page, ["LP fee"]);
    },
  },
  {
    // Sniper Tax Launch, a strategy not ours whose metadata create form takes a falling buy tax (#306): the protocol's share read from its settings account.
    name: "create-sniper-tax",
    path: `/create?strategy=${SNIPER_TAX}`,
    status: 200,
    ready: async (page: Page) => {
      const form = page.getByRole("region", { name: "The create form" });
      await expect(form.getByText("No estimate yet. Fill in tax_start_bps.")).toBeVisible();
      await form.getByRole("textbox", { name: /^quote_mint an address/ }).fill(WSOL_MINT);
      await form.getByRole("textbox", { name: /\btax_start_bps u16\b/ }).fill("9900");
      await form.getByRole("textbox", { name: /\btax_end_bps u16\b/ }).fill("100");
      await form.getByRole("textbox", { name: /\btax_duration_secs u32\b/ }).fill("90");
      await earningsShown(page, ["Creator's share of the tax", "Protocol's share of the tax, 30%"], { lines: [/^Each buy's tax starts at 99% and falls in a straight line to 1% over the first 90 seconds/] });
    },
  },
  { name: "market-no-trades", path: `/markets/${MARKET_WITHOUT_TRADES}`, status: 200, ready: marketReady("none") },
  { name: "market-trade-quote", path: `/markets/${CP_MARKET}`, status: 200, ready: typed("0.1", "none", "quote"), wallet: true },
  { name: "market-trade-review", path: `/markets/${CP_MARKET}`, status: 200, ready: typed("0.1", "connect", "review"), wallet: true },
  { name: "market-trade-too-little", path: `/markets/${CP_MARKET}`, status: 200, ready: typed("500", "connect", "failed"), wallet: true },
  { name: "market-trade-refused", path: `/markets/${REFUSING_MARKET}`, status: 200, ready: typed("0.01", "connect", "refused"), wallet: true, setup: (page) => readAsUnstranded(page, REFUSING_MARKET) },
  // A market of three mints (#122), whose trades between two mints other than the pair on show are priced in their own pair.
  { name: "market-three-mints", path: `/markets/${THREE_MINT_MARKET}`, status: 200, ready: counterflowReady("read") },
  // Counterflow's markets as its terminal guide says (#235): a pool with rent, and a fixed-output Short quoted on the wrapped SOL market.
  { name: "market-counterflow-rent", path: `/markets/${COUNTERFLOW_RENT_MARKET}`, status: 200, ready: counterflowReady("rent") },
  { name: "market-counterflow-exact-out", path: `/markets/${COUNTERFLOW_WSOL_MARKET}`, status: 200, ready: counterflowReady("exact-out"), wallet: true },
  // The wallet page (#122): without a wallet; with the test wallet, its head, its wrapped SOL, what it holds and its swaps; and its unwrap reviewed.
  { name: "wallet", path: "/wallet", status: 200, ready: (page: Page) => expect(page.getByText(/^Connect a wallet to see what it holds that trades on Pipeline/)).toBeVisible() },
  { name: "wallet-connected", path: "/wallet", status: 200, ready: walletReady("connected"), wallet: true },
  { name: "wallet-unwrap-review", path: "/wallet", status: 200, ready: walletReady("unwrap"), wallet: true },
  // Canary on the pages (#125): the outside builder's cost fail, a stranded market with no trade box, a
  // market that refuses every trade, and a strategy's lines. The exit-test notice has no market to show
  // it on since the bonding curve's upgrade of 2026-11-25 (src/canary.ts).
  {
    name: "market-canary-cost-fail",
    path: `/markets/${CANARY_MARKETS.outside_builder}`,
    status: 200,
    ready: async (page: Page) => {
      await factsReady(page, ["This market", "Its strategy", "Its mints"]);
      await canaryReady(page, "outside_builder");
      const cost = page.locator('details[data-check="cost"]');
      await expect(cost).toHaveAttribute("open", "");
      await expect(cost.locator("summary")).toContainText(/fail\s*What a round trip costs/);
      await expect(cost.getByRole("row", { name: /^0\.01 SOL 4\d\.\d% back$/ })).toBeVisible();
    },
  },
  {
    // The If an authority acts part (CANARY-72, CANARY-75, #355): the tax demo market's authority_acts warn of 2026-12-08 (its tax
    // authority raising its taxes to their caps) and token_authorities' pass, last in Canary's checks, under their heading,
    // counted nowhere on the card, which still leads with the exit queue's warn and marks the 16 checks about the market as it is.
    name: "market-canary-if-an-authority-acts",
    path: `/markets/${CANARY_MARKETS.tax_demo}`,
    status: 200,
    ready: async (page: Page) => {
      await skipUnlessSeeded("tax_demo");
      const card = page.locator('section[aria-labelledby="canary-card-lead"]');
      await expect(card.getByRole("heading", { level: 2 })).toHaveText(/^Canary:\s*warn\s*five buyers leaving in turn got back/);
      await expect(card.getByRole("list", { name: "Each check's outcome" }).getByRole("listitem")).toHaveCount(16);
      await expect(card.getByRole("link", { name: "All 16 checks" })).toBeVisible();
      await expect(card).not.toContainText("authorities acting");
      await expect(marketTab(page, "Canary's checks")).toHaveText(/^Canary's checks\s*16$/);
      await canaryReady(page);
      const part = page.getByRole("region", { name: "If an authority acts" });
      await expect(part.getByRole("heading", { name: "If an authority acts", exact: true })).toBeVisible();
      await expect(part.getByText("Canary acted as the wallets that hold a power over this market, then traded again. These results say what happens if a power is used, not how the market is now, and count in none of the results above.")).toBeVisible();
      await expect(part.locator("[data-check]")).toHaveCount(2);
      const acts = part.locator('details[data-check="authority_acts"]');
      await expect(acts.locator("summary")).toContainText(/warn\s*The strategy's own authorities acting\s*If the wallet 9rYt\.\.\.ywCt, named in the market's state as tax_authority/);
      await expect(acts.locator("summary")).toContainText("calls set_taxes with the highest values the program accepted (buy_tax_bps 800, sell_tax_bps 900), a round trip of 0.01 SOL returns 83.0% 10 minutes after the call, where it returns 91.4% without the call.");
      await expect(part.locator('details[data-check="token_authorities"] summary')).toContainText(/pass\s*Token authorities acting/);
      // Below everything about the market as it is, How the trading looks included, and in none of it.
      const saw = page.getByRole("region", { name: "What Canary saw" });
      const looks = page.getByRole("region", { name: "How the trading looks" });
      expect(await isBelow(part, looks)).toBe(true);
      await expect(saw.locator('[data-check="authority_acts"], [data-check="token_authorities"]')).toHaveCount(2);
      // Opened, its sentence and the line naming the check wrap inside the panel at every width; a summary's hover fill
      // reaches into the panel's padding on purpose, so what is inside the rows is measured.
      await acts.locator("summary").click();
      await expect(acts.getByText(/^Check authority_acts: calls the strategy's own instructions as each wallet that holds a power over the market/)).toBeVisible();
      const past = await part.evaluate((el) => Math.max(...[...el.querySelectorAll("h3, p, summary > *, details > div *")].map((child) => child.getBoundingClientRect().right - el.getBoundingClientRect().right)));
      expect(past).toBeLessThanOrEqual(0.5);
      await part.scrollIntoViewIfNeeded();
    },
  },
  {
    // The tax AMM's version, whose only recorded market is the tax demo's: the If an authority acts part's lines apart, last (CANARY-75).
    name: "strategy-canary-if-an-authority-acts",
    path: `/strategies/${CANARY_TAX_STRATEGY}`,
    status: 200,
    ready: async (page: Page) => {
      await skipUnlessSeeded("tax_demo");
      const section = page.getByRole("region", { name: "What Canary saw on this version" });
      const part = section.getByRole("region", { name: "If an authority acts" });
      await expect(part.getByText("What happens if a power over a market is used, not how the markets are now.")).toBeVisible();
      await expect(part.locator("[data-check]")).toHaveCount(2);
      await expect(part.locator('[data-check="authority_acts"]')).toContainText(/The strategy's own authorities acting.*warn\s*, the one market/);
      await expect(section.locator('[data-check="custom_instructions"]')).toBeVisible();
      expect(await isBelow(part, section.locator('[data-check="custom_instructions"]'))).toBe(true);
      await part.scrollIntoViewIfNeeded();
    },
  },
  {
    // Canary's organic trading facts (#307): the seeded wash pattern (src/organic.ts) on the card, a line of five facts under the
    // checks' marks that wraps only between facts and stays inside the card, and in Canary's checks a row per fact over both windows.
    name: "market-canary-organic",
    path: `/markets/${ORGANIC_MARKET}`,
    status: 200,
    ready: async (page: Page) => {
      await skipUnlessSeeded("outside_builder");
      // Seeded again, in case the hourly job ran since the global setup and dropped the market's row, as it drops every market's with no trade in the week.
      await seedOrganicTrading();
      await page.reload();
      const card = page.locator('section[aria-labelledby="canary-card-lead"]');
      await expect(card.getByText(/^How the last 7 days traded, as counted \d{1,2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2} UTC:$/)).toBeVisible();
      const facts = card.getByRole("list", { name: "How the last 7 days traded" }).getByRole("listitem");
      await expect(facts).toHaveText([/^warn\s*Wallets 2$/, /^warn\s*Busiest wallet 99\.0%$/, /^warn\s*Busiest three 100\.0%$/, /^warn\s*Round trips 99\.0%$/, /^warn\s*Fresh wallets 10 of 11$/]);
      // The outside builder's 16 checks about the market as it is; token_authorities is in the If an authority acts part (CANARY-72).
      await expect(card.getByRole("list", { name: "Each check's outcome" }).getByRole("listitem")).toHaveCount(16);
      // Each fact on one line, none past the card's edge.
      const boxes = await facts.evaluateAll((items) => items.map((li) => ({ height: li.getBoundingClientRect().height, right: li.getBoundingClientRect().right, chip: li.querySelector("[data-outcome]")!.getBoundingClientRect().height })));
      const edge = await card.evaluate((el) => el.getBoundingClientRect().right - parseFloat(getComputedStyle(el).paddingRight));
      for (const box of boxes) {
        expect(box.height).toBeLessThan(box.chip * 1.6);
        expect(box.right).toBeLessThanOrEqual(edge + 0.5);
      }
      await canaryReady(page);
      const section = page.getByRole("region", { name: "How the trading looks" });
      await expect(section.getByText(/^Counted from the trades Aviary indexed on .*, not run on a copy of the market; volume in SOL\.$/)).toBeVisible();
      const rows = section.locator("[data-fact]");
      await expect(rows).toHaveCount(5);
      const trips = section.locator('[data-fact="round_trips"]');
      await expect(trips).toContainText("99.0% of the last 7 days' volume and 100.0% of the last 24 hours' was in round trips: a wallet buying and selling back, or selling and buying back, within 10 minutes.");
      await expect(trips.locator("dl > div")).toHaveText([/^Last 7 days\s*warn\s*99\.0%$/, /^Last 24 hours\s*warn\s*100\.0%$/]);
      // Nothing in the rows reaches past the section's edge at any width.
      const past = await section.evaluate((el) => Math.max(...[...el.querySelectorAll("[data-fact] *")].map((part) => part.getBoundingClientRect().right - el.getBoundingClientRect().right)));
      expect(past).toBeLessThanOrEqual(0.5);
      await section.scrollIntoViewIfNeeded();
    },
  },
  {
    name: "market-canary-stranded",
    path: `/markets/${CANARY_MARKETS.stranded}`,
    status: 200,
    ready: async (page: Page) => {
      await factsReady(page, ["This market", "Its strategy", "Its mints"]);
      await canaryReady(page, "stranded");
      await expect(page.getByRole("region", { name: "This market cannot be traded" })).toContainText(/^This market cannot be traded through Pipeline\. The current version of its strategy, deployed in slot [\d,]+, cannot read this market's state/);
      await expectNoTradePanel(page);
      await expect(page.getByRole("region", { name: "Swap" })).toHaveCount(0);
      await expect(page.locator("[data-market-overview] > p").getByText("the strategy's current version cannot read this market", { exact: true })).toBeVisible();
    },
  },
  {
    name: "market-canary-refuses",
    path: `/markets/${CANARY_MARKETS.refusing}`,
    status: 200,
    setup: (page) => readAsUnstranded(page, CANARY_MARKETS.refusing),
    ready: async (page: Page) => {
      await factsReady(page, ["This market", "Its strategy", "Its mints"]);
      await canaryReady(page, "refusing");
      await expect(swapBox(page).getByText("This market refuses every trade by its own rules (WrongStatus: Not allowed in the curve's current status). A quote here returns the strategy's own error.")).toBeVisible();
    },
  },
  {
    // A Counterflow market's results traded against X and BEAR, each pair named as the page names it, BEAR as "Short X" (#259).
    name: "market-canary-counterflow",
    path: `/markets/${CANARY_MARKETS.counterflow}`,
    status: 200,
    ready: async (page: Page) => {
      await factsReady(page, ["This market", "Its strategy", "Its mints"]);
      await canaryReady(page, "counterflow");
      const saw = page.getByRole("region", { name: "What Canary saw" });
      await saw.getByText("The checks that passed, and what Canary only noted").click();
      const sizes = saw.locator('details[data-check="exit_sizes"]');
      await sizes.locator("summary").click();
      await expect(sizes.locator("caption")).toHaveText(["Against CYkR...5W7Z", "Against Short CYkR...5W7Z"]);
      // A wallet named in a row's label is short, never written out in full.
      const wallets = saw.locator('details[data-check="exit_wallets"]');
      await wallets.locator("summary").click();
      await expect(wallets.getByRole("rowheader").last()).toHaveText(/^the wallet that is .* \([1-9A-HJ-NP-Za-km-z]{4}\.\.\.[1-9A-HJ-NP-Za-km-z]{4}\)$/);
      // Opened, its long labels wrap inside the facts panel rather than pushing the results past its edge (#259);
      // a summary's hover fill reaches into the panel's padding on purpose, so the steps and refusals are measured.
      const past = await saw.evaluate((el) => {
        const edge = el.getBoundingClientRect().right;
        return Math.max(...[...el.querySelectorAll("table, dl")].map((part) => part.getBoundingClientRect().right - edge));
      });
      expect(past).toBeLessThanOrEqual(0);
    },
  },
  {
    name: "strategy-canary",
    path: `/strategies/${CANARY_CURVE_STRATEGY}`,
    status: 200,
    ready: async (page: Page) => {
      await skipUnlessSeeded("refusing");
      const section = page.getByRole("region", { name: "What Canary saw on this version" });
      await expect(section.getByText(/^Canary traded a private copy of each of this version's [\d,]+ markets on /)).toBeVisible();
      await expect(section.locator('[data-check="readable"]')).toContainText(/fail\s*, [\d,]+ of [\d,]+/);
      await expect(page.getByRole("region", { name: /^Its markets/ }).getByRole("row").last()).toBeVisible();
      await unexplained(page);
    },
  },
  {
    name: "strategy",
    path: `/strategies/${STRATEGY}`,
    status: 200,
    ready: async (page: Page) => {
      // A body row: on a phone the table's head is not a row, so the last row is one either way.
      await expect(page.getByRole("region", { name: /^Its markets/ }).getByRole("row").last()).toBeVisible();
      await expect(page.getByRole("region", { name: /^Version history/ }).getByRole("row").last()).toBeVisible();
      await programReady(page);
      await expect(page.getByRole("list", { name: "Instructions beyond Pipeline's own" })).toBeVisible();
      // The stat strip says in words that no build of its source matched, never a bare "None" (#290, #128).
      await expect(page.locator('dl[aria-label="Key facts"] [data-stat="build"] dd')).toHaveText(["Not verified", "no build of its source matched"]);
      // Its metadata's description opens with the credit its card's summary ends with: the card says it once (#400, PIPESCOPE-331).
      const summary = page.locator("header[data-card]");
      await expect(summary.getByText(/; a port of IMD's Pool4 design\.$/)).toBeVisible();
      await expect(summary.locator("p > span").filter({ hasText: /^Each market pairs a token with wrapped SOL/ })).toBeVisible();
      expect((await summary.innerText()).match(/port of IMD's Pool4 design/gi)).toHaveLength(1);
    },
  },
  {
    // Our tax AMM, whose current version the suite gives a verified build (src/verifiedBuild.ts, #128).
    name: "strategy-verified",
    path: `/strategies/${VERIFIED_STRATEGY}`,
    status: 200,
    ready: async (page: Page) => {
      await expect(page.getByRole("region", { name: /^Its markets/ }).getByRole("row").last()).toBeVisible();
      const program = page.getByRole("region", { name: "Its program", exact: true });
      const build = program.locator("dl > div").filter({ has: page.locator("dt", { hasText: /^Verified build$/ }) }).locator("dd");
      await expect(build).toHaveText(`github.com/imDev2023/testing-pipeline at commit ${VERIFIED_COMMIT.slice(0, 7)}${VERIFIED_PATH}, Aviary's build`);
      await expect(build.locator("code")).toHaveAttribute("title", VERIFIED_COMMIT);
      // The repository is the author's link, shown as plain text; the only link is Aviary's own run.
      await expect(build.getByRole("link")).toHaveCount(1);
      await expect(build.getByRole("link", { name: "Aviary's build" })).toHaveAttribute("href", VERIFIED_RUN_URL);
      await expect(page.locator('dl[aria-label="Key facts"] [data-stat="build"] dd')).toHaveText(["Verified", `built from commit ${VERIFIED_COMMIT.slice(0, 7)}`]);
    },
  },
  {
    name: "strategy-unavailable",
    path: `/strategies/${STRATEGY_UNAVAILABLE}`,
    status: 200,
    ready: async (page: Page) => {
      // Pipeline's example pool has no readable metadata, so Aviary lists it under the name its
      // published source gives it (PIPESCOPE-208).
      await expect(page.getByRole("heading", { level: 1, name: "Pipeline's example constant-product pool" })).toBeVisible();
      await expect(page.getByText("Metadata unavailable, so Aviary lists it under the name its published source gives it")).toBeVisible();
      await programReady(page);
      // Its explanation carries a point with markup, as the validator never lets through: it reads as text.
      const panel = await explained(page);
      await panel.getByText(/^Read the full explanation/).click();
      await expect(panel.getByText(HOSTILE_TEXT, { exact: true })).toBeVisible();
      expect(await panel.locator("script, strong, b, em, a").count()).toBe(0);
    },
  },
  {
    name: "strategy-explained",
    path: `/strategies/${EXPLAINED_STRATEGY}`,
    status: 200,
    ready: async (page: Page) => {
      await programReady(page);
      const panel = await explained(page);
      // Under its program's facts, in the side column at desktop width and in the one column narrower (#264):
      // read once the markets above have loaded, both boxes in one go, since a card still loading moves the rest.
      await expect(page.getByRole("region", { name: /^Its markets/ })).toHaveAttribute("aria-busy", "false");
      const { at, program } = await page.evaluate(() => {
        const box = (el: Element | null | undefined) => el!.getBoundingClientRect();
        const regions = [...document.querySelectorAll("section")];
        const named = (name: string) => regions.find((r) => r.querySelector(":scope > div > h2")?.textContent === name);
        return { at: box(named("Explanation")), program: box(named("Its program")) };
      });
      expect(at.y).toBeGreaterThanOrEqual(program.y + program.height);
      expect(Math.abs(at.x - program.x)).toBeLessThan(2);
      if ((page.viewportSize()?.width ?? 0) > 1080) expect(at.x).toBeGreaterThan((page.viewportSize()?.width ?? 0) / 2);
      // Its version was upgraded and has its explanation but no Canary results yet: only the tests are pending.
      await expect(page.getByText(/^Upgraded on \d{1,2} [A-Z][a-z]{2} \d{4}; /)).toHaveText(/; tests for this version are pending\.$/);
      await saysWhoWrote(panel);
      await chipShowsRow(page, panel.locator("p").getByRole("button", { name: /^Show the evidence: / }).first());
    },
  },
  {
    name: "market-explained",
    path: `/markets/${EXPLAINED_MARKET}`,
    status: 200,
    ready: async (page: Page) => {
      await marketReady("chart")(page);
      const panel = await explained(page);
      await expect(panel.getByText(/^It describes the strategy version, not this market: where it says "the sampled market", it means the strategy's busiest one\. This market's own facts are in the Facts tab\.$/)).toBeVisible();
      await saysWhoWrote(panel);
      // A summary citation, far above its row on a long page, brings the row into view; then a point's.
      await chipShowsRow(page, panel.locator("p").getByRole("button", { name: /^Show the evidence: / }).first());
      await panel.getByText(/^Read the full explanation/).click();
      await expect(panel.getByRole("heading", { name: "Who can change it" })).toBeVisible();
      await chipShowsRow(page, panel.locator("li[data-basis]").getByRole("button", { name: /^Show the evidence: / }).last());
    },
  },
  {
    name: "search",
    path: "/search?q=e",
    status: 200,
    ready: (page: Page) => expect(page.getByRole("region", { name: /^Mints/ }).getByText(/^The first 20 of [\d,]+\./)).toBeVisible(),
  },
  { name: "search-market", path: "/search?q=7BctW", status: 200, ready: (page: Page) => expect(page.getByRole("link", { name: "Market 7Bct...5CAK" })).toBeVisible() },
  { name: "search-token-image", path: "/search?q=image%20check", status: 200, ready: (page: Page) => imageLoaded(page.getByRole("region", { name: /^Mints/ }).locator("img").first()) },
  { name: "search-nothing-typed", path: "/search", status: 200, ready: (page: Page) => expect(page.getByRole("list", { name: "Examples" })).toBeVisible() },
  { name: "search-no-match", path: "/search?q=Nothing0Here", status: 200, ready: (page: Page) => expect(page.getByText(/^Nothing registered with Pipeline on devnet matches/)).toBeVisible() },
  { name: "fees", path: "/fees", status: 200, ready: (page: Page) => expect(page.getByRole("heading", { name: "An example" })).toBeVisible() },
  { name: "guide", path: "/guide", status: 200, ready: guideReady },
  // The guide to choosing a strategy (#266): its questions, its comparison and a section for each strategy.
  { name: "strategy-guide", path: "/guide/strategies", status: 200, ready: (page: Page) => expect(page.locator("#each-strategy > section").last()).toBeVisible() },
  { name: "devnet-help", path: "/devnet", status: 200, ready: (page: Page) => expect(page.getByRole("heading", { name: "Get devnet USDC" })).toBeVisible() },
  // The public API page (#276): every read in the API's catalog, the last part the routes left off.
  { name: "api", path: "/api", status: 200, ready: (page: Page) => expect(page.getByRole("heading", { name: "Not on this page" })).toBeVisible() },
  // The single-use AMM offering page (#339): its last card, the decisions it rests on, each linked to the register.
  { name: "single-use", path: "/single-use", status: 200, ready: (page: Page) => expect(page.getByRole("region", { name: "The decisions it rests on" }).getByRole("link", { name: "SINGLE-13" })).toBeVisible() },
  { name: "keeper", path: "/keeper", status: 200, ready: (page: Page) => expect(page.getByRole("region", { name: "Latest jobs" }).getByRole("table")).toBeVisible() },
  { name: "nothing-there", path: `/markets/${UNKNOWN_ADDRESS}`, status: 404, ready: (page: Page) => expect(page.getByText(UNKNOWN_ADDRESS)).toBeVisible() },
  { name: "no-page", path: "/no-such-page", status: 404, ready: (page: Page) => expect(page.getByRole("heading", { name: "No page here" })).toBeVisible() },
];

// The keeper page shows the test keeper's records and its latest heartbeat (src/keeper.ts).
test.beforeAll(async () => {
  await seedKeeperRecords();
  await postKeeperHeartbeat();
});

for (const { name, path, status, ready, wallet, setup } of PAGES) {
  test(`${name} wears the shell, stays inside the window and calls only Aviary's own origins`, async ({ page }, testInfo) => {
    const requested: string[] = [];
    page.on("request", (request) => requested.push(request.url()));
    // The Playwright test wallet, holding no key: it connects and reviews as recorded, and never signs.
    if (wallet) await installTestWallet(page, null);
    await setup?.(page);

    const response = await page.goto(path);
    expect(response?.status()).toBe(status);
    await ready(page);
    await page.waitForLoadState("networkidle");
    await page.evaluate(() => document.fonts.ready);

    await expectShell(page, requested, OWN_ORIGINS);

    await screenshot(page, testInfo, name);

    // Every kind of control on the page shows a hover state and a keyboard focus state (#232), checked
    // once, at desktop width in the light theme, where there is a pointer to hover with; the header's
    // and the footer's controls, the same on every page, on the feed's page alone; after the
    // screenshot, since hovering and focusing leave the page as they found it but for what they open.
    // The focus ring's and the controls' edges' colours in both themes are the tokens' test's.
    if (testInfo.project.name === "1440-light") {
      const blank: string[] = [];
      for (const { kind, control } of await controlKinds(page)) {
        if (name !== "feed" && / in the (header|footer)$/.test(kind)) continue;
        const states = await controlStates(page, control);
        if (!states.hover) blank.push(`${kind}: no hover state`);
        if (!states.focus) blank.push(`${kind}: no focus state`);
        blank.push(...states.low.map((hit) => `${kind}: ${hit}`));
      }
      expect(blank).toEqual([]);
    }
  });
}

// The home page's "Learn how Aviary works" (#290): a newcomer met it as an empty bordered box, with no
// marker saying it opens, and inside it a gap under the first paragraph as tall as the column beside it.
test("home's Learn how Aviary works shows a marker that turns when it opens, and its text sits with no gap", async ({ page }, testInfo) => {
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  const learn = page.locator("details").filter({ has: page.locator("summary", { hasText: "Learn how Aviary works" }) });
  const summary = learn.locator("summary");
  await expect(summary).toBeVisible();
  /** The summary's chevron as drawn: its ::before's transform. */
  const chevron = () => summary.evaluate((el) => getComputedStyle(el, "::before").transform);
  expect(await markerlessDisclosures(page)).toEqual([]);
  const closed = await chevron();
  await learn.screenshot({ path: `${import.meta.dirname}/../screenshots/${testInfo.project.name}/home-learn-closed.png`, animations: "disabled" });
  await summary.click();
  await expect(learn).toHaveAttribute("open", "");
  expect(await chevron()).not.toBe(closed);
  expect(await stretchedText(page)).toEqual([]);
  // The two paragraphs sit the column's gap apart.
  const [first, second] = await learn.locator("p").evaluateAll((ps) => ps.slice(0, 2).map((p) => p.getBoundingClientRect().toJSON() as DOMRect));
  const gap = await learn.locator("p").first().evaluate((p) => parseFloat(getComputedStyle(p.parentElement!).rowGap));
  expect(Math.abs(second!.top - first!.bottom - gap)).toBeLessThan(1);
  await learn.screenshot({ path: `${import.meta.dirname}/../screenshots/${testInfo.project.name}/home-learn-open.png`, animations: "disabled" });
});

// The buy wall's panel in plain words (#399): #308's newcomer test met it as a wall of terms. Its terms
// sit in tips on the facts' plain names, each marked by a dotted underline; the panel is shot as it
// shows, then with a tip open over it, which stays inside the window.
test("the buy wall panel names its facts in plain words, each term's tip opening inside the window", async ({ page }, testInfo) => {
  await page.goto(`/markets/${MARKET}`);
  await marketReady("chart")(page);
  await openTab(page, "Buy wall AMM");
  await page.evaluate(() => document.fonts.ready);
  const panel = page.getByRole("region", { name: "Buy wall AMM", exact: true });
  await expect(panel.getByRole("heading", { name: "The token limit", exact: true })).toBeVisible();
  const shot = (name: string) => panel.screenshot({ path: `${import.meta.dirname}/../screenshots/${testInfo.project.name}/${name}.png`, animations: "disabled" });
  // Every term's trigger is marked as holding a tip, and none runs past its own box.
  const triggers = panel.locator("dt button[data-tip-trigger]");
  expect(await triggers.count()).toBeGreaterThanOrEqual(9);
  for (const decoration of await triggers.evaluateAll((els) => els.map((el) => getComputedStyle(el).textDecorationStyle))) expect(decoration).toBe("dotted");
  expect(await overflowingTips(page)).toEqual([]);
  // Each term's name lines up with the plain names and its value: it starts at its name column's top and left edge (#399).
  const offsets = await triggers.evaluateAll((els) =>
    els.map((el) => {
      const [box, column] = [el.getBoundingClientRect(), el.closest("dt")!.getBoundingClientRect()];
      return { name: el.textContent, left: Math.round(box.left - column.left), top: Math.round(box.top - column.top) };
    }),
  );
  for (const offset of offsets) expect(offset).toEqual({ name: offset.name, left: 0, top: 0 });
  // One line high, as the plain names are; its tap area (::before) at least WCAG's 24 px and the control's
  // height where the name sits beside its value, and never over its value or out of its row (#399's code review).
  const control = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--control-min-height")));
  for (const term of await triggers.evaluateAll((els) =>
    els.map((el) => {
      const [box, before, style] = [el.getBoundingClientRect(), getComputedStyle(el, "::before"), getComputedStyle(el)];
      const dt = el.closest("dt")!;
      const [row, value] = [dt.parentElement!.getBoundingClientRect(), dt.nextElementSibling!.getBoundingClientRect()];
      const top = box.top + parseFloat(before.top);
      const bottom = box.bottom - parseFloat(before.bottom);
      return { name: el.textContent, height: Math.round(box.height), line: Math.round(parseFloat(style.lineHeight)), tap: bottom - top, inRow: top >= row.top - 0.5 && bottom <= row.bottom + 0.5, beside: value.top < box.bottom, clearOfValue: value.top < box.bottom || bottom <= value.top + 0.5 };
    }),
  )) {
    expect(term).toMatchObject({ height: term.line, inRow: true, clearOfValue: true });
    expect(term.tap).toBeGreaterThanOrEqual(term.beside ? control - 0.5 : 24);
  }
  await shot("market-buy-wall-panel");
  const trigger = panel.getByRole("button", { name: "Next wall at most", exact: true });
  await trigger.scrollIntoViewIfNeeded();
  await trigger.hover();
  const tip = panel.getByRole("tooltip").filter({ hasText: "The wall's floor: " });
  await expect(tip).toBeVisible();
  const box = (await tip.boundingBox())!;
  const width = page.viewportSize()!.width;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
  await page.screenshot({ path: `${import.meta.dirname}/../screenshots/${testInfo.project.name}/market-buy-wall-tip.png`, animations: "disabled" });
});
