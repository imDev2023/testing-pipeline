// The guide to choosing a strategy (#266; docs/spec/pipescope-screens.md, "Choosing a strategy"):
// a section for every strategy the feed lists, with its instructions and its row in the comparison,
// a generic section for one Aviary has no guide entry for, the questions that lead to the strategies
// that fit, and every figure read from where it lives.
import { renderToStaticMarkup } from "react-dom/server";
import type { Fees, Strategy } from "terminal-api/contract";
import { describe, expect, it } from "vitest";
import { StrategyGuide } from "@/components/strategyGuide/StrategyGuide";
import { guideAnchor } from "@/content/strategyGuide";
import { percent } from "@/content/strategyCards";
import { MAX_LP_FEE_BPS } from "lending-amm-scripts/client/index.ts";
import { MAX_TAX_BPS } from "tax-amm-scripts/client/index.ts";

const TAX_AMM = "J4sA9oSJKgJukRid3ZzuYppHtUT8gu1psW57J9xonW9t";
const UNKNOWN = "Unkn1111111111111111111111111111111111111111";

const strategy = (program: string, name: string | null, over: Partial<Strategy> = {}): Strategy => ({
  program,
  metadata_uri: `https://example.com/${program}.json`,
  fee_paid: null,
  registered_at: "2026-11-20T00:00:00.000Z",
  registered_signature: null,
  market_count: 3,
  name,
  description: null,
  create_form: name !== null,
  metadata: { status: name ? "valid" : "unreachable", uri: `https://example.com/${program}.json`, url: null, fetched_at: null, checked_at: null, errors: [], warnings: [], sha256: null, removed: null },
  flags: ["upgradeable"],
  upgrade_authority: "Gf8tq5uEsLqAtiWSkxJqUfSMXYKHCct9UeWunLEuWsPe",
  current_version: null,
  verified_build: null,
  canary: null,
  ...over,
});

