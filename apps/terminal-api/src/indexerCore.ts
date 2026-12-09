// Adapted from Top-pad b833a7b, apps/api/src/indexer.ts (`reconcile`, asking the chain first);
// owned here since. The indexer's work, kept apart from the `Indexer` Durable Object (./indexer) so
// it runs and is tested in Node: the router's reconciliation from its cursor, the backfill of its
// whole history on the first run, the registry snapshot, the reconciliation of every strategy
// program, which stores every call on it, and the ProgramData watch, which records each version of
// the router and of every strategy, with who can upgrade each (docs/spec/pipescope-architecture.md,
// Indexer); and the metadata fetcher, run for each strategy whose registration or metadata URI it
// indexes and every hour, with the hourly read of every mint (Metadata fetcher; ./metadata), and the
// images of the tokens those mints name (./tokenImages). The live socket comes with the live rooms (#118).
//
// Neon's free plan has 100 compute-hours and 5 GB of data transfer a month, so the database must sleep
// while devnet is quiet (Data): each run asks the chain first and opens Postgres only when there is
// something new. What that takes (the router's cursor, the strategies and markets already indexed,
// each program's cursor and deploy slot, whether the explainer's keys are due) is the indexer's
// memory: kept in the Durable Object's storage, since an idle object is evicted between the cron's
// minutes, and restored by each new instance, which so reads none of it from Postgres again (#279).
import { PIPELINE_PROGRAM_ADDRESS } from "@pipeline-sol/sdk";
import type { Db } from "terminal-db";
import {
  blockPositions,
  combineHandlers,
  deployHistory,
  historySource,
  IndexBatchError,
  indexTransactions,
  indexRegistry,
  readDeploySlots,
  readProgramFacts,
  refreshMints,
  recordVersion,
  signVersion,
  strategyCallsHandler,
  strategyEventsHandler,
  pipelineHandler,
  pruneCandles,
  readCursor,
  readRegistry,
  reconcileAccount,
  refreshMarkets,
  unreadMarkets,
  fillLaunches,
  reindexUnknown,
  repairCandles,
  servedTransaction,
  addResult,
  emptyResult,
  type Cursor,
  type HistorySource,
  type Reading,
  type IndexResult,
  type RawTransaction,
  type TransactionHandler,
} from "terminal-indexer";
import { indexedTransactions, indexerCursors, markets, metadataSnapshots, programFacts, programVersions, strategies, trades } from "terminal-db";
import { and, eq, inArray, like, max, notExists, sql } from "drizzle-orm";
import { countOrganicTrading } from "./organicTrading";
import { CANARY, CANDLES, EVENTS_BACKFILL_PER_RUN, EXPLAINER_KEY_RETRIES, FIRST_RUN_TRIES, LIVE_ROOM_TRADES_MAX, RPC_WAITS, VERIFIED_BUILDS, VERSION_TRANSACTION_LOOKS } from "./config";

/** The cursor of a strategy's events backfill, and the row that says it is done, in `indexer_cursors` (#88). */
const EVENTS_BACKFILL_PREFIX = "events:";
const EVENTS_DONE_PREFIX = "events-done:";

/** The strategy programs whose events are stored from their first transaction on. */
async function readEventsDone(db: Db): Promise<Set<string>> {
  const rows = await db.select({ account: indexerCursors.account }).from(indexerCursors).where(like(indexerCursors.account, `${EVENTS_DONE_PREFIX}%`));
  return new Set(rows.map((r) => r.account.slice(EVENTS_DONE_PREFIX.length)));
}
import type { LiveEvent } from "./contract";
import { fetchStrategiesMetadata } from "./metadata";
import { fetchTokenImages, type ImageStore } from "./tokenImages";
import type { FetchLike } from "./webFetch";
import { marketViews, tradeViews } from "./views";

export const ROUTER = PIPELINE_PROGRAM_ADDRESS;

/** A program's facts as one string, to tell whether they changed. */
const factsKey = (f: { upgradeAuthority: string | null; flags: readonly string[] }) => `${f.upgradeAuthority ?? ""}|${f.flags.join(",")}`;

/** How many values one `in (...)` list holds, well inside Postgres's 65,535 parameters a query. */
const IN_LIST_MAX = 1_000;

/** Reads the rows for `values` a list at a time, so a long backlog never passes Postgres's parameter limit. */
async function chunked<T>(values: string[], read: (part: string[]) => Promise<T[]>): Promise<T[]> {
  const rows: T[] = [];
  for (let i = 0; i < values.length; i += IN_LIST_MAX) rows.push(...(await read(values.slice(i, i + IN_LIST_MAX))));
  return rows;
}

/** A short-lived database client: opened for one run and closed after it, named for the job that reads it (#279). */
export type OpenDb = (consumer: string) => { db: Db; close: () => Promise<void> };

/**
 * What the indexer knows that lets a run skip Postgres, as kept in the Durable Object's storage
 * (#279, PIPESCOPE-241): plain JSON, slots as strings; `version` is the deployed code it belongs to,
 * and an instance of any other version starts from Postgres; `started` says that version's
 * once-a-deploy work is done.
 */
export type IndexerMemory = {
  version: string;
  started: boolean;
  cursor?: Cursor | null;
  registry: string | null;
  watched: string[] | null;
  strategyCursors: [string, Cursor | null][];
  eventsDone: string[] | null;
  deploySlots: [string, string][] | null;
  versionSlots: [string, string][];
  facts: [string, string][];
  unfetched: string[];
  unread: string[];
  unsigned: [string, { programData: string; deploySlot: string; looks: number }][];
  imagesDue: boolean;
  imagesRetry: boolean;
  explainerDue: boolean;
  explainerRetries: number;
  buildsDue: boolean;
  buildsRunning: boolean;
  buildsRetries: number;
  buildsLookedAt: number;
  firstRunTries: number;
  /** Whether this version has counted the organic trading facts once its backfill was in (#307); absent in memory kept before. */
  organicCounted?: boolean;
};

/** Where the memory is kept: the Durable Object's storage, or a test's stand-in. */
export type MemoryStore = { load: () => Promise<IndexerMemory | undefined>; save: (memory: IndexerMemory) => Promise<void> };

/** The registry's accounts as one digest, so a snapshot that finds the registry as it was last indexed opens nothing. */
async function registryDigest(registry: { strategies: { program: string }[]; markets: { address: string }[] }): Promise<string> {
  const text = [...registry.strategies.map((s) => `s:${s.program}`), ...registry.markets.map((m) => `m:${m.address}`)].sort().join("\n");
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("");
}

