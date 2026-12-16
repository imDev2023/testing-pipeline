// A table of markets (docs/spec/pipescope-screens.md, Feed): the feed's, and a strategy's own on its
// page, which leaves out the strategy column (Strategy page, "Its markets"). Since #262 each market is
// one line: its pair beside its tokens' avatars over its short address, its strategy, the liquidity on
// its quote side, its volume in the last 24 hours, its 24 hour price line and change, what Canary saw
// as a coloured outcome and a figure, its trust flags as icons, and its age, numbers right-aligned in
// tabular figures; at 720 px and narrower each row is a card. A curve launch's stage sits beside its
// address (#274). What a compact cell stands for is said in
// full on hover and focus (Tip), and the feed's columns of figures sort, by the API, from their heads.
import Link from "next/link";
import type { MarketSort } from "terminal-api/config";
import type { Market, MarketMint } from "terminal-api/contract";
import type { FeedSort } from "@/feedFilters";
import { formatAge, formatDate, formatInteger, formatTokenAmount } from "@/format";
import { ROUTES } from "@/routes";
import { PairAvatar } from "./Avatar";
import { FlagIcons } from "./FlagIcons";
import table from "./ListingTable.module.css";
import rows from "./MarketRows.module.css";
import { MintLabel, mintLabelOf } from "./MintLabel";
import { ShortAddress } from "./ShortAddress";
import { Sparkline } from "./Sparkline";
import { StrategyName } from "./StrategyName";
import { CanaryChip } from "./canary/CanaryCell";
import { LaunchChip } from "./launch/LaunchChip";

const plural = (n: number, one: string, many: string) => `${formatInteger(n)} ${n === 1 ? one : many}`;

