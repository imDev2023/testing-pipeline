// The GitHub Actions calls verified builds make (docs/spec/pipescope-architecture.md, Verified builds;
// PIPESCOPE-281), with GH_ACTIONS_TOKEN, a fine-grained token for this repository with Actions read and
// write and nothing else: dispatch `verify-build.yml` on its ref, find the run by the request id its
// name carries (`run-name: verify build <request>`), read the run's status, and download one of its
// artifacts. Errors name the call and GitHub's answer, never the token.
import { readZip } from "./zip";

export type GitHubActions = {
  /** Starts the workflow; GitHub returns the run's id when asked to, else it is found later by `findRun`. */
  dispatch(inputs: Record<string, string>): Promise<{ runId: number | null }>;
  /** The workflow's run whose name carries `request`, among those dispatched since `since`. */
  findRun(request: string, since: Date): Promise<{ id: number } | null>;
  run(id: number): Promise<{ status: string; conclusion: string | null }>;
  /** A run's artifact by name, unzipped, or null when it has none of that name (or it expired). */
  artifact(runId: number, name: string): Promise<Map<string, Uint8Array> | null>;
};

const API = "https://api.github.com";

/** An answer GitHub gave with an error status: a 4xx means GitHub refused the call; anything else leaves open whether it acted. */
export class GitHubError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "GitHubError";
  }
}

export function gitHubActions({ token, repository, workflow, ref, fetch = globalThis.fetch }: { token: string; repository: string; workflow: string; ref: string; fetch?: typeof globalThis.fetch }): GitHubActions {
  const headers = { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "aviary-terminal-api" };
  const call = async (what: string, path: string, init: RequestInit = {}): Promise<Response> => {
    const response = await fetch(`${API}${path}`, { ...init, headers: { ...headers, ...(init.body ? { "content-type": "application/json" } : {}) }, redirect: "manual" });
    if (response.status >= 400) {
      const body = (await response.json().catch(() => null)) as { message?: string } | null;
      throw new GitHubError(`${what}: ${response.status} ${body?.message ?? response.statusText}`.trim(), response.status);
    }
    return response;
  };
  const base = `/repos/${repository}/actions`;
  return {
    async dispatch(inputs) {
      const response = await call(`dispatching ${workflow}`, `${base}/workflows/${workflow}/dispatches`, { method: "POST", body: JSON.stringify({ ref, inputs, return_run_details: true }) });
      const body = response.status === 200 ? ((await response.json().catch(() => null)) as { workflow_run_id?: number } | null) : null;
      return { runId: typeof body?.workflow_run_id === "number" ? body.workflow_run_id : null };
    },
    async findRun(request, since) {
      const query = new URLSearchParams({ event: "workflow_dispatch", created: `>=${since.toISOString()}`, per_page: "100" });
      const body = (await (await call(`listing ${workflow}'s runs`, `${base}/workflows/${workflow}/runs?${query}`)).json()) as { workflow_runs: { id: number; display_title: string }[] };
      const run = body.workflow_runs.find((r) => r.display_title === `verify build ${request}`);
      return run ? { id: run.id } : null;
    },
    async run(id) {
      const body = (await (await call(`reading run ${id}`, `${base}/runs/${id}`)).json()) as { status: string; conclusion: string | null };
      return { status: body.status, conclusion: body.conclusion };
    },
    async artifact(runId, name) {
      const list = (await (await call(`listing run ${runId}'s artifacts`, `${base}/runs/${runId}/artifacts`)).json()) as { artifacts: { id: number; name: string; expired: boolean }[] };
      const artifact = list.artifacts.find((a) => a.name === name && !a.expired);
      if (!artifact) return null;
      const redirect = await call(`downloading run ${runId}'s ${name}`, `${base}/artifacts/${artifact.id}/zip`);
      const location = redirect.headers.get("location");
      // GitHub answers with a short-lived signed URL elsewhere, fetched without the token.
      const response = location ? await fetch(location) : redirect;
      if (!response.ok) throw new Error(`downloading run ${runId}'s ${name}: ${response.status}`);
      return readZip(new Uint8Array(await response.arrayBuffer()));
    },
  };
}
