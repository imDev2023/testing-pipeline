// Counterflow's refusals in its terminal guide's plain words (#235; "Counterflow markets in a trading
// terminal", Refusals, and "Counterflow for integrators", section 5). The failure is already decoded
// from the innermost failing program's line (../../trading/failure), so a code is read as that
// program's: Counterflow's and the router's both number from 6000, and the router repeats a
// strategy's code as the error propagates. Every sentence ends by saying nothing was traded where the
// guide does, since a refusal moves nothing.
import { PIPELINE_PROGRAM_ADDRESS, SYSTEM_PROGRAM_ADDRESS, TOKEN_2022_PROGRAM_ADDRESS, TOKEN_PROGRAM_ADDRESS } from "@pipeline-sol/sdk";
import type { Failure } from "../../contract";
import { PIPELINE_RATE_BPS } from "../../trading/fees";
import { COUNTERFLOW } from "./config";

/** Every code Counterflow's program has, for naming the ones the guide gives no sentence. */
const NAMES = [
  "ZeroInput", "ZeroOutput", "BurnExceedsSupply", "MintCapacityRegime", "MintKappa", "MintDiscriminant", "OutOfRange", "Solver", "InvalidY0", "InvalidQ0",
  "InvalidRMax", "InvalidKappa", "InvalidFee", "InvalidState", "MathOverflow", "DivisionByZero", "Internal", "BadInitData", "NotPipeline", "UnsupportedTokenProgram",
  "SameMint", "NotSeeded", "AlreadySeeded", "NotSeedAuthority", "BadSeedRequest", "ExactOutUnsupported", "BadDirection", "WrongVault", "WrongMint", "WrongTokenProgram",
  "WrongStrategyAccounts", "OutputIsPoolAccount", "AmountMismatch", "BurnExceedsMintSupply", "NotTokenAccount", "XBackingViolated", "QuoteBackingViolated", "WrongFeeRecipient", "SeedAmountMismatch", "FeesOverflow",
  "BadSeedCreateRequest", "WrongMarketState", "VaultNotClean", "UnsupportedMintExtension", "ExactOutInputAboveMaximum", "InputIsPoolAccount", "SupplyOverflow", "RateZero", "ExceedsEntitlement", "BelowMinimum",
  "GraceNotOver", "RhoAboveMax", "FeeBelowRentMinimum", "NotRentPool", "NotFeeRecipient",
];

const BUILT_WRONGLY = "The terminal built the transaction wrongly, so nothing was traded. Please report it.";
const FIXED_INPUT_MARKET = "This market only takes trades with a fixed input amount.";
/** Counterflow's account errors: the transaction was built wrongly, not refused on its merits. */
const ACCOUNT_ERRORS = new Set([6018, 6026, 6027, 6028, 6029, 6030, 6031, 6032, 6045]);
/** The router's codes for accounts that do not match the market. */
const ROUTER_BUILT_WRONGLY = new Set([6008, 6009, 6010, 6011, 6012, 6013, 6014, 6017, 6018, 6019, 6026]);

export type RefusalContext = {
  /** The router market's `supports_exact_out`, which tells the two exact-out refusals apart. */
  supportsExactOut: boolean;
  /** The capacity left before the mint cap, written as the trade box would type it, when it was read with the quote and the trader pays in QUOTE. */
  capacityLeft: string | null;
  /** The read with the quote found no capacity left at all. */
  capacityFull?: boolean;
  /** The mint paid with, as its name reads, for a wallet that holds too little of it. */
  inputToken: string | null;
};

const counterflowCode = (number: number, name: string | null, context: RefusalContext): string => {
  switch (number) {
    case 6004:
      if (context.capacityFull) return "Shorting capacity is full: no BEAR can be bought until holders sell some. Selling BEAR still works.";
      return context.capacityLeft ? `Shorting capacity is nearly full. The most you can buy now is ${context.capacityLeft}.` : "Shorting capacity is nearly full. The market's Counterflow panel shows how much is left.";
    case 6003:
      return "Shorts are closed after a large fall in X. They reopen when X rises or holders sell BEAR. Selling BEAR still works.";
    case 6005:
    case 6046:
      return "Too large to buy at once; try a smaller amount.";
    case 6001:
      return "This size pays nothing; try a slightly different size.";
    case 6021:
      return "This market has not opened yet.";
    case 6043:
      return "Trading X here is suspended. Selling BEAR for QUOTE still works.";
    case 6000:
      return "Enter an amount above zero.";
    case 6002:
    case 6033:
      return "That is more BEAR than is outstanding in this market. Nothing was traded.";
    case 6006:
    case 6007:
      return "The pool cannot settle this size; try a different size.";
    case 6025:
      return context.supportsExactOut ? "This pair only takes trades with a fixed input amount." : FIXED_INPUT_MARKET;
    case 6044:
      return "The price moved beyond your limit: this output now costs more than the most you set. Nothing was traded.";
    default:
      if (ACCOUNT_ERRORS.has(number)) return BUILT_WRONGLY;
      return `The pool refused this trade (${name ?? NAMES[number - 6000] ?? "an error"}, ${number}). Nothing was traded.`;
  }
};

const routerCode = (number: number, name: string | null): string => {
  if (number === 6020) return "The price moved beyond your slippage limit. Nothing was traded.";
  if (number === 6016) return FIXED_INPUT_MARKET;
  if (ROUTER_BUILT_WRONGLY.has(number)) return BUILT_WRONGLY;
  return `Pipeline's router refused this trade (${name ?? "an error"}, ${number}). Nothing was traded.`;
};

const rawNames = (raw: string, name: string) => raw === name || raw.includes(`"${name}"`);

/** The guide's sentence for a failure on a Counterflow market, or null where Aviary's own says it as well. */
export function counterflowSentence(failure: Failure, context: RefusalContext): string | null {
  const { program, number, name, raw } = failure;
  if (program === COUNTERFLOW.program && number !== null) return counterflowCode(number, name, context);
  if (program === PIPELINE_PROGRAM_ADDRESS && number !== null) return routerCode(number, name);
  if ((program === TOKEN_PROGRAM_ADDRESS || program === TOKEN_2022_PROGRAM_ADDRESS) && number === 1) {
    return `Your wallet holds less ${context.inputToken ?? "of the token paid"} than this trade needs. Nothing was traded.`;
  }
  if (program === SYSTEM_PROGRAM_ADDRESS && failure.class === "too_little") {
    return `Your wallet holds less SOL than this trade needs (the amount, Pipeline's ${PIPELINE_RATE_BPS / 100}% and the network fee). Nothing was traded.`;
  }
  if (program !== null) return null;
  if (rawNames(raw, "AccountNotFound") || rawNames(raw, "InsufficientFundsForFee")) return "Your wallet has no SOL on this network to pay the transaction fee.";
  if (raw.includes("InsufficientFundsForRent")) return "Not enough SOL is left to keep the new token account open (its rent deposit). Try a smaller amount.";
  if (rawNames(raw, "BlockhashNotFound")) return "The network moved on before the transaction was sent. Try again.";
  return null;
}
