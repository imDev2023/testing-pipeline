// How the bot writes numbers, addresses and dates: the same notation as terminal-web's one module of
// formatters (apps/terminal-web/src/format.ts), copied here because this package runs without the web
// app, so a card and a page write a figure alike (docs/spec/pipescope-screens.md, "On every page").

/** An address as people read it: its first four and last four characters, "6efY...dnYp". */
export function shortAddress(address: string): string {
  return address.length <= 11 ? address : `${address.slice(0, 4)}...${address.slice(-4)}`;
}

const SIGNIFICANT = 4;
const plain = new Intl.NumberFormat("en-US", { maximumSignificantDigits: SIGNIFICANT });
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
export function formatTokenAmount(raw: string | bigint, decimals: number): string {
  return formatAmount(Number(raw) / 10 ** decimals);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A day in UTC, as the screens write it: "23 Nov 2026". */
export function formatDayOf(date: Date): string {
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

/** A count such as a slot, whole and grouped by thousands: "520,629,097". */
export function formatInteger(value: number | bigint): string {
  return integer.format(value);
}

/** How long ago, as lists show it: "12s ago", "4m ago", "3h ago", "2d ago". */
export function formatAge(date: Date, now: Date): string {
  const seconds = Math.floor((now.getTime() - date.getTime()) / 1000);
  if (seconds < 1) return "just now";
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86_400)}d ago`;
}

/** A rate in basis points as a percentage, "0.25%", "0.5%" (terminal-web's formatBps). */
export function formatBps(bps: number): string {
  return `${Number((bps / 100).toFixed(2))}%`;
}

/** A share in millionths to one decimal place rounded down, as Canary's sentences write it: 949,999 is "94.9%". */
export function formatPercentPpm(ppm: number): string {
  const tenths = Math.floor(ppm / 1_000);
  return `${Math.floor(tenths / 10)}.${tenths % 10}%`;
}
