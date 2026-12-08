// Each market's Canary summary, kept in Postgres once worked out (#279): the feed's rows, the home
// page's counts and the strategies' rows read a few hundred bytes a market instead of every record,
// which made a home page view move 15 MB once a sweep was stored. Measured through the counting
// proxy, as Neon bills it.
import { createDb, finishCanaryRun, markets, programVersions, readCanaryCurrent, startCanaryRun, storeCanaryMarket, strategies } from "terminal-db";
import { createTestDatabase } from "terminal-db/testing";
import { transferProxy } from "terminal-db/transfer";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seedSweep, SWEEP_RECORDS } from "../scripts/seedSweep";
import { createHash } from "node:crypto";
import { keepCanarySummary, readCanarySummaries, summariseRecords } from "../src/canarySummaries";
import { CANARY_SUMMARY_VERSION } from "../src/config";
import { byMarket, marketSummary } from "../src/canaryView";

const STRATEGY = "Strategy1111111111111111111111111111111111";
const marketAt = (i: number) => `Market${String(i).padStart(4, "0")}1111111111111111111111111111111`.slice(0, 43);
const MARKETS = Array.from({ length: 24 }, (_, i) => marketAt(i));

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let proxy: Awaited<ReturnType<typeof transferProxy>>;
beforeAll(async () => {
  database = await createTestDatabase();
  proxy = await transferProxy(database.url);
  const { db, close } = createDb(database.url);
  await db.insert(strategies).values({ program: STRATEGY, metadataUri: "https://example.org/s.json", registeredAt: new Date("2026-11-01T00:00:00Z") });
  await db.insert(programVersions).values({ program: STRATEGY, deploySlot: 500n, role: "strategy" });
  await db.insert(markets).values(MARKETS.map((address) => ({ address, strategyProgram: STRATEGY, marketState: address, createdBy: STRATEGY, createdAt: new Date("2026-11-10T00:00:00Z") })));
  expect(await seedSweep(db)).toBe(MARKETS.length);
  await close();
  // Making a database and storing a sweep can pass the default 10 s on a machine running the e2e suite beside it.
}, 60_000);
afterAll(async () => {
  await proxy.close();
  await database.drop();
});

/** What `read` moves through the proxy, and what it returned. */
async function measured<T>(read: (db: ReturnType<typeof createDb>["db"]) => Promise<T>): Promise<{ bytes: number; value: T }> {
  const { db, close } = createDb(proxy.url, { consumer: "test" });
  try {
    proxy.reset();
    const value = await read(db);
    return { bytes: proxy.totals().statements.filter((s) => s.calls > 0).reduce((n, s) => n + s.bytes, 0), value };
  } finally {
    await close();
  }
}

