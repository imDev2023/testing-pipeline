// The Telegram bot's alerts and deliveries (docs/spec/pipescope-telegram.md, "Where it runs", Once per
// chat, "What the bot stores"; PIPESCOPE-62, PIPESCOPE-63; #133): an alert is recorded once by its key,
// fanned out once to the chats that should get it, and each chat's delivery is claimed before it is sent
// and marked sent before its queue message is acknowledged, so no chat gets an alert twice and none is
// dropped when a consumer stops in the middle.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  alertChats,
  alertsToQueue,
  claimDelivery,
  createDb,
  deliveriesToQueue,
  deliveryOf,
  deliveryDone,
  fanOutAlert,
  forgetTelegramChat,
  hastenAlert,
  moveTelegramChat,
  nextResendAt,
  pendingDeliveries,
  readTelegramChat,
  recordAlert,
  releaseDelivery,
  saveTelegramChat,
  sentMessageOf,
  startOutboxAtEnd,
  telegramDeliveries,
  updateTelegramChat,
  type Db,
} from "../src/index.ts";
import { appendOutbox, readOutbox } from "../src/outbox.ts";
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

const MARKET = "7Vh9qtYfzaiu4nYwQGaBBZ4JpB1cXM4MoJakjXcpVLcz";
const STRATEGY = "J4sA9oSJKgJukRid3ZzuYppHtUT8gu1psW57J9xonW9t";
const CHANNEL = -1005719878831;
const MESSAGES = [{ text: "New market on Pipeline.", entities: [], link_preview_options: { is_disabled: true } }];
const at = (iso: string) => new Date(iso);
const T0 = at("2026-12-09T12:00:00Z");
const plus = (ms: number) => new Date(T0.getTime() + ms);

describe("a chat's alert settings", () => {
  it("stores a chat once it turns something on, reads it back, and forgets it once it is all off again", async () => {
    const { db } = client;
    expect(await readTelegramChat(db, 101)).toBeNull();
    await saveTelegramChat(db, 101, "private", { newStrategyAlerts: false, newMarketAlerts: true, marketFilters: { minSolLiquidity: "5", hideFlags: [] } });
    expect(await readTelegramChat(db, 101)).toMatchObject({ chatId: 101, kind: "private", newStrategyAlerts: false, newMarketAlerts: true, marketFilters: { minSolLiquidity: "5", hideFlags: [] } });
    // Saving the same settings again changes nothing.
    await saveTelegramChat(db, 101, "private", { newStrategyAlerts: false, newMarketAlerts: true, marketFilters: { minSolLiquidity: "5", hideFlags: [] } });
    expect((await alertChats(db)).map((c) => c.chatId)).toContain(101);
    // Everything back off and no filter: nothing about the chat is worth keeping.
    await saveTelegramChat(db, 101, "private", { newStrategyAlerts: false, newMarketAlerts: false, marketFilters: { minSolLiquidity: null, hideFlags: [] } });
    expect(await readTelegramChat(db, 101)).toBeNull();
  });

  it("applies two changes made at once one after the other, so neither is lost", async () => {
    const { db } = client;
    const on = (field: "newStrategyAlerts" | "newMarketAlerts") => (now: { newStrategyAlerts: boolean; newMarketAlerts: boolean; marketFilters: unknown } | null) => ({
      newStrategyAlerts: now?.newStrategyAlerts ?? false,
      newMarketAlerts: now?.newMarketAlerts ?? false,
      marketFilters: now?.marketFilters ?? {},
      [field]: true,
    });
    await Promise.all([updateTelegramChat(db, 103, "group", on("newStrategyAlerts")), updateTelegramChat(db, 103, "group", on("newMarketAlerts"))]);
    expect(await readTelegramChat(db, 103)).toMatchObject({ newStrategyAlerts: true, newMarketAlerts: true });
    // A change that turns everything off leaves nothing stored.
    expect(await updateTelegramChat(db, 103, "group", () => ({ newStrategyAlerts: false, newMarketAlerts: false, marketFilters: {} }))).toEqual({ newStrategyAlerts: false, newMarketAlerts: false, marketFilters: {} });
    expect(await readTelegramChat(db, 103)).toBeNull();
  });

  it("keeps a chat whose alerts are off while it still has a filter set", async () => {
    const { db } = client;
    await saveTelegramChat(db, 102, "group", { newStrategyAlerts: false, newMarketAlerts: false, marketFilters: { minSolLiquidity: null, hideFlags: ["paused"] } });
    expect(await readTelegramChat(db, 102)).toMatchObject({ kind: "group" });
    expect((await alertChats(db)).map((c) => c.chatId)).not.toContain(102);
    await forgetTelegramChat(db, 102);
  });
});

