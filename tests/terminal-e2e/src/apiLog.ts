// The local API's log (#255): the suite starts `terminal-api` with TERMINAL_API_LOG, and
// scripts/dev.ts copies everything wrangler prints into that file, beside the API's Durable Object
// state for this database (playwright.config.ts). The global setup notes how long it was when the
// tests began, and the global teardown fails the run on any uncaught Worker error logged since: CI's
// recorded run never shows what only a devnet run meets, and a run that passed while the API threw
// hundreds of times passed by luck.
import { existsSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";

/** The database's own name, which the API's state folder and its log are named after. */
export const databaseName = (url: string) => new URL(url).pathname.slice(1) || "default";

/** The log of the API this run starts, an absolute path, since the config, the API and the teardown each run from their own folder. */
export const apiLogPath = (databaseUrl: string) => fileURLToPath(new URL(`../../../apps/terminal-api/.wrangler/e2e/${databaseName(databaseUrl)}.log`, import.meta.url));

/** The environment variable through which the global setup tells the teardown where the log stood. */
const FROM = "E2E_API_LOG_FROM";

/** The log's length now, noted when the tests begin (the API is up by then: the global setup reads it). */
export function markApiLog(path: string): void {
  process.env[FROM] = String(existsSync(path) ? statSync(path).size : 0);
}

/** Each uncaught error the runtime reported, one line each, without the terminal's colours. */
export function uncaughtErrors(log: string): string[] {
  return stripVTControlCharacters(log)
    .split("\n")
    .filter((line) => /\bUncaught\b/.test(line))
    .map((line) => line.trim());
}

/**
 * The uncaught errors logged since `markApiLog`, or null when there is no log: an API this run did
 * not start (a devnet run reuses one already up), which was not started with TERMINAL_API_LOG.
 */
export function uncaughtSinceMark(path: string): string[] | null {
  if (!existsSync(path)) return null;
  const log = readFileSync(path);
  const from = Number(process.env[FROM] ?? 0);
  // A log shorter than the mark was written afresh since, by an API started after it.
  return uncaughtErrors(log.subarray(from <= log.length ? from : 0).toString("utf8"));
}
