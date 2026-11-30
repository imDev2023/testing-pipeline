// `node scripts/with-api-registry.ts "<command>"`: runs a local web app (`next dev`, or the OpenNext
// build and its preview) in the dev registry of the API it is built against (#269), named by the port
// of NEXT_PUBLIC_API_URL (the local run's API when it names none), so the server reads' service
// binding reaches that API and no other worktree's (terminal-api's scripts/devRegistry.ts). A
// WRANGLER_REGISTRY_PATH already set is kept.
import { spawn } from "node:child_process";
import { devRegistryPath, LOCAL_API_PORT } from "terminal-api/dev-registry";

const command = process.argv.slice(2).join(" ");
if (!command) {
  console.error('usage: node scripts/with-api-registry.ts "<command>"');
  process.exit(2);
}
const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? `http://localhost:${LOCAL_API_PORT}`;
const { hostname, port: apiPort } = new URL(apiUrl);
// The binding reaches only a local API run from this worktree, so a web app built against any other
// would render every server read as a failure: say so now rather than on every page.
if (!["localhost", "127.0.0.1", "[::1]"].includes(hostname) || !apiPort) {
  console.error(`with-api-registry: NEXT_PUBLIC_API_URL is ${apiUrl}, not a local API (http://localhost:<port>) run from this worktree, which the web app's server reads reach over their binding; the hosted web app is deployed with pnpm terminal:deploy.`);
  process.exit(2);
}
const child = spawn(command, { shell: true, stdio: "inherit", env: { WRANGLER_REGISTRY_PATH: devRegistryPath(apiPort), ...process.env, NEXT_PUBLIC_API_URL: apiUrl } });
child.on("close", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => child.kill(signal));
