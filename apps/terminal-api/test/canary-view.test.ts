// What the pages say of a Canary result, read from its record (./src/canaryView; #125): a step that
// never came back is never "sold back", a buyer who could not buy never "could not sell back", and a
// market of several pairs is described by its worst one. The records are real ones from devnet's sweep
// of 2026-11-23 (test/fixtures/canary-records.json), changed only where a case needs a step that failed.
import { readFileSync } from "node:fs";
import type { CanaryRecord, StoredCanaryResult } from "terminal-db";
import { describe, expect, it } from "vitest";
import { amountWords, checkName, leadOf, marketSummary, percentOf, phraseOf, quoteOf, quoteWords, refusalPhrase, refusalsIn, refusesEveryTrade, stepsOf, type Refusal } from "../src/canaryView";
import { aboutCheck, couldNotSellBack } from "../src/canarySentences";
import { IF_AUTHORITY_ACTS } from "../src/config";

const RECORDS = JSON.parse(readFileSync(`${import.meta.dirname}/fixtures/canary-records.json`, "utf8")) as Record<string, CanaryRecord[]>;
const recordOf = (label: string, check: string) => structuredClone(RECORDS[label]!.find((r) => r.check === check)!);
const stored = (record: CanaryRecord): StoredCanaryResult => ({
  id: record.id,
  runId: 1n,
  program: record.strategy!,
  deploySlot: BigInt(record.strategy_version.deploy_slot!),
  market: record.market,
  check: record.check,
  outcome: record.outcome,
  slot: record.slot,
  runAt: new Date(record.run_at * 1000),
  latest: true,
  record,
});
type Numbers = { pairs: Record<string, unknown>[] };
const FAILURE = { code: 6004, class: "strategy_refused", error: "InstructionError(1, Custom(6004))", panic: null, stage: "swap", anchor: { name: "WrongStatus", number: 6004, origin: null, message: "Not allowed" }, program: "ETrmUegraeyB7B6fXBfANmV7w9aEwM3wUEUzFHqo5zAb", compute_units: 1 };

describe("a result's steps", () => {
  it("never shows a cost size that did not round-trip as sold back", () => {
    const record = recordOf("tax_demo", "cost");
    const returns = (record.numbers as Numbers).pairs[0]!.returns as { return_ppm: number | null }[];
    returns[5]!.return_ppm = null;
    const steps = stepsOf(stored(record))[0]!.steps;
    expect(steps[5]).toEqual({ label: "10 SOL", state: "no round trip", return_ppm: null });
    expect(steps[0]!.state).toBe("back");
  });
});

describe("a row's phrase", () => {
  it("counts one token as one, in the cost check's phrase and its steps, whatever an older record wrote (#250)", () => {
    const record = recordOf("tax_demo", "cost");
    const pair = (record.numbers as Numbers).pairs[0]!;
    const returns = pair.returns as { amount: number; amount_words: string }[];
    const reference = pair.reference as { amount: number } | undefined;
    for (const r of returns) r.amount_words = r.amount === (reference?.amount ?? returns[0]!.amount) ? "1 tokens" : r.amount_words.replace(" SOL", " tokens");
    expect(phraseOf(stored(record))).toMatch(/^a round trip of 1 token returned /);
    expect(stepsOf(stored(record))[0]!.steps.map((s) => s.label)).toContain("1 token");
    expect(amountWords("1 units")).toBe("1 unit");
    expect(amountWords("11 tokens")).toBe("11 tokens");
  });

  it("says a buyer could not buy, never that they could not sell back, in the queue", () => {
    const record = recordOf("tax_demo", "exit_queue");
    const buyers = (record.numbers as Numbers).pairs[0]!.buyers as Record<string, unknown>[];
    Object.assign(buyers[3]!, { bought: false, sold_back: false, got_back: null, return_ppm: null, buy_failure: FAILURE });
    expect(phraseOf(stored(record))).toBe("one of five buyers leaving in turn could not buy");
    Object.assign(buyers[3]!, { bought: true, sold_back: false, buy_failure: null, sale_failure: FAILURE });
    expect(phraseOf(stored(record))).toBe("one of five buyers leaving in turn could not sell back");
  });

  it("says a buy failed after a wait, never that its tokens could not be sold back", () => {
    const record = recordOf("tax_demo", "exit_hold");
    const rows = (record.numbers as Numbers).pairs[0]!.rows as Record<string, unknown>[];
    Object.assign(rows[2]!, { bought: false, sold_back: false, got_back: null, return_ppm: null });
    expect(phraseOf(stored(record))).toBe("after 10 seconds, the buy failed");
    Object.assign(rows[2]!, { bought: true });
    expect(phraseOf(stored(record))).toBe("after 10 seconds, the tokens could not be sold back");
  });

  it("names the pair that traps the smallest buy on a market of several pairs", () => {
    const record = recordOf("open_curve", "exit_sizes");
    const pairs = (record.numbers as Numbers).pairs;
    const second = structuredClone(pairs[0]!);
    second.token = 2;
    for (const size of second.sizes as Record<string, unknown>[]) Object.assign(size, { sold_back: false, return_ppm: null, got_back: null, sale_failure: FAILURE });
    pairs.push(second);
    expect(phraseOf(stored(record))).toBe("a buy of the smallest size could not be sold back");
  });
});

