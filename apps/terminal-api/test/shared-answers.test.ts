// Shared answers (#283, ../src/sharedAnswers): the public answers every page reads are kept for a named
// period and served to every reader from the kept copy, so a burst of visitors costs Postgres one read
// per period per answer; a read Postgres cannot answer serves the last good copy, marked stale with
// its time. Every byte Postgres sends is counted by terminal-db's counting proxy, under the consumer
// each client names.
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { createDb, mints } from "terminal-db";
import { createTestDatabase } from "terminal-db/testing";
import { transferProxy } from "terminal-db/transfer";
import { indexTransactions, pipelineHandler, type RawTransaction } from "terminal-indexer";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SHARED_ANSWERS } from "../src/config";
import { Market, MarketsPage, Overview, StrategiesList, StrategyDetail } from "../src/contract";
import { app } from "../src/index";
import { keepMarketViews, SharedAnswerCore, type SharedCopy } from "../src/sharedAnswers";
import { bindings, executionContext, keptSharedAnswers } from "./fakes";

const fixture = (name: string) => JSON.parse(readFileSync(`${import.meta.dirname}/../../../packages/terminal-indexer/test/fixtures/${name}.json`, "utf8")) as RawTransaction;
const [registered, created, swap] = ["registered", "marketCreated", "swap"].map(fixture) as [RawTransaction, RawTransaction, RawTransaction];

const MARKET = "7Vh9qtYfzaiu4nYwQGaBBZ4JpB1cXM4MoJakjXcpVLcz";
const TOKEN = "5iEQzUi2ANPiQWKdcbyUU3EXnYviCiNKS6hbXzc3sSVX";
const WSOL = "So11111111111111111111111111111111111111112";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let proxy: Awaited<ReturnType<typeof transferProxy>>;

