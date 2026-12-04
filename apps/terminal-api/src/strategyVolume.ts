// A strategy's daily volume (`GET /v1/strategies/{program}/volume?quote=`, #306): where the create
// forms' earnings calculator starts its daily volume (docs/spec/pipescope-screens.md, "What your
// settings earn"; PIPESCOPE-271). Each market of the strategy that traded in the quote mint within the
// window is live; its volume is what went in on its trades paying in that mint and what came out on
// its trades into it, as the feed counts volume; its day is that over the window's days; the answer is
// the median day. Read from Postgres alone, in one grouped query.
import { and, eq, gte, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { strategies, trades } from "terminal-db";
import { STRATEGY_VOLUME, WRAPPED_SOL } from "./config";
import { StrategyVolume } from "./contract";
import { notFound } from "./feed";
import { dbOf, readsPostgres, type DbEnv } from "./requestDb";

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const DAY_SECONDS = 86_400;

/** The median of `values`: the middle one, or the mean of the two middle ones rounded down; null for none. */
export function medianOf(values: readonly bigint[]): bigint | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2n;
}

export const strategyVolumeRoutes = new Hono<DbEnv>();

// Read for each reader, with no shared copy, so it passes the tighter limit on such reads (#304).
strategyVolumeRoutes.get("/v1/strategies/:program/volume", readsPostgres, async (c) => {
  const program = c.req.param("program");
  const quote = c.req.query("quote") ?? WRAPPED_SOL;
  if (!ADDRESS.test(quote)) throw new HTTPException(400, { message: "quote is the address of the mint the volume is counted in." });
  const db = dbOf(c);
  const [known] = await db.select({ program: strategies.program }).from(strategies).where(eq(strategies.program, program));
  if (!known) throw notFound("strategy registered with Pipeline");
  const { windowDays } = STRATEGY_VOLUME;
  const since = BigInt(Math.floor(Date.now() / 1000) - windowDays * DAY_SECONDS);
  const rows = await db
    .select({ volume: sql<string>`sum(case when ${trades.inputMint} = ${quote} then ${trades.netSent} else ${trades.received} end)::text` })
    .from(trades)
    .where(and(eq(trades.strategy, program), gte(trades.unixTimestamp, since), or(eq(trades.inputMint, quote), eq(trades.outputMint, quote))))
    .groupBy(trades.market);
  const median = medianOf(rows.map((r) => BigInt(r.volume)));
  return c.json(StrategyVolume.parse({ program, quote_mint: quote, window_days: windowDays, markets: rows.length, median_daily: median === null ? null : String(median / BigInt(windowDays)) }));
});
