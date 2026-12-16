// CanaryRun, one per strategy version (docs/spec/pipescope-architecture.md, "Canary runner";
// docs/spec/pipescope-canary.md, When Canary runs; CANARY-22, CANARY-25; #124): it builds each
// market's snapshot through the RPC, posts it to the one container, posts again with what the
// binary names as missing, stores the results, and goes on from its alarm after a failure.
import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { canaryRunMarkets, canaryRuns, canarySummaries, createDb, markets, metadataSnapshots, programVersions, readCanaryAttestation, readCanaryLatest, readOutbox, strategies, strategyCalls, strategyIdls, strategyInstructions, type CanaryRecord } from "terminal-db";
import type { MarketAttestation } from "terminal-attestations";
import type { Attester } from "../src/canaryAttestation";
import type { FetchLike } from "../src/webFetch";
import { createTestDatabase } from "terminal-db/testing";
import { fakeRpc, type FakeRpc } from "terminal-indexer/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CanaryRunCore, type CanaryContainerAnswer, type CanaryRunStorage } from "../src/canaryRunCore";
import { CANARY, CANARY_SUMMARY_VERSION } from "../src/config";
import { marketSummary } from "../src/canaryView";
import { putMarket, type CanaryChain } from "./canaryChain";

const MINUTE = 60_000;
const SIGNER = "8qTRTAXmbpVCFmKRNH5nkF2XGb1HpSDhjeqkyaqMvQC2";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let rpc: FakeRpc;
let client: ReturnType<typeof createDb>;
beforeEach(async () => {
  database = await createTestDatabase();
  client = createDb(database.url);
  rpc = await fakeRpc();
});
afterEach(async () => {
  await rpc.close();
  await client.close();
  await database.drop();
});

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
/** Anchor's discriminator of a snake-case instruction name, in hex. */
const discriminator = (snake: string) => createHash("sha256").update(`global:${snake}`).digest().subarray(0, 8).toString("hex");

/** The indexer's view of a chain market: its strategy, the version in force with its instruction list and calls, and the market. */
async function index(chain: CanaryChain) {
  const { db } = client;
  await db.insert(strategies).values({ program: chain.strategy, metadataUri: "https://example.org/s.json", registeredAt: new Date() }).onConflictDoNothing();
  await db.insert(programVersions).values({ program: chain.strategy, deploySlot: chain.deploySlot, role: "strategy", executableSha256: sha256(chain.executable), anchor: true });
  await db.insert(strategyInstructions).values([
    { program: chain.strategy, deploySlot: chain.deploySlot, position: 0, name: "PipelineSwap", discriminator: discriminator("pipeline_swap") },
    { program: chain.strategy, deploySlot: chain.deploySlot, position: 1, name: "Deposit", discriminator: discriminator("deposit") },
  ]);
  await db.insert(strategyCalls).values({ signature: `deposit-${chain.market}`, instructionIndex: 0, innerIndex: -1, program: chain.strategy, discriminator: discriminator("deposit"), signers: [SIGNER], slot: 1n }).onConflictDoNothing();
  await db.insert(markets).values({ address: chain.market, strategyProgram: chain.strategy, marketState: chain.market, createdBy: SIGNER, createdAt: new Date() });
}

/** The binary's records for a market: two checks unless `checks` names others, as `crates/canary` writes them. */
function records(chain: CanaryChain, slot: number, exitSizes: CanaryRecord["outcome"] = "pass", checks: readonly string[] = ["exit_sizes", "cost"]): CanaryRecord[] {
  return checks.map((check) => ({
    id: `${check}:${chain.market}:${chain.deploySlot}:${slot}`,
    check,
    harness: "canary/0.3.1",
    cluster: "devnet",
    slot,
    run_at: 1_763_900_000,
    strategy: chain.strategy,
    strategy_version: { deploy_slot: Number(chain.deploySlot), executable_sha256: sha256(chain.executable) },
    router_version: { deploy_slot: 100, executable_sha256: "cd".repeat(32) },
    market: chain.market,
    inputs: {},
    outcome: check === "exit_sizes" ? exitSizes : "pass",
    reason: "Every size that could be bought sold back in the same slot (6 of 6).",
    numbers: { could_not_sell_back: false },
  }));
}

type Posted = { market: string; round: number; seed?: string; accounts: Record<string, unknown>; instructions?: unknown };

/**
 * The container as the binary answers: for each market, `missing` once (the strategy's resolution
 * names an account the first round lacks), then its records. `down` makes it refuse as a container
 * restarting does.
 */
