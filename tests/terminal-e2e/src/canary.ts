// Canary's results in the end-to-end tests (#125). The suite's API runs without Canary's container
// (playwright.config.ts), so the pages' Canary parts are drawn from real records: every latest result
// of six devnet markets (fixtures/canary-records.json), stored as the `CanaryRun` objects store them,
// each only under the strategy version it was run on. The records move with the recorded fixtures:
// the outside builder's, the tax demo's and the sniper's are from Canary's sweep of 2026-11-23, the
// stranded and refusing bonding-curve markets' from its run of 2026-11-27 on the curve's version of
// slot 525,970,041, whose upgrade on 2026-11-25 stranded every older market of the curve (#75), and
// Counterflow's wrapped SOL market's from #259's run of 2026-11-29 on Counterflow's version of slot
// 526,768,600, whose results are traded against X and BEAR, so their captions name both. The tax demo's
// set also holds the market's `authority_acts` result from Canary 0.6.0's run of 2026-12-08 with the
// tax AMM's IDL (#355), on the same version, for the If an authority acts part.
// The API's and the web's own tests keep the 2026-11-23 sweep as it was (apps/terminal-api/test/
// fixtures/canary-records.json), with the same authority_acts result added, since they read no chain.
//
// On the recorded fixtures every one of those versions is the market's strategy's current version, so
// a market whose version differs means the recording moved on: take the records again from a sweep of
// the new recording's moment. On live devnet a strategy upgraded since is skipped, and says so, and a
// market that already has results of its own, as on a local run with Canary's container, keeps them.
//
// The curve's upgrade stranded the only markets whose buyer could not sell back (the sweeps of
// 2026-11-23 and 2026-11-24 found no other), so no page here shows the trade box's exit-test notice: the
// market page reads Canary on the server, where no test can stand in for the API's answer. The notice is
// covered by the web's own tests (test/canary.test.tsx, test/trade.test.ts), the API's wording of it
// by test/canary-pages.test.ts, and the page itself by src/canary-devnet.spec.ts whenever devnet has one.
import { readFileSync } from "node:fs";
import { address } from "@solana/kit";
import { attestationAddress, attestationIdentity, expiryOf } from "terminal-attestations";
import { createDb, finishCanaryRun, programVersions, readCanaryAttestation, readCanaryCurrent, readCanaryLatest, startCanaryRun, storeCanaryAttestation, storeCanaryMarket, type CanaryRecord } from "terminal-db";
import { desc, eq } from "drizzle-orm";
import { RPC_MODE } from "./target";

const RECORDS = JSON.parse(readFileSync(`${import.meta.dirname}/../fixtures/canary-records.json`, "utf8")) as Record<string, CanaryRecord[]>;

/** The six markets, by what each shows. */
export const CANARY_MARKETS = Object.fromEntries(Object.entries(RECORDS).map(([label, records]) => [label, records[0]!.market])) as Record<
  "outside_builder" | "stranded" | "refusing" | "tax_demo" | "sniper" | "counterflow",
  string
>;
/** The bonding curve's strategy, two of whose markets above are stranded and refusing. */
export const CANARY_CURVE_STRATEGY = RECORDS.refusing![0]!.strategy!;
/** The tax AMM, whose demo market above also holds its real `authority_acts` result of 2026-12-08 (#355). */
export const CANARY_TAX_STRATEGY = RECORDS.tax_demo![0]!.strategy!;

/** The operator wallet whose credential Canary's attestations are under (apps/terminal-api/wrangler.jsonc, `CANARY_OPERATOR`). */
const CANARY_OPERATOR = address("9rYtQM57An5FRiVMkE5aZVRMtq5i1uwN3iiAEjRoywCt");

/**
 * The attestation the tax demo market's records would have (#318): at the address the market and its
 * version give, as the `CanaryRun` object records a confirmed write, so the market page links it. The
 * transaction is a stand-in, since no test reads it.
 */
