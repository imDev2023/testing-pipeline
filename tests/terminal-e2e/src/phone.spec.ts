// On a phone with no wallet (#130; docs/spec/pipescope-screens.md, "Arriving from Telegram";
// docs/spec/pipescope-telegram.md, "On a phone"; PIPESCOPE-55, PIPESCOPE-84): Telegram's in-app browser
// has no wallet, so the header's wallet button and the trade box's button both open the chooser,
// "Open in Phantom", "Open in Solflare" and "Open in Backpack", each a browse link that reopens the
// same address, trade link kept, URL-encoded as each wallet documents. Run in phone emulation at 390
// and 360 px in both themes, as iOS's and Android's Telegram browsers; whether each link opens its
// wallet from Telegram on a real phone is the owner's check, recorded in the PR.
import { expect, type Locator, type Page } from "@playwright/test";
import { test } from "./reader";
import { CP_MARKET, CP_TOKEN, WSOL } from "./markets";
import { screenshot } from "./screenshot";
import { installTestWallet, TEST_WALLET_NAME } from "./wallet";

const box = (page: Page) => page.getByRole("region", { name: "Swap" });
const LINK = `/markets/${CP_MARKET}?in=${WSOL}&out=${CP_TOKEN}&amount=0.1`;

/** Each wallet's documented browse link for `page` (docs.phantom.com, docs.solflare.com and docs.backpack.app, "browse"). */
const documented = (page: string, ref: string) => [
  { name: "Open in Phantom", href: `https://phantom.com/ul/browse/${encodeURIComponent(page)}?ref=${encodeURIComponent(ref)}` },
  { name: "Open in Solflare", href: `https://solflare.com/ul/v1/browse/${encodeURIComponent(page)}?ref=${encodeURIComponent(ref)}` },
  { name: "Open in Backpack", href: `https://backpack.app/ul/v1/browse/${encodeURIComponent(page)}?ref=${encodeURIComponent(ref)}` },
];

/** Presses `button` until the chooser shows (the first press can land before the page hydrates), and returns it. */
async function openChooser(page: Page, button: Locator): Promise<Locator> {
  const menu = page.getByRole("menu", { name: "Choose a wallet" });
  await expect(async () => {
    if (!(await menu.isVisible())) await button.click();
    await expect(menu.getByRole("menuitem", { name: "Open in Phantom" })).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 30_000 });
  return menu;
}

async function expectChooser(page: Page, menu: Locator) {
  const url = new URL(page.url());
  // The page's own address, its trade link's parameters kept.
  expect(url.searchParams.get("amount")).toBe("0.1");
  await expect(menu.getByText("No wallet in this browser. Open this page in your wallet's own browser, where you can connect and sign:")).toBeVisible();
  const links = menu.getByRole("menuitem");
  await expect(links).toHaveCount(3);
  for (const [i, { name, href }] of documented(url.href, url.origin).entries()) {
    await expect(links.nth(i)).toHaveText(name);
    await expect(links.nth(i)).toHaveAttribute("href", href);
    await expect(links.nth(i)).toBeInViewport();
  }
}

test("with no wallet, the header's wallet button and the trade box's button open the three wallets' browse links", async ({ page }, testInfo) => {
  await page.goto(LINK);
  await expect(box(page).getByLabel("You pay, fees included")).toHaveValue("0.1");

  const menu = await openChooser(page, page.getByRole("banner").getByRole("button", { name: "Connect wallet" }));
  await expectChooser(page, menu);
  // Nothing scrolls sideways with the chooser open.
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.screenshot({ path: `${import.meta.dirname}/../screenshots/${testInfo.project.name}/phone-chooser-header.png`, animations: "disabled" });
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();

  // The trade box's button opens the same chooser, scrolled into view.
  await box(page).getByRole("button", { name: "Connect wallet" }).click();
  await expectChooser(page, menu);
  await page.screenshot({ path: `${import.meta.dirname}/../screenshots/${testInfo.project.name}/phone-chooser-trade-box.png`, animations: "disabled" });
  await screenshot(page, testInfo, "phone-trade-link");
});

test("inside a wallet's own browser, where a wallet is found, the menu offers that wallet to connect, not the chooser", async ({ page }) => {
  await installTestWallet(page, null);
  await page.goto(LINK);
  const button = page.getByRole("banner").getByRole("button", { name: "Connect wallet" });
  const item = page.getByRole("menuitem", { name: TEST_WALLET_NAME });
  await expect(async () => {
    if (!(await item.isVisible())) await button.click();
    await expect(item).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByRole("menuitem", { name: /^Open in / })).toHaveCount(0);
});