function container(chains: CanaryChain[], { exitSizes = "pass" as CanaryRecord["outcome"], checks = undefined as readonly string[] | undefined } = {}) {
  const posted: Posted[] = [];
  const bodies: string[] = [];
  const state = { down: false, exitSizes, beforeAnswer: null as (() => Promise<void>) | null, runAt: null as number | null };
  return {
    posted,
    bodies,
    state,
    run: async (body: string): Promise<CanaryContainerAnswer> => {
      if (state.down) return { status: "failed", error: "the container is not listening on port 8080" };
      bodies.push(body);
      const snapshot = JSON.parse(body) as Posted & { cluster: { slot: number } };
      posted.push(snapshot);
      const before = state.beforeAnswer;
      state.beforeAnswer = null;
      await before?.();
      const chain = chains.find((c) => c.market === snapshot.market)!;
      if (!(chain.resolved in snapshot.accounts)) return { status: "missing", round: snapshot.round, addresses: [chain.resolved], seed: "5e".repeat(32) };
      const answered = records(chain, snapshot.cluster.slot, state.exitSizes, checks);
      return { status: "results", harness: "canary/0.3.1", records: state.runAt === null ? answered : answered.map((r) => ({ ...r, run_at: state.runAt! })), notes: [] };
    },
  };
}

function memoryStorage(): CanaryRunStorage & { alarm: number | null } {
  const values = new Map<string, unknown>();
  const storage = {
    alarm: null as number | null,
    get: async <T,>(key: string) => structuredClone(values.get(key)) as T | undefined,
    put: async (key: string, value: unknown) => void values.set(key, structuredClone(value)),
    setAlarm: async (at: number) => void (storage.alarm = at),
    deleteAlarm: async () => void (storage.alarm = null),
  };
  return storage;
}

/** The indexer as a run asks it to read a strategy program's calls up to the snapshot's slot: here they are all stored already. */
type ReadsCalls = (program: string, minContextSlot: number) => Promise<boolean>;

function runner(chains: CanaryChain[], options: { exitSizes?: CanaryRecord["outcome"]; checks?: readonly string[]; openDb?: () => ReturnType<typeof createDb>; strategyCalls?: ReadsCalls; containerOff?: boolean; storage?: ReturnType<typeof memoryStorage>; attester?: Attester; webFetch?: FetchLike } = {}) {
  const clock = { now: 1_763_900_000_000 };
  const storage = options.storage ?? memoryStorage();
  const box = container(chains, options);
  const logged: string[] = [];
  const forwarded: { version: { program: string; deploySlot: string }; trigger: string; markets: string[]; delaysMs?: readonly number[]; since?: number }[] = [];
  const core = new CanaryRunCore({
    storage,
    now: () => clock.now,
    rpcUrl: rpc.url,
    openDb: options.openDb ?? (() => createDb(database.url)),
    container: options.containerOff ? null : { run: box.run },
    forward: async (version, request) => void forwarded.push({ version, ...request }),
    strategyCalls: options.strategyCalls ?? (async () => true),
    attester: options.attester ?? null,
    webFetch: options.webFetch ?? (async () => new Response("not found", { status: 404 })),
    log: (line) => void logged.push(line),
  });
  /** Fires the alarm while it is due, as the runtime does. */
  const fireDue = async () => {
    for (let i = 0; storage.alarm !== null && storage.alarm <= clock.now; i++) {
      if (i > 100) throw new Error("the alarm never settles");
      await core.alarm();
    }
  };
  return { core, clock, storage, box, forwarded, fireDue, logged };
}

const versionOf = (chain: CanaryChain) => ({ program: chain.strategy, deploySlot: String(chain.deploySlot) });

