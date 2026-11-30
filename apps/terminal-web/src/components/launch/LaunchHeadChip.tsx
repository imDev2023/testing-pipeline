"use client";

// A curve launch's stage in its market page's head (#274), from the page's live launch read, so the head
// and the Launch tab move together; a link to the tab.
import type { Market } from "terminal-api/contract";
import { useLaunchSummary } from "./LaunchLive";
import { LaunchChip } from "./LaunchChip";
import styles from "./Launch.module.css";

export const LAUNCH_ANCHOR = "launch";

export function LaunchHeadChip({ market }: { market: Market }) {
  const launch = useLaunchSummary(market);
  if (!launch) return null;
  return (
    <span className={styles.head}>
      {/* A plain anchor, so the tabs hear the address's anchor change and open the Launch tab. */}
      <a href={`#${LAUNCH_ANCHOR}`} className={styles.headLink}>
        Launch
      </a>
      <LaunchChip launch={launch} />
    </span>
  );
}
