// The counting proxy the transfer budget is measured through (#279): every byte the server sends,
// by the consumer `createDb` names and by statement, passed through unchanged.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createDb } from "../src/index.ts";
import { createTestDatabase } from "../src/testing.ts";
import { STARTUP_STATEMENT, statementKey, transferProxy, UNNAMED_CONSUMER } from "../src/transfer.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let proxy: Awaited<ReturnType<typeof transferProxy>>;
beforeEach(async () => {
  database = await createTestDatabase();
  proxy = await transferProxy(database.url);
});
afterEach(async () => {
  await proxy.close();
  await database.drop();
});

describe("the transfer proxy", () => {
  it("counts the bytes the server sends for each statement under the consumer that sent it", async () => {
    const { db, close } = createDb(proxy.url, { consumer: "test:reader" });
    const rows = await db.execute<{ blob: string }>(sql`select repeat('x', 10000) as blob from generate_series(1, 5)`);
    await close();
    expect(rows.map((r) => r.blob.length)).toEqual([10_000, 10_000, 10_000, 10_000, 10_000]);

    const totals = proxy.totals();
    const statement = totals.statements.find((s) => s.statement.startsWith("select repeat"));
    expect(statement).toMatchObject({ consumer: "test:reader", calls: 1, rows: 5 });
    // Five rows of 10,000 bytes, and the framing around them.
    expect(statement!.bytes).toBeGreaterThan(50_000);
    expect(statement!.bytes).toBeLessThan(51_000);
    expect(totals.byConsumer["test:reader"]).toMatchObject({ connections: 1 });
    expect(totals.statements.some((s) => s.statement === STARTUP_STATEMENT && s.calls === 0 && s.bytes > 0)).toBe(true);
    expect(totals.bytes).toBe(totals.statements.reduce((sum, s) => sum + s.bytes, 0));
  });

  it("counts a client that names no consumer as unnamed, and resets to nothing", async () => {
    const { db, close } = createDb(proxy.url);
    await db.execute(sql`select 1`);
    await close();
    expect(proxy.totals().byConsumer[UNNAMED_CONSUMER]?.connections).toBe(1);
    proxy.reset();
    expect(proxy.totals()).toEqual({ bytes: 0, byConsumer: {}, statements: [] });
  });

  it("counts each run of a statement as one call, its parameter lists folded", async () => {
    const { db, close } = createDb(proxy.url, { consumer: "test:reader" });
    for (const n of [1, 2, 3]) await db.execute(sql`select ${n}::int as n`);
    await close();
    expect(proxy.totals().statements.find((s) => s.statement === "select $1::int as n")).toMatchObject({ calls: 3, rows: 3 });
    expect(statementKey("select *\n  from t where a in ($1, $2,$3)")).toBe("select * from t where a in ($n…)");
  });

  it("answers a client that asks for TLS itself, so the server never sees the request", async () => {
    const { db, close } = createDb(proxy.url.replace(/\/([^/?]+)$/, "/$1?sslmode=prefer"), { consumer: "test:tls" });
    await db.execute(sql`select 1`);
    await close();
    expect(proxy.totals().byConsumer["test:tls"]?.connections).toBe(1);
  });
});
