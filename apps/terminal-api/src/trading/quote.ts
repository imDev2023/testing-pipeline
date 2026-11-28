// A quote while the trader types (docs/spec/pipescope-architecture.md, Trading path, step 1;
// PIPESCOPE-34, PIPESCOPE-76): the amount typed worked back to what goes into the market, then the
// strategy's own `pipeline_quote`, run by RPC simulation through Pipeline's SDK on Aviary's RPC, with
// the accounts the strategy asks for. The rates it was worked out at come back with it, so the trade
// box shows exactly the rate the swap is built from.
import {
  buildQuoteInstruction,
  buildSimulationTransaction,
  DEFAULT_COMPUTE_LIMIT,
  getQuoteResultCodec,
  marketViewFeeSide,
  quoteStrategy,
  resolveAccounts,
  SimulationError,
  TradeMode,
  type FeeSide,
  type TradeRequest,
} from "@pipeline-sol/sdk";
import { address, getBase64Encoder, type AccountMeta, type Address, type Rpc, type SolanaRpcApi } from "@solana/kit";
import { HTTPException } from "hono/http-exception";
import type { Quote } from "../contract";
import type { IntegratorFeeVar } from "../env";
import { tradeContext, type TradeContext } from "../products/trading";
import { feeOf, keptAfterOutputFee, splitTyped, type TypedSplit } from "./amounts";
import { decodeFailure } from "./failure";
import { integratorFee, PIPELINE_RATE_BPS } from "./fees";
import type { TradeMarket } from "./market";

/** Quotes and simulations read the chain at `confirmed`, the commitment trades confirm at, so a quote never trails the last swap. */
export const COMMITMENT = "confirmed";

const base64 = getBase64Encoder();

/** A refusal from the strategy or the chain, decoded, which the routes answer with a 422 and the failure. */
export class Refused extends Error {
  constructor(
    readonly failure: ReturnType<typeof decodeFailure>,
    readonly logs: readonly string[] = [],
  ) {
    super(failure.sentence);
  }
}

export type TradeModeName = "exact_in" | "exact_out";

export type QuoteInput = {
  market: TradeMarket;
  inputMint: string;
  outputMint: string;
  /** Exact in: everything that leaves the wallet, fees included. Exact out: what the trader is to receive. */
  typed: bigint;
  trader: Address | null;
  mode?: TradeModeName;
};

/** A quote, and what building its swap needs: the trade request, the strategy's accounts, the side Pipeline's fee is paid on and the strategy's own trading rules. */
export type QuoteResult = { quote: Quote; trade: TradeRequest; strategyAccounts: AccountMeta[]; feeSide: FeeSide; integratorAccount: Address | null; rules: TradeContext };

const CLOCK = "SysvarC1ock11111111111111111111111111111111" as Address;
/** A quote's return data: two u64s, which the runtime reports with its trailing zero bytes removed. */
const QUOTE_RESULT_BYTES = 16;

/** The least amount arriving that leaves the trader `kept` once Pipeline's fee is taken from it. */
export function receivedForKept(kept: bigint, pipelineBps: number): bigint {
  let received = (kept * 10_000n) / BigInt(10_000 - pipelineBps);
  while (received - feeOf(received, pipelineBps) < kept) received += 1n;
  while (received > 0n && received - 1n - feeOf(received - 1n, pipelineBps) >= kept) received -= 1n;
  return received;
}

/**
 * The strategy's quote by simulation with the Clock sysvar returned beside it, for a strategy whose
 * price moves with the clock: the second it ran at is the second a swap landing in the next block runs
 * at, and the quote is true for that second only (Counterflow's pools with rent, #235).
 */
async function quoteAtClock(rpc: Rpc<SolanaRpcApi>, market: TradeMarket, trade: TradeRequest, strategyAccounts: AccountMeta[], feePayer: Address) {
  const instruction = await buildQuoteInstruction(market.view, trade, strategyAccounts);
  const wire = buildSimulationTransaction(instruction, feePayer, DEFAULT_COMPUTE_LIMIT);
  const { value } = await rpc.simulateTransaction(wire, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: COMMITMENT, accounts: { addresses: [CLOCK], encoding: "base64" } }).send();
  if (value.err !== null) throw new SimulationError("strategy call failed in simulation", value.err, value.logs);
  const returned = value.returnData;
  if (returned && returned.programId !== instruction.programAddress) throw new SimulationError(`return data came from ${returned.programId}`, null, value.logs);
  const data = returned ? base64.encode(returned.data[0]) : new Uint8Array();
  // As the SDK reads it: trailing zero bytes are dropped by the runtime, and anything longer is not a quote.
  if (data.length > QUOTE_RESULT_BYTES) throw new SimulationError("malformed return data", null, value.logs);
  const bytes = new Uint8Array(QUOTE_RESULT_BYTES);
  bytes.set(data);
  const clock = value.accounts?.[0];
  const pricedAt = clock ? Number(new DataView(base64.encode(clock.data[0] as string).buffer).getBigInt64(32, true)) : null;
  return { quote: getQuoteResultCodec().decode(bytes), unitsConsumed: value.unitsConsumed ?? null, pricedAt };
}

