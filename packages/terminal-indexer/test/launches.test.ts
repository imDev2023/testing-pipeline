// A curve launch read from its market state (#274; docs/spec/pipescope-launches.md), on real devnet
// accounts read on 2026-11-30 (fixtures/launch-states.json), each checked against what Pipeline's
// hosted devnet API's `graduation` object said of the same curve that minute: the hosted API is a test
// oracle here, never a source (ADR 0003).
import { describe, expect, it } from "vitest";
import states from "./fixtures/launch-states.json" with { type: "json" };
import { graduatedMarketOf, launchOf, launchStage, progressPpm, refundsFrom, type Launch } from "../src/launches";

type Hosted = {
  status: string;
  raised: string;
  threshold: string;
  opened_at: string | null;
  deadline_at: string | null;
  completed_at: string | null;
  graduated_at: string | null;
  graduation_closes_at: string | null;
  graduated_program: string | null;
  graduated_market: string | null;
  refund_quote: string;
  refund_tokens: string;
  redeemed: string;
};
type Fixture = { strategy: string; market_state: string; mints: string[]; data: string; hosted_graduation: Hosted | null };

const UBC = "ETrmUegraeyB7B6fXBfANmV7w9aEwM3wUEUzFHqo5zAb";
const LAUNCH_CURVE = "4scUVyL9JbLjvkppBk8PYNGRPMCQfp7ppdBFkthDYPLA";
const PERP_CURVE = "4LHmX6x7xgB2eNeuRsuF3U3huhFoyfYeddRLzsBwzvPc";
const GACHA_CURVE = "2TmcmquxnCB8AHoLmLJFYxZnVQdm9pREMEsmHqByQq7G";
const PIPEUP = "4iXya1F7TozDVKnBCCjUL1pHe1xgneC2qqhVjW4rEFNo";

const markets = Object.entries(states.markets as Record<string, Fixture>);
const bytes = (f: Fixture) => Uint8Array.from(Buffer.from(f.data, "base64"));
const seconds = (iso: string | null) => (iso === null ? null : Date.parse(iso) / 1000);
const fixture = (address: string) => (states.markets as Record<string, Fixture>)[address]!;

