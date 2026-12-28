// The feed's read endpoints (docs/spec/pipescope-architecture.md, API; the zod contract in
// ./contract): strategies with their facts, markets newest first and paged (all, or one strategy's)
// with the feed's four filters, a market, its facts, its trades and candles and a trader's swaps, all
// from Postgres, where the indexer keeps them.
import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { FLAGS } from "@pipeline-sol/sdk";
import { canaryResults, marketLaunches, marketMints, markets, mints, programVersions, strategies, trades, type Db } from "terminal-db";
import { writtenCandles, type CandleRow } from "terminal-indexer";
import { CANDLES, DEFAULT_MARKET_SORT, LAUNCH_FILTERS, LAUNCHES, MARKET_SORTS, PAGE_LIMITS, VOLUME_WINDOW_SECONDS, WRAPPED_SOL, type LaunchFilter, type MarketSort } from "./config";
import { Candles, Market, MarketFacts, MarketsPage, Overview, StrategiesList, StrategyDetail, TraderTradesPage, TradesPage } from "./contract";
import { flagFacts, marketFlagsSql, mintFacts, strategyColumns as factColumns, strategyViews } from "./facts";
import { dbOf, readsPostgres, type DbEnv } from "./requestDb";
import { newestFirstCursor } from "./marketCursor";
import { marketPair } from "./pairs";
import { priceOf } from "./prices";
import { marketMintNames, marketViewColumns, marketViews, tradeViews } from "./views";
import { readCanaryLeadCounts } from "./canarySummaries";

type FeedEnv = DbEnv;

export const feed = new Hono<FeedEnv>();


const db = dbOf;

/** The `limit` asked for, or the default; above the most served, a 400 that says what the most is. */
export function limitOf(c: Context<FeedEnv>, { default: fallback, max }: { default: number; max: number }): number {
  const raw = c.req.query("limit");
  if (raw === undefined) return fallback;
  const limit = Number(raw);
  if (!Number.isInteger(limit) || limit < 1) throw new HTTPException(400, { message: "limit is a whole number of at least 1." });
  if (limit > max) throw new HTTPException(400, { message: `limit is at most ${max}.` });
  return limit;
}

/** A page cursor's parts (`before`, or with `name` another cursor parameter), or a 400 for one this API did not write. */
function cursorOf(c: Context<FeedEnv>, pattern: RegExp, name: "before" | "after" = "before"): string[] | null {
  const value = c.req.query(name);
  if (value === undefined) return null;
  const match = pattern.exec(value);
  if (!match) throw new HTTPException(400, { message: name === "before" ? "before is not a cursor this API wrote; pass a page's next as it came." : "after is a trade's slot, place in its block and event index, as slot_block_event." });
  return match.slice(1);
}

export const notFound = (what: string) => new HTTPException(404, { message: `Aviary knows no ${what} at this address.` });

// ---- Strategies ----

const strategyColumns = {
  ...factColumns,
  marketCount: sql<number>`(select count(*)::int from ${markets} where ${markets.strategyProgram} = ${strategies.program})`,
};

feed.get("/v1/strategies", readsPostgres, async (c) => {
  const database = db(c);
  const views = await strategyViews(database, await database.select(strategyColumns).from(strategies).orderBy(desc(strategies.registeredAt), desc(strategies.program)));
  return c.json(StrategiesList.parse({ strategies: views, flags_present: flagFacts(views.flatMap((v) => v.flags)) }));
});

feed.get("/v1/strategies/:program", readsPostgres, async (c) => {
  const database = db(c);
  const [row] = await database.select(strategyColumns).from(strategies).where(eq(strategies.program, c.req.param("program")));
  if (!row) throw notFound("strategy registered with Pipeline");
  const [view] = await strategyViews(database, [row]);
  return c.json(StrategyDetail.parse({ ...view!, flag_facts: flagFacts(view!.flags) }));
});

// ---- Markets ----

// ---- The feed's filters (PIPESCOPE-05, PIPESCOPE-72) ----

