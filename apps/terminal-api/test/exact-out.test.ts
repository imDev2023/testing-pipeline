// Exact out's amounts (#235, PIPESCOPE-175): the output asked of the strategy when Pipeline's fee comes
// out of it, and the swap's maximum input with the slippage accepted.
import { describe, expect, it } from "vitest";
import { maximumIn } from "../src/trading/prepare";
import { receivedForKept } from "../src/trading/quote";

describe("an exact-out output into the market's fee mint", () => {
  it("asks the strategy for the least amount that leaves the trader what they typed once Pipeline's fee is taken", () => {
    // Counterflow's guide, section 4: on devnet an X → SOL exact out that left the trader 4,832,456 lamports named 4,844,568.
    expect(receivedForKept(4_832_456n, 25)).toBe(4_844_568n);
    for (const kept of [1n, 2n, 399n, 400n, 401n, 10_000_000n]) {
      const r = receivedForKept(kept, 25);
      const fee = (x: bigint) => (x * 25n + 9_999n) / 10_000n;
      expect(r - fee(r)).toBeGreaterThanOrEqual(kept);
      expect(r - 1n - fee(r - 1n)).toBeLessThan(kept);
    }
  });
});

describe("an exact-out swap's maximum input", () => {
  it("is the charge with the slippage on top, rounded up", () => {
    expect(maximumIn(10_000_000n, 100)).toBe(10_100_000n);
    expect(maximumIn(1n, 1)).toBe(2n);
    expect(maximumIn(1_000n, 0)).toBe(1_000n);
  });
});
