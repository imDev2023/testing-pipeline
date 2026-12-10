// Tests of the single-use AMM generator's template rendering and workspace edit, without
// cargo: `node --test scripts/single-use-amm.test.mts`. `node scripts/single-use-amm.mts check`
// is the end-to-end test, run by CI, which makes every example again and compares it.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { addMember, checkPublicName, differences, demoMarketOf, dockerRpcUrl, explainedCanaryWarns, generate, idlFile, isBuilt, judgeCanary, missingRuleSets, nextSteps, render, resumableDeploy, shipCluster, uncommittedChanges, varsOf, type Manifest } from "./single-use-amm.mts";

const vars = { CRATE: "my-amm", LIB: "my_amm", PROGRAM_ID: "Id111", PUBLIC_NAME: "Mine", RULE_SET: "time-gated" };

test("keeps a block only for the rule sets it names, and drops the markers", () => {
  const text = ["a", "// @only time-gated allowlisted", "b", "// @end", "# @only fixed-price-sale", "c", "# @end", "d"].join("\n");
  assert.equal(render(text, "time-gated", vars), "a\nb\nd");
  assert.equal(render(text, "allowlisted", vars), "a\nb\nd");
  assert.equal(render(text, "fixed-price-sale", vars), "a\nc\nd");
});

test("Markdown marks its blocks with HTML comments", () => {
  const text = ["- all", "<!-- @only allowlisted -->", "- listed", "<!-- @end -->"].join("\n");
  assert.equal(render(text, "allowlisted", vars), "- all\n- listed");
  assert.equal(render(text, "time-gated", vars), "- all");
});

test("nested blocks need every enclosing condition", () => {
  const text = ["// @only time-gated fixed-price-sale", "x", "    // @only fixed-price-sale", "y", "    // @end", "// @end"].join("\n");
  assert.equal(render(text, "time-gated", vars), "x");
  assert.equal(render(text, "fixed-price-sale", vars), "x\ny");
  assert.equal(render(text, "allowlisted", vars), "");
});

test("a @file-only file is copied only for its rule sets, without its marker line", () => {
  const text = "// @file-only allowlisted\nfn f() {}";
  assert.equal(render(text, "allowlisted", vars), "fn f() {}");
  assert.equal(render(text, "time-gated", vars), null);
});

test("replaces every placeholder and refuses an unknown one", () => {
  assert.equal(render("__CRATE__ __LIB__ __PROGRAM_ID__ __PUBLIC_NAME__ __RULE_SET__", "time-gated", vars), "my-amm my_amm Id111 Mine time-gated");
  assert.throws(() => render("__NOPE__", "time-gated", vars), /unknown placeholder __NOPE__/);
});

test("refuses an unknown rule set, an unclosed block, a stray end and a late @file-only", () => {
  assert.throws(() => render("// @only sale\nx\n// @end", "time-gated", vars), /unknown rule set sale/);
  assert.throws(() => render("// @only time-gated\nx", "time-gated", vars), /never closed/);
  assert.throws(() => render("x\n// @end", "time-gated", vars), /@end without @only/);
  assert.throws(() => render("x\n// @file-only time-gated", "time-gated", vars), /first line/);
});

test("adds a workspace member once, keeping the others in order", () => {
  const toml = 'a = 1\nmembers = ["x", "y"]\nb = 2\n';
  const added = addMember(toml, "z");
  assert.equal(added, 'a = 1\nmembers = ["x", "y", "z"]\nb = 2\n');
  assert.equal(addMember(added, "z"), added);
  assert.throws(() => addMember("members = [\n]\n", "z"), /one-line members list/);
});

test("the placeholder values come from the manifest, the library name in snake case", () => {
  const manifest: Manifest = { template: "t", rules: "allowlisted", name: "a-b-c", address: "Addr", publicName: "P" };
  assert.deepEqual(varsOf(manifest), { CRATE: "a-b-c", LIB: "a_b_c", PROGRAM_ID: "Addr", PUBLIC_NAME: "P", RULE_SET: "allowlisted" });
});

