// Verified builds (docs/spec/pipescope-architecture.md, Verified builds; PIPESCOPE-35, PIPESCOPE-280 to
// PIPESCOPE-284): a strategy version's source counts as evidence only when Aviary rebuilt it from a named
// repository and commit and got the deployed bytes. For each strategy's current version this finds its
// leads (its metadata's `source` with a commit, and the on-chain record its upgrade authority left with
// `solana-verify verify-from-repo`), dispatches `.github/workflows/verify-build.yml` once for each,
// follows the runs, and writes what the trusted compare job found. Only a match is a verified build:
// the facts panel names its repository and commit, and the explainer reads its source as S items.
//
// The `verifiedBuilds` job runs this every minute through the indexer (./indexer), which opens Postgres
// only when leads may have changed (a new version, a strategy, a metadata change, a deploy) or a build
// is running, so a quiet devnet never wakes the database for it.
import { getAddressDecoder } from "@solana/kit";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { metadataSnapshots, programFacts, programVersions, strategies, verifiedBuilds, type Db } from "terminal-db";
import { VERIFIED_BUILDS } from "./config";
import { GitHubError, type GitHubActions } from "./githubActions";
import { checkInputs } from "../verify-build/inputs.ts";
import { VerifyResult, VerifySource } from "./verifiedBuildResult";

/** An on-chain verification record, otter-verify's `BuildParams` account. */
export type VerifyRecord = { program: string; signer: string; version: string; gitUrl: string; commit: string; args: string[]; deployedSlot: number };

/** One lead for one strategy version: where its source may be, and how to build it. */
export type Lead = { program: string; deploySlot: bigint; lead: "metadata" | "record"; repository: string; commit: string; path: string; buildArgs: Record<string, string> };

/** What the verified build of a version is, as the API serves it (./contract, `VerifiedBuild`). */
export type VerifiedBuildFact = { repository: string; commit: string; path: string | null; executable_sha256: string; run_url: string; verified_at: string };

/**
 * Decodes otter-verify's `BuildParams` (an Anchor account): its discriminator, the program, the signer,
 * then the version, git URL and commit as strings, the build arguments as a list of strings and the
 * deployed slot; null for any other account.
 */
export function decodeVerifyRecord(data: Uint8Array): VerifyRecord | null {
  try {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const key = getAddressDecoder();
    let at = 8;
    const program = key.decode(data.subarray(at, (at += 32)));
    const signer = key.decode(data.subarray(at, (at += 32)));
    const text = () => {
      const length = view.getUint32(at, true);
      if (length > 1024 || at + 4 + length > data.length) throw new Error("not a string");
      const value = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(data.subarray(at + 4, at + 4 + length));
      at += 4 + length;
      return value;
    };
    const version = text();
    const gitUrl = text();
    const commit = text();
    const count = view.getUint32(at, true);
    at += 4;
    if (count > 32) return null;
    const args = Array.from({ length: count }, text);
    const deployedSlot = Number(view.getBigUint64(at, true));
    return { program, signer, version, gitUrl, commit, args, deployedSlot };
  } catch {
    return null;
  }
}

/** The build arguments of a record the workflow knows (verify-build/core.ts, `BuildArgs`); any other flag is left out. */
function buildArgsOf(args: string[]): Record<string, string> {
  const known: Record<string, string> = { "--library-name": "library_name", "--mount-path": "mount_path", "--arch": "arch", "--base-image": "base_image", "--workspace-path": "workspace_path" };
  const out: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    const [flag, inline] = args[i]!.split(/=(.*)/s, 2) as [string, string | undefined];
    const name = known[flag];
    if (!name) continue;
    const value = inline ?? args[++i];
    if (value !== undefined) out[name] = value;
  }
  return out;
}

