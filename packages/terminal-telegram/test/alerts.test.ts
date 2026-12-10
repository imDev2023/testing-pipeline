import { describe, expect, it } from "vitest";
import { alertRecipients, chatAlertsOf, NEW_CHAT_ALERTS, NO_FILTERS, passesFilters, solLiquidity, upgradeResultsScope, type AlertChat, type AlertMarket, type Watch } from "../src/index";

// The alert-routing rule (docs/spec/pipescope-telegram.md, Alerts, "A chat's own alerts"; PIPESCOPE-44,
// PIPESCOPE-51, PIPESCOPE-57; #133): the channel gets every alert unfiltered, a chat a kind only once it
// turned that kind on, and a new market only when it passes the chat's filters, read as the feed's own
// filters read a market (terminal-api's src/feed.ts: SOL liquidity, hidden trust flags).
const CHANNEL = -1001234567890;
const WSOL = "So11111111111111111111111111111111111111112";
const TOKEN = "9cHCWqcMhg8sZetwAF4MJJPQqVjqR72U7EhEQTa6H3VK";
const USDC = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const STRATEGY = "J4sA9oSJKgJukRid3ZzuYppHtUT8gu1psW57J9xonW9t";
const MARKET = "2u5ep2aLFzp2SACkG5ZLUrAkEY7vCzm2vL56Q6YiQxb9";
const MARKET_2 = "FPEhxW7cDfXjmFqFQxuRWSUamGMe7VabgdWCr3vZhh4n";
const OTHER_STRATEGY = "9mAV3pMKXx67poy98jHizWM6TEeKJ5g48ZeD83xFa1UF";

const solMarket = (lamports: string | null, flags: string[] = []): AlertMarket => ({ flags, mints: [{ mint: TOKEN, liquidity: "5" }, { mint: WSOL, liquidity: lamports }] });
const chat = (chatId: number, alerts: Partial<AlertChat["alerts"]> = {}): AlertChat => ({ chatId, alerts: { ...NEW_CHAT_ALERTS, ...alerts } });

describe("alert routing", () => {
  it("sends every new strategy, new market and upgrade to the channel, unfiltered", () => {
    expect(alertRecipients({ kind: "new_strategy" }, [], [], CHANNEL)).toEqual([CHANNEL]);
    expect(alertRecipients({ kind: "new_market", strategy: STRATEGY, market: solMarket(null, ["mint-authority"]) }, [], [], CHANNEL)).toEqual([CHANNEL]);
    expect(alertRecipients({ kind: "upgrade", strategy: STRATEGY, markets: [MARKET] }, [chat(42, { newStrategies: true, newMarkets: true })], [], CHANNEL)).toEqual([CHANNEL]);
    expect(alertRecipients({ kind: "upgrade_results", strategy: STRATEGY, markets: [MARKET] }, [chat(42, { newStrategies: true, newMarkets: true })], [], CHANNEL)).toEqual([CHANNEL]);
  });

  it("sends nothing to a channel a deployment does not name", () => {
    expect(alertRecipients({ kind: "new_strategy" }, [chat(42, { newStrategies: true })], [], null)).toEqual([42]);
  });

  it("sends a chat nothing while its alerts are as a new chat's, off, with every filter off", () => {
    expect(NEW_CHAT_ALERTS).toEqual({ newStrategies: false, newMarkets: false, filters: { minSolLiquidity: null, hideFlags: [] } });
    expect(alertRecipients({ kind: "new_market", strategy: STRATEGY, market: solMarket("1") }, [chat(42)], [], CHANNEL)).toEqual([CHANNEL]);
    expect(alertRecipients({ kind: "new_strategy" }, [chat(42)], [], CHANNEL)).toEqual([CHANNEL]);
  });

  it("sends a chat the kind it turned on, and only that kind", () => {
    const chats = [chat(42, { newStrategies: true })];
    expect(alertRecipients({ kind: "new_strategy" }, chats, [], CHANNEL)).toEqual([CHANNEL, 42]);
    expect(alertRecipients({ kind: "new_market", strategy: STRATEGY, market: solMarket("1") }, chats, [], CHANNEL)).toEqual([CHANNEL]);
  });

  it("sends a new market only to the chats whose filters it passes", () => {
    const chats = [
      chat(1, { newMarkets: true }),
      chat(2, { newMarkets: true, filters: { minSolLiquidity: "2000000000", hideFlags: [] } }),
      chat(3, { newMarkets: true, filters: { minSolLiquidity: null, hideFlags: ["mint-authority"] } }),
      chat(4, { newMarkets: false, filters: NO_FILTERS }),
    ];
    expect(alertRecipients({ kind: "new_market", strategy: STRATEGY, market: solMarket("3000000000") }, chats, [], CHANNEL)).toEqual([CHANNEL, 1, 2, 3]);
    expect(alertRecipients({ kind: "new_market", strategy: STRATEGY, market: solMarket("1000000000") }, chats, [], CHANNEL)).toEqual([CHANNEL, 1, 3]);
    expect(alertRecipients({ kind: "new_market", strategy: STRATEGY, market: solMarket("3000000000", ["token-2022", "mint-authority"]) }, chats, [], CHANNEL)).toEqual([CHANNEL, 1, 2]);
  });
});

