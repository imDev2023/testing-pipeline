// A Telegram chat's watch list and the alerts it gets (docs/spec/pipescope-telegram.md, "A chat's own
// alerts", "What the bot stores", "What is sent"; PIPESCOPE-57, PIPESCOPE-63; #134): what a chat watches,
// at most a limit of it, the chats watching a strategy or its markets, an alert whose messages differ by
// chat, and a watched market's changed outcomes from one run gathered in one alert.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  alertChanges,
  claimDelivery,
  createDb,
  fanOutAlert,
  markets,
  readAlert,
  readTelegramChat,
  recordAlert,
  saveTelegramChat,
  unwatchAddress,
  versionMarketsRun,
  watchAddress,
  watchersOf,
  watchersOfStrategy,
  watchListOf,
  type Db,
} from "../src/index.ts";
import { createTestDatabase } from "../src/testing.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let client: { db: Db; close: () => Promise<void> };
beforeAll(async () => {
  database = await createTestDatabase();
  client = createDb(database.url);
});
afterAll(async () => {
  await client?.close();
  await database?.drop();
});
beforeEach(async () => {
  await client.db.execute(sql`truncate telegram_chats, telegram_alerts, telegram_deliveries, markets cascade`);
});

const STRATEGY = "J4sA9oSJKgJukRid3ZzuYppHtUT8gu1psW57J9xonW9t";
const OTHER = "9mAV3pMKXx67poy98jHizWM6TEeKJ5g48ZeD83xFa1UF";
const MARKET = "7Vh9qtYfzaiu4nYwQGaBBZ4JpB1cXM4MoJakjXcpVLcz";
const MARKET_2 = "FPEhxW7cDfXjmFqFQxuRWSUamGMe7VabgdWCr3vZhh4n";
const OTHER_MARKET = "2u5ep2aLFzp2SACkG5ZLUrAkEY7vCzm2vL56Q6YiQxb9";
const GROUP = -1003000000001;
/** A base58 address of the test's own, one per number. */
const addressOf = (n: number) => `Watch${"ABCDEFGHJKLMNPQRSTUVWXYZ"[n]}`.padEnd(32, "1");

describe("a chat's watch list", () => {
  it("adds an address once, storing the chat, and says how many the chat watches", async () => {
    const { db } = client;
    expect(await watchAddress(db, GROUP, "group", { address: MARKET, kind: "market" }, 100)).toEqual({ status: "added", count: 1 });
    expect(await watchAddress(db, GROUP, "group", { address: MARKET, kind: "market" }, 100)).toEqual({ status: "already", count: 1 });
    expect(await watchAddress(db, GROUP, "group", { address: STRATEGY, kind: "strategy" }, 100)).toEqual({ status: "added", count: 2 });
    expect(await readTelegramChat(db, GROUP)).toMatchObject({ chatId: GROUP, kind: "group", newStrategyAlerts: false, newMarketAlerts: false });
  });

  it("refuses an address past the limit, and still says one watched before is", async () => {
    const { db } = client;
    for (let i = 0; i < 3; i++) await watchAddress(db, 501, "private", { address: addressOf(i), kind: "market" }, 3);
    expect(await watchAddress(db, 501, "private", { address: addressOf(9), kind: "market" }, 3)).toEqual({ status: "full", count: 3 });
    expect(await watchAddress(db, 501, "private", { address: addressOf(1), kind: "market" }, 3)).toEqual({ status: "already", count: 3 });
    expect((await watchListOf(db, 501, { offset: 0, limit: 10 })).total).toBe(3);
  });

  it("keeps the limit when two watches arrive at once", async () => {
    const { db } = client;
    await watchAddress(db, 502, "private", { address: addressOf(0), kind: "market" }, 2);
    const both = await Promise.all([watchAddress(db, 502, "private", { address: addressOf(1), kind: "market" }, 2), watchAddress(db, 502, "private", { address: addressOf(2), kind: "market" }, 2)]);
    expect(both.map((r) => r.status).sort()).toEqual(["added", "full"]);
    expect((await watchListOf(db, 502, { offset: 0, limit: 10 })).total).toBe(2);
  });

  it("lists what a chat watches oldest first, a page at a time, with how many in all", async () => {
    const { db } = client;
    for (let i = 0; i < 12; i++) await watchAddress(db, 503, "private", { address: addressOf(i), kind: i % 2 ? "strategy" : "market" }, 100);
    const first = await watchListOf(db, 503, { offset: 0, limit: 10 });
    expect(first.total).toBe(12);
    expect(first.entries.map((e) => e.address)).toEqual(Array.from({ length: 10 }, (_, i) => addressOf(i)));
    expect(first.entries[1]).toEqual({ address: addressOf(1), kind: "strategy" });
    expect((await watchListOf(db, 503, { offset: 10, limit: 10 })).entries.map((e) => e.address)).toEqual([addressOf(10), addressOf(11)]);
    expect(await watchListOf(db, 999, { offset: 0, limit: 10 })).toEqual({ entries: [], total: 0 });
  });

  it("takes an address off, says what it was watched as, and forgets a chat left with nothing on", async () => {
    const { db } = client;
    await watchAddress(db, 504, "private", { address: MARKET, kind: "market" }, 100);
    await watchAddress(db, 504, "private", { address: STRATEGY, kind: "strategy" }, 100);
    expect(await unwatchAddress(db, 504, MARKET)).toEqual({ kind: "market", count: 1 });
    expect(await unwatchAddress(db, 504, MARKET)).toEqual({ kind: null, count: 1 });
    expect(await unwatchAddress(db, 504, STRATEGY)).toEqual({ kind: "strategy", count: 0 });
    expect(await readTelegramChat(db, 504)).toBeNull();
    expect(await unwatchAddress(db, 504, STRATEGY)).toEqual({ kind: null, count: 0 });
  });

  it("keeps a chat that still has alerts on once its watch list is empty, and one whose alerts go off while it watches", async () => {
    const { db } = client;
    await saveTelegramChat(db, 505, "private", { newStrategyAlerts: true, newMarketAlerts: false, marketFilters: {} });
    await watchAddress(db, 505, "private", { address: MARKET, kind: "market" }, 100);
    await unwatchAddress(db, 505, MARKET);
    expect(await readTelegramChat(db, 505)).toMatchObject({ newStrategyAlerts: true });
    await watchAddress(db, 505, "private", { address: MARKET, kind: "market" }, 100);
    await saveTelegramChat(db, 505, "private", { newStrategyAlerts: false, newMarketAlerts: false, marketFilters: {} });
    expect(await readTelegramChat(db, 505)).not.toBeNull();
  });
});

