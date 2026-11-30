// A stat strip (#264, the card system of #261): a row of key facts in one card, each its label over its
// figure, set wide, and a note saying what it counts; cells divided by hairlines, as many to a row as
// theme.css's --stat-columns says at each width.
import type { ReactNode } from "react";
import styles from "./StatStrip.module.css";

export type StripStat = { key: string; label: string; figure: ReactNode; unit?: ReactNode; note?: ReactNode };

export function StatStrip({ stats, label }: { stats: readonly StripStat[]; label: string }) {
  return (
    <dl className={styles.strip} aria-label={label}>
      {stats.map((s) => (
        <div key={s.key} className={styles.stat} data-stat={s.key}>
          <dt className={styles.label}>{s.label}</dt>
          <dd className={styles.figure}>
            {s.figure}
            {s.unit && (
              <>
                {" "}
                <span className={styles.unit}>{s.unit}</span>
              </>
            )}
          </dd>
          {s.note && <dd className={styles.note}>{s.note}</dd>}
        </div>
      ))}
    </dl>
  );
}
