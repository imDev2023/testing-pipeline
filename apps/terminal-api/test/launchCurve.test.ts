// A launch curve's shape (#305; docs/spec/pipescope-launches.md, The curve's shape), on curves read on
// devnet: the recorded accounts of packages/terminal-indexer/test/fixtures/launch-states.json, read
// through the indexer's readers, and checked against what each curve's published source says of it.
import { readFileSync } from "node:fs";
import { launchOf, type LaunchCurve } from "terminal-indexer";
import { describe, expect, it } from "vitest";
import { buyMove, curveFigures, exampleBuys, ticksApart, type Scale } from "../src/launchCurve";

type Fixture = { strategy: string; data: string };
type Recorded = { strategy: string; data: string; tokenDecimals: number; quoteDecimals: number; buy: { net_sent: string; strategy_amount_out: string }; sell: { net_sent: string; strategy_amount_out: string } };
const RECORDED = JSON.parse(readFileSync(`${import.meta.dirname}/fixtures/launch-curves.json`, "utf8")) as { markets: Record<string, Recorded> };
const STATES = JSON.parse(readFileSync(`${import.meta.dirname}/../../../packages/terminal-indexer/test/fixtures/launch-states.json`, "utf8")) as { markets: Record<string, Fixture> };

const UBC = "ETrmUegraeyB7B6fXBfANmV7w9aEwM3wUEUzFHqo5zAb";
const LAUNCH_CURVE = "4scUVyL9JbLjvkppBk8PYNGRPMCQfp7ppdBFkthDYPLA";
const GACHA_CURVE = "2TmcmquxnCB8AHoLmLJFYxZnVQdm9pREMEsmHqByQq7G";
/** Every readable curve on devnet trades a 6-decimal token against wrapped SOL. */
const SCALE: Scale = { tokenDecimals: 6, quoteDecimals: 9 };

function curveOf(market: string): LaunchCurve {
  const f = STATES.markets[market]!;
  const read = launchOf(f.strategy, Uint8Array.from(Buffer.from(f.data, "base64")));
  if (!read?.ok) throw new Error(`${market} does not read`);
  return read.launch.curve;
}

/** A UBC launch refunding with 0.0792 SOL raised of its 0.2 SOL threshold: V 0.08 SOL, 980M virtual tokens, 700M for sale, 200M seeded. */
const UBC_REFUNDING = curveOf("89abfmksRM6SGH58Ffp2CJTQgMgFRyeRY53KHQduXpHS");
/** The launch curve, on its curve with 0.0995 SOL raised. */
const LAUNCH_ON_CURVE = curveOf("DAWRtFaUTuRWrH3SVtJetCvYBbvYvkR4tneMqtCwZsEf");
/** The gacha curve, on its curve, its 0.05% curve fee kept in its reserves. */
const GACHA_ON_CURVE = curveOf("CmDa9bCsmeDHNUp2KYv9DEGMA2nhQcxCkwQoZ7GfagVh");

const relative = (a: number, b: number) => Math.abs(a - b) / b;

