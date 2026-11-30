// The feed's filters (docs/spec/pipescope-screens.md, Feed, "Filters"; PIPESCOPE-05,
// PIPESCOPE-72): liquidity and volume in the last 24 hours, each at least one of the screens' config
// steps in SOL, the time since creation, the trust flags to hide, and a launch's stage (#274). They live in the page's
// address, so a filtered feed can be linked and reopens as it was; a value that is not one of the
// steps, or a flag Pipeline does not name, is ignored without a word. The sort (#262) lives there
// too, beside them, though it is no filter: the API sorts, so every page of the feed agrees.
import { FLAGS } from "@pipeline-sol/sdk";
import { DEFAULT_MARKET_SORT, LAUNCH_FILTERS, MARKET_SORTS, type LaunchFilter, type MarketSort } from "terminal-api/config";
import { FEED_FILTERS } from "./config";
import { formatInteger } from "./format";
import { ROUTES } from "./routes";

/** A sort order of the feed's markets: the API's sort and its order. */
export type FeedSort = { by: MarketSort; order: "asc" | "desc" };

/** The filters, the launch stage kept (#274), and the sort order, null for the default (newest first), which is no filter. */
export type FeedFilters = { liquidity: number | null; volume: number | null; created: number | null; hide: string[]; launch: LaunchFilter | null; sort: FeedSort | null };

export const NO_FILTERS: FeedFilters = { liquidity: null, volume: null, created: null, hide: [], launch: null, sort: null };

const isDefaultSort = (s: FeedSort) => s.by === DEFAULT_MARKET_SORT.sort && s.order === DEFAULT_MARKET_SORT.order;

/** The sort the feed is in: the one named, or newest first. */
export const sortedBy = (f: FeedFilters): FeedSort => f.sort ?? { by: DEFAULT_MARKET_SORT.sort, order: DEFAULT_MARKET_SORT.order };

const LAMPORTS_PER_SOL = 1_000_000_000;

/** A creation step in hours as the address writes it: "1h", "24h", or "7d" for a whole number of days past a day. */
export const createdLabel = (hours: number) => (hours > 24 && hours % 24 === 0 ? `${hours / 24}d` : `${hours}h`);

function step(raw: string | undefined, steps: number[], label: (n: number) => string = String): number | null {
  return steps.find((s) => label(s) === raw) ?? null;
}

/** The filters a page's address names. */
export function filtersFrom(params: Record<string, string | string[] | undefined>): FeedFilters {
  const one = (key: string) => {
    const value = params[key];
    return Array.isArray(value) ? value[0] : value;
  };
  const named = new Set((one("hide") ?? "").split(","));
  const by = MARKET_SORTS.find((s) => s === one("sort"));
  const sort: FeedSort | null = by ? { by, order: one("order") === "asc" ? "asc" : "desc" } : null;
  return {
    liquidity: step(one("liquidity"), FEED_FILTERS.liquiditySol),
    volume: step(one("volume"), FEED_FILTERS.volume24hSol),
    created: step(one("created"), FEED_FILTERS.createdWithinHours, createdLabel),
    hide: [...named].filter((flag) => (FLAGS as string[]).includes(flag)),
    launch: LAUNCH_FILTERS.find((l) => l === one("launch")) ?? null,
    sort: sort && !isDefaultSort(sort) ? sort : null,
  };
}

export const filtersOn = (f: FeedFilters) => f.liquidity !== null || f.volume !== null || f.created !== null || f.hide.length > 0 || f.launch !== null;

/** The feed's address with these filters, on the tab named. */
export function pageHref(f: FeedFilters, tab: "markets" | "strategies" = "markets"): string {
  const params = new URLSearchParams();
  if (tab === "strategies") params.set("tab", "strategies");
  if (f.liquidity !== null) params.set("liquidity", String(f.liquidity));
  if (f.volume !== null) params.set("volume", String(f.volume));
  if (f.created !== null) params.set("created", createdLabel(f.created));
  if (f.hide.length) params.set("hide", f.hide.join(","));
  if (f.launch) params.set("launch", f.launch);
  if (f.sort && !isDefaultSort(f.sort)) {
    params.set("sort", f.sort.by);
    if (f.sort.order === "asc") params.set("order", "asc");
  }
  const query = params.toString();
  return query ? `${ROUTES.feed}?${query}` : ROUTES.feed;
}

/** A column's link: the feed sorted by it largest or newest first, or, already so, in the other order; the filters kept. */
export function sortHref(f: FeedFilters, by: MarketSort): string {
  const now = sortedBy(f);
  const order = now.by === by && now.order === "desc" ? "asc" : "desc";
  return pageHref({ ...f, sort: { by, order } });
}

/** The feed with its filters cleared and its sort kept, since a sort is no filter. */
export const clearHref = (f: FeedFilters): string => pageHref({ ...NO_FILTERS, sort: f.sort });

/** The order the feed's head says it lists in: "newest first", or the sort and its direction (#262). */
export function sortWords(f: FeedFilters): string {
  const { by, order } = sortedBy(f);
  const first = order === "desc";
  switch (by) {
    case "created":
      return first ? "newest first" : "oldest first";
    case "liquidity":
      return `by liquidity on the SOL side, ${first ? "largest" : "smallest"} first`;
    case "volume":
      return `by volume in 24 hours on the SOL side, ${first ? "largest" : "smallest"} first`;
    case "canary":
      return `by Canary's return, ${first ? "highest" : "lowest"} first`;
  }
}

/** SOL as whole lamports, exactly, for a step such as 0.1. */
const lamports = (sol: number) => String(Math.round(sol * LAMPORTS_PER_SOL));

/** The filters as `GET /v1/markets` takes them: lamports and seconds. */
export function apiQuery(f: FeedFilters): string {
  const params = new URLSearchParams();
  if (f.liquidity !== null) params.set("min_sol_liquidity", lamports(f.liquidity));
  if (f.volume !== null) params.set("min_sol_volume_24h", lamports(f.volume));
  if (f.created !== null) params.set("created_within", String(f.created * 3600));
  if (f.hide.length) params.set("hide", f.hide.join(","));
  if (f.launch) params.set("launch", f.launch);
  if (f.sort) {
    params.set("sort", f.sort.by);
    params.set("order", f.sort.order);
  }
  return params.toString();
}

const markets = (n: number) => `${formatInteger(n)} ${n === 1 ? "market" : "markets"}`;

/** The line under the filters: what is listed, whether to offer to clear them, and the note on markets with no SOL side. */
export function describeFilters(f: FeedFilters, counts: { total: number; matching: number; noSolSide: number }): { text: string; clear: boolean; solNote: string | null } {
  const onSol = f.liquidity !== null || f.volume !== null;
  const one = counts.noSolSide === 1;
  // Sorting by a SOL-side figure puts the markets with no SOL side last, unless a filter has left them out.
  const sortedOnSol = f.sort !== null && (f.sort.by === "liquidity" || f.sort.by === "volume");
  const sortNote = !onSol && sortedOnSol && counts.noSolSide > 0 ? `The ${markets(counts.noSolSide)} with no SOL side ${one ? "comes" : "come"} last in this order.` : null;
  if (!filtersOn(f)) return { text: `All ${markets(counts.total)} are listed. Nothing is curated or hidden.`, clear: false, solNote: sortNote };
  return {
    text: `Showing ${formatInteger(counts.matching)} of ${markets(counts.total)}.`,
    clear: true,
    solNote: onSol && counts.noSolSide > 0 ? `The ${markets(counts.noSolSide)} with no SOL side ${one ? "is" : "are"} left out while a liquidity or volume filter is on.` : sortNote,
  };
}