/** A whole number from the query, from `min` to `max`, or a 400 saying what it takes. */
function wholeOf(c: Context<FeedEnv>, name: string, [min, max]: [bigint, bigint], what: string): bigint | null {
  const raw = c.req.query(name);
  if (raw === undefined) return null;
  if (!/^\d{1,40}$/.test(raw) || BigInt(raw) < min || BigInt(raw) > max) throw new HTTPException(400, { message: `${name} is ${what}.` });
  return BigInt(raw);
}

/** The most lamports a filter takes, u64's largest, and the longest time since creation, a hundred years. */
const U64_MAX = 2n ** 64n - 1n;
const CREATED_WITHIN_MAX_SECONDS = 100n * 365n * 86_400n;

/** The flags to hide, each one of Pipeline's, or a 400. */
function hiddenOf(c: Context<FeedEnv>): string[] {
  const raw = c.req.query("hide");
  if (raw === undefined || raw === "") return [];
  const flags = raw.split(",");
  if (!flags.every((f) => (FLAGS as string[]).includes(f))) throw new HTTPException(400, { message: "hide names Pipeline's trust flags, separated by commas." });
  return flags;
}

/**
 * A market's SOL liquidity, as SQL: its strategy's own reserve of SOL where Aviary reads one, else what
 * its SOL vault holds (PIPESCOPE-168); zero for a market with no SOL side, which `hasSolSide` tells.
 */
const solLiquidity = sql`(select coalesce(max(coalesce(mm.reserve, mm.vault_amount)), 0) from ${marketMints} mm where mm.market = ${markets.address} and mm.mint = ${WRAPPED_SOL})`;
const hasSolSide = sql`exists (select 1 from ${marketMints} mm where mm.market = ${markets.address} and mm.mint = ${WRAPPED_SOL})`;
/** SOL moved by a market's trades since `since`, both ways: what went in as SOL and what came out as SOL. */
const solVolume = (since: bigint) =>
  sql`(select coalesce(sum(case when t.input_mint = ${WRAPPED_SOL} then t.net_sent when t.output_mint = ${WRAPPED_SOL} then t.received else 0 end), 0) from ${trades} t where t.market = ${markets.address} and t.unix_timestamp >= ${since})`;

/** The launch stage asked for (#274), or a 400 naming those it takes. */
function launchFilterOf(c: Context<FeedEnv>): LaunchFilter | null {
  const raw = c.req.query("launch");
  if (raw === undefined) return null;
  if (!(LAUNCH_FILTERS as readonly string[]).includes(raw)) throw new HTTPException(400, { message: `launch is one of ${LAUNCH_FILTERS.join(", ")}.` });
  return raw as LaunchFilter;
}

/**
 * A market whose launch is at the stage asked for at `now`, as SQL over what the indexer keeps of it
 * (terminal-indexer's `stageOf` says the same in code): graduated; refunding, from its deadline or once
 * its 3 days to graduate are over, though no event has touched it since; or near graduation, on its curve
 * at `LAUNCHES.nearGraduationPpm` or further, or at its threshold waiting to graduate. A launch not open
 * yet, or cancelled before it opened, is at none of them, and a stranded one at neither near graduation
 * nor refunding, which it can no longer move through (#471).
 */
function launchAt(filter: LaunchFilter, now: Date): SQL {
  const at = sql`${now.toISOString()}::timestamptz`;
  const l = marketLaunches;
  const stage =
    filter === "graduated"
      ? sql`${l.status} = 'graduated'`
      : filter === "refunding"
        ? sql`${l.status} in ('on-curve', 'complete', 'refunding') and ${l.refundsFrom} <= ${at}`
        : sql`${l.status} in ('on-curve', 'complete') and (${l.refundsFrom} is null or ${l.refundsFrom} > ${at}) and (${l.status} = 'complete' or ${l.progressPpm} >= ${LAUNCHES.nearGraduationPpm})`;
  const moving = filter === "graduated" ? sql`true` : sql`not ${l.stranded}`;
  return sql`exists (select 1 from ${l} where ${l.market} = ${markets.address} and ${stage} and ${moving})`;
}

/**
 * The filters asked for, as one condition on `markets`: liquidity and volume on the SOL side (so
 * either leaves out a market with no SOL side), the time since creation, and no hidden flag.
 */
