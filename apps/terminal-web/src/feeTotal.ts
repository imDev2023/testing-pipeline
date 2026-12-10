// What a swap pays in fees (#398, PIPESCOPE-328; docs/spec/pipescope-screens.md, "What a swap pays"):
// one total, Pipeline's fee, the strategy's own and Aviary's where it applies added up, and its parts
// said under it, built here alone, so the market's head, the trade box and the strategy page add up
// the same parts and a reader can add them up too. The rates are the API's (`GET /v1/fees`); the
// strategy's own fee is its market's, as its product reads it, or its card's.
import type { Fees } from "terminal-api/contract";
import { BRAND } from "./brand";
import { formatBps } from "./trade";

/** The API's rates a total is built from. */
export type FeeRates = Pick<Fees, "pipeline_fee_bps" | "integrator_fee_bps"> & { fee_mints: readonly { mint: string; symbol: string }[] };

/** The strategy's own fee. */
export type OwnFee =
  /** One rate on every swap, such as a buy wall market's fee. */
  | { kind: "rate"; name: string; bps: number }
  /** A rate by the mint a swap pays with, such as a tax market's buy tax on the tax side and its sell tax on the other. */
  | { kind: "paid"; by: readonly { mint: string; name: string; bps: number }[] }
  /** A rate somewhere in a range, such as a strategy's markets' fees, each set at its creation. */
  | { kind: "range"; name: string; lowBps: number; highBps: number }
  /** A fee Aviary cannot count, said in words: `short` after the figure, `name` among the parts; `floorBps` a part of it that is known and counted, such as a fixed share to an upgrade key. */
  | { kind: "unread"; name: string; short: string; floorBps?: number };

/**
 * A total: its lowest and highest rate over the mints a swap may pay with, what is added to it in
 * words when the strategy's own cannot be counted, its parts in words, the strategy's own part as a row
 * of the trade box's breakdown names it, and a note on Aviary's fee where none of those mints pays it.
 */
export type FeeTotal = { lowBps: number; highBps: number; extra: string | null; parts: readonly string[]; ownRow: string; aside: string | null };

/** The strategy's own rates, lowest and highest, on a swap paying with `mint`. */
function ownBps(own: OwnFee, mint: string | null): [number, number] {
  switch (own.kind) {
    case "rate":
      return [own.bps, own.bps];
    case "paid": {
      const rates = own.by.filter((r) => mint === null || r.mint === mint).map((r) => r.bps);
      return rates.length ? [Math.min(...rates), Math.max(...rates)] : [0, 0];
    }
    case "range":
      return [own.lowBps, own.highBps];
    case "unread":
      return [own.floorBps ?? 0, own.floorBps ?? 0];
  }
}

/** The strategy's own part, as the swaps paying with `paying` (any mint when null) pay it, each rate with its name, or a name alone for a fee said in words. */
function ownWords(own: OwnFee, paying: readonly string[] | null): { name: string; rate: string | null }[] {
  switch (own.kind) {
    case "rate":
      return [{ name: own.name, rate: formatBps(own.bps) }];
    case "paid":
      return own.by.filter((r) => paying === null || paying.includes(r.mint)).map((r) => ({ name: r.name, rate: formatBps(r.bps) }));
    case "range":
      return [{ name: own.name, rate: own.lowBps === 0 ? `up to ${formatBps(own.highBps)}` : `${formatBps(own.lowBps)} to ${formatBps(own.highBps)}` }];
    case "unread":
      return [{ name: own.name, rate: null }];
  }
}

/** Words joined as a part, "buy tax 3% or sell tax 5%", or with `between` as a row of the trade box's breakdown, "Buy tax, 3%". */
const said = (words: { name: string; rate: string | null }[], between: string) => words.map((w) => (w.rate ? `${w.name}${between}${w.rate}` : w.name)).join(" or ");

/**
 * What a swap pays, paying with one of `paying` (the trade box's one mint, the market's mints in its
 * head), or with any mint when it is null (a strategy's page, for any of its markets): Aviary's fee
 * only when it pays with one of the API's fee mints.
 */
export function feeTotal(rates: FeeRates, own: OwnFee, paying: readonly string[] | null): FeeTotal {
  const feeMints = new Set(rates.fee_mints.map((m) => m.mint));
  const words = ownWords(own, paying);
  // Any mint: one swap may pay with a fee mint and another with none.
  const swaps: { mint: string | null; aviary: boolean }[] = paying ? paying.map((mint) => ({ mint, aviary: feeMints.has(mint) })) : [{ mint: null, aviary: false }, { mint: null, aviary: feeMints.size > 0 }];
  const lows = swaps.map(({ mint, aviary }) => rates.pipeline_fee_bps + ownBps(own, mint)[0] + (aviary ? rates.integrator_fee_bps : 0));
  const highs = swaps.map(({ mint, aviary }) => rates.pipeline_fee_bps + ownBps(own, mint)[1] + (aviary ? rates.integrator_fee_bps : 0));
  const charged = swaps.some((s) => s.aviary);
  const always = swaps.every((s) => s.aviary);
  const paidIn = rates.fee_mints.map((m) => m.symbol).join(" or ");
  const aviary = !charged ? [] : [`${BRAND.name} ${formatBps(rates.integrator_fee_bps)}${always ? "" : ` when paying in ${paidIn}`}`];
  const aside = charged ? null : paying?.length === 1 ? `no ${BRAND.name} fee on this swap: only charged when you pay in ${paidIn}` : `no ${BRAND.name} fee here`;
  return {
    lowBps: Math.min(...lows),
    highBps: Math.max(...highs),
    extra: own.kind === "unread" ? own.short : null,
    parts: [`Pipeline ${formatBps(rates.pipeline_fee_bps)}`, said(words, " "), ...aviary],
    ownRow: capitalised(said(words, ", ")),
    aside,
  };
}

const capitalised = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

/** The total as a figure: its low and high ends, the same when it is one rate, and what is added in words. */
export function feeFigure(total: FeeTotal): { low: string; high: string; extra: string | null } {
  return { low: formatBps(total.lowBps), high: formatBps(total.highBps), extra: total.extra };
}

/** The parts under the figure: each swap's total is the sum of the parts it pays. */
export function feeNote(total: FeeTotal): string {
  return total.parts.join(" + ") + (total.aside ? `; ${total.aside}` : "");
}
