// Arriving from Telegram on a computer (#130; docs/spec/pipescope-screens.md, "Arriving from Telegram";
// PIPESCOPE-54, PIPESCOPE-84, PIPESCOPE-46): a trade link fills the trade box with its mints and amount
// and the box quotes it as if typed; each bad parameter is ignored without a message; and with the
// suite's test handles set on the API (src/telegram.ts), the footer names the bot and the channel and
// the heads of market and strategy pages carry "Get alerts in Telegram". Nothing here sends, so it
// runs on the recorded fixtures in CI as on devnet; the swap made from a link is src/trade-devnet.spec.ts,
// and the phone's chooser src/phone.spec.ts.
import { expect, type Page } from "@playwright/test";
import { Fees, Quote, TelegramHandles } from "terminal-api/contract";
import { formatBps } from "../../../apps/terminal-web/src/trade";
import { formatTokenAmount } from "../../../apps/terminal-web/src/format";
import { test } from "./reader";
import { CP_MARKET, CP_TOKEN, THREE_MINT_MARKET, THREE_MINTS, WSOL } from "./markets";
import { openCosts } from "./marketTabs";
import { API } from "./target";
import { TELEGRAM_LINKS, TEST_TELEGRAM } from "./telegram";
import { TELEGRAM_HANDLES_RETRY_MS } from "../../../apps/terminal-web/src/config";

const box = (page: Page) => page.getByRole("region", { name: "Swap" });
const costs = (page: Page) => page.getByRole("region", { name: "What this swap costs" });
const row = (page: Page, name: string) => costs(page).locator("dl > div").filter({ has: page.locator("dt", { hasText: new RegExp(`^${name}`) }) }).locator("dd");
// The buy wall AMM's demo market and its strategy, in the recorded fixtures (src/pages.spec.ts).
const BUY_WALL_MARKET = "7BctWoaSumdxkMBCXxMum59NV5CZJBvC33SCrcGa5CAK";
const BUY_WALL_AMM = "BmXEmoN2PubGxDFae8BzxKZv4ZPaXULWYVGGLHsZg4V6";

/** Opens a market page at `query` and waits for the trade box. */
async function openLink(page: Page, market: string, query: string) {
  await page.goto(`/markets/${market}${query ? `?${query}` : ""}`);
  await expect(box(page).getByLabel("You pay, fees included")).toBeVisible();
}

/** The trade box as it stands: what is paid, what is received and the amount typed. */
async function expectBox(page: Page, { pay, receive, amount }: { pay: string; receive: string; amount: string }) {
  await expect(box(page).getByLabel("Mint to pay with")).toHaveValue(pay);
  await expect(box(page).getByLabel("Mint to receive")).toHaveValue(receive);
  await expect(box(page).getByLabel("You pay, fees included")).toHaveValue(amount);
}