function filtersOf(c: Context<FeedEnv>): { where: SQL | undefined; onSolSide: boolean } {
  const lamports = `a whole number of lamports, at most ${U64_MAX}`;
  const minLiquidity = wholeOf(c, "min_sol_liquidity", [0n, U64_MAX], lamports);
  const minVolume = wholeOf(c, "min_sol_volume_24h", [0n, U64_MAX], lamports);
  const within = wholeOf(c, "created_within", [1n, CREATED_WITHIN_MAX_SECONDS], `a whole number of seconds of at least 1 and at most ${CREATED_WITHIN_MAX_SECONDS}`);
  const hide = hiddenOf(c);
  const launch = launchFilterOf(c);
  const nowSeconds = Math.floor(Date.now() / 1000);
  const conditions = [
    minLiquidity === null && minVolume === null ? undefined : hasSolSide,
    // As numeric: a u64 of lamports can pass Postgres's bigint.
    minLiquidity === null ? undefined : sql`${solLiquidity} >= ${String(minLiquidity)}::numeric`,
    minVolume === null ? undefined : sql`${solVolume(BigInt(nowSeconds - VOLUME_WINDOW_SECONDS))} >= ${String(minVolume)}::numeric`,
    within === null ? undefined : sql`${markets.createdAt} >= ${new Date((nowSeconds - Number(within)) * 1000).toISOString()}::timestamptz`,
    hide.length ? sql`not (${marketFlagsSql} && ${sql.raw(`array[${hide.map((f) => `'${f}'`).join(",")}]::text[]`)})` : undefined,
    launch === null ? undefined : launchAt(launch, new Date(nowSeconds * 1000)),
  ];
  return { where: and(...conditions), onSolSide: minLiquidity !== null || minVolume !== null };
}

// ---- The feed's sort orders (#262) ----

/** What a market sorts by, as SQL: a number, or null for a market with nothing to sort by, which comes last. */
function sortKeyOf(sort: Exclude<MarketSort, "created">, nowSeconds: number): SQL {
  switch (sort) {
    // What its SOL side holds, as the liquidity filter reads it; null with no SOL side or none read.
    case "liquidity":
      return sql`(select max(coalesce(mm.reserve, mm.vault_amount)) from ${marketMints} mm where mm.market = ${markets.address} and mm.mint = ${WRAPPED_SOL})`;
    // The SOL its trades moved in the window, both ways, as the volume filter counts it; null with no SOL side.
    case "volume":
      return sql`(case when ${hasSolSide} then ${solVolume(BigInt(nowSeconds - VOLUME_WINDOW_SECONDS))} end)`;
    // Canary's ordinary return under its strategy's current version, as canaryView's ordinaryTrade reads
    // it from the `cost` result: on a market of several pairs, the pair that returned least.
    case "canary":
      return sql`(select min((p.value -> 'reference' ->> 'return_ppm')::numeric)
        from ${canaryResults} cr
        cross join lateral jsonb_array_elements(case when jsonb_typeof(cr.record -> 'numbers' -> 'pairs') = 'array' then cr.record -> 'numbers' -> 'pairs' else '[]'::jsonb end) p
        where cr.market = ${markets.address} and cr.program = ${markets.strategyProgram} and cr.latest and cr."check" = 'cost'
          and cr.deploy_slot = (select max(pv.deploy_slot) from ${programVersions} pv where pv.program = ${markets.strategyProgram})
          and jsonb_typeof(p.value -> 'reference' -> 'return_ppm') = 'number')`;
  }
}

const BASE58 = "[1-9A-HJ-NP-Za-km-z]{32,44}";
const NEWEST_FIRST_CURSOR = new RegExp(`^(\\d+)_(${BASE58})$`);
const SORTED_CURSOR = new RegExp(`^(${MARKET_SORTS.join("|")})\\.(asc|desc)\\.(-?\\d+|null)\\.(\\d+)_(${BASE58})$`);
const refusedCursor = () => new HTTPException(400, { message: "before is not a cursor this API wrote; pass a page's next as it came." });

/**
 * The sort asked for, its order by SQL, where the page after a cursor starts, and the cursor a page's
 * last market writes. Newest first, the default, keeps its own short cursor; every other sort's cursor
 * names the sort and order, so one written for another is refused.
 */
