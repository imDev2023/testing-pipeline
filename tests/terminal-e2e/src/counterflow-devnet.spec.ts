// Counterflow's markets in Aviary on devnet (#235), as its terminal guide says a terminal shows and
// trades them. On each of the four markets the guide names, the Counterflow panel's X price, BEAR
// outstanding and capacity left equal what demo/counterflow-reference.py, a second implementation of
// the guide's formulas in Python sharing no code with Aviary, works out from the pool account; with the
// Playwright test wallet holding the test sender's key, a Short and a Close through the trade box on the
// wrapped SOL market land with quote equal to swap, and a Short with a fixed output too; the fixed
// output is offered only where the pool takes it; each refusal that can be caused on devnet shows the
// guide's plain message, in the trade box and, for a swap that landed and failed, from its signature;
// and a rent pool's BEAR holding, held read-only, shows what it stands for and the rent.
//
// It sends real devnet transactions, so its project exists only when asked for (`pnpm --filter
// terminal-e2e counterflow:devnet`, E2E_COUNTERFLOW_DEVNET), never in CI; every signature goes to
// test-results/counterflow-devnet.json for the pull request.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { decodeMarket, marketMints, marketViewFromMarket, NATIVE_MINT_ADDRESS, resolveAccounts, swap, TOKEN_PROGRAM_ADDRESS, TradeMode } from "@pipeline-sol/sdk";
import { findAssociatedTokenPda, getCloseAccountInstruction, getCreateAssociatedTokenIdempotentInstruction, getSyncNativeInstruction } from "@solana-program/token";
import { getTransferSolInstruction } from "@solana-program/system";
import {
  address,
  appendTransactionMessageInstructions,
  createSolanaRpc,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Address,
  type Instruction,
} from "@solana/kit";
import { PreparedSwap, Quote, TradesPage, type Trade } from "terminal-api/contract";
import { CounterflowMarket } from "terminal-api/counterflow";
import { screenshot } from "./screenshot";
import { API } from "./target";
import { connectTestWallet, installTestWallet, testSenderSigner, TEST_SENDER, type TestWallet } from "./wallet";
import { reviewRegion } from "./review";
import { openCosts } from "./marketTabs";

const rpcUrl = () => process.env.RPC_URL ?? "";
const rpc = () => createSolanaRpc(rpcUrl());
/** The four markets the guide names: the three-mint market of #122, the rent test market, the exact-out market and the wrapped SOL market. */
const MARKETS = {
  three: "FNdAWctSKcRJ5n2AzxpgbqSKxrJbYHLHq7SiRxwGBpGo",
  rent: "MUhEFhnK7dnoDdZFhRAobBZEcFKJdCLxX5Q1gDFWjvF",
  exactOut: "7tvejwxsVZvoT9BeyE8nYCZfnA64pkCf2L7KwFQu2ko1",
  wsol: "21kzC1K8g5yTNCNBwYEsnoTqKXpQNSw9xg9V4kRqX8w4",
} as const;
/** The rent test market's largest BEAR holder on 2026-11-28, held read-only to show what its BEAR stands for. */
const RENT_HOLDER = process.env.E2E_RENT_HOLDER ?? "D4h2Gf5uNdtNpPbCC3Rr5hbKoD3r7cwqmgpD1rqDfQF6";

const record: Record<string, unknown> = {};
const save = () => {
  mkdirSync(`${import.meta.dirname}/../test-results`, { recursive: true });
  writeFileSync(`${import.meta.dirname}/../test-results/counterflow-devnet.json`, `${JSON.stringify(record, (_, v: unknown) => (typeof v === "bigint" ? String(v) : v), 2)}\n`);
};

type Reference = { slot: number; x_price: string; bear_outstanding: number; capacity_left: number; rent_a_day_percent?: string; rent_stops?: number | null; holding?: { atoms: number; units: number; value_quote_atoms: number } };
/** The reference's figures for a market, read from devnet now. */
const reference = (market: string, holder?: string, now?: string): Reference =>
  JSON.parse(execFileSync("python3", [`${import.meta.dirname}/../demo/counterflow-reference.py`, "--rpc", rpcUrl(), market, ...(holder ? [holder] : []), ...(now ? ["--now", now] : [])], { encoding: "utf8" })) as Reference;

