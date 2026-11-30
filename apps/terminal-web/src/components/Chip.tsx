// A chip (#264, the card system of #261): a short fact in a small rounded label, plain, in the accent,
// or in a tone that also has its word, so none is told by colour alone; an icon may lead it.
import type { ReactNode } from "react";
import styles from "./Chip.module.css";

export type ChipTone = "plain" | "accent" | "gain" | "warn" | "loss";

export function Chip({ tone = "plain", icon, title, children }: { tone?: ChipTone; icon?: ReactNode; title?: string; children: ReactNode }) {
  const marked = tone === "accent" ? { "data-accent": "" } : tone === "plain" ? {} : { "data-tone": tone };
  return (
    <span className={`${styles.chip} ${styles[tone]}`} title={title} {...marked}>
      {icon && (
        <span className={styles.icon} aria-hidden="true">
          {icon}
        </span>
      )}
      {children}
    </span>
  );
}

/** A row of chips that wraps. */
export function Chips({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <ul className={styles.chips} aria-label={label}>
      {(Array.isArray(children) ? children : [children]).filter(Boolean).map((child, i) => (
        <li key={i}>{child}</li>
      ))}
    </ul>
  );
}
