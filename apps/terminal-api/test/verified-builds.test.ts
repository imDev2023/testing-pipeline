// Verified builds in `terminal-api` (docs/spec/pipescope-architecture.md, Verified builds; PIPESCOPE-35,
// PIPESCOPE-279 to PIPESCOPE-283): each strategy's current version with a lead (its metadata's `source`,
// or an on-chain record by its upgrade authority) gets verify-build.yml dispatched once, the running
// builds are followed, and what the compare job found is written; only a match is a verified build.
import { createDb, metadataSnapshots, programFacts, programVersions, strategies, verifiedBuilds, type Db } from "terminal-db";
import { createTestDatabase } from "terminal-db/testing";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { GitHubActions } from "../src/githubActions";
import { VERIFIED_BUILDS } from "../src/config";
import { decodeVerifyRecord, leadsOf, runVerifiedBuilds, verifiedBuildOf, type VerifyRecord } from "../src/verifiedBuilds";

const TAX = "J4sA9oSJKgJukRid3ZzuYppHtUT8gu1psW57J9xonW9t";
const OTHER = "BmXEmoN2PubGxDFae8BzxKZv4ZPaXULWYVGGLHsZg4V6";
const AUTHORITY = "Gf8tq5uEsLqAtiWSkxJqUfSMXYKHCct9UeWunLEuWsPe";
const STRANGER = "9rYtQM57An5FRiVMkE5aZVRMtq5i1uwN3iiAEjRoywCt";
const REPO = "https://github.com/imDev2023/testing-pipeline";
const COMMIT = "410f4b39aba52151a86e2673211133279061b564";
const SLOT = 525_467_612n;
const HASH = "7891f0a9e5e63b61571765a8823541d4c7fa9da573f98bed81cf1966225666ad";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let client: { db: Db; close: () => Promise<void> };

/** A fake GitHub that keeps what was dispatched and answers each run as the test sets it. */
function fakeGitHub() {
  const dispatched: Record<string, string>[] = [];
  const runs = new Map<number, { status: string; conclusion: string | null; files: Map<string, Uint8Array> | null }>();
  const github: GitHubActions = {
    async dispatch(inputs) {
      dispatched.push(inputs);
      return { runId: null };
    },
    async findRun(request) {
      const index = dispatched.findIndex((d) => d.request === request);
      return index < 0 || !runs.has(100 + index) ? null : { id: 100 + index };
    },
    async run(id) {
      const r = runs.get(id)!;
      return { status: r.status, conclusion: r.conclusion };
    },
    async artifact(id, name) {
      return name === "verify-result" ? (runs.get(id)?.files ?? null) : null;
    },
  };
  const enc = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));
  /** The run of the n-th dispatch, finished with this result. */
  const finish = (n: number, result: Record<string, unknown>, source?: unknown) => {
    const inputs = dispatched[n]!;
    const files = new Map<string, Uint8Array>([
      [
        "result.json",
        enc({
          schema: "aviary-verify-build/1",
          request: inputs.request,
          program: inputs.program,
          deploy_slot: Number(inputs.deploy_slot),
          repository: inputs.repository,
          commit: COMMIT,
          plan: { mount_path: "programs", library_name: "tax_amm", program_dir: "programs/tax-amm", arch: "v3", base_image: null },
          built_sha256: HASH,
          onchain: { deploy_slot: Number(inputs.deploy_slot), sha256: HASH },
          outcome: "match",
          detail: null,
          ...result,
        }),
      ],
    ]);
    if (source) files.set("source.json", enc(source));
    runs.set(100 + n, { status: "completed", conclusion: "success", files });
  };
  const start = (n: number) => runs.set(100 + n, { status: "in_progress", conclusion: null, files: null });
  return { github, dispatched, runs, finish, start };
}

const noRecords = async () => [] as VerifyRecord[];
const metadata = (source: unknown) => ({ schema: "pipeline-strategy-metadata/1", name: "Tax AMM", source });

async function seed(db: Db, { source = { repository: REPO, commit: COMMIT, path: "programs/tax-amm" } as unknown, status = "valid" } = {}) {
  await db.delete(verifiedBuilds);
  await db.delete(metadataSnapshots);
  await db.delete(programVersions);
  await db.delete(programFacts);
  await db.delete(strategies);
  await db.insert(strategies).values([
    { program: TAX, metadataUri: "https://example.org/tax.json", registeredAt: new Date("2026-11-23T15:00:00Z") },
    { program: OTHER, metadataUri: "", registeredAt: new Date("2026-11-20T08:00:00Z") },
  ]);
  await db.insert(programFacts).values([
    { program: TAX, upgradeAuthority: AUTHORITY, flags: ["upgradeable"] },
    { program: OTHER, upgradeAuthority: AUTHORITY, flags: ["upgradeable"] },
  ]);
  await db.insert(programVersions).values([
    { program: TAX, deploySlot: 525_000_000n, role: "strategy", executableSha256: "aa".repeat(32) },
    { program: TAX, deploySlot: SLOT, role: "strategy", executableSha256: HASH },
    { program: OTHER, deploySlot: 524_292_769n, role: "strategy", executableSha256: "bb".repeat(32) },
  ]);
  await db.insert(metadataSnapshots).values([
    { program: TAX, uri: "https://example.org/tax.json", status, errors: [], warnings: [], document: status === "valid" ? metadata(source) : null, fetchedAt: new Date(), checkedAt: new Date() },
    { program: OTHER, uri: "", status: "missing", errors: [], warnings: [], fetchedAt: new Date(), checkedAt: new Date() },
  ]);
}

