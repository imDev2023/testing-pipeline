// A market's last 24 hours of price (#262; `price_24h`, PRICE_24H in terminal-api's config): a line of
// its hourly prices beside its change, in the gain colour when the price rose and the loss colour when it
// fell (a direction, so marked with `data-tone`), quiet when it held; a market not traded in those
// hours draws a dotted line and gives no change, saying so to a screen reader. Since #401 (#308's newcomer
// test: a short line, a dash or a step, said little) a line shorter than the 24 hours starts at its first
// trade's price and says under its change how many hours it covers, and a tip says what the line shows and
// how often it moved.
import type { Market } from "terminal-api/contract";
import { formatChangePercent } from "@/format";
import { Tip } from "./Tip";
import styles from "./Sparkline.module.css";

/** The line's box, in its own units; the stylesheet sizes it (--sparkline-width, --sparkline-height). */
const W = 72;
const H = 22;
const PAD = 2;

/**
 * The line's prices, oldest first, one an hour: each hour's close, after the price the change is measured
 * from (#401). The API carries each close into the hours after it, has none before a market's first trade,
 * and measures the change from the price carried into the window or, failing that, the first trade's; that
 * price is the latest close over one plus the change, so it is worked out here and drawn at the start of
 * the first hour with a close, a point before the window when that is its first hour, so that hour's own
 * move shows instead of a level stroke. A fall to nothing leaves it out, having no price to divide.
 */
export function linePrices(points: readonly (string | null)[], change: string | null): (number | null)[] {
  const values = points.map((p) => (p === null ? null : Number(p)));
  const first = values.findIndex((v) => v !== null);
  const last = values.at(-1);
  const ratio = 1 + Number(change) / 100;
  if (first < 0 || change === null || last == null || !(ratio > 0)) return values;
  const opened = last / ratio;
  return first === 0 ? [opened, ...values] : values.map((v, i) => (i === first - 1 ? opened : v));
}

/** The points of the line, scaled to the box: the hours before the first price left out. */
export function sparklinePoints(prices: readonly (number | null)[]): string {
  const known = prices.filter((v): v is number => v !== null);
  if (!known.length) return "";
  const [low, high] = [Math.min(...known), Math.max(...known)];
  const step = (W - PAD * 2) / (prices.length - 1);
  const y = (v: number) => (high === low ? H / 2 : PAD + (H - PAD * 2) * (1 - (v - low) / (high - low)));
  return prices.flatMap((v, i) => (v === null ? [] : [`${(PAD + i * step).toFixed(1)},${y(v).toFixed(1)}`])).join(" ");
}

export function Sparkline({ price }: { price: Market["price_24h"] }) {
  const change = price.change_pct;
  if (change === null) {
    return (
      <span className={styles.cell}>
        <svg className={`${styles.line} ${styles.quiet}`} viewBox={`0 0 ${W} ${H}`} aria-hidden="true" focusable="false" preserveAspectRatio="none">
          <line x1={PAD} y1={H / 2} x2={W - PAD} y2={H / 2} strokeDasharray="1 3" />
        </svg>
        <span className={styles.hidden}>not traded in 24 hours</span>
      </span>
    );
  }
  const written = formatChangePercent(change);
  // The tone follows the change as written, so a change that rounds to 0.0% is no direction.
  const tone = written.startsWith("+") ? "gain" : written.startsWith("-") ? "loss" : undefined;
  // The hours with a close, from the first; none when no price could be written, as before a mint's decimals are read.
  const first = price.points.findIndex((p) => p !== null);
  const hours = first < 0 ? 0 : price.points.length - first;
  const prices = linePrices(price.points, change);
  return (
    <Tip className={styles.tip} tip={lineSentence(prices, hours, price.points.length, written)}>
      <span className={styles.cell} data-tone={tone}>
        <svg className={styles.line} viewBox={`0 0 ${W} ${H}`} aria-hidden="true" focusable="false" preserveAspectRatio="none">
          {hours > 0 && <polyline points={sparklinePoints(prices)} />}
        </svg>
        <span className={styles.figures}>
          <span className={styles.change}>{written}</span>
          {hours > 0 && hours < price.points.length && <span className={styles.span}>over {hours} h</span>}
        </span>
      </span>
    </Tip>
  );
}

/** How close, as a share, two of a line's prices may be and still count as one price. */
const SAME_PRICE = 1e-5;

/**
 * What a traded line shows, in its tip (#401): the change as written and the hours it was measured over,
 * from the first trade when that fell inside them, then what the line is and in how many of its hours the
 * price moved, which is what a step or a flat stretch means. `prices` are linePrices', `hours` how many
 * hours have a close (none when no price could be written) of the window's `window`.
 */
export function lineSentence(prices: readonly (number | null)[], hours: number, window: number, written: string): string {
  const size = written.replace(/^[+-]/, "");
  const change = written.startsWith("+") ? `Up ${size}` : written.startsWith("-") ? `Down ${size}` : "Unchanged";
  if (hours === 0) return `${change} over the last ${window} hours.`;
  if (hours === 1) return `${change} since its first trade, in the hour under way. The line runs from that trade's price to the latest.`;
  const whole = hours === window;
  const span = whole ? `over the last ${hours} hours` : `since its first trade, within the last ${hours} hours`;
  const known = prices.filter((v): v is number => v !== null);
  // The price the change is measured from is worked out from the change, written to six figures, so a
  // price within a part in a hundred thousand of the one before is the same price.
  const moved = known.slice(1).filter((v, i) => Math.abs(v - known[i]!) > SAME_PRICE * Math.max(v, known[i]!)).length;
  const movedIn = moved === 0 ? "none" : `${moved} ${moved === 1 ? "hour" : "hours"}`;
  return `${change} ${span}. The line is each hour's last price${whole ? "" : " from that trade's"}, which changed in ${movedIn} of the ${hours}.`;
}
