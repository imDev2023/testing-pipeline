// The bot's config module (docs/spec/pipescope-telegram.md, "One place for every value"; PIPESCOPE-64):
// every policy value of the Telegram bot lives here, and only here. Values that differ by environment
// (the bot's description, the channel and the site's origin) are vars of terminal-api instead.
import { AUTHOR_TEXT_CAPS } from "terminal-explainer/rules";
import { NO_FILTERS, type ChatAlerts } from "./alerts";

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

/** Alerts for a chat that has set nothing: off, until it turns them on with /alerts, and every new-market filter off (PIPESCOPE-57). */
export const NEW_CHAT_ALERTS: ChatAlerts = { newStrategies: false, newMarkets: false, filters: NO_FILTERS };

/**
 * The oldest a strategy, a market or a strategy version may be on chain for its alert to go out: one
 * the indexer finds later than this (a first backfill of a new database, an outage) is no longer new,
 * so it is not announced (#133).
 */
export const ALERT_MAX_AGE_MS = 60 * 60_000;

/**
 * How long a chat's delivery of an alert is held by the consumer sending it, and how long an alert or a
 * delivery may stay unsent before it is put on the queue again, so a queue message lost or a consumer
 * stopped mid-send delays an alert and never drops it (#133).
 */
export const DELIVERY_LEASE_MS = 60_000;
export const RESEND_AFTER_MS = 2 * 60_000;

/** The longest the alerts' consumer waits in place for a sending ceiling; a longer wait puts the message back on the queue for that long. */
export const SEND_WAIT_IN_PLACE_MS = 2_000;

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

/**
 * Checks whose changed outcome alerts nobody: `custom_instructions` is only ever noted (docs/spec/pipescope-telegram.md,
 * What is sent), so an upgrade's results and a watched market's changes leave it out.
 */
export const OUTCOME_CHANGES_IGNORE: readonly string[] = ["custom_instructions"];

/**
 * The most markets of an upgrade's results named by their mints, each a read of the API; the rest are named by address.
 * The whole results and the watchers' own (#134) each name this many, so one alert reads the API at most twice this.
 */
export const UPGRADE_RESULTS_NAMED_MARKETS = 50;

/** How long an upgrade's results wait, each time, for the upgrade's own alert to reach a chat first, so they can reply to it. */
export const UPGRADE_RESULTS_WAIT_SECONDS = 30;

/** The wait before an alert's queue message is tried again after a failure that may pass: doubling from the first, at most the most. */
export const ALERT_RETRY_BACKOFF = { firstSeconds: 5, mostSeconds: 600 } as const;
