import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { sql } from "drizzle-orm";
import { createDb, readTelegramChat, telegramChats, telegramWatchList, type Db } from "terminal-db";
import { createTestDatabase } from "terminal-db/testing";
import { alertSettingsReply, NEW_CHAT_ALERTS, replies } from "terminal-telegram";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { TELEGRAM_WEBHOOK_PATH } from "../src/bot/webhook";
import type { Bindings } from "../src/env";
import { app } from "../src/index";
import { bindings, executionContext } from "./fakes";

// The Telegram bot's webhook (docs/spec/pipescope-telegram.md, "Where it runs", "What the bot stores";
// PIPESCOPE-62, PIPESCOPE-63; #131), through the real route and grammY, against a Bot API that answers
// as Telegram does. Telegram's own words for a blocked bot and a removed one were read from Telegram on
// 2026-12-08 (the PR of #131).

const SECRET = "test-webhook-secret_0123456789";
const ORIGIN = "https://terminal-web-devnet.rc-labs.workers.dev";
const BOT_INFO = {
  id: 7000000000,
  is_bot: true as const,
  first_name: "Aviary devnet (working)",
  username: "aviary_test_bot",
  can_join_groups: true,
  can_read_all_group_messages: false,
  supports_inline_queries: false,
  supports_guest_queries: false,
  needs_inline_query_location: false,
  can_connect_to_business: false,
  has_main_web_app: false,
  has_topics_enabled: false,
  allows_users_to_create_topics: false,
  has_topic_sidebar: false,
  can_manage_bots: false,
  supports_join_request_queries: false,
};
const PRIVATE = 5000000001;
const BLOCKED = 5000000002;
const GROUP = -1005000000003;
const ADMIN = 5000000004;
const MEMBER = 5000000005;
/** A group where the bot may not send text, and a chat Telegram is rate-limiting. */
const MUTED = -1005000000006;
const BUSY = 5000000007;
const UPGRADED = -1005000000008;
const ANONYMOUS_ADMIN_BOT = 1087968824;
const MARKET = "7Vh9qtYfzaiu4nYwQGaBBZ4JpB1cXM4MoJakjXcpVLcz";
/** Things only a user's update carries, which no log may hold. */
const PERSONAL = ["Satoshi", "Nakamoto", "satoshi_n", "Hostile Group Title", "my seed phrase is"];

type Call = { method: string; payload: Record<string, unknown> };
let telegram: { server: Server; url: string; calls: Call[] };
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let client: { db: Db; close: () => Promise<void> };

/** A Bot API that answers as Telegram does: a blocked user's chat refuses with its 403, a group names its admins. */
function fakeTelegram(): Promise<{ server: Server; url: string; calls: Call[] }> {
  const calls: Call[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString()));
    req.on("end", () => {
      const method = req.url!.split("/").pop()!;
      const payload = body ? (JSON.parse(body) as Record<string, unknown>) : {};
      calls.push({ method, payload });
      const answer = (status: number, json: object) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(json));
      };
      if (method === "sendMessage" && payload.chat_id === BLOCKED) return answer(403, { ok: false, error_code: 403, description: "Forbidden: bot was blocked by the user" });
      if (method === "sendMessage" && payload.chat_id === MUTED) return answer(400, { ok: false, error_code: 400, description: "Bad Request: not enough rights to send text messages to the chat" });
      if (method === "getChatAdministrators" && payload.chat_id === MUTED) return answer(400, { ok: false, error_code: 400, description: "Bad Request: chat not found" });
      if (method === "sendMessage" && payload.chat_id === BUSY) return answer(429, { ok: false, error_code: 429, description: "Too Many Requests: retry after 3", parameters: { retry_after: 3 } });
      if (method === "sendMessage") return answer(200, { ok: true, result: { message_id: calls.length, date: 0, chat: { id: payload.chat_id, type: "private" }, text: payload.text, entities: payload.entities } });
      if (method === "getChatAdministrators") return answer(200, { ok: true, result: [{ status: "creator", user: { id: ADMIN, is_bot: false, first_name: "A" } }, { status: "administrator", user: { id: BOT_INFO.id, is_bot: true, first_name: "B" } }] });
      return answer(404, { ok: false, error_code: 404, description: "Not Found" });
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls })));
}

