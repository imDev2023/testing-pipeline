// The single-use AMM offering page (#339; docs/spec/single-use-amm.md, "The offering" and "In Aviary";
// SINGLE-13), in the card system of the plain pages: what a single-use AMM is, what the generator gives
// and what is checked across the first row, the three rule sets across the page, then the terms, how
// to ask and the decisions it rests on. Every word is src/content/singleUse.ts's; it reads nothing.
import Link from "next/link";
import page from "@/components/Page.module.css";
import { PageHead } from "@/components/PageHead";
import { StaticPanel } from "@/components/Panel";
import { RichText } from "@/components/welcome/RichText";
import { inRepository, RULE_SETS_WORDS, SINGLE_USE_TEXT as TEXT } from "@/content/singleUse";
import { ROUTES } from "@/routes";
import styles from "./SingleUsePage.module.css";

export function SingleUsePage() {
  return (
    <article className={page.page}>
      <PageHead title={TEXT.title} lead={TEXT.lead} />
      <div className={`${page.grid} ${page.even}`}>
        <StaticPanel title={TEXT.what.heading}>
          <ul className={page.list}>
            {TEXT.what.lines.map((line, i) => (
              <li key={i}>
                <RichText runs={line} />
              </li>
            ))}
          </ul>
        </StaticPanel>

        <StaticPanel title={TEXT.generator.heading}>
          <p>{TEXT.generator.lead}</p>
          <ul className={page.list}>
            {TEXT.generator.lines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </StaticPanel>

        <StaticPanel title={TEXT.checked.heading}>
          <ul className={page.list}>
            {TEXT.checked.lines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </StaticPanel>

        <div className={page.wide}>
          <StaticPanel title={TEXT.ruleSets.heading}>
            <p className={styles.measure}>{TEXT.ruleSets.lead}</p>
            <div className={styles.ruleSets}>
              {RULE_SETS_WORDS.map((set) => (
                <section key={set.rules} className={styles.ruleSet} aria-labelledby={`rules-${set.rules}`} data-rule-set={set.rules}>
                  <h3 id={`rules-${set.rules}`}>
                    <code>{set.rules}</code>
                  </h3>
                  <dl className={styles.facts}>
                    <div>
                      <dt>{TEXT.ruleSets.fits}</dt>
                      <dd>{set.fits}</dd>
                    </div>
                    <div>
                      <dt>{TEXT.ruleSets.pricing}</dt>
                      <dd>{set.pricing}</dd>
                    </div>
                    <div>
                      <dt>{TEXT.ruleSets.rules}</dt>
                      <dd>{set.refuses}</dd>
                    </div>
                  </dl>
                  <ul className={styles.links}>
                    <li>
                      <a className={styles.example} href={inRepository(set.example)}>
                        {TEXT.ruleSets.example(set.rules)}
                      </a>
                    </li>
                    {set.devnet && (
                      <>
                        <li>
                          <Link className={styles.example} href={ROUTES.strategy(set.devnet.strategy)}>
                            {TEXT.ruleSets.strategyPage}
                          </Link>
                        </li>
                        <li>
                          <Link className={styles.example} href={ROUTES.market(set.devnet.market)}>
                            {TEXT.ruleSets.demoMarket}
                          </Link>
                        </li>
                      </>
                    )}
                  </ul>
                </section>
              ))}
            </div>
          </StaticPanel>
        </div>

        <StaticPanel title={TEXT.terms.heading}>
          <p>{TEXT.terms.gets}</p>
          <ul className={page.list}>
            {TEXT.terms.lines.map((line, i) => (
              <li key={i}>
                <RichText runs={line} />
              </li>
            ))}
          </ul>
          <p>{TEXT.terms.keys}</p>
          <p className={styles.price}>{TEXT.terms.price}</p>
        </StaticPanel>

        <StaticPanel title={TEXT.ask.heading}>
          <p>{TEXT.ask.lead}</p>
          <ul className={page.list}>
            {TEXT.ask.asks.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <p>
            <a className={styles.contactLink} href={TEXT.ask.contact.href} target="_blank" rel="noopener">
              {TEXT.ask.contact.text}
            </a>
          </p>
        </StaticPanel>

        <StaticPanel title={TEXT.decisions.heading} id="decisions">
          <div className={styles.decisions}>
            {TEXT.decisions.lines.map((line, i) => (
              <p key={i}>
                <RichText runs={line} />
              </p>
            ))}
          </div>
        </StaticPanel>
      </div>
    </article>
  );
}
