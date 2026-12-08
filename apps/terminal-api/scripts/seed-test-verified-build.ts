// `tsx scripts/seed-test-verified-build.ts <program> <repository> <commit> <path>`: a verified build for
// Aviary's end-to-end tests only (#128; tests/terminal-e2e/src/verifiedBuild.ts runs it on the suite's
// own database, DATABASE_URL). The suite dispatches no workflow (it holds no GitHub token), so this
// writes the strategy's current version a matched build as the `verifiedBuilds` job writes one after
// verify-build.yml's compare job found the deployed bytes, with the program's sources read from this
// checkout's `<path>/src`, so its pages show the verified build and its explainer key carries S items.
// Run before the explanations are seeded, whose keys it changes. It never runs against a deployment.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import { and, desc, eq } from "drizzle-orm";
import { createDb, programVersions, verifiedBuilds } from "terminal-db";

/** The run id the seeded build names: no run of the real workflow, so its link reads as a test's. */
export const TEST_RUN_ID = 1n;

const [program, repository, commit, path] = process.argv.slice(2);
if (!program || !repository || !commit || !path) {
  console.error("Usage: tsx scripts/seed-test-verified-build.ts <program> <repository> <commit> <path>, with DATABASE_URL naming the database.");
  process.exit(2);
}
const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");

const root = join(import.meta.dirname, "..", "..", "..");
const files: { path: string; text: string }[] = [];
const walk = (dir: string) => {
  for (const name of readdirSync(join(root, dir)).sort()) {
    const child = posix.join(dir, name);
    if (statSync(join(root, child)).isDirectory()) walk(child);
    else if (name.endsWith(".rs")) files.push({ path: child, text: readFileSync(join(root, child), "utf8") });
  }
};
walk(posix.join(path, "src"));

const { db, close } = createDb(url);
try {
  const [version] = await db
    .select({ deploySlot: programVersions.deploySlot, executableSha256: programVersions.executableSha256 })
    .from(programVersions)
    .where(and(eq(programVersions.program, program), eq(programVersions.role, "strategy")))
    .orderBy(desc(programVersions.deploySlot))
    .limit(1);
  if (!version?.executableSha256) throw new Error(`${program} has no current version with its bytes read yet`);
  await db
    .insert(verifiedBuilds)
    .values({
      program,
      deploySlot: version.deploySlot,
      lead: "metadata",
      repository,
      leadCommit: commit,
      path,
      buildArgs: {},
      request: `e2e-${program}-${version.deploySlot}`,
      runId: TEST_RUN_ID,
      status: "done",
      outcome: "match",
      commit,
      builtSha256: version.executableSha256,
      onchainSha256: version.executableSha256,
      source: { files, left_out: 0 },
      finishedAt: new Date(),
    })
    .onConflictDoNothing();
  console.log(`seeded a verified build of ${program} at slot ${version.deploySlot} from ${repository} at ${commit} (${files.length} source files)`);
} finally {
  await close();
}
