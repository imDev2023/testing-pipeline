// A curve launch's figures (#274; docs/spec/pipescope-launches.md): `GET /v1/markets/{market}/launch`,
// read from the market's curve account as the indexer last read it, after the last event that touched
// it, with its vaults at the same slot (ADR 0003: Aviary reads the chain through its own indexer, and
// Pipeline's hosted API is a test oracle only). Its stage is the one at the API's clock, so a deadline
// or a closed graduation window shows with no event; the page reads it again as it stays open.
import { and, asc, eq, gt } from "drizzle-orm";
import { Hono } from "hono";
import { marketMints, markets, trades, type Db } from "terminal-db";
import { graduatedMarketOf, isLaunchStrategy, launchOf, launchStage, progressPpm, type Launch, type LaunchStage } from "terminal-indexer";
import { MarketLaunch } from "./contract";
import { notFound } from "./feed";
import { dbOf, requestDb, type DbEnv } from "./requestDb";

export const launchRoutes = new Hono<DbEnv>();

launchRoutes.use(requestDb);

const time = (seconds: number | null) => (seconds === null ? null : new Date(seconds * 1000).toISOString());

/** The first trade Aviary indexed in `market`, after `slot` when given: when the market a launch became started trading. */
async function firstTrade(db: Db, market: string, afterSlot: bigint | null): Promise<string | null> {
  const [first] = await db
    .select({ blockTime: trades.blockTime, unix: trades.unixTimestamp })
    .from(trades)
    .where(and(eq(trades.market, market), afterSlot === null ? undefined : gt(trades.slot, afterSlot)))
    .orderBy(asc(trades.slot), asc(trades.blockIndex), asc(trades.eventIndex))
    .limit(1);
  if (!first) return null;
  return (first.blockTime ?? new Date(Number(first.unix) * 1000)).toISOString();
}

/** When a curve that sells out sold out: the block time of its graduating trade, at its recorded slot. */
async function soldOutAt(db: Db, market: string, slot: bigint | null): Promise<string | null> {
  if (slot === null) return null;
  const [trade] = await db.select({ blockTime: trades.blockTime }).from(trades).where(and(eq(trades.market, market), eq(trades.slot, slot))).limit(1);
  return trade?.blockTime?.toISOString() ?? null;
}

/**
 * A refunding UBC launch's rate: fixed by the first redemption, or before it what a redemption would fix
 * now, the quote vault less the creator's unclaimed fees over the tokens sold (pipeline-ubc's `redeem`).
 */
function refundOf(launch: Launch, stage: LaunchStage, quoteVault: bigint | null): NonNullable<MarketLaunch["launch"]>["refund"] {
  if (stage !== "refunding" || launch.kind !== "ubc") return null;
  if (launch.refund) return { quote: String(launch.refund.quote), tokens: String(launch.refund.tokens), redeemed: String(launch.refund.redeemed), fixed: true };
  if (quoteVault === null) return null;
  const pool = quoteVault > launch.creatorFees ? quoteVault - launch.creatorFees : 0n;
  return { quote: String(pool), tokens: String(launch.sold), redeemed: "0", fixed: false };
}

launchRoutes.get("/v1/markets/:market/launch", async (c) => {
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
  const [vaults, tradingSince, graduatedAt] = await Promise.all([
    db.select({ mint: marketMints.mint, amount: marketMints.vaultAmount }).from(marketMints).where(eq(marketMints.market, row.address)),
    graduated === null ? null : firstTrade(db, graduated, ubc ? null : launch.graduationSlot),
    ubc ? time(launch.graduatedAt) : soldOutAt(db, row.address, launch.graduationSlot),
  ]);
  const quoteVault = vaults.find((v) => v.mint === launch.quoteMint)?.amount ?? null;
  return c.json(
    MarketLaunch.parse({
      ...base,
      unreadable: null,
      launch: {
        kind: launch.kind,
        stage,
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
        completed_at: ubc ? time(launch.completedAt) : graduatedAt,
        graduation_closes_at: time(launch.graduationClosesAt),
        graduated_at: graduatedAt,
        graduation_slot: launch.graduationSlot === null ? null : Number(launch.graduationSlot),
        target_program: launch.targetProgram,
        graduated_program: launch.graduatedProgram,
        graduated_market: graduated,
        trading_since: tradingSince,
        refund: refundOf(launch, stage, quoteVault === null ? null : BigInt(quoteVault)),
      },
    }),
  );
});
