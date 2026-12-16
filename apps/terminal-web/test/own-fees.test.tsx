// Each product's own fee on one of its markets, as the market's head and trade box add it to
// Pipeline's and Aviary's (#398, PIPESCOPE-328), read from the read its panel already makes and named
// as its panel names it.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Market, MarketRead } from "terminal-api/contract";
import { COUNTERFLOW, type CounterflowMarket } from "terminal-api/counterflow";
import { TAX_AMM_PROGRAM_ADDRESS } from "tax-amm-scripts/client/index.ts";
import type { OwnFee } from "@/feeTotal";
import { buyWallOwnFee, counterflowOwnFee, lendingOwnFee } from "@/products/ownFeeOf";
import { WalletProvider } from "@/components/wallet/WalletProvider";
import { cardOwnFee, DrawnOwnFee, useMarketOwnFee } from "@/products/marketFee";
import { LENDING_AMM_PROGRAM } from "@/products/lendingAmm/program";
import { PRODUCT_PANELS } from "@/products/registry";
import { taxOwnFee } from "@/products/taxAmm/panel";
import { BUY_WALL, demoMarket, demoRead } from "./fixtures/buyWall";
import recorded from "./fixtures/counterflow-views.json";
import recordedStates from "./fixtures/market-state-reads.json";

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

// #425: the page reads each product's own fee on the server from a read of its market's state alone
// (`GET /v1/markets/{market}/state` naming no other account), so the stat strip and the trade box draw
// it with the page; it must be the fee the product's panel then reads in the browser, so nothing changes
// when that read arrives.
describe("a product market's own fee from its state alone (#425)", () => {
  const states = recordedStates as unknown as Record<"counterflow" | "lending", MarketRead>;
  const ownFeeOf = (program: string) => PRODUCT_PANELS[program]!.ownFeeOf!;
  const stateOnly = (read: MarketRead): MarketRead => ({ ...read, accounts: read.accounts.slice(0, 1) });

  it("is the fee each product's panel reads, for the buy wall AMM, the tax AMM, the lending AMM and Counterflow", () => {
    expect(ownFeeOf(BUY_WALL)(stateOnly(demoRead))).toEqual(buyWallOwnFee(demoRead));
    // The lending AMM's devnet demo market, whose panel's read says lp_fee_bps 30 (recorded from hosted on 2026-12-16).
    expect(ownFeeOf(LENDING_AMM_PROGRAM)(states.lending)).toEqual(lendingOwnFee({ lp_fee_bps: 30 }));
    // Devnet's Counterflow market, whose panel's read says fee_bps 30 (recorded from hosted on 2026-12-16).
    expect(ownFeeOf(COUNTERFLOW.program)(states.counterflow)).toEqual(counterflowOwnFee({ fee_bps: 30 }));
    expect(ownFeeOf(TAX_AMM_PROGRAM_ADDRESS)).toBe(taxOwnFee);
  });

  it("is not known from a state that is no market of the product's", () => {
    const empty = (read: MarketRead): MarketRead => ({ ...read, accounts: [{ ...read.accounts[0]!, data: null }] });
    expect(ownFeeOf(LENDING_AMM_PROGRAM)(empty(states.lending))).toBeNull();
    expect(ownFeeOf(COUNTERFLOW.program)(empty(states.counterflow))).toBeNull();
    // Each other's state: a Counterflow pool is no lending market, and the other way round.
    expect(ownFeeOf(LENDING_AMM_PROGRAM)(states.counterflow)).toBeNull();
    expect(ownFeeOf(COUNTERFLOW.program)(states.lending)).toBeNull();
  });

  it("is the fee the page drew while the product's own read is under way, as on the server and at hydration", () => {
    const drawn: OwnFee = { kind: "rate", name: "market fee", bps: 100 };
    // A strategy that is none of the products', so no read of its own, shows its card's fee.
    const generic = { ...demoMarket, address: "3XCi6cGC4QxTSy2u7JWUKihCjXvR3QypRPjkE7xhRJNU", strategy: "TestPane1111111111111111111111111111111111" };
    const shown = (market: Market, fee: OwnFee | null) => {
      let seen: OwnFee | undefined;
      const Shown = () => {
        seen = useMarketOwnFee(market);
        return null;
      };
      renderToStaticMarkup(
        <WalletProvider chain="solana:devnet">
          <DrawnOwnFee value={fee}>
            <Shown />
          </DrawnOwnFee>
        </WalletProvider>,
      );
      return seen;
    };
    expect(shown(demoMarket, drawn)).toEqual(drawn);
    expect(shown(demoMarket, null)).toBeUndefined();
    expect(shown(generic, null)).toEqual(cardOwnFee(generic.strategy));
  });
});
