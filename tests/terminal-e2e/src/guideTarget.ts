// Whether a deployment serves this checkout's pages, for the guide's screenshot run (src/guide-screenshots.spec.ts, #402):
// its shots from the hosted deployment must show the pages this checkout holds, so it refuses to shoot one whose
// commit, the tag its /health names, differs from this checkout in anything Aviary's two Workers are built from.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** This repository's root. */
export const REPO_ROOT = join(import.meta.dirname, "..", "..", "..");

/** Aviary's two Workers, whose pages the guide shows. */
const WORKERS = ["apps/terminal-web", "apps/terminal-api"];
/**
 * Built into a Worker without being a workspace package: the lock and the workspace file, which pins Pipeline's SDK
 * (its `catalog:`), and the folder terminal-api's Canary container image is built from (its wrangler.jsonc,
 * `image_build_context`), whose binary writes the sentences Canary's shots show.
 */
const ALSO_BUILT_FROM = ["pnpm-lock.yaml", "pnpm-workspace.yaml", "crates"];
/** Never served: tests, and what the guide's run writes itself. */
const NOT_SERVED = [":(exclude,glob)**/test/**", ":(exclude,glob)**/tests/**", ":(exclude,glob)**/*.test.*", ":(exclude)apps/terminal-web/public/guide", ":(exclude)apps/terminal-web/src/content/guide-shots.ts"];

type Manifest = { name?: string; dependencies?: Record<string, string>; devDependencies?: Record<string, string> };

// Every workspace package's folder by its name, from the globs pnpm-workspace.yaml lists ("apps/*", "programs/*/scripts").
function workspacePackages(repo: string): Map<string, { dir: string; manifest: Manifest }> {
  const yaml = readFileSync(join(repo, "pnpm-workspace.yaml"), "utf8");
  const globs = (yaml.match(/^packages:\n((?:[ \t]+-[^\n]*\n?)+)/m)?.[1] ?? "").split("\n").map((line) => line.replace(/^\s*-\s*/, "").replace(/["']/g, "").trim()).filter(Boolean);
  const dirs = (parts: string[], at = ""): string[] => {
    if (parts.length === 0) return [at];
    const [part, ...rest] = parts;
    if (part !== "*") return existsSync(join(repo, at, part!)) ? dirs(rest, join(at, part!)) : [];
    return readdirSync(join(repo, at), { withFileTypes: true }).filter((e) => e.isDirectory()).flatMap((e) => dirs(rest, join(at, e.name)));
  };
  const found = new Map<string, { dir: string; manifest: Manifest }>();
  for (const dir of globs.flatMap((glob) => dirs(glob.split("/")))) {
    const path = join(repo, dir, "package.json");
    if (!existsSync(path)) continue;
    const manifest = JSON.parse(readFileSync(path, "utf8")) as Manifest;
    if (manifest.name) found.set(manifest.name, { dir, manifest });
  }
  return found;
}

/** The folders the two Workers are built from: their own and every workspace package they depend on, however deep. */
function workerSources(repo: string): string[] {
  const packages = workspacePackages(repo);
  const byDir = new Map([...packages.values()].map((p) => [p.dir, p.manifest]));
  const seen = new Set<string>();
  const visit = (dir: string, manifest: Manifest | undefined) => {
    if (seen.has(dir)) return;
    seen.add(dir);
    for (const name of Object.keys({ ...manifest?.dependencies, ...manifest?.devDependencies })) {
      const dependency = packages.get(name);
      if (dependency) visit(dependency.dir, dependency.manifest);
    }
  };
  for (const dir of WORKERS) visit(dir, byDir.get(dir));
  return [...seen].sort();
}

/**
 * The files Aviary's Workers are built from that differ between the deployed commit and `head`, or the working tree with
 * its new files when no `head` is named, sorted; none when the deployment serves this checkout's pages.
 */
export function pagesChangedSince(deployed: string, head?: string, repo = REPO_ROOT): string[] {
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  try {
    git("cat-file", "-e", `${deployed}^{commit}`);
  } catch {
    throw new Error(`the deployed commit ${deployed} is not in this checkout: fetch origin, or deploy main first`);
  }
  const served = [...workerSources(repo), ...ALSO_BUILT_FROM, ...NOT_SERVED];
  const lines = (out: string) => out.split("\n").filter(Boolean);
  const changed = lines(git("diff", "--name-only", deployed, ...(head ? [head] : []), "--", ...served));
  const added = head ? [] : lines(git("ls-files", "--others", "--exclude-standard", "--", ...served));
  return [...new Set([...changed, ...added])].sort();
}

/**
 * The commit a deployment serves: the one both Workers' tags name, from their /health. The web Worker is deployed after
 * the API and apart from it, so a deploy that stopped between them leaves the API naming pages the web does not serve.
 */
export function deployedCommit(apiTag: string | null, webTag: string | null): string {
  const said = (tag: string | null) => tag || "an untagged version";
  if (!apiTag || !webTag || apiTag !== webTag) throw new Error(`the deployment is not one commit: the API runs ${said(apiTag)} but the web runs ${said(webTag)}; deploy main first`);
  return apiTag;
}
