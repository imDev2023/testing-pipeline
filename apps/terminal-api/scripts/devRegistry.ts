// Where a local `terminal-api` and the web app built against it find each other (#269). The web
// Worker's server reads go over a service binding to the API (apps/terminal-web/wrangler.jsonc,
// PIPESCOPE-224), which `wrangler dev` connects through a registry of running Workers. Wrangler's
// default registry is one per machine, where every worktree's API registers as `terminal-api` and the
// last to start wins, so each local API registers in a registry of its own, named by its port, under
// the worktree: `scripts/dev.ts` for the API, and the web app's `scripts/with-api-registry.ts` from
// the port of the API URL it is built with. The e2e suite, the demos and the local run each meet only
// their own API.
import { join, resolve } from "node:path";

/** The local run's API port, when TERMINAL_API_PORT names none (and the web app's API URL when NEXT_PUBLIC_API_URL names none). */
export const LOCAL_API_PORT = 8811;

const WORKTREE = resolve(import.meta.dirname, "../../..");

/** The registry, for WRANGLER_REGISTRY_PATH, that a local API on `apiPort` and its web app share. */
export function devRegistryPath(apiPort: number | string): string {
  return join(WORKTREE, ".wrangler", "registry", String(apiPort));
}
