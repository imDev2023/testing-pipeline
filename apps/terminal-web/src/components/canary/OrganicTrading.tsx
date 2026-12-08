// Canary's organic trading facts on the market page (#307; docs/spec/pipescope-canary.md, Organic trading
// facts and Where they show; PIPESCOPE-279): counted by the API from the trades Aviary indexed, not run on a
// copy of the market. On Canary's card, each fact's outcome and 7-day figure, apart from the checks' marks
// and tally; in Canary's checks, after its results, a row per fact with its name, the API's sentence, and
// its outcome and figure in each window. Every word about a fact is the API's.
import type { OrganicTrading } from "terminal-api/contract";
import { formatDate } from "@/format";
import { MintLabel, mintLabelOf, type NamedMint } from "../MintLabel";
import { Outcome } from "./Outcome";
import { CanarySentence } from "./CanarySentence";
import styles from "./OrganicTrading.module.css";

/** A window's span in words, from its length: "24 hours" for a day, else whole days. */
const spanOf = (seconds: number) => (seconds === 86_400 ? "24 hours" : `${Math.round(seconds / 86_400)} days`);

/** The card's part: how the last 7 days traded, each fact's outcome and figure in a line that wraps between facts. */
export function OrganicCardFacts({ organic }: { organic: OrganicTrading | null }) {
  const label = organic ? `How the last ${spanOf(organic.week.seconds)} traded` : "How the last 7 days traded";
  if (!organic) return <p className={styles.cardLead}>{label}: no trades Aviary indexed.</p>;
  return (
    <div className={styles.card}>
      <p className={styles.cardLead}>
        {label}, counted from the trades Aviary indexed on {formatDate(new Date(organic.counted_at))}:
      </p>
      <ul className={styles.cardFacts} aria-label={label}>
        {organic.facts.map((f) => (
          <li key={f.fact} className={styles.cardFact} data-fact={f.fact}>
            <Outcome outcome={f.week.outcome} />
            <span className={styles.cardLabel}>{f.label}</span> <b className={styles.figure}>{f.week.figure}</b>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Canary's checks' part: "How the trading looks", a row per fact over both windows, the longer first as its sentence has them. */
export function OrganicTradingSection({ organic, mints }: { organic: OrganicTrading | null; mints: readonly NamedMint[] }) {
  return (
    <section className={styles.section} aria-labelledby="how-the-trading-looks">
      <h3 id="how-the-trading-looks" className={styles.heading}>
        How the trading looks
      </h3>
      {!organic ? (
        <p className={styles.about}>No trades Aviary indexed in the last 7 days, so there is nothing to count. Aviary counts them every hour.</p>
      ) : (
        <>
          <p className={styles.about}>
            Counted from the trades Aviary indexed on {formatDate(new Date(organic.counted_at))}, not run on a copy of the market;{" "}
            <span className={styles.keep}>
              volume in <MintLabel {...mintLabelOf({ mints }, organic.quote_mint)} />.
            </span>
          </p>
          <div className={styles.facts}>
            {organic.facts.map((f) => (
              <div key={f.fact} className={styles.fact} data-fact={f.fact}>
                <div className={styles.body}>
                  <span className={styles.name}>{f.name}</span>
                  <span className={styles.reason}>
                    <CanarySentence mints={mints}>{f.reason}</CanarySentence>
                  </span>
                </div>
                <dl className={styles.windows}>
                  {([
                    [organic.week.seconds, f.week],
                    [organic.day.seconds, f.day],
                  ] as const).map(([seconds, r]) => (
                    <div key={seconds} className={styles.window}>
                      <dt>Last {spanOf(seconds)}</dt>
                      <dd>
                        <Outcome outcome={r.outcome} /> <b className={styles.figure}>{r.figure}</b>
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
