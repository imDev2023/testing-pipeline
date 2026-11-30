// Markets counted by the lead result of Canary's latest run on each (#261, #264): one bar of the
// markets by that result, each part in its colour, then the same counts in words, so none is told by
// colour alone. The home page draws Pipeline's markets with it, a strategy page its version's.
import type { CanaryLeadCounts } from "terminal-api/contract";
import { WELCOME } from "@/content/guide";
import { formatInteger } from "@/format";
import styles from "./LeadBreakdown.module.css";

const OUTCOMES = ["nothing_flagged", "warn", "fail", "refuses"] as const;

export function LeadBreakdown({ counts }: { counts: CanaryLeadCounts }) {
  if (counts.checked === 0) return null;
  return (
    <div className={styles.breakdown}>
      <div className={styles.bar} aria-hidden="true">
        {OUTCOMES.filter((o) => counts[o] > 0).map((o) => (
          <span key={o} className={styles[o]} style={{ flexGrow: counts[o] }} data-tone={o} />
        ))}
      </div>
      <ul className={styles.legend}>
        {OUTCOMES.map((o) => (
          <li key={o} data-found={o} data-tone={o}>
            <span className={`${styles.swatch} ${styles[o]}`} aria-hidden="true" />
            {WELCOME.live.outcomes[o]} <strong>{formatInteger(counts[o])}</strong>
          </li>
        ))}
      </ul>
    </div>
  );
}