export type ReconcileOutcome = {
  /** True when the chain had nothing past the cursor, so Postgres was not touched. */
  quiet: boolean;
  indexed: IndexResult;
  cursor: Cursor | null;
};

/** What a run of a job that may find nothing did: `quiet` when there was nothing new, so nothing was written. */
export type StrategiesOutcome = { quiet: boolean; indexed: IndexResult };

/** What a ProgramData watch did: the programs whose version it recorded, and those of them it saw upgraded. */
export type WatchOutcome = { quiet: boolean; recorded: string[]; upgraded: string[] };

export class IndexerCore {
  private readonly source: HistorySource;
  private readonly handle: TransactionHandler;
  /** A transaction's place in its block, its blocks kept for the live path. */
  private readonly blockIndexOf: (slot: number, signature: string) => Promise<number>;
  /** The router's cursor, once read; undefined until the first run of this instance reads it. */
  private cursor: Cursor | null | undefined = undefined;
  /**
   * Whether this version's first run is done, which also reads every unread market and re-indexes what
   * older code could not decode: once a deploy, kept across evictions.
   */
  private started = false;
  /** How many runs of this version have tried its first-run work. */
  private firstRunTries = 0;
  /** Whether this version has counted the organic trading facts after its backfill (CANARY-65). */
  private organicCounted = false;
  /** The registry's digest as last indexed in full, so an unchanged registry wakes nothing. */
  private registry: string | null = null;
  private running: Promise<ReconcileOutcome> | null = null;
  /**
   * Markets whose accounts are still to be read because the read after their event failed: the
   * cursor has already moved past the event, so nothing else would name them again.
   */
  private unread = new Set<string>();
  /** The strategy programs watched, read from Postgres once and again whenever a strategy is indexed; null until then. */
  private watched: Set<string> | null = null;
  /** Each strategy program's reconciliation cursor, once this instance knows it (null: it has no history yet). */
  private strategyCursors = new Map<string, Cursor | null>();
  /** The strategy programs whose events are stored from their first transaction on (#88), read once from Postgres. */
  private eventsDone: Set<string> | null = null;
  /**
   * Each watched program's ProgramData slot as last seen, which the watch compares, and the slot of
   * its version in force, which an extension of the program moves the first away from. Both are
   * read from Postgres once per instance: the ProgramData slot last seen, kept on the version.
   */
  private deploySlots: Map<string, bigint> | null = null;
  private versionSlots = new Map<string, bigint>();
  /** Strategies whose metadata is still to be fetched: noted by indexing, or on a new instance's first run. */
  private unfetched = new Set<string>();
  /**
   * The work running now in each turn, which the next in the same turn waits for: metadata fetches,
   * and strategy reconciliations, so no two read one program's history at once (#236).
   */
  private turns: Record<"metadata" | "strategies", Promise<unknown>> = { metadata: Promise.resolve(), strategies: Promise.resolve() };
  /** Versions recorded before the RPC served their transaction, looked for again on each watch. */
  private unsigned = new Map<string, { programData: string; deploySlot: bigint; looks: number }>();
  private runningStrategies: Promise<StrategiesOutcome> | null = null;
  private runningWatch: Promise<WatchOutcome> | null = null;
  /** Each watched program's facts as last written (its upgrade authority and flags), read from Postgres with the slots. */
  private facts = new Map<string, string>();
  /**
   * Whether mints were read since token images were last looked for, so a token metadata URI may be
   * new; true on a new instance, which looks once for what an earlier one left unfetched.
   */
  private imagesDue = true;
  /** Whether the next look also tries again the URIs that could not be reached: after the hourly read of every mint. */
  private imagesRetry = false;
  /** The token-image fetch running now, which a second call waits for. */
  private imagesRun: Promise<{ fetched: number; kept: number }> | null = null;

  /**
   * `webFetch` is the fetch the metadata fetcher and the token-image fetcher use: the Worker's own,
   * or in the end-to-end tests one that reads recorded documents; it is never defaulted, so no test
   * fetches the web. `images` is where kept token images' bytes go (`TERMINAL_CACHE` in the Worker).
   */
  /**
   * `memory` is where the indexer's memory is kept across instances (the Durable Object's storage);
   * without it, each instance starts from nothing. `version` is the code's version (the Worker's), whose
   * first run does the once-a-deploy work.
   */
  constructor(private readonly deps: { rpcUrl: string; openDb: OpenDb; webFetch: FetchLike; images: ImageStore; source?: HistorySource; handler?: TransactionHandler; memory?: MemoryStore; version?: string }) {
    this.version = deps.version ?? "unversioned";
    this.source = deps.source ?? historySource(deps.rpcUrl, RPC_WAITS.block);
    this.handle = deps.handler ?? pipelineHandler({ candleSeconds: CANDLES.map((c) => c.seconds) });
    this.blockIndexOf = blockPositions(deps.rpcUrl, RPC_WAITS.block);
  }

  private readonly version: string;
  /** The memory as restored, once; and as last saved, so an unchanged memory is not written again. */
  private restored: Promise<void> | null = null;
  private saved = "";

  /** Restores the memory an earlier instance of this version kept, once per instance. */
  private restore(): Promise<void> {
    this.restored ??= (async () => {
      const kept = await this.deps.memory?.load();
      if (!kept) return;
      // The memory is the version's own: a deploy starts from Postgres, as an instance with none does,
      // so a database that changed under the object's storage is read again. It keeps the keys due.
      if (kept.version !== this.version) return;
      this.started = kept.started;
      if (kept.cursor !== undefined) this.cursor = kept.cursor;
      this.registry = kept.registry;
      this.watched = kept.watched && new Set(kept.watched);
      this.strategyCursors = new Map(kept.strategyCursors);
      this.eventsDone = kept.eventsDone && new Set(kept.eventsDone);
      this.deploySlots = kept.deploySlots && new Map(kept.deploySlots.map(([p, slot]) => [p, BigInt(slot)]));
      this.versionSlots = new Map(kept.versionSlots.map(([p, slot]) => [p, BigInt(slot)]));
      this.facts = new Map(kept.facts);
      for (const p of kept.unfetched) this.unfetched.add(p);
      for (const m of kept.unread) this.unread.add(m);
      this.unsigned = new Map(kept.unsigned.map(([p, u]) => [p, { ...u, deploySlot: BigInt(u.deploySlot) }]));
      this.imagesDue = kept.imagesDue;
      this.imagesRetry = kept.imagesRetry;
      this.explainerDue = kept.explainerDue;
      this.explainerRetries = kept.explainerRetries;
      this.buildsDue = kept.buildsDue ?? true;
      this.buildsRunning = kept.buildsRunning ?? false;
      this.buildsRetries = kept.buildsRetries ?? 0;
      this.buildsLookedAt = kept.buildsLookedAt ?? 0;
      this.firstRunTries = kept.firstRunTries;
      this.organicCounted = kept.organicCounted ?? false;
      this.saved = JSON.stringify(kept);
    })().catch((e: unknown) => {
      // A failed read of the storage is tried again by the next job, never kept as the instance's answer.
      this.restored = null;
      throw e;
    });
    return this.restored;
  }

