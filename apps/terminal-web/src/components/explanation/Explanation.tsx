"use client";

// The explanation (docs/spec/pipescope-explainer.md, Presentation; docs/spec/pipescope-screens.md,
// Who is speaking, "Explanation, actions and facts" and Strategy page; EXPLAINER-14, EXPLAINER-15,
// EXPLAINER-16, EXPLAINER-20, PIPESCOPE-65; #127): presentation A, short first, beside the facts
// panel on the strategy page and on each market page.
//
// Above the text, the label the API writes and one line saying the serif is the AI's; the summary,
// each sentence followed by its citations, each naming the item it cites, never its id (#400,
// PIPESCOPE-328); on a market page, the line saying it describes the strategy version; "What the evidence does
// not settle", always open; "Read the full explanation (N points)", closed, the points grouped by
// topic, an inferred point with a hollow bullet and an author point in the author's colour; the
// evidence it was given, whose row a chip opens and marks; and "This is wrong". Every sentence the
// model wrote is a text node in the serif, never markup. With no explanation for the version, one
// line says so; the notice about text addressed to AI tools shows either way.
import { useCallback, useId, useRef, useState, type ReactNode } from "react";
import { checkName } from "terminal-api/canary-view";
import { StrategyExplanation, type ExplanationClaim, type ExplanationSentence } from "terminal-api/contract";
import { getFromApi } from "@/api";
import { shortAddress } from "@/format";
import { PanelFrame, useLoad } from "../Panel";
import { AiText, AuthorText } from "../Voice";
import styles from "./Explanation.module.css";
import { ReportWrong } from "./ReportWrong";
import { Empty } from "../State";

type Shown = NonNullable<StrategyExplanation["explanation"]>;

export const NO_EXPLANATION = "No explanation for this version yet.";
export const NO_EXPLANATION_LINE = "One is written for each strategy version, only after its cost is approved; opening a page never makes one.";
export const MARKET_LINE =
  'It describes the strategy version, not this market: where it says "the sampled market", it means the strategy\'s busiest one. This market\'s own facts are in the Facts tab.';
/** Under the label: which words are the AI's, and what follows each of its sentences (#400, PIPESCOPE-328). */
export const AI_KEY = "The AI's sentences are set in the larger serif type, each followed in brackets by the evidence it cites.";

/** The points' topics, in the order the full explanation lists them, each under its heading. */
export const TOPIC_TITLES: Readonly<Record<ExplanationClaim["topic"], string>> = {
  does: "What it does",
  control: "Who can change it",
  canary: "What Canary saw",
  protection: "What protects your trade",
  author: "What its author says",
};

/** "1 point", "5 points". */
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** A Canary item's label, as `terminal-api`'s evidence builder writes it (src/explainer.ts). */
const CANARY_CHECK_LABEL = /^Canary check ([a-z0-9_]+) on the sampled market(, if an authority acts)?$/;
/** An address in a label: base58, as long as a Solana address. */
const ADDRESS_IN_LABEL = /\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/g;

/**
 * What a citation says (#400, PIPESCOPE-328): the label of the item it cites, which the evidence
 * list shows beside it, with an address shortened as the pages write one and a Canary check under
 * the plain name the pages list it by; never the item's id, which only the model needs.
 */
