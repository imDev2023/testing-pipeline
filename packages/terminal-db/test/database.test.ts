import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, probe } from "../src/index.ts";
import { createTestDatabase } from "../src/testing.ts";

// A fresh database on the Docker Postgres (or CI's service container), migrated as a deploy migrates Neon.
let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(async () => {
  await database?.drop();
});

describe("the terminal's database", () => {
  it("answers the health probe with its clock and every migration applied", async () => {
    const { db, close } = createDb(database.url);
    try {
      const before = Date.now();
      const { serverTime, migrations } = await probe(db);
      expect(Math.abs(serverTime.getTime() - before)).toBeLessThan(60_000);
      expect(migrations).toBe(await migrationCount());
    } finally {
      await close();
    }
  });

  it("holds the indexer's cursors, one per watched address", async () => {
    const { db, close } = createDb(database.url);
    try {
      const { indexerCursors } = await import("../src/schema.ts");
      await db.insert(indexerCursors).values({ account: "PiPEf4fFBpYXCtgfiWgVWzZNXnq2wZ7bnXidJCTwf34", signature: "sig", slot: 525_000_000n });
      const rows = await db.select().from(indexerCursors);
      expect(rows).toEqual([expect.objectContaining({ account: "PiPEf4fFBpYXCtgfiWgVWzZNXnq2wZ7bnXidJCTwf34", slot: 525_000_000n })]);
    } finally {
      await close();
    }
  });

  // #429: a migration drops strategy_instructions.pipeline at a deploy, before the new Worker is live, so the
  // Worker then running must never name it. Drizzle names every column the schema lists, in a bare select
  // and in an insert (as `default` when no value is given), so the schema must not list it.
  it("reads and writes a version's instruction list on a database without strategy_instructions.pipeline", async () => {
    const { db, close } = createDb(database.url);
    try {
      const { strategyInstructions } = await import("../src/schema.ts");
      await db.execute(sql`alter table strategy_instructions drop column if exists pipeline`);
      await db.insert(strategyInstructions).values({ program: "Strat1111111111111111111111111111111111111", deploySlot: 470n, position: 0, name: "Deposit", discriminator: "f223c68952e1f2b6" });
      expect(await db.select().from(strategyInstructions)).toEqual([
        { program: "Strat1111111111111111111111111111111111111", deploySlot: 470n, position: 0, name: "Deposit", discriminator: "f223c68952e1f2b6" },
      ]);
    } finally {
      await close();
    }
  });

  // #429: the schema no longer lists strategy_instructions.pipeline but the latest drizzle-kit snapshot still
  // does, so `pnpm generate` adds a drop of it to any new migration. Until #429's own migration drops it, a
  // deploy after the hosted API runs without it, no migration may: the Worker still live would break.
  it("drops strategy_instructions.pipeline in no migration before #429's own", async () => {
    const { readdir, readFile } = await import("node:fs/promises");
    const dir = new URL("../migrations/", import.meta.url);
    const drops = [];
    for (const file of (await readdir(dir)).filter((f) => f.endsWith(".sql"))) {
      if (/drop column (if exists )?"?pipeline"?/i.test(await readFile(new URL(file, dir), "utf8"))) drops.push(file);
    }
    expect(drops, "drizzle-kit adds #429's drop of strategy_instructions.pipeline to new migrations: take that line out").toEqual([]);
  });
});

/** How many migrations the journal lists, so adding one never needs this test changed. */
async function migrationCount(): Promise<number> {
  const { readFile } = await import("node:fs/promises");
  const journal = JSON.parse(await readFile(new URL("../migrations/meta/_journal.json", import.meta.url), "utf8")) as { entries: unknown[] };
  return journal.entries.length;
}