  private memory(): IndexerMemory {
    return {
      version: this.version,
      started: this.started,
      ...(this.cursor === undefined ? {} : { cursor: this.cursor }),
      registry: this.registry,
      watched: this.watched && [...this.watched].sort(),
      strategyCursors: [...this.strategyCursors].sort(([a], [b]) => a.localeCompare(b)),
      eventsDone: this.eventsDone && [...this.eventsDone].sort(),
      deploySlots: this.deploySlots && [...this.deploySlots].sort(([a], [b]) => a.localeCompare(b)).map(([p, slot]) => [p, String(slot)]),
      versionSlots: [...this.versionSlots].sort(([a], [b]) => a.localeCompare(b)).map(([p, slot]) => [p, String(slot)]),
      facts: [...this.facts].sort(([a], [b]) => a.localeCompare(b)),
      unfetched: [...this.unfetched].sort(),
      unread: [...this.unread].sort(),
      unsigned: [...this.unsigned].sort(([a], [b]) => a.localeCompare(b)).map(([p, u]) => [p, { ...u, deploySlot: String(u.deploySlot) }]),
      imagesDue: this.imagesDue,
      imagesRetry: this.imagesRetry,
      explainerDue: this.explainerDue,
      explainerRetries: this.explainerRetries,
      buildsDue: this.buildsDue,
      buildsRunning: this.buildsRunning,
      buildsRetries: this.buildsRetries,
      buildsLookedAt: this.buildsLookedAt,
      firstRunTries: this.firstRunTries,
      organicCounted: this.organicCounted,
    };
  }

  /** Saves the memory when it changed since it was restored or last saved. */
  private async persist(): Promise<void> {
    if (!this.deps.memory) return;
    const memory = this.memory();
    const text = JSON.stringify(memory);
    if (text === this.saved) return;
    await this.deps.memory.save(memory);
    this.saved = text;
  }

  /** Runs a job on the memory: restored first, saved after, whether the job succeeded or not. */
  private async remembered<T>(work: () => Promise<T>): Promise<T> {
    await this.restore();
    try {
      return await work();
    } finally {
      // A failed write never hides the job's own outcome: the memory is written again by the next job.
      await this.persist().catch((e: unknown) => console.error("keeping the indexer's memory failed; the next job writes it", e));
    }
  }

  /** Where reconciliation of the router stands, once this instance knows. */
  position(): Cursor | null {
    return this.cursor ?? null;
  }

  /**
   * Reconciles the router, one run at a time. A call that arrives while a run goes on waits for it,
   * then runs again, since that run may have read the chain before what the call is for (the live
   * socket's open-time call is for what landed before its subscription, #214); a run started after
   * the call arrived covers it, and the call joins that one. What a run indexed is reported to the call
   * that started it alone, and a call that joined it is told it indexed nothing, so the same swaps are
   * never published twice.
   */
  async reconcile(): Promise<ReconcileOutcome> {
    const before = this.running;
    if (before) await before.catch(() => undefined);
    if (this.running) {
      const shared = await this.running;
      return { ...shared, indexed: emptyResult() };
    }
    this.running = this.remembered(() => this.reconcileOnce()).finally(() => (this.running = null));
    return this.running;
  }

  private async reconcileOnce(): Promise<ReconcileOutcome> {
    if (this.cursor && this.started && this.unread.size === 0 && !(await this.source.hasAfter(ROUTER, this.cursor))) {
      return { quiet: true, indexed: emptyResult(), cursor: this.cursor };
    }
    return this.withDb("reconcileRouter", async (db) => {
      try {
        const indexed = emptyResult();
        if (!this.started) {
          // Once per deployed version (#279): what older code could not decode is read again. A step
          // that fails is tried again on the next runs, FIRST_RUN_TRIES in all, so a transaction that
          // still cannot be read keeps its record without the work running every minute; it never
          // holds up the router's history. (Markets never read are read by every run that opens Postgres, #364.)
          let failed = false;
          // And every strategy whose metadata now was never fetched: none fetched yet (as after this
          // code's first deploy), or the newest fetched for an earlier URI, its fetch after an update failed.
          const unfetched = await db
            .select({ program: strategies.program })
            .from(strategies)
            .where(
              notExists(
                db
                  .select({ one: sql`1` })
                  .from(metadataSnapshots)
                  .where(
                    and(
                      eq(metadataSnapshots.program, strategies.program),
                      eq(metadataSnapshots.uri, strategies.metadataUri),
                      sql`${metadataSnapshots.id} = (select max(newest.id) from ${metadataSnapshots} newest where newest.program = ${strategies.program})`,
                    ),
                  ),
              ),
            );
          for (const { program } of unfetched) this.unfetched.add(program);
          // A deploy can bring a new prompt or model, which makes new explainer keys, and new workflow code for verified builds.
          if (this.firstRunTries === 0) this.leadsChanged();
          try {
            addResult(indexed, await reindexUnknown(db, this.handle));
          } catch (e) {
            failed = true;
            console.error("reading again what older code could not decode failed; the next run tries again", e);
          }
          // And the candles of every pair whose candles miss some of its swaps, as the trades a
          // database held before candles were kept (#214), are written again from its trades.
          try {
            const repaired = await repairCandles(db, CANDLES);
            if (repaired.length) console.log(`candles written again from the trades for ${repaired.length} market pairs`);
          } catch (e) {
            failed = true;
            console.error("writing candles again from the trades failed; the next run tries again", e);
          }
          // And the launch of every curve market whose state was kept before launches were (#274), from that state.
          try {
            const filled = await fillLaunches(db);
            if (filled) console.log(`launches written from their kept states for ${filled} markets`);
          } catch (e) {
            failed = true;
            console.error("writing launches from their kept states failed; the next run tries again", e);
          }
          // Done once every step succeeded, or once they were all tried FIRST_RUN_TRIES times.
          this.firstRunTries++;
          if (!failed || this.firstRunTries >= FIRST_RUN_TRIES) this.started = true;
        }
        // The first run backfills the router's whole history, page after page, before it returns.
        const { result, cursor } = await reconcileAccount(db, this.source, this.handle, ROUTER, { cursor: this.cursor ?? (await readCursor(db, ROUTER)) });
        addResult(indexed, result);
        this.cursor = cursor;
        await this.refresh(db, indexed.markets);
        await this.readUnread(db);
        this.toFetch(indexed.strategies);
        this.learn(indexed);
        // This version counts the organic trading facts once its backfill is in (CANARY-65), so a deploy never leaves
        // them uncounted until the hourly job; a run that fails before or during it leaves it to the next run that
        // opens Postgres, and a failed count never fails the reconciliation.
        if (!this.organicCounted) {
          try {
            await countOrganicTrading(db);
            this.organicCounted = true;
          } catch (e) {
            console.error("counting the organic trading facts after the backfill failed; the next run or the hourly job counts them", e);
          }
        }
        return { quiet: false, indexed, cursor };
      } catch (e) {
        // Where it stopped is in Postgres; the next run reads it from there.
        this.cursor = undefined;
        throw e;
      }
    });
  }