test.describe("a trade link", () => {
  test("opens the trade box with its mints and amount filled in, quoted as if typed, and nothing prepared until a wallet asks", async ({ page }) => {
    const prepares: string[] = [];
    page.on("request", (r) => r.url().includes("/v1/swaps/prepare") && prepares.push(r.url()));
    // The quote the page itself asks for: the pool moves as devnet trades, so the box is checked against its own answer.
    const asked = page.waitForResponse((r) => r.url().includes("/v1/quote?") && new URL(r.url()).searchParams.get("amount") === "100000000");
    await openLink(page, CP_MARKET, `in=${WSOL}&out=${CP_TOKEN}&amount=0.1`);
    const quote = Quote.parse(await (await asked).json());
    expect(quote).toMatchObject({ input_mint: WSOL, output_mint: CP_TOKEN });
    await expectBox(page, { pay: WSOL, receive: CP_TOKEN, amount: "0.1" });
    await openCosts(page);
    await expect(row(page, "Leaves your wallet")).toHaveText("0.1 SOL");
    await expect(row(page, "Expected output")).toHaveText(`${formatTokenAmount(BigInt(quote.expected_out), 6)} 6DsW...eMyp`);
    // The fee breakdown, always shown before signing, at the API's rates.
    const fees = Fees.parse(await (await fetch(`${API}/v1/fees`)).json());
    await expect(row(page, `Aviary fee, ${formatBps(fees.integrator_fee_bps)}`)).toHaveText(/^0\.\d+ SOL$/);
    await expect(box(page).getByRole("button", { name: "Connect wallet" })).toBeEnabled();
    expect(prepares).toEqual([]);
  });

  test("fills a sell the same way: the token paid, SOL received", async ({ page }) => {
    // 5 tokens, the sell src/trade.spec.ts quotes too, so CI's recorded answers hold its quote.
    await openLink(page, CP_MARKET, `in=${CP_TOKEN}&out=${WSOL}&amount=5`);
    await expectBox(page, { pay: CP_TOKEN, receive: WSOL, amount: "5" });
    await expect(box(page).getByRole("button", { name: "Sell" })).toHaveAttribute("aria-pressed", "true");
    await openCosts(page);
    await expect(row(page, "Leaves your wallet")).toContainText("5 6DsW...eMyp");
    await expect(row(page, "Expected output")).toHaveText(/^[\d.,]+ SOL$/);
  });

  test("leaves the amount to the trader when the link carries none", async ({ page }) => {
    await openLink(page, CP_MARKET, `in=${CP_TOKEN}&out=${WSOL}`);
    await expectBox(page, { pay: CP_TOKEN, receive: WSOL, amount: "" });
    await expect(box(page).getByRole("button", { name: "Connect wallet" })).toBeVisible();
  });

  test("fills any pair of a market of three mints", async ({ page }) => {
    await openLink(page, THREE_MINT_MARKET, `in=${THREE_MINTS.x}&out=${THREE_MINTS.bear}&amount=0.5`);
    await expectBox(page, { pay: THREE_MINTS.x, receive: THREE_MINTS.bear, amount: "0.5" });
  });

  test("ignores each bad parameter without a message, and the box opens as it would without it", async ({ page }) => {
    const opened = { pay: WSOL, receive: CP_TOKEN, amount: "" };
    const cases: { query: string; expected: { pay: string; receive: string; amount: string } }[] = [
      // A mint that is not the market's: the other side is kept.
      { query: `in=${THREE_MINTS.x}&out=${WSOL}&amount=1`, expected: { pay: CP_TOKEN, receive: WSOL, amount: "" } },
      { query: `in=${CP_TOKEN}&out=${THREE_MINTS.x}&amount=5`, expected: { pay: CP_TOKEN, receive: WSOL, amount: "5" } },
      { query: `in=not-a-mint&out=${CP_TOKEN}&amount=0.1`, expected: opened },
      // The same mint twice.
      { query: `in=${WSOL}&out=${WSOL}&amount=0.1`, expected: opened },
      // An amount that does not parse in the input mint.
      { query: `in=${WSOL}&out=${CP_TOKEN}&amount=abc`, expected: { pay: WSOL, receive: CP_TOKEN, amount: "" } },
      { query: `in=${WSOL}&out=${CP_TOKEN}&amount=-1`, expected: { pay: WSOL, receive: CP_TOKEN, amount: "" } },
      { query: `in=${WSOL}&out=${CP_TOKEN}&amount=0`, expected: { pay: WSOL, receive: CP_TOKEN, amount: "" } },
      { query: `in=${WSOL}&out=${CP_TOKEN}&amount=0.0000000001`, expected: { pay: WSOL, receive: CP_TOKEN, amount: "" } },
      { query: `in=${WSOL}&out=${CP_TOKEN}&amount=1e3`, expected: { pay: WSOL, receive: CP_TOKEN, amount: "" } },
      { query: `in=${WSOL}&out=${CP_TOKEN}&amount=%3Cscript%3E`, expected: { pay: WSOL, receive: CP_TOKEN, amount: "" } },
    ];
    for (const { query, expected } of cases) {
      await test.step(query, async () => {
        await openLink(page, CP_MARKET, query);
        await expectBox(page, expected);
        await expect(box(page).getByRole("alert")).toHaveCount(0);
        await expect(page.getByText(/Something went wrong/)).toHaveCount(0);
      });
    }
  });
});

