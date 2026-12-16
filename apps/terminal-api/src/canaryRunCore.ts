// What a `CanaryRun` Durable Object does (docs/spec/pipescope-architecture.md, "Canary runner";
// docs/spec/pipescope-canary.md, When Canary runs; CANARY-22 to CANARY-25; #124), apart from the
// runtime so the tests run it in Node. One object runs one strategy version: it keeps the runs its
// triggers asked for in its own storage (the only thing it keeps there, ADR 0004), and its alarm
// does one market at a time:
//
// 1. the market's snapshot through the RPC (./canarySnapshot), with the version's instruction list
//    and callers from Postgres;
// 2. posted to the one container, and posted again with what the binary names as missing, until it
//    answers with records (the binary answers with records by CANARY-25's last round);
// 3. the records stored in Postgres (terminal-db's `storeCanaryMarket`), which writes the outbox
//    events the Telegram bot reads;
// 4. the market's attestation written on-chain when the deployment holds an attester
//    (./canaryAttestation; docs/spec/pipescope-canary-attestations.md), and the confirmed write
//    recorded; a write that fails is logged and leaves the run's results and the earlier
//    attestation as they were, and the market's next run writes it again.
//
// A failure (the RPC, or the container restarting) leaves the market where it was, and the alarm
// tries it again after a wait, so a run goes on after a container restart from the market it was on.
// When the chain runs other code than the version's, the run hands its markets to the strategy's
// newer version, whose runs are the ones that count for them.
import { canaryRunMarkets, canaryRuns, failCanaryMarket, finishCanaryRun, programVersions, startCanaryRun, storeCanaryAttestation, storeCanaryMarket, strategyInstructions, type CanaryRecord, type CanaryTrigger, type CanaryVersion, type Db } from "terminal-db";
import { and, desc, eq, notInArray } from "drizzle-orm";
import { marketAttestation, type Attester } from "./canaryAttestation";
import { addMissing, firstSnapshot, rpcAccountReader, snapshotBody, type MissingAnswer, type Snapshot, type SnapshotInstructions } from "./canarySnapshot";
import { keepCanarySummary } from "./canarySummaries";
import { PIPELINE_DISCRIMINATORS } from "terminal-indexer";
import { CANARY } from "./config";
import { readStrategyInstructions } from "./strategies";
import { keepStrategyIdl } from "./strategyIdl";
import type { FetchLike } from "./webFetch";

/** Whether a strategy version has an instruction beyond Pipeline's own, whose calls `custom_instructions` counts. */
async function hasCustomInstructions(db: Db, program: string, deploySlot: bigint): Promise<boolean> {
  const [row] = await db
    .select({ name: strategyInstructions.name })
    .from(strategyInstructions)
    .where(and(eq(strategyInstructions.program, program), eq(strategyInstructions.deploySlot, deploySlot), notInArray(strategyInstructions.discriminator, [...PIPELINE_DISCRIMINATORS])))
    .limit(1);
  return row !== undefined;
}

/** A strategy version, as a run is addressed: its program and the deploy slot, in decimal. */
export type CanaryRunVersion = { program: string; deploySlot: string };

/** What a trigger asks a version's run for: these markets, at once or after each delay from `since` (now by default). */
export type CanaryRunRequest = { trigger: CanaryTrigger; markets: string[]; delaysMs?: readonly number[]; since?: number };

/**
 * The binary's answer to `POST /run` (crates/canary/src/http.rs); `refused` for its 400, which names
 * what it refused; `failed` when the container could not answer, which a later try may change.
 */
export type CanaryContainerAnswer = { status: "results"; harness: string; records: CanaryRecord[]; notes: string[] } | ({ status: "missing" } & MissingAnswer) | { status: "refused"; error: string } | { status: "failed"; error: string };

/** A refusal that trying again cannot change: the binary refused the snapshot (400), or never stopped asking for accounts. */
export class CanaryRefused extends Error {}

/** The Durable Object's storage and alarm, as the core uses them. */
export type CanaryRunStorage = {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  setAlarm(at: number): Promise<void>;
  deleteAlarm(): Promise<void>;
};

