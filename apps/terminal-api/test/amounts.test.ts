import { describe, expect, it } from "vitest";
import { minimumReceived, splitTyped, walletAmounts } from "../src/trading/amounts";

describe("the amount typed, worked back to what goes into the market (PIPESCOPE-76)", () => {
  it("splits 0.1 SOL typed into the market amount and both fees, which add up to exactly 0.1 SOL (the screens' devnet check of 2026-11-12)", () => {
    const split = splitTyped(100_000_000n, { feeSide: "input", pipelineBps: 25, integratorBps: 50 });
    expect(split).toEqual({ netSent: 99_255_583n, pipelineFeeOnInput: 248_139n, integratorFee: 496_278n, totalSpend: 100_000_000n });
  });

  it("divides by Pipeline's rate alone when the trader pays in a mint that carries no integrator fee", () => {
    const split = splitTyped(1_000_000n, { feeSide: "input", pipelineBps: 25, integratorBps: 0 });
    expect(split.netSent).toBe(997_506n);
    expect(split.integratorFee).toBe(0n);
    expect(split.totalSpend).toBeLessThanOrEqual(1_000_000n);
    expect(split.netSent + split.pipelineFeeOnInput).toBe(split.totalSpend);
  });

  it("on a trade into the market's fee mint, takes only the integrator fee from the input, since Pipeline's comes out of what arrives", () => {
    expect(splitTyped(100_750n, { feeSide: "output", pipelineBps: 25, integratorBps: 75 })).toEqual({ netSent: 100_000n, pipelineFeeOnInput: 0n, integratorFee: 750n, totalSpend: 100_750n });
    expect(splitTyped(5_000n, { feeSide: "output", pipelineBps: 25, integratorBps: 0 })).toEqual({ netSent: 5_000n, pipelineFeeOnInput: 0n, integratorFee: 0n, totalSpend: 5_000n });
  });

  it("never spends more than was typed, whatever the rounding of the fees, which are rounded up", () => {
    for (let typed = 1n; typed < 3_000n; typed += 7n) {
      for (const integratorBps of [0, 1, 50, 333]) {
        const s = splitTyped(typed, { feeSide: "input", pipelineBps: 25, integratorBps });
        expect(s.totalSpend).toBeLessThanOrEqual(typed);
        // The largest market amount that fits: one more would overspend.
        const next = splitTyped(typed + 1000n, { feeSide: "input", pipelineBps: 25, integratorBps });
        expect(next.netSent).toBeGreaterThanOrEqual(s.netSent);
        const ceil = (x: bigint, bps: number) => (x * BigInt(bps) + 9_999n) / 10_000n;
        const plusOne = s.netSent + 1n;
        expect(plusOne + ceil(plusOne, 25) + ceil(plusOne, integratorBps)).toBeGreaterThan(typed);
      }
    }
  });

  it("works nothing into the market from an amount too small to pay its fees", () => {
    expect(splitTyped(0n, { feeSide: "input", pipelineBps: 25, integratorBps: 50 }).netSent).toBe(0n);
    expect(splitTyped(1n, { feeSide: "input", pipelineBps: 25, integratorBps: 50 }).netSent).toBe(0n);
  });
});

describe("the minimum received after slippage", () => {
  it("is the expected output less the slippage, rounded down", () => {
    expect(minimumReceived(1_000_000n, 100)).toBe(990_000n);
    expect(minimumReceived(999n, 50)).toBe(994n);
    expect(minimumReceived(123n, 0)).toBe(123n);
  });
});

describe("a trade's two ends in the trader's wallet (#243)", () => {
  const SOL = "So11111111111111111111111111111111111111112";
  const TOKEN = "6DsWfiJk2zcHAgYjsMZYULGrVgzeedtnKbdy76vReMyp";

  it("counts a buy paid in SOL as the amount typed: what went into the market and both fees, as the trade box's Leaves your wallet", () => {
    // The screens' devnet check of 2026-11-12: 0.1 SOL typed, split into the market amount and both fees.
    const buy = { input_mint: SOL, output_mint: TOKEN, net_sent: "99255583", received: "1234567", pipeline_fee: "248139", fee_mint: SOL, integrator_fee: "496278" };
    expect(walletAmounts(buy)).toEqual({ paid: 100_000_000n, kept: 1_234_567n });
  });

  it("on a sale into the market's fee mint, takes Pipeline's fee out of what arrived, as the trade box's Expected output does", () => {
    const sell = { input_mint: TOKEN, output_mint: SOL, net_sent: "5000000", received: "40000000", pipeline_fee: "100000", fee_mint: SOL, integrator_fee: "0" };
    expect(walletAmounts(sell)).toEqual({ paid: 5_000_000n, kept: 39_900_000n });
  });

  it("adds an integrator fee to what was paid even when Pipeline's fee is taken from the output", () => {
    const sell = { input_mint: TOKEN, output_mint: SOL, net_sent: "100000", received: "40000", pipeline_fee: "100", fee_mint: SOL, integrator_fee: "750" };
    expect(walletAmounts(sell)).toEqual({ paid: 100_750n, kept: 39_900n });
  });

  it("agrees with the split of the amount typed, for any amount and rates", () => {
    for (let typed = 1_000n; typed < 50_000n; typed += 977n) {
      for (const integratorBps of [0, 50]) {
        const s = splitTyped(typed, { feeSide: "input", pipelineBps: 25, integratorBps });
        const trade = { input_mint: SOL, output_mint: TOKEN, net_sent: String(s.netSent), received: "1", pipeline_fee: String(s.pipelineFeeOnInput), fee_mint: SOL, integrator_fee: String(s.integratorFee) };
        expect(walletAmounts(trade).paid).toBe(s.totalSpend);
      }
    }
  });
});
