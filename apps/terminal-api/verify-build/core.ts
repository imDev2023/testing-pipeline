// What `.github/workflows/verify-build.yml` runs (docs/spec/pipescope-architecture.md, Verified builds;
// PIPESCOPE-35, PIPESCOPE-279 to PIPESCOPE-283), with no dependency beyond Node itself, so the runner
// needs no install: Node 24 runs these files as they are (type stripping, so erasable syntax only).
// `plan.ts`, in the untrusted build job, clones the lead's commit and reads from it how to build it;
// `compare.ts`, in the trusted compare job, clones it again, reads the plan again from its own clone,
// hashes the program the build job uploaded against the deployed executable at the version's slot, and
// keeps the program's source for the explainer. Nothing here runs code from the lead's repository: the
// only place its code runs is solana-verify's Docker container, in the build job, which holds no secret
// and a token with no permissions.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";

/** Devnet only (the project's rule until Pipeline's router is on mainnet): the RPC both jobs read the chain through. */
export const DEVNET_RPC = "https://api.devnet.solana.com";

/** The build arguments an on-chain verification record may carry, as `solana-verify verify-from-repo` takes them. */
export type BuildArgs = { mount_path?: string; library_name?: string; arch?: Arch; base_image?: string; workspace_path?: string };
export type Arch = "v0" | "v1" | "v2" | "v3";
const ARCHES: readonly Arch[] = ["v0", "v1", "v2", "v3"];

/** One verified-build request, as the workflow's inputs give it, checked. */
export type Inputs = { request: string; program: string; deploySlot: number; repository: string; commit: string; path: string | null; args: BuildArgs };

const refused = (why: string): never => {
  throw new Error(`refused: ${why}`);
};
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const RELATIVE = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9._\-/]{1,200}$/;

/** A repository-relative path: no `..`, not absolute, no trailing slash. */
function relativePath(value: string, what: string): string {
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
    else if (key === "library_name") checked.library_name = /^[A-Za-z0-9_]{1,64}$/.test(text) ? text : refused("the library name");
    else if (key === "arch") checked.arch = (ARCHES as readonly string[]).includes(text) ? (text as Arch) : refused("the sBPF version");
    else if (key === "base_image") checked.base_image = /^[a-z0-9][a-z0-9./_:@-]{0,200}$/.test(text) ? text : refused("the base image");
    else refused(`the build argument ${key} is not one solana-verify's records carry`);
  }
  return { request, program, deploySlot: Number(slot), repository, commit, path: path ? relativePath(path, "the path") : null, args: checked };
}

