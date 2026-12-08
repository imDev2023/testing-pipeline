// The guide to choosing a strategy (#266; docs/spec/pipescope-screens.md, "Choosing a strategy"): its
// contents; the questions that lead a reader to the strategies that fit a goal; the comparison, one row
// for each strategy the feed lists; and a section for each, at the anchor the strategy page and Create
// market link to. Every word is a content module's (src/content/strategyGuide.ts and the cards in
// src/content/strategyCards.ts); who can upgrade a strategy, what Canary measured and the fees Pipeline
// and Aviary take are the reads the page is given, so no figure is written into the copy. Strategies
// keep the feed's order: nothing here is ranked.
import Link from "next/link";
import { aviaryStrategyName } from "terminal-api/config";
import type { Fees, Strategy } from "terminal-api/contract";
import { SINGLE_USE_TEXT } from "@/content/singleUse";
import { cardFor, type Card } from "@/content/strategyCards";
import { GUIDE_QUESTIONS, guideAnchor, guideEntryFor, STRATEGY_GUIDE_TEXT as TEXT, type GuideEntry } from "@/content/strategyGuide";
import { formatPercentRange } from "@/format";
import { PRODUCT_PANELS } from "@/products/registry";
import { ROUTES } from "@/routes";
import { formatBps } from "@/trade";
import { ShortAddress } from "../ShortAddress";
import { canaryLine, whoseWords } from "../strategy/StrategyCard";
import table from "../Table.module.css";
import { AuthorText } from "../Voice";
import styles from "./StrategyGuide.module.css";

/** The line under the notes that leads to the single-use AMM offering (#339, SINGLE-13), in the offering's own words. */
const OFFERING = SINGLE_USE_TEXT.links;

type Props = { strategies: readonly Strategy[]; fees: Fees };

/** Whether the guide has a name for a strategy, from its metadata, a published source or its entry, beyond its address. */
const hasName = (strategy: Strategy, entry: GuideEntry | null) => Boolean(strategy.name || aviaryStrategyName(strategy.program) || entry?.name);

/** A strategy as the guide names it: its metadata's name in the author's style, the name a published source gives it, or Aviary's description of it. */
function Name({ strategy, entry }: { strategy: Strategy; entry: GuideEntry | null }) {
  if (strategy.name) return <AuthorText>{strategy.name}</AuthorText>;
  const named = aviaryStrategyName(strategy.program) ?? entry?.name;
  if (named) return <>{named.charAt(0).toUpperCase() + named.slice(1)}</>;
  return (
    <>
      Strategy <ShortAddress address={strategy.program} />
    </>
  );
}

/** Who can upgrade the strategy's program, as read. */
function Upgrade({ strategy }: { strategy: Strategy }) {
  if (strategy.upgrade_authority)
    return (
      <>
        Upgradeable by <ShortAddress address={strategy.upgrade_authority} />
      </>
    );
  if (strategy.flags.includes("frozen")) return <>Frozen: nobody can replace its code</>;
  return <>Who can upgrade it is not read yet</>;
}

/**
 * What Canary's latest run measured across the strategy's markets, in a few words for the comparison:
 * the round trip's range, which is of the markets that trade, and how many cannot be traded, said once.
 */
export function canaryMeasured(canary: Strategy["canary"]): string {
  if (!canary) return "Not run on its current version yet.";
  const { markets, stranded, ordinary } = canary;
  const its = markets === 1 ? "its one market" : `its ${markets} markets`;
  if (!ordinary) {
    if (stranded === markets) return markets === 1 ? "Its one market cannot be traded." : `None of ${its} can be traded.`;
    const none = markets === 1 ? "Its one market does not trade." : `None of ${its} trades.`;
    return stranded > 0 ? `${none} ${stranded} of them cannot be traded.` : none;
  }
  const { min_ppm, max_ppm, amount_words } = ordinary;
  const buy = amount_words.endsWith(" SOL") ? `a ${amount_words} buy` : `a buy of ${amount_words}`;
  const range = `On the markets that trade, ${buy} sold straight back returned ${formatPercentRange(min_ppm, max_ppm)}.`;
  return stranded > 0 ? `${range} ${stranded} of ${its} cannot be traded.` : range;
}

/** Whether Aviary's trade box fixes only what goes in on this strategy's markets, or what comes out too where a pool takes it. */
const exactWords = (program: string) => (PRODUCT_PANELS[program]?.exactOutWords ? TEXT.exactOut : TEXT.exactInOnly);

/** An instruction's name, which may break after each underscore and nowhere else. */
function InstructionName({ name }: { name: string }) {
  const parts = name.split("_");
  return (
    <>
      {parts.map((part, i) => (
        <span key={i}>
          {part}
          {i < parts.length - 1 && (
            <>
              _<wbr />
            </>
          )}
        </span>
      ))}
    </>
  );
}