describe("an alert", () => {
  it("is recorded once by its key, and the first of its two triggers to come makes it due", async () => {
    const { db } = client;
    const key = `new_market:${MARKET}`;
    expect(await recordAlert(db, { key, kind: "new_market", subject: MARKET, payload: {}, dueAt: plus(5 * 60_000) })).toBe(true);
    expect(await recordAlert(db, { key, kind: "new_market", subject: MARKET, payload: {}, dueAt: plus(5 * 60_000) })).toBe(false);
    // The first Canary results come after 2 minutes: due then, not at the deadline.
    expect(await hastenAlert(db, key, plus(2 * 60_000))).toEqual({ dueAt: plus(2 * 60_000) });
    // The deadline never puts it back later.
    expect(await hastenAlert(db, key, plus(5 * 60_000))).toEqual({ dueAt: plus(2 * 60_000) });
    // An alert nobody recorded (an old market's first results) is not made.
    expect(await hastenAlert(db, `new_market:${STRATEGY}`, plus(0))).toBeNull();
  });

  it("waits on the queue until it is due, and is put there again only once it has waited past the resend time unsent", async () => {
    const { db } = client;
    const key = "new_market:deadline";
    await recordAlert(db, { key, kind: "new_market", subject: MARKET, payload: {}, dueAt: plus(5 * 60_000) });
    expect((await alertsToQueue(db, T0, 120_000)).find((a) => a.key === key)).toEqual({ key, dueAt: plus(5 * 60_000) });
    // Delayed until its deadline, it is not lost while it waits.
    expect((await alertsToQueue(db, plus(6 * 60_000), 120_000)).map((a) => a.key)).not.toContain(key);
    expect((await alertsToQueue(db, plus(7 * 60_000), 120_000)).map((a) => a.key)).toContain(key);
  });

  it("is put on the queue again only once it has waited past the resend time unsent", async () => {
    const { db } = client;
    const key = `new_strategy:${STRATEGY}`;
    await recordAlert(db, { key, kind: "new_strategy", subject: STRATEGY, payload: {}, dueAt: T0 });
    const first = await alertsToQueue(db, T0, 120_000);
    expect(first.map((a) => a.key)).toContain(key);
    expect((await alertsToQueue(db, plus(60_000), 120_000)).map((a) => a.key)).not.toContain(key);
    expect((await alertsToQueue(db, plus(121_000), 120_000)).map((a) => a.key)).toContain(key);
  });

  it("fans out once, to the chats named, and only the first fan-out's chats and messages count", async () => {
    const { db } = client;
    const key = `new_strategy:${STRATEGY}`;
    expect(await fanOutAlert(db, key, MESSAGES, [CHANNEL, 201, 202], T0)).toBe(true);
    expect(await fanOutAlert(db, key, [{ ...MESSAGES[0]!, text: "other" }], [CHANNEL, 203], plus(1))).toBe(false);
    expect((await pendingDeliveries(db, key)).sort()).toEqual([CHANNEL, 201, 202].sort());
    // Fanned out, it is never queued again as an alert.
    expect((await alertsToQueue(db, plus(10 * 60_000), 120_000)).map((a) => a.key)).not.toContain(key);
  });
});

describe("a chat's delivery", () => {
  const key = `new_strategy:${STRATEGY}`;

  it("is claimed by one sender at a time, for the lease", async () => {
    const { db } = client;
    const claimed = await claimDelivery(db, key, 201, T0, 60_000);
    expect(claimed).toMatchObject({ status: "claimed", alert: { key, kind: "new_strategy", subject: STRATEGY, messages: MESSAGES } });
    expect(await claimDelivery(db, key, 201, plus(1_000), 60_000)).toEqual({ status: "held", until: plus(60_000) });
    // A sender that stopped mid-send loses its lease, and the delivery is claimed again.
    expect(await claimDelivery(db, key, 201, plus(60_000), 60_000)).toMatchObject({ status: "claimed" });
  });

  it("is done once sent, keeping Telegram's message id for a reply, and never claimed again", async () => {
    const { db } = client;
    await deliveryDone(db, key, 201, { status: "sent", messageId: 77 });
    expect(await claimDelivery(db, key, 201, plus(10 * 60_000), 60_000)).toEqual({ status: "done" });
    expect(await sentMessageOf(db, key, 201)).toBe(77);
    expect(await sentMessageOf(db, key, 202)).toBeNull();
    expect(await deliveryOf(db, key, 201)).toEqual({ status: "sent", messageId: 77 });
    expect(await deliveryOf(db, key, 202)).toEqual({ status: "pending", messageId: null });
    expect(await deliveryOf(db, key, 999)).toBeNull();
  });

  it("is let go for a retry when sending failed in a way that may pass", async () => {
    const { db } = client;
    expect(await claimDelivery(db, key, 202, T0, 60_000)).toMatchObject({ status: "claimed" });
    await releaseDelivery(db, key, 202);
    expect(await claimDelivery(db, key, 202, plus(1), 60_000)).toMatchObject({ status: "claimed" });
    await deliveryDone(db, key, 202, { status: "refused" });
    expect(await claimDelivery(db, key, 202, plus(2), 60_000)).toEqual({ status: "done" });
  });

  it("is done for a chat with no delivery, such as one that sent /stop meanwhile", async () => {
    expect(await claimDelivery(client.db, key, 999, T0, 60_000)).toEqual({ status: "done" });
  });

  it("is put on the queue again once it has waited past the resend time, unsent and unclaimed", async () => {
    const { db } = client;
    const k = "new_market:queued";
    await recordAlert(db, { key: k, kind: "new_market", subject: MARKET, payload: {}, dueAt: T0 });
    await fanOutAlert(db, k, MESSAGES, [301, 302], T0);
    expect(await deliveriesToQueue(db, plus(60_000), 120_000)).toEqual([]);
    await claimDelivery(db, k, 301, plus(100_000), 60_000);
    const due = await deliveriesToQueue(db, plus(121_000), 120_000);
    expect(due.filter((d) => d.key === k)).toEqual([{ key: k, chatId: 302 }]);
    expect((await deliveriesToQueue(db, plus(122_000), 120_000)).filter((d) => d.key === k)).toEqual([]);
  });
});

