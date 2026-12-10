// The wallet page (docs/spec/pipescope-screens.md, Wallet page; #122) with the Playwright test wallet
// (PIPESCOPE-94): without a wallet, its one sentence and "Connect wallet"; with one, the head, the
// unwrap offer and its review, what the wallet holds that trades on Pipeline with its markets and
// the count of tokens no market trades, and its swaps through Pipeline, paged, each as the API serves
// it. Nothing here sends a transaction, so it runs on the recorded fixtures in CI as on devnet; the
// unwrap signed on devnet is src/wallet-devnet.spec.ts.
import { expect, type Page } from "@playwright/test";
import { test } from "./reader";
import { walletAmounts } from "terminal-api/amounts";
import { Holdings, PreparedUnwrap, TraderTradesPage } from "terminal-api/contract";
import { formatTokenAmount } from "../../../apps/terminal-web/src/format";
import { API } from "./target";
import { connectTestWallet, installTestWallet, TEST_TRADER } from "./wallet";
import { SIMULATION_PASSED } from "./review";
import { screenshot } from "./screenshot";

const holdingsPanel = (page: Page) => page.getByRole("region", { name: "What you hold that trades on Pipeline" });
const swapsPanel = (page: Page) => page.getByRole("region", { name: "Your swaps through Pipeline" });
const getJson = async (path: string) => (await fetch(`${API}${path}`)).json();

async function openConnected(page: Page) {
  const wallet = await installTestWallet(page, null);
  await page.goto("/wallet");
  await connectTestWallet(page, page.getByRole("main").getByRole("button", { name: "Connect wallet" }));
  await expect(page.getByRole("banner").getByRole("button", { name: /E69P\.\.\.JnAW/ })).toBeVisible();
  return wallet;
}