describe("a Canary run's attestations (#318)", () => {
  const written = (attestation: MarketAttestation) => ({
    address: "AttestAtt3st4tion1111111111111111111111111",
    credential: "Cred3ntia1111111111111111111111111111111111",
    schema: "Schema1111111111111111111111111111111111111",
    signature: `sig-${attestation.slot}`,
    writtenSlot: attestation.slot + 3n,
    expiresAt: new Date(Number(attestation.runAt + 172_800n) * 1000),
  });

  it("writes each market's attestation once its results are stored, from the run's own version and records, and keeps the confirmed write", async () => {
    const chain = await putMarket(rpc);
    await index(chain);
    const asked: MarketAttestation[] = [];
    const { core, fireDue } = runner([chain], { exitSizes: "warn", attester: async (a) => (asked.push(a), written(a)) });
    await core.schedule(versionOf(chain), { trigger: "sweep", markets: [chain.market] });
    await fireDue();

    expect(asked).toEqual([
      {
        market: chain.market,
        strategy: chain.strategy,
        strategyDeploySlot: chain.deploySlot,
        strategySha256: sha256(chain.executable),
        routerDeploySlot: 100n,
        routerSha256: "cd".repeat(32),
        slot: BigInt(rpc.slot),
        runAt: 1_763_900_000n,
        harness: "canary/0.3.1",
        // In the checks' fixed order, as the API lists them (PIPESCOPE-148).
        results: [
          { check: "exit_sizes", outcome: "warn" },
          { check: "cost", outcome: "pass" },
        ],
        couldNotSellBack: false,
      },
    ]);
    const version = { program: chain.strategy, deploySlot: chain.deploySlot };
    expect(await readCanaryAttestation(client.db, { market: chain.market, version })).toMatchObject({
      address: "AttestAtt3st4tion1111111111111111111111111",
      signature: `sig-${rpc.slot}`,
      runSlot: BigInt(rpc.slot),
      writtenSlot: BigInt(rpc.slot) + 3n,
      runAt: new Date(1_763_900_000_000),
    });
  });

  it("keeps the run's results when the write fails, leaves the earlier attestation as it was and says why", async () => {
    const chain = await putMarket(rpc);
    await index(chain);
    let fail = false;
    const { core, fireDue, logged } = runner([chain], {
      attester: async (a) => {
        if (fail) throw new Error("the attestation's transaction was not confirmed within 30 s");
        return written(a);
      },
    });
    await core.schedule(versionOf(chain), { trigger: "sweep", markets: [chain.market] });
    await fireDue();
    const first = rpc.slot;
    fail = true;
    rpc.slot += 1500;
    await core.schedule(versionOf(chain), { trigger: "rerun", markets: [chain.market] });
    await fireDue();

    const version = { program: chain.strategy, deploySlot: chain.deploySlot };
    expect((await readCanaryLatest(client.db, { market: chain.market, version }))[0]!.slot).toBe(rpc.slot);
    expect((await client.db.select().from(canaryRuns)).every((r) => r.finishedAt !== null)).toBe(true);
    expect((await readCanaryAttestation(client.db, { market: chain.market, version }))?.runSlot).toBe(BigInt(first));
    expect(logged).toContainEqual(expect.stringMatching(new RegExp(`attesting ${chain.market} .* failed: the attestation's transaction was not confirmed`)));
  });
  it("keeps the run whole when its records cannot become an attestation, and says why", async () => {
    const chain = await putMarket(rpc);
    await index(chain);
    const asked: MarketAttestation[] = [];
    const { core, fireDue, box, logged } = runner([chain], { attester: async (a) => (asked.push(a), written(a)) });
    // A run time that is no whole number of seconds, which no attestation can hold.
    box.state.runAt = 1_763_900_000.5;
    await core.schedule(versionOf(chain), { trigger: "sweep", markets: [chain.market] });
    await fireDue();

    expect(asked).toEqual([]);
    const [done] = await client.db.select().from(canaryRunMarkets);
    expect(done!.status).toBe("done");
    expect((await client.db.select().from(canaryRuns))[0]!.finishedAt).not.toBeNull();
    // The market ran once: no retry put it through the container again.
    expect(box.posted.filter((p) => p.round === 1)).toHaveLength(1);
    expect(logged).toContainEqual(expect.stringMatching(new RegExp(`attesting ${chain.market} .* failed`)));
  });
});

