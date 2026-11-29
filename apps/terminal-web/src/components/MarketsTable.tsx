// A table of markets (docs/spec/pipescope-screens.md, Feed): the feed's, and a strategy's own on its
// page, which leaves out the strategy column (Strategy page, "Its markets"). Each row's strategy is
// named as every page names it, what Canary saw is the ordinary trade's return and at most one result
// (#125), and its trust flags are the market's, Pipeline's SDK's words on hover.
import Link from "next/link";
import type { Market, MarketMint } from "terminal-api/contract";
import { formatAge, formatDate, formatInteger, formatTokenAmount } from "@/format";
import { ROUTES } from "@/routes";
import table from "./ListingTable.module.css";
import { FlagList } from "./Flags";
import { MintLabel, mintLabelOf } from "./MintLabel";
import { ShortAddress } from "./ShortAddress";
import { StrategyName } from "./StrategyName";
import { CanaryCell } from "./canary/CanaryCell";
import { Lines } from "./Lines";

const plural = (n: number, one: string, many: string) => `${formatInteger(n)} ${n === 1 ? one : many}`;

/** The amount a vault or a volume holds, in its mint's tokens, or a word when the mint is not read. */
export function TokenAmount({ raw, decimals, mint, symbol, token }: { raw: string | null; decimals: number | null; mint: string; symbol: string | null; token: MarketMint["token"] }) {
  return (
    <span>
      {raw === null || decimals === null ? "not read" : formatTokenAmount(BigInt(raw), decimals)} <MintLabel mint={mint} symbol={symbol} token={token} />
    </span>
  );
}

/**
 * What a mint that shorts another, a Counterflow market's BEAR, says in place of an amount (#235): its
 * vault is always empty, so the words say why, where they stand, never a bare "minted when bought" (#250).
 */
export const MINTED_WHEN_BOUGHT = "none held: the pool mints it for each buy and burns it on each sale";

/**
 * A market's mints in the order its name gives the pair, "base / quote", then any other, such as a
 * Counterflow market's BEAR, in the router's order: so the first amount of a liquidity cell is the
 * name's first token (#250), whatever order the router recorded them in.
 */
export function inPairOrder(market: Pick<Market, "mints" | "base_mint" | "quote_mint">): MarketMint[] {
  const rank = (m: MarketMint) => (m.mint === market.base_mint ? 0 : m.mint === market.quote_mint ? 1 : 2);
  return [...market.mints].sort((a, b) => rank(a) - rank(b));
}

/**
 * A mint's liquidity: what its vault holds, its token named beside it, or for a mint that shorts
 * another, a Counterflow market's BEAR, that none is held and why, since its always-empty vault is no
 * measure of it (#235, #250).
 */
export function MintLiquidity({ market, mint }: { market: Pick<Market, "mints">; mint: MarketMint }) {
  if (mint.short_of) {
    return (
      <span>
        <MintLabel {...mintLabelOf(market, mint.mint)} /> <span className={table.note}>{MINTED_WHEN_BOUGHT}</span>
      </span>
    );
  }
  return <TokenAmount raw={mint.liquidity} decimals={mint.decimals} mint={mint.mint} symbol={mint.symbol} token={mint.token} />;
}

export function Age({ iso }: { iso: string }) {
  const date = new Date(iso);
  return (
    <time dateTime={iso} title={formatDate(date)} className={table.age}>
      {formatAge(date)}
    </time>
  );
}

/**
 * The markets, newest first as given; `strategyColumn` false leaves out the strategy each belongs
 * to, on that strategy's own page, and `rowClass` adds a class to a row, as the feed marks a market
 * that has just arrived live.
 */
export function MarketsTable({
  markets,
  strategyColumn = true,
  rowClass,
  flagDescriptions,
}: {
  markets: Market[];
  strategyColumn?: boolean;
  rowClass?: (market: Market) => string | undefined;
  /** Each flag's fixed description, by flag. */
  flagDescriptions: ReadonlyMap<string, string>;
}) {
  return (
    <div className={table.scroll}>
      <table className={table.table}>
        <thead>
          <tr>
            <th scope="col">Market</th>
            {strategyColumn && <th scope="col">Strategy</th>}
            <th scope="col">Created</th>
            <th scope="col" className={table.num}>
              Liquidity
            </th>
            <th scope="col" className={table.num}>
              Volume, 24h
            </th>
            <th scope="col">Canary</th>
            <th scope="col">Trust flags</th>
          </tr>
        </thead>
        <tbody>
          {markets.map((m) => {
            const base = m.mints.find((x) => x.mint === m.base_mint)!;
            const quote = m.mints.find((x) => x.mint === m.quote_mint)!;
            return (
              <tr key={m.address} className={[table.row, rowClass?.(m)].filter(Boolean).join(" ")}>
                <td className={table.main}>
                  <Link href={ROUTES.market(m.address)} className={table.rowLink}>
                    <MintLabel mint={base.mint} symbol={base.symbol} token={base.token} /> / <MintLabel mint={quote.mint} symbol={quote.symbol} token={quote.token} />
                  </Link>{" "}
                  <span className={table.sub}>
                    market <ShortAddress address={m.address} />
                  </span>
                </td>
                {strategyColumn && (
                  <td>
                    <span className={table.label}>Strategy</span>
                    <Link href={ROUTES.strategy(m.strategy)} className={table.inner}>
                      <StrategyName program={m.strategy} name={m.strategy_name} metadata={m.strategy_metadata} lines />
                    </Link>
                  </td>
                )}
                <td>
                  <span className={table.label}>Created</span>
                  <Age iso={m.created_at} />
                </td>
                <td className={table.num}>
                  <span className={table.label}>Liquidity</span>
                  <Lines className={table.lines}>
                    {inPairOrder(m).map((x) => (
                      <MintLiquidity key={x.mint} market={m} mint={x} />
                    ))}
                  </Lines>
                </td>
                <td className={table.num}>
                  <span className={table.label}>Volume, 24h</span>
                  {m.stats_24h.trades === 0 ? (
                    <span className={table.none}>none</span>
                  ) : (
                    <>
                      <TokenAmount raw={m.stats_24h.volume_quote} decimals={quote.decimals} mint={quote.mint} symbol={quote.symbol} token={quote.token} />{" "}
                      <span className={table.sub}>{plural(m.stats_24h.trades, "trade", "trades")}</span>
                    </>
                  )}
                </td>
                <td className={table.wide}>
                  <span className={table.label}>Canary</span>
                  <CanaryCell canary={m.canary} />
                </td>
                <td className={table.wide}>
                  <span className={table.label}>Trust flags</span>
                  <FlagList flags={m.flags} descriptions={flagDescriptions} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