beforeAll(async () => {
  database = await createTestDatabase();
  client = createDb(database.url);
  telegram = await fakeTelegram();
});
afterAll(async () => {
  await client?.close();
  await database?.drop();
  await new Promise((r) => telegram?.server.close(r));
});
beforeEach(async () => {
  telegram.calls.length = 0;
  await client.db.execute(sql`truncate telegram_chats cascade`);
});
afterEach(() => vi.restoreAllMocks());

function env(overrides: Partial<Bindings> = {}): Bindings {
  return bindings({
    databaseUrl: database.url,
    rpcUrl: "http://127.0.0.1:9/unused",
    TELEGRAM_BOT_TOKEN: `${BOT_INFO.id}:test-token`,
    TELEGRAM_WEBHOOK_SECRET: SECRET,
    TELEGRAM_BOT: BOT_INFO,
    AVIARY_ORIGIN: ORIGIN,
    TELEGRAM_API_ROOT: telegram.url,
    ...overrides,
  });
}

let updateId = 1;
const user = (id: number) => ({ id, is_bot: false, first_name: "Satoshi", last_name: "Nakamoto", username: "satoshi_n", language_code: "en" });
const privateChat = (id: number) => ({ id, type: "private", first_name: "Satoshi", last_name: "Nakamoto", username: "satoshi_n" });
const groupChat = { id: GROUP, type: "supergroup", title: "Hostile Group Title" };
const message = (chat: object, from: object, text: string, extra: object = {}) => ({ update_id: updateId++, message: { message_id: updateId, date: 1_796_000_000, chat, from, text, ...extra } });
const memberUpdate = (chat: object, status: string, extra: object = {}) => ({
  update_id: updateId++,
  my_chat_member: { chat, from: user(PRIVATE), date: 1_796_000_000, old_chat_member: { status: "member", user: BOT_INFO }, new_chat_member: { status, user: BOT_INFO, ...(status === "kicked" ? { until_date: 0 } : {}), ...extra } },
});

async function deliver(update: object, options: { secret?: string | null; env?: Bindings } = {}) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  const secret = options.secret === undefined ? SECRET : options.secret;
  if (secret !== null) headers["x-telegram-bot-api-secret-token"] = secret;
  const { ctx, settle } = executionContext();
  const res = await app.request(TELEGRAM_WEBHOOK_PATH, { method: "POST", headers, body: JSON.stringify(update) }, options.env ?? env(), ctx);
  await settle();
  return res;
}

/** Every row about `chat`, in every table that has a `chat_id` column. */
async function rowsAbout(chat: number): Promise<number> {
  const tables = await client.db.execute<{ table_name: string }>(sql`select table_name from information_schema.columns where table_schema = 'public' and column_name = 'chat_id'`);
  let n = 0;
  for (const { table_name } of tables) {
    const [row] = await client.db.execute<{ n: string }>(sql`select count(*) as n from ${sql.identifier(table_name)} where chat_id = ${chat}`);
    n += Number(row!.n);
  }
  return n;
}

/** A chat that turned something on: its row, and a watched market. */
async function storeChat(chatId: number, kind: "private" | "group") {
  await client.db.insert(telegramChats).values({ chatId, kind, newMarketAlerts: true });
  await client.db.insert(telegramWatchList).values({ chatId, address: MARKET, kind: "market" });
}

const sent = () => telegram.calls.filter((c) => c.method === "sendMessage");