describe("a Canary run of a strategy version", () => {
  it("runs a new market at once and again 10 minutes, 1 hour and 1 day later, posting its snapshot with the version's instructions and the accounts the binary named", async () => {
    const chain = await putMarket(rpc);
    await index(chain);
    const { core, clock, storage, box, fireDue } = runner([chain]);

    await core.schedule(versionOf(chain), { trigger: "market_created", markets: [chain.market], delaysMs: CANARY.marketCreatedDelaysMs });
    expect(storage.alarm).toBe(clock.now);
    await fireDue();

    expect(box.posted.map((p) => [p.round, p.seed ?? null])).toEqual([
      [1, null],
      [2, "5e".repeat(32)],
    ]);
    expect(box.posted[0]!.instructions).toEqual({
      anchor: true,
      counted: true,
      instructions: [
        { name: "PipelineSwap", calls: 0, signers: [] },
        { name: "Deposit", calls: 1, signers: [SIGNER] },
      ],
    });
    const version = { program: chain.strategy, deploySlot: chain.deploySlot };
    expect((await readCanaryLatest(client.db, { market: chain.market, version })).map((r) => [r.check, r.outcome])).toEqual([
      ["cost", "pass"],
      ["exit_sizes", "pass"],
    ]);
    const [run] = await client.db.select().from(canaryRuns);
    expect([run!.trigger, run!.delayMs, run!.markets, run!.finishedAt !== null]).toEqual(["market_created", 0, 1, true]);
    const [done] = await client.db.select().from(canaryRunMarkets);
    expect([done!.status, done!.rounds, done!.rpcRequests! <= 9]).toEqual(["done", 2, true]);

    // The second run is scheduled 10 minutes on, and the others after it.
    expect(storage.alarm).toBe(clock.now + 10 * MINUTE);
    expect((await core.status()).runs.map((r) => [r.trigger, r.delayMs, r.dueAt - clock.now])).toEqual([
      ["market_created", 10 * MINUTE, 10 * MINUTE],
      ["market_created", 60 * MINUTE, 60 * MINUTE],
      ["market_created", 24 * 60 * MINUTE, 24 * 60 * MINUTE],
    ]);
    clock.now += 10 * MINUTE;
    rpc.slot += 1500;
    await fireDue();
    expect(await client.db.select().from(canaryRuns)).toHaveLength(2);
    expect(storage.alarm).toBe(clock.now + 50 * MINUTE);
  });

  it("counts a call the indexer stores only when the run asks it to read the strategy's calls, as on a fresh database still reading the strategy's history (#236)", async () => {
    const chain = await putMarket(rpc);
    await index(chain);
    const asked: [string, number][] = [];
    const { core, box, fireDue } = runner([chain], {
      // The indexer had not yet read this strategy's history: the call lands only once the run asks.
      strategyCalls: async (program, minContextSlot) => {
        asked.push([program, minContextSlot]);
        await client.db.insert(strategyCalls).values({ signature: `late-${chain.market}`, instructionIndex: 0, innerIndex: -1, program, discriminator: discriminator("deposit"), signers: [SIGNER], slot: 2n }).onConflictDoNothing();
        return true;
      },
    });

    await core.schedule(versionOf(chain), { trigger: "sweep", markets: [chain.market] });
    await fireDue();

    // It asks for the calls up to the slot of the snapshot it posts.
    expect(asked[0]).toEqual([chain.strategy, (box.posted[0] as unknown as { cluster: { slot: number } }).cluster.slot]);
    expect(box.posted[0]!.instructions).toEqual({
      anchor: true,
      counted: true,
      instructions: [
        { name: "PipelineSwap", calls: 0, signers: [] },
        { name: "Deposit", calls: 2, signers: [SIGNER] },
      ],
    });
  });

  it("counts the calls up to the slot of the market's snapshot, which its records name, and none after it", async () => {
    const chain = await putMarket(rpc);
    await index(chain);
    const { core, box, fireDue } = runner([chain], {
      // A call that lands after the snapshot was read, which the indexer stores with the others.
      strategyCalls: async (program) => {
        await client.db.insert(strategyCalls).values({ signature: `after-${chain.market}`, instructionIndex: 0, innerIndex: -1, program, discriminator: discriminator("deposit"), signers: ["9" + SIGNER.slice(1)], slot: BigInt(rpc.slot + 5) }).onConflictDoNothing();
        return true;
      },
    });

    await core.schedule(versionOf(chain), { trigger: "sweep", markets: [chain.market] });
    await fireDue();

    expect((box.posted[0]!.instructions as { instructions: unknown[] }).instructions[1]).toEqual({ name: "Deposit", calls: 1, signers: [SIGNER] });
  });

  it("says the calls are not counted, and still runs the market, when the indexer cannot read the strategy's calls", async () => {
    const chain = await putMarket(rpc);
    await index(chain);
    const { core, box, fireDue } = runner([chain], {
      strategyCalls: async () => {
        throw new Error("the RPC refused getSignaturesForAddress");
      },
    });

    await core.schedule(versionOf(chain), { trigger: "sweep", markets: [chain.market] });
    await fireDue();

    expect(box.posted[0]!.instructions).toEqual({ anchor: true, counted: false, instructions: [{ name: "PipelineSwap" }, { name: "Deposit" }] });
    const version = { program: chain.strategy, deploySlot: chain.deploySlot };
    expect(await readCanaryLatest(client.db, { market: chain.market, version })).toHaveLength(2);
  });

  it("says the calls are not counted when the indexer is still reading the strategy's history after CANARY.callsReadMs", async () => {
    const chain = await putMarket(rpc);
    await index(chain);
    const wait = CANARY.callsReadMs;
    Object.assign(CANARY, { callsReadMs: 20 });
    try {
      const { core, box, fireDue } = runner([chain], { strategyCalls: () => new Promise<boolean>(() => {}) });
      await core.schedule(versionOf(chain), { trigger: "sweep", markets: [chain.market] });
      await fireDue();
      expect(box.posted[0]!.instructions).toMatchObject({ counted: false });
    } finally {
      Object.assign(CANARY, { callsReadMs: wait });
    }
  });

  it("does not ask the indexer for calls when the version has no instruction beyond Pipeline's to count, pipeline_check_seed being Pipeline's", async () => {
    const chain = await putMarket(rpc);
    await index(chain);
    await client.db.delete(strategyInstructions).where(eq(strategyInstructions.name, "Deposit"));
    await client.db.insert(strategyInstructions).values({ program: chain.strategy, deploySlot: chain.deploySlot, position: 1, name: "PipelineCheckSeed", discriminator: discriminator("pipeline_check_seed") });
    const asked: string[] = [];
    const { core, box, fireDue } = runner([chain], { strategyCalls: async (program) => (asked.push(program), true) });

    await core.schedule(versionOf(chain), { trigger: "sweep", markets: [chain.market] });
    await fireDue();

    expect(asked).toEqual([]);
    expect(box.posted[0]!.instructions).toEqual({ anchor: true, counted: true, instructions: [{ name: "PipelineSwap", calls: 0, signers: [] }, { name: "PipelineCheckSeed", calls: 0, signers: [] }] });
  });

  it("runs every market of the version, and tells the bot when the run ends", async () => {
    const chains = [await putMarket(rpc, { seed: 1 }), await putMarket(rpc, { seed: 2, strategySeed: 1 })];
    await index(chains[0]!);
    const { core, fireDue } = runner(chains);
    await core.schedule(versionOf(chains[0]!), { trigger: "strategy_version", markets: chains.map((c) => c.market) });
    await fireDue();
    const done = await client.db.select().from(canaryRunMarkets);
    expect(done.map((d) => d.market).sort()).toEqual(chains.map((c) => c.market).sort());
    const finished = (await readOutbox(client.db, "test")).filter((e) => e.kind === "canary_run_finished");
    expect(finished.map((e) => e.payload)).toEqual([expect.objectContaining({ trigger: "strategy_version", markets: 2, failed: 0 })]);
  });

  it("keeps each market's Canary summary as it stores the results, so no page reads them back (#279)", async () => {
    const chain = await putMarket(rpc);
    await index(chain);
    const { core, fireDue } = runner([chain]);
    await core.schedule(versionOf(chain), { trigger: "sweep", markets: [chain.market] });
    await fireDue();
    const version = { program: chain.strategy, deploySlot: chain.deploySlot };
    const kept = await client.db.select().from(canarySummaries).where(eq(canarySummaries.market, chain.market));
    expect(kept.map((k) => [k.program, k.deploySlot, k.stamp.startsWith(`v${CANARY_SUMMARY_VERSION}:`)])).toEqual([[chain.strategy, chain.deploySlot, true]]);
    expect((kept[0]!.summary as { market: unknown }).market).toEqual(marketSummary(await readCanaryLatest(client.db, { market: chain.market, version })));
  });

  it("keeps authority_acts' record with the others, now that Aviary shows it in its own part, If an authority acts (#355, CANARY-72)", async () => {
    const chain = await putMarket(rpc);
    await index(chain);
    const { core, fireDue } = runner([chain], { checks: ["exit_sizes", "cost", "authority_acts"] });
    await core.schedule(versionOf(chain), { trigger: "sweep", markets: [chain.market] });
    await fireDue();
    const version = { program: chain.strategy, deploySlot: chain.deploySlot };
    expect((await readCanaryLatest(client.db, { market: chain.market, version })).map((r) => r.check).sort()).toEqual(["authority_acts", "cost", "exit_sizes"]);
  });

  describe("the strategy version's IDL in the snapshot (CANARY-68)", () => {
    const IDL_URL = "https://example.org/idl.json";
    /** An IDL as its author published it: key order, spacing and a u64 past what a JavaScript number keeps exactly, all kept. */
    const idlText = (chain: CanaryChain) => `{"address": "${chain.strategy}", "metadata": {"spec": "0.1.0"}, "constants": [{"name": "MAX", "type": "u64", "value": 18446744073709551615}], "instructions": []}`;
    const linkIdl = (chain: CanaryChain) =>
      client.db.insert(metadataSnapshots).values({
        program: chain.strategy,
        uri: "https://example.org/s.json",
        status: "valid",
        errors: [],
        warnings: [],
        document: { schema: "pipeline-strategy-metadata/1", name: "S", links: { idl: IDL_URL } },
        fetchedAt: new Date(),
        checkedAt: new Date(),
      });

    it("posts the IDL kept with the version in every round, exactly as published", async () => {
      const chain = await putMarket(rpc);
      await index(chain);
      await client.db.insert(strategyIdls).values({ program: chain.strategy, deploySlot: chain.deploySlot, uri: IDL_URL, status: "valid", errors: [], idl: idlText(chain), fetchedAt: new Date() });
      const { core, box, fireDue, logged } = runner([chain]);
      await core.schedule(versionOf(chain), { trigger: "sweep", markets: [chain.market] });
      await fireDue();
      expect(logged).toEqual([]);
      expect(box.bodies).toHaveLength(2);
      for (const body of box.bodies) expect(body).toContain(`"idl":${idlText(chain)}`);
    });

    it("fetches the IDL the metadata links for a version that has none kept yet, as after an upgrade, before the first round", async () => {
      const chain = await putMarket(rpc);
      await index(chain);
      await linkIdl(chain);
      const asked: string[] = [];
      const { core, box, fireDue } = runner([chain], { webFetch: async (url) => (asked.push(url), new Response(idlText(chain), { headers: { "content-type": "application/json" } })) });
      await core.schedule(versionOf(chain), { trigger: "sweep", markets: [chain.market] });
      await fireDue();
      expect(asked).toEqual([IDL_URL]);
      expect(box.bodies[0]).toContain(`"idl":${idlText(chain)}`);
    });

    it("fetches a version's IDL once in a run of many markets, and never for a version whose fetch failed, which waits for the next metadata fetch", async () => {
      const chains = [await putMarket(rpc, { seed: 1 }), await putMarket(rpc, { seed: 2, strategySeed: 1 })];
      await index(chains[0]!);
      await linkIdl(chains[0]!);
      let asked = 0;
      const { core, fireDue } = runner(chains, { webFetch: async () => (asked++, new Response("gone", { status: 503 })) });
      await core.schedule(versionOf(chains[0]!), { trigger: "sweep", markets: chains.map((c) => c.market) });
      await fireDue();
      expect(asked).toBe(1);
    });

    it("posts no idl when the version has none, so authority_acts says Canary had none; a fetch that fails does not hold up the run", async () => {
      const chain = await putMarket(rpc);
      await index(chain);
      await linkIdl(chain);
      const { core, box, fireDue } = runner([chain], { webFetch: async () => new Response("gone", { status: 404 }) });
      await core.schedule(versionOf(chain), { trigger: "sweep", markets: [chain.market] });
      await fireDue();
      expect(box.posted.map((p) => "idl" in p)).toEqual([false, false]);
      expect((await readCanaryLatest(client.db, { market: chain.market, version: { program: chain.strategy, deploySlot: chain.deploySlot } })).length).toBe(2);
    });
  });

  it("goes on from its alarm when the container stops mid-run, redoing the market it was on and none before it", async () => {
    const chains = [await putMarket(rpc, { seed: 1 }), await putMarket(rpc, { seed: 2, strategySeed: 1 })];
    await index(chains[0]!);
    const { core, clock, storage, box, fireDue } = runner(chains);
    await core.schedule(versionOf(chains[0]!), { trigger: "sweep", markets: chains.map((c) => c.market) });

    await core.alarm(); // the first market
    box.state.down = true;
    await core.alarm(); // the second: the container is gone
    expect(storage.alarm).toBe(clock.now + CANARY.retry.firstDelayMs);
    expect((await client.db.select().from(canaryRunMarkets)).map((d) => d.market)).toEqual([chains[0]!.market]);

    box.state.down = false;
    clock.now += CANARY.retry.firstDelayMs;
    const before = box.posted.length;
    await fireDue();
    expect(box.posted.slice(before).map((p) => p.market)).toEqual([chains[1]!.market, chains[1]!.market]);
    expect((await client.db.select().from(canaryRunMarkets)).map((d) => [d.market, d.status])).toEqual([
      [chains[0]!.market, "done"],
      [chains[1]!.market, "done"],
    ]);
    expect(storage.alarm).toBeNull();
  });

  it("writes a new run when the one it remembers is gone from Postgres, as when the database was replaced, rather than retrying forever", async () => {
    const chains = [await putMarket(rpc, { seed: 1 }), await putMarket(rpc, { seed: 2, strategySeed: 1 })];
    await index(chains[0]!);
    const { core, storage, fireDue } = runner(chains);
    await core.schedule(versionOf(chains[0]!), { trigger: "sweep", markets: chains.map((c) => c.market) });
    await core.alarm(); // the first market, under the run's first row
    const [first] = await client.db.select().from(canaryRuns);
    await client.db.execute(sql`truncate canary_results, canary_run_markets, canary_runs`);

    await fireDue();
    const runs = await client.db.select().from(canaryRuns);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.id).not.toBe(first!.id);
    expect(runs[0]!.finishedAt).not.toBeNull();
    expect((await client.db.select().from(canaryRunMarkets)).map((d) => [d.market, d.status])).toEqual([[chains[1]!.market, "done"]]);
    expect(await readCanaryLatest(client.db, { market: chains[1]!.market, version: { program: chains[1]!.strategy, deploySlot: chains[1]!.deploySlot } })).toHaveLength(2);
    expect(storage.alarm).toBeNull();
  });

  it("records a market it could not run after its last attempt, keeps its earlier results, and goes on", async () => {
    const chain = await putMarket(rpc);
    await index(chain);
    const { core, clock, box, fireDue } = runner([chain]);
    await core.schedule(versionOf(chain), { trigger: "sweep", markets: [chain.market] });
    await fireDue();
    box.state.down = true;
    await core.schedule(versionOf(chain), { trigger: "rerun", markets: [chain.market] });
    for (let i = 0; i < CANARY.retry.attempts; i++) {
      await fireDue();
      clock.now += CANARY.retry.maxDelayMs;
    }
    const rows = await client.db.select().from(canaryRunMarkets);
    expect(rows.map((r) => [r.status, r.error])).toEqual([
      ["done", null],
      ["failed", "the container is not listening on port 8080"],
    ]);
    expect(await readCanaryLatest(client.db, { market: chain.market, version: { program: chain.strategy, deploySlot: chain.deploySlot } })).toHaveLength(2);
    expect((await core.status()).runs).toEqual([]);
  });

  it("hands its markets to the strategy's newer version once the chain runs other code, and stores nothing for itself", async () => {
    const chain = await putMarket(rpc);
    await index(chain);
    const { core, clock, box, forwarded, fireDue } = runner([chain]);
    // The strategy is upgraded before the run reaches the market, and the watch has recorded it.
    const { strategyProgramData } = chain;
    const upgraded = new Uint8Array(64).fill(8);
    const { programDataAccount } = await import("terminal-indexer/testing/programs");
    rpc.accounts.set(strategyProgramData, programDataAccount(900n, upgraded));
    await client.db.insert(programVersions).values({ program: chain.strategy, deploySlot: 900n, role: "strategy", executableSha256: sha256(upgraded), anchor: true });

    await core.schedule(versionOf(chain), { trigger: "market_created", markets: [chain.market], delaysMs: CANARY.marketCreatedDelaysMs });
    await fireDue();
    expect(box.posted).toEqual([]);
    // Each of the new market's runs goes with it, still due when it was.
    const to = { program: chain.strategy, deploySlot: "900" };
    expect(forwarded).toEqual(CANARY.marketCreatedDelaysMs.map((delay) => ({ version: to, trigger: "market_created", markets: [chain.market], delaysMs: [delay], since: clock.now })));
    expect(await client.db.select().from(canaryRunMarkets).where(eq(canaryRunMarkets.status, "done"))).toEqual([]);
    expect((await core.status()).runs).toEqual([]);
  });

  it("counts a market's later runs from when it was created, so runs already past are one run now", async () => {
    const chain = await putMarket(rpc);
    await index(chain);
    const { core, clock, box, fireDue } = runner([chain]);
    const created = clock.now - 2 * 60 * MINUTE;
    await core.schedule(versionOf(chain), { trigger: "market_created", markets: [chain.market], delaysMs: CANARY.marketCreatedDelaysMs, since: created });
    expect((await core.status()).runs.map((r) => [r.delayMs, r.dueAt])).toEqual([
      [0, created],
      [24 * 60 * MINUTE, created + 24 * 60 * MINUTE],
    ]);
    await fireDue();
    expect(box.posted.filter((p) => p.round === 1)).toHaveLength(1);
  });

  it("keeps a request that arrives while its alarm is running a market", async () => {
    const chains = [await putMarket(rpc, { seed: 1 }), await putMarket(rpc, { seed: 2, strategySeed: 1 })];
    await index(chains[0]!);
    const { core, box, fireDue } = runner(chains);
    await core.schedule(versionOf(chains[0]!), { trigger: "market_created", markets: [chains[0]!.market] });
    // The second market's request lands while the container is answering for the first.
    box.state.beforeAnswer = () => core.schedule(versionOf(chains[0]!), { trigger: "market_created", markets: [chains[1]!.market] });
    await fireDue();
    expect((await client.db.select().from(canaryRunMarkets)).map((d) => d.market).sort()).toEqual(chains.map((c) => c.market).sort());
  });

  it("keeps its runs and tries again later when its alarm fails outside a market, as when Postgres cannot be reached", async () => {
    const chain = await putMarket(rpc);
    await index(chain);
    let refuse = true;
    const { core, clock, storage, box, fireDue } = runner([chain], {
      openDb: () => {
        if (refuse) throw new Error("connect ECONNREFUSED 127.0.0.1:5432");
        return createDb(database.url);
      },
    });
    await core.schedule(versionOf(chain), { trigger: "sweep", markets: [chain.market] });
    await core.alarm();
    expect(storage.alarm).toBe(clock.now + CANARY.retry.firstDelayMs);
    expect((await core.status()).runs).toHaveLength(1);
    refuse = false;
    clock.now += CANARY.retry.firstDelayMs;
    await fireDue();
    expect(box.posted.filter((p) => p.round === 1)).toHaveLength(1);
    expect(await client.db.select().from(canaryRuns)).toHaveLength(1);
  });

  it("stores a run's row once, however often its first market is tried", async () => {
    const chain = await putMarket(rpc);
    await index(chain);
    const { core, clock, box, fireDue } = runner([chain]);
    await core.schedule(versionOf(chain), { trigger: "sweep", markets: [chain.market] });
    box.state.down = true;
    await fireDue();
    clock.now += CANARY.retry.firstDelayMs;
    box.state.down = false;
    await fireDue();
    const runs = await client.db.select().from(canaryRuns);
    expect(runs.map((r) => r.finishedAt !== null)).toEqual([true]);
  });

  it("never runs a version whose code it cannot tell, as one found only in the program's history", async () => {
    const chain = await putMarket(rpc);
    await index(chain);
    await client.db.update(programVersions).set({ executableSha256: null, backfilled: true }).where(eq(programVersions.program, chain.strategy));
    const { core, box, fireDue } = runner([chain]);
    await core.schedule(versionOf(chain), { trigger: "rerun", markets: [chain.market] });
    await fireDue();
    expect(box.posted).toEqual([]);
    expect((await client.db.select().from(canaryRunMarkets)).map((r) => [r.status, r.error])).toEqual([["failed", "Aviary does not know this version's code, so it cannot tell whether the chain still runs it"]]);
  });

  it("puts a market's run off to a later alarm when its rounds take too long for one", async () => {
    const chain = await putMarket(rpc);
    await index(chain);
    const { core, clock, storage, box, fireDue } = runner([chain]);
    await core.schedule(versionOf(chain), { trigger: "sweep", markets: [chain.market] });
    // The first round's answer comes back after the market's whole budget.
    box.state.beforeAnswer = async () => void (clock.now += CANARY.marketBudgetMs + 1);
    await core.alarm();
    expect(box.posted).toHaveLength(1);
    expect(await client.db.select().from(canaryRunMarkets)).toEqual([]);
    expect(storage.alarm).toBe(clock.now + CANARY.retry.firstDelayMs);
    clock.now += CANARY.retry.firstDelayMs;
    await fireDue();
    expect((await client.db.select().from(canaryRunMarkets)).map((r) => r.status)).toEqual(["done"]);
  });

  it("takes the same request twice as once, and leaves a market out of a new run while a started run still holds it", async () => {
    const chain = await putMarket(rpc);
    await index(chain);
    const { core, clock, box, fireDue } = runner([chain]);
    const created = clock.now;
    const request = { trigger: "market_created" as const, markets: [chain.market], delaysMs: CANARY.marketCreatedDelaysMs, since: created };
    await core.schedule(versionOf(chain), request);
    await core.schedule(versionOf(chain), request);
    expect((await core.status()).runs).toHaveLength(4);
    // The first run starts, and its market's try fails, putting the run 30 s on; a sweep then names it.
    box.state.down = true;
    await fireDue();
    await core.schedule(versionOf(chain), { trigger: "sweep", markets: [chain.market] });
    expect((await core.status()).runs.map((r) => r.trigger)).not.toContain("sweep");
  });

  it("does not run a market twice when a second trigger names it while it waits", async () => {
    const chain = await putMarket(rpc);
    await index(chain);
    const { core, box, fireDue } = runner([chain]);
    await core.schedule(versionOf(chain), { trigger: "strategy_version", markets: [chain.market] });
    await core.schedule(versionOf(chain), { trigger: "sweep", markets: [chain.market] });
    await fireDue();
    expect(box.posted.filter((p) => p.round === 1)).toHaveLength(1);
    expect((await client.db.select().from(canaryRuns)).map((r) => r.trigger)).toEqual(["strategy_version"]);
  });
});

