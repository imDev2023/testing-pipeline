// "What Canary saw", the facts panel's first part on a market page (docs/spec/pipescope-screens.md,
// Explanation, actions and facts; PIPESCOPE-17, PIPESCOPE-66, PIPESCOPE-67; #125): Canary's mark in
// canary yellow beside its heading, its opening sentence, then the fails, open, then the warns, then
// what was not run with like reasons folded into one line, and last, behind a disclosure, the checks
// that passed and what Canary only noted. Each result is its outcome, its plain name and the sentence
// code wrote for it; opened, a row per size, wait, wallet or buyer with its bar in ink, each refusal
// with who refused and the error, and a last line naming the check, the run and the strategy version;
// then how organic the market's trading looks, counted from Aviary's indexed trades (#307); and last,
// in a part of its own headed If an authority acts, what Canary saw when it acted as the wallets that
// hold a power over the market (CANARY-72, #355), which says what happens if a power is used and is
// counted in nothing above it. Every word is the API's (./canaryView in terminal-api), so the page and
// the bot say the same.
import type { CanaryRefusal, CanaryResult, CanaryResults } from "terminal-api/contract";
import { formatDate, formatPercentPpm } from "@/format";
import { CANARY_ANCHOR } from "@/routes";
import { ScrollWhenTargeted } from "../ScrollWhenTargeted";
import { MintLabel, mintLabelOf, type NamedMint } from "../MintLabel";
import { ShortAddress } from "../ShortAddress";
import { CanaryMark, Outcome } from "./Outcome";
import { CanarySentence } from "./CanarySentence";
import { CodeText } from "./CodeText";
import { OrganicTradingSection } from "./OrganicTrading";
import { asItIs, ifAnAuthorityActs, publishesNoUsableIdl } from "./authorityPart";
import styles from "./CanarySaw.module.css";

/** Canary's heading, with its mark: the one place on a page besides the trade box's notice where canary yellow appears. */
export function CanaryHeading({ level = 3, children }: { level?: 2 | 3; children: string }) {
  const Tag = level === 2 ? "h2" : "h3";
  return (
    <Tag className={level === 2 ? `${styles.heading} ${styles.panelHeading}` : styles.heading}>
      <CanaryMark />
      {children}
    </Tag>
  );
}

export function CanarySaw({ canary, mints }: { canary: CanaryResults; mints: readonly NamedMint[] }) {
  const { summary, results } = canary;
  return (
    <section id={CANARY_ANCHOR} className={styles.saw} aria-label="What Canary saw">
      {/* The facts panel draws this only once its own read has landed, after the browser looked for the anchor. */}
      <ScrollWhenTargeted anchor={CANARY_ANCHOR} />
      <CanaryHeading>What Canary saw</CanaryHeading>
      {!summary ? (
        <p className={styles.about}>{canary.upgrade ? "Tests for this version are pending. Canary runs every market of a new version once the version is recorded, and its results will be here." : "Canary has not run on this market yet."}</p>
      ) : (
        <>
          <p className={styles.about}>
            Canary traded a private copy of this market on {formatDate(new Date(summary.run_at))}, as a trader would, and recorded what happened. It detects; it cannot prove a market safe, and a result is no promise about a later
            trade or a later version.
          </p>
          <Results results={asItIs(results)} mints={mints} />
        </>
      )}
      <OrganicTradingSection organic={canary.organic_trading} absent={canary.organic_trading_absent} mints={mints} />
      {summary && <IfAnAuthorityActs results={results} mints={mints} />}
    </section>
  );
}

/**
 * The If an authority acts part (CANARY-72): `authority_acts` and `token_authorities`, each as any
 * other result, in the API's order, under a sentence saying what they are; and when Canary had no IDL
 * of the strategy it could use, that it could not call the strategy's own instructions, beside the
 * list `custom_instructions` gives of them. Nothing when the market has neither result.
 */
