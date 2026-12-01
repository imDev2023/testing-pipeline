// The one module of formatters every page writes numbers, addresses and dates with
// (docs/spec/pipescope-screens.md, "On every page"), so one page never mixes two notations.

/** An address as people read it: its first four and last four characters, "6efY...dnYp". */
export function shortAddress(address: string): string {
  return address.length <= 11 ? address : `${address.slice(0, 4)}...${address.slice(-4)}`;
}

const SIGNIFICANT = 4;
const plain = new Intl.NumberFormat("en-US", { maximumSignificantDigits: SIGNIFICANT });

/** A number rounded to four significant figures, so the unit it is written in is chosen after rounding. */
const rounded = (value: number) => (value === 0 ? 0 : Number(value.toPrecision(SIGNIFICANT)));

/** An amount in tokens, never dollars: four significant figures, with "M" for millions and "B" for billions. */
export function formatAmount(value: number): string {
  const r = rounded(value);
  const size = Math.abs(r);
  if (size >= 1e9) return `${plain.format(r / 1e9)}B`;
  if (size >= 1e6) return `${plain.format(r / 1e6)}M`;
  return plain.format(r);
}

/** An amount held in a token's base units, as its mint's decimals read it. */
export function formatTokenAmount(raw: bigint, decimals: number): string {
  return formatAmount(Number(raw) / 10 ** decimals);
}

/** A digit as a subscript, U+2080 to U+2089. */
export const subscript = (n: number) => String(n).replace(/\d/g, (d) => String.fromCodePoint(0x2080 + Number(d)));

/** Four significant figures, trailing zeros kept: a price's own precision (#289). */
const fixed = new Intl.NumberFormat("en-US", { minimumSignificantDigits: SIGNIFICANT, maximumSignificantDigits: SIGNIFICANT });

/**
 * A price: below 0.0001 its leading zeros are counted in a subscript, "0.0₇2307" for
 * 0.00000002307, on the chart's axis and everywhere else; from 0.0001 up, it is written like an
 * amount, with "M" and "B". Every price keeps four significant figures, trailing zeros included, so
 * prices side by side are written to one precision: "0.0₅9110" beside "0.0₅9084", never "0.0₅911" (#289).
 */
export function formatPrice(value: number): string {
  if (value === 0) return "0";
  const small = smallPrice(value);
  if (small) return `0.0${subscript(small.zeros)}${small.digits}`;
  const r = rounded(value);
  const size = Math.abs(r);
  if (size >= 1e9) return `${fixed.format(r / 1e9)}B`;
  if (size >= 1e6) return `${fixed.format(r / 1e6)}M`;
  return fixed.format(r);
}

/**
 * A price that formatPrice writes with a subscript, written out in full, "0.00000002307" for
 * "0.0₇2307", for a reader who has not met the notation; null for any other price, which
 * formatPrice already writes in full.
 */
export function priceInFull(value: number): string | null {
  const small = smallPrice(value);
  return small ? `0.${"0".repeat(small.zeros)}${small.digits}` : null;
}

/** A price below 0.0001 after rounding, as the zeros after its decimal point and its significant digits; null otherwise. */
function smallPrice(value: number): { zeros: number; digits: string } | null {
  const r = rounded(value);
  if (r <= 0 || r >= 1e-4) return null;
  const [mantissa = "0", exponent = "0"] = r.toExponential(SIGNIFICANT - 1).split("e");
  return { zeros: -Number(exponent) - 1, digits: mantissa.replace(".", "") };
}

export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const two = (n: number) => String(n).padStart(2, "0");

/** A date in UTC, "10 Nov 2026, 04:54 UTC". */
export function formatDate(date: Date): string {
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}, ${two(date.getUTCHours())}:${two(date.getUTCMinutes())} UTC`;
}

/** How long ago, as lists show it beside the date on hover: "12s ago", "4m ago", "3h ago", "2d ago". */
export function formatAge(date: Date, now: Date = new Date()): string {
  const seconds = Math.floor((now.getTime() - date.getTime()) / 1000);
  if (seconds < 1) return "just now";
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86_400)}d ago`;
}

/** A day written as an ISO date ("2026-11-22"), as the screens write it: "22 Nov 2026". */
export function formatDay(isoDate: string): string {
  const date = new Date(`${isoDate}T00:00:00Z`);
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

/** A count such as a slot, whole and grouped by thousands: "520,629,097". */
export function formatInteger(value: number | bigint): string {
  return integer.format(value);
}

/** A day in UTC, as the screens write it: "23 Nov 2026". */
export function formatDayOf(date: Date): string {
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

/**
 * A share in millionths, as Canary's returns are recorded, to one decimal place rounded down, as
 * Canary's own sentences write it (`words::percent` in crates/canary), so a page and a sentence never
 * disagree and no return reads more than it measured: 949,999 is "94.9%", never the pass band's "95.0%" (PIPESCOPE-203, #244).
 */
export function formatPercentPpm(ppm: number): string {
  const tenths = Math.floor(ppm / 1_000);
  return `${Math.floor(tenths / 10)}.${tenths % 10}%`;
}

/**
 * A range of such shares, low to high: "91.7% to 98.9%", or one value when both ends are written
 * alike, so it never reads "97.3% to 97.3%" (#244).
 */
export function formatPercentRange(minPpm: number, maxPpm: number): string {
  const [low, high] = [formatPercentPpm(minPpm), formatPercentPpm(maxPpm)];
  return low === high ? low : `${low} to ${high}`;
}

const tenth = new Intl.NumberFormat("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/**
 * A change in percent as the API writes it ("25", "-3.33333"), as the feed's 24 hour change shows it
 * (#262): signed with ASCII "+" or "-", to one decimal place, or a whole number grouped by thousands
 * from a thousand percent; zero, or a change that rounds to it, unsigned.
 */
export function formatChangePercent(pct: string): string {
  const value = Number(pct);
  const negative = pct.startsWith("-");
  const size = Math.abs(value);
  const written = size >= 1000 ? integer.format(size) : tenth.format(size);
  // A change too small to show at one decimal place is written, and toned, as no change.
  if (written === "0.0") return "0.0%";
  return `${negative ? "-" : value > 0 ? "+" : ""}${written}%`;
}

/** A period as words: whole hours ("1 hour"), else whole minutes ("30 minutes"), else seconds ("90 seconds"). */
export function formatPeriod(seconds: number): string {
  const [count, unit] = seconds % 3600 === 0 ? [seconds / 3600, "hour"] : seconds % 60 === 0 ? [seconds / 60, "minute"] : [seconds, "second"];
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}

/** A rate's period as a reader says it: "a minute", "an hour", else "every 10 seconds". */
export function formatPer(seconds: number): string {
  if (seconds === 60) return "a minute";
  if (seconds === 3600) return "an hour";
  return `every ${formatPeriod(seconds)}`;
}

/** Items joined as a sentence lists choices: "a, b or c". */
export function formatChoices(items: readonly string[]): string {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} or ${items.at(-1)}`;
}
