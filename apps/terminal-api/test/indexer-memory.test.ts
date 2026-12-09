// The indexer's memory across evictions (#279): an idle Durable Object is evicted between the cron's
// minutes, so what lets a job skip Postgres (cursors, what is indexed, the deploy slots, whether the
// explainer's keys are due) is kept in the object's storage, and a new instance resumes from it with
// no read of Postgres. Each test starts a new IndexerCore on the same storage, as eviction does.
import { readFileSync } from "node:fs";
import { encodeAccount, getStrategyCodec, PIPELINE_PROGRAM_ADDRESS } from "@pipeline-sol/sdk";
import { address } from "@solana/kit";
import { createDb } from "terminal-db";
import { createTestDatabase } from "terminal-db/testing";
import type { RawTransaction } from "terminal-indexer";
import { fakeRpc, type FakeRpc } from "terminal-indexer/testing";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXPLAINER_KEY_RETRIES, FIRST_RUN_TRIES, VERIFIED_BUILDS } from "../src/config";
import { IndexerCore, type IndexerMemory } from "../src/indexerCore";
import { memoryImages, metadataWeb } from "./fakes";

const fixture = (name: string) => JSON.parse(readFileSync(`${import.meta.dirname}/../../../packages/terminal-indexer/test/fixtures/${name}.json`, "utf8")) as RawTransaction;
const [registered, created, swap] = ["registered", "marketCreated", "swap"].map(fixture) as [RawTransaction, RawTransaction, RawTransaction];
const STRATEGY = "J4sA9oSJKgJukRid3ZzuYppHtUT8gu1psW57J9xonW9t";

const strategyAccount = (program: string) =>
  encodeAccount("Strategy", getStrategyCodec(), { programId: address(program), metadataUri: "https://example.org/s.json", interfaceVersion: 1, registeredAt: 1_795_000_000n, marketCount: 0n, bump: 255 });

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let rpc: FakeRpc;
beforeEach(async () => {
  database = await createTestDatabase();
  rpc = await fakeRpc([registered, created]);
});
afterEach(async () => {
  await rpc.close();
  await database.drop();
});

/** The Durable Object's storage, as the indexer's memory sees it: what was last saved, kept across instances. */
function storage() {
  let kept: IndexerMemory | undefined;
  return {
    load: async () => (kept === undefined ? undefined : structuredClone(kept)),
    save: vi.fn(async (memory: IndexerMemory) => void (kept = structuredClone(memory))),
  };
}

/** A new instance, as after an eviction or a deploy, on `store`, with every database client it opens counted. */
function instance(store: ReturnType<typeof storage>, version = "v1") {
  const openDb = vi.fn((_consumer: string) => createDb(database.url));
  const indexer = new IndexerCore({ rpcUrl: rpc.url, openDb, webFetch: metadataWeb().fetch, images: memoryImages(), memory: store, version });
  return { indexer, openDb };
}

