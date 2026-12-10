import type { Metadata } from "next";
import { aviaryStrategyName } from "terminal-api/config";
import styles from "@/components/heads/Head.module.css";
import { Explanation } from "@/components/explanation/Explanation";
import { StrategyCard } from "@/components/strategy/StrategyCard";
import { StrategyFacts } from "@/components/strategy/StrategyFacts";
import { StrategyMarkets } from "@/components/strategy/StrategyMarkets";
import page from "@/components/strategy/Strategy.module.css";
import { VersionHistory } from "@/components/strategy/VersionHistory";
import { shortAddress } from "@/format";
import { readFees, readStrategy, readStrategyExplanation, readTelegramHandles, readVersionCanary } from "@/serverReads";
import { telegramLinks } from "@/telegram";
import { CanaryChecksCard, VersionCanary } from "@/components/canary/VersionCanary";
import { StrategyCanary } from "@/components/strategy/StrategyCanary";
import { StrategySummary } from "@/components/strategy/StrategySummary";
import { Failure, Stale } from "@/components/State";

type Props = { params: Promise<{ address: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { address } = await params;
  const read = await readStrategy(address);
  // A name is the author's, or without one the name Aviary takes from a published source (PIPESCOPE-208):
  // the tab shows it with the short address, as every page does.
  const name = (read.ok ? read.value.name : null) || aviaryStrategyName(address);
  return { title: name ? `${name} (${shortAddress(address)})` : `Strategy ${shortAddress(address)}` };
}

/**
 * A strategy's page (docs/spec/pipescope-screens.md, Strategy page), in #261's card system since #264:
 * its summary card, with the name its valid metadata gives in the author's style, or the name Aviary
 * takes from a published source when its card has one (PIPESCOPE-208), Aviary's summary, its author's
 * description, its chips and its key facts as a stat strip; then its card's sections as tabs, its
 * markets, what Canary saw on each check and its version history in the main column, and what Canary
 * saw in short, its program's facts and its explanation at the side; the cards stand in the page in
 * the one-column order of 1080 px and narrower, so the keyboard meets them as a phone shows them. The upgrade notice sits in the summary card while a new
 * version has no results yet (#125).
 */
export default async function StrategyPage({ params }: Props) {
  const { address } = await params;
  const read = await readStrategy(address);
  if (!read.ok) {
    return (
      <div className={styles.failed}>
        <h1>Strategy</h1>
        <Failure retry="refresh">Could not load this strategy. {read.message}</Failure>
      </div>
    );
  }
  const strategy = read.value;
  const [canary, explanation, telegram, fees] = await Promise.all([
    strategy.current_version ? readVersionCanary(strategy.program, strategy.current_version.deploy_slot) : null,
    readStrategyExplanation(strategy.program),
    readTelegramHandles(),
    readFees(),
  ]);
  // The notice names the explanation as pending only when the read says there is none: when the read
  // failed the panel loads it on its own and may show one.
  const explained = !explanation.ok || explanation.value.explanation !== null;
  return (
    <div className={page.page}>
      <StrategySummary strategy={strategy} upgrade={canary?.ok ? canary.value.upgrade : null} explained={explained} alerts={telegramLinks(telegram).alerts(strategy.program)} rates={fees.ok ? fees.value : null} />
      <Stale stale={strategy.stale} />
      <div className={page.layout}>
        <div className={page.card}>
          <StrategyCard program={strategy.program} facts={strategy} showSummary={false} />
        </div>
        <div className={page.markets}>
          <StrategyMarkets program={strategy.program} />
        </div>
        <div className={page.canary}>
          <StrategyCanary canary={canary} markets={strategy.market_count} />
        </div>
        <div className={page.side}>
          <StrategyFacts strategy={strategy} />
          <Explanation program={strategy.program} read={explanation} />
        </div>
        <div className={page.checks}>
          {canary === null ? (
            <CanaryChecksCard>
              <p className={page.note}>Canary runs once this strategy&apos;s version has been read.</p>
            </CanaryChecksCard>
          ) : canary.ok ? (
            <VersionCanary rollup={canary.value} />
          ) : (
            <CanaryChecksCard>
              <Failure retry="refresh">Could not load what Canary saw. {canary.message}</Failure>
            </CanaryChecksCard>
          )}
        </div>
        <div className={page.versions}>
          <VersionHistory program={strategy.program} />
        </div>
      </div>
    </div>
  );
}
