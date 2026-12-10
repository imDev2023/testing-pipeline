// The how-to guide (#233; docs/spec/pipescope-screens.md, "Welcome and guide"; PIPESCOPE-190): seven
// steps from a devnet wallet to the wallet page, each naming the page it happens on with a link and
// showing that page's screenshot in the reader's theme; the words a newcomer meets and the questions
// they ask; and the note for MetalLegBob and his peers, all from the one content module.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Guide } from "@/components/welcome/Guide";
import { DECISION_REGISTER_URL, GUIDE_DECISIONS, GUIDE_STEPS } from "@/content/guide";
import { SOL_FAUCET, WALLETS } from "@/content/devnet-help";
import { GUIDE_SHOTS } from "@/content/guide-shots";
import { CARD_LABELS, STRATEGY_CARDS } from "@/content/strategyCards";
import { StrategyCard } from "@/components/strategy/StrategyCard";
import { formatPrice, shortAddress } from "@/format";
import { FIRST_TRADE_MARKET, FIRST_TRADE_PAIR, KEEPER_JOBS_MARKET, KEEPER_JOBS_PAIR } from "@/content/guide-markets";
import { CANARY_ANCHOR, ROUTES } from "@/routes";

const html = () => renderToStaticMarkup(<Guide />);
const textOf = (markup: string) => markup.replace(/<[^>]+>/g, " ").replaceAll("&#x27;", "'").replaceAll("&quot;", '"').replace(/\s+/g, " ").replace(/ ([.,;:)])/g, "$1").trim();
/** The markup of one step, by its anchor. */
const stepMarkup = (id: string) => {
  const markup = html();
  const start = markup.indexOf(`id="${id}"`);
  expect(start).toBeGreaterThan(-1);
  const end = markup.indexOf("data-guide-step", markup.indexOf(">", start));
  return markup.slice(start, end === -1 ? undefined : end);
};
const PUBLIC = join(import.meta.dirname, "..", "public");

