// Buy wall markets as home markets in Aviary on devnet (#376; docs/spec/containment-hook.md, "In Aviary"),
// with the Playwright test wallet holding the test sender's key:
//
// 1. the buy wall create form refuses a hooked mint it cannot contain beneath its facts, saying why;
// 2. it contains a fresh token hooked to the containment hook, whose mint authority is the wallet: an
//    unlock goal in SOL and a deadline, neither pre-filled, the rewards recipient the new market's stake
//    pool (`HOOK-71`), then two transactions, each simulated before the wallet opens: the market's
//    creation with its fee accounts and `bind`, then the mint authority's revocation and the seed with
//    the hook's accounts; between them the market page says the home market is not open yet (C012);
// 3. on the market page the containment panel sits above the buy wall panel with the fees collected
//    against the goal, the fee recipient and what forcing the unlock costs, checked against the chain;
//    the buy wall panel says staking opens at the unlock, Actions closes Stake, and no stream_rewards job shows;
// 4. traded to its goal through the trade box, the token is unlocked and staked in one transaction from
//    the panel (C002); the panel then says it unlocked by the goal and how many swaps and traders booked it
//    (C040), and the chain holds the hook cleared and the stake;
// 5. the token #375 launched on a buy wall home reads as unlocked by its goal, with who booked it.
//
// It sends real devnet transactions, so its project exists only when asked for (`pnpm --filter
// terminal-e2e buy-wall-home:devnet`, E2E_BUY_WALL_HOME_DEVNET), never in CI; every signature and address
// is written to test-results/buy-wall-home-devnet.json for the pull request. E2E_BUY_WALL_HOME_MINT
// resumes on a token a run already contained.
import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { address, createSolanaRpc, fetchEncodedAccount, getBase64Encoder, type Address } from "@solana/kit";
import { decodeConfig, findConfigPda, type Config } from "containment-hook-scripts/client/index.ts";
import { MarketKeeper } from "terminal-api/contract";
import { BUY_WALL_AMM_PROGRAM_ADDRESS, readBuyWallState, readStaking, stakePoolAddress, stakePositionAddress } from "terminal-api/products/buy-wall";
import { hookedToken } from "./containedMints";
import { openTab } from "./marketTabs";
import { reviewRegion } from "./review";
import { screenshot } from "./screenshot";
import { API } from "./target";
import { connectTestWallet, installTestWallet, testSenderSigner, TEST_SENDER } from "./wallet";

const rpcUrl = () => process.env.RPC_URL ?? "";
const rpc = () => createSolanaRpc(rpcUrl());
const DECIMALS = 6;
const SUPPLY = 1_000_000n * 10n ** BigInt(DECIMALS);
/** The goal, small enough for two or three round trips of TRADE: 0.0008 SOL of fees. */
const GOAL_SOL = process.env.E2E_BUY_WALL_HOME_GOAL ?? "0.0008";
const TRADE = process.env.E2E_BUY_WALL_HOME_TRADE ?? "0.05";
const CONTAINED_RULE = "This token can only be bought and sold in this market until it unlocks, and cannot be sent to another wallet.";
/** The token #375 launched on a buy wall home (deployments/devnet-demo-containment-hook-buy-wall.json). */
const HOOK_375 = { mint: "6DZGvha4gUoJAJPWRPwBuFzzsG1M5ES1xkcZQEgSY1Dv", market: "6Aao6UYRgArNtWAcaiNztpSiytApyLACEJgvp1Gjv8tD" };
const SHOTS = [
  { width: 1440, height: 900, theme: "light" },
  { width: 1440, height: 900, theme: "dark" },
  { width: 390, height: 844, theme: "light" },
  { width: 390, height: 844, theme: "dark" },
] as const;

const record: Record<string, unknown> = {};
const save = () => {
  mkdirSync(`${import.meta.dirname}/../test-results`, { recursive: true });
  writeFileSync(`${import.meta.dirname}/../test-results/buy-wall-home-devnet.json`, `${JSON.stringify(record, (_, v: unknown) => (typeof v === "bigint" ? String(v) : v), 2)}\n`);
};

