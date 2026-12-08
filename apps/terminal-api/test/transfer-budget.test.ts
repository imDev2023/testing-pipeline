// The transfer budget (#279, TRANSFER_BUDGET in ../src/config): a day of the hosted deployment's jobs
// with no viewer, and a day of the page views the budget names, must together move no more of
// Postgres's bytes than `dayShare` of Neon's free plan's month. Neon's free 5 GB went in 40 hours
// once (an evicted indexer reading everything again every minute, and every page of markets reading
// every Canary record), and this is the check that fails when a change would do that again.
//
// The database is devnet's, as the end-to-end fixtures recorded it (tests/terminal-e2e/fixtures):
// the indexer backfills the router's whole history from the recorded answers, records every
// strategy's versions and fetches their metadata, and a sweep of real Canary records is stored on
// every market, as the hosted database holds them. Then a day runs, minute by minute, every job the
// cron's dispatcher makes due, each minute on a new indexer instance restored from the last one's
// storage, as an evicted Durable Object is, on a chain with nothing new; and each page is viewed,
// reading what its view reads. Every byte Postgres sends is counted by terminal-db's counting proxy.
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { createDb, type Db } from "terminal-db";
import { createTestDatabase } from "terminal-db/testing";
import { transferProxy, type TransferTotals } from "terminal-db/transfer";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seedSweep } from "../scripts/seedSweep";
import { drainCanaryOutbox, sweepCanary, type CanaryStarts } from "../src/canaryTriggers";
import { JOB_INTERVAL_MINUTES, PAGE_LIMITS, SHARED_ANSWERS, TRANSFER_BUDGET, type JobName } from "../src/config";
import { dueJobs } from "../src/dispatcher";
import { makeExplainerKeys } from "../src/explainer";
import type { GitHubActions } from "../src/githubActions";
import { runVerifiedBuilds } from "../src/verifiedBuilds";
import { app, jobs } from "../src/index";
import { IndexerCore, type IndexerMemory } from "../src/indexerCore";
import { sharedAnswerOf, type SharedKind } from "../src/sharedAnswers";
import { bindings, executionContext, memoryImages, rateLimiter } from "./fakes";

const DAY_MINUTES = 24 * 60;
const MiB = 1024 * 1024;
const mib = (n: number) => `${(n / MiB).toFixed(2)} MiB`;

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let proxy: Awaited<ReturnType<typeof transferProxy>>;
let recorded: { url: string; metadata: string; close: () => Promise<void> };
let quiet: { url: string; close: () => Promise<void> };
/** The indexer's storage, as the Durable Object keeps it across instances. */
let kept: IndexerMemory | undefined;
const memory = { load: async () => (kept === undefined ? undefined : structuredClone(kept)), save: async (m: IndexerMemory) => void (kept = structuredClone(m)) };

/** A free local port, for the recorded RPC, whose port is read from the environment when its module loads. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

/**
 * Devnet with nothing new: every account and transaction as the recording answers it, and every
 * account's history past what was indexed empty, as on a day when no one trades.
 */
async function quietChain(upstream: string): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createHttpServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", async () => {
      const { id, method } = JSON.parse(body) as { id: number; method: string };
      const empty = method === "getTransactionsForAddress" ? { data: [], paginationToken: null } : method === "getSignaturesForAddress" ? [] : undefined;
      if (empty !== undefined) return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, result: empty }));
      const answer = await fetch(upstream, { method: "POST", headers: { "content-type": "application/json" }, body });
      res.writeHead(200, { "content-type": "application/json" }).end(await answer.text());
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  return { url: `http://127.0.0.1:${port}`, close: () => new Promise((resolve) => server.close(() => resolve())) };
}

/** A new instance, as the Durable Object makes after an eviction, every client it opens named for `job`. */
function indexer(rpcUrl: string, version: string, job: string, through = proxy.url): IndexerCore {
  return new IndexerCore({
    rpcUrl,
    openDb: (consumer) => createDb(through, { consumer: `${job}:${consumer}` }),
    // Every document is answered from the recording; nothing reaches the web.
    webFetch: (url, init) => fetch(`${recorded.metadata}?url=${encodeURIComponent(url)}`, init),
    images: memoryImages(),
    memory,
    version,
  });
}

