// The how-to guide (#233; docs/spec/pipescope-screens.md, "Welcome and guide"; PIPESCOPE-173): seven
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
import { ROUTES } from "@/routes";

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
    for (const step of GUIDE_STEPS) {
      const markup = stepMarkup(step.id);
      for (const theme of ["light", "dark"] as const) {
        const src = `/guide/${step.id}-${theme}.webp`;
        expect(existsSync(join(PUBLIC, src)), src).toBe(true);
        const size = GUIDE_SHOTS[step.id]?.[theme];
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
      expect(markup).toContain(`alt="${step.shot.alt.replaceAll('"', "&quot;").replaceAll("'", "&#x27;")}"`);
    }
  });

  it("explains the words a newcomer meets, worded from the glossary", () => {
    const markup = html();
    const terms = markup.slice(markup.indexOf('id="words"'));
    const text = textOf(terms);
    for (const term of ["Pipeline", "MetalLegBob", "Router", "Strategy", "Market", "Mint", "Trust flags", "Slippage", "Home market", "Keeper job", "Canary", "Exit test", "Stranded market"]) expect(terms, term).toContain(`<dt>${term}</dt>`);
    expect(text).toContain("A market whose strategy's current version can no longer read its market state");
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
    expect(GUIDE_DECISIONS.map((d) => d.id)).toEqual(["PIPESCOPE-172", "PIPESCOPE-173", "PIPESCOPE-174", "PIPESCOPE-175", "PIPESCOPE-176"]);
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