beforeAll(async () => {
  database = await createTestDatabase();
  client = createDb(database.url);
});

afterAll(async () => {
  await client?.close();
  await database?.drop();
});

beforeEach(async () => seed(client.db));

describe("leadsOf", () => {
  it("takes the current version's metadata source as a lead, and nothing for a strategy without one", async () => {
    const leads = await leadsOf(client.db, { readRecords: noRecords });
    expect(leads).toEqual([{ program: TAX, deploySlot: SLOT, lead: "metadata", repository: REPO, commit: COMMIT, path: "programs/tax-amm", buildArgs: {} }]);
  });

  it("names no lead for a source without a commit, or metadata that is not valid", async () => {
    await seed(client.db, { source: { repository: REPO, path: "programs/tax-amm" } });
    expect(await leadsOf(client.db, { readRecords: noRecords })).toEqual([]);
    await seed(client.db, { status: "invalid" });
    expect(await leadsOf(client.db, { readRecords: noRecords })).toEqual([]);
  });

  it("takes an on-chain record by the program's upgrade authority, with its build arguments, never a stranger's, and once when it names the metadata's commit", async () => {
    const record = (signer: string, commit: string, args: string[]): VerifyRecord => ({ program: OTHER, signer, version: "0.5.2", gitUrl: "https://github.com/someone/pool4", commit, args, deployedSlot: 524_292_769 });
    const readRecords = async (program: string) =>
      program === OTHER
        ? [record(STRANGER, "deadbeef", ["--library-name", "evil"]), record(AUTHORITY, "d83e048", ["--library-name", "buy_wall_amm", "--mount-path", "programs", "--arch", "v3", "--bpf"])]
        : [{ ...record(AUTHORITY, COMMIT.slice(0, 7), ["--library-name", "tax_amm"]), program: TAX, gitUrl: REPO }];
    const leads = await leadsOf(client.db, { readRecords });
    expect(leads).toEqual([
      { program: TAX, deploySlot: SLOT, lead: "metadata", repository: REPO, commit: COMMIT, path: "programs/tax-amm", buildArgs: {} },
      { program: OTHER, deploySlot: 524_292_769n, lead: "record", repository: "https://github.com/someone/pool4", commit: "d83e048", path: "", buildArgs: { library_name: "buy_wall_amm", mount_path: "programs", arch: "v3" } },
    ]);
  });
});

describe("decodeVerifyRecord", () => {
  it("reads otter-verify's BuildParams account as devnet holds them", () => {
    // The layout: discriminator, program, signer, then version, git URL and commit as strings, the args as a list, the deployed slot, the bump.
    const str = (s: string) => {
      const b = Buffer.from(s);
      const len = Buffer.alloc(4);
      len.writeUInt32LE(b.length);
      return Buffer.concat([len, b]);
    };
    const key = (n: number) => Buffer.alloc(32, n);
    const args = ["--library-name", "flp_treasury", "--arch", "v3"];
    const count = Buffer.alloc(4);
    count.writeUInt32LE(args.length);
    const slot = Buffer.alloc(8);
    slot.writeBigUInt64LE(123n);
    const data = Buffer.concat([Buffer.from("ce65c2888771730c", "hex"), key(1), key(2), str("0.5.2"), str("https://github.com/rocakere/flp-treasury-public"), str("c960554"), count, ...args.map(str), slot, Buffer.from([254])]);
    const record = decodeVerifyRecord(new Uint8Array(data));
    expect(record).toMatchObject({ version: "0.5.2", gitUrl: "https://github.com/rocakere/flp-treasury-public", commit: "c960554", args, deployedSlot: 123 });
    expect(record!.program).toBe("4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi");
    expect(decodeVerifyRecord(new Uint8Array(20))).toBeNull();
  });
});

