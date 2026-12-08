// First pages of markets at any size (#304, ../src/sharedAnswers): a terminal built on the public API
// that reads the first page of markets at a size of its own (the most a page holds, polled every 30 s)
// read Postgres on every request, since only the pages' own sizes were shared; every first page newest
// first with no filter, of all markets or of one strategy's, is now served from the smallest kept copy
// that holds it, the same answer the route gives, so a poller costs Postgres one read per period.
import { readFileSync } from "node:fs";
import { createDb } from "terminal-db";
import { createTestDatabase } from "terminal-db/testing";
import { transferProxy } from "terminal-db/transfer";
import { indexTransactions, pipelineHandler, type RawTransaction } from "terminal-indexer";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PAGE_LIMITS, SHARED_ANSWERS } from "../src/config";
import { app } from "../src/index";
import { bindings, executionContext, keptSharedAnswers, rateLimiter } from "./fakes";

const fixture = (name: string) => JSON.parse(readFileSync(`${import.meta.dirname}/../../../packages/terminal-indexer/test/fixtures/${name}.json`, "utf8")) as RawTransaction;
const [registered, created, swap] = ["registered", "marketCreated", "swap"].map(fixture) as [RawTransaction, RawTransaction, RawTransaction];

const MARKET = "7Vh9qtYfzaiu4nYwQGaBBZ4JpB1cXM4MoJakjXcpVLcz";
/** More markets than the feed's page and fewer than the most a page holds, so every way of serving a page is met. */
const MARKETS = SHARED_ANSWERS.pageSizes.feed + 10;
const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const addressOf = (i: number) => `Mkt${BASE58[Math.floor(i / BASE58.length)]}${BASE58[i % BASE58.length]}`.padEnd(44, "1");

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let proxy: Awaited<ReturnType<typeof transferProxy>>;
let strategy: string;

beforeAll(async () => {
  database = await createTestDatabase();
  proxy = await transferProxy(database.url);
  const { db, close } = createDb(database.url);
  try {
    await indexTransactions(db, pipelineHandler({ candleSeconds: [] }), [registered, created, swap]);
    // The fixture's one market again under other addresses, a minute apart, with its mints.
    for (let i = 1; i < MARKETS; i++) {
      const copy = (table: string, key: string, changes: string) =>
        db.execute(`insert into ${table} select (jsonb_populate_record(null::${table}, to_jsonb(t) || ${changes})).* from ${table} t where ${key} = '${MARKET}'`);
      await copy("markets", "address", `jsonb_build_object('address', '${addressOf(i)}', 'created_at', t.created_at - interval '${i} minutes')`);
      await copy("market_mints", "market", `jsonb_build_object('market', '${addressOf(i)}')`);
    }
    const [row] = (await db.execute(`select strategy_program from markets where address = '${MARKET}'`)) as unknown as { strategy_program: string }[];
    strategy = row!.strategy_program;
  } finally {
    await close();
  }
});
afterAll(async () => {
  await proxy?.close();
  await database?.drop();
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-04T12:00:00Z"));
  proxy.reset();
});
afterEach(() => {
  vi.useRealTimers();
});

/** The API with its shared answers kept as the `SharedAnswer` objects keep them, and the same API reading every request itself. */
function apis() {
  const kept = bindings({ databaseUrl: proxy.url, rpcUrl: "http://127.0.0.1:9/never-called" });
  kept.SHARED_ANSWERS = keptSharedAnswers(app, () => kept);
  const direct = bindings({ databaseUrl: database.url, rpcUrl: "http://127.0.0.1:9/never-called" });
  return { kept, direct };
}

async function get(env: ReturnType<typeof bindings>, path: string, reader = "203.0.113.7") {
  const { ctx, settle } = executionContext();
  const response = await app.request(path, { headers: { "cf-connecting-ip": reader } }, env, ctx);
  const body = await response.text();
  await settle();
  return { status: response.status, body, shared: response.headers.get("x-aviary-shared") };
}