describe("the webhook's secret token", () => {
  it("refuses a request without the secret token, or with another, and acts on neither", async () => {
    await storeChat(PRIVATE, "private");
    for (const secret of [null, "", "wrong", `${SECRET}x`]) {
      const res = await deliver(message(privateChat(PRIVATE), user(PRIVATE), "/stop"), { secret });
      expect(res.status).toBe(401);
    }
    expect(telegram.calls).toEqual([]);
    expect(await rowsAbout(PRIVATE)).toBe(2);
  });

  it("refuses every request on a deployment that has no secret, or no token, rather than take updates from anyone", async () => {
    for (const missing of [{ TELEGRAM_WEBHOOK_SECRET: undefined }, { TELEGRAM_WEBHOOK_SECRET: "" }, { TELEGRAM_BOT_TOKEN: undefined }]) {
      const res = await deliver(message(privateChat(PRIVATE), user(PRIVATE), "/start"), { secret: SECRET, env: env(missing) });
      expect(res.status).toBe(404);
    }
    expect(telegram.calls).toEqual([]);
  });

  it("refuses a request whose body is not an update, with the secret", async () => {
    const res = await app.request(TELEGRAM_WEBHOOK_PATH, { method: "POST", headers: { "x-telegram-bot-api-secret-token": SECRET }, body: "not json" }, env(), executionContext().ctx);
    expect(res.status).toBe(400);
  });
});

describe("/start and /help", () => {
  it("answer with the bot's fixed text, entities set explicitly, no parse mode and previews off, and store nothing", async () => {
    const res = await deliver(message(privateChat(PRIVATE), user(PRIVATE), "/start"));
    expect(res.status).toBe(200);
    await deliver(message(groupChat, user(MEMBER), `/help@${BOT_INFO.username}`));
    const [start, help] = sent();
    const r = replies(ORIGIN);
    expect(start!.payload).toEqual({ chat_id: PRIVATE, ...r.start() });
    expect(help!.payload).toEqual({ chat_id: GROUP, ...r.help() });
    expect(start!.payload).not.toHaveProperty("parse_mode");
    expect(await rowsAbout(PRIVATE)).toBe(0);
    expect(await rowsAbout(GROUP)).toBe(0);
  });

  it("answer again when Telegram delivers the same update twice, leaving the same state", async () => {
    const update = message(privateChat(PRIVATE), user(PRIVATE), "/start");
    await deliver(update);
    await deliver(update);
    expect(sent().map((c) => c.payload.text)).toEqual([replies(ORIGIN).start().text, replies(ORIGIN).start().text]);
    expect(await rowsAbout(PRIVATE)).toBe(0);
  });
});

describe("/stop", () => {
  it("deletes every row about a private chat, and the same update twice leaves the same state", async () => {
    await storeChat(PRIVATE, "private");
    await storeChat(BLOCKED + 100, "private");
    const update = message(privateChat(PRIVATE), user(PRIVATE), "/stop");
    expect((await deliver(update)).status).toBe(200);
    expect(await rowsAbout(PRIVATE)).toBe(0);
    expect((await deliver(update)).status).toBe(200);
    expect(await rowsAbout(PRIVATE)).toBe(0);
    expect(await rowsAbout(BLOCKED + 100)).toBe(2);
    expect(sent().map((c) => c.payload.text)).toEqual([replies(ORIGIN).stopped().text, replies(ORIGIN).stopped().text]);
  });

  it("in a group, deletes the group's rows only for its admins, an anonymous admin included", async () => {
    await storeChat(GROUP, "group");
    await deliver(message(groupChat, user(MEMBER), "/stop"));
    expect(await rowsAbout(GROUP)).toBe(2);
    expect(sent().at(-1)!.payload.text).toBe(replies(ORIGIN).adminsOnly().text);

    await deliver(message(groupChat, user(ADMIN), `/stop@${BOT_INFO.username}`));
    expect(await rowsAbout(GROUP)).toBe(0);

    await storeChat(GROUP, "group");
    // An anonymous admin's command arrives in the group's own name (#131's check against Telegram).
    await deliver(message(groupChat, { id: ANONYMOUS_ADMIN_BOT, is_bot: true, first_name: "Group", username: "GroupAnonymousBot" }, "/stop", { sender_chat: groupChat }));
    expect(await rowsAbout(GROUP)).toBe(0);
    expect(sent().at(-1)!.payload.text).toBe(replies(ORIGIN).stopped().text);
  });

  it("does not count GroupAnonymousBot as an admin when the message is not in the group's own name", async () => {
    await storeChat(GROUP, "group");
    await deliver(message(groupChat, { id: ANONYMOUS_ADMIN_BOT, is_bot: true, first_name: "Group" }, "/stop", { sender_chat: { id: -1009999999999, type: "channel", title: "Other" } }));
    expect(await rowsAbout(GROUP)).toBe(2);
  });
});