async function seedAttestation(db: ReturnType<typeof createDb>["db"], version: { program: string; deploySlot: bigint }, records: CanaryRecord[]): Promise<void> {
  const first = records[0]!;
  if (await readCanaryAttestation(db, { market: first.market, version })) return;
  const identity = await attestationIdentity(CANARY_OPERATOR);
  const at = await taxDemoAttestation();
  await storeCanaryAttestation(db, {
    market: first.market,
    version,
    address: at,
    credential: identity.credential,
    schema: identity.schema,
    runSlot: BigInt(first.slot),
    runAt: new Date(first.run_at * 1000),
    signature: "1".repeat(88),
    writtenSlot: BigInt(first.slot) + 40n,
    expiresAt: new Date(Number(expiryOf(BigInt(first.run_at))) * 1000),
  });
}

/** The address of the tax demo market's attestation under the version its records were run on. */
export async function taxDemoAttestation(): Promise<string> {
  const first = RECORDS.tax_demo![0]!;
  const identity = await attestationIdentity(CANARY_OPERATOR);
  return (await attestationAddress(identity, { market: address(first.market), strategy: address(first.strategy!), strategySha256: first.strategy_version.executable_sha256! })).address;
}

type Db = ReturnType<typeof createDb>["db"];

/** The deploy slot of a strategy's current version as the run's database holds it, or null when none is recorded. */
async function currentDeploySlot(db: Db, program: string): Promise<bigint | null> {
  const [current] = await db.select({ deploySlot: programVersions.deploySlot }).from(programVersions).where(eq(programVersions.program, program)).orderBy(desc(programVersions.deploySlot)).limit(1);
  return current?.deploySlot ?? null;
}

/** Why a label's records cannot be stored: their strategy's current version is not the one they were run on; null when it is. */
function staleWhy(label: string, records: CanaryRecord[], current: bigint | null): string | null {
  const first = records[0]!;
  if (current === BigInt(first.strategy_version.deploy_slot!)) return null;
  return `Canary's ${label} records (${first.market}) were run on version ${first.strategy_version.deploy_slot} of ${first.strategy}, and its current version here is ${current ?? "not recorded"}`;
}

/**
 * Why a market's page has none of the seeded records to check on this run, or null when it has them. On
 * live devnet a strategy upgraded since its records were taken (as Counterflow was on 2026-12-08) has
 * none seeded, so its page shows Canary pending and its test skips, even when Canary's own container
 * ran it since, since the tests check what the records hold. A strategy still on the records' version
 * was seeded, so the database must hold results under that version, as the page reads them (#365): one
 * that holds none is a seeding bug, which fails the test rather than skip it.
 */
export async function canaryRecordsStale(label: keyof typeof CANARY_MARKETS): Promise<string | null> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const { db, close } = createDb(url);
  try {
    const records = RECORDS[label]!;
    const first = records[0]!;
    const stale = staleWhy(label, records, await currentDeploySlot(db, first.strategy!));
    if (stale !== null) return stale;
    if (!(await readCanaryCurrent(db, { markets: [first.market] })).length) throw new Error(`Canary's ${label} records (${first.market}) were run on its strategy's current version, but none is stored under it: the global setup's seeding failed`);
    return null;
  } finally {
    await close();
  }
}

/** Stores the records of each market whose strategy's current version is the one they were run on. */
export async function seedCanaryResults(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const { db, close } = createDb(url);
  try {
    for (const [label, records] of Object.entries(RECORDS)) {
      const first = records[0]!;
      const current = await currentDeploySlot(db, first.strategy!);
      const why = staleWhy(label, records, current);
      if (why !== null || current === null) {
        if (RPC_MODE === "fixtures") throw new Error(`${why}: take the records again from a sweep at the recording's moment.`);
        console.warn(`${why}: not seeded.`);
        continue;
      }
      const version = { program: first.strategy!, deploySlot: current };
      // A market Canary has already run under this version (a live run with the container) keeps its own results.
      if ((await readCanaryLatest(db, { market: first.market, version })).length) continue;
      const runId = await startCanaryRun(db, { version, trigger: "sweep", delayMs: 0, markets: [first.market] });
      // A record already stored (a database reused from an earlier run) is skipped by its id.
      await storeCanaryMarket(db, { runId, version, market: first.market, records, notes: ["seeded by the end-to-end tests"], rounds: 1, rpcRequests: 0, containerMs: 0 });
      await finishCanaryRun(db, runId);
      if (label === "tax_demo") await seedAttestation(db, version, records);
    }
  } finally {
    await close();
  }
}
