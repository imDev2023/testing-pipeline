// Every page's loading and failure states, designed and not bare (#232, PIPESCOPE-181): with the API
// held, each panel that reads it in the browser shows the shared loading state under its heading; with
// the API unreachable, the shared failure state, saying what could not be loaded and offering to try
// again. Each state's screenshot is saved to screenshots/<project>/ for the PR, at 1440 and 390 px in
// both themes. The pages' server reads (a market's or a strategy's head, the fees) cannot be cut off
// from the browser: their failures render the same component, which the web app's own tests check.
import { expect, test, type Page, type Route } from "@playwright/test";
import { ownReader } from "./reader";
import { screenshot } from "./screenshot";
import { API } from "./target";
import { connectTestWallet, installTestWallet } from "./wallet";

const MARKET = "7BctWoaSumdxkMBCXxMum59NV5CZJBvC33SCrcGa5CAK";
const STRATEGY = "BmXEmoN2PubGxDFae8BzxKZv4ZPaXULWYVGGLHsZg4V6";

/** The pages whose panels read the API in the browser; `wallet` connects the test wallet first. */
const PAGES: { name: string; path: string; wallet?: boolean }[] = [
  { name: "feed", path: "/" },
  { name: "feed-strategies", path: "/?tab=strategies" },
  { name: "market", path: `/markets/${MARKET}` },
  { name: "strategy", path: `/strategies/${STRATEGY}` },
  { name: "create", path: "/create" },
  { name: "wallet-connected", path: "/wallet", wallet: true },
  { name: "keeper", path: "/keeper" },
  { name: "search", path: "/search?q=e" },
];

/** Holds every browser read of the API, unanswered, until the test ends. */
async function holdApi(page: Page): Promise<void> {
  const held: Route[] = [];
  await page.route(`${API}/**`, (route) => void held.push(route));
}

/** Makes every browser read of the API fail as an unreachable API does. */
async function cutApi(page: Page): Promise<void> {
  await page.route(`${API}/**`, (route) => route.abort("connectionrefused"));
}

/** Every sentence of a loading or a failure state on the page sits in the shared state component. */
async function expectStatesDesigned(page: Page, state: "loading" | "failed"): Promise<void> {
  const bare = await page.evaluate((state) => {
    const pattern = state === "loading" ? /^Loading\b/ : /^Could not load\b/;
    return [...document.querySelectorAll("main *")]
      .filter((el) => [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && pattern.test((n.textContent ?? "").trim())))
      .filter((el) => !el.closest(`[data-state="${state}"]`) && !el.closest("button"))
      .map((el) => `${el.tagName.toLowerCase()} "${(el.textContent ?? "").trim().slice(0, 60)}"`);
  }, state);
  expect(bare).toEqual([]);
  if (state === "failed") {
    // Only what is shown: a market page's closed tabs hold theirs, which each tab is opened to check (#263).
    for (const failure of await page.locator('main [data-state="failed"]:visible').all()) {
      await expect(failure.getByRole("button", { name: "Try again" }).or(failure.getByRole("link", { name: "Try again" }))).toBeVisible();
    }
  }
}

for (const { name, path, wallet } of PAGES) {
  for (const state of ["loading", "failed"] as const) {
    test(`${name} shows its ${state === "loading" ? "loading" : "failure"} state designed`, async ({ page }, testInfo) => {
      await ownReader(page, testInfo);
      if (wallet) await installTestWallet(page, null);
      await (state === "loading" ? holdApi(page) : cutApi(page));
      await page.goto(path);
      // The test wallet holds no key and asks the API nothing to connect; the page then reads its holdings.
      if (wallet) await connectTestWallet(page, page.getByRole("main").getByRole("button", { name: "Connect wallet" }));
      await expect(page.locator(`main [data-state="${state}"]`).first()).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      await expectStatesDesigned(page, state);
      await screenshot(page, testInfo, `${name}-${state}`);
      // A market page's tabs (#263): each panel's state, once its tab is open.
      for (const tab of await page.getByRole("tab").all()) {
        // Canary's checks and the explanation are read with the page, so not every panel has a state of its own.
        await tab.click();
        await expect(tab).toHaveAttribute("aria-selected", "true");
        await expectStatesDesigned(page, state);
      }
    });
  }
}
