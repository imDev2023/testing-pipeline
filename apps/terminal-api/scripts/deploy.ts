// `pnpm terminal:deploy [--set-rpc-url] [--set-canary-attester] [--set-gh-actions-token] [--set-telegram] [--from-branch]`: deploys Aviary's two devnet Workers together
// (docs/spec/pipescope-architecture.md, Environments; docs/toolchain.md, "Aviary's hosted devnet
// deployment"; #192), from a clean checkout of main's newest commit on origin, so what runs is that
// commit; `--from-branch` deploys a pull request's pushed commit instead, to check its criteria on
// the deployment before it merges:
//
// 1. the secrets of `terminal-api-devnet`: RPC_URL set and nothing that may be a wallet or LLM key
//    but Canary's attester (PIPESCOPE-37, CANARY-56); `--set-rpc-url` first puts the project .env's
//    RPC_URL through wrangler's stdin, so the key is never on a command line, and
//    `--set-canary-attester` puts ~/.config/testing-pipeline/devnet/canary-attester.json the same way,
//    and `--set-gh-actions-token` the project .env's GH_ACTIONS_TOKEN, the verified builds' GitHub
//    token (#128, PIPESCOPE-282), and `--set-telegram` the .env's TELEGRAM_BOT_TOKEN and
//    TELEGRAM_WEBHOOK_SECRET, and once the API is deployed points the bot's webhook at it
//    (scripts/telegramWebhook.ts);
// 2. the migrations, applied to Neon through NEON_DATABASE_URL (the project .env's direct
//    connection string; DATABASE_URL stays the local run's Docker Postgres);
// 3. the Telegram bot's alerts' queue, made when the deployment has none (#133), then
//    `terminal-api-devnet`, tagged with the commit, which `/health` then reports as its version;
// 4. `terminal-web-devnet`, built with NEXT_PUBLIC_API_URL set to the URL wrangler gave the API,
//    checked for the test wallet before it deploys, and tagged with the commit;
// 5. `/health` answering from that commit with Neon and the RPC reachable, the web's own `/health` from that commit too
//    (its deploy is tagged as the API's, #402), and the web's pages up.
//
// Wrangler runs on the account's own login (`wrangler login`), not the shared API token, which may
// not read Hyperdrive.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { parse as parseJsonc } from "jsonc-parser";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { commitProblem, deployedProblem, keypairProblem, secretsProblem, webDeployedProblem, workersDevUrl, type WebHealth } from "./deployChecks.ts";
import type { Health } from "../src/contract.ts";

const ROOT = resolve(import.meta.dirname, "../../..");
const API_DIR = resolve(import.meta.dirname, "..");
const WEB_DIR = resolve(ROOT, "apps/terminal-web");
const API_NAME = "terminal-api-devnet";
const WEB_NAME = "terminal-web-devnet";
/** How long `/health` may take to answer from the new version with everything reachable. */
const HEALTH_WAIT_MS = 180_000;

const setRpcUrl = process.argv.includes("--set-rpc-url");
const setCanaryAttester = process.argv.includes("--set-canary-attester");
const setGhActionsToken = process.argv.includes("--set-gh-actions-token");
/** Canary's attester key, outside the repo with the project's other devnet keys (docs/spec/pipescope-canary-attestations.md). */
const CANARY_ATTESTER_KEY = resolve(homedir(), ".config/testing-pipeline/devnet/canary-attester.json");
const fromBranch = process.argv.includes("--from-branch");
const setTelegram = process.argv.includes("--set-telegram");

/** The environment wrangler runs in: the account's login, so the shared API token is left out. */
const wranglerEnv = (extra: Record<string, string> = {}) => {
  const env: Record<string, string | undefined> = { ...process.env, ...extra };
  delete env.CLOUDFLARE_API_TOKEN;
  return env;
};

/**
 * Runs a command, showing its output as it goes, and gives back what it printed (only its standard
 * output with `stdoutOnly`, for output that is parsed); a failure stops the deploy with what it printed
 * on its standard error.
 */
function run(command: string, args: string[], options: { cwd: string; env?: Record<string, string | undefined>; input?: string; quiet?: boolean; stdoutOnly?: boolean }): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: options.cwd, env: options.env ?? process.env, stdio: ["pipe", "pipe", "pipe"] });
    let output = "";
    let errors = "";
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      if (!options.quiet) process.stdout.write(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      errors += chunk.toString();
      if (!options.stdoutOnly) output += chunk.toString();
      if (!options.quiet) process.stderr.write(chunk);
    });
    child.stdin.end(options.input ?? "");
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(output) : reject(new Error(`${command} ${args.slice(0, 3).join(" ")} exited with ${code}${options.quiet ? `:\n${errors.trim()}` : ""}`))));
  });
}

