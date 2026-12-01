// The market page's trade column beside the chart (docs/spec/pipescope-screens.md, Market page; #289):
// it stays in view as the page scrolls, and when it is taller than the window it moves with the page,
// so it never scrolls on its own and nothing in it is out of reach: scrolling down shows its foot,
// scrolling up brings its top back, and a column that grows (a review opened) moves nothing at once.

/**
 * How far from the window's top the column sticks, in pixels, after the page scrolled by `scrolled`
 * (down positive) from where it stuck at `top`: moved with the page, never lower than the gap and
 * never higher than leaves its foot the gap above the window's foot. A column that fits the window
 * stays at the gap.
 */
export function stickyTop({ top, scrolled, window, column, gap }: { top: number; scrolled: number; window: number; column: number; gap: number }): number {
  const highest = Math.min(gap, window - column - gap);
  return Math.min(gap, Math.max(highest, top - scrolled));
}
