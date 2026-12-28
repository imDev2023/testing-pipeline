// The trade box (docs/spec/pipescope-screens.md, Trade box, The amount typed, Review and sign; #121),
// with the Playwright test wallet (PIPESCOPE-94): quotes for the amount typed, the cost breakdown
// with every rate from the API, connecting from the header, "Use it all", the review's simulation,
// a declined signature, a wallet holding too little, a market refusing trades, and the Fees page.
// Nothing here sends a transaction, so it runs on the recorded fixtures in CI as on devnet; the swaps
// themselves are src/trade-devnet.spec.ts.
import { expect, type Page } from "@playwright/test";
import { test } from "./reader";
import { walletAmounts } from "terminal-api/amounts";
import { Balances, PreparedSwap, Quote, TradesPage } from "terminal-api/contract";
import { formatAmount, formatTokenAmount } from "../../../apps/terminal-web/src/format";
import { reviewRegion, SIMULATION_PASSED } from "./review";
import { CP_MARKET, CP_TOKEN, readAsUnstranded, REFUSING_MARKET, THREE_MINT_MARKET, THREE_MINT_PAIRS, THREE_MINTS, WSOL } from "./markets";
import { API } from "./target";
import { connectTestWallet, installTestWallet, TEST_TRADER, type TestWallet } from "./wallet";
import { openCosts } from "./marketTabs";


