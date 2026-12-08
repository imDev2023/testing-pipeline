// The checks of a verified build's inputs (docs/spec/pipescope-architecture.md, Verified builds;
// PIPESCOPE-280, PIPESCOPE-281), with no import at all, so both the workflow's scripts (./core.ts) and
// `terminal-api`, which checks a lead before it dispatches it (../src/verifiedBuilds.ts), run the same
// checks.

/** The build arguments an on-chain verification record may carry, as `solana-verify verify-from-repo` takes them. */
export type BuildArgs = { mount_path?: string; library_name?: string; arch?: Arch; base_image?: string; workspace_path?: string };
export type Arch = "v0" | "v1" | "v2" | "v3";
export const ARCHES: readonly Arch[] = ["v0", "v1", "v2", "v3"];

/** One verified-build request, as the workflow's inputs give it, checked. */
export type Inputs = { request: string; program: string; deploySlot: number; repository: string; commit: string; path: string | null; args: BuildArgs };

export const refused = (why: string): never => {
  throw new Error(`refused: ${why}`);
};
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const RELATIVE = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9._\-/]{1,200}$/;

/** A repository-relative path: no `..`, not absolute, no trailing slash. */
export function relativePath(value: string, what: string): string {
  const path = value.replace(/\/+$/, "");
  if (!RELATIVE.test(path)) refused(`${what} must be a path inside the repository`);
  return path;
}

/** The workflow's inputs, from the environment the job passes them in (never interpolated into a shell), checked one by one. */
export function checkInputs(env: Record<string, string | undefined>): Inputs {
  const request = env.REQUEST ?? "";
  if (!/^[A-Za-z0-9-]{8,64}$/.test(request)) refused("the request id");
  const program = env.PROGRAM ?? "";
  if (!ADDRESS.test(program)) refused("the program must be an address");
  const slot = env.DEPLOY_SLOT ?? "";
  if (!/^\d{1,15}$/.test(slot)) refused("the deploy slot must be a whole number");
  const repository = env.REPOSITORY ?? "";
  if (!/^https:\/\/[A-Za-z0-9.-]+(?::\d+)?\/[A-Za-z0-9._\-/]+?(?:\.git)?$/.test(repository)) refused("the repository must be an https URL of a git repository");
  const commit = env.COMMIT ?? "";
  if (!/^[0-9a-f]{7,40}$/.test(commit)) refused("the commit must be a hex commit id");
  const path = env.PATH_IN_REPO ?? "";
  let args: Record<string, unknown> = {};
  if (env.BUILD_ARGS) {
    try {
      args = JSON.parse(env.BUILD_ARGS) as Record<string, unknown>;
    } catch {
      refused("the build arguments must be JSON");
    }
    if (!args || typeof args !== "object" || Array.isArray(args)) refused("the build arguments must be an object");
  }
  const checked: BuildArgs = {};
  for (const [key, value] of Object.entries(args)) {
    if (typeof value !== "string") refused(`the build argument ${key} must be text`);
    const text = value as string;
    if (key === "mount_path" || key === "workspace_path") checked[key] = text === "" ? "" : relativePath(text, key);
    else if (key === "library_name") checked.library_name = LIBRARY_NAME.test(text) ? text : refused("the library name");
    else if (key === "arch") checked.arch = (ARCHES as readonly string[]).includes(text) ? (text as Arch) : refused("the sBPF version");
    else if (key === "base_image") checked.base_image = /^[a-z0-9][a-z0-9./_:@-]{0,200}$/.test(text) ? text : refused("the base image");
    else refused(`the build argument ${key} is not one solana-verify's records carry`);
  }
  return { request, program, deploySlot: Number(slot), repository, commit, path: path ? relativePath(path, "the path") : null, args: checked };
}

/** A library name solana-verify may be given: a Rust identifier, which can name no path. */
export const LIBRARY_NAME = /^[A-Za-z0-9_]{1,64}$/;