describe("a new instance after an eviction", () => {
  it("reconciles the router without opening Postgres while the chain has nothing new", async () => {
    const store = storage();
    await instance(store).indexer.reconcile();
    const { indexer, openDb } = instance(store);
    expect(await indexer.reconcile()).toMatchObject({ quiet: true });
    expect(openDb).not.toHaveBeenCalled();
  });

  it("takes the registry snapshot without opening Postgres while the registry is as it was indexed", async () => {
    rpc.accounts.set("StrategyPdaA", { owner: PIPELINE_PROGRAM_ADDRESS, data: strategyAccount(STRATEGY) });
    const store = storage();
    await instance(store).indexer.reconcile();
    await instance(store).indexer.snapshot();
    const { indexer, openDb } = instance(store);
    expect(await indexer.snapshot()).toEqual({ strategies: [], markets: [] });
    expect(openDb).not.toHaveBeenCalled();

    rpc.accounts.set("StrategyPdaB", { owner: PIPELINE_PROGRAM_ADDRESS, data: strategyAccount("BmXEmoN2PubGxDFae8BzxKZv4ZPaXULWYVGGLHsZg4V6") });
    expect(await instance(store).indexer.snapshot()).toEqual({ strategies: ["BmXEmoN2PubGxDFae8BzxKZv4ZPaXULWYVGGLHsZg4V6"], markets: [] });
  });

  it("watches the programs' deploys without opening Postgres while no slot moved", async () => {
    const store = storage();
    await instance(store).indexer.reconcile();
    await instance(store).indexer.watchPrograms();
    const { indexer, openDb } = instance(store);
    expect(await indexer.watchPrograms()).toMatchObject({ quiet: true });
    expect(openDb).not.toHaveBeenCalled();
  });

  it("reconciles the strategy programs without opening Postgres while none has anything new", async () => {
    const store = storage();
    await instance(store).indexer.reconcile();
    await instance(store).indexer.reconcileStrategies();
    const { indexer, openDb } = instance(store);
    expect(await indexer.reconcileStrategies()).toMatchObject({ quiet: true });
    expect(openDb).not.toHaveBeenCalled();
  });

  it("makes no explainer keys, and opens nothing, until something that changes one was recorded", async () => {
    const store = storage();
    await instance(store).indexer.reconcile();
    const made = vi.fn(async () => "made");
    expect(await instance(store).indexer.explainerKeys(made)).toBe("made");
    const { indexer, openDb } = instance(store);
    expect(await indexer.explainerKeys(made)).toBeNull();
    expect(openDb).not.toHaveBeenCalled();
    // Canary's results, recorded through one instance, are made by the next.
    await instance(store).indexer.canaryRecorded();
    expect(await instance(store).indexer.explainerKeys(made)).toBe("made");
    expect(made).toHaveBeenCalledTimes(2);
  });

  it("makes no explainer keys for trades alone, which change no key", async () => {
    const store = storage();
    await instance(store).indexer.reconcile();
    await instance(store).indexer.explainerKeys(async () => "made");
    rpc.history.push(swap);
    expect((await instance(store).indexer.reconcile()).indexed.counts).toEqual({ trades: 1 });
    expect(await instance(store).indexer.explainerKeys(async () => "made")).toBeNull();
  });
});

describe("the explainer's keys while a strategy's product cannot be read", () => {
  it("are tried again for EXPLAINER_KEY_RETRIES runs, then wait for something that changes a key", async () => {
    const store = storage();
    await instance(store).indexer.reconcile();
    const unread = { unread: [STRATEGY] };
    const again = (made: { unread: string[] }) => made.unread.length > 0;
    let runs = 0;
    for (let i = 0; i < EXPLAINER_KEY_RETRIES + 5; i++) if (await instance(store).indexer.explainerKeys(async () => (runs++, unread), again)) continue;
    // The first run, then its retries.
    expect(runs).toBe(1 + EXPLAINER_KEY_RETRIES);
    await instance(store).indexer.canaryRecorded();
    expect(await instance(store).indexer.explainerKeys(async () => unread, again)).toEqual(unread);
    expect(await instance(store).indexer.explainerKeys(async () => unread, again)).toEqual(unread);
  });
});

describe("the explainer's keys when making them fails", () => {
  it("stay due however many runs fail, as while Postgres cannot be reached", async () => {
    const store = storage();
    await instance(store).indexer.reconcile();
    for (let i = 0; i < EXPLAINER_KEY_RETRIES + 3; i++) await expect(instance(store).indexer.explainerKeys(async () => Promise.reject(new Error("Postgres unreachable")))).rejects.toThrow();
    expect(await instance(store).indexer.explainerKeys(async () => "made")).toBe("made");
  });
});

describe("the indexer's storage when it fails", () => {
  it("is read again by the next job after a read that failed, and a failed write never fails the job", async () => {
    const store = storage();
    await instance(store).indexer.reconcile();
    const { indexer } = instance(store);
    const load = store.load;
    store.load = vi.fn().mockRejectedValueOnce(new Error("storage unavailable")).mockImplementation(load);
    await expect(indexer.reconcile()).rejects.toThrow("storage unavailable");
    expect(await indexer.reconcile()).toMatchObject({ quiet: true });
    store.save.mockRejectedValueOnce(new Error("storage unavailable"));
    rpc.history.push(swap);
    expect((await instance(store).indexer.reconcile()).indexed.counts).toEqual({ trades: 1 });
  });
});