export async function quoteTyped(rpc: Rpc<SolanaRpcApi>, setting: IntegratorFeeVar, { market, inputMint, outputMint, typed, trader, mode = "exact_in" }: QuoteInput): Promise<QuoteResult> {
  const fee = integratorFee(setting);
  const inputIndex = market.mints.findIndex((m) => m.address === inputMint);
  const outputIndex = market.mints.findIndex((m) => m.address === outputMint);
  if (inputIndex < 0 || outputIndex < 0 || inputIndex === outputIndex) throw new HTTPException(400, { message: "input_mint and output_mint are two different mints of this market." });
  // The integrator fee only when the trader pays in a fee mint (PIPESCOPE-11).
  const integratorAccount = fee.accounts[inputMint] ? address(fee.accounts[inputMint]) : null;
  const integratorBps = integratorAccount ? fee.bps : 0;
  const feeSide = marketViewFeeSide(market.view, address(outputMint));
  // The strategy's own trading rules: Aviary's defaults unless a product module names its program.
  let rules: TradeContext;
  try {
    rules = await tradeContext(rpc, market, { integratorBps: (mint) => (fee.accounts[mint] ? fee.bps : 0) });
  } catch (e) {
    const raw = (e instanceof Error ? e.message : String(e)).replace(/https?:\/\/\S+/g, "the RPC");
    throw new Refused({ class: "unavailable", sentence: "This market's state could not be read for a quote. Try again in a moment.", name: null, number: null, message: null, program: null, raw });
  }
  if (rules.refusal) throw new HTTPException(422, { message: rules.refusal });
  const exactOut = mode === "exact_out";
  if (exactOut) {
    const allowed = rules.exactOut(inputIndex, outputIndex);
    if (!allowed.ok) throw new HTTPException(400, { message: allowed.sentence });
  }

  let trade: TradeRequest;
  let split: TypedSplit | null = null;
  if (exactOut) {
    // The amount typed is what the trader keeps; into the fee mint the strategy is asked for that plus Pipeline's fee.
    const request = feeSide === "output" ? receivedForKept(typed, PIPELINE_RATE_BPS) : typed;
    trade = { mode: TradeMode.ExactOut, inputIndex, outputIndex, amount: request, trader, extra: new Uint8Array() };
  } else {
    split = splitTyped(typed, { feeSide, pipelineBps: PIPELINE_RATE_BPS, integratorBps });
    if (split.netSent === 0n) throw new HTTPException(400, { message: "This amount is too small to pay the fees and still send anything into the market." });
    trade = { mode: TradeMode.ExactIn, inputIndex, outputIndex, amount: split.netSent, trader, extra: new Uint8Array() };
  }
  // The fee wallet pays the simulation's fee (it does not sign), so a quote works before a wallet holds any SOL.
  const feePayer = address(fee.wallet);
  try {
    const strategyAccounts = await resolveAccounts(rpc, market.view, trade, feePayer, { commitment: COMMITMENT });
    const { quote, unitsConsumed, pricedAt } = rules.clocked(inputIndex, outputIndex)
      ? await quoteAtClock(rpc, market, trade, strategyAccounts, feePayer)
      : { ...(await quoteStrategy(rpc, market.view, trade, strategyAccounts, feePayer, { commitment: COMMITMENT })), pricedAt: null };
    // Exact out: the strategy names the input it charges for the output asked; the fees on the input are worked out on that charge.
    const netSent = exactOut ? quote.amountIn : split!.netSent;
    const pipelineFee = feeSide === "output" ? feeOf(quote.amountOut, PIPELINE_RATE_BPS) : exactOut ? feeOf(netSent, PIPELINE_RATE_BPS) : split!.pipelineFeeOnInput;
    const integrator = exactOut ? feeOf(netSent, integratorBps) : split!.integratorFee;
    const totalSpend = exactOut ? netSent + (feeSide === "input" ? pipelineFee : 0n) + integrator : split!.totalSpend;
    return {
      trade,
      strategyAccounts,
      feeSide,
      integratorAccount,
      rules,
      quote: {
        market: market.address,
        input_mint: inputMint,
        output_mint: outputMint,
        mode,
        amount: String(typed),
        fee_side: feeSide,
        pipeline_fee_bps: PIPELINE_RATE_BPS,
        integrator_fee_bps: integratorBps,
        net_sent: String(netSent),
        pipeline_fee: String(pipelineFee),
        pipeline_fee_mint: feeSide === "output" ? outputMint : inputMint,
        integrator_fee: String(integrator),
        total_spend: String(totalSpend),
        strategy_amount_out: String(quote.amountOut),
        expected_out: String(feeSide === "output" ? keptAfterOutputFee(quote.amountOut, PIPELINE_RATE_BPS) : quote.amountOut),
        compute_units: unitsConsumed === null ? null : Number(unitsConsumed),
        priced_at: pricedAt,
        min_slippage_bps: rules.minSlippageBps(inputIndex, outputIndex),
      },
    };
  } catch (e) {
    if (e instanceof SimulationError) {
      const failure = decodeFailure(e.err, e.logs, { strategy: market.view.strategyProgram, explain: (f) => rules.explain(f, { input: inputIndex }) });
      // The fee wallet pays for a quote's simulation, so a fee payer that cannot pay is Aviary's, never the trader's.
      if (failure.class === "too_little" && failure.program === null) {
        console.error("the fee wallet cannot pay for quotes' simulations: fund it", failure.raw);
        throw new Refused({ ...failure, class: "unavailable", sentence: "Aviary cannot quote right now: the wallet that pays for its quotes' simulations holds too little SOL. Try again later." }, e.logs);
      }
      throw new Refused(failure, e.logs);
    }
    throw e;
  }
}
