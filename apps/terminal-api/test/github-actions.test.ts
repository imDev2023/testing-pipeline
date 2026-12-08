// The GitHub Actions client verified builds use (./src/githubActions.ts; PIPESCOPE-282): it dispatches
// verify-build.yml on main with GH_ACTIONS_TOKEN, finds the run by the request id its name carries,
// reads its status, and downloads the `verify-result` artifact, a zip read with Workers' own
// DecompressionStream (./src/zip.ts).
import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { gitHubActions } from "../src/githubActions";
import { readZip } from "../src/zip";

/** A zip of the given files, deflated, as GitHub serves an artifact. */
function zip(files: Record<string, string>, { store = false } = {}): Uint8Array {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text);
    const data = store ? raw : deflateRawSync(raw);
    const nameBytes = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(store ? 0 : 8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(store ? 0 : 8, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data);
    centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + data.length;
  }
  const centralBytes = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(centralBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, centralBytes, end]));
}

describe("readZip", () => {
  it("reads deflated and stored entries by name", async () => {
    const files = await readZip(zip({ "result.json": '{"outcome":"match"}', "source.json": "x".repeat(5000) }));
    expect(new TextDecoder().decode(files.get("result.json"))).toBe('{"outcome":"match"}');
    expect(files.get("source.json")!.length).toBe(5000);
    expect(new TextDecoder().decode((await readZip(zip({ "a.txt": "plain" }, { store: true }))).get("a.txt"))).toBe("plain");
  });

  it("refuses what is not a zip, and an entry larger than the limit", async () => {
    await expect(readZip(new Uint8Array(10))).rejects.toThrow(/not a zip/);
    await expect(readZip(zip({ "big.json": "y".repeat(2000) }), { maxEntryBytes: 1000 })).rejects.toThrow(/larger than/);
  });
});

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown };

/** A fake api.github.com: answers each call from `routes` by method and path, and keeps every call. */
function fakeGitHub(routes: Record<string, (call: Call) => Response>) {
  const calls: Call[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const call: Call = { url, method: init?.method ?? "GET", headers: Object.fromEntries(new Headers(init?.headers).entries()), body: init?.body ? JSON.parse(String(init.body)) : null };
    calls.push(call);
    const { pathname, search } = new URL(url);
    const route = routes[`${call.method} ${pathname}${search}`] ?? routes[`${call.method} ${pathname}`];
    if (!route) return new Response(`no route for ${call.method} ${pathname}${search}`, { status: 404 });
    return route(call);
  };
  return { calls, fetch: fetch as typeof globalThis.fetch };
}

const REPO = "imDev2023/testing-pipeline";
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("gitHubActions", () => {
  it("dispatches the workflow on its ref with the token, a user agent and the inputs, and takes the run id when GitHub returns it", async () => {
    const gh = fakeGitHub({ [`POST /repos/${REPO}/actions/workflows/verify-build.yml/dispatches`]: () => json({ workflow_run_id: 4242 }) });
    const client = gitHubActions({ token: "t0ken", repository: REPO, workflow: "verify-build.yml", ref: "main", fetch: gh.fetch });
    expect(await client.dispatch({ request: "r-1", program: "p" })).toEqual({ runId: 4242 });
    expect(gh.calls[0]!.headers.authorization).toBe("Bearer t0ken");
    expect(gh.calls[0]!.headers["user-agent"]).toMatch(/aviary/i);
    expect(gh.calls[0]!.body).toEqual({ ref: "main", inputs: { request: "r-1", program: "p" }, return_run_details: true });
  });

  it("takes a 204 with no run id, and finds the run later by the request id in its name", async () => {
    const gh = fakeGitHub({
      [`POST /repos/${REPO}/actions/workflows/verify-build.yml/dispatches`]: () => new Response(null, { status: 204 }),
      [`GET /repos/${REPO}/actions/workflows/verify-build.yml/runs`]: () =>
        json({ workflow_runs: [{ id: 1, display_title: "verify build r-0" }, { id: 7, display_title: "verify build r-1" }] }),
    });
    const client = gitHubActions({ token: "t", repository: REPO, workflow: "verify-build.yml", ref: "main", fetch: gh.fetch });
    expect(await client.dispatch({ request: "r-1" })).toEqual({ runId: null });
    expect(await client.findRun("r-1", new Date("2026-12-08T04:00:00Z"))).toEqual({ id: 7 });
    expect(await client.findRun("r-9", new Date("2026-12-08T04:00:00Z"))).toBeNull();
    expect(new URL(gh.calls[1]!.url).searchParams.get("created")).toBe(">=2026-12-08T04:00:00.000Z");
    expect(new URL(gh.calls[1]!.url).searchParams.get("event")).toBe("workflow_dispatch");
  });

  it("reads a run's status and downloads a named artifact, following GitHub's redirect without the token", async () => {
    const files = zip({ "result.json": '{"outcome":"match"}' });
    const gh = fakeGitHub({
      [`GET /repos/${REPO}/actions/runs/7`]: () => json({ id: 7, status: "completed", conclusion: "success", html_url: "https://github.com/x/runs/7" }),
      [`GET /repos/${REPO}/actions/runs/7/artifacts`]: () => json({ artifacts: [{ id: 3, name: "program", expired: false }, { id: 9, name: "verify-result", expired: false }] }),
      [`GET /repos/${REPO}/actions/artifacts/9/zip`]: () => new Response(null, { status: 302, headers: { location: "https://blob.example/zip?sig=1" } }),
      ["GET /zip"]: () => new Response(files, { status: 200 }),
    });
    const client = gitHubActions({ token: "t", repository: REPO, workflow: "verify-build.yml", ref: "main", fetch: gh.fetch });
    expect(await client.run(7)).toEqual({ status: "completed", conclusion: "success" });
    const artifact = await client.artifact(7, "verify-result");
    expect(new TextDecoder().decode(artifact!.get("result.json"))).toBe('{"outcome":"match"}');
    expect(gh.calls.at(-1)!.url).toBe("https://blob.example/zip?sig=1");
    expect(gh.calls.at(-1)!.headers.authorization).toBeUndefined();
    expect(await client.artifact(7, "missing")).toBeNull();
  });

  it("says which call failed and how, never the token", async () => {
    const gh = fakeGitHub({ [`POST /repos/${REPO}/actions/workflows/verify-build.yml/dispatches`]: () => json({ message: "Bad credentials" }, 401) });
    const client = gitHubActions({ token: "s3cret", repository: REPO, workflow: "verify-build.yml", ref: "main", fetch: gh.fetch });
    const error = await client.dispatch({ request: "r" }).catch((e: Error) => e);
    expect(String(error)).toMatch(/dispatching verify-build.yml: 401 Bad credentials/);
    expect(String(error)).not.toContain("s3cret");
  });
});
