// A verified build in the end-to-end tests (#128). The suite holds no GitHub token, so it dispatches no
// verify-build.yml: the global setup runs `terminal-api`'s scripts/seed-test-verified-build.ts on the
// suite's database, giving our tax AMM's current version the match its devnet deployment's metadata
// source gives (deployments/devnet.json), so its strategy page shows the verified build; every other
// strategy shows "Not verified: no build of its source matched". It runs before the explanations are seeded, since it
// changes the tax AMM's explainer key.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

/** Our tax AMM, whose current version the suite gives a verified build. */
export const VERIFIED_STRATEGY = "J4sA9oSJKgJukRid3ZzuYppHtUT8gu1psW57J9xonW9t";
export const VERIFIED_REPOSITORY = "https://github.com/imDev2023/testing-pipeline";
export const VERIFIED_PATH = "programs/tax-amm";
/** The tax AMM's deployed commit, as deployments/devnet.json records it. */
export const VERIFIED_COMMIT: string = JSON.parse(readFileSync(`${import.meta.dirname}/../../../deployments/devnet.json`, "utf8")).programs["tax-amm"].commit;
/** The run the seeded build names (scripts/seed-test-verified-build.ts, `TEST_RUN_ID`). */
export const VERIFIED_RUN_URL = "https://github.com/imDev2023/testing-pipeline/actions/runs/1";

export function seedVerifiedBuild(): void {
  execFileSync("pnpm", ["exec", "tsx", "scripts/seed-test-verified-build.ts", VERIFIED_STRATEGY, VERIFIED_REPOSITORY, VERIFIED_COMMIT, VERIFIED_PATH], {
    cwd: `${import.meta.dirname}/../../../apps/terminal-api`,
    env: process.env,
    stdio: "inherit",
  });
}