test("check finds a changed, a missing and an extra file", (t) => {
  const template = mkdtempSync(join(tmpdir(), "template-"));
  t.after(() => rmSync(template, { recursive: true, force: true }));
  mkdirSync(join(template, "src"));
  writeFileSync(join(template, "src/a.txt"), "__CRATE__\n// @only allowlisted\nlisted\n// @end\n");
  writeFileSync(join(template, "src/b.txt"), "// @file-only time-gated\ngated\n");
  const program = mkdtempSync(join(tmpdir(), "program-"));
  t.after(() => rmSync(program, { recursive: true, force: true }));
  const manifest: Manifest = { template, rules: "time-gated", name: "p", address: "A", publicName: "P" };
  generate(manifest, program, template);
  writeBuilt(program, manifest);
  assert.equal(readFileSync(join(program, "src/a.txt"), "utf8"), "p\n");
  assert.deepEqual(differences(program), []);

  writeFileSync(join(program, "src/a.txt"), "edited\n");
  writeFileSync(join(program, "src/extra.txt"), "extra\n");
  rmSync(join(program, "src/b.txt"));
  assert.deepEqual(differences(program).sort(), [
    "src/a.txt: differs from the template's",
    "src/b.txt: missing",
    "src/extra.txt: not made by the template",
  ]);
});

/** Writes stand-ins for the IDL and the client the generator builds after rendering. */
function writeBuilt(program: string, manifest: Manifest) {
  mkdirSync(join(program, "idl"), { recursive: true });
  writeFileSync(join(program, idlFile(manifest)), "{}\n");
  mkdirSync(join(program, "scripts/client/programs"), { recursive: true });
  writeFileSync(join(program, "scripts/client/index.ts"), "export {};\n");
  writeFileSync(join(program, "scripts/client/programs/p.ts"), "export {};\n");
}

test("the IDL and the client are built from the program: check leaves them out, but needs them", (t) => {
  const manifest: Manifest = { template: "t", rules: "time-gated", name: "my-amm", address: "A", publicName: "P" };
  assert.equal(idlFile(manifest), "idl/my_amm.json");
  assert.ok(isBuilt("idl/my_amm.json", manifest));
  assert.ok(isBuilt("scripts/client/programs/myAmm.ts", manifest));
  assert.ok(!isBuilt("idl/other.json", manifest));
  assert.ok(!isBuilt("scripts/codama.ts", manifest));

  const template = mkdtempSync(join(tmpdir(), "template-"));
  t.after(() => rmSync(template, { recursive: true, force: true }));
  writeFileSync(join(template, "a.txt"), "a\n");
  const program = mkdtempSync(join(tmpdir(), "program-"));
  t.after(() => rmSync(program, { recursive: true, force: true }));
  const made: Manifest = { ...manifest, template, name: "p" };
  generate(made, program, template);
  assert.deepEqual(differences(program).sort(), [
    "idl/p.json: missing (node scripts/single-use-amm.mts update builds it)",
    "scripts/client/index.ts: missing (node scripts/single-use-amm.mts update builds it)",
  ]);
  writeBuilt(program, made);
  writeFileSync(join(program, "idl/p.json"), '{"changed": true}\n');
  assert.deepEqual(differences(program), []);
});

test("files git ignores are neither rendered from the template nor checked in a program", (t) => {
  const repo = mkdtempSync(join(tmpdir(), "repo-"));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  execFileSync("git", ["init", "--quiet"], { cwd: repo });
  writeFileSync(join(repo, ".gitignore"), ".audit/\n");
  const template = join(repo, "template");
  mkdirSync(join(template, ".audit"), { recursive: true });
  writeFileSync(join(template, "a.txt"), "a\n");
  writeFileSync(join(template, ".audit/INDEX.md"), "a review's working file\n");
  const program = join(repo, "program");
  mkdirSync(program);
  const manifest: Manifest = { template, rules: "time-gated", name: "p", address: "A", publicName: "P" };
  generate(manifest, program, template);
  writeBuilt(program, manifest);
  assert.ok(!existsSync(join(program, ".audit")));

  // A review of the program itself keeps its working files beside it, ignored by git.
  mkdirSync(join(program, ".audit"));
  writeFileSync(join(program, ".audit/INDEX.md"), "the program's own review\n");
  assert.deepEqual(differences(program), []);
});

