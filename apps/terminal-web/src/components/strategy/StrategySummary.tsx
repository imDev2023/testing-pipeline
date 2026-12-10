// A strategy page's summary card (#264, the approved mock-up of #261): its tile, its name, Aviary's
// one-line summary from its card and its author's description (less what the summary says), chips for whose card it is, who can
// upgrade it, its metadata and its address, a link to its section in the guide to choosing a strategy
// (#266), and the page's ways on: its markets, when its metadata describes one its create form, and
// once the API names the bot, "Get alerts in Telegram" (#130, PIPESCOPE-84). The stat strip under it holds its key figures.
import Link from "next/link";
import { aviaryStrategyName } from "terminal-api/config";
import type { CanaryUpgrade, StrategyDetail } from "terminal-api/contract";
import { cardFor } from "@/content/strategyCards";
import { guideAnchor, STRATEGY_GUIDE_TEXT } from "@/content/strategyGuide";
import { SUMMARY } from "@/content/strategyPage";
import type { FeeRates } from "@/feeTotal";
import { formatInteger } from "@/format";
import { ROUTES } from "@/routes";
import { strategyStats } from "@/strategyStats";
import { TELEGRAM_TEXT } from "@/telegram";
import { SubjectAddress } from "../Address";
import { UpgradeNotice } from "../canary/MarketCanary";
import { Chip, Chips } from "../Chip";
import { LockIcon, ShieldIcon, UpgradeIcon } from "../icons";
import { StatStrip } from "../StatStrip";
import { AuthorText } from "../Voice";
import { descriptionShown, StrategyDescription } from "./StrategyDescription";
import { StrategyTile } from "./StrategyTile";
import styles from "./StrategySummary.module.css";

function UpgradeChip({ strategy }: { strategy: StrategyDetail }) {
  if (strategy.upgrade_authority)
    return (
      <Chip icon={<UpgradeIcon />} title={`Upgradeable by ${strategy.upgrade_authority}`}>
        {SUMMARY.upgrade.upgradeable}
      </Chip>
    );
  if (strategy.flags.includes("frozen")) return <Chip icon={<LockIcon />}>{SUMMARY.upgrade.frozen}</Chip>;
  return <Chip>{SUMMARY.upgrade.unknown}</Chip>;
}

/** `rates` are the API's fee rates, which the stat strip's fees add up, null when they could not be read. */
export function StrategySummary({ strategy, upgrade, explained, alerts, rates }: { strategy: StrategyDetail; upgrade: CanaryUpgrade | null; explained: boolean; alerts: string | null; rates: FeeRates | null }) {
  const card = cardFor(strategy.program);
  // Without a name from its metadata, the name its card takes from a published source (PIPESCOPE-208).
  const aviaryName = strategy.name ? null : aviaryStrategyName(strategy.program);
  const shown = strategy.name ?? aviaryName;
  const markets = formatInteger(strategy.market_count);
  // Less any sentence the card's summary above it already says (PIPESCOPE-331).
  const description = strategy.description && descriptionShown(strategy.description, card.kind === "generic" ? null : card.summary);
  return (
    <>
      <nav className={styles.crumbs} aria-label="Breadcrumb">
        <Link href={ROUTES.feedStrategies}>{SUMMARY.crumbs}</Link>
        <span aria-hidden="true">/</span>
        <span aria-current="page">{shown ?? "Strategy"}</span>
      </nav>
      <header className={styles.summary} data-card={card.kind}>
        <StrategyTile program={strategy.program} name={strategy.name} />
        <div className={styles.body}>
          <h1 className={styles.name}>{strategy.name ? <AuthorText>{strategy.name}</AuthorText> : (aviaryName ?? "Strategy")}</h1>
          {card.kind !== "generic" && <p className={styles.lead}>{card.summary}</p>}
          {description && <StrategyDescription text={description} cut={strategy.metadata.removed?.truncated.includes("description") ?? false} />}
          {!strategy.name && (
            <p className={styles.note}>
              {strategy.metadata.status === "not-fetched" ? "Metadata not read yet" : "Metadata unavailable"}
              {aviaryName ? ", so Aviary lists it under the name its published source gives it" : ", so it is listed under its address"}
            </p>
          )}
          <Chips label={SUMMARY.chips}>
            <Chip tone={card.kind === "ours" ? "accent" : "plain"}>{SUMMARY.whose[card.kind]}</Chip>
            <UpgradeChip strategy={strategy} />
            <Chip icon={<ShieldIcon />}>{SUMMARY.metadata[strategy.metadata.status]}</Chip>
            <span className={styles.address}>
              <SubjectAddress address={strategy.program} short />
            </span>
          </Chips>
          <p className={styles.guide}>
            <Link href={ROUTES.strategyGuideSection(guideAnchor(strategy.program))}>{STRATEGY_GUIDE_TEXT.links.strategyPage}</Link>
          </p>
          <UpgradeNotice upgrade={upgrade} explained={explained} />
        </div>
        <div className={styles.actions}>
          {strategy.market_count > 0 && (
            <a className={styles.action} href="#strategy-markets">
              {SUMMARY.seeMarkets(markets)}
            </a>
          )}
          {alerts && (
            <a className={`${styles.action} ${styles.external}`} href={alerts} rel="noreferrer" target="_blank">
              {TELEGRAM_TEXT.alerts}
            </a>
          )}
          {strategy.create_form && (
            <Link className={`${styles.action} ${styles.primary}`} href={ROUTES.createWith(strategy.program)} data-accent="">
              {SUMMARY.create}
            </Link>
          )}
        </div>
      </header>
      <StatStrip label={SUMMARY.strip} stats={strategyStats(strategy, card, rates)} />
    </>
  );
}