describe("the chats watching", () => {
  it("an address, by any of the addresses asked about", async () => {
    const { db } = client;
    await watchAddress(db, 601, "private", { address: MARKET, kind: "market" }, 100);
    await watchAddress(db, 602, "private", { address: OTHER, kind: "strategy" }, 100);
    expect(await watchersOf(db, [MARKET])).toEqual([{ chatId: 601, address: MARKET, kind: "market" }]);
    expect(await watchersOf(db, [])).toEqual([]);
  });

  it("a strategy or any market of it, with its watched markets oldest first, in one query however many markets it has", async () => {
    const { db } = client;
    await db.insert(markets).values([
      { address: MARKET_2, strategyProgram: STRATEGY, marketState: MARKET_2, createdBy: OTHER, createdAt: new Date("2026-12-02T00:00:00Z") },
      { address: MARKET, strategyProgram: STRATEGY, marketState: MARKET, createdBy: OTHER, createdAt: new Date("2026-12-01T00:00:00Z") },
      { address: OTHER_MARKET, strategyProgram: OTHER, marketState: OTHER_MARKET, createdBy: OTHER, createdAt: new Date("2026-12-01T00:00:00Z") },
    ]);
    await watchAddress(db, 701, "private", { address: STRATEGY, kind: "strategy" }, 100);
    await watchAddress(db, 702, "private", { address: MARKET_2, kind: "market" }, 100);
    await watchAddress(db, 703, "private", { address: OTHER_MARKET, kind: "market" }, 100);
    await watchAddress(db, 704, "private", { address: OTHER, kind: "strategy" }, 100);
    const first = await watchersOfStrategy(db, STRATEGY);
    // Only the markets someone watches: MARKET has no watcher.
    expect(first.markets).toEqual([MARKET_2]);
    expect(first.watches.sort((a, b) => a.chatId - b.chatId)).toEqual([
      { chatId: 701, address: STRATEGY, kind: "strategy" },
      { chatId: 702, address: MARKET_2, kind: "market" },
    ]);
    await watchAddress(db, 705, "private", { address: MARKET, kind: "market" }, 100);
    await watchAddress(db, 706, "private", { address: MARKET_2, kind: "market" }, 100);
    expect((await watchersOfStrategy(db, STRATEGY)).markets).toEqual([MARKET, MARKET_2]);
    // Thousands of markets, more than one query could name: the join reads them in Postgres.
    await db.execute(sql`insert into markets (address, strategy_program, market_state, created_by, created_at) select 'Many' || g, ${STRATEGY}, 'Many' || g, ${OTHER}, now() from generate_series(1, 70000) g`);
    expect((await watchersOfStrategy(db, STRATEGY)).watches).toHaveLength(4);
  });
});