const sameRepository = (a: string, b: string) => a.toLowerCase().replace(/(\.git)?\/*$/, "") === b.toLowerCase().replace(/(\.git)?\/*$/, "");
const sameCommit = (a: string, b: string) => a.startsWith(b) || b.startsWith(a);

/** The records otter-verify holds for a program, read with one `getProgramAccounts` filtered by the program's address. */
export const rpcRecords =
  (rpcUrl: string) =>
  async (program: string): Promise<VerifyRecord[]> => {
    const response = await fetch(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getProgramAccounts", params: [VERIFIED_BUILDS.verifyProgram, { encoding: "base64", commitment: "confirmed", filters: [{ memcmp: { offset: 8, bytes: program } }] }] }),
    });
    const body = (await response.json().catch(() => null)) as { result?: { account: { data: [string, string] } }[]; error?: { message: string } } | null;
    if (!response.ok || !body?.result) throw new Error(`reading otter-verify's records failed: ${response.status} ${body?.error?.message ?? ""}`.trim());
    return body.result.map((r) => decodeVerifyRecord(new Uint8Array(Buffer.from(r.account.data[0], "base64")))).filter((r): r is VerifyRecord => r !== null && r.program === program);
  };

/**
 * Every strategy's current version's leads: its metadata's `source` when the metadata as last fetched
 * from its current link is valid and names a repository and a commit, and the record its upgrade
 * authority left on chain, unless it names the same repository and commit. Records that could not be
 * read are reported, so the job looks again.
 */
export async function leadsOf(db: Db, { readRecords }: { readRecords: (program: string) => Promise<VerifyRecord[]> }, failed: string[] = []): Promise<Lead[]> {
  const versions = await db
    .selectDistinctOn([programVersions.program], { program: programVersions.program, deploySlot: programVersions.deploySlot })
    .from(programVersions)
    .innerJoin(strategies, eq(strategies.program, programVersions.program))
    .where(eq(programVersions.role, "strategy"))
    .orderBy(programVersions.program, desc(programVersions.deploySlot));
  if (!versions.length) return [];
  const programs = versions.map((v) => v.program);
  const [snapshots, facts, uris] = await Promise.all([
    db.selectDistinctOn([metadataSnapshots.program], { program: metadataSnapshots.program, uri: metadataSnapshots.uri, status: metadataSnapshots.status, document: metadataSnapshots.document }).from(metadataSnapshots).where(inArray(metadataSnapshots.program, programs)).orderBy(metadataSnapshots.program, desc(metadataSnapshots.id)),
    db.select({ program: programFacts.program, upgradeAuthority: programFacts.upgradeAuthority }).from(programFacts).where(inArray(programFacts.program, programs)),
    db.select({ program: strategies.program, metadataUri: strategies.metadataUri, registeredAt: strategies.registeredAt }).from(strategies).where(inArray(strategies.program, programs)),
  ]);
  const order = new Map(uris.sort((a, b) => b.registeredAt.getTime() - a.registeredAt.getTime()).map((s, i) => [s.program, i]));
  const leads: Lead[] = [];
  for (const { program, deploySlot } of [...versions].sort((a, b) => order.get(a.program)! - order.get(b.program)!)) {
    const own: Lead[] = [];
    const snapshot = snapshots.find((s) => s.program === program);
    const uri = uris.find((s) => s.program === program)!.metadataUri;
    const source = snapshot?.status === "valid" && snapshot.uri === uri ? (snapshot.document as { source?: { repository?: unknown; commit?: unknown; path?: unknown } } | null)?.source : undefined;
    if (source && typeof source.repository === "string" && typeof source.commit === "string" && source.commit) {
      own.push({ program, deploySlot, lead: "metadata", repository: source.repository, commit: source.commit, path: typeof source.path === "string" ? source.path : "", buildArgs: {} });
    }
    const authority = facts.find((f) => f.program === program)?.upgradeAuthority;
    if (authority) {
      try {
        const record = (await readRecords(program)).find((r) => r.signer === authority);
        if (record && !own.some((l) => sameRepository(l.repository, record.gitUrl) && sameCommit(l.commit, record.commit))) {
          own.push({ program, deploySlot, lead: "record", repository: record.gitUrl, commit: record.commit, path: "", buildArgs: buildArgsOf(record.args) });
        }
      } catch (e) {
        console.error(`verified builds: ${program}'s on-chain records could not be read: ${e instanceof Error ? e.message : String(e)}`);
        failed.push(program);
      }
    }
    for (const lead of own) {
      // A lead the workflow would refuse is never dispatched: it would spend a run only to be refused.
      const why = refusalOf(lead);
      if (why) console.error(`verified builds: ${program}'s ${lead.lead} lead is not built: ${why}`);
      else leads.push(lead);
    }
  }
  return leads;
}

