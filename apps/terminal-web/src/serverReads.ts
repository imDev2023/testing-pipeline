// Reads the address pages make on the server, so an address that is no market or strategy gets the
// "nothing there" page with a 404 (PIPESCOPE-101). Each is cached for the request, so the page and
// its title read the API once.
import { notFound } from "next/navigation";
import { cache } from "react";
import { Candles, CanaryResults, CanaryRollup, Fees, Market, MarketRead, Overview, StrategyDetail, StrategyExplanation, TelegramHandles, TradesPage } from "terminal-api/contract";
import { HOME_STRATEGIES, MarketContainment } from "terminal-api/containment";
import { ApiFailure, getFromApi } from "./api";
import { dayPath, type Day } from "./marketDay";
import { MARKET_PAGE_READ_MS, MARKET_TRADES_SHOWN, TELEGRAM_HANDLES_KEPT_MS, TELEGRAM_HANDLES_READ_MS, TELEGRAM_HANDLES_RETRY_MS } from "./config";
import type { OwnFee } from "./feeTotal";
import { PRODUCT_PANELS } from "./products/registry";

/** The thing at an address, the 404 page when the API knows none, or the failure to show. */
async function readOrNotFound<T>(read: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; message: string }> {
  try {
    return { ok: true, value: await read() };
  } catch (e) {
    if (e instanceof ApiFailure && e.status === 404) notFound();
    return { ok: false, message: e instanceof ApiFailure ? e.message : "Something went wrong on this page." };
  }
}

export const readMarket = cache((address: string) => readOrNotFound(() => getFromApi(`/v1/markets/${encodeURIComponent(address)}`, Market)));
export const readStrategy = cache((program: string) => readOrNotFound(() => getFromApi(`/v1/strategies/${encodeURIComponent(program)}`, StrategyDetail)));

/**
 * What Canary saw, read with the page so the trade box, the head and the facts panel agree from the
 * first paint (#125): a market's latest results, or a strategy version's roll-up. A failure is kept to
 * show where the results would be, never a 404 for the page.
 */
async function readOrFailure<T>(read: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; message: string }> {
  try {
    return { ok: true, value: await read() };
  } catch (e) {
    return { ok: false, message: e instanceof ApiFailure ? e.message : "Something went wrong on this page." };
  }
}

/**
 * A market's strategy, read for the card in the market page's head (#234): a failure, a 404 included,
 * leaves the card saying its measured lines could not be loaded, and never turns the market's page into
 * the "nothing there" page.
 */
export const readStrategyForCard = cache((program: string) => readOrFailure(() => getFromApi(`/v1/strategies/${encodeURIComponent(program)}`, StrategyDetail)));

/** The home page's live numbers (#261): a failure shows where they would be, never a broken page. */
export const readOverview = cache(() => readOrFailure(() => getFromApi("/v1/overview", Overview)));

/** The API's fee rates, for a strategy page's fees (#398): a failure says the fees were not read, never a rate written into the page. */
export const readFees = cache(() => readOrFailure(() => getFromApi("/v1/fees", Fees)));

/**
 * A market's day and the fee rates, read with the market page so the head's price and the stat strip's
 * range and fees are drawn with it and nothing moves when they arrive (#417, PIPESCOPE-337): the day's
 * newest hour candles, and when they were read. Each waits MARKET_HEAD_READ_MS at most; a failure or a
 * slower answer leaves the head to read them in the browser after the paint, as it did before.
 */
export const readMarketDay = cache((address: string, base: string, quote: string) =>
  readOrFailure(async (): Promise<Day> => {
    const answer = await getFromApi(dayPath({ address, base_mint: base, quote_mint: quote }), Candles, { signal: AbortSignal.timeout(MARKET_PAGE_READ_MS) });
    return { candles: answer.candles, seconds: answer.seconds, at: Date.now() };
  }),
);
export const readMarketHeadFees = cache(() => readOrFailure(() => getFromApi("/v1/fees", Fees, { signal: AbortSignal.timeout(MARKET_PAGE_READ_MS) })));

/** A chart as the page drew it: the read it answers (`chartPath` in ./marketChart), its candles and every swap it counts. */
export type DrawnChart = { path: string; candles: Candles["candles"]; tradeCount: number };