  /**
   * The registry snapshot: the router's `Strategy` and `Market` accounts, read from the chain; any
   * not indexed yet is indexed from its account, and a new market's accounts and mints are read.
   */
  snapshot(): Promise<{ strategies: string[]; markets: string[] }> {
    return this.remembered(async () => {
      const registry = await readRegistry(this.deps.rpcUrl);
      const digest = await registryDigest(registry);
      if (digest === this.registry) return { strategies: [], markets: [] };
      return this.withDb("registrySnapshot", async (db) => {
        const added = await indexRegistry(db, registry);
        await this.refresh(db, added.markets);
        this.toFetch(added.strategies);
        if (added.strategies.length) {
          this.watched = null;
          this.leadsChanged();
        }
        this.registry = digest;
        return added;
      });
    });
  }

  /**
   * The live path: transactions the socket reported, each fetched once the RPC serves it, with its
   * place in its block, and indexed; one already indexed is not asked for again. The batch is asked
   * for all at once, within one wait (`RPC_WAITS.transaction`), and each transaction is indexed and
   * handed to `indexed` as soon as it is served, so one the RPC is slow to serve never holds the
   * others back (#214). A transaction not served in time, or one the RPC refuses, is left to
   * reconciliation, which never passes it by. Returns everything the batch indexed. Batches may run
   * at once, as the live socket reports while an earlier one still waits: they share one database
   * client and index one transaction at a time, in the order they are served.
   */
  async indexSignatures(signatures: string[], indexed: (one: IndexResult) => Promise<void> = async () => {}): Promise<IndexResult> {
    const wanted = [...new Set(signatures)];
    if (!wanted.length) return emptyResult();
    return this.remembered(() => this.indexSignaturesOnce(wanted, indexed));
  }

  private indexSignaturesOnce(wanted: string[], indexed: (one: IndexResult) => Promise<void>): Promise<IndexResult> {
    return this.withLiveDb(async (db) => {
      const known = new Set(
        (await chunked(wanted, (part) => db.select({ signature: indexedTransactions.signature }).from(indexedTransactions).where(inArray(indexedTransactions.signature, part)))).map((r) => r.signature),
      );
      const all = emptyResult();
      // A custom action confirmed through Aviary reaches its market's history now, not at the next reconciliation of its strategy.
      const handle = this.withStrategies(await this.watchedStrategies(db));
      const until = Date.now() + RPC_WAITS.transaction.waitMs;
      // Indexed one at a time across every batch, in the order they are served: each is committed on
      // its own, so one that cannot be served or indexed never loses the others, which reconciliation
      // would not report again.
      const indexOne = async (raw: RawTransaction) => {
        const signature = raw.transaction.signatures[0]!;
        const one = emptyResult();
        try {
          addResult(one, await indexTransactions(db, handle, [raw]));
        } catch (e) {
          if (e instanceof IndexBatchError) addResult(one, e.result);
          console.error(`indexing ${signature} from the live socket failed; reconciliation will index it`, e);
        }
        try {
          await this.refresh(db, one.markets);
        } catch (e) {
          // They stay unread for the next run; what was indexed is still handed on.
          console.error("reading the markets the live socket touched failed; the next run reads them", e);
        }
        // Fetched by the next fetch (the Indexer's, after the next reconciliation), never holding up the live path.
        this.toFetch(one.strategies);
        this.learn(one);
        addResult(all, one);
        // Published outside the turn, so a slow publish never holds the next transaction's indexing.
        handing.push(indexed(one).catch((e: unknown) => console.error(`handing on ${signature} from the live socket failed`, e)));
      };
      const handing: Promise<void>[] = [];
      await Promise.all(
        wanted
          .filter((signature) => !known.has(signature))
          .map(async (signature) => {
            let raw: RawTransaction | null;
            const release = await this.fetchSlot();
            try {
              raw = await servedTransaction(this.deps.rpcUrl, signature, { until, everyMs: RPC_WAITS.transaction.everyMs, blockIndexOf: this.blockIndexOf });
            } catch (e) {
              console.error(`the RPC did not serve ${signature} from the live socket; reconciliation will index it`, e);
              return;
            } finally {
              release();
            }
            if (!raw) {
              console.warn(`transaction ${signature} was not served in time; reconciliation will index it`);
              return;
            }
            const served = raw;
            const mine = this.liveTurn.then(() => indexOne(served));
            this.liveTurn = mine.catch(() => {});
            await mine;
          }),
      );
      await Promise.all(handing);
      return all;
    });
  }

