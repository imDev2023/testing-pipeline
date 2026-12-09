// `wrangler dev`'s arguments and the owner's secrets for a local run of `terminal-api`, shared by `scripts/dev.ts` and
// `tests/devnet`'s LocalApi. A run started with Canary's container left out (the Playwright suite,
// the devnet tests that run no Canary) has no container, and the runtime refuses to construct one
// there, so it tells the Worker by `CANARY_CONTAINER_OFF`, and the `CanaryRun` objects hold no runs
// (#255).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "jsonc-parser";

/** Whether `args` leave Canary's container out, in any of the ways wrangler takes it. */
export function containersOff(args: readonly string[]): boolean {
  return args.some((arg, i) => arg === "--enable-containers=false" || arg === "--no-enable-containers" || (arg === "--enable-containers" && args[i + 1] === "false"));
}

/** `args` as given, with `CANARY_CONTAINER_OFF` set when they leave the container out. */
export function wranglerDevArgs(args: readonly string[]): string[] {
  return containersOff(args) ? [...args, "--var", "CANARY_CONTAINER_OFF:true"] : [...args];
}

// The owner's secrets (#365). wrangler dev takes each secret the Worker declares (wrangler.jsonc,
// `secrets.required`) from the shell, and direnv puts the project's .env in every shell, so a local run
// would otherwise hold the real Telegram bot's token, the verified builds' GitHub token and anything
// else declared there: the Playwright suite's API answering as the real bot, or dispatching real builds.
// Each is passed on only with its own switch set to 1, and a secret declared later has none until it is
// given one here; RPC_URL is the run's own, which every local run needs.

/** The switch that passes each owner secret to a local run, and what it turns on. */
export const OWNER_SECRET_SWITCHES: Record<string, string> = {
  // Real verified builds dispatched for every lead (#128).
  GH_ACTIONS_TOKEN: "TERMINAL_API_VERIFIED_BUILDS",
  // The bot's webhook taking updates as the real bot (#131's local check against Telegram).
  TELEGRAM_BOT_TOKEN: "TERMINAL_API_TELEGRAM",
  TELEGRAM_WEBHOOK_SECRET: "TERMINAL_API_TELEGRAM",
  // Canary's attestations written on devnet (#318).
  CANARY_ATTESTER: "TERMINAL_API_CANARY_ATTESTER",
};

/** The secrets the Worker declares, as wrangler.jsonc names them. */
export function readRequiredSecrets(): string[] {
  const config = parse(readFileSync(resolve(import.meta.dirname, "../wrangler.jsonc"), "utf8")) as { secrets?: { required?: string[] } };
  return config.secrets?.required ?? [];
}

/** Each declared secret but RPC_URL as a local run gets it: its value from `env` when its switch is 1, and empty otherwise. */
export function ownerSecrets(env: Record<string, string | undefined>, required: readonly string[] = readRequiredSecrets()): Record<string, string> {
  return Object.fromEntries(
    required.filter((name) => name !== "RPC_URL").map((name) => {
      const flag = OWNER_SECRET_SWITCHES[name];
      return [name, flag !== undefined && env[flag] === "1" ? (env[name] ?? "") : ""];
    }),
  );
}