describe("a chat that is gone", () => {
  it("is deleted when Telegram reports the bot blocked or removed, and a second report changes nothing", async () => {
    await storeChat(PRIVATE, "private");
    await storeChat(GROUP, "group");
    const blocked = memberUpdate(privateChat(PRIVATE), "kicked");
    await deliver(blocked);
    await deliver(blocked);
    await deliver(memberUpdate(groupChat, "left"));
    expect(await rowsAbout(PRIVATE)).toBe(0);
    expect(await rowsAbout(GROUP)).toBe(0);
    expect(telegram.calls).toEqual([]);
  });

  it("is deleted when the bot, restricted, is removed: Telegram then says restricted with is_member false", async () => {
    await storeChat(GROUP, "group");
    await deliver(memberUpdate(groupChat, "restricted", { is_member: true, until_date: 0 }));
    expect(await rowsAbout(GROUP)).toBe(2);
    await deliver(memberUpdate(groupChat, "restricted", { is_member: false, until_date: 0 }));
    expect(await rowsAbout(GROUP)).toBe(0);
  });

  it("keeps a chat whose new status is not gone", async () => {
    await storeChat(GROUP, "group");
    await deliver(memberUpdate(groupChat, "administrator"));
    expect(await rowsAbout(GROUP)).toBe(2);
  });

  it("is deleted on a 403 when the bot answers it", async () => {
    await storeChat(BLOCKED, "private");
    const res = await deliver(message(privateChat(BLOCKED), user(BLOCKED), "/help"));
    expect(res.status).toBe(200);
    expect(await rowsAbout(BLOCKED)).toBe(0);
  });
});

describe("a refusal from Telegram", () => {
  it("other than a 403 or a 429 is final: logged, answered 200, so Telegram does not deliver the update again and again", async () => {
    const lines: unknown[][] = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => void lines.push(args));
    const muted = { id: MUTED, type: "supergroup", title: "Hostile Group Title" };
    expect((await deliver(message(muted, user(MEMBER), "/help"))).status).toBe(200);
    expect((await deliver(message(muted, user(MEMBER), "/stop"))).status).toBe(200);
    expect(lines).toEqual([
      ["telegram", { update: "message", chat: MUTED, outcome: "refused: 400 Bad Request: not enough rights to send text messages to the chat" }],
      ["telegram", { update: "message", chat: MUTED, outcome: "refused: 400 Bad Request: chat not found" }],
    ]);
  });

  it("of 429 answers 500, so Telegram delivers the update again later", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    expect((await deliver(message(privateChat(BUSY), user(BUSY), "/help"))).status).toBe(500);
  });
});

describe("a group upgraded to a supergroup", () => {
  it("keeps what the bot stores for it, under the supergroup's new id", async () => {
    const basic = { id: -5000000009, type: "group", title: "Hostile Group Title" };
    await storeChat(basic.id, "group");
    await deliver(message(basic, user(ADMIN), "", { text: undefined, migrate_to_chat_id: UPGRADED }));
    expect(await rowsAbout(basic.id)).toBe(0);
    expect(await rowsAbout(UPGRADED)).toBe(2);
    expect(telegram.calls).toEqual([]);
  });
});

