// Canary's organic trading facts on the market page (#307; docs/spec/pipescope-canary.md, Organic trading
// facts and Where they show; PIPESCOPE-279): counted by the API from the trades Aviary indexed, not run on a
// copy of the market. On Canary's card, each fact's outcome and 7-day figure, apart from the checks' marks
// and tally; in Canary's checks, after its results, a row per fact with its name, the API's sentence, and
// its outcome and figure in each window. Every word about a fact is the API's.
import type { OrganicTrading, OrganicTradingAbsent } from "terminal-api/contract";
import { formatDate } from "@/format";
import { MintLabel, mintLabelOf, type NamedMint } from "../MintLabel";
import { Outcome } from "./Outcome";
import { CanarySentence } from "./CanarySentence";
import styles from "./OrganicTrading.module.css";

/** A window's span in words, from its length: "24 hours" for a day, else whole days. */
const spanOf = (seconds: number) => (seconds === 86_400 ? "24 hours" : `${Math.round(seconds / 86_400)} days`);
/** How often the job counts, in words: "every hour", "every 15 minutes". */
const everyOf = (minutes: number) => (minutes === 60 ? "every hour" : minutes % 60 === 0 ? `every ${minutes / 60} hours` : `every ${minutes} minutes`);

/** What the facts' parts say when there are no counts, by the API's reason, with its window and interval. */
function absentWords(absent: OrganicTradingAbsent | null): { card: string; section: string } {
  if (!absent) return { card: "not counted.", section: "Aviary has no counts of this market's trades." };
  const span = spanOf(absent.window_seconds);
  const every = everyOf(absent.every_minutes);
  return absent.reason === "no trades"
    ? { card: "no trades Aviary indexed.", section: `No trades Aviary indexed in the last ${span}, so there is nothing to count. Aviary counts them ${every}.` }
    : { card: `not counted yet; Aviary counts the trades ${every}.`, section: `This market traded after Aviary last counted its trades, which it does ${every}; its facts are here after the next count.` };
}

/** The card's part: how the last 7 days traded, each fact's outcome and figure in a line that wraps between facts. */
export function OrganicCardFacts({ organic, absent }: { organic: OrganicTrading | null; absent: OrganicTradingAbsent | null }) {
  const label = `How the last ${spanOf(organic?.week.seconds ?? absent?.window_seconds ?? 7 * 86_400)} traded`;
  if (!organic)
    return (
      <div className={styles.card}>
        <p className={styles.cardLead}>
          {label}: {absentWords(absent).card}
        </p>
      </div>
    );
  return (
    <div className={styles.card}>
      <p className={styles.cardLead}>
        {label}, as counted {formatDate(new Date(organic.counted_at))}:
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
export function OrganicTradingSection({ organic, absent, mints }: { organic: OrganicTrading | null; absent: OrganicTradingAbsent | null; mints: readonly NamedMint[] }) {
  return (
    <section className={styles.section} aria-labelledby="how-the-trading-looks">
      <h3 id="how-the-trading-looks" className={styles.heading}>
        How the trading looks
      </h3>
      {!organic ? (
        <p className={styles.about}>{absentWords(absent).section}</p>
      ) : (
        <OrganicFacts organic={organic} mints={mints} />
      )}
    </section>
  );
}

/**
 * The facts' rows, each with its name and the API's sentence; a sentence every fact shares (too few trades
 * to read a pattern from) is said once above them rather than on each (#308's newcomer test).
 */
function OrganicFacts({ organic, mints }: { organic: OrganicTrading; mints: readonly NamedMint[] }) {
  const first = organic.facts[0]?.reason;
  const shared = organic.facts.length > 1 && organic.facts.every((f) => f.reason === first) ? first : undefined;
  return (
    <>
      <p className={styles.about}>
        Counted from the trades Aviary indexed on {formatDate(new Date(organic.counted_at))}, not run on a copy of the market;{" "}
        <span className={styles.keep}>
          volume in <MintLabel {...mintLabelOf({ mints }, organic.quote_mint)} />.
        </span>
      </p>
      {shared && (
        <p className={styles.about}>
          <CanarySentence mints={mints}>{shared}</CanarySentence>
        </p>
      )}
      <div className={styles.facts}>
        {organic.facts.map((f) => (
          <div key={f.fact} className={styles.fact} data-fact={f.fact}>
            <div className={styles.body}>
              <span className={styles.name}>{f.name}</span>
              {!shared && (
                <span className={styles.reason}>
                  <CanarySentence mints={mints}>{f.reason}</CanarySentence>
                </span>
              )}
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
  );
}
