// The Telegram handles the suite's API is started with (#130): a test environment's handles, so the
// local suite and CI check every Telegram link the pages carry once the API names a bot and a channel.
// The hosted deployment keeps terminal-api's vars empty until the owner registers the real handles, and
// the deployed suite checks that its pages then link to no Telegram address at all (src/deployed.spec.ts).
export const TEST_TELEGRAM = { bot: "aviary_e2e_test_bot", channel: "aviary_e2e_test" } as const;

/** Every link on the page to a Telegram address. */
export const TELEGRAM_LINKS = 'a[href^="https://t.me/"], a[href^="tg:"]';
