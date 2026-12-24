// What the wallet page lists as held (docs/spec/pipescope-screens.md, Wallet page; PIPESCOPE-153,
// PIPESCOPE-201; #244): each token with its markets, each named by a pair that holds the token, and a
// market's own address, said to be the market's, where two of the token's markets trade one pair;
// and its swaps, a Counterflow market's BEAR named "Short X" there too (#259).
import { renderToStaticMarkup } from "react-dom/server";
import type { Holdings, Trade, TraderTradesPage } from "terminal-api/contract";
import { describe, expect, it } from "vitest";
import { HoldingsTable, SwapRow } from "@/components/wallet/WalletView";

const TOKEN = "6DsWfiJk2zcHAgYjsMZYULGrVgzeedtnKbdy76vReMyp";
const X = "5GcDp2oynopn5FbX51WXsroLM7Z61xqCpSGp6fST9Nm1";
const BEAR = "3YSYe6jQ7DKfZT2bNi8ZCwV5sBfn5WU2P3Rb46PPtQXR";
const [A, B, POOL] = ["2T6dSbtSGkVPZsb7NFwBpf4G9QYeSRXd8RzVU2KSM3Fy", "CfsAgBXvfJRqKTTCoBk7JvW3Bgu6WUxqk1fZqXc2ZK2S", "FNdAWctSKcRJ5n2AzxpgbqSKxrJbYHLHq7SiRxwGBpGo"];

const named = (mint: string) => ({ mint, symbol: null, token: null, decimals: 6 });
const holdings: Holdings = {
  trader: "E69PqdUigwXRBdCBR5LfkACb9f342QsRK8oRGGdtJnAW",
  sol: "0",
  wrapped_sol: null,
  holdings: [
    { ...named(TOKEN), amount: "1000000", short_of: null, markets: [{ address: A, base_mint: TOKEN, quote_mint: X }, { address: B, base_mint: TOKEN, quote_mint: X }] },
    { ...named(BEAR), amount: "1000000", short_of: X, markets: [{ address: POOL, base_mint: BEAR, quote_mint: TOKEN }] },
  ],
  mints: [TOKEN, X, BEAR].map(named),
  not_listed: 0,
};

const textOf = (html: string) => html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
const linksOf = (html: string) => [...html.matchAll(/<a [^>]*>([\s\S]*?)<\/a>/g)].map((m) => textOf(m[1]!));

describe("the wallet page's holdings", () => {
  it("says a market's own address is the market's, where two of a token's markets trade one pair", () => {
    expect(linksOf(renderToStaticMarkup(<HoldingsTable holdings={holdings} />)).slice(0, 2)).toEqual(["6DsW...eMyp / 5GcD...9Nm1, market 2T6d...M3Fy", "6DsW...eMyp / 5GcD...9Nm1, market CfsA...ZK2S"]);
  });

  it("names a Counterflow market's BEAR as Short X, in its row and in its pair", () => {
    const html = renderToStaticMarkup(<HoldingsTable holdings={holdings} />);
    expect(linksOf(html)[2]).toBe("Short 5GcD...9Nm1 / 6DsW...eMyp");
    expect(textOf(html)).toContain("Short 5GcD...9Nm1");
  });
});

describe("the wallet page's swaps", () => {
  it("names a Counterflow market's BEAR as Short X, in a Short's market and in what it received (#259)", () => {
    const short: Trade = {
      signature: "3Short1111111111111111111111111111111111111111111111111111111111111111111111111111111111",
      event_index: 0,
      slot: 1,
      block_index: 0,
      block_time: null,
      market: POOL,
      trader: holdings.trader,
      input_mint: TOKEN,
      output_mint: BEAR,
      mode: "exact_in",
      net_sent: "1000000",
      received: "2000000",
      pipeline_fee: "1000",
      fee_mint: TOKEN,
      integrator: null,
      integrator_fee: "0",
      integrator_fee_mint: TOKEN,
      quote_mint: TOKEN,
      base_mint: BEAR,
      side: "buy",
    };
    const names: TraderTradesPage["mints"] = [
      { ...named(TOKEN), short_of: null },
      { ...named(X), short_of: null },
      { ...named(BEAR), short_of: X },
    ];
    const html = renderToStaticMarkup(
      <table>
        <tbody>
          <SwapRow trade={short} names={names} integratorName="Integrator" />
        </tbody>
      </table>,
    );
    expect(linksOf(html)[0]).toBe("Short 5GcD...9Nm1 / 6DsW...eMyp");
    expect(textOf(html)).toContain("2 Short 5GcD...9Nm1");
    expect(textOf(html)).not.toContain("3YSY...tQXR");
  });

  it("shows an integrator fee taken in the output in the mint it was taken in, out of what was received and not in what was paid (#465)", () => {
    const sale: Trade = {
      signature: "3Sale11111111111111111111111111111111111111111111111111111111111111111111111111111111111",
      event_index: 0,
      slot: 1,
      block_index: 0,
      block_time: null,
      market: A,
      trader: holdings.trader,
      input_mint: TOKEN,
      output_mint: X,
      mode: "exact_in",
      net_sent: "1000000",
      received: "4000000",
      pipeline_fee: "10000",
      fee_mint: X,
      integrator: "BiAPKuvNDkSRWrV5NG5pyEz6gwgxVnHbBcdLhkShaC5r",
      integrator_fee: "20000",
      integrator_fee_mint: X,
      quote_mint: X,
      base_mint: TOKEN,
      side: "sell",
    };
    const names: TraderTradesPage["mints"] = [TOKEN, X].map((mint) => ({ ...named(mint), short_of: null }));
    const cells = [...renderToStaticMarkup(
      <table>
        <tbody>
          <SwapRow trade={sale} names={names} integratorName="Integrator" />
        </tbody>
      </table>,
    ).matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => textOf(m[1]!));
    expect(cells.slice(2, 5)).toEqual([
      "Paid, fees included1 6DsW...eMyp",
      "Received3.97 5GcD...9Nm1",
      "FeesPipeline 0.01 5GcD...9Nm1Integrator 0.02 5GcD...9Nm1",
    ]);
  });
});
