// The guide to choosing a strategy (#266; docs/spec/pipescope-screens.md, "Choosing a strategy"): every
// strategy the feed lists has its section, its instructions and its row in the comparison, checked
// against the strategies the API lists, so a strategy registered without a guide entry fails here on
// the recorded fixtures and shows the generic section on live devnet; the questions lead to the
// strategies that fit; and the header's Guide, the how-to guide, Create market's chooser and every
// strategy page link to it. Run by the `guide` project, at 1440 px in the light theme; the page at
// every width and in both themes is in pages.spec.ts.
import { expect, type Page } from "@playwright/test";
import { test } from "./reader";
import { API, RPC_MODE } from "./target";

/**
 * Devnet's 13 strategies on 2026-11-29 and those registered since, each with its section's anchor, or `generic` for the one Aviary
 * has no reading of: the outside builder's, whose metadata and source are gone (#234).
 */
const SECTIONS: Record<string, string> = {
  J4sA9oSJKgJukRid3ZzuYppHtUT8gu1psW57J9xonW9t: "aviary-tax-amm",
  BmXEmoN2PubGxDFae8BzxKZv4ZPaXULWYVGGLHsZg4V6: "aviary-buy-wall-amm",
  Ewbh5n8pSFuq1ebQkLajDEFjXbX44m3ngPxznfjH1KtG: "aviary-lending-amm",
  "9jd6k8HQkcU2jxe2AcTZVLDGccbo3S8Py6e6E6Aee7QP": "counterflow",
  "4iXya1F7TozDVKnBCCjUL1pHe1xgneC2qqhVjW4rEFNo": "pipeup-launchpad",
  EZwLuZ8mSiBoeKtbHwQK4kxCqqj4JuureT1kHpTK3i6b: "sniper-tax-launch",
  "4LHmX6x7xgB2eNeuRsuF3U3huhFoyfYeddRLzsBwzvPc": "perp-backed-launch-curve",
  "2TmcmquxnCB8AHoLmLJFYxZnVQdm9pREMEsmHqByQq7G": "gacha-launch-curve",
  "4scUVyL9JbLjvkppBk8PYNGRPMCQfp7ppdBFkthDYPLA": "launch-curve",
  yRptCdde1du1JYR2DcNFtLC1fkp5Asd6rE3XSvZoUFx: "pipeline-example-pool",
  ETrmUegraeyB7B6fXBfANmV7w9aEwM3wUEUzFHqo5zAb: "pipeline-ubc",
  "4ajWF6Y3wsxXUbvvaEu7ZcA2RosB1YfaXcqot8kguwJD": "graduation-pool",
  "9mAV3pMKXx67poy98jHizWM6TEeKJ5g48ZeD83xFa1UF": "generic",
  // Registered on devnet by #338 (2026-12-10), after the recorded fixtures were taken.
  Be4trfNGcoMLtGdskcGBR63N2GF1tVEncWDK11xegRXx: "aviary-single-use-time-gated",
};

/** A strategy's section anchor: its own, or the generic one made from its address for any strategy not in the table. */
const anchorOf = (program: string) => (SECTIONS[program] && SECTIONS[program] !== "generic" ? SECTIONS[program] : `strategy-${program}`);
const isGeneric = (program: string) => (SECTIONS[program] ?? "generic") === "generic";

type Listed = { program: string; name: string | null; create_form: boolean };
async function listed(request: Page["request"]): Promise<Listed[]> {
  return ((await (await request.get(`${API}/v1/strategies`)).json()) as { strategies: Listed[] }).strategies;
}

const PATH = "/guide/strategies";