export function citationName(label: string): string {
  const canary = CANARY_CHECK_LABEL.exec(label);
  const name = canary ? `Canary${canary[2] ?? ""}: ${checkName(canary[1]!)}` : label.replace(ADDRESS_IN_LABEL, shortAddress);
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/**
 * Each item's citation name, and the number that tells it from others of the same name ("Bypass
 * (1)", "Bypass (2)"; null when its name is its own), which its row shows after its label too, so
 * a reader can match a citation to its row with no id shown.
 */
function citationNames(evidence: readonly { id: string; label: string }[]): Map<string, { name: string; nth: number | null }> {
  const named = evidence.map((e) => ({ id: e.id, name: citationName(e.label) }));
  const total = new Map<string, number>();
  for (const { name } of named) total.set(name, (total.get(name) ?? 0) + 1);
  const seen = new Map<string, number>();
  return new Map<string, { name: string; nth: number | null }>(
    named.map(({ id, name }) => {
      if (total.get(name) === 1) return [id, { name, nth: null }];
      const nth = (seen.get(name) ?? 0) + 1;
      seen.set(name, nth);
      return [id, { name: `${name} (${nth})`, nth }];
    }),
  );
}

/** The id of an evidence row on the page, which a citation points at. */
export const evidenceRowId = (id: string) => `explanation-evidence-${id}`;

/**
 * The explanation of a strategy's current version: as the page read it on the server, or, when that
 * read failed, loading on its own under its heading, with Try again.
 */
export function Explanation({ program, onMarket = false, read }: { program: string; onMarket?: boolean; read?: { ok: true; value: StrategyExplanation } | { ok: false; message: string } }) {
  if (read?.ok) return <ExplanationView data={read.value} onMarket={onMarket} />;
  return <LoadedExplanation program={program} onMarket={onMarket} />;
}

function LoadedExplanation({ program, onMarket }: { program: string; onMarket: boolean }) {
  const load = useCallback((signal: AbortSignal) => getFromApi(`/v1/strategies/${encodeURIComponent(program)}/explanation`, StrategyExplanation, { signal }), [program]);
  const { state, retry } = useLoad(load);
  return (
    <PanelFrame title="Explanation" what="the explanation" state={state} retry={retry}>
      {(data) => <ExplanationBody data={data} onMarket={onMarket} />}
    </PanelFrame>
  );
}

/** The explanation as a panel, from what the API served (the pages load it through `Explanation`). */
export function ExplanationView({ data, onMarket = false }: { data: StrategyExplanation; onMarket?: boolean }) {
  return (
    <PanelFrame title="Explanation" what="the explanation" state={{ status: "loaded", data }} retry={() => {}}>
      {(loaded) => <ExplanationBody data={loaded} onMarket={onMarket} />}
    </PanelFrame>
  );
}

function ExplanationBody({ data, onMarket }: { data: StrategyExplanation; onMarket: boolean }) {
  const notice = data.ai_notice && (
    <p className={styles.notice} role="note">
      {data.ai_notice}
    </p>
  );
  if (!data.explanation) {
    return (
      <>
        {notice}
        <Empty>
          <p className={styles.none}>{NO_EXPLANATION}</p>
          <p className={styles.note}>{NO_EXPLANATION_LINE}</p>
        </Empty>
      </>
    );
  }
  return <Shown explanation={data.explanation} notice={notice} onMarket={onMarket} />;
}

function Shown({ explanation, notice, onMarket }: { explanation: Shown; notice: ReactNode; onMarket: boolean }) {
  const [marked, setMarked] = useState<string | null>(null);
  const unknownsHeading = useId();
  const evidence = useRef<HTMLDetailsElement>(null);
  const names = citationNames(explanation.evidence);

  /**
   * A citation: opens the evidence, marks the row it cites, and brings it into view with the focus on it.
   * The page jumps rather than glides: on a long phone page a smooth scroll is cut short by the
   * panels around it settling, and stops with the row still out of sight; a jump also moves nothing
   * for a reader who asked for reduced motion.
   */
  const show = useCallback((id: string) => {
    setMarked(id);
    if (evidence.current) evidence.current.open = true;
    requestAnimationFrame(() => {
      const row = document.getElementById(evidenceRowId(id));
      if (!row) return;
      row.scrollIntoView({ block: "center", behavior: "instant" });
      row.focus({ preventScroll: true });
    });
  }, []);

  // Each item once, though a sentence cite it twice.
  const chips = (ids: readonly string[]) => <Citations items={[...new Set(ids)].flatMap((id) => (names.has(id) ? [{ id, name: names.get(id)!.name }] : []))} onShow={show} />;
  const topics = (Object.keys(TOPIC_TITLES) as ExplanationClaim["topic"][]).map((topic) => ({ topic, claims: explanation.claims.filter((c) => c.topic === topic) })).filter((t) => t.claims.length);

  return (
    <>
      <p className={styles.label}>{explanation.label}</p>
      <p className={styles.label}>{AI_KEY}</p>
      {notice}
      <p className={styles.summary}>
        {explanation.summary.map((s, i) => (
          <span key={i}>
            {i > 0 && " "}
            <AiText>{s.text}</AiText> {chips(s.evidence)}
          </span>
        ))}
      </p>
      {onMarket && <p className={styles.note}>{MARKET_LINE}</p>}
      <section className={styles.part} aria-labelledby={unknownsHeading}>
        <h3 id={unknownsHeading} className={styles.partTitle}>
          What the evidence does not settle
        </h3>
        {explanation.unknowns.length ? (
          <Sentences items={explanation.unknowns} className={styles.unknowns} chips={chips} />
        ) : (
          <p className={styles.note}>The explanation lists nothing the evidence leaves open.</p>
        )}
      </section>
      <details className={styles.more}>
        <summary data-chevron="">Read the full explanation ({count(explanation.claims.length, "point")})</summary>
        <p className={styles.key} aria-hidden="true">
          <span className={`${styles.keyItem} ${styles.confirmed}`}>stated by the evidence</span>
          <span className={`${styles.keyItem} ${styles.inferred}`}>inferred from it</span>
          <span className={`${styles.keyItem} ${styles.author}`}>the author&apos;s own words, unverified</span>
        </p>
        {topics.map(({ topic, claims }) => (
          <section key={topic} className={styles.topic} aria-label={TOPIC_TITLES[topic]}>
            <h4 className={styles.topicTitle}>{TOPIC_TITLES[topic]}</h4>
            <ul className={styles.claims}>
              {claims.map((c, i) => (
                <li key={i} className={`${styles.claim} ${styles[c.basis]}`} data-basis={c.basis}>
                  <AiText>{c.text}</AiText> {chips(c.evidence)}
                  {c.basis !== "confirmed" && <span className={styles.basis}>{c.basis === "inferred" ? "inferred" : "the author's words"}</span>}
                </li>
              ))}
            </ul>
          </section>
        ))}
      </details>
      <details className={styles.more} ref={evidence}>
        <summary data-chevron="">The evidence it was given ({count(explanation.evidence.length, "item")})</summary>
        <p className={styles.note}>What the model read, each item under the name its sentences cite and the id the model knew it by, with where Aviary read it. Author text is set in the author&apos;s style and is not verified.</p>
        <div className={styles.evidence} role="list" aria-label="The evidence it was given">
          {explanation.evidence.map((e) => (
            <div key={e.id} id={evidenceRowId(e.id)} role="listitem" tabIndex={-1} className={styles.row} data-marked={marked === e.id || undefined}>
              <code className={styles.id}>{e.id}</code>
              <span className={styles.rowLabel}>
                {e.label}
                {names.get(e.id)?.nth ? ` (${names.get(e.id)!.nth})` : ""}
              </span>
              <span className={styles.value}>
                {e.author ? <AuthorText>{e.value}</AuthorText> : e.value}
                <span className={styles.source}>{e.source}</span>
              </span>
            </div>
          ))}
        </div>
      </details>
      <ReportWrong explanationKey={explanation.key} />
    </>
  );
}

function Sentences({ items, className, chips }: { items: ExplanationSentence[]; className: string | undefined; chips: (ids: readonly string[]) => ReactNode }) {
  return (
    <ul className={className}>
      {items.map((s, i) => (
        <li key={i}>
          <AiText>{s.text}</AiText> {chips(s.evidence)}
        </li>
      ))}
    </ul>
  );
}

/**
 * A sentence's citations, in brackets after it: each names the item it cites and shows its row
 * (#400, PIPESCOPE-328). Plain, in Aviary's sans: the names are the evidence list's, not the AI's.
 */
function Citations({ items, onShow }: { items: readonly { id: string; name: string }[]; onShow: (id: string) => void }) {
  if (!items.length) return null;
  return (
    <span className={styles.citations}>
      {items.map(({ id, name }, i) => (
        <span key={id}>
          {i > 0 && "; "}
          {/* The brackets held to the first and last names: a button breaks the line like a word, so "(" could end a line alone. */}
          <span className={styles.held}>
            {i === 0 && "("}
            <button type="button" className={styles.citation} aria-controls={evidenceRowId(id)} aria-label={`Show the evidence: ${name}`} onClick={() => onShow(id)}>
              <span>{name}</span>
            </button>
            {i === items.length - 1 && ")"}
          </span>
        </span>
      ))}
    </span>
  );
}
