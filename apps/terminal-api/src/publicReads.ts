// The public API page's catalog (#276; docs/spec/pipescope-screens.md, "Public API page"): every
// read another terminal may build on, kept beside the routes it describes, with the zod schema its
// answer is checked against, the query parameters it takes and an example request on devnet; and
// every other GET route with the reason it is left off the page. `test/public-reads.test.ts` fails
// when a route the app serves is in neither list or an entry names a route it no longer serves, so
// the page, built from this list in terminal-web, cannot drift from the code.
//
// The page documents Aviary's own index of Pipeline (PIPESCOPE-253): what the indexer read from
// devnet and keeps in Postgres, the answers Canary recorded, and the token images Aviary keeps. Its
// words are terminal-web's (src/content/api.ts); nothing here is shown as written.
import type { z } from "zod";
import devnet from "../../../deployments/devnet.json" with { type: "json" };
import { SHARED_ANSWERS } from "./config";
import {
  CanaryResults,
  CanaryRollup,
  Candles,
  Market,
  MarketFacts,
  MarketLaunch,
  MarketsPage,
  Overview,
  RouterVersions,
  SearchResults,
  StrategiesList,
  StrategyDetail,
  StrategyExplanation,
  StrategyVolume,
  StrategyForms,
  StrategyInstructions,
  StrategyVersions,
  TradesPage,
  TraderTradesPage,
} from "./contract";

/** The page's groups of reads, in the order it lists them. */
export const READ_GROUPS = ["pipeline", "strategies", "markets", "canary", "traders", "images"] as const;
export type ReadGroup = (typeof READ_GROUPS)[number];

/**
 * One public read: its route as the app declares it (`:name` for each part of the path that is a
 * value), its group on the page, the query parameters it takes and those of them it refuses a request
 * without, an example request on devnet that the hosted deployment answers, and what the answer is:
 * JSON its schema accepts, or an image.
 */
export type PublicRead = {
  path: string;
  group: ReadGroup;
  query: readonly string[];
  required?: readonly string[];
  example: string;
  answer: { json: z.ZodType } | { image: true };
};

// The examples' devnet addresses: the tax AMM and its demo market (deployments/devnet-demo-tax-amm.json),
// the test trader that trades it, Aviary's image-check token's image (deployments/devnet-demo-token-image.json)
// and the UBC launch left on its curve (deployments/devnet-demo-ubc-launch.json). The tax AMM's version is
// the one deployments/devnet.json records as deployed last (#440), so the upgrade that records a new one
// moves the example too, and the web app's tests ask for its answer to be recorded again.
const TAX_AMM = devnet.programs["tax-amm"].programId;
const TAX_AMM_VERSION = devnet.programs["tax-amm"].slot;
const TAX_MARKET = "4oPAw2WtnusKZxW8aprTc1Ldk3MyhiQdBeRFmfGhFJ9c";
const TRADER = "9rYtQM57An5FRiVMkE5aZVRMtq5i1uwN3iiAEjRoywCt";
const ON_CURVE_MARKET = "6PXEuK7hL2FcvAvqsEH9oWRwxomSQwNZCsVFL8hpCPy2";
const TOKEN_IMAGE = "9d7d5a80ec0e05bdbc55aa6f75a3e01208bc8f976d6810d63b85942d91cc2b5d";

const MARKET_QUERY = ["limit", "before", "strategy", "sort", "order", "min_sol_liquidity", "min_sol_volume_24h", "created_within", "hide", "launch"] as const;
const TRADE_QUERY = ["limit", "before", "after"] as const;

