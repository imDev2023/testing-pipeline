// `.github/workflows/verify-build.yml` (docs/spec/pipescope-architecture.md, Verified builds;
// PIPESCOPE-35, PIPESCOPE-280): the untrusted `build` job holds no secret and a token with no
// permissions, never saves a cache, and passes the lead's inputs to its scripts only through the
// environment; the trusted `compare` job runs on a fresh runner after it, whatever the build did.
// This test reads the workflow as GitHub would; the run's log shows the same ("GITHUB_TOKEN
// Permissions" under "Set up job").
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";

type Step = { name?: string; uses?: string; run?: string; with?: Record<string, unknown>; env?: Record<string, unknown>; if?: string };
type Job = { "runs-on": string; permissions?: unknown; needs?: string | string[]; if?: string; steps: Step[]; env?: Record<string, unknown>; "timeout-minutes"?: number };
type Workflow = { on: { workflow_dispatch: { inputs: Record<string, unknown> }; pull_request: { paths: string[] } }; permissions?: unknown; jobs: Record<string, Job>; "run-name"?: string };

const path = `${import.meta.dirname}/../../../.github/workflows/verify-build.yml`;
const text = readFileSync(path, "utf8");
const workflow = parse(text) as Workflow;
const { build, compare, tools } = workflow.jobs as Record<string, Job>;

describe("verify-build.yml", () => {
  it("is started by terminal-api's dispatch with a lead's inputs, and by a pull request that changes it, the pinned solana-verify or the self-test's deployment, as a self-test", () => {
    expect(Object.keys(workflow.on.workflow_dispatch.inputs)).toEqual(["request", "program", "deploy_slot", "repository", "commit", "path", "build_args"]);
    expect(workflow.on.pull_request.paths).toEqual([".github/workflows/verify-build.yml", "apps/terminal-api/verify-build/**", "scripts/install-toolchain.sh", "deployments/devnet.json"]);
    expect(workflow["run-name"]).toContain("${{ inputs.request");
  });

  it("names no secret anywhere, and gives the whole workflow a token with no permissions", () => {
    expect(text).not.toMatch(/\bsecrets\./);
    expect(workflow.permissions).toEqual({});
  });

  it("gives the build job a token with no permissions, no cache and no credentials left in its checkout", () => {
    expect(build!.permissions).toEqual({});
    expect(build!.steps.some((s) => s.uses?.startsWith("actions/cache"))).toBe(false);
    for (const s of build!.steps.filter((s) => s.uses?.startsWith("actions/checkout"))) expect(s.with?.["persist-credentials"]).toBe(false);
    expect(build!.steps.some((s) => s.name?.startsWith("solana-verify build") && s.run?.includes("args=(build "))).toBe(true);
    expect(build!.steps.some((s) => s.uses?.startsWith("actions/upload-artifact") && s.with?.name === "program")).toBe(true);
  });

  it("runs compare on its own runner after the build, whatever the build did, with no permissions either", () => {
    expect(compare!.needs).toEqual(["lead", "build"]);
    expect(compare!.if).toBe("always()");
    expect(compare!.permissions).toEqual({});
    expect(compare!.steps.some((s) => s.run?.includes("verify-build/compare.ts"))).toBe(true);
    expect(compare!.steps.some((s) => s.uses?.startsWith("actions/upload-artifact") && s.with?.name === "verify-result")).toBe(true);
    // The tools job builds solana-verify before any lead's code is near it, and is the only job that keeps a cache.
    expect(tools!.permissions).toEqual({});
    expect(build!.needs).toEqual(["lead", "tools"]);
    expect(workflow.jobs.lead!.permissions).toEqual({});
  });

  it("pins every action to a commit", () => {
    for (const job of Object.values(workflow.jobs)) for (const s of job.steps) if (s.uses) expect(s.uses).toMatch(/^[\w.-]+\/[\w.-]+(?:\/[\w.-]+)*@[0-9a-f]{40}$/);
  });

  it("never writes an input or event value into a script: they reach the scripts only as environment variables", () => {
    for (const job of Object.values(workflow.jobs)) for (const s of job.steps) if (s.run) expect(s.run).not.toMatch(/\$\{\{\s*(?:inputs|github\.event|steps|needs)\b/);
  });
});
