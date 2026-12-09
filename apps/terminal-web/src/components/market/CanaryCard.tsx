// Canary's card near the top of a market page (#263, the approved mock-up): Canary's mark beside its
// heading (PIPESCOPE-67), as on every part that shows Canary's results, then the lead result in the
// rows' own words and its outcome (docs/spec/pipescope-screens.md, What a row says about Canary), that
// check's sentence, when Canary ran and what it cannot promise; a mark per check in the checks' order
// (PIPESCOPE-148), each named for a screen reader; the tally of this market's outcomes; and a link to
// every check, in the tabs below; and, once Canary has attested this market's results on-chain, a
// link to that account (docs/spec/pipescope-canary-attestations.md, #318); and under the marks, apart
// from them, how the last 7 days traded (#307, PIPESCOPE-279). The marks, the tally and the count of checks
// are of the market as it is: the If an authority acts part counts in none of them (CANARY-72, #355), and
// the headline is the API's lead, which never is one of its results. Every sentence about a result is the API's.
import type { CanaryOutcome } from "terminal-api/contract";
import { EXPLORER } from "@/config";
import { formatDate, formatDayOf, formatInteger } from "@/format";
import { CANARY_ANCHOR } from "@/routes";
import type { CanaryRead } from "../canary/MarketCanary";
import { CanarySentence } from "../canary/CanarySentence";
import { CanaryMark, Outcome } from "../canary/Outcome";
import { OrganicCardFacts } from "../canary/OrganicTrading";
import { asItIs } from "../canary/authorityPart";
import type { NamedMint } from "../MintLabel";
import styles from "./CanaryCard.module.css";

const TALLY: { name: string; of: readonly CanaryOutcome[] }[] = [
  { name: "pass", of: ["pass"] },
  { name: "warn", of: ["warn"] },
  { name: "fail", of: ["fail"] },
  { name: "other", of: ["not run", "noted"] },
];

export function CanaryCard({ canary, mints }: { canary: CanaryRead; mints: readonly NamedMint[] }) {
  if (!canary.ok)
    return (
      <section className={styles.card} aria-label="Canary">
        <div className={styles.body}>
          <h2 className={styles.lead}>
            <CanaryMark />
            Canary
          </h2>
          <p className={styles.reason}>Canary&apos;s results could not be read. {canary.message}</p>
        </div>
      </section>
    );
  const { summary, results: all, upgrade, attestation, organic_trading: organic, organic_trading_absent: absent } = canary.value;
  const results = asItIs(all);
  if (!summary)
    return (
      <section className={styles.card} aria-label="Canary">
        <div className={styles.body}>
          <h2 className={styles.lead}>
            <CanaryMark />
            Canary
          </h2>
          <p className={styles.reason}>
            {upgrade ? "Tests for this version are pending. Canary runs every market of a new version once the version is recorded, and its results will be here." : "Canary has not run on this market yet."}
          </p>
          <OrganicCardFacts organic={organic} absent={absent} />
        </div>
      </section>
    );
  const lead = summary.lead;
  const leadResult = lead ? results.find((r) => r.check === lead.check) : undefined;
  return (
    <section className={styles.card} aria-labelledby="canary-card-lead">
      <div className={styles.body}>
        <h2 id="canary-card-lead" className={styles.lead}>
          <CanaryMark />
          <span>Canary:</span>
          {lead ? (
            <>
              <Outcome outcome={lead.outcome} />
              <span>
                {lead.phrase}
                {lead.error && (
                  <>
                    {" "}
                    <code className={styles.error}>{lead.error}</code>
                  </>
                )}
              </span>
            </>
          ) : (
            <span>nothing flagged</span>
          )}
        </h2>
        <p className={styles.reason}>
          {leadResult && (
            <>
              <CanarySentence mints={mints}>{leadResult.reason}</CanarySentence>{" "}
            </>
          )}
          Checked {formatDate(new Date(summary.run_at))} on a private copy of this market; Canary detects, it cannot prove a market safe.
        </p>
        <ol className={styles.marks} aria-label="Each check's outcome" data-tone="">
          {results.map((r) => (
            <li key={r.check} className={styles.mark} data-mark={r.outcome} title={`${r.name}: ${r.outcome}`}>
              <span className={styles.srOnly}>
                {r.name}: {r.outcome}
              </span>
            </li>
          ))}
        </ol>
        {attestation && (
          <p className={styles.attested}>
            <a href={EXPLORER.address(attestation.address)} rel="noreferrer" target="_blank">
              Attested on-chain
            </a>{" "}
            as of slot {formatInteger(attestation.slot)}, verifiable without Aviary
            {attestation.expired ? `; it expired on ${formatDayOf(new Date(attestation.expires_at))}, and no newer run has been attested.` : "."}
          </p>
        )}
        <OrganicCardFacts organic={organic} absent={absent} />
      </div>
      <div className={styles.side}>
        <p className={styles.tally}>
          {TALLY.map(({ name, of }) => (
            <span key={name}>
              <b>{formatInteger(results.filter((r) => of.includes(r.outcome)).length)}</b> {name}
            </span>
          ))}
        </p>
        <a className={styles.all} href={`#${CANARY_ANCHOR}`}>
          All {formatInteger(results.length)} checks
        </a>
      </div>
    </section>
  );
}