  /**
   * What an indexing run means to the live rooms that have a viewer (`rooms`, by name): each new swap
   * for its market's room, and each market it touched, new or changed, for the feed's room and its
   * own. The database is read only when such a room exists.
   */
  async events(indexed: IndexResult, rooms: readonly string[]): Promise<Map<string, LiveEvent[]>> {
    const watched = new Set(rooms);
    const feed = watched.has("feed");
    const touched = indexed.markets.filter((m) => feed || watched.has(`market:${m}`));
    const events = new Map<string, LiveEvent[]>();
    if (!touched.length) return events;
    const add = (room: string, event: LiveEvent) => events.set(room, [...(events.get(room) ?? []), event]);
    return this.withDb("liveEvents", async (db) => {
      const keys = new Set(indexed.trades.map((t) => `${t.signature}:${t.eventIndex}`));
      const signatures = [...new Set(indexed.trades.map((t) => t.signature))];
      const tradeRows = (await chunked(signatures, (part) => db.select().from(trades).where(inArray(trades.signature, part)))).filter(
        (t) => keys.has(`${t.signature}:${t.eventIndex}`) && watched.has(`market:${t.market}`),
      );
      tradeRows.sort((x, y) => Number(x.slot - y.slot) || (x.blockIndex ?? -1) - (y.blockIndex ?? -1) || x.eventIndex - y.eventIndex);
      // A room is sent its new swaps, or told to resync when there are more than it is sent at once.
      const byMarket = new Map<string, typeof tradeRows>();
      for (const t of tradeRows) byMarket.set(t.market, [...(byMarket.get(t.market) ?? []), t]);
      for (const [market, rows] of byMarket) {
        if (rows.length > LIVE_ROOM_TRADES_MAX) add(`market:${market}`, { type: "resync" });
        else for (const trade of await tradeViews(db, rows)) add(`market:${market}`, { type: "trade", trade });
      }
      const marketRows = await chunked(touched, (part) => db.select().from(markets).where(inArray(markets.address, part)));
      for (const market of await marketViews(db, marketRows)) {
        if (watched.has(`market:${market.address}`)) add(`market:${market.address}`, { type: "market", market });
        if (feed) add("feed", { type: "market", market });
      }
      return events;
    });
  }

  /** Notes strategies whose metadata is to be fetched: indexing never waits on a document from the web. */
  private toFetch(programs: string[]) {
    for (const program of programs) this.unfetched.add(program);
  }

  /**
   * Runs work one at a time in its turn: metadata fetches, so two never read the same newest row and
   * both write a change; strategy reconciliations, so two never read one program's history at once.
   */
  private inTurn<T>(turn: keyof IndexerCore["turns"], work: () => Promise<T>): Promise<T> {
    const run = this.turns[turn].then(work, work);
    this.turns[turn] = run.catch(() => undefined);
    return run;
  }

  /**
   * Fetches the metadata of every strategy noted since the last fetch (a registration, a
   * `MetadataUpdated`, a strategy the snapshot found, or one a new instance found unfetched), storing
   * what changed (./metadata). The Indexer runs it after publishing what a run indexed, so the live
   * rooms never wait on the web. Postgres is opened only when something is noted; a strategy whose
   * fetch fails stays noted for the next.
   */
  fetchPendingMetadata(): Promise<{ fetched: number; changed: string[] }> {
    return this.remembered(() =>
      this.inTurn("metadata", async () => {
        const due = [...this.unfetched];
        if (!due.length) return { fetched: 0, changed: [] };
        const outcome = await this.withDb("metadataFetch", (db) => fetchStrategiesMetadata(db, due, { fetch: this.deps.webFetch }));
        for (const program of due) this.unfetched.delete(program);
        if (outcome.changed.length) this.leadsChanged();
        return outcome;
      }),
    );
  }

  /** The hourly re-fetch of every strategy's metadata, since the document behind an unchanged URI can change with no event. */
  refetchMetadata(): Promise<{ fetched: number; changed: string[] }> {
    return this.remembered(() =>
      this.inTurn("metadata", () =>
        this.withDb("metadataRefetch", async (db) => {
          const all = (await db.select({ program: strategies.program }).from(strategies)).map((s) => s.program);
          const outcome = await fetchStrategiesMetadata(db, all, { fetch: this.deps.webFetch });
          for (const program of all) this.unfetched.delete(program);
          if (outcome.changed.length) this.leadsChanged();
          return outcome;
        }),
      ),
    );
  }

  /**
   * The hourly read of every mint, for the trust flags and names of what changed since it was first
   * read, and of every market the database holds as not read in full, with its unread mints, which a
   * quiet router never opens Postgres for (#364); returns how many mints it read.
   */
  refreshMints(): Promise<number> {
    return this.remembered(async () => {
      const read = await this.withDb("mintRefresh", async (db) => (await refreshMints(db, this.deps.rpcUrl)) + (await this.readUnread(db)));
      this.imagesDue = true;
      this.imagesRetry = true;
      return read;
    });
  }

  /**
   * Fetches the image of every token metadata URI not fetched yet (./tokenImages), once mints were
   * read since the last look, so a run that read none never opens the database for it; after the
   * hourly read of every mint, it also tries again what could not be reached. The Indexer
   * runs it after what a run indexed is published, so neither the pages nor the live rooms wait on the
   * web; if it fails, the next call looks again.
   */
  fetchPendingImages(): Promise<{ fetched: number; kept: number }> {
    this.imagesRun ??= this.remembered(async () => {
      if (!this.imagesDue) return { fetched: 0, kept: 0 };
      const retryUnreachable = this.imagesRetry;
      this.imagesDue = false;
      this.imagesRetry = false;
      try {
        return await this.withDb("tokenImages", (db) => fetchTokenImages(db, this.deps.images, { fetch: this.deps.webFetch, retryUnreachable }));
      } catch (e) {
        this.imagesDue = true;
        this.imagesRetry ||= retryUnreachable;
        throw e;
      }
    }).finally(() => (this.imagesRun = null));
    return this.imagesRun;
  }

  /** Counts every market's organic trading facts (./organicTrading, CANARY-65), as of `now` in seconds. */
  countOrganic(now?: number): Promise<{ markets: number }> {
    return this.withDb("organicTrading", (db) => countOrganicTrading(db, now));
  }

  /** Drops candles past their length's retention (`CANDLES`, PIPESCOPE-30); returns how many went. */
  prune(now?: number): Promise<number> {
    return this.withDb("pruneCandles", (db) => pruneCandles(db, CANDLES, now));
  }

  /**
   * Reads the accounts of the markets named and of every market still unread; if the read fails,
   * they all stay unread for the next run.
   */
  private async refresh(db: Db, named: string[]) {
    for (const market of named) this.unread.add(market);
    const due = [...this.unread];
    const { mintsRead } = await refreshMarkets(db, this.deps.rpcUrl, due);
    for (const market of due) this.unread.delete(market);
    if (mintsRead) this.imagesDue = true;
  }

