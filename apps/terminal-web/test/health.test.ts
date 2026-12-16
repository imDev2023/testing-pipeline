// The web Worker says which version it runs (#402): `GET /health` answers the version its deploy tagged with the commit,
// as terminal-api's `/health` does, so a check of hosted (the guide's screenshot run, `pnpm terminal:deploy`) can tell
// whether the pages are this commit's, the web Worker being deployed apart from the API.
import { beforeEach, describe, expect, it, vi } from "vitest";

const worker = vi.hoisted(() => ({ env: {} as Record<string, unknown> }));
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: async () => ({ env: worker.env }) }));

const { GET } = await import("@/app/health/route");

describe("the web Worker's /health", () => {
  beforeEach(() => {
    worker.env = {};
  });

  it("answers the version it runs, with the tag its deploy gave it", async () => {
    worker.env = { CF_VERSION_METADATA: { id: "0f7b2d6c-1e8f-4c55-9f5e-2a1c3d4e5f60", tag: "12fbd842bea5", timestamp: "2026-12-11T04:35:23.041274Z" } };
    const response = await GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ ok: true, version: { id: "0f7b2d6c-1e8f-4c55-9f5e-2a1c3d4e5f60", tag: "12fbd842bea5", timestamp: "2026-12-11T04:35:23.041274Z" } });
  });

  it("answers a version with no tag as null, as a deploy without --tag and a local run give it", async () => {
    worker.env = { CF_VERSION_METADATA: { id: "local", tag: "", timestamp: "" } };
    expect(await (await GET()).json()).toEqual({ ok: true, version: { id: "local", tag: null, timestamp: null } });
    worker.env = {};
    expect(await (await GET()).json()).toEqual({ ok: true, version: null });
  });
});
