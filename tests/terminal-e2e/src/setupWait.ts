// How long the global setup waits for the indexer's first reconciliation and ProgramData watch (#365).
// A fixed 180 s fitted a database the indexer had already filled, or the relay's answers already kept
// (#354), but not a fresh database read through public devnet's real limits, so the first run on a new
// database failed and only a rerun passed (#128's run of 2026-12-08). The wait goes on for as long as
// the indexer keeps moving, and says it stalled once nothing has moved for the stall window, so a stuck
// indexer still fails the run, with what it last saw. A job's failure alone does not end it: the cron
// runs every job again a minute later, and the indexer keeps its last error even after a success.

export const SETUP_WAIT = {
  /**
   * The longest the indexer may go without visible progress: past one reconciliation page at public
   * devnet's real limits, the slowest stretch between two writes (terminal-indexer's RECONCILE_PAGE of
   * 100 transactions, each a getTransaction at 10 and a new block's getBlock at 6 a 10 s window, about
   * 270 s), with room for the 10 s pauses another session's share of the address brings.
   */
  stallMs: 6 * 60_000,
  /**
   * The most the whole wait takes, even while the indexer moves: on devnet past the hour a cold backfill
   * of the router's history took (#354); on the recorded fixtures, where every answer is local and the
   * setup took well under the old 180 s, far inside CI's 45-minute job.
   */
  ceilingMs: { devnet: 90 * 60_000, fixtures: 5 * 60_000 },
  /** How often the wait says where the indexer has got to, so a long setup shows it is moving. */
  reportMs: 30_000,
} as const;

/** Watches what the indexer has done, as one string of everything that moves while it works, for progress. */
export class IndexerWait {
  private lastSeen: string | null = null;
  private readonly startedAt: number;
  private readonly ceilingMs: number;
  private movedAt: number;

  /** `ceilingMs`: SETUP_WAIT.ceilingMs of the run's RPC. */
  constructor(startedAt: number, ceilingMs: number) {
    this.startedAt = startedAt;
    this.ceilingMs = ceilingMs;
    this.movedAt = startedAt;
  }

  /**
   * Why the wait should end in failure at `now`, given what the indexer has done by then (`seen`, which
   * only progress changes), or null to keep waiting; `lastError`, the indexer's last failure, is named
   * in the reason and never counts as progress, since each failure carries its own time.
   */
  see(now: number, seen: string, lastError: string | null = null): string | null {
    if (seen !== this.lastSeen) {
      this.lastSeen = seen;
      this.movedAt = now;
    }
    const last = `last seen: ${seen}${lastError ? `; the indexer's last error: ${lastError}` : ""}`;
    if (now - this.startedAt >= this.ceilingMs) return `the indexer had not reconciled after ${this.ceilingMs / 1000} s, though it was still moving (${last})`;
    if (now - this.movedAt >= SETUP_WAIT.stallMs) return `the indexer made no progress for ${SETUP_WAIT.stallMs / 1000} s (${last})`;
    return null;
  }
}
