// The single-use AMM generator (docs/spec/single-use-amm.md, "The generator"): makes a new
// single-use AMM in programs/ from the template in templates/single-use-amm/ with a named rule
// set, and checks that every program it made still equals what the template makes.
//
//   node scripts/single-use-amm.mts new <name> --rules <rule set> [--public-name <name>]
//        [--keypair <path>] [--no-test]
//   node scripts/single-use-amm.mts check
//   node scripts/single-use-amm.mts update [--no-build]
//   node scripts/single-use-amm.mts ship <name> [--url devnet|<local validator URL>]
//        [--pipeline-check <binary>] [--spec <file>] [--out <dir>] [--resume]
//
// `new` creates the program's keypair at ~/.config/testing-pipeline/devnet/<name>.json, and
// refuses when a file is already there, since that folder holds the project's other keys too;
// an existing keypair is used only when --keypair names it. Keys never go inside the repo:
// anyone holding one could deploy to the program's address first. It then copies the
// template with only the chosen rule set's code, writes `single-use.json` beside it, adds it to the on-chain workspace's members, formats it with
// rustfmt, links its scripts into the pnpm workspace (`pnpm install`), builds its Anchor IDL
// (`scripts/build-idl.sh`, anchor-cli 1.2) and generates its TypeScript client from it
// (`scripts/codama.ts`), then builds it with cargo build-sbf and runs its tests unless
// --no-test is given (`source scripts/toolchain-env.sh` first).
//
// `check` makes every program that has a `single-use.json` again in a scratch folder and fails
// on any difference, so an example never drifts from its template. A client's program drops its
// `single-use.json` once it is changed from the template, and is then kept like any other.
//
// `update` makes every such program again in place, after a change to the template, then
// builds each one's IDL and client again; --no-build leaves those as they are, for a change
// that cannot touch them.
//
// `ship` runs every devnet step for a made program, from a clean checkout of main (`SINGLE-33`):
// scripts/deploy-devnet.sh (the verified build, the program's tests on those bytes by its
// pre-deploy check, the deploy, the hash and authority checks and deployments/devnet.json), its
// demo (the registration signed by the upgrade authority, the demo market, a buy and a sale
// through the router), `pipeline-check --fail-on-warn` on the demo market, written to
// programs/<name>/conformance/devnet.json, and Canary on it, from Canary's own container image;
// it stops on a pipeline-check warn or fail, a Canary fail, or a Canary warn the spec's
// "Canary checks" section does not name (--spec, by default docs/spec/single-use-amm.md).
// It records the run in deployments/devnet-demo-<name>.json and prints the merges the
// verified-build rule needs after it. With --url a local validator it rehearses the same steps
// and writes every record into --out (by default a fresh temporary folder) instead. --resume
// goes on from the demo after a run that stopped once its deploy was recorded, while the
// cluster still serves exactly the recorded bytes.
//
// The IDL and the client are the only files a program has that the template does not render:
// they are built from the program, so `check` leaves them out and the program's own checks
// hold them to it: its tests/idl.rs, and `codama.ts --check` in its `pnpm typecheck`. A deploy
// adds its conformance report and pins the metadata's links (`publish.ts pin`): `check` leaves
// the report out, and holds a pinned metadata.json to the template in every other field.
//
// The template marks code that belongs to some rule sets only:
//
//   // @only time-gated allowlisted      (or # @only ... in TOML)
//   ...kept only for those rule sets...
//   // @end
//
// In Markdown the markers are HTML comments: <!-- @only time-gated --> and <!-- @end -->.
// Blocks nest. A file whose first line is `// @file-only <rule sets>` is copied only for those.
// Placeholders: __CRATE__, __LIB__, __PROGRAM_ID__, __PUBLIC_NAME__, __RULE_SET__.

import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const RULE_SETS = ["fixed-price-sale", "time-gated", "allowlisted"] as const;
export type RuleSet = (typeof RULE_SETS)[number];

/** What `single-use.json` records for a program the generator made. */
export type Manifest = {
  /** The template it was made from, relative to the repo root. */
  template: string;
  rules: RuleSet;
  /** The crate and directory name. */
  name: string;
  /** The program's address, its `declare_id!`. */
  address: string;
  /** The program's public name, in its `security.txt` and metadata. */
  publicName: string;
};

export const MANIFEST = "single-use.json";
const TEMPLATE = "templates/single-use-amm";
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PROGRAMS = join(ROOT, "programs");
const KEYS = join(homedir(), ".config/testing-pipeline/devnet");
const PUBLIC_NAME_MAX = 64;

