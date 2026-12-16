// Whether a deployment serves this checkout's pages, for the guide's screenshot run (src/guide-screenshots.spec.ts, #402):
// its shots from the hosted deployment must show the pages this checkout holds, so it refuses to shoot one whose
// commit, the tag its /health names, differs from this checkout in the web app or the API.
import { execFileSync } from "node:child_process";
import { join } from "node:path";

/** This repository's root. */
export const REPO_ROOT = join(import.meta.dirname, "..", "..", "..");

/** What decides how a page looks: the web app and the API, apart from their tests and what the guide's run writes itself. */
const SERVED = [
  "apps/terminal-web",
  "apps/terminal-api",
  ":(exclude)apps/terminal-web/test",
  ":(exclude)apps/terminal-api/test",
  ":(exclude)apps/terminal-web/public/guide",
  ":(exclude)apps/terminal-web/src/content/guide-shots.ts",
];

/**
 * The files of the web app and the API that differ between the deployed commit and `head`, or the working tree with its
 * new files when no `head` is named, sorted; none when the deployment serves this checkout's pages.
 */
export function pagesChangedSince(deployed: string, head?: string, repo = REPO_ROOT): string[] {
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  try {
    git("cat-file", "-e", `${deployed}^{commit}`);
  } catch {
    throw new Error(`the deployed commit ${deployed} is not in this checkout: fetch origin, or deploy main first`);
  }
  const lines = (out: string) => out.split("\n").filter(Boolean);
  const changed = lines(git("diff", "--name-only", deployed, ...(head ? [head] : []), "--", ...SERVED));
  const added = head ? [] : lines(git("ls-files", "--others", "--exclude-standard", "--", ...SERVED));
  return [...new Set([...changed, ...added])].sort();
}