const FEES: Fees = {
  pipeline_fee_bps: 25,
  integrator_fee_bps: 50,
  fee_wallet: "9QyvxvMQQcDhRJG8qbrSL7KaXtfoMnfX37ny6XFRL3Eg",
  fee_mints: [
    { mint: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU", symbol: "USDC", account: "6DEijYZbuMg7nQSvYD6KzFuB6jytvCGGmSbtarErySwC" },
    { mint: "So11111111111111111111111111111111111111112", symbol: "SOL", account: "2aCTxPmrJvo9b99kfnR2yk7k647oFb1m5nMWkWmAvThn" },
  ],
  network_fee_per_signature: 5000,
};

const textOf = (html: string) => html.replace(/<[^>]+>/g, " ").replaceAll("&#x27;", "'").replaceAll("&quot;", '"').replaceAll("&amp;", "&").replace(/\s+/g, " ").trim();
const render = (strategies: Strategy[], fees: Fees = FEES) => renderToStaticMarkup(<StrategyGuide strategies={strategies} fees={fees} />);

describe("a strategy's section", () => {
  it("is there for every listed strategy, at its anchor, with a row in the comparison", () => {
    const html = render([strategy(TAX_AMM, "Aviary Tax AMM"), strategy(UNKNOWN, null)]);
    for (const program of [TAX_AMM, UNKNOWN]) {
      expect(html, program).toContain(`id="${guideAnchor(program)}"`);
      expect(html, program).toMatch(new RegExp(`<tr[^>]*data-program="${program}"`));
    }
  });
});

const COUNTERFLOW = "9jd6k8HQkcU2jxe2AcTZVLDGccbo3S8Py6e6E6Aee7QP";
const BUY_WALL = "BmXEmoN2PubGxDFae8BzxKZv4ZPaXULWYVGGLHsZg4V6";
const LENDING = "Ewbh5n8pSFuq1ebQkLajDEFjXbX44m3ngPxznfjH1KtG";

/** The text of one strategy's section, or of its row in the comparison. */
const sectionOf = (html: string, program: string) => {
  const at = html.indexOf(`<section id="${guideAnchor(program)}"`);
  expect(at, program).toBeGreaterThan(-1);
  return textOf(html.slice(at, html.indexOf("</section>", at)));
};
const rowOf = (html: string, program: string) => {
  const match = new RegExp(`<tr[^>]*data-program="${program}"[^>]*>(.*?)</tr>`).exec(html);
  expect(match, program).not.toBeNull();
  return textOf(match![1]!);
};

describe("a strategy Aviary has no guide entry for", () => {
  it("gets the generic section: whose words, how a market of it is made and traded, and only what Aviary measured", () => {
    const html = render([strategy(UNKNOWN, null)]);
    const text = sectionOf(html, UNKNOWN);
    expect(html).toContain('data-guide="generic"');
    expect(text).toContain("Aviary has no card for this strategy yet.");
    expect(text).toContain("If its metadata describes a create form, Create market opens it; otherwise its markets are made from its author's own tools.");
    expect(text).toContain("Not read: Aviary has no reading of this strategy, so its own fees show only in each quote.");
    expect(rowOf(html, UNKNOWN)).toMatch(/Not read\..*Not read\..*Not read\./);
  });
});

describe("every figure on the page", () => {
  it("takes Pipeline's and Aviary's fees from the fees it is given", () => {
    const text = sectionOf(render([strategy(TAX_AMM, "Aviary Tax AMM")], { ...FEES, pipeline_fee_bps: 30, integrator_fee_bps: 75 }), TAX_AMM);
    expect(text).toContain("Pipeline's router takes 0.3% of every swap.");
    expect(text).toContain("Aviary takes 0.75% of every swap you pay in USDC or SOL.");
  });

  it("takes our products' own fees from their programs' published constants", () => {
    const html = render([strategy(TAX_AMM, "Aviary Tax AMM"), strategy(BUY_WALL, "Aviary Buy Wall AMM"), strategy(LENDING, "Aviary Lending AMM")]);
    expect(rowOf(html, TAX_AMM)).toContain(`each at most ${percent(MAX_TAX_BPS)}`);
    expect(rowOf(html, BUY_WALL)).toContain("0.25% to 3%");
    expect(rowOf(html, LENDING)).toContain(`at most ${percent(MAX_LP_FEE_BPS)}`);
  });

  it("takes who can upgrade it and what Canary measured from the strategy's facts", () => {
    const canary = { run_at: "2026-11-29T12:00:00.000Z", markets: 7, stranded: 2, ordinary: { min_ppm: 983_350, max_ppm: 987_814, amount_words: "0.01 SOL", outcome: "pass" as const } };
    const html = render([strategy(TAX_AMM, "Aviary Tax AMM", { canary }), strategy(COUNTERFLOW, "Counterflow", { upgrade_authority: null, flags: ["frozen"] })]);
    const row = rowOf(html, TAX_AMM);
    expect(row).toContain("Upgradeable by Gf8t...WsPe");
    expect(row).toContain("On the markets that trade, a 0.01 SOL buy sold straight back returned 98.3% to 98.7%. 2 of its 7 markets cannot be traded.");
    expect(rowOf(html, COUNTERFLOW)).toContain("Frozen: nobody can replace its code");
    expect(rowOf(html, COUNTERFLOW)).toContain("Not run on its current version yet.");
    expect(sectionOf(html, TAX_AMM)).toContain("Canary detects; it cannot prove a strategy safe.");
  });

  it("says once, and only once, that a strategy's markets do not trade", () => {
    const stranded = (markets: number, stranded: number) => ({ run_at: "2026-11-29T12:00:00.000Z", markets, stranded, ordinary: null });
    const one = rowOf(render([strategy(TAX_AMM, "Aviary Tax AMM", { canary: stranded(1, 1) })]), TAX_AMM);
    expect(one).toContain("Its one market cannot be traded.");
    expect(one).not.toMatch(/does not trade|1 of/);
    const all = rowOf(render([strategy(TAX_AMM, "Aviary Tax AMM", { canary: stranded(34, 34) })]), TAX_AMM);
    expect(all).toContain("None of its 34 markets can be traded.");
    expect(all).not.toMatch(/34 of 34/);
    const some = rowOf(render([strategy(TAX_AMM, "Aviary Tax AMM", { canary: stranded(34, 28) })]), TAX_AMM);
    expect(some).toContain("None of its 34 markets trades. 28 of them cannot be traded.");
  });
});

describe("exact in or exact out", () => {
  it("says exact out only where Aviary's trade box offers it", () => {
    const html = render([strategy(TAX_AMM, "Aviary Tax AMM"), strategy(COUNTERFLOW, "Counterflow")]);
    expect(rowOf(html, TAX_AMM)).toContain("Exact in only: you fix what you pay.");
    expect(rowOf(html, COUNTERFLOW)).toContain("Exact in, and exact out where the pool takes it.");
  });
});

describe("the questions", () => {
  const html = render([strategy(TAX_AMM, "Aviary Tax AMM"), strategy(COUNTERFLOW, "Counterflow")]);
  const question = (id: string) => {
    const at = html.indexOf(`<section id="${id}"`);
    return at < 0 ? null : html.slice(at, html.indexOf("</section>", at));
  };

  it("lead to the listed strategies that fit, each linked to its section with why", () => {
    const short = question("short")!;
    expect(short).toContain(`href="#${guideAnchor(COUNTERFLOW)}"`);
    expect(textOf(short)).toContain("Buying Short X, its BEAR token, is a short on X");
    const tax = question("tax-to-wallets")!;
    expect(tax).toContain(`href="#${guideAnchor(TAX_AMM)}"`);
  });

  it("leave out a strategy the feed does not list, and a question none of whose strategies it lists", () => {
    expect(question("floor")).toBeNull();
    expect(question("tax-to-wallets")).not.toContain(guideAnchor("EZwLuZ8mSiBoeKtbHwQK4kxCqqj4JuureT1kHpTK3i6b"));
  });
});

// From #266's newcomer test: a strategy named by Aviary's description on the guide is listed by its
// address on Create market, so the comparison names each by both; and a tax's recipients share what is
// left after the suite share, said in the comparison and where the tax question leads.
describe("what a newcomer could not match or work out", () => {
  it("names each strategy in the comparison with its short address too, as Create market lists it", () => {
    const html = render([strategy("4LHmX6x7xgB2eNeuRsuF3U3huhFoyfYeddRLzsBwzvPc", null)]);
    // Under the name its author's metadata gives it, which Aviary lists it under (PIPESCOPE-208, #275).
    expect(rowOf(html, "4LHmX6x7xgB2eNeuRsuF3U3huhFoyfYeddRLzsBwzvPc")).toMatch(/^Perp-backed curve 4LHm\.\.\.zvPc /);
  });

  it("says the Tax AMM's recipients share what is left after Aviary's suite share", () => {
    const html = render([strategy(TAX_AMM, "Aviary Tax AMM")]);
    expect(rowOf(html, TAX_AMM)).toContain("the recipients you name share the rest");
    expect(textOf(html)).toMatch(/paid out, after Aviary's suite share of \d+(\.\d+)?%, to up to four recipients you name/);
  });
});

describe("a strategy with no name at all", () => {
  it("shows its short address once, in its row and in its section's head", () => {
    const html = render([strategy(UNKNOWN, null)]);
    const short = "Unkn...1111";
    expect(rowOf(html, UNKNOWN).split(short)).toHaveLength(2);
    const head = sectionOf(html, UNKNOWN).split("Our own")[0]!.split("Aviary has no card")[0]!;
    expect(head.split(short)).toHaveLength(2);
  });
});