describe("a watch racing a change that forgets the chat", () => {
  it("stores the chat again rather than fail, when the chat was forgotten just before the watch", async () => {
    const { db } = client;
    // The chat row is gone by the time the watch writes; the watch still lands with its chat.
    await saveTelegramChat(db, 551, "private", { newStrategyAlerts: true, newMarketAlerts: false, marketFilters: {} });
    const both = await Promise.all([watchAddress(db, 551, "private", { address: MARKET, kind: "market" }, 100), saveTelegramChat(db, 551, "private", { newStrategyAlerts: false, newMarketAlerts: false, marketFilters: {} })]);
    expect(both[0]).toMatchObject({ status: "added" });
    expect((await watchListOf(db, 551, { offset: 0, limit: 10 })).total).toBe(1);
    expect(await readTelegramChat(db, 551)).not.toBeNull();
  });
});

describe("an alert whose messages differ by chat", () => {
  it("keeps a chat's own messages with its delivery, and the alert's for the rest", async () => {
    const { db } = client;
    const key = `upgrade_results:${STRATEGY}:530000000`;
    await recordAlert(db, { key, kind: "upgrade_results", subject: STRATEGY, payload: {}, dueAt: new Date() });
    const whole = [{ text: "every market" }];
    const own = [{ text: "the markets chat 802 watches" }];
    expect(await fanOutAlert(db, key, whole, [801, 802], new Date(), new Map([[802, own]]))).toBe(true);
    const claim = (chat: number) => claimDelivery(db, key, chat, new Date(), 60_000);
    expect(await claim(801)).toMatchObject({ status: "claimed", alert: { messages: whole } });
    expect(await claim(802)).toMatchObject({ status: "claimed", alert: { messages: own } });
  });
});

describe("a watched market's changed outcomes", () => {
  it("gather in one alert per run while it is not fanned out, each change once", async () => {
    const { db } = client;
    const key = `outcome_change:${MARKET}:7`;
    const base = { kind: "outcome_change" as const, subject: MARKET, payload: { program: STRATEGY, deploySlot: "525467612", runId: "7" }, dueAt: new Date() };
    expect(await alertChanges(db, key, base, { check: "cost", from: "pass", to: "warn", record: "r1" })).toBe(true);
    expect(await alertChanges(db, key, base, { check: "exit_sizes", from: "warn", to: "pass", record: "r2" })).toBe(true);
    // The same event read again (a feed that failed before acknowledging it) adds nothing.
    expect(await alertChanges(db, key, base, { check: "cost", from: "pass", to: "warn", record: "r1" })).toBe(true);
    expect((await readAlert(db, key))!.payload.changes).toEqual([
      { check: "cost", from: "pass", to: "warn", record: "r1" },
      { check: "exit_sizes", from: "warn", to: "pass", record: "r2" },
    ]);
    await fanOutAlert(db, key, [], [], new Date());
    expect(await alertChanges(db, key, base, { check: "readable", from: "pass", to: "fail", record: "r3" })).toBe(false);
    // A change the alert went out with, read again, is in it still.
    expect(await alertChanges(db, key, base, { check: "cost", from: "pass", to: "warn", record: "r1" })).toBe(true);
    expect(((await readAlert(db, key))!.payload.changes as unknown[]).length).toBe(2);
  });
});

describe("a version's run", () => {
  it("names the markets that have results under a version", async () => {
    const { db } = client;
    await db.execute(sql`delete from canary_results`);
    await db.execute(sql`insert into canary_runs (id, program, deploy_slot, trigger, delay_ms, markets) overriding system value values (1, ${STRATEGY}, 500, 'sweep', 0, 2)`);
    for (const [id, market, slot, latest] of [
      ["a", MARKET, 500, true],
      ["b", MARKET_2, 400, true],
      ["c", MARKET_2, 500, false],
    ] as const)
      await db.execute(
        sql`insert into canary_results (id, run_id, program, deploy_slot, market, "check", outcome, harness, slot, run_at, record, latest) values (${id}, 1, ${STRATEGY}, ${slot}, ${market}, 'cost', 'pass', 'h', 1, now(), '{}'::jsonb, ${latest})`,
      );
    expect([...(await versionMarketsRun(db, STRATEGY, 500n, [MARKET, MARKET_2]))]).toEqual([MARKET]);
    expect([...(await versionMarketsRun(db, STRATEGY, 400n, [MARKET, MARKET_2]))]).toEqual([MARKET_2]);
    expect([...(await versionMarketsRun(db, STRATEGY, 400n, []))]).toEqual([]);
    await db.execute(sql`delete from canary_results; delete from canary_runs`);
  });
});
