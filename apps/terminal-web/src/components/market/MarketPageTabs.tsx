// The market page's tabs after Trades (#263, the approved mock-up; docs/spec/pipescope-screens.md,
// Market page): a curve launch's progress (#274), Canary's checks, the containment panel on a contained token's home market (#76), a
// product's panel when the market's strategy is one Aviary shows (PIPESCOPE-147), the facts, the
// strategy version's explanation (#127), and the strategy's forms under Actions with the product's own
// after them. Each tab holds its panel, drawn with the page, so every claim is on it.
import type { ReactNode } from "react";
import type { Market, StrategyExplanation } from "terminal-api/contract";
import { isLaunchStrategy } from "terminal-api/launches";
import { CANARY_ANCHOR } from "@/routes";
import { LAUNCH_PANEL } from "@/content/launches";
import { LAUNCH_ANCHOR } from "../launch/LaunchHeadChip";
import { LaunchPanel } from "../launch/LaunchPanel";
import { ContainmentPanel, type ContainmentRead } from "@/products/containment/ContainmentPanel";
import { PRODUCT_PANELS, type ProductRegistry } from "@/products/registry";
import { CanaryHeading, CanarySaw } from "../canary/CanarySaw";
import type { CanaryRead } from "../canary/MarketCanary";
import { asItIs } from "../canary/authorityPart";
import { Explanation } from "../explanation/Explanation";
import { Actions } from "../forms/Actions";
import { ScrollWhenTargeted } from "../ScrollWhenTargeted";
import { Failure } from "../State";
import type { MarketTab } from "./MarketTabs";

export function marketTabs({
  market,
  canary,
  facts,
  explanation,
  containment = null,
  registry = PRODUCT_PANELS,
}: {
  market: Market;
  canary: CanaryRead;
  facts: ReactNode;
  /** The strategy's explanation as the page read it; without it, the panel loads it on its own. */
  explanation?: { ok: true; value: StrategyExplanation } | { ok: false; message: string };
  /** The containment of a market that can be a contained token's home market, a tax AMM market, as the page read it (#76); null for any other. */
  containment?: ContainmentRead | null;
  registry?: ProductRegistry;
}): MarketTab[] {
  const product = registry[market.strategy];
  const tabs: MarketTab[] = [
    // A curve launch's progress, first, on a market of a curve strategy (#274), read live by the page's LaunchLive.
    ...(isLaunchStrategy(market.strategy) ? [{ id: LAUNCH_ANCHOR, label: LAUNCH_PANEL.tab, untitled: true, panel: <LaunchPanel market={market} /> }] : []),
    {
      id: "checks",
      label: "Canary's checks",
      // The checks about the market as it is, as the card counts them; the If an authority acts part is apart (CANARY-72).
      count: canary.ok && canary.value.summary ? asItIs(canary.value.results).length : null,
      anchors: [CANARY_ANCHOR],
      panel: canary.ok ? (
        <CanarySaw canary={canary.value} mints={market.mints} />
      ) : (
        <section id={CANARY_ANCHOR} aria-label="What Canary saw">
          <ScrollWhenTargeted anchor={CANARY_ANCHOR} />
          <CanaryHeading>What Canary saw</CanaryHeading>
          <Failure retry="refresh">Could not load what Canary saw. {canary.message}</Failure>
        </section>
      ),
    },
  ];
  // The containment panel has a tab of its own on a contained token's home market, as the page's read shows it; when
  // that read failed or found none, it goes first in the product's tab, where it keeps reading and shows itself only once it finds one.
  const home = containment?.ok && containment.value.contained.length > 0;
  if (containment && home) tabs.push({ id: "containment", label: "Containment", untitled: true, panel: <ContainmentPanel market={market} initial={containment} /> });
  if (product?.Panel)
    tabs.push({
      id: "product",
      label: product.tab ?? "This product",
      untitled: true,
      panel: (
        <>
          {containment && !home && <ContainmentPanel market={market} initial={containment} />}
          <product.Panel market={market} />
        </>
      ),
    });
  // With no product panel to sit before, a containment panel that has not found a home market yet goes first in Facts.
  const waiting = containment && !home && !product?.Panel ? <ContainmentPanel market={market} initial={containment} /> : null;
  tabs.push(
    {
      id: "facts",
      label: "Facts",
      untitled: !waiting,
      panel: waiting ? (
        <>
          {waiting}
          {facts}
        </>
      ) : (
        facts
      ),
    },
    { id: "explanation", label: "Explanation", untitled: true, panel: <Explanation program={market.strategy} onMarket read={explanation} /> },
    { id: "actions", label: "Actions", untitled: true, panel: <Actions market={market} productForms={product?.Forms ? <product.Forms market={market} /> : null} replaced={product?.replaces} /> },
  );
  return tabs;
}

