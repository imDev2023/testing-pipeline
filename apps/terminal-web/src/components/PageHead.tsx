// A page's head (#264, the card system of #261): its title, set wide, a lead under it at a reading
// measure, and anything at its right (a button, a status), the same on every plain page.
import type { ReactNode } from "react";
import styles from "./Page.module.css";

export function PageHead({ title, lead, aside, children }: { title: ReactNode; lead?: ReactNode; aside?: ReactNode; children?: ReactNode }) {
  return (
    <header className={styles.head}>
      <div className={styles.headText}>
        <h1>{title}</h1>
        {lead && <p className={styles.lead}>{lead}</p>}
        {children}
      </div>
      {aside && <div className={styles.headAside}>{aside}</div>}
    </header>
  );
}
