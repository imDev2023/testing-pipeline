// A Canary sweep's worth of records on every market (#279), so a local or test database holds what the
// hosted one does after Canary's 12-hourly sweeps (CANARY-23): each market gets the 17 records of one
// of the real markets in `test/fixtures/canary-records.json`, rewritten to name it, stored under its
// strategy's current version as a sweep stores them. The records' words are another market's, so a
// database seeded so is for measuring what reads move, never for checking what pages say.
//
// `node scripts/seedSweep.ts` seeds DATABASE_URL, and refuses any database not on this machine, so it
// can never write test records into Neon.
import { readFileSync } from "node:fs";
import { desc, eq, sql } from "drizzle-orm";
import { createDb, finishCanaryRun, markets, programVersions, startCanaryRun, storeCanaryMarket, type CanaryRecord, type Db } from "terminal-db";

/** The real records the sweep is made of: 17 checks on each of six devnet markets, from Canary's sweep of 2026-11-23. */
export const SWEEP_RECORDS = Object.values(JSON.parse(readFileSync(`${import.meta.dirname}/../test/fixtures/canary-records.json`, "utf8")) as Record<string, CanaryRecord[]>);

/** Stores one sweep on every market with a recorded strategy version and no results yet; returns how many markets it seeded. */
export async function seedSweep(db: Db, records: CanaryRecord[][] = SWEEP_RECORDS): Promise<number> {
  const all = await db
    .select({ address: markets.address, strategy: markets.strategyProgram, has: sql<boolean>`exists (select 1 from canary_results r where r.market = ${markets.address})` })
    .from(markets)
    .orderBy(markets.address);
  let seeded = 0;
  for (const [i, market] of all.entries()) {
    if (market.has) continue;
    const [current] = await db.select({ deploySlot: programVersions.deploySlot }).from(programVersions).where(eq(programVersions.program, market.strategy)).orderBy(desc(programVersions.deploySlot)).limit(1);
    if (!current) continue;
    const version = { program: market.strategy, deploySlot: current.deploySlot };
    const source = records[i % records.length]!;
    const rewritten = source.map((r) => ({
      ...r,
      id: `${r.check}:${market.address}:${current.deploySlot}:${r.slot}`,
      market: market.address,
      strategy: market.strategy,
      strategy_version: { ...r.strategy_version, deploy_slot: Number(current.deploySlot) },
    }));
    const runId = await startCanaryRun(db, { version, trigger: "sweep", delayMs: 0, markets: [market.address] });
    await storeCanaryMarket(db, { runId, version, market: market.address, records: rewritten, notes: ["seeded to measure transfer (#279)"], rounds: 1, rpcRequests: 0, containerMs: 0 });
    await finishCanaryRun(db, runId);
    seeded++;
  }
  return seeded;
}

if (import.meta.main) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const { hostname } = new URL(url);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(hostname)) throw new Error(`seedSweep writes test records, so it seeds only a database on this machine, not ${hostname}`);
  const { db, close } = createDb(url, { consumer: "seedSweep" });
  try {
    console.log(`seeded a sweep on ${await seedSweep(db)} markets`);
  } finally {
    await close();
  }
}