describe("each market's Canary summary", () => {
  it("is what its latest results say, worked out once, then read for a small part of their bytes", async () => {
    const records = await measured((db) => readCanaryCurrent(db, { markets: MARKETS }));
    const expected = new Map([...byMarket(records.value)].map(([market, latest]) => [market, marketSummary(latest)]));

    const first = await measured((db) => readCanarySummaries(db, { markets: MARKETS }, 1));
    expect(new Map([...first.value].map(([market, s]) => [market, s.summary]))).toEqual(expected);

    const again = await measured((db) => readCanarySummaries(db, { markets: MARKETS }, 1));
    expect(again.value).toEqual(first.value);
    expect(again.bytes).toBeLessThan(records.bytes / 10);
  });

  it("is worked out again on the read after a new run's results, and after its code's version is raised", async () => {
    const market = MARKETS[0]!;
    await measured((db) => readCanarySummaries(db, { markets: [market] }, 1));
    const { db, close } = createDb(database.url);
    // A run that finds the market stranded: its `readable` check fails.
    const version = { program: STRATEGY, deploySlot: 500n };
    const source = SWEEP_RECORDS.find((r) => r.some((x) => x.check === "readable" && x.outcome === "fail"))!;
    const records = source.map((r) => ({ ...r, id: `${r.check}:${market}:500:999`, slot: 999, market, strategy: STRATEGY, strategy_version: { ...r.strategy_version, deploy_slot: 500 } }));
    const runId = await startCanaryRun(db, { version, trigger: "sweep", delayMs: 0, markets: [market] });
    await storeCanaryMarket(db, { runId, version, market, records, notes: [], rounds: 1, rpcRequests: 0, containerMs: 0 });
    await finishCanaryRun(db, runId);
    await close();

    const after = await measured((db) => readCanarySummaries(db, { markets: [market] }, 1));
    expect(after.value.get(market)!.summary!.stranded).not.toBeNull();

    const kept = await measured((db) => readCanarySummaries(db, { markets: [market] }, 1));
    const deployed = await measured((db) => readCanarySummaries(db, { markets: [market] }, 2));
    expect(deployed.value).toEqual(after.value);
    expect(deployed.bytes).toBeGreaterThan(kept.bytes * 3);
  });

  it("is kept by the run that stores its results, so the next read moves no record", async () => {
    const market = MARKETS[1]!;
    const version = { program: STRATEGY, deploySlot: 500n };
    const records = SWEEP_RECORDS[2]!.map((r) => ({ ...r, id: `${r.check}:${market}:500:1001`, slot: 1001, market, strategy: STRATEGY, strategy_version: { ...r.strategy_version, deploy_slot: 500 } }));
    const { db, close } = createDb(database.url);
    const runId = await startCanaryRun(db, { version, trigger: "sweep", delayMs: 0, markets: [market] });
    await storeCanaryMarket(db, { runId, version, market, records, notes: [], rounds: 1, rpcRequests: 0, containerMs: 0 });
    expect(await keepCanarySummary(db, { runId, version, market, records }, 1)).toBe(true);
    await close();

    const read = await measured((db) => readCanarySummaries(db, { markets: [market] }, 1));
    const records17 = await measured((db) => readCanaryCurrent(db, { markets: [market] }));
    expect(read.value.get(market)!.summary).toEqual(marketSummary(records17.value));
    expect(read.bytes).toBeLessThan(records17.bytes / 5);
  });

  it("is left to the next read when the run's records are not every latest result", async () => {
    const market = MARKETS[2]!;
    const version = { program: STRATEGY, deploySlot: 500n };
    // A run that checked only `cost`: the market's other latest results are an earlier run's.
    const records = SWEEP_RECORDS[2]!.filter((r) => r.check === "cost").map((r) => ({ ...r, id: `${r.check}:${market}:500:1002`, slot: 1002, market, strategy: STRATEGY, strategy_version: { ...r.strategy_version, deploy_slot: 500 } }));
    const { db, close } = createDb(database.url);
    const runId = await startCanaryRun(db, { version, trigger: "sweep", delayMs: 0, markets: [market] });
    await storeCanaryMarket(db, { runId, version, market, records, notes: [], rounds: 1, rpcRequests: 0, containerMs: 0 });
    expect(await keepCanarySummary(db, { runId, version, market, records }, 1)).toBe(false);
    await close();
  });

  it("says what it said under this CANARY_SUMMARY_VERSION: a change to what it says raises the version", () => {
    // Each fixture market's summary, as a page shows it: if this digest changes, raise CANARY_SUMMARY_VERSION
    // in src/config.ts, so every kept summary is worked out again, and write the new digest and version here.
    const summaries = SWEEP_RECORDS.map((records) => summariseRecords(records));
    const digest = createHash("sha256").update(JSON.stringify(summaries)).digest("hex");
    // Version 3 (#355): a warn or fail of the If an authority acts part no longer leads a market's row (the tax
    // demo's authority_acts warn of 2026-12-08 leaves its lead at exit_queue's warn, and moves only its run_at).
    expect({ version: CANARY_SUMMARY_VERSION, digest }).toEqual({ version: 3, digest: "4b4e16025f44f2c322d8c1c06cd2e70e4e4523dfab942afd09760bec37225388" });
  });
});
