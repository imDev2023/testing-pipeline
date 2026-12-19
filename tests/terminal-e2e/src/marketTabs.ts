// The market page's tabs (#263): Trades, Canary's checks, a product's panel, Facts, Explanation and
// Actions, each panel hidden until its tab is open. A test opens the tab whose panel it reads.
import { expect, type Page } from "@playwright/test";

export type MarketTabName = "Launch" | "Trades" | "Canary's checks" | "Containment" | "Taxes" | "Buy wall AMM" | "Lending AMM" | "Counterflow" | "Facts" | "Explanation" | "Actions";

/** The tab, by its name before any count ("Trades 132"). */
export const marketTab = (page: Page, name: MarketTabName) => page.getByRole("tab", { name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?: [\\d,]+)?$`) });

/** Opens the tab on a market page; on any other page (a strategy page's own facts and explanation) it does nothing. */
export async function openTab(page: Page, name: MarketTabName): Promise<void> {
  if (!new URL(page.url()).pathname.startsWith("/markets/")) return;
  const tab = marketTab(page, name);
  await expect(tab).toBeVisible();
  // A click that lands before the page has hydrated is lost (a devnet run, #262: Facts stayed unselected
  // at 1280 px), so the click is made again until the tab is open.
  await expect(async () => {
    if ((await tab.getAttribute("aria-selected")) !== "true") await tab.click();
    await expect(tab).toHaveAttribute("aria-selected", "true", { timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
}

/** The trade box's costs, folded under their one line until wanted (#263): opened, so their rows can be read. */
export async function openCosts(page: Page): Promise<void> {
  const fold = page.getByRole("region", { name: "What this swap costs" }).locator("details");
  if ((await fold.getAttribute("open")) === null) await fold.locator("summary").click();
  await expect(fold).toHaveAttribute("open", "");
}

/** The panel of a market that cannot be traded, stranded or a cancelled launch, fills the trade box's place: the side column, as wide as the strategy's card under it (#457: it once made a column of its own and crushed the card). */
export async function expectNoTradePanel(page: Page): Promise<void> {
  const panel = page.getByRole("region", { name: "This market cannot be traded" });
  await expect(panel).toBeVisible();
  const card = page.locator('section[aria-labelledby="market-strategy"]');
  await expect(async () => {
    const [a, b] = [(await panel.boundingBox())!, (await card.boundingBox())!];
    expect(Math.abs(a.x - b.x), "the panel and the strategy's card start together").toBeLessThanOrEqual(1);
    expect(Math.abs(a.width - b.width), "the panel and the strategy's card are as wide").toBeLessThanOrEqual(1);
    expect(a.y, "the panel is above the strategy's card").toBeLessThan(b.y);
  }).toPass({ timeout: 5_000 });
}
