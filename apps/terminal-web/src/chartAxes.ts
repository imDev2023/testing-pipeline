// The chart's axes (docs/spec/pipescope-screens.md, Chart; #250, PIPESCOPE-206), written with the
// notations of ./format: a price axis in one notation down its whole height, so its labels compare at a
// glance, and a time axis in UTC whose day labels say they are days.
import { TickMarkType, type Time } from "lightweight-charts";
import { formatAmount, MONTHS, subscript, two } from "./format";

const SIGNIFICANT = 4;
/** Prices below this are written with their zeros counted in a subscript (formatPrice). */
const SMALL = 1e-4;

/** The fewest decimal places, at most `most`, that write `value` to four significant figures exactly. */
function placesOf(value: number, most: number): number {
  const target = Number(value.toPrecision(SIGNIFICANT));
  for (let d = 0; d < most; d++) if (Math.abs(Number(target.toFixed(d)) - target) <= Math.abs(target) * 1e-9) return d;
  return most;
}

/** The fewest places, from `places` up to `most`, at which every distinct value writes differently, so ticks close together never read the same. */
function placesApart(values: readonly number[], places: number, most: number): number {
  const distinct = new Set(values).size;
  for (let d = places; d < most; d++) if (new Set(values.map((v) => v.toFixed(d))).size === distinct) return d;
  return Math.max(places, most);
}

/**
 * Every label of a price axis at once (Lightweight Charts' `tickmarksPriceFormatter`), all in one
 * notation: below 0.0001, every label counts the same zeros, the largest label's, with the same
 * digits after them, "0.0₄110" over "0.0₄095", never "0.0₄11" over "0.0₅95"; from 0.0001 up to 1000,
 * plain decimals, the same places on every label; larger, as every page writes an amount. Labels
 * close together get the places that tell them apart.
 */
export function formatPriceAxis(prices: readonly number[]): string[] {
  const top = Math.max(...prices.map(Math.abs));
  // From 1000 up, as every page writes an amount: an axis's round numbers need no trailing zeros.
  if (!(top > 0) || top >= 1_000) return prices.map((p) => (p === 0 ? "0" : formatAmount(p)));
  if (Number(top.toPrecision(SIGNIFICANT)) >= SMALL) {
    // Plain decimals: as many places as the label that needs most, to four significant figures of the top.
    const most = Math.max(0, SIGNIFICANT - 1 - Math.floor(Math.log10(top)));
    const places = placesApart(prices, Math.max(...prices.map((p) => placesOf(p, most))), 12);
    return prices.map((p) => (p === 0 ? "0" : p.toFixed(places)));
  }
  // The zeros after the point that the largest label has; each label is then that many zeros and its digits.
  const zeros = -Math.floor(Math.log10(Number(top.toPrecision(SIGNIFICANT)))) - 1;
  const scaled = prices.map((p) => p * 10 ** (zeros + 1));
  const places = placesApart(scaled, Math.max(...scaled.map((n) => placesOf(n, SIGNIFICANT - 1))), 8);
  return prices.map((p, i) => (p === 0 ? "0" : `0.0${subscript(zeros)}${scaled[i]!.toFixed(places).replace(".", "")}`));
}

/**
 * The axis's labels with any the last price's tag would cover left out (#289: on a phone the tag
 * "0.0₅9322" was drawn over "0.0₄094" a few pixels from it). `ys` are the labels' places on the axis in
 * pixels (null for one with none), `tag` the tag's (null when the axis has none), and `clearance` how
 * far from the tag's middle a label's middle must be to stay whole beside it: half the tag's height
 * and half a label's.
 */
export function clearOfTag(labels: readonly string[], ys: readonly (number | null)[], tag: number | null, clearance: number): string[] {
  if (tag === null) return [...labels];
  return labels.map((label, i) => {
    const y = ys[i];
    return y !== null && y !== undefined && Math.abs(y - tag) < clearance ? "" : label;
  });
}

/**
 * A label of the time axis (Lightweight Charts' `tickMarkFormatter`), in UTC as the chart's legend
 * is: a time of day as "01:00", and the first mark of a day as "28 Nov", of a month as "Dec 2026" and
 * of a year as "2027", so a day never reads as a bare "28" beside the hours.
 */
export function formatTimeTick(time: Time, type: TickMarkType): string {
  const date = new Date((time as number) * 1000);
  switch (type) {
    case TickMarkType.Year:
      return String(date.getUTCFullYear());
    case TickMarkType.Month:
      return `${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
    case TickMarkType.DayOfMonth:
      return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`;
    case TickMarkType.TimeWithSeconds:
      return `${two(date.getUTCHours())}:${two(date.getUTCMinutes())}:${two(date.getUTCSeconds())}`;
    default:
      return `${two(date.getUTCHours())}:${two(date.getUTCMinutes())}`;
  }
}
