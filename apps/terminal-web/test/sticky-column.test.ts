// The market page's trade column beside the chart (#289): it stays in view as the page scrolls, and when
// it is taller than the window it scrolls with the page until its foot shows, so it never scrolls on its
// own and nothing in it is out of reach.
import { describe, expect, it } from "vitest";
import { stickyTop } from "@/stickyColumn";

describe("the trade column's place in the window", () => {
  it("keeps a column that fits the window at the gap from its top", () => {
    expect(stickyTop({ window: 900, column: 600, gap: 16 })).toBe(16);
    expect(stickyTop({ window: 900, column: 868, gap: 16 })).toBe(16);
  });

  it("lets a column taller than the window rise until its foot is the gap above the window's foot (#289: 951 px in a 900 px window)", () => {
    expect(stickyTop({ window: 900, column: 951, gap: 16 })).toBe(-67);
    expect(stickyTop({ window: 800, column: 1400, gap: 16 })).toBe(-616);
  });
});