test("every strategy the API lists has its section, its instructions and its row in the comparison", async ({ page }) => {
  const strategies = await listed(page.request);
  expect(strategies.length).toBeGreaterThan(0);
  // On the recorded fixtures, devnet's list as of 2026-11-29: a strategy missing from the table was
  // registered since, and needs its guide entry (src/content/strategyGuide.ts) and its line here.
  // On live devnet anyone may register another strategy, which must show the generic section until it has one.
  if (RPC_MODE === "fixtures") for (const { program, name } of strategies) expect(SECTIONS[program], `${name ?? "an unnamed strategy"} (${program}) has no guide entry`).toBeDefined();

  await page.goto(PATH);
  await expect(page.getByRole("heading", { level: 1, name: "Choose a strategy" })).toBeVisible();
  const rows = page.getByRole("region", { name: "Side by side" }).locator("tbody tr");
  await expect(rows).toHaveCount(strategies.length);
  for (const { program } of strategies) {
    const row = page.locator(`tbody tr[data-program="${program}"]`);
    await expect(row, program).toHaveAttribute("data-guide", isGeneric(program) ? "generic" : "own");
    // Eight cells, the strategy's name first, each saying something.
    await expect(row.locator("th, td")).toHaveCount(8);
    for (const cell of await row.locator("th, td").all()) await expect(cell, program).not.toBeEmpty();

    const section = page.locator(`section#${anchorOf(program)}`);
    await expect(section, program).toHaveAttribute("data-guide", isGeneric(program) ? "generic" : "own");
    for (const part of ["Make a market", "Trade it", "Its own actions", "What it costs", "Who can still change it", "What Canary measured"]) await expect(section.getByRole("heading", { name: part, exact: true }), `${program} ${part}`).toBeVisible();
    await expect(section.getByText(/^Pipeline's router takes \d+(\.\d+)?% of every swap\.$/)).toBeVisible();
    await expect(section.getByRole("link", { name: "Its strategy page" })).toHaveAttribute("href", `/strategies/${program}`);
    if (isGeneric(program)) await expect(section.getByText(/^Aviary has no card for this strategy yet\./)).toBeVisible();
    else for (const part of ["How a market works", "What to watch for"]) await expect(section.getByRole("heading", { name: part, exact: true }), `${program} ${part}`).toBeVisible();
  }
  // The comparison sits inside the page: nothing scrolls sideways at desktop width.
  const frame = page.getByRole("region", { name: "Side by side" }).locator("table").locator("xpath=..");
  expect(await frame.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
});

test("a question leads to the strategies that fit, and its link opens that strategy's section", async ({ page }) => {
  await page.goto(PATH);
  const short = page.getByRole("region", { name: "Do you want a way to short a token?" });
  await expect(short.getByText(/^Buying Short X, its BEAR token, is a short on X/)).toBeVisible();
  await short.getByRole("link", { name: "Counterflow" }).click();
  await expect(page).toHaveURL(/#counterflow$/);
  await expect(page.getByRole("region", { name: "Counterflow" }).getByRole("heading", { level: 3, name: "Counterflow" })).toBeInViewport();

  const tax = page.getByRole("region", { name: "Do you want a tax on your token's trading, paid to wallets you name?" });
  await tax.getByRole("link", { name: "Aviary Tax AMM" }).click();
  await expect(page).toHaveURL(/#aviary-tax-amm$/);
});

test("each strategy page links to its own section, and the link opens it", async ({ page }) => {
  const strategies = await listed(page.request);
  for (const { program } of strategies) {
    await page.goto(`/strategies/${program}`);
    const link = page.getByRole("link", { name: "How it compares with the other strategies, in the guide to choosing one" });
    await expect(link, program).toHaveAttribute("href", `${PATH}#${anchorOf(program)}`);
  }
  // One followed through: the section is in view.
  await page.goto("/strategies/BmXEmoN2PubGxDFae8BzxKZv4ZPaXULWYVGGLHsZg4V6");
  await page.getByRole("link", { name: "How it compares with the other strategies, in the guide to choosing one" }).click();
  await expect(page).toHaveURL(/\/guide\/strategies#aviary-buy-wall-amm$/);
  await expect(page.locator("section#aviary-buy-wall-amm h3").first()).toBeInViewport();
});

test("Create market's chooser links the guide, and each strategy to its own section", async ({ page }) => {
  const strategies = await listed(page.request);
  await page.goto("/create");
  const chooser = page.getByRole("region", { name: "Choose a strategy" });
  await expect(chooser.getByRole("link", { name: "The guide to choosing a strategy" })).toHaveAttribute("href", PATH);
  const links = chooser.getByRole("link", { name: "How it compares" });
  await expect(links).toHaveCount(strategies.length);
  expect((await links.evaluateAll((all) => all.map((a) => a.getAttribute("href")))).sort()).toEqual(strategies.map((s) => `${PATH}#${anchorOf(s.program)}`).sort());
});

test("the header's Guide marks its section, and the how-to guide links here", async ({ page }) => {
  await page.goto(PATH);
  await expect(page.getByRole("navigation", { name: "Pages" }).getByRole("link", { name: "Guide" })).toHaveAttribute("aria-current", "location");
  await page.goto("/guide");
  await page.locator("#create").getByRole("link", { name: "Choose a strategy" }).first().click();
  await expect(page).toHaveURL(new RegExp(`${PATH}$`));
  await expect(page.getByRole("heading", { level: 1, name: "Choose a strategy" })).toBeVisible();
});

// The single-use AMM offering (#339, SINGLE-13): the guide's head leads on to it, and so does every page's footer.
test("the guide's head and the footer lead to the single-use AMM offering", async ({ page }) => {
  await page.goto(PATH);
  await page.locator("article > header").getByRole("link", { name: "Single-use AMMs" }).click();
  await expect(page).toHaveURL(/\/single-use$/);
  await expect(page.getByRole("heading", { level: 1, name: "Single-use AMMs" })).toBeVisible();
  await page.goto("/");
  await page.getByRole("contentinfo").getByRole("link", { name: "Single-use AMMs" }).click();
  await expect(page).toHaveURL(/\/single-use$/);
  await expect(page.getByRole("link", { name: "Message @Rare_Conviction on X" })).toHaveAttribute("target", "_blank");
});