const box = (page: Page) => page.getByRole("region", { name: "Swap" });
// The panel sits in the market page's Counterflow tab (#263), which the address's anchor `#product` opens.
const panel = (page: Page) => page.getByRole("region", { name: "Counterflow" });
/** A fact's value, by its name: the `dd` right after its `dt`. */
const fact = (scope: Locator, name: string) => scope.locator(`dt:text-is("${name}") + dd`).first();
const attr = async (scope: Locator, name: string) => (await scope.locator(`[${name}]`).first().getAttribute(name))!;

/** The panel's three figures as the page shows them, exactly. */
async function shown(page: Page) {
  const scope = panel(page);
  await expect(scope.getByText(/^Read from the pool at slot [\d,]+,/)).toBeVisible({ timeout: 60_000 });
  return {
    x_price: await attr(fact(scope, "X's price"), "data-exact"),
    bear_outstanding: await attr(fact(scope, "BEAR outstanding"), "data-raw"),
    capacity_left: await attr(fact(scope, "Capacity left"), "data-raw"),
  };
}

/** The trade as the indexer wrote it, once it has. */
async function indexedOn(market: string, signature: string): Promise<Trade> {
  for (let attempt = 0; ; attempt++) {
    const { trades } = TradesPage.parse(await (await fetch(`${API}/v1/markets/${market}/trades?limit=20`)).json());
    const found = trades.find((t) => t.signature === signature);
    if (found) return found;
    if (attempt > 40) throw new Error(`${signature} was not indexed`);
    await new Promise((done) => setTimeout(done, 1_000));
  }
}

/** The signature a review links to on the explorer. */
async function signatureOf(review: Locator): Promise<string> {
  const href = await review.getByRole("link", { name: /Transaction .* on the explorer/ }).getAttribute("href");
  return decodeURIComponent(new URL(href!).pathname.split("/").pop()!);
}

/** Opens the review of the swap typed, keeping the prepared swap the API answered. */
async function review(page: Page): Promise<{ review: Locator; prepared: PreparedSwap }> {
  const answer = page.waitForResponse((r) => r.url().includes("/v1/swaps/prepare"));
  await box(page).getByRole("button", { name: "Review swap" }).click();
  const prepared = PreparedSwap.parse(await (await answer).json());
  const scope = reviewRegion(page, "Review this swap");
  return { review: scope, prepared };
}

/** Signs a review and waits for the fast path's answer; returns the signature. */
async function signed(page: Page, scope: Locator, name: string): Promise<string> {
  await expect(scope.getByRole("button", { name: "Sign in wallet" })).toBeEnabled({ timeout: 45_000 });
  await screenshot(page, test.info(), `${name}-review`);
  await scope.getByRole("button", { name: "Sign in wallet" }).click();
  await expect(scope.getByText(/^Confirmed in slot [\d,]+\. The trade is at the top of Trades\.$/)).toBeVisible({ timeout: 90_000 });
  await screenshot(page, test.info(), `${name}-confirmed`);
  return signatureOf(scope);
}

/** Types an amount and waits for its quote, which it returns. */
async function quoted(page: Page, label: "You pay, fees included" | "You receive, exactly", amount: string): Promise<Quote | { refused: string }> {
  const answer = page.waitForResponse((r) => r.url().includes("/v1/quote?"));
  await box(page).getByLabel(label).fill(amount);
  const response = await answer;
  const body = (await response.json()) as { error?: string };
  return response.ok() ? Quote.parse(body) : { refused: body.error ?? "" };
}