function sortOf(c: Context<FeedEnv>, nowSeconds: number) {
  const sort = (c.req.query("sort") ?? DEFAULT_MARKET_SORT.sort) as MarketSort;
  if (!MARKET_SORTS.includes(sort)) throw new HTTPException(400, { message: `sort is one of ${MARKET_SORTS.join(", ")}.` });
  const order = c.req.query("order") ?? (sort === DEFAULT_MARKET_SORT.sort ? DEFAULT_MARKET_SORT.order : "desc");
  if (order !== "asc" && order !== "desc") throw new HTTPException(400, { message: "order is asc or desc." });
  const raw = c.req.query("before");
  const newestFirst = sort === "created" && order === "desc";
  const key = sort === "created" ? null : sortKeyOf(sort, nowSeconds);
  const byAge = sql`(${markets.createdAt}, ${markets.address})`;
  const ageOf = (ms: string, address: string) => sql`(${new Date(Number(ms)).toISOString()}::timestamptz, ${address})`;

  let after: SQL | undefined;
  if (raw !== undefined && newestFirst) {
    const m = NEWEST_FIRST_CURSOR.exec(raw);
    if (!m) throw refusedCursor();
    after = sql`${byAge} < ${ageOf(m[1]!, m[2]!)}`;
  } else if (raw !== undefined) {
    const m = SORTED_CURSOR.exec(raw);
    if (!m || m[1] !== sort || m[2] !== order || (key === null && m[3] !== "null")) throw refusedCursor();
    const [last, ms, address] = [m[3]!, m[4]!, m[5]!];
    if (key === null) after = sql`${byAge} > ${ageOf(ms, address)}`;
    // Past the last key, or on it and older, or into the markets with nothing to sort by, which come last.
    else if (last === "null") after = sql`${key} is null and ${byAge} < ${ageOf(ms, address)}`;
    else after = sql`(${key} ${sql.raw(order === "desc" ? "<" : ">")} ${last}::numeric or (${key} = ${last}::numeric and ${byAge} < ${ageOf(ms, address)}) or ${key} is null)`;
  }

  const orderBy: SQL[] =
    key === null
      ? order === "desc"
        ? [desc(markets.createdAt), desc(markets.address)]
        : [sql`${markets.createdAt} asc`, sql`${markets.address} asc`]
      : [sql`${key} ${sql.raw(order)} nulls last`, desc(markets.createdAt), desc(markets.address)];
  const cursorOfRow = (row: { createdAt: Date; address: string; sortKey: string | null }) =>
    newestFirst ? newestFirstCursor(row.createdAt, row.address) : `${sort}.${order}.${row.sortKey ?? "null"}.${row.createdAt.getTime()}_${row.address}`;
  return { key, after, orderBy, cursorOfRow };
}

feed.get("/v1/markets", readsPostgres, async (c) => {
  const limit = limitOf(c, PAGE_LIMITS.markets);
  const nowSeconds = Math.floor(Date.now() / 1000);
  const { key, after, orderBy, cursorOfRow } = sortOf(c, nowSeconds);
  const strategy = c.req.query("strategy");
  const { where: filtered } = filtersOf(c);
  const database = db(c);
  const ofStrategy: SQL | undefined = strategy === undefined ? undefined : eq(markets.strategyProgram, strategy);
  const [rows, [counts], present] = await Promise.all([
    database
      .select({ ...marketViewColumns, sortKey: key === null ? sql<string | null>`null` : sql<string | null>`(${key})::text` })
      .from(markets)
      .where(and(ofStrategy, filtered, after))
      .orderBy(...orderBy)
      .limit(limit + 1),
    database
      .select({
        total: sql<number>`count(*)::int`,
        matching: filtered ? sql<number>`(count(*) filter (where ${filtered}))::int` : sql<number>`count(*)::int`,
        noSolSide: sql<number>`(count(*) filter (where not ${hasSolSide}))::int`,
      })
      .from(markets)
      .where(ofStrategy),
    database.execute<{ flag: string }>(sql`select distinct unnest(${marketFlagsSql}) as flag from ${markets} where ${ofStrategy ?? sql`true`}`),
  ]);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return c.json(
    MarketsPage.parse({
      markets: await marketViews(database, page),
      total: counts?.total ?? 0,
      matching: counts?.matching ?? 0,
      no_sol_side: counts?.noSolSide ?? 0,
      flags_present: flagFacts([...present].map((r) => r.flag)),
      next: rows.length > limit && last ? cursorOfRow(last) : null,
    }),
  );
});

