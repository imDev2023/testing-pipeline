// How long the global setup waits for the indexer's first reconciliation and ProgramData watch (#365).
// A fixed 180 s fitted a database the indexer had already filled, or the relay's answers already kept
// (#354), but not a fresh database read through public devnet's real limits, so the first run on a new
// database failed and only a rerun passed (#128's run of 2026-12-08). The wait goes on for as long as
// the indexer keeps moving, and says it stalled once nothing has moved for the stall window, so a stuck
// indexer still fails the run, with what it last saw.

export const SETUP_WAIT = {
  /**
   * The longest the indexer may go without visible progress: past one reconciliation page at public
   * devnet's real limits, the slowest stretch between two writes (terminal-indexer's RECONCILE_PAGE of
   * 100 transactions, each a getTransaction at 10 and a new block's getBlock at 6 a 10 s window, about
   * 270 s), with room for the 10 s pauses another session's share of the address brings.
   */
  stallMs: 6 * 60_000,
  /** The most the whole wait takes, even while the indexer moves: past the hour a cold backfill of the router's history took (#354). */
  ceilingMs: 90 * 60_000,
  /** How often the wait says where the indexer has got to, so a long setup shows it is moving. */
  reportMs: 30_000,
} as const;

/** Watches what the indexer has done, as one string of everything that moves while it works, for progress. */
export class IndexerWait {
  private lastSeen: string | null = null;
  private readonly startedAt: number;
  private movedAt: number;

  constructor(startedAt: number) {
    this.startedAt = startedAt;
    this.movedAt = startedAt;
  }

  /** Why the wait should end in failure at `now`, given what the indexer shows then, or null to keep waiting. */
  see(now: number, seen: string): string | null {
    if (seen !== this.lastSeen) {
      this.lastSeen = seen;
      this.movedAt = now;
    }
    if (now - this.startedAt >= SETUP_WAIT.ceilingMs) return `the indexer had not reconciled after ${SETUP_WAIT.ceilingMs / 1000} s, though it was still moving (last seen: ${seen})`;
    if (now - this.movedAt >= SETUP_WAIT.stallMs) return `the indexer made no progress for ${SETUP_WAIT.stallMs / 1000} s (last seen: ${seen})`;
    return null;
  }
}
