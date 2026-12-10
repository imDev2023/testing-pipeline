import { describe, expect, it } from "vitest";
import * as config from "../src/config";

// The config module holds every value of the spec's table (docs/spec/pipescope-telegram.md, "One place for
// every value"; PIPESCOPE-64) at its default; a change to one is a change to the decision.
describe("the bot's config module", () => {
  it("holds the spec's defaults", () => {
    expect(config.NEW_MARKET_CANARY_WAIT_MS).toBe(5 * 60_000);
    expect(config.WATCH_LIST_MAX).toBe(100);
    expect(config.LOOKUPS_PER_MINUTE).toBe(20);
    expect(config.LIST_ENTRIES).toBe(10);
    expect(config.SEND_LIMITS).toEqual({ perSecond: 25, perChatPerSecond: 1, perGroupPerMinute: 20 });
    expect(config.GROUP_ADMINS_KEPT_MS).toBe(5 * 60_000);
    expect(config.NEW_CHAT_ALERTS).toEqual({ newStrategies: false, newMarkets: false, filters: { minSolLiquidity: null, hideFlags: [] } });
    expect(config.ALERT_MAX_AGE_MS).toBe(60 * 60_000);
    expect(config.DELIVERY_LEASE_MS).toBe(60_000);
    expect(config.RESEND_AFTER_MS).toBe(2 * 60_000);
    expect(config.SEND_WAIT_IN_PLACE_MS).toBe(2_000);
    expect(config.OUTCOME_CHANGES_IGNORE).toEqual(["custom_instructions"]);
    expect(config.UPGRADE_RESULTS_NAMED_MARKETS).toBe(50);
    expect(config.ALERT_RETRY_BACKOFF).toEqual({ firstSeconds: 5, mostSeconds: 600 });
    expect(config.UPGRADE_RESULTS_WAIT_SECONDS).toBe(30);
    expect(config.ALLOWED_UPDATES).toEqual(["message", "callback_query", "my_chat_member"]);
    expect(config.LIST_BUTTONS_PER_ROW).toBe(5);
    expect(config.CALLBACK_DATA_MAX_BYTES).toBe(64);
    expect(config.AUTHOR_NAME_CAP).toBe(64);
    expect(config.AUTHOR_QUOTE_CAP).toBe(160);
  });

  it("takes a webhook secret of 32 to 256 of the characters Telegram allows", () => {
    expect(config.WEBHOOK_SECRET_SHAPE.test("a".repeat(31))).toBe(false);
    expect(config.WEBHOOK_SECRET_SHAPE.test("aZ09_-".repeat(6))).toBe(true);
    expect(config.WEBHOOK_SECRET_SHAPE.test("a".repeat(257))).toBe(false);
    expect(config.WEBHOOK_SECRET_SHAPE.test(`${"a".repeat(32)}+`)).toBe(false);
  });
});