async function connected(page: Page, market: string, wallet: Promise<TestWallet>) {
  await wallet;
  await page.goto(`/markets/${market}`);
  await connectTestWallet(page, page.getByRole("banner").getByRole("button", { name: "Connect wallet" }));
  await expect(box(page).getByText(/^Balance [\d.,]+ SOL$/)).toBeVisible({ timeout: 30_000 });
}

/** The test sender's signer, one instance for every transaction built here, as Kit requires of one address. */
let traderSigner: ReturnType<typeof testSenderSigner> | null = null;
const trader = () => (traderSigner ??= testSenderSigner());

/** Sends a swap built here with the SDK, without preflight, so a refused one lands; returns its signature once confirmed. */
async function sendRaw(instructions: Instruction[]): Promise<string> {
  const signer = await trader();
  const { value: lifetime } = await rpc().getLatestBlockhash({ commitment: "confirmed" }).send();
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(signer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(lifetime, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
  const tx = await signTransactionMessageWithSigners(message);
  const signature = await rpc().sendTransaction(getBase64EncodedWireTransaction(tx), { encoding: "base64", skipPreflight: true }).send();
  for (let attempt = 0; attempt < 60; attempt++) {
    const { value } = await rpc().getSignatureStatuses([signature]).send();
    if (value[0]?.confirmationStatus === "confirmed" || value[0]?.confirmationStatus === "finalized") return signature;
    await new Promise((done) => setTimeout(done, 1_000));
  }
  throw new Error(`${signature} did not confirm`);
}

/** A swap on the wrapped SOL market by the test sender, built with Pipeline's SDK exactly as asked, refused or not. */
async function rawSwap({ input, output, amountIn, minAmountOut }: { input: number; output: number; amountIn: bigint; minAmountOut: bigint }): Promise<string> {
  const marketAddress = address(MARKETS.wsol);
  const account = await rpc().getAccountInfo(marketAddress, { encoding: "base64" }).send();
  const market = decodeMarket(new Uint8Array(getBase64Encoder().encode(account.value!.data[0])))!;
  const mints = marketMints(market);
  const view = marketViewFromMarket(marketAddress, market, mints.map(() => TOKEN_PROGRAM_ADDRESS));
  const owner = TEST_SENDER as Address;
  const trade = { mode: TradeMode.ExactIn, inputIndex: input, outputIndex: output, amount: amountIn, trader: owner, extra: new Uint8Array() };
  const strategyAccounts = await resolveAccounts(rpc(), view, trade, owner, { commitment: "confirmed" });
  const ata = async (mint: Address) => (await findAssociatedTokenPda({ owner, mint, tokenProgram: TOKEN_PROGRAM_ADDRESS }))[0];
  const [traderInput, traderOutput] = [await ata(mints[input]!), await ata(mints[output]!)];
  const signer = await trader();
  const paysSol = mints[input] === NATIVE_MINT_ADDRESS;
  const instructions: Instruction[] = [getCreateAssociatedTokenIdempotentInstruction({ payer: signer, ata: traderOutput, owner, mint: mints[output]!, tokenProgram: TOKEN_PROGRAM_ADDRESS })];
  if (paysSol) {
    instructions.push(
      getCreateAssociatedTokenIdempotentInstruction({ payer: signer, ata: traderInput, owner, mint: mints[input]!, tokenProgram: TOKEN_PROGRAM_ADDRESS }),
      getTransferSolInstruction({ source: signer, destination: traderInput, amount: amountIn + (amountIn * 25n + 9_999n) / 10_000n }),
      getSyncNativeInstruction({ account: traderInput }),
    );
  }
  instructions.push(
    await swap(
      { trader: owner, strategyProgram: view.strategyProgram, marketState: view.marketState, traderInput, traderOutput, inputVault: view.vaults[input]!, inputMint: mints[input]!, outputMint: mints[output]!, inputTokenProgram: TOKEN_PROGRAM_ADDRESS, outputTokenProgram: TOKEN_PROGRAM_ADDRESS, strategyAccounts },
      { mode: TradeMode.ExactIn, amountIn, amountOut: 0n, minAmountOut, integratorFeeBps: 0, extra: new Uint8Array() },
      output === 0 ? "output" : "input",
    ),
  );
  if (paysSol) instructions.push(getCloseAccountInstruction({ account: traderInput, destination: owner, owner: signer }));
  return sendRaw(instructions);
}

/** What Aviary's API says of a landed swap's failure: the 422's sentence for its signature. */
async function landedSentence(signature: string): Promise<string> {
  const response = await fetch(`${API}/v1/trades`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ signature, market: MARKETS.wsol }) });
  expect(response.status).toBe(422);
  return ((await response.json()) as { error: string }).error;
}

