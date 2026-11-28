// The welcome on the home page and the how-to guide (#233; docs/spec/pipescope-screens.md, "Welcome
// and guide"): the welcome's one first step opens the guide, the header links to it from every page,
// each step's screenshot shows in the theme the page is in, and every link of either opens a page of
// Aviary's that exists. The pages themselves, at every width and in both themes, are in pages.spec.ts.
import { expect, test, type Page } from "@playwright/test";

/** The screenshots the page shows, one a step, each scrolled to so it loads, with the theme each is of. */
async function shownShots(page: Page): Promise<string[]> {
  const shown = page.locator("[data-theme-shot]:visible img");
  await expect(shown).toHaveCount(7);
  const themes: string[] = [];
  for (const img of await shown.all()) {
    await img.scrollIntoViewIfNeeded();
    await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
    themes.push((await img.locator("xpath=..").getAttribute("data-theme-shot")) ?? "");
  }
  return themes;
}

test.describe("the welcome", () => {
  test("is the home page's heading, says what Aviary is, and its one first step opens the guide", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Aviary");
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    await expect(page.getByText(/^Aviary is a terminal for Pipeline's permissionless markets on Solana devnet\./)).toBeVisible();
    // The feed is still the page's business, under the welcome.
    await expect(page.getByRole("heading", { name: "New on Pipeline", level: 2 })).toBeVisible();
    await page.getByRole("link", { name: "Start with the guide" }).click();
    await expect(page).toHaveURL(/\/guide$/);
    await expect(page.getByRole("heading", { name: "How to use Aviary", level: 1 })).toBeVisible();
  });
});

test.describe("the guide", () => {
  test("is linked from the header of every page, which marks it as the current page there", async ({ page }) => {
    await page.goto("/fees");
    await page.getByRole("navigation", { name: "Pages" }).getByRole("link", { name: "Guide" }).click();
    await expect(page).toHaveURL(/\/guide$/);
    await expect(page.getByRole("navigation", { name: "Pages" }).getByRole("link", { name: "Guide" })).toHaveAttribute("aria-current", "page");
  });

  test("shows each step's screenshot in the device's theme, and in the theme the footer chooses", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/guide");
    expect(await shownShots(page)).toEqual(Array(7).fill("light"));
    await page.emulateMedia({ colorScheme: "dark" });
    expect(await shownShots(page)).toEqual(Array(7).fill("dark"));
    await page.emulateMedia({ colorScheme: "dark" });
    await page.getByRole("radio", { name: "Light" }).check();
    expect(await shownShots(page)).toEqual(Array(7).fill("light"));
    await page.getByRole("radio", { name: "Device" }).check();
  });

  test("its contents jump to each step and part", async ({ page }) => {
    await page.goto("/guide");
    const contents = page.getByRole("navigation", { name: "On this page" });
    await contents.getByRole("link", { name: "Trade through the trade box" }).click();
    await expect(page).toHaveURL(/#trade$/);
    await expect(page.getByRole("heading", { name: /Trade through the trade box/ })).toBeInViewport();
    await contents.getByRole("link", { name: "Words you will meet" }).click();
    await expect(page.getByRole("heading", { name: "Words you will meet" })).toBeInViewport();
  });

  test("every link on it and on the welcome opens a page of Aviary's that exists, or leaves for the place it names", async ({ page, request }) => {
    const links = new Set<string>();
    for (const path of ["/", "/guide"]) {
      await page.goto(path);
      const scope = path === "/" ? page.getByRole("region", { name: /^Aviary: / }) : page.getByRole("article");
      for (const href of await scope.locator("a[href]").evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).href))) links.add(href);
    }
    const own = [...links].filter((href) => new URL(href).origin === new URL(page.url()).origin && !new URL(href).hash);
    expect(own.length).toBeGreaterThan(8);
    for (const href of own) expect((await request.get(href)).status(), href).toBe(200);
    const away = [...links].filter((href) => new URL(href).origin !== new URL(page.url()).origin).map((href) => new URL(href).origin);
    expect(new Set(away)).toEqual(new Set(["https://github.com", "https://faucet.solana.com"]));
  });
});