describe("a Pipeline UBC launch read from its curve account", () => {
  const ubc = markets.filter(([, f]) => f.strategy === UBC && f.hosted_graduation);

  it("has each launch on devnet in hand: five graduated and one refunding", () => {
    expect(ubc.map(([, f]) => f.hosted_graduation!.status).sort()).toEqual(["graduated", "graduated", "graduated", "graduated", "graduated", "refunding"]);
  });

  it.each(ubc)("reads %s as the hosted API's graduation object says", (_market, f) => {
    const hosted = f.hosted_graduation!;
    const read = launchOf(UBC, bytes(f));
    expect(read).toMatchObject({ ok: true });
    if (!read?.ok) return;
    const l = read.launch;
    expect(l.kind).toBe("ubc");
    expect(l.status).toBe(hosted.status === "trading" ? "on-curve" : hosted.status);
    expect(String(l.raised)).toBe(hosted.raised);
    expect(String(l.target)).toBe(hosted.threshold);
    expect(l.openedAt).toBe(seconds(hosted.opened_at));
    expect(l.deadlineAt).toBe(seconds(hosted.deadline_at));
    expect(l.completedAt).toBe(seconds(hosted.completed_at));
    expect(l.graduatedAt).toBe(seconds(hosted.graduated_at));
    expect(l.graduationClosesAt).toBe(seconds(hosted.graduation_closes_at));
    expect(l.graduatedProgram).toBe(hosted.graduated_program);
    expect(l.refund && { quote: String(l.refund.quote), tokens: String(l.refund.tokens), redeemed: String(l.refund.redeemed) }).toEqual(
      hosted.status === "refunding" ? { quote: hosted.refund_quote, tokens: hosted.refund_tokens, redeemed: hosted.redeemed } : null,
    );
  });

  it.each(ubc.filter(([, f]) => f.hosted_graduation!.graduated_market))("finds the market %s graduated into, at the router's address for it", async (_market, f) => {
    const read = launchOf(UBC, bytes(f));
    expect(read?.ok && (await graduatedMarketOf(read.launch))).toBe(f.hosted_graduation!.graduated_market);
  });

  it("finds no graduated market for a launch that has not graduated", async () => {
    const read = launchOf(UBC, bytes(fixture("89abfmksRM6SGH58Ffp2CJTQgMgFRyeRY53KHQduXpHS")));
    expect(read?.ok && (await graduatedMarketOf(read.launch))).toBeNull();
  });

  it("reads the mints the curve trades, the token first and the quote second, as the router lists them", () => {
    const f = fixture("95nsb8xULDViFvqqJdfj4Ztfpz3GFhBGh1LVkT6dKRJC");
    const read = launchOf(UBC, bytes(f));
    expect(read?.ok && [read.launch.tokenMint, read.launch.quoteMint]).toEqual(f.mints);
  });

  it("keeps the deadline of a curve of an existing token that is not funded yet, as a span from when it opens", () => {
    const data = bytes(fixture("89abfmksRM6SGH58Ffp2CJTQgMgFRyeRY53KHQduXpHS"));
    const view = new DataView(data.buffer);
    data[8] = 0; // AwaitingFunds
    view.setBigInt64(486, 0n, true); // opened_at: 0 until funded
    view.setBigInt64(494, 86_400n, true); // deadline_seconds
    const read = launchOf(UBC, data);
    expect(read).toMatchObject({ ok: true, launch: { status: "awaiting-funds", openedAt: null, deadlineAt: null, deadlineSeconds: 86_400 } });
  });

  it("reads a launch its leftover recipient cancelled before it opened as cancelled (UBC 1.4, #457), and a status no version writes as unreadable", () => {
    const data = bytes(fixture("89abfmksRM6SGH58Ffp2CJTQgMgFRyeRY53KHQduXpHS"));
    const view = new DataView(data.buffer);
    data[8] = 5; // Cancelled
    for (const at of [306, 314, 486]) view.setBigUint64(at, 0n, true); // nothing sold, nothing raised, never opened
    const read = launchOf(UBC, data);
    expect(read).toMatchObject({ ok: true, launch: { status: "cancelled", raised: 0n, openedAt: null, deadlineAt: null, refund: null } });
    if (!read?.ok) return;
    expect(launchStage(read.launch, 1_800_000_000)).toBe("cancelled");
    expect(refundsFrom(read.launch)).toBeNull();
    data[8] = 6;
    expect(launchOf(UBC, data)).toEqual({ ok: false, why: "layout" });
  });

  it("cannot read a curve an earlier version wrote, whose layout differs", () => {
    expect(launchOf(UBC, bytes(fixture("DsCpSaT1HSSEgyYcH6xQToM623z9vpQ2hoqiQBFpEuVj")))).toEqual({ ok: false, why: "layout" });
  });
});

describe("a curve that sells out into a pool in its own market", () => {
  it("reads the launch curve's sold share and raise while on its curve", () => {
    const f = fixture("DAWRtFaUTuRWrH3SVtJetCvYBbvYvkR4tneMqtCwZsEf");
    const read = launchOf(LAUNCH_CURVE, bytes(f));
    expect(read).toMatchObject({ ok: true, launch: { kind: "sells-out", deadlineAt: null, graduatedProgram: null, refund: null } });
    if (!read?.ok) return;
    expect([read.launch.quoteMint, read.launch.tokenMint]).toEqual(f.mints);
    expect(read.launch.progress).toBeLessThanOrEqual(read.launch.target);
  });

  it("reads the perp curve, the launch curve with a treasury, by the same rule", () => {
    const f = fixture("4dQ9LNDqPqGG32wJqRKPGK2k7hxFcVDteYUNq36Ftwqj");
    const read = launchOf(PERP_CURVE, bytes(f));
    expect(read).toMatchObject({ ok: true, launch: { kind: "sells-out" } });
    if (read?.ok) expect([read.launch.quoteMint, read.launch.tokenMint]).toEqual(f.mints);
  });

  it("reads the gacha curve's own layout", () => {
    const f = fixture("CmDa9bCsmeDHNUp2KYv9DEGMA2nhQcxCkwQoZ7GfagVh");
    const read = launchOf(GACHA_CURVE, bytes(f));
    expect(read).toMatchObject({ ok: true, launch: { kind: "sells-out" } });
    if (read?.ok) expect([read.launch.quoteMint, read.launch.tokenMint]).toEqual(f.mints);
  });

  it("cannot read markets their first versions wrote", () => {
    expect(launchOf(LAUNCH_CURVE, bytes(fixture("CpA1g1zdf2JXC9mxqqdc48nJg63Z8FYdsqZQvLpiaLdS")))).toEqual({ ok: false, why: "layout" });
    expect(launchOf(GACHA_CURVE, bytes(fixture("5cNpJXz2Nf3gohTR6JWUBSQgZd6HTT9PWoxjQbK413Qg")))).toEqual({ ok: false, why: "layout" });
  });
});

