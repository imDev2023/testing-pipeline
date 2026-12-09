// /fees (docs/spec/pipescope-telegram.md, Commands): the fee rates, as on Aviary's Fees page, every rate
// read from the API, which reads the fee's own configuration, so none is written here.
import { formatBps, formatTokenAmount } from "../format";
import { message, type Message } from "../message";
import type { FeesData } from "./data";
import { lines, paidIn, PAGES } from "./parts";

export function feesReply(origin: string, fees: FeesData): Message {
  return lines(message(origin), [
    (b) => b.text("The fees on a swap through Aviary:"),
    (b) => b.text(`Pipeline fee: ${formatBps(fees.pipeline_fee_bps)}, on every swap, to Pipeline's router.`),
    (b) => b.text(`Aviary fee: ${formatBps(fees.integrator_fee_bps)}, on swaps you pay in ${paidIn(fees)}, to Aviary's fee wallet; none on swaps paid in any other token.`),
    (b) => b.text("The strategy's own fees and taxes: set by each strategy, and included in its quote."),
    (b) => b.text(`Solana network fee: ${formatTokenAmount(BigInt(fees.network_fee_per_signature), 9)} SOL a signature, on every transaction.`),
    (b) => b.text("Every swap shows its own fees in the trade box before you sign."),
  ])
    .line()
    .line()
    .text("Devnet.")
    .button("Fees on Aviary", PAGES.fees)
    .build();
}
