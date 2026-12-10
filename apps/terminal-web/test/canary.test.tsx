// Canary on the pages (docs/spec/pipescope-screens.md, Canary outcomes and What a row says about
// Canary; PIPESCOPE-66, PIPESCOPE-71; #125): an outcome is its word beside one of five ink shapes,
// never one without the other, and a row never shows a count of outcomes.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { CanaryResults, CanaryRollup, type Market, type MarketCanary } from "terminal-api/contract";
import { CanaryCell, StrategyCanaryCell } from "@/components/canary/CanaryCell";
import { ExitNotice, StrandedPanel } from "@/components/canary/MarketCanary";
import { CanarySaw } from "@/components/canary/CanarySaw";
import { CANARY_ANCHOR } from "@/routes";
import { Outcome } from "@/components/canary/Outcome";
import { VersionCanary } from "@/components/canary/VersionCanary";

const OUTCOMES = ["fail", "warn", "pass", "not run", "noted"] as const;
const textOf = (html: string) => html.replace(/<[^>]+>/g, " ").replaceAll("&#x27;", "'").replace(/\s+/g, " ").trim();

/** Every outcome mark in the markup, as its shape's markup and the text beside it. */
function marks(html: string): { shape: string; word: string }[] {
  return [...html.matchAll(/<span class="[^"]*outcome[^"]*"[^>]*>(<svg[\s\S]*?<\/svg>)([\s\S]*?)<\/span><\/span>/g)].map((m) => ({ shape: m[1]!, word: textOf(m[2]!) }));
}

