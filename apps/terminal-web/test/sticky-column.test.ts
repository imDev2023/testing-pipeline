// The market page's trade column beside the chart (#289): it stays in view as the page scrolls, and when
// it is taller than the window it moves with the page, never scrolling on its own: scrolling down shows
// its foot, scrolling up brings its top back, and growing (a review opened) moves nothing at once.
import { describe, expect, it } from "vitest";
import { stickyTop } from "@/stickyColumn";

const window = 900;
const gap = 16;

describe("the trade column's place in the window", () => {
  it("keeps a column that fits the window at the gap from its top, however the page scrolls", () => {
    expect(stickyTop({ top: gap, scrolled: 500, window, column: 600, gap })).toBe(16);
    expect(stickyTop({ top: gap, scrolled: -500, window, column: 868, gap })).toBe(16);
  });

  it("moves a taller column up with the page as it scrolls down, until its foot is the gap above the window's foot (#289: 951 px in a 900 px window)", () => {
    expect(stickyTop({ top: gap, scrolled: 40, window, column: 951, gap })).toBe(-24);
    expect(stickyTop({ top: -24, scrolled: 30, window, column: 951, gap })).toBe(-54);
    expect(stickyTop({ top: -54, scrolled: 30, window, column: 951, gap })).toBe(-67);
    expect(stickyTop({ top: gap, scrolled: 2_000, window, column: 951, gap })).toBe(-67);
  });

  it("brings a taller column's top back as the page scrolls up, as far as the gap", () => {
    expect(stickyTop({ top: -67, scrolled: -30, window, column: 951, gap })).toBe(-37);
    expect(stickyTop({ top: -67, scrolled: -500, window, column: 951, gap })).toBe(16);
  });

  it("leaves a column where it is when it grows, so opening a review moves nothing the reader just clicked (code review)", () => {
    expect(stickyTop({ top: gap, scrolled: 0, window, column: 1_100, gap })).toBe(16);
    expect(stickyTop({ top: -40, scrolled: 0, window, column: 1_100, gap })).toBe(-40);
  });

  it("brings a column back into the window when it shrinks", () => {
    expect(stickyTop({ top: -216, scrolled: 0, window, column: 951, gap })).toBe(-67);
    expect(stickyTop({ top: -216, scrolled: 0, window, column: 600, gap })).toBe(16);
  });
});