  /**
   * Reads every market the database holds as not read in full (`unreadMarkets`), with its unread mints:
   * what names them in memory is lost when an instance stops mid-read (#364), and the database still
   * holds them. A read that fails is logged and never fails the job, since the next run that opens
   * Postgres finds them again. Returns how many mints it read.
   */
  private async readUnread(db: Db): Promise<number> {
    try {
      const { mintsRead } = await refreshMarkets(db, this.deps.rpcUrl, await unreadMarkets(db));
      if (mintsRead) this.imagesDue = true;
      return mintsRead;
    } catch (e) {
      console.error("reading the markets the database holds as not read in full failed; the next run that opens Postgres reads them", e);
      return 0;
    }
  }

  /** A strategy indexed is watched from now on, and its explainer key is due. */
  private learn(indexed: IndexResult) {
    if (indexed.counts.strategies) {
      this.watched = null;
      this.leadsChanged();
    }
  }

  /**
   * The handler with the strategy programs' own handlers after the router's: every call on a watched
   * strategy program and every event it logs (#88), so a custom action shows in a market's history.
   */
  private withStrategies(watched: ReadonlySet<string>): TransactionHandler {
    const isWatched = (program: string) => watched.has(program);
    return combineHandlers(this.handle, strategyCallsHandler(isWatched), strategyEventsHandler(isWatched));
  }

  /** The strategy programs watched, read from Postgres when this instance does not know them. */
  private async watchedStrategies(db?: Db): Promise<Set<string>> {
    if (this.watched) return this.watched;
    const read = async (d: Db) => new Set((await d.select({ program: strategies.program }).from(strategies)).map((s) => s.program));
    this.watched = db ? await read(db) : await this.withDb("watchedStrategies", read);
    return this.watched;
  }

  /**
   * Reconciles every watched strategy program from its own cursor, so custom actions, bypass swaps
   * and every other call on it are stored (and any router event in them indexed); the first run of
   * each backfills its whole history. It asks the chain first, one small request a program, and
   * opens Postgres only when one has something new. One program that fails never stops the others.
   */
  reconcileStrategies(): Promise<StrategiesOutcome> {
    this.runningStrategies ??= this.remembered(() => this.inTurn("strategies", () => this.reconcileStrategiesOnce())).finally(() => (this.runningStrategies = null));
    return this.runningStrategies;
  }

  /**
   * Reads one watched strategy program's calls up to `minContextSlot` at least, as
   * `reconcileStrategies` does for each, so a Canary run counts every call up to its snapshot's slot
   * (#236, CANARY-50). True once its history is read from its first transaction to the newest; false
   * for a program not watched; it throws when the RPC has not reached the slot, or after
   * CANARY.callsReadMs, which frees the turn for the scheduled reconciliation. Each ask gets a read
   * of its own after the one running, so no read that asked the chain before a run's snapshot
   * answers for it.
   */
  readStrategyCalls(program: string, minContextSlot: number): Promise<boolean> {
    return this.remembered(() => this.inTurn("strategies", () => this.readStrategyCallsOnce(program, { minContextSlot, signal: AbortSignal.timeout(CANARY.callsReadMs) })));
  }

  private async readStrategyCallsOnce(program: string, reading: Reading): Promise<boolean> {
    const watched = new Set(await this.watchedStrategies());
    if (!watched.has(program)) return false;
    const cursor = this.strategyCursors.get(program);
    if (cursor !== undefined && !(await this.hasNew(program, cursor, reading))) return true;
    const eventsDone = this.eventsDone ?? (this.eventsDone = await this.withDb("eventsDone", readEventsDone));
    return this.withDb("strategyCalls", async (db) => {
      const indexed = emptyResult();
      const complete = await this.reconcileStrategy(db, program, this.withStrategies(watched), eventsDone, indexed, reading);
      await this.refresh(db, indexed.markets);
      this.learn(indexed);
      return complete;
    });
  }

  /**
   * Reads one strategy program's history on from its cursor into `indexed`; whether it reached the
   * newest transaction. On a failure, where it stopped is in Postgres, and the next run reads it from there.
   */
  private async reconcileStrategy(db: Db, program: string, handle: TransactionHandler, eventsDone: Set<string>, indexed: IndexResult, reading?: Reading): Promise<boolean> {
    try {
      const known = this.strategyCursors.get(program);
      const from = known ?? (await readCursor(db, program));
      const { result, cursor, complete } = await reconcileAccount(db, this.source, handle, program, { cursor: from, reading });
      this.strategyCursors.set(program, cursor);
      addResult(indexed, result);
      // A program read from its first transaction stored its events with everything else.
      if (from === null && complete && !eventsDone.has(program)) await this.markEventsDone(db, program);
      return complete;
    } catch (error) {
      this.strategyCursors.delete(program);
      throw error;
    }
  }

  private async reconcileStrategiesOnce(): Promise<StrategiesOutcome> {
    const watched = new Set(await this.watchedStrategies());
    const due: string[] = [];
    for (const program of [...watched].sort()) {
      const cursor = this.strategyCursors.get(program);
      if (cursor === undefined || (await this.hasNew(program, cursor))) due.push(program);
    }
    const eventsDone = this.eventsDone ?? (this.eventsDone = await this.withDb("eventsDone", readEventsDone));
    const backfill = [...watched].sort().filter((program) => !eventsDone.has(program));
    const indexed = emptyResult();
    if (!due.length && !backfill.length) return { quiet: true, indexed };
    const handle = this.withStrategies(watched);
    return this.withDb("reconcileStrategies", async (db) => {
      const failed: { program: string; error: unknown }[] = [];
      for (const program of due) {
        try {
          await this.reconcileStrategy(db, program, handle, eventsDone, indexed);
        } catch (error) {
          failed.push({ program, error });
        }
      }
      // A program indexed before strategy events were stored (#88) has its history read again for
      // them alone, under a cursor of its own, a page budget a run, until it reaches the newest.
      const isWatched = (p: string) => watched.has(p);
      for (const program of backfill.filter((p) => !eventsDone.has(p))) {
        try {
          const key = `${EVENTS_BACKFILL_PREFIX}${program}`;
          const { result, complete } = await reconcileAccount(db, this.source, strategyEventsHandler(isWatched), program, { cursorKey: key, limit: EVENTS_BACKFILL_PER_RUN });
          addResult(indexed, result);
          if (complete) await this.markEventsDone(db, program);
        } catch (error) {
          failed.push({ program, error });
        }
      }
      await this.refresh(db, indexed.markets);
      this.learn(indexed);
      if (failed.length) throw new AggregateError(failed.map((f) => f.error), `reconciling ${failed.map((f) => f.program).join(", ")} failed`);
      return { quiet: false, indexed };
    });
  }