// A local run started with `--enable-containers=false` (the Playwright suite, the devnet tests that
// run no Canary) has no container to post to, and constructing one throws in the runtime (#255).
describe("a Canary run with Canary's container off", () => {
  it("holds no runs, reads no RPC, opens no database and says once why, so nothing is retried", async () => {
    const chain = await putMarket(rpc);
    await index(chain);
    const opened: string[] = [];
    const { core, storage, fireDue, logged } = runner([chain], { containerOff: true, openDb: () => (opened.push("db"), createDb(database.url)) });
    const before = rpc.requests.length;
    await core.schedule(versionOf(chain), { trigger: "market_created", markets: [chain.market], delaysMs: CANARY.marketCreatedDelaysMs });
    await fireDue();
    expect((await core.status()).runs).toEqual([]);
    expect(storage.alarm).toBeNull();
    expect(rpc.requests.length).toBe(before);
    expect(opened).toEqual([]);
    expect(await client.db.select().from(canaryRuns)).toEqual([]);
    expect(logged).toEqual([`canary: Canary's container is off in this run, so version ${chain.deploySlot} of ${chain.strategy} does not run 1 market (market_created)`]);
  });

  it("lets go of the runs it held from a run with the container on, when its alarm fires in one with it off", async () => {
    const chain = await putMarket(rpc);
    await index(chain);
    const on = runner([chain]);
    await on.core.schedule(versionOf(chain), { trigger: "market_created", markets: [chain.market], delaysMs: CANARY.marketCreatedDelaysMs });
    const opened: string[] = [];
    const off = runner([chain], { containerOff: true, storage: on.storage, openDb: () => (opened.push("db"), createDb(database.url)) });
    const before = rpc.requests.length;
    await off.fireDue();
    expect((await off.core.status()).runs).toEqual([]);
    expect(on.storage.alarm).toBeNull();
    expect(rpc.requests.length).toBe(before);
    expect(opened).toEqual([]);
    expect(off.logged).toEqual([`canary: Canary's container is off in this run, so version ${chain.deploySlot} of ${chain.strategy} lets go of the ${CANARY.marketCreatedDelaysMs.length} runs it held`]);
  });
});