/** Why the workflow would refuse a lead (verify-build/inputs.ts, the checks its jobs make), or null. */
function refusalOf(lead: Lead): string | null {
  try {
    checkInputs({ REQUEST: "00000000-check", PROGRAM: lead.program, DEPLOY_SLOT: String(lead.deploySlot), REPOSITORY: lead.repository, COMMIT: lead.commit, PATH_IN_REPO: lead.path, BUILD_ARGS: Object.keys(lead.buildArgs).length ? JSON.stringify(lead.buildArgs) : "" });
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

const isRunning = sql`${verifiedBuilds.status} in ('dispatched', 'running')`;

/** Outcomes a later attempt may get past: the build failed (as a Docker build can, now and then), or the commit or devnet was unavailable. */
const RETRYABLE = ["build-failed", "unavailable"];

/**
 * Dispatches the leads not yet requested, and again those whose last attempt failed for a reason a later
 * one may get past, `VERIFIED_BUILDS.retryAfterMinutes` after it and at most `VERIFIED_BUILDS.attempts`
 * times; at most `VERIFIED_BUILDS.atOnce` run at once. Says how many it sent, how many are left, and why
 * GitHub refused a dispatch, which stops the rest until the next look. A dispatch whose answer never
 * came keeps its row, since GitHub may have started the run: following it finds out.
 */
async function dispatchLeads(db: Db, github: GitHubActions, leads: Lead[], newRequest: () => string, now: () => Date): Promise<{ dispatched: number; left: number; refused: string | null }> {
  const rows = leads.length
    ? await db
        .select({ id: verifiedBuilds.id, program: verifiedBuilds.program, deploySlot: verifiedBuilds.deploySlot, repository: verifiedBuilds.repository, leadCommit: verifiedBuilds.leadCommit, path: verifiedBuilds.path, status: verifiedBuilds.status, outcome: verifiedBuilds.outcome, attempts: verifiedBuilds.attempts, finishedAt: verifiedBuilds.finishedAt })
        .from(verifiedBuilds)
        .where(inArray(verifiedBuilds.program, [...new Set(leads.map((l) => l.program))]))
    : [];
  const rowOf = (l: Lead) => rows.find((k) => k.program === l.program && k.deploySlot === l.deploySlot && k.repository === l.repository && k.leadCommit === l.commit && k.path === l.path);
  const retryable = (row: (typeof rows)[number]) =>
    (row.status === "failed" || (row.status === "done" && RETRYABLE.includes(row.outcome ?? ""))) &&
    row.attempts < VERIFIED_BUILDS.attempts &&
    row.finishedAt !== null &&
    now().getTime() - row.finishedAt.getTime() >= VERIFIED_BUILDS.retryAfterMinutes * MINUTE;
  const due = leads.filter((l) => {
    const row = rowOf(l);
    return !row || retryable(row);
  });
  const [{ running } = { running: 0 }] = await db.select({ running: sql<number>`count(*)::int` }).from(verifiedBuilds).where(isRunning);
  let slots = VERIFIED_BUILDS.atOnce - running;
  let dispatched = 0;
  for (const lead of due) {
    if (slots <= 0) break;
    const request = newRequest();
    const earlier = rowOf(lead);
    // Recorded first, so a run is never started without its row.
    const [row] = earlier
      ? await db
          .update(verifiedBuilds)
          .set({ request, status: "dispatched", attempts: sql`${verifiedBuilds.attempts} + 1`, runId: null, outcome: null, commit: null, builtSha256: null, onchainSha256: null, detail: null, source: null, requestedAt: now(), finishedAt: null })
          .where(and(eq(verifiedBuilds.id, earlier.id), sql`${verifiedBuilds.status} in ('failed', 'done')`))
          .returning({ id: verifiedBuilds.id })
      : await db
          .insert(verifiedBuilds)
          .values({ program: lead.program, deploySlot: lead.deploySlot, lead: lead.lead, repository: lead.repository, leadCommit: lead.commit, path: lead.path, buildArgs: lead.buildArgs, request, status: "dispatched", requestedAt: now() })
          .onConflictDoNothing()
          .returning({ id: verifiedBuilds.id });
    if (!row) continue;
    try {
      const { runId } = await github.dispatch({
        request,
        program: lead.program,
        deploy_slot: String(lead.deploySlot),
        repository: lead.repository,
        commit: lead.commit,
        path: lead.path,
        build_args: Object.keys(lead.buildArgs).length ? JSON.stringify(lead.buildArgs) : "",
      });
      if (runId !== null) await db.update(verifiedBuilds).set({ runId: BigInt(runId), status: "running" }).where(eq(verifiedBuilds.id, row.id));
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      // GitHub refused it (a 4xx): no run started. A first attempt's row goes, to be dispatched on the
      // next look; a later attempt's counts, as a failed one. Any other failure keeps the row dispatched.
      if (e instanceof GitHubError && e.status >= 400 && e.status < 500) {
        if (earlier) await db.update(verifiedBuilds).set({ status: "failed", detail: `GitHub refused the dispatch: ${why}`, finishedAt: now() }).where(eq(verifiedBuilds.id, row.id));
        else await db.delete(verifiedBuilds).where(eq(verifiedBuilds.id, row.id));
        return { dispatched, left: due.length - dispatched, refused: why };
      }
      console.error(`verified builds: no answer to the dispatch of build ${row.id}, which is followed to find whether its run started: ${why}`);
    }
    slots--;
    dispatched++;
  }
  return { dispatched, left: due.length - dispatched, refused: null };
}

const MINUTE = 60_000;

/** Follows every running build: finds its run, and once the run is done reads its result and writes it. */
async function followBuilds(db: Db, github: GitHubActions, now: () => Date): Promise<{ finished: { program: string; deploySlot: bigint; outcome: string }[]; running: number }> {
  const rows = await db.select().from(verifiedBuilds).where(isRunning);
  const finished: { program: string; deploySlot: bigint; outcome: string }[] = [];
  let still = 0;
  const fail = async (id: bigint, detail: string) => {
    await db.update(verifiedBuilds).set({ status: "failed", detail, finishedAt: now() }).where(eq(verifiedBuilds.id, id));
    console.error(`verified builds: build ${id} failed: ${detail}`);
  };
  for (const row of rows) {
    try {
      if (await followOne(row)) still++;
    } catch (e) {
      // GitHub unreachable for this build, or answering oddly: it is looked at again on the next run,
      // until the run's time is up, so a build that can never be followed does not hold its slot for good.
      const why = e instanceof Error ? e.message : String(e);
      if (now().getTime() - row.requestedAt.getTime() > VERIFIED_BUILDS.runLimitMinutes * MINUTE) await fail(row.id, `it could not be followed within ${VERIFIED_BUILDS.runLimitMinutes} minutes of the dispatch: ${why}`);
      else {
        console.error(`verified builds: following build ${row.id} failed this time: ${why}`);
        still++;
      }
    }
  }
  return { finished, running: still };

  /** Follows one build; says whether it is still running. */
  async function followOne(row: typeof rows[number]): Promise<boolean> {
    let runId = row.runId;
    if (runId === null) {
      // GitHub lists a run a little after the dispatch, and its clock may differ from ours by a little.
      const run = await github.findRun(row.request, new Date(row.requestedAt.getTime() - 5 * MINUTE));
      if (!run) {
        if (now().getTime() - row.requestedAt.getTime() <= VERIFIED_BUILDS.findRunWithinMinutes * MINUTE) return true;
        await fail(row.id, `its run never appeared within ${VERIFIED_BUILDS.findRunWithinMinutes} minutes of the dispatch`);
        return false;
      }
      runId = BigInt(run.id);
      await db.update(verifiedBuilds).set({ runId, status: "running" }).where(eq(verifiedBuilds.id, row.id));
    }
    const run = await github.run(Number(runId));
    if (run.status !== "completed") {
      if (now().getTime() - row.requestedAt.getTime() <= VERIFIED_BUILDS.runLimitMinutes * MINUTE) return true;
      await fail(row.id, `its run had not finished ${VERIFIED_BUILDS.runLimitMinutes} minutes after the dispatch`);
      return false;
    }
    const files = await github.artifact(Number(runId), VERIFIED_BUILDS.result);
    const resultBytes = files?.get("result.json");
    if (!resultBytes) {
      await fail(row.id, `its run ended ${run.conclusion ?? "without a conclusion"} with no ${VERIFIED_BUILDS.result} artifact`);
      return false;
    }
    const parsed = VerifyResult.safeParse(json(resultBytes));
    if (!parsed.success) {
      await fail(row.id, `its ${VERIFIED_BUILDS.result} is not a result Aviary reads`);
      return false;
    }
    const result = parsed.data;
    // The workflow refused the inputs before it knew the request: its result says why.
    if (result.outcome === "refused" && result.request === "") {
      await fail(row.id, `the workflow refused the lead: ${result.detail ?? "no reason given"}`);
      return false;
    }
    if (result.request !== row.request || result.program !== row.program || BigInt(result.deploy_slot) !== row.deploySlot || result.repository !== row.repository) {
      await fail(row.id, `its ${VERIFIED_BUILDS.result} is not this build's (request, program, version or repository differ)`);
      return false;
    }
    if (result.outcome === "match") {
      // A match must say so in its own figures, and agree with the hash Aviary's ProgramData watch read of this version.
      const [own] = await db.select({ sha: programVersions.executableSha256 }).from(programVersions).where(and(eq(programVersions.program, row.program), eq(programVersions.deploySlot, row.deploySlot)));
      if (!result.onchain || result.built_sha256 !== result.onchain.sha256 || BigInt(result.onchain.deploy_slot) !== row.deploySlot || (own?.sha && own.sha !== result.onchain.sha256)) {
        await fail(row.id, `its ${VERIFIED_BUILDS.result} calls it a match, but its hashes or slot disagree with each other or with the hash Aviary read of this version`);
        return false;
      }
    }
    let source: VerifySource | null = null;
    if (result.outcome === "match") {
      const sourceBytes = files!.get("source.json");
      const read = sourceBytes ? VerifySource.safeParse(json(sourceBytes)) : null;
      source = read?.success ? read.data : { files: [], left_out: 0 };
    }
    await db
      .update(verifiedBuilds)
      .set({ status: "done", outcome: result.outcome, commit: result.commit, builtSha256: result.built_sha256, onchainSha256: result.onchain?.sha256 ?? null, detail: result.detail, source, finishedAt: now() })
      .where(eq(verifiedBuilds.id, row.id));
    finished.push({ program: row.program, deploySlot: row.deploySlot, outcome: result.outcome });
    return false;
  }
}

/** A file of the artifact as JSON, or undefined when it is not JSON (which the schema then refuses). */
function json(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return undefined;
  }
}

/**
 * One run of the `verifiedBuilds` job: with `leads`, every strategy's leads are found and those not yet
 * requested are dispatched; then every running build is followed. `again` says the leads must be
 * looked for on the next run too (records that could not be read, or leads waiting for a free slot).
 */
export async function runVerifiedBuilds(
  db: Db,
  { github, readRecords, now = () => new Date(), newRequest = () => crypto.randomUUID() }: { github: GitHubActions; readRecords: (program: string) => Promise<VerifyRecord[]>; now?: () => Date; newRequest?: () => string },
  { leads: look }: { leads: boolean },
): Promise<{ dispatched: number; finished: { program: string; deploySlot: bigint; outcome: string }[]; running: number; again: boolean }> {
  let dispatched = 0;
  let again = false;
  if (look) {
    const failed: string[] = [];
    const leads = await leadsOf(db, { readRecords }, failed);
    const sent = await dispatchLeads(db, github, leads, newRequest, now);
    dispatched = sent.dispatched;
    again = sent.left > 0 || failed.length > 0;
    if (sent.refused) console.error(`verified builds: GitHub refused a dispatch, so ${sent.left} leads wait for the next look: ${sent.refused}`);
  }
  const followed = await followBuilds(db, github, now);
  return { dispatched, finished: followed.finished, running: followed.running, again };
}

/** The verified build of each given version: the match of its earliest finished lead, a metadata lead first. */
export async function verifiedBuildOf(db: Db, versions: { program: string; deploySlot: bigint }[]): Promise<Map<string, VerifiedBuildFact>> {
  if (!versions.length) return new Map();
  const rows = await db
    .select({ program: verifiedBuilds.program, deploySlot: verifiedBuilds.deploySlot, lead: verifiedBuilds.lead, repository: verifiedBuilds.repository, commit: verifiedBuilds.commit, path: verifiedBuilds.path, builtSha256: verifiedBuilds.builtSha256, runId: verifiedBuilds.runId, finishedAt: verifiedBuilds.finishedAt })
    .from(verifiedBuilds)
    .where(and(inArray(verifiedBuilds.program, versions.map((v) => v.program)), eq(verifiedBuilds.outcome, "match")))
    .orderBy(sql`${verifiedBuilds.lead} = 'metadata' desc`, verifiedBuilds.finishedAt);
  const out = new Map<string, VerifiedBuildFact>();
  for (const v of versions) {
    const row = rows.find((r) => r.program === v.program && r.deploySlot === v.deploySlot);
    if (!row || !row.commit || !row.builtSha256 || !row.finishedAt || row.runId === null) continue;
    out.set(v.program, {
      repository: row.repository,
      commit: row.commit,
      path: row.path || null,
      executable_sha256: row.builtSha256,
      run_url: `https://github.com/${VERIFIED_BUILDS.repository}/actions/runs/${row.runId}`,
      verified_at: row.finishedAt.toISOString(),
    });
  }
  return out;
}

/**
 * The verified build of a version, for the explainer's key and its F item: where its source is and what
 * the build gave, read without the sources, which a key never needs (Neon's transfer, #279).
 */
export async function verifiedSourceOf(db: Db, program: string, deploySlot: bigint): Promise<{ id: bigint; repository: string; commit: string; executableSha256: string } | null> {
  const [row] = await db
    .select({ id: verifiedBuilds.id, repository: verifiedBuilds.repository, commit: verifiedBuilds.commit, builtSha256: verifiedBuilds.builtSha256 })
    .from(verifiedBuilds)
    .where(and(eq(verifiedBuilds.program, program), eq(verifiedBuilds.deploySlot, deploySlot), eq(verifiedBuilds.outcome, "match")))
    .orderBy(sql`${verifiedBuilds.lead} = 'metadata' desc`, verifiedBuilds.finishedAt)
    .limit(1);
  if (!row?.commit || !row.builtSha256) return null;
  return { id: row.id, repository: row.repository, commit: row.commit, executableSha256: row.builtSha256 };
}

/** The program's sources a verified build kept, for the S items of a new key's evidence. */
export async function verifiedSourceFiles(db: Db, id: bigint): Promise<{ path: string; text: string }[]> {
  const [row] = await db.select({ source: verifiedBuilds.source }).from(verifiedBuilds).where(eq(verifiedBuilds.id, id));
  return (row?.source as VerifySource | null)?.files ?? [];
}