test.describe("the wallet page", () => {
  test("says what it shows and offers to connect when no wallet is connected; the header links to it", async ({ page }) => {
    await installTestWallet(page, null);
    await page.goto("/");
    await page.getByRole("banner").getByRole("link", { name: "Wallet" }).click();
    await expect(page).toHaveURL(/\/wallet$/);
    await expect(page.getByRole("heading", { level: 1, name: "Wallet" })).toBeVisible();
    await expect(page.getByText("Connect a wallet to see what it holds that trades on Pipeline, and every swap it made through Pipeline's router.")).toBeVisible();
    await page.getByRole("main").getByRole("button", { name: "Connect wallet" }).click();
    await expect(page.getByRole("menuitem", { name: "Aviary Test Wallet" })).toBeVisible();
  });

  test("shows the connected wallet's whole address with Copy and the explorer, its SOL, and Disconnect", async ({ page }) => {
    await openConnected(page);
    const holdings = Holdings.parse(await getJson(`/v1/traders/${TEST_TRADER}/holdings`));
    const head = page.getByRole("region", { name: "This wallet" });
    await expect(head.getByText(TEST_TRADER.slice(0, 22))).toBeVisible();
    await expect(head.getByRole("button", { name: "Copy" })).toBeVisible();
    await expect(head.getByRole("link", { name: "Explorer" })).toHaveAttribute("href", `https://explorer.solana.com/address/${TEST_TRADER}?cluster=devnet`);
    await expect(head.getByText(`${formatTokenAmount(BigInt(holdings.sol), 9)} SOL`)).toBeVisible();
    await head.getByRole("button", { name: "Disconnect" }).click();
    await expect(page.getByRole("main").getByRole("button", { name: "Connect wallet" })).toBeVisible();
    await expect(page.getByRole("banner").getByRole("button", { name: "Connect wallet" })).toBeVisible();
  });

  test("lists what the wallet holds that trades on Pipeline, each token with its balance and markets, and counts the rest", async ({ page }) => {
    await openConnected(page);
    const holdings = Holdings.parse(await getJson(`/v1/traders/${TEST_TRADER}/holdings`));
    expect(holdings.holdings.length).toBeGreaterThan(0);
    const rows = holdingsPanel(page).getByRole("row");
    await expect(rows).toHaveCount(holdings.holdings.length + 1);
    for (const [i, h] of holdings.holdings.entries()) {
      const row = rows.nth(i + 1);
      await expect(row.getByRole("cell").nth(1)).toHaveText(`Balance${formatTokenAmount(BigInt(h.amount), h.decimals)}`);
      await expect(row.getByRole("link")).toHaveCount(h.markets.length);
      // Each market is named by a pair that holds the token, as its own cell names it (#244).
      const token = (await row.getByRole("cell").nth(0).innerText()).replace(/^Token\s*/, "").trim();
      for (const { address } of h.markets) {
        const link = row.locator(`a[href="/markets/${address}"]`);
        await expect(link).toBeVisible();
        await expect(link).toContainText(token);
      }
    }
    const unlisted = holdings.not_listed;
    await expect(holdingsPanel(page).getByText(/Balances are in tokens; there are no dollar prices on devnet\.$/)).toHaveText(
      unlisted === 0
        ? "Balances are in tokens; there are no dollar prices on devnet."
        : `${unlisted} ${unlisted === 1 ? "token in this wallet is not listed because no Pipeline market trades it" : "tokens in this wallet are not listed because no Pipeline market trades them"}. Balances are in tokens; there are no dollar prices on devnet.`,
    );
  });

  test("lists the wallet's swaps through Pipeline as the API serves them, newest first, with fees and transactions, and pages back", async ({ page }) => {
    await openConnected(page);
    const first = TraderTradesPage.parse(await getJson(`/v1/traders/${TEST_TRADER}/trades?limit=40`));
    expect(first.trades.length).toBeGreaterThan(0);
    const shorts = (mint: string) => first.mints.some((m) => m.mint === mint && m.short_of !== null);
    const rows = swapsPanel(page).getByRole("row");
    await expect(rows).toHaveCount(first.trades.length + 1);
    for (const [i, t] of first.trades.entries()) {
      const row = rows.nth(i + 1);
      await expect(row.getByRole("link", { name: `${t.signature.slice(0, 4)}...${t.signature.slice(-4)}` })).toHaveAttribute("href", `https://explorer.solana.com/tx/${t.signature}?cluster=devnet`);
      await expect(row.locator(`a[href="/markets/${t.market}"]`)).toBeVisible();
      await expect(row.getByText(/^Pipeline /)).toBeVisible();
      // What left the wallet, fees included, and what arrived and stayed: the trade box's own two ends (#243).
      const { paid, kept } = walletAmounts(t);
      const decimals = (mint: string) => first.mints.find((m) => m.mint === mint)?.decimals ?? null;
      for (const [cell, label, raw, mint] of [[2, "Paid, fees included", paid, t.input_mint], [3, "Received", kept, t.output_mint]] as const) {
        const d = decimals(mint);
        if (d !== null) await expect(row.getByRole("cell").nth(cell)).toContainText(`${label}${formatTokenAmount(raw, d)} `);
      }
      // A Counterflow market's BEAR is the base of the swaps that trade it, named "Short X" as everywhere else (#259).
      if (shorts(t.base_mint)) await expect(row.locator(`a[href="/markets/${t.market}"]`)).toContainText(/^Short /);
    }
    // The test trader's Shorts and Closes on a Counterflow market are on its first page, here and in the recording (#235).
    expect(first.trades.filter((t) => shorts(t.base_mint)).length).toBeGreaterThan(0);
    await expect(swapsPanel(page).getByRole("columnheader", { name: "Paid, fees included" })).toBeVisible();
    await expect(swapsPanel(page).getByText("Every swap this wallet made through Pipeline's router, on Aviary or anywhere else. Trades that bypass the router leave no swap event and are not here.")).toBeVisible();
    if (first.next) {
      const earlier = TraderTradesPage.parse(await getJson(`/v1/traders/${TEST_TRADER}/trades?limit=40&before=${encodeURIComponent(first.next)}`));
      await swapsPanel(page).getByRole("button", { name: "Show earlier swaps" }).click();
      await expect(rows).toHaveCount(first.trades.length + earlier.trades.length + 1);
    } else {
      await expect(swapsPanel(page).getByRole("button", { name: "Show earlier swaps" })).toHaveCount(0);
    }
  });

  // #401 (#308's newcomer test, finding 8): a pair's underline broke around its SOL mark, and short addresses sat a little high beside figures.
  test("draws each pair's underline unbroken past its token marks and sets short addresses on their figures' baseline, at every width and theme", async ({ page }, testInfo) => {
    await openConnected(page);
    await expect(holdingsPanel(page).getByRole("row").nth(1)).toBeVisible();
    await expect(swapsPanel(page).getByRole("row").nth(1)).toBeVisible();
    for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 800 }, { width: 390, height: 844 }, { width: 360, height: 780 }]) {
      for (const colorScheme of ["light", "dark"] as const) {
        await page.setViewportSize(viewport);
        await page.emulateMedia({ colorScheme });
        const faults = await page.evaluate(() => {
          const found: string[] = [];
          const main = document.querySelector("main")!;
          // A pair's link: one rule under the whole link, drawn by its box, since a text underline skips a token's mark.
          for (const link of main.querySelectorAll<HTMLAnchorElement>('table a[href^="/markets/"]')) {
            const style = getComputedStyle(link);
            if (style.textDecorationLine !== "none" || style.borderBottomStyle !== "solid" || parseFloat(style.borderBottomWidth) < 1) found.push(`underline of ${link.textContent}: ${style.textDecorationLine}, border ${style.borderBottomWidth} ${style.borderBottomStyle}`);
          }
          // Each short address on the baseline of the words and figures beside it on its line, found with a zero-size probe.
          const baseline = (el: Element) => {
            const probe = document.createElement("span");
            probe.style.cssText = "display:inline-block;width:0;height:0;vertical-align:baseline";
            el.appendChild(probe);
            const y = probe.getBoundingClientRect().bottom;
            probe.remove();
            return y;
          };
          for (const address of main.querySelectorAll("table td span[title]")) {
            if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address.getAttribute("title") ?? "")) continue;
            const holder = [...(function* up(el: Element | null): Generator<Element> {
              for (; el && el.tagName !== "TD"; el = el.parentElement) yield el;
            })(address.parentElement)].find((el) => /flex/.test(getComputedStyle(el).display));
            if (!holder) continue;
            const line = [...holder.children].filter((child) => Math.abs(child.getBoundingClientRect().top - address.getBoundingClientRect().top) < 12);
            const ys = line.map(baseline);
            if (Math.max(...ys) - Math.min(...ys) > 0.5) found.push(`${address.textContent} off its line's baseline by ${(Math.max(...ys) - Math.min(...ys)).toFixed(2)} px`);
          }
          if (document.documentElement.scrollWidth > document.documentElement.clientWidth) found.push(`scrolls sideways by ${document.documentElement.scrollWidth - document.documentElement.clientWidth} px`);
          return found;
        });
        expect(faults, `${viewport.width}-${colorScheme}`).toEqual([]);
        await screenshot(page, testInfo, `wallet-connected-${viewport.width}-${colorScheme}`);
      }
    }
  });

  test("offers to unwrap the wallet's wrapped SOL, simulates it first, and a declined signature changes nothing", async ({ page }) => {
    const wallet = await openConnected(page);
    const holdings = Holdings.parse(await getJson(`/v1/traders/${TEST_TRADER}/holdings`));
    expect(holdings.wrapped_sol).not.toBeNull();
    const unwrap = page.getByRole("region", { name: "Wrapped SOL" });
    await expect(unwrap.getByText(`This wallet holds ${formatTokenAmount(BigInt(holdings.wrapped_sol!.amount), 9)} SOL as wrapped SOL`)).toBeVisible();
    const preparing = page.waitForResponse((r) => r.url().endsWith("/v1/unwrap/prepare"));
    await unwrap.getByRole("button", { name: "Unwrap" }).click();
    const prepared = PreparedUnwrap.parse(await (await preparing).json());
    expect(prepared.simulation.ok).toBe(true);
    expect(BigInt(prepared.simulation.returned!)).toBeGreaterThan(BigInt(holdings.wrapped_sol!.amount));
    await expect(unwrap.getByText(SIMULATION_PASSED)).toBeVisible();
    const rows = unwrap.locator("dl > div");
    await expect(rows.filter({ hasText: "Wrapped SOL unwrapped" }).locator("dd")).toHaveText(`${formatTokenAmount(BigInt(prepared.wrapped), 9)} SOL`);
    await expect(rows.filter({ hasText: "Comes back as SOL, with the rent" }).locator("dd")).toHaveText(`${formatTokenAmount(BigInt(prepared.simulation.returned!), 9)} SOL`);
    await expect(rows.filter({ hasText: "Network fee" }).locator("dd")).toHaveText("0.000005 SOL");
    await expect(rows.filter({ hasText: "Network fee" }).locator("dd svg")).toHaveCount(1);
    await expect(unwrap.getByText("Signed in your own wallet. Aviary never holds your keys.")).toBeVisible();

    wallet.declineNext();
    await unwrap.getByRole("button", { name: "Sign in wallet" }).click();
    await expect(unwrap.getByText("Your wallet did not sign it, so nothing was sent and nothing has changed.")).toBeVisible();
    await expect(unwrap.getByRole("button", { name: "Sign in wallet" })).toBeEnabled();
    expect(wallet.requests).toHaveLength(1);
    expect(wallet.sent).toHaveLength(0);
    await unwrap.getByRole("button", { name: "Back" }).click();
    await expect(unwrap.getByRole("button", { name: "Unwrap" })).toBeVisible();
  });
});
