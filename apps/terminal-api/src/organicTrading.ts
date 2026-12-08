// Canary's organic trading facts (#307; docs/spec/pipescope-canary.md, Organic trading facts; CANARY-60 to
// CANARY-65): how many wallets traded each market over the last 24 hours and 7 days, the busiest wallet's
// and the three busiest wallets' shares of the volume, the share in round trips, and the trades from fresh
// wallets. Counted, not run: the `organicTrading` job counts every market that traded in the week in one
// statement Postgres works out itself, so what it moves grows with the markets that trade and not with
// their trades (#304's Neon budget), and keeps each market's counts as one row; a page reads that row and
// never a trade, and the outcomes and sentences are worked out on that read, so a change of a band in
// ./config shows at once.
import { desc, eq, inArray, notInArray, sql } from "drizzle-orm";
import { marketMints, markets, organicTrading, trades, type Db } from "terminal-db";
import { JOB_INTERVAL_MINUTES, ORGANIC_TRADING } from "./config";
import type { CanaryOutcome, OrganicTrading, OrganicTradingAbsent, OrganicTradingFact, OrganicTradingWindow } from "./contract";
import { marketPair } from "./pairs";

type WindowName = keyof typeof ORGANIC_TRADING.windowSeconds;
const WINDOWS = Object.keys(ORGANIC_TRADING.windowSeconds) as WindowName[];

/** One window's counts as the job keeps them: amounts as strings of the quote mint's base units. */
export type OrganicWindowCounts = {
  trades: number;
  wallets: number;
  volume: string;
  top_wallet_volume: string;
  top_three_volume: string;
  round_trip_volume: string;
  round_trip_trades: number;
  fresh_wallets: number;
  fresh_trades: number;
};

/** A market's kept counts, by window (terminal-db's `organic_trading.counts`). */
export type OrganicCounts = Record<WindowName, OrganicWindowCounts>;

const EMPTY: OrganicWindowCounts = { trades: 0, wallets: 0, volume: "0", top_wallet_volume: "0", top_three_volume: "0", round_trip_volume: "0", round_trip_trades: 0, fresh_wallets: 0, fresh_trades: 0 };

/** No market to count: every kept row goes, since none has a trade in the week it could be read for. */
async function dropAll(db: Db): Promise<{ markets: number }> {
  await db.delete(organicTrading);
  return { markets: 0 };
}

/**
 * Counts every market that traded in the last week as of `nowSeconds`, keeps each one's counts, and drops
 * the rows of markets that no longer have a trade in the week; returns how many markets it counted.
 */