beforeAll(async () => {
  database = await createTestDatabase();
  proxy = await transferProxy(database.url);
  const { db, close } = createDb(database.url);
  try {
    await indexTransactions(db, pipelineHandler({ candleSeconds: [] }), [registered, created, swap]);
    // The market's mints as the indexer reads them, so its answer is whole.
    await db.insert(mints).values([
      { address: TOKEN, readable: true, decimals: 6, flags: ["token-2022"] },
      { address: WSOL, readable: true, decimals: 9, flags: [] },
    ]);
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
  vi.setSystemTime(new Date("2026-12-01T12:00:00Z"));
  proxy.reset();
});
afterEach(() => {
  vi.useRealTimers();
});

/** An API whose shared answers are kept as the `SharedAnswer` objects keep them, its Postgres behind the counting proxy. */
function keptApi() {
  const env = bindings({ databaseUrl: proxy.url, rpcUrl: "http://127.0.0.1:9/never-called" });
  env.SHARED_ANSWERS = keptSharedAnswers(app, () => env);
  return env;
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

describe("shared answers", () => {
  it("reads an answer from Postgres once in its period, however many readers ask", async () => {
    const env = keptApi();
    const answers = [];
    for (let i = 0; i < 25; i++) answers.push(await get(env, "/v1/overview", `203.0.113.${i}`));
    expect(answers.every((a) => a.status === 200)).toBe(true);
    expect(new Set(answers.map((a) => a.body)).size).toBe(1);
    expect(readsBy()).toEqual({ "shared:GET /v1/overview": 1 });
    expect(answers[0]!.shared).toBe("read");
    expect(answers.slice(1).every((a) => a.shared === "kept")).toBe(true);
  });

  it("reads once for a burst that arrives together, and again only once the period is over", async () => {
    const env = keptApi();
    const burst = await Promise.all(Array.from({ length: 40 }, (_, i) => get(env, "/v1/markets?limit=50", `198.51.100.${i}`)));
    expect(burst.every((a) => a.status === 200)).toBe(true);
    expect(readsBy()).toEqual({ "shared:GET /v1/markets": 1 });

    vi.setSystemTime(Date.now() + (SHARED_ANSWERS.periodSeconds.feedPage - 1) * 1000);
    expect((await get(env, "/v1/markets?limit=50")).shared).toBe("kept");
    vi.setSystemTime(Date.now() + 2_000);
    expect((await get(env, "/v1/markets?limit=50")).shared).toBe("read");
    expect(readsBy()).toEqual({ "shared:GET /v1/markets": 2 });
  });

  it("serves the last good copy, marked stale with its time, while Postgres cannot answer, and a 500 only where it has none", async () => {
    const env = keptApi();
    let down = false;
    env.SHARED_ANSWERS = keptSharedAnswers(app, () => (down ? { ...env, HYPERDRIVE: { connectionString: "postgres://terminal:terminal@127.0.0.1:9/terminal" } as Hyperdrive } : env));
    const readAt = new Date(Date.now()).toISOString();
    const good = await get(env, `/v1/markets/${MARKET}`);
    expect(good.status).toBe(200);

    down = true;
    vi.setSystemTime(Date.now() + SHARED_ANSWERS.periodSeconds.market * 1000 + 1);
    const stale = await get(env, `/v1/markets/${MARKET}`);
    expect(stale).toMatchObject({ status: 200, shared: "stale" });
    expect(JSON.parse(stale.body)).toEqual({ stale: { read_at: readAt }, ...JSON.parse(good.body) });
    // The contract keeps the mark, so a page can say when its figures are from.
    expect(Market.parse(JSON.parse(stale.body)).stale).toEqual({ read_at: readAt });
    expect((await get(env, `/v1/strategies/${TOKEN}`)).status).toBe(500);

    // Postgres is tried again only after the retry interval, and the copy is served until it answers.
    vi.setSystemTime(Date.now() + SHARED_ANSWERS.retrySeconds * 1000 + 1);
    expect((await get(env, `/v1/markets/${MARKET}`)).shared).toBe("stale");
    down = false;
    vi.setSystemTime(Date.now() + SHARED_ANSWERS.retrySeconds * 1000 + 1);
    // The copy is served at once while Postgres is tried again behind it; once it answers, the next reader has the new copy.
    expect((await get(env, `/v1/markets/${MARKET}`)).shared).toBe("stale");
    await vi.waitFor(async () => {
      const back = await get(env, `/v1/markets/${MARKET}`);
      expect(back).toMatchObject({ status: 200, shared: "kept" });
      expect(JSON.parse(back.body)).not.toHaveProperty("stale");
    });
  });

  it("marks every kind of shared answer stale the same way, in its contract", () => {
    const stale = { read_at: "2026-12-01T11:58:00.000Z" };
    for (const schema of [Overview, MarketsPage, StrategiesList, StrategyDetail, Market]) expect(schema.shape).toHaveProperty("stale");
    expect(Overview.parse({ stale, markets: 1, strategies: 1, volume_24h: { sol_lamports: "0", trades: 0 }, canary: { checked: 0, nothing_flagged: 0, warn: 0, fail: 0, refuses: 0, run_at: null } }).stale).toEqual(stale);
  });

  it("keeps no copy of an answer that is not found, nor of a page that is not a first page as the pages read it", async () => {
    const env = keptApi();
    const stored = (env.SHARED_ANSWERS as ReturnType<typeof keptSharedAnswers>).stored;
    expect((await get(env, `/v1/markets/${TOKEN}`)).status).toBe(404);
    expect((await get(env, `/v1/markets?limit=10&strategy=${TOKEN}`)).status).toBe(200);
    for (const path of ["/v1/markets?limit=50&min_sol_liquidity=1", "/v1/markets?limit=50&sort=volume", "/v1/markets?limit=50&order=asc", `/v1/markets/${MARKET}/trades`]) {
      const answer = await get(env, path);
      expect(answer.status, path).toBe(200);
      expect(answer.shared, path).toBeNull();
    }
    expect([...stored.keys()]).toEqual([]);
    // A parameter the answer does not depend on never makes a second copy.
    await get(env, "/v1/overview?nocache=1");
    await get(env, "/v1/overview");
    expect([...stored.keys()]).toEqual(["/v1/overview"]);
    expect(readsBy()["shared:GET /v1/overview"]).toBe(1);
  });

  it("serves the market views the indexer read for a live room as those markets' copies, so a watched market reloads fresh", async () => {
    const env = keptApi();
    const before = JSON.parse((await get(env, `/v1/markets/${MARKET}`)).body) as Market;
    const traded: Market = { ...before, stats_24h: { trades: before.stats_24h.trades + 1, volume_quote: "123" } };
    vi.setSystemTime(Date.now() + SHARED_ANSWERS.isolateSeconds * 1000 + 1);
    await keepMarketViews(env.SHARED_ANSWERS!, new Map([[`market:${MARKET}`, [{ type: "market", market: traded }]], ["feed", [{ type: "market", market: traded }]]]));
    const after = await get(env, `/v1/markets/${MARKET}`, "203.0.113.99");
    expect(after.shared).toBe("kept");
    expect(JSON.parse(after.body)).toEqual(traded);
    expect(readsBy()).toEqual({ "shared:GET /v1/markets/:market": 1 });
  });

  it("keeps a market whose mints are not all read for a minute, from Postgres or the indexer, so its page shows them once they are (#364)", async () => {
    const env = keptApi();
    const { db, close } = createDb(database.url);
    const flagsOf = (body: string) => (JSON.parse(body) as Market).mints.map((m) => m.flags);
    const minute = SHARED_ANSWERS.unreadMarketSeconds * 1000;
    try {
      await db.update(mints).set({ flags: null }).where(eq(mints.address, TOKEN));
      const unread = await get(env, `/v1/markets/${MARKET}`);
      expect(unread).toMatchObject({ status: 200, shared: "read" });
      expect(flagsOf(unread.body)).toEqual([null, []]);
      // Within the minute every reader has the copy, so a market the indexer cannot read costs Postgres a read a minute at most.
      vi.setSystemTime(Date.now() + minute - 1_000);
      expect((await get(env, `/v1/markets/${MARKET}`, "203.0.113.98")).shared).toBe("kept");

      // The indexer reads the mint: a minute on, the next reader has it, and that copy is kept for the market's period.
      await db.update(mints).set({ flags: ["token-2022"] }).where(eq(mints.address, TOKEN));
      vi.setSystemTime(Date.now() + 2_000);
      const read = await get(env, `/v1/markets/${MARKET}`, "203.0.113.97");
      expect(read.shared).toBe("read");
      expect(flagsOf(read.body)).toEqual([["token-2022"], []]);
      vi.setSystemTime(Date.now() + minute + 1_000);
      expect((await get(env, `/v1/markets/${MARKET}`, "203.0.113.96")).shared).toBe("kept");

      // A view the indexer read for a live room while a mint was unread is kept for the minute alone too.
      await keepMarketViews(env.SHARED_ANSWERS!, new Map([[`market:${MARKET}`, [{ type: "market", market: JSON.parse(unread.body) as Market }]]]));
      vi.setSystemTime(Date.now() + SHARED_ANSWERS.isolateSeconds * 1000 + 1);
      expect(flagsOf((await get(env, `/v1/markets/${MARKET}`, "203.0.113.95")).body)).toEqual([null, []]);
      vi.setSystemTime(Date.now() + minute);
      const again = await get(env, `/v1/markets/${MARKET}`, "203.0.113.94");
      expect(again.shared).toBe("read");
      expect(flagsOf(again.body)).toEqual([["token-2022"], []]);
    } finally {
      await db.update(mints).set({ flags: ["token-2022"] }).where(eq(mints.address, TOKEN));
      await close();
    }
  });

  it("ends the outage when Postgres answers, even with an answer it does not keep", async () => {
    const answers: { status: number; body: string }[] = [
      { status: 200, body: '{"total":1}' },
      { status: 500, body: "{}" },
      { status: 200, body: '{"total":0}' },
      { status: 200, body: '{"total":0}' },
    ];
    const core = new SharedAnswerCore({ store: { get: async () => undefined, put: async () => {} }, read: async () => answers.shift()!, version: "v" });
    const key = { kind: "strategyPage" as const, key: `/v1/markets?limit=10&strategy=${TOKEN}` };
    expect((await core.serve(key)).served).toBe("read");
    vi.setSystemTime(Date.now() + SHARED_ANSWERS.periodSeconds.strategyPage * 1000 + 1);
    expect((await core.serve(key)).served).toBe("stale");
    vi.setSystemTime(Date.now() + SHARED_ANSWERS.retrySeconds * 1000 + 1);
    await core.serve(key);
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    // The empty page is not kept, but Postgres answered: the next reader is served from it, not from the old copy marked stale.
    expect(await core.serve(key)).toMatchObject({ served: "read", body: '{"total":0}' });
  });

  it("reads Postgres for the request when an object cannot be reached, so a page never fails for want of one", async () => {
    const env = keptApi();
    env.SHARED_ANSWERS = { idFromName: (n: string) => n, get: () => ({ serve: async () => { throw new Error("Durable Object reset because its code was updated."); } }) } as unknown as typeof env.SHARED_ANSWERS;
    const answer = await get(env, "/v1/overview");
    expect(answer.status).toBe(200);
    expect(answer.shared).toBeNull();
    expect(readsBy()).toEqual({ "api:GET /v1/overview": 1 });
  });

  it("tells HTTP caches to keep an answer no longer than an isolate holds it, so a copy the indexer keeps reaches them too", async () => {
    const env = keptApi();
    const { ctx, settle } = executionContext();
    const response = await app.request(`/v1/markets/${MARKET}`, {}, env, ctx);
    await settle();
    expect(response.headers.get("cache-control")).toBe(`public, max-age=${SHARED_ANSWERS.isolateSeconds}`);
  });

  it("never lets its own read, begun before the indexer kept a newer copy, replace that copy", async () => {
    const stored: { copy?: SharedCopy } = {};
    let finish: (answer: { status: number; body: string }) => void = () => {};
    const core = new SharedAnswerCore({
      store: { get: async () => stored.copy, put: async (copy) => void (stored.copy = copy) },
      read: () => new Promise((resolve) => (finish = resolve)),
      version: "v",
    });
    const key = { kind: "market" as const, key: `/v1/markets/${MARKET}` };
    const reading = core.serve(key);
    await new Promise((r) => setTimeout(r, 0));
    vi.setSystemTime(Date.now() + 1_000);
    await core.keep('{"traded":true,"mints":[]}', Date.now());
    finish({ status: 200, body: '{"traded":false,"mints":[]}' });
    expect((await reading).body).toBe('{"traded":true,"mints":[]}');
    expect((await core.serve(key)).body).toBe('{"traded":true,"mints":[]}');
    expect(stored.copy?.body).toBe('{"traded":true,"mints":[]}');
  });

  it("serves the last good copy at once during an outage, trying Postgres again behind it, so no reader waits on a connection that hangs", async () => {
    const stored: { copy?: SharedCopy } = { copy: { body: '{"n":1}', readAt: Date.now(), version: "v" } };
    let reads = 0;
    let answer: (a: { status: number; body: string }) => void = () => {};
    const core = new SharedAnswerCore({
      store: { get: async () => stored.copy, put: async (copy) => void (stored.copy = copy) },
      read: () => {
        reads++;
        // The first read fails at once; the next hangs, as a connection to a database that does not answer does.
        return reads === 1 ? Promise.resolve({ status: 500, body: "{}" }) : new Promise((resolve) => (answer = resolve));
      },
      version: "v",
    });
    const key = { kind: "overview" as const, key: "/v1/overview" };
    vi.setSystemTime(Date.now() + SHARED_ANSWERS.periodSeconds.overview * 1000 + 1);
    expect((await core.serve(key)).served).toBe("stale");
    vi.setSystemTime(Date.now() + SHARED_ANSWERS.retrySeconds * 1000 + 1);
    const during = await Promise.race([core.serve(key), new Promise((r) => setTimeout(() => r("waited"), 50))]);
    expect(during).toMatchObject({ served: "stale", body: '{"n":1}' });
    expect(reads).toBe(2);
    // Postgres answering again ends the outage: the next reader is served the new copy.
    answer({ status: 200, body: '{"n":2}' });
    await new Promise((r) => setTimeout(r, 0));
    expect((await core.serve(key)).body).toBe('{"n":2}');
  });
});