beforeAll(async () => {
  database = await createTestDatabase();
  proxy = await transferProxy(database.url);
  process.env.E2E_RPC_PORT = String(await freePort());
  const { serveRpc, RPC_PORT, METADATA_PATH } = await import("../../../tests/terminal-e2e/src/rpc.ts");
  const server = await serveRpc();
  recorded = { url: `http://127.0.0.1:${RPC_PORT}`, metadata: `http://127.0.0.1:${RPC_PORT}${METADATA_PATH}`, close: () => new Promise((resolve) => server.close(() => resolve())) };
  quiet = await quietChain(recorded.url);

  // The hosted database, as the first runs after a deploy leave it: devnet's history, versions and metadata, and a sweep.
  const backfill = indexer(recorded.url, "backfill", "backfill", database.url);
  await backfill.reconcile();
  await backfill.watchPrograms();
  await backfill.fetchPendingMetadata();
  const { db, close } = createDb(database.url);
  try {
    expect(await seedSweep(db)).toBeGreaterThan(100);
  } finally {
    await close();
  }
}, 600_000);

afterAll(async () => {
  await quiet?.close();
  await recorded?.close();
  await proxy?.close();
  await database?.drop();
});

/** Every statement's bytes, by the consumer that sent it (the job and what in it read). */
const byConsumer = (totals: TransferTotals) => {
  const out: Record<string, number> = {};
  for (const s of totals.statements) if (s.calls > 0) out[s.consumer] = (out[s.consumer] ?? 0) + s.bytes;
  return Object.fromEntries(Object.entries(out).sort((a, b) => b[1] - a[1]));
};

/** The heaviest statements, for the log when the budget is passed. */
const heaviest = (totals: TransferTotals, n = 12) =>
  totals.statements
    .filter((s) => s.calls > 0)
    .slice(0, n)
    .map((s) => `  ${s.bytes} bytes in ${s.calls} calls, ${s.consumer}: ${s.statement.slice(0, 160)}`);

/** Neon counts what a statement's answer moves; a client's start goes to Hyperdrive, which holds Neon's connections open. */
const statementBytes = (totals: TransferTotals) => totals.statements.filter((s) => s.calls > 0).reduce((n, s) => n + s.bytes, 0);

const noCanary: CanaryStarts = async () => {};

/**
 * Each job as the `Indexer` Durable Object and the cron run it (../src/indexer.ts, ../src/index.ts's
 * `jobs`), on one instance: Canary's outbox is drained after any job that opened Postgres, and the
 * metadata and images noted are fetched after the router's reconciliation and the registry snapshot.
 * A day of jobs is on a quiet chain (`quiet`), so it costs what the jobs cost when nothing happens;
 * the explainer reads our products' facts from the recording, as it reads them from devnet.
 */