const box = (page: Page) => page.getByRole("region", { name: "Swap" });
const costs = (page: Page) => page.getByRole("region", { name: "What this swap costs" });
/** A row of a definition list by the start of its name: its value. */
const row = (scope: ReturnType<typeof box>, name: string | RegExp) => {
  const start = typeof name === "string" ? new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`) : name;
  return scope.locator("dl > div").filter({ has: scope.page().locator("dt", { hasText: start }) }).locator("dd");
};

async function openMarket(page: Page, market: string, wallet: "connect" | "none" = "none"): Promise<TestWallet> {
  const testWallet = await installTestWallet(page, null);
  await page.goto(`/markets/${market}`);
  await expect(box(page).getByLabel("You pay, fees included")).toBeVisible();
  // The costs fold under their one line until wanted (#263); these tests read every row.
  await openCosts(page);
  if (wallet === "connect") {
    await connectTestWallet(page, page.getByRole("banner").getByRole("button", { name: "Connect wallet" }));
    await expect(page.getByRole("banner").getByRole("button", { name: /E69P\.\.\.JnAW/ })).toBeVisible();
  }
  return testWallet;
}

/** The API's own quote for a buy of `lamports` on the example market, as the box writes its amounts: the pool moves as devnet trades, so the box is checked against it. */
async function apiQuote(lamports: bigint) {
  const quote = Quote.parse(await (await fetch(`${API}/v1/quote?market=${CP_MARKET}&input_mint=${WSOL}&output_mint=${CP_TOKEN}&amount=${lamports}`)).json());
  const tokens = (raw: bigint) => `${formatTokenAmount(raw, 6)} 6DsW...eMyp`;
  return { expected: tokens(BigInt(quote.expected_out)), minimum: (bps: number) => tokens((BigInt(quote.expected_out) * BigInt(10_000 - bps)) / 10_000n) };
}

async function typeAmount(page: Page, amount: string) {
  await box(page).getByLabel("You pay, fees included").fill(amount);
}

test.describe("the trade box", () => {
  test("opens paying the quote mint and receiving the base mint, and its button asks for a wallet first", async ({ page }) => {
    await openMarket(page, CP_MARKET);
    await expect(box(page).getByLabel("Mint to pay with")).toHaveValue(WSOL);
    await expect(box(page).getByLabel("Mint to receive")).toHaveValue(CP_TOKEN);
    await expect(box(page).getByRole("button", { name: "Connect wallet" })).toBeEnabled();
    await expect(costs(page)).toBeVisible();
    await expect(box(page).getByText("Your swap trades with this market alone and is simulated before you sign; you pay exactly what you type. Devnet tokens have no value.")).toBeVisible();
  });

  test("quotes 0.1 SOL typed as everything that leaves the wallet, split as the screens show, at the API's rates", async ({ page }) => {
    await openMarket(page, CP_MARKET);
    await typeAmount(page, "0.1");
    const breakdown = costs(page);
    await expect(row(breakdown, "Goes into the market")).toHaveText("0.09926 SOL");
    await expect(row(breakdown, "Pipeline fee, 0.25%")).toHaveText("0.0002481 SOL");
    await expect(breakdown.getByText("of what goes into the market")).toBeVisible();
    await expect(row(breakdown, "Aviary fee, 0.5%")).toHaveText("0.0004963 SOL");
    // The example pool's own fee, which Aviary cannot read, named as the head's Fees name it (#398).
    await expect(row(breakdown, "Each pool's own fee, set at its creation")).toHaveText("included in the quote");
    await expect(row(breakdown, "Leaves your wallet")).toHaveText("0.1 SOL");
    const quoted = await apiQuote(100_000_000n);
    await expect(row(breakdown, "Expected output")).toHaveText(quoted.expected);
    await expect(row(breakdown, "Minimum received, after 1% slippage")).toHaveText(quoted.minimum(100));
    // The minimum follows the slippage chosen.
    await box(page).getByRole("button", { name: "3%" }).click();
    await expect(row(breakdown, "Minimum received, after 3% slippage")).toHaveText(quoted.minimum(300));
    await box(page).getByPlaceholder("Other").fill("60");
    await expect(box(page).getByText("Slippage is at most 50%.")).toBeVisible();
  });

  test("on a sell into SOL, charges no Aviary fee and takes Pipeline's from what arrives", async ({ page }) => {
    await openMarket(page, CP_MARKET);
    await box(page).getByRole("button", { name: "Switch the two sides" }).click();
    await expect(box(page).getByLabel("Mint to pay with")).toHaveValue(CP_TOKEN);
    await typeAmount(page, "5");
    const breakdown = costs(page);
    await expect(breakdown.getByText("Aviary fee, none on this swap: only charged when you pay in SOL or USDC")).toBeVisible();
    await expect(breakdown.getByText("of what arrives")).toBeVisible();
    await expect(row(breakdown, "Leaves your wallet")).toContainText("5 6DsW...eMyp");
    await expect(row(breakdown, "Goes into the market")).toContainText("5 6DsW...eMyp");
    await expect(row(breakdown, /^Pipeline fee/)).toHaveText(/SOL$/);
  });

  test("folds its costs under one line of fees, the rate this swap pays in all, the parts the head adds up, and says the minimum beside what arrives (#263, #398)", async ({ page }) => {
    await installTestWallet(page, null);
    await page.goto(`/markets/${CP_MARKET}`);
    const fold = costs(page).locator("details");
    await expect(fold).not.toHaveAttribute("open");
    // Pipeline's 0.25% and Aviary's 0.5%, paid in SOL, and the example pool's own fee, which Aviary cannot read, in words.
    await expect(fold.locator("summary")).toHaveText(/^What this swap costs\s*0\.75% in fees \+ pool fee$/);
    await expect(box(page).getByText("Balance shows once connected")).toBeVisible();
    await typeAmount(page, "0.1");
    // A quote changes no rate: its amounts are the breakdown's.
    await expect(fold.locator("summary")).toHaveText(/^What this swap costs\s*0\.75% in fees \+ pool fee$/);
    const quoted = await apiQuote(100_000_000n);
    await expect(box(page).getByText(`Minimum ${quoted.minimum(100)}`)).toBeVisible();
    await fold.locator("summary").click();
    await expect(row(costs(page), "Leaves your wallet")).toHaveText("0.1 SOL");
  });

  test("buys and sells the market's base mint from its two tabs, each pressed for the direction shown (#263)", async ({ page }) => {
    await openMarket(page, CP_MARKET);
    const buy = box(page).getByRole("group", { name: "Buy or sell" }).getByRole("button", { name: "Buy" });
    const sell = box(page).getByRole("group", { name: "Buy or sell" }).getByRole("button", { name: "Sell" });
    await expect(buy).toHaveAttribute("aria-pressed", "true");
    await expect(sell).toHaveAttribute("aria-pressed", "false");
    await typeAmount(page, "0.1");
    await sell.click();
    await expect(box(page).getByLabel("Mint to pay with")).toHaveValue(CP_TOKEN);
    await expect(box(page).getByLabel("Mint to receive")).toHaveValue(WSOL);
    // A new direction starts from nothing typed, as switching the sides does.
    await expect(box(page).getByLabel("You pay, fees included")).toHaveValue("");
    await expect(sell).toHaveAttribute("aria-pressed", "true");
    await box(page).getByRole("button", { name: "Switch the two sides" }).click();
    await expect(buy).toHaveAttribute("aria-pressed", "true");
  });

  test("connects through the header's wallet button, shows the balance and uses it all but the SOL kept back", async ({ page, request }) => {
    await openMarket(page, CP_MARKET, "connect");
    const { balances } = Balances.parse(await (await request.get(`${API}/v1/traders/${TEST_TRADER}/balances?mints=${WSOL},${CP_TOKEN}`)).json());
    const lamports = BigInt(balances.find((b) => b.mint === WSOL)!.amount);
    await expect(box(page).getByText(/^Balance [\d.,]+ SOL$/)).toBeVisible();
    await box(page).getByRole("button", { name: "Use it all" }).click();
    const keep = 10_000_000n;
    const expected = lamports - keep;
    await expect(box(page).getByLabel("You pay, fees included")).toHaveValue(`${expected / 1_000_000_000n}.${String(expected % 1_000_000_000n).padStart(9, "0").replace(/0+$/, "")}`.replace(/\.$/, ""));
    await typeAmount(page, "0.1");
    await expect(box(page).getByRole("button", { name: "Review swap" })).toBeEnabled();
  });

  test("reviews the swap by simulating it exactly as it would be signed, and a declined signature returns to the review with nothing changed", async ({ page }) => {
    const wallet = await openMarket(page, CP_MARKET, "connect");
    await typeAmount(page, "0.1");
    const preparing = page.waitForResponse((r) => r.url().endsWith("/v1/swaps/prepare"));
    await box(page).getByRole("button", { name: "Review swap" }).click();
    const prepared = PreparedSwap.parse(await (await preparing).json());
    const review = page.getByRole("region", { name: "Review this swap" });
    await expect(review.getByText(SIMULATION_PASSED)).toBeVisible();
    await expect(row(review, "Leaves")).toHaveText("0.1 SOL");
    await expect(row(review, "Arrives, expected")).toHaveText((await apiQuote(100_000_000n)).expected);
    await expect(row(review, "Network fee")).toHaveText("0.000005 SOL");
    // In SOL with SOL's mark, as the row above it (#243).
    await expect(row(review, "Network fee").locator("svg")).toHaveCount(1);
    // Rent shows only when the swap creates a token account the wallet keeps: its first buy of the token.
    if (prepared.simulation.new_accounts.length) await expect(row(review, "Rent for a new token account")).toHaveText(/^0\.00\d+ SOL$/);
    else await expect(review.getByText(/^Rent for/)).toHaveCount(0);
    await expect(review.getByText("Signed in your own wallet. Aviary never holds your keys.")).toBeVisible();
    const sign = review.getByRole("button", { name: "Sign in wallet" });
    await expect(sign).toBeEnabled();

    wallet.declineNext();
    await sign.click();
    await expect(review.getByText("Your wallet did not sign it, so nothing was sent and nothing has changed.")).toBeVisible();
    await expect(review.getByRole("button", { name: "Sign in wallet" })).toBeEnabled();
    expect(wallet.requests).toHaveLength(1);
    expect(wallet.sent).toHaveLength(0);

    // Changing the amount leaves the review and asks for a new quote.
    await typeAmount(page, "0.2");
    await expect(review).toBeHidden();
    await expect(costs(page)).toBeVisible();
    // Its costs fold again under their one line.
    await expect(costs(page).locator("details")).not.toHaveAttribute("open");
  });

  test("once sent, says what happened, and shows the swap's two ends as the trade box counted them and Trades shows them (#243)", async ({ page }) => {
    // A buy paid in SOL that the recording holds: the wallet answers its signature without sending, and the API's read-back is that trade.
    const { trades } = TradesPage.parse(await (await fetch(`${API}/v1/markets/${CP_MARKET}/trades?limit=40`)).json());
    // The 0.1 SOL typed below, so the review's Left your wallet must equal it.
    const trade = trades.find((t) => t.input_mint === WSOL && t.output_mint === CP_TOKEN && walletAmounts(t).paid === 100_000_000n);
    expect(trade, "the recording holds a buy of the example token for 0.1 SOL, as src/trade-devnet.spec.ts makes").toBeDefined();
    const { paid, kept } = walletAmounts(trade!);
    await page.route(`${API}/v1/trades`, (route) =>
      route.request().method() === "POST" ? route.fulfill({ json: { signature: trade!.signature, slot: trade!.slot, trades: [trade] } }) : route.fallback(),
    );
    const wallet = await installTestWallet(page, null, { answers: trade!.signature });
    await page.goto(`/markets/${CP_MARKET}`);
    await connectTestWallet(page, page.getByRole("banner").getByRole("button", { name: "Connect wallet" }));
    await typeAmount(page, "0.1");
    await box(page).getByRole("button", { name: "Review swap" }).click();
    const review = reviewRegion(page, "Review this swap");
    await expect(review.getByRole("heading", { name: "Review this swap" })).toBeVisible();
    await review.getByRole("button", { name: "Sign in wallet" }).click();
    await expect(review.getByText(/^Confirmed in slot [\d,]+\. The trade is at the top of Trades\.$/)).toBeVisible();
    expect(wallet.sent).toHaveLength(1);
    await expect(review.getByRole("heading", { name: "Swap confirmed" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Review this swap" })).toHaveCount(0);
    await expect(row(review, "Left your wallet")).toHaveText(`${formatTokenAmount(paid, 9)} SOL`);
    await expect(row(review, "Arrived")).toHaveText(`${formatTokenAmount(kept, 6)} 6DsW...eMyp`);
    // Trades counts the same trade the same way: what left the wallet, fees included.
    const tradeRow = page.getByRole("region", { name: "Trades" }).getByRole("row").filter({ has: page.locator(`a[title="${trade!.signature}"]`) });
    await expect(tradeRow.getByRole("cell").nth(2)).toHaveText(`Paid, fees included${formatAmount(Number(paid) / 1e9)} SOL`);
    await expect(tradeRow.getByRole("cell").nth(3)).toHaveText(`Received${formatAmount(Number(kept) / 1e6)} 6DsW...eMyp`);
  });

  test("keeps the preset while the Other slippage box is empty, and says why the button is off when the slippage typed cannot be used", async ({ page }) => {
    await openMarket(page, CP_MARKET, "connect");
    await typeAmount(page, "0.1");
    await box(page).getByPlaceholder("Other").click();
    await box(page).getByLabel("You pay, fees included").click();
    await expect(box(page).getByRole("button", { name: "1%" })).toHaveAttribute("aria-pressed", "true");
    await expect(box(page).getByRole("button", { name: "Review swap" })).toBeEnabled();
    await box(page).getByPlaceholder("Other").fill("60");
    await expect(box(page).getByRole("button", { name: "Review swap" })).toBeDisabled();
    await expect(box(page).getByText("Slippage is at most 50%.")).toHaveCount(2);
    await box(page).getByPlaceholder("Other").fill("");
    await expect(box(page).getByRole("button", { name: "Review swap" })).toBeEnabled();
  });

  test("never brings back a swap built for an amount the trader has since changed", async ({ page }) => {
    await openMarket(page, CP_MARKET, "connect");
    await typeAmount(page, "0.1");
    // The build is held until the amount has changed, as a slow RPC would hold it.
    let release: () => void = () => {};
    const held = new Promise<void>((done) => (release = done));
    await page.route("**/v1/swaps/prepare", async (route) => {
      await held;
      await route.continue();
    });
    await box(page).getByRole("button", { name: "Review swap" }).click();
    await expect(page.getByRole("region", { name: "Review this swap" }).getByText("Building the swap and simulating it, exactly as it would be signed.")).toBeVisible();
    await typeAmount(page, "0.2");
    release();
    await page.waitForResponse((r) => r.url().endsWith("/v1/swaps/prepare"));
    await page.waitForTimeout(500);
    await expect(page.getByRole("region", { name: "Review this swap" })).toBeHidden();
    await openCosts(page);
    await expect(row(costs(page), "Leaves your wallet")).toHaveText("0.2 SOL");
  });

  test("tells a wallet holding too little so, decoded with its log lines, and keeps Sign in wallet off", async ({ page }) => {
    const wallet = await openMarket(page, CP_MARKET, "connect");
    await typeAmount(page, "500");
    await box(page).getByRole("button", { name: "Review swap" }).click();
    const review = page.getByRole("region", { name: "Review this swap" });
    await expect(review.getByText("The simulation failed, so there is nothing to sign.")).toBeVisible();
    await expect(review.getByText("Your wallet holds too little for this swap.")).toBeVisible();
    await expect(review.getByText(/"InstructionError"/)).toBeVisible();
    await review.getByText(/^The program's last \d+ log lines?$/).click();
    await expect(review.locator("pre")).toContainText("Program ");
    await expect(review.getByText("The sign button stays off while the simulation fails.")).toBeVisible();
    await expect(review.getByRole("button", { name: "Sign in wallet" })).toBeDisabled();
    expect(wallet.requests).toHaveLength(0);
  });

  test("shows a market's refusal decoded, with the raw error and the log lines beneath, and builds nothing to sign", async ({ page }) => {
    await readAsUnstranded(page, REFUSING_MARKET);
    await openMarket(page, REFUSING_MARKET, "connect");
    await typeAmount(page, "0.01");
    const swap = box(page);
    await expect(swap.getByText("No quote: the strategy refused it: WrongStatus, \"Not allowed in the curve's current status\".")).toBeVisible();
    await expect(swap.getByText('{"InstructionError":[1,{"Custom":6004}]}')).toBeVisible();
    await swap.getByText(/^The program's last \d+ log lines?$/).click();
    await expect(swap.locator("pre")).toContainText("Error Code: WrongStatus");
    await expect(swap.getByRole("button", { name: "Review swap" })).toBeDisabled();
    await expect(swap.getByText("There is no quote to build a swap from.")).toBeVisible();
  });
});

test.describe("a market of three mints (#122)", () => {
  const { quote, x, bear } = THREE_MINTS;

  test("lists every mint on both sides, and choosing the mint the other side has moves the other side", async ({ page }) => {
    await openMarket(page, THREE_MINT_MARKET);
    const pay = box(page).getByLabel("Mint to pay with");
    const receive = box(page).getByLabel("Mint to receive");
    for (const side of [pay, receive]) await expect(side.locator("option")).toHaveCount(3);
    // By Counterflow's roles (#235) the pair is X priced in QUOTE: the box pays QUOTE, mint 0, and receives X, mint 1.
    await expect(pay).toHaveValue(quote);
    await expect(receive).toHaveValue(x);
    // BEAR is named from X.
    await expect(receive.locator(`option[value="${bear}"]`)).toHaveText(/^Short /);
    await pay.selectOption(x);
    await expect(receive).toHaveValue(quote);
    await receive.selectOption(bear);
    await expect(pay).toHaveValue(x);
    await receive.selectOption(x);
    await expect(pay).toHaveValue(bear);
  });

  for (const { from, to, amount } of THREE_MINT_PAIRS) {
    test(`quotes ${amount} typed from ${from.toUpperCase()} to ${to.toUpperCase()} and reviews the swap, its simulation passing`, async ({ page }) => {
      await openMarket(page, THREE_MINT_MARKET, "connect");
      await box(page).getByLabel("Mint to pay with").selectOption(THREE_MINTS[from]);
      await box(page).getByLabel("Mint to receive").selectOption(THREE_MINTS[to]);
      await expect(box(page).getByLabel("Mint to pay with")).toHaveValue(THREE_MINTS[from]);
      await typeAmount(page, amount);
      // No Aviary fee on a swap paid in neither SOL nor USDC, and Pipeline's taken from the input: the market declares no fee mint.
      await expect(costs(page).getByText("Aviary fee, none on this swap: only charged when you pay in SOL or USDC")).toBeVisible();
      await expect(costs(page).getByText("of what goes into the market")).toBeVisible();
      await expect(row(costs(page), "Leaves your wallet")).toContainText(`${amount} `);
      await expect(row(costs(page), "Expected output")).toHaveText(/^[\d.,]+[MB]? /);
      const preparing = page.waitForResponse((r) => r.url().endsWith("/v1/swaps/prepare"));
      await box(page).getByRole("button", { name: "Review swap" }).click();
      const prepared = PreparedSwap.parse(await (await preparing).json());
      expect(prepared.quote).toMatchObject({ input_mint: THREE_MINTS[from], output_mint: THREE_MINTS[to], fee_side: "input", integrator_fee_bps: 0 });
      expect(prepared.simulation.failure).toBeNull();
      const review = page.getByRole("region", { name: "Review this swap" });
      await expect(review.getByText(SIMULATION_PASSED)).toBeVisible();
      await expect(review.getByRole("button", { name: "Sign in wallet" })).toBeEnabled();
    });
  }
});

test.describe("the Fees page", () => {
  test("states every rate as the API serves it, with the example of 1 SOL", async ({ page }) => {
    await page.goto("/fees");
    const table = page.getByRole("table", { name: "The fees on a swap" });
    await expect(table.getByRole("row", { name: /Pipeline fee 0\.25%/ })).toBeVisible();
    await expect(table.getByRole("row", { name: /Aviary fee 0\.5% Swaps you pay in SOL or USDC/ })).toBeVisible();
    await expect(table.getByRole("row", { name: /Solana network fee 0\.000005 SOL a signature/ })).toBeVisible();
    const example = page.getByRole("region", { name: "An example" });
    await expect(row(example, "Goes into the market")).toHaveText("0.9926 SOL");
    await expect(row(example, "Pipeline fee, 0.25%")).toHaveText("0.002481 SOL");
    await expect(row(example, "Aviary fee, 0.5%")).toHaveText("0.004963 SOL");
    await expect(row(example, "Leaves your wallet")).toHaveText("1 SOL");
    await expect(page.getByRole("heading", { name: "What carries no Aviary fee" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "What the fee cannot do" })).toBeVisible();
    await expect(page.getByRole("contentinfo").getByRole("link", { name: "Fees" })).toHaveAttribute("href", "/fees");
  });
});