describe("a curve's figures for its shape (#305), at their offsets in each published source", () => {
  const curveOf = (strategy: string, market: string) => {
    const read = launchOf(strategy, bytes(fixture(market)));
    return read?.ok ? read.launch.curve : undefined;
  };

  it("reads UBC's virtual reserves, its tokens for sale and those it seeds its pool with, on which its last token's price is the pool's opening price", () => {
    const curve = curveOf(UBC, "89abfmksRM6SGH58Ffp2CJTQgMgFRyeRY53KHQduXpHS");
    expect(curve).toEqual({
      virtualQuote: 80_000_000n,
      quote: 79_200_000n,
      tokensAtStart: 980_000_000_000_000n,
      sold: 487_537_688_442_210n,
      forSale: 700_000_000_000_000n,
      seeded: 200_000_000_000_000n,
      feeInReservesBps: 0,
      pool: null,
    });
    // pipeline-curve-math's `solve_split`: (V + T) / (virtual_tokens − S) is the pool's T / P.
    const c = curve!;
    expect((c.virtualQuote + 200_000_000n) * c.seeded).toBe(200_000_000n * (c.tokensAtStart - c.forSale));
  });

  it("reads the launch curve's virtual reserves beside its tokens left, so its token side at the start is its virtual tokens and all it sells", () => {
    expect(curveOf(LAUNCH_CURVE, "DAWRtFaUTuRWrH3SVtJetCvYBbvYvkR4tneMqtCwZsEf")).toEqual({
      virtualQuote: 100_010_001_000n,
      quote: 99_500_000n,
      tokensAtStart: 10_001_000_100_010n + 990_099_009_900_990n,
      sold: 990_099_009_900_990n - 989_104_998_843_088n,
      forSale: 990_099_009_900_990n,
      seeded: 1_000_000_000_000_000n - 990_099_009_900_990n,
      feeInReservesBps: 0,
      pool: null,
    });
  });

  it("reads the perp curve by the launch curve's rule", () => {
    expect(curveOf(PERP_CURVE, "4dQ9LNDqPqGG32wJqRKPGK2k7hxFcVDteYUNq36Ftwqj")).toMatchObject({ virtualQuote: 100_010_001_000n, quote: 992_000_000n, sold: 990_099_009_900_990n - 980_276_440_049_914n, feeInReservesBps: 0 });
  });

  it("reads the gacha curve's own layout, with the curve fee it keeps in its reserves", () => {
    expect(curveOf(GACHA_CURVE, "CmDa9bCsmeDHNUp2KYv9DEGMA2nhQcxCkwQoZ7GfagVh")).toEqual({
      virtualQuote: 30_000_000_000n,
      quote: 1_997_000_000n,
      tokensAtStart: 280_000_000_000_000n + 793_100_000_000_000n,
      sold: 793_100_000_000_000n - 726_157_019_627_454n,
      forSale: 793_100_000_000_000n,
      seeded: 1_000_000_000_000_000n - 793_100_000_000_000n,
      feeInReservesBps: 5,
      pool: null,
    });
  });

  it("holds back nothing, rather than a negative count, when an account's supply is below its tokens for sale, and still reads its progress", () => {
    const d = bytes(fixture("DAWRtFaUTuRWrH3SVtJetCvYBbvYvkR4tneMqtCwZsEf")).slice();
    new DataView(d.buffer).setBigUint64(168, 1n, true);
    const read = launchOf(LAUNCH_CURVE, d);
    expect(read).toMatchObject({ ok: true, launch: { curve: { seeded: 0n } } });
  });

  it("reads a curve that sold out as a pool, its line ended and its reserves the pool's", () => {
    const f = fixture("DAWRtFaUTuRWrH3SVtJetCvYBbvYvkR4tneMqtCwZsEf");
    const d = bytes(f).slice();
    const view = new DataView(d.buffer);
    // As the launch curve leaves it at the buy that takes the last curve token: graduated, its reserves the pool's.
    d[204] = 1;
    view.setBigUint64(205, 5_000_000_000n, true);
    view.setBigUint64(213, 9_000_000_000_000n, true);
    const read = launchOf(LAUNCH_CURVE, d);
    expect(read?.ok && read.launch.curve).toMatchObject({ quote: null, sold: 990_099_009_900_990n, pool: { quote: 5_000_000_000n, tokens: 9_000_000_000_000n } });
  });
});

