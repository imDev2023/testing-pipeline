// A curve launch in Aviary (#274; docs/spec/pipescope-launches.md): the Launch tab on its market's page
// with its raise against its threshold, its deadline and time left, its stages and, as it stands, the
// market it graduated into or its refund rate and how to claim; a row's stage chip; and nothing shown
// where a launch cannot be read, said so instead.
import { renderToStaticMarkup } from "react-dom/server";
import type { LaunchSummary, Market, MarketLaunch } from "terminal-api/contract";
import { describe, expect, it } from "vitest";
import { LaunchBody } from "@/components/launch/LaunchPanel";
import { LaunchChip } from "@/components/launch/LaunchChip";
import { canStillChange } from "@/components/launch/LaunchLive";
import { CancelledPanel } from "@/components/launch/CancelledPanel";
import { StrandedLaunchPanel } from "@/components/launch/StrandedLaunchPanel";
import { LAUNCH_CURVE, LAUNCH_PANEL, stageSentence, timeLeft } from "@/content/launches";
import { formatPrice } from "@/format";

const UBC = "ETrmUegraeyB7B6fXBfANmV7w9aEwM3wUEUzFHqo5zAb";
const WSOL = "So11111111111111111111111111111111111111112";
const TOKEN = "DDyYHpnmRXhvYfzG2wHkFnpKyJswksNsxbmW2X3NJ1En";
const NEW_MARKET = "DAVFWEMBuNXSShXGqWj8ACuaApj5ckDxR2pbyP9mus9n";
// 25 Nov 2026, 01:00:00 UTC.
const NOW = Date.UTC(2026, 10, 25, 1) / 1000;
const iso = (s: number) => new Date(s * 1000).toISOString();

const market: Market = {
  address: "C3iX1FDoRCC94bDYcHf1UADeJ52UigXhnQpANNcQ5QhF",
  strategy: UBC,
  market_state: "8anyJiTHcsYdnuMecRGEjgdNTXmgxuG1i9Bvqc71ZK3L",
  created_at: "2026-11-25T00:31:45.000Z",
  created_by: "4xRRweqZGUreu3La5SYKDfj5nHUfrkHGWH2GYYxDdPzj",
  created_signature: null,
  fee_mint: WSOL,
  supports_exact_out: true,
  mints: [
    { mint: TOKEN, symbol: null, token: { symbol: "GRAD", name: "Graduate", image: null }, decimals: 6, vault: null, liquidity: null, flags: [] },
    { mint: WSOL, symbol: "SOL", token: null, decimals: 9, vault: null, liquidity: null, flags: [] },
  ],
  quote_mint: WSOL,
  base_mint: TOKEN,
  stats_24h: { trades: 0, volume_quote: "0" },
  strategy_name: null,
  strategy_metadata: "unreachable",
  flags: [],
  canary: null,
  price_24h: { points: [], change_pct: null },
  launch: null,
};

type Figures = NonNullable<MarketLaunch["launch"]>;
/**
 * A UBC curve shaped as devnet's 0.2 SOL launches are (89abfmks...): V 0.08 SOL, 980M virtual tokens,
 * 700M for sale and 200M held back for its pool, here with 0.05 SOL raised, so 376.9M tokens sold on its
 * invariant (980M − 0.08·980M / 0.13).
 */
const UBC_CURVE: Figures["curve"] = {
  virtual_quote: "80000000",
  quote: "50000000",
  tokens_at_start: "980000000000000",
  sold: "376923076923077",
  for_sale: "700000000000000",
  seeded: "200000000000000",
  fee_in_reserves_bps: 0,
  pool: null,
};
const figures = (over: Partial<Figures>): Figures => ({
  kind: "ubc",
  stage: "on-curve",
  stranded: false,
  status: "on-curve",
  token_mint: TOKEN,
  quote_mint: WSOL,
  raised: "50000000",
  progress: "50000000",
  target: "200000000",
  progress_ppm: 250_000,
  sold: "300000000000000",
  opened_at: iso(NOW - 600),
  deadline_at: null,
  deadline_seconds: null,
  completed_at: null,
  graduation_closes_at: null,
  graduated_at: null,
  graduation_slot: null,
  target_program: "yRptCdde1du1JYR2DcNFtLC1fkp5Asd6rE3XSvZoUFx",
  graduated_program: null,
  graduated_market: null,
  trading_since: null,
  refund: null,
  curve: UBC_CURVE,
  ...over,
});
const read = (launch: Figures | null, unreadable: MarketLaunch["unreadable"] = null): MarketLaunch => ({ market: market.address, strategy: UBC, read_slot: 527_000_123, as_of: iso(NOW), unreadable, launch });

