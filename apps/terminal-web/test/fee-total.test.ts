// What a swap pays in fees, one total built from the same parts wherever a page shows it (#398,
// PIPESCOPE-328): Pipeline's fee, the strategy's own and Aviary's where it applies, added up, with the
// parts said under it so a reader can add them up too.
import { describe, expect, it } from "vitest";
import { feeFigure, feeNote, feeTotal, type FeeRates } from "@/feeTotal";

const SOL = "So11111111111111111111111111111111111111112";
const USDC = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const TOKEN = "9qTAHbQ2wQ6tH6JAk1yMNz9EYCj9TCaNu2fxwNV6mbd7";
const OTHER = "BrYjtBphyfY3dArFgNL79Z9YYTVuN5ZZX1Df8erhR2dD";

const RATES: FeeRates = {
  pipeline_fee_bps: 25,
  integrator_fee_bps: 50,
  fee_mints: [
    { mint: SOL, symbol: "SOL" },
    { mint: USDC, symbol: "USDC" },
  ],
};

describe("a market's fees, as its head shows them", () => {
  it("add the market's own fee to Pipeline's and Aviary's, ranging from a sale to a buy paid in SOL", () => {
    const total = feeTotal(RATES, { kind: "rate", name: "market fee", bps: 100 }, [SOL, TOKEN]);
    expect(feeFigure(total)).toEqual({ low: "1.25%", high: "1.75%", extra: null });
    expect(feeNote(total)).toBe("Pipeline 0.25% + market fee 1% + Aviary 0.5% when paying in SOL or USDC");
  });

  it("on a tax market, take the buy tax on a swap paying with the tax side and the sell tax on one paying with the other", () => {
    const own = { kind: "paid", by: [{ mint: SOL, name: "buy tax", bps: 300 }, { mint: TOKEN, name: "sell tax", bps: 500 }] } as const;
    const total = feeTotal(RATES, own, [SOL, TOKEN]);
    expect(feeFigure(total)).toEqual({ low: "3.75%", high: "5.25%", extra: null });
    expect(feeNote(total)).toBe("Pipeline 0.25% + buy tax 3% or sell tax 5% + Aviary 0.5% when paying in SOL or USDC");
  });
});

describe("one swap's fees, as the trade box shows them", () => {
  it("are one rate, its parts the ones this swap pays", () => {
    const own = { kind: "paid", by: [{ mint: SOL, name: "buy tax", bps: 300 }, { mint: TOKEN, name: "sell tax", bps: 500 }] } as const;
    expect(feeFigure(feeTotal(RATES, own, [SOL]))).toEqual({ low: "3.75%", high: "3.75%", extra: null });
    expect(feeNote(feeTotal(RATES, own, [SOL]))).toBe("Pipeline 0.25% + buy tax 3% + Aviary 0.5%");
    expect(feeNote(feeTotal(RATES, own, [TOKEN]))).toBe("Pipeline 0.25% + sell tax 5%; no Aviary fee on this swap: only charged when you pay in SOL or USDC");
  });

  it("name the strategy's own part in the breakdown as its other rows are named, \"Pipeline fee, 0.25%\"", () => {
    expect(feeTotal(RATES, { kind: "rate", name: "market fee", bps: 100 }, [SOL]).ownRow).toBe("Market fee, 1%");
    expect(feeTotal(RATES, { kind: "range", name: "LP fee", lowBps: 0, highBps: 200 }, [SOL]).ownRow).toBe("LP fee, up to 2%");
    expect(feeTotal(RATES, { kind: "unread", name: "the strategy's own fee, not read", short: "its own" }, [SOL]).ownRow).toBe("The strategy's own fee, not read");
  });
});

describe("a strategy's fees, as its page shows them for any of its markets", () => {
  it("range from Pipeline's fee and the lowest own fee to the highest with Aviary's", () => {
    const total = feeTotal(RATES, { kind: "range", name: "market fee", lowBps: 25, highBps: 300 }, null);
    expect(feeFigure(total)).toEqual({ low: "0.5%", high: "3.75%", extra: null });
    expect(feeNote(total)).toBe("Pipeline 0.25% + market fee 0.25% to 3% + Aviary 0.5% when paying in SOL or USDC");
  });

  it("say an own fee from nothing as up to its highest", () => {
    expect(feeNote(feeTotal(RATES, { kind: "range", name: "LP fee", lowBps: 0, highBps: 100 }, null))).toBe("Pipeline 0.25% + LP fee up to 1% + Aviary 0.5% when paying in SOL or USDC");
  });

  it("add a fee Aviary cannot count in words after the figure, never as a zero", () => {
    const total = feeTotal(RATES, { kind: "unread", name: "its own fee, not read", short: "its own" }, null);
    expect(feeFigure(total)).toEqual({ low: "0.25%", high: "0.75%", extra: "its own" });
    expect(feeNote(total)).toBe("Pipeline 0.25% + its own fee, not read + Aviary 0.5% when paying in SOL or USDC");
  });

  it("count the part of an uncounted fee that is known, such as a fixed share to an upgrade key", () => {
    const total = feeTotal(RATES, { kind: "unread", name: "pot, curve and creator fees per market, and 0.1% to the upgrade key", short: "its fees", floorBps: 10 }, null);
    expect(feeFigure(total)).toEqual({ low: "0.35%", high: "0.85%", extra: "its fees" });
  });
});

describe("a market of mints Aviary charges no fee in", () => {
  it("pays Pipeline's fee and the strategy's own, and says no Aviary fee", () => {
    const total = feeTotal(RATES, { kind: "rate", name: "pool fee", bps: 30 }, [TOKEN, OTHER]);
    expect(feeFigure(total)).toEqual({ low: "0.55%", high: "0.55%", extra: null });
    expect(feeNote(total)).toBe("Pipeline 0.25% + pool fee 0.3%; no Aviary fee here");
  });
});
