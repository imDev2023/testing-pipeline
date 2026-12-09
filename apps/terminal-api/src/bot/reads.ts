// The bot's reads (docs/spec/pipescope-telegram.md, "Where it runs": commands read through the same query
// functions as the public API's endpoints, so a card and a page cannot disagree; #132). Each is a request
// to the API's own route, answered in this Worker with no network between, and checked against the same
// contract schema terminal-web checks it with. A read counts against the API's own read limits under the
// chat's own key, as a page's reads count under its reader's address.
import type { z } from "zod";
import { CanaryResults, CanaryRollup, Fees, MarketFacts, MarketsPage, SearchResults, StrategiesList, StrategyDetail, StrategyExplanation, TradesPage, Market } from "../contract";

/** A request to the API's own routes: what `app.request` answers in this Worker. */
export type ApiRead = (path: string) => Promise<Response>;

/** The API refused a read for too many from this chat (its 429): the chat is told to wait, and Telegram is not asked to deliver the update again. */
export class ReadsLimited extends Error {
  override name = "ReadsLimited";
}

/** The API refused a read for what was asked (a 4xx other than 404 and 429): asking again gets the same, so the chat is answered once. */
export class ReadRefused extends Error {
  override name = "ReadRefused";
}

/** A read the API could not answer: thrown, so Telegram delivers the update again later. Its message names the route, never what a chat typed. */
export class ReadFailed extends Error {
  override name = "ReadFailed";
}

export function apiReads(read: ApiRead) {
  /** The answer at `path` (named as `route` in an error), or null when the API knows nothing there (404). */
  async function get<T>(path: string, route: string, schema: z.ZodType<T>): Promise<T | null> {
    const res = await read(path);
    if (res.status === 404) return null;
    if (res.status === 429) throw new ReadsLimited(`Aviary's API refused ${route} for too many reads.`);
    if (res.status >= 400 && res.status < 500) throw new ReadRefused(`Aviary's API refused ${route} with ${res.status}.`);
    if (!res.ok) throw new ReadFailed(`Aviary's API answered ${res.status} for ${route}.`);
    return schema.parse(await res.json());
  }
  const must = <T>(answer: T | null, route: string): T => {
    if (answer === null) throw new ReadFailed(`Aviary's API knew nothing at ${route}.`);
    return answer;
  };
  return {
    market: (address: string) => get(`/v1/markets/${address}`, "/v1/markets/:market", Market),
    facts: (address: string) => get(`/v1/markets/${address}/facts`, "/v1/markets/:market/facts", MarketFacts),
    canary: async (address: string) => must(await get(`/v1/markets/${address}/canary`, "/v1/markets/:market/canary", CanaryResults), "/v1/markets/:market/canary"),
    latestTrade: async (address: string) => (await get(`/v1/markets/${address}/trades?limit=1`, "/v1/markets/:market/trades", TradesPage))?.trades[0] ?? null,
    fees: async () => must(await get("/v1/fees", "/v1/fees", Fees), "/v1/fees"),
    strategy: (program: string) => get(`/v1/strategies/${program}`, "/v1/strategies/:program", StrategyDetail),
    rollup: (program: string, slot: number) => get(`/v1/strategies/${program}/versions/${slot}/canary`, "/v1/strategies/:program/versions/:slot/canary", CanaryRollup),
    explanation: async (program: string) => must(await get(`/v1/strategies/${program}/explanation`, "/v1/strategies/:program/explanation", StrategyExplanation), "/v1/strategies/:program/explanation"),
    search: async (q: string, limit: number) => must(await get(`/v1/search?${new URLSearchParams({ q, limit: String(limit) })}`, "/v1/search", SearchResults), "/v1/search"),
    /** The feed's newest markets, every filter off, or one strategy's. */
    markets: async (limit: number, strategy?: string) =>
      must(await get(`/v1/markets?${new URLSearchParams({ limit: String(limit), ...(strategy ? { strategy } : {}) })}`, "/v1/markets", MarketsPage), "/v1/markets"),
    strategies: async () => must(await get("/v1/strategies", "/v1/strategies", StrategiesList), "/v1/strategies"),
  };
}

export type ApiReads = ReturnType<typeof apiReads>;