// ---- The home page's live numbers (#261) ----

feed.get("/v1/overview", readsPostgres, async (c) => {
  const database = db(c);
  const since = BigInt(Math.floor(Date.now() / 1000) - VOLUME_WINDOW_SECONDS);
  const [[counts], [moved], results] = await Promise.all([
    database.select({ markets: sql<number>`count(*)::int`, strategies: sql<number>`(select count(*)::int from ${strategies})` }).from(markets),
    database
      .select({
        sol: sql<string>`coalesce(sum(case when ${trades.inputMint} = ${WRAPPED_SOL} then ${trades.netSent} when ${trades.outputMint} = ${WRAPPED_SOL} then ${trades.received} else 0 end), 0)::text`,
        trades: sql<number>`(count(*) filter (where ${trades.inputMint} = ${WRAPPED_SOL} or ${trades.outputMint} = ${WRAPPED_SOL}))::int`,
      })
      .from(trades)
      .where(sql`${trades.unixTimestamp} >= ${since}`),
    readCanaryLeadCounts(database, {}),
  ]);
  const canary = { ...results.counts, run_at: results.runAt };
  return c.json(Overview.parse({ markets: counts?.markets ?? 0, strategies: counts?.strategies ?? 0, volume_24h: { sol_lamports: moved?.sol ?? "0", trades: moved?.trades ?? 0 }, canary }));
});

feed.get("/v1/markets/:market/facts", readsPostgres, async (c) => {
  const database = db(c);
  const [row] = await database.select().from(markets).where(eq(markets.address, c.req.param("market")));
  if (!row) throw notFound("market created through Pipeline");
  const [[market], [strategy], mintRows] = await Promise.all([
    marketViews(database, [row]),
    database.select(strategyColumns).from(strategies).where(eq(strategies.program, row.strategyProgram)),
    mintFacts(database, row.address),
  ]);
  const [view] = strategy ? await strategyViews(database, [strategy]) : [];
  if (!view) throw notFound("strategy registered with Pipeline");
  return c.json(MarketFacts.parse({ market, strategy: { ...view, flag_facts: flagFacts(view.flags) }, mints: mintRows }));
});

feed.get("/v1/markets/:market", readsPostgres, async (c) => {
  const database = db(c);
  const [row] = await database.select().from(markets).where(eq(markets.address, c.req.param("market")));
  if (!row) throw notFound("market created through Pipeline");
  const [view] = await marketViews(database, [row]);
  return c.json(Market.parse(view));
});

// ---- Trades ----

/** A page of trades newest first, of one market or one trader, with each trade's pair by its market's order of mints. */
async function tradesPage(c: Context<FeedEnv>, database: Db, where: SQL): Promise<TradesPage> {
  const limit = limitOf(c, PAGE_LIMITS.trades);
  const pattern = /^(\d+)_(-?\d+)_(\d+)$/;
  const cursor = cursorOf(c, pattern);
  // A reconnecting page asks for only what it missed: the trades newer than the last one it saw.
  const after = cursorOf(c, pattern, "after");
  const order = sql`(${trades.slot}, coalesce(${trades.blockIndex}, -1), ${trades.eventIndex})`;
  const rows = await database
    .select()
    .from(trades)
    .where(
      and(
        where,
        cursor ? sql`${order} < (${BigInt(cursor[0]!)}, ${Number(cursor[1])}, ${Number(cursor[2])})` : undefined,
        after ? sql`${order} > (${BigInt(after[0]!)}, ${Number(after[1])}, ${Number(after[2])})` : undefined,
      ),
    )
    .orderBy(desc(trades.slot), sql`coalesce(${trades.blockIndex}, -1) desc`, desc(trades.eventIndex))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const views = await tradeViews(database, page);
  const last = page.at(-1);
  return TradesPage.parse({ trades: views, next: rows.length > limit && last ? `${last.slot}_${last.blockIndex ?? -1}_${last.eventIndex}` : null });
}

