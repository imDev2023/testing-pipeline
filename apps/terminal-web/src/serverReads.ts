// Reads the address pages make on the server, so an address that is no market or strategy gets the
// "nothing there" page with a 404 (PIPESCOPE-101). Each is cached for the request, so the page and
// its title read the API once. Each passes on the reader's address, so the API counts a reader's
// server reads against that reader's own limit, not every reader's against the web Worker's (#269).
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import type { z } from "zod";
import { cache } from "react";
import { CanaryResults, CanaryRollup, Market, Overview, StrategyDetail, StrategyExplanation } from "terminal-api/contract";
import { TAX_AMM_PROGRAM_ADDRESS } from "tax-amm-scripts/client/index.ts";
import { MarketContainment } from "terminal-api/containment";
import { ApiFailure, getFromApi as getForPage } from "./api";

/**
 * A read for the page being rendered, with the reader's address as Cloudflare gave it
 * (`cf-connecting-ip`, which Cloudflare sets on every request from the internet, so a reader cannot
 * choose it), the key the API's read limit counts by (PIPESCOPE-90); with none, none is sent.
 */
async function getFromApi<T extends z.ZodType>(path: string, schema: T): Promise<z.infer<T>> {
  const reader = (await headers()).get("cf-connecting-ip");
  return getForPage(path, schema, reader ? { headers: { "cf-connecting-ip": reader } } : undefined);
}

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

export const readMarketCanary = cache((address: string) => readOrFailure(() => getFromApi(`/v1/markets/${encodeURIComponent(address)}/canary`, CanaryResults)));
export const readVersionCanary = cache((program: string, deploySlot: number) => readOrFailure(() => getFromApi(`/v1/strategies/${encodeURIComponent(program)}/versions/${deploySlot}/canary`, CanaryRollup)));

/**
 * The explanation of a strategy's current version (#127), read with the page so the upgrade notice
 * under the head knows whether the new version has one; on a failure the panel loads it on its own.
 */
export const readStrategyExplanation = cache((program: string) => readOrFailure(() => getFromApi(`/v1/strategies/${encodeURIComponent(program)}/explanation`, StrategyExplanation)));

/**
 * The containment of a market that can be a contained token's home market, read with the page so the
 * panel and the trade box's rule agree from the first paint (#76): only a tax AMM market can be a home
 * market (the containment hook's `TAX_AMM_PROGRAM_ID`), so any other is null without asking.
 */
export const readMarketContainment = cache((address: string, strategy: string) =>
  strategy === TAX_AMM_PROGRAM_ADDRESS ? readOrFailure(() => getFromApi(`/v1/markets/${encodeURIComponent(address)}/containment`, MarketContainment)) : Promise.resolve(null),
);