describe("strategies whose launches Aviary cannot read", () => {
  it("cannot read PipeUp's curves, whose source is not published", () => {
    expect(launchOf(PIPEUP, bytes(fixture("EdMom6pkDgCgXZFSmrEadPRnZDEyqbAg9xDVKrnusSQT")))).toEqual({ ok: false, why: "unpublished" });
  });

  it("knows no launch on a strategy that is no curve", () => {
    expect(launchOf("yRptCdde1du1JYR2DcNFtLC1fkp5Asd6rE3XSvZoUFx", new Uint8Array(100))).toBeNull();
  });

  it("knows no state at all as no launch read", () => {
    expect(launchOf(UBC, null)).toEqual({ ok: false, why: "missing" });
  });
});

describe("where a launch stands at a moment", () => {
  const read = launchOf(UBC, bytes(fixture("95nsb8xULDViFvqqJdfj4Ztfpz3GFhBGh1LVkT6dKRJC")));
  if (!read?.ok) throw new Error("the fixture's curve did not read");
  const base: Launch = { ...read.launch, status: "on-curve", completedAt: null, graduatedAt: null, graduationClosesAt: null, graduatedProgram: null, graduatedMarketState: null, deadlineAt: null, raised: 5n, progress: 5n, target: 20n };
  const at = 1_800_000_000;

  it("is on its curve while it raises, with no deadline", () => {
    expect(launchStage(base, at)).toBe("on-curve");
    expect(refundsFrom(base)).toBeNull();
    expect(progressPpm(base)).toBe(250_000);
  });

  it("refunds from its deadline when it has not completed by then, though its account still says it trades", () => {
    const due = { ...base, deadlineAt: at };
    expect(launchStage(due, at - 1)).toBe("on-curve");
    expect(launchStage(due, at)).toBe("refunding");
    expect(refundsFrom(due)).toBe(at);
  });

  it("has reached its threshold while it waits to graduate, and refunds once the 3 days to graduate are over", () => {
    const complete = { ...base, status: "complete" as const, raised: 20n, progress: 20n, completedAt: at, graduationClosesAt: at + 259_200 };
    expect(launchStage(complete, at + 259_199)).toBe("threshold-reached");
    expect(launchStage(complete, at + 259_200)).toBe("refunding");
    expect(refundsFrom(complete)).toBe(at + 259_200);
    expect(progressPpm(complete)).toBe(1_000_000);
  });

  it("refunds for good once its first redemption fixed the rate, and stays graduated once graduated", () => {
    expect(launchStage({ ...base, status: "refunding" }, at)).toBe("refunding");
    expect(refundsFrom({ ...base, status: "refunding" })).toBe(0);
    expect(launchStage({ ...base, status: "graduated", deadlineAt: at - 10 }, at)).toBe("graduated");
  });

  it("waits for its tokens before it opens, for a curve of an existing token", () => {
    expect(launchStage({ ...base, status: "awaiting-funds" }, at)).toBe("awaiting-funds");
  });

  it("stays cancelled for good once cancelled, whatever deadline it was launched with", () => {
    const cancelled = { ...base, status: "cancelled" as const, deadlineAt: at - 10 };
    expect(launchStage(cancelled, at)).toBe("cancelled");
    expect(refundsFrom(cancelled)).toBeNull();
  });

  it("counts a share past its target, as a curve's rounding can leave, as the whole", () => {
    expect(progressPpm({ ...base, progress: 21n })).toBe(1_000_000);
    expect(progressPpm({ ...base, target: 0n })).toBe(0);
  });
});
