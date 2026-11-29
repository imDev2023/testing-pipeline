import Link from "next/link";
import { WALLETS } from "@/content/devnet-help";
import { CANARY_OUTCOMES, FOR_METALLEGBOB, GUIDE, GUIDE_STEPS, QUESTIONS, TERMS, type GuideStep } from "@/content/guide";
import { GUIDE_SHOTS } from "@/content/guide-shots";
import { Outcome } from "../canary/Outcome";
import { RichText } from "./RichText";
import styles from "./Guide.module.css";

const PARTS = [
  { id: "words", title: GUIDE.wordsHeading },
  { id: "questions", title: GUIDE.questionsHeading },
  { id: "for-metallegbob", title: FOR_METALLEGBOB.heading },
];

/**
 * The how-to guide (#233; docs/spec/pipescope-screens.md, "Welcome and guide"; PIPESCOPE-190): its
 * contents; seven steps, each naming the page it happens on with a link, its words and that page's
 * screenshot in the reader's theme (PIPESCOPE-191); the words a newcomer meets; their questions; and
 * the note for MetalLegBob and his peers. Every word is the content module's (src/content/guide.ts).
 */
export function Guide() {
  return (
    <article className={styles.page}>
      <header className={styles.head}>
        <h1>{GUIDE.heading}</h1>
        <p className={styles.lede}>{GUIDE.lede}</p>
        <nav aria-label={GUIDE.contentsLabel} className={styles.contents}>
          <ol className={styles.contentsSteps}>
            {GUIDE_STEPS.map((step) => (
              <li key={step.id}>
                <a href={`#${step.id}`}>{step.title}</a>
              </li>
            ))}
          </ol>
          <ul className={styles.contentsParts}>
            {PARTS.map((part) => (
              <li key={part.id}>
                <a href={`#${part.id}`}>{part.title}</a>
              </li>
            ))}
          </ul>
        </nav>
      </header>

      <ol className={styles.steps}>
        {GUIDE_STEPS.map((step, i) => (
          <Step key={step.id} step={step} number={i + 1} />
        ))}
      </ol>

      <section id="words" className={styles.part} aria-labelledby="words-title">
        <h2 id="words-title">{GUIDE.wordsHeading}</h2>
        <dl className={styles.terms}>
          {TERMS.map(({ term, means }) => (
            <div key={term}>
              <dt>{term}</dt>
              <dd>{means}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section id="questions" className={styles.part} aria-labelledby="questions-title">
        <h2 id="questions-title">{GUIDE.questionsHeading}</h2>
        <div className={styles.questions}>
          {QUESTIONS.map(({ question, answer }) => (
            <div key={question}>
              <h3>{question}</h3>
              <p>
                <RichText runs={answer} />
              </p>
            </div>
          ))}
        </div>
      </section>

      <section id="for-metallegbob" className={styles.note} aria-labelledby="for-metallegbob-title">
        <h2 id="for-metallegbob-title">{FOR_METALLEGBOB.heading}</h2>
        {FOR_METALLEGBOB.long.map((runs, i) => (
          <p key={i}>
            <RichText runs={runs} />
          </p>
        ))}
      </section>
    </article>
  );
}

function Step({ step, number }: { step: GuideStep; number: number }) {
  return (
    <li id={step.id} className={step.shot.wide ? `${styles.step} ${styles.stepWide}` : styles.step} data-guide-step="" aria-labelledby={`${step.id}-title`}>
      <div className={styles.words}>
        <h2 id={`${step.id}-title`} className={styles.title}>
          <span className={styles.number} aria-hidden="true">
            {number}
          </span>
          <span>{step.title}</span>
        </h2>
        <p className={styles.on}>
          {GUIDE.onLabel}{" "}
          {step.pages.map((page, i) => (
            <span key={page.href}>
              {i > 0 && ", "}
              <Link href={page.href}>{page.label}</Link>
            </span>
          ))}
        </p>
        {step.intro.map((runs, i) => (
          <p key={i}>
            <RichText runs={runs} />
          </p>
        ))}
        {step.shows === "wallets" && <Wallets />}
        {step.shows === "outcomes" && <Outcomes />}
        {step.actions && (
          <ol className={styles.actions}>
            {step.actions.map((runs, i) => (
              <li key={i}>
                <RichText runs={runs} />
              </li>
            ))}
          </ol>
        )}
        {step.outro?.map((runs, i) => (
          <p key={i}>
            <RichText runs={runs} />
          </p>
        ))}
      </div>
      <Shots step={step} />
    </li>
  );
}

/**
 * The step's screenshot, and under it its example when it has one (#245): the step's own picture
 * first, then the captioned example of what the first does not show.
 */
function Shots({ step }: { step: GuideStep }) {
  const { example } = step.shot;
  if (!example) return <Shot id={step.id} alt={step.shot.alt} />;
  return (
    <div className={styles.shots}>
      <Shot id={step.id} alt={step.shot.alt} />
      <Shot id={example.id} alt={example.alt} caption={example.caption} />
    </div>
  );
}

/**
 * A screenshot, as two images, one a theme: the stylesheet shows the one of the theme the page is in,
 * and a browser fetches only the one it shows, since both load lazily. Each is drawn at its recorded
 * size (src/content/guide-shots.ts), so it never moves the page as it loads, and links to its file at
 * full size.
 */
function Shot({ id, alt, caption }: { id: string; alt: string; caption?: string }) {
  const sizes = GUIDE_SHOTS[id];
  if (!sizes) return null;
  return (
    <figure className={styles.figure}>
      {caption && <figcaption className={styles.caption}>{caption}</figcaption>}
      {(["light", "dark"] as const).map((theme) => {
        const src = `/guide/${id}-${theme}.webp`;
        return (
          // Each opens its file at full size, which a phone, drawing it small, can then zoom.
          <a key={theme} href={src} className={styles.shotLink} data-theme-shot={theme}>
            {/* A plain <img>: the file is Aviary's own and already sized, so Next's image optimiser has nothing to add. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              className={styles.shot}
              src={src}
              width={sizes[theme].width}
              height={sizes[theme].height}
              alt={alt}
              loading="lazy"
              decoding="async"
            />
          </a>
        );
      })}
    </figure>
  );
}

/** Devnet help's steps for each wallet (src/content/devnet-help.ts), shown here as they are there. */
function Wallets() {
  return (
    <div className={styles.wallets}>
      {WALLETS.map((wallet) => (
        <div key={wallet.name} className={styles.wallet}>
          <h3>{wallet.name}</h3>
          <ol>
            {wallet.steps.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ol>
        </div>
      ))}
    </div>
  );
}

/** Canary's five outcomes, each drawn as the pages draw it, with what it means. */
function Outcomes() {
  return (
    <dl className={styles.outcomes}>
      {CANARY_OUTCOMES.map(({ outcome, means }) => (
        <div key={outcome}>
          <dt>
            <Outcome outcome={outcome} />
          </dt>
          <dd>{means}</dd>
        </div>
      ))}
    </dl>
  );
}
