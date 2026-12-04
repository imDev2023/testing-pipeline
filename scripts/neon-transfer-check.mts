// The daily warning before Neon's month runs out (#283; TRANSFER_WARNING in apps/terminal-api/src/config.ts).
// Neon's free plan moves 5 GB a month, and the hosted Aviary once spent it in 40 hours with nothing said
// until the API went down (#279). This reads the hosted project's `data_transfer_bytes` from Neon's API,
// projects it at the period's rate so far to the end of the consumption period, the rate measured over at
// least TRANSFER_WARNING.rateHoursAtLeast (a day) and the projection never below what is already moved,
// writes the figures to the run's summary, and when the projection passes the warning share opens an issue
// on this repository (or comments on the one already open), as the router pin check does
// (.github/workflows/router-pin.yml).
//
//   NEON_API_KEY=... NEON_PROJECT_ID=... GITHUB_REPOSITORY=owner/name RUN_URL=... node scripts/neon-transfer-check.mts
//
// Needs `gh` signed in with permission to write issues. The key is read from the environment and
// never printed.
import { appendFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { TRANSFER_BUDGET, TRANSFER_WARNING } from "../apps/terminal-api/src/config.ts";

/** What of a project Neon's API answers (`GET /api/v2/projects/{id}`) the check reads. */
export type NeonProject = {
  id: string;
  name: string;
  data_transfer_bytes: number;
  consumption_period_start: string;
  consumption_period_end: string;
  created_at: string;
};

export type Assessment = {
  project: NeonProject;
  /** Bytes moved so far this period, the projection to its end at the rate so far, and the projection that warns. */
  used: number;
  projected: number;
  warnAt: number;
  allowance: number;
  now: Date;
};

export const ISSUE_TITLE = "Aviary's Neon data transfer is on course to pass its warning share this month";

/** The month's transfer projected from the period so far: from its start, or from the project's making if that came later, over at least a day, and never below what is already moved. */
export function assess(project: NeonProject, now: Date): Assessment {
  const start = Math.max(Date.parse(project.consumption_period_start), Date.parse(project.created_at));
  const end = Date.parse(project.consumption_period_end);
  // The rate is measured over at least TRANSFER_WARNING.rateHoursAtLeast, so a burst in a period's first hours is no month's pace.
  const elapsed = Math.max(now.getTime() - start, TRANSFER_WARNING.rateHoursAtLeast * 3_600_000);
  const used = project.data_transfer_bytes;
  // A project made less than that minimum before its period ends has less period left than the rate's span,
  // which would project below what it has already moved.
  const projected = Math.max(used, (used * (end - start)) / elapsed);
  return { project, used, projected, warnAt: TRANSFER_BUDGET.monthlyBytes * TRANSFER_WARNING.share, allowance: TRANSFER_BUDGET.monthlyBytes, now };
}

const gb = (bytes: number) => `${(bytes / 1_000_000_000).toFixed(2)} GB`;

/** The figures, as the run's summary and the issue give them. */
export function figures(a: Assessment): string {
  const share = (n: number) => `${Math.round((n / a.allowance) * 100)}%`;
  return [
    `| Neon project \`${a.project.name}\` | |`,
    "| --- | --- |",
    `| Moved this period (from ${a.project.consumption_period_start} to ${a.project.consumption_period_end}) | ${gb(a.used)}, ${share(a.used)} of the free ${gb(a.allowance)} |`,
    `| Projected to the period's end at this rate | ${gb(a.projected)}, ${share(a.projected)} |`,
    `| Warns past | ${gb(a.warnAt)}, ${share(a.warnAt)} (\`TRANSFER_WARNING\`) |`,
    `| Read at | ${a.now.toISOString()} |`,
  ].join("\n");
}

type Gh = (args: string[]) => string;

/** Opens the warning issue, or comments on the one open, when the projection passes the share; otherwise does nothing. */
export function report(a: Assessment, { gh, repo, runUrl }: { gh: Gh; repo: string; runUrl: string }): "opened" | "commented" | "quiet" {
  if (a.projected <= a.warnAt) return "quiet";
  const body = [
    `The daily check of Neon's data transfer ([the run](${runUrl})) projects the hosted Aviary past ${Math.round(TRANSFER_WARNING.share * 100)}% of the free plan's month.`,
    "",
    figures(a),
    "",
    "When the month runs out, Neon refuses every query until it turns: the pages then show their last good copies, marked with their time, and nothing new is indexed.",
    "Find who is reading on the hosted deployment with `apps/terminal-api/scripts/hosted-reads.ts`, what each read costs with `apps/terminal-api/scripts/measure-transfer.ts` (`docs/toolchain.md`, \"Measuring what reads Postgres\"), and lengthen a period in `SHARED_ANSWERS` or cut the read, before the month runs out.",
    "",
    "Opened by `.github/workflows/neon-transfer.yml` (#283).",
  ].join("\n");
  const open = JSON.parse(gh(["issue", "list", "--repo", repo, "--state", "open", "--search", `"${ISSUE_TITLE}" in:title`, "--json", "number,title"])) as { number: number; title: string }[];
  const existing = open.find((i) => i.title === ISSUE_TITLE);
  if (existing) {
    gh(["issue", "comment", String(existing.number), "--repo", repo, "--body", body]);
    return "commented";
  }
  gh(["issue", "create", "--repo", repo, "--title", ISSUE_TITLE, "--body", body]);
  return "opened";
}

async function main() {
  const { NEON_API_KEY: key, NEON_PROJECT_ID: id, GITHUB_REPOSITORY: repo, RUN_URL: runUrl = "", GITHUB_STEP_SUMMARY: summary } = process.env;
  if (!key) throw new Error("NEON_API_KEY is not set: the repository secret scripts/set-neon-api-key.sh stores.");
  if (!id || !repo) throw new Error("NEON_PROJECT_ID and GITHUB_REPOSITORY must be set.");
  const response = await fetch(`https://console.neon.tech/api/v2/projects/${encodeURIComponent(id)}`, { headers: { authorization: `Bearer ${key}`, accept: "application/json" } });
  if (!response.ok) throw new Error(`Neon's API answered ${response.status} for the project ${id}.`);
  const { project } = (await response.json()) as { project: NeonProject };
  const a = assess(project, new Date());
  console.log(figures(a));
  if (summary) appendFileSync(summary, `${figures(a)}\n`);
  const outcome = report(a, { gh: (args) => execFileSync("gh", args, { encoding: "utf8" }), repo, runUrl });
  console.log(outcome === "quiet" ? "Under the warning share: no issue." : `Past the warning share: ${outcome} the issue.`);
}

if (import.meta.main) await main();