describe("/alerts (#133)", () => {
  const anonymousAdmin = { id: ANONYMOUS_ADMIN_BOT, is_bot: true, first_name: "Group", username: "GroupAnonymousBot" };

  it("shows a private chat its alerts, all off, and stores nothing for a look", async () => {
    await deliver(message(privateChat(PRIVATE), user(PRIVATE), "/alerts"));
    expect(sent().map((c) => c.payload.text)).toEqual([alertSettingsReply(ORIGIN, NEW_CHAT_ALERTS, { group: false }).text]);
    expect(await rowsAbout(PRIVATE)).toBe(0);
  });

  it("sets a private chat's alerts and filters to the values named, the same however often Telegram delivers the update", async () => {
    const update = message(privateChat(PRIVATE), user(PRIVATE), "/alerts markets on");
    await deliver(update);
    await deliver(update);
    await deliver(message(privateChat(PRIVATE), user(PRIVATE), "/alerts liquidity 2.5"));
    await deliver(message(privateChat(PRIVATE), user(PRIVATE), "/alerts hide mint-authority"));
    expect(await readTelegramChat(client.db, PRIVATE)).toMatchObject({ kind: "private", newStrategyAlerts: false, newMarketAlerts: true, marketFilters: { minSolLiquidity: "2500000000", hideFlags: ["mint-authority"] } });
    const last = sent().at(-1)!.payload.text as string;
    expect(last).toMatch(/^Saved\. Alerts in this chat:\nNew strategies: off\.\nNew markets: on\.\nFilters for new markets:\nMinimum SOL liquidity: 2\.5 SOL\.\nHidden trust flags: mint-authority\./);
    // Everything off again, and the bot keeps nothing about the chat.
    await deliver(message(privateChat(PRIVATE), user(PRIVATE), "/alerts off"));
    await deliver(message(privateChat(PRIVATE), user(PRIVATE), "/alerts liquidity off"));
    await deliver(message(privateChat(PRIVATE), user(PRIVATE), "/alerts hide none"));
    expect(await rowsAbout(PRIVATE)).toBe(0);
  });

  it("answers arguments it cannot read with what it takes, its commands set as commands", async () => {
    await deliver(message(privateChat(PRIVATE), user(PRIVATE), "/alerts hide rugpull"));
    const [m] = sent();
    expect(m!.payload.text).toMatch(/^Pipeline has no trust flag named rugpull\. Its flags are upgradeable, frozen, /);
    expect(await rowsAbout(PRIVATE)).toBe(0);
  });

  it("in a group, shows anyone the alerts, but lets only an admin change them", async () => {
    await deliver(message(groupChat, user(MEMBER), "/alerts"));
    await deliver(message(groupChat, user(MEMBER), "/alerts markets on"));
    expect(sent().map((c) => c.payload.text)).toEqual([alertSettingsReply(ORIGIN, NEW_CHAT_ALERTS, { group: true }).text, replies(ORIGIN).adminsOnly().text]);
    expect(await rowsAbout(GROUP)).toBe(0);

    await deliver(message(groupChat, user(ADMIN), "/alerts markets on"));
    expect(await readTelegramChat(client.db, GROUP)).toMatchObject({ kind: "group", newMarketAlerts: true, newStrategyAlerts: false });
  });

  it("lets an anonymous admin change a group's alerts by command, in the group's own name", async () => {
    await deliver(message(groupChat, anonymousAdmin, "/alerts strategies on", { sender_chat: groupChat }));
    expect(await readTelegramChat(client.db, GROUP)).toMatchObject({ newStrategyAlerts: true });
    // A message in another chat's name is not the group's admin.
    await deliver(message(groupChat, anonymousAdmin, "/alerts strategies off", { sender_chat: { id: -1009999999999, type: "channel", title: "Other" } }));
    expect(await readTelegramChat(client.db, GROUP)).toMatchObject({ newStrategyAlerts: true });
    expect(sent().at(-1)!.payload.text).toBe(replies(ORIGIN).adminsOnly().text);
  });

  it("ignores a press of a button in a channel, where an answer would post for every reader", async () => {
    const press = { update_id: updateId++, callback_query: { id: "7", from: user(MEMBER), chat_instance: "1", data: `mf:${MARKET}`, message: { message_id: 3, date: 1_796_000_000, chat: { id: -1005719878831, type: "channel", title: "Channel" } } } };
    await deliver(press);
    expect(sent()).toEqual([]);
    expect(telegram.calls.map((c) => c.method)).toEqual(["answerCallbackQuery"]);
  });
});