const step = (line: string) => console.log(`\n== ${line}`);
const fail = (line: string): never => {
  console.error(`\nterminal:deploy: ${line}`);
  process.exit(1);
};

// A clean checkout of main's newest commit on origin, or with --from-branch a pushed one, so the deployment is a known commit.
const git = async (...args: string[]) => (await run("git", args, { cwd: ROOT, quiet: true, stdoutOnly: true })).trim();
await git("fetch", "--quiet", "origin");
const head = await git("rev-parse", "HEAD");
const branches = await git("branch", "--remotes", "--contains", head);
const problem = commitProblem({ dirty: await git("status", "--porcelain"), head, main: await git("rev-parse", "origin/main"), pushed: branches !== "", fromBranch });
if (problem) fail(problem);
const commit = head.slice(0, 12);
const subject = (await git("log", "-1", "--format=%s")).slice(0, 100);
const neon = process.env.NEON_DATABASE_URL?.trim() || fail("NEON_DATABASE_URL is not set: it is the Neon project's direct connection string, in the project's .env.");

step(`the secrets of ${API_NAME}`);
if (setRpcUrl) {
  const rpcUrl = process.env.RPC_URL?.trim() || fail("RPC_URL is not set: it is the Helius devnet URL carrying Aviary's own key, in the project's .env.");
  await run("pnpm", ["exec", "wrangler", "secret", "put", "RPC_URL", "--env", "devnet"], { cwd: API_DIR, env: wranglerEnv(), input: rpcUrl });
}
if (setCanaryAttester) {
  const key = keypairProblem(CANARY_ATTESTER_KEY);
  const text = key.text ?? fail(key.problem!);
  await run("pnpm", ["exec", "wrangler", "secret", "put", "CANARY_ATTESTER", "--env", "devnet"], { cwd: API_DIR, env: wranglerEnv(), input: text });
}
if (setGhActionsToken) {
  const token = process.env.GH_ACTIONS_TOKEN?.trim() || fail("GH_ACTIONS_TOKEN is not set: it is the fine-grained GitHub token for this repository with Actions read and write, in the project's .env.");
  await run("pnpm", ["exec", "wrangler", "secret", "put", "GH_ACTIONS_TOKEN", "--env", "devnet"], { cwd: API_DIR, env: wranglerEnv(), input: token });
}
if (setTelegram) {
  for (const name of ["TELEGRAM_BOT_TOKEN", "TELEGRAM_WEBHOOK_SECRET"]) {
    if (!process.env[name]?.trim()) fail(`${name} is not set: it is in the project's .env (docs/toolchain.md, "Aviary's hosted devnet deployment").`);
  }
  // Checked before anything is stored: a token of another bot would leave a deployment that takes no update.
  await run("pnpm", ["exec", "tsx", "scripts/telegramWebhook.ts", "--check"], { cwd: API_DIR });
  for (const name of ["TELEGRAM_BOT_TOKEN", "TELEGRAM_WEBHOOK_SECRET"]) {
    const value = process.env[name]!.trim();
    await run("pnpm", ["exec", "wrangler", "secret", "put", name, "--env", "devnet"], { cwd: API_DIR, env: wranglerEnv(), input: value });
  }
}
// A Worker never deployed has no secrets; any other failure stops the deploy with wrangler's own words.
const secretsOutput = await run("pnpm", ["exec", "wrangler", "secret", "list", "--env", "devnet", "--format", "json"], { cwd: API_DIR, env: wranglerEnv(), quiet: true, stdoutOnly: true }).catch((e: unknown) =>
  e instanceof Error && /not found|does not exist|10007/i.test(e.message) ? "[]" : fail(`listing ${API_NAME}'s secrets failed: ${e instanceof Error ? e.message : String(e)}`),
);
const listed = JSON.parse(secretsOutput.slice(secretsOutput.indexOf("["))) as { name: string }[];
const secrets = secretsProblem(listed.map((s) => s.name));
if (secrets) fail(secrets);
console.log(`secrets: ${listed.map((s) => s.name).join(", ")}`);
if (!listed.some((s) => s.name === "TELEGRAM_BOT_TOKEN")) console.log("TELEGRAM_BOT_TOKEN is not set, so the Telegram bot takes no update: run again with --set-telegram (docs/spec/pipescope-telegram.md)");
if (!listed.some((s) => s.name === "CANARY_ATTESTER")) console.log("CANARY_ATTESTER is not set, so Canary writes no attestation: run again with --set-canary-attester (docs/spec/pipescope-canary-attestations.md)");
if (!listed.some((s) => s.name === "GH_ACTIONS_TOKEN")) console.log("GH_ACTIONS_TOKEN is not set, so no build is verified: run again with --set-gh-actions-token (docs/spec/pipescope-architecture.md, Verified builds)");

