// Counterflow's refusals in the guide's plain words (#235; "Counterflow markets in a trading terminal",
// Refusals): the innermost failing program says whose code it is, Counterflow's or the router's, and
// each code the guide lists has its sentence; any other is named with its code.
import { describe, expect, it } from "vitest";
import { counterflowSentence } from "../src/products/counterflow/refusals";
import { decodeFailure } from "../src/trading/failure";

const COUNTERFLOW = "9jd6k8HQkcU2jxe2AcTZVLDGccbo3S8Py6e6E6Aee7QP";
const ROUTER = "PiPEf4fFBpYXCtgfiWgVWzZNXnq2wZ7bnXidJCTwf34";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

const byCounterflow = (code: number, name: string) =>
  [
    `Program ${ROUTER} invoke [1]`,
    `Program ${COUNTERFLOW} invoke [2]`,
    `Program log: AnchorError thrown in programs/counterflow/src/lib.rs:1. Error Code: ${name}. Error Number: ${code}. Error Message: ${name}.`,
    `Program ${COUNTERFLOW} failed: custom program error: 0x${code.toString(16)}`,
    `Program ${ROUTER} failed: custom program error: 0x${code.toString(16)}`,
  ] as const;
const byRouter = (code: number, name: string) => [`Program log: AnchorError occurred. Error Code: ${name}. Error Number: ${code}. Error Message: ${name}.`, `Program ${ROUTER} failed: custom program error: 0x${code.toString(16)}`];

const sentence = (logs: readonly string[], code: number, context: Partial<Parameters<typeof counterflowSentence>[1]> = {}) =>
  decodeFailure({ InstructionError: [1, { Custom: code }] }, logs, {
    strategy: COUNTERFLOW,
    explain: (f) => counterflowSentence(f, { supportsExactOut: false, capacityLeft: null, inputToken: null, ...context }),
  }).sentence;

describe("Counterflow's own codes", () => {
  it("says a size that pays nothing pays nothing", () => {
    expect(sentence(byCounterflow(6001, "ZeroOutput"), 6001)).toBe("This size pays nothing; try a slightly different size.");
  });

  it("says shorting capacity is nearly full and names the most that can be bought now", () => {
    expect(sentence(byCounterflow(6004, "MintKappa"), 6004, { capacityLeft: "0.7372 SOL" })).toBe("Shorting capacity is nearly full. The most you can buy now is 0.7372 SOL.");
    expect(sentence(byCounterflow(6004, "MintKappa"), 6004)).toBe("Shorting capacity is nearly full. The market's Counterflow panel shows how much is left.");
  });

  it("tells exact-out refused by the pool apart by the market's flag", () => {
    expect(sentence(byCounterflow(6025, "ExactOutUnsupported"), 6025)).toBe("This market only takes trades with a fixed input amount.");
    expect(sentence(byCounterflow(6025, "ExactOutUnsupported"), 6025, { supportsExactOut: true })).toBe("This pair only takes trades with a fixed input amount.");
  });

  it("calls an account error the terminal's mistake", () => {
    expect(sentence(byCounterflow(6028, "WrongMint"), 6028)).toBe("The terminal built the transaction wrongly, so nothing was traded. Please report it.");
  });

  it("names any other code with its name and number", () => {
    expect(sentence(byCounterflow(6013, "InvalidState"), 6013)).toBe("The pool refused this trade (InvalidState, 6013). Nothing was traded.");
  });

  it("reads the strategy's code from its own line, not the router's 6020 that repeats as the error propagates", () => {
    expect(sentence(byCounterflow(6020, "SameMint"), 6020)).toBe("The pool refused this trade (SameMint, 6020). Nothing was traded.");
  });
});

describe("the router's codes on a Counterflow market", () => {
  it("says the price moved beyond the slippage limit for InsufficientOutput", () => {
    expect(sentence(byRouter(6020, "InsufficientOutput"), 6020)).toBe("The price moved beyond your slippage limit. Nothing was traded.");
  });

  it("says a market without exact-out takes fixed inputs only", () => {
    expect(sentence(byRouter(6016, "ExactOutUnsupported"), 6016)).toBe("This market only takes trades with a fixed input amount.");
  });

  it("calls a wrong fee account the terminal's mistake and names any other code", () => {
    expect(sentence(byRouter(6014, "WrongFeeAccount"), 6014)).toBe("The terminal built the transaction wrongly, so nothing was traded. Please report it.");
    expect(sentence(byRouter(6001, "Paused"), 6001)).toBe("Pipeline's router refused this trade (Paused, 6001). Nothing was traded.");
  });
});

describe("other programs on a Counterflow market", () => {
  it("names the token a wallet holds too little of", () => {
    const logs = ["Program log: Error: insufficient funds", `Program ${TOKEN} failed: custom program error: 0x1`];
    expect(sentence(logs, 1, { inputToken: "Short X" })).toBe("Your wallet holds less Short X than this trade needs. Nothing was traded.");
  });

  it("says a wallet with no SOL on this network cannot pay the fee, and an expired blockhash moved on", () => {
    expect(decodeFailure("AccountNotFound", [], { strategy: COUNTERFLOW, explain: (f) => counterflowSentence(f, { supportsExactOut: false, capacityLeft: null, inputToken: null }) }).sentence).toBe(
      "Your wallet has no SOL on this network to pay the transaction fee.",
    );
    expect(decodeFailure("BlockhashNotFound", [], { strategy: COUNTERFLOW, explain: (f) => counterflowSentence(f, { supportsExactOut: false, capacityLeft: null, inputToken: null }) }).sentence).toBe(
      "The network moved on before the transaction was sent. Try again.",
    );
  });
});

describe("a pool with no capacity left", () => {
  it("says shorting capacity is full rather than naming a most of nothing", () => {
    expect(sentence(byCounterflow(6004, "MintKappa"), 6004, { capacityLeft: "0 SOL, fees included", capacityFull: true })).toBe(
      "Shorting capacity is full: no BEAR can be bought until holders sell some. Selling BEAR still works.",
    );
  });
});