function dayJobs(core: IndexerCore, job: string): Record<string, () => Promise<unknown>> {
  const withDb = async <T>(consumer: string, work: (db: Db) => Promise<T>) => {
    const { db, close } = createDb(proxy.url, { consumer: `${job}:${consumer}` });
    try {
      return await work(db);
    } finally {
      await close();
    }
  };
  const afterJob = async (work: () => Promise<unknown>) => {
    const before = core.databaseUses();
    await work();
    if (core.databaseUses() !== before) await withDb("canaryDrain", (db) => drainCanaryOutbox(db, noCanary, Date.now()));
  };
  const fetchMetadata = async () => {
    await core.fetchPendingMetadata();
    await core.fetchPendingImages();
  };
  return {
    reconcileRouter: () => afterJob(() => core.reconcile()).then(fetchMetadata),
    reconcileStrategies: () => afterJob(() => core.reconcileStrategies()),
    registrySnapshot: () => afterJob(() => core.snapshot()).then(fetchMetadata),
    programDataWatch: () => afterJob(() => core.watchPrograms()),
    metadataRefetch: () => core.refetchMetadata(),
    mintRefresh: () => core.refreshMints().then(() => core.fetchPendingImages()),
    organicTrading: () => core.countOrganic(),
    pruneCandles: () => core.prune(),
    canarySweep: async () => {
      await withDb("canaryDrain", (db) => drainCanaryOutbox(db, noCanary, Date.now()));
      await withDb("canarySweep", (db) => sweepCanary(db, noCanary));
    },
    explainerKeys: () =>
      core.explainerKeys(
        (db) => makeExplainerKeys(db, { rpcUrl: recorded.url }),
        (made) => made.unread.length > 0,
      ),
    // A GitHub whose runs never appear: each lead is dispatched once and followed every minute until it
    // counts as failed, the most a quiet day's verified builds read.
    verifiedBuilds: () => core.verifiedBuilds((db, leads) => runVerifiedBuilds(db, { github: silentGitHub, readRecords: async () => [] }, { leads })),
  };
}

/** GitHub as verified builds see it when no dispatched run ever appears. */
const silentGitHub: GitHubActions = {
  dispatch: async () => ({ runId: null }),
  findRun: async () => null,
  run: async () => ({ status: "queued", conclusion: null }),
  artifact: async () => null,
};

/** A day of jobs, measured once for both checks: a deploy at its start, then every minute's due jobs on a new instance. */
let measuredDay: Promise<{ totals: TransferTotals; bytes: number }> | undefined;
const dayOfJobs = () =>
  (measuredDay ??= (async () => {
    proxy.reset();
    const start = Date.UTC(2026, 11, 1, 0, 0, 0);
    for (let minute = 0; minute < DAY_MINUTES; minute++) {
      const core = indexer(quiet.url, "deploy", "jobs");
      const day = dayJobs(core, "jobs");
      for (const name of dueJobs(start + minute * 60_000) as JobName[]) {
        // A job that fails on the quiet chain (a read it cannot answer) moves what it moved before failing, as on the hosted run.
        await day[name]?.().catch(() => undefined);
      }
    }
    const totals = proxy.totals();
    return { totals, bytes: statementBytes(totals) };
  })());

