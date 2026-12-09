// The global setup's wait for the indexer (src/setupWait.ts, #365): it waits as long as the indexer
// keeps moving, says so when it stops, and never waits past its ceiling. `pnpm --filter terminal-e2e test`.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { IndexerWait, SETUP_WAIT } from "./setupWait.ts";

const MINUTE = 60_000;
const CEILING = SETUP_WAIT.ceilingMs.devnet;

describe("the global setup's wait for the indexer", () => {
  it("keeps waiting past a fixed timeout while the indexer keeps moving, as a fresh database's backfill does through devnet's limits", () => {
    const wait = new IndexerWait(0, CEILING);
    for (let t = 0; t <= 40 * MINUTE; t += MINUTE) assert.equal(wait.see(t, `rows ${t}`), null);
  });

  it("says the indexer stalled once nothing has moved for the stall window, naming what it last saw and for how long", () => {
    const wait = new IndexerWait(0, CEILING);
    assert.equal(wait.see(0, "rows 1"), null);
    assert.equal(wait.see(MINUTE, "rows 2"), null);
    assert.equal(wait.see(MINUTE + SETUP_WAIT.stallMs - 1, "rows 2"), null);
    assert.equal(wait.see(MINUTE + SETUP_WAIT.stallMs, "rows 2"), `the indexer made no progress for ${SETUP_WAIT.stallMs / 1000} s (last seen: rows 2)`);
  });

  it("gives the stall window back whenever anything moves again", () => {
    const wait = new IndexerWait(0, CEILING);
    wait.see(0, "a");
    assert.equal(wait.see(SETUP_WAIT.stallMs - 1, "b"), null);
    assert.equal(wait.see(2 * SETUP_WAIT.stallMs - 2, "b"), null);
  });

  it("never waits past its ceiling, even while the indexer moves", () => {
    const wait = new IndexerWait(0, CEILING);
    assert.equal(wait.see(CEILING - 1, "x"), null);
    assert.equal(wait.see(CEILING, "y"), `the indexer had not reconciled after ${CEILING / 1000} s, though it was still moving (last seen: y)`);
  });

  it("keeps waiting through a job's failure while the indexer moves, and names the last one when it stalls, never counting a new failure as progress", () => {
    const wait = new IndexerWait(0, CEILING);
    assert.equal(wait.see(0, "rows 1", "t0 reconciling the strategy programs: 429"), null);
    assert.equal(wait.see(MINUTE, "rows 2", "t0 reconciling the strategy programs: 429"), null);
    assert.equal(wait.see(MINUTE + SETUP_WAIT.stallMs - 1, "rows 2", "t1 reconciling the strategy programs: 429"), null);
    assert.equal(
      wait.see(MINUTE + SETUP_WAIT.stallMs, "rows 2", "t2 reconciling the strategy programs: 429"),
      `the indexer made no progress for ${SETUP_WAIT.stallMs / 1000} s (last seen: rows 2; the indexer's last error: t2 reconciling the strategy programs: 429)`,
    );
  });

  it("waits on the recorded fixtures only as long as a local answer needs, well inside CI's 45-minute job", () => {
    const wait = new IndexerWait(0, SETUP_WAIT.ceilingMs.fixtures);
    assert.ok(SETUP_WAIT.ceilingMs.fixtures <= 10 * MINUTE);
    assert.match(wait.see(SETUP_WAIT.ceilingMs.fixtures, "z") ?? "", /^the indexer had not reconciled after /);
  });

  it("allows a whole reconciliation page at public devnet's real limits between two signs of progress, and a cold backfill's hour in all", () => {
    // RECONCILE_PAGE (terminal-indexer's history.ts) transactions, each a getTransaction at 10 a window and a getBlock at 6 a window.
    assert.ok(SETUP_WAIT.stallMs >= 100 * (10_000 / 10 + 10_000 / 6));
    assert.ok(CEILING >= 60 * MINUTE);
  });
});
