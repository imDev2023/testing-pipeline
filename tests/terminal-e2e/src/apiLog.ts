// The local API's log (#255): the suite starts `terminal-api` with TERMINAL_API_LOG, and
// scripts/dev.ts copies everything wrangler prints into that file, beside the API's Durable Object
// state for this database (playwright.config.ts). The global setup notes how long it was when the
// run began, and the global teardown fails the run on any uncaught Worker error logged since: CI's
// recorded run never shows what only a devnet run meets, and a run that passed while the API threw
// hundreds of times passed by luck.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";

/** The database's own name, decoded, which the API's state folder and its log are named after. */
export function databaseName(url: string): string {
  const name = decodeURIComponent(new URL(url).pathname.slice(1)) || "default";
  if (/[/\\]/.test(name)) throw new Error(`the database's name ${JSON.stringify(name)} cannot name a folder`);
  return name;
}

/** The API's folder; a real path, never a URL's (CLAUDE.md, paths with spaces). */
const API_DIR = fileURLToPath(new URL("../../../apps/terminal-api/", import.meta.url));

/** The API's state folder for this database, relative to the API's folder, where wrangler runs. */
export const apiStateDir = (databaseUrl: string) => `.wrangler/e2e/${databaseName(databaseUrl)}`;

/** The log of the API this run starts, beside its state folder: an absolute path, since the config, the API and the teardown each run from their own folder. */
export const apiLogPath = (databaseUrl: string) => join(API_DIR, `${apiStateDir(databaseUrl)}.log`);

/** The environment variable through which the global setup tells the teardown where the log stood. */
const FROM = "E2E_API_LOG_FROM";

/** The log's length now, noted when the run begins (the API is up by then: the global setup reads it). */
export function markApiLog(path: string): void {
  process.env[FROM] = String(existsSync(path) ? statSync(path).size : 0);
}

/** A line where the runtime reports an uncaught error, after the terminal's colours are taken out: `✘ [ERROR] Uncaught …`. */
const UNCAUGHT = /^(?:✘ \[ERROR\] )?(Uncaught\b.*)$/;

/** Each uncaught error the runtime reported, from the word "Uncaught" on. */
export function uncaughtErrors(log: string): string[] {
  return stripVTControlCharacters(log)
    .split("\n")
    .flatMap((line) => UNCAUGHT.exec(line.trim())?.[1] ?? []);
}

/**
 * The uncaught errors logged since `markApiLog`, or null when this run's API did not write the log:
 * one it did not start (a devnet run reuses one already up), whose output goes elsewhere. The setup's
 * own requests are logged, so a log this run's API writes always grows.
 */
export function uncaughtSinceMark(path: string): string[] | null {
  if (!existsSync(path)) return null;
  const log = readFileSync(path);
  const from = Number(process.env[FROM] ?? 0);
  if (log.length === from) return null;
  // A log shorter than the mark was written afresh since, by an API started after it.
  return uncaughtErrors(log.subarray(from < log.length ? from : 0).toString("utf8"));
}
