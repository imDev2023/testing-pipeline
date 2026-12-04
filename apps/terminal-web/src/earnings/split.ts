// What one trade pays and to whom, for the create forms' earnings calculator (#306;
// docs/spec/pipescope-screens.md, "What your settings earn"). A trade's size is in the market's quote
// mint: a buy's is everything that leaves the wallet, fees included, as the trade box counts an amount
// typed; a sale's is what the tokens sold fetch before any fee or tax is taken. Pipeline's fee and
// Aviary's are worked out as the router works them out, with terminal-api's own arithmetic and the
// rates `GET /v1/fees` serves; the strategy's own fee or tax comes from its fee model (./models), at
// the rates the create form holds. Every amount is in the quote mint's smallest units; a part paid in
// the token is valued in the quote at the trade's own price and marked `about`.
import { feeOf, splitTyped } from "terminal-api/amounts";
import type { Fees } from "terminal-api/contract";

const WRAPPED_SOL = "So11111111111111111111111111111111111111112";

/** One part of a trade: how much, and whether it is an estimate (paid in the token, valued in the quote). */
export type Share = { amount: bigint; about: boolean };

/** What the router charges a market quoted in a given mint. */
export type RouterRates = {
  /** Pipeline's fee, on every trade. */
  pipelineBps: number;
  /** Aviary's integrator fee on a buy, paid in the quote; 0 when the quote is not one of Aviary's fee mints. A sale pays in the token, which carries none. */
  integratorBps: number;
  /**
   * Whether the quote is wrapped SOL, the router's fee mint on every market that trades it (`BAR-44`):
   * a sale then pays Pipeline's fee in SOL out of what it brings back; on any other market it pays it
   * in the token it sells.
   */
  quoteIsWrappedSol: boolean;
};

/** The router's rates for a market quoted in `quoteMint`, from what `GET /v1/fees` serves. */
export function routerRates(fees: Fees, quoteMint: string): RouterRates {
  return {
    pipelineBps: fees.pipeline_fee_bps,
    integratorBps: fees.fee_mints.some((m) => m.mint === quoteMint) ? fees.integrator_fee_bps : 0,
    quoteIsWrappedSol: quoteMint === WRAPPED_SOL,
  };
}

/** What a strategy takes of one trade, by its own parts' keys, and what is left on the curve's side. */
export type StrategyTake = {
  parts: ReadonlyMap<string, Share>;
  /** In a sale, what the strategy sends out of the market after its own parts; in a buy, unused. */
  sent?: Share;
};

/** A strategy's own fee or tax at the rates a create form holds (./models). */
export type FeeModel = {
  /** Its own parts on a buy whose `net` reaches the market, after the router's fees. */
  buy: (net: bigint) => StrategyTake;
  /** Its own parts on a sale whose tokens fetch `gross` before any fee or tax, and what it then sends out. */
  sale: (gross: bigint) => StrategyTake & { sent: Share };
};

/** One trade's whole split: the strategy's parts by their keys, then `pipeline` and `aviary`, and what all of them come to. */
export type TradeSplit = {
  parts: ReadonlyMap<string, Share>;
  total: Share;
  /** In a buy, what reaches the market after the router's fees, the strategy's own included; in a sale, what the strategy sends out. */
  intoMarket: bigint;
};

const sum = (shares: Iterable<Share>): Share => {
  let amount = 0n;
  let about = false;
  for (const s of shares) {
    amount += s.amount;
    about ||= s.about;
  }
  return { amount, about };
};

const exact = (amount: bigint): Share => ({ amount, about: false });

/** A buy paying `size` in the quote, fees included. */
export function buySplit(size: bigint, model: FeeModel, rates: RouterRates): TradeSplit {
  const typed = splitTyped(size, { feeSide: "input", pipelineBps: rates.pipelineBps, integratorBps: rates.integratorBps });
  const own = model.buy(typed.netSent);
  const parts = new Map([...own.parts, ["pipeline", exact(typed.pipelineFeeOnInput)], ["aviary", exact(typed.integratorFee)]]);
  return { parts, total: sum(parts.values()), intoMarket: typed.netSent };
}

/** A sale whose tokens fetch `size` in the quote before any fee or tax. */
export function saleSplit(size: bigint, model: FeeModel, rates: RouterRates): TradeSplit {
  const own = model.sale(size);
  // Into wrapped SOL the router takes its fee out of what the strategy sent; otherwise in the token sold, worth about its rate of the sale.
  const pipeline: Share = rates.quoteIsWrappedSol ? { amount: feeOf(own.sent.amount, rates.pipelineBps), about: own.sent.about } : { amount: feeOf(size, rates.pipelineBps), about: true };
  const parts = new Map([...own.parts, ["pipeline", pipeline], ["aviary", exact(0n)]]);
  return { parts, total: sum(parts.values()), intoMarket: own.sent.amount };
}
