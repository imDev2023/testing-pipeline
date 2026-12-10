// The alert-routing rule (docs/spec/pipescope-telegram.md, Alerts, "A chat's own alerts", "Where it
// runs"; PIPESCOPE-44, PIPESCOPE-51, PIPESCOPE-57; #133): which chats an alert goes to, decided here,
// with no network, so all of it is tested without Telegram. The channel carries every new strategy, new
// market and upgrade with its results, unfiltered; a chat gets a new strategy or a new market only once
// it turned that kind on, and a new market only when it passes the chat's filters, which read a market
// as the feed's own filters do (terminal-api's src/feed.ts). A chat's watch list (#134) adds what it
// watches: a strategy's upgrades with their results and its new markets, whatever the chat's switches
// and filters, and a market's strategy's upgrades with their results and the market's changed Canary
// outcomes, which go to its watchers alone.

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

/** What a routing rule reads of an alert: its kind, and the strategy and markets it is about. */
export type AlertEvent =
  | { kind: "new_strategy" }
  | { kind: "new_market"; strategy: string; market: AlertMarket }
  /** A strategy upgraded, or Canary's results on its new version, with the strategy's markets a watch may name (those watched, oldest first). */
  | { kind: "upgrade" | "upgrade_results"; strategy: string; markets: readonly string[] }
  /** A Canary outcome that changed on a market. */
  | { kind: "outcome_change"; market: string };
export type AlertChat = { chatId: number; alerts: ChatAlerts };

/** One entry of a chat's watch list: a strategy, by its program, or a market, by its address. */
export type Watch = { chatId: number; address: string; kind: "strategy" | "market" };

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

/** Whether a watch-list entry asks for `event`. */
function watchWants(event: AlertEvent, w: Watch): boolean {
  switch (event.kind) {
    case "new_strategy":
      return false;
    case "new_market":
      return w.kind === "strategy" && w.address === event.strategy;
    case "upgrade":
    case "upgrade_results":
      return w.kind === "strategy" ? w.address === event.strategy : event.markets.includes(w.address);
    case "outcome_change":
      return w.kind === "market" && w.address === event.market;
  }
}

/**
 * The chats `event` goes to, each once: the channel first, when the deployment names one and the alert is
 * one it carries (every alert but a watched market's changed outcome), then each chat whose switches and
 * filters ask for it, then each chat whose watch list does (#134).
 */
export function alertRecipients(event: AlertEvent, chats: readonly AlertChat[], watches: readonly Watch[], channelId: number | null): number[] {
  const wants = (a: ChatAlerts): boolean => {
    switch (event.kind) {
      case "new_strategy":
        return a.newStrategies;
      case "new_market":
        return a.newMarkets && passesFilters(a.filters, event.market);
      // An upgrade, its results and a changed outcome reach chats only through their watch lists.
      case "upgrade":
      case "upgrade_results":
      case "outcome_change":
        return false;
    }
  };
  const channel = channelId !== null && event.kind !== "outcome_change" ? [channelId] : [];
  const chosen = [...channel, ...chats.filter((c) => wants(c.alerts)).map((c) => c.chatId), ...watches.filter((w) => watchWants(event, w)).map((w) => w.chatId)];
  return [...new Set(chosen)];
}

/**
 * What of an upgrade's results each watching chat gets: all of them for a chat that watches the strategy,
 * as the channel gets them, and otherwise only the markets of the strategy the chat watches, in the
 * order of `markets` (#134).
 */
export function upgradeResultsScope(upgrade: { strategy: string; markets: readonly string[] }, watches: readonly Watch[]): Map<number, "all" | string[]> {
  const scope = new Map<number, "all" | string[]>();
  for (const w of watches) if (w.kind === "strategy" && w.address === upgrade.strategy) scope.set(w.chatId, "all");
  for (const market of upgrade.markets)
    for (const w of watches) {
      if (w.kind !== "market" || w.address !== market) continue;
      const now = scope.get(w.chatId);
      if (now === "all") continue;
      scope.set(w.chatId, [...(now ?? []), market]);
    }
  return scope;
}

const LAMPORTS = /^(0|[1-9]\d{0,19})$/;
const FLAG = /^[a-z0-9-]{1,40}$/;

/**
 * A chat's settings as `telegram_chats` stores them. The filters are JSON the bot wrote itself; each is
 * read on its own, and one it cannot read as its own is taken as off, leaving the other as set.
 */
export function chatAlertsOf(row: { newStrategyAlerts: boolean; newMarketAlerts: boolean; marketFilters: unknown }): ChatAlerts {
  const f = (row.marketFilters ?? {}) as Partial<Record<keyof MarketFilters, unknown>>;
  const min = f.minSolLiquidity;
  const hide = f.hideFlags;
  const filters: MarketFilters = {
    minSolLiquidity: typeof min === "string" && LAMPORTS.test(min) ? min : null,
    hideFlags: Array.isArray(hide) && hide.every((x) => typeof x === "string" && FLAG.test(x)) ? [...(hide as string[])] : [],
  };
  return { newStrategies: row.newStrategyAlerts, newMarkets: row.newMarketAlerts, filters };
}
