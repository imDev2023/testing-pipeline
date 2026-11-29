// What the wallet page lists as held (docs/spec/pipescope-screens.md, Wallet page; PIPESCOPE-153,
// PIPESCOPE-197; #244): each token with its markets, each named by a pair that holds the token, and a
// market's own address, said to be the market's, where two of the token's markets trade one pair.
import { renderToStaticMarkup } from "react-dom/server";
import type { Holdings } from "terminal-api/contract";
import { describe, expect, it } from "vitest";
import { HoldingsTable } from "@/components/wallet/WalletView";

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