const textOf = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const body = (r: MarketLaunch) => renderToStaticMarkup(<LaunchBody market={market} read={r} now={NOW} />);

describe("the Launch tab", () => {
  it("shows a UBC launch on its curve: its raise against its threshold as a bar and in figures, and no deadline", () => {
    const html = body(read(figures({})));
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-valuenow="25"');
    const text = textOf(html);
    expect(text).toContain("0.05 SOL of 0.2 SOL");
    expect(text).toContain("25.0%");
    expect(text).toContain(LAUNCH_PANEL.noDeadline);
    expect(text).toContain("slot 527,000,123");
  });

  it("counts down to a deadline, from the page's own clock", () => {
    const text = textOf(body(read(figures({ deadline_at: iso(NOW + 3_725) }))));
    expect(text).toContain("1 h 2 min left");
  });

  it("says a curve not funded yet has a deadline of a span from when it opens, never that it has none", () => {
    const text = textOf(body(read(figures({ stage: "awaiting-funds", status: "awaiting-funds", opened_at: null, deadline_seconds: 86_400, raised: "0", progress: "0", progress_ppm: 0 }))));
    expect(text).toContain("1 d 0 h from when it opens");
    expect(text).not.toContain(LAUNCH_PANEL.noDeadline);
  });

  it("lists the stages in order, each with when it was reached or not yet", () => {
    const html = body(read(figures({ stage: "threshold-reached", status: "complete", completed_at: iso(NOW - 60), graduation_closes_at: iso(NOW - 60 + 259_200), progress_ppm: 1_000_000 })));
    const steps = [...html.matchAll(/<li[^>]*data-step="([^"]+)"[^>]*data-reached="(true|false)"/g)].map((m) => [m[1], m[2]]);
    expect(steps).toEqual([
      ["On the curve", "true"],
      ["Threshold reached", "true"],
      ["Graduated", "false"],
      ["Trading in its new market", "false"],
    ]);
    expect(textOf(html)).toContain("2 d 23 h left");
  });

  it("links the market a graduated launch graduated into, and says when trading began there", () => {
    const html = body(read(figures({ stage: "graduated", status: "graduated", progress_ppm: 1_000_000, completed_at: iso(NOW - 3_000), graduated_at: iso(NOW - 2_995), graduated_program: "yRptCdde1du1JYR2DcNFtLC1fkp5Asd6rE3XSvZoUFx", graduated_market: NEW_MARKET, trading_since: iso(NOW - 100) })));
    expect(html).toContain(`href="/markets/${NEW_MARKET}"`);
    expect(textOf(html)).toContain(LAUNCH_PANEL.ubcGraduated);
    expect([...html.matchAll(/data-reached="(true|false)"/g)].map((m) => m[1])).toEqual(["true", "true", "true", "true"]);
  });

  it("says a refunding launch's rate per token, whether the first redemption fixed it, what was redeemed, and how to claim", () => {
    const fixed = textOf(body(read(figures({ stage: "refunding", status: "refunding", deadline_at: iso(NOW - 100), refund: { quote: "79200000", tokens: "487537688442210", redeemed: "100000000000000", fixed: true } }))));
    // 0.0792 SOL over 487,537,688.44221 tokens of 6 decimals.
    expect(fixed).toContain("0.0₉1624 SOL per token");
    expect(fixed).toContain(LAUNCH_PANEL.refundFixed);
    expect(fixed).toContain("Redeemed so far 100M of 487.5M GRAD");
    expect(fixed).toContain(LAUNCH_PANEL.howToClaim);
    const before = textOf(body(read(figures({ stage: "refunding", status: "on-curve", deadline_at: iso(NOW - 100), refund: { quote: "50000000", tokens: "300000000000000", redeemed: "0", fixed: false } }))));
    // Before it, a curve past its deadline refunds the quote raised only (UBC 1.4, #457).
    expect(before).toContain(LAUNCH_PANEL.refundAtDeadline);
    expect(before).not.toContain(LAUNCH_PANEL.refundAtWindow);
    expect(before).toContain("Refunding");
  });

  it("says a curve that missed its 3 days to graduate refunds what its vault holds, launch fees and gifts in it (#457)", () => {
    const text = textOf(
      body(read(figures({ stage: "refunding", status: "complete", progress_ppm: 1_000_000, completed_at: iso(NOW - 300_000), graduation_closes_at: iso(NOW - 40_800), refund: { quote: "225000000", tokens: "700000000000000", redeemed: "0", fixed: false } }))),
    );
    expect(text).toContain(LAUNCH_PANEL.refundAtWindow);
    expect(text).not.toContain(LAUNCH_PANEL.refundAtDeadline);
  });

  it("shows a cancelled launch as cancelled, with no progress, curve, deadline, stages or refund (#457)", () => {
    const html = body(read(figures({ stage: "cancelled", status: "cancelled", opened_at: null, deadline_seconds: 86_400, raised: "0", progress: "0", progress_ppm: 0, sold: "0", curve: { ...UBC_CURVE, quote: "0", sold: "0" } })));
    const text = textOf(html);
    expect(text).toContain(`Cancelled ${LAUNCH_PANEL.cancelled}`);
    expect(html).not.toContain('role="progressbar"');
    expect(html).not.toContain("data-curve");
    expect(html).not.toContain("data-step");
    for (const absent of [LAUNCH_PANEL.deadline, LAUNCH_PANEL.refundRate, LAUNCH_PANEL.howToClaim, LAUNCH_PANEL.raisedOf]) expect(text).not.toContain(absent);
    // Still says where the reading comes from.
    expect(text).toContain("slot 527,000,123");
    expect(text).toContain(LAUNCH_PANEL.source);
  });

  it("says a cancelled launch's market cannot be traded, in the trade box's place (#457)", () => {
    const html = renderToStaticMarkup(<CancelledPanel />);
    expect(html).toContain('aria-label="This market cannot be traded"');
    expect(textOf(html)).toContain(LAUNCH_PANEL.cancelledNoTrade);
    expect(html).not.toContain("<button");
  });

  it("dates a refund that a closed graduation window started from that window, though the curve had a later deadline", () => {
    const html = body(
      read(figures({ stage: "refunding", status: "complete", progress_ppm: 1_000_000, deadline_at: iso(NOW + 300_000), completed_at: iso(NOW - 300_000), graduation_closes_at: iso(NOW - 40_800), refund: { quote: "200000000", tokens: "793100000000000", redeemed: "0", fixed: false } })),
    );
    const step = html.match(/<li[^>]*data-step="Refunding"[^>]*>.*?<\/li>/)![0];
    expect(textOf(step)).toContain("24 Nov 2026, 13:40 UTC");
  });

  it("never says a graduated curve became a pool \"not yet\" when the time of its graduating trade is unknown", () => {
    const text = textOf(body(read(figures({ kind: "sells-out", stage: "graduated", status: "graduated", progress_ppm: 1_000_000, graduated_at: null, graduated_market: market.address, target_program: null }))));
    expect(text).not.toContain("Became a pool not yet");
    expect(text).toContain("Became a pool");
  });

  it("shows a curve that sells out by its tokens sold, and the pool it became in its own market", () => {
    const html = body(
      read(figures({ kind: "sells-out", stage: "graduated", status: "graduated", progress: "990099009900990", target: "990099009900990", progress_ppm: 1_000_000, raised: "992000000", graduated_at: iso(NOW - 50), graduated_market: market.address, target_program: null, trading_since: null })),
    );
    expect(textOf(html)).toContain(LAUNCH_PANEL.sellsOutGraduated);
    expect([...html.matchAll(/data-step="([^"]+)"/g)].map((m) => m[1])).toEqual(LAUNCH_PANEL.steps.sellsOut);
  });

  it("shows no figure where the launch cannot be read, and says why", () => {
    for (const why of ["layout", "unpublished", "missing"] as const) {
      const html = body(read(null, why));
      expect(textOf(html)).toContain(LAUNCH_PANEL.unreadable[why]);
      expect(html).not.toContain("progressbar");
    }
  });

  // Version 1.5, which devnet runs since 27 Dec 2026, reads only its own curves (#471).
  it("names the source it reads the curve from, at the version devnet runs", () => {
    const html = body(read(figures({})));
    expect(html).toContain("https://github.com/MetalLegBob/pipeline-ubc/blob/9182bd2ab76298ca2f50d6f26e82dfce0bf84450/programs/bonding-curve/src/lib.rs");
    expect(html).toMatch(/version 1\.5 \(GitHub\)<\/a>\.<\/p>/);
  });

  it("names a stranded curve's source at the last version that read it, 1.4", () => {
    const html = body(read(figures({ stranded: true })));
    expect(html).toContain("https://github.com/MetalLegBob/pipeline-ubc/blob/aa953c94e71491d6431263c6dbc7b408f08a749a/programs/bonding-curve/src/lib.rs");
    expect(html).toMatch(/version 1\.4, the last that read this curve \(GitHub\)<\/a>\.<\/p>/);
  });
});

describe("a stranded launch on the Launch tab (#471)", () => {
  it("says a curve its program no longer reads is stranded, with its figures as last recorded, and no deadline, stages, curve to buy along or refund rate", () => {
    const html = body(read(figures({ stranded: true, deadline_at: iso(NOW + 3_600), refund: null })));
    const text = textOf(html);
    expect(text).toContain(`Stranded ${LAUNCH_PANEL.stranded}`);
    expect(html).toContain('role="progressbar"');
    expect(html).not.toContain("data-step");
    expect(html).not.toContain("data-buy");
    for (const absent of [LAUNCH_PANEL.deadline, LAUNCH_PANEL.refundRate, LAUNCH_PANEL.howToClaim, LAUNCH_PANEL.onCurveUbc]) expect(text).not.toContain(absent);
    // Its page has no trade box to quote, and no empty list of facts leaves a gap in the tab.
    expect(text).toContain(LAUNCH_CURVE.notAQuoteStranded);
    expect(text).not.toContain(LAUNCH_CURVE.notAQuote);
    expect(html).not.toMatch(/<dl[^>]*><\/dl>/);
  });

  it("keeps what a stranded curve's account records of a refund under way, and says nobody can redeem any more", () => {
    const text = textOf(body(read(figures({ stranded: true, stage: "refunding", status: "refunding", refund: { quote: "79200000", tokens: "487537688442210", redeemed: "487537688442210", fixed: true } }))));
    expect(text).toContain(`Stranded ${LAUNCH_PANEL.stranded}`);
    expect(text).toContain(LAUNCH_PANEL.refundRate);
    expect(text).toContain(LAUNCH_PANEL.redeemed);
    expect(text).toContain(LAUNCH_PANEL.strandedRefund);
    expect(text).not.toContain(LAUNCH_PANEL.howToClaim);
  });

  it("shows a stranded launch that graduated as graduated, its new market unaffected", () => {
    const html = body(read(figures({ stranded: true, stage: "graduated", status: "graduated", progress_ppm: 1_000_000, graduated_market: NEW_MARKET, trading_since: iso(NOW - 60) })));
    const text = textOf(html);
    expect(text).toContain(`Graduated ${LAUNCH_PANEL.ubcGraduated}`);
    expect(text).toContain(LAUNCH_PANEL.strandedGraduated);
    expect(html).toContain("data-step");
  });

  it("says a stranded launch's market cannot be traded, in the trade box's place", () => {
    const html = renderToStaticMarkup(<StrandedLaunchPanel />);
    expect(html).toContain('aria-label="This market cannot be traded"');
    expect(textOf(html)).toContain(LAUNCH_PANEL.strandedNoTrade);
    expect(html).not.toContain("<button");
  });
});

describe("the curve's shape on the Launch tab (#305)", () => {
  /** The curve's chart and its words, apart from the rest of the tab. */
  const curvePart = (html: string) => html.match(/<section[^>]*data-curve[^>]*>.*?<\/section>/s)?.[0] ?? null;

  it("draws price against tokens sold, with its first token, where it stands now and graduation marked, each with its price", () => {
    const html = curvePart(body(read(figures({}))))!;
    expect(html).not.toBeNull();
    expect(html).toContain('role="img"');
    const marks = [...html.matchAll(/data-mark="([a-z]+)"/g)].map((m) => m[1]);
    expect(marks).toEqual(expect.arrayContaining(["start", "now", "graduation"]));
    const text = textOf(html);
    // V / virtual tokens; (V + raised) / (virtual tokens − sold); T / P: 0.2 SOL over 200M tokens.
    expect(text).toContain(`${LAUNCH_CURVE.start} ${formatPrice(0.08 / 980_000_000)} SOL`);
    expect(text).toContain(`${LAUNCH_CURVE.now} ${formatPrice(0.13 / ((980_000_000_000_000 - 376_923_076_923_077) / 1e6))} SOL`);
    expect(text).toContain(`${LAUNCH_CURVE.graduation} ${formatPrice(0.2 / 200_000_000)} SOL`);
    expect(text).toContain(LAUNCH_CURVE.nowIs);
  });

  it("says in plain words how many times the price rises to graduation, and what is held back for the pool", () => {
    const text = textOf(curvePart(body(read(figures({}))))!);
    // (980 / 280)² = 12.25 on the curve's invariant when it opened; its rounding since leaves it a hair either side.
    expect(text).toMatch(/rises 12\.[23] times/);
    expect(text).toMatch(/200M GRAD .*are held back to seed its pool at graduation/);
  });

  it("says what buys of 1%, 10% and 50% of the curve's whole raise would move the price to, and the quote that buys every token left", () => {
    const text = textOf(curvePart(body(read(figures({}))))!);
    // The whole raise is the 0.2 SOL threshold; 0.15 SOL completes it.
    for (const size of ["0.002 SOL", "0.02 SOL", "0.1 SOL"]) expect(text).toContain(`${size} into the curve`);
    expect(text).toMatch(/0\.15 SOL into the curve buys every token left/);
    expect(text).toContain(LAUNCH_CURVE.amountsAfterFees);
    expect(text).toContain(LAUNCH_CURVE.notAQuote);
  });

  it("shows no buys on a curve that no longer trades on its line, and marks where it stopped", () => {
    for (const over of [
      { stage: "threshold-reached", status: "complete", curve: { ...UBC_CURVE, quote: "200000000", sold: "700000000000000" } },
      { stage: "refunding", status: "refunding", refund: { quote: "50000000", tokens: "376923076923077", redeemed: "0", fixed: true } },
      { stage: "graduated", status: "graduated", curve: { ...UBC_CURVE, quote: "200000000", sold: "700000000000000" } },
    ] as Partial<Figures>[]) {
      const text = textOf(curvePart(body(read(figures(over))))!);
      expect(text).not.toContain("into the curve");
      expect(text).toContain(LAUNCH_CURVE.stoppedAt);
    }
  });

  it("shows a curve that sold out with its pool's price now beside its line", () => {
    const sellsOut = {
      kind: "sells-out",
      stage: "graduated",
      status: "graduated",
      target_program: null,
      graduated_market: market.address,
      curve: { virtual_quote: "100010001000", quote: null, tokens_at_start: "1000100010001000", sold: "990099009900990", for_sale: "990099009900990", seeded: "9900990099010", fee_in_reserves_bps: 0, pool: { quote: "5000000000", tokens: "9000000000000" } },
    } as Partial<Figures>;
    const text = textOf(curvePart(body(read(figures(sellsOut))))!);
    expect(text).toContain(`${LAUNCH_CURVE.poolNow} ${formatPrice(5 / 9_000_000)} SOL`);
    expect(text).not.toContain("into the curve");
    // ((virtual tokens + for sale) / virtual tokens)² = 100².
    expect(text).toContain("rises 10,000 times");
  });

  it("says the gacha curve's kept fee lifts the prices ahead", () => {
    const text = textOf(curvePart(body(read(figures({ kind: "sells-out", curve: { ...UBC_CURVE, fee_in_reserves_bps: 5 } }))))!);
    expect(text).toContain(LAUNCH_CURVE.feeInReserves);
  });

  it("says it draws no curve from figures that make no line, rather than failing the tab", () => {
    const html = curvePart(body(read(figures({ curve: { ...UBC_CURVE, tokens_at_start: UBC_CURVE.for_sale } }))))!;
    expect(textOf(html)).toContain(LAUNCH_CURVE.cannotDraw);
    expect(html).not.toContain('role="img"');
  });

  it("keeps a point a hair past graduation inside the chart", () => {
    const html = curvePart(body(read(figures({ stage: "threshold-reached", status: "complete", curve: { ...UBC_CURVE, quote: "200000001", sold: "700000000000001" } }))))!;
    const top = Number(html.match(/data-mark="now" style="left:[^;]+;top:([\d.-]+)%/)![1]);
    expect(top).toBeGreaterThanOrEqual(0);
  });


  it("draws no curve where the launch cannot be read, and says so", () => {
    for (const why of ["layout", "unpublished", "missing"] as const) {
      const html = body(read(null, why));
      expect(curvePart(html)).toBeNull();
      expect(textOf(html)).toContain("draws no curve");
    }
  });
});

describe("a row's launch chip", () => {
  const chip = (launch: LaunchSummary) => renderToStaticMarkup(<LaunchChip launch={launch} />);

  it("shows a launch on its curve as a bar and its share, with the full sentence in its tip", () => {
    const launch: LaunchSummary = { kind: "ubc", stage: "on-curve", stranded: false, progress_ppm: 425_000, graduated_market: null };
    const html = chip(launch);
    expect(textOf(html)).toContain("42.5%");
    expect(html).toContain('role="progressbar"');
    expect(textOf(html)).toContain(stageSentence(launch));
  });

  // #401 (#308's newcomer test, finding 8): a bare "0.0%" said nothing until hovered.
  it("says inline what its share is of: raised for a UBC launch, sold for a curve that sells out", () => {
    const words = (launch: LaunchSummary) => textOf(chip(launch).match(/<button[^>]*>.*?<\/button>/)![0]);
    expect(words({ kind: "ubc", stage: "on-curve", stranded: false, progress_ppm: 0, graduated_market: null })).toBe("0.0% raised");
    expect(words({ kind: "sells-out", stage: "on-curve", stranded: false, progress_ppm: 238_000, graduated_market: null })).toBe("23.8% sold");
  });

  it("says a stranded launch is stranded, in a word and in its tip, unless it graduated or was cancelled (#471)", () => {
    const stranded: LaunchSummary = { kind: "ubc", stage: "on-curve", stranded: true, progress_ppm: 425_000, graduated_market: null };
    const html = chip(stranded);
    expect(textOf(html.match(/<button[^>]*>.*?<\/button>/)![0])).toBe("Stranded");
    expect(html).not.toContain('role="progressbar"');
    expect(textOf(html)).toContain(stageSentence(stranded));
    expect(stageSentence(stranded)).toContain("can no longer be traded, graduated or redeemed");
    expect(textOf(chip({ ...stranded, stage: "refunding" }))).toContain("Stranded");
    expect(textOf(chip({ ...stranded, stage: "graduated", progress_ppm: 1_000_000, graduated_market: NEW_MARKET }))).toContain("Graduated");
  });

  it("names every other stage in a word, never in colour alone", () => {
    expect(textOf(chip({ kind: "ubc", stage: "graduated", stranded: false, progress_ppm: 1_000_000, graduated_market: NEW_MARKET }))).toContain("Graduated");
    expect(textOf(chip({ kind: "ubc", stage: "refunding", stranded: false, progress_ppm: 396_000, graduated_market: null }))).toContain("Refunding");
    expect(textOf(chip({ kind: "ubc", stage: "threshold-reached", stranded: false, progress_ppm: 1_000_000, graduated_market: null }))).toContain("Threshold reached");
  });
});

describe("time left", () => {
  it("is written in its two largest units", () => {
    expect([timeLeft(45), timeLeft(125), timeLeft(3_725), timeLeft(259_140)]).toEqual(["45 s", "2 min 5 s", "1 h 2 min", "2 d 23 h"]);
  });
});

describe("reading a launch again", () => {
  it("goes on while a launch can still change, and stops once graduated, refunding at a fixed rate, or unreadable", () => {
    expect(canStillChange(read(figures({})))).toBe(true);
    expect(canStillChange(read(figures({ stage: "threshold-reached", status: "complete" })))).toBe(true);
    expect(canStillChange(read(figures({ stage: "refunding", refund: { quote: "1", tokens: "1", redeemed: "0", fixed: false } })))).toBe(true);
    expect(canStillChange(read(figures({ stage: "refunding", status: "refunding", refund: { quote: "1", tokens: "1", redeemed: "0", fixed: true } })))).toBe(false);
    expect(canStillChange(read(figures({ stage: "graduated", status: "graduated", trading_since: iso(NOW) })))).toBe(false);
    // Graduated, but its new market's first trade is still to come.
    expect(canStillChange(read(figures({ stage: "graduated", status: "graduated", trading_since: null })))).toBe(true);
    expect(canStillChange(read(figures({ stage: "cancelled", status: "cancelled" })))).toBe(false);
    // Nothing moves a curve its program no longer reads (#471), but a graduated one's new market can still first trade.
    expect(canStillChange(read(figures({ stranded: true })))).toBe(false);
    expect(canStillChange(read(figures({ stranded: true, stage: "graduated", status: "graduated", trading_since: null })))).toBe(true);
    expect(canStillChange(read(null, "layout"))).toBe(false);
    expect(canStillChange(read(null, "missing"))).toBe(true);
  });
});
