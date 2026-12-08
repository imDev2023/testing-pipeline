// The Telegram bot's webhook (docs/spec/pipescope-telegram.md, "Where it runs"; PIPESCOPE-62; #131):
// Telegram posts each update here, through grammY's Cloudflare module adapter, with the bot's
// description preset so no request starts with a call to Telegram.
//
// - A request without the secret token Telegram was given is refused (401), and a deployment that has
//   no secret or no token refuses every request (404) rather than take updates from anyone.
// - Every handler can run twice with no harm, since Telegram delivers an update again when it gets no
//   answer in time: an answer is sent again, and a chat's data is deleted, never toggled.
// - Messages come only from terminal-telegram's one message builder.
// - One log line per update: its type, the chat's id and the outcome; never text, a name or a username.
import { Bot, GrammyError, HttpError, webhookCallback, type Context } from "grammy";
import type { BotFullInfo } from "grammy/types";
import type { Hono } from "hono";
import { createDb, forgetTelegramChat, moveTelegramChat, type Db } from "terminal-db";
import { GROUP_ADMINS_KEPT_MS, parseCommand, replies, type Message } from "terminal-telegram";
import type { Bindings } from "../env";
import type { AppEnv } from "../index";

/** Where Telegram posts updates; `pnpm --filter terminal-api telegram:webhook` gives Telegram this path on the API's origin. */
export const TELEGRAM_WEBHOOK_PATH = "/telegram/webhook";

/** The user id Telegram sends an anonymous group admin's messages from, in the group's own name (#131's check against Telegram, 2026-12-08). */
const GROUP_ANONYMOUS_BOT = 1087968824;

/**
 * Whether a chat member update says the bot is gone from the chat: blocked by a user (`kicked` in a
 * private chat), removed from a group (`left`, `kicked`), or removed while restricted, which Telegram
 * reports as `restricted` with `is_member` false.
 */
const isGone = (m: { status: string; is_member?: boolean }) => m.status === "kicked" || m.status === "left" || (m.status === "restricted" && m.is_member === false);

type Setup = { token: string; secret: string; botInfo: BotFullInfo; username: string };

/** The bot of this deployment, or null when it has no token, no secret or no description, and so takes no update. */
function setupOf(env: Bindings): Setup | null {
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  const secret = env.TELEGRAM_WEBHOOK_SECRET?.trim();
  const botInfo = env.TELEGRAM_BOT;
  const username = botInfo?.username;
  if (!token || !secret || !username || String(botInfo.id) !== token.split(":")[0]) return null;
  return { token, secret, botInfo, username };
}

export function telegramWebhookRoutes(app: Hono<AppEnv>) {
  app.post(TELEGRAM_WEBHOOK_PATH, async (c) => {
    const setup = setupOf(c.env);
    if (!setup) return c.json({ error: "Aviary's Telegram bot is not set up on this deployment." }, 404);
    const bot = createBot(c.env, setup);
    try {
      return await webhookCallback(bot, "cloudflare-mod", { secretToken: setup.secret })(c.req.raw);
    } catch (e) {
      // A body that is not JSON never reached a handler; anything else was logged by the handler, and a
      // 500 makes Telegram deliver the update again.
      if (e instanceof SyntaxError) return c.json({ error: "This is not a Telegram update." }, 400);
      return c.json({ error: "The update could not be handled; Telegram will deliver it again." }, 500);
    }
  });
}

function createBot(env: Bindings, setup: Setup): Bot {
  const bot = new Bot(setup.token, { botInfo: setup.botInfo, ...(env.TELEGRAM_API_ROOT ? { client: { apiRoot: env.TELEGRAM_API_ROOT } } : {}) });
  bot.use(async (ctx) => {
    const update = Object.keys(ctx.update).find((k) => k !== "update_id") ?? "unknown";
    const chat = ctx.chat?.id ?? null;
    let outcome: string;
    try {
      outcome = await handle(ctx, env, setup);
    } catch (e) {
      try {
        outcome = await refused(e, env, chat);
      } catch (still) {
        // Anything else may pass if tried again (the database, the network, a 429), so Telegram is let deliver the update again.
        console.log("telegram", { update, chat, outcome: `failed: ${failure(still)}` });
        throw still;
      }
    }
    console.log("telegram", { update, chat, outcome });
  });
  return bot;
}

/**
 * What came of a call Telegram refused for good: a 403 means the bot can no longer write to the chat, so
 * its data is deleted; any other 4xx but a 429 (no right to send, a closed topic) would be refused the
 * same way on every retry, so it is the outcome and the update is done. Anything else is thrown again.
 */