/** How many times each consumer read its answer: a read runs each of its statements once. */
const readsBy = () => {
  const reads: Record<string, number> = {};
  for (const s of proxy.totals().statements) if (s.calls > 0) reads[s.consumer] = Math.max(reads[s.consumer] ?? 0, s.calls);
  return reads;
};

describe("first pages of markets at any size", () => {
  it("serves the feed's first page at every size from two kept copies, each the answer the route gives", async () => {
    const { kept, direct } = apis();
    const sizes = [undefined, 1, 7, SHARED_ANSWERS.pageSizes.feed, SHARED_ANSWERS.pageSizes.feed + 1, MARKETS, PAGE_LIMITS.markets.max];
    for (const size of sizes) {
      const path = size === undefined ? "/v1/markets" : `/v1/markets?limit=${size}`;
      const shared = await get(kept, path, `198.51.100.${size ?? 0}`);
      expect(shared.shared, path).not.toBeNull();
      expect(JSON.parse(shared.body), path).toEqual(JSON.parse((await get(direct, path)).body));
    }
    const stored = (kept.SHARED_ANSWERS as ReturnType<typeof keptSharedAnswers>).stored;
    expect([...stored.keys()].sort()).toEqual([`/v1/markets?limit=${PAGE_LIMITS.markets.max}`, `/v1/markets?limit=${SHARED_ANSWERS.pageSizes.feed}`].sort());
    expect(readsBy()).toEqual({ "shared:GET /v1/markets": 2 });
  });

  it("serves a strategy's first page at every size from two kept copies, each the answer the route gives", async () => {
    const { kept, direct } = apis();
    const own = SHARED_ANSWERS.pageSizes.strategy;
    for (const size of [1, own, own + 1, MARKETS, PAGE_LIMITS.markets.max]) {
      const path = `/v1/markets?strategy=${strategy}&limit=${size}`;
      const shared = await get(kept, path, `198.51.100.${size}`);
      expect(shared.shared, path).not.toBeNull();
      expect(JSON.parse(shared.body), path).toEqual(JSON.parse((await get(direct, path)).body));
    }
    const stored = (kept.SHARED_ANSWERS as ReturnType<typeof keptSharedAnswers>).stored;
    expect([...stored.keys()].sort()).toEqual([`/v1/markets?limit=${PAGE_LIMITS.markets.max}&strategy=${strategy}`, `/v1/markets?limit=${own}&strategy=${strategy}`].sort());
    expect(readsBy()).toEqual({ "shared:GET /v1/markets": 2 });
  });

  it("leads from a page cut from a longer copy to the same next page the route's own page does", async () => {
    const { kept, direct } = apis();
    const first = JSON.parse((await get(kept, "/v1/markets?limit=7")).body) as { next: string };
    const after = await get(kept, `/v1/markets?limit=7&before=${first.next}`);
    expect(after.shared).toBeNull();
    const own = JSON.parse((await get(direct, "/v1/markets?limit=7")).body) as { next: string };
    expect(JSON.parse(after.body)).toEqual(JSON.parse((await get(direct, `/v1/markets?limit=7&before=${own.next}`)).body));
  });

  it("answers a limit the route refuses as the route does, keeping no copy for it", async () => {
    const { kept } = apis();
    for (const limit of ["0", String(PAGE_LIMITS.markets.max + 1), "2.5", "ten", ""]) {
      const answer = await get(kept, `/v1/markets?limit=${limit}`);
      expect(answer.status, limit).toBe(400);
      expect(answer.shared, limit).toBeNull();
    }
    expect([...(kept.SHARED_ANSWERS as ReturnType<typeof keptSharedAnswers>).stored.keys()]).toEqual([]);
  });

  it("counts no shared answer against the tighter limit on reads Postgres answers for one reader alone", async () => {
    const { kept } = apis();
    kept.DATABASE_READS = rateLimiter(0);
    for (const path of ["/v1/markets?limit=200", "/v1/markets?limit=3", "/v1/overview", `/v1/markets?strategy=${strategy}&limit=25`]) expect((await get(kept, path)).status, path).toBe(200);
    expect((await get(kept, "/v1/markets?limit=50&sort=volume")).status).toBe(429);
  });
});
