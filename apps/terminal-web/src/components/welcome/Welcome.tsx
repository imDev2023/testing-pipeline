import Link from "next/link";
import type { Overview } from "terminal-api/contract";
import { FOR_METALLEGBOB, WELCOME } from "@/content/guide";
import { formatDate, formatInteger, formatTokenAmount } from "@/format";
import { Failure } from "../State";
import { RichText } from "./RichText";
import styles from "./Welcome.module.css";

type Read<T> = { ok: true; value: T } | { ok: false; message: string };

/**
 * The welcome above the feed on the home page (#233; docs/spec/pipescope-screens.md, "Welcome and
 * guide"; PIPESCOPE-189), since #261 a short hero: the page's heading, what Aviary is, one first step
 * and why it is safe to try, with Pipeline's live numbers beside it; what Pipeline is, the explainer
 * and who Aviary is for sit one click away, behind "Learn how Aviary works"; under it, the note for
 * MetalLegBob and his peers. Every word is the content module's (src/content/guide.ts).
 */
export function Welcome({ overview }: { overview: Read<Overview> }) {
  return (
    <section className={styles.welcome} aria-labelledby="welcome">
      <span className={styles.glow} aria-hidden="true" data-accent="" />
      <div className={styles.hero}>
        <div className={styles.intro}>
          <h1 id="welcome" className={styles.heading}>
            {WELCOME.heading}
          </h1>
          <p className={styles.what}>
            <RichText runs={WELCOME.what} />
          </p>
          <div className={styles.start}>
            <Link href={WELCOME.firstStep.href} className={styles.firstStep} data-first-step="">
              {WELCOME.firstStep.label}
            </Link>
            <p className={styles.quiet}>
              {WELCOME.firstStepNote} {WELCOME.orBrowse}
            </p>
          </div>
          <section aria-labelledby="welcome-safe" className={styles.safe}>
            <h2 id="welcome-safe" className={styles.safeHeading}>
              {WELCOME.safetyHeading}
            </h2>
            <ul className={styles.safeList}>
              {WELCOME.safety.map(({ title, text }) => (
                <li key={title}>
                  <strong>{title}</strong> {text}
                </li>
              ))}
            </ul>
          </section>
        </div>
        <LiveNumbers overview={overview} />
      </div>
      <details className={styles.more}>
        <summary className={styles.moreSummary}>{WELCOME.learnMore}</summary>
        <div className={styles.moreBody}>
          <div className={styles.moreText}>
            <p>
              <RichText runs={WELCOME.pipeline} />
            </p>
            <p className={styles.quiet}>{WELCOME.explainer}</p>
          </div>
          <section aria-labelledby="welcome-who">
            <h2 id="welcome-who" className={styles.partHeading}>
              {WELCOME.audiencesHeading}
            </h2>
            <ul className={styles.list}>
              {WELCOME.audiences.map(({ who, what }) => (
                <li key={who}>
                  <strong>{who}</strong> {what}
                </li>
              ))}
            </ul>
          </section>
        </div>
      </details>
      <p className={styles.note}>
        <RichText runs={FOR_METALLEGBOB.short} />
      </p>
    </section>
  );
}

const LIVE = WELCOME.live;
const OUTCOMES = ["nothing_flagged", "warn", "fail", "refuses"] as const;

/**
 * Pipeline's live numbers (#261): its markets and strategies, the SOL its markets moved in the last 24
 * hours and in how many trades, how many markets Canary has results for, and what the lead result of
 * each market's latest run found, a count of markets by that result, each named in words as well as
 * drawn in its colour.
 */
function LiveNumbers({ overview }: { overview: Read<Overview> }) {
  return (
    <aside className={styles.live} aria-labelledby="welcome-live">
      <h2 id="welcome-live" className={styles.liveHeading}>
        <span className={styles.dot} aria-hidden="true" data-tone="gain" />
        {LIVE.heading}
      </h2>
      {overview.ok ? <Numbers overview={overview.value} /> : <Failure retry="refresh">{`${LIVE.failed} ${overview.message}`}</Failure>}
    </aside>
  );
}

function Numbers({ overview }: { overview: Overview }) {
  const { canary } = overview;
  return (
    <>
      <dl className={styles.stats}>
        <div className={styles.stat}>
          <dt>{LIVE.markets}</dt>
          <dd className={styles.figure}>{formatInteger(overview.markets)}</dd>
          <dd className={styles.statNote}>{LIVE.marketsNote}</dd>
        </div>
        <div className={styles.stat}>
          <dt>{LIVE.strategies}</dt>
          <dd className={styles.figure}>{formatInteger(overview.strategies)}</dd>
          <dd className={styles.statNote}>{LIVE.strategiesNote}</dd>
        </div>
        <div className={styles.stat}>
          <dt>{LIVE.volume}</dt>
          <dd className={styles.figure}>
            {formatTokenAmount(BigInt(overview.volume_24h.sol_lamports), 9)} <span className={styles.unit}>SOL</span>
          </dd>
          <dd className={styles.statNote}>
            {formatInteger(overview.volume_24h.trades)} {overview.volume_24h.trades === 1 ? "trade" : "trades"}
          </dd>
        </div>
        <div className={styles.stat}>
          <dt>{LIVE.coverage}</dt>
          <dd className={styles.figure}>
            {formatInteger(canary.checked)}{" "}
            <span className={styles.unit}>
              {LIVE.coverageOf} {formatInteger(overview.markets)}
            </span>
          </dd>
          {canary.run_at && <dd className={styles.statNote}>latest run {formatDate(new Date(canary.run_at))}</dd>}
        </div>
      </dl>
      {canary.checked > 0 && (
        <div className={styles.found}>
          <h3 className={styles.foundHeading}>{LIVE.leadHeading}</h3>
          <div className={styles.bar} aria-hidden="true">
            {OUTCOMES.filter((o) => canary[o] > 0).map((o) => (
              <span key={o} className={styles[o]} style={{ flexGrow: canary[o] }} data-tone={o} />
            ))}
          </div>
          <ul className={styles.legend}>
            {OUTCOMES.map((o) => (
              <li key={o} data-found={o} data-tone={o}>
                <span className={`${styles.swatch} ${styles[o]}`} aria-hidden="true" />
                {LIVE.outcomes[o]} <strong>{formatInteger(canary[o])}</strong>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