test("a public name is one line of plain text that is safe in every file it is written into", () => {
  checkPublicName("Aviary Single-use AMM (time-gated example)");
  for (const bad of ["", "a".repeat(65), 'quote"d', "back\\slash", "two\nlines", "carriage\rreturn", "tab\there", "dollar ${x}", "back`tick", "naïve", "a __RULE_SET__ b"]) {
    assert.throws(() => checkPublicName(bad), /public name/, JSON.stringify(bad));
  }
});

test("a manifest's public name is checked whenever a program is made, not only by new", (t) => {
  const template = mkdtempSync(join(tmpdir(), "template-"));
  t.after(() => rmSync(template, { recursive: true, force: true }));
  writeFileSync(join(template, "a.txt"), "__PUBLIC_NAME__\n");
  const program = mkdtempSync(join(tmpdir(), "program-"));
  t.after(() => rmSync(program, { recursive: true, force: true }));
  const manifest: Manifest = { template, rules: "time-gated", name: "p", address: "A", publicName: "two\nlines" };
  assert.throws(() => generate(manifest, program, template), /public name/);
});

test("check needs an example of every rule set", () => {
  assert.deepEqual(missingRuleSets(["time-gated", "allowlisted", "fixed-price-sale"]), []);
  assert.deepEqual(missingRuleSets(["time-gated", "time-gated"]), ["fixed-price-sale", "allowlisted"]);
  assert.deepEqual(missingRuleSets([]), ["fixed-price-sale", "time-gated", "allowlisted"]);
});