/** What a Cargo.toml says of itself, as far as a build plan needs: a workspace, the library's name, the package's name. */
export function cargoManifest(text: string): { workspace: boolean; libName: string | null; packageName: string | null } {
  let section = "";
  let workspace = false;
  let libName: string | null = null;
  let packageName: string | null = null;
  for (const raw of text.split("\n")) {
    const line = raw.replace(/#.*$/, "").trim();
    const header = /^\[\s*([A-Za-z0-9_.-]+)\s*\]$/.exec(line);
    if (header) {
      section = header[1]!;
      if (section === "workspace") workspace = true;
      continue;
    }
    const name = /^name\s*=\s*["']([^"']+)["']$/.exec(line);
    if (name && section === "lib") libName = name[1]!;
    if (name && section === "package") packageName = name[1]!;
  }
  return { workspace, libName, packageName };
}

/** How to build a lead: the folder solana-verify mounts, the library it builds, and the program's own folder, all relative to the checkout. */
export type BuildPlan = { mountPath: string; libraryName: string; programDir: string };

const libraryOf = (manifest: ReturnType<typeof cargoManifest>) => manifest.libName ?? manifest.packageName?.replaceAll("-", "_") ?? null;

/** A file in the checkout that is a regular file, never a symbolic link (the lead's repository chooses where links point). */
const isFile = (path: string) => existsSync(path) && lstatSync(path).isFile();

/** Every Cargo.toml under `dir`, at most `depth` folders down, skipping build output and dependencies. */
function manifests(root: string, dir: string, depth: number): string[] {
  const out: string[] = [];
  const here = join(root, dir);
  if (isFile(join(here, "Cargo.toml"))) out.push(dir);
  if (depth === 0) return out;
  for (const name of readdirSync(here)) {
    if (name.startsWith(".") || name === "target" || name === "node_modules") continue;
    const child = dir ? posix.join(dir, name) : name;
    if (lstatSync(join(root, child)).isDirectory()) out.push(...manifests(root, child, depth - 1));
  }
  return out;
}

/**
 * The build plan for a lead, read from the checkout: a metadata lead names the program's folder, and
 * it is built from the nearest workspace above it (or itself) by its library's name; an on-chain
 * record names the mount path and the library, and the program's folder is the crate under the mount
 * path whose library has that name. Arguments a record gives win over what is read.
 */
export function buildPlan(root: string, lead: { path: string | null; args: BuildArgs }): BuildPlan {
  if (lead.path) {
    const manifestPath = join(root, lead.path, "Cargo.toml");
    if (!isFile(manifestPath)) refused(`${lead.path} has no Cargo.toml`);
    const own = cargoManifest(readFileSync(manifestPath, "utf8"));
    let mountPath = lead.path;
    for (let dir = lead.path; dir && dir !== "."; dir = posix.dirname(dir)) {
      const file = join(root, dir, "Cargo.toml");
      if (isFile(file) && cargoManifest(readFileSync(file, "utf8")).workspace) {
        mountPath = dir;
        break;
      }
    }
    if (lead.args.mount_path !== undefined) mountPath = lead.args.mount_path;
    const libraryName = lead.args.library_name ?? libraryOf(own) ?? refused(`${lead.path}/Cargo.toml names no package`);
    return { mountPath, libraryName, programDir: lead.path };
  }
  const libraryName = lead.args.library_name ?? refused("the lead names no program: no path and no library name");
  const mountPath = lead.args.mount_path ?? "";
  const programDir = manifests(root, mountPath, 4).find((dir) => libraryOf(cargoManifest(readFileSync(join(root, dir, "Cargo.toml"), "utf8"))) === libraryName);
  return { mountPath, libraryName, programDir: programDir ?? refused(`no crate under ${mountPath || "the repository"} builds ${libraryName}`) };
}

/** The sBPF version an ELF's header flags name (e_flags, at byte 48 of a 64-bit ELF header), which `--arch` must match. */
export function archOfElf(head: Uint8Array): Arch {
  if (head[0] !== 0x7f || head[1] !== 0x45 || head[2] !== 0x4c || head[3] !== 0x46) refused("the deployed program is not an ELF");
  const flags = new DataView(head.buffer, head.byteOffset, head.byteLength).getUint32(48, true);
  return ARCHES[flags] ?? refused(`the deployed program's ELF flags (${flags}) name no sBPF version solana-verify builds`);
}

/** The loader-v3 ProgramData header: a 4-byte tag, the deploy slot, then the upgrade authority as an option of 33 bytes. */
const PROGRAM_DATA_HEADER = 45;

/** A ProgramData account's deploy slot and executable. */
export function programDataOf(data: Uint8Array): { deploySlot: number; executable: Uint8Array } {
  if (data.length < PROGRAM_DATA_HEADER || data[0] !== 3) refused("the account is not a ProgramData account");
  return { deploySlot: Number(new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(4, true)), executable: data.subarray(PROGRAM_DATA_HEADER) };
}

/** The executable's SHA-256 without its trailing zero bytes, as `solana-verify get-executable-hash` and `get-program-hash` compute it. */
export function executableSha256(bytes: Uint8Array): string {
  let end = bytes.length;
  while (end > 0 && bytes[end - 1] === 0) end--;
  return createHash("sha256").update(bytes.subarray(0, end)).digest("hex");
}

export type Outcome = "match" | "mismatch" | "superseded" | "build-failed" | "program-missing" | "refused";

/**
 * What a comparison found: a match only when the build gave the bytes deployed at the version's own
 * slot; a program upgraded since is superseded, since the version's bytes are no longer on chain.
 */
export function outcomeOf({ built, onchain, deploySlot }: { built: string | null; onchain: { deploySlot: number; sha256: string } | null; deploySlot: number }): Outcome {
  if (!onchain) return "program-missing";
  if (built === null) return "build-failed";
  if (onchain.deploySlot !== deploySlot) return "superseded";
  return built === onchain.sha256 ? "match" : "mismatch";
}

/** The most bytes of source the compare job keeps for the explainer, whose excerpts take far less (`EVIDENCE_LIMITS.sourceCharacters`). */
export const SOURCE_BUNDLE_BYTES = 1_000_000;

/**
 * The program's Rust sources under its `src/`, by their paths in the repository, in path order, up to
 * `bytes` in all. A symbolic link is never followed: the lead's repository chooses where its links
 * point, and one pointing out of the checkout would put the runner's own files in the artifact.
 */
export function sourceBundle(root: string, programDir: string, { bytes = SOURCE_BUNDLE_BYTES }: { bytes?: number } = {}): { files: { path: string; text: string }[]; left_out: number } {
  const all: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(join(root, dir)).sort()) {
      const child = posix.join(dir, name);
      const stat = lstatSync(join(root, child));
      if (stat.isDirectory()) walk(child);
      else if (name.endsWith(".rs") && stat.isFile()) all.push(child);
    }
  };
  const start = posix.join(programDir, "src");
  // The program's folder and every folder above it inside the checkout must be real folders too.
  const real = start.split("/").every((_, i, parts) => {
    const at = join(root, ...parts.slice(0, i + 1));
    return existsSync(at) && lstatSync(at).isDirectory();
  });
  if (real) walk(start);
  all.sort();
  const files: { path: string; text: string }[] = [];
  let spent = 0;
  let leftOut = 0;
  for (const path of all) {
    const text = readFileSync(join(root, path), "utf8");
    const size = Buffer.byteLength(text);
    if (spent + size > bytes) {
      leftOut++;
      continue;
    }
    files.push({ path, text });
    spent += size;
  }
  return { files, left_out: leftOut };
}