export async function countOrganicTrading(db: Db, nowSeconds = Math.floor(Date.now() / 1000)): Promise<{ markets: number }> {
  const longest = Math.max(...Object.values(ORGANIC_TRADING.windowSeconds));
  const weekStart = nowSeconds - longest;
  const traded = await db.execute<{ market: string }>(sql`select distinct market from trades where unix_timestamp >= ${weekStart} and unix_timestamp <= ${nowSeconds}`);
  const names = traded.map((r) => r.market);
  if (!names.length) return dropAll(db);
  // Each market's quote mint, by the rule the feed's volume uses (./pairs).
  const held = await db
    .select({ market: marketMints.market, mint: marketMints.mint, strategy: markets.strategyProgram })
    .from(marketMints)
    .innerJoin(markets, eq(markets.address, marketMints.market))
    .where(inArray(marketMints.market, names))
    .orderBy(marketMints.market, marketMints.position);
  const quotes = names.flatMap((market) => {
    const own = held.filter((h) => h.market === market);
    return own.length ? [{ market, quote: marketPair(own.map((h) => h.mint), own[0]!.strategy).quote }] : [];
  });
  // Trades of markets whose mints are not read yet are counted once they are; every older row still goes.
  if (!quotes.length) return dropAll(db);

  const { roundTripSeconds } = ORGANIC_TRADING;
  const windows = sql.join(
    WINDOWS.map((name) => sql`(${name}::text, ${nowSeconds - ORGANIC_TRADING.windowSeconds[name]}::bigint)`),
    sql`, `,
  );
  const rows = await db.execute<{ market: string; quote: string; span: WindowName } & Record<keyof OrganicWindowCounts, string | number>>(sql`
    with q(market, quote) as (values ${sql.join(
      quotes.map((q) => sql`(${q.market}::text, ${q.quote}::text)`),
      sql`, `,
    )}),
    w(name, since) as (values ${windows}),
    -- Each trade from a round-trip window before the week on, so a trade early in the week finds its other half.
    t as (
      select t.market, t.trader, t.unix_timestamp as ts, t.slot, t.block_index, t.event_index, t.signature,
        case when t.input_mint = q.quote then 1 when t.output_mint = q.quote then -1 else 0 end as side,
        case when t.input_mint = q.quote then t.net_sent when t.output_mint = q.quote then t.received else 0 end as volume
      from trades t join q on q.market = t.market
      where t.unix_timestamp >= ${weekStart - roundTripSeconds} and t.unix_timestamp <= ${nowSeconds}
    ),
    -- The nearest trade the other way by the same wallet in the same market, before and after each trade.
    near as (
      select *,
        max(case when side = -1 then ts end) over w_before as sold_before, max(case when side = 1 then ts end) over w_before as bought_before,
        min(case when side = -1 then ts end) over w_after as sold_after, min(case when side = 1 then ts end) over w_after as bought_after
      from t
      window w_before as (partition by market, trader order by ts, slot, block_index, event_index, signature rows between unbounded preceding and 1 preceding),
             w_after as (partition by market, trader order by ts, slot, block_index, event_index, signature rows between 1 following and unbounded following)
    ),
    flagged as (
      select market, trader, ts, volume,
        (side = 1 and (ts - sold_before <= ${roundTripSeconds} or sold_after - ts <= ${roundTripSeconds}))
        or (side = -1 and (ts - bought_before <= ${roundTripSeconds} or bought_after - ts <= ${roundTripSeconds})) as round_trip
      from near
    ),
    inw as (select w.name as span, w.since, f.* from flagged f join w on f.ts >= w.since),
    -- When Aviary first saw each wallet trade, on any market: its first trade in the router's order.
    seen as (
      select x.trader, first.ts as first_seen
      from (select distinct trader from inw) x
      cross join lateral (select unix_timestamp as ts from trades where trader = x.trader order by slot, block_index, event_index limit 1) first
    ),
    per_wallet as (
      select span, market, trader, sum(volume) as volume, count(*) as trades,
        row_number() over (partition by span, market order by sum(volume) desc, trader) as rank
      from inw group by span, market, trader
    ),
    tops as (
      select span, market, coalesce(sum(volume) filter (where rank = 1), 0) as top_wallet_volume, coalesce(sum(volume) filter (where rank <= 3), 0) as top_three_volume
      from per_wallet group by span, market
    ),
    totals as (
      select i.span, i.market, count(*) as trades, count(distinct i.trader) as wallets, coalesce(sum(i.volume), 0) as volume,
        coalesce(sum(i.volume) filter (where i.round_trip), 0) as round_trip_volume, count(*) filter (where i.round_trip) as round_trip_trades,
        count(distinct i.trader) filter (where s.first_seen >= i.since) as fresh_wallets, count(*) filter (where s.first_seen >= i.since) as fresh_trades
      from inw i join seen s on s.trader = i.trader
      group by i.span, i.market
    )
    select totals.market, q.quote, totals.span, totals.trades::int, totals.wallets::int, totals.volume::text,
      tops.top_wallet_volume::text, tops.top_three_volume::text, totals.round_trip_volume::text, totals.round_trip_trades::int,
      totals.fresh_wallets::int, totals.fresh_trades::int
    from totals join tops using (span, market) join q on q.market = totals.market
  `);

  const counted = new Map<string, { quote: string; counts: OrganicCounts }>();
  for (const r of rows) {
    const entry = counted.get(r.market) ?? { quote: r.quote, counts: Object.fromEntries(WINDOWS.map((w) => [w, EMPTY])) as OrganicCounts };
    entry.counts[r.span] = {
      trades: Number(r.trades),
      wallets: Number(r.wallets),
      volume: String(r.volume),
      top_wallet_volume: String(r.top_wallet_volume),
      top_three_volume: String(r.top_three_volume),
      round_trip_volume: String(r.round_trip_volume),
      round_trip_trades: Number(r.round_trip_trades),
      fresh_wallets: Number(r.fresh_wallets),
      fresh_trades: Number(r.fresh_trades),
    };
    counted.set(r.market, entry);
  }
  const countedAt = new Date(nowSeconds * 1000);
  const values = [...counted].map(([market, { quote, counts }]) => ({ market, quoteMint: quote, countedAt, counts }));
  await db.transaction(async (tx) => {
    if (values.length)
      await tx
        .insert(organicTrading)
        .values(values)
        .onConflictDoUpdate({ target: organicTrading.market, set: { quoteMint: sql`excluded.quote_mint`, countedAt: sql`excluded.counted_at`, counts: sql`excluded.counts` } });
    await tx.delete(organicTrading).where(
      notInArray(
        organicTrading.market,
        values.map((v) => v.market),
      ),
    );
  });
  return { markets: values.length };
}

