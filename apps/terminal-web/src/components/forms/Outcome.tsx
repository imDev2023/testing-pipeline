import styles from "./Forms.module.css";

/**
 * An outcome as its word beside its ink shape (docs/spec/pipescope-screens.md, Canary outcomes): a ring
 * for a pass, a ring with its lower half filled for a warn, a dashed ring for a form closed on this
 * market (#250); the shape is never shown without the word, and neither is ever coloured.
 */
export function Outcome({ outcome }: { outcome: "pass" | "warn" | "closed" }) {
  return (
    <span className={styles.outcome}>
      <span className={styles.shape} data-outcome={outcome} aria-hidden="true" />
      {outcome}
    </span>
  );
}
