import Link from "next/link";
import { FOR_METALLEGBOB, WELCOME } from "@/content/guide";
import { RichText } from "./RichText";
import styles from "./Welcome.module.css";

/**
 * The welcome above the feed on the home page (#233; docs/spec/pipescope-screens.md, "Welcome and
 * guide"; PIPESCOPE-189): the page's heading, what Aviary and Pipeline are, who it is for, why it is
 * safe to try, one first step, the guide, and the note for MetalLegBob and his peers. Every word is
 * the content module's (src/content/guide.ts).
 */
export function Welcome() {
  return (
    <section className={styles.welcome} aria-labelledby="welcome">
      <div className={styles.intro}>
        <h1 id="welcome" className={styles.heading}>
          {WELCOME.heading}
        </h1>
        <p className={styles.what}>
          <RichText runs={WELCOME.what} />
        </p>
        <p>
          <RichText runs={WELCOME.pipeline} />
        </p>
        <p className={styles.quiet}>{WELCOME.explainer}</p>
        <div className={styles.start}>
          <Link href={WELCOME.firstStep.href} className={styles.firstStep} data-first-step="">
            {WELCOME.firstStep.label}
          </Link>
          <p className={styles.quiet}>
            {WELCOME.firstStepNote} {WELCOME.orBrowse}
          </p>
        </div>
      </div>
      <div className={styles.side}>
        <section aria-labelledby="welcome-who" className={styles.part}>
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
        <section aria-labelledby="welcome-safe" className={styles.part}>
          <h2 id="welcome-safe" className={styles.partHeading}>
            {WELCOME.safetyHeading}
          </h2>
          <ul className={styles.list}>
            {WELCOME.safety.map(({ title, text }) => (
              <li key={title}>
                <strong>{title}</strong> {text}
              </li>
            ))}
          </ul>
        </section>
      </div>
      <p className={styles.note}>
        <RichText runs={FOR_METALLEGBOB.short} />
      </p>
    </section>
  );
}
