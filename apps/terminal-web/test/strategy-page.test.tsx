// The strategy page in #261's card system (#264): a summary card with the strategy's key facts as a
// stat strip and chips, its card's sections as tabs, and what Canary saw as a count of its markets by
// the lead result each one's row shows. Every figure is one the page showed before, read from the
// same fields.
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CanaryRollup, type Strategy } from "terminal-api/contract";
import { StrategyCanary } from "@/components/strategy/StrategyCanary";
import { StrategyCard } from "@/components/strategy/StrategyCard";
import { StrategyFactList } from "@/components/facts/StrategyFactList";
import { StrategyFacts } from "@/components/strategy/StrategyFacts";
import { cardFor, STRATEGY_CARDS } from "@/content/strategyCards";
import { STATS, VERIFIED_BUILD } from "@/content/strategyPage";
import { strategyInitials, strategyStats } from "@/strategyStats";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));

const TAX_AMM = "J4sA9oSJKgJukRid3ZzuYppHtUT8gu1psW57J9xonW9t";

/** The text of rendered markup, its entities read back. */
const textOf = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replaceAll("&#x27;", "'").replaceAll("&quot;", '"').replaceAll("&amp;", "&").replace(/ ([.,;:])/g, "$1").trim();
const UNKNOWN = "11111111111111111111111111111111";
const VERIFIED = {
  repository: "https://github.com/imDev2023/testing-pipeline",
  commit: "410f4b39aba52151a86e2673211133279061b564",
  path: "programs/tax-amm",
  executable_sha256: "7891f0a9".padEnd(64, "0"),
  run_url: "https://github.com/imDev2023/testing-pipeline/actions/runs/123",
  verified_at: "2026-12-08T06:00:00.000Z",
};

const base: Strategy = {
  program: TAX_AMM,
  metadata_uri: "https://example.org/tax.json",
  fee_paid: "10000000",
  registered_at: "2026-11-20T02:38:00.000Z",
  registered_signature: null,
  market_count: 17,
  name: "Aviary Tax AMM",
  description: null,
  metadata: { status: "valid", uri: "https://example.org/tax.json", url: null, fetched_at: null, checked_at: null, errors: [], warnings: [], sha256: null, removed: null },
  create_form: true,
  flags: ["upgradeable"],
  upgrade_authority: "Gf8tqfAtmJ5Ve8o4ojJDG8wb6NgKqaKJPGXVqG4WsPe",
  current_version: { deploy_slot: 525_467_612, executable_sha256: "7891f0a9".padEnd(64, "0"), deployed_at: "2026-11-23T14:56:00.000Z" },
  verified_build: null,
  canary: { run_at: "2026-11-29T12:11:00.000Z", markets: 17, stranded: 0, ordinary: { min_ppm: 867_999, max_ppm: 916_400, amount_words: "0.01 SOL", outcome: "warn" as const } },
};