describe("markets never read", () => {
  it("are read by the next run that opens Postgres, though the memory that would have named them was kept without them (#364)", async () => {
    const store = storage();
    // The backfill indexes the market, then the read of its accounts fails, and the instance stops.
    rpc.refuse.add("getMultipleAccounts");
    await expect(instance(store).indexer.reconcile()).rejects.toThrow("getMultipleAccounts");
    // The memory as a job beside the backfill kept it: its first-run work done, the market not yet named to read.
    await store.save({ ...(await store.load())!, unread: [] });
    rpc.refuse.clear();
    await instance(store).indexer.reconcile();
    const { db, close } = createDb(database.url);
    expect(await db.execute(sql`select count(*)::int as n from markets where read_slot is null`)).toEqual([{ n: 0 }]);
    expect(await db.execute(sql`select count(*)::int as n from mints where flags is not null`)).toEqual([{ n: 2 }]);
    await close();
  });
});

describe("the once-a-deploy work", () => {
  it("is tried again on the next runs when a step fails, FIRST_RUN_TRIES in all", async () => {
    const store = storage();
    await instance(store, "v1").indexer.reconcile();
    rpc.history.push(swap);
    await instance(store, "v1").indexer.reconcile();
    const { db, close } = createDb(database.url);
    // Every candle gone, so the repair has work, and a repair that cannot write fails.
    await db.execute(sql`delete from candles`);
    await db.execute(sql`create or replace function refuse() returns trigger language plpgsql as $$ begin raise exception 'refused'; end $$`);
    await db.execute(sql`create trigger refuse_candles before insert on candles for each row execute function refuse()`);
    let opened = 0;
    for (let i = 0; i < FIRST_RUN_TRIES + 3; i++) {
      const { indexer, openDb } = instance(store, "v2");
      await indexer.reconcile().catch(() => undefined);
      opened += openDb.mock.calls.length;
    }
    expect(opened).toBe(FIRST_RUN_TRIES);
    await close();
  });

  it("runs on the first run of each version, not of each instance", async () => {
    const store = storage();
    await instance(store, "v1").indexer.reconcile();
    // A market the database holds as never read, as one whose read failed under an earlier version.
    const { db, close } = createDb(database.url);
    await db.execute(sql`update markets set read_slot = null`);
    const unread = async () => Number((await db.execute<{ n: number }>(sql`select count(*)::int as n from markets where read_slot is null`))[0]!.n);

    await instance(store, "v1").indexer.reconcile();
    expect(await unread()).toBe(1);
    await instance(store, "v2").indexer.reconcile();
    expect(await unread()).toBe(0);
    await close();
  });

  it("starts a new version from Postgres, not from what the last version kept, so a database that changed under it is read again", async () => {
    const store = storage();
    await instance(store, "v1").indexer.reconcile();
    // The database replaced under the kept memory: its cursor and everything indexed gone.
    const { db, close } = createDb(database.url);
    await db.execute(sql`truncate indexer_cursors, indexed_transactions, strategies, markets, market_mints cascade`);
    const count = async () => Number((await db.execute<{ n: number }>(sql`select count(*)::int as n from markets`))[0]!.n);
    expect((await instance(store, "v2").indexer.reconcile()).indexed.counts).toEqual({ strategies: 1, markets: 1 });
    expect(await count()).toBe(1);
    await close();
  });

  it("makes the explainer's keys again on a new version, which can bring a new prompt or model", async () => {
    const store = storage();
    await instance(store, "v1").indexer.reconcile();
    await instance(store, "v1").indexer.explainerKeys(async () => "made");
    expect(await instance(store, "v1").indexer.explainerKeys(async () => "made")).toBeNull();
    expect(await instance(store, "v2").indexer.explainerKeys(async () => "made")).toBe("made");
  });
});