describe("the guide", () => {
  it("is one page with one heading and seven steps in the order a newcomer takes them", () => {
    const markup = html();
    expect(markup.match(/<h1[ >]/g)).toHaveLength(1);
    expect(GUIDE_STEPS.map((step) => step.id)).toEqual(["wallet", "browse", "canary", "trade", "create", "keeper", "wallet-page"]);
    expect(markup.match(/data-guide-step=""/g)).toHaveLength(7);
  });

  it("names the page each step happens on, linked", () => {
    const pages: Record<string, string> = { wallet: ROUTES.devnetHelp, browse: ROUTES.feed, canary: ROUTES.feed, trade: ROUTES.feed, create: ROUTES.create, keeper: ROUTES.keeper, "wallet-page": ROUTES.wallet };
    for (const [id, href] of Object.entries(pages)) {
      const step = stepMarkup(id);
      expect(textOf(step), id).toMatch(/\bOn: /);
      expect(step, id).toContain(`href="${href.replaceAll("&", "&amp;")}"`);
    }
  });

  it("shows Devnet help's own steps for each wallet and its faucet in the first step, written once in Devnet help's file", () => {
    const step = stepMarkup("wallet");
    const text = textOf(step);
    for (const wallet of WALLETS) {
      expect(text).toContain(wallet.name);
      for (const line of wallet.steps) expect(text).toContain(line);
    }
    expect(step).toContain(`href="${SOL_FAUCET.href}"`);
  });

  it("shows the five Canary outcomes, each with its shape and what it means", () => {
    const step = stepMarkup("canary");
    for (const outcome of ["fail", "warn", "pass", "not run", "noted"]) expect(step).toContain(`data-outcome="${outcome}"`);
    expect(step.match(/<svg/g)).toHaveLength(5);
    const text = textOf(step);
    expect(text).toMatch(/fail [^.]*ordinary trade/);
    expect(text).toMatch(/noted [^.]*does not judge/);
  });

  it("shows each step's screenshot in both themes, sized so it never moves the page, from files that exist, each opening at full size", () => {
    const shots = GUIDE_STEPS.flatMap((step) => [{ step, id: step.id, alt: step.shot.alt }, ...(step.shot.example ? [{ step, id: step.shot.example.id, alt: step.shot.example.alt }] : [])]);
    for (const { step, id, alt } of shots) {
      const markup = stepMarkup(step.id);
      for (const theme of ["light", "dark"] as const) {
        const src = `/guide/${id}-${theme}.webp`;
        expect(existsSync(join(PUBLIC, src)), src).toBe(true);
        const size = GUIDE_SHOTS[id]?.[theme];
        expect(size, src).toBeDefined();
        const img = markup.match(new RegExp(`<img[^>]*src="${src}"[^>]*>`))?.[0];
        expect(img, src).toBeDefined();
        expect(img).toContain(`width="${size!.width}"`);
        expect(img).toContain(`height="${size!.height}"`);
        // It opens its file at full size, for a phone that draws it small, and says which theme it is of.
        const link = markup.match(new RegExp(`<a href="${src}"[^>]*><img`))?.[0];
        expect(link, src).toBeDefined();
        expect(link).toContain(`data-theme-shot="${theme}"`);
      }
      // One description for the pair: the shot of the theme not shown is hidden from a screen reader too.
      expect(markup).toContain(`alt="${alt.replaceAll('"', "&quot;").replaceAll("'", "&#x27;")}"`);
    }
  });

  it("explains the words a newcomer meets, worded from the glossary", () => {
    const markup = html();
    const terms = markup.slice(markup.indexOf('id="words"'));
    const text = textOf(terms);
    for (const term of ["Pipeline", "MetalLegBob", "Router", "Strategy", "Market", "Mint", "Trust flags", "Slippage", "Home market", "Keeper job", "Canary", "Exit test", "Stranded market"]) expect(terms, term).toContain(`<dt>${term}</dt>`);
    expect(text).toContain("A market whose strategy's current version can no longer read its market state");
  });

  it("explains the subscript a small price is written with, by an example the pages' own formatter writes", () => {
    const markup = html();
    const text = textOf(markup.slice(markup.indexOf('id="words"'), markup.indexOf('id="questions"')));
    // The notation the newcomer test met: 0.0₅9006 on a market page, never explained.
    expect(formatPrice(0.000009006)).toBe("0.0₅9006");
    expect(text).toContain("0.0₅9006 is 0.000009006");
    expect(text).toMatch(/small 5 counts the zeros after the decimal point/);
  });

  it("names the strategy card's parts in the words the strategy page and the market page's head use", () => {
    const step = textOf(stepMarkup("browse"));
    const program = Object.keys(STRATEGY_CARDS)[0]!;
    const head = textOf(renderToStaticMarkup(<StrategyCard program={program} facts={null} place="head" />));
    const panel = textOf(renderToStaticMarkup(<StrategyCard program={program} facts={null} />));
    // The newcomer test met "opens the same card" here, where the market page's toggle reads otherwise.
    expect(step).not.toContain("opens the same card");
    expect(panel).toContain(CARD_LABELS.title);
    expect(step).toContain(CARD_LABELS.title);
    expect(head).toContain(CARD_LABELS.more);
    expect(step).toContain(`under ${CARD_LABELS.more}`);
    expect(textOf(renderToStaticMarkup(<StrategyCard program="11111111111111111111111111111111" facts={null} place="head" />))).toContain(CARD_LABELS.moreGeneric);
    expect(step).toContain(CARD_LABELS.moreGeneric);
  });

  it("names the markets it links the way their pages head them, by pair and strategy, never as a demo market", () => {
    // The newcomer test met "demo market", which no page says.
    expect(textOf(html())).not.toMatch(/demo market/i);
    const trade = stepMarkup("trade");
    expect(trade).toContain(`href="${ROUTES.market(FIRST_TRADE_MARKET)}"`);
    expect(textOf(trade)).toContain(`${shortAddress(FIRST_TRADE_PAIR.base)} / ${FIRST_TRADE_PAIR.quote}, a market of the Aviary Buy Wall AMM`);
    const keeper = stepMarkup("keeper");
    expect(keeper).toContain(`href="${ROUTES.market(KEEPER_JOBS_MARKET)}"`);
    expect(textOf(keeper)).toContain(`On: ${shortAddress(KEEPER_JOBS_PAIR.base)} / ${KEEPER_JOBS_PAIR.quote} (Aviary Tax AMM), Keeper`);
  });

  it("says where a market page keeps what Canary saw, far down it, and links straight to it", () => {
    const canary = stepMarkup("canary");
    // The newcomer test found the results far down the market page, with nothing saying where.
    expect(textOf(canary)).toMatch(/every result under What Canary saw, in the Canary's checks tab beneath the chart/);
    expect(canary).toContain(`href="${ROUTES.marketCanary(FIRST_TRADE_MARKET)}"`);
    expect(ROUTES.marketCanary(FIRST_TRADE_MARKET)).toBe(`${ROUTES.market(FIRST_TRADE_MARKET)}#${CANARY_ANCHOR}`);
    expect(stepMarkup("trade")).toContain(`href="${ROUTES.marketCanary(FIRST_TRADE_MARKET)}"`);
  });

  it("pictures Canary first on the market of the first trade, with a fail shown after it as an example, captioned", () => {
    const step = GUIDE_STEPS.find((s) => s.id === "canary")!;
    const markup = stepMarkup("canary");
    // The newcomer test met a 48.6% fail as the step's first picture.
    expect(step.shot.alt).toContain(`What Canary saw on ${shortAddress(FIRST_TRADE_PAIR.base)} / SOL`);
    expect(step.shot.alt).not.toMatch(/\bfail/);
    const example = step.shot.example!;
    expect(example.id).toBe("canary-fail");
    expect(example.alt).toMatch(/\bfail\b/);
    const figures = markup.match(/<figure[\s\S]*?<\/figure>/g) ?? [];
    expect(figures).toHaveLength(2);
    expect(figures[0]).toContain("/guide/canary-light.webp");
    expect(figures[1]).toContain("/guide/canary-fail-light.webp");
    expect(textOf(figures[1]!.match(/<figcaption[\s\S]*?<\/figcaption>/)?.[0] ?? "")).toBe(example.caption);
  });

  it("says what a second newcomer test met unsaid: the network fee, Canary's yellow mark, the folded passes, slots and wrapped SOL", () => {
    expect(textOf(stepMarkup("trade"))).toContain("The amount you type is everything that leaves your wallet, fees included, apart from Solana's own network fee, which the review shows before you sign.");
    const canary = textOf(stepMarkup("canary"));
    expect(canary).toContain("The small yellow square beside What Canary saw is Canary's mark, on every market, and not a warning.");
    expect(canary).toContain("The checks that passed sit folded under The checks that passed, and what Canary only noted; open it to see them, as the picture does.");
    const markup = html();
    const words = markup.slice(markup.indexOf('id="words"'), markup.indexOf('id="questions"'));
    expect(words).toContain("<dt>Slot</dt>");
    expect(words).toContain("<dt>Wrapped SOL</dt>");
  });

  it("answers a newcomer's questions without promising anything for mainnet", () => {
    const markup = html();
    const text = textOf(markup.slice(markup.indexOf('id="questions"')));
    expect(text).toMatch(/Does anything here cost real money\?/);
    expect(text).toMatch(/Is Aviary on mainnet\?/);
    // The one dead end a newcomer met in the newcomer test: a browser with no devnet wallet.
    expect(text).toMatch(/Connect wallet says no wallet was found\. What now\? Aviary lists only the wallets in your browser that can sign on devnet\./);
    expect(text).not.toMatch(/\b(will|soon|coming|later this)\b[^.]*mainnet/i);
  });

  it("ends with the note for MetalLegBob and his peers, linking the decision register and the repository", () => {
    const markup = html();
    const note = markup.slice(markup.indexOf('id="for-metallegbob"'));
    expect(textOf(note)).toContain("every choice in it is a default he may change");
    expect(note).toContain('href="https://github.com/imDev2023/testing-pipeline/blob/main/docs/decisions.md"');
    expect(note).toContain('href="https://github.com/imDev2023/testing-pipeline"');
  });

  it("names in its note, by ID, the decisions the welcome and the guide rest on, each linked to its heading in the register", () => {
    const register = readFileSync(join(import.meta.dirname, "..", "..", "..", "docs", "decisions.md"), "utf8");
    // GitHub's anchor for a heading: lower case, punctuation dropped, spaces as hyphens.
    const anchors = [...register.matchAll(/^### (.+)$/gm)].map((m) => m[1]!.toLowerCase().replace(/[^a-z0-9 -]/g, "").replaceAll(" ", "-"));
    const note = html().slice(html().indexOf('id="for-metallegbob"'));
    expect(GUIDE_DECISIONS.map((d) => d.id)).toEqual(["PIPESCOPE-189", "PIPESCOPE-190", "PIPESCOPE-191", "PIPESCOPE-192", "PIPESCOPE-193", "PIPESCOPE-197", "PIPESCOPE-198", "PIPESCOPE-199", "PIPESCOPE-200"]);
    for (const { id, anchor } of GUIDE_DECISIONS) {
      expect(anchors, id).toContain(anchor);
      expect(anchor.startsWith(id.toLowerCase())).toBe(true);
      expect(note).toContain(`href="${DECISION_REGISTER_URL}#${anchor}">${id}</a>`);
    }
  });

  it("lists every step and part in its contents, each linking to its anchor", () => {
    const markup = html();
    const nav = markup.match(/<nav[^>]*aria-label="On this page"[^>]*>[\s\S]*?<\/nav>/)?.[0] ?? "";
    for (const id of [...GUIDE_STEPS.map((step) => step.id), "words", "questions", "for-metallegbob"]) {
      expect(nav, id).toContain(`href="#${id}"`);
      expect(markup, id).toContain(`id="${id}"`);
    }
  });
});

describe("the guide's and the welcome's words", () => {
  it("use no em dash and no en dash", async () => {
    const content = await import("@/content/guide");
    const words = JSON.stringify(content);
    expect(words).not.toMatch(/[\u2013\u2014]/);
  });
});

// #401: Create market's "No token yet?" links this step, so it says how to make a devnet token, not only which tool.
describe("the guide's create step (#401)", () => {
  it("says how to make a devnet token with spl-token: create it, give the wallet an account, mint into it", () => {
    const step = GUIDE_STEPS.find((s) => s.id === "create");
    const text = step!.intro.map((runs) => runs.map((r) => (typeof r === "string" ? r : r.text)).join("")).join(" ");
    expect(text).toContain('"spl-token create-token --url devnet" makes one and prints its mint address');
    expect(text).toContain('"spl-token create-account <mint> --url devnet"');
    expect(text).toContain('"spl-token mint <mint> <amount> --url devnet"');
  });
});
