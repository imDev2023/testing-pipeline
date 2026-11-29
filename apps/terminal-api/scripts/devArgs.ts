// `wrangler dev`'s arguments for a local run of `terminal-api`, shared by `scripts/dev.ts` and
// `tests/devnet`'s LocalApi. A run started with `--enable-containers=false` (the Playwright suite,
// the devnet tests that run no Canary) has no Canary container, and the runtime refuses to
// construct one there, so it tells the Worker by `CANARY_CONTAINER_OFF`, and the `CanaryRun`
// objects hold no runs (#255).

/** The flag that leaves Canary's container out of a local run. */
export const CONTAINERS_OFF = "--enable-containers=false";

/** `args` as given, with `CANARY_CONTAINER_OFF` set when they leave the container out. */
export function wranglerDevArgs(args: readonly string[]): string[] {
  return args.includes(CONTAINERS_OFF) ? [...args, "--var", "CANARY_CONTAINER_OFF:true"] : [...args];
}
