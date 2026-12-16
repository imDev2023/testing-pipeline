// The guide's screenshot run shoots only a deployment that serves this checkout's pages (src/guideTarget.ts, #402),
// read here from a throwaway repository laid out as this one, since CI checks out one commit. `pnpm --filter terminal-e2e test`.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pagesChangedSince } from "./guideTarget.ts";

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
  deployed = commit({
    "apps/terminal-web/src/Market.tsx": "the market page",
    "apps/terminal-api/src/index.ts": "the API",
    "crates/canary/src/hooks.rs": "Canary",
  });
});
after(() => rmSync(repo, { recursive: true, force: true }));

describe("the pages a checkout serves beyond a deployed commit", () => {
  it("are none when only crates, demos and tests changed since, as from #400's deploy to #412", () => {
    commit({ "crates/canary/src/hooks.rs": "Canary, every transfer's hook accounts", "tests/terminal-e2e/demo/ubc-launch.ts": "a demo" });
    assert.deepEqual(pagesChangedSince(deployed, "HEAD", repo), []);
    assert.deepEqual(pagesChangedSince(deployed, undefined, repo), []);
  });

  it("leave out the guide's own shots and their sizes, which the run itself writes, and the apps' own tests, which no page serves", () => {
    commit({
      "apps/terminal-web/public/guide/trade-light.webp": "a shot",
      "apps/terminal-web/src/content/guide-shots.ts": "their sizes",
      "apps/terminal-web/test/market.test.tsx": "a web test",
      "apps/terminal-api/test/fees.test.ts": "an API test",
    });
    assert.deepEqual(pagesChangedSince(deployed, "HEAD", repo), []);
  });

  it("name each web app and API file changed since, as #398's market page", () => {
    commit({ "apps/terminal-web/src/Market.tsx": "the market page, its trade box beside the stats", "apps/terminal-api/src/index.ts": "the API, a fee total" });
    assert.deepEqual(pagesChangedSince(deployed, "HEAD", repo), ["apps/terminal-api/src/index.ts", "apps/terminal-web/src/Market.tsx"]);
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
