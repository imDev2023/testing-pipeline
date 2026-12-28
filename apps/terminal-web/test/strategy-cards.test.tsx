// The strategy cards (#234; docs/spec/pipescope-screens.md, Strategy cards): one content module
// keyed by program address, a specific card for each strategy Aviary has read well enough, and the
// generic card for any other, rendered as the pages render them.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { MarketContainment } from "terminal-api/containment";
import { canaryLine, StrategyCard } from "@/components/strategy/StrategyCard";
import { ContainmentCard } from "@/products/containment/ContainmentCard";
import { ContainmentLive } from "@/products/containment/live";
import { aviaryStrategyName } from "terminal-api/config";
import { BUY_WALL_BOUNDS, CARD_SECTIONS, cardFor, STRATEGY_CARDS, type Card } from "@/content/strategyCards";
import { MAX_FEE_BPS, SINGLE_USE_TIME_GATED_PROGRAM_ADDRESS } from "single-use-time-gated-scripts/client/index.ts";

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

  it("falls back to the generic card for a name an object inherits, never a stray function", () => {
    for (const name of ["constructor", "toString", "__proto__", "hasOwnProperty"]) expect(cardFor(name)).toEqual({ kind: "generic" });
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

// The buy wall AMM's card (#290): a newcomer met "IMD and Adam" with nothing saying who they are.
describe("the buy wall AMM's card", () => {
  const BUY_WALL_AMM = "BmXEmoN2PubGxDFae8BzxKZv4ZPaXULWYVGGLHsZg4V6";
  const card = cardFor(BUY_WALL_AMM);

  it("names IMD and Adam as the designers of Pool4 wherever it names them, and says the designer share goes to them", () => {
    if (card.kind !== "ours") throw new Error("the buy wall AMM has no card of ours");
    const lines = [card.summary, ...CARD_SECTIONS.flatMap(({ key }) => card[key])].filter((line) => line.includes("Adam"));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line).toMatch(/IMD and Adam, who designed Pool4/);
    expect(card.price.join(" ")).toMatch(/the designer share, goes to IMD and Adam, who designed Pool4/);
  });
});

const UBC = "ETrmUegraeyB7B6fXBfANmV7w9aEwM3wUEUzFHqo5zAb";
const GRADUATION_POOL = "4ajWF6Y3wsxXUbvvaEu7ZcA2RosB1YfaXcqot8kguwJD";
const EXAMPLE_POOL = "yRptCdde1du1JYR2DcNFtLC1fkp5Asd6rE3XSvZoUFx";
/** pipeline-ubc at version 1.5, which devnet runs since its upgrade of 27 Dec 2026 (#471). */
const UBC_COMMIT = "9182bd2ab76298ca2f50d6f26e82dfce0bf84450";
/** pipeline-ubc at version 1.3, which the two pools' cards were checked against on 16 Dec 2026 (#414). */
const UBC_13_COMMIT = "ec693445a06dc924f9835a67b8a9d9493df97a2b";
/** Pipeline's repository at 0.5.1, whose example pool answers `pipeline_check_seed` as devnet's does since 14 Dec 2026. */
const PIPELINE_COMMIT = "e36d40bfad239faca0c1e82db393b51e7d20564e";
const PERP_CURVE = "4LHmX6x7xgB2eNeuRsuF3U3huhFoyfYeddRLzsBwzvPc";
const GACHA_CURVE = "2TmcmquxnCB8AHoLmLJFYxZnVQdm9pREMEsmHqByQq7G";
const LAUNCH_CURVE = "4scUVyL9JbLjvkppBk8PYNGRPMCQfp7ppdBFkthDYPLA";

/** A third-party card, or a failed test. */
const theirs = (program: string) => {
  const card = cardFor(program);
  if (card.kind !== "theirs") throw new Error(`${program} has no third-party card`);
  return card;
};

/** Everything a card says, its summary and every section, as one string. */
const said = (card: Exclude<Card, { kind: "generic" }>) => [card.summary, ...CARD_SECTIONS.flatMap(({ key }) => card[key])].join(" ");

/** Words as #308 counts them (tests/terminal-e2e/src/wordCount.ts): whitespace-separated tokens holding a letter. */
const wordsIn = (text: string) => text.split(/\s+/).filter((t) => /\p{L}/u.test(t)).length;

/** A devnet transaction a card cites, by the start of its signature. */
const citesTx = (card: { sources: readonly { href: string }[] }, start: string) => card.sources.some((s) => s.href.startsWith(`https://explorer.solana.com/tx/${start}`));

// MetalLegBob's universal bonding curve, its graduation pool and Pipeline's example pool (#253): the
// curve's source is public (pipeline-ubc), so its card states the rules of the version devnet runs from
// its README and code at a named commit, and the refund, the graduations and the verifiable build as
// checked on devnet. The curve was upgraded to version 1.5 on 27 Dec 2026 (#471), the two pools last on
// 14 Dec 2026 (#414).
describe("the time-gated single-use AMM example's card", () => {
  const card = cardFor(SINGLE_USE_TIME_GATED_PROGRAM_ADDRESS);
  const words = card.kind === "ours" ? [card.summary, ...CARD_SECTIONS.flatMap(({ key }) => card[key])].join(" ") : "";

  it("is ours, named as its metadata names it, resting on the single-use decisions", () => {
    expect(card.kind).toBe("ours");
    if (card.kind !== "ours") return;
    const metadata = JSON.parse(repo("programs/single-use-time-gated/metadata.json")) as { name: string };
    expect(card.product).toBe(metadata.name);
    for (const id of ["SINGLE-07", "SINGLE-08", "SINGLE-09", "SINGLE-12", "SINGLE-26", "SINGLE-32"]) expect(card.decisions).toContain(id);
  });

  it("is written from its rule set: buys open at a set time and may close, sales never refused, the whole supply seeded and locked", () => {
    expect(words).toMatch(/buys open at a set time/i);
    expect(words).toMatch(/sales are never refused/i);
    expect(words).toMatch(/whole supply/i);
    expect(words).toMatch(/locked/i);
    expect(words).toMatch(/single-use AMM/);
  });

  it("reads its fee bound from the program's published constant", () => {
    expect(words).toContain(`${MAX_FEE_BPS / 100}%`);
  });
});

describe("Pipeline UBC's card", () => {
  const card = theirs(UBC);
  const text = said(card);

  it("names it, as MetalLegBob's universal bonding curve, checked again for version 1.5", () => {
    expect(card.title).toBe("Pipeline UBC, MetalLegBob's universal bonding curve");
    expect(card.checked).toBe("28 Dec 2026");
  });

  it("cites its README and its code at version 1.5's commit, and the upgrade to it", () => {
    const hrefs = card.sources.map((s) => s.href);
    expect(hrefs).toContain(`https://github.com/MetalLegBob/pipeline-ubc/blob/${UBC_COMMIT}/README.md`);
    expect(hrefs).toContain(`https://github.com/MetalLegBob/pipeline-ubc/blob/${UBC_COMMIT}/programs/bonding-curve/src/lib.rs`);
    expect(hrefs.some((h) => h.includes("1b566a5") || h.includes("ec69344") || h.includes("aa953c9"))).toBe(false);
    expect(card.sources.find((s) => s.href.includes("/tx/3yo9qeBf"))?.label).toMatch(/the upgrade to version 1\.5, on 27 Dec 2026/);
    expect(text).toMatch(/as it did to version 1\.5 on 27 Dec 2026/);
  });

  it("no longer calls it closed source or its fees unreadable", () => {
    expect(text).not.toMatch(/closed.source|not published|could not be read/i);
  });

  it("states its graduation rules: into any registered AMM that also answers pipeline_check_seed, asked at launch", () => {
    expect(text).toContain("pipeline_seed_liquidity and pipeline_check_seed");
    expect(text).toMatch(/every launch asks that AMM's pipeline_check_seed whether it would accept the seed, and fails if it would not/i);
    expect(text).toMatch(/opens at the curve's final price, or above it by any launch fees/);
    expect(text).toMatch(/by default Pipeline's example constant-product pool/);
    // Checked on devnet: a launch into the tax AMM, registered but without the check, refused.
    expect(citesTx(card, "11DpyGCb"), "the launch refused for its target").toBe(true);
  });

  it("states 1.4's two new refusals at launch, each refused on devnet: a pool too small for the price check, and a target that is a mint's transfer hook", () => {
    expect(text).toMatch(/fails if it would not, if the pool would be too small for the price check, or if the AMM is a mint's transfer-hook program/i);
    expect(card.sources.find((s) => s.href.includes("/tx/576fb1ZW"))?.label).toMatch(/PoolTooSmallForPriceCheck/);
    expect(card.sources.find((s) => s.href.includes("/tx/5oPU7P3Q"))?.label).toMatch(/TargetIsTransferHook/);
  });

  it("states that an existing token's launch can be cancelled before it opens, or past its deadline with nothing sold, its deposits going to the wallet its creator named (1.4, 1.5)", () => {
    expect(text).toMatch(/an existing token's launch can be cancelled for good until it opens, or past its deadline if it sold nothing, by the wallet its creator named, which takes every token in the curve/i);
    expect(citesTx(card, "4p5i8KTe"), "a launch cancelled on devnet").toBe(true);
  });

  it("states the graduation checks: the whole seed into vaults the new market holds, priced as it arrived", () => {
    expect(text).toMatch(/took the whole seed into vaults the new market holds/);
    expect(text).toMatch(/the price of what reached them/);
    expect(card.sources.some((s) => s.label.includes("a version 1.5 graduation")), "a graduation under version 1.5").toBe(true);
  });

  it("states the 3-day graduation window, the optional deadline and the refund at one rate, about the average price paid", () => {
    expect(text).toMatch(/not graduated within 3 days/);
    expect(text).toMatch(/optional deadline/);
    expect(text).toMatch(/one rate per token, about the average price paid/);
  });

  it("states that the creator allocation is locked until graduation and forfeited on refund, then unlocks or vests", () => {
    expect(text).toMatch(/locked until graduation and forfeited if the curve refunds; after graduation it unlocks at once or vests/);
  });

  it("warns that a creator may turn the price check off", () => {
    expect(text).toMatch(/turn the price check off/);
  });

  it("states the rule for an existing token, which a hook can still trap, no longer that its issuer keeps their powers", () => {
    expect(text).not.toMatch(/issuer keeps their powers|permanent delegate or freeze authority can drain or halt/);
    expect(text).toMatch(/an existing token launches only if nobody can mint, seize or freeze it and the curve holds its whole supply/i);
    expect(text).toMatch(/a transfer hook is allowed, and can refuse any transfer, even after graduation, when refunds are closed/);
    // Checked on devnet: a launch of a token whose freeze authority was kept, refused with UnsafeExistingMint.
    expect(citesTx(card, "5A4W3QFL"), "the existing-token launch refused").toBe(true);
    expect(card.sources.find((s) => s.href.includes("/tx/5A4W3QFL"))?.label).toMatch(/UnsafeExistingMint/);
  });

  it("warns that its curves launched before version 1.5 are stranded: no trade, graduation or refund (#471)", () => {
    expect(text).not.toMatch(/none of its markets could be traded/i);
    expect(text).toMatch(/Curves launched before version 1\.5, on 27 Dec 2026, can no longer be traded, graduated or redeemed/);
  });

  it("states the optional launch fee falling to 0, its proceeds going into the graduated pool, or staying in the curve for good past a deadline (1.5)", () => {
    expect(text).toMatch(/optional anti-sniper launch fee, at most 90%, falls in a straight line to 0/);
    expect(text).toMatch(/goes into the graduated pool, or the refunds after a missed graduation; at a missed deadline it stays in the curve for good/);
    expect(text).not.toMatch(/to its fee recipient/);
    expect(text).not.toMatch(/goes into the graduated pool, not to the creator/);
    // Checked on devnet: a first redemption after a deadline, which fixed the pool at the quote raised, its launch fees and a gift left out;
    // and under 1.5 a claim past a deadline that paid the gift and left the launch fees in the curve (#471).
    expect(citesTx(card, "58QKrPLn"), "the redemption after a deadline").toBe(true);
    expect(citesTx(card, "2PCKXqTy"), "the claim past a deadline under 1.5").toBe(true);
  });

  it("takes the fee and the default launch from its README's table", () => {
    expect(text).toMatch(/at most 5%, 0\.5% by default/);
    expect(text).toMatch(/793\.1 million of 1 billion tokens/);
    expect(text).toMatch(/85 SOL/);
  });

  it("gives the refund Aviary followed on devnet both ways, with both buys and both redemptions as sources", () => {
    expect(text).toMatch(/paid 0\.03 SOL got back 0\.0431 SOL, and one that paid 0\.05 SOL got back 0\.0361 SOL/);
    for (const sig of ["22G1XLje", "2YLGmp9c", "2AC4i8ZJ", "31YemxmF"]) expect(citesTx(card, sig), sig).toBe(true);
  });

  // Checked on 28 Dec 2026 (#471): solana-verify 0.5.2 of 9182bd2 with --arch v3, in the image its Cargo.toml
  // pins (Solana 4.3.0), gave executable hash 2eca495a..., the program hash of devnet's ETrmUeg....
  it("says whether the deployed program matches a verifiable build of version 1.5's commit: it does", () => {
    expect(text).toMatch(/Its source is published, at version 1\.5 \(commit 9182bd2\), and it is a verified build: building that commit as its README says gives the bytes devnet runs/);
    expect(text).not.toMatch(/not a verified build/);
  });

});

// #308's word budget (#414, #457): MetalLegBob's three cards, checked again for the upgrades of 14 Dec
// 2026 and the curve's of 19 Dec, say no more than they did before them, in their summary and sections and
// with their sources' labels, so a new version's rules replace sentences rather than add to them.
describe("MetalLegBob's three cards after their upgrades", () => {
  it.each([
    ["Pipeline UBC", UBC, 546, 671],
    ["Pipeline's example pool", EXAMPLE_POOL, 224, 264],
    ["the graduation pool", GRADUATION_POOL, 201, 276],
  ])("say no more words than before them: %s", (_, program, sections, withSources) => {
    const card = theirs(program);
    expect(wordsIn(said(card))).toBeLessThanOrEqual(sections);
    expect(wordsIn([said(card), ...card.sources.map((s) => s.label)].join(" "))).toBeLessThanOrEqual(withSources);
  });
});

describe("the graduation pool's card", () => {
  const card = theirs(GRADUATION_POOL);
  const text = said(card);

  it("names the curve it serves, and that its source is in neither public repository, at the commits devnet runs since 14 Dec 2026", () => {
    expect(card.title).toBe("the graduation pool of Pipeline UBC");
    expect(text).toMatch(/in neither pipeline-ubc nor Pipeline's repository/);
    expect(text).not.toMatch(/closed.source/i);
    const hrefs = card.sources.map((s) => s.href);
    expect(hrefs).toContain(`https://github.com/MetalLegBob/pipeline-ubc/tree/${UBC_13_COMMIT}`);
    expect(hrefs).toContain(`https://github.com/MetalLegBob/pipeline/tree/${PIPELINE_COMMIT}`);
    expect(card.checked).toBe("16 Dec 2026");
  });

  it("is listed as Pool4, the name its registered metadata link and its program's own errors give it (#275)", () => {
    expect(aviaryStrategyName(GRADUATION_POOL)).toBe("Pool4");
    expect(card.sources.some((s) => s.label.includes("with its metadata link")), "its registration, which carries the link").toBe(true);
    expect(card.sources.some((s) => s.label.includes('"Pool4 trades exact-in only"') && s.href.includes(GRADUATION_POOL)), "its program, whose error names it").toBe(true);
    expect(text).toMatch(/call it pool4/);
  });

  // Its upgrade of 14 Dec 2026 left every market readable that the one before had: those it cannot
  // read are the ones made before its upgrade of the evening of 8 Nov 2026 (Canary's run of 16 Dec).
  it("dates the upgrade that left its first markets unreadable, not its last", () => {
    expect(text).not.toMatch(/before its last upgrade/);
    expect(text).toMatch(/Its markets made before its upgrade on the evening of 8 Nov 2026 cannot be read by the current version/);
  });
});

describe("Pipeline's example pool's card", () => {
  const card = theirs(EXAMPLE_POOL);
  const text = said(card);

  it("says it is MetalLegBob's and Pipeline UBC's default graduation target, citing the README", () => {
    expect(card.title).toBe("MetalLegBob's example constant-product pool for Pipeline");
    expect(text).toMatch(/Pipeline UBC's default graduation target/);
    expect(card.sources.map((s) => s.href)).toContain(`https://github.com/MetalLegBob/pipeline-ubc/blob/${UBC_13_COMMIT}/README.md`);
    expect(card.checked).toBe("16 Dec 2026");
  });

  it("cites its source at Pipeline 0.5.1, with the pipeline_check_seed each launch into it asks", () => {
    const source = card.sources.find((s) => s.href === `https://github.com/MetalLegBob/pipeline/blob/${PIPELINE_COMMIT}/programs/test-strategy-cp/src/lib.rs`);
    expect(source?.label).toMatch(/at commit e36d40b, 0\.5\.1, with pipeline_check_seed/);
  });

  it("dates the upgrade that left its first markets unreadable, not its last", () => {
    expect(text).not.toMatch(/before its last upgrade/);
    expect(text).toMatch(/Its markets made on 7 Nov 2026 cannot be read by the current version/);
  });
});

describe("the third-party cards that say a source is not published", () => {
  it("are only those re-checked for a public repository, on 29 Nov 2026 and the graduation pool again on 16 Dec 2026", () => {
    const unpublished = Object.entries(STRATEGY_CARDS)
      .filter(([, card]) => card.kind !== "generic" && /not published|closed.source/i.test(said(card)))
      .map(([program]) => program);
    expect(unpublished.sort()).toEqual(["4iXya1F7TozDVKnBCCjUL1pHe1xgneC2qqhVjW4rEFNo", "9jd6k8HQkcU2jxe2AcTZVLDGccbo3S8Py6e6E6Aee7QP", GRADUATION_POOL].sort());
    for (const program of unpublished) expect(theirs(program).checked, program).toBe(program === GRADUATION_POOL ? "16 Dec 2026" : "29 Nov 2026");
  });
});

describe("a strategy's display name (PIPESCOPE-208)", () => {
  it("is the name its published source gives it, for a strategy whose card names that source", () => {
    expect(aviaryStrategyName(UBC)).toBe("Pipeline UBC");
    expect(aviaryStrategyName(EXAMPLE_POOL)).toBe("Pipeline's example constant-product pool");
    for (const program of [UBC, EXAMPLE_POOL]) expect(theirs(program).sources.some((s) => s.href.includes("github.com/MetalLegBob/pipeline-ubc")), program).toBe(true);
  });

  // Heisenburgirs' three devnet demo curves (#275): each the name its author's own metadata gives it,
  // which Pipeline's validator refuses, as the titles of Pipeline's PRs 1 to 3 name them too.
  it("is its author's own name for each of the three demo curves whose metadata fails Pipeline's validator, its card citing that metadata", () => {
    for (const [program, name, gist] of [
      [PERP_CURVE, "Perp-backed curve", "perp-curve.json"],
      [GACHA_CURVE, "Gacha curve", "gacha-curve.json"],
      [LAUNCH_CURVE, "Launch curve", "launch-curve.json"],
    ] as const) {
      expect(aviaryStrategyName(program)).toBe(name);
      expect(theirs(program).sources.some((s) => s.href.startsWith("https://gist.githubusercontent.com/Heisenburgirs/") && s.href.endsWith(gist)), program).toBe(true);
    }
  });

  it("is none for ours, whose metadata names them, and for one with no card", () => {
    expect(aviaryStrategyName(TAX_AMM)).toBeNull();
    expect(aviaryStrategyName(UNKNOWN)).toBeNull();
    expect(aviaryStrategyName("constructor")).toBeNull();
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
      canary: { run_at: "2026-11-28T15:10:35.000Z", markets: 34, stranded: 28, ordinary: { min_ppm: 967_804, max_ppm: 989_205, amount_words: "0.01 SOL", outcome: "pass" as const } },
    };
    const text = textOf(renderToStaticMarkup(<StrategyCard program={UNKNOWN} facts={facts} />));
    expect(text).toContain("Upgradeable by 2yJJ...vUHZ : that key can replace its code at any time.");
    expect(text).toContain("On the markets that trade, a 0.01 SOL buy sold straight back returned 96.7% to 98.9%.");
    expect(text).toContain("28 of 34 cannot be read by the current version, so they cannot be traded.");
    expect(text).toContain("Canary detects; it cannot prove a strategy safe.");
  });

  it("says so when Canary has not run and the program is frozen", () => {
    const text = textOf(renderToStaticMarkup(<StrategyCard program={UNKNOWN} facts={{ upgrade_authority: null, flags: ["frozen"], canary: null }} />));
    expect(text).toContain("Frozen: nobody can replace its code.");
    expect(text).toContain("Canary has not run on this strategy's current version yet.");
  });
});

describe("what Canary saw, in words", () => {
  const RUN = "2026-11-28T15:10:35.000Z";
  it("speaks of a strategy's one market as it", () => {
    expect(canaryLine({ run_at: RUN, markets: 1, stranded: 1, ordinary: null })).toBe(
      "Canary's latest run, on 28 Nov 2026, traded a private copy of its one market. It does not trade. It cannot be read by the current version, so it cannot be traded.",
    );
  });

  it("says when none of several markets can be read, and when one of them cannot", () => {
    expect(canaryLine({ run_at: RUN, markets: 3, stranded: 3, ordinary: null })).toContain("None of them trades. None of them can be read by the current version, so none can be traded.");
    expect(canaryLine({ run_at: RUN, markets: 3, stranded: 1, ordinary: { min_ppm: 980_000, max_ppm: 980_000, amount_words: "0.01 SOL", outcome: "pass" as const } })).toContain(
      "a 0.01 SOL buy sold straight back returned 98.0%. 1 of 3 cannot be read by the current version, so that market cannot be traded.",
    );
  });

  it("says one return, never a range from a value to itself, when both ends are written alike (#244)", () => {
    expect(canaryLine({ run_at: RUN, markets: 2, stranded: 0, ordinary: { min_ppm: 972_100, max_ppm: 972_960, amount_words: "0.01 SOL", outcome: "pass" as const } })).toContain("a 0.01 SOL buy sold straight back returned 97.2%.");
  });
});

describe("the containment hook's card in a market's head", () => {
  const live = (status: "contained" | "unlocked") => ({ contained: [{ status }] }) as unknown as MarketContainment;
  const html = (initial: MarketContainment | null) => textOf(renderToStaticMarkup(<ContainmentLive initial={initial}><ContainmentCard /></ContainmentLive>));

  it("shows while the page's containment has a token contained, with no measured lines", () => {
    const text = html(live("contained"));
    expect(text).toContain("Not a strategy but a transfer hook");
    expect(text).not.toContain("What Aviary measured");
  });

  it("is gone once the token is unlocked, or with no containment read", () => {
    expect(html(live("unlocked"))).toBe("");
    expect(html(null)).toBe("");
  });
});
