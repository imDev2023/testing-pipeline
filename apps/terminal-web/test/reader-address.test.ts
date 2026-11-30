// The web Worker's server reads count against the reader's address (#269): on the server, every read
// of the API carries the address the page's request came from, as `cf-connecting-ip`, which the API's
// limits key on (PIPESCOPE-90), over the API service binding, the one way a Worker can hand that
// header on (PIPESCOPE-224).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const page = vi.hoisted(() => ({ headers: new Headers(), env: {} as Record<string, unknown> }));
vi.mock("next/headers", () => ({ headers: async () => page.headers }));
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: async () => ({ env: page.env }) }));

const { apiFetch } = await import("@/apiTransport.server");

describe("a server read of the API", () => {
  const sent: Request[] = [];
  const answer = (request: Request) => {
    sent.push(request);
    return Promise.resolve(Response.json({ ok: true }));
  };
  beforeEach(() => {
    sent.length = 0;
    page.headers = new Headers({ "cf-connecting-ip": "203.0.113.7" });
    page.env = { API: { fetch: vi.fn(answer) } };
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => answer(new Request(input, init))));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("goes over the API binding, carrying the reader's address", async () => {
    const response = await apiFetch("https://api.example/v1/markets/M", { cache: "no-store" });
    expect(await response.json()).toEqual({ ok: true });
    expect(fetch).not.toHaveBeenCalled();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe("https://api.example/v1/markets/M");
    expect(sent[0]!.headers.get("cf-connecting-ip")).toBe("203.0.113.7");
  });

  it("refuses to read without the binding, rather than count the read against an address every reader shares", async () => {
    page.env = {};
    await expect(apiFetch("http://localhost:8811/v1/fees", { cache: "no-store" })).rejects.toThrow("no API binding");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keeps the request's own method, body and headers", async () => {
    await apiFetch("http://localhost:8811/v1/x", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(sent[0]!.method).toBe("POST");
    expect(sent[0]!.headers.get("content-type")).toBe("application/json");
    expect(await sent[0]!.text()).toBe("{}");
  });

  it("sends no address of its own when the page's request carried none", async () => {
    page.headers = new Headers();
    await apiFetch("http://localhost:8811/v1/fees", {});
    expect(sent[0]!.headers.has("cf-connecting-ip")).toBe(false);
  });
});
