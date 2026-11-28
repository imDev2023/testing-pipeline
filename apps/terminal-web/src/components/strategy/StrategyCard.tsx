// A strategy's card (#234; docs/spec/pipescope-screens.md, Strategy cards): the short, fixed,
// plain-language explanation from the cards module, shown where a visitor decides. On the strategy
// page and above a create form it is a panel; in a market page's head it is the summary line with the
// rest one click away. Whose words they are is said first: ours, from our spec; Aviary's reading of
// a strategy that is not ours, with its sources; or, with no card, that Aviary has none and writes
// nothing it cannot check. Under every card, what Aviary measured now: who can upgrade the program
// and what Canary's latest run saw. Every sentence is Aviary's own, so all of it is set plainly.
import type { Strategy } from "terminal-api/contract";
import { formatDayOf, formatPercentPpm, formatInteger } from "@/format";
import { CARD_SECTIONS, cardFor, type Card } from "@/content/strategyCards";
import { ShortAddress } from "../ShortAddress";
import styles from "./StrategyCard.module.css";

/** What Aviary read of the strategy that the card shows under its fixed text. */
export type CardFacts = Pick<Strategy, "canary" | "upgrade_authority" | "flags">;

/**
 * What the card shows under its fixed text: the strategy's facts as read, null when that read failed,
 * or `not-a-strategy` for the containment hook, which Aviary lists no facts for.
 */
export type CardMeasured = CardFacts | null | "not-a-strategy";

/** Where the card is shown: a panel on the strategy page or above a create form, or inside a market page's head. */
export type CardPlace = "panel" | "head";

export const DECISIONS_URL = "https://github.com/imDev2023/testing-pipeline/blob/main/docs/decisions.md";

/** The line saying whose words the card holds. */
export function whoseWords(card: Card): string {
  switch (card.kind) {
    case "ours":
      return `Our own product, the ${card.product}, described by Aviary from its spec.`;
    case "theirs":
      return `Not ours. Aviary's reading of ${card.title}, from the sources below as checked on ${card.checked}; it can fall out of date when the strategy changes.`;
    case "generic":
      return "Aviary has no card for this strategy yet. It is not ours, and Aviary writes nothing about a strategy it cannot check, so this shows only what Aviary measured.";
  }
}

/** What Canary's latest run on the strategy's current version saw, in one or two sentences. */
export function canaryLine(canary: CardFacts["canary"]): string {
  if (!canary) return "Canary has not run on this strategy's current version yet.";
  const parts = [`Canary's latest run, on ${formatDayOf(new Date(canary.run_at))}, traded a private copy of ${canary.markets === 1 ? "its one market" : `each of its ${formatInteger(canary.markets)} markets`}.`];
  if (canary.ordinary) {
    const { min_ppm, max_ppm, amount_words } = canary.ordinary;
    const range = min_ppm === max_ppm ? formatPercentPpm(min_ppm) : `${formatPercentPpm(min_ppm)} to ${formatPercentPpm(max_ppm)}`;
    const buy = amount_words.endsWith(" SOL") ? `a ${amount_words} buy` : `a buy of ${amount_words}`;
    parts.push(`On the markets that trade, ${buy} sold straight back returned ${range}.`);
  } else parts.push(canary.markets === 1 ? "It does not trade." : "None of them trades.");
  if (canary.stranded > 0) {
    if (canary.markets === 1) parts.push("It cannot be read by the current version, so it cannot be traded.");
    else if (canary.stranded === canary.markets) parts.push("None of them can be read by the current version, so none can be traded.");
    else parts.push(`${formatInteger(canary.stranded)} of ${formatInteger(canary.markets)} cannot be read by the current version, so ${canary.stranded === 1 ? "that market cannot" : "they cannot"} be traded.`);
  }
  return parts.join(" ");
}

function UpgradeLine({ facts }: { facts: CardFacts }) {
  if (facts.upgrade_authority)
    return (
      <>
        Upgradeable by <ShortAddress address={facts.upgrade_authority} />: that key can replace its code at any time.
      </>
    );
  if (facts.flags.includes("frozen")) return <>Frozen: nobody can replace its code.</>;
  return <>Who can upgrade it is not read yet.</>;
}

/** What Aviary measured now, under the fixed text. */
function Measured({ facts }: { facts: CardFacts | null }) {
  return (
    <div className={styles.measured}>
      <h3 className={styles.sectionTitle}>What Aviary measured</h3>
      {facts ? (
        <ul className={styles.lines}>
          <li>
            <UpgradeLine facts={facts} />
          </li>
          <li>{canaryLine(facts.canary)} Canary detects; it cannot prove a strategy safe.</li>
        </ul>
      ) : (
        <p className={styles.note}>Not read: what Aviary measured of this strategy could not be loaded.</p>
      )}
    </div>
  );
}

function Sections({ card }: { card: Exclude<Card, { kind: "generic" }> }) {
  return (
    <>
      {CARD_SECTIONS.map(({ key, title }) => (
        <section key={key} className={styles.section} aria-label={title}>
          <h3 className={styles.sectionTitle}>{title}</h3>
          <ul className={styles.lines}>
            {card[key].map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}

/** Where a card's words come from: the decisions that set ours, or the sources a reading of theirs was checked against. */
function Footing({ card }: { card: Card }) {
  if (card.kind === "ours")
    return (
      <p className={styles.note}>
        Its numbers are set by{" "}
        {card.decisions.map((id, i) => (
          <span key={id}>
            {i > 0 && ", "}
            <span className={styles.id}>{id}</span>
          </span>
        ))}{" "}
        in <a href={DECISIONS_URL}>Aviary&apos;s decision register</a>, each a default that can change.
      </p>
    );
  if (card.kind === "theirs")
    return (
      <div className={styles.sources}>
        <h3 className={styles.sectionTitle}>Checked against</h3>
        <ul className={styles.lines}>
          {card.sources.map((s) => (
            <li key={s.href}>
              <a href={s.href} rel="noopener noreferrer nofollow" target="_blank">
                {s.label}
              </a>
            </li>
          ))}
        </ul>
      </div>
    );
  return null;
}

/** The body of a card: whose words, the summary, the five sections, what Aviary measured, and its footing. */
function Body({ card, facts }: { card: Card; facts: CardMeasured }) {
  return (
    <>
      <div className={styles.grid}>
        {card.kind !== "generic" && <Sections card={card} />}
        {facts !== "not-a-strategy" && <Measured facts={facts} />}
      </div>
      <Footing card={card} />
    </>
  );
}

export function StrategyCard({ program, facts, place = "panel" }: { program: string; facts: CardMeasured; place?: CardPlace }) {
  const card = cardFor(program);
  const summary = card.kind === "generic" ? null : card.summary;
  if (place === "head")
    return (
      <div className={styles.head} data-card={card.kind}>
        <p className={styles.whose}>{whoseWords(card)}</p>
        {summary && <p className={styles.summary}>{summary}</p>}
        <details className={styles.more}>
          <summary>{card.kind === "generic" ? "What Aviary measured of this strategy" : facts === "not-a-strategy" ? "How containment works" : "How this strategy works"}</summary>
          <div className={styles.body}>
            <Body card={card} facts={facts} />
          </div>
        </details>
      </div>
    );
  return (
    <section className={styles.panel} aria-labelledby={`card-${program}`} data-card={card.kind}>
      <h2 id={`card-${program}`} className={styles.title}>
        What this strategy is
      </h2>
      <p className={styles.whose}>{whoseWords(card)}</p>
      {summary && <p className={styles.summary}>{summary}</p>}
      <Body card={card} facts={facts} />
    </section>
  );
}