describe("a launch curve's shape", () => {
  it("ends UBC's line at its pool's opening price, the threshold over the tokens seeded, and rises (virtual tokens over those left at graduation) squared", () => {
    const f = curveFigures(UBC_REFUNDING, SCALE)!;
    // pipeline-curve-math's `solve_split`: the last curve token's price is T / P, 0.2 SOL over 200M tokens.
    expect(relative(f.graduation.price, 0.2 / 200_000_000)).toBeLessThan(1e-12);
    expect(f.graduation.sold).toBe(700_000_000_000_000n);
    // Its first token's price is V over its virtual tokens: 0.08 SOL over 980M.
    expect(relative(f.start.price, 0.08 / 980_000_000)).toBeLessThan(1e-12);
    expect(relative(f.rise, (980 / 280) ** 2)).toBeLessThan(1e-9);
  });

  it("rises ten thousand times along the launch curve, as its docs' default preset does from a $100k to a $1B market cap, and stands on its line where its reserves put it", () => {
    const f = curveFigures(LAUNCH_ON_CURVE, SCALE)!;
    // launch-curve f143081: `virtual_token` = r·curve_supply / (1 − r) with r = 1/√M, so M = ((virtual_token + curve_supply) / virtual_token)².
    expect(relative(f.rise, ((10_001_000_100_010 + 990_099_009_900_990) / 10_001_000_100_010) ** 2)).toBeLessThan(1e-9);
    expect(Math.round(f.rise)).toBe(10_000);
    // Its next token's price: (virtual quote + quote reserve) / (virtual token + token reserve), 0.1000 SOL over 999.1M tokens.
    expect(relative(f.now.price, ((100_010_001_000 + 99_500_000) / 1e9) / ((10_001_000_100_010 + 989_104_998_843_088) / 1e6))).toBeLessThan(1e-12);
    expect(f.now.sold).toBe(990_099_009_900_990n - 989_104_998_843_088n);
    expect(f.poolPrice).toBeNull();
  });

  it("draws the gacha curve on the invariant its kept curve fee lifted, so its point now is on its line and its graduation a little above where it opened to end", () => {
    const f = curveFigures(GACHA_ON_CURVE, SCALE)!;
    const opened = GACHA_ON_CURVE.virtualQuote * GACHA_ON_CURVE.tokensAtStart;
    const now = (GACHA_ON_CURVE.virtualQuote + GACHA_ON_CURVE.quote!) * (GACHA_ON_CURVE.tokensAtStart - GACHA_ON_CURVE.sold);
    expect(now).toBeGreaterThan(opened);
    expect(relative(f.priceAt(f.now.sold), f.now.price)).toBeLessThan(1e-9);
    // The first token at its starting reserves, 30 SOL over 1,073.1M tokens.
    expect(relative(f.start.price, 30 / 1_073_100_000)).toBeLessThan(1e-12);
    const left = Number(GACHA_ON_CURVE.tokensAtStart - GACHA_ON_CURVE.forSale) / 1e6;
    const openedEnd = Number(opened) / 1e15 / left ** 2;
    expect(f.graduation.price / openedEnd).toBeCloseTo(Number(now) / Number(opened), 9);
  });

  it("completes UBC's curve with what is left of its threshold, and a buy short of it leaves tokens on the line", () => {
    const f = curveFigures(UBC_REFUNDING, SCALE)!;
    // 0.2 SOL threshold less 0.0792 SOL raised, up to the curve's rounding in its favour.
    expect(Number(f.toComplete - 120_800_000n)).toBeGreaterThanOrEqual(0);
    expect(Number(f.toComplete - 120_800_000n)).toBeLessThan(10);
    expect(buyMove(UBC_REFUNDING, SCALE, f.toComplete)).toBeNull();
    const short = buyMove(UBC_REFUNDING, SCALE, f.toComplete - 1_000_000n)!;
    expect(short.tokens).toBeLessThan(UBC_REFUNDING.forSale - UBC_REFUNDING.sold);
    expect(short.priceAfter).toBeLessThan(f.graduation.price);
    expect(f.wholeRaise).toBe(200_000_000n);
  });

  it("moves the price as the curve's own out_given_in fills a buy: floor(y·in / (x + in)) tokens, then the new reserves' price", () => {
    const quoteIn = 100_000_000n; // 0.1 SOL into the launch curve
    const x = LAUNCH_ON_CURVE.virtualQuote + LAUNCH_ON_CURVE.quote!;
    const y = LAUNCH_ON_CURVE.tokensAtStart - LAUNCH_ON_CURVE.sold;
    const tokens = (y * quoteIn) / (x + quoteIn);
    const move = buyMove(LAUNCH_ON_CURVE, SCALE, quoteIn)!;
    expect(move.tokens).toBe(tokens);
    expect(relative(move.priceAfter, (Number(x + quoteIn) / 1e9) / (Number(y - tokens) / 1e6))).toBeLessThan(1e-12);
    expect(move.priceAfter).toBeGreaterThan(curveFigures(LAUNCH_ON_CURVE, SCALE)!.now.price);
  });

  it("offers example buys of 1%, 10% and 50% of the whole raise, rounded down to 1, 2 or 5 of a power of ten, below what completes the curve", () => {
    // UBC's whole raise is its 0.2 SOL threshold: 0.002, 0.02 and 0.1 SOL, all below the 0.1208 SOL left.
    expect(exampleBuys(UBC_REFUNDING, SCALE, [0.01, 0.1, 0.5])).toEqual([2_000_000n, 20_000_000n, 100_000_000n]);
    // A share at or past what completes it is left out, and the same size twice is said once.
    expect(exampleBuys(UBC_REFUNDING, SCALE, [0.1, 0.11, 1])).toEqual([20_000_000n]);
  });

  it("ends the line of a curve that sold out at its last token, with its pool's price now beside it and no buy along it", () => {
    const soldOut = { ...LAUNCH_ON_CURVE, quote: null, sold: LAUNCH_ON_CURVE.forSale, pool: { quote: 5_000_000_000n, tokens: 9_000_000_000_000n } };
    const f = curveFigures(soldOut, SCALE)!;
    expect(f.now.sold).toBe(f.graduation.sold);
    expect(relative(f.now.price, f.graduation.price)).toBeLessThan(1e-9);
    expect(f.toComplete).toBe(0n);
    expect(relative(f.poolPrice!, 5 / 9_000_000)).toBeLessThan(1e-12);
    expect(buyMove(soldOut, SCALE, 1_000_000n)).toBeNull();
    expect(exampleBuys(soldOut, SCALE, [0.01, 0.1, 0.5])).toEqual([]);
  });
});