describe("the transfer budget", () => {
  it("covers every job the cron runs", () => {
    const built = Object.keys(jobs(bindings({ databaseUrl: database.url, rpcUrl: quiet.url }))).sort();
    expect(Object.keys(dayJobs(indexer(quiet.url, "v", "check"), "check")).sort()).toEqual(built);
    for (const name of built) expect(JOB_INTERVAL_MINUTES).toHaveProperty(name);
  });

  it("holds a day of the hosted deployment's jobs, with no viewer, and a day of page views inside its share of Neon's free plan", async () => {
    const { totals: jobsTotals, bytes: jobsBytes } = await dayOfJobs();

    // ---- A day of page views: each page's reads, measured cold (after a sweep) and warm. ----
    const env = bindings({ databaseUrl: proxy.url, rpcUrl: quiet.url, READS: rateLimiter(Number.MAX_SAFE_INTEGER), DATABASE_READS: rateLimiter(Number.MAX_SAFE_INTEGER) });
    const get = async (path: string) => {
      const { ctx, settle } = executionContext();
      const response = await app.request(path, { headers: { "cf-connecting-ip": "203.0.113.9" } }, env, ctx);
      await settle();
      expect(response.status, path).toBe(200);
      return response.json() as Promise<Record<string, unknown>>;
    };
    const feed = (await get("/v1/markets?limit=50")) as { markets: { address: string; strategy: string; base_mint: string; quote_mint: string }[] };
    const sample = feed.markets.slice(0, 5);
    const strategyOf = (s: string) => get(`/v1/strategies/${s}/versions`) as Promise<{ versions: { deploy_slot: number }[] }>;
    const views: Record<keyof typeof TRANSFER_BUDGET.viewsPerDay, () => Promise<void>> = {
      // The feed's load and its resync when its live room opens, the strategies tab and the home page's numbers.
      feed: async () => {
        await get("/v1/overview");
        await get("/v1/markets?limit=50");
        await get("/v1/markets?limit=50");
        await get("/v1/strategies");
      },
      market: async () => {
        for (const m of sample) {
          const pair = `base=${m.base_mint}&quote=${m.quote_mint}`;
          await get(`/v1/markets/${m.address}`);
          await get(`/v1/markets/${m.address}/facts`);
          await get(`/v1/markets/${m.address}/trades`);
          await get(`/v1/markets/${m.address}/canary`);
          await get(`/v1/markets/${m.address}/candles?interval=1h&limit=24&${pair}`);
          await get(`/v1/markets/${m.address}/candles?interval=15m&${pair}`);
          await get(`/v1/strategies/${m.strategy}`);
          await get(`/v1/strategies/${m.strategy}/explanation`);
          await get(`/v1/strategies/${m.strategy}/forms`);
        }
      },
      strategy: async () => {
        for (const s of [...new Set(sample.map((m) => m.strategy))]) {
          const { versions } = await strategyOf(s);
          await get(`/v1/strategies/${s}`);
          await get(`/v1/markets?strategy=${s}&limit=20`);
          await get(`/v1/strategies/${s}/explanation`);
          await get(`/v1/strategies/${s}/instructions`);
          if (versions[0]) await get(`/v1/strategies/${s}/versions/${versions[0].deploy_slot}/canary`);
        }
      },
    };
    // Each page measured warm, with Canary's summaries kept as a run keeps them; and cold, as the views after
    // CANARY_SUMMARY_VERSION is raised work them all out again once, which is logged but is no day's cost.
    const perView: Record<string, { cold: number; warm: number }> = {};
    const warmTotals: string[] = [];
    for (const [page, view] of Object.entries(views)) {
      const each = page === "feed" ? 1 : page === "market" ? sample.length : new Set(sample.map((m) => m.strategy)).size;
      const { db, close } = createDb(database.url);
      await db.execute(`delete from canary_summaries`);
      await close();
      proxy.reset();
      await view();
      const cold = statementBytes(proxy.totals()) / each;
      proxy.reset();
      await view();
      perView[page] = { cold, warm: statementBytes(proxy.totals()) / each };
      warmTotals.push(`a warm ${page} view's heaviest:`, ...heaviest(proxy.totals(), 6));
    }
    const viewsBytes = Object.entries(TRANSFER_BUDGET.viewsPerDay).reduce((n, [page, count]) => n + perView[page]!.warm * count, 0);

    const budget = TRANSFER_BUDGET.monthlyBytes * TRANSFER_BUDGET.dayShare;
    console.log(
      [
        `a day of jobs: ${mib(jobsBytes)}`,
        ...Object.entries(byConsumer(jobsTotals)).map(([job, n]) => `  ${job}: ${n} bytes`),
        ...heaviest(jobsTotals),
        ...Object.entries(perView).map(([page, v]) => `a ${page} view: ${(v.warm / 1024).toFixed(1)} KiB, ${(v.cold / 1024).toFixed(1)} KiB once the summaries' version is raised; ${TRANSFER_BUDGET.viewsPerDay[page as keyof typeof TRANSFER_BUDGET.viewsPerDay]} a day`),
        `a day of views: ${mib(viewsBytes)}`,
        ...warmTotals,
        `together ${mib(jobsBytes + viewsBytes)} of a budget of ${mib(budget)} a day`,
      ].join("\n"),
    );
    expect(jobsBytes + viewsBytes, `a day of jobs and page views would move ${mib(jobsBytes + viewsBytes)} of Postgres's bytes, past TRANSFER_BUDGET's ${mib(budget)}`).toBeLessThanOrEqual(budget);
  }, 900_000);

  it("holds the month's worst case of the shared answers, every answer read again every period, with the jobs and the deploys", async () => {
    const { bytes: jobsBytes } = await dayOfJobs();
    // Each answer read straight from Postgres, as its object reads it once a period: bindings with no SHARED_ANSWERS read every request.
    const env = bindings({ databaseUrl: proxy.url, rpcUrl: quiet.url, READS: rateLimiter(Number.MAX_SAFE_INTEGER), DATABASE_READS: rateLimiter(Number.MAX_SAFE_INTEGER) });
    const read = async (path: string) => {
      const { ctx, settle } = executionContext();
      const response = await app.request(path, { headers: { "cf-connecting-ip": "203.0.113.9" } }, env, ctx);
      const body = await response.text();
      await settle();
      expect(response.status, path).toBe(200);
      return JSON.parse(body) as Record<string, unknown>;
    };
    const markets: { address: string; strategy: string }[] = [];
    for (let next: string | null = null, first = true; first || next; first = false) {
      const page = (await read(`/v1/markets?limit=200${next ? `&before=${next}` : ""}`)) as { markets: typeof markets; next: string | null };
      markets.push(...page.markets);
      next = page.next;
    }
    const strategies = ((await read("/v1/strategies")) as { strategies: { program: string }[] }).strategies.map((s) => s.program);
    const withMarkets = [...new Set(markets.map((m) => m.strategy))];
    const { pageSizes } = SHARED_ANSWERS;
    const keys: Record<SharedKind, string[]> = {
      overview: ["/v1/overview"],
      strategies: ["/v1/strategies"],
      feedPage: [`/v1/markets?limit=${pageSizes.feed}`],
      fullFeedPage: [`/v1/markets?limit=${PAGE_LIMITS.markets.max}`],
      strategyPage: withMarkets.map((s) => `/v1/markets?limit=${pageSizes.strategy}&strategy=${s}`),
      fullStrategyPage: withMarkets.map((s) => `/v1/markets?limit=${PAGE_LIMITS.markets.max}&strategy=${s}`),
      market: markets.map((m) => `/v1/markets/${m.address}`),
      strategy: strategies.map((s) => `/v1/strategies/${s}`),
    };
    for (const [kind, paths] of Object.entries(keys)) for (const path of paths) expect(sharedAnswerOf(new URL(path, "http://api"))?.kind, path).toBe(kind);
    // Warm, as the hosted pages keep Canary's summaries, then each answer's read measured.
    for (const paths of Object.values(keys)) for (const path of paths) await read(path);
    const month = TRANSFER_BUDGET.monthDays * 86_400;
    const lines: string[] = [];
    let sharedBytes = 0;
    for (const [kind, paths] of Object.entries(keys) as [SharedKind, string[]][]) {
      proxy.reset();
      for (const path of paths) await read(path);
      const round = statementBytes(proxy.totals());
      const refreshes = month / SHARED_ANSWERS.periodSeconds[kind];
      sharedBytes += round * refreshes;
      lines.push(`${kind}: ${paths.length} answers, ${round} bytes a round, every ${SHARED_ANSWERS.periodSeconds[kind]} s: ${mib(round * refreshes)}`);
    }
    const jobsMonth = jobsBytes * TRANSFER_BUDGET.monthDays;
    const deploys = TRANSFER_BUDGET.deploysPerMonth * TRANSFER_BUDGET.deployCheckBytes;
    const worst = sharedBytes + jobsMonth + deploys;
    const allowed = TRANSFER_BUDGET.monthlyBytes * TRANSFER_BUDGET.worstCaseShare;
    console.log([...lines, `the shared answers: ${mib(sharedBytes)}`, `the jobs: ${mib(jobsMonth)}`, `the deploys: ${mib(deploys)}`, `together ${mib(worst)} of ${mib(allowed)}`].join("\n"));
    expect(worst, `the month's worst case would move ${mib(worst)}, past ${TRANSFER_BUDGET.worstCaseShare} of Neon's free plan (${mib(allowed)})`).toBeLessThanOrEqual(allowed);
  }, 900_000);
});
