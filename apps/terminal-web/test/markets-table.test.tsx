// A market's row in the feed (docs/spec/pipescope-screens.md, Feed; #250): its liquidity says which
// token each amount is in the order the market's name gives the pair, and a Counterflow market's BEAR,
// which no vault holds, says what "minted when bought" means where it says it.
import { renderToStaticMarkup } from "react-dom/server";
import type { Market } from "terminal-api/contract";
import { describe, expect, it } from "vitest";
import { MarketsTable } from "@/components/MarketsTable";

const WSOL = "So11111111111111111111111111111111111111112";
const X = "CYkRb6ExampLeXMint1111111111111111111115W7Z";
const BEAR = "9KNWb6ExampLeBearMint11111111111111111u71n";
const market = (over: Partial<Market>): Market => ({
  address: "21kzExampLeMarket111111111111111111111X8w4",
  strategy: "9jd6k8HQkcU2jxe2AcTZVLDGccbo3S8Py6e6E6Aee7QP",
  market_state: "PooLExampLe11111111111111111111111111111111",
  created_at: "2026-11-28T00:00:00.000Z",
  created_by: "E69PqdUigwXRBdCBR5LfkACb9f342QsRK8oRGGdtJnAW",
  created_signature: null,
  fee_mint: null,
  supports_exact_out: false,
  // Mint order, as the router records them: SOL first, as on most of devnet's markets.
  mints: [
    { mint: WSOL, symbol: "SOL", token: null, decimals: 9, vault: null, liquidity: "19990000000", flags: [] },
    { mint: X, symbol: null, token: null, decimals: 6, vault: null, liquidity: "207400000000000", flags: [] },
  ],
  quote_mint: WSOL,
  base_mint: X,
  stats_24h: { trades: 0, volume_quote: "0" },
  strategy_name: "Counterflow",
  strategy_metadata: "valid",
  flags: [],
  canary: null,
  ...over,
});
const textOf = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
const liquidityOf = (m: Market) => {
  const html = renderToStaticMarkup(<MarketsTable markets={[m]} flagDescriptions={new Map()} />);
  const cells = html.match(/<td[^>]*>.*?<\/td>/g)!;
  return textOf(cells.find((c) => c.includes(">Liquidity<"))!).replace(/^Liquidity /, "");
};

describe("a market row's liquidity (#250)", () => {
  it("lists each amount with its token in the order the market's name gives the pair, the base first", () => {
    expect(liquidityOf(market({}))).toBe("207.4M CYkR...5W7Z 19.99 SOL");
  });

  it("says what a token minted when bought is, where it says it: none held, minted for each buy and burned on each sale", () => {
    const withBear = market({ mints: [...market({}).mints, { mint: BEAR, symbol: null, token: null, decimals: 6, vault: null, liquidity: "0", flags: [], short_of: X }] });
    expect(liquidityOf(withBear)).toBe("207.4M CYkR...5W7Z 19.99 SOL Short CYkR...5W7Z none held: the pool mints it for each buy and burns it on each sale");
  });
});
