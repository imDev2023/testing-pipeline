// The guide's screenshot run shoots only a deployment that serves this checkout's pages (src/guideTarget.ts, #402),
// read here from a throwaway repository laid out as this one, since CI checks out one commit. `pnpm --filter terminal-e2e test`.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { deployedCommit, pagesChangedSince } from "./guideTarget.ts";

let repo = "";
const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
/** Writes each file and commits them, returning the commit's short id, as a deployment's tag names it. */
const commit = (files: Record<string, string>) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
  git("add", "-A");
  git("-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-q", "-m", Object.keys(files).join(" "));
  return git("rev-parse", "--short=12", "HEAD");
};

let deployed = "";
before(() => {
  repo = mkdtempSync(join(tmpdir(), "guide-target-"));
  git("init", "-q");
  const manifest = (name: string, uses: string[] = []) => JSON.stringify({ name, dependencies: Object.fromEntries(uses.map((u) => [u, "workspace:*"])) });
  deployed = commit({
    "pnpm-workspace.yaml": "packages:\n  - programs/*/scripts\n  - packages/*\n  - apps/*\n  - tests/*\n\ncatalog:\n  \"@pipeline-sol/sdk\": 0.5.0\n",
    "pnpm-lock.yaml": "the lock",
    "apps/terminal-web/package.json": manifest("terminal-web", ["terminal-api", "terminal-explainer"]),
    "apps/terminal-web/src/Market.tsx": "the market page",
    "apps/terminal-api/package.json": manifest("terminal-api", ["terminal-indexer"]),
    "apps/terminal-api/src/index.ts": "the API",
    "apps/keeper/package.json": manifest("keeper", ["keeper-jobs"]),
    "apps/keeper/src/run.ts": "the keeper runner",
    "packages/terminal-explainer/package.json": manifest("terminal-explainer"),
    "packages/terminal-explainer/src/render.ts": "an explanation's words",
    "packages/terminal-indexer/package.json": manifest("terminal-indexer", ["tax-amm-scripts"]),
    "packages/terminal-indexer/src/launches.ts": "the indexer",
    "packages/keeper-jobs/package.json": manifest("keeper-jobs"),
    "packages/keeper-jobs/src/jobs.ts": "keeper jobs",
    "programs/tax-amm/scripts/package.json": manifest("tax-amm-scripts"),
    "programs/tax-amm/scripts/src/client.ts": "the tax AMM's client",
    "programs/tax-amm/src/lib.rs": "the tax AMM",
    "crates/canary/src/hooks.rs": "Canary",
    "docs/spec/screens.md": "the spec",
  });
});
after(() => rmSync(repo, { recursive: true, force: true }));

describe("the pages a checkout serves beyond a deployed commit", () => {
  it("are none when only programs, docs, demos, tests and apps neither Worker bundles changed since", () => {
    commit({
      "programs/tax-amm/src/lib.rs": "the tax AMM, hardened",
      "docs/spec/screens.md": "the spec, changed",
      "tests/terminal-e2e/demo/ubc-launch.ts": "a demo",
      "apps/keeper/src/run.ts": "the keeper runner, changed",
      "packages/keeper-jobs/src/jobs.ts": "keeper jobs, changed",
      "crates/canary/tests/hooks.rs": "Canary's tests",
      "packages/terminal-indexer/test/launches.test.ts": "an indexer test",
    });
    assert.deepEqual(pagesChangedSince(deployed, "HEAD", repo), []);
    assert.deepEqual(pagesChangedSince(deployed, undefined, repo), []);
  });

  // #418's review: #408 moved the SDK's pin and the indexer, and Canary's sentences come from crates/, after hosted's 12fbd84.
  it("name what either Worker bundles beyond its own folder: the workspace packages it depends on however deep, the SDK's pin and lock, and Canary's image", () => {
    const head = commit({ "apps/terminal-web/src/Market.tsx": "the market page, again" });
    commit({
      "packages/terminal-explainer/src/render.ts": "an explanation's words, changed",
      "programs/tax-amm/scripts/src/client.ts": "the tax AMM's client, changed",
      "pnpm-workspace.yaml": "packages:\n  - programs/*/scripts\n  - packages/*\n  - apps/*\n  - tests/*\n\ncatalog:\n  \"@pipeline-sol/sdk\": 0.5.1\n",
      "pnpm-lock.yaml": "the lock, moved",
      "crates/canary/src/hooks.rs": "Canary, every transfer's hook accounts",
    });
    assert.deepEqual(pagesChangedSince(head, "HEAD", repo), [
      "crates/canary/src/hooks.rs",
      "packages/terminal-explainer/src/render.ts",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "programs/tax-amm/scripts/src/client.ts",
    ]);
  });

  it("leave out the guide's own shots and their sizes, which the run itself writes, and the apps' own tests, which no page serves", () => {
    const before = git("rev-parse", "--short=12", "HEAD");
    commit({
      "apps/terminal-web/public/guide/trade-light.webp": "a shot",
      "apps/terminal-web/src/content/guide-shots.ts": "their sizes",
      "apps/terminal-web/test/market.test.tsx": "a web test",
      "apps/terminal-api/test/fees.test.ts": "an API test",
    });
    assert.deepEqual(pagesChangedSince(before, "HEAD", repo), []);
  });

  it("name each web app and API file changed since, as #398's market page", () => {
    const before = git("rev-parse", "--short=12", "HEAD");
    commit({ "apps/terminal-web/src/Market.tsx": "the market page, its trade box beside the stats", "apps/terminal-api/src/index.ts": "the API, a fee total" });
    assert.deepEqual(pagesChangedSince(before, "HEAD", repo), ["apps/terminal-api/src/index.ts", "apps/terminal-web/src/Market.tsx"]);
  });

  it("count a page edited and not yet committed, as the working tree the local shots are taken from", () => {
    const head = commit({ "apps/terminal-web/src/Market.tsx": "the market page as deployed" });
    writeFileSync(join(repo, "apps/terminal-web/src/Create.tsx"), "Create market, not committed");
    writeFileSync(join(repo, "apps/terminal-web/src/Market.tsx"), "the market page, edited");
    assert.deepEqual(pagesChangedSince(head, undefined, repo), ["apps/terminal-web/src/Create.tsx", "apps/terminal-web/src/Market.tsx"]);
  });

  it("refuse a deployed commit this checkout does not hold, naming it", () => {
    assert.throws(() => pagesChangedSince("0123456789ab", "HEAD", repo), /0123456789ab/);
  });
});

// The web Worker is deployed after the API and apart from it, so a deploy that stopped between them leaves the API's tag
// naming pages the web does not serve (#418's review).
describe("the commit a deployment serves", () => {
  it("is the one both Workers' tags name", () => {
    assert.equal(deployedCommit("5e6b64fabc12", "5e6b64fabc12"), "5e6b64fabc12");
  });

  it("is refused when the web Worker serves another commit than the API, or says none", () => {
    assert.throws(() => deployedCommit("5e6b64fabc12", "d127592aaaaa"), /the API runs 5e6b64fabc12 but the web runs d127592aaaaa/);
    assert.throws(() => deployedCommit("5e6b64fabc12", null), /the web runs an untagged version/);
    assert.throws(() => deployedCommit(null, null), /the API runs an untagged version/);
  });
});