describe("a return in words", () => {
  it("is written to one decimal place rounded down, as Canary's own sentences write it, so a row never reads more than the record measured (#244)", () => {
    expect(percentOf(972_960)).toBe("97.2%");
    expect(percentOf(949_999)).toBe("94.9%");
    expect(percentOf(1_000_000)).toBe("100.0%");
    expect(percentOf(0)).toBe("0.0%");
  });
});

describe("another tool's own words", () => {
  it("quotes pipeline-check's title and message for the check it first failed, kept apart from Canary's sentence (#244)", () => {
    const record = recordOf("stranded", "conformance");
    const numbers = record.numbers as Record<string, unknown>;
    numbers.canary_first = { status: "fail", id: "resolve_accounts", title: "pipeline_resolve_accounts completes", message: "Resolution fails for every size in at least one direction. First failure: mint 0→1 exact-in 1000000 (dust)." };
    expect(quoteOf(stored(record))).toEqual({ by: "pipeline-check", title: "pipeline_resolve_accounts completes", text: "Resolution fails for every size in at least one direction. First failure: mint 0→1 exact-in 1000000 (dust)." });
  });

  it("says the quote as one sentence for text-only readers such as the explainer's evidence, and nothing without one", () => {
    const record = recordOf("stranded", "conformance");
    (record.numbers as Record<string, unknown>).canary_first = { status: "fail", id: "resolve_accounts", title: "pipeline_resolve_accounts completes", message: "Resolution fails." };
    expect(quoteWords(stored(record))).toBe(" In pipeline-check's own words: pipeline_resolve_accounts completes: Resolution fails.");
    expect(quoteWords(stored(recordOf("stranded", "exit_sizes")))).toBe("");
  });

  it("quotes nothing for a record written before Canary kept them apart, or for any other check", () => {
    expect(quoteOf(stored(recordOf("stranded", "conformance")))).toBeNull();
    expect(quoteOf(stored(recordOf("stranded", "exit_sizes")))).toBeNull();
  });
});

describe("a result's refusals", () => {
  it("keeps two different errors of one program at one stage apart", () => {
    const crash = (error: string) => ({ ...FAILURE, code: null, class: "crash", error, anchor: null });
    expect(refusalsIn([crash("ProgramFailedToComplete: a"), crash("ProgramFailedToComplete: b")])).toHaveLength(2);
  });

  it("names no place for an error a record says merely occurred, as Canary no longer writes it (#259)", () => {
    const at = (origin: string | null) => refusalsIn([{ ...FAILURE, anchor: { ...FAILURE.anchor, origin } }])[0]!.origin;
    // Records written before canary's fix kept Anchor's "AnchorError occurred." as if it named a place.
    expect(at("occurred")).toBeNull();
    expect(at("thrown in src/lib.rs:201")).toBe("thrown in src/lib.rs:201");
    expect(at(null)).toBeNull();
  });
});

