// The Telegram links on Aviary's pages (docs/spec/pipescope-screens.md, "Arriving from Telegram";
// docs/spec/pipescope-telegram.md, "A chat's own alerts" and "Safety against impersonation";
// PIPESCOPE-84): the official bot and channel in every page's footer, and "Get alerts in Telegram" in
// the heads of market and strategy pages, which opens the bot with the page's address as its start
// parameter. Each exists only when the API names its handle (GET /v1/telegram, terminal-api's vars),
// so no page links to a handle that does not exist yet.
import type { TelegramHandles } from "terminal-api/contract";
import { TELEGRAM_ORIGIN } from "./config";

/** A start parameter Telegram accepts: up to 64 letters, digits, `_` and `-`, which fits a Solana address. */
const START = /^[A-Za-z0-9_-]{1,64}$/;

export type TelegramLink = { handle: string; href: string };
export type TelegramLinks = { bot: TelegramLink | null; channel: TelegramLink | null; alerts(address: string): string | null };

const linkTo = (handle: string | null): TelegramLink | null => (handle ? { handle: `@${handle}`, href: `${TELEGRAM_ORIGIN}/${encodeURIComponent(handle)}` } : null);

export function telegramLinks(handles: TelegramHandles): TelegramLinks {
  const bot = linkTo(handles.bot);
  return {
    bot,
    channel: linkTo(handles.channel),
    alerts: (address) => (bot && START.test(address) ? `${bot.href}?start=${address}` : null),
  };
}

/** The words of the links, in one place. */
export const TELEGRAM_TEXT = {
  alerts: "Get alerts in Telegram",
  official: "Official on Telegram:",
  bot: "the bot",
  channel: "the channel",
} as const;