// ---- What a page reads: the kept counts, with each fact's outcome and sentence ----

const PPM = 1_000_000n;
const shareOf = (part: string | number, whole: string | number): number | null => (BigInt(whole) === 0n ? null : Number((BigInt(part) * PPM) / BigInt(whole)));

/** One window's counts as the API answers them, each share in parts per million. */
export function windowView(seconds: number, c: OrganicWindowCounts): OrganicTradingWindow {
  return {
    seconds,
    trades: c.trades,
    wallets: c.wallets,
    volume: c.volume,
    top_wallet_ppm: shareOf(c.top_wallet_volume, c.volume),
    top_three_ppm: shareOf(c.top_three_volume, c.volume),
    round_trip_ppm: shareOf(c.round_trip_volume, c.volume),
    round_trip_trades: c.round_trip_trades,
    fresh_wallets: c.fresh_wallets,
    fresh_trades: c.fresh_trades,
    fresh_trades_ppm: shareOf(c.fresh_trades, c.trades),
  };
}

const grouped = (n: number) => n.toLocaleString("en-US");
const counted = (n: number, one: string, many: string) => `${grouped(n)} ${n === 1 ? one : many}`;
/** A share as Canary writes a return: to one decimal place, rounded down (PIPESCOPE-203). */
export const percentOf = (ppm: number) => {
  const tenths = Math.floor(ppm / 1_000);
  return `${Math.floor(tenths / 10)}.${tenths % 10}%`;
};
/** A window's span in words: "24 hours" for a day, else whole days. */
const spanOf = (seconds: number) => (seconds === 86_400 ? "24 hours" : seconds % 86_400 === 0 ? `${seconds / 86_400} days` : counted(Math.round(seconds / 3_600), "hour", "hours"));
/** "1 minute", "10 minutes". */
const minutesOf = (seconds: number) => (seconds % 60 === 0 ? counted(seconds / 60, "minute", "minutes") : counted(seconds, "second", "seconds"));

type Fact = OrganicTradingFact["fact"];
type Reading = { outcome: CanaryOutcome; figure: string };

