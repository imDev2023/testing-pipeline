// The alert-routing rule (docs/spec/pipescope-telegram.md, Alerts, "A chat's own alerts", "Where it
// runs"; PIPESCOPE-44, PIPESCOPE-51, PIPESCOPE-57; #133): which chats an alert goes to, decided here,
// with no network, so all of it is tested without Telegram. The channel carries every new strategy, new
// market and upgrade with its results, unfiltered; a chat gets a new strategy or a new market only once
// it turned that kind on, and a new market only when it passes the chat's filters, which read a market
// as the feed's own filters do (terminal-api's src/feed.ts). Watch lists join this rule with #134.

/** Wrapped SOL's mint: a market's SOL side, which the liquidity filter reads, as the feed's does. */
export const WRAPPED_SOL = "So11111111111111111111111111111111111111112";

/**
 * A chat's filters for its new-market alerts, the feed's filters that fit a market minutes old: a minimum
 * of SOL on the market's SOL side, in lamports as a decimal string (null for none), and Pipeline's trust
 * flags that hide a market, in Pipeline's own order.
 */
export type MarketFilters = { minSolLiquidity: string | null; hideFlags: string[] };

/** Every filter off: what a chat starts with. */
export const NO_FILTERS: MarketFilters = { minSolLiquidity: null, hideFlags: [] };

/** A chat's alert settings: new-strategy and new-market alerts, and its new-market filters. */
export type ChatAlerts = { newStrategies: boolean; newMarkets: boolean; filters: MarketFilters };

/** What the filters read of a new market: Pipeline's flags for it, and its mints with what each vault holds (`Market` in terminal-api's contract). */
export type AlertMarket = { flags: readonly string[]; mints: readonly { mint: string; liquidity: string | null }[] };

export type AlertEvent = { kind: "new_strategy" } | { kind: "new_market"; market: AlertMarket } | { kind: "upgrade" } | { kind: "upgrade_results" };
export type AlertChat = { chatId: number; alerts: ChatAlerts };

/**
 * A market's SOL liquidity, as the feed's filter reads it: the most any of its SOL vaults holds, a vault
 * not read yet counting as empty; null for a market with no SOL side.
 */
export function solLiquidity(market: AlertMarket): bigint | null {
  const sol = market.mints.filter((m) => m.mint === WRAPPED_SOL);
  if (!sol.length) return null;
  return sol.reduce((most, m) => {
    const held = m.liquidity === null ? 0n : BigInt(m.liquidity);
    return held > most ? held : most;
  }, 0n);
}

/** Whether `market` passes `filters`: at least the minimum on its SOL side (so a market with none is left out), and none of the hidden flags. */
export function passesFilters(filters: MarketFilters, market: AlertMarket): boolean {
  if (filters.minSolLiquidity !== null) {
    const held = solLiquidity(market);
    if (held === null || held < BigInt(filters.minSolLiquidity)) return false;
  }
  return !filters.hideFlags.some((f) => market.flags.includes(f));
}

/** The chats `event` goes to: the channel first, when the deployment names one, then each chat that should get it. */
export function alertRecipients(event: AlertEvent, chats: readonly AlertChat[], channelId: number | null): number[] {
  const wants = (a: ChatAlerts): boolean => {
    switch (event.kind) {
      case "new_strategy":
        return a.newStrategies;
      case "new_market":
        return a.newMarkets && passesFilters(a.filters, event.market);
      // An upgrade and its results reach chats only through their watch lists (#134).
      case "upgrade":
      case "upgrade_results":
        return false;
    }
  };
  return [...(channelId === null ? [] : [channelId]), ...chats.filter((c) => wants(c.alerts)).map((c) => c.chatId)];
}

const LAMPORTS = /^(0|[1-9]\d{0,19})$/;
const FLAG = /^[a-z0-9-]{1,40}$/;

/**
 * A chat's settings as `telegram_chats` stores them. The filters are JSON the bot wrote itself; anything
 * in them it cannot read as its own is taken as every filter off, rather than as a filter nobody set.
 */
export function chatAlertsOf(row: { newStrategyAlerts: boolean; newMarketAlerts: boolean; marketFilters: unknown }): ChatAlerts {
  const f = (row.marketFilters ?? {}) as Partial<Record<keyof MarketFilters, unknown>>;
  const min = f.minSolLiquidity;
  const hide = f.hideFlags;
  const minOk = min === undefined || min === null || (typeof min === "string" && LAMPORTS.test(min));
  const hideOk = hide === undefined || (Array.isArray(hide) && hide.every((x) => typeof x === "string" && FLAG.test(x)));
  const filters: MarketFilters = minOk && hideOk ? { minSolLiquidity: (min as string | null | undefined) ?? null, hideFlags: [...((hide as string[] | undefined) ?? [])] } : { ...NO_FILTERS, hideFlags: [] };
  return { newStrategies: row.newStrategyAlerts, newMarkets: row.newMarketAlerts, filters };
}
