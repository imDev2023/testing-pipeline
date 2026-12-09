import { describe, expect, it } from "vitest";
import { alertRecipients, chatAlertsOf, NEW_CHAT_ALERTS, NO_FILTERS, passesFilters, solLiquidity, type AlertChat, type AlertMarket } from "../src/index";

// The alert-routing rule (docs/spec/pipescope-telegram.md, Alerts, "A chat's own alerts"; PIPESCOPE-44,
// PIPESCOPE-51, PIPESCOPE-57; #133): the channel gets every alert unfiltered, a chat a kind only once it
// turned that kind on, and a new market only when it passes the chat's filters, read as the feed's own
// filters read a market (terminal-api's src/feed.ts: SOL liquidity, hidden trust flags).
const CHANNEL = -1001234567890;
const WSOL = "So11111111111111111111111111111111111111112";
const TOKEN = "9cHCWqcMhg8sZetwAF4MJJPQqVjqR72U7EhEQTa6H3VK";
const USDC = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";

const solMarket = (lamports: string | null, flags: string[] = []): AlertMarket => ({ flags, mints: [{ mint: TOKEN, liquidity: "5" }, { mint: WSOL, liquidity: lamports }] });
const chat = (chatId: number, alerts: Partial<AlertChat["alerts"]> = {}): AlertChat => ({ chatId, alerts: { ...NEW_CHAT_ALERTS, ...alerts } });

describe("alert routing", () => {
  it("sends every new strategy, new market and upgrade to the channel, unfiltered", () => {
    expect(alertRecipients({ kind: "new_strategy" }, [], CHANNEL)).toEqual([CHANNEL]);
    expect(alertRecipients({ kind: "new_market", market: solMarket(null, ["mint-authority"]) }, [], CHANNEL)).toEqual([CHANNEL]);
    expect(alertRecipients({ kind: "upgrade" }, [chat(42, { newStrategies: true, newMarkets: true })], CHANNEL)).toEqual([CHANNEL]);
    expect(alertRecipients({ kind: "upgrade_results" }, [chat(42, { newStrategies: true, newMarkets: true })], CHANNEL)).toEqual([CHANNEL]);
  });

  it("sends nothing to a channel a deployment does not name", () => {
    expect(alertRecipients({ kind: "new_strategy" }, [chat(42, { newStrategies: true })], null)).toEqual([42]);
  });

  it("sends a chat nothing while its alerts are as a new chat's, off, with every filter off", () => {
    expect(NEW_CHAT_ALERTS).toEqual({ newStrategies: false, newMarkets: false, filters: { minSolLiquidity: null, hideFlags: [] } });
    expect(alertRecipients({ kind: "new_market", market: solMarket("1") }, [chat(42)], CHANNEL)).toEqual([CHANNEL]);
    expect(alertRecipients({ kind: "new_strategy" }, [chat(42)], CHANNEL)).toEqual([CHANNEL]);
  });

  it("sends a chat the kind it turned on, and only that kind", () => {
    const chats = [chat(42, { newStrategies: true })];
    expect(alertRecipients({ kind: "new_strategy" }, chats, CHANNEL)).toEqual([CHANNEL, 42]);
    expect(alertRecipients({ kind: "new_market", market: solMarket("1") }, chats, CHANNEL)).toEqual([CHANNEL]);
  });

  it("sends a new market only to the chats whose filters it passes", () => {
    const chats = [
      chat(1, { newMarkets: true }),
      chat(2, { newMarkets: true, filters: { minSolLiquidity: "2000000000", hideFlags: [] } }),
      chat(3, { newMarkets: true, filters: { minSolLiquidity: null, hideFlags: ["mint-authority"] } }),
      chat(4, { newMarkets: false, filters: NO_FILTERS }),
    ];
    expect(alertRecipients({ kind: "new_market", market: solMarket("3000000000") }, chats, CHANNEL)).toEqual([CHANNEL, 1, 2, 3]);
    expect(alertRecipients({ kind: "new_market", market: solMarket("1000000000") }, chats, CHANNEL)).toEqual([CHANNEL, 1, 3]);
    expect(alertRecipients({ kind: "new_market", market: solMarket("3000000000", ["token-2022", "mint-authority"]) }, chats, CHANNEL)).toEqual([CHANNEL, 1, 2]);
  });
});