/** A fact's figure and the band it is read against in one window; null value when there is nothing to share. */
const FACTS: { fact: Fact; name: string; label: string; value: (w: OrganicTradingWindow) => number | null; figure: (w: OrganicTradingWindow, v: number) => string; warns: (v: number) => boolean }[] = [
  { fact: "wallets", name: "Wallets that traded", label: "Wallets", value: (w) => w.wallets, figure: (_, v) => grouped(v), warns: (v) => v < ORGANIC_TRADING.warn.walletsBelow },
  { fact: "top_wallet", name: "The busiest wallet's share", label: "Busiest wallet", value: (w) => w.top_wallet_ppm, figure: (_, v) => percentOf(v), warns: (v) => v >= ORGANIC_TRADING.warn.topWalletPpm },
  { fact: "top_three", name: "The three busiest wallets' share", label: "Busiest three", value: (w) => w.top_three_ppm, figure: (_, v) => percentOf(v), warns: (v) => v >= ORGANIC_TRADING.warn.topThreePpm },
  { fact: "round_trips", name: "Round trips", label: "Round trips", value: (w) => w.round_trip_ppm, figure: (_, v) => percentOf(v), warns: (v) => v >= ORGANIC_TRADING.warn.roundTripPpm },
  {
    fact: "fresh_wallets",
    name: "Trades from fresh wallets",
    label: "Fresh wallets",
    value: (w) => w.fresh_trades_ppm,
    figure: (w) => `${grouped(w.fresh_trades)} of ${grouped(w.trades)}`,
    warns: (v) => v >= ORGANIC_TRADING.warn.freshTradesPpm,
  },
];

function reading(f: (typeof FACTS)[number], w: OrganicTradingWindow): Reading {
  if (w.trades === 0) return { outcome: "noted", figure: "no trades" };
  const value = f.value(w);
  if (value === null) return { outcome: "noted", figure: "no volume" };
  const figure = f.figure(w, value);
  if (w.trades < ORGANIC_TRADING.fewestTrades) return { outcome: "noted", figure };
  return { outcome: f.warns(value) ? "warn" : "pass", figure };
}

