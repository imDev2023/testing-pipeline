import type { ReactNode } from "react";
import type { Stale as StaleMark } from "terminal-api/contract";
import { BRAND } from "@/brand";
import { formatDate } from "@/format";
import { RefreshButton } from "./RefreshButton";
import styles from "./State.module.css";

/**
 * The states a panel or a page can be in besides showing what it read (#232, PIPESCOPE-181;
 * docs/spec/pipescope-screens.md, "On every page"), drawn the same way everywhere so a reader learns
 * them once. Each carries `data-state`, which the e2e suite finds them by.
 */

/**
 * Still loading: the sentence saying what, beside a quiet beat, and in a panel a few faint lines
 * holding the place of what will come, so the page does not jump when it arrives. It is no live
 * region: the panel around it says it is busy (`aria-busy`), and a page of panels would otherwise
 * announce its loading once for each panel.
 */
export function Loading({ children, lines = 3 }: { children: ReactNode; lines?: number }) {
  return (
    <div className={styles.loading} data-state="loading">
      <p className={styles.line}>
        <span className={styles.beat} aria-hidden="true" />
        {children}
      </p>
      {lines > 0 && (
        <div className={styles.ghosts} aria-hidden="true">
          {Array.from({ length: lines }, (_, i) => (
            <span key={i} className={styles.ghost} />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * A read that failed: what could not be loaded and why, and a button to try again, which reads again
 * or, for what a page read on the server (`"refresh"`), reads the page again where it is, its query
 * included. `compact` sits in a line, under a "Show more" button.
 */
export function Failure({ children, retry, compact = false }: { children: ReactNode; retry: (() => void) | "refresh"; compact?: boolean }) {
  return (
    <div className={compact ? styles.compact : styles.failed} data-state="failed" role="alert">
      <p className={styles.message}>{children}</p>
      {retry === "refresh" ? (
        <RefreshButton className={styles.retry}>Try again</RefreshButton>
      ) : (
        <button type="button" className={styles.retry} onClick={retry}>
          Try again
        </button>
      )}
    </div>
  );
}

/** Nothing to show yet: the sentence saying so, and what a reader can do about it when there is something. */
export function Empty({ children }: { children: ReactNode }) {
  return (
    <div className={styles.empty} data-state="empty">
      {children}
    </div>
  );
}

/**
 * Figures from a last good copy (#283): the API served what it last read because its database cannot
 * answer, and this says from when, under what shows them; nothing at all while they are fresh.
 */
export function Stale({ stale }: { stale: StaleMark | undefined }) {
  if (!stale) return null;
  return (
    <p className={styles.stale} data-state="stale" role="status">
      {BRAND.name} cannot read its database right now. These figures are from <time dateTime={stale.read_at}>{formatDate(new Date(stale.read_at))}</time>, when it last could.
    </p>
  );
}