describe("the trade box's notice", () => {
  it("carries a pair's prefix on after the day in lower case", () => {
    const record = recordOf("open_curve", "exit_sizes");
    record.reason = `Buying mint 2: ${record.reason}`;
    expect(couldNotSellBack([stored(record)])[0]!.sentence).toMatch(/^In Canary's test on 23 Nov 2026, buying mint 2: A wallet that bought/);
  });
});

describe("a refusal's phrase (#250)", () => {
  const refusal = (name: string | null, number: number | null = 6004): Refusal => ({ by: "the strategy", program: "ETrmUegraeyB7B6fXBfANmV7w9aEwM3wUEUzFHqo5zAb", name, number, message: "an author's own words", stage: "swap", origin: null, raw: "InstructionError(1, Custom(6004))" });

  it("says in plain words why a market refuses every trade, for each refusal devnet's markets give, and keeps the error's name apart for a builder", () => {
    expect(refusalPhrase(refusal("WrongStatus"))).toEqual({ phrase: "the market refuses every trade: it is not open for trading in its current state", error: "WrongStatus (6004)" });
    expect(refusalPhrase(refusal("ZeroOutput", 6001))).toEqual({ phrase: "the market refuses every trade: any trade would pay out nothing", error: "ZeroOutput (6001)" });
    expect(refusalPhrase(refusal("ReserveStale", 6051))).toEqual({ phrase: "the market refuses every trade: its lending reserve must be refreshed first, which its keeper does", error: "ReserveStale (6051)" });
  });

  it("never sets an error's name or an author's message in the phrase: a name it has no words for reads as the market's own rules", () => {
    expect(refusalPhrase(refusal("CurveComplete", 6010))).toEqual({ phrase: "the market refuses every trade by its own rules", error: "CurveComplete (6010)" });
    expect(refusalPhrase(refusal(null, null))).toEqual({ phrase: "the market refuses every trade by its own rules", error: "InstructionError(1, Custom(6004))" });
    // A name an object already answers to is no entry of the table (code review).
    for (const name of ["constructor", "toString", "valueOf", "__proto__"]) expect(refusalPhrase(refusal(name, 6000)).phrase).toBe("the market refuses every trade by its own rules");
  });
});

describe("the If an authority acts part (CANARY-72, #355)", () => {
  /**
   * The tax demo's records, with its real authority_acts result of 2026-12-08 (a warn: the tax authority
   * raising its taxes to their caps), every other outcome a pass unless `others` names it, and the
   * authority part's two outcomes as given.
   */
  const market = (authorityActs: CanaryRecord["outcome"], tokenAuthorities: CanaryRecord["outcome"], others: Record<string, CanaryRecord["outcome"]> = {}) =>
    RECORDS.tax_demo!.map((r) => stored({ ...structuredClone(r), outcome: r.check === "authority_acts" ? authorityActs : r.check === "token_authorities" ? tokenAuthorities : (others[r.check] ?? "pass") }));

  it("holds authority_acts and token_authorities, each named in plain words with what it does", () => {
    expect([...IF_AUTHORITY_ACTS]).toEqual(["authority_acts", "token_authorities"]);
    expect(checkName("authority_acts")).toBe("The strategy's own authorities acting");
    expect(aboutCheck("authority_acts")).toBe(
      "Check `authority_acts`: calls the strategy's own instructions as each wallet that holds a power over the market, with the highest and lowest values the program accepts, then trades again after each wait, beside the same trade without the call.",
    );
  });

  it("never leads a market's row or card: a market flagged only there has nothing flagged", () => {
    const latest = market("warn", "fail");
    expect(leadOf(latest)).toBeNull();
    expect(marketSummary(latest)!.lead).toBeNull();
  });

  it("leaves the lead to the market as it is, however much worse a result if an authority acts", () => {
    expect(leadOf(market("warn", "fail", { exit_queue: "warn" }))).toMatchObject({ check: "exit_queue", outcome: "warn" });
  });

  it("never raises the trade box's notice, even a result that says a buyer could not sell back after an authority acted", () => {
    const latest = market("warn", "warn").map((r) => (r.check === "token_authorities" || r.check === "authority_acts" ? { ...r, record: { ...r.record, numbers: { ...(r.record.numbers as object), could_not_sell_back: true } } } : r));
    expect(couldNotSellBack(latest)).toEqual([]);
  });
});

describe("a market that refuses every trade", () => {
  it("is one whose every direction was refused, and whose search for another size, when Canary made one, took none (CANARY-79, #416)", () => {
    const refusing = recordOf("refusing", "readable");
    expect(refusesEveryTrade([stored(refusing)])).toEqual(expect.objectContaining({ name: "WrongStatus", number: 6004 }));
    // canary/0.8.0 searched every power of ten and found nothing taken.
    const searched = recordOf("refusing", "readable");
    (searched.numbers as Record<string, unknown>).search = [];
    expect(refusesEveryTrade([stored(searched)])).toEqual(expect.objectContaining({ name: "WrongStatus" }));
    // A small Counterflow pool: every first probe paid nothing, but 10 base units of QUOTE bought X.
    const small = recordOf("refusing", "readable");
    small.reason = "The strategy's current version reads the market. Every direction refuses the first size tried (ZeroOutput: zero_output: the trade would pay nothing), but 1 of its 2 take another size, so the market does not refuse every trade: 10 tokens of A for B.";
    (small.numbers as Record<string, unknown>).search = [{ input: 0, output: 1, amount: 10, result: { Ok: { amount_in: 10, amount_out: 1_969_847_314 } } }];
    expect(refusesEveryTrade([stored(small)])).toBeNull();
    expect(marketSummary([stored(small)])?.lead?.phrase ?? "").not.toMatch(/refuses every trade/);
  });
});
