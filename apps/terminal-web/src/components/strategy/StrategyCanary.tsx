// What Canary saw, at the side of a strategy page (#264, the approved mock-up of #261): how many of
// its markets Canary has results for under the current version, those markets counted by the lead
// result each one's row shows, drawn as one bar with its counts in words, and the ordinary trade's
// range in a sentence, with a link to the card of every check further down. A count of markets,
// never a score of the strategy (PIPESCOPE-71).
import type { CanaryRollup } from "terminal-api/contract";
import { SIDE } from "@/content/strategyPage";
import { formatDate, formatInteger, formatPercentRange } from "@/format";
import { buyOf } from "@/strategyStats";
import { LeadBreakdown } from "../canary/LeadBreakdown";
import { CanaryMark } from "../canary/Outcome";
import { CHECKS_ANCHOR } from "../canary/VersionCanary";
import { CardHead } from "../Panel";
import { Failure } from "../State";
import styles from "./StrategyCanary.module.css";

type Read<T> = { ok: true; value: T } | { ok: false; message: string };

/** The card's sentence: what the ordinary trade returned, and how many markets the version cannot read. */
function sentence(summary: NonNullable<CanaryRollup["summary"]>): string {
  const parts: string[] = [];
  if (summary.ordinary) {
    const buy = buyOf(summary.ordinary.amount_words);
    parts.push(`${buy[0]!.toUpperCase()}${buy.slice(1)} sold straight back returned ${formatPercentRange(summary.ordinary.min_ppm, summary.ordinary.max_ppm)}.`);
  } else parts.push(summary.markets === 1 ? "Its one market does not trade." : "None of its markets trades.");
  if (summary.stranded > 0) parts.push(`${formatInteger(summary.stranded)} of ${formatInteger(summary.markets)} cannot be read by this version.`);
  parts.push("Canary detects; it cannot prove a strategy safe.");
  return parts.join(" ");
}

function Body({ canary, markets }: { canary: Read<CanaryRollup> | null; markets: number }) {
  if (canary === null) return <p className={styles.note}>Canary runs once this strategy&apos;s version has been read.</p>;
  if (!canary.ok) return <Failure retry="refresh">Could not load what Canary saw. {canary.message}</Failure>;
  const { summary, leads, upgrade } = canary.value;
  if (!summary)
    return (
      <p className={styles.note}>
        {upgrade ? "Tests for this version are pending. Canary runs every market of a new version once the version is recorded, and its results will be here." : "Canary has not run on this version's markets yet."}
      </p>
    );
  const checks = Object.keys(canary.value.checks).length;
  return (
    <>
      <p className={styles.count}>
        <span className={styles.figure}>{formatInteger(leads.checked)}</span> {SIDE.checked(formatInteger(leads.checked), formatInteger(Math.max(markets, leads.checked)))}
      </p>
      <LeadBreakdown counts={leads} />
      <p className={styles.sentence}>{sentence(summary)}</p>
      {checks > 0 && (
        <a className={styles.link} href={`#${CHECKS_ANCHOR}`}>
          {SIDE.checksLink(formatInteger(checks))}
        </a>
      )}
    </>
  );
}

export function StrategyCanary({ canary, markets }: { canary: Read<CanaryRollup> | null; markets: number }) {
  const ranAt = canary?.ok ? canary.value.summary?.run_at : undefined;
  return (
    <section className={styles.card} aria-labelledby="strategy-canary">
      <CardHead id="strategy-canary" title={SIDE.canary} aside={ranAt && <time dateTime={ranAt}>{formatDate(new Date(ranAt))}</time>}>
        <CanaryMark />
        {SIDE.canary}
      </CardHead>
      <Body canary={canary} markets={markets} />
    </section>
  );
}