describe("the memory kept", () => {
  it("is written only when it changed", async () => {
    const store = storage();
    await instance(store).indexer.reconcile();
    store.save.mockClear();
    await instance(store).indexer.reconcile();
    await instance(store).indexer.explainerKeys(async () => "made");
    expect(store.save).toHaveBeenCalledTimes(1);
    await instance(store).indexer.explainerKeys(async () => "made");
    await instance(store).indexer.reconcile();
    expect(store.save).toHaveBeenCalledTimes(1);
  });
});

describe("verified builds (#128)", () => {
  const quiet = { dispatched: 0, finished: [], running: 0, again: false };
  it("look for leads on a first run, then open nothing while no lead can have changed and no build runs", async () => {
    const store = storage();
    await instance(store).indexer.reconcile();
    const work = vi.fn(async (_db: unknown, leads: boolean) => ({ ...quiet, leads }));
    expect(await instance(store).indexer.verifiedBuilds(work)).toMatchObject({ leads: true });
    const { indexer, openDb } = instance(store);
    expect(await indexer.verifiedBuilds(work)).toBeNull();
    expect(openDb).not.toHaveBeenCalled();
    // Canary's results change an explainer key but no lead.
    await instance(store).indexer.canaryRecorded();
    expect(await instance(store).indexer.verifiedBuilds(work)).toBeNull();
  });

  it("follow a running build every run without looking for leads, and once it finishes make the explainer's keys and look again", async () => {
    const store = storage();
    await instance(store).indexer.reconcile();
    await instance(store).indexer.explainerKeys(async () => "made");
    expect(await instance(store).indexer.verifiedBuilds(async () => ({ ...quiet, dispatched: 1, running: 1 }))).toMatchObject({ running: 1 });
    const looks: boolean[] = [];
    await instance(store).indexer.verifiedBuilds(async (_db, leads) => (looks.push(leads), { ...quiet, running: 1 }));
    expect(await instance(store).indexer.explainerKeys(async () => "made")).toBeNull();
    await instance(store).indexer.verifiedBuilds(async (_db, leads) => (looks.push(leads), { ...quiet, finished: [{ outcome: "match" }] }));
    expect(looks).toEqual([false, false]);
    expect(await instance(store).indexer.explainerKeys(async () => "made")).toBe("made");
    expect(await instance(store).indexer.verifiedBuilds(async (_db, leads) => ({ ...quiet, leads }))).toMatchObject({ leads: true });
    expect(await instance(store).indexer.verifiedBuilds(async () => quiet)).toBeNull();
  });

  it("look for leads every VERIFIED_BUILDS.lookEveryMinutes even when nothing changed, for a failed build's next attempt", async () => {
    const store = storage();
    const t0 = Date.UTC(2026, 11, 8, 5);
    await instance(store).indexer.reconcile();
    const looks: boolean[] = [];
    const work = async (_db: unknown, leads: boolean) => (looks.push(leads), quiet);
    await instance(store).indexer.verifiedBuilds(work, t0);
    expect(await instance(store).indexer.verifiedBuilds(work, t0 + 60_000)).toBeNull();
    await instance(store).indexer.verifiedBuilds(work, t0 + VERIFIED_BUILDS.lookEveryMinutes * 60_000);
    expect(looks).toEqual([true, true]);
  });

  it("look again for VERIFIED_BUILDS.leadRetries runs when a look asks to, and stay due while a run fails", async () => {
    const store = storage();
    await instance(store).indexer.reconcile();
    let runs = 0;
    for (let i = 0; i < VERIFIED_BUILDS.leadRetries + 5; i++) await instance(store).indexer.verifiedBuilds(async () => (runs++, { ...quiet, again: true }));
    expect(runs).toBe(1 + VERIFIED_BUILDS.leadRetries);
    const other = storage();
    await instance(other).indexer.reconcile();
    for (let i = 0; i < 3; i++) await expect(instance(other).indexer.verifiedBuilds(async () => Promise.reject(new Error("GitHub unreachable")))).rejects.toThrow();
    expect(await instance(other).indexer.verifiedBuilds(async (_db, leads) => ({ ...quiet, leads }))).toMatchObject({ leads: true });
  });
});