export type CanaryRunDeps = {
  storage: CanaryRunStorage;
  now: () => number;
  rpcUrl: string;
  openDb: () => { db: Db; close: () => Promise<void> };
  /**
   * The one container: posts a snapshot body and returns the binary's answer; throws when it cannot
   * answer. Null when the run has no container, as a local run started with
   * `--enable-containers=false` (#255): the runtime cannot even construct it there.
   */
  container: { run: (body: string) => Promise<CanaryContainerAnswer> } | null;
  /** Hands a request to another version's run. */
  forward: (version: CanaryRunVersion, request: CanaryRunRequest) => Promise<void>;
  /**
   * The indexer reads the strategy program's calls up to `minContextSlot` at least (its history
   * from the first transaction, on its first read); true once it has read them all, false when it
   * does not watch the program; it throws when it could not (#236).
   */
  strategyCalls: (program: string, minContextSlot: number) => Promise<boolean>;
  /** Writes a market's attestation on-chain; null when the deployment holds no attester (CANARY-56). */
  attester: Attester | null;
  /** The web, for the version's IDL when none is kept yet (./strategyIdl; CANARY-68): the Worker's fetch, or the end-to-end tests' recorded one. */
  webFetch: FetchLike;
  log: (line: string) => void;
};

/** One run the object holds: due at `dueAt`, its markets done up to `next`. */
type PendingRun = {
  /** Which run this is, so the alarm's work lands on it however the list changed meanwhile. */
  id: string;
  trigger: CanaryTrigger;
  delayMs: number;
  /** When its trigger happened; it is due `delayMs` after. */
  since: number;
  dueAt: number;
  markets: string[];
  next: number;
  /** Its row in `canary_runs`, once it started. */
  runId: string | null;
  /** Failed tries on the market it is on, and waits for the watch to record a newer version. */
  attempts: number;
  waits: number;
};

type State = { version: CanaryRunVersion | null; runs: PendingRun[] };

/** What one market's work left of its run. */
type Outcome = "going" | "finished" | { handedOver: string[] };

const STATE = "state";

