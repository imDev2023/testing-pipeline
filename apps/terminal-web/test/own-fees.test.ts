// Each product's own fee on one of its markets, as the market's head and trade box add it to
// Pipeline's and Aviary's (#398, PIPESCOPE-324), read from the read its panel already makes and named
// as its panel names it.
import { describe, expect, it } from "vitest";
import type { CounterflowMarket } from "terminal-api/counterflow";
import { buyWallOwnFee, counterflowOwnFee, lendingOwnFee } from "@/products/ownFees";
import { demoRead } from "./fixtures/buyWall";
import recorded from "./fixtures/counterflow-views.json";

const views = recorded as unknown as Record<"three", CounterflowMarket>;

describe("a product market's own fee", () => {
  it("is a buy wall market's fee, from its state, as its panel's Fee says it", () => {
    expect(buyWallOwnFee(demoRead)).toEqual({ kind: "rate", name: "market fee", bps: 100 });
  });

  it("is not known from a read that holds no buy wall market's state", () => {
    expect(buyWallOwnFee({ ...demoRead, accounts: demoRead.accounts.map((a, i) => (i === 0 ? { ...a, data: null } : a)) })).toBeNull();
  });

  it("is a lending market's LP fee and a Counterflow pool's pool fee, as their panels name them", () => {
    expect(lendingOwnFee({ lp_fee_bps: 30 })).toEqual({ kind: "rate", name: "LP fee", bps: 30 });
    expect(counterflowOwnFee(views.three)).toEqual({ kind: "rate", name: "pool fee", bps: 30 });
  });
});