describe("when unsent work next falls due for the queue again", () => {
  it("is null with nothing unsent, else the soonest of each alert's and delivery's resend time, a claim counting till it runs out", async () => {
    const { db } = client;
    await db.execute(sql`truncate telegram_alerts cascade`);
    expect(await nextResendAt(db, 120_000)).toBeNull();
    await recordAlert(db, { key: "new_market:next", kind: "new_market", subject: MARKET, payload: {}, dueAt: plus(5 * 60_000) });
    await alertsToQueue(db, T0, 120_000);
    // Delayed until it is due, an alert falls due again a resend time after that.
    expect(await nextResendAt(db, 120_000)).toEqual(plus(7 * 60_000));
    await fanOutAlert(db, "new_market:next", MESSAGES, [801, 802], plus(5 * 60_000));
    expect(await nextResendAt(db, 120_000)).toEqual(plus(7 * 60_000));
    await claimDelivery(db, "new_market:next", 801, plus(7 * 60_000), 60_000);
    await deliveryDone(db, "new_market:next", 802, { status: "sent", messageId: 1 });
    // The one left is held by a claim until 8 minutes.
    expect(await nextResendAt(db, 120_000)).toEqual(plus(8 * 60_000));
    await deliveryDone(db, "new_market:next", 801, { status: "sent", messageId: 2 });
    expect(await nextResendAt(db, 120_000)).toBeNull();
  });
});

describe("what the bot stores about a chat", () => {
  it("goes with /stop: its deliveries too", async () => {
    const { db } = client;
    await saveTelegramChat(db, 401, "private", { newStrategyAlerts: true, newMarketAlerts: false, marketFilters: {} });
    await recordAlert(db, { key: "new_strategy:forgotten", kind: "new_strategy", subject: STRATEGY, payload: {}, dueAt: T0 });
    await fanOutAlert(db, "new_strategy:forgotten", MESSAGES, [401, 402], T0);
    await forgetTelegramChat(db, 401);
    expect(await db.select().from(telegramDeliveries).where(sql`chat_id = 401`)).toEqual([]);
    expect(await pendingDeliveries(db, "new_strategy:forgotten")).toEqual([402]);
  });

  it("moves to a supergroup's new id, deliveries too", async () => {
    const { db } = client;
    await saveTelegramChat(db, -501, "group", { newStrategyAlerts: true, newMarketAlerts: false, marketFilters: {} });
    await recordAlert(db, { key: "new_strategy:moved", kind: "new_strategy", subject: STRATEGY, payload: {}, dueAt: T0 });
    await fanOutAlert(db, "new_strategy:moved", MESSAGES, [-501], T0);
    await moveTelegramChat(db, -501, -1000000000501);
    expect(await pendingDeliveries(db, "new_strategy:moved")).toEqual([-1000000000501]);
  });
});

describe("the bot's cursor in the outbox", () => {
  it("starts at the outbox's end, so a deployment's first read does not announce its whole history, and only once", async () => {
    const { db } = client;
    await appendOutbox(db, { kind: "market_created", subject: MARKET, slot: 1n, payload: { strategy: STRATEGY } });
    expect(await startOutboxAtEnd(db, "telegram")).toBe(true);
    expect(await readOutbox(db, "telegram")).toEqual([]);
    await appendOutbox(db, { kind: "strategy_registered", subject: STRATEGY, slot: 2n, payload: { metadataUri: "" } });
    expect(await startOutboxAtEnd(db, "telegram")).toBe(false);
    expect((await readOutbox(db, "telegram")).map((e) => e.kind)).toEqual(["strategy_registered"]);
  });
});