  /** Records that a program's events are stored from its first transaction on, so its history is not read again for them. */
  private async markEventsDone(db: Db, program: string) {
    await db.insert(indexerCursors).values({ account: `${EVENTS_DONE_PREFIX}${program}` }).onConflictDoNothing();
    this.eventsDone?.add(program);
  }

  /** Whether the program has a transaction after its cursor; with none yet, whether it has any. */
  private async hasNew(program: string, cursor: Cursor | null, reading?: Reading): Promise<boolean> {
    return cursor ? this.source.hasAfter(program, cursor, reading) : (await this.source.after(program, null, 1, reading)).transactions.length > 0;
  }

  /**
   * The ProgramData watch: the router's and every watched strategy's last-deploy slot, in one
   * `getMultipleAccounts` per 100 programs. A program seen for the first time has its version in
   * force recorded and its earlier ones backfilled; a changed slot is an upgrade, recorded with its
   * event in the outbox (flagged, for the router), and an upgraded strategy's markets are read again.
   * Postgres is opened only when a slot changed or an upgrade's transaction turns up late.
   */
  watchPrograms(): Promise<WatchOutcome> {
    this.runningWatch ??= this.remembered(() => this.watchOnce()).finally(() => (this.runningWatch = null));
    return this.runningWatch;
  }

  private async watchOnce(): Promise<WatchOutcome> {
    if (!this.watched || !this.deploySlots) {
      await this.withDb("programDataWatch", async (db) => {
        await this.watchedStrategies(db);
        const newest = await db
          .select({
            program: programVersions.program,
            version: max(programVersions.deploySlot),
            seen: sql<string>`max(coalesce(${programVersions.programDataSlot}, ${programVersions.deploySlot}))::text`,
          })
          .from(programVersions)
          .groupBy(programVersions.program);
        this.deploySlots = new Map(newest.map((r) => [r.program, BigInt(r.seen)]));
        this.versionSlots = new Map(newest.map((r) => [r.program, r.version!]));
        this.facts = new Map((await db.select().from(programFacts)).map((f) => [f.program, factsKey(f)]));
      });
    }
    const known = this.deploySlots!;
    const strategyPrograms = this.watched!;
    const slots = await readDeploySlots(this.deps.rpcUrl, [ROUTER, ...strategyPrograms]);
    const changed = [...slots].flatMap(([program, s]) => (s && known.get(program) !== s.deploySlot ? [{ program, programData: s.programData, seenSlot: s.deploySlot }] : []));
    // Who can upgrade each program, from the same header: written when it changes, which an upgrade
    // authority given up or handed on does without moving the slot.
    const facts = await readProgramFacts(this.deps.rpcUrl, slots);
    const newFacts = [...facts].filter(([program, f]) => this.facts.get(program) !== factsKey(f));

    // Upgrades whose transaction was not served yet: asked of the chain first, written only once found.
    const signed: { program: string; programData: string; deploySlot: bigint }[] = [];
    for (const [program, u] of this.unsigned) {
      if ((await deployHistory(this.source, u.programData)).some((d) => d.deploySlot === u.deploySlot)) signed.push({ program, ...u });
      else if (++u.looks >= VERSION_TRANSACTION_LOOKS) this.unsigned.delete(program);
    }

    const outcome: WatchOutcome = { quiet: true, recorded: [], upgraded: [] };
    if (!changed.length && !signed.length && !newFacts.length) return outcome;
    return this.withDb("programDataWatch", async (db) => {
      const failed: { program: string; error: unknown }[] = [];
      const readSlot = [...slots.values()].reduce<bigint | null>((m, s) => (s && (m === null || s.deploySlot > m) ? s.deploySlot : m), null);
      for (const [program, f] of newFacts) {
        await db
          .insert(programFacts)
          .values({ program, upgradeAuthority: f.upgradeAuthority, flags: f.flags, readSlot, updatedAt: new Date() })
          .onConflictDoUpdate({ target: programFacts.program, set: { upgradeAuthority: f.upgradeAuthority, flags: f.flags, readSlot, updatedAt: new Date() } });
        this.facts.set(program, factsKey(f));
      }
      for (const { program, programData, seenSlot } of changed) {
        const role = program === ROUTER ? "router" : "strategy";
        const previousSlot = this.versionSlots.get(program) ?? null;
        try {
          const recorded = await recordVersion(db, { rpcUrl: this.deps.rpcUrl, source: this.source }, { program, role, programData, previousSlot });
          // Not settled (the slot's transaction not served, the code unchanged): asked again on the next watch.
          if (recorded && !recorded.settled) continue;
          known.set(program, seenSlot);
          // An extension moved the slot and kept the code: no version to record.
          if (!recorded || recorded.deploySlot === previousSlot) continue;
          this.versionSlots.set(program, recorded.deploySlot);
          outcome.recorded.push(program);
          // Its metadata is fetched again, which keeps the IDL it links for this version (./strategyIdl; CANARY-74).
          if (role === "strategy") this.toFetch([program]);
          if (!recorded.signed) this.unsigned.set(program, { programData, deploySlot: recorded.deploySlot, looks: 0 });
          else this.unsigned.delete(program);
          if (previousSlot === null) continue;
          outcome.upgraded.push(program);
          if (role === "strategy") {
            const own = await db.select({ address: markets.address }).from(markets).where(eq(markets.strategyProgram, program));
            await this.refresh(db, own.map((m) => m.address));
          }
        } catch (error) {
          failed.push({ program, error });
        }
      }
      for (const s of signed) {
        if (await signVersion(db, this.source, s)) this.unsigned.delete(s.program);
      }
      outcome.quiet = outcome.recorded.length === 0;
      // A new version makes a new explainer key, and is verified from its leads.
      if (outcome.recorded.length) this.leadsChanged();
      if (failed.length) throw new AggregateError(failed.map((f) => f.error), `recording versions of ${failed.map((f) => f.program).join(", ")} failed`);
      return outcome;
    });
  }

