// The market page's trade column beside the chart (docs/spec/pipescope-screens.md, Market page; #289):
// it stays in view as the page scrolls, and when it is taller than the window it scrolls with the page
// until its foot shows and stays there, so it never scrolls on its own and nothing in it is out of reach.

/**
 * How far from the window's top the column sticks, in pixels: the gap when the column fits the window
 * with a gap at each end, else less, below zero when need be, so its foot stops the gap above the
 * window's foot.
 */
export function stickyTop({ window, column, gap }: { window: number; column: number; gap: number }): number {
  return Math.min(gap, window - column - gap);
}
