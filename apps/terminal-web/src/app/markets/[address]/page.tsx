import type { Metadata } from "next";
import type { ReactNode } from "react";
import styles from "@/components/heads/Head.module.css";
import page from "@/components/market/MarketPage.module.css";
import { MarketFacts } from "@/components/facts/MarketFacts";
import { MarketLayout } from "@/components/market/MarketLayout";
import { MarketLive } from "@/components/market/MarketLive";
import { MarketHead, MarketOverview } from "@/components/market/MarketHead";
import { MarketDayProvider } from "@/components/market/MarketDay";
import { CanaryCard } from "@/components/market/CanaryCard";
import { MarketStrategyCard } from "@/components/market/MarketStrategyCard";
import { marketTabs } from "@/components/market/MarketPageTabs";
import { ContainmentLive } from "@/products/containment/live";
import { LaunchLive } from "@/components/launch/LaunchLive";
import { isLaunchStrategy } from "terminal-api/launches";
import { shortAddress } from "@/format";
import { readMarket, readMarketCanary, readMarketChart, readMarketContainment, readMarketDay, readMarketHeadFees, readMarketOwnFee, readMarketTrades, readStrategyExplanation, readStrategyForCard, readTelegramHandles } from "@/serverReads";
import { chartPath, chartViewOf } from "@/marketChart";
import { DrawnOwnFee } from "@/products/marketFee";
import { telegramLinks } from "@/telegram";
import { PRODUCT_PANELS } from "@/products/registry";
import { Failure, Stale } from "@/components/State";

type Props = { params: Promise<{ address: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

/** The page's address's query, as the browser's `useSearchParams` reads it: the first of a name given twice. */
const queryOf = (query: Record<string, string | string[] | undefined>) => ({ get: (name: string) => [query[name]].flat()[0] ?? null });

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { address } = await params;
  const read = await readMarket(address);
  if (!read.ok) return { title: "Market" };
  const label = (mint: string) => read.value.mints.find((m) => m.mint === mint)?.symbol ?? shortAddress(mint);
  return { title: `${label(read.value.base_mint)} / ${label(read.value.quote_mint)}` };
}

/**
 * A market's page (docs/spec/pipescope-screens.md, Market page; #263, the approved mock-up): its head
 * with the price, then beside the trade box and the strategy's card (since #398, PIPESCOPE-329, so the
 * trade box is in the first view on a laptop) the stat strip, Canary's card and the chart with the tabs
 * under it (Trades, Canary's checks, a product's panel, the facts, the explanation and the actions),
 * live. What Canary saw is read with the page: a stranded market's overview carries its fail and it
 * gets no trade box, the trade box repeats a failed exit test, and after an upgrade the notice sits
 * under the stat strip (#125). The head's price and the strip's day and fees are read with the page
 * too, so nothing moves when they arrive (#417), and so are the chart the address asks for, the first
 * page of trades and a product's own fee, which the strip and the trade box add up (#425).
 */
export default async function MarketPage({ params, searchParams }: Props) {
  const { address } = await params;
  const query = queryOf(await searchParams);
  const [read, canary] = await Promise.all([readMarket(address), readMarketCanary(address)]);
  if (!read.ok) {
    return (
      <div className={styles.failed}>
        <h1>Market</h1>
        <Failure retry="refresh">Could not load this market. {read.message}</Failure>
      </div>
    );
  }
  const value = read.value;
  const [explanation, containment, strategy, telegram, day, fees, chart, trades, ownFee] = await Promise.all([
    readStrategyExplanation(value.strategy),
    readMarketContainment(value.address, value.strategy),
    readStrategyForCard(value.strategy),
    readTelegramHandles(),
    // The head's price and the stat strip's day and fees, drawn with the page so nothing moves when they arrive (#417).
    readMarketDay(value.address, value.base_mint, value.quote_mint),
    readMarketHeadFees(),
    // The chart, the Trades tab and a product's own fee, drawn with the page so nothing under them moves when they arrive (#425).
    readMarketChart(chartPath(value, chartViewOf(query))),
    readMarketTrades(value.address),
    readMarketOwnFee(value.address, value.strategy),
  ]);
  const mint = (address: string) => value.mints.find((m) => m.mint === address)!;
  // A product that shares one read of its state between its panel, its facts, the trade box and the stat strip's fees wraps the page under the head (#235, #398).
  const ProductLive = PRODUCT_PANELS[value.strategy]?.Live;
  const live = (
    // No Suspense boundary of its own: on a Worker that has not loaded its client code yet, one with no fallback drew the head and the overview first and moved the footer down when this arrived (#425), so the page waits and is drawn whole.
    <MarketLive
      market={value}
      canary={canary}
      tabs={marketTabs({ market: value, canary, explanation, containment, facts: <MarketFacts market={value.address} /> })}
      aside={<MarketStrategyCard market={value} strategy={strategy.ok ? strategy.value : null} />}
      drawn={{ chart: chart.ok ? chart.value : null, trades: trades.ok ? { list: trades.value.trades, next: trades.value.next } : null }}
    />
  );
  // The overview is drawn here, beside the trade box's column (#398).
  const layout = (
    <MarketLayout
      intro={
        <>
          <MarketOverview market={value} canary={canary} explained={!explanation.ok || explanation.value.explanation !== null} />
          <Stale stale={value.stale} />
          <CanaryCard canary={canary} mints={value.mints} />
        </>
      }
    >
      {live}
    </MarketLayout>
  );
  // A curve launch's one live read reaches the head's chip and the Launch tab through this (#274).
  const launchAware = (children: ReactNode) => (isLaunchStrategy(value.strategy) ? <LaunchLive market={value}>{children}</LaunchLive> : children);
  return (
    <div className={page.page}>
      {/* The containment panel's reads reach the trade box's rule and the head's hook card through this (#76, #234). */}
      <ContainmentLive initial={containment?.ok ? containment.value : null}>
        <MarketDayProvider key={value.address} market={value} drawn={{ day: day.ok ? day.value : null, fees: fees.ok ? fees.value : null }}>
          {launchAware(
            <>
              <MarketHead market={value} base={mint(value.base_mint)} quote={mint(value.quote_mint)} alerts={telegramLinks(telegram).alerts(value.address)} />
              <DrawnOwnFee value={ownFee}>{ProductLive ? <ProductLive market={value}>{layout}</ProductLive> : layout}</DrawnOwnFee>
            </>,
          )}
        </MarketDayProvider>
      </ContainmentLive>
    </div>
  );
}
