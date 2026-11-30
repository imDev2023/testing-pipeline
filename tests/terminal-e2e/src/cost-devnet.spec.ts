// The trade box, Trades and the wallet page agree on what a trade cost (#243): with the Playwright
// test wallet holding the test sender's devnet key, a buy of 0.01 SOL typed goes through the trade box
// on the buy wall AMM's demo market, and the same 0.01 SOL is what leaves the wallet in the trade box,
// in the review once it has confirmed, in Trades and on the wallet page, and on chain (with the network
// fee and any rent beside it). The market head's price and the buy wall panel's price each say which
// price they are, the review's heading says what happened, and the network fee wears SOL's mark. Each
// state is saved at 1440, 1280, 390 and 360 px in both themes into screenshots/<project>/.
//
// It sends a real devnet transaction, so it runs only when asked for, never in CI: on the local run
// (`pnpm --filter terminal-e2e cost:devnet`, E2E_COST_DEVNET) and on the hosted deployment after a
// deploy (`pnpm --filter terminal-e2e cost:deployed`). Its signature goes to test-results/cost-<project>.json.
import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { findAssociatedTokenPda, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { address, createSolanaRpc } from "@solana/kit";
import { walletAmounts } from "terminal-api/amounts";
import { Market, TradesPage, type Trade } from "terminal-api/contract";
import { formatTokenAmount } from "../../../apps/terminal-web/src/format";
import { DEPLOYED_API } from "./deployedTarget";
import { reviewRegion } from "./review";
import { API } from "./target";
import { connectTestWallet, installTestWallet, testSenderSigner, TEST_SENDER, walletButtonName } from "./wallet";
import { openCosts, openTab } from "./marketTabs";

/** The buy wall AMM's devnet demo market (deployments/devnet-demo-buy-wall-amm.json), which shows a price of its own beside the head's. */
const BUY_WALL_MARKET = "7BctWoaSumdxkMBCXxMum59NV5CZJBvC33SCrcGa5CAK";
const WSOL = "So11111111111111111111111111111111111111112";
const TYPED = "0.01";
const TYPED_LAMPORTS = 10_000_000n;

const VIEWS = [
  { width: 1440, height: 900 },
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
  { width: 360, height: 780 },
];
const THEMES = ["light", "dark"] as const;

const rpc = () => createSolanaRpc(process.env.RPC_URL ?? "");
const box = (page: Page) => page.getByRole("region", { name: "Swap", exact: true });
/** A row of a definition list by its name: its value. */
const row = (scope: Locator, name: string | RegExp) => scope.locator("dl > div").filter({ has: scope.page().locator("dt", { hasText: name }) }).locator("dd");
const short = (signature: string) => `${signature.slice(0, 4)}...${signature.slice(-4)}`;

/** The page as it stands, at every width and in both themes, then back at 1440 px in the light theme. */
async function everyView(page: Page, name: string, target?: Locator) {
  const dir = `${import.meta.dirname}/../screenshots/${test.info().project.name}`;
  for (const viewport of VIEWS) {
    for (const colorScheme of THEMES) {
      await page.setViewportSize(viewport);
      await page.emulateMedia({ colorScheme });
      if (target) await target.scrollIntoViewIfNeeded();
      const path = `${dir}/${name}-${viewport.width}-${colorScheme}.png`;
      await (target ? target.screenshot({ path, animations: "disabled" }) : page.screenshot({ path, fullPage: true, animations: "disabled" }));
      // Nothing may stick out of the window at any width.
      expect.soft(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${name} at ${viewport.width} px ${colorScheme} overflows`).toBeLessThanOrEqual(0);
    }
  }
  await page.setViewportSize(VIEWS[0]!);
  await page.emulateMedia({ colorScheme: "light" });
}

/**
 * The trader's SOL before and after a transaction, and its fee, as the chain recorded them: its own
 * lamports with those of its wrapped-SOL account, which a swap paid in SOL fills and closes back into
 * the wallet, so SOL the trader held wrapped, and that account's rent, are counted on both sides.
 */
async function onChain(signature: string) {
  const [wrapped] = await findAssociatedTokenPda({ owner: address(TEST_SENDER), mint: address(WSOL), tokenProgram: TOKEN_PROGRAM_ADDRESS });
  for (let attempt = 0; ; attempt++) {
    const tx = await rpc().getTransaction(signature as never, { commitment: "confirmed", maxSupportedTransactionVersion: 0, encoding: "json" }).send();
    if (tx?.meta) {
      const loaded = tx.meta.loadedAddresses;
      const keys = [...tx.transaction.message.accountKeys, ...(loaded?.writable ?? []), ...(loaded?.readonly ?? [])].map(String);
      const held = (balances: readonly (number | bigint)[]) => [TEST_SENDER, wrapped].reduce((sum, account) => (keys.includes(account) ? sum + BigInt(balances[keys.indexOf(account)]!) : sum), 0n);
      return { before: held(tx.meta.preBalances), after: held(tx.meta.postBalances), fee: BigInt(tx.meta.fee) };
    }
    if (attempt > 30) throw new Error(`${signature} was not served`);
    await new Promise((done) => setTimeout(done, 1_000));
  }
}

/** The trade as the API serves it, once the indexer has written it with its place in its block. */
async function indexed(api: string, signature: string): Promise<Trade> {
  for (let attempt = 0; ; attempt++) {
    const { trades } = TradesPage.parse(await (await fetch(`${api}/v1/markets/${BUY_WALL_MARKET}/trades?limit=10`)).json());
    const found = trades.find((t) => t.signature === signature && t.block_index !== null);
    if (found) return found;
    if (attempt > 60) throw new Error(`${signature} was not indexed`);
    await new Promise((done) => setTimeout(done, 1_000));
  }
}

test("a buy of 0.01 SOL shows 0.01 SOL leaving the wallet in the trade box, the confirmed review, Trades and the wallet page", async ({ page }) => {
  test.setTimeout(420_000);
  const api = test.info().project.name === "cost-deployed" ? DEPLOYED_API : API;
  const lamports = BigInt((await rpc().getBalance(address(TEST_SENDER), { commitment: "confirmed" }).send()).value);
  expect(lamports, "the test sender needs devnet SOL: top it up with devnet-airdrop").toBeGreaterThan(50_000_000n);
  await installTestWallet(page, await testSenderSigner());
  await page.goto(`/markets/${BUY_WALL_MARKET}`);

  // Which price: the head's is the last trade's, the buy wall panel's the curve's now.
  const head = page.getByRole("main").locator("header").first();
  await expect(head.getByText(/ for one /).first()).toBeVisible();
  await expect.soft(head.getByText(/, last trade's price before fees$/)).toBeVisible();
  const chart = page.getByRole("region", { name: /^Price in / });
  await expect.soft(chart.getByText(/A trade's price is what went into the market for what came out, before Pipeline's fee and any integrator's fee, such as Aviary's; a quote in the trade box is the strategy's own answer for the amount typed\./)).toBeVisible();
  await openTab(page, "Buy wall AMM");
  const panel = page.getByRole("region", { name: "Buy wall AMM", exact: true });
  const wall = panel.getByRole("region", { name: "Price and the buy wall" });
  await expect(wall).toBeVisible();
  await expect.soft(row(wall, /^Price now$/)).toContainText("per token at this slot, where the next trade starts; a quote moves along the curve from here for its size");
  await everyView(page, "prices-head", head);
  await everyView(page, "prices-panel", wall);

  // The trade box: 0.01 SOL typed is what leaves the wallet.
  await connectTestWallet(page, page.getByRole("banner").getByRole("button", { name: "Connect wallet" }));
  await expect(box(page).getByText(/^Balance [\d.,]+ SOL$/)).toBeVisible();
  await box(page).getByLabel("You pay, fees included").fill(TYPED);
  const costs = page.getByRole("region", { name: "What this swap costs" });
  await openCosts(page);
  await expect(row(costs, /^Leaves your wallet$/)).toHaveText("0.01 SOL");
  await everyView(page, "trade-box", box(page));

  // The review: the network fee in SOL, with SOL's mark.
  await expect(box(page).getByRole("button", { name: "Review swap" })).toBeEnabled();
  await box(page).getByRole("button", { name: "Review swap" }).click();
  const review = reviewRegion(page, "Review this swap");
  await expect(review.getByRole("button", { name: "Sign in wallet" })).toBeEnabled({ timeout: 30_000 });
  await expect(page.getByRole("heading", { name: "Review this swap" })).toBeVisible();
  await expect(row(review, /^Leaves$/)).toHaveText("0.01 SOL");
  await expect(row(review, /^Network fee$/)).toHaveText(/^0\.0000\d+ SOL$/);
  await expect.soft(row(review, /^Network fee$/).locator("svg")).toHaveCount(1);
  await everyView(page, "review", review);

  // Signed: the heading says what happened, and the trade's two ends are the trade box's.
  await review.getByRole("button", { name: "Sign in wallet" }).click();
  await expect(review.getByText(/^Confirmed in slot [\d,]+\. The trade is at the top of Trades\.$/)).toBeVisible({ timeout: 90_000 });
  const href = await review.getByRole("link", { name: /Transaction .* on the explorer/ }).getAttribute("href");
  const signature = decodeURIComponent(new URL(href!).pathname.split("/").pop()!);
  await expect.soft(page.getByRole("heading", { name: "Swap confirmed" })).toBeVisible();
  await expect.soft(page.getByRole("heading", { name: "Review this swap" })).toHaveCount(0);
  const trade = await indexed(api, signature);
  const { paid, kept } = walletAmounts(trade);
  expect(paid, "the trade's own amounts: what went into the market and both fees add up to what was typed").toBe(TYPED_LAMPORTS);
  const market = Market.parse(await (await fetch(`${api}/v1/markets/${BUY_WALL_MARKET}`)).json());
  const tokens = formatTokenAmount(kept, market.mints.find((m) => m.mint === trade.output_mint)!.decimals!);
  await expect.soft(row(review, /^Left your wallet$/)).toHaveText("0.01 SOL");
  await expect.soft(row(review, /^Arrived$/)).toContainText(tokens);
  await everyView(page, "confirmed", review);

  // Trades: the same 0.01 SOL, paid with the fees, in the tab the market page opens on (#263).
  await openTab(page, "Trades");
  const trades = page.getByRole("region", { name: "Trades" });
  const tradeRow = trades.getByRole("row").filter({ has: page.locator(`a[title="${signature}"]`) });
  await expect(tradeRow).toHaveCount(1, { timeout: 30_000 });
  await expect.soft(trades.getByRole("columnheader", { name: "Paid, fees included" })).toBeVisible();
  await expect.soft(tradeRow.getByRole("cell").nth(2)).toHaveText(/^(Paid, fees included)?0\.01 SOL$/);
  await expect.soft(trades.getByText(/^Paid is everything that left the trader's wallet, with Pipeline's fee and any integrator's fee, such as Aviary's, as the trade box counts it; Received is what arrived and stayed\./)).toBeVisible();
  await everyView(page, "trades", trades);

  // The wallet page: the same 0.01 SOL again.
  await page.goto("/wallet");
  await expect(page.getByRole("banner").getByRole("button", { name: walletButtonName(TEST_SENDER) })).toBeVisible();
  const swaps = page.getByRole("region", { name: "Your swaps through Pipeline" });
  const swapRow = swaps.getByRole("row").filter({ has: page.getByRole("link", { name: short(signature) }) });
  await expect(swapRow).toHaveCount(1, { timeout: 30_000 });
  await expect.soft(swaps.getByRole("columnheader", { name: "Paid, fees included" })).toBeVisible();
  await expect.soft(swapRow.getByRole("cell").nth(2)).toHaveText(/^(Paid, fees included)?0\.01 SOL$/);
  await everyView(page, "wallet", swaps);

  // On chain: 0.01 SOL for the swap, and beside it the network fee and any rent for a new token account (the wrapped-SOL account's comes back in the same transaction).
  const chain = await onChain(signature);
  const rent = chain.before - chain.after - TYPED_LAMPORTS - chain.fee;
  expect(rent >= 0n && rent < 3_000_000n, `rent ${rent}`).toBe(true);

  mkdirSync(`${import.meta.dirname}/../test-results`, { recursive: true });
  writeFileSync(
    `${import.meta.dirname}/../test-results/cost-${test.info().project.name}.json`,
    `${JSON.stringify({ market: BUY_WALL_MARKET, trader: TEST_SENDER, signature, trade, paid: String(paid), kept: String(kept), chain: { before: String(chain.before), after: String(chain.after), fee: String(chain.fee), rent: String(rent) } }, null, 2)}\n`,
  );
  console.log(JSON.stringify({ signature, paid: String(paid), kept: String(kept) }));
});
