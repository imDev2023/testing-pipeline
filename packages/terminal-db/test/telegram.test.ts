// The Telegram bot's chat tables (docs/spec/pipescope-telegram.md, "What the bot stores"; PIPESCOPE-63;
// #131): only a chat's id, its kind, its alert settings and its watch list, and `/stop` deletes every row
// about the chat at once.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, fanOutAlert, forgetTelegramChat, moveTelegramChat, recordAlert, telegramChats, telegramWatchList, type Db } from "../src/index.ts";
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

const GROUP = -1003000000001;
const PRIVATE = 7000000001;
const MARKET = "7Vh9qtYfzaiu4nYwQGaBBZ4JpB1cXM4MoJakjXcpVLcz";

/** An alert delivered to `chats`, so each has a row in `telegram_deliveries`. */
async function deliveredTo(db: Db, key: string, chats: number[]): Promise<void> {
  await recordAlert(db, { key, kind: "new_market", subject: MARKET, payload: {}, dueAt: new Date() });
  await fanOutAlert(db, key, [], chats, new Date());
}

/** Every table with a `chat_id` column, and how many of its rows are about `chat`: what "every row about the chat" means, whichever tables later tickets add. */
async function rowsAbout(db: Db, chat: number): Promise<Record<string, number>> {
  const tables = await db.execute<{ table_name: string }>(sql`select table_name from information_schema.columns where table_schema = 'public' and column_name = 'chat_id' order by table_name`);
  const out: Record<string, number> = {};
  for (const { table_name } of tables) {
    const [row] = await db.execute<{ n: string }>(sql`select count(*) as n from ${sql.identifier(table_name)} where chat_id = ${chat}`);
    out[table_name] = Number(row!.n);
  }
  return out;
}

describe("the Telegram bot's chat tables", () => {
  it("forgets every row about one chat, in every table that holds a chat, and leaves the others", async () => {
    const { db } = client;
    for (const [chatId, kind] of [[GROUP, "group"], [PRIVATE, "private"]] as const) {
      await db.insert(telegramChats).values({ chatId, kind, newStrategyAlerts: true });
      await db.insert(telegramWatchList).values({ chatId, address: MARKET, kind: "market" });
    }
    await deliveredTo(db, "new_market:forget", [GROUP, PRIVATE]);
    expect(await rowsAbout(db, GROUP)).toEqual({ telegram_chats: 1, telegram_deliveries: 1, telegram_watch_list: 1 });

    expect(await forgetTelegramChat(db, GROUP)).toBe(true);
    expect(await rowsAbout(db, GROUP)).toEqual({ telegram_chats: 0, telegram_deliveries: 0, telegram_watch_list: 0 });
    expect(await rowsAbout(db, PRIVATE)).toEqual({ telegram_chats: 1, telegram_deliveries: 1, telegram_watch_list: 1 });

    // Twice is the same as once: Telegram delivers an update again when it gets no answer in time.
    expect(await forgetTelegramChat(db, GROUP)).toBe(false);
    expect(await rowsAbout(db, GROUP)).toEqual({ telegram_chats: 0, telegram_deliveries: 0, telegram_watch_list: 0 });
  });

  it("moves every row of a group upgraded to a supergroup to its new id, once", async () => {
    const { db } = client;
    const [basic, upgraded] = [-4000000001, -1004000000001];
    await db.insert(telegramChats).values({ chatId: basic, kind: "group", newMarketAlerts: true });
    await db.insert(telegramWatchList).values({ chatId: basic, address: MARKET, kind: "market" });
    await deliveredTo(db, "new_market:move", [basic]);
    expect(await moveTelegramChat(db, basic, upgraded)).toBe(true);
    expect(await rowsAbout(db, basic)).toEqual({ telegram_chats: 0, telegram_deliveries: 0, telegram_watch_list: 0 });
    expect(await rowsAbout(db, upgraded)).toEqual({ telegram_chats: 1, telegram_deliveries: 1, telegram_watch_list: 1 });
    expect(await moveTelegramChat(db, basic, upgraded)).toBe(false);
    expect(await rowsAbout(db, upgraded)).toEqual({ telegram_chats: 1, telegram_deliveries: 1, telegram_watch_list: 1 });
  });

  it("keeps the supergroup's own rows when it already has some, and forgets the old group's", async () => {
    const { db } = client;
    const [basic, upgraded] = [-4000000002, -1004000000002];
    for (const chatId of [basic, upgraded]) await db.insert(telegramChats).values({ chatId, kind: "group" });
    await db.insert(telegramWatchList).values({ chatId: basic, address: MARKET, kind: "market" });
    await deliveredTo(db, "new_market:kept", [basic, upgraded]);
    expect(await moveTelegramChat(db, basic, upgraded)).toBe(false);
    expect(await rowsAbout(db, basic)).toEqual({ telegram_chats: 0, telegram_deliveries: 0, telegram_watch_list: 0 });
    expect(await rowsAbout(db, upgraded)).toEqual({ telegram_chats: 1, telegram_deliveries: 1, telegram_watch_list: 0 });
  });

  it("starts a chat's alerts off and keeps no name, username, user or text", async () => {
    const { db } = client;
    await db.insert(telegramChats).values({ chatId: 42, kind: "private" });
    const [row] = await db.select().from(telegramChats).where(sql`chat_id = 42`);
    expect(row).toMatchObject({ newStrategyAlerts: false, newMarketAlerts: false });
    const columns = await db.execute<{ column_name: string }>(sql`select column_name from information_schema.columns where table_name like 'telegram_%' order by column_name`);
    for (const { column_name } of columns) expect(column_name).not.toMatch(/name|user|text|phone|language|wallet/);
  });
});
