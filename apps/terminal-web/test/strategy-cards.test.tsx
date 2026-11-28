// The strategy cards (#234; docs/spec/pipescope-screens.md, Strategy cards): one content module
// keyed by program address, a specific card for each strategy Aviary has read well enough, and the
// generic card for any other, rendered as the pages render them.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { StrategyCard } from "@/components/strategy/StrategyCard";
import { BUY_WALL_BOUNDS, CARD_SECTIONS, cardFor, STRATEGY_CARDS } from "@/content/strategyCards";

const repo = (path: string) => readFileSync(fileURLToPath(new URL(`../../../${path}`, import.meta.url)), "utf8");

const TAX_AMM = "J4sA9oSJKgJukRid3ZzuYppHtUT8gu1psW57J9xonW9t";
const UNKNOWN = "11111111111111111111111111111111";

/** The text of rendered markup, its entities read back. */
const textOf = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replaceAll("&#x27;", "'").replaceAll("&quot;", '"').replaceAll("&amp;", "&");

describe("the content module", () => {
  it("gives the tax AMM its own card, ours, naming the decisions that set its numbers", () => {
    const card = cardFor(TAX_AMM);
    expect(card.kind).toBe("ours");
    if (card.kind !== "ours") return;
    expect(card.decisions).toContain("TAX-03");
    expect(card.does.join(" ")).toMatch(/tax/i);
  });

  it("falls back to the generic card for a program it has no card for", () => {
    expect(cardFor(UNKNOWN).kind).toBe("generic");
  });
});

describe("every card", () => {
  const cards = Object.entries(STRATEGY_CARDS);
  const register = repo("docs/decisions.md");

  it("answers all five questions, each in at least one sentence, under a one-line summary", () => {
    for (const [program, card] of cards) {
      if (card.kind === "generic") throw new Error(`${program} is keyed to the generic card`);
      expect(card.summary, program).toMatch(/\.$/);
      for (const { key } of CARD_SECTIONS) {
        expect(card[key].length, `${program} ${key}`).toBeGreaterThan(0);
        for (const line of card[key]) expect(line, `${program} ${key}`).toMatch(/^[A-Z0-9].*\.$/);
      }
    }
  });

  it("names, on each of ours, only decisions that are in the register", () => {
    for (const [program, card] of cards) {
      if (card.kind !== "ours") continue;
      expect(card.decisions.length, program).toBeGreaterThan(0);
      for (const id of card.decisions) expect(register, `${program} names ${id}`).toMatch(new RegExp(`^### ${id}: `, "m"));
    }
  });

  it("names, on each third-party one, the https sources it was checked against and the day", () => {
    for (const [program, card] of cards) {
      if (card.kind !== "theirs") continue;
      expect(card.sources.length, program).toBeGreaterThan(0);
      for (const s of card.sources) expect(s.href, program).toMatch(/^https:\/\//);
      expect(card.checked, program).toMatch(/^\d{1,2} [A-Z][a-z]{2} 20\d\d$/);
    }
  });

  it("keeps the buy wall AMM's bounds as its program's config.rs sets them", () => {
    const config = repo("programs/buy-wall-amm/src/config.rs");
    const constant = (name: string) => Number(new RegExp(`pub const ${name}: u16 = ([\\d_]+);`).exec(config)?.[1]?.replaceAll("_", ""));
    expect(BUY_WALL_BOUNDS).toEqual({ minFeeBps: constant("MIN_FEE_BPS"), maxFeeBps: constant("MAX_FEE_BPS"), maxRewardShareBps: constant("MAX_REWARD_SHARE_BPS") });
  });
});

describe("the card on a page", () => {
  it("shows the generic card's honest line, with no invented detail", () => {
    const text = textOf(renderToStaticMarkup(<StrategyCard program={UNKNOWN} facts={null} />));
    expect(text).toContain("Aviary has no card for this strategy yet");
    expect(text).not.toMatch(/constant.product|bonding curve|tax/i);
  });

  it("shows on the generic card what Canary's latest run saw and who can upgrade the program", () => {
    const facts = {
      upgrade_authority: "2yJJsmhvs2SBsKVtiKCG4wBJNoTH67aRNMhSwkupvUHZ",
      flags: ["upgradeable", "metadata-unreachable"],
      canary: { run_at: "2026-11-28T15:10:35.000Z", markets: 34, stranded: 28, ordinary: { min_ppm: 967_804, max_ppm: 989_205, amount_words: "0.01 SOL" } },
    };
    const text = textOf(renderToStaticMarkup(<StrategyCard program={UNKNOWN} facts={facts} />));
    expect(text).toContain("Upgradeable by 2yJJ...vUHZ : that key can replace its code at any time.");
    expect(text).toContain("On the markets that trade, a 0.01 SOL buy sold straight back returned 96.8% to 98.9%.");
    expect(text).toContain("28 of 34 cannot be read by the current version, so they cannot be traded.");
    expect(text).toContain("Canary detects; it cannot prove a strategy safe.");
  });

  it("says so when Canary has not run and the program is frozen", () => {
    const text = textOf(renderToStaticMarkup(<StrategyCard program={UNKNOWN} facts={{ upgrade_authority: null, flags: ["frozen"], canary: null }} />));
    expect(text).toContain("Frozen: nobody can replace its code.");
    expect(text).toContain("Canary has not run on this strategy's current version yet.");
  });
});
