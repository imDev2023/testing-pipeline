// "What Canary saw on this version", on a strategy page (docs/spec/pipescope-screens.md, Strategy
// page; PIPESCOPE-80; #125): one sentence first, then one line for each check in the fixed order, its
// plain name and how many of the version's markets got each outcome ("fail, 6 of 8"), which says how
// widely one finding holds and is not a score of the strategy. Every line opens to what its check does
// (#308: one click away, not printed eighteen times), and a line with a fail or a warn to the markets
// it holds for too, each linked, with its sentence. Pipeline's conformance
// report keeps the counts its checker prints, in each market's sentence. The If an authority acts
// part's lines come last, under their own heading, apart from what the markets are (CANARY-72, #355).
import Link from "next/link";
import type { ReactNode } from "react";
import type { CanaryOutcome, CanaryRollup } from "terminal-api/contract";
import { formatDayOf, formatInteger } from "@/format";
import { ROUTES } from "@/routes";
import { ShortAddress } from "../ShortAddress";
import { CanarySentence } from "./CanarySentence";
import { CodeText, whatItDoes } from "./CodeText";
import { CardHead } from "../Panel";
import { CanaryMark, Outcome } from "./Outcome";
import { ifAnAuthorityActs } from "./authorityPart";
import styles from "./VersionCanary.module.css";

const ORDER: readonly CanaryOutcome[] = ["fail", "warn", "not run", "pass", "noted"];

/** How many of the version's markets: "6 of 8", or all of them in words. */
function share(n: number, total: number): string {
  if (n !== total) return `${formatInteger(n)} of ${formatInteger(total)}`;
  return total === 1 ? "the one market" : total === 2 ? "both markets" : `all ${formatInteger(total)} markets`;
}

/**
 * The section's opening sentence, from the version's summary: when Canary ran and how many markets the
 * version cannot read. The ordinary trade's return and what Canary cannot promise are the side card's
 * (StrategyCanary), on the same page, so they are not said twice (#308).
 */
export function opening(rollup: CanaryRollup): string {
  const s = rollup.summary!;
  const parts = [`Canary traded a private copy of ${s.markets === 1 ? "this version's one market" : `each of this version's ${formatInteger(s.markets)} markets`} on ${formatDayOf(new Date(s.run_at))}, as a trader would.`];
  if (s.stranded > 0) parts.push(`${s.stranded === s.markets ? (s.markets === 1 ? "It" : "All of them") : `${formatInteger(s.stranded)} of ${formatInteger(s.markets)}`} cannot be read by this version.`);
  return parts.join(" ");
}

/** The anchor of a strategy page's card of every check, which its Canary summary links to (#264). */
export const CHECKS_ANCHOR = "canary-checks";

const CHECKS_TITLE = "What Canary saw on this version";

/** The card of a version's checks, under its head with Canary's mark; the page fills it with the checks, or says why there are none. */
export function CanaryChecksCard({ children }: { children: ReactNode }) {
  return (
    <section id={CHECKS_ANCHOR} className={styles.section} aria-label={CHECKS_TITLE}>
      <CardHead id={`${CHECKS_ANCHOR}-heading`} title={CHECKS_TITLE}>
        <CanaryMark />
        {CHECKS_TITLE}
      </CardHead>
      {children}
    </section>
  );
}

type Line = CanaryRollup["checks"][string];

/** One check's line: its name and its counts, opening to what it does and the markets a fail or a warn holds for. */
function CheckLine({ check, line, rollup }: { check: string; line: Line; rollup: CanaryRollup }) {
  return (
    <details className={styles.line} data-check={check}>
      <summary>
        <span className={styles.name}>{line.name}</span>
        <span className={styles.counts}>
          {ORDER.filter((o) => line.outcomes[o]).map((o) => (
            <span key={o} className={styles.count}>
              <Outcome outcome={o} />
              <span>
                <span className={styles.comma}>,</span> {share(line.outcomes[o]!, rollup.markets)}
              </span>
            </span>
          ))}
        </span>
      </summary>
      <p className={styles.does}>
        <CodeText>{whatItDoes(line.about)}</CodeText>
      </p>
      {line.held.length > 0 && (
        <ul className={styles.held}>
          {[...line.held]
            .sort((a, b) => ORDER.indexOf(a.outcome) - ORDER.indexOf(b.outcome))
            .map((h) => (
              <li key={h.market}>
                <Outcome outcome={h.outcome} />
                <span>
                  {/* No prefetch (#262, #417): each prefetch renders the market's page on the server, its reads against the reader's limit, for a list of links. */}
                  <Link href={ROUTES.market(h.market)} prefetch={false}>
                    Market <ShortAddress address={h.market} />
                  </Link>
                  : <CanarySentence mints={rollup.mints}>{h.reason}</CanarySentence>
                </span>
              </li>
            ))}
        </ul>
      )}
    </details>
  );
}

export function VersionCanary({ rollup }: { rollup: CanaryRollup }) {
  const lines = Object.entries(rollup.checks).sort(([, a], [, b]) => a.rank - b.rank);
  const asItIs = lines.filter(([check]) => !ifAnAuthorityActs(check));
  const ifActs = lines.filter(([check]) => ifAnAuthorityActs(check));
  return (
    <CanaryChecksCard>
      {!rollup.summary ? (
        <p className={styles.about}>{rollup.upgrade ? "Canary has not run this new version's markets yet." : "Canary has not run on this version's markets yet."}</p>
      ) : (
        <>
          <p className={styles.about}>{opening(rollup)}</p>
          <div className={styles.lines}>
            {asItIs.map(([check, line]) => (
              <CheckLine key={check} check={check} line={line} rollup={rollup} />
            ))}
          </div>
          {ifActs.length > 0 && (
            <section className={styles.part} aria-labelledby="version-if-an-authority-acts">
              <h3 id="version-if-an-authority-acts" className={styles.partHeading}>
                If an authority acts
              </h3>
              <p className={styles.about}>What happens if a power over a market is used, not how the markets are now.</p>
              <div className={styles.lines}>
                {ifActs.map(([check, line]) => (
                  <CheckLine key={check} check={check} line={line} rollup={rollup} />
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </CanaryChecksCard>
  );
}
