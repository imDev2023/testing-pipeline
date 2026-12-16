// The market page's grid under the head (docs/spec/pipescope-screens.md, Market page; Market.module.css,
// `.layout`): the overview, the stat strip, the notices and Canary's card, drawn with the page on the
// server, then MarketLive's chart, trade box column and tabs as items of the same grid, so the trade
// box's column starts level with the stat strip (#398, PIPESCOPE-329); the whole grid is drawn in the
// first paint, MarketLive in no Suspense boundary of its own (#425).
import type { ReactNode } from "react";
import styles from "./Market.module.css";

export function MarketLayout({ intro, children }: { intro: ReactNode; children: ReactNode }) {
  return (
    <div className={styles.layout}>
      {/* data-market-overview: where the tests find the strip, a stranded market's fail and the hook's card. */}
      <div className={styles.intro} data-market-overview="">
        {intro}
      </div>
      {children}
    </div>
  );
}
