// The strategy's card beside a market's trade box (#263, the approved mock-up): the strategy's name and
// whether it is ours, the card's fixed words with the rest one click away (#234, StrategyCard), and
// what Aviary measured across the strategy: its markets, Canary's range over them and who can upgrade
// it. On a contained token's home market the containment hook's card follows in the head (#76).
import Link from "next/link";
import type { Market, StrategyDetail } from "terminal-api/contract";
import { cardFor } from "@/content/strategyCards";
import { formatInteger, formatPercentRange } from "@/format";
import { ROUTES } from "@/routes";
import { ShortAddress } from "../Address";
import { StrategyCard } from "../strategy/StrategyCard";
import { StrategyName } from "../StrategyName";
import styles from "./MarketStrategyCard.module.css";

export function MarketStrategyCard({ market, strategy }: { market: Market; strategy: StrategyDetail | null }) {
  const ours = cardFor(market.strategy).kind === "ours";
  const ordinary = strategy?.canary?.ordinary;
  return (
    <section className={styles.card} aria-labelledby="market-strategy">
      <div className={styles.top}>
        <h2 id="market-strategy" className={styles.title}>
          <Link href={ROUTES.strategy(market.strategy)}>
            <StrategyName program={market.strategy} name={market.strategy_name} metadata={market.strategy_metadata} />
          </Link>
        </h2>
        {ours && (
          <span className={styles.own} data-accent="">
            Aviary&apos;s own
          </span>
        )}
      </div>
      <div className={styles.inside}>
        <StrategyCard program={market.strategy} facts={strategy} place="head" />
        {strategy && (
          <dl className={styles.facts}>
            <div>
              <dt>Markets</dt>
              <dd>{formatInteger(strategy.market_count)}</dd>
            </div>
            <div>
              <dt>Canary, across them</dt>
              <dd>{ordinary ? `${formatPercentRange(ordinary.min_ppm, ordinary.max_ppm)} back` : strategy.canary ? "none trades" : "not run yet"}</dd>
            </div>
            <div>
              <dt>{strategy.upgrade_authority ? "Upgradeable by" : "Upgrades"}</dt>
              <dd>{strategy.upgrade_authority ? <ShortAddress address={strategy.upgrade_authority} /> : strategy.flags.includes("frozen") ? "frozen" : "not read yet"}</dd>
            </div>
          </dl>
        )}
      </div>
    </section>
  );
}