const createForm = (page: Page) => page.getByRole("region", { name: "The create form" });
const panel = (page: Page) => page.getByRole("region", { name: "Containment", exact: true });
const buyWall = (page: Page) => page.getByRole("region", { name: "Buy wall AMM", exact: true });
const box = (page: Page) => page.getByRole("region", { name: "Swap" });
const actions = (page: Page) => page.getByRole("region", { name: "Actions" });
const form = (page: Page, title: string) => actions(page).locator("details").filter({ has: page.getByRole("heading", { name: title, exact: true }) });
/** A fact's value, by its name: the `dd` right after its `dt`. */
const fact = (scope: Locator, name: string) => scope.locator(`dt:text-is("${name}") + dd`).first();

/** The signature a confirmed review links to on the explorer. */
async function signatureOf(review: Locator): Promise<string> {
  const href = await review.getByRole("link", { name: /Transaction .* on the explorer/ }).getAttribute("href");
  return decodeURIComponent(new URL(href!).pathname.split("/").pop()!);
}

/** Signs a review once its simulation passed, and waits for the chain to confirm it; returns the signature. */
async function signReview(review: Locator): Promise<string> {
  await expect(review.getByRole("button", { name: "Sign in wallet" })).toBeEnabled({ timeout: 60_000 });
  await review.getByRole("button", { name: "Sign in wallet" }).click();
  await expect(review.getByText(/^Confirmed in slot [\d,]+\./)).toBeVisible({ timeout: 90_000 });
  return signatureOf(review);
}

/** Shoots `scope` at each width and theme, then puts the page back at 1440 px in the light theme. */
async function shots(page: Page, name: string, scope: Locator) {
  for (const shot of SHOTS) {
    await page.setViewportSize({ width: shot.width, height: shot.height });
    await page.emulateMedia({ colorScheme: shot.theme });
    await scope.scrollIntoViewIfNeeded();
    await screenshot(page, test.info(), `${name}-${shot.width}-${shot.theme}`);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: "light" });
}

/** An account's bytes at `confirmed`, or null when it does not exist. */
async function bytes(at: string): Promise<Uint8Array | null> {
  const { value } = await rpc().getAccountInfo(address(at), { encoding: "base64", commitment: "confirmed" }).send();
  return value ? new Uint8Array(getBase64Encoder().encode(value.data[0])) : null;
}

/** The token's config, its home market's state, and its mint's mint authority and hook, as the chain holds them now. */
async function onChain(mint: string): Promise<{ config: Config; fees: bigint; status: number; mintAuthority: boolean; hook: { authority: boolean; program: boolean } }> {
  const [configAddress] = await findConfigPda({ mint: address(mint) });
  const config = decodeConfig(await fetchEncodedAccount(rpc(), configAddress, { commitment: "confirmed" }) as never).data;
  const state = readBuyWallState((await bytes(config.marketState))!)!;
  const data = (await bytes(mint))!;
  let at = 166;
  let hook = { authority: false, program: false };
  while (at + 4 <= data.length) {
    const type = data[at]! | (data[at + 1]! << 8);
    const length = data[at + 2]! | (data[at + 3]! << 8);
    if (type === 14) hook = { authority: data.subarray(at + 4, at + 36).some((b) => b !== 0), program: data.subarray(at + 36, at + 68).some((b) => b !== 0) };
    at += 4 + length;
  }
  return { config, fees: state.feesCollected, status: state.status, mintAuthority: data[0] === 1, hook };
}

/** A datetime-local value for Unix seconds, in the browser's own time zone, as a person would type it. */
const localTime = (page: Page, seconds: number) =>
  page.evaluate((s) => {
    const d = new Date(s * 1000);
    const two = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
  }, seconds);

/** The create page with the buy wall AMM's form and the test wallet connected. */
async function openCreate(page: Page) {
  await page.goto(`/create?strategy=${BUY_WALL_AMM_PROGRAM_ADDRESS}`);
  await connectTestWallet(page, page.getByRole("banner").getByRole("button", { name: "Connect wallet" }));
  await expect(createForm(page).getByLabel(/token_mint/)).toBeVisible({ timeout: 60_000 });
}

test.describe.configure({ mode: "serial" });