const MARKER = /^\s*(?:\/\/|#|<!--)\s*@(only|end|file-only)\b\s*(.*?)\s*(?:-->)?\s*$/;

/** Renders one template file for a rule set, or `null` when the file is not for it. */
export function render(text: string, rules: RuleSet, vars: Record<string, string>): string | null {
  const lines = text.split("\n");
  const first = lines[0]?.match(MARKER);
  if (first?.[1] === "file-only") {
    if (!ruleSetsOf(first[2]).includes(rules)) return null;
    lines.shift();
  }
  const stack: boolean[] = [];
  const kept: string[] = [];
  for (const [index, line] of lines.entries()) {
    const marker = line.match(MARKER);
    if (marker?.[1] === "only") {
      stack.push(ruleSetsOf(marker[2]).includes(rules));
    } else if (marker?.[1] === "end") {
      if (stack.pop() === undefined) throw new Error(`line ${index + 1}: @end without @only`);
    } else if (marker?.[1] === "file-only") {
      throw new Error(`line ${index + 1}: @file-only must be the first line`);
    } else if (stack.every(Boolean)) {
      kept.push(line);
    }
  }
  if (stack.length > 0) throw new Error("an @only block is never closed");
  let out = kept.join("\n");
  for (const [key, value] of Object.entries(vars)) out = out.replaceAll(`__${key}__`, value);
  const left = out.match(/__[A-Z][A-Z_]*__/);
  if (left) throw new Error(`unknown placeholder ${left[0]}`);
  return out;
}

function ruleSetsOf(list: string): RuleSet[] {
  const names = list.trim().split(/\s+/);
  for (const name of names) {
    if (!(RULE_SETS as readonly string[]).includes(name)) throw new Error(`unknown rule set ${name}`);
  }
  return names as RuleSet[];
}

/**
 * Refuses a public name that is not one line of plain text safe in every file the template
 * writes it into: a Rust string literal (`security.txt`) and doc comment, a TypeScript comment
 * and template string, JSON and Markdown. Printable ASCII only, without quotes, backslashes,
 * dollar signs or backticks, so it can neither end a literal nor start a new line of code.
 */
export function checkPublicName(publicName: string): void {
  if (
    publicName.length === 0 ||
    publicName.length > PUBLIC_NAME_MAX ||
    !/^[\x20-\x7e]+$/.test(publicName) ||
    /["\\$`]/.test(publicName) ||
    publicName.includes("__")
  ) {
    throw new Error(
      `The public name must be 1 to ${PUBLIC_NAME_MAX} printable ASCII characters, without quotes, backslashes, dollar signs, backticks or a double underscore.`,
    );
  }
}

/** The rule sets no program in `made` has: the examples must cover every one (`SINGLE-12`). */
export function missingRuleSets(made: RuleSet[]): RuleSet[] {
  return RULE_SETS.filter((rules) => !made.includes(rules));
}

/** The placeholder values for a program. */
export function varsOf(manifest: Manifest): Record<string, string> {
  return {
    CRATE: manifest.name,
    LIB: manifest.name.replaceAll("-", "_"),
    PROGRAM_ID: manifest.address,
    PUBLIC_NAME: manifest.publicName,
    RULE_SET: manifest.rules,
  };
}

/**
 * Every file of a directory, as paths relative to it, leaving out build outputs and, inside a
 * git work tree, every file git ignores: a review's working files beside the template
 * (`.audit/`, `.bok/`) are never rendered into a program, and a program's own are never
 * checked or removed.
 */
function filesOf(dir: string, { git = true }: { git?: boolean } = {}): string[] {
  const tracked = git ? gitFilesOf(dir) : null;
  if (tracked !== null) return tracked;
  const out: string[] = [];
  const walk = (at: string) => {
    for (const entry of readdirSync(at).sort()) {
      if (entry === "target" || entry === "node_modules" || entry === ".DS_Store") continue;
      const path = join(at, entry);
      if (statSync(path).isDirectory()) walk(path);
      else out.push(relative(dir, path));
    }
  };
  walk(dir);
  return out;
}

/**
 * The files git does not ignore in `dir`, tracked or not, as sorted paths relative to it, or
 * `null` when `dir` is not inside a git work tree, as a scratch folder is not.
 */
function gitFilesOf(dir: string): string[] | null {
  const git = (args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  try {
    if (git(["rev-parse", "--is-inside-work-tree"]).trim() !== "true") return null;
  } catch {
    return null;
  }
  return git(["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", "."])
    .split("\0")
    .filter((file) => file !== "" && existsSync(join(dir, file)))
    .filter((file) => !file.split("/").some((part) => part === "target" || part === "node_modules" || part === ".DS_Store"))
    .sort();
}

/**
 * Whether `file`, a path relative to a program, is built from the program rather than rendered
 * from the template: its IDL or its generated client.
 */
export function isBuilt(file: string, manifest: Manifest): boolean {
  return file === idlFile(manifest) || file.startsWith(`${CLIENT_DIR}/`);
}

/** Where a program's IDL is, relative to the program. */
export function idlFile(manifest: Manifest): string {
  return `idl/${varsOf(manifest).LIB}.json`;
}

/** Where a program's generated client is, relative to the program. */
const CLIENT_DIR = "scripts/client";

/**
 * The devnet demo market's `pipeline-check` report, which a deploy's record PR commits beside the
 * program and its metadata then names (docs/toolchain.md, "Deploy to devnet"): a record of the
 * deploy, not something the template makes.
 */
export const REPORT = "conformance/devnet.json";

/** Whether `file`, a path relative to a program, records one of its deploys. */
export function isRecorded(file: string): boolean {
  return file === REPORT;
}

const METADATA = "metadata.json";

/**
 * What a deploy pins in a program's metadata (`packages/strategy-publish`, `pin`): the source,
 * IDL and README links at the deployed and recording commits, `source.commit`, and the
 * conformance report. Null for metadata no deploy has pinned yet.
 */
export type Pins = { links: Record<string, unknown>; commit: string; conformance?: unknown };

export function pinsOf(metadataText: string): Pins | null {
  const metadata = JSON.parse(metadataText);
  const commit = metadata.source?.commit;
  if (typeof commit !== "string") return null;
  const { source, idl, docs } = metadata.links ?? {};
  return { links: { source, idl, docs }, commit, ...(metadata.conformance === undefined ? {} : { conformance: metadata.conformance }) };
}

/**
 * The template's metadata with a deploy's pins applied exactly as `publish.ts pin` applies them,
 * written as it writes them, so a pinned program's metadata is held to the template in every
 * field the pin leaves alone.
 */
export function pinnedMetadata(renderedText: string, pins: Pins): string {
  const metadata = JSON.parse(renderedText);
  metadata.links = { ...metadata.links, ...pins.links };
  metadata.source = { ...metadata.source, commit: pins.commit };
  if (pins.conformance === undefined) delete metadata.conformance;
  else metadata.conformance = pins.conformance;
  metadata.security = { ...metadata.security, audits: [] };
  return `${JSON.stringify(metadata, null, 4)}\n`;
}

/** What the program's metadata should read: the template's, with the pins its deploy left in it. */
function expectedMetadata(renderedText: string, programText: string): string {
  const pins = pinsOf(programText);
  return pins === null ? renderedText : pinnedMetadata(renderedText, pins);
}

/** Writes the program the template makes for `manifest` into `dest`, formatted. */
export function generate(manifest: Manifest, dest: string, templateDir = resolve(ROOT, manifest.template)): void {
  // Checked here, so a hand-edited `single-use.json` is held to it by `update` and `check` too.
  checkPublicName(manifest.publicName);
  const vars = varsOf(manifest);
  const written: string[] = [];
  for (const file of filesOf(templateDir)) {
    const text = render(readFileSync(join(templateDir, file), "utf8"), manifest.rules, vars);
    if (text === null) continue;
    const path = join(dest, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    written.push(path);
  }
  writeFileSync(join(dest, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);
  const rust = written.filter((path) => path.endsWith(".rs"));
  // From programs/, so its rust-toolchain.toml picks the rustfmt CI's formatting check runs.
  if (rust.length > 0) execFileSync("rustfmt", ["--edition", "2021", ...rust], { cwd: PROGRAMS, stdio: "inherit" });
}

/** Runs `use` on a fresh scratch folder, which is removed afterwards whatever happens. */
function withScratch<T>(use: (scratch: string) => T): T {
  const scratch = mkdtempSync(join(tmpdir(), "single-use-amm-"));
  try {
    return use(scratch);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** The differences between the program in `dir` and what the template makes of its manifest. */
export function differences(dir: string): string[] {
  const manifest = JSON.parse(readFileSync(join(dir, MANIFEST), "utf8")) as Manifest;
  return withScratch((scratch) => {
    generate(manifest, scratch);
    // What was just rendered, as written: a scratch folder is never filtered by git, even when
    // the temporary folder sits inside a work tree that ignores it.
    const expected = filesOf(scratch, { git: false });
    const actual = filesOf(dir).filter((file) => !isBuilt(file, manifest) && !isRecorded(file));
    const out: string[] = [];
    for (const built of [idlFile(manifest), `${CLIENT_DIR}/index.ts`]) {
      if (!existsSync(join(dir, built))) out.push(`${built}: missing (node scripts/single-use-amm.mts update builds it)`);
    }
    for (const file of expected) {
      if (!actual.includes(file)) out.push(`${file}: missing`);
      else if (expectedText(scratch, dir, file) !== readFileSync(join(dir, file), "utf8")) {
        out.push(`${file}: differs from the template's`);
      }
    }
    for (const file of actual) if (!expected.includes(file)) out.push(`${file}: not made by the template`);
    return out;
  });
}

/** What `file` of the program in `dir` should read, given the template rendered into `scratch`. */
function expectedText(scratch: string, dir: string, file: string): string {
  const rendered = readFileSync(join(scratch, file), "utf8");
  return file === METADATA ? expectedMetadata(rendered, readFileSync(join(dir, file), "utf8")) : rendered;
}

/** Adds `member` to the on-chain workspace's members, once. */
export function addMember(cargoToml: string, member: string): string {
  const line = cargoToml.match(/^members = \[(.*)\]$/m);
  if (!line) throw new Error("programs/Cargo.toml has no one-line members list");
  const members = [...line[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  if (members.includes(member)) return cargoToml;
  const list = [...members, member].map((m) => `"${m}"`).join(", ");
  return cargoToml.replace(line[0], `members = [${list}]`);
}

/** One Canary record, as `canary run` prints it (crates/canary/src/record.rs). */
export type CanaryRecord = { check: string; outcome: string; reason: string };

/**
 * The Canary checks whose warns a spec's "Canary checks" section explains on a market of `rules`:
 * those named in backticks in a bullet that names the rule set in backticks and says the check
 * warns, and so the only warns `ship` accepts on such a market (`SINGLE-34`; docs/spec/README.md,
 * test layer 8). A bullet about another rule set's markets, or one naming a check without saying
 * it warns, such as one saying it is not run, explains no warn here.
 */
export function explainedCanaryWarns(specText: string, rules: RuleSet): string[] {
  const section = /^### Canary checks\n([\s\S]*?)(?=^#{1,3} |(?![\s\S]))/m.exec(specText)?.[1] ?? "";
  const bullets = section
    .split(/^- /m)
    .slice(1)
    .filter((bullet) => bullet.includes(`\`${rules}\``) && /\bwarns?\b/.test(bullet));
  return [...new Set(bullets.flatMap((bullet) => [...bullet.matchAll(/`([a-z][a-z_]*)`/g)].map((m) => m[1])))];
}

/**
 * What Canary's run on a demo market says for a delivery: no fail, and every warn named in the
 * spec's "Canary checks" section; a run with no records proves nothing and does not pass.
 */
export function judgeCanary(output: { records: CanaryRecord[] }, specText: string, rules: RuleSet) {
  const explained = explainedCanaryWarns(specText, rules);
  const outcomes: Record<string, number> = {};
  const problems: string[] = [];
  for (const record of output.records) {
    outcomes[record.outcome] = (outcomes[record.outcome] ?? 0) + 1;
    if (record.outcome === "fail") problems.push(`${record.check} failed: ${record.reason}`);
    if (record.outcome === "warn" && !explained.includes(record.check)) {
      problems.push(`${record.check} warned, and the spec's Canary checks section does not name it: ${record.reason}`);
    }
  }
  if (output.records.length === 0) problems.push("Canary returned no records for the market");
  return { ok: problems.length === 0, problems, outcomes };
}

function usage(): never {
  console.error(readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(4, 11).map((line) => line.replace(/^\/\/ ?/, "")).join("\n"));
  process.exit(2);
}

function option(args: string[], name: string): string | undefined {
  const at = args.indexOf(name);
  if (at === -1) return undefined;
  const value = args[at + 1];
  if (value === undefined || value.startsWith("--")) usage();
  args.splice(at, 2);
  return value;
}

function run(command: string, args: string[], cwd = ROOT): void {
  console.log(`$ ${command} ${args.join(" ")}`);
  execFileSync(command, args, { cwd, stdio: "inherit" });
}

/**
 * Builds the IDL and the client of every program in `dirs`: links their scripts into the pnpm
 * workspace once, then for each runs its `scripts/build-idl.sh` and its `scripts/codama.ts`.
 */
function buildIdlAndClient(dirs: string[]): void {
  run("pnpm", ["install"]);
  for (const dir of dirs) {
    run("bash", [join(dir, "scripts/build-idl.sh")]);
    run("pnpm", ["--dir", join(dir, "scripts"), "client"]);
  }
}

function newProgram(args: string[]): void {
  const rules = option(args, "--rules");
  const keypairOption = option(args, "--keypair");
  const publicNameOption = option(args, "--public-name");
  const noTest = args.includes("--no-test");
  const rest = args.filter((a) => a !== "--no-test");
  if (rest.length !== 1 || rules === undefined) usage();
  const name = rest[0];
  if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(name)) {
    throw new Error("The name must be lowercase letters, digits and single dashes, starting with a letter.");
  }
  ruleSetsOf(rules);
  const dest = join(PROGRAMS, name);
  if (existsSync(dest)) throw new Error(`${relative(ROOT, dest)} already exists.`);
  const publicName = publicNameOption ?? `Aviary Single-use AMM (${rules})`;
  checkPublicName(publicName);

  // The keypair first, outside the repo: if that fails, nothing has been written yet.
  const keypair = resolve(keypairOption ?? join(KEYS, `${name}.json`));
  if (!relative(ROOT, keypair).startsWith("..")) throw new Error("Keep the program keypair outside the repo.");
  if (existsSync(keypair)) {
    if (keypairOption === undefined) {
      throw new Error(`${keypair} already exists: pass --keypair ${keypair} to make it this program's address.`);
    }
    console.log(`Using the existing program keypair ${keypair}`);
  } else {
    mkdirSync(dirname(keypair), { recursive: true, mode: 0o700 });
    run("solana-keygen", ["new", "--no-bip39-passphrase", "--silent", "--outfile", keypair]);
  }
  const address = execFileSync("solana-keygen", ["pubkey", keypair], { encoding: "utf8" }).trim();

  const manifest: Manifest = { template: TEMPLATE, rules: rules as RuleSet, name, address, publicName };
  // Made in a scratch folder and moved into place only once it is whole, so a failure leaves
  // nothing behind and `new` can simply run again.
  withScratch((scratch) => {
    const made = join(scratch, name);
    generate(manifest, made);
    cpSync(made, dest, { recursive: true });
  });
  const cargoToml = join(PROGRAMS, "Cargo.toml");
  writeFileSync(cargoToml, addMember(readFileSync(cargoToml, "utf8"), name));
  console.log(`Made programs/${name} from the ${rules} rule set, at ${address}.`);
  buildIdlAndClient([dest]);
  if (noTest) return;
  run("cargo", ["build-sbf", "--manifest-path", join(dest, "Cargo.toml")]);
  run("cargo", ["test", "-p", name], PROGRAMS);
}

/** The cluster `ship` runs on: devnet, or a local validator for a rehearsal. */
export type ShipCluster = { url: string; local: boolean };

const DEVNET_URL = "https://api.devnet.solana.com";
const LOCAL_URL = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/;

/** Devnet, or a local validator's URL; never anything else (devnet only until Pipeline is on mainnet). */
export function shipCluster(url: string): ShipCluster {
  if (url === "devnet" || url === DEVNET_URL) return { url: DEVNET_URL, local: false };
  if (LOCAL_URL.test(url)) return { url, local: true };
  throw new Error(`ship runs on devnet or a local validator, not ${url}`);
}

/** The cluster's URL as seen from inside a Docker container: a local validator is the host's. */
export function dockerRpcUrl(cluster: ShipCluster): string {
  return cluster.local ? cluster.url.replace(/\/\/(127\.0\.0\.1|localhost)/, "//host.docker.internal") : "devnet";
}

/** The router market a demo's `--record` names. */
export function demoMarketOf(demoRecord: { record: [string, string][] }): string {
  const market = demoRecord.record.find(([label]) => label === "market")?.[1];
  if (market === undefined) throw new Error("the demo's record names no market");
  return market;
}

/** Where `ship` writes what it did. */
export function shipPaths(name: string, cluster: ShipCluster, out: string) {
  return cluster.local
    ? { deployments: join(out, "deployments.json"), demo: join(out, `devnet-demo-${name}.json`), report: join(out, "conformance.json") }
    : { deployments: join(ROOT, "deployments/devnet.json"), demo: join(ROOT, `deployments/devnet-demo-${name}.json`), report: join(PROGRAMS, name, REPORT) };
}

/** The merges the verified-build rule needs after a devnet deploy, as `ship` prints them (docs/toolchain.md, "Deploy to devnet"). */
export function nextSteps(name: string, market: string): string[] {
  const dir = `programs/${name}`;
  const raw = `https://raw.githubusercontent.com/imDev2023/testing-pipeline`;
  return [
    `1. The record: a PR of deployments/devnet.json, deployments/devnet-demo-${name}.json and ${dir}/${REPORT}; squash-merge it.`,
    `2. The metadata: in ${dir}/scripts run \`node publish.ts pin --report-commit <record-commit>\`, and merge ${dir}/metadata.json in a PR of its own.`,
    `3. With <record-commit> and <metadata-commit> the two merge commits, point the router at the pinned metadata and check everything published, from ${dir}/scripts:`,
    `   node demo.ts --cluster devnet --register-only --payer ${join(KEYS, "wallet.json")} --upgrade-authority ${join(KEYS, "upgrade-authority.json")} --metadata-uri ${raw}/<metadata-commit>/${dir}/metadata.json`,
    `   node publish.ts verify --uri ${raw}/<metadata-commit>/${dir}/metadata.json --market ${market}`,
  ];
}

/**
 * The deploy `ship --resume` builds on instead of deploying again: the one the record holds for
 * this program, and only while the cluster serves exactly its bytes (`onchainHash`, null when
 * nothing is deployed there), so a run stopped after its deploy by a flaky RPC goes on from the
 * demo without rebuilding and upgrading to the same bytes.
 */
export function resumableDeploy(deployments: { programs?: Record<string, { programId?: string; executableHash?: string }> }, name: string, address: string, onchainHash: string | null) {
  const deploy = deployments.programs?.[name];
  if (deploy?.programId !== address) throw new Error(`deployments records no deploy of ${name} at ${address}: ship without --resume`);
  if (onchainHash === null) throw new Error(`the cluster has nothing deployed at ${address}: ship without --resume`);
  if (onchainHash !== deploy.executableHash) throw new Error(`the cluster serves ${onchainHash}, not the recorded ${deploy.executableHash}: ship without --resume`);
  return deploy;
}

/** The executable hash the cluster serves at `address`, or null when nothing is deployed there. */
function onchainHash(cluster: ShipCluster, address: string): string | null {
  const shown = spawnSync("solana-verify", ["get-program-hash", "-u", cluster.url, address], { encoding: "utf8" });
  if (shown.status === 0) return shown.stdout.trim().split("\n").at(-1)!.trim();
  if (/could not find|not found|AccountNotFound/i.test(shown.stderr + shown.stdout)) return null;
  throw new Error(`solana-verify get-program-hash ${address} failed: ${shown.stderr.trim()}`);
}

/**
 * The changes in `git status --porcelain` output that keep `ship` from running on devnet: every
 * one but those scripts/deploy-devnet.sh allows, the deploy record and the program's release gate
 * records, which a deploy writes before its record PR (and which `--resume` reads).
 */
export function uncommittedChanges(porcelain: string, name: string): string[] {
  const allowed = (path: string) => path === "deployments/devnet.json" || path.startsWith(`deployments/release-gate/${name}/`);
  return porcelain
    .split("\n")
    .filter((line) => line.trim() !== "")
    // A rename reads `old -> new`: it is allowed only when both paths are.
    .filter((line) => !line.slice(3).split(" -> ").every(allowed));
}

const CANARY_IMAGE = "testing-pipeline-canary:ship";

function ship(args: string[]): void {
  const url = option(args, "--url") ?? "devnet";
  const pipelineCheck = resolve(option(args, "--pipeline-check") ?? join(ROOT, "fixtures/pipeline/target/release/pipeline-check"));
  const specPath = resolve(option(args, "--spec") ?? join(ROOT, "docs/spec/single-use-amm.md"));
  const outOption = option(args, "--out");
  const resume = args.includes("--resume");
  args = args.filter((a) => a !== "--resume");
  if (args.length !== 1) usage();
  const name = args[0];
  const cluster = shipCluster(url);
  const dir = join(PROGRAMS, name);
  if (!existsSync(join(dir, MANIFEST))) throw new Error(`programs/${name} has no ${MANIFEST}: ship runs on a program the generator made`);
  const manifest = JSON.parse(readFileSync(join(dir, MANIFEST), "utf8")) as Manifest;
  const lib = varsOf(manifest).LIB;

  // Everything that can stop the run is checked before anything is spent.
  const wallet = join(KEYS, "wallet.json");
  const upgradeAuthority = join(KEYS, "upgrade-authority.json");
  for (const key of [wallet, upgradeAuthority, join(KEYS, `${name}.json`)]) if (!existsSync(key)) throw new Error(`no key ${key}`);
  if (!existsSync(pipelineCheck)) throw new Error(`no pipeline-check at ${pipelineCheck}: cargo build --release -p pipeline-check in fixtures/pipeline (docs/toolchain.md)`);
  if (!existsSync(join(ROOT, "fixtures/router/pipeline.so"))) throw new Error("no fixtures/router/pipeline.so: run scripts/fetch-router.sh");
  const specText = readFileSync(specPath, "utf8");
  if (!cluster.local) {
    const changes = uncommittedChanges(execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], { cwd: ROOT, encoding: "utf8" }), name);
    if (changes.length > 0) throw new Error(`the worktree has changes: ship from a clean checkout of main\n  ${changes.join("\n  ")}`);
  }
  const out = cluster.local ? resolve(outOption ?? mkdtempSync(join(tmpdir(), `ship-${name}-`))) : ROOT;
  mkdirSync(out, { recursive: true });
  const paths = shipPaths(name, cluster, out);
  console.log(`== Canary's container image (crates/canary/Dockerfile)`);
  run("docker", ["build", "--quiet", "--platform", "linux/amd64", "-t", CANARY_IMAGE, "-f", "crates/canary/Dockerfile", "crates"]);

  if (cluster.local) {
    // A local validator's SOL is free; on devnet the keys are funded beforehand (docs/toolchain.md, "Wallet").
    for (const [key, sol] of [[wallet, "20"], [upgradeAuthority, "1"]] as const) run("solana", ["airdrop", "-u", cluster.url, sol, key]);
  }
  let deploy;
  if (resume) {
    deploy = resumableDeploy(JSON.parse(readFileSync(paths.deployments, "utf8")), name, manifest.address, onchainHash(cluster, manifest.address));
    console.log(`\n== ship step 1 of 4: the recorded deploy of ${deploy.commit}, executable hash ${deploy.executableHash}, which the cluster serves (--resume)`);
  } else {
    console.log(`\n== ship step 1 of 4: deploy (scripts/deploy-devnet.sh ${name})`);
    run("bash", ["scripts/deploy-devnet.sh", name, "--url", cluster.url, ...(cluster.local ? ["--record", paths.deployments] : [])]);
    deploy = JSON.parse(readFileSync(paths.deployments, "utf8")).programs[name];
    if (deploy?.programId !== manifest.address) throw new Error(`${paths.deployments} records no deploy of ${manifest.address}`);
  }

  console.log(`\n== ship step 2 of 4: register, create the demo market, buy and sell (programs/${name}/scripts/demo.ts)`);
  const demoRecordPath = join(withScratchDir(), "demo.json");
  run("node", ["demo.ts", "--cluster", cluster.url, "--payer", wallet, "--upgrade-authority", upgradeAuthority, "--record", demoRecordPath], join(dir, "scripts"));
  const demo = JSON.parse(readFileSync(demoRecordPath, "utf8"));
  const market = demoMarketOf(demo);

  console.log(`\n== ship step 3 of 4: pipeline-check --fail-on-warn on the demo market ${market}`);
  const checked = spawnSync(pipelineCheck, ["--url", cluster.local ? cluster.url : "devnet", "--market", market, "--fail-on-warn", "--json"], { encoding: "utf8", maxBuffer: 1 << 26, stdio: ["ignore", "pipe", "inherit"] });
  if (checked.error) throw checked.error;
  mkdirSync(dirname(paths.report), { recursive: true });
  writeFileSync(paths.report, checked.stdout);
  const report = JSON.parse(checked.stdout);
  console.log(`   ${JSON.stringify(report.summary)}, written to ${shown(paths.report)}`);
  if (checked.status !== 0 || report.summary?.warn !== 0 || report.summary?.fail !== 0) throw new Error(`pipeline-check reported ${JSON.stringify(report.summary)} on ${market}`);

  console.log(`\n== ship step 4 of 4: Canary on the demo market ${market}`);
  const canaryRun = spawnSync(
    "docker",
    ["run", "--rm", "--platform", "linux/amd64", "-v", `${join(dir, "idl")}:/idl:ro`, "--entrypoint", "/usr/local/bin/canary", CANARY_IMAGE, "run", "--url", dockerRpcUrl(cluster), "--market", market, "--idl", `/idl/${lib}.json`],
    { encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "inherit"] },
  );
  if (canaryRun.error) throw canaryRun.error;
  if (canaryRun.status !== 0) throw new Error(`canary run exited with ${canaryRun.status}`);
  const canary = JSON.parse(canaryRun.stdout) as { harness: string; records: (CanaryRecord & { slot: number })[] };
  const verdict = judgeCanary(canary, specText, manifest.rules);
  for (const record of canary.records) console.log(`   ${record.outcome.padEnd(7)} ${record.check}: ${record.reason}`);

  const shipped = {
    cluster: cluster.local ? cluster.url : "devnet",
    at: new Date().toISOString(),
    program: { name, rules: manifest.rules, ...deploy, history: undefined },
    metadataUri: demo.metadataUri,
    demo: demo.record,
    market,
    pipelineCheck: { report: shown(paths.report), checker: report.checker_version, slot: report.source?.slot, summary: report.summary },
    canary: {
      harness: canary.harness,
      slot: canary.records[0]?.slot,
      outcomes: verdict.outcomes,
      checks: canary.records.map(({ check, outcome, reason }) => ({ check, outcome, reason })),
    },
  };
  writeFileSync(paths.demo, `${JSON.stringify(shipped, null, 2)}\n`);
  console.log(`\nRecorded in ${shown(paths.demo)}`);
  if (!verdict.ok) throw new Error(`Canary does not pass the demo market:\n  ${verdict.problems.join("\n  ")}`);
  console.log(`Canary: no fail, and every warn named in ${shown(specPath)} (${JSON.stringify(verdict.outcomes)})`);
  if (cluster.local) {
    console.log(`\nA rehearsal on ${cluster.url}: every record is in ${out}.`);
    return;
  }
  console.log("\nNext, the merges the verified-build rule needs:");
  for (const line of nextSteps(name, market)) console.log(line);
}

/** A path as `ship` prints and records it: from the repo root inside it, whole outside it. */
function shown(path: string): string {
  const inside = relative(ROOT, path);
  return inside.startsWith("..") ? path : inside;
}

/** A fresh scratch folder for one run's working files, left for the system to clear. */
function withScratchDir(): string {
  return mkdtempSync(join(tmpdir(), "single-use-ship-"));
}

/** The directories of every program the generator made, by their `single-use.json`. */
function madePrograms(): string[] {
  return readdirSync(PROGRAMS)
    .sort()
    .map((entry) => join(PROGRAMS, entry))
    .filter((dir) => existsSync(join(dir, MANIFEST)));
}

function update(build: boolean): void {
  const dirs = madePrograms();
  for (const dir of dirs) {
    const manifest = JSON.parse(readFileSync(join(dir, MANIFEST), "utf8")) as Manifest;
    const made = withScratch((scratch) => {
      generate(manifest, scratch);
      return filesOf(scratch, { git: false });
    });
    for (const file of filesOf(dir)) if (!made.includes(file) && !isBuilt(file, manifest) && !isRecorded(file)) rmSync(join(dir, file));
    // A deploy's pins stay: the template's metadata is written again with them applied.
    const metadataPath = join(dir, METADATA);
    const pins = existsSync(metadataPath) ? pinsOf(readFileSync(metadataPath, "utf8")) : null;
    generate(manifest, dir);
    if (pins !== null && existsSync(metadataPath)) writeFileSync(metadataPath, pinnedMetadata(readFileSync(metadataPath, "utf8"), pins));
    console.log(`programs/${manifest.name}: made again from ${manifest.template}`);
  }
  if (build) buildIdlAndClient(dirs);
}

function check(): void {
  let failed = false;
  let checked = 0;
  for (const dir of madePrograms()) {
    const entry = relative(PROGRAMS, dir);
    checked += 1;
    const found = differences(dir);
    if (found.length === 0) {
      console.log(`programs/${entry}: as the template makes it`);
    } else {
      failed = true;
      for (const difference of found) console.error(`programs/${entry}/${difference}`);
    }
  }
  const made = madePrograms().map((dir) => (JSON.parse(readFileSync(join(dir, MANIFEST), "utf8")) as Manifest).rules);
  const missing = missingRuleSets(made);
  if (checked === 0 || missing.length > 0) {
    console.error(`No program made from the template has the rule set ${missing.join(", ")}: an example of each must stay (SINGLE-12).`);
  }
  if (failed) {
    console.error("A program differs from what its template makes: change templates/single-use-amm and make the program again, or drop its single-use.json once it is a client's own.");
  }
  if (failed || checked === 0 || missing.length > 0) process.exit(1);
  console.log(`${checked} programs checked against templates/single-use-amm.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, ...args] = process.argv.slice(2);
  if (command === "new") newProgram(args);
  else if (command === "check" && args.length === 0) check();
  else if (command === "update" && args.length === 0) update(true);
  else if (command === "update" && args.length === 1 && args[0] === "--no-build") update(false);
  else if (command === "ship") ship(args);
  else usage();
}
