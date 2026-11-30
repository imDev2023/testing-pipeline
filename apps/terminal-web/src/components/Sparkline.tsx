// A market's last 24 hours of price (#262; `price_24h`, PRICE_24H in terminal-api's config): a line of
// its hourly prices beside its change, in the gain colour when the price rose and the loss colour when it
// fell (a direction, so marked with `data-tone`), quiet when it held; a market not traded in those
// hours draws a dotted line and gives no change, saying so to a screen reader.
import type { Market } from "terminal-api/contract";
import { formatChangePercent } from "@/format";
import styles from "./Sparkline.module.css";

/** The line's box, in its own units; the stylesheet sizes it (--sparkline-width, --sparkline-height). */
const W = 72;
const H = 22;
const PAD = 2;

/** The points of the line, oldest first, scaled to the box: the hours before the first trade left out. */
export function sparklinePoints(points: readonly (string | null)[]): string {
  const values = points.map((p) => (p === null ? null : Number(p)));
  const known = values.filter((v): v is number => v !== null);
  if (!known.length) return "";
  const step0 = (W - PAD * 2) / (values.length - 1);
  // One price known, a market first traded in the hour under way: a short level stroke for that hour.
  if (known.length === 1) return `${(W - PAD - step0).toFixed(1)},${(H / 2).toFixed(1)} ${(W - PAD).toFixed(1)},${(H / 2).toFixed(1)}`;
  const [low, high] = [Math.min(...known), Math.max(...known)];
  const step = (W - PAD * 2) / (values.length - 1);
  const y = (v: number) => (high === low ? H / 2 : PAD + (H - PAD * 2) * (1 - (v - low) / (high - low)));
  return values.flatMap((v, i) => (v === null ? [] : [`${(PAD + i * step).toFixed(1)},${y(v).toFixed(1)}`])).join(" ");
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
  return (
    <span className={styles.cell} data-tone={tone}>
      <svg className={styles.line} viewBox={`0 0 ${W} ${H}`} aria-hidden="true" focusable="false" preserveAspectRatio="none">
        <polyline points={sparklinePoints(price.points)} />
      </svg>
      <span className={styles.change}>{written}</span>
    </span>
  );
}
