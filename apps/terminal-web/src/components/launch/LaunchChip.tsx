// A curve launch's stage in a few words (#274; docs/spec/pipescope-launches.md), on a feed row under its
// pair and in a market page's head: on its curve as a thin bar and its share, saying what it is a share of
// (#401), every other stage as its
// word, never by colour alone; the full sentence is the tip's, on hover, focus or a tap.
import type { LaunchSummary } from "terminal-api/contract";
import { SHARE_OF, STAGE_LABEL, STRANDED_LABEL, saysStranded, stageSentence } from "@/content/launches";
import { formatPercentPpm } from "@/format";
import { Tip } from "../Tip";
import styles from "./Launch.module.css";

export function LaunchChip({ launch }: { launch: LaunchSummary }) {
  const stranded = saysStranded(launch);
  const onCurve = launch.stage === "on-curve" && !stranded;
  return (
    <Tip className={styles.chip} tip={stageSentence(launch)}>
      <span className={styles.chipBody} data-stage={launch.stage} data-stranded={stranded || undefined}>
        {onCurve && <ProgressBar ppm={launch.progress_ppm} label={STAGE_LABEL["on-curve"]} small />}
        <span className={styles.chipWords}>{stranded ? STRANDED_LABEL : onCurve ? `${formatPercentPpm(launch.progress_ppm)} ${SHARE_OF[launch.kind]}` : STAGE_LABEL[launch.stage]}</span>
      </span>
    </Tip>
  );
}

/** A share drawn as Canary's and the containment panel's are: a hairline track filled in the page's ink. */
export function ProgressBar({ ppm, label, small = false }: { ppm: number; label: string; small?: boolean }) {
  const percent = Math.floor(ppm / 10_000);
  return (
    <span className={small ? `${styles.track} ${styles.small}` : styles.track} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
      <span className={styles.fill} style={{ width: `${ppm / 10_000}%` }} />
    </span>
  );
}
