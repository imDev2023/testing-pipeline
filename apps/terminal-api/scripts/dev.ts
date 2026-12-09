// `pnpm --filter terminal-api dev`: the local run of `terminal-api` (docs/toolchain.md, "Aviary's
// local run"): `wrangler dev` against devnet and the Docker Postgres, from the project's .env,
// which direnv loads (RPC_URL on a Helius devnet key, DATABASE_URL on the Docker Postgres).
// The RPC's URL carries its key, so it reaches wrangler through the environment and never on a
// command line, where `ps` would show it.
//
// TERMINAL_API_LOG names a file that gets a copy of everything wrangler prints, written afresh on
// each start: the Playwright suite reads it for uncaught Worker errors (tests/terminal-e2e, #255).
//
// The API registers in the dev registry of its port (./devRegistry.ts, #269), where the web app built
// against it finds it for its service binding, unless WRANGLER_REGISTRY_PATH names another.
//
// The owner's secrets, which direnv puts in every shell from the project's .env, are passed on only
// with their switches (./devArgs.ts, #365): GH_ACTIONS_TOKEN with TERMINAL_API_VERIFIED_BUILDS=1, so a
// local run (the Playwright suite's too) dispatches no real verified build (#128), the Telegram bot's
// token and webhook secret with TERMINAL_API_TELEGRAM=1, so it never answers as the real bot (#131),
// and CANARY_ATTESTER with TERMINAL_API_CANARY_ATTESTER=1, so it writes no attestation (#318).
import { spawn } from "node:child_process";
import { mkdirSync, openSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import { ownerSecrets, wranglerDevArgs } from "./devArgs.ts";
import { devRegistryPath, LOCAL_API_PORT } from "./devRegistry.ts";

/** 8811, or TERMINAL_API_PORT, so a second worktree's local run (another session's tests) can stand beside the first. */
export const API_PORT = Number(process.env.TERMINAL_API_PORT ?? LOCAL_API_PORT);

const missing = ["RPC_URL", "DATABASE_URL"].filter((name) => !process.env[name]);
if (missing.length) {
  console.error(`${missing.join(" and ")} not set: put them in the project's .env (see .env.example) and let direnv load it.`);
  process.exit(1);
}

const logPath = process.env.TERMINAL_API_LOG;
const child = spawn("pnpm", ["exec", "wrangler", "dev", "--port", String(API_PORT), "--test-scheduled", ...wranglerDevArgs(process.argv.slice(2))], {
  stdio: logPath ? ["inherit", "pipe", "pipe"] : "inherit",
  env: {
    WRANGLER_REGISTRY_PATH: devRegistryPath(API_PORT),
    ...process.env,
    CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE: process.env.DATABASE_URL,
    ...ownerSecrets(process.env),
  },
});
if (logPath) {
  // Written synchronously, so whatever wrangler printed is in the file by the time a reader looks;
  // a write that fails (a full disk) ends the copy with a warning, never the run.
  mkdirSync(dirname(logPath), { recursive: true });
  let log: number | null = openSync(logPath, "w");
  const copy = (chunk: Buffer) => {
    if (log === null) return;
    try {
      writeSync(log, chunk);
    } catch (e) {
      log = null;
      console.error(`dev.ts: stopped copying wrangler's output to ${logPath}: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  // A reader that went away (Playwright at its end) is no reason to stop.
  process.stdout.on("error", () => {});
  process.stderr.on("error", () => {});
  child.stdout!.on("data", (chunk: Buffer) => (process.stdout.write(chunk), copy(chunk)));
  child.stderr!.on("data", (chunk: Buffer) => (process.stderr.write(chunk), copy(chunk)));
}
// "close", not "exit": it comes once wrangler's output is read to its end, so its last lines are kept.
child.on("close", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => child.kill(signal));