/**
 * The market page's chart, its first page of trades and a product's own fee, read with the page so the
 * chart, the Trades tab, the stat strip's fees and the trade box's are drawn with it and nothing below
 * them moves when they arrive (#425); the browser then reads only what is newer (MarketLive). The chart
 * and the trades are Postgres reads the browser made after the paint before; the own fee a read of the
 * market's state on the chain, beside the one its product's panel still makes in the browser.
 */
export const readMarketChart = cache((path: string) =>
  readOrFailure(async (): Promise<DrawnChart> => {
    const answer = await getFromApi(path, Candles, { signal: AbortSignal.timeout(MARKET_PAGE_READ_MS) });
    return { path, candles: answer.candles, tradeCount: answer.trade_count };
  }),
);
export const readMarketTrades = cache((address: string) =>
  readOrFailure(() => getFromApi(`/v1/markets/${encodeURIComponent(address)}/trades?limit=${MARKET_TRADES_SHOWN}`, TradesPage, { signal: AbortSignal.timeout(MARKET_PAGE_READ_MS) })),
);
/** A product market's own fee (`ownFeeOf` in ./products/registry), null for a market of no product, and when the read failed or was slow. */
export const readMarketOwnFee = cache(async (address: string, strategy: string): Promise<OwnFee | null> => {
  const ownFeeOf = PRODUCT_PANELS[strategy]?.ownFeeOf;
  if (!ownFeeOf) return null;
  const read = await readOrFailure(() => getFromApi(`/v1/markets/${encodeURIComponent(address)}/state`, MarketRead, { signal: AbortSignal.timeout(MARKET_PAGE_READ_MS) }));
  return read.ok ? ownFeeOf(read.value) : null;
});

export const readMarketCanary = cache((address: string) => readOrFailure(() => getFromApi(`/v1/markets/${encodeURIComponent(address)}/canary`, CanaryResults)));
export const readVersionCanary = cache((program: string, deploySlot: number) => readOrFailure(() => getFromApi(`/v1/strategies/${encodeURIComponent(program)}/versions/${deploySlot}/canary`, CanaryRollup)));

/**
 * The explanation of a strategy's current version (#127), read with the page so the upgrade notice
 * under the head knows whether the new version has one; on a failure the panel loads it on its own.
 */
export const readStrategyExplanation = cache((program: string) => readOrFailure(() => getFromApi(`/v1/strategies/${encodeURIComponent(program)}/explanation`, StrategyExplanation)));

/**
 * The containment of a market that can be a contained token's home market, read with the page so the
 * panel and the trade box's rule agree from the first paint (#76): only a tax AMM or buy wall AMM market
 * can be a home market (`HOME_STRATEGIES`, the hook's own; #376), so any other is null without asking.
 */
export const readMarketContainment = cache((address: string, strategy: string) =>
  HOME_STRATEGIES.includes(strategy) ? readOrFailure(() => getFromApi(`/v1/markets/${encodeURIComponent(address)}/containment`, MarketContainment)) : Promise.resolve(null),
);

const NO_HANDLES: TelegramHandles = { bot: null, channel: null };
let keptHandles: { handles: TelegramHandles; until: number } | null = null;

/**
 * The official Telegram bot and channel as the API names them (#130, PIPESCOPE-84), for every page's
 * footer and the heads of market and strategy pages. They change only with a deploy of the API's vars,
 * so the Worker keeps the answer for TELEGRAM_HANDLES_KEPT_MS rather than read it for every page. A read
 * gives up after TELEGRAM_HANDLES_READ_MS; when the API cannot be read, no Telegram link is shown, and
 * it is asked again only after TELEGRAM_HANDLES_RETRY_MS, so a slow API never slows every page.
 */
export const readTelegramHandles = cache(async (): Promise<TelegramHandles> => {
  if (keptHandles && keptHandles.until > Date.now()) return keptHandles.handles;
  const read = await readOrFailure(() => getFromApi("/v1/telegram", TelegramHandles, { signal: AbortSignal.timeout(TELEGRAM_HANDLES_READ_MS) }));
  keptHandles = read.ok ? { handles: read.value, until: Date.now() + TELEGRAM_HANDLES_KEPT_MS } : { handles: NO_HANDLES, until: Date.now() + TELEGRAM_HANDLES_RETRY_MS };
  return keptHandles.handles;
});
