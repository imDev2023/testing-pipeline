// The trade box's words in plain language (#289): a newcomer met "It used 71,767 compute units" and
// "One market, one hop, exact in" with nothing saying what either meant for them.
import { describe, expect, it } from "vitest";
import { simulationPassed, tradeBoxClosing } from "@/review";

describe("a passed simulation", () => {
  it("says what passing means for the trader, and what its compute units are", () => {
    expect(simulationPassed(71_767)).toBe(
      "The simulation went through, so the network would take this transaction as it stands. It used 71,767 compute units, the network's measure of the work a transaction does, within what one transaction may use.",
    );
  });

  it("leaves the compute units out when the RPC did not report them", () => {
    expect(simulationPassed(null)).toBe("The simulation went through, so the network would take this transaction as it stands.");
  });

  it("never names compute units bare, or a hop", () => {
    expect(simulationPassed(1)).toMatch(/compute units, the network's measure/);
    expect(`${tradeBoxClosing(false)} ${tradeBoxClosing(true)}`).not.toMatch(/hop|exact in/i);
  });
});

describe("the trade box's closing line", () => {
  it("says the swap trades with this one market and that the amount paid is the one fixed", () => {
    expect(tradeBoxClosing(false)).toBe(
      "Your swap trades with this market alone, and what you pay is exactly the amount you type. Every swap is simulated before your wallet is asked to sign. Devnet tokens have no value.",
    );
  });

  it("where the box offers a fixed output, says either amount can be the fixed one", () => {
    expect(tradeBoxClosing(true)).toBe(
      "Your swap trades with this market alone, and you choose which amount is exact: what you pay or, here, what you receive. Every swap is simulated before your wallet is asked to sign. Devnet tokens have no value.",
    );
  });
});
