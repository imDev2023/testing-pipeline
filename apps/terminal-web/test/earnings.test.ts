// The create forms' earnings calculator (#306; docs/spec/pipescope-screens.md, "What your settings
// earn"), apart from the chain: what a day and a month come to at a daily volume, half of it buys and
// half sales; Aviary's fee only on a quote it charges in; Pipeline's fee on a USDC market's sale in the
// token; and a tax taken in the token, valued in the quote and marked as an estimate.
import type { Fees } from "terminal-api/contract";
import { describe, expect, it } from "vitest";
import { EARNINGS } from "@/config";
import { estimate } from "@/earnings/estimate";
import { buyWallModel, taxAmmModel } from "@/earnings/models";
import { buySplit, routerRates, saleSplit } from "@/earnings/split";

const WSOL = "So11111111111111111111111111111111111111112";
const USDC = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const OTHER = "AsFVjoTckjT6uHixGsB88hwWpGnMXYLjVcCJQkxSyoMu";
const FEES: Fees = {
  pipeline_fee_bps: 25,
  integrator_fee_bps: 50,
  fee_wallet: "9QyvxvMQQcDhRJG8qbrSL7KaXtfoMnfX37ny6XFRL3Eg",
  fee_mints: [
    { mint: USDC, symbol: "USDC", account: "6DEijYZbuMg7nQSvYD6KzFuB6jytvCGGmSbtarErySwC" },
    { mint: WSOL, symbol: "SOL", account: "2aCTxPmrJvo9b99kfnR2yk7k647oFb1m5nMWkWmAvThn" },
  ],
  network_fee_per_signature: 5000,
};
const SOL = 1_000_000_000n;
const wall = buyWallModel({ feeBps: 100, wallSplitBps: 5_000 });

describe("the router's rates for a quote mint", () => {
  it("charge Aviary's fee on buys paid in SOL or USDC, and in no other quote", () => {
    expect(routerRates(FEES, WSOL)).toEqual({ pipelineBps: 25, integratorBps: 50, quoteIsWrappedSol: true });
    expect(routerRates(FEES, USDC)).toEqual({ pipelineBps: 25, integratorBps: 50, quoteIsWrappedSol: false });
    expect(routerRates(FEES, OTHER).integratorBps).toBe(0);
  });

  it("take Pipeline's fee on a USDC market's sale in the token sold, an estimate at its rate of the sale", () => {
    const split = saleSplit(100_000_000n, wall, routerRates(FEES, USDC));
    expect(split.parts.get("pipeline")).toEqual({ amount: 250_000n, about: true });
    expect(split.total.about).toBe(true);
  });
});

describe("a day and a month at a daily volume", () => {
  it("add a buy of half the volume and a sale of the other half, and a month is 30 days of it", () => {
    const rates = routerRates(FEES, WSOL);
    const result = estimate(wall, rates, { size: SOL, dailyVolume: 10n * SOL });
    const buy = buySplit(5n * SOL, wall, rates);
    const sale = saleSplit(5n * SOL, wall, rates);
    for (const key of ["recipient", "wall", "designer", "suite", "pipeline", "aviary"]) {
      const day = buy.parts.get(key)!.amount + sale.parts.get(key)!.amount;
      expect(result.rows.get(key)!.day.amount, key).toBe(day);
      expect(result.rows.get(key)!.month.amount, key).toBe(day * BigInt(EARNINGS.daysAMonth));
    }
    // A 1 SOL buy and a 1 SOL sale, as the size chosen.
    expect(result.rows.get("recipient")!.buy).toEqual(buySplit(SOL, wall, rates).parts.get("recipient"));
    expect(result.rows.get("recipient")!.sale).toEqual(saleSplit(SOL, wall, rates).parts.get("recipient"));
    // Aviary earns on the buys alone.
    expect(result.rows.get("aviary")!.day.amount).toBe(buy.parts.get("aviary")!.amount);
    expect(result.rows.get("aviary")!.sale.amount).toBe(0n);
    // In all: every part, a trade's and a day's.
    expect(result.total.buy.amount).toBe(buySplit(SOL, wall, rates).total.amount);
    expect(result.total.day.amount).toBe(buy.total.amount + sale.total.amount);
  });
});

describe("the tax AMM taxed in the token", () => {
  it("values the tax in the quote at its rate of the trade, marked as an estimate: a buy pays the sell tax, a sale the buy tax", () => {
    const model = taxAmmModel({ taxedIn: "token", buyTaxBps: 300, sellTaxBps: 500, recipients: ["W1"], shares: [10_000, 0, 0, 0], burnShareBps: 0 });
    const rates = routerRates(FEES, WSOL);
    const buy = buySplit(SOL, model, rates);
    const net = buy.intoMarket;
    // The whole tax is 5% of what reaches the market; the suite share is a tenth of it.
    expect(buy.parts.get("slot-5")).toEqual({ amount: (((net * 500n + 9_999n) / 10_000n) * 1_000n) / 10_000n, about: true });
    expect(buy.parts.get("slot-0")!.about).toBe(true);
    const sale = saleSplit(SOL, model, rates);
    expect(sale.parts.get("slot-0")!.amount + sale.parts.get("slot-5")!.amount).toBe(30_000_000n);
    expect(sale.intoMarket).toBe(970_000_000n);
  });

  it("splits a tax with its rounding remainder to the first recipient, as the program does", () => {
    const model = taxAmmModel({ taxedIn: "quote", buyTaxBps: 10_000, sellTaxBps: 0, recipients: ["W1", "W2"], shares: [6_000, 3_000, 0, 0], burnShareBps: 1_000 });
    // programs/tax-amm/src/split.rs's own example: a tax of 1,001 books 541, 270, the burn 90 and the suite share 100.
    const parts = model.buy(1_001n).parts;
    expect([parts.get("slot-0")!.amount, parts.get("slot-1")!.amount, parts.get("slot-4")!.amount, parts.get("slot-5")!.amount]).toEqual([541n, 270n, 90n, 100n]);
  });
});