/**
 * Clones the lead's repository into `dir` and checks out its commit, over https only, with no
 * submodules and no prompt; returns the full commit id. Cloning runs none of the repository's code.
 */
export function cloneAt(repository: string, commit: string, dir: string): string {
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "protocol.allow=never", "-c", "protocol.https.allow=always", "-c", "core.hooksPath=/dev/null", ...args], {
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_LFS_SKIP_SMUDGE: "1" },
      stdio: ["ignore", "pipe", "inherit"],
      maxBuffer: 16 * 1024 * 1024,
    })
      .toString()
      .trim();
  git("clone", "--quiet", "--filter=blob:none", "--no-checkout", "--", repository, dir);
  git("-C", dir, "checkout", "--quiet", "--detach", commit);
  return git("-C", dir, "rev-parse", "HEAD");
}

/** Calls the devnet RPC. */
export async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(DEVNET_RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    const body = (await response.json().catch(() => null)) as { result?: T; error?: { message: string } } | null;
    if (response.ok && body && "result" in body) return body.result as T;
    if (attempt >= 5) throw new Error(`${method} failed: ${response.status} ${body?.error?.message ?? ""}`);
    await new Promise((resolve) => setTimeout(resolve, 2_000 * attempt));
  }
}

/** The program's ProgramData account, read whole or from `slice`; null when the program is gone or is not loader-v3's. */
export async function readProgramData(program: string, slice?: { offset: number; length: number }): Promise<Uint8Array | null> {
  const account = await rpc<{ value: { data: { parsed?: { type: string; info: { programData?: string } } } } | null }>("getAccountInfo", [program, { encoding: "jsonParsed", commitment: "finalized" }]);
  const programData = account.value?.data?.parsed?.type === "program" ? account.value.data.parsed.info.programData : undefined;
  if (!programData) return null;
  const data = await rpc<{ value: { data: [string, string] } | null }>("getAccountInfo", [programData, { encoding: "base64", commitment: "finalized", ...(slice ? { dataSlice: slice } : {}) }]);
  return data.value ? Uint8Array.from(Buffer.from(data.value.data[0], "base64")) : null;
}

/** The result the compare job uploads, which `terminal-api` reads (`src/verifiedBuildResult.ts` holds its schema). */
export type VerifyResultData = {
  schema: "aviary-verify-build/1";
  request: string;
  program: string;
  deploy_slot: number;
  repository: string;
  /** The full commit id the compare job's own clone resolved, or the lead's as given when it could not clone. */
  commit: string;
  plan: { mount_path: string; library_name: string; program_dir: string; arch: Arch | null; base_image: string | null } | null;
  built_sha256: string | null;
  onchain: { deploy_slot: number; sha256: string } | null;
  outcome: Outcome;
  /** Why the outcome is what it is, when it is not a match or a mismatch. */
  detail: string | null;
};

/** Appends `name=value` lines to the step's outputs file, or prints them outside a runner. */
export function setOutputs(values: Record<string, string>): void {
  const lines = Object.entries(values).map(([k, v]) => `${k}=${v.replace(/[\r\n]/g, "")}\n`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, lines.join(""));
  else process.stdout.write(lines.join(""));
}