/** What `status` says: the version and the runs still to do, earliest first. */
export type CanaryRunStatus = { version: CanaryRunVersion | null; runs: { trigger: CanaryTrigger; delayMs: number; dueAt: number; markets: number; done: number; started: boolean }[] };

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class CanaryRunCore {
  constructor(private readonly deps: CanaryRunDeps) {}

  private async load(): Promise<State> {
    return (await this.deps.storage.get<State>(STATE)) ?? { version: null, runs: [] };
  }

  private async save(state: State): Promise<void> {
    await this.deps.storage.put(STATE, state);
  }

  /** Sets the alarm for the earliest run, or clears it when none is left. */
  private async arm(state: State): Promise<void> {
    if (!state.runs.length) return this.deps.storage.deleteAlarm();
    const now = this.deps.now();
    await this.deps.storage.setAlarm(Math.max(now, Math.min(...state.runs.map((r) => r.dueAt))));
  }

  /**
   * Takes a trigger's request: one run per delay after `since`. The same request taken twice is one,
   * and a market that a run due or started already holds, and has yet to do, is left out of another
   * run due now, so two triggers at once, or two delays already past, run it once.
   */
  async schedule(version: CanaryRunVersion, request: CanaryRunRequest): Promise<void> {
    // With no container, nothing it holds could ever run: it holds nothing, and says so once.
    if (!this.deps.container) {
      const count = new Set(request.markets).size;
      return this.deps.log(`canary: Canary's container is off in this run, so version ${version.deploySlot} of ${version.program} does not run ${count} market${count === 1 ? "" : "s"} (${request.trigger})`);
    }
    const state = await this.load();
    state.version ??= version;
    if (state.version.program !== version.program || state.version.deploySlot !== version.deploySlot) {
      throw new Error(`this run is version ${state.version.deploySlot} of ${state.version.program}, not ${version.deploySlot}`);
    }
    const now = this.deps.now();
    const since = request.since ?? now;
    const left = (r: PendingRun) => r.markets.slice(r.next);
    const holding = new Set(state.runs.filter((r) => r.dueAt <= now || r.runId !== null).flatMap(left));
    for (const delayMs of request.delaysMs ?? [0]) {
      const dueAt = since + delayMs;
      const same = state.runs.filter((r) => r.trigger === request.trigger && r.since === since && r.delayMs === delayMs).flatMap(left);
      const markets = [...new Set(request.markets)].filter((m) => !same.includes(m) && (dueAt > now || !holding.has(m)));
      if (!markets.length) continue;
      state.runs.push({ id: crypto.randomUUID(), trigger: request.trigger, delayMs, since, dueAt, markets, next: 0, runId: null, attempts: 0, waits: 0 });
      // Of a request's runs already due, as a market found long after it was created has, the first is enough.
      if (dueAt <= now) markets.forEach((m) => holding.add(m));
    }
    state.runs.sort((a, b) => a.dueAt - b.dueAt);
    await this.save(state);
    await this.arm(state);
  }

  async status(): Promise<CanaryRunStatus> {
    const state = await this.load();
    return {
      version: state.version,
      runs: state.runs.map((r) => ({ trigger: r.trigger, delayMs: r.delayMs, dueAt: r.dueAt, markets: r.markets.length, done: r.next, started: r.runId !== null })),
    };
  }

  /**
   * The alarm: one market of the earliest run that is due, then the alarm again for what is left.
   * A request can arrive while the market runs (the object takes calls while it waits on the RPC,
   * the container and Postgres), so the work is done on a copy of the run, and what it did is
   * applied to the runs as they are when it ends. Whatever fails, the runs are saved and the alarm
   * set again: a failure outside the market's own tries (Postgres unreachable, say) is one more try.
   */
  async alarm(): Promise<void> {
    const before = await this.load();
    const { container } = this.deps;
    // Runs held from a run with the container on (storage outlives the process) cannot run here.
    if (!container) {
      const count = before.runs.length;
      if (count) this.deps.log(`canary: Canary's container is off in this run, so version ${before.version?.deploySlot} of ${before.version?.program} lets go of the ${count} run${count === 1 ? "" : "s"} it held`);
      before.runs = [];
      await this.save(before);
      return this.arm(before);
    }
    const due = before.runs.find((r) => r.dueAt <= this.deps.now());
    if (!before.version || !due) return this.arm(before);
    const version = before.version;
    const run = structuredClone(due);
    let outcome: Outcome;
    try {
      const { db, close } = this.deps.openDb();
      try {
        outcome = await this.work(db, container, version, run, before.runs);
      } finally {
        await close().catch(() => {});
      }
    } catch (e) {
      outcome = this.later(run, version, e);
    }
    const state = await this.load();
    if (outcome === "finished") state.runs = state.runs.filter((r) => r.id !== run.id);
    else if (outcome === "going") state.runs = state.runs.map((r) => (r.id === run.id ? run : r));
    else state.runs = state.runs.filter((r) => !outcome.handedOver.includes(r.id));
    state.runs.sort((a, b) => a.dueAt - b.dueAt);
    await this.save(state);
    await this.arm(state);
  }

  /** One more failed try of the run's market: it is due again after a wait doubling with each try. */
  private later(run: PendingRun, version: CanaryRunVersion, e: unknown): Outcome {
    run.attempts++;
    run.dueAt = this.deps.now() + Math.min(CANARY.retry.firstDelayMs * 2 ** (Math.min(run.attempts, 30) - 1), CANARY.retry.maxDelayMs);
    this.deps.log(`canary: ${run.markets[run.next]} on version ${version.deploySlot} of ${version.program} failed (try ${run.attempts} of ${CANARY.retry.attempts}), again at ${new Date(run.dueAt).toISOString()}: ${errorText(e)}`);
    return "going";
  }

  /** Writes a run's row id to storage at once, so a try that fails after it never writes a second row. */
  private async remember(run: PendingRun): Promise<void> {
    const state = await this.load();
    const stored = state.runs.find((r) => r.id === run.id);
    if (!stored) return;
    stored.runId = run.runId;
    await this.save(state);
  }

  /** One market of `run`, which it changes; says whether the run goes on, finished, or handed runs to a newer version. */
  private async work(db: Db, container: NonNullable<CanaryRunDeps["container"]>, version: CanaryRunVersion, run: PendingRun, runs: PendingRun[]): Promise<Outcome> {
    const started = this.deps.now();
    const deploySlot = BigInt(version.deploySlot);
    const ours = { program: version.program, deploySlot };
    // A run remembered from an earlier alarm whose row is gone from Postgres (the database replaced under
    // this object) could store nothing, nor record the failure: it writes a new row and goes on.
    if (run.runId !== null && !(await db.select({ id: canaryRuns.id }).from(canaryRuns).where(eq(canaryRuns.id, BigInt(run.runId))))[0]) run.runId = null;
    if (run.runId === null) {
      run.runId = String(await startCanaryRun(db, { version: ours, trigger: run.trigger, delayMs: run.delayMs, markets: run.markets }));
      await this.remember(run);
    }
    const runId = BigInt(run.runId);
    const market = run.markets[run.next]!;
    const reader = rpcAccountReader(this.deps.rpcUrl);
    let containerMs = 0;
    const done = async (): Promise<Outcome> => {
      run.next++;
      run.attempts = 0;
      run.waits = 0;
      if (run.next < run.markets.length) return "going";
      await finishCanaryRun(db, runId);
      return "finished";
    };
    const fail = async (error: string): Promise<Outcome> => {
      this.deps.log(`canary: ${market} could not be run on version ${version.deploySlot} of ${version.program}: ${error}`);
      await failCanaryMarket(db, { runId, market, error, rpcRequests: reader.requests() });
      return await done();
    };
    try {
      const first = await firstSnapshot(reader, market);
      if (first.strategy !== version.program) return await fail(`the market's strategy is ${first.strategy}, not ${version.program}`);
      const [own] = await db
        .select({ executableSha256: programVersions.executableSha256 })
        .from(programVersions)
        .where(and(eq(programVersions.program, version.program), eq(programVersions.deploySlot, deploySlot)));
      if (!own?.executableSha256 || first.strategyExecutableSha256 !== own.executableSha256) {
        const [newest] = await db.select({ deploySlot: programVersions.deploySlot }).from(programVersions).where(eq(programVersions.program, version.program)).orderBy(desc(programVersions.deploySlot)).limit(1);
        if (newest && newest.deploySlot > deploySlot) return await this.handOver(db, runs.map((r) => (r.id === run.id ? run : r)), { program: version.program, deploySlot: String(newest.deploySlot) });
        if (!own?.executableSha256) return await fail("Aviary does not know this version's code, so it cannot tell whether the chain still runs it");
        run.waits++;
        if (run.waits < CANARY.versionWaits.attempts) {
          run.dueAt = this.deps.now() + CANARY.versionWaits.delayMs;
          return "going";
        }
        return await fail("the chain runs strategy code that is no version Aviary has recorded");
      }

      let snapshot: Snapshot = { ...first.snapshot };
      const slot = first.snapshot.cluster.slot;
      // Only a version with instructions beyond Pipeline's has calls the note counts.
      const counted = !(await hasCustomInstructions(db, version.program, deploySlot)) || (await this.callsRead(version.program, slot));
      const instructions = await this.instructionsOf(db, version.program, deploySlot, counted ? BigInt(slot) : null);
      if (instructions) snapshot.instructions = instructions;
      const idl = await this.idlOf(db, ours);
      if (idl !== null) snapshot.idl = idl;
      for (;;) {
        const posted = Date.now();
        const answer = await container.run(snapshotBody(snapshot));
        containerMs += Date.now() - posted;
        if (answer.status === "results") {
          const { records } = answer;
          await storeCanaryMarket(db, { runId, version: ours, market, records, notes: answer.notes, rounds: snapshot.round, rpcRequests: reader.requests(), containerMs });
          // The market's summary from the records in hand, so no page reads them back to work it out (#279).
          await keepCanarySummary(db, { runId, version: ours, market, records });
          await this.attest(db, { ...ours, executableSha256: own.executableSha256 }, market, records);
          return await done();
        }
        if (answer.status === "refused") throw new CanaryRefused(`the binary refused the snapshot: ${answer.error}`);
        if (answer.status === "failed") throw new Error(answer.error);
        if (snapshot.round >= CANARY.roundsGuard) throw new CanaryRefused(`the binary still lacked accounts after ${snapshot.round} rounds`);
        // Another round must still fit in this alarm with room for its worst case; else a later alarm starts the market again.
        if (this.deps.now() - started > CANARY.marketBudgetMs) throw new Error(`the market's rounds took more than ${CANARY.marketBudgetMs / 60_000} minutes, more than one alarm allows`);
        snapshot = await addMissing(reader, snapshot, answer);
      }
    } catch (e) {
      if (e instanceof CanaryRefused || run.attempts + 1 >= CANARY.retry.attempts) {
        run.attempts++;
        return await fail(errorText(e));
      }
      return this.later(run, version, e);
    }
  }

  /**
   * Writes the market's attestation from the records just stored, and records the confirmed write
   * (CANARY-54). Nothing it does fails the run: the results are stored already, and the market's
   * next run writes the attestation again. The write bounds its own time (terminal-attestations'
   * sendInstructions: each RPC call, and the wait until the blockhash expires), so a stalled RPC
   * holds the alarm about two minutes at most.
   */
  private async attest(db: Db, version: CanaryVersion & { executableSha256: string }, market: string, records: CanaryRecord[]): Promise<void> {
    const { attester } = this.deps;
    if (!attester) return;
    try {
      // Inside the try: records it cannot attest (a slot that is no whole number, say) fail only the attestation.
      const attestation = marketAttestation(version, market, records);
      if (!attestation) return;
      const written = await attester(attestation);
      await storeCanaryAttestation(db, { market, version, ...written, runSlot: attestation.slot, runAt: new Date(Number(attestation.runAt) * 1000) });
    } catch (e) {
      this.deps.log(`canary: attesting ${market} on version ${version.deploySlot} of ${version.program} failed: ${errorText(e)}`);
    }
  }

  /**
   * Whether the indexer read the strategy program's calls up to the snapshot's slot within
   * CANARY.callsReadMs (CANARY-50). A read that fails, is still going or finds the program not
   * watched counts as not read, and the market's next run tries again.
   */
  private async callsRead(program: string, slot: number): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"late">((resolve) => (timer = setTimeout(() => resolve("late"), CANARY.callsReadMs)));
    try {
      const read = await Promise.race([this.deps.strategyCalls(program, slot), late]);
      if (read === "late") this.deps.log(`canary: the indexer was still reading ${program}'s calls after ${CANARY.callsReadMs / 1000} s, so they are not counted`);
      if (read === false) this.deps.log(`canary: the indexer does not watch ${program}, so its calls are not counted`);
      return read === true;
    } catch (e) {
      this.deps.log(`canary: the indexer could not read ${program}'s calls, so they are not counted: ${errorText(e)}`);
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * The version's instructions, as the snapshot carries them (CANARY-46): with their calls and
   * callers up to `throughSlot`, the snapshot's, or only their names when the calls were not read
   * that far (null); none when its bytes were never read.
   */
  private async instructionsOf(db: Db, program: string, deploySlot: bigint, throughSlot: bigint | null): Promise<SnapshotInstructions | null> {
    const list = await readStrategyInstructions(db, program, { deploySlot, throughSlot: throughSlot ?? undefined });
    if (list.anchor === null) return null;
    if (throughSlot === null) return { anchor: list.anchor, counted: false, instructions: list.instructions.map((i) => ({ name: i.name })) };
    return { anchor: list.anchor, counted: true, instructions: list.instructions.map((i) => ({ name: i.name, calls: i.calls, signers: i.signers.map((s) => s.address) })) };
  }

  /**
   * The version's IDL as published (CANARY-68), fetched first from the link its metadata gives when
   * the version has no IDL row yet, as one recorded since the last metadata fetch; a version whose
   * fetch failed waits for the next metadata fetch, so a run never repeats it once a market
   * (CANARY-74). A fetch or read that fails leaves the snapshot without one, and `authority_acts`
   * says so: it never holds up a run.
   */
  private async idlOf(db: Db, version: CanaryVersion): Promise<string | null> {
    try {
      return await keepStrategyIdl(db, version, { fetch: this.deps.webFetch, onlyWhenNone: true });
    } catch (e) {
      this.deps.log(`canary: the IDL of version ${version.deploySlot} of ${version.program} could not be read, so the snapshot has none: ${errorText(e)}`);
      return null;
    }
  }

  /**
   * The chain runs a newer version: every market still to do goes to that version's run, each run
   * still due when it was; a run already started records its markets as moved and ends.
   */
  private async handOver(db: Db, runs: PendingRun[], to: CanaryRunVersion): Promise<Outcome> {
    for (const run of runs) {
      const left = run.markets.slice(run.next);
      if (left.length) await this.deps.forward(to, { trigger: run.trigger, markets: left, delaysMs: [run.delayMs], since: run.since });
      if (run.runId !== null) {
        const runId = BigInt(run.runId);
        for (const market of left) {
          await db.insert(canaryRunMarkets).values({ runId, market, status: "moved", error: `the strategy was upgraded; version ${to.deploySlot} runs it` }).onConflictDoNothing();
        }
        await finishCanaryRun(db, runId);
      }
    }
    return { handedOver: runs.map((r) => r.id) };
  }
}
