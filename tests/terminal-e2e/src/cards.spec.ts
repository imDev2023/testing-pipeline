// The strategy cards (#234; docs/spec/pipescope-screens.md, Strategy cards): every strategy Aviary
// lists shows its card on its strategy page and beside the trade box on its markets' pages (#263), the
// named ones a card of their own and the rest the generic card; each create form shows the card of the
// strategy it creates; and a contained token's home market shows the containment hook's card in its head.
// The whole list is walked once, at 1440 px in the light theme; the representative cards are
// checked and photographed at 1440, 390 and 360 px in both themes, under screenshots/<width>-<theme>/.
import { expect, type Locator, type Page, type TestInfo } from "@playwright/test";
import { test } from "./reader";
import { expectShell } from "./shell";
import { aviaryStrategyName } from "terminal-api/config";
import { API, OWN_ORIGINS, RPC_MODE } from "./target";

type Kind = "ours" | "theirs" | "generic";

/** Devnet's 13 strategies on 2026-11-28, each with the card it must show and, for a card of its own, a line of it. */
const STRATEGIES: Record<string, { kind: Kind; line?: RegExp }> = {
  J4sA9oSJKgJukRid3ZzuYppHtUT8gu1psW57J9xonW9t: { kind: "ours", line: /^A token against SOL or USDC on a constant-product curve, with a buy tax and a sell tax/ },
  BmXEmoN2PubGxDFae8BzxKZv4ZPaXULWYVGGLHsZg4V6: { kind: "ours", line: /^A token against SOL whose fees and trims build a buy wall/ },
  Ewbh5n8pSFuq1ebQkLajDEFjXbX44m3ngPxznfjH1KtG: { kind: "ours", line: /^A constant-product pool with open LP shares that lends part of its SOL or USDC side to Kamino/ },
  "9jd6k8HQkcU2jxe2AcTZVLDGccbo3S8Py6e6E6Aee7QP": { kind: "theirs", line: /^A constant-product pool of a quote token against a token X, plus a third token, BEAR/ },
  "4iXya1F7TozDVKnBCCjUL1pHe1xgneC2qqhVjW4rEFNo": { kind: "theirs", line: /^A token launchpad: each token is sold from a bonding curve priced in SOL/ },
  EZwLuZ8mSiBoeKtbHwQK4kxCqqj4JuureT1kHpTK3i6b: { kind: "theirs", line: /^A launch pool whose buy tax starts high and falls in a straight line/ },
  "4LHmX6x7xgB2eNeuRsuF3U3huhFoyfYeddRLzsBwzvPc": { kind: "theirs", line: /^A devnet demo launch curve whose fees build a treasury/ },
  "2TmcmquxnCB8AHoLmLJFYxZnVQdm9pREMEsmHqByQq7G": { kind: "theirs", line: /^A devnet demo launch curve where a buy that names a pack/ },
  "4scUVyL9JbLjvkppBk8PYNGRPMCQfp7ppdBFkthDYPLA": { kind: "theirs", line: /^A devnet demo launch curve: a fixed supply sold on a bonding curve/ },
  yRptCdde1du1JYR2DcNFtLC1fkp5Asd6rE3XSvZoUFx: { kind: "theirs", line: /^MetalLegBob's example strategy for Pipeline: a plain constant-product pool/ },
  ETrmUegraeyB7B6fXBfANmV7w9aEwM3wUEUzFHqo5zAb: { kind: "theirs", line: /^MetalLegBob's universal bonding curve for Pipeline: it launches a token on a curve/ },
  "4ajWF6Y3wsxXUbvvaEu7ZcA2RosB1YfaXcqot8kguwJD": { kind: "theirs", line: /^A pool whose source is not published, holding tokens that graduated from Pipeline UBC/ },
  // The time-gated single-use AMM example (#338), registered after the table was first written.
  Be4trfNGcoMLtGdskcGBR63N2GF1tVEncWDK11xegRXx: { kind: "ours", line: /^A token on a constant-product curve whose buys open at a set time for everyone at once/ },
  // The outside builder's strategy keeps the generic card: its metadata and source are gone.
  "9mAV3pMKXx67poy98jHizWM6TEeKJ5g48ZeD83xFa1UF": { kind: "generic" },
};

/**
 * A market of each strategy whose page the suite already reads, so the walk asks the RPC nothing the
 * recorded fixtures lack. The three strategies missing here (the perp curve, the launch curve and the
 * graduation pool) have no such market and are shown on their first listed market, whose head asked
 * the fixtures nothing unrecorded on 2026-11-28; a change to that page's reads shows up there first.
 */
const MARKETS: Record<string, string> = {
  J4sA9oSJKgJukRid3ZzuYppHtUT8gu1psW57J9xonW9t: "4oPAw2WtnusKZxW8aprTc1Ldk3MyhiQdBeRFmfGhFJ9c",
  BmXEmoN2PubGxDFae8BzxKZv4ZPaXULWYVGGLHsZg4V6: "7BctWoaSumdxkMBCXxMum59NV5CZJBvC33SCrcGa5CAK",
  Ewbh5n8pSFuq1ebQkLajDEFjXbX44m3ngPxznfjH1KtG: "AMJ4eVWMgqc9hZMmKDipbvwU6EQkmAvhUf4F42dNSDuu",
  "9jd6k8HQkcU2jxe2AcTZVLDGccbo3S8Py6e6E6Aee7QP": "FNdAWctSKcRJ5n2AzxpgbqSKxrJbYHLHq7SiRxwGBpGo",
  "4iXya1F7TozDVKnBCCjUL1pHe1xgneC2qqhVjW4rEFNo": "EdMom6pkDgCgXZFSmrEadPRnZDEyqbAg9xDVKrnusSQT",
  EZwLuZ8mSiBoeKtbHwQK4kxCqqj4JuureT1kHpTK3i6b: "AZ5m8DNBA4XqHjpnX6b9R8sQNaGguvk8pEjPdxE1dW1E",
  yRptCdde1du1JYR2DcNFtLC1fkp5Asd6rE3XSvZoUFx: "3nWkYTqgJCcMV4S4DMrF77ZF27KA58nQSyZnNiPTZabe",
  ETrmUegraeyB7B6fXBfANmV7w9aEwM3wUEUzFHqo5zAb: "DH7QCdTHGsjHcsm7SgXYRgdQvX34VT8oMQkFWVoCe3SQ",
  "9mAV3pMKXx67poy98jHizWM6TEeKJ5g48ZeD83xFa1UF": "ChLMN5jumUA3E9WBmoXUNma3SJk4sgUmWpzhAS2ifv69",
  "2TmcmquxnCB8AHoLmLJFYxZnVQdm9pREMEsmHqByQq7G": "CmDa9bCsmeDHNUp2KYv9DEGMA2nhQcxCkwQoZ7GfagVh",
};

const GENERIC_LINE = /^Aviary has no card for this strategy yet\./;
const CONTAINED_MARKET = "6eqVrhnojqZpW9bZCpYYYRUnxuNUeStTXinNuA6f4yQ3";

/** A reader address of its own for one strategy's pages in the walk, in the test range the per-test readers use (198.19.0.0/16). */
function strategyReader(program: string): string {
  let hash = 0x811c9dc5;
  for (const char of `cards-walk/${program}`) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0;
  return `198.19.${(hash >>> 8) & 0xff}.${hash & 0xff}`;
}

/** The card a strategy must show: its own, or the generic one for any strategy not in the table. */
const expected = (program: string) => STRATEGIES[program] ?? { kind: "generic" as const };

/** The card panel on a strategy page or above a create form. */
const cardPanel = (page: Page) => page.getByRole("region", { name: "What this strategy is" });

const SECTIONS = ["What it does", "Price and fees", "Who it is for", "What to watch for", "Who can still change it"];

/**
 * Checks a card, a panel or a head's, against what its strategy must show. A panel shows its sections
 * and what Aviary measured as tabs (#264), each opened in turn; a head's are under its toggle. On a
 * strategy page the card's summary line leads the page's summary card instead (`summaryIn`).
 */
async function expectCard(card: Locator, program: string, place: "panel" | "head", summaryIn: Locator = card) {
  const { kind, line } = expected(program);
  await expect(card).toHaveAttribute("data-card", kind);
  if (kind === "generic") await expect(card.getByText(GENERIC_LINE)).toBeVisible();
  else await expect(summaryIn.getByText(line!)).toBeVisible();
  if (place === "head") await card.locator("summary").click();
  const tabs = card.getByRole("tab");
  if (place === "panel" && kind !== "generic") {
    await expect(tabs).toHaveText([...SECTIONS, "What Aviary measured"]);
    for (const part of SECTIONS) {
      await card.getByRole("tab", { name: part, exact: true }).click();
      await expect(card.getByRole("tabpanel").getByRole("listitem").first()).toBeVisible();
    }
    await card.getByRole("tab", { name: "What Aviary measured" }).click();
  } else {
    if (kind !== "generic") for (const part of SECTIONS) await expect(card.getByRole("heading", { name: part, exact: true })).toBeVisible();
    await expect(card.getByRole("heading", { name: "What Aviary measured" })).toBeVisible();
  }
  await expect(card.getByText(/^(Upgradeable by |Frozen: |Who can upgrade it is not read yet)/)).toBeVisible();
  await expect(card.getByText(/^(Canary's latest run, on |Canary has not run)/)).toBeVisible();
  if (kind === "theirs") {
    await expect(card.getByText(/^Not ours: Aviary's reading, from the sources below as checked on \d{1,2} [A-Z][a-z]{2} \d{4}/)).toBeVisible();
    await expect(card.getByRole("heading", { name: "Checked against" })).toBeVisible();
    expect(await card.getByRole("link").count()).toBeGreaterThan(0);
  }
  if (kind === "ours") await expect(card.getByRole("link", { name: "Aviary's decision register" })).toBeVisible();
}

/** A strategy page's summary card, which leads with its card's summary line (#264). */
const summaryCard = (page: Page) => page.getByRole("main").locator("header[data-card]");

/** The strategy's card on a market page, beside the trade box (#263). */
const marketCardBox = (page: Page) => page.getByRole("main").locator("section[aria-labelledby='market-strategy']");
const headCard = (page: Page) => marketCardBox(page).locator("[data-card]");

async function shoot(page: Page, testInfo: TestInfo, target: Locator, name: string) {
  const path = `${import.meta.dirname}/../screenshots/${testInfo.project.name}/${name}.png`;
  await page.evaluate(() => document.fonts.ready);
  const body = await target.screenshot({ path, animations: "disabled" });
  await testInfo.attach(name, { body, contentType: "image/png" });
}

test("every strategy Aviary lists shows its card on its strategy page and beside its markets' trade boxes", async ({ page, request }, testInfo) => {
  test.skip(testInfo.project.name !== "1440-light", "the whole list is walked once; the other widths and themes check the representative cards");
  test.setTimeout(10 * 60_000);
  const { strategies } = (await (await request.get(`${API}/v1/strategies`)).json()) as { strategies: { program: string; name: string | null }[] };
  // On the recorded fixtures, devnet's list as of 2026-11-28: every strategy is in the table and every
  // named one has a card of its own. On live devnet anyone may register another strategy since, which
  // must show the generic card until it has one.
  if (RPC_MODE === "fixtures")
    for (const { program, name } of strategies) {
      expect(STRATEGIES[program], `${name ?? "an unnamed strategy"} (${program}) is not in the table`).toBeDefined();
      if (name) expect(expected(program).kind, `${name} (${program})`).not.toBe("generic");
    }
  for (const { program, name: own } of strategies) {
    // Each strategy's pages read as a reader of their own: one address for the whole walk outruns the API's
    // per-reader limit once live devnet lists more strategies than the recorded 13 (#376's local run).
    await page.setExtraHTTPHeaders({ "cf-connecting-ip": strategyReader(program) });
    await page.goto(`/strategies/${program}`);
    await expectCard(cardPanel(page), program, "panel", summaryCard(page));
    // A strategy with a card of its own is never listed by its address alone (#275): it has the name its
    // metadata gives or the one Aviary takes from a published source (PIPESCOPE-208), which heads its page
    // and titles its tab; only a strategy with neither a card nor a name is headed "Strategy".
    if (expected(program).kind !== "generic") {
      const name = own ?? aviaryStrategyName(program);
      expect(name, `${program} has a card but no name`).toBeTruthy();
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(name!);
      await expect(page).toHaveTitle(`${name} (${program.slice(0, 4)}...${program.slice(-4)}) · Aviary`);
    }
    const market = MARKETS[program] ?? ((await (await request.get(`${API}/v1/markets?strategy=${program}&limit=1`)).json()) as { markets: { address: string }[] }).markets[0]?.address;
    if (!market) continue;
    await page.goto(`/markets/${market}`);
    await expectCard(headCard(page), program, "head");
  }
});

test("each create form shows the card of the strategy it creates", async ({ page, request }, testInfo) => {
  test.skip(testInfo.project.name !== "1440-light", "checked once; the representative create form is photographed at every width");
  const { strategies } = (await (await request.get(`${API}/v1/strategies`)).json()) as { strategies: { program: string; create_form: boolean }[] };
  // On CI's recorded fixtures, the lending AMM's own create form reads a Kamino reserve the recording
  // never asked for; its card is checked on the devnet run instead.
  const creatable = strategies.filter((s) => s.create_form && !(RPC_MODE === "fixtures" && s.program === "Ewbh5n8pSFuq1ebQkLajDEFjXbX44m3ngPxznfjH1KtG"));
  expect(creatable.length).toBeGreaterThan(0);
  for (const { program } of creatable) {
    await page.goto(`/create?strategy=${program}`);
    const card = cardPanel(page);
    await expectCard(card, program, "panel");
    // Above the form it creates.
    const form = page.getByRole("region", { name: /^(The create form|Launch a tax market)$/ }).first();
    await expect(form).toBeVisible();
    expect((await card.boundingBox())!.y).toBeLessThan((await form.boundingBox())!.y);
  }
});

/** The representative cards, checked and photographed at every width and theme. */
const SHOTS: { name: string; path: string; program: string; target: (page: Page) => Locator; place: "panel" | "head" }[] = [
  { name: "card-strategy-ours", path: "/strategies/J4sA9oSJKgJukRid3ZzuYppHtUT8gu1psW57J9xonW9t", program: "J4sA9oSJKgJukRid3ZzuYppHtUT8gu1psW57J9xonW9t", target: cardPanel, place: "panel" },
  { name: "card-strategy-theirs", path: "/strategies/EZwLuZ8mSiBoeKtbHwQK4kxCqqj4JuureT1kHpTK3i6b", program: "EZwLuZ8mSiBoeKtbHwQK4kxCqqj4JuureT1kHpTK3i6b", target: cardPanel, place: "panel" },
  { name: "card-strategy-generic", path: "/strategies/9mAV3pMKXx67poy98jHizWM6TEeKJ5g48ZeD83xFa1UF", program: "9mAV3pMKXx67poy98jHizWM6TEeKJ5g48ZeD83xFa1UF", target: cardPanel, place: "panel" },
  { name: "card-market-head", path: "/markets/7BctWoaSumdxkMBCXxMum59NV5CZJBvC33SCrcGa5CAK", program: "BmXEmoN2PubGxDFae8BzxKZv4ZPaXULWYVGGLHsZg4V6", target: headCard, place: "head" },
  { name: "card-create-form", path: "/create?strategy=9jd6k8HQkcU2jxe2AcTZVLDGccbo3S8Py6e6E6Aee7QP", program: "9jd6k8HQkcU2jxe2AcTZVLDGccbo3S8Py6e6E6Aee7QP", target: cardPanel, place: "panel" },
];

for (const { name, path, program, target, place } of SHOTS) {
  test(`${name}: the card reads, fits the window and keeps to the shell`, async ({ page }, testInfo) => {
    const requested: string[] = [];
    page.on("request", (r) => requested.push(r.url()));
    await page.goto(path);
    await expectCard(target(page), program, place, path.startsWith("/strategies/") ? summaryCard(page) : target(page));
    await page.waitForLoadState("networkidle");
    await expectShell(page, requested, OWN_ORIGINS);
    await shoot(page, testInfo, place === "head" ? marketCardBox(page) : target(page), name);
  });
}

test("a contained token's home market shows the containment hook's card under its head, and the tax AMM's beside the trade box", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "1440-light" && testInfo.project.name !== "390-dark", "checked at one desktop and one phone width");
  await page.goto(`/markets/${CONTAINED_MARKET}`);
  await expect(headCard(page)).toHaveAttribute("data-card", "ours");
  // Under the head since #398, in the market's overview beside the trade box.
  const hook = page.locator("[data-market-overview] [data-card]");
  await expect(hook).toHaveCount(1);
  await expect(hook.getByText(/^Not a strategy but a transfer hook: it keeps a newly launched token inside its one tax AMM home market/)).toBeVisible();
  await hook.locator("summary").click();
  await expect(hook.getByRole("heading", { name: "What Aviary measured" })).toHaveCount(0);
  await shoot(page, testInfo, hook, "card-market-contained");
});