describe("what the bot ignores", () => {
  it("never answers or stores a group's message that is not a command, nor a command for another bot", async () => {
    await deliver(message(groupChat, user(MEMBER), "gm everyone"));
    await deliver(message(groupChat, user(MEMBER), "/help@other_bot"));
    await deliver(message(groupChat, user(MEMBER), "/frobnicate"));
    await deliver(message(groupChat, user(MEMBER), "", { text: undefined, photo: [] }));
    expect(telegram.calls).toEqual([]);
    expect(await rowsAbout(GROUP)).toBe(0);
  });

  it("answers a private chat's unknown command by pointing to /help, searches its text (#132), and stores nothing for a watch of an address Aviary does not know (#134)", async () => {
    const r = replies(ORIGIN);
    await deliver(message(privateChat(PRIVATE), user(PRIVATE), "/frobnicate"));
    await deliver(message(privateChat(PRIVATE), user(PRIVATE), "sniper tax"));
    await deliver(message(privateChat(PRIVATE), user(PRIVATE), `/watch ${MARKET}`));
    const texts = sent().map((c) => c.payload.text);
    expect(texts[0]).toBe(r.unknown().text);
    expect(texts[1]).toMatch(/^Strategies and markets that match:\n\nNothing on Aviary matches that\.$/);
    expect(texts[2]).toBe(r.notFound("address").text);
    expect(await rowsAbout(PRIVATE)).toBe(0);
  });
});

describe("the bot's logs", () => {
  it("hold the update's type, the chat's id and the outcome, and never message text, a name or a username", async () => {
    const lines: unknown[][] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args));
    await storeChat(GROUP, "group");
    await deliver(message(privateChat(PRIVATE), user(PRIVATE), "/start my seed phrase is"));
    await deliver(message(groupChat, user(MEMBER), "/stop"));
    await deliver(message(privateChat(BLOCKED), user(BLOCKED), "/help"));
    await deliver(memberUpdate(groupChat, "kicked"));
    await deliver(message(privateChat(PRIVATE), user(PRIVATE), "my seed phrase is"));

    const text = JSON.stringify(lines);
    for (const personal of PERSONAL) expect(text).not.toContain(personal);
    expect(lines).toEqual([
      ["telegram", { update: "message", chat: PRIVATE, outcome: "start" }],
      ["telegram", { update: "message", chat: GROUP, outcome: "stop refused: not an admin" }],
      ["telegram", { update: "message", chat: BLOCKED, outcome: "gone: 403 Forbidden: bot was blocked by the user" }],
      ["telegram", { update: "my_chat_member", chat: GROUP, outcome: "gone: kicked" }],
      ["telegram", { update: "message", chat: PRIVATE, outcome: "search" }],
    ]);
  });

  it("log a failure by its kind alone, and answer 500 so Telegram delivers the update again", async () => {
    const lines: unknown[][] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args));
    const broken = env({ HYPERDRIVE: { connectionString: "postgres://nobody:nothing@127.0.0.1:9/none" } as Hyperdrive });
    const res = await deliver(message(privateChat(PRIVATE), user(PRIVATE), "/stop my seed phrase is"), { env: broken });
    expect(res.status).toBe(500);
    const text = JSON.stringify(lines);
    for (const personal of PERSONAL) expect(text).not.toContain(personal);
    expect(lines).toHaveLength(1);
    expect(lines[0]![0]).toBe("telegram");
    expect(lines[0]![1]).toMatchObject({ update: "message", chat: PRIVATE });
    expect((lines[0]![1] as { outcome: string }).outcome).toMatch(/^failed: /);
  });
});
