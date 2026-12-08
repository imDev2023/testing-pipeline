import postgres from "postgres";
import { MIGRATION_COUNT } from "terminal-db";
import { createTestDatabase } from "terminal-db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Health } from "../src/contract";
import { app } from "../src/index";
import { bindings, executionContext, fakeRpc } from "./fakes";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
/** A second database, one migration behind once its test deletes the newest from its record. */
let behind: Awaited<ReturnType<typeof createTestDatabase>>;
// Made here, not in the test: migrating a database inside a test took over its 5 s on a loaded
// machine (#333). Whichever is made is dropped, even if the other fails.
beforeAll(async () => {
  const [made, madeBehind] = await Promise.allSettled([createTestDatabase(), createTestDatabase()]);
  if (made.status === "fulfilled") database = made.value;
  if (madeBehind.status === "fulfilled") behind = madeBehind.value;
  for (const result of [made, madeBehind]) if (result.status === "rejected") throw result.reason;
}, 60_000);
afterAll(async () => {
  await Promise.all([database?.drop(), behind?.drop()]);
});

async function health(env: ReturnType<typeof bindings>) {
  const { ctx, settle } = executionContext();
  const response = await app.request("/health", {}, env, ctx);
  await settle();
  return { status: response.status, text: await response.text() };
}

describe("GET /health", () => {
  it("reports the database reachable through Hyperdrive, the cluster's slot through RPC_URL, and the Worker's version", async () => {
    const rpc = await fakeRpc({ slot: 525_142_117 });
    try {
      const { status, text } = await health(bindings({ databaseUrl: database.url, rpcUrl: rpc.url }));
      expect(status).toBe(200);
      const body = Health.parse(JSON.parse(text));
      expect(body).toMatchObject({
        ok: true,
        cluster: "devnet",
        database: { ok: true, migrations: MIGRATION_COUNT, error: null },
        rpc: { ok: true, slot: 525_142_117, error: null },
        version: { id: "7f0c1a5e-0000-4000-8000-000000000001", timestamp: "2026-11-22T10:00:00.000Z" },
      });
    } finally {
      await rpc.close();
    }
  });

  it("is 503, naming the part that failed, when the RPC does not answer, and never shows the RPC's URL", async () => {
    const rpc = await fakeRpc({ status: 503 });
    try {
      const { status, text } = await health(bindings({ databaseUrl: database.url, rpcUrl: rpc.url }));
      expect(status).toBe(503);
      expect(JSON.parse(text)).toMatchObject({ ok: false, database: { ok: true }, rpc: { ok: false, slot: null, error: "the RPC did not answer" } });
      expect(text).not.toContain("secret-in-the-url");
      expect(text).not.toContain("127.0.0.1");
    } finally {
      await rpc.close();
    }
  });

  it("is 503 when the database does not answer, and never shows its connection string", async () => {
    const rpc = await fakeRpc({ slot: 1 });
    try {
      const unreachable = "postgres://terminal:hunter2@127.0.0.1:1/nowhere";
      const { status, text } = await health(bindings({ databaseUrl: unreachable, rpcUrl: rpc.url }));
      expect(status).toBe(503);
      expect(JSON.parse(text)).toMatchObject({ ok: false, database: { ok: false, migrations: null, error: "the database did not answer" }, rpc: { ok: true } });
      expect(text).not.toContain("hunter2");
    } finally {
      await rpc.close();
    }
  });

  it("is 503 when the database lacks a migration this code needs, so a deploy before its migration never looks ready", async () => {
    const rpc = await fakeRpc({ slot: 1 });
    const sql = postgres(behind.url, { max: 1 });
    try {
      await sql`delete from drizzle.__drizzle_migrations where id = (select max(id) from drizzle.__drizzle_migrations)`;
      const { status, text } = await health(bindings({ databaseUrl: behind.url, rpcUrl: rpc.url }));
      expect(status).toBe(503);
      expect(JSON.parse(text)).toMatchObject({ ok: false, database: { ok: false, migrations: MIGRATION_COUNT - 1, error: `the database has ${MIGRATION_COUNT - 1} of the ${MIGRATION_COUNT} migrations this code needs` } });
    } finally {
      await sql.end();
      await rpc.close();
    }
    // It makes and migrates a database of its own, which can outlast vitest's 5 s default on a busy machine.
  }, 60_000);

  it("is 503, not a crash, when the connection string cannot be read", async () => {
    const rpc = await fakeRpc({ slot: 1 });
    try {
      const { status, text } = await health(bindings({ databaseUrl: "postgres://terminal:pa%ss@127.0.0.1:5462/terminal", rpcUrl: rpc.url }));
      expect(status).toBe(503);
      expect(JSON.parse(text)).toMatchObject({ ok: false, database: { ok: false, error: "the database did not answer" } });
      expect(text).not.toContain("pa%ss");
    } finally {
      await rpc.close();
    }
  });
});
