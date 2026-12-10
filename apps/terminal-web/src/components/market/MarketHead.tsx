// The market page's head (#263, the approved mock-up): where the reader is, the pair with its tokens'
// avatars, the strategy and its chips (a curve launch's stage among them, #274), the market's address, and on the right the last trade's price
// and its change over the day. Beside the address's Explorer, "Get alerts in Telegram" once the API
// names the bot (#130, PIPESCOPE-84). Under it, at the top of the column beside the trade box since
// #398 (PIPESCOPE-325), the market's overview: the stat strip, then a stranded market's fail, the
// upgrade notice and, on a contained token's home market, the containment hook's card (#76, #125, #234).
import Link from "next/link";
import type { Market, MarketMint } from "terminal-api/contract";
import { cardFor } from "@/content/strategyCards";
import { ROUTES } from "@/routes";
import { shortAddress } from "@/format";
import { SubjectAddress } from "../Address";
import { StrandedHead, UpgradeNotice, type CanaryRead } from "../canary/MarketCanary";
import { MintLabel, mintLabelOf } from "../MintLabel";
import { StrategyName } from "../StrategyName";
import { TokenAvatar } from "../TokenAvatar";
import { ContainmentCard } from "@/products/containment/ContainmentCard";
import { LaunchHeadChip } from "../launch/LaunchHeadChip";
import { TELEGRAM_TEXT } from "@/telegram";
import { HeadPrice, MarketStats } from "./MarketDay";
import styles from "./MarketHead.module.css";

export function MarketHead({ market, base, quote, alerts }: { market: Market; base: MarketMint; quote: MarketMint; alerts: string | null }) {
  const ours = cardFor(market.strategy).kind === "ours";
  const name = <StrategyName program={market.strategy} name={market.strategy_name} metadata={market.strategy_metadata} />;
  return (
    <header className={styles.head}>
      <nav className={styles.crumbs} aria-label="Where you are">
        <ol>
          <li>
            <Link href={ROUTES.feed}>Markets</Link>
          </li>
          <li>
            <Link href={ROUTES.strategy(market.strategy)}>{name}</Link>
          </li>
          <li aria-current="page">
            <code>{shortAddress(market.address)}</code>
          </li>
        </ol>
      </nav>
      <div className={styles.top}>
        <div className={styles.identity}>
          <span className={styles.avatars}>
            <TokenAvatar mint={base.mint} symbol={base.symbol} token={base.token} size="l" />
            <span className={styles.badge}>
              <TokenAvatar mint={quote.mint} symbol={quote.symbol} token={quote.token} size="s" />
            </span>
          </span>
          <div className={styles.named}>
            <h1 className={styles.pair}>
              <MintLabel {...mintLabelOf(market, base.mint)} /> <span className={styles.slash}>/</span> <MintLabel {...mintLabelOf(market, quote.mint)} />
            </h1>
            <div className={styles.chips}>
              <Link className={styles.chip} href={ROUTES.strategy(market.strategy)}>
                {name}
              </Link>
              {ours && (
                <span className={`${styles.chip} ${styles.own}`} data-accent="">
                  Aviary&apos;s own
                </span>
              )}
              <LaunchHeadChip market={market} />
              <span className={styles.address}>
                <SubjectAddress address={market.address} short />
              </span>
              {alerts && (
                <a className={`${styles.chip} ${styles.external}`} href={alerts} rel="noreferrer" target="_blank">
                  {TELEGRAM_TEXT.alerts}
                </a>
              )}
            </div>
          </div>
        </div>
        <HeadPrice market={market} />
      </div>
    </header>
  );
}

/** The market's overview under the head: its stat strip and what a trader must read before trading, none of which the trade box beside it hides. */
export function MarketOverview({ market, canary, explained }: { market: Market; canary: CanaryRead; explained: boolean }) {
  return (
    <>
      <MarketStats market={market} canary={canary} />
      {canary.ok && canary.value.summary?.stranded && <StrandedHead />}
      {canary.ok && <UpgradeNotice upgrade={canary.value.upgrade} explained={explained} />}
      <ContainmentCard />
    </>
  );
}