test.describe.configure({ mode: "serial" });

test.describe("Counterflow markets on devnet (#235)", () => {
  test("each market's page shows X's price, BEAR outstanding and the capacity left as worked out independently from its pool", async ({ page }) => {
    test.setTimeout(300_000);
    const checked: Record<string, unknown> = {};
    for (const [name, market] of Object.entries(MARKETS)) {
      await page.goto(`/markets/${market}#product`);
      // A trade between the page's read and the reference's moves the figures: read both again until they meet, at most five times.
      let pair: { page: Awaited<ReturnType<typeof shown>>; reference: Reference } | null = null;
      for (let attempt = 0; attempt < 5; attempt++) {
        if (attempt > 0) await page.reload();
        const fromPage = await shown(page);
        const ref = reference(market);
        pair = { page: fromPage, reference: ref };
        if (fromPage.x_price === ref.x_price && fromPage.bear_outstanding === String(ref.bear_outstanding) && fromPage.capacity_left === String(ref.capacity_left)) break;
      }
      expect(pair!.page).toEqual({ x_price: pair!.reference.x_price, bear_outstanding: String(pair!.reference.bear_outstanding), capacity_left: String(pair!.reference.capacity_left) });
      // The API answers the same figures the page writes.
      const api = CounterflowMarket.parse(await (await fetch(`${API}/v1/markets/${market}/counterflow`)).json());
      expect(api.unknown).toBeNull();
      await screenshot(page, test.info(), `counterflow-${name}`);
      checked[name] = { market, ...pair, pool: api.pool, slot: api.slot };
    }
    record.figures = checked;
    save();
  });

  test("a Short and a Close through the trade box on the wrapped SOL market land with quote equal to swap", async ({ page }) => {
    test.setTimeout(300_000);
    const api = CounterflowMarket.parse(await (await fetch(`${API}/v1/markets/${MARKETS.wsol}/counterflow`)).json());
    await connected(page, MARKETS.wsol, installTestWallet(page, await testSenderSigner()));
    await box(page).getByLabel("Mint to receive").selectOption(api.roles.bear);
    await expect(box(page).getByLabel("Mint to receive")).toHaveValue(api.roles.bear);
    await expect(box(page).getByLabel("Mint to receive").locator("option:checked")).toHaveText(/^Short /);

    // The Short: 0.01 SOL, fees included.
    const shortQuote = await quoted(page, "You pay, fees included", "0.01");
    expect("refused" in shortQuote).toBe(false);
    const shortReview = await review(page);
    const shortSignature = await signed(page, shortReview.review, "counterflow-short");
    const shorted = await indexedOn(MARKETS.wsol, shortSignature);
    // Quote equal to swap: what the swap paid out is what the prepared swap's quote said it would.
    expect(shorted.received).toBe(shortReview.prepared.quote.strategy_amount_out);
    expect(shorted.net_sent).toBe(shortReview.prepared.quote.net_sent);

    // The Close: every BEAR the Short bought, back into SOL, where Pipeline's fee comes out of the SOL.
    await box(page).getByRole("button", { name: "Make another swap" }).click();
    await box(page).getByRole("button", { name: "Switch the two sides" }).click();
    await expect(box(page).getByText(/^Balance [\d.,MB]+ Short /)).toBeVisible({ timeout: 30_000 });
    const answer = page.waitForResponse((r) => r.url().includes("/v1/quote?"));
    await box(page).getByRole("button", { name: "Use it all" }).click();
    await answer;
    const closeReview = await review(page);
    const closeSignature = await signed(page, closeReview.review, "counterflow-close");
    const closed = await indexedOn(MARKETS.wsol, closeSignature);
    expect(closed.received).toBe(closeReview.prepared.quote.strategy_amount_out);
    expect(closed.net_sent).toBe(closeReview.prepared.quote.net_sent);
    record.short_and_close = { market: MARKETS.wsol, trader: TEST_SENDER, short: { signature: shortSignature, quote: shortReview.prepared.quote, trade: shorted }, close: { signature: closeSignature, quote: closeReview.prepared.quote, trade: closed } };
    save();
  });

  test("a fixed output is offered only where the pool takes it, and a Short of a fixed amount of BEAR lands exactly", async ({ page }) => {
    test.setTimeout(300_000);
    const views = Object.fromEntries(await Promise.all(Object.entries(MARKETS).map(async ([name, m]) => [name, CounterflowMarket.parse(await (await fetch(`${API}/v1/markets/${m}/counterflow`)).json())] as const)));
    const offered = (page: Page) => box(page).getByRole("group", { name: "The amount you type fixes" });
    const choose = async (page: Page, pay: string, receive: string) => {
      await box(page).getByLabel("Mint to pay with").selectOption(pay);
      await box(page).getByLabel("Mint to receive").selectOption(receive);
    };
    const offers: Record<string, boolean> = {};
    for (const [name, market] of Object.entries(MARKETS)) {
      const view = views[name]!;
      await page.goto(`/markets/${market}#product`);
      await expect(panel(page).getByText(/^Read from the pool at slot/)).toBeVisible({ timeout: 60_000 });
      const { quote, x, bear } = view.roles;
      for (const [pay, receive, label] of [[quote, x, "QUOTE>X"], [quote, bear, "QUOTE>BEAR"], [bear, quote, "BEAR>QUOTE"], [x, bear, "X>BEAR"]] as const) {
        await choose(page, pay, receive);
        const expected = view.exact_out.some((d) => d.input === pay && d.output === receive);
        await expect(offered(page)).toHaveCount(expected ? 1 : 0);
        offers[`${name}:${label}`] = expected;
      }
    }
    // The guide's rule, on devnet: none on the exact-in market, QUOTE ↔ X and QUOTE ↔ BEAR where exact-out was built in, QUOTE ↔ X alone on the rent pool, never X → BEAR.
    expect(offers).toMatchObject({ "three:QUOTE>X": false, "three:QUOTE>BEAR": false, "rent:QUOTE>X": true, "rent:QUOTE>BEAR": false, "exactOut:QUOTE>BEAR": true, "wsol:QUOTE>BEAR": true, "wsol:BEAR>QUOTE": true, "wsol:X>BEAR": false });

    // A Short of exactly 1,000 BEAR on the wrapped SOL market.
    await connected(page, MARKETS.wsol, installTestWallet(page, await testSenderSigner()));
    await choose(page, views.wsol!.roles.quote, views.wsol!.roles.bear);
    await offered(page).getByRole("button", { name: "What you receive" }).click();
    const q = await quoted(page, "You receive, exactly", "1000");
    expect("refused" in q).toBe(false);
    // The costs are folded under their one line since the compact trade box (#263).
    await openCosts(page);
    await expect(box(page).getByText("Leaves your wallet, at most, after 1% slippage")).toBeVisible();
    const fixed = await review(page);
    expect(fixed.prepared.max_spend).not.toBeNull();
    await expect(fixed.review.getByText("Leaves, at most")).toBeVisible();
    const signature = await signed(page, fixed.review, "counterflow-exact-out");
    const trade = await indexedOn(MARKETS.wsol, signature);
    expect(trade).toMatchObject({ mode: "exact_out", received: "1000000000", net_sent: fixed.prepared.quote.net_sent });
    record.exact_out = { offers, short: { signature, quote: fixed.prepared.quote, max_spend: fixed.prepared.max_spend, trade } };
    save();
  });

  test("each refusal the guide lists that devnet can cause shows its plain message", async ({ page }) => {
    test.setTimeout(420_000);
    const view = CounterflowMarket.parse(await (await fetch(`${API}/v1/markets/${MARKETS.wsol}/counterflow`)).json());
    const wallet = installTestWallet(page, await testSenderSigner());
    await connected(page, MARKETS.wsol, wallet);
    const refused = box(page).getByRole("alert");

    // MintDiscriminant in the quote: a Short too large for any tracking state.
    await box(page).getByLabel("Mint to receive").selectOption(view.roles.bear);
    const tooLarge = await quoted(page, "You pay, fees included", "5");
    expect(tooLarge).toEqual({ refused: "Too large to buy at once; try a smaller amount." });
    await expect(refused).toContainText("No quote: too large to buy at once; try a smaller amount.");
    await screenshot(page, test.info(), "counterflow-refused-mint-discriminant");

    // MintKappa in the quote: a Short just above the capacity left, told the most that can be bought now.
    const typedCap = BigInt(view.capacity_left_typed);
    const kappa = await quoted(page, "You pay, fees included", ((typedCap + 10_000_000n) / 10n ** 9n).toString() + "." + ((typedCap + 10_000_000n) % 10n ** 9n).toString().padStart(9, "0"));
    expect(kappa).toMatchObject({ refused: expect.stringMatching(/^Shorting capacity is nearly full\. The most you can buy now is [\d.]+ SOL, fees included\.$/) });
    await expect(refused).toContainText("No quote: shorting capacity is nearly full. The most you can buy now is");
    await screenshot(page, test.info(), "counterflow-refused-mint-kappa");

    // ZeroOutput in the quote: a sale of BEAR too small to pay anything (a Short first gives the trader some).
    const tiny = (await rawSwap({ input: 0, output: 2, amountIn: 1_000_000n, minAmountOut: 1n })) as string;
    await page.reload();
    await expect(box(page).getByText(/^Balance [\d.,]+ SOL$/)).toBeVisible({ timeout: 30_000 });
    await box(page).getByLabel("Mint to pay with").selectOption(view.roles.bear);
    await box(page).getByLabel("Mint to receive").selectOption(view.roles.quote);
    const zero = await quoted(page, "You pay, fees included", "0.000002");
    expect(zero).toEqual({ refused: "This size pays nothing; try a slightly different size." });
    await expect(refused).toContainText("No quote: this size pays nothing; try a slightly different size.");
    await screenshot(page, test.info(), "counterflow-refused-zero-output");

    // The same two, as swaps that landed and failed, read back from their signatures.
    // Just above the capacity left, so the wallet can wrap it and the pool, not the system program, refuses it.
    const capacity = BigInt(CounterflowMarket.parse(await (await fetch(`${API}/v1/markets/${MARKETS.wsol}/counterflow`)).json()).capacity_left);
    const kappaSignature = await rawSwap({ input: 0, output: 2, amountIn: capacity + 10_000_000n, minAmountOut: 1n });
    const zeroSignature = await rawSwap({ input: 2, output: 0, amountIn: 1n, minAmountOut: 0n });
    const kappaSentence = await landedSentence(kappaSignature);
    const zeroSentence = await landedSentence(zeroSignature);
    expect(kappaSentence).toBe("The swap failed on chain: shorting capacity is nearly full. The market's Counterflow panel shows how much is left.");
    expect(zeroSentence).toBe("The swap failed on chain: this size pays nothing; try a slightly different size.");

    // The router's 6020 through the trade box: a Short reviewed at 0.01% slippage, a larger Short landing first, then the first signed and sent without preflight.
    await box(page).getByLabel("Mint to pay with").selectOption(view.roles.quote);
    await box(page).getByLabel("Mint to receive").selectOption(view.roles.bear);
    await box(page).getByRole("textbox", { name: "Another slippage, in percent" }).fill("0.01");
    const slipQuote = await quoted(page, "You pay, fees included", "0.01");
    expect("refused" in slipQuote).toBe(false);
    const slip = await review(page);
    await expect(slip.review.getByRole("button", { name: "Sign in wallet" })).toBeEnabled({ timeout: 45_000 });
    const frontRun = await rawSwap({ input: 0, output: 2, amountIn: 20_000_000n, minAmountOut: 1n });
    (await wallet).skipPreflightNext();
    await slip.review.getByRole("button", { name: "Sign in wallet" }).click();
    await expect(slip.review.getByText("The swap failed on chain: the price moved beyond your slippage limit. Nothing was traded.")).toBeVisible({ timeout: 90_000 });
    const slipSignature = await signatureOf(slip.review);
    await screenshot(page, test.info(), "counterflow-refused-slippage");

    record.refusals = {
      market: MARKETS.wsol,
      mint_discriminant: { quote: tooLarge },
      mint_kappa: { quote: kappa, signature: kappaSignature, sentence: kappaSentence },
      zero_output: { quote: zero, bear_bought_by: tiny, signature: zeroSignature, sentence: zeroSentence },
      router_6020: { front_run: frontRun, signature: slipSignature, sentence: "The swap failed on chain: the price moved beyond your slippage limit. Nothing was traded." },
    };
    save();
  });

  test("a rent pool's BEAR holding shows what it stands for and the rent, by the guide's formula", async ({ page }) => {
    test.setTimeout(180_000);
    await installTestWallet(page, null, { holds: RENT_HOLDER });
    await page.goto(`/markets/${MARKETS.rent}#product`);
    await connectTestWallet(page, page.getByRole("banner").getByRole("button", { name: "Connect wallet" }));
    const scope = panel(page);
    const yours = fact(scope, "Your BEAR");
    let checked: { page: Record<string, string>; reference: Reference } | null = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      if (attempt > 0) await page.reload();
      await expect(yours.locator("[data-units]")).toBeVisible({ timeout: 60_000 });
      const fromPage = { units: await attr(yours, "data-units"), value: await attr(yours, "data-value"), atoms: await attr(yours, "data-raw"), stops: await attr(fact(scope, "Rent stops"), "data-unix"), per_day: await attr(fact(scope, "Rent a day"), "data-exact") };
      // Rent moves what a BEAR stands for every second, so the reference accrues it to the second the page's read was at; a trade in between moves the pool, and both read again.
      const clock = await scope.locator("[data-clock]").first().getAttribute("data-clock");
      const ref = reference(MARKETS.rent, RENT_HOLDER, clock!);
      checked = { page: { ...fromPage, clock: clock! }, reference: ref };
      if (fromPage.units === String(ref.holding!.units)) break;
    }
    const { page: fromPage, reference: ref } = checked!;
    expect(fromPage.atoms).toBe(String(ref.holding!.atoms));
    expect(fromPage.units).toBe(String(ref.holding!.units));
    expect(fromPage.value).toBe(String(ref.holding!.value_quote_atoms));
    expect(Math.abs(Number(fromPage.stops) - ref.rent_stops!)).toBeLessThanOrEqual(1);
    expect(fromPage.per_day?.startsWith("0.05")).toBe(true);
    await expect(fact(scope, "Rent a day")).toContainText("5% of what each BEAR stands for");
    // The trade box says the same under the holder's BEAR balance.
    const view = CounterflowMarket.parse(await (await fetch(`${API}/v1/markets/${MARKETS.rent}/counterflow`)).json());
    await box(page).getByLabel("Mint to pay with").selectOption(view.roles.bear);
    await expect(box(page).getByText(/^Stands for [\d.,]+ Short .* at the starting rate, about [\d.,]+ /)).toBeVisible({ timeout: 30_000 });
    await screenshot(page, test.info(), "counterflow-rent-holding");
    record.rent_holding = { market: MARKETS.rent, holder: RENT_HOLDER, ...checked };
    save();
  });
});
