// A curve launch's progress kept in `market_launches` (#274; docs/spec/pipescope-launches.md): written
// from the market state the indexer reads after each event (./accounts), at that read's slot, and filled
// in from the states already kept for markets indexed before launches were.
import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { marketLaunches, markets, type Db } from "terminal-db";
import { graduatedMarketOf, LAUNCH_READERS, launchOf, progressPpm, refundsFrom } from "./launches";

export type LaunchRow = typeof marketLaunches.$inferInsert;

/** A market's launch as a row, from its strategy and its state's bytes read at `slot`; null when it is no launch Aviary can read. */
export async function launchRow(market: string, strategy: string, state: Uint8Array | null, slot: bigint): Promise<LaunchRow | null> {
  const read = launchOf(strategy, state);
  if (!read?.ok) return null;
  const { launch } = read;
  const from = refundsFrom(launch);
  return {
    market,
    kind: launch.kind,
    status: launch.status,
    stranded: launch.stranded,
    progressPpm: progressPpm(launch),
    refundsFrom: from === null ? null : new Date(from * 1000),
    // A curve that sells out becomes a pool in its own market.
    graduatedMarket: launch.kind === "ubc" ? await graduatedMarketOf(launch) : launch.status === "graduated" ? market : null,
    readSlot: slot,
  };
}

/** Writes a market's launch row, or removes the one kept when its state no longer reads as a launch. */
export async function keepLaunch(db: Db, market: string, row: LaunchRow | null): Promise<void> {
  if (!row) {
    await db.delete(marketLaunches).where(eq(marketLaunches.market, market));
    return;
  }
  const { market: _key, ...set } = row;
  await db.insert(marketLaunches).values(row).onConflictDoUpdate({ target: marketLaunches.market, set });
}

/**
 * Writes the launch of every market of a curve strategy whose state is kept but whose launch is not, from
 * the kept state and with no read: the markets indexed before launches were. Returns how many it wrote.
 */
export async function fillLaunches(db: Db): Promise<number> {
  const readable = Object.entries(LAUNCH_READERS).flatMap(([program, reader]) => (reader ? [program] : []));
  const unkept = await db
    .select({ address: markets.address, strategy: markets.strategyProgram, stateData: markets.stateData, readSlot: markets.readSlot })
    .from(markets)
    .leftJoin(marketLaunches, eq(marketLaunches.market, markets.address))
    .where(and(inArray(markets.strategyProgram, readable), isNotNull(markets.stateData), isNull(marketLaunches.market)));
  let written = 0;
  for (const m of unkept) {
    const row = await launchRow(m.address, m.strategy, Uint8Array.from(Buffer.from(m.stateData!, "base64")), m.readSlot ?? 0n);
    if (!row) continue;
    await keepLaunch(db, m.address, row);
    written++;
  }
  return written;
}
