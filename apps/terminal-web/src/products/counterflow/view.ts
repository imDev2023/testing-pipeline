// Counterflow's figures as its market page writes them (#235; docs/spec/pipescope-counterflow.md): the
// API answers each price as a fraction and each amount in atoms, and they are written here, at the
// last moment, so nothing is lost to a JavaScript number before display.
import type { CounterflowMarket, Fraction } from "terminal-api/counterflow";
import type { Market } from "terminal-api/contract";
import { shortAddress } from "@/format";

const pow10 = (n: number) => 10n ** BigInt(n);

/** `numerator/denominator` as a decimal string of `digits` significant figures, rounded half up. */
export function fractionDigits({ numerator, denominator }: Fraction, digits: number): string {
  const [n, d] = [BigInt(numerator), BigInt(denominator)];
  if (n === 0n || d === 0n) return "0";
  let exponent = n.toString().length - d.toString().length;
  if (exponent >= 0 ? n < d * pow10(exponent) : n * pow10(-exponent) < d) exponent--;
  const shift = digits - 1 - exponent;
  const [top, bottom] = shift >= 0 ? [n * pow10(shift), d] : [n, d * pow10(-shift)];
  let scaled = top / bottom;
  if (2n * (top % bottom) >= bottom) scaled++;
  if (shift <= 0) return (scaled * pow10(-shift)).toString();
  const text = scaled.toString().padStart(shift + 1, "0");
  const fraction = text.slice(text.length - shift).replace(/0+$/, "");
  return fraction ? `${text.slice(0, text.length - shift)}.${fraction}` : text.slice(0, text.length - shift);
}

/** A fraction as a number, from its first 15 significant figures. */
export const fractionNumber = (f: Fraction): number => Number(fractionDigits(f, 15));

/** A fraction of a whole as a percentage of four significant figures: "5%", "1.753%". */
export const percentOf = (f: Fraction): string => `${fractionDigits({ numerator: String(BigInt(f.numerator) * 100n), denominator: f.denominator }, 4)}%`;

/** Basis points as a percentage: "4%", "0.3%". */
export const bpsPercent = (bps: number): string => `${Number((bps / 100).toFixed(2))}%`;

/** A mint's name in plain text, where an author's name cannot be set in its own style: Aviary's name, or "Short " and X's, or its short address. */
export function plainMintName(market: Market, mint: string): string {
  const held = market.mints.find((m) => m.mint === mint);
  if (held?.short_of) return `Short ${plainMintName(market, held.short_of)}`;
  return held?.symbol ?? shortAddress(mint);
}

/** Whether `mint` is the market's BEAR on a pool with rent, whose balance is not what it stands for. */
export const isRentBear = (view: CounterflowMarket | null, mint: string): boolean => Boolean(view && view.rent_pool && view.roles.bear === mint);

/** Whether a swap paying `pay` for `receive` may fix its output on this market. */
export const takesExactOut = (view: CounterflowMarket | null, pay: string, receive: string): boolean => Boolean(view && view.exact_out.some((d) => d.input === pay && d.output === receive));

const DAY = 86_400;

/** A span of seconds in days, to the day: "333 days". */
export const daysOf = (seconds: number): string => {
  const days = Math.round(seconds / DAY);
  return `${days.toLocaleString("en-US")} ${days === 1 ? "day" : "days"}`;
};
