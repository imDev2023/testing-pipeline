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
import { FLAGS } from "@pipeline-sol/sdk";
import { createDb, forgetTelegramChat, moveTelegramChat, readTelegramChat, unwatchAddress, updateTelegramChat, watchAddress, watchListOf, type Db } from "terminal-db";
import {
  alertSettingsReply,
  LIST_ENTRIES,
  MessageRefused,
  parseWatchingPage,
  unwatchReply,
  WATCH_LIST_MAX,
  watchFull,
  watchingReply,
  watchReply,
  withWatchButton,
  type Button,
  type ListEntry,
  type WatchedEntry,
  alertsRefusal,
  applyAlertsChange,
  chatAlertsOf,
  GROUP_ADMINS_KEPT_MS,
  LOOKUPS_PER_MINUTE,
  NEW_CHAT_ALERTS,
  parseAlerts,
  parseCallback,
  parseCommand,
  replies,
  SEND_LIMITS,
  type Message,
} from "terminal-telegram";
import { SEARCH_QUERY_MAX } from "../config";
import type { Bindings } from "../env";
import type { AppEnv } from "../index";
import { lookups } from "./lookups";
import { apiReads, ReadRefused, ReadsLimited, type ApiRead } from "./reads";

/** Where Telegram posts updates; `pnpm --filter terminal-api telegram:webhook` gives Telegram this path on the API's origin. */
export const TELEGRAM_WEBHOOK_PATH = "/telegram/webhook";

