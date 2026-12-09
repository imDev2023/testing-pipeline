// The buy wall panel shows staking and signs it (#327, docs/spec/pool4-for-solana.md, In Aviary;
// POOL4-67): with the Playwright test wallet holding the test sender's devnet key, on devnet's staking
// demo market (#315, deployments/devnet-demo-buy-wall-amm-staking.json), whose rewards recipient is its
// stake pool,
//
//   1. the buy wall panel's Staking part shows the stake pool's figures and, the wallet connected, its
//      stake; the test sender first buys some of the market's token through the trade box if it holds
//      too little to stake;
//   2. under Actions, Open staking is closed (the pool is open) and the stake pool's own forms are the
//      strategy's metadata forms with every account computed: Stake, then Claim staking rewards once
//      the stake has earned, then Unstake of the whole stake, each simulated, reviewed and signed;
//   3. after each, the panel's read shows the wallet's new stake and claimable reward, and once the
//      position is closed Claim and Unstake are closed for the wallet;
//
// with each state saved at 1440, 1280, 390 and 360 px in both themes into screenshots/<project>/.
//
// It sends real devnet transactions, so it runs only when asked for, never in CI: on the local run
// (`pnpm --filter terminal-e2e staking:devnet`, E2E_STAKING_DEVNET) and on the hosted deployment after a
// deploy (`pnpm --filter terminal-e2e staking:deployed`). Its signatures go to test-results/staking-<project>.json.
import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { findAssociatedTokenPda, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { address, createSolanaRpc } from "@solana/kit";
import { openTab } from "./marketTabs";
import { reviewRegion } from "./review";
import { connectTestWallet, installTestWallet, testSenderSigner, TEST_SENDER } from "./wallet";

/** Devnet's staking demo market (#315) and its token, whose rewards recipient is its stake pool. */
const STAKING_MARKET = "jgfHEdmGCUHbGTcwEQtonKoqictfL4RBnWM3SVXQ6fv";
const TOKEN = "zBXvjfXmq8H6ABJ2wAvi7NpVSQdR7eehu1xTEjb59TG";
const STAKE_POOL = "HdNVGSzE7pTmpSWZxhQF3wdudZhbrt3JoMbQ3F9XGvrC";
/** What is staked, in whole tokens and in units (6 decimals); a buy of BUY_SOL brings about 70 at the demo's price. */
const STAKE = "40";
const STAKE_UNITS = 40_000_000n;
const BUY_SOL = "0.0007";

const VIEWS = [
  { width: 1440, height: 900 },
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
  { width: 360, height: 780 },
];
const THEMES = ["light", "dark"] as const;

const rpc = () => createSolanaRpc(process.env.RPC_URL ?? "");
const signatures: [string, string][] = [];
const panel = (page: Page) => page.getByRole("region", { name: "Buy wall AMM", exact: true });
const staking = (page: Page) => panel(page).getByRole("region", { name: "Staking", exact: true });
const actions = (page: Page) => page.getByRole("region", { name: "Actions" });
const form = (page: Page, title: string) => actions(page).locator("details").filter({ has: page.getByRole("heading", { name: title, exact: true }) });
/** A row of a definition list by its name: its value. */
const row = (scope: Locator, name: string | RegExp) => scope.locator("dl > div").filter({ has: scope.page().locator("dt", { hasText: name }) }).locator("dd");

/** The page as it stands, at every width and in both themes, then back at 1440 px in the light theme. */
async function everyView(page: Page, name: string, target: Locator) {
  const dir = `${import.meta.dirname}/../screenshots/${test.info().project.name}`;
  for (const viewport of VIEWS) {
    for (const colorScheme of THEMES) {
      await page.setViewportSize(viewport);
      await page.emulateMedia({ colorScheme });
      await target.scrollIntoViewIfNeeded();
      await target.screenshot({ path: `${dir}/${name}-${viewport.width}-${colorScheme}.png`, animations: "disabled" });
      expect.soft(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${name} at ${viewport.width} px ${colorScheme} overflows`).toBeLessThanOrEqual(0);
    }
  }
  await page.setViewportSize(VIEWS[0]!);
  await page.emulateMedia({ colorScheme: "light" });
}

/** The test sender's units of the market's token, from its associated token account. */
async function tokensHeld(): Promise<bigint> {
  const [ata] = await findAssociatedTokenPda({ owner: address(TEST_SENDER), mint: address(TOKEN), tokenProgram: TOKEN_PROGRAM_ADDRESS });
  const { value } = await rpc().getMultipleAccounts([ata], { encoding: "base64", commitment: "confirmed" }).send();
  return value[0] ? Buffer.from(value[0].data[0], "base64").readBigUInt64LE(64) : 0n;
}

/** Simulates a form's action, signs it in the test wallet and waits for it to confirm; its signature is kept for the PR. */
async function simulateAndSign(page: Page, within: Locator, button: string | RegExp, what: string): Promise<Locator> {
  await within.getByRole("button", { name: button }).click();
  const review = reviewRegion(within, "Review this action");
  await expect(review.getByRole("button", { name: "Sign in wallet" })).toBeEnabled({ timeout: 60_000 });
  await everyView(page, `${what}-review`, review);
  await review.getByRole("button", { name: "Sign in wallet" }).click();
  await expect(review).toContainText(/Confirmed in slot/, { timeout: 90_000 });
  const link = await review.getByRole("link", { name: /^Transaction / }).getAttribute("href");
  keep(what, decodeURIComponent(new URL(link!).pathname.split("/").pop()!));
  await everyView(page, `${what}-confirmed`, review);
  return review;
}

/** Keeps a signature for the PR, written at once, so a failure later in the run (whose worker Playwright replaces) keeps those already sent. */
function keep(what: string, signature: string) {
  signatures.push([what, signature]);
  mkdirSync(`${import.meta.dirname}/../test-results`, { recursive: true });
  writeFileSync(`${import.meta.dirname}/../test-results/staking-${test.info().project.name}.json`, `${JSON.stringify(Object.fromEntries(signatures), null, 2)}\n`);
}

test("the buy wall panel shows the stake pool and the wallet's stake, and stakes, claims and unstakes through the strategy's forms", async ({ page }) => {
  test.setTimeout(600_000);
  const lamports = BigInt((await rpc().getBalance(address(TEST_SENDER), { commitment: "confirmed" }).send()).value);
  expect(lamports, "the test sender needs devnet SOL: top it up with devnet-airdrop").toBeGreaterThan(50_000_000n);
  await installTestWallet(page, await testSenderSigner());
  await page.goto(`/markets/${STAKING_MARKET}`);
  await connectTestWallet(page, page.getByRole("banner").getByRole("button", { name: "Connect wallet" }));

  // 1. Enough of the token to stake, bought through the trade box if need be.
  if ((await tokensHeld()) < STAKE_UNITS) {
    const box = page.getByRole("region", { name: "Swap", exact: true });
    // On a fresh database the market's mints are read a little after it is indexed; until then the page offers no trade box.
    await expect(async () => {
      if (!(await box.isVisible())) await page.reload();
      await expect(box.getByLabel("You pay, fees included")).toBeVisible({ timeout: 10_000 });
    }).toPass({ timeout: 300_000, intervals: [15_000] });
    await box.getByLabel("You pay, fees included").fill(BUY_SOL);
    await expect(box.getByRole("button", { name: "Review swap" })).toBeEnabled({ timeout: 30_000 });
    await box.getByRole("button", { name: "Review swap" }).click();
    const review = reviewRegion(page, "Review this swap");
    await expect(review.getByRole("button", { name: "Sign in wallet" })).toBeEnabled({ timeout: 30_000 });
    await review.getByRole("button", { name: "Sign in wallet" }).click();
    await expect(review.getByText(/^Confirmed in slot /)).toBeVisible({ timeout: 90_000 });
    const href = await review.getByRole("link", { name: /Transaction .* on the explorer/ }).getAttribute("href");
    keep("buy the token to stake", decodeURIComponent(new URL(href!).pathname.split("/").pop()!));
    await expect.poll(tokensHeld, { timeout: 60_000 }).toBeGreaterThanOrEqual(STAKE_UNITS);
  }

  // The panel: the reward share streams to stakers, the pool's figures, and the wallet's own stake.
  await openTab(page, "Buy wall AMM");
  await expect(row(staking(page), /^Reward share goes to$/)).toContainText("Stakers, through the market's stake pool HdNV...GvrC, for good: no key signs for it");
  for (const name of [/^Staked$/, /^Left to stream$/, /^Streamed in$/, /^Claimed by stakers$/]) await expect(row(staking(page), name)).toBeVisible();
  await expect(row(staking(page), /^Your stake$/)).not.toHaveText("Reading your wallet's stake…");
  const before = (await row(staking(page), /^Your stake$/).textContent()) ?? "";
  await everyView(page, "panel-before", staking(page));

  // 2. Actions: Open staking closed, Stake signed.
  await openTab(page, "Actions");
  const open = form(page, "Open staking");
  await open.locator("summary").click();
  await expect(open.getByText(`Not on this market: Staking is open on this market already: its stake pool is ${STAKE_POOL.slice(0, 4)}...${STAKE_POOL.slice(-4)}.`)).toBeVisible();
  await expect(open.getByRole("button")).toHaveCount(0);
  // stream_rewards is a keeper job button, never a form of its own (POOL4-67).
  await expect(form(page, "Stream the rewards to stakers")).toHaveCount(0);
  const stake = form(page, "Stake");
  await stake.locator("summary").click();
  await stake.getByLabel("Tokens to stake").fill(STAKE);
  await everyView(page, "stake-form", stake);
  await simulateAndSign(page, stake, "Simulate this action", "stake");

  // 3. The panel reads again after the transaction: the wallet's stake grew by what was staked.
  await openTab(page, "Buy wall AMM");
  await expect(row(staking(page), /^Your stake$/)).not.toHaveText(before, { timeout: 60_000 });
  await expect(row(staking(page), /^You can claim now$/)).toBeVisible();
  await everyView(page, "panel-staked", staking(page));

  // Claim, once the stake has earned something: the stream releases a little every second.
  await page.waitForTimeout(20_000);
  await page.reload();
  await openTab(page, "Buy wall AMM");
  await expect(row(staking(page), /^You can claim now$/)).not.toContainText(/^0 /, { timeout: 30_000 });
  await openTab(page, "Actions");
  const claim = form(page, "Claim staking rewards");
  await claim.locator("summary").click();
  await expect(claim.getByText(/^Not on this market/)).toHaveCount(0);
  const claimed = await simulateAndSign(page, claim, "Simulate this action", "claim");
  await claimed.getByRole("button", { name: "Done" }).click();

  // Unstake the whole stake, with what it has earned since: the position closes and its rent comes back.
  const staked = await stakedUnits();
  const unstake = form(page, "Unstake");
  await unstake.locator("summary").click();
  await unstake.getByLabel("Tokens to unstake").fill((Number(staked) / 1e6).toString());
  const unstaked = await simulateAndSign(page, unstake, "Simulate this action", "unstake");

  // The position is gone: nothing staked, and Claim and Unstake closed for this wallet.
  await openTab(page, "Buy wall AMM");
  await expect(row(staking(page), /^Your stake$/)).toHaveText("None: your wallet has nothing staked here", { timeout: 60_000 });
  await everyView(page, "panel-unstaked", staking(page));
  await openTab(page, "Actions");
  await expect(form(page, "Claim staking rewards").getByText("Not on this market: Your wallet has nothing staked on this market.")).toBeAttached();
  // The read that closed Unstake leaves its confirmation on screen until it is left (code review).
  await expect(unstaked).toContainText(/Confirmed in slot/);
  await expect(unstake.getByText(/^Not on this market/)).toHaveCount(0);
  await unstaked.getByRole("button", { name: "Done" }).click();
  await expect(unstake.getByText("Not on this market: Your wallet has nothing staked on this market.")).toBeVisible();
  await everyView(page, "unstake-closed", unstake);
});

test("a market whose stake pool was never opened closes Stake, Claim and Unstake, and offers Open staking", async ({ page }) => {
  // The buy wall AMM's first demo market (#56), whose reward share goes to a wallet.
  await page.goto("/markets/7BctWoaSumdxkMBCXxMum59NV5CZJBvC33SCrcGa5CAK");
  await openTab(page, "Buy wall AMM");
  await expect(row(staking(page), /^Stake pool$/)).toContainText("Not open yet: anyone may open it under Actions, paying its rent");
  await openTab(page, "Actions");
  for (const title of ["Stake", "Claim staking rewards", "Unstake"]) {
    const closed = form(page, title);
    await closed.locator("summary").click();
    await expect(closed.getByText("Not on this market: Staking is not open on this market yet: Open staking first, which anyone may do.")).toBeVisible();
    await expect(closed.getByRole("button")).toHaveCount(0);
  }
  const open = form(page, "Open staking");
  await open.locator("summary").click();
  await expect(open.getByText(/^Not on this market/)).toHaveCount(0);
  await expect(form(page, "Stream the rewards to stakers")).toHaveCount(0);
  await everyView(page, "closed-forms", actions(page));
});

/** The test sender's stake on the demo market, from its position account, `["stake", market_state, owner]`; 0 when it has none. */
async function stakedUnits(): Promise<bigint> {
  const { stakePositionAddress } = await import("terminal-api/products/buy-wall");
  const position = await stakePositionAddress("EHd7DkhDBKFnPHiqTJL6xYi9S6Mf4vtw8EBMUrPkT7hN", TEST_SENDER);
  const { value } = await rpc().getMultipleAccounts([position], { encoding: "base64", commitment: "confirmed" }).send();
  // `staked` is the position's u64 at 74 (docs/spec/pool4-for-solana.md, Surviving an upgrade).
  return value[0] ? Buffer.from(value[0].data[0], "base64").readBigUInt64LE(74) : 0n;
}