/** The API's fee rates (`GET /v1/fees`), as devnet's are. */
const RATES = { pipeline_fee_bps: 25, integrator_fee_bps: 50, fee_mints: [{ mint: "So11111111111111111111111111111111111111112", symbol: "SOL" }, { mint: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU", symbol: "USDC" }] };

/** The strip as a reader sees it: each stat's label, figure and note. */
const read = (strategy: Strategy, rates: typeof RATES | null = RATES) => strategyStats(strategy, cardFor(strategy.program), rates).map(({ label, figure, unit, note }) => [label, [figure, unit].filter(Boolean).join(" "), note]);

describe("the strategy page's stat strip", () => {
  it("leads with its markets, Canary's round trip, its stranded markets, its fees, its version and its build", () => {
    expect(read(base)).toEqual([
      ["Markets", "17", "registered 20 Nov 2026"],
      ["Canary round trip", "86.7 to 91.6%", "back, across its markets"],
      ["Stranded markets", "0", "none this version cannot read"],
      ["Fees", "0.25% to 10.75%", "Pipeline 0.25% + tax up to 10% + Aviary 0.5% when paying in SOL or USDC"],
      ["This version", "23 Nov 2026", "slot 525,467,612"],
      ["Verified build", "Not verified", "no build of its source matched"],
    ]);
  });

  it("says in words that no build of its source was verified, never a bare None (#290, #128)", () => {
    const build = read(base)[5]!;
    expect(build[1]).not.toBe("None");
    expect(build.slice(1)).toEqual([STATS.noBuild, STATS.noBuildNote]);
  });

  it("names a verified build's commit in the strip (#128)", () => {
    expect(read({ ...base, verified_build: VERIFIED })[5]).toEqual(["Verified build", "Verified", "built from commit 410f4b3"]);
  });

  it("says the same in the facts: a market's \"Its strategy\" and the strategy's program (#128)", () => {
    for (const render of [StrategyFactList, StrategyFacts]) {
      const text = textOf(renderToStaticMarkup(createElement(render, { strategy: { ...base, flag_facts: [] } })));
      expect(text).toContain(`Verified build ${VERIFIED_BUILD.noneFact}`);
    }
    expect(VERIFIED_BUILD.noneFact).toBe("Not verified: no build of its source matched");
  });

  it("names a verified build's repository and commit in the facts, the repository as the author's plain text and the build as Aviary's own run (#128)", () => {
    for (const render of [StrategyFactList, StrategyFacts]) {
      const html = renderToStaticMarkup(createElement(render, { strategy: { ...base, verified_build: VERIFIED, flag_facts: [] } }));
      expect(textOf(html)).toContain("Verified build github.com/imDev2023/testing-pipeline at commit 410f4b3 programs/tax-amm, Aviary's build");
      expect(html).toContain(`title="${VERIFIED.commit}"`);
      expect(html).toContain(`href="${VERIFIED.run_url}"`);
      expect(html).not.toContain(`href="${VERIFIED.repository}"`);
    }
  });

  it("says Canary has not run, and why a version or its date is missing, rather than show a figure it has not measured", () => {
    const stats = read({ ...base, canary: null, current_version: { deploy_slot: 1_000, executable_sha256: null, deployed_at: null } });
    expect(stats[1]).toEqual(["Canary round trip", "Not run", "Canary has not run on this version yet"]);
    expect(stats[2]).toEqual(["Stranded markets", "Not run", "Canary has not run on this version yet"]);
    expect(stats[4]).toEqual(["This version", "slot 1,000", "its deploy's date not found yet"]);
    expect(read({ ...base, current_version: null })[4]).toEqual(["This version", "Not read", "its program has not been read yet"]);
  });

  it("counts the markets its version cannot read, and says when none of them trades", () => {
    const stats = read({ ...base, canary: { run_at: base.canary!.run_at, markets: 4, stranded: 4, ordinary: null } });
    expect(stats[1]).toEqual(["Canary round trip", "None trades", "on the markets Canary ran"]);
    expect(stats[2]).toEqual(["Stranded markets", "4", "of 4 this version cannot read"]);
    expect(read({ ...base, canary: { ...base.canary!, markets: 1, ordinary: { min_ppm: 900_000, max_ppm: 900_000, amount_words: "100 tokens", outcome: "warn" as const } } })[1]).toEqual([
      "Canary round trip",
      "90.0%",
      "back, on its one market",
    ]);
  });

  it("gives a strategy with no card Pipeline's fee and Aviary's, and says its own is not read (#398)", () => {
    expect(read({ ...base, program: UNKNOWN })[3]).toEqual(["Fees", "0.25% to 0.75% + its own", "Pipeline 0.25% + the strategy's own fee, not read + Aviary 0.5% when paying in SOL or USDC"]);
  });

  it("adds up the same parts as a market's head: Pipeline's fee, the strategy's own and Aviary's (#398)", () => {
    expect(read({ ...base, program: "BmXEmoN2PubGxDFae8BzxKZv4ZPaXULWYVGGLHsZg4V6" })[3]).toEqual(["Fees", "0.5% to 3.75%", "Pipeline 0.25% + market fee 0.25% to 3% + Aviary 0.5% when paying in SOL or USDC"]);
  });

  it("says the fees were not read when the API's rates were not, rather than write a rate into the page", () => {
    expect(read(base, null)[3]).toEqual(["Fees", "Not read", "the fee rates could not be read"]);
  });
});

describe("every card's fees", () => {
  it("name the strategy's own fee, added to Pipeline's and Aviary's, and the hook, which is none, says it takes no fee", () => {
    for (const [program, card] of Object.entries(STRATEGY_CARDS)) {
      if (card.kind === "generic") continue;
      if (card.kind === "ours" && card.product === "containment hook") expect(card.fee.kind, program).toBe("none");
      else expect(read({ ...base, program })[3]![2], program).toMatch(/^Pipeline 0\.25% \+ \S.+ \+ Aviary 0\.5% when paying in SOL or USDC$/);
    }
  });
});

describe("the summary card's tile", () => {
  it("shows two letters from the strategy's name, past Aviary's own and the small words, or its address's first two", () => {
    expect(strategyInitials("Aviary Tax AMM", TAX_AMM)).toBe("TA");
    expect(strategyInitials("Pipeline's example constant-product pool", UNKNOWN)).toBe("PE");
    expect(strategyInitials("a launch curve (a devnet demo)", UNKNOWN)).toBe("LC");
    expect(strategyInitials("Counterflow", UNKNOWN)).toBe("CO");
    expect(strategyInitials(null, "9mAV3pMKXx67poy98jHizWM6TEeKJ5g48ZeD83xFa1UF")).toBe("9m");
    expect(strategyInitials("  ", "9mAV3pMKXx67poy98jHizWM6TEeKJ5g48ZeD83xFa1UF")).toBe("9m");
  });
});

describe("what Canary saw, at the side of the page", () => {
  const ANSWERS = JSON.parse(readFileSync(`${import.meta.dirname}/fixtures/canary-answers.json`, "utf8")) as Record<string, unknown>;
  const rollup = CanaryRollup.parse(ANSWERS.rollup_curve);
  const text = (canary: Parameters<typeof StrategyCanary>[0]["canary"], markets = 3) => textOf(renderToStaticMarkup(<StrategyCanary canary={canary} markets={markets} />));

  it("counts the markets Canary checked by the lead result each row shows, in words beside the bar, and links to every check", () => {
    const html = renderToStaticMarkup(<StrategyCanary canary={{ ok: true, value: rollup }} markets={34} />);
    const words = textOf(html);
    expect(words).toContain("3 of 34 markets checked");
    expect(words).toContain("Nothing flagged 0 Warn 1 Fail 1 Refuses every trade 1");
    expect(words).toContain("A 0.01 SOL buy sold straight back returned 98.2%. 1 of 3 cannot be read by this version. Canary detects; it cannot prove a strategy safe.");
    expect(html).toContain(`href="#canary-checks"`);
    expect(words).toContain(`See its ${Object.keys(rollup.checks).length} checks`);
    expect(words).toContain("23 Nov 2026, 22:49 UTC");
  });

  it("says why it has nothing to count: no version read, a failed read, no run yet, or tests pending after an upgrade", () => {
    expect(text(null)).toContain("Canary runs once this strategy's version has been read.");
    expect(text({ ok: false, message: "Aviary's API did not answer." })).toContain("Could not load what Canary saw. Aviary's API did not answer.");
    const none = { ...rollup, summary: null, leads: { checked: 0, nothing_flagged: 0, warn: 0, fail: 0, refuses: 0 } };
    expect(text({ ok: true, value: none })).toContain("Canary has not run on this version's markets yet.");
    expect(text({ ok: true, value: { ...none, upgrade: { deploy_slot: 1, upgraded_at: "2026-11-28T00:00:00.000Z" } } })).toContain("Canary has not run this new version's markets yet.");
  });
});

describe("a strategy's card as tabs", () => {
  const facts = { canary: base.canary, upgrade_authority: base.upgrade_authority, flags: base.flags };

  it("puts its five sections and what Aviary measured under one row of tabs, every part in the page and the first shown", () => {
    const html = renderToStaticMarkup(<StrategyCard program={TAX_AMM} facts={facts} />);
    const tabs = [...html.matchAll(/role="tab"[^>]*>([^<]+)</g)].map((m) => m[1]);
    expect(tabs).toEqual(["What it does", "Price and fees", "Who it is for", "What to watch for", "Who can still change it", "What Aviary measured"]);
    expect([...html.matchAll(/role="tabpanel"/g)]).toHaveLength(6);
    expect([...html.matchAll(/role="tabpanel"[^>]*hidden=""/g)]).toHaveLength(5);
    expect(textOf(html)).toContain(cardFor(TAX_AMM).kind === "ours" ? "Its liquidity is seeded once and locked for good" : "");
    expect(textOf(html)).toContain("Canary's latest run, on 29 Nov 2026");
  });

  it("leaves the summary to the strategy page's summary card when asked, and shows a card with only what Aviary measured without tabs", () => {
    const card = cardFor(TAX_AMM);
    const summary = card.kind === "generic" ? "" : card.summary;
    expect(textOf(renderToStaticMarkup(<StrategyCard program={TAX_AMM} facts={facts} />))).toContain(summary);
    expect(textOf(renderToStaticMarkup(<StrategyCard program={TAX_AMM} facts={facts} showSummary={false} />))).not.toContain(summary);
    const generic = renderToStaticMarkup(<StrategyCard program={UNKNOWN} facts={facts} />);
    expect(generic).not.toContain('role="tab"');
    expect(textOf(generic)).toContain("What Aviary measured");
  });
});