describe("runVerifiedBuilds", () => {
  it("dispatches each lead once, with its inputs, and follows the run to a match whose source it keeps", async () => {
    const gh = fakeGitHub();
    const deps = { github: gh.github, readRecords: noRecords };
    const first = await runVerifiedBuilds(client.db, deps, { leads: true });
    expect(first).toMatchObject({ dispatched: 1, running: 1, finished: [], again: false });
    const [inputs] = gh.dispatched;
    expect(inputs).toEqual({ request: expect.stringMatching(/^[0-9a-f-]{36}$/), program: TAX, deploy_slot: String(SLOT), repository: REPO, commit: COMMIT, path: "programs/tax-amm", build_args: "" });
    // A second look dispatches nothing more: the lead is recorded.
    expect(await runVerifiedBuilds(client.db, deps, { leads: true })).toMatchObject({ dispatched: 0, running: 1 });
    gh.start(0);
    expect(await runVerifiedBuilds(client.db, deps, { leads: false })).toMatchObject({ running: 1, finished: [] });
    const [row] = await client.db.select().from(verifiedBuilds);
    expect(row).toMatchObject({ status: "running", runId: 100n });

    gh.finish(0, {}, { files: [{ path: "programs/tax-amm/src/lib.rs", text: "pub fn a() {}" }], left_out: 0 });
    const done = await runVerifiedBuilds(client.db, deps, { leads: false });
    expect(done).toMatchObject({ running: 0, finished: [{ program: TAX, deploySlot: SLOT, outcome: "match" }] });
    const [after] = await client.db.select().from(verifiedBuilds);
    expect(after).toMatchObject({ status: "done", outcome: "match", commit: COMMIT, builtSha256: HASH, onchainSha256: HASH, source: { files: [{ path: "programs/tax-amm/src/lib.rs", text: "pub fn a() {}" }], left_out: 0 } });

    expect(await verifiedBuildOf(client.db, [{ program: TAX, deploySlot: SLOT }])).toEqual(
      new Map([[TAX, { repository: REPO, commit: COMMIT, path: "programs/tax-amm", executable_sha256: HASH, run_url: `https://github.com/${VERIFIED_BUILDS.repository}/actions/runs/100`, verified_at: after!.finishedAt!.toISOString() }]]),
    );
  });

  it("keeps no source and names no verified build when the commit does not build the deployed bytes", async () => {
    const gh = fakeGitHub();
    const deps = { github: gh.github, readRecords: noRecords };
    await runVerifiedBuilds(client.db, deps, { leads: true });
    gh.finish(0, { built_sha256: "11".repeat(32), outcome: "mismatch" }, { files: [], left_out: 0 });
    expect(await runVerifiedBuilds(client.db, deps, { leads: false })).toMatchObject({ finished: [{ outcome: "mismatch" }] });
    const [row] = await client.db.select().from(verifiedBuilds);
    expect(row).toMatchObject({ status: "done", outcome: "mismatch", source: null });
    expect(await verifiedBuildOf(client.db, [{ program: TAX, deploySlot: SLOT }])).toEqual(new Map());
  });

  it("refuses a result that is for another request, version or program, and marks the build failed", async () => {
    const gh = fakeGitHub();
    const deps = { github: gh.github, readRecords: noRecords };
    await runVerifiedBuilds(client.db, deps, { leads: true });
    gh.finish(0, { deploy_slot: 1 });
    await runVerifiedBuilds(client.db, deps, { leads: false });
    const [row] = await client.db.select().from(verifiedBuilds);
    expect(row).toMatchObject({ status: "failed", outcome: null });
    expect(row!.detail).toMatch(/not this build's/);
  });

  it("marks a build failed when its run never appears, or ends with no result", async () => {
    const gh = fakeGitHub();
    let now = new Date("2026-12-08T05:00:00Z");
    const deps = { github: gh.github, readRecords: noRecords, now: () => now };
    await runVerifiedBuilds(client.db, deps, { leads: true });
    await client.db.update(verifiedBuilds).set({ requestedAt: now });
    now = new Date(now.getTime() + (VERIFIED_BUILDS.findRunWithinMinutes + 1) * 60_000);
    await runVerifiedBuilds(client.db, deps, { leads: false });
    expect((await client.db.select().from(verifiedBuilds))[0]).toMatchObject({ status: "failed", detail: expect.stringMatching(/never appeared/) });

    await seed(client.db);
    const again = fakeGitHub();
    await runVerifiedBuilds(client.db, { github: again.github, readRecords: noRecords }, { leads: true });
    again.runs.set(100, { status: "completed", conclusion: "cancelled", files: null });
    await runVerifiedBuilds(client.db, { github: again.github, readRecords: noRecords }, { leads: false });
    expect((await client.db.select().from(verifiedBuilds))[0]).toMatchObject({ status: "failed", detail: expect.stringMatching(/cancelled.*no verify-result/) });
  });

  it("runs at most VERIFIED_BUILDS.atOnce builds at a time, leaving the rest for a later run", async () => {
    const gh = fakeGitHub();
    const many = Array.from({ length: VERIFIED_BUILDS.atOnce + 1 }, (_, n) => ({ program: TAX, signer: AUTHORITY, version: "0.5.2", gitUrl: `https://github.com/x/r${n}`, commit: `abcdef${n}`, args: ["--library-name", "tax_amm"], deployedSlot: Number(SLOT) }));
    // The tax AMM's metadata and its upgrade authority's record, and the other strategy's metadata: three leads.
    const deps = { github: gh.github, readRecords: async () => many.slice(0, 1) };
    await client.db.update(programFacts).set({ upgradeAuthority: AUTHORITY });
    await client.db.update(metadataSnapshots).set({ status: "valid", document: metadata({ repository: REPO, commit: COMMIT, path: "programs/tax-amm" }) }).where(eq(metadataSnapshots.program, OTHER));
    await client.db.update(strategies).set({ metadataUri: "" }).where(eq(strategies.program, OTHER));
    const first = await runVerifiedBuilds(client.db, deps, { leads: true });
    expect(first.dispatched).toBe(Math.min(VERIFIED_BUILDS.atOnce, 3));
    expect(first.again).toBe(VERIFIED_BUILDS.atOnce < 3);
  });

  it("follows its running builds even when GitHub refuses a dispatch, and looks for the refused lead again", async () => {
    const gh = fakeGitHub();
    const deps = { github: gh.github, readRecords: noRecords };
    await runVerifiedBuilds(client.db, deps, { leads: true });
    gh.finish(0, {});
    // The other strategy gains a lead, whose dispatch GitHub refuses.
    await client.db.update(metadataSnapshots).set({ status: "valid", document: metadata({ repository: REPO, commit: "a".repeat(40), path: "programs/other" }) }).where(eq(metadataSnapshots.program, OTHER));
    await client.db.update(strategies).set({ metadataUri: "" }).where(eq(strategies.program, OTHER));
    const refusing = { ...deps, github: { ...gh.github, dispatch: async () => Promise.reject(new Error("dispatching verify-build.yml: 422 No ref found")) } };
    const out = await runVerifiedBuilds(client.db, refusing, { leads: true });
    expect(out).toMatchObject({ dispatched: 0, again: true, finished: [{ program: TAX, outcome: "match" }] });
    expect((await client.db.select().from(verifiedBuilds)).map((r) => r.program)).toEqual([TAX]);
  });

  it("leaves a build running when reading its run fails this time, and follows the others", async () => {
    const gh = fakeGitHub();
    await runVerifiedBuilds(client.db, { github: gh.github, readRecords: noRecords }, { leads: true });
    gh.start(0);
    const flaky = { ...gh.github, run: async () => Promise.reject(new Error("reading run 100: 502 Bad Gateway")) };
    expect(await runVerifiedBuilds(client.db, { github: flaky, readRecords: noRecords }, { leads: false })).toMatchObject({ running: 1, finished: [] });
    expect((await client.db.select().from(verifiedBuilds))[0]).toMatchObject({ status: "running" });
  });

  it("refuses a match whose deployed hash is not the one Aviary's ProgramData watch read of the version", async () => {
    const gh = fakeGitHub();
    await runVerifiedBuilds(client.db, { github: gh.github, readRecords: noRecords }, { leads: true });
    gh.finish(0, { built_sha256: "cc".repeat(32), onchain: { deploy_slot: Number(SLOT), sha256: "cc".repeat(32) } });
    await runVerifiedBuilds(client.db, { github: gh.github, readRecords: noRecords }, { leads: false });
    expect((await client.db.select().from(verifiedBuilds))[0]).toMatchObject({ status: "failed", detail: expect.stringMatching(/disagree/) });
    expect(await verifiedBuildOf(client.db, [{ program: TAX, deploySlot: SLOT }])).toEqual(new Map());
  });

  it("fails a build whose result is not JSON", async () => {
    const gh = fakeGitHub();
    await runVerifiedBuilds(client.db, { github: gh.github, readRecords: noRecords }, { leads: true });
    gh.runs.set(100, { status: "completed", conclusion: "success", files: new Map([["result.json", new TextEncoder().encode("{not json")]]) });
    await runVerifiedBuilds(client.db, { github: gh.github, readRecords: noRecords }, { leads: false });
    expect((await client.db.select().from(verifiedBuilds))[0]).toMatchObject({ status: "failed", detail: expect.stringMatching(/not a result Aviary reads/) });
  });

  it("asks to look again when the records could not be read", async () => {
    const gh = fakeGitHub();
    const out = await runVerifiedBuilds(client.db, { github: gh.github, readRecords: async () => Promise.reject(new Error("429")) }, { leads: true });
    expect(out).toMatchObject({ dispatched: 1, again: true });
  });
});
