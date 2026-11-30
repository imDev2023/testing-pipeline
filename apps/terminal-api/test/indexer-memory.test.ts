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
import { EXPLAINER_KEY_RETRIES } from "../src/config";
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

describe("the once-a-deploy work", () => {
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
