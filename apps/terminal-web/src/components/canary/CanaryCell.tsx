// What a row says about Canary (docs/spec/pipescope-screens.md, What a row says about Canary;
// PIPESCOPE-71): the ordinary trade's return as a number, "98.5% back", and beside it at most one
// result, the one a trader most needs, as an outcome and a short phrase, both chosen by the API. A row
// never shows a count of outcomes, because a count reads as a score. A refusal of every trade is said in
// plain words, its error's own name beside them as code (#250).
import type { MarketCanary, StrategyCanary } from "terminal-api/contract";
import { formatDate, formatPercentPpm, formatPercentRange } from "@/format";
import { Tip } from "../Tip";
import { Outcome } from "./Outcome";
import styles from "./Canary.module.css";

export function CanaryCell({ canary }: { canary: MarketCanary | null }) {
  if (!canary) return <span className={styles.none}>Not run yet</span>;
  return (
    <span className={styles.cell}>
      {canary.ordinary && <span className={styles.back}>{formatPercentPpm(canary.ordinary.return_ppm)} back</span>}
      {canary.ordinary && canary.lead && " "}
      {canary.lead && (
        <span className={styles.lead}>
          <Outcome outcome={canary.lead.outcome} />{" "}
          <span className={styles.phrase}>
            {canary.lead.phrase}
            {/* A refusal's error by the program's own name, set apart from Aviary's words, for a builder (#250). */}
            {canary.lead.error && (
              <>
                {" "}
                <code className={styles.error}>{canary.lead.error}</code>
              </>
            )}
          </span>
        </span>
      )}
    </span>
  );
}

/**
 * What a strategy's row says about Canary (docs/spec/pipescope-screens.md, Feed): the range of the
 * ordinary trade's return over its current version's markets that trade, and how many of its markets
 * that version cannot read. A count of markets, never of outcomes. A range whose lowest return Canary
 * puts in its fail band, or between its bands, carries that outcome's chip before it, as a market's row
 * does (#288); one in the pass band is the number alone, as a market's row with nothing flagged is.
 */
export function StrategyCanaryCell({ canary }: { canary: StrategyCanary | null }) {
  if (!canary) return <span className={styles.none}>Not run yet</span>;
  const { ordinary, stranded, markets } = canary;
  const range = ordinary && formatPercentRange(ordinary.min_ppm, ordinary.max_ppm);
  return (
    <span className={styles.cell}>
      {range ? (
        <span className={styles.range}>
          {(ordinary.outcome === "fail" || ordinary.outcome === "warn") && (
            <>
              <Outcome outcome={ordinary.outcome} />{" "}
            </>
          )}
          <span className={styles.back}>{range} back</span>
        </span>
      ) : (
        <span className={styles.none}>No market trades</span>
      )}
      {stranded > 0 && " "}
      {stranded > 0 && (
        <span className={styles.lead}>
          {stranded === markets ? (markets === 1 ? "Its one market" : `All ${markets} markets`) : `${stranded} of ${markets} markets`} cannot be read by this version
        </span>
      )}
    </span>
  );
}

/**
 * What a row of the feed says about Canary since #262, on one line: the one result as its coloured
 * outcome beside the ordinary trade's return, or beside a few words where no trade returned (a market
 * the version cannot read, or one that refuses every trade); with nothing flagged, the return alone.
 * The result's phrase, a refusal's error as code, the ordinary trade and when Canary ran are the tip's,
 * on hover, focus or a tap: the same claims as CanaryCell, shorter on the row.
 */
export function CanaryChip({ canary }: { canary: MarketCanary | null }) {
  if (!canary) return <span className={styles.none}>Not run yet</span>;
  const { ordinary, lead } = canary;
  const figure = ordinary ? `${formatPercentPpm(ordinary.return_ppm)} back` : canary.stranded ? "cannot read it" : canary.refuses ? "refuses trades" : lead ? null : "no trade measured";
  const sizes = ordinary && (ordinary.amount_words.endsWith(" SOL") ? `A ${ordinary.amount_words} round trip` : `A round trip of ${ordinary.amount_words}`);
  return (
    <Tip
      className={styles.chip}
      tip={
        <span className={styles.tipLines}>
          <span>
            {lead ? (
              <>
                <strong>{lead.outcome}:</strong> {lead.phrase}
                {lead.error && (
                  <>
                    {" "}
                    <code className={styles.error}>{lead.error}</code>
                  </>
                )}
              </>
            ) : (
              "Nothing flagged."
            )}
          </span>
          {sizes && lead?.check !== "cost" && (
            <span>
              {sizes} returned {formatPercentPpm(ordinary.return_ppm)}.
            </span>
          )}
          <span className={styles.when}>Canary traded a private copy of this market, {formatDate(new Date(canary.run_at))}.</span>
        </span>
      }
    >
      {lead && <Outcome outcome={lead.outcome} />}
      {figure && <span className={ordinary ? styles.back : styles.words}>{figure}</span>}
    </Tip>
  );
}