export const PUBLIC_READS = [
  { path: "/v1/overview", group: "pipeline", query: [], example: "/v1/overview", answer: { json: Overview } },
  { path: "/v1/router", group: "pipeline", query: [], example: "/v1/router", answer: { json: RouterVersions } },
  { path: "/v1/search", group: "pipeline", query: ["q", "limit"], required: ["q"], example: "/v1/search?q=Aviary&limit=2", answer: { json: SearchResults } },

  { path: "/v1/strategies", group: "strategies", query: [], example: "/v1/strategies", answer: { json: StrategiesList } },
  { path: "/v1/strategies/:program", group: "strategies", query: [], example: `/v1/strategies/${TAX_AMM}`, answer: { json: StrategyDetail } },
  { path: "/v1/strategies/:program/versions", group: "strategies", query: [], example: `/v1/strategies/${TAX_AMM}/versions`, answer: { json: StrategyVersions } },
  { path: "/v1/strategies/:program/instructions", group: "strategies", query: [], example: `/v1/strategies/${TAX_AMM}/instructions`, answer: { json: StrategyInstructions } },
  { path: "/v1/strategies/:program/forms", group: "strategies", query: [], example: `/v1/strategies/${TAX_AMM}/forms`, answer: { json: StrategyForms } },
  { path: "/v1/strategies/:program/explanation", group: "strategies", query: [], example: `/v1/strategies/${TAX_AMM}/explanation`, answer: { json: StrategyExplanation } },
  { path: "/v1/strategies/:program/volume", group: "strategies", query: ["quote"], example: `/v1/strategies/${TAX_AMM}/volume`, answer: { json: StrategyVolume } },

  // The feed's first page as the home page reads it, so the example is the shared answer (#283) every reader gets.
  { path: "/v1/markets", group: "markets", query: MARKET_QUERY, example: `/v1/markets?limit=${SHARED_ANSWERS.pageSizes.feed}`, answer: { json: MarketsPage } },
  { path: "/v1/markets/:market", group: "markets", query: [], example: `/v1/markets/${TAX_MARKET}`, answer: { json: Market } },
  { path: "/v1/markets/:market/facts", group: "markets", query: [], example: `/v1/markets/${TAX_MARKET}/facts`, answer: { json: MarketFacts } },
  { path: "/v1/markets/:market/trades", group: "markets", query: TRADE_QUERY, example: `/v1/markets/${TAX_MARKET}/trades?limit=2`, answer: { json: TradesPage } },
  { path: "/v1/markets/:market/candles", group: "markets", query: ["interval", "limit", "from", "base", "quote"], required: ["interval"], example: `/v1/markets/${TAX_MARKET}/candles?interval=1d&limit=2`, answer: { json: Candles } },
  { path: "/v1/markets/:market/launch", group: "markets", query: [], example: `/v1/markets/${ON_CURVE_MARKET}/launch`, answer: { json: MarketLaunch } },

  { path: "/v1/markets/:market/canary", group: "canary", query: ["version"], example: `/v1/markets/${TAX_MARKET}/canary`, answer: { json: CanaryResults } },
  { path: "/v1/strategies/:program/versions/:slot/canary", group: "canary", query: [], example: `/v1/strategies/${TAX_AMM}/versions/${TAX_AMM_VERSION}/canary`, answer: { json: CanaryRollup } },

  { path: "/v1/traders/:trader/trades", group: "traders", query: TRADE_QUERY, example: `/v1/traders/${TRADER}/trades?limit=2`, answer: { json: TraderTradesPage } },

  { path: "/images/:hash", group: "images", query: [], example: `/images/${TOKEN_IMAGE}`, answer: { image: true } },
] as const satisfies readonly PublicRead[];

/** A route the page documents, by its path as the app declares it. */
export type PublicReadPath = (typeof PUBLIC_READS)[number]["path"];

/**
 * Why a GET route is left off the page (PIPESCOPE-253): one product's panel on Aviary's market page,
 * shaped for that panel; a read of the chain at the moment, made through Aviary's own RPC for its own
 * trade box, wallet page and create form, which another terminal makes through its own; Aviary's own
 * running; or a live room, the WebSocket that pushes new trades to Aviary's open pages.
 */
export const OFF_PAGE_REASONS = ["panel", "chain", "running", "live"] as const;
export type OffPageReason = (typeof OFF_PAGE_REASONS)[number];

export const NOT_ON_THE_PAGE: Readonly<Record<string, OffPageReason>> = {
  "/v1/markets/:market/lending-amm": "panel",
  "/v1/markets/:market/lending-amm/history": "panel",
  "/v1/markets/:market/containment": "panel",
  "/v1/markets/:market/counterflow": "panel",
  "/v1/markets/:market/keeper": "panel",
  "/v1/traders/:trader/holdings": "chain",
  "/v1/traders/:trader/balances": "chain",
  "/v1/quote": "chain",
  "/v1/mints/:mint": "chain",
  "/v1/containment/mints/:mint": "chain",
  "/v1/markets/:market/state": "chain",
  "/v1/lending-amm/create": "chain",
  "/v1/sniper-tax/create": "chain",
  "/health": "running",
  "/v1/indexer": "running",
  "/keeper": "running",
  "/v1/fees": "running",
  "/v1/telegram": "running",
  "/v1/strategies/:program/versions/:slot/canary/schedule": "running",
  "/v1/live/feed": "live",
  "/v1/live/markets/:market": "live",
};

/**
 * What an upgrade has staled in an example's answer (#440), one sentence each, or none: a strategy
 * version that is no longer its strategy's current one (a Canary roll-up or a market's results asked for
 * by version), a market whose state its strategy's current version can no longer read (a launch's
 * `unreadable`), or one Canary finds stranded by it. The recorder refuses such an answer, and the
 * deployed suite names each example that gives one, so a stale example is moved, never shown.
 */
export function staleExample(body: unknown): string[] {
  if (!isObject(body)) return [];
  const stale: string[] = [];
  for (const version of [body, body.version]) {
    if (isObject(version) && version.current === false) stale.push(`it names version ${String(version.deploy_slot)}, no longer its strategy's current one`);
  }
  if (typeof body.unreadable === "string") stale.push(`its market's state can no longer be read (${body.unreadable})`);
  // A market's Canary part gives the refusal that strands it; a strategy's counts its stranded markets, which no example can move.
  if (isObject(body.canary) && isObject(body.canary.stranded)) stale.push("Canary finds its market stranded by its strategy's current version");
  return stale;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether `request` (a path, with any query) asks for `route`: each fixed part the same, and one non-empty value for each `:name`. */
export function routeMatches(route: string, request: string): boolean {
  const path = request.split("?")[0]!.split("/");
  const parts = route.split("/");
  return path.length === parts.length && parts.every((part, i) => (part.startsWith(":") ? path[i] !== "" : part === path[i]));
}