  /**
   * Makes the explainer's keys with `make` (EXPLAINER-23), only when Postgres may hold something
   * that changes one (#279): a deploy's first run (it can bring a new prompt or model), a strategy
   * indexed, a new version recorded, a metadata change stored, or Canary's results recorded, each of
   * which marks them due once its write is done, so a write still in flight while they are made makes
   * the next run due. Otherwise it answers null without opening Postgres, so a quiet devnet lets Neon
   * suspend (#192) and a busy one moves no transfer for them. A failed try, and one whose outcome
   * `again` says must be tried again (a strategy whose product could not be read), are tried again on
   * the next run.
   */
  explainerKeys<T>(make: (db: Db) => Promise<T>, again: (made: T) => boolean = () => false): Promise<T | null> {
    return this.remembered(async () => {
      if (!this.explainerDue) return null;
      this.explainerDue = false;
      // A try that must be made again is, for EXPLAINER_KEY_RETRIES runs; then the keys wait for a write that changes one.
      const retry = () => {
        if (this.explainerRetries >= EXPLAINER_KEY_RETRIES) return;
        this.explainerRetries++;
        this.explainerDue = true;
      };
      try {
        const made = await this.withDb("explainerKeys", make);
        if (again(made)) retry();
        else this.explainerRetries = 0;
        return made;
      } catch (e) {
        // A failed try (Postgres or the RPC unreachable) is tried again on the next run, however long that takes.
        this.explainerDue = true;
        throw e;
      }
    });
  }

  /** Canary recorded results, which can change an explainer key: the next `explainerKeys` makes them. */
  canaryRecorded(): Promise<void> {
    return this.remembered(async () => {
      this.keysDue();
    });
  }

  /** Whether the explainer's keys are to be made on the next run; true until a first run makes them. */
  private explainerDue = true;
  /** How many runs in a row made them again because a try must be made again. */
  private explainerRetries = 0;

  /** Something that changes an explainer key was written: they are made on the next run, with their retries anew. */
  private keysDue() {
    this.explainerDue = true;
    this.explainerRetries = 0;
  }

  /**
   * Something that can change a strategy's leads for a verified build was written (a strategy, a version,
   * a metadata change, a deploy): the leads are looked for on the next `verifiedBuilds` run, and the
   * explainer's keys made, as for any change of a key.
   */
  private leadsChanged() {
    this.keysDue();
    this.buildsDue = true;
    this.buildsRetries = 0;
  }

  /** Whether the next `verifiedBuilds` run looks for leads; true until a first run has. */
  private buildsDue = true;
  /** Whether a verified build was running at the last run, so the next one follows it. */
  private buildsRunning = false;
  /** How many runs in a row looked for leads again because the last look asked to. */
  private buildsRetries = 0;
  /** When the leads were last looked for, in ms; every `VERIFIED_BUILDS.lookEveryMinutes` they are looked for again, for the attempts a failed build may make. */
  private buildsLookedAt = 0;

  /**
   * The `verifiedBuilds` job (./verifiedBuilds): opens Postgres only when the leads may have changed or a
   * build is running, so a quiet devnet never wakes the database for it. A finished build can change an
   * explainer key (a match brings S items) and frees a slot for a waiting lead, so both follow; a look
   * that asks to be made again (records unread, leads waiting for a slot) is, for
   * `VERIFIED_BUILDS.leadRetries` runs; and every `VERIFIED_BUILDS.lookEveryMinutes` the leads are looked
   * for anyway, for a failed build's next attempt.
   */
  verifiedBuilds<T extends { running: number; finished: readonly unknown[]; again: boolean }>(work: (db: Db, leads: boolean) => Promise<T>, now = Date.now()): Promise<T | null> {
    return this.remembered(async () => {
      if (now - this.buildsLookedAt >= VERIFIED_BUILDS.lookEveryMinutes * 60_000) this.buildsDue = true;
      if (!this.buildsDue && !this.buildsRunning) return null;
      const leads = this.buildsDue;
      this.buildsDue = false;
      if (leads) this.buildsLookedAt = now;
      try {
        const done = await this.withDb("verifiedBuilds", (db) => work(db, leads));
        this.buildsRunning = done.running > 0;
        if (done.finished.length) {
          this.keysDue();
          this.buildsDue = true;
          this.buildsRetries = 0;
        } else if (done.again && this.buildsRetries < VERIFIED_BUILDS.leadRetries) {
          this.buildsRetries++;
          this.buildsDue = true;
        } else if (!done.again) this.buildsRetries = 0;
        return done;
      } catch (e) {
        // A failed run (Postgres, GitHub or the RPC unreachable) is made again on the next one.
        this.buildsDue ||= leads;
        if (leads) this.buildsLookedAt = 0;
        throw e;
      }
    });
  }

  /** How many times this instance has opened Postgres: a job that moved it woke the database, so what follows may read it too (Canary's triggers, ./indexer). */
  databaseUses(): number {
    return this.uses;
  }

  private uses = 0;

  /** Reported transactions being asked for now, and those waiting for a turn, at most `RPC_WAITS.transaction.atOnce` at a time. */
  private fetching = 0;
  private fetchQueue: (() => void)[] = [];

  /** Waits for a turn to ask the RPC for a reported transaction; the function returned gives it up. */
  private async fetchSlot(): Promise<() => void> {
    if (this.fetching >= RPC_WAITS.transaction.atOnce) await new Promise<void>((turn) => this.fetchQueue.push(turn));
    else this.fetching++;
    return () => {
      const next = this.fetchQueue.shift();
      if (next) next();
      else this.fetching--;
    };
  }

  /** The live path's turn: one served transaction indexed at a time, across batches. */
  private liveTurn: Promise<void> = Promise.resolve();
  /** The live path's database client, shared by the batches running now and closed when the last ends. */
  private liveClient: { db: Db; close: () => Promise<void>; users: number } | null = null;

  /** Each batch counts as a use of the database, the first opening the client and the others joining it, so a job's caller reads Canary's outbox after each. */
  private async withLiveDb<T>(work: (db: Db) => Promise<T>): Promise<T> {
    this.uses++;
    if (!this.liveClient) this.liveClient = { ...this.deps.openDb("liveSocket"), users: 0 };
    const client = this.liveClient;
    client.users++;
    try {
      return await work(client.db);
    } finally {
      if (--client.users === 0) {
        this.liveClient = null;
        await client.close();
      }
    }
  }

  private async withDb<T>(consumer: string, work: (db: Db) => Promise<T>): Promise<T> {
    this.uses++;
    const { db, close } = this.deps.openDb(consumer);
    try {
      return await work(db);
    } finally {
      await close();
    }
  }
}
