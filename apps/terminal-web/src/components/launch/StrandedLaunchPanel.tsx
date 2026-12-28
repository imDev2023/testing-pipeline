// In place of a stranded launch's trade box (#471; docs/spec/pipescope-launches.md, Stages), as a
// cancelled launch's (./CancelledPanel) and a stranded market's (../canary/MarketCanary) are: its program
// no longer reads its curve, so it gives no quote and takes no swap, whatever Canary has seen yet.
import { LAUNCH_PANEL } from "@/content/launches";
import canary from "../canary/Canary.module.css";

export function StrandedLaunchPanel() {
  return (
    <section className={canary.stranded} aria-label="This market cannot be traded">
      <p>{LAUNCH_PANEL.strandedNoTrade}</p>
    </section>
  );
}