describe("a chat's new-market filters, as the feed's", () => {
  it("reads SOL liquidity from the market's SOL side, the most any SOL vault holds", () => {
    expect(solLiquidity(solMarket("7"))).toBe(7n);
    expect(solLiquidity({ flags: [], mints: [{ mint: WSOL, liquidity: "3" }, { mint: WSOL, liquidity: "9" }] })).toBe(9n);
    // A SOL side not read yet counts as nothing in it, as the feed's coalesce does; a market with no SOL side has none.
    expect(solLiquidity(solMarket(null))).toBe(0n);
    expect(solLiquidity({ flags: [], mints: [{ mint: TOKEN, liquidity: "5" }, { mint: USDC, liquidity: "5" }] })).toBeNull();
  });

  it("passes every market with every filter off", () => {
    expect(passesFilters(NO_FILTERS, { flags: ["mint-authority"], mints: [{ mint: TOKEN, liquidity: null }] })).toBe(true);
  });

  it("leaves out a market under the minimum, and one with no SOL side, as the feed's min_sol_liquidity does", () => {
    const f = { minSolLiquidity: "1000000000", hideFlags: [] };
    expect(passesFilters(f, solMarket("1000000000"))).toBe(true);
    expect(passesFilters(f, solMarket("999999999"))).toBe(false);
    expect(passesFilters(f, solMarket(null))).toBe(false);
    expect(passesFilters(f, { flags: [], mints: [{ mint: TOKEN, liquidity: "5" }, { mint: USDC, liquidity: "999999999999" }] })).toBe(false);
  });

  it("leaves out a market that has any hidden flag, as the feed's hide does", () => {
    const f = { minSolLiquidity: null, hideFlags: ["freeze-authority", "mint-authority"] };
    expect(passesFilters(f, solMarket("1", ["token-2022"]))).toBe(true);
    expect(passesFilters(f, solMarket("1", ["token-2022", "freeze-authority"]))).toBe(false);
  });

  it("reads a chat's stored settings, taking a filter it cannot read as off", () => {
    expect(chatAlertsOf({ newStrategyAlerts: true, newMarketAlerts: false, marketFilters: {} })).toEqual({ ...NEW_CHAT_ALERTS, newStrategies: true });
    expect(chatAlertsOf({ newStrategyAlerts: false, newMarketAlerts: true, marketFilters: { minSolLiquidity: "5", hideFlags: ["paused"] } })).toEqual({
      newStrategies: false,
      newMarkets: true,
      filters: { minSolLiquidity: "5", hideFlags: ["paused"] },
    });
    expect(chatAlertsOf({ newStrategyAlerts: false, newMarketAlerts: true, marketFilters: { minSolLiquidity: "-5", hideFlags: "paused" } }).filters).toEqual(NO_FILTERS);
    // Each filter is read on its own: one it cannot read leaves the other as set, so a hidden flag stays hidden.
    expect(chatAlertsOf({ newStrategyAlerts: false, newMarketAlerts: true, marketFilters: { minSolLiquidity: 5000000000, hideFlags: ["mint-authority"] } }).filters).toEqual({ minSolLiquidity: null, hideFlags: ["mint-authority"] });
    expect(chatAlertsOf({ newStrategyAlerts: false, newMarketAlerts: true, marketFilters: { minSolLiquidity: "7", hideFlags: ["BAD FLAG"] } }).filters).toEqual({ minSolLiquidity: "7", hideFlags: [] });
    expect(chatAlertsOf({ newStrategyAlerts: false, newMarketAlerts: true, marketFilters: null }).filters).toEqual(NO_FILTERS);
  });
});