describe("a curve whose figures cannot make a line", () => {
  it("draws nothing, rather than throwing, when its figures leave no token side at graduation, no tokens or no quote", () => {
    for (const odd of [
      { ...LAUNCH_ON_CURVE, tokensAtStart: LAUNCH_ON_CURVE.forSale },
      { ...LAUNCH_ON_CURVE, tokensAtStart: 0n, forSale: 0n, sold: 0n },
      { ...LAUNCH_ON_CURVE, virtualQuote: 0n, quote: 0n },
      { ...LAUNCH_ON_CURVE, quote: null, tokensAtStart: LAUNCH_ON_CURVE.forSale },
    ]) {
      expect(curveFigures(odd, SCALE)).toBeNull();
      expect(buyMove(odd, SCALE, 1_000_000n)).toBeNull();
      expect(exampleBuys(odd, SCALE, [0.01, 0.1, 0.5])).toEqual([]);
    }
  });
});

describe("a launch curve's price now, against the router's (PIPESCOPE-269)", () => {
  it("counts how many units of the fourth significant figure two prices are apart", () => {
    expect(ticksApart(0.0001002, 0.0001003)).toBe(1);
    expect(ticksApart(3.18012e-8, 3.18013e-8)).toBe(0);
    expect(ticksApart(1.2346e-9, 1.2366e-9)).toBe(2);
    // 9.9996 is written 10.00, so a tick there is 0.01.
    expect(ticksApart(9.9996, 10.01)).toBe(1);
  });

  // Curves read on devnet with the router's quotes beside them (fixtures/launch-curves.json, recorded by tests/devnet/src/launch-curve.test.ts).
  it.each(Object.entries(RECORDED.markets))("draws %s's price now within one in the fourth figure of the router's mid price, recorded with it", (_market, r) => {
    const read = launchOf(r.strategy, Uint8Array.from(Buffer.from(r.data, "base64")));
    expect(read?.ok).toBe(true);
    if (!read?.ok) return;
    const drawn = curveFigures(read.launch.curve, r)!.now.price;
    // The geometric mean of the buy's price and the sell's, each in the strategy's own amounts, which cancels its fees in and out.
    const mid = Math.sqrt((Number(r.buy.net_sent) / Number(r.buy.strategy_amount_out)) * (Number(r.sell.strategy_amount_out) / Number(r.sell.net_sent))) * 10 ** (r.tokenDecimals - r.quoteDecimals);
    expect(ticksApart(drawn, mid)).toBeLessThanOrEqual(1);
  });

  it("has a curve of each readable kind in the recording", () => {
    expect(new Set(Object.values(RECORDED.markets).map((r) => r.strategy))).toEqual(new Set([UBC, LAUNCH_CURVE, GACHA_CURVE, "4LHmX6x7xgB2eNeuRsuF3U3huhFoyfYeddRLzsBwzvPc"]));
  });
});