step("the migrations, on Neon");
await run("pnpm", ["--filter", "terminal-db", "migrate"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: neon } });

step("the Telegram bot's alerts' queue");
// Wrangler refuses to deploy a Worker bound to a queue that does not exist, so the deployment's queue is made the first time.
const wranglerConfig = parseJsonc(readFileSync(resolve(API_DIR, "wrangler.jsonc"), "utf8")) as { env: { devnet: { queues?: { producers: { queue: string }[] } } } };
for (const { queue } of wranglerConfig.env.devnet.queues?.producers ?? []) {
  const known = await run("pnpm", ["exec", "wrangler", "queues", "info", queue], { cwd: API_DIR, env: wranglerEnv(), quiet: true }).then(
    () => true,
    (e: unknown) => (e instanceof Error && /does not exist|not found|11000/i.test(e.message) ? false : fail(`reading the queue ${queue} failed: ${e instanceof Error ? e.message : String(e)}`)),
  );
  if (known) console.log(`${queue}: there`);
  else await run("pnpm", ["exec", "wrangler", "queues", "create", queue], { cwd: API_DIR, env: wranglerEnv() });
}

step(`${API_NAME}, at ${commit}`);
const apiOutput = await run("pnpm", ["exec", "wrangler", "deploy", "--env", "devnet", "--tag", commit, "--message", subject], { cwd: API_DIR, env: wranglerEnv() });
const api = workersDevUrl(apiOutput, API_NAME);

if (setTelegram) {
  step(`the Telegram bot's webhook, on ${api}`);
  await run("pnpm", ["exec", "tsx", "scripts/telegramWebhook.ts", api], { cwd: API_DIR });
}

step(`${WEB_NAME}, reading ${api}`);
await run("pnpm", ["exec", "opennextjs-cloudflare", "build"], { cwd: WEB_DIR, env: { ...process.env, NEXT_PUBLIC_API_URL: api } });
await run("node", ["scripts/check-no-test-wallet.ts"], { cwd: WEB_DIR });
// Tagged with the commit as the API is, so its own /health says which commit its pages are (#402).
const webOutput = await run("pnpm", ["exec", "opennextjs-cloudflare", "deploy", "--env", "devnet", "--tag", commit], { cwd: WEB_DIR, env: wranglerEnv() });
const web = workersDevUrl(webOutput, WEB_NAME);

step("the deployment answers");
const deadline = Date.now() + HEALTH_WAIT_MS;
let health: Health | null = null;
for (;;) {
  const why = await fetch(`${api}/health`, { signal: AbortSignal.timeout(20_000) })
    .then(async (response) => {
      health = (await response.json()) as Health;
      return deployedProblem(health, commit);
    })
    .catch((e: unknown) => `/health did not answer: ${e instanceof Error ? e.message : String(e)}`);
  if (!why) break;
  if (Date.now() > deadline) fail(`${why}, after ${HEALTH_WAIT_MS / 1000} s`);
  await new Promise((done) => setTimeout(done, 5_000));
}
console.log(JSON.stringify(health));
for (;;) {
  const why = await fetch(`${web}/health`, { signal: AbortSignal.timeout(20_000) })
    .then(async (response) => webDeployedProblem((await response.json()) as WebHealth, commit))
    .catch((e: unknown) => `the web's /health did not answer: ${e instanceof Error ? e.message : String(e)}`);
  if (!why) break;
  if (Date.now() > deadline) fail(`${why}, after ${HEALTH_WAIT_MS / 1000} s`);
  await new Promise((done) => setTimeout(done, 5_000));
}
for (const path of ["/", "/devnet"]) {
  const response = await fetch(`${web}${path}`, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) fail(`${web}${path} answered ${response.status}`);
}
console.log(`\nDeployed ${commit}:\n  ${api}\n  ${web}`);