function ActionNames({ entry }: { entry: GuideEntry | null }) {
  if (!entry) return <>{TEXT.notRead}</>;
  if (entry.actions.length === 0) return <>{TEXT.noActions}</>;
  return (
    <ul className={styles.names}>
      {entry.actions.map((a) => (
        <li key={a.name}>
          <code>
            <InstructionName name={a.name} />
          </code>
          {a.keeper && <span className={styles.keeper}>keeper job</span>}
        </li>
      ))}
    </ul>
  );
}

function Questions({ listed }: { listed: ReadonlyMap<string, Strategy> }) {
  return (
    <section id="when-to-use-which" className={styles.part} aria-labelledby="when-to-use-which-title">
      <h2 id="when-to-use-which-title">{TEXT.questionsHeading}</h2>
      <p className={styles.lede}>{TEXT.questionsLede}</p>
      <div className={styles.questions}>
        {GUIDE_QUESTIONS.map((q) => {
          const fits = q.fits.filter((f) => listed.has(f.program));
          if (fits.length === 0) return null;
          return (
            <section key={q.id} id={q.id} className={styles.question} aria-labelledby={`${q.id}-title`}>
              <h3 id={`${q.id}-title`}>{q.question}</h3>
              <ul className={styles.fits} aria-label={TEXT.fitsLabel}>
                {fits.map((f) => (
                  <li key={f.program}>
                    <a href={`#${guideAnchor(f.program)}`} className={styles.fit}>
                      <Name strategy={listed.get(f.program)!} entry={guideEntryFor(f.program)} />
                    </a>
                    <span className={styles.why}>{f.why}</span>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </section>
  );
}

const COLUMNS = ["strategy", "fees", "liquidity", "changes", "upgrade", "exact", "actions", "canary"] as const;

function Comparison({ strategies }: { strategies: readonly Strategy[] }) {
  return (
    <section id="side-by-side" className={styles.part} aria-labelledby="side-by-side-title">
      <h2 id="side-by-side-title">{TEXT.compareHeading}</h2>
      <p className={styles.lede}>{TEXT.compareLede}</p>
      <div className={`${table.frame} ${styles.compareFrame}`}>
        <table className={`${table.table} ${styles.compare}`}>
          <caption className={table.caption}>{TEXT.compareCaption}</caption>
          <thead>
            <tr>
              {COLUMNS.map((key) => (
                <th key={key} scope="col">
                  {TEXT.columns[key]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {strategies.map((strategy) => {
              const entry = guideEntryFor(strategy.program);
              const cells: Record<(typeof COLUMNS)[number], React.ReactNode> = {
                // Its short address under its name, as Create market lists a strategy without a name of its own (#266's newcomer test).
                strategy: (
                  <span className={styles.who}>
                    <a href={`#${guideAnchor(strategy.program)}`}>
                      <Name strategy={strategy} entry={entry} />
                    </a>
                    {hasName(strategy, entry) && (
                      <>
                        {" "}
                        <ShortAddress address={strategy.program} />
                      </>
                    )}
                  </span>
                ),
                fees: entry?.compare.fees ?? TEXT.notRead,
                liquidity: entry?.compare.liquidity ?? TEXT.notRead,
                changes: entry?.compare.changes ?? TEXT.notRead,
                upgrade: <Upgrade strategy={strategy} />,
                exact: exactWords(strategy.program),
                actions: <ActionNames entry={entry} />,
                canary: canaryMeasured(strategy.canary),
              };
              return (
                <tr key={strategy.program} data-program={strategy.program} data-guide={entry ? "own" : "generic"}>
                  {COLUMNS.map((key) =>
                    key === "strategy" ? (
                      <th key={key} scope="row" data-label={TEXT.columns[key]}>
                        {cells[key]}
                      </th>
                    ) : (
                      // One element a cell, so its value stays beside its label when the table becomes blocks on a phone.
                      <td key={key} data-label={TEXT.columns[key]}>
                        <div>{cells[key]}</div>
                      </td>
                    ),
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Lines({ lines }: { lines: readonly React.ReactNode[] }) {
  return (
    <ul className={styles.lines}>
      {lines.map((line, i) => (
        <li key={i}>{line}</li>
      ))}
    </ul>
  );
}

/** A list of steps, numbered when there is more than one. */
function Steps({ steps }: { steps: readonly string[] }) {
  if (steps.length === 1) return <p className={styles.step}>{steps[0]}</p>;
  return (
    <ol className={styles.lines}>
      {steps.map((step) => (
        <li key={step}>{step}</li>
      ))}
    </ol>
  );
}

function Part({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className={styles.block}>
      <h3>{title}</h3>
      {children}
    </div>
  );
}

function Section({ strategy, fees }: { strategy: Strategy; fees: Fees }) {
  const entry = guideEntryFor(strategy.program);
  const card: Card = cardFor(strategy.program);
  const told = card.kind === "generic" ? null : card;
  const anchor = guideAnchor(strategy.program);
  const paidIn = fees.fee_mints.map((m) => m.symbol).join(" or ");
  return (
    <section id={anchor} className={styles.strategy} aria-labelledby={`${anchor}-title`} data-guide={entry ? "own" : "generic"}>
      <header className={styles.strategyHead}>
        <h3 id={`${anchor}-title`} className={styles.strategyName}>
          <Name strategy={strategy} entry={entry} />
        </h3>
        <p className={styles.meta}>
          {hasName(strategy, entry) && <ShortAddress address={strategy.program} />} <Link href={ROUTES.strategy(strategy.program)}>{TEXT.strategyPage}</Link>
          {strategy.create_form && <Link href={ROUTES.createWith(strategy.program)}>{TEXT.createIt}</Link>}
        </p>
        <p className={styles.whose}>{card.kind === "theirs" ? TEXT.theirs(card.title, card.checked) : whoseWords(card)}</p>
        {told && <p className={styles.summary}>{told.summary}</p>}
      </header>
      <div className={styles.blocks}>
        {told && (
          <Part title={TEXT.parts.works}>
            <Lines lines={told.does} />
          </Part>
        )}
        <Part title={TEXT.parts.create}>
          <Steps steps={entry?.create ?? TEXT.generic.create} />
        </Part>
        <Part title={TEXT.parts.trade}>
          <Lines lines={[...(entry?.trade ?? TEXT.generic.trade), exactWords(strategy.program)]} />
        </Part>
        <Part title={TEXT.parts.actions}>
          {entry && entry.actions.length > 0 ? (
            <ul className={styles.lines}>
              {entry.actions.map((a) => (
                <li key={a.name}>
                  <code>
                    <InstructionName name={a.name} />
                  </code>
                  : {a.what}
                  {a.keeper && ` ${TEXT.keeperRuns}`}
                </li>
              ))}
            </ul>
          ) : (
            <p>{entry ? TEXT.noActions : TEXT.notRead}</p>
          )}
        </Part>
        <Part title={TEXT.parts.costs}>
          <Lines lines={[TEXT.costs.pipeline(formatBps(fees.pipeline_fee_bps)), TEXT.costs.aviary(formatBps(fees.integrator_fee_bps), paidIn), entry?.compare.fees ?? TEXT.generic.fees, TEXT.costs.network]} />
        </Part>
        <Part title={TEXT.parts.change}>
          <Lines
            lines={[
              <>
                <Upgrade strategy={strategy} />.
              </>,
              ...(told?.change ?? []),
            ]}
          />
        </Part>
        {told && (
          <Part title={TEXT.parts.watch}>
            <Lines lines={told.watch} />
          </Part>
        )}
        <Part title={TEXT.parts.canary}>
          <p>
            {canaryLine(strategy.canary)} {TEXT.canaryDetects}
          </p>
        </Part>
      </div>
    </section>
  );
}

export function StrategyGuide({ strategies, fees }: Props) {
  const listed = new Map(strategies.map((s) => [s.program, s]));
  return (
    <article className={styles.page}>
      <header className={styles.head}>
        <h1>{TEXT.heading}</h1>
        <p className={styles.lede}>{TEXT.lede}</p>
        <ul className={styles.notes}>
          {TEXT.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
        <p className={styles.offering}>
          {OFFERING.guideLead} <Link href={ROUTES.singleUse}>{OFFERING.guide}</Link> {OFFERING.guideTail}
        </p>
        <nav aria-label={TEXT.contentsLabel} className={styles.contents}>
          <ul>
            <li>
              <a href="#when-to-use-which">{TEXT.questionsHeading}</a>
            </li>
            <li>
              <a href="#side-by-side">{TEXT.compareHeading}</a>
            </li>
            <li>
              <a href="#each-strategy">{TEXT.strategiesHeading}</a>
            </li>
          </ul>
        </nav>
      </header>
      <Questions listed={listed} />
      <Comparison strategies={strategies} />
      <section id="each-strategy" className={styles.part} aria-labelledby="each-strategy-title">
        <h2 id="each-strategy-title">{TEXT.strategiesHeading}</h2>
        {strategies.map((strategy) => (
          <Section key={strategy.program} strategy={strategy} fees={fees} />
        ))}
      </section>
    </article>
  );
}
