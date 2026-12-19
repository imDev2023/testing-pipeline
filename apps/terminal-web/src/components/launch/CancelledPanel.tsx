// In place of a cancelled launch's trade box (#457; docs/spec/pipescope-launches.md, Stages), as a
// stranded market's panel is (../canary/MarketCanary): its market never opened and never will.
import { LAUNCH_PANEL } from "@/content/launches";
import canary from "../canary/Canary.module.css";

export function CancelledPanel() {
  return (
    <section className={canary.stranded} aria-label="This market cannot be traded">
      <p>{LAUNCH_PANEL.cancelledNoTrade}</p>
    </section>
  );
}
