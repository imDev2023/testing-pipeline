// A curve launch's figures (#274; docs/spec/pipescope-launches.md): `GET /v1/markets/{market}/launch`,
// read from the market's curve account as the indexer last read it, after the last event that touched
// it, with its vaults at the same slot (ADR 0003: Aviary reads the chain through its own indexer, and
// Pipeline's hosted API is a test oracle only). Its stage is the one at the API's clock, so a deadline
// or a closed graduation window shows with no event; the page reads it again as it stays open.
import { and, asc, eq, gte, sql } from "drizzle-orm";
import { Hono } from "hono";
import { marketMints, markets, trades, type Db } from "terminal-db";
import { graduatedMarketOf, isLaunchStrategy, launchOf, launchStage, progressPpm, type Launch, type LaunchCurve, type LaunchStage } from "terminal-indexer";
import { MarketLaunch } from "./contract";
import { notFound } from "./feed";
import { dbOf, readsPostgres, type DbEnv } from "./requestDb";

export const launchRoutes = new Hono<DbEnv>();


const time = (seconds: number | null) => (seconds === null ? null : new Date(seconds * 1000).toISOString());

type TradePlace = { slot: bigint; blockIndex: number | null; eventIndex: number; at: string };

/** Trades of `market` in the order the chain made them, from the first; `after`, if given, strictly after that trade's place. */
async function tradesOf(db: Db, market: string, { from, after, limit }: { from?: bigint; after?: TradePlace; limit: number }): Promise<TradePlace[]> {
  const place = sql`(${trades.slot}, coalesce(${trades.blockIndex}, -1), ${trades.eventIndex})`;
  const rows = await db
    .select({ slot: trades.slot, blockIndex: trades.blockIndex, eventIndex: trades.eventIndex, blockTime: trades.blockTime, unix: trades.unixTimestamp })
    .from(trades)
    .where(
      and(
        eq(trades.market, market),
        from === undefined ? undefined : gte(trades.slot, from),
        after === undefined ? undefined : sql`${place} > (${after.slot}, ${after.blockIndex ?? -1}, ${after.eventIndex})`,
      ),
    )
    .orderBy(asc(trades.slot), sql`coalesce(${trades.blockIndex}, -1)`, asc(trades.eventIndex))
    .limit(limit);
  // A trade's own clock serves where the RPC gave no block time, as candles place it (PIPESCOPE-108).
  return rows.map((r) => ({ slot: r.slot, blockIndex: r.blockIndex, eventIndex: r.eventIndex, at: (r.blockTime ?? new Date(Number(r.unix) * 1000)).toISOString() }));
}

/**
 * When a launch became the market it trades in, and when that market first traded: for UBC, nothing of
 * the first and the first trade Aviary indexed in the market it graduated into; for a curve that sells
 * out, its graduating trade (its market's first trade in the slot its account records) and the first
 * trade after it, the pool's. Null for each where Aviary has no such trade indexed, or no slot to look in.
 */
async function becameAndTrading(db: Db, launch: Launch, market: string, graduated: string | null): Promise<{ became: string | null; trading: string | null }> {
  if (graduated === null) return { became: null, trading: null };
  if (launch.kind === "ubc") return { became: null, trading: (await tradesOf(db, graduated, { limit: 1 }))[0]?.at ?? null };
  if (launch.graduationSlot === null) return { became: null, trading: null };
  const [graduating] = await tradesOf(db, market, { from: launch.graduationSlot, limit: 1 });
  if (!graduating || graduating.slot !== launch.graduationSlot) return { became: null, trading: null };
  const [next] = await tradesOf(db, market, { after: graduating, limit: 1 });
  return { became: graduating.at, trading: next?.at ?? null };
}

/**
 * A refunding UBC launch's rate: fixed by the first redemption, or before it what a redemption would fix
 * now, over the tokens sold (`redeem` in pipeline-ubc 9182bd2, version 1.5, as 1.4 had it). A curve that
 * completed and missed its 3 days to graduate pays out its quote vault less the creator's unclaimed fees,
 * its launch fees and gifts in it. One still on its curve at its deadline pays out the quote raised at
 * most: its gifts go to its fee recipient, and since 1.5 its launch fees stay in the curve for good
 * (#471). A stranded curve can no longer be redeemed, so it has no rate but one its account records.
 */
