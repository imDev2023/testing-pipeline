import { formatInteger } from "./format";

/**
 * A review's heading (docs/spec/pipescope-screens.md, Review and sign; #243, PIPESCOPE-196): its title,
 * "Review this swap" or a form's own, while there is something to review, and once the wallet has sent
 * what it signed, what happened to it: sent, confirmed, or failed on chain. An outcome not known yet
 * (not confirmed in time, or confirmed and not yet served) stays at sent, and the panel says why.
 */
export function reviewHeading(title: string, noun: "Swap" | "Transaction" | "Unwrap", review: { status: string; failure?: unknown }): string {
  if (review.status === "sent") return `${noun} sent`;
  if (review.status === "confirmed") return `${noun} confirmed`;
  if (review.status === "unsettled") return review.failure ? `${noun} failed` : `${noun} sent`;
  return title;
}

/**
 * What a passed simulation means for the trader, said in a review before what signing would change
 * (#289: "It used 71,767 compute units" was met unexplained): the network would take the transaction,
 * and its compute units, when the RPC reports them, named for what they are.
 */
export function simulationPassed(computeUnits: number | null): string {
  const passed = "The simulation went through, so the network would take this transaction as it stands.";
  if (computeUnits === null) return passed;
  return `${passed} It used ${formatInteger(computeUnits)} compute units, the network's measure of the work a transaction does, within what one transaction may use.`;
}

/**
 * The trade box's closing line (docs/spec/pipescope-screens.md, Trade box, step 8), in plain words
 * where it said "One market, one hop, exact in" (#289): the swap trades with this market and no other,
 * and the amount typed is the exact one, or either amount where the box offers a fixed output.
 */
export function tradeBoxClosing(exactOutOffered: boolean): string {
  const exact = exactOutOffered ? "you choose which amount is exact: what you pay or, here, what you receive" : "what you pay is exactly the amount you type";
  return `Your swap trades with this market alone, and ${exact}. Every swap is simulated before your wallet is asked to sign. Devnet tokens have no value.`;
}