async function refused(e: unknown, env: Bindings, chat: number | null): Promise<string> {
  if (!(e instanceof GrammyError) || e.error_code < 400 || e.error_code >= 500 || e.error_code === 429) throw e;
  if (e.error_code !== 403) return `refused: ${e.error_code} ${e.description}`;
  if (chat !== null) await withDb(env, (db) => forgetTelegramChat(db, chat));
  return `gone: 403 ${e.description}`;
}

/** What went wrong, in words that hold no message text: Telegram's code and description, or the error's kind. */
function failure(e: unknown): string {
  if (e instanceof GrammyError) return `${e.error_code} ${e.description}`;
  if (e instanceof HttpError) return "the Bot API could not be reached";
  if (e instanceof Error) {
    const code = (e as { code?: unknown }).code;
    return typeof code === "string" ? `${e.name} ${code}` : e.name;
  }
  return "unknown";
}

/** Handles one update and says what came of it. */
async function handle(ctx: Context, env: Bindings, setup: Setup): Promise<string> {
  const r = replies(env.AVIARY_ORIGIN);

  if (ctx.myChatMember) {
    const member = ctx.myChatMember.new_chat_member;
    if (!isGone(member)) return "ignored";
    await withDb(env, (db) => forgetTelegramChat(db, ctx.myChatMember!.chat.id));
    return `gone: ${member.status}`;
  }

  const msg = ctx.message;
  if (!msg) return "ignored";
  // A basic group upgraded to a supergroup gets a new id, and what the bot keeps for it moves along.
  if (msg.migrate_to_chat_id !== undefined) {
    const to = msg.migrate_to_chat_id;
    await withDb(env, (db) => moveTelegramChat(db, msg.chat.id, to));
    return "moved to a supergroup";
  }
  const isPrivate = msg.chat.type === "private";
  const command = parseCommand(msg.text ?? "", setup.username);
  // In a group the bot answers only its commands; anything else is ignored and never stored (privacy mode
  // sends it only those, but a group that makes the bot an admin sends everything).
  if (!command) return isPrivate && msg.text ? send(ctx, r.searchNotYet(), "search not built yet") : "ignored";

  switch (command.name) {
    case "start":
      return send(ctx, r.start(), "start");
    case "help":
      return send(ctx, r.help(), "help");
    case "stop":
      if (!isPrivate && !(await isGroupAdmin(ctx))) return send(ctx, r.adminsOnly(), "stop refused: not an admin");
      await withDb(env, (db) => forgetTelegramChat(db, msg.chat.id));
      return send(ctx, r.stopped(), "stop");
    case "unknown":
      // In a group an unknown command may be another bot's.
      return isPrivate ? send(ctx, r.unknown(), "unknown command") : "ignored";
    default:
      return send(ctx, r.notYet(), "not built yet");
  }
}

/** Answers in the chat the update came from, with a message from the one builder; a refusal is `refused`'s to judge. */
async function send(ctx: Context, m: Message, outcome: string): Promise<string> {
  await ctx.reply(m.text, { entities: m.entities, link_preview_options: m.link_preview_options, ...(m.reply_markup ? { reply_markup: m.reply_markup } : {}) });
  return outcome;
}

/** Runs `work` on the database, opened only for it, so Postgres is touched only when someone asks or something happens. */
async function withDb<T>(env: Bindings, work: (db: Db) => Promise<T>): Promise<T> {
  const { db, close } = createDb(env.HYPERDRIVE.connectionString, { consumer: "telegram" });
  try {
    return await work(db);
  } finally {
    await close();
  }
}

/** Each group's admins as Telegram last named them, kept GROUP_ADMINS_KEPT_MS in this isolate; never stored. */
const admins = new Map<number, { ids: Set<number>; until: number }>();

/**
 * Whether the message's sender is one of the group's admins. An anonymous admin's message arrives from
 * GroupAnonymousBot in the group's own name, and only an admin can send in that name.
 */
async function isGroupAdmin(ctx: Context): Promise<boolean> {
  const msg = ctx.message!;
  if (msg.from?.id === GROUP_ANONYMOUS_BOT) return msg.sender_chat?.id === msg.chat.id;
  const from = msg.from?.id;
  if (from === undefined) return false;
  const now = Date.now();
  let kept = admins.get(msg.chat.id);
  if (!kept || kept.until <= now) {
    const list = await ctx.getChatAdministrators();
    // Lists past their time are dropped as a new one is kept, so the map holds only the last few minutes' groups.
    for (const [id, entry] of admins) if (entry.until <= now) admins.delete(id);
    kept = { ids: new Set(list.map((m) => m.user.id)), until: now + GROUP_ADMINS_KEPT_MS };
    admins.set(msg.chat.id, kept);
  }
  return kept.ids.has(from);
}