test("check reads what it renders as written, even in a temporary folder git ignores", (t) => {
  const repo = mkdtempSync(join(tmpdir(), "repo-"));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  execFileSync("git", ["init", "--quiet"], { cwd: repo });
  writeFileSync(join(repo, ".gitignore"), "scratch/\n");
  mkdirSync(join(repo, "scratch"));
  const template = mkdtempSync(join(tmpdir(), "template-"));
  t.after(() => rmSync(template, { recursive: true, force: true }));
  writeFileSync(join(template, "a.txt"), "a\n");
  const program = mkdtempSync(join(tmpdir(), "program-"));
  t.after(() => rmSync(program, { recursive: true, force: true }));
  const manifest: Manifest = { template, rules: "time-gated", name: "p", address: "A", publicName: "P" };
  generate(manifest, program, template);
  writeBuilt(program, manifest);
  const before = process.env.TMPDIR;
  process.env.TMPDIR = join(repo, "scratch");
  t.after(() => {
    if (before === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = before;
  });
  assert.deepEqual(differences(program), []);
});

test("a deploy's pinned metadata and conformance report pass check, but no other change to the metadata does", (t) => {
  const template = mkdtempSync(join(tmpdir(), "template-"));
  t.after(() => rmSync(template, { recursive: true, force: true }));
  const metadata = {
    schema: "pipeline-strategy-metadata/1",
    name: "__PUBLIC_NAME__",
    links: { source: "https://github.com/o/r/tree/main/programs/__CRATE__", idl: "https://raw/main/idl.json", docs: "https://github.com/o/r/blob/main/README.md", github: "https://github.com/o/r" },
    source: { repository: "https://github.com/o/r", path: "programs/__CRATE__" },
    security: { contact: "x", audits: [] },
  };
  // The template's own layout, which pin rewrites with JSON.stringify(..., 4).
  writeFileSync(join(template, "metadata.json"), `${JSON.stringify(metadata, null, 2)}\n`);
  const program = mkdtempSync(join(tmpdir(), "program-"));
  t.after(() => rmSync(program, { recursive: true, force: true }));
  const manifest: Manifest = { template, rules: "time-gated", name: "p", address: "A", publicName: "P" };
  generate(manifest, program, template);
  writeBuilt(program, manifest);

  // What `publish.ts pin --report-commit` writes, and the report the record PR committed.
  const commit = "a".repeat(40);
  const reportCommit = "b".repeat(40);
  const pinned = JSON.parse(readFileSync(join(program, "metadata.json"), "utf8"));
  pinned.links = { ...pinned.links, source: `tree/${commit}`, idl: `raw/${commit}/idl.json`, docs: `blob/${reportCommit}/README.md` };
  pinned.source = { ...pinned.source, commit };
  pinned.conformance = { report: `raw/${reportCommit}/conformance/devnet.json`, sha256: "c".repeat(64) };
  writeFileSync(join(program, "metadata.json"), `${JSON.stringify(pinned, null, 4)}\n`);
  mkdirSync(join(program, "conformance"));
  writeFileSync(join(program, "conformance/devnet.json"), "{}\n");
  assert.deepEqual(differences(program), []);

  pinned.name = "Edited";
  writeFileSync(join(program, "metadata.json"), `${JSON.stringify(pinned, null, 4)}\n`);
  assert.deepEqual(differences(program), ["metadata.json: differs from the template's"]);
  pinned.name = "P";
  pinned.links.github = "https://elsewhere";
  writeFileSync(join(program, "metadata.json"), `${JSON.stringify(pinned, null, 4)}\n`);
  assert.deepEqual(differences(program), ["metadata.json: differs from the template's"]);
});

const SPEC = `## Building it

### Canary checks

- On a \`time-gated\` market the launch-clock results are refusals of the buy, from the rule, and warn at most (\`exit_launch_clock\`).
- On a \`time-gated\` market its upgrade authority can still change the program, which \`authority_acts\` warns of.
- On a \`time-gated\` market \`exit_queue\` is not run, which explains nothing.
- On a \`fixed-price-sale\` market the waits past the close, in \`exit_hold\`, are refusals and warn at most.

### Build tickets

Nothing here counts, not even \`cost\`.
`;

/** A Canary record of `check` with `outcome`, as `canary run` prints it. */
const record = (check: string, outcome: string) => ({ check, outcome, reason: `${check} said so`, market: "M" });

test("ship accepts a Canary warn only when a bullet of the spec's Canary checks section names its rule set and its check and says it warns", () => {
  assert.deepEqual(explainedCanaryWarns(SPEC, "time-gated"), ["exit_launch_clock", "authority_acts"]);
  assert.deepEqual(explainedCanaryWarns(SPEC, "fixed-price-sale"), ["exit_hold"]);
  assert.deepEqual(explainedCanaryWarns(SPEC, "allowlisted"), []);
  assert.deepEqual(explainedCanaryWarns("# A spec with no such section\n", "time-gated"), []);

  const passing = judgeCanary({ records: [record("readable", "pass"), record("exit_launch_clock", "warn"), record("authority_acts", "warn"), record("custom_instructions", "noted"), record("exit_queue", "not run")] }, SPEC, "time-gated");
  assert.equal(passing.ok, true);
  assert.deepEqual(passing.problems, []);
  assert.deepEqual(passing.outcomes, { pass: 1, warn: 2, noted: 1, "not run": 1 });

  const failing = judgeCanary({ records: [record("readable", "pass"), record("exit_sizes", "fail"), record("cost", "warn"), record("exit_queue", "warn"), record("exit_hold", "warn")] }, SPEC, "time-gated");
  assert.equal(failing.ok, false);
  assert.deepEqual(failing.problems, [
    "exit_sizes failed: exit_sizes said so",
    "cost warned, and the spec's Canary checks section does not name it: cost said so",
    "exit_queue warned, and the spec's Canary checks section does not name it: exit_queue said so",
    // Explained for another rule set's markets, not this one's.
    "exit_hold warned, and the spec's Canary checks section does not name it: exit_hold said so",
  ]);

  // A run that checked nothing passes nothing.
  assert.deepEqual(judgeCanary({ records: [] }, SPEC, "time-gated").problems, ["Canary returned no records for the market"]);
});

test("ship runs on devnet or a local validator only, and Canary's container reaches a local one through the host", () => {
  assert.deepEqual(shipCluster("devnet"), { url: "https://api.devnet.solana.com", local: false });
  assert.deepEqual(shipCluster("http://127.0.0.1:8960"), { url: "http://127.0.0.1:8960", local: true });
  for (const url of ["https://api.mainnet-beta.solana.com", "https://api.testnet.solana.com", "http://10.0.0.2:8899", "http://127.0.0.1.evil:80"]) {
    assert.throws(() => shipCluster(url), /devnet or a local validator/, url);
  }
  assert.equal(dockerRpcUrl(shipCluster("devnet")), "devnet");
  assert.equal(dockerRpcUrl(shipCluster("http://localhost:8960")), "http://host.docker.internal:8960");
});

test("ship takes the demo market from the demo's record, and prints the merges after a devnet deploy", () => {
  assert.equal(demoMarketOf({ record: [["strategy program", "P"], ["market", "M"], ["market state", "S"]] }), "M");
  assert.throws(() => demoMarketOf({ record: [["strategy program", "P"]] }), /no market/);
  const steps = nextSteps("single-use-time-gated", "M").join("\n");
  assert.match(steps, /deployments\/devnet-demo-single-use-time-gated\.json and programs\/single-use-time-gated\/conformance\/devnet\.json/);
  assert.match(steps, /node publish\.ts pin --report-commit/);
  assert.match(steps, /node demo\.ts --cluster devnet --register-only/);
  assert.match(steps, /node publish\.ts verify --uri \S+ --market M/);
});

test("ship --resume skips the deploy only when the record names this program and the cluster serves exactly its bytes", () => {
  const deployments = { cluster: "devnet", programs: { p: { programId: "A", executableHash: "h1", commit: "c" } } };
  assert.deepEqual(resumableDeploy(deployments, "p", "A", "h1"), deployments.programs.p);
  assert.throws(() => resumableDeploy(deployments, "p", "A", "h2"), /serves h2, not the recorded h1/);
  assert.throws(() => resumableDeploy(deployments, "q", "B", "h1"), /records no deploy of q/);
  assert.throws(() => resumableDeploy({ programs: { p: { programId: "Other", executableHash: "h1" } } }, "p", "A", "h1"), /records no deploy of p/);
  assert.throws(() => resumableDeploy(deployments, "p", "A", null), /nothing deployed/);
});

test("ship counts as uncommitted what deploy-devnet.sh counts: not the deploy record or the program's release gate records", () => {
  assert.deepEqual(uncommittedChanges("", "p"), []);
  assert.deepEqual(uncommittedChanges(" M deployments/devnet.json\n?? deployments/release-gate/p/devnet.json\n", "p"), []);
  assert.deepEqual(uncommittedChanges(" M deployments/devnet.json\n M scripts/x.mts\n?? deployments/release-gate/q/devnet.json\n", "p"), [" M scripts/x.mts", "?? deployments/release-gate/q/devnet.json"]);
  // A rename counts unless both of its paths are allowed.
  assert.deepEqual(uncommittedChanges("R  deployments/release-gate/p/a.json -> programs/p/scripts/demo.ts\n", "p"), ["R  deployments/release-gate/p/a.json -> programs/p/scripts/demo.ts"]);
  assert.deepEqual(uncommittedChanges("R  deployments/release-gate/p/a.json -> deployments/release-gate/p/b.json\n", "p"), []);
});