feed.get("/v1/markets/:market/trades", readsPostgres, async (c) => {
  const database = db(c);
  const market = c.req.param("market");
  const [known] = await database.select({ address: markets.address }).from(markets).where(eq(markets.address, market));
  if (!known) throw notFound("market created through Pipeline");
  return c.json(await tradesPage(c, database, eq(trades.market, market)));
});

// The wallet page's swaps (#122): a trader's page, with every mint it trades and every mint of its markets, a BEAR with the mint it shorts (#259).
feed.get("/v1/traders/:trader/trades", readsPostgres, async (c) => {
  const database = db(c);
  const page = await tradesPage(c, database, eq(trades.trader, c.req.param("trader")));
  return c.json(TraderTradesPage.parse({ ...page, mints: await marketMintNames(database, page.trades.map((t) => t.market), page.trades.flatMap((t) => [t.input_mint, t.output_mint, t.fee_mint])) }));
});

// ---- Candles ----

const INTERVALS = CANDLES.map((c) => c.interval).join(", ");

/** A Unix time in seconds from the query, or a 400. */
function unixOf(c: Context<FeedEnv>, name: string): number | undefined {
  const raw = c.req.query(name);
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) throw new HTTPException(400, { message: `${name} is a time in whole Unix seconds.` });
  return value;
}

feed.get("/v1/markets/:market/candles", readsPostgres, async (c) => {
  const length = CANDLES.find((x) => x.interval === c.req.query("interval"));
  if (!length) throw new HTTPException(400, { message: `interval is one of ${INTERVALS}.` });
  const limit = limitOf(c, PAGE_LIMITS.candles);
  const from = unixOf(c, "from");
  const database = db(c);
  const market = c.req.param("market");
  const held = await database
    .select({ mint: marketMints.mint, decimals: mints.decimals, strategy: markets.strategyProgram })
    .from(marketMints)
    .innerJoin(markets, eq(markets.address, marketMints.market))
    .leftJoin(mints, eq(mints.address, marketMints.mint))
    .where(eq(marketMints.market, market))
    .orderBy(marketMints.position);
  if (!held.length) throw notFound("market created through Pipeline");

  const [base, quote] = [c.req.query("base"), c.req.query("quote")];
  let pair: { base: string; quote: string };
  if (base === undefined && quote === undefined) pair = marketPair(held.map((h) => h.mint), held[0]!.strategy);
  else if (base && quote && base !== quote && held.some((h) => h.mint === base) && held.some((h) => h.mint === quote)) pair = { base, quote };
  else throw new HTTPException(400, { message: "base and quote are two different mints of this market, given together." });
  const decimals = (mint: string) => held.find((h) => h.mint === mint)!.decimals;
  const [baseDecimals, quoteDecimals] = [decimals(pair.base), decimals(pair.quote)];
  if (baseDecimals === null || quoteDecimals === null) throw new HTTPException(503, { message: "This market's mints have not been read yet, so its prices cannot be written in tokens. Try again in a minute." });

  const rows = await writtenCandles(database, market, [pair.base, pair.quote], length.seconds, { from, newest: limit });
  // Every priced swap of the pair, all time: the day candles count them, however far back.
  const days = await writtenCandles(database, market, [pair.base, pair.quote], CANDLES.at(-1)!.seconds);
  const quoteIsA = (row: CandleRow) => row.mintA === pair.quote;
  const price = (row: CandleRow, p: CandleRow["open"]) => priceOf(p, quoteIsA(row), quoteDecimals, baseDecimals);
  return c.json(
    Candles.parse({
      market,
      interval: length.interval,
      seconds: length.seconds,
      base_mint: pair.base,
      quote_mint: pair.quote,
      trade_count: days.reduce((n, d) => n + d.trades, 0),
      candles: rows.map((row) => {
        // Turned round, the highest price one way is the lowest the other.
        const [high, low] = quoteIsA(row) ? [row.high, row.low] : [row.low, row.high];
        return {
          start: new Date(row.start * 1000).toISOString(),
          open: price(row, row.open),
          high: price(row, high),
          low: price(row, low),
          close: price(row, row.close),
          volume_base: String(quoteIsA(row) ? row.volumeB : row.volumeA),
          volume_quote: String(quoteIsA(row) ? row.volumeA : row.volumeB),
          trades: row.trades,
        };
      }),
    }),
  );
});
