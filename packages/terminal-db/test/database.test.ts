import { cp, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, probe } from "../src/index.ts";
import { runMigrations } from "../src/migrate.ts";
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

  // #429: migration 0021 drops strategy_instructions.pipeline, unused since #422, at a deploy, before the new
  // Worker is live, so the schema had to stop listing it a deploy earlier: Drizzle names every column the
  // schema lists, in a bare select and in an insert (as `default` when no value is given).
  it("drops strategy_instructions.pipeline, and reads and writes a version's instruction list without it", async () => {
    const { db, close } = createDb(database.url);
    try {
      const { strategyInstructions } = await import("../src/schema.ts");
      const columns = await db.execute<{ column_name: string }>(
        sql`select column_name from information_schema.columns where table_name = 'strategy_instructions' order by ordinal_position`,
      );
      expect(columns.map((c) => c.column_name)).toEqual(["program", "deploy_slot", "position", "name", "discriminator"]);
      await db.insert(strategyInstructions).values({ program: "Strat1111111111111111111111111111111111111", deploySlot: 470n, position: 0, name: "Deposit", discriminator: "f223c68952e1f2b6" });
      expect(await db.select().from(strategyInstructions)).toEqual([
        { program: "Strat1111111111111111111111111111111111111", deploySlot: 470n, position: 0, name: "Deposit", discriminator: "f223c68952e1f2b6" },
      ]);
    } finally {
      await close();
    }
  });

  // #465: migration 0022 gives each trade the mint its integrator fee was taken in. Every router before
  // Pipeline 0.7.1 took it in the input mint, so the rows from before hold that; the Worker still live while
  // a deploy migrates names no such column, so its inserts go on working, and leave it null.
  it("gives the trades written before migration 0022 their input mint as the integrator fee's mint, and takes an insert naming no such column", async () => {
    const { url, drop } = await createUnmigratedDatabase();
    const client = postgres(url, { max: 1, onnotice: () => {} });
    try {
      await migrate(drizzle(client), { migrationsFolder: await migrationsUpTo("0021_instructions_pipeline_dropped") });
      const columns = "signature, event_index, slot, market, strategy, trader, input_mint, output_mint, mode, net_sent, received, pipeline_fee, fee_mint, integrator, integrator_fee, unix_timestamp";
      const row = (signature: string) => sql.raw(`('${signature}', 0, 1, 'Market', 'Strategy', 'Trader', 'InputMint', 'OutputMint', 0, 100, 90, 1, 'InputMint', 'Integrator', 5, 0)`);
      const { db, close } = createDb(url);
      try {
        await db.execute(sql`insert into trades (${sql.raw(columns)}) values ${row("before")}`);
        await runMigrations(url);
        await db.execute(sql`insert into trades (${sql.raw(columns)}) values ${row("during the deploy")}`);
        const read = await db.execute<{ signature: string; integrator_fee_mint: string | null }>(sql`select signature, integrator_fee_mint from trades order by signature`);
        expect([...read]).toEqual([
          { signature: "before", integrator_fee_mint: "InputMint" },
          { signature: "during the deploy", integrator_fee_mint: null },
        ]);
      } finally {
        await close();
      }
    } finally {
      await client.end();
      await drop();
    }
  });

  // #471: migration 0023 marks a launch whose program no longer reads its curve. Every UBC launch kept
  // before it was read from 1.2 to 1.4's layout, which Pipeline UBC 1.5 refuses, so it is stranded and never
  // comes to refund, but one refunding already stays so; a curve that sells out is never stranded.
  it("marks the UBC launches kept before migration 0023 as stranded, with no refund to come unless one is under way", async () => {
    const { url, drop } = await createUnmigratedDatabase();
    const client = postgres(url, { max: 1, onnotice: () => {} });
    try {
      await migrate(drizzle(client), { migrationsFolder: await migrationsUpTo("0022_trades_integrator_fee_mint") });
      const { db, close } = createDb(url);
      try {
        await db.execute(sql`insert into market_launches (market, kind, status, progress_ppm, refunds_from, read_slot) values
          ('OnCurve', 'ubc', 'on-curve', 500000, '2026-12-01T00:00:00Z', 1),
          ('Refunding', 'ubc', 'refunding', 400000, '1970-01-01T00:00:00Z', 1),
          ('SellsOut', 'sells-out', 'on-curve', 1000, null, 1)`);
        await runMigrations(url);
        const read = await db.execute<{ market: string; stranded: boolean; refunds_from: number | null }>(sql`select market, stranded, extract(epoch from refunds_from)::int as refunds_from from market_launches order by market`);
        expect([...read]).toEqual([
          { market: "OnCurve", stranded: true, refunds_from: null },
          { market: "Refunding", stranded: true, refunds_from: 0 },
          { market: "SellsOut", stranded: false, refunds_from: null },
        ]);
      } finally {
        await close();
      }
    } finally {
      await client.end();
      await drop();
    }
  });
});

/** An empty database beside the test's own, on the same server, for a test that migrates it in steps. */
async function createUnmigratedDatabase(): Promise<{ url: string; drop: () => Promise<void> }> {
  const admin = postgres(process.env.TEST_DATABASE_URL!, { max: 1, onnotice: () => {} });
  const name = `test_${crypto.randomUUID().replaceAll("-", "")}`;
  await admin.unsafe(`create database ${name}`);
  const url = new URL(process.env.TEST_DATABASE_URL!);
  url.pathname = `/${name}`;
  return {
    url: url.toString(),
    drop: async () => {
      await admin.unsafe(`drop database if exists ${name} with (force)`);
      await admin.end();
    },
  };
}

/** A copy of the migrations folder whose journal ends at `tag`, so a database can be migrated as a deploy before it left it. */
async function migrationsUpTo(tag: string): Promise<string> {
  const source = fileURLToPath(new URL("../migrations", import.meta.url));
  const folder = await mkdtemp(join(tmpdir(), "terminal-db-migrations-"));
  await cp(source, folder, { recursive: true });
  const journalPath = join(folder, "meta", "_journal.json");
  const journal = JSON.parse(await readFile(journalPath, "utf8")) as { entries: { tag: string }[] };
  const end = journal.entries.findIndex((e) => e.tag === tag);
  if (end < 0) throw new Error(`no migration ${tag}`);
  await writeFile(journalPath, JSON.stringify({ ...journal, entries: journal.entries.slice(0, end + 1) }));
  return folder;
}

/** How many migrations the journal lists, so adding one never needs this test changed. */
async function migrationCount(): Promise<number> {
  const journal = JSON.parse(await readFile(new URL("../migrations/meta/_journal.json", import.meta.url), "utf8")) as { entries: unknown[] };
  return journal.entries.length;
}