function IfAnAuthorityActs({ results, mints }: { results: readonly CanaryResult[]; mints: readonly NamedMint[] }) {
  const part = results.filter((r) => ifAnAuthorityActs(r.check));
  if (!part.length) return null;
  const listed = results.find((r) => r.check === "custom_instructions");
  return (
    <section className={styles.part} aria-labelledby="if-an-authority-acts">
      <h3 id="if-an-authority-acts" className={styles.partHeading}>
        If an authority acts
      </h3>
      <p className={styles.partAbout}>
        Canary acted as the wallets that hold a power over this market, then traded again. These results say what happens if a power is used, not how the market is now, and count in none of the results above.
      </p>
      <div className={styles.results}>
        {part.map((r) => (
          <div key={r.check}>
            <Result result={r} mints={mints} />
            {publishesNoUsableIdl(r) && (
              <p className={styles.noIdl} data-no-idl="">
                <span>
                  Canary could not call this strategy&apos;s own instructions, because it publishes no IDL Canary can use.
                  {listed && (
                    <>
                      {" "}
                      <CanarySentence mints={mints}>{listed.reason}</CanarySentence>
                    </>
                  )}
                </span>
              </p>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

function Results({ results, mints }: { results: readonly CanaryResult[]; mints: readonly NamedMint[] }) {
  const fails = results.filter((r) => r.outcome === "fail");
  const warns = results.filter((r) => r.outcome === "warn");
  const rest = results.filter((r) => r.outcome === "pass" || r.outcome === "noted");
  // What was not run, folded by its reason, in the order the first of each appears.
  const notRun = new Map<string, CanaryResult[]>();
  for (const r of results.filter((r) => r.outcome === "not run")) notRun.set(r.reason, [...(notRun.get(r.reason) ?? []), r]);
  return (
    <div className={styles.results}>
      {fails.map((r) => (
        <Result key={r.check} result={r} mints={mints} open />
      ))}
      {warns.map((r) => (
        <Result key={r.check} result={r} mints={mints} />
      ))}
      {[...notRun].map(([reason, list]) =>
        list.length === 1 ? (
          <Result key={reason} result={list[0]!} mints={mints} />
        ) : (
          <div key={reason} className={styles.folded} data-not-run={reason}>
            <span className={styles.outcomeCell}>
              <Outcome outcome="not run" />
            </span>
            <span className={styles.body}>
              <span className={styles.name}>{list.map((r) => r.name).join(", ")}</span>
              <span className={styles.reason}>
                <CanarySentence mints={mints}>{reason}</CanarySentence>
              </span>
            </span>
          </div>
        ),
      )}
      {rest.length > 0 && (
        <details className={styles.more}>
          <summary>The checks that passed, and what Canary only noted</summary>
          {rest.map((r) => (
            <Result key={r.check} result={r} mints={mints} />
          ))}
        </details>
      )}
    </div>
  );
}

function Result({ result: r, mints, open = false }: { result: CanaryResult; mints: readonly NamedMint[]; open?: boolean }) {
  return (
    <details className={styles.result} open={open} data-check={r.check} {...(r.outcome === "not run" ? { "data-not-run": r.reason } : {})}>
      <summary>
        <span className={styles.outcomeCell}>
          <Outcome outcome={r.outcome} />
        </span>
        <span className={styles.body}>
          <span className={styles.name}>{r.name}</span>
          <span className={styles.reason}>
            <CanarySentence mints={mints}>{r.reason}</CanarySentence>
          </span>
        </span>
      </summary>
      <div className={styles.detail}>
        {r.steps.map((group, i) => (
          <Steps key={i} group={group} mints={mints} pairs={r.steps.length} />
        ))}
        {r.refusals.map((refusal, i) => (
          <Refusal key={i} refusal={refusal} />
        ))}
        {r.quote && (
          <p className={styles.quote}>
            In {r.quote.by}&apos;s own words:{" "}
            <code>
              {r.quote.title ? `${r.quote.title}: ` : ""}
              {r.quote.text}
            </code>
          </p>
        )}
        <p className={styles.meta}>
          <CodeText>{r.about}</CodeText> {r.ran}
        </p>
      </div>
    </details>
  );
}

/** A row per step, as its label, a bar in ink and what came back: the chart and its own table. */
function Steps({ group, mints, pairs }: { group: CanaryResult["steps"][number]; mints: readonly NamedMint[]; pairs: number }) {
  const against = group.pair === null ? undefined : mints[group.pair];
  return (
    <table className={styles.bars}>
      {pairs > 1 && against && (
        <caption>
          {/* Named as the rest of the page names it: a Counterflow market's BEAR as "Short X" (#259). */}
          Against <MintLabel {...mintLabelOf({ mints }, against.mint)} />
        </caption>
      )}
      <tbody>
        {group.steps.map((step, i) => (
          <tr key={i} data-state={step.state}>
            <th scope="row">
              {/* A label can name a mint or a wallet by its address, as a sentence does (#259). */}
              <CanarySentence mints={mints}>{step.label}</CanarySentence>
            </th>
            <td className={styles.barCell}>
              <span className={step.state === "back" ? styles.track : `${styles.track} ${styles.hatched}`}>
                {step.return_ppm !== null && <span className={styles.fill} style={{ width: `${Math.max(0, Math.min(100, step.return_ppm / 10_000))}%` }} />}
              </span>
            </td>
            <td className={step.state === "back" ? styles.value : `${styles.value} ${styles.stuck}`}>
              {step.state === "back"
                ? step.return_ppm === null
                  ? "sold back"
                  : `${formatPercentPpm(step.return_ppm)} back`
                : step.state === "stuck"
                  ? "could not sell back"
                  : step.state === "not bought"
                    ? "could not be bought"
                    : "did not round-trip"}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Who refused a step, the error's name, number and message, and where it was raised. */
function Refusal({ refusal: f }: { refusal: CanaryRefusal }) {
  const error = f.name ? `${f.name}${f.number === null ? "" : ` (${f.number})`}${f.message ? `: ${f.message}` : ""}` : (f.raw ?? (f.number === null ? "unknown" : `error ${f.number}`));
  return (
    <dl className={styles.refusal}>
      <div>
        <dt>Refused by</dt>
        <dd>
          {f.by}
          {f.program && (
            <>
              , program <ShortAddress address={f.program} />
            </>
          )}
        </dd>
      </div>
      <div>
        <dt>Its error</dt>
        <dd>
          <code>{error}</code>
        </dd>
      </div>
      {(f.stage || f.origin) && (
        <div>
          <dt>Where</dt>
          <dd>{[f.stage && `At ${f.stage}`, f.origin].filter(Boolean).join(", ")}</dd>
        </div>
      )}
    </dl>
  );
}
