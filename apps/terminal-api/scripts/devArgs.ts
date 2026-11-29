// `wrangler dev`'s arguments for a local run of `terminal-api`, shared by `scripts/dev.ts` and
// `tests/devnet`'s LocalApi. A run started with Canary's container left out (the Playwright suite,
// the devnet tests that run no Canary) has no container, and the runtime refuses to construct one
// there, so it tells the Worker by `CANARY_CONTAINER_OFF`, and the `CanaryRun` objects hold no runs
// (#255).

/** Whether `args` leave Canary's container out, in any of the ways wrangler takes it. */
export function containersOff(args: readonly string[]): boolean {
  return args.some((arg, i) => arg === "--enable-containers=false" || arg === "--no-enable-containers" || (arg === "--enable-containers" && args[i + 1] === "false"));
}

/** `args` as given, with `CANARY_CONTAINER_OFF` set when they leave the container out. */
export function wranglerDevArgs(args: readonly string[]): string[] {
  return containersOff(args) ? [...args, "--var", "CANARY_CONTAINER_OFF:true"] : [...args];
}