/** "X and Y", "X, Y and Z"; `and` can carry a comma before it. */
const listed = (parts: string[], and = " and") => (parts.length <= 1 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")}${and} ${parts.at(-1)}`);

/** What a fact's sentence says of the windows it cannot read a share or a pattern from. */
function thinWindows(windows: OrganicTradingWindow[], shares: boolean): string {
  const quiet = windows.filter((w) => w.trades === 0).map((w) => `the last ${spanOf(w.seconds)}`);
  const few = windows.filter((w) => w.trades > 0 && w.trades < ORGANIC_TRADING.fewestTrades);
  const noVolume = shares ? windows.filter((w) => w.trades > 0 && BigInt(w.volume) === 0n).map((w) => `the last ${spanOf(w.seconds)}`) : [];
  const out: string[] = [];
  if (quiet.length) out.push(`No trades in ${listed(quiet)}.`);
  if (noVolume.length) out.push(`The trades in ${listed(noVolume)} moved none of the quote mint, so there is no volume to share.`);
  if (few.length)
    out.push(
      `${listed(few.map((w, i) => (i === 0 ? `The last ${spanOf(w.seconds)}' ${counted(w.trades, "trade", "trades")}` : `the last ${spanOf(w.seconds)}' ${grouped(w.trades)}`)))} ${few.length === 1 && few[0]!.trades === 1 ? "is" : "are"} too few to read a pattern from.`,
    );
  return out.join(" ");
}

/** A fact's sentence over its windows, longest first: what the trades show, never what to do about it. */
function sentenceOf(fact: Fact, windows: OrganicTradingWindow[]): string {
  const traded = windows.filter((w) => w.trades > 0);
  const shared = (pick: (w: OrganicTradingWindow) => number | null) => traded.filter((w) => pick(w) !== null);
  const of = (w: OrganicTradingWindow) => `the last ${spanOf(w.seconds)}`;
  let main = "";
  switch (fact) {
    case "wallets":
      main = traded.length ? `${listed(traded.map((w, i) => (i === 0 ? `${counted(w.wallets, "wallet", "wallets")} traded in ${of(w)}` : `${grouped(w.wallets)} in ${of(w)}`)))}.` : "";
      break;
    case "top_wallet":
    case "top_three": {
      const pick = (w: OrganicTradingWindow) => (fact === "top_wallet" ? w.top_wallet_ppm : w.top_three_ppm);
      const list = shared(pick);
      const who = fact === "top_wallet" ? "The busiest wallet" : "The three busiest wallets";
      main = list.length ? `${who} made ${listed(list.map((w, i) => `${percentOf(pick(w)!)} of ${of(w)}'${i === 0 ? " volume" : ""}`))}.` : "";
      break;
    }
    case "round_trips": {
      const list = shared((w) => w.round_trip_ppm);
      main = list.length
        ? `${listed(list.map((w, i) => `${percentOf(w.round_trip_ppm!)} of ${of(w)}'${i === 0 ? " volume" : ""}`))} was in round trips: a wallet buying and selling back, or selling and buying back, within ${minutesOf(ORGANIC_TRADING.roundTripSeconds)}.`
        : "";
      main = main.charAt(0).toUpperCase() + main.slice(1);
      break;
    }
    case "fresh_wallets":
      // Two long clauses read better with a comma before their "and".
      main = traded.length
        ? `${listed(
            traded.map((w, i) =>
              i === 0
                ? `${grouped(w.fresh_trades)} of ${of(w)}' ${counted(w.trades, "trade", "trades")} came from wallets Aviary first saw in those ${spanOf(w.seconds)}`
                : `${grouped(w.fresh_trades)} of ${of(w)}' ${grouped(w.trades)} from wallets first seen in those ${spanOf(w.seconds)}`,
            ),
            ", and",
          )}.`
        : "";
      break;
  }
  return [main, thinWindows(windows, fact !== "wallets" && fact !== "fresh_wallets")].filter(Boolean).join(" ");
}

/** A market's kept counts as the API answers them: each window, and each fact's outcome, figure and sentence. */
export function organicTradingView(row: { quoteMint: string; countedAt: Date; counts: OrganicCounts }): OrganicTrading {
  const day = windowView(ORGANIC_TRADING.windowSeconds.day, row.counts.day ?? EMPTY);
  const week = windowView(ORGANIC_TRADING.windowSeconds.week, row.counts.week ?? EMPTY);
  return {
    counted_at: row.countedAt.toISOString(),
    quote_mint: row.quoteMint,
    round_trip_seconds: ORGANIC_TRADING.roundTripSeconds,
    fewest_trades: ORGANIC_TRADING.fewestTrades,
    day,
    week,
    facts: FACTS.map((f) => ({ fact: f.fact, name: f.name, label: f.label, reason: sentenceOf(f.fact, [week, day]), day: reading(f, day), week: reading(f, week) })),
  };
}

/**
 * A market's organic trading facts from its kept row, one read by its primary key; with no row, why: its
 * newest trade, one row read backwards along the market's index of trades, says whether it has traded in
 * the week since the job last counted or not at all.
 */
export async function readOrganicTrading(db: Db, market: string, nowSeconds = Math.floor(Date.now() / 1000)): Promise<{ organic: OrganicTrading | null; absent: OrganicTradingAbsent | null }> {
  const [row] = await db.select().from(organicTrading).where(eq(organicTrading.market, market));
  if (row) return { organic: organicTradingView({ quoteMint: row.quoteMint, countedAt: row.countedAt, counts: row.counts as OrganicCounts }), absent: null };
  const longest = Math.max(...Object.values(ORGANIC_TRADING.windowSeconds));
  const [newest] = await db
    .select({ at: trades.unixTimestamp })
    .from(trades)
    .where(eq(trades.market, market))
    .orderBy(desc(trades.slot), desc(trades.blockIndex), desc(trades.eventIndex))
    .limit(1);
  const traded = newest !== undefined && Number(newest.at) >= nowSeconds - longest;
  return { organic: null, absent: { reason: traded ? "not counted yet" : "no trades", window_seconds: longest, every_minutes: JOB_INTERVAL_MINUTES.organicTrading } };
}