describe("an outcome", () => {
  it("is always its word beside its shape", () => {
    for (const outcome of OUTCOMES) {
      const html = renderToStaticMarkup(<Outcome outcome={outcome} />);
      expect(marks(html)).toEqual([{ shape: expect.stringContaining("<svg"), word: outcome }]);
      // The shape is drawn for the eye; the word is what a screen reader reads.
      expect(html).toMatch(/<svg[^>]*aria-hidden="true"/);
    }
  });

  it("has a shape of its own for each of the five, drawn in the ink of its text", () => {
    const shapes = OUTCOMES.map((o) => marks(renderToStaticMarkup(<Outcome outcome={o} />))[0]!.shape);
    expect(new Set(shapes).size).toBe(5);
    for (const shape of shapes) expect(shape).not.toMatch(/(fill|stroke)="(?!currentColor|none)/);
  });
});

const SUMMARY: MarketCanary = {
  run_at: "2026-11-23T22:47:21.000Z",
  ordinary: { return_ppm: 486_449, amount_words: "0.01 SOL", stand_in: false },
  lead: { check: "cost", outcome: "fail", phrase: "a 0.01 SOL round trip returned 48.6%" },
  stranded: null,
  refuses: null,
};

describe("a row's Canary cell", () => {
  it("shows the ordinary trade's return as a number and the one result chosen, with its word", () => {
    const html = renderToStaticMarkup(<CanaryCell canary={SUMMARY} />);
    expect(textOf(html)).toBe("48.6% back fail a 0.01 SOL round trip returned 48.6%");
    expect(marks(html).map((m) => m.word)).toEqual(["fail"]);
  });

  it("shows the number alone when no result is chosen, and says when Canary has not run the market", () => {
    expect(textOf(renderToStaticMarkup(<CanaryCell canary={{ ...SUMMARY, ordinary: { ...SUMMARY.ordinary!, return_ppm: 985_000 }, lead: null }} />))).toBe("98.5% back");
    expect(textOf(renderToStaticMarkup(<CanaryCell canary={null} />))).toBe("Not run yet");
  });

  it("shows a stranded market's fail with no number, since nothing could be traded", () => {
    const stranded = { ...SUMMARY, ordinary: null, lead: { check: "readable", outcome: "fail" as const, phrase: "the strategy's current version cannot read this market" } };
    expect(textOf(renderToStaticMarkup(<CanaryCell canary={stranded} />))).toBe("fail the strategy's current version cannot read this market");
  });

  it("says why a market refuses every trade in plain words, its error's name set apart as code for a builder (#250)", () => {
    const refusing = { ...SUMMARY, ordinary: null, lead: { check: "readable", outcome: "not run" as const, phrase: "the market refuses every trade: it is not open for trading in its current state", error: "WrongStatus (6004)" } };
    const html = renderToStaticMarkup(<CanaryCell canary={refusing} />);
    expect(textOf(html)).toBe("not run the market refuses every trade: it is not open for trading in its current state WrongStatus (6004)");
    expect(html).toMatch(/<code[^>]*>WrongStatus \(6004\)<\/code>/);
    expect(html).not.toMatch(/\(WrongStatus\)/);
  });

  it("never shows a count of outcomes", () => {
    for (const outcome of OUTCOMES) {
      const text = textOf(renderToStaticMarkup(<CanaryCell canary={{ ...SUMMARY, lead: { check: "exit_queue", outcome, phrase: "five buyers leaving in turn got back 49.5% together" } }} />));
      expect(text).not.toMatch(/\d+\s*(of\s+\d+|pass|warn|fail|not run|noted|checks?|results?)\b/);
    }
  });
});

describe("a strategy's row's Canary cell", () => {
  const strategy = (min_ppm: number, max_ppm: number, outcome: "pass" | "warn" | "fail" | null) => ({ run_at: "2026-11-23T22:47:21.000Z", markets: 4, stranded: 0, ordinary: { min_ppm, max_ppm, amount_words: "0.01 SOL", outcome } });

  it("draws a range Canary marks as losing half in its outcome's colour, shape and word, as a market's row does (#288)", () => {
    const html = renderToStaticMarkup(<StrategyCanaryCell canary={strategy(486_449, 493_000, "fail")} />);
    expect(textOf(html)).toBe("fail 48.6% to 49.3% back");
    expect(marks(html).map((m) => m.word)).toEqual(["fail"]);
  });

  it("draws a range between the bands as a warn, and one in the pass band as the number alone", () => {
    const warned = renderToStaticMarkup(<StrategyCanaryCell canary={strategy(867_702, 916_400, "warn")} />);
    expect(textOf(warned)).toBe("warn 86.7% to 91.6% back");
    expect(marks(warned).map((m) => m.word)).toEqual(["warn"]);
    const passed = renderToStaticMarkup(<StrategyCanaryCell canary={strategy(986_000, 989_000, "pass")} />);
    expect(textOf(passed)).toBe("98.6% to 98.9% back");
    expect(marks(passed)).toEqual([]);
  });
});

// ---- What Canary saw, the facts panel's first part on a market page ----


const ANSWERS = JSON.parse(readFileSync(`${import.meta.dirname}/fixtures/canary-answers.json`, "utf8")) as Record<string, unknown>;
const answer = (label: string) => CanaryResults.parse(ANSWERS[label]);
const MINTS = [
  { mint: "TokenMint1111111111111111111111111111111111", symbol: null, token: { symbol: "CURVE", name: null, image: null } },
  { mint: "So11111111111111111111111111111111111111112", symbol: "SOL", token: null },
];
const saw = (label: string) => renderToStaticMarkup(<CanarySaw canary={answer(label)} mints={MINTS} />);
/** A Counterflow market's mints by place: its QUOTE (here SOL), its X and its BEAR, which shorts X (PIPESCOPE-183). */
const COUNTERFLOW_MINTS = [
  { mint: "So11111111111111111111111111111111111111112", symbol: "SOL", token: null, short_of: null },
  { mint: "XMint11111111111111111111111111111111111111", symbol: null, token: { symbol: "CFT", name: null, image: null }, short_of: null },
  { mint: "BEARMint1111111111111111111111111111111111", symbol: null, token: null, short_of: "XMint11111111111111111111111111111111111111" },
];

describe("What Canary saw", () => {
  it("names a mint in a sentence as every page names it and any other address short, never in full, and sets identifiers as code (#244)", () => {
    const canary = answer("open_curve");
    const [first] = canary.results;
    first!.outcome = "fail";
    first!.reason = "All of TokenMint1111111111111111111111111111111111 is in the pool; the hook authority of TokenMint1111111111111111111111111111111111 is 9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin. First fail: `resolve_accounts`.";
    first!.quote = { by: "pipeline-check", title: "pipeline_resolve_accounts completes", text: "Resolution fails. First failure: mint 0→1 exact-in 1000000 (dust)." };
    const html = renderToStaticMarkup(<CanarySaw canary={canary} mints={MINTS} />);
    const reason = html.match(/<span class="[^"]*reason[^"]*">([\s\S]*?)<\/span><\/span><\/summary>/)?.[1] ?? "";
    expect(textOf(reason)).toBe("All of CURVE Toke...1111 is in the pool; the hook authority of CURVE Toke...1111 is 9xQe...VFin . First fail: resolve_accounts .");
    expect(reason).toContain("<code>resolve_accounts</code>");
    expect(reason).toContain('title="9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin"');
    // pipeline-check's own words, which count mints by place, are quoted apart from the sentence, as code.
    expect(textOf(html)).toContain("In pipeline-check's own words: pipeline_resolve_accounts completes: Resolution fails. First failure: mint 0→1 exact-in 1000000 (dust).");
    expect(textOf(reason)).not.toContain("mint 0");
  });

  it("names each pair a Counterflow market's results were traded against as the page does, its BEAR as Short X (#259)", () => {
    const canary = answer("open_curve");
    const sizes = canary.results.find((r) => r.check === "exit_sizes")!;
    const [group] = sizes.steps;
    sizes.steps = [
      { ...group!, pair: 1 },
      { ...group!, pair: 2 },
    ];
    const html = renderToStaticMarkup(<CanarySaw canary={canary} mints={COUNTERFLOW_MINTS} />);
    const captions = [...html.matchAll(/<caption>([\s\S]*?)<\/caption>/g)].map((m) => textOf(m[1]!));
    expect(captions).toEqual(["Against CFT XMin...1111", "Against Short CFT BEAR...1111"]);
  });

  it("names a mint in a row's label as in a sentence, and any other address short, never in full (#259)", () => {
    const canary = answer("open_curve");
    const sizes = canary.results.find((r) => r.check === "exit_sizes")!;
    sizes.steps[0]!.steps[0]!.label = "the wallet that is the mint authority of XMint11111111111111111111111111111111111111 (9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin)";
    const html = renderToStaticMarkup(<CanarySaw canary={canary} mints={COUNTERFLOW_MINTS} />);
    const label = html.match(/<th scope="row">([\s\S]*?)<\/th>/)?.[1] ?? "";
    expect(textOf(label)).toBe("the wallet that is the mint authority of CFT XMin...1111 ( 9xQe...VFin )");
    expect(label).toContain('title="9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin"');
  });

  it("names what a stranded Counterflow market's vaults hold as its listing does, its BEAR as Short X with none held (#259)", () => {
    const vault = (m: (typeof COUNTERFLOW_MINTS)[number], liquidity: string) => ({ ...m, decimals: 6, vault: null, liquidity, flags: [] });
    const [quote, x, bear] = COUNTERFLOW_MINTS;
    const market: Market = {
      address: "21kzExampLeMarket111111111111111111111X8w4",
      strategy: "9jd6k8HQkcU2jxe2AcTZVLDGccbo3S8Py6e6E6Aee7QP",
      market_state: "PooLExampLe11111111111111111111111111111111",
      created_at: "2026-11-28T00:00:00.000Z",
      created_by: "E69PqdUigwXRBdCBR5LfkACb9f342QsRK8oRGGdtJnAW",
      created_signature: null,
      fee_mint: null,
      supports_exact_out: false,
      mints: [{ ...vault(quote!, "1000000000"), decimals: 9 }, vault(x!, "2000000"), vault(bear!, "0")],
      quote_mint: quote!.mint,
      base_mint: x!.mint,
      stats_24h: { trades: 0, volume_quote: "0" },
      strategy_name: "Counterflow",
      strategy_metadata: "valid",
      flags: [],
      canary: null,
      price_24h: { points: [], change_pct: null },
      launch: null,
    };
    const html = renderToStaticMarkup(<StrandedPanel market={market} canary={answer("stranded")} />);
    const held = textOf(html.slice(html.indexOf("What its vaults still hold")));
    // In the order the listings give the pair, base first (#250).
    // Nothing can be bought on a stranded market, so its BEAR is only "none held", never minted for a buy (#263).
    expect(held).toBe("What its vaults still hold 2 CFT XMin...1111 1 SOL Short CFT BEAR...1111 none held");
    expect(held).not.toContain("for each buy");
  });

  it("opens with Canary's mark beside its heading and its sentence, with the day and time it ran", () => {
    const html = saw("open_curve");
    expect(html).toMatch(/<h3[^>]*>[\s\S]*data-canary="mark"[\s\S]*What Canary saw[\s\S]*<\/h3>/);
    expect(textOf(html)).toContain(
      "Canary traded a private copy of this market on 23 Nov 2026, 22:49 UTC, as a trader would, and recorded what happened. It detects; it cannot prove a market safe, and a result is no promise about a later trade or a later version.",
    );
  });

  it("carries the anchor the guide links to, whether or not Canary has run the market", () => {
    expect(saw("outside_builder")).toMatch(new RegExp(`<section[^>]*id="${CANARY_ANCHOR}"`));
    expect(renderToStaticMarkup(<CanarySaw canary={{ ...answer("outside_builder"), summary: null, results: [] }} mints={MINTS} />)).toContain(`id="${CANARY_ANCHOR}"`);
  });

  it("puts fails first and open, then warns, then what was not run, and behind a disclosure the passes and what was only noted", () => {
    const html = saw("outside_builder");
    const order = [...html.matchAll(/data-check="([a-z_]+)"/g)].map((m) => m[1]);
    expect(order.slice(0, 2)).toEqual(["cost", "exit_queue"]);
    expect(html).toMatch(/<details[^>]*open=""[^>]*data-check="cost"/);
    const disclosure = html.indexOf("The checks that passed, and what Canary only noted");
    expect(disclosure).toBeGreaterThan(html.indexOf('data-check="contained_mint"'));
    expect(html.indexOf('data-check="readable"')).toBeGreaterThan(disclosure);
  });

  it("folds what was not run for one reason into one line", () => {
    const html = saw("refusing");
    const notRun = [...html.matchAll(/data-not-run="([^"]+)"/g)].map((m) => m[1]);
    expect(notRun.length).toBeLessThan(answer("refusing").results.filter((r) => r.outcome === "not run").length);
    expect(textOf(html)).toContain("Not run: the market refuses every trade (WrongStatus: Not allowed in the curve's current status).");
  });

  it("shows a row for each size with its bar in ink, and the refusal with who refused and the error", () => {
    const text = textOf(saw("open_curve"));
    expect(text).toContain("0.1 SOL 98.4% back");
    expect(text).toContain("1 SOL could not sell back");
    expect(text).toContain("Refused by the strategy, program ETrm...5zAb");
    expect(text).toContain("WrongStatus (6004): Not allowed in the curve's current status");
    expect(text).toContain("At the swap, thrown in bonding-curve/src/lib.rs:1298");
  });

  it("ends each result with the line naming the check, the run and the strategy version", () => {
    expect(textOf(saw("open_curve"))).toContain(
      "Check exit_sizes : buys each size and sells everything bought in the same slot. Run on 23 Nov 2026, 22:49 UTC at slot 525,585,595, on the strategy version deployed in slot 525,565,903.",
    );
  });

  it("never shows an outcome without its word", () => {
    for (const label of ["open_curve", "outside_builder", "stranded", "refusing", "tax_demo"]) {
      const html = saw(label);
      const shapes = (html.match(/<svg/g) ?? []).length;
      const found = marks(html);
      expect(found).toHaveLength(shapes);
      for (const m of found) expect(OUTCOMES).toContain(m.word);
    }
  });

  it("reads as pending after an upgrade, until the new version has its own results", () => {
    const text = textOf(saw("upgraded"));
    expect(text).toContain("Canary runs this version's markets once the version is recorded.");
    expect(text).not.toContain("Canary traded");
  });
});

describe("If an authority acts, in Canary's checks (CANARY-72, #355)", () => {
  const section = (html: string) => html.slice(html.indexOf('aria-labelledby="if-an-authority-acts"'));
  const above = (html: string) => html.slice(0, html.indexOf('aria-labelledby="if-an-authority-acts"'));

  it("is a part of its own, headed If an authority acts, below the results about the market as it is and how its trading looks", () => {
    const html = saw("tax_demo");
    expect(html).toMatch(/<h3[^>]*id="if-an-authority-acts"[^>]*>If an authority acts<\/h3>/);
    expect(html.indexOf('id="if-an-authority-acts"')).toBeGreaterThan(html.indexOf("How the trading looks"));
    expect([...section(html).matchAll(/data-check="([a-z_]+)"/g)].map((m) => m[1])).toEqual(["authority_acts", "token_authorities"]);
    expect(above(html)).not.toContain('data-check="authority_acts"');
    expect(above(html)).not.toContain('data-check="token_authorities"');
  });

  it("says its results are what happens if a power is used, not how the market is, and shows each with its outcome and sentence", () => {
    const text = textOf(section(saw("tax_demo")));
    expect(text).toContain(
      "Canary acted as the wallets that hold a power over this market, then traded again. These results say what happens if a power is used, not how the market is now, and count in none of the results above.",
    );
    expect(text).toContain("warn The strategy's own authorities acting If the wallet 9rYt...ywCt , named in the market's state as tax_authority, seeder and recipients[0], and the market creator, calls set_taxes");
    expect(text).toContain("pass Token authorities acting");
  });

  it("keeps the warns of the market as it is first, whatever the part below holds", () => {
    const html = saw("tax_demo");
    expect([...above(html).matchAll(/data-check="([a-z_]+)"/g)].map((m) => m[1]).slice(0, 2)).toEqual(["cost", "exit_queue"]);
  });

  it("says, for a strategy with no IDL Canary can use, that Canary could not call its instructions, beside custom_instructions' list of them", () => {
    const canary = answer("tax_demo");
    const acts = canary.results.find((r) => r.check === "authority_acts")!;
    acts.outcome = "not run";
    acts.reason = "Not run: the strategy version has no IDL in the snapshot, so Canary cannot build calls to its own instructions; custom_instructions lists them.";
    acts.numbers = { idl: { given: false, used: false, problem: null } };
    const list = canary.results.find((r) => r.check === "custom_instructions")!.reason;
    const text = textOf(section(renderToStaticMarkup(<CanarySaw canary={canary} mints={MINTS} />)));
    expect(text).toContain(`Canary could not call this strategy's own instructions, because it publishes no IDL Canary can use. ${textOf(list)}`);
    // The same for an IDL Canary refused, whose sentence says why.
    acts.numbers = { idl: { given: true, used: false, problem: "its address is not the strategy's" } };
    expect(textOf(section(renderToStaticMarkup(<CanarySaw canary={canary} mints={MINTS} />)))).toContain("because it publishes no IDL Canary can use.");
  });

  it("says nothing of an IDL when authority_acts was not run for another reason, as on a market that refuses every trade", () => {
    const canary = answer("tax_demo");
    const acts = canary.results.find((r) => r.check === "authority_acts")!;
    acts.outcome = "not run";
    acts.reason = "Not run: the market refuses every trade (ReserveStale).";
    acts.numbers = null;
    expect(textOf(renderToStaticMarkup(<CanarySaw canary={canary} mints={MINTS} />))).not.toContain("publishes no IDL");
  });

  it("is left out when a market has neither result, as before Canary acted", () => {
    const canary = answer("open_curve");
    canary.results = canary.results.filter((r) => r.check !== "token_authorities");
    expect(renderToStaticMarkup(<CanarySaw canary={canary} mints={MINTS} />)).not.toContain("If an authority acts");
  });
});

// ---- What Canary saw on this version, on a strategy page ----


const rollup = (label: string) => CanaryRollup.parse(ANSWERS[label]);

describe("What Canary saw on this version", () => {
  it("opens with one sentence: when Canary ran and how many markets the version cannot read, leaving the ordinary trade's return to the side card (#308)", () => {
    const text = textOf(renderToStaticMarkup(<VersionCanary rollup={rollup("rollup_curve")} />));
    expect(text).toContain("Canary traded a private copy of each of this version's 3 markets on 23 Nov 2026, as a trader would. 1 of 3 cannot be read by this version. Reading the market");
    expect(text).not.toContain("sold straight back returned");
  });

  it("names a mint in a held market's sentence by its name and short address, from the mints the roll-up names (#244)", () => {
    const r = rollup("rollup_curve");
    const line = Object.values(r.checks).find((l) => l.held.length)!;
    line.held[0]!.reason = "The mint authority of TokenMint1111111111111111111111111111111111 can mint more.";
    r.mints = [{ mint: "TokenMint1111111111111111111111111111111111", symbol: null, token: { symbol: "CURVE", name: null, image: null }, decimals: 6, short_of: null }];
    const text = textOf(renderToStaticMarkup(<VersionCanary rollup={r} />));
    expect(text).toContain("The mint authority of CURVE Toke...1111 can mint more.");
    expect(text).not.toContain("TokenMint1111111111111111111111111111111111");
  });

  it("gives a line for each check in the fixed order, with how many of the version's markets got each outcome", () => {
    const html = renderToStaticMarkup(<VersionCanary rollup={rollup("rollup_curve")} />);
    const order = [...html.matchAll(/data-check="([a-z_]+)"/g)].map((m) => m[1]);
    expect(order.slice(0, 3)).toEqual(["readable", "exit_sizes", "cost"]);
    expect(order.at(-2)).toBe("custom_instructions");
    const readable = html.slice(html.indexOf('data-check="readable"'), html.indexOf('data-check="exit_sizes"'));
    expect(textOf(readable)).toMatch(/^.*Reading the market fail , 1 of 3 pass , 2 of 3 /);
    const contained = html.slice(html.indexOf('data-check="contained_mint"'), html.indexOf('data-check="conformance"'));
    expect(textOf(contained)).toContain("not run , all 3 markets");
    for (const m of marks(html)) expect(OUTCOMES).toContain(m.word);
    expect(marks(html)).toHaveLength((html.match(/<svg/g) ?? []).length);
  });

  it("gives the If an authority acts part's lines apart, under their own heading after every other line (CANARY-72)", () => {
    const html = renderToStaticMarkup(<VersionCanary rollup={rollup("rollup_curve")} />);
    const at = html.indexOf('id="version-if-an-authority-acts"');
    expect(at).toBeGreaterThan(html.indexOf('data-check="custom_instructions"'));
    expect([...html.slice(at).matchAll(/data-check="([a-z_]+)"/g)].map((m) => m[1])).toEqual(["token_authorities"]);
    expect(textOf(html.slice(html.indexOf(">", at) + 1))).toMatch(/^If an authority acts What happens if a power over a market is used, not how the markets are now\./);
  });

  it("opens a line with a fail or a warn to the markets it holds for, each linked, with its sentence", () => {
    const html = renderToStaticMarkup(<VersionCanary rollup={rollup("rollup_curve")} />);
    const sizes = html.slice(html.indexOf('data-check="exit_sizes"'), html.indexOf('data-check="cost"'));
    expect(sizes).toMatch(/^data-check="exit_sizes"[^>]*>\s*<summary/);
    expect(sizes).toContain('href="/markets/DH7QCdTHGsjHcsm7SgXYRgdQvX34VT8oMQkFWVoCe3SQ"');
    expect(textOf(sizes)).toContain("A wallet that bought 1 SOL or more could not sell back");
    const cost = html.slice(html.indexOf('data-check="cost"'), html.indexOf('data-check="exit_hold"'));
    expect(cost).not.toContain('href="/markets/');
  });

  it("opens every line, a pass too, to what its check does, kept out of the line itself (#308)", () => {
    const html = renderToStaticMarkup(<VersionCanary rollup={rollup("rollup_curve")} />);
    const r = rollup("rollup_curve");
    for (const [check, line] of Object.entries(r.checks)) {
      const at = html.indexOf(`data-check="${check}"`);
      const part = html.slice(at, html.indexOf("</details>", at));
      expect(part).toMatch(/^data-check="[a-z_]+"[^>]*>\s*<summary/);
      const [summary, body] = part.split("</summary>");
      expect(textOf(summary!)).toContain(line.name);
      expect(textOf(body!).length).toBeGreaterThan(0);
      expect(textOf(summary!)).not.toContain(textOf(body!).slice(0, 20));
    }
  });

  it("reads as pending after an upgrade", () => {
    const pending = { ...rollup("rollup_curve"), markets: 0, checks: {}, summary: null, upgrade: { deploy_slot: 200, upgraded_at: "2026-11-24T10:00:00.000Z" } };
    expect(textOf(renderToStaticMarkup(<VersionCanary rollup={pending} />))).toContain("Canary runs this version's markets once the version is recorded.");
  });
});

// The exit-test notice above the trade box's button (PIPESCOPE-18, CANARY-21). Since the bonding curve's
// upgrade of 2026-11-25 no devnet market shows it, so no recorded page of the end-to-end suite does (#75).
describe("the exit-test notice", () => {
  const sentences = answer("open_curve").could_not_sell_back.map((n) => n.sentence);

  it("says each sentence the API wrote, with one unticked box, as a note marked for the trade box", () => {
    const html = renderToStaticMarkup(<ExitNotice id="t-read" sentences={sentences} ticked={false} onTick={() => undefined} />);
    expect(html).toMatch(/^<div class="[^"]*" data-canary="notice" role="note">/);
    expect(textOf(html)).toBe(`${sentences[0]} I have read this`);
    expect(textOf(html)).toMatch(/^In Canary's test on 23 Nov 2026, a wallet that bought 1 SOL or more could not sell back/);
    expect(html).toContain('<label class="');
    expect(html).toMatch(/<input id="t-read" type="checkbox"\/>/);
  });

  it("names a mint in a sentence by its name and short address, as the trade box names it (#244)", () => {
    const sentence = "In Canary's test on 28 Nov 2026, buying TokenMint1111111111111111111111111111111111: a wallet that bought 1 SOL or more could not sell back.";
    const html = renderToStaticMarkup(<ExitNotice id="t-read" sentences={[sentence]} mints={MINTS} ticked={false} onTick={() => undefined} />);
    expect(textOf(html)).toBe("In Canary's test on 28 Nov 2026, buying CURVE Toke...1111 : a wallet that bought 1 SOL or more could not sell back. I have read this");
  });

  it("shows the box ticked once ticked, and nothing at all with no sentence", () => {
    expect(renderToStaticMarkup(<ExitNotice id="t-read" sentences={sentences} ticked onTick={() => undefined} />)).toMatch(/<input id="t-read" type="checkbox" checked=""\/>/);
    expect(renderToStaticMarkup(<ExitNotice id="t-read" sentences={[]} ticked={false} onTick={() => undefined} />)).toBe("");
  });
});