/** The amount a vault or a volume holds, in its mint's tokens, or a word when the mint is not read. */
export function TokenAmount({
  raw,
  decimals,
  mint,
  symbol,
  token,
  pictured = true,
}: {
  raw: string | null;
  decimals: number | null;
  mint: string;
  symbol: string | null;
  token: MarketMint["token"];
  pictured?: boolean;
}) {
  return (
    <span>
      {raw === null || decimals === null ? "not read" : formatTokenAmount(BigInt(raw), decimals)} <MintLabel mint={mint} symbol={symbol} token={token} pictured={pictured} />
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
export function MintLiquidity({ market, mint, pictured = true }: { market: Pick<Market, "mints">; mint: MarketMint; pictured?: boolean }) {
  if (mint.short_of) {
    return (
      <span>
        <MintLabel {...mintLabelOf(market, mint.mint)} pictured={pictured} /> <span className={table.note}>{MINTED_WHEN_BOUGHT}</span>
      </span>
    );
  }
  return <TokenAmount raw={mint.liquidity} decimals={mint.decimals} mint={mint.mint} symbol={mint.symbol} token={mint.token} pictured={pictured} />;
}

export function Age({ iso }: { iso: string }) {
  const date = new Date(iso);
  return (
    // Drawn on the server and again in the browser a moment later: an age that moved on a second in between is the browser's to show (#425).
    <time dateTime={iso} title={formatDate(date)} className={table.age} suppressHydrationWarning>
      {formatAge(date)}
    </time>
  );
}

/** The feed's sortable columns: the sort each asks the API for (#262). */
type SortColumn = { by: MarketSort; label: string; className?: string };

/**
 * A column's head: with a sort, a link that sorts by it (sortHref), its order marked with an arrow and
 * said by aria-sort and in words, down and descending for the largest or newest first (the order the
 * API sorts its figure in, creation time for the age); without one, its name.
 */
function SortHead({ column, sort }: { column: SortColumn; sort?: TableSort }) {
  if (!sort) {
    return (
      <th scope="col" className={column.className}>
        {column.label}
      </th>
    );
  }
  const active = sort.current.by === column.by;
  const largestFirst = sort.current.order === "desc";
  // The arrow and aria-sort say the same order: down, descending, for the largest or newest first.
  const ariaSort = active ? (largestFirst ? "descending" : "ascending") : undefined;
  const said = column.by === "created" ? (largestFirst ? "newest first" : "oldest first") : largestFirst ? "largest first" : "smallest first";
  return (
    <th scope="col" className={column.className} aria-sort={ariaSort}>
      <Link href={sort.href(column.by)} scroll={false} prefetch={false} className={rows.sortLink} data-active={active || undefined}>
        {column.label}
        {active && <span className={rows.hidden}>, {said}</span>}
        {/* The sort shown is marked in the accent, as the screens' colour rule allows what is marked so (PIPESCOPE-67). */}
        <svg className={rows.sortMark} viewBox="0 0 10 12" aria-hidden="true" focusable="false" data-accent={active || undefined}>
          {active ? <path d={largestFirst ? "M5 1.5v9M1.8 7.3L5 10.5l3.2-3.2" : "M5 10.5v-9M1.8 4.7L5 1.5l3.2 3.2"} /> : <path d="M2.2 4.2L5 1.5l2.8 2.7M2.2 7.8L5 10.5l2.8-2.7" />}
        </svg>
      </Link>
    </th>
  );
}

/** The sort a table shows and the link each column's head makes, on the feed (#262). */
export type TableSort = { current: FeedSort; href: (by: MarketSort) => string };

/**
 * The markets, in the order given; `strategyColumn` false leaves out the strategy each belongs to, on
 * that strategy's own page; `rowClass` adds a class to a row, as the feed marks a market that has just
 * arrived live; `sort` makes the columns of figures sort from their heads.
 */
export function MarketsTable({
  markets,
  strategyColumn = true,
  rowClass,
  flagDescriptions,
  sort,
}: {
  markets: Market[];
  strategyColumn?: boolean;
  rowClass?: (market: Market) => string | undefined;
  /** Each flag's fixed description, by flag. */
  flagDescriptions: ReadonlyMap<string, string>;
  sort?: TableSort;
}) {
  const head = (by: MarketSort, label: string, className?: string) => <SortHead column={{ by, label, className }} sort={sort} />;
  return (
    <div className={table.scroll}>
      {/* As cards on a phone too, no word breaks where it would fit its cell (#288; the e2e shell's brokenWords). */}
      <table className={`${table.table} ${rows.table}`} data-whole-words="">
        <thead>
          <tr>
            <th scope="col">Market</th>
            {strategyColumn && <th scope="col">Strategy</th>}
            {head("liquidity", "Liquidity", rows.numHead)}
            {head("volume", "Volume, 24h", rows.numHead)}
            <th scope="col" className={rows.numHead}>
              24h
            </th>
            {head("canary", "Canary", "")}
            <th scope="col">Trust flags</th>
            {head("created", "Age", rows.numHead)}
          </tr>
        </thead>
        <tbody>
          {markets.map((m) => {
            const base = m.mints.find((x) => x.mint === m.base_mint)!;
            const quote = m.mints.find((x) => x.mint === m.quote_mint)!;
            return (
              <tr key={m.address} className={[rows.row, rowClass?.(m)].filter(Boolean).join(" ")}>
                <td className={rows.market}>
                  <PairAvatar base={base} quote={quote} />
                  <span className={rows.pair}>
                    {/* No prefetch (#262): a one-line row puts some fifteen in view, and each prefetch renders a page on the server, about thirty reads a visit against the reader's limit. */}
                    <Link href={ROUTES.market(m.address)} prefetch={false} className={`${table.rowLink} ${rows.pairName}`}>
                      <MintLabel {...mintLabelOf(m, base.mint)} pictured={false} /> / <MintLabel {...mintLabelOf(m, quote.mint)} pictured={false} />
                    </Link>{" "}
                    <span className={rows.sub}>
                      <span className={rows.subAddress}>
                        market <ShortAddress address={m.address} />
                      </span>
                      {/* A curve launch's stage, beside the market it is (#274). */}
                      {m.launch && (
                        <>
                          {" "}
                          <LaunchChip launch={m.launch} />
                        </>
                      )}
                    </span>
                  </span>
                </td>
                {strategyColumn && (
                  <td className={rows.strategy}>
                    <StrategyName program={m.strategy} name={m.strategy_name} metadata={m.strategy_metadata} cell={{ href: ROUTES.strategy(m.strategy), linkClassName: `${table.inner} ${rows.strategyLink}` }} />
                  </td>
                )}
                <td className={`${rows.num} ${rows.liquidity}`}>
                  <MintLiquidity market={m} mint={quote} pictured={false} />
                </td>
                <td className={`${rows.num} ${rows.volume}`}>
                  <span className={`${table.label} ${rows.label}`}>Volume, 24h</span>
                  {m.stats_24h.trades === 0 ? (
                    <span className={table.none}>none</span>
                  ) : (
                    <span className={rows.stack}>
                      <TokenAmount raw={m.stats_24h.volume_quote} decimals={quote.decimals} mint={quote.mint} symbol={quote.symbol} token={quote.token} pictured={false} />{" "}
                      <span className={rows.sub}>{plural(m.stats_24h.trades, "trade", "trades")}</span>
                    </span>
                  )}
                </td>
                <td className={`${rows.num} ${rows.change}`}>
                  <span className={`${table.label} ${rows.label}`}>24h</span>
                  <Sparkline price={m.price_24h} />
                </td>
                <td className={rows.canary}>
                  <CanaryChip canary={m.canary} />
                </td>
                <td className={rows.flags}>
                  <span className={`${table.label} ${rows.label}`}>Trust flags</span>
                  <FlagIcons flags={m.flags} descriptions={flagDescriptions} />
                </td>
                <td className={`${rows.num} ${rows.age}`}>
                  <Age iso={m.created_at} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