describe("alert routing, by a chat's watch list (#134)", () => {
  const watch = (chatId: number, address: string, kind: Watch["kind"]): Watch => ({ chatId, address, kind });
  const watches = [watch(1, STRATEGY, "strategy"), watch(2, MARKET, "market"), watch(3, MARKET_2, "market"), watch(3, MARKET, "market"), watch(4, OTHER_STRATEGY, "strategy"), watch(5, "7Vh9qtYfzaiu4nYwQGaBBZ4JpB1cXM4MoJakjXcpVLcz", "market")];

  it("sends an upgrade and its results to the chats watching the strategy or one of its markets, once each, after the channel", () => {
    for (const kind of ["upgrade", "upgrade_results"] as const) expect(alertRecipients({ kind, strategy: STRATEGY, markets: [MARKET, MARKET_2] }, [], watches, CHANNEL)).toEqual([CHANNEL, 1, 2, 3]);
    // A market of the strategy that nobody watches, and a strategy nobody watches, reach only the channel.
    expect(alertRecipients({ kind: "upgrade", strategy: "8nYk3Wf3Ekf2s5u1nB9ypuS3wTo7hdyJW8vLbQNgT5bA", markets: [] }, [], watches, CHANNEL)).toEqual([CHANNEL]);
  });

  it("sends a new market to the chats watching its strategy, whatever their new-market switch and filters", () => {
    const chats = [chat(1, { newMarkets: false }), chat(6, { newMarkets: true, filters: { minSolLiquidity: "9000000000", hideFlags: [] } })];
    expect(alertRecipients({ kind: "new_market", strategy: STRATEGY, market: solMarket("1") }, chats, watches, CHANNEL)).toEqual([CHANNEL, 1]);
    expect(alertRecipients({ kind: "new_market", strategy: OTHER_STRATEGY, market: solMarket("9000000000") }, chats, watches, CHANNEL)).toEqual([CHANNEL, 6, 4]);
  });

  it("sends a watched market's changed outcome only to the chats watching that market, never the channel", () => {
    expect(alertRecipients({ kind: "outcome_change", market: MARKET }, [chat(7, { newStrategies: true, newMarkets: true })], watches, CHANNEL)).toEqual([2, 3]);
    expect(alertRecipients({ kind: "outcome_change", market: MARKET_2 }, [], watches, CHANNEL)).toEqual([3]);
  });

  it("sends a new strategy only by the chats' switches: a watch list holds strategies that exist", () => {
    expect(alertRecipients({ kind: "new_strategy" }, [], watches, CHANNEL)).toEqual([CHANNEL]);
  });

  it("gives an upgrade's results whole to a chat watching the strategy, and only its watched markets, in the strategy's order, to one watching markets alone", () => {
    const scope = upgradeResultsScope({ strategy: STRATEGY, markets: [MARKET_2, MARKET] }, watches);
    expect(scope).toEqual(
      new Map<number, "all" | string[]>([
        [1, "all"],
        [2, [MARKET]],
        [3, [MARKET_2, MARKET]],
      ]),
    );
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