test.describe("buy wall markets as home markets in Aviary on devnet", () => {
  let mint = process.env.E2E_BUY_WALL_HOME_MINT ?? "";
  let market = "";

  test("the create form refuses a hooked mint it cannot contain beneath its facts, saying why", async ({ page }) => {
    test.skip(Boolean(process.env.E2E_BUY_WALL_HOME_MINT), "resuming on a token already contained");
    test.setTimeout(180_000);
    const trader = await testSenderSigner();
    // Its hook's authority is the wallet, not the mint's unlock PDA, which bind requires.
    const refused = await hookedToken(rpcUrl(), trader, { decimals: DECIMALS, supply: SUPPLY, authority: TEST_SENDER as Address });
    record.refused_mint = refused;
    save();
    const wallet = await installTestWallet(page, trader);
    await openCreate(page);
    await createForm(page).getByLabel(/token_mint/).fill(refused.mint);
    const reason = createForm(page).getByRole("alert").filter({ hasText: "This form cannot contain this token" });
    await expect(reason).toHaveText(new RegExp(`^This form cannot contain this token: Its transfer hook's authority is ${TEST_SENDER}, not its unlock PDA \\w+, which the containment hook requires`), { timeout: 60_000 });
    await expect(createForm(page).getByRole("button", { name: /^Simulate/ })).toHaveCount(0);
    expect(wallet.requests).toHaveLength(0);
    await shots(page, "buy-wall-home-refused", reason);
  });

  test("the create form contains a fresh hooked token in two simulated steps, the home market not open between them", async ({ page, context }) => {
    test.skip(Boolean(process.env.E2E_BUY_WALL_HOME_MINT), "resuming on a token already contained");
    test.setTimeout(600_000);
    const trader = await testSenderSigner();
    const made = await hookedToken(rpcUrl(), trader, { decimals: DECIMALS, supply: SUPPLY });
    mint = made.mint;
    record.mint = made;
    save();
    const wallet = await installTestWallet(page, trader);
    await openCreate(page);
    const create = createForm(page);
    await create.getByLabel(/token_mint/).fill(mint);
    const contain = create.getByRole("region", { name: "Containment" });
    await expect(contain).toBeVisible({ timeout: 60_000 });
    // Neither term is pre-filled.
    await expect(contain.getByLabel(/^Unlock goal/)).toHaveValue("");
    await expect(contain.getByLabel(/^Unlock deadline/)).toHaveValue("");
    // The reward share goes to the new market's own stake pool (HOOK-71), filled in for the wallet.
    await expect(create.getByLabel(/rewards_recipient/)).not.toHaveValue(TEST_SENDER, { timeout: 30_000 });
    const rewardsRecipient = await create.getByLabel(/rewards_recipient/).inputValue();
    await expect(create.getByLabel(/^Seeder/)).toHaveValue(TEST_SENDER);
    const deadline = Math.floor(Date.now() / 1000) + 3 * 86_400;
    await contain.getByLabel(/^Unlock goal/).fill(GOAL_SOL);
    await contain.getByLabel(/^Unlock deadline/).fill(await localTime(page, deadline));
    await create.getByLabel(/token_amount/).fill(String(SUPPLY / 10n ** BigInt(DECIMALS)));
    await create.getByLabel(/sol_amount/).fill("0.2");
    await shots(page, "buy-wall-home-form", contain);

    // Step 1: create_market, a fee account for each mint and bind, simulated before the wallet opens.
    await create.getByRole("button", { name: "Simulate step 1 of 2: create the market and bind the token" }).click();
    const step1 = reviewRegion(create, "Review step 1 of 2: create the market and bind the token");
    await expect(step1.getByRole("button", { name: "Sign in wallet" })).toBeEnabled({ timeout: 60_000 });
    await shots(page, "buy-wall-home-step-1", step1);
    record.create_and_bind = await signReview(step1);
    const { config } = await onChain(mint);
    market = config.market;
    record.market = market;
    record.market_state = config.marketState;
    expect(String(config.unlockGoal)).toBe(String(BigInt(Math.round(Number(GOAL_SOL) * 1e9))));
    expect(Number(config.unlockDeadline)).toBe(Math.floor(new Date(await localTime(page, deadline)).getTime() / 1000));
    expect(rewardsRecipient).toBe(await stakePoolAddress(config.marketState));
    save();

    // Between the steps the home market is bound but not open (C012).
    const between = await context.newPage();
    await between.goto(`/markets/${market}#containment`);
    await expect(panel(between).getByText(/^Not open yet: its home market has not been seeded/)).toBeVisible({ timeout: 90_000 });
    await shots(between, "buy-wall-home-not-open", panel(between));
    await between.close();

    // Step 2: the mint authority's revocation and the seed with the hook's accounts, in one transaction.
    const step2Region = create.getByRole("region", { name: "Step 2 of 2: revoke the mint authority and seed" });
    await step2Region.getByRole("button", { name: "Simulate revoking the mint authority and seeding" }).click();
    const step2 = reviewRegion(step2Region, "Review step 2 of 2: revoke and seed");
    await expect(step2.getByRole("button", { name: "Sign in wallet" })).toBeEnabled({ timeout: 60_000 });
    await shots(page, "buy-wall-home-step-2", step2);
    record.revoke_and_seed = await signReview(step2);
    await expect(step2.getByRole("link", { name: /new market/i })).toBeVisible({ timeout: 30_000 });
    expect(wallet.sent).toHaveLength(2);
    const after = await onChain(mint);
    expect(after.mintAuthority).toBe(false);
    expect(after.status).toBe(2);
    expect(after.hook).toEqual({ authority: true, program: true });
    save();
  });

  test("the market page shows the containment panel above the buy wall panel, staking closed until the unlock", async ({ page }) => {
    test.setTimeout(300_000);
    expect(mint).not.toBe("");
    market ||= (await onChain(mint)).config.market;
    await installTestWallet(page, await testSenderSigner());
    await page.goto(`/markets/${market}#containment`);
    await expect(panel(page).getByText(`Contained ${CONTAINED_RULE}`)).toBeVisible({ timeout: 90_000 });
    const chain = await onChain(mint);
    const shown = fact(panel(page), "Fees collected").locator("[data-raw]");
    expect(BigInt((await shown.nth(0).getAttribute("data-raw"))!)).toBe(chain.fees);
    expect(BigInt((await shown.nth(1).getAttribute("data-raw"))!)).toBe(chain.config.unlockGoal);
    await expect(fact(panel(page), "Fee goes to")).toContainText(`${TEST_SENDER.slice(0, 4)}...${TEST_SENDER.slice(-4)}, the launcher, as fee recipient: 1% of every swap, in SOL; 50% of the market's part to the buy wall. Neither the fee nor the split can ever change.`);
    await expect(fact(panel(page), "Forcing the unlock")).toHaveText("Forcing the unlock costs the fee recipient 84.88% of the goal and anyone else 124.88%, washing trades from their own capital.");
    await expect(fact(panel(page), "Reward share")).toContainText("Staking opens at the unlock");
    await expect(panel(page).getByRole("button", { name: /unlock/i })).toHaveCount(0);
    await shots(page, "buy-wall-home-panel", panel(page));
    // The containment tab comes before the buy wall panel's.
    const tabs = await page.getByRole("tab").allTextContents();
    expect(tabs.findIndex((t) => t.startsWith("Containment"))).toBeLessThan(tabs.findIndex((t) => t.startsWith("Buy wall AMM")));
    await openTab(page, "Buy wall AMM");
    await expect(buyWall(page).getByText("Staking opens at the unlock: this token is contained, and its transfer hook refuses every stake until then.")).toBeVisible();
    await shots(page, "buy-wall-home-staking", buyWall(page));
    await openTab(page, "Actions");
    const stake = form(page, "Stake");
    await stake.locator("summary").click();
    await expect(stake.getByText("Not on this market: Staking opens at the unlock: this token is contained, and its transfer hook refuses every stake until then.")).toBeVisible();
    await expect(stake.getByRole("button")).toHaveCount(0);
    const keeper = MarketKeeper.parse(await (await fetch(`${API}/v1/markets/${market}/keeper`)).json());
    expect(keeper.due.map((d) => d.job)).not.toContain("stream_rewards");
    record.keeper_due_while_contained = keeper.due.map((d) => d.key);
    save();
  });

  test("traded to its goal through the trade box, then unlocked and staked in one transaction from the panel", async ({ page }) => {
    test.setTimeout(900_000);
    expect(mint).not.toBe("");
    market ||= (await onChain(mint)).config.market;
    await installTestWallet(page, await testSenderSigner());
    await page.goto(`/markets/${market}#containment`);
    await connectTestWallet(page, page.getByRole("banner").getByRole("button", { name: "Connect wallet" }));
    const rounds: unknown[] = [];
    for (let round = 0; round < 5; round++) {
      const { config, fees } = await onChain(mint);
      if (fees >= config.unlockGoal || config.unlockedAt.__option === "Some") break;
      await expect(box(page).getByRole("note").filter({ hasText: CONTAINED_RULE })).toBeVisible({ timeout: 60_000 });
      await box(page).getByLabel("You pay, fees included").fill(TRADE);
      await expect(box(page).getByRole("button", { name: "Review swap" })).toBeEnabled({ timeout: 45_000 });
      await box(page).getByRole("button", { name: "Review swap" }).click();
      const buy = await signReview(reviewRegion(page, "Review this swap"));
      await box(page).getByRole("button", { name: "Make another swap" }).click();
      await box(page).getByRole("button", { name: "Switch the two sides" }).click();
      // Half back, keeping the rest to stake at the unlock.
      await box(page).getByRole("button", { name: "Use it all" }).click();
      const all = Number((await box(page).getByLabel("You pay, fees included").inputValue()).replaceAll(",", ""));
      await box(page).getByLabel("You pay, fees included").fill(String(Math.floor((all / 2) * 1e6) / 1e6));
      await expect(box(page).getByRole("button", { name: "Review swap" })).toBeEnabled({ timeout: 45_000 });
      await box(page).getByRole("button", { name: "Review swap" }).click();
      const sell = await signReview(reviewRegion(page, "Review this swap"));
      rounds.push({ buy, sell });
      record.rounds = rounds;
      save();
      await page.reload();
      await openTab(page, "Containment");
    }
    const reached = await onChain(mint);
    if (reached.config.unlockedAt.__option === "None") {
      expect(reached.fees).toBeGreaterThanOrEqual(reached.config.unlockGoal);
      await expect(panel(page).getByText("The unlock is due: the goal is reached.", { exact: false })).toBeVisible({ timeout: 60_000 });
      const offer = panel(page).getByText(/^Unlock and stake: the reward share kept while the token was contained streams to stakers/);
      await expect(offer).toBeVisible();
      // The amount starts as the wallet's whole balance of the token.
      await expect(panel(page).getByLabel("Tokens to stake")).not.toHaveValue("", { timeout: 30_000 });
      record.staked_tokens = await panel(page).getByLabel("Tokens to stake").inputValue();
      await shots(page, "buy-wall-home-due", panel(page));
      await panel(page).getByRole("button", { name: "Unlock this token and stake" }).click();
      const review = reviewRegion(panel(page), "Review: unlock this token and stake");
      await expect(review.getByRole("button", { name: "Sign in wallet" })).toBeEnabled({ timeout: 60_000 });
      await shots(page, "buy-wall-home-unlock-stake-review", review);
      record.unlock_and_stake = await signReview(review);
    }
    // Unlocked by the goal, with who booked it (C040); the hook cleared and the stake on chain.
    await expect(panel(page).getByText(/^Unlocked on \d{1,2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2} UTC, by reaching its goal, booked by \d+ swaps? from 1 trader:/)).toBeVisible({ timeout: 90_000 });
    const unlocked = await onChain(mint);
    expect(unlocked.hook).toEqual({ authority: false, program: false });
    const pool = await stakePoolAddress(unlocked.config.marketState);
    const staking = readStaking({
      state: readBuyWallState((await bytes(unlocked.config.marketState))!)!,
      pool: { address: pool, data: await bytes(pool) },
      position: { data: await bytes(await stakePositionAddress(unlocked.config.marketState, TEST_SENDER)) },
      now: BigInt(Math.floor(Date.now() / 1000)),
    });
    expect(staking.open).toBe(true);
    expect(staking.wallet?.staked ?? 0n).toBeGreaterThan(0n);
    record.staked = String(staking.wallet!.staked);
    await shots(page, "buy-wall-home-unlocked", panel(page));
    await openTab(page, "Buy wall AMM");
    await expect(fact(buyWall(page), "Your stake")).not.toHaveText(/None/, { timeout: 60_000 });
    await shots(page, "buy-wall-home-staked", buyWall(page));
    save();
  });

  test("the token #375 launched on a buy wall home reads as unlocked by its goal, with who booked it", async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto(`/markets/${HOOK_375.market}#containment`);
    await expect(panel(page).getByText(/^Unlocked on 10 Dec 2026, \d{2}:\d{2} UTC, by reaching its goal, booked by \d+ swaps from 1 trader: anyone can pay the fees that reach a goal, an insider included\./)).toBeVisible({ timeout: 90_000 });
    await expect(fact(panel(page), "Fees collected")).toContainText("of the goal of");
    await shots(page, "buy-wall-home-375", panel(page));
  });
});