test.describe("the Telegram links, with the test environment's handles set", () => {
  // The web keeps the API's answer, and after a read that takes longer than TELEGRAM_HANDLES_READ_MS (one slow answer under
  // CI's load, seen on #355's run) it shows no Telegram link until TELEGRAM_HANDLES_RETRY_MS has passed, by design: each
  // test starts once the web has the handles, so it checks the links, not the timing of the read before it.
  test.beforeEach(async ({ page }) => {
    await expect(async () => {
      await page.goto("/fees");
      await expect(page.getByRole("contentinfo").getByRole("link", { name: `@${TEST_TELEGRAM.bot}`, exact: true })).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: TELEGRAM_HANDLES_RETRY_MS + 30_000 });
  });

  test("the API names the test bot and channel", async ({ request }) => {
    expect(TelegramHandles.parse(await (await request.get(`${API}/v1/telegram`)).json())).toEqual(TEST_TELEGRAM);
  });

  test("the footer of every page names the official bot and channel, each linked", async ({ page }) => {
    for (const path of ["/", `/markets/${BUY_WALL_MARKET}`, `/strategies/${BUY_WALL_AMM}`, "/fees"]) {
      await page.goto(path);
      const footer = page.getByRole("contentinfo");
      await expect(footer.getByText(`Official on Telegram: the bot @${TEST_TELEGRAM.bot} and the channel @${TEST_TELEGRAM.channel}`)).toBeVisible();
      await expect(footer.getByRole("link", { name: `@${TEST_TELEGRAM.bot}`, exact: true })).toHaveAttribute("href", `https://t.me/${TEST_TELEGRAM.bot}`);
      await expect(footer.getByRole("link", { name: `@${TEST_TELEGRAM.channel}`, exact: true })).toHaveAttribute("href", `https://t.me/${TEST_TELEGRAM.channel}`);
    }
  });

  test("a market page's head opens the bot with the market's address as its start parameter", async ({ page }) => {
    await page.goto(`/markets/${BUY_WALL_MARKET}`);
    const link = page.getByRole("main").getByRole("link", { name: "Get alerts in Telegram" });
    await expect(link).toHaveAttribute("href", `https://t.me/${TEST_TELEGRAM.bot}?start=${BUY_WALL_MARKET}`);
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(page.locator(TELEGRAM_LINKS)).toHaveCount(3);
  });

  test("a strategy page's summary opens the bot with the strategy's address as its start parameter", async ({ page }) => {
    await page.goto(`/strategies/${BUY_WALL_AMM}`);
    await expect(page.getByRole("main").getByRole("link", { name: "Get alerts in Telegram" })).toHaveAttribute("href", `https://t.me/${TEST_TELEGRAM.bot}?start=${BUY_WALL_AMM}`);
    await expect(page.locator(TELEGRAM_LINKS)).toHaveCount(3);
  });

  test("no other page carries a Get alerts link", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("link", { name: "Get alerts in Telegram" })).toHaveCount(0);
    await expect(page.locator(TELEGRAM_LINKS)).toHaveCount(2);
  });
});

test("on a computer with no wallet, the wallet button still says none was found, with no phone wallet links", async ({ page }) => {
  await openLink(page, CP_MARKET, `in=${WSOL}&out=${CP_TOKEN}&amount=0.1`);
  const note = page.getByText(/^No Solana wallet that signs on devnet was found in this browser\./);
  await expect(async () => {
    if (!(await note.isVisible())) await page.getByRole("banner").getByRole("button", { name: "Connect wallet" }).click();
    await expect(note).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByRole("menuitem", { name: /^Open in / })).toHaveCount(0);
});
