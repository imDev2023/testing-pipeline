// The bot's config module (docs/spec/pipescope-telegram.md, "One place for every value"; PIPESCOPE-64):
// every policy value of the Telegram bot lives here, and only here. Values that differ by environment
// (the bot's description, the channel and the site's origin) are vars of terminal-api instead.
import { AUTHOR_TEXT_CAPS } from "terminal-explainer/rules";
import type { ChatAlerts } from "./alerts";

/** The longest author text a message carries: the explainer's cap for a name, the same rule the pages keep. */
export const AUTHOR_NAME_CAP = AUTHOR_TEXT_CAPS.name;

/**
 * The longest author text a sentence quotes (a refusing program's own error name and message inside a Canary
 * reason or notice), set in code and cut here, so a program cannot make a card too long to send (#132).
 */
export const AUTHOR_QUOTE_CAP = 160;

/** The most characters (UTF-16 code units) one message's text holds: Telegram's own limit, so a longer one is refused before it is sent. */
export const MESSAGE_MAX_LENGTH = 4096;

/**
 * The update types the webhook asks Telegram for (`allowed_updates`): commands arrive as messages, a press
 * of a card's or a list's button as `callback_query` (#132), and a chat that blocks or removes the bot as `my_chat_member`.
 */
export const ALLOWED_UPDATES = ["message", "callback_query", "my_chat_member"] as const;

/** Alerts for a chat that has set nothing: off, until it turns them on with /alerts. */
export const NEW_CHAT_ALERTS: ChatAlerts = { newStrategies: false, newMarkets: false };

/** How long a group's admin list, read from Telegram when a command needs it, is kept before it is read again. */
export const GROUP_ADMINS_KEPT_MS = 5 * 60_000;

/** The longest wait for a new market's first Canary run before its alert goes out saying tests are pending. */
export const NEW_MARKET_CANARY_WAIT_MS = 5 * 60_000;

/** The most strategies and markets one chat's watch list holds. */
export const WATCH_LIST_MAX = 100;

/** Lookups one chat may make a minute. */
export const LOOKUPS_PER_MINUTE = 20;

/** The most entries a list holds before it ends with an Open in Aviary button for the rest. */
export const LIST_ENTRIES = 10;

/** Sending ceilings, under Telegram's free ones: messages a second in all, a second to one chat, and a minute to one group. */
export const SEND_LIMITS = { perSecond: 25, perChatPerSecond: 1, perGroupPerMinute: 20 } as const;

/** The webhook's secret token: Telegram takes 1 to 256 letters, digits, `_` and `-`, and Aviary asks for at least 32 of them, so it cannot be guessed. */
export const WEBHOOK_SECRET_SHAPE = /^[A-Za-z0-9_-]{32,256}$/;

/** The most bytes a button's callback data holds: Telegram's own limit. */
export const CALLBACK_DATA_MAX_BYTES = 64;

/** List entries' buttons to a row, so ten entries make two rows of numbered buttons. */
export const LIST_BUTTONS_PER_ROW = 5;
