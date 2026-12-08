// The official Telegram bot and channel (#130; docs/spec/pipescope-telegram.md, "Name and handles" and
// "Safety against impersonation"; PIPESCOPE-84): terminal-api's two vars, checked here, the one place a
// page learns them from. Each is empty until the owner registers it, and a value that is not a
// Telegram handle is named as none, so no page ever links to a handle that does not exist.
import type { Hono } from "hono";
import type { Bindings } from "./env";
import type { AppEnv } from "./index";
import { TelegramHandles } from "./contract";

/** Telegram's own rule for a public handle: five to 32 letters, digits and underscores, starting with a letter and not ending in an underscore. */
const HANDLE = /^[A-Za-z][A-Za-z0-9_]{3,30}[A-Za-z0-9]$/;
/** A bot's handle also ends in "bot", as BotFather requires. */
const BOT = /bot$/i;

/** Each bad value already logged by this isolate: the route is public, so a wrong var is said once, not on every read. */
const logged = new Set<string>();

function handleOf(name: string, value: string, isBot: boolean): string | null {
  const typed = value.trim().replace(/^@/, "");
  if (typed === "") return null;
  if (HANDLE.test(typed) && (!isBot || BOT.test(typed))) return typed;
  if (!logged.has(`${name}=${value}`)) {
    logged.add(`${name}=${value}`);
    console.error(`${name} is ${JSON.stringify(value)}, which is not a Telegram ${isBot ? "bot's " : ""}handle, so no page links to it.`);
  }
  return null;
}

/** The bot and the channel as `GET /v1/telegram` names them. */
export function telegramHandles(env: Pick<Bindings, "TELEGRAM_BOT_HANDLE" | "TELEGRAM_CHANNEL_HANDLE">): TelegramHandles {
  return {
    bot: handleOf("TELEGRAM_BOT_HANDLE", env.TELEGRAM_BOT_HANDLE ?? "", true),
    channel: handleOf("TELEGRAM_CHANNEL_HANDLE", env.TELEGRAM_CHANNEL_HANDLE ?? "", false),
  };
}

export function telegramRoutes(app: Hono<AppEnv>) {
  app.get("/v1/telegram", (c) => c.json(TelegramHandles.parse(telegramHandles(c.env))));
}
