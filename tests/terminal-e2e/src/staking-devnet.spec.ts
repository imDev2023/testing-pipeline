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
// Since release 0.2.1 (#363) it also checks the reward budget left beside the rate, Open staking closed
// on a market whose reward share goes to a wallet (RewardsNotStaked), and a fresh staker that stakes,
// hands its associated token account to another wallet, then claims into a new account made at a fresh
// address and unstakes everything into that account, through "Claim or unstake into another account".
//
// It sends real devnet transactions, so it runs only when asked for, never in CI: on the local run
// (`pnpm --filter terminal-e2e staking:devnet`, E2E_STAKING_DEVNET) and on the hosted deployment after a
// deploy (`pnpm --filter terminal-e2e staking:deployed`). Its signatures go to test-results/staking-<project>.json.
import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { getTransferSolInstruction } from "@solana-program/system";
import { AuthorityType, findAssociatedTokenPda, getCreateAssociatedTokenIdempotentInstruction, getSetAuthorityInstruction, getTransferCheckedInstruction, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import {
  address,
  appendTransactionMessageInstructions,
  createSolanaRpc,
  createTransactionMessage,
  generateKeyPairSigner,
  getAddressDecoder,
  getAddressEncoder,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Address,
  type Instruction,
  type KeyPairSigner,
} from "@solana/kit";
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
/** The fresh staker of the taken account's run (#363): 2 tokens of the test sender's, and SOL for a position's, a token account's and a new account's rent with the fees. */
const FRESH_STAKE = 2_000_000n;
const FRESH_LAMPORTS = 15_000_000n;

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
  // The market's reward budget left, beside the rate, so a week's rate is never read as a lasting yield (POOL4-67, #363).
  await expect(row(staking(page), /^Reward budget left$/)).toContainText(/^[\d,.]+[KMB]? zBXv\.\.\.59TG all the reward share this market can still stream, at most: once it has streamed, nothing more arrives and the rate falls to 0$/);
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

test("a market whose reward share goes to a wallet closes Open staking, Stake, Claim and Unstake, saying why (#363)", async ({ page }) => {
  // The buy wall AMM's first demo market (#56), whose reward share goes to a wallet: release 0.2.1 refuses open_staking (RewardsNotStaked).
  await page.goto("/markets/7BctWoaSumdxkMBCXxMum59NV5CZJBvC33SCrcGa5CAK");
  await openTab(page, "Buy wall AMM");
  await expect(row(staking(page), /^Stake pool$/)).toContainText("Not open: staking opens once the rewards recipient hands its role to the stake pool, and then anyone may open it under Actions, paying its rent");
  await everyView(page, "wallet-recipient-panel", staking(page));
  await openTab(page, "Actions");
  for (const title of ["Stake", "Claim staking rewards", "Unstake"]) {
    const closed = form(page, title);
    await closed.locator("summary").click();
    await expect(closed.getByText("Not on this market: Staking is not open on this market yet: Open staking first, which anyone may do.")).toBeVisible();
    await expect(closed.getByRole("button")).toHaveCount(0);
  }
  const open = form(page, "Open staking");
  await open.locator("summary").click();
  await expect(open.getByText("Not on this market: Staking opens only on a market whose reward share streams to its stakers: its rewards recipient, 7GDw...ibjd, has not handed its role to the stake pool, so nothing would ever feed it.")).toBeVisible();
  await expect(open.getByRole("button")).toHaveCount(0);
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

/** Sends `instructions` paid and signed by `signers[0]` (and signed by the rest), and waits for it to confirm; its signature is kept for the PR. */
async function send(signers: KeyPairSigner[], instructions: Instruction[], what: string): Promise<string> {
  const { value: blockhash } = await rpc().getLatestBlockhash({ commitment: "confirmed" }).send();
  const signed = await signTransactionMessageWithSigners(
    pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayerSigner(signers[0]!, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
      (m) => appendTransactionMessageInstructions(instructions, m),
    ),
  );
  const signature = getSignatureFromTransaction(signed);
  await rpc().sendTransaction(getBase64EncodedWireTransaction(signed), { encoding: "base64", preflightCommitment: "confirmed" }).send();
  await expect
    .poll(async () => {
      const { value } = await rpc().getSignatureStatuses([signature]).send();
      if (value[0]?.err) throw new Error(`${what}: ${signature} failed`);
      return value[0]?.confirmationStatus ?? null;
    }, { timeout: 90_000, intervals: [1_000] })
    .toMatch(/^(confirmed|finalized)$/);
  keep(what, signature);
  return signature;
}

/** A token account's owner and amount, read from its bytes; null when it does not exist. */
async function tokenAccount(account: Address): Promise<{ owner: string; amount: bigint } | null> {
  const { value } = await rpc().getMultipleAccounts([account], { encoding: "base64", commitment: "confirmed" }).send();
  if (!value[0]) return null;
  const data = Buffer.from(value[0].data[0], "base64");
  return { owner: getAddressDecoder().decode(data.subarray(32, 64)), amount: data.readBigUInt64LE(64) };
}

test("a staker whose associated token account belongs to another wallet claims and unstakes into another account it owns (R2-02 of #326, #363)", async ({ page }) => {
  test.setTimeout(600_000);
  // A fresh staker, funded by the test sender with SOL for its rents and fees and with some of the token.
  const sender = await testSenderSigner();
  const staker = await generateKeyPairSigner();
  const taker = await generateKeyPairSigner();
  const [senderAta] = await findAssociatedTokenPda({ owner: sender.address, mint: address(TOKEN), tokenProgram: TOKEN_PROGRAM_ADDRESS });
  const [stakerAta] = await findAssociatedTokenPda({ owner: staker.address, mint: address(TOKEN), tokenProgram: TOKEN_PROGRAM_ADDRESS });
  expect((await tokenAccount(senderAta))?.amount ?? 0n, "the test sender holds too little of the token: run the first test, which buys some").toBeGreaterThanOrEqual(FRESH_STAKE);
  await send(
    [sender],
    [
      getTransferSolInstruction({ source: sender, destination: staker.address, amount: FRESH_LAMPORTS }),
      getCreateAssociatedTokenIdempotentInstruction({ payer: sender, ata: stakerAta, owner: staker.address, mint: address(TOKEN) }),
      getTransferCheckedInstruction({ source: senderAta, mint: address(TOKEN), destination: stakerAta, authority: sender, amount: FRESH_STAKE, decimals: 6 }),
    ],
    "fund-the-fresh-staker",
  );

  // It stakes through the strategy's Stake form.
  await installTestWallet(page, staker);
  await page.goto(`/markets/${STAKING_MARKET}`);
  await connectTestWallet(page, page.getByRole("banner").getByRole("button", { name: "Connect wallet" }));
  await openTab(page, "Actions");
  const stake = form(page, "Stake");
  await stake.locator("summary").click();
  await stake.getByLabel("Tokens to stake").fill((Number(FRESH_STAKE) / 1e6).toString());
  await simulateAndSign(page, stake, "Simulate this action", "fresh-staker-stake");

  // Then hands its associated token account to another wallet with one signature, as a phisher could have it do.
  await send([staker], [getSetAuthorityInstruction({ owned: stakerAta, owner: staker, authorityType: AuthorityType.AccountOwner, newAuthority: taker.address })], "fresh-staker-hands-its-ata-away");
  expect((await tokenAccount(stakerAta))?.owner).toBe(taker.address);

  // The panel says so beside the stake, and Actions closes the strategy's Claim and Unstake for it.
  await page.reload();
  await openTab(page, "Buy wall AMM");
  const short = (a: string) => `${a.slice(0, 4)}...${a.slice(-4)}`;
  await expect(row(staking(page), /^Your stake$/)).toContainText(
    `your associated token account for the token, ${short(stakerAta)}, belongs to another wallet, ${short(taker.address)}, so the program will not pay into it: claim or unstake into another account of the token you own, under Actions`,
    { timeout: 60_000 },
  );
  await everyView(page, "taken-ata-panel", staking(page));
  await openTab(page, "Actions");
  const reason = `Not on this market: Your associated token account for the token, ${short(stakerAta)}, belongs to another wallet, ${short(taker.address)}, which the program refuses to pay: claim or unstake into another account you own below, under Claim or unstake into another account.`;
  for (const title of ["Claim staking rewards", "Unstake"]) {
    const closed = form(page, title);
    await closed.locator("summary").click();
    await expect(closed.getByText(reason)).toBeVisible();
    await expect(closed.getByRole("button")).toHaveCount(0);
  }
  const elsewhere = actions(page).getByRole("region", { name: "Claim or unstake into another account" });
  await expect(elsewhere).toBeVisible();
  await everyView(page, "taken-ata-forms", elsewhere);

  // Claim, once the stake has earned something: it owns no other account of the token, so the claim makes one at a fresh address.
  await page.waitForTimeout(20_000);
  await elsewhere.getByRole("button", { name: "Simulate claiming into another account" }).click();
  await expect(elsewhere.getByText(/^Pays a new account of the token, made in this transaction at \S+, owned by your wallet, which pays its rent\.$/)).toBeVisible({ timeout: 60_000 });
  const claimed = await signReview(page, elsewhere, "fresh-staker-claim-into-a-new-account");
  const created = claimed.paid;
  expect(await tokenAccount(created)).toMatchObject({ owner: staker.address });
  expect((await tokenAccount(created))!.amount).toBeGreaterThan(0n);
  await claimed.review.getByRole("button", { name: "Done" }).click();

  // Unstake everything: now it owns that account, which the unstake pays.
  await expect(elsewhere.getByLabel("Tokens to unstake")).toHaveValue((Number(FRESH_STAKE) / 1e6).toString());
  await elsewhere.getByRole("button", { name: "Simulate unstaking into another account" }).click();
  await expect(elsewhere.getByText(`Pays your account of the token ${short(created)}.`)).toBeVisible({ timeout: 60_000 });
  const unstaked = await signReview(page, elsewhere, "fresh-staker-unstake-into-its-own-account");
  expect(unstaked.paid).toBe(created);
  expect((await tokenAccount(created))!.amount).toBeGreaterThan(FRESH_STAKE);
  await unstaked.review.getByRole("button", { name: "Done" }).click();
  await openTab(page, "Buy wall AMM");
  await expect(row(staking(page), /^Your stake$/)).toHaveText("None: your wallet has nothing staked here", { timeout: 60_000 });
  await openTab(page, "Actions");
  await expect(actions(page).getByRole("region", { name: "Claim or unstake into another account" })).toHaveCount(0);

  // The fresh staker's SOL goes back to the test sender, but for the new account's rent.
  const left = BigInt((await rpc().getBalance(staker.address, { commitment: "confirmed" }).send()).value);
  if (left > 10_000n) await send([staker], [getTransferSolInstruction({ source: staker, destination: sender.address, amount: left - 5_000n })], "fresh-staker-sol-back");
});

/** Signs the review open under `within` in the test wallet and waits for it to confirm; the account it pays, named in full by the line above the review. */
async function signReview(page: Page, within: Locator, what: string): Promise<{ review: Locator; paid: Address }> {
  const review = reviewRegion(within, "Review this action");
  await expect(review.getByRole("button", { name: "Sign in wallet" })).toBeEnabled({ timeout: 60_000 });
  const paid = address((await within.getByText(/^Pays (a new account|your account) of the token/).getByRole("link").getAttribute("title"))!);
  await everyView(page, `${what.replace(/\W+/g, "-")}-review`, within);
  await review.getByRole("button", { name: "Sign in wallet" }).click();
  await expect(review).toContainText(/Confirmed in slot/, { timeout: 90_000 });
  const link = await review.getByRole("link", { name: /^Transaction / }).getAttribute("href");
  keep(what, decodeURIComponent(new URL(link!).pathname.split("/").pop()!));
  await everyView(page, `${what.replace(/\W+/g, "-")}-confirmed`, within);
  return { review, paid };
}

/**
 * A state answer of the staking demo market's read, edited before the page gets it: its market state's
 * fields by byte offset (docs/spec/pool4-for-solana.md, Byte offsets), its stake pool's stream fields
 * (Surviving an upgrade), or the pool missing. The page, the API and devnet's read are real; only the
 * bytes the edit names differ.
 */
type Edit = { state?: (data: Buffer) => void; pool?: ((data: Buffer) => void) | "missing" };
async function editedRead(page: Page, edit: Edit) {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.route(`**/v1/markets/${STAKING_MARKET}/state?**`, async (route) => {
    const answer = await route.fetch();
    const read = (await answer.json()) as { accounts: { address: string; exists: boolean; owner: string | null; lamports: string | null; executable: boolean | null; size: number | null; data: string | null }[] };
    const [state, , , pool] = read.accounts;
    if (edit.state && state?.data) {
      const data = Buffer.from(state.data, "base64");
      edit.state(data);
      state.data = data.toString("base64");
    }
    const editPool = edit.pool;
    if (pool && editPool === "missing") Object.assign(pool, { exists: false, owner: null, lamports: null, executable: null, size: null, data: null });
    else if (pool?.data && typeof editPool === "function") {
      const data = Buffer.from(pool.data, "base64");
      editPool(data);
      pool.data = data.toString("base64");
    }
    await route.fulfill({ response: answer, json: read });
  });
  await page.goto(`/markets/${STAKING_MARKET}`);
  await openTab(page, "Buy wall AMM");
}
/** No reward budget left: the cap never decays, and nothing is owed or pending (market state offsets 367, 479, 719, 727). */
const noBudget = (data: Buffer) => [367, 479, 719, 727].forEach((at) => data.writeBigUInt64LE(0n, at));

test("shows and closes what devnet holds no market or pool in, from the staking demo's read edited in the page (#363)", async ({ page }) => {
  test.setTimeout(300_000);
  // A market that streams to its stake pool and has budget left, before the pool opens: anyone may open it.
  await editedRead(page, { pool: "missing" });
  await expect(row(staking(page), /^Stake pool$/)).toContainText("Not open yet: anyone may open it under Actions, paying its rent");
  await expect(row(staking(page), /^Stake pool$/)).toContainText("the reward share waits in the market until then");
  await everyView(page, "edited-not-open-yet", staking(page));
  await openTab(page, "Actions");
  const open = form(page, "Open staking");
  await open.locator("summary").click();
  await expect(open.getByText(/^Not on this market/)).toHaveCount(0);

  // The same with no reward budget left: staking cannot open (NoRewardBudget).
  await editedRead(page, { pool: "missing", state: noBudget });
  await expect(row(staking(page), /^Stake pool$/)).toHaveText("Cannot open: the market can earn no more reward share, its cap no longer falling and nothing owed or pending, so nothing would ever feed it");
  await everyView(page, "edited-no-budget", staking(page));
  await openTab(page, "Actions");
  await form(page, "Open staking").locator("summary").click();
  await expect(form(page, "Open staking").getByText("Not on this market: This market can earn no more reward share: its cap no longer falls and nothing is owed or pending, so a stake pool would never be fed.")).toBeVisible();
  await everyView(page, "edited-no-budget-form", form(page, "Open staking"));

  // A stream with rewards waiting and nothing staked: paused, its end moving later (S044), the budget still beside it.
  await editedRead(page, { pool: (data) => data.writeBigUInt64LE(0n, 107) });
  await expect(row(staking(page), /^Left to stream$/)).toContainText("paused while nothing is staked: the stream's end moves later");
  await expect(row(staking(page), /^Rate now$/)).toHaveCount(0);
  await expect(row(staking(page), /^Reward budget left$/)).toBeVisible();
  await everyView(page, "edited-paused", staking(page));

  // A pool release 0.2.0 opened while the reward share went to a wallet: open, but not fed (R2-05).
  await editedRead(page, { state: (data) => data.set(Buffer.from(getAddressEncoder().encode(address(TEST_SENDER))), 323) });
  await expect(row(staking(page), /^Stake pool$/)).toHaveText("Open, but not fed: it was opened while the reward share went to a wallet, which release 0.2.0 allowed, and earns its stakers nothing until the rewards recipient hands its role to it");
  await expect(row(staking(page), /^Reward budget left$/)).toHaveCount(0);
  await everyView(page, "edited-not-fed", staking(page));

  // Rounding release 0.2.0 left after its stream ended with nothing staked: the next stake streams it over a week.
  await editedRead(page, {
    pool: (data) => {
      data.writeBigUInt64LE(0n, 107);
      data.writeBigUInt64LE(3n, 115);
      data.writeBigInt64LE(data.readBigInt64LE(131) - 1n, 123);
    },
  });
  await expect(row(staking(page), /^Left to stream$/)).toHaveText("0.000003 zBXv...59TG left over from rounding by release 0.2.0: the next stake streams it over 7 days");
  await everyView(page, "edited-leftover", staking(page));
  await page.unrouteAll({ behavior: "ignoreErrors" });
});