function refundOf(launch: Launch, stage: LaunchStage, quoteVault: bigint | null): NonNullable<MarketLaunch["launch"]>["refund"] {
  if (stage !== "refunding" || launch.kind !== "ubc") return null;
  if (launch.refund) return { quote: String(launch.refund.quote), tokens: String(launch.refund.tokens), redeemed: String(launch.refund.redeemed), fixed: true };
  if (quoteVault === null || launch.stranded) return null;
  const held = quoteVault > launch.creatorFees ? quoteVault - launch.creatorFees : 0n;
  const pool = launch.status === "on-curve" && held > launch.raised ? launch.raised : held;
  return { quote: String(pool), tokens: String(launch.sold), redeemed: "0", fixed: false };
}

/** The figures a curve's shape is drawn from (#305), in the contract's words. */
const curveOf = (c: LaunchCurve): NonNullable<MarketLaunch["launch"]>["curve"] => ({
  virtual_quote: String(c.virtualQuote),
  quote: c.quote === null ? null : String(c.quote),
  tokens_at_start: String(c.tokensAtStart),
  sold: String(c.sold),
  for_sale: String(c.forSale),
  seeded: String(c.seeded),
  fee_in_reserves_bps: c.feeInReservesBps,
  pool: c.pool && { quote: String(c.pool.quote), tokens: String(c.pool.tokens) },
});

launchRoutes.get("/v1/markets/:market/launch", readsPostgres, async (c) => {
  const db = dbOf(c);
  const [row] = await db.select().from(markets).where(eq(markets.address, c.req.param("market")));
  if (!row) throw notFound("market created through Pipeline");
  if (!isLaunchStrategy(row.strategyProgram)) throw notFound("curve launch in a market");
  const asOf = Math.floor(Date.now() / 1000);
  const read = launchOf(row.strategyProgram, row.stateData === null ? null : Uint8Array.from(Buffer.from(row.stateData, "base64")))!;
  const base = { market: row.address, strategy: row.strategyProgram, read_slot: row.readSlot === null ? null : Number(row.readSlot), as_of: new Date(asOf * 1000).toISOString() };
  if (!read.ok) return c.json(MarketLaunch.parse({ ...base, unreadable: read.why, launch: null }));

  const { launch } = read;
  const stage = launchStage(launch, asOf);
  const ubc = launch.kind === "ubc";
  const graduated = ubc ? await graduatedMarketOf(launch) : launch.status === "graduated" ? row.address : null;
  const [vaults, { became, trading: tradingSince }] = await Promise.all([
    db.select({ mint: marketMints.mint, amount: marketMints.vaultAmount }).from(marketMints).where(eq(marketMints.market, row.address)),
    becameAndTrading(db, launch, row.address, graduated),
  ]);
  const graduatedAt = ubc ? time(launch.graduatedAt) : became;
  const quoteVault = vaults.find((v) => v.mint === launch.quoteMint)?.amount ?? null;
  return c.json(
    MarketLaunch.parse({
      ...base,
      unreadable: null,
      launch: {
        kind: launch.kind,
        stage,
        stranded: launch.stranded,
        status: launch.status,
        token_mint: launch.tokenMint,
        quote_mint: launch.quoteMint,
        raised: String(launch.raised),
        progress: String(launch.progress),
        target: String(launch.target),
        progress_ppm: progressPpm(launch),
        sold: String(launch.sold),
        opened_at: time(launch.openedAt),
        deadline_at: time(launch.deadlineAt),
        deadline_seconds: launch.deadlineSeconds,
        completed_at: ubc ? time(launch.completedAt) : graduatedAt,
        graduation_closes_at: time(launch.graduationClosesAt),
        graduated_at: graduatedAt,
        graduation_slot: launch.graduationSlot === null ? null : Number(launch.graduationSlot),
        target_program: launch.targetProgram,
        graduated_program: launch.graduatedProgram,
        graduated_market: graduated,
        trading_since: tradingSince,
        refund: refundOf(launch, stage, quoteVault === null ? null : BigInt(quoteVault)),
        curve: curveOf(launch.curve),
      },
    }),
  );
});
