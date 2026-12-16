// The checks `pnpm terminal:deploy` (./deploy.ts) makes before and after it deploys Aviary's devnet
// Workers (#192), kept apart so they are tested in Node (test/deploy-checks.test.ts).
import { readFileSync } from "node:fs";
import type { Health } from "../src/contract.ts";

/**
 * The secrets `terminal-api-devnet` may hold (docs/spec/pipescope-architecture.md, "terminal-api"):
 * RPC_URL, the Helius devnet URL carrying Aviary's own key, the verified builds' GitHub token, and
 * Canary's attester, the one key it holds, whose only power is writing Canary's attestations under
 * the operator's credential (CANARY-56), and the Telegram bot's token, which can only send messages as
 * the bot, with the webhook's secret token (PIPESCOPE-62); never another wallet's key or an LLM key
 * (PIPESCOPE-37).
 */
export const ALLOWED_SECRETS = ["RPC_URL", "GH_ACTIONS_TOKEN", "CANARY_ATTESTER", "TELEGRAM_BOT_TOKEN", "TELEGRAM_WEBHOOK_SECRET"];

/** The `https://<name>.<subdomain>.workers.dev` URL wrangler printed for the Worker `name`, which `deploy` names on its own line. */
export function workersDevUrl(output: string, name: string): string {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const found = output.match(new RegExp(`https://${escaped}\\.[a-z0-9-]+\\.workers\\.dev`));
  if (!found) throw new Error(`wrangler printed no workers.dev URL for ${name}`);
  return found[0];
}

/** What is wrong with the secrets the API holds, by name, or null: RPC_URL set, and nothing outside ALLOWED_SECRETS. */
export function secretsProblem(names: string[]): string | null {
  if (!names.includes("RPC_URL")) return "RPC_URL is not set on terminal-api-devnet: run again with --set-rpc-url, which puts the project .env's RPC_URL (Aviary's own Helius key) through wrangler's stdin";
  const others = names.filter((name) => !ALLOWED_SECRETS.includes(name)).sort();
  return others.length ? `terminal-api-devnet holds secrets it must not: ${others.join(", ")} (PIPESCOPE-37)` : null;
}

/** What keeps `/health` from showing the deploy done, or null: it answers from `commit` (the version's tag), with the database and the RPC reachable. */
export function deployedProblem(health: Health, commit: string): string | null {
  if (health.version.tag !== commit) return `/health answers from ${health.version.tag || "an untagged version"}, not ${commit} yet`;
  if (!health.ok) {
    const failing = [health.database.ok ? null : `database: ${health.database.error}`, health.rpc.ok ? null : `rpc: ${health.rpc.error}`].filter(Boolean);
    return `/health is not ok: ${failing.join("; ")}`;
  }
  return null;
}

/** What terminal-web's /health answers (apps/terminal-web/src/app/health/route.ts): its version, with the tag its deploy gave it. */
export type WebHealth = { ok: boolean; version: { id: string; tag: string | null; timestamp: string | null } | null };

/** Why the web Worker is not yet serving the commit deployed, or null: it is deployed after the API and apart from it (#402). */
export function webDeployedProblem(health: WebHealth, commit: string): string | null {
  const tag = health.version?.tag;
  return tag === commit ? null : `the web's /health answers from ${tag || "an untagged version"}, not ${commit} yet`;
}

/**
 * What keeps the checkout's commit from being deployed, or null: a clean checkout, so the deployment
 * is a commit, and that commit main's newest on origin (PIPESCOPE-96), unless `--from-branch` deploys
 * a pushed commit of a pull request on purpose, to check its criteria on the deployment before it merges.
 */
export function commitProblem({ dirty, head, main, pushed, fromBranch }: { dirty: string; head: string; main: string; pushed: boolean; fromBranch: boolean }): string | null {
  if (dirty) return `the checkout has changes; commit them first, so what is deployed is a commit:\n${dirty}`;
  if (head === main) return null;
  if (!fromBranch) return `${head} is not origin/main's newest commit (${main}): deploy main, or pass --from-branch to deploy a pull request's pushed commit on purpose`;
  return pushed ? null : `${head} is on no branch on origin: push it first, so the deployed commit can be found`;
}

/**
 * A keypair file's text, as `solana-keygen` writes it, or what is wrong with it: missing, not JSON, or
 * not 64 whole numbers from 0 to 255, which `Uint8Array.from` would otherwise wrap into another key.
 */
export function keypairProblem(path: string): { text: string; problem: null } | { text: null; problem: string } {
  let text: string;
  try {
    text = readFileSync(path, "utf8").trim();
  } catch {
    return { text: null, problem: `${path} cannot be read: make Canary's attester with solana-keygen first (docs/spec/pipescope-canary-attestations.md, "Who writes it")` };
  }
  let bytes: unknown;
  try {
    bytes = JSON.parse(text);
  } catch {
    return { text: null, problem: `${path} is not a keypair file: it is not JSON` };
  }
  const ok = Array.isArray(bytes) && bytes.length === 64 && bytes.every((b) => Number.isInteger(b) && b >= 0 && b <= 255);
  return ok ? { text, problem: null } : { text: null, problem: `${path} is not a keypair file: it must hold 64 whole numbers from 0 to 255` };
}
