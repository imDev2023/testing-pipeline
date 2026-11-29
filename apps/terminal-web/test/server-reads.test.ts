// The pages' server reads (src/serverReads.ts) pass on the reader's address, Cloudflare's
// cf-connecting-ip, so the API counts each reader's server reads against that reader's own limit
// (PIPESCOPE-90), never every reader's against the web Worker's one address (#269, found in #262).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let incoming: Record<string, string> = {};
vi.mock("next/headers", () => ({ headers: async () => new Headers(incoming) }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("not found"); } }));

const sent: Headers[] = [];
beforeEach(() => {
  sent.length = 0;
  vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
    sent.push(new Headers(init?.headers));
    return new Response(JSON.stringify({ error: "refused" }), { status: 500 });
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("a page's server read", () => {
  it("passes on the reader's address as Cloudflare gave it", async () => {
    incoming = { "cf-connecting-ip": "198.18.0.7" };
    const { readOverview } = await import("../src/serverReads");
    await readOverview();
    expect(sent.map((h) => h.get("cf-connecting-ip"))).toEqual(["198.18.0.7"]);
  });

  it("sends no address of its own when the request carried none", async () => {
    incoming = {};
    vi.resetModules();
    const { readOverview } = await import("../src/serverReads");
    await readOverview();
    expect(sent.map((h) => h.get("cf-connecting-ip"))).toEqual([null]);
  });
});