/** A whole Solana address, the only start parameter that is a lookup. */
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** The user id Telegram sends an anonymous group admin's messages from, in the group's own name (#131's check against Telegram, 2026-12-08). */
const GROUP_ANONYMOUS_BOT = 1087968824;

/**
 * Whether a chat member update says the bot is gone from the chat: blocked by a user (`kicked` in a
 * private chat), removed from a group (`left`, `kicked`), or removed while restricted, which Telegram
 * reports as `restricted` with `is_member` false.
 */
const isGone = (m: { status: string; is_member?: boolean }) => m.status === "kicked" || m.status === "left" || (m.status === "restricted" && m.is_member === false);

type Setup = { token: string; secret: string; botInfo: BotFullInfo; username: string };

/** Whether this deployment has its bot: a token, a secret and the bot's description, which alerts need too (#133). */
export const telegramSetUp = (env: Bindings): boolean => setupOf(env) !== null;

/** The bot of this deployment, or null when it has no token, no secret or no description, and so takes no update. */
export function setupOf(env: Bindings): Setup | null {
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
    // The bot's reads go to the API's own routes in this Worker (./reads), counted under the chat's own key.
    const readFor = (chat: number): ApiRead => (path) => Promise.resolve(app.request(path, { headers: { "cf-connecting-ip": `telegram:${chat}` } }, c.env, c.executionCtx));
    const bot = createBot(c.env, setup, readFor);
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

function createBot(env: Bindings, setup: Setup, readFor: (chat: number) => ApiRead): Bot {
  const bot = new Bot(setup.token, { botInfo: setup.botInfo, ...(env.TELEGRAM_API_ROOT ? { client: { apiRoot: env.TELEGRAM_API_ROOT } } : {}) });
  bot.use(async (ctx) => {
    const update = Object.keys(ctx.update).find((k) => k !== "update_id") ?? "unknown";
    const chat = ctx.chat?.id ?? null;
    let outcome: string;
    try {
      outcome = await handle(ctx, env, setup, readFor);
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
async function handle(ctx: Context, env: Bindings, setup: Setup, readFor: (chat: number) => ApiRead): Promise<string> {
  const r = replies(env.AVIARY_ORIGIN);

  if (ctx.myChatMember) {
    const member = ctx.myChatMember.new_chat_member;
    if (!isGone(member)) return "ignored";
    await withDb(env, (db) => forgetTelegramChat(db, ctx.myChatMember!.chat.id));
    return `gone: ${member.status}`;
  }

  if (ctx.callbackQuery) return press(ctx, env, readFor);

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
  // sends it only those, but a group that makes the bot an admin sends everything). In a private chat,
  // text that is not a command is a search (PIPESCOPE-58).
  const typed = cleaned(msg.text ?? "");
  if (!command) return isPrivate && typed ? lookup(ctx, env, readFor, { name: "search", args: typed }) : "ignored";

  switch (command.name) {
    case "start":
      // With an address as its start parameter (Get alerts in Telegram on the pages), the address's card after
      // /start's own lines; anything else as its parameter is /start alone, which counts as no lookup.
      return ADDRESS.test(command.args) ? lookup(ctx, env, readFor, command) : send(ctx, r.start(), "start");
    case "help":
      return send(ctx, r.help(), "help");
    case "alerts":
      return alerts(ctx, env, command.args);
    case "watch":
    case "unwatch":
      return changeWatchList(ctx, env, readFor, command.name, command.args);
    case "watching":
      return watching(ctx, env, readFor, command.args);
    case "stop":
      if (!isPrivate && !(await isGroupAdmin(ctx))) return send(ctx, r.adminsOnly(), "stop refused: not an admin");
      await withDb(env, (db) => forgetTelegramChat(db, msg.chat.id));
      return send(ctx, r.stopped(), "stop");
    case "market":
    case "strategy":
    case "search":
    case "new":
    case "buy":
    case "sell":
    case "fees":
      return lookup(ctx, env, readFor, command);
    case "unknown":
      // In a group an unknown command may be another bot's.
      return isPrivate ? send(ctx, r.unknown(), "unknown command") : "ignored";
  }
}

/**
 * `/alerts` (docs/spec/pipescope-telegram.md, "A chat's own alerts", "Private chats and groups"; PIPESCOPE-57;
 * #133): the chat's settings, or a change to them. Anyone may see a group's; only its admins, anonymous or
 * not, may change them. Each change sets a value, so the same update delivered twice changes nothing; a
 * chat is stored only while something is on. It counts against the chat's lookups, so no chat can make
 * the bot write Postgres as fast as it likes.
 */
async function alerts(ctx: Context, env: Bindings, args: string): Promise<string> {
  const r = replies(env.AVIARY_ORIGIN);
  const chat = ctx.chat!;
  const isPrivate = chat.type === "private";
  if (!(await mayLookUp(env, chat.id))) return isPrivate ? send(ctx, r.limited(LOOKUPS_PER_MINUTE), "alerts limited") : "alerts limited";
  const asked = parseAlerts(cleaned(args), FLAGS);
  if (asked.kind === "bad") return send(ctx, alertsRefusal(env.AVIARY_ORIGIN, asked.reason), "alerts refused: not understood");
  if (asked.kind === "set" && !isPrivate && !(await isGroupAdmin(ctx))) return send(ctx, r.adminsOnly(), "alerts refused: not an admin");
  const reply = await withDb(env, async (db) => {
    if (asked.kind === "show") {
      const row = await readTelegramChat(db, chat.id);
      return alertSettingsReply(env.AVIARY_ORIGIN, row ? chatAlertsOf(row) : NEW_CHAT_ALERTS, { group: !isPrivate });
    }
    // Read and saved in one transaction holding the chat's row, so two changes sent at once both count.
    const saved = await updateTelegramChat(db, chat.id, isPrivate ? "private" : "group", (row) => {
      const next = applyAlertsChange(row ? chatAlertsOf(row) : NEW_CHAT_ALERTS, asked.change);
      return { newStrategyAlerts: next.newStrategies, newMarketAlerts: next.newMarkets, marketFilters: next.filters };
    });
    return alertSettingsReply(env.AVIARY_ORIGIN, chatAlertsOf(saved), { group: !isPrivate, changed: true });
  });
  return send(ctx, reply, asked.kind === "show" ? "alerts shown" : "alerts set");
}

/**
 * `/watch` and `/unwatch` (docs/spec/pipescope-telegram.md, Commands, "A chat's own alerts"; PIPESCOPE-57;
 * #134): adds a market or a strategy to the chat's watch list, at most WATCH_LIST_MAX, or takes one off.
 * Only a group's admins, anonymous or not, may change a group's; each sets a value, so the same update
 * delivered twice leaves the same list; and each counts against the chat's lookups, as /alerts does.
 */
async function changeWatchList(ctx: Context, env: Bindings, readFor: (chat: number) => ApiRead, op: "watch" | "unwatch", args: string): Promise<string> {
  const r = replies(env.AVIARY_ORIGIN);
  const chat = ctx.chat!;
  const isPrivate = chat.type === "private";
  if (!(await mayLookUp(env, chat.id))) return isPrivate ? send(ctx, r.limited(LOOKUPS_PER_MINUTE), `${op} limited`) : `${op} limited`;
  const address = cleaned(args);
  if (!ADDRESS.test(address)) return send(ctx, op === "watch" ? r.usage("watch", "with a market's or a strategy's address") : r.usage("unwatch", "with the address of a market or a strategy this chat watches"), `${op} usage`);
  if (!isPrivate && !(await isGroupAdmin(ctx))) return send(ctx, r.adminsOnly(), `${op} refused: not an admin`);
  try {
    const { reply, outcome } = await watchListChange(env, readFor, chat.id, isPrivate, op, address);
    return send(ctx, reply, outcome);
  } catch (e) {
    if (e instanceof ReadsLimited) return isPrivate ? send(ctx, r.busy(), `${op} busy`) : `${op} busy`;
    throw e;
  }
}

/**
 * Adds `address` to the chat's watch list, after reading what Aviary knows there (a market, else a
 * strategy) through the API's own routes, or takes it off; the reply says what came of it. A read the API
 * refuses for what was asked is answered once, as a lookup's is, for the command and the button alike;
 * one refused for too many reads (ReadsLimited) is thrown, for the caller to answer in its own way.
 */
async function watchListChange(env: Bindings, readFor: (chat: number) => ApiRead, chat: number, isPrivate: boolean, op: "watch" | "unwatch", address: string): Promise<{ reply: Message; outcome: string; watching: boolean | null }> {
  const origin = env.AVIARY_ORIGIN;
  if (op === "unwatch") {
    const { kind } = await withDb(env, (db) => unwatchAddress(db, chat, address));
    return { reply: unwatchReply(origin, { address, kind }), outcome: kind ? "unwatched" : "unwatch: not watched", watching: false };
  }
  const reads = apiReads(readFor(chat));
  let market: Awaited<ReturnType<typeof reads.market>>;
  let strategy: Awaited<ReturnType<typeof reads.strategy>> = null;
  try {
    market = await reads.market(address);
    if (!market) strategy = await reads.strategy(address);
  } catch (e) {
    if (e instanceof ReadRefused) return { reply: replies(origin).refusedRead(), outcome: "watch refused by the API", watching: null };
    throw e;
  }
  const entry: ListEntry | null = market ? { kind: "market", market } : strategy ? { kind: "strategy", strategy } : null;
  if (!entry) return { reply: replies(origin).notFound("address"), outcome: "watch: not found", watching: null };
  const added = await withDb(env, (db) => watchAddress(db, chat, isPrivate ? "private" : "group", { address, kind: entry.kind }, WATCH_LIST_MAX));
  if (added.status === "full") return { reply: watchFull(origin), outcome: "watch refused: full", watching: null };
  return { reply: watchReply(origin, { entry, status: added.status, count: added.count }), outcome: added.status === "added" ? `watched ${entry.kind}` : `watch: already ${entry.kind}`, watching: true };
}

/**
 * `/watching [page]` (#134): one page of the chat's watch list, oldest first, LIST_ENTRIES to a page, each
 * entry read through the API's own routes as a list's are. Anyone in a group may see it; it counts against
 * the chat's lookups.
 */
async function watching(ctx: Context, env: Bindings, readFor: (chat: number) => ApiRead, args: string): Promise<string> {
  const r = replies(env.AVIARY_ORIGIN);
  const chat = ctx.chat!;
  const isPrivate = chat.type === "private";
  if (!(await mayLookUp(env, chat.id))) return isPrivate ? send(ctx, r.limited(LOOKUPS_PER_MINUTE), "watching limited") : "watching limited";
  const page = parseWatchingPage(cleaned(args));
  if (page === null) return send(ctx, r.usage("watching", "alone, or with a page number such as 2"), "watching usage");
  const { entries, total } = await withDb(env, (db) => watchListOf(db, chat.id, { offset: (page - 1) * LIST_ENTRIES, limit: LIST_ENTRIES }));
  const reads = apiReads(readFor(chat.id));
  try {
    const shown: WatchedEntry[] = await Promise.all(
      entries.map(async (w): Promise<WatchedEntry> => {
        if (w.kind === "market") {
          const market = await reads.market(w.address);
          return market ? { kind: "market", market } : { kind: "gone", address: w.address, watched: "market" };
        }
        const strategy = await reads.strategy(w.address);
        return strategy ? { kind: "strategy", strategy } : { kind: "gone", address: w.address, watched: "strategy" };
      }),
    );
    return sendAll(ctx, watchingReply(env.AVIARY_ORIGIN, { entries: shown, page, total }), "watching");
  } catch (e) {
    if (e instanceof ReadsLimited) return isPrivate ? send(ctx, r.busy(), "watching busy") : "watching busy";
    if (e instanceof ReadRefused) return send(ctx, r.refusedRead(), "watching refused by the API");
    // Asking again would build the same, so it is answered once and Telegram is not let deliver the update again.
    if (e instanceof MessageRefused) return send(ctx, r.watchingTooLong(), "watching too long");
    throw e;
  }
}

/**
 * Whether the chat may make another lookup: LOOKUPS_PER_MINUTE a chat, in a group from anyone (PIPESCOPE-64),
 * counted in the TELEGRAM_LOOKUPS binding under the chat's id, which is not stored anywhere else.
 */
async function mayLookUp(env: Bindings, chat: number): Promise<boolean> {
  return (await env.TELEGRAM_LOOKUPS.limit({ key: `chat:${chat}` })).success;
}

/** A command that reads Aviary's data: counted against the chat's lookups, then answered. */
async function lookup(ctx: Context, env: Bindings, readFor: (chat: number) => ApiRead, command: { name: string; args: string }): Promise<string> {
  const r = replies(env.AVIARY_ORIGIN);
  const chat = ctx.chat!;
  const isPrivate = chat.type === "private";
  // A group past its lookups gets no answer, so a busy group is not answered with refusals; a private chat is told.
  if (!(await mayLookUp(env, chat.id))) return isPrivate ? send(ctx, r.limited(LOOKUPS_PER_MINUTE), `${command.name} limited`) : `${command.name} limited`;
  const look = lookups(apiReads(readFor(chat.id)), env.AVIARY_ORIGIN);
  const args = cleaned(command.args);
  const searched = (text: string) => [...text].length > SEARCH_QUERY_MAX;
  try {
    switch (command.name) {
      case "start": {
        const card = await look.cardAt(args);
        return sendAll(ctx, [r.start(), ...(card ?? [])], card ? "start card" : "start");
      }
      case "market": {
        if (!args) return send(ctx, r.usage("market", "with a market's address, or a token's name or symbol"), "market usage");
        if (searched(args)) return send(ctx, r.tooLong(SEARCH_QUERY_MAX), "market too long");
        const found = await look.findMarket(args);
        return found ? sendAll(ctx, found, "market") : send(ctx, r.notFound("market"), "market not found");
      }
      case "buy":
      case "sell": {
        const side = command.name;
        const at = args.lastIndexOf(" ");
        if (at < 0) return send(ctx, r.usage(side, "with a market's address and an amount, such as 0.5"), `${side} usage`);
        const [market, typed] = [args.slice(0, at), args.slice(at + 1)];
        if (searched(market)) return send(ctx, r.tooLong(SEARCH_QUERY_MAX), `${side} too long`);
        const found = await look.findMarket(market, { side, typed });
        return found ? sendAll(ctx, found, side) : send(ctx, r.notFound("market"), `${side} not found`);
      }
      case "strategy": {
        if (!args) return send(ctx, r.usage("strategy", "with a strategy's address or name"), "strategy usage");
        if (searched(args)) return send(ctx, r.tooLong(SEARCH_QUERY_MAX), "strategy too long");
        const found = await look.findStrategy(args);
        return found ? sendAll(ctx, found, "strategy") : send(ctx, r.notFound("strategy"), "strategy not found");
      }
      case "search":
        if (!args) return send(ctx, r.usage("search", "with a name, a symbol or an address"), "search usage");
        if (searched(args)) return send(ctx, r.tooLong(SEARCH_QUERY_MAX), "search too long");
        return sendAll(ctx, (await look.search(args))!, "search");
      case "new":
        return sendAll(ctx, (await look.newest())!, "new");
      case "fees":
        return sendAll(ctx, (await look.fees())!, "fees");
      default:
        throw new Error(`${command.name} is not a lookup.`);
    }
  } catch (e) {
    if (e instanceof ReadsLimited) return isPrivate ? send(ctx, r.busy(), `${command.name} busy`) : `${command.name} busy`;
    // Asking again would get the same, so each is answered once and Telegram is not let deliver the update again.
    if (e instanceof ReadRefused) return send(ctx, r.refusedRead(), `${command.name} refused by the API`);
    throw e;
  }
}

/** What was typed as the API's search reads it: no control or format characters, spaces collapsed, trimmed. */
const cleaned = (text: string) => text.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim();

/**
 * A press of a card's or a list's button (./callbacks in terminal-telegram): what it asks for is sent to
 * the chat, then the press is answered so Telegram stops its spinner. Callback data the bot did not make
 * is answered and ignored; a press past the chat's lookups is answered with a short notice, which shows
 * on the presser's screen and sends nothing to the chat.
 */
async function press(ctx: Context, env: Bindings, readFor: (chat: number) => ApiRead): Promise<string> {
  const r = replies(env.AVIARY_ORIGIN);
  const asked = parseCallback(ctx.callbackQuery!.data);
  const chat = ctx.chat;
  // A press in a channel would have the bot answer in it, for every reader: the channel's posts carry no callback button, and an old one is ignored.
  if (!asked || !chat || chat.type === "channel") {
    await ctx.answerCallbackQuery();
    return "press ignored";
  }
  if (!(await mayLookUp(env, chat.id))) {
    await ctx.answerCallbackQuery({ text: r.limited(LOOKUPS_PER_MINUTE).text });
    return `press ${asked.kind} limited`;
  }
  if (asked.kind === "watch" || asked.kind === "unwatch") {
    // Watch and Unwatch change the chat's watch list: in a group only an admin's press does, and anyone else is told on their own screen.
    const isPrivate = chat.type === "private";
    if (!isPrivate && !(await isGroupAdmin(ctx))) {
      await ctx.answerCallbackQuery({ text: r.adminsOnly().text });
      return `press ${asked.kind} refused: not an admin`;
    }
    let changed: Awaited<ReturnType<typeof watchListChange>>;
    try {
      changed = await watchListChange(env, readFor, chat.id, isPrivate, asked.kind, asked.address);
    } catch (e) {
      if (!(e instanceof ReadsLimited)) throw e;
      await ctx.answerCallbackQuery({ text: r.busy().text });
      return `press ${asked.kind} busy`;
    }
    // The pressed button becomes the other on its own message, as the chat's list now stands.
    const pressedOn = ctx.callbackQuery!.message;
    const keyboard = changed.watching === null || !pressedOn || !("reply_markup" in pressedOn) ? null : withWatchButton(pressedOn.reply_markup as { inline_keyboard: Button[][] } | undefined, asked.address, changed.watching);
    if (keyboard) await ctx.editMessageReplyMarkup({ reply_markup: keyboard }).catch((e: unknown) => console.log("telegram", { update: "callback_query", chat: chat.id, outcome: `button not changed: ${failure(e)}` }));
    const outcome = await send(ctx, changed.reply, `press ${changed.outcome}`);
    await ctx.answerCallbackQuery();
    return outcome;
  }
  const look = lookups(apiReads(readFor(chat.id)), env.AVIARY_ORIGIN);
  let messages: Message[] | null;
  try {
    switch (asked.kind) {
      case "market":
        messages = await look.marketCardOf(asked.address);
        break;
      case "strategy":
        messages = await look.strategyCardOf(asked.address);
        break;
      case "strategyMarkets":
        messages = await look.strategyMarkets(asked.address);
        break;
      default:
        messages = await look.pressed(asked.kind, asked.address);
    }
  } catch (e) {
    if (e instanceof ReadsLimited) {
      await ctx.answerCallbackQuery({ text: r.busy().text });
      return `press ${asked.kind} busy`;
    }
    if (e instanceof ReadRefused) messages = [r.refusedRead()];
    else throw e;
  }
  const outcome = await sendAll(ctx, messages ?? [r.gone()], `press ${asked.kind}${messages ? "" : " gone"}`);
  await ctx.answerCallbackQuery();
  return outcome;
}

/**
 * Sends each message in turn, in the chat the update came from, no faster than Telegram's ceilings for
 * the chat (SEND_LIMITS: one a second to a chat, 20 a minute to a group). Once the first is out, a failure
 * ends the reply where it is: Telegram delivering the update again would send the first ones twice. A 403
 * still goes to `refused`, which forgets a chat that is gone and lets no retry happen.
 */
async function sendAll(ctx: Context, messages: readonly Message[], outcome: string): Promise<string> {
  const group = ctx.chat?.type !== "private";
  const gap = group ? 60_000 / SEND_LIMITS.perGroupPerMinute : 1_000 / SEND_LIMITS.perChatPerSecond;
  for (const [i, m] of messages.entries()) {
    if (i) await new Promise((r) => setTimeout(r, gap));
    try {
      await send(ctx, m, outcome);
    } catch (e) {
      if (i === 0 || (e instanceof GrammyError && e.error_code === 403)) throw e;
      return `${outcome}, ${i} of ${messages.length} sent: ${failure(e)}`;
    }
  }
  return outcome;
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
 * Whether the sender of the message, or the presser of the button, is one of the group's admins. An
 * anonymous admin's message arrives from GroupAnonymousBot in the group's own name, and only an admin can
 * send in that name; an anonymous admin's press arrives from the admin's own account, checked like anyone's.
 */
async function isGroupAdmin(ctx: Context): Promise<boolean> {
  const msg = ctx.message;
  if (msg?.from?.id === GROUP_ANONYMOUS_BOT) return msg.sender_chat?.id === msg.chat.id;
  const from = ctx.callbackQuery ? ctx.callbackQuery.from.id : msg?.from?.id;
  const chatId = ctx.chat?.id;
  if (from === undefined || chatId === undefined) return false;
  const now = Date.now();
  let kept = admins.get(chatId);
  if (!kept || kept.until <= now) {
    const list = await ctx.getChatAdministrators();
    // Lists past their time are dropped as a new one is kept, so the map holds only the last few minutes' groups.
    for (const [id, entry] of admins) if (entry.until <= now) admins.delete(id);
    kept = { ids: new Set(list.map((m) => m.user.id)), until: now + GROUP_ADMINS_KEPT_MS };
    admins.set(chatId, kept);
  }
  return kept.ids.has(from);
}
