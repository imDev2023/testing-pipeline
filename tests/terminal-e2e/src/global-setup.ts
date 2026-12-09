// Before any test: the indexer has run on the local run, so the pages have devnet's markets,
// strategies and strategy versions to show. It fires the every-minute cron, as Cloudflare would, in
// a minute on which the router's reconciliation and the ProgramData watch are due and the jobs of
// five minutes and longer are not (`wrangler dev` fires it at the real time, so it waits for one), so
// every run asks the RPC the same questions and the recorded fixtures always hold the answers (the
// router's first reconciliation backfills its whole history, and the watch's first run records every
// strategy's versions); then it waits until both have run, for as long as the indexer keeps moving
// (src/setupWait.ts), and stores Canary's results for six
// markets, since the suite runs no Canary container (src/canary.ts), a verified build for our tax AMM,
// since it dispatches no workflow (src/verifiedBuild.ts), and explanations for two strategies, since it
// calls no model (src/explanation.ts), and one market's organic trading counts (src/organic.ts), since
// the recorded trades are weeks old; last it waits until the web app's server
// reads reach the API. First it notes how long the API's log
// is, so the global teardown counts only the uncaught errors logged since this run began (src/apiLog.ts).
import { apiLogPath, markApiLog } from "./apiLog";
import { seedCanaryResults } from "./canary";
import { seedExplanations } from "./explanation";
import { seedOrganicTrading } from "./organic";
import { seedVerifiedBuild } from "./verifiedBuild";
import { IndexerWait, SETUP_WAIT } from "./setupWait";
import { API, RPC_MODE, WEB } from "./target";
import { sql } from "drizzle-orm";
import { createDb } from "terminal-db";

type Status = { cursor: { slot: number } | null; reconciledAt: string | null; watchedAt: string | null; strategiesReconciledAt: string | null; lastError: string | null };

/**
 * What the indexer has written so far, by which the wait judges its progress (src/setupWait.ts): the
 * router's transactions, markets, mints read and strategy versions, which a backfill adds a page or a
 * program at a time, and the strategies' own calls and events and the newest cursor written, since the
 * jobs the cron runs beside the router's backfill share devnet's limits with it.
 */
async function written(db: ReturnType<typeof createDb>["db"]): Promise<string> {
  const [row] = await db.execute<{ transactions: string; markets: string; mints: string; versions: string; calls: string; events: string; cursor: string | null }>(sql`
    select (select count(*) from indexed_transactions)::text as transactions, (select count(*) from markets)::text as markets,
           (select count(*) from mints)::text as mints, (select count(*) from program_versions)::text as versions,
           (select count(*) from strategy_calls)::text as calls, (select count(*) from strategy_events)::text as events,
           (select max(updated_at) from indexer_cursors)::text as cursor`);
  return `${row!.transactions} transactions, ${row!.markets} markets, ${row!.mints} mints, ${row!.versions} versions, ${row!.calls} strategy calls, ${row!.events} strategy events, a cursor last written ${row!.cursor ?? "never"}`;
}

let lookProblem: string | null = null;

/** The indexer's status, or null when the local API or the database did not answer this once: the next look asks again, and the stall window ends a wait that never gets an answer. */
async function look(db: ReturnType<typeof createDb>["db"]): Promise<{ status: Status; seen: string } | null> {
  try {
    const status = (await (await fetch(`${API}/v1/indexer`, { signal: AbortSignal.timeout(10_000) })).json()) as Status;
    const seen = `${await written(db)}; router cursor at slot ${status.cursor?.slot ?? "none"}, watched ${status.watchedAt ?? "not yet"}, strategies reconciled ${status.strategiesReconciledAt ?? "not yet"}`;
    return { status, seen };
  } catch (e) {
    const problem = e instanceof Error ? e.message : String(e);
    // Said once for each new problem, not on every look a second.
    if (problem !== lookProblem) console.warn(`global setup: the indexer's status could not be read (${problem}); asking again`);
    lookProblem = problem;
    return null;
  }
}

/** Waits for a minute that is no multiple of five, with time left in it: the one-minute jobs are due then, and no others. */
async function oneMinuteJobsOnly(): Promise<void> {
  for (;;) {
    const now = Date.now();
    if (Math.floor(now / 60_000) % 5 !== 0 && now % 60_000 < 45_000) return;
    await new Promise((done) => setTimeout(done, 60_000 - (now % 60_000) + 250));
  }
}

/**
 * Waits until the web app's server reads reach the API over its service binding (#269): `wrangler dev`
 * connects a binding to another local Worker only once it is first used, and that first read fails at
 * once, so the first page a run opens told "Aviary's API did not answer" whenever the setup before it
 * was quick, as on a database the indexer has already filled (#289).
 */
async function webReadsTheApi(): Promise<void> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    const page = await fetch(`${WEB}/`, { signal: AbortSignal.timeout(10_000) }).then((r) => (r.ok ? r.text() : ""), () => "");
    if (page && !page.includes("Aviary&#x27;s API did not answer") && !page.includes("Aviary's API did not answer")) return;
    if (Date.now() > deadline) throw new Error("the web app's server reads did not reach the API in 60 s");
    await new Promise((done) => setTimeout(done, 1_000));
  }
}

export default async function globalSetup() {
  markApiLog(apiLogPath(process.env.DATABASE_URL!));
  await oneMinuteJobsOnly();
  const fired = await fetch(`${API}/__scheduled?cron=${encodeURIComponent("* * * * *")}`);
  if (!fired.ok) throw new Error(`the local API refused the cron: ${fired.status}`);
  // For as long as the indexer keeps moving, never a fixed deadline: a fresh database's backfill through
  // public devnet's limits can take many minutes (#365), and a stalled indexer still fails the run, naming
  // its last error. One job's failure alone does not: the cron runs every job again a minute later.
  const { db, close } = createDb(process.env.DATABASE_URL!);
  const started = Date.now();
  const wait = new IndexerWait(started, SETUP_WAIT.ceilingMs[RPC_MODE === "fixtures" ? "fixtures" : "devnet"]);
  let reported = started;
  let lastError: string | null = null;
  let seen = "nothing read yet";
  try {
    for (;;) {
      const read = await look(db);
      if (read) {
        if (read.status.reconciledAt && read.status.watchedAt) break;
        if (read.status.lastError && read.status.lastError !== lastError) console.warn(`global setup: the indexer reported ${read.status.lastError}; waiting while it moves`);
        lastError = read.status.lastError;
        seen = read.seen;
      }
      const now = Date.now();
      const failed = wait.see(now, seen, lastError);
      if (failed) throw new Error(failed);
      if (now - reported >= SETUP_WAIT.reportMs) {
        reported = now;
        console.log(`global setup: waiting for the indexer, ${Math.round((now - started) / 1000)} s in: ${seen}`);
      }
      await new Promise((done) => setTimeout(done, 1_000));
    }
  } finally {
    await close();
  }
  // Then Canary's results, which need the strategies' versions the watch records (src/canary.ts).
  // Then the tax AMM's verified build and the explanations, whose keys hold Canary's outcomes and the
  // verified build (src/verifiedBuild.ts, src/explanation.ts).
  await seedCanaryResults();
  await seedVerifiedBuild();
  await seedExplanations();
  await seedOrganicTrading();
  await webReadsTheApi();
}
