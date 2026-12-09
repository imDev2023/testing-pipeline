# Buy wall AMM staking: review round 2

Round 2 of the internal adversarial review of the buy wall AMM's staking, run in [Buy wall AMM: hardening of staking](https://github.com/imDev2023/testing-pipeline/issues/326) on 2026-12-08, after round 1's fixes landed (commits `bd37515` and `994c55a`).
It is not an audit and no external review has been done; [staking-round-1.md](staking-round-1.md) describes each original finding, and this file follows the format of the market code's [round-2.md](round-2.md).
Round 2 had three parts:

1. **Verification** of round 1 against `bd37515`: every finding with a code fix or a pending answer, S007, which was hardened, and S003 and S009, whose invariants the fixes could most easily have broken; each attack re-run with round 1's exact-integer models and the changed `add` and `unstake` ported in, and each regression test read for whether it exercises the attack.
2. **A re-review of the program code the fixes changed**, `git diff c222a6f bd37515 -- programs/buy-wall-amm/src programs/buy-wall-amm/metadata.json`, each changed function read whole, looking for new weaknesses rather than re-checking round 1 (R2-01 to R2-05).
3. **A re-review of the release gate's records, the tests and the proofs** the fixes changed (`programs/release-gate`, the buy wall and lending gates, `tests/`, `proofs/` and `src/staking.rs`), with every new Z3 claim mutated and the property test's tolerance replayed in an exact model (R2G-01 to R2G-12).

Round 2's own fixes are commit `2cd0188`.
Code locations are relative to `programs/buy-wall-amm/` at `bd37515`, the commit every part read, unless they start with `programs/` or `docs/`.
Dispositions are as of 2026-12-08: "fixed" means fixed in #326, in `2cd0188` unless another commit is named.
The review's working files (the verify report, the two re-review notes and their models) are kept out of the repo; this file is the record.

## Summary

- Of the 12 round 1 findings verified, 6 are fixed (S002, S004, S005, S006, S007, S017), 1 is partly fixed (S019), 3 wait for the owner's answers as round 1 recorded (S001, S010, S012), and S003 and S009 still hold; no fix caused a regression.
- The verification left two residuals and new numbers for a question: dust returned shortly before the stream's end kept the seconds left (fixed), new positions in a replayed pool do not void a gate record (Info, by design), and S012's back-loading costs far less than round 1 priced it (folded into question 2).
- The program re-review found one Low (R2-01, chopped arrivals shorten the weighted window) and four Info, and no Critical, High or Medium.
- The gate, tests and proofs re-review found five Lows (R2G-01, R2G-02, R2G-03, R2G-05, R2G-09) and seven Info, and no Critical, High or Medium: lost coverage, proof claims that did not pin what they named, and comments that overstated a test.
- What was done: R2-02, R2-03, R2-04, the S004 residual, R2G-01 to R2G-06, R2G-08, R2G-09 and R2G-12 are fixed; R2-01 is signed off by the owner with S012 (answer 2a of 2026-12-09); R2-05, the S019 residual and R2G-07 are Info and not gated; R2G-10 and R2G-11 are confirmations.
- An end-to-end run on a local validator with devnet's router passed the buy wall demo's 17 steps, and the release gate replayed a stake pool and its position under both builds; a pool opened after the run made `verify-record` refuse the record.

| Severity | Found in round 2 | Fixed in #326 | Signed off by the owner | Not gated or confirmation |
| --- | --- | --- | --- | --- |
| Low | 6 | 5 (R2G-01, R2G-02, R2G-03, R2G-05, R2G-09) | 1 (R2-01, answer 2a) | - |
| Info | 11, and 2 verification residuals | 7 (R2-02, R2-03, R2-04, R2G-04, R2G-06, R2G-08, R2G-12) and the S004 residual | - | 4 (R2-05, R2G-07, R2G-10, R2G-11) and the S019 residual |

## Verification of round 1

Status is the verifier's verdict on the code at `bd37515`; the disposition is as of 2026-12-08.

| ID | Round 1 | Verdict | Evidence | Regression | Disposition |
| --- | --- | --- | --- | --- | --- |
| S001 | Confirmed, Low | Signed off by the owner on 2026-12-09 (answer 1a on #326) | The cap step, `settle` and `stream_rewards` are unchanged; with the shipped window the washer's take moves by at most 0.05 points (defaults with no followers +6.30% against +6.28%) | None | Question 1 on #326 |
| S002 | Confirmed, Medium | Fixed | `ensure_staker_account` (`src/stake_accounts.rs:87-115`) accepts the staker's associated token account or an existing account of the mint whose owner field is the staker; after `SetAuthority(AccountOwner)` the staker exits into a fresh account, and the reassigned account, the thief's, the stake vault and a missing non-associated address are refused (`sos_s002_*`) | None | Fixed |
| S003 | Not vulnerable | Holds | The exit path gained only saturating writes and lost the status check; 3,000 full-range sequences with the shipped `withdraw` and `stream` never refused an exit; round 1's 27-claim exit induction re-proved unchanged | None | Not vulnerable |
| S004 | Confirmed, Low | Fixed, one Info residual | Every round 1 scenario now pays its dust to the next staker (4,973 of 4,974 units a year later, where `c222a6f` paid 0); states with stakers and frozen `unreleased` fell from 2,228 to 0 in round 1's fuzz | None | Fixed; the residual fixed in `2cd0188` |
| S005 | Confirmed, Low | Fixed | The shipped `add` equals round 1's modelled weighted rule on 195,097 random states; tail at day 7 0.0% at every cadence, mean lag 3.50 days, cohort case 48.57% / 51.43%; 12,626 full-range arrivals all within the window's bounds | None | Fixed |
| S006 | Confirmed, Low | Fixed | `reward_budget_left` equals round 1's predicate on 100,000 random markets; over 2,000 adversarial markets the budget reached 0 in 1,402 and nothing was earned after it | None | Fixed |
| S007 | Not vulnerable, Info | Fixed (both required items) | `check_pool` no longer reads the status; `claim` and `unstake` pass on a market written to status 3 while `stake` is refused | None | Hardened |
| S009 | Not vulnerable | Holds | Both changes write only `end`; vault backing, the sum ledgers, invariant I, each staker's exact upper bound and the exact wrap checked after every step of 3,000 sequences | None | Not vulnerable |
| S010 | Potential, Low | Signed off by the owner on 2026-12-09 (answer 1a on #326) | As S001; the S006 guard narrows where it applies to markets whose recipient is the pool and that have budget left | None | Question 1 on #326 |
| S012 | Potential, Low | Signed off by the owner on 2026-12-09 (answer 2a on #326), at the lower cost round 2 measured | `released` and `accrue` are unchanged | None | Question 2 on #326, revised with the new numbers |
| S017 | Potential, Low | Fixed | The count saturates and drops only on an `unstake` that closes a position; the counter matched the open positions after every model step | None | Fixed |
| S019 | Potential, Low | Partly fixed | Records name the stake pools they replayed and stop counting when another exists (`programs/release-gate/src/record.rs`); `STREAM_SECONDS` pinned to the spec and asserted above 0 | None | Fixed; the positions residual is Info, by design |

The documentation fixes (S016, S021, S022, S044, S045) were not re-run, since they are text; they landed with the spec and register in `2cd0188` (R2G-12).
The Info findings round 1 left not gated were not re-verified.

### S003 and S009 still hold

Round 1's instruction-level model, 3,000 adversarial sequences over the full u64 range with accumulator wraps and clocks going back, passes with the shipped `add` and `unstake`, after a differential check that the model's overrides and the port agree on 20,000 arbitrary states.
Round 1's 27-claim Z3 exit induction re-ran unchanged, 27 of 27, including that an unstake of everything after any accrual never refuses.
A new 20-claim Z3 file in the working files proved the window's bounds and, by induction, `end - time <= STREAM_SECONDS` and that `unreleased > 0` implies `time < end`, the precise statement that nothing can be frozen again; its mutant without the S004 restart fails.
The repository's `proofs/staking_z3.py` proved 26 of 26 at `bd37515`, and 28 of 28 at `2cd0188` with round 2's claims ([staking-maths-properties.md](staking-maths-properties.md)).

### S004 residual: dust returned shortly before the end

What: the restart applied only when the last exit came at or after the stream's end (`end <= time`, `src/staking.rs:211-213`), so dust returned a few seconds before the end joined the few seconds left.
In the model a last exit 10 s before the end leaves 4,946 units (4,924 of them dust) on a 10 s window, and a 1-unit staker who arrives 100 s later takes all 4,946 within 11 s, ahead of anyone who stakes later.
Value at stake is settlement dust only, under 2 units per staking transaction since the pool last emptied; the behaviour was the same at `c222a6f`, so it is not a regression.

Fix: returned dust now takes an arrival's weighted window, `max(1, floor((u x left + dust x STREAM_SECONDS) / (u + dust)))` with `u` what was unreleased before the dust, about 0.996 of `STREAM_SECONDS` in the 10 s case and exactly `STREAM_SECONDS` once the stream has ended with nothing else unreleased ([`POOL4-65`](../../decisions.md#pool4-65-reward-accounting-and-its-rounding)).
What an earlier build left unreleased after the end, with no dust returned, still streams again over `STREAM_SECONDS`; the new end never fails, so it adds no refusal to an exit.

Regression test: `sos_r2_dust_returned_just_before_the_end_streams_over_an_arrivals_window` (a unit test in `src/staking.rs`), with an assert in the Kani unstake harness that the last exit leaves a window whenever something is unreleased (R2G-08).

### S019 residual: positions not recorded

A record stops counting when a pool it did not replay exists, but not when a new position opens in a pool it did replay, the same class as the accepted R2G-07 of #55 for market states that change after a run.
Info, by design ([`POOL4-68`](../../decisions.md#pool4-68-how-the-release-gate-replays-stakes)): anyone stakes at any moment, so recording positions would let anyone void every record cheaply and without end, and the run's own staker already replays the creation of a new position on every pool (`gate/src/check.rs:787-810`).
`POOL4-68` and the spec now say so.

### S012: new numbers for question 2

- The cost is lower than round 1 stated: the cheapest schedule pokes as late as still releases 0, about `U x ln(S / U)` pokes, so 46,710 pokes (about 0.23 SOL of base fees) keep a 10,000-unit stream wholly unreleased until 10,000 s before its end, against round 1's 604,800 pokes (3.02 SOL); the break-even unit value falls about 13 times.
- Round 1's mitigating note that each arrival restarts the window no longer holds after S005: a small arrival barely moves the end, so it no longer resets the back-loading.
- The S004 restart makes each returned dust stock a small stream over a fresh window: 1,654 to 27,159 spaced pokes (0.008 to 0.136 SOL) keep round 1's dust sizes (192 to 5,073 units) unreleased until their last 192 to 5,073 seconds; before the fix that dust was frozen for everyone.

These are folded into question 2 on #326, revised on 2026-12-08 together with R2-01.

## New findings in the program (R2-01 to R2-05)

| ID | Title | Status | Severity | Disposition |
| --- | --- | --- | --- | --- |
| R2-01 | The window's floor lets chopped arrivals move the end by 0 s | Confirmed | Low | Signed off by the owner on 2026-12-09 (answer 2a on #326), with S012, disclosed |
| R2-02 | The claim and unstake forms derive only the associated token account | Confirmed | Info | Fixed: descriptions reworded, the spec names the client route and Aviary's panel offers it |
| R2-03 | Stale comments, docs and an error message | Confirmed | Info | Fixed |
| R2-04 | "Each arrival streamed over about `STREAM_SECONDS`" | Confirmed | Info | Fixed |
| R2-05 | States release 0.2.0 left are not migrated | Confirmed | Info | Recorded; not gated |

The re-review checked as sound: `ensure_staker_account` pays only the signer, refuses mints, multisigs and the vault authority's accounts, and gives no third party power over an account it creates for the staker; the window's products stay below 2^128 and the window within `[max(1, left), STREAM_SECONDS]`; the rate right after an arrival never exceeds the ideal sum of the two streams; the S004 restart cannot stretch a real stream; `reward_budget_left` is a true upper bound and nobody can make `open_staking` impossible for a market that should open; and dropping the status check from the exits opens no exit that must stay shut.

### R2-01: chopped arrivals shorten the weighted window

What: `left` is a whole number of seconds, so the window is `left + floor(a x (S - left) / (u + a))`, and an arrival with `a x (S - left) < u + a` moves the end by exactly 0 s: its tokens join the stock and are released by the stock's end, however near, instead of over about a week (`src/staking.rs:235-241`).
`settle` and `stream_rewards` are permissionless, and a tiny sell that trims a few matched units (7 at a 15% reward share) makes the market owe one more reward unit, so whoever runs the keeper chooses the arrival sizes and can keep them below that threshold.

Why it matters: in the model, at a daily keeper's steady state with 10^11 units a day of reward share (the devnet demo market's order), a day's share sent as one arrival moves the end from 4.00 to 4.60 days, while 64,765 arrivals of at most 1,544,048 units leave it at 4.00.
The next 24 hours then release 1.249 days of share against 1.143 ideally (+9.3%), and the next 72 hours 3.748 against 3.000 (+24.9%), for about 16,191 transactions and 0.081 SOL of base fees plus the tiny sells' swap fees.
Chopping every second's inflow into k arrivals shrinks the window left at steady state to about `S / (k + 1)`: 302,400 s at k = 1, 66,985 s at k = 8, cutting the mean lag from 3.5 days to about 0.78, for about 0.43 SOL a day in base fees.
A staker who stakes around a burst it triggers itself takes up to about `f x B x (1 - L / S)` more than the ideal, `f` its share of the stake and `B` at most a day's reward share.
The window never shortens, so a lump already streaming keeps its end; nothing is created or lost, and the transfer is in time only, bounded by the chopped amount, strictly smaller than the stretch the old rule allowed.

Evidence: `src/staking.rs:235-241` (`add`), `src/instructions/stream_rewards.rs`, `src/instructions/settle.rs`; the working files' window and burst models.

Fix: waiting for the owner's answer, as part of question 2 on #326, revised and posted on 2026-12-08 together with S012.
The options the review put forward: carry the window's fraction, keeping the end in Q64 in the stake pool's reserve (old pools read 0) so that k arrivals in one second mix like one; or record the edge with these numbers in `POOL4-63` and the spec as an accepted bound.
Rounding the extension up instead was rejected: a 1-unit arrival would then stretch the stock by a second, bringing back S005's stretch at a second a transaction.

> **The owner's answer, 2026-12-09 (answer 2a on #326, relayed by the coordinator):** question 2 as revised on 2026-12-08, S012 and R2-01 together, is accepted as one Low, disclosed in the spec (`docs/spec/pool4-for-solana.md`, The stream); a default MetalLegBob may change. (The relayed note names S012; answer 2a of the revised question accepts both.)

Regression test: none yet; the review proposed `sos_r2_01_chopped_arrivals_stream_like_one_arrival` (a unit test and a Proptest in `src/staking.rs`), which lands with the answer.

### R2-02: the forms derive only the associated token account (Info)

The `claim` and `unstake` descriptions in `metadata.json` promised payment to "any other account of the token you own", but both forms' `staker_token` source, `wallet_token_account:0`, resolves to the wallet's associated token account in Pipeline's SDK and in Aviary, so S002's own victim still met `RecipientAccountNotTheirs` through every generic form; only a client naming another account could use the fix.
Fix: both descriptions now say the form pays the associated token account and that the program also pays another account of the token the staker owns when a client names it; the spec says so, and that Aviary's staking panel offers a wallet whose associated token account belongs to another wallet to claim or unstake into another account it owns ([`POOL4-67`](../../decisions.md#pool4-67-how-aviary-shows-and-signs-staking), for #327).

### R2-03: stale comments, docs and an error message (Info)

Sentences that still described the code before round 1's fixes: the `claim` and `unstake` docs in `src/lib.rs` and `src/instructions/withdraw_stake.rs` (module doc and the `staker_token` account doc, copied into the IDL) naming only the associated token account; `src/lib.rs` and `src/instructions/stream_rewards.rs` saying an arrival streams over `STREAM_SECONDS`; the module doc of `src/staking.rs` describing a linear stream from each arrival; and `NoRewardBudget`'s message and the `open_staking` description saying only that the cap can never fall again, where the refusal also covers a remaining share that rounds to 0, and reading as if a market at its floor that still owes rewards were refused, which the code accepts.
Fix: each reworded to the current rule, the IDL and the TypeScript client regenerated; the error keeps its code, 6049.

### R2-04: "each arrival streamed over about `STREAM_SECONDS`" (Info)

The `stake` description and the `STREAM_SECONDS` doc in `src/config.rs` said each arrival streams for about `STREAM_SECONDS` from its own arrival, but only the amount-weighted mean lag is exact: an arrival of a ten-thousandth of a lump with an hour of it left gets a 13,533 s window, and an arrival of ten times the lump with half a week left stretches the lump's remaining half over 590,400 s.
Fix: both now say the window mixes what was left and `STREAM_SECONDS` by their amounts, and the doc that the stream's amount-weighted lag is half of `STREAM_SECONDS`.

### R2-05: states release 0.2.0 left are not migrated (Info)

- A pool that 0.2.0 opened while the rewards recipient was a wallet still takes stakes, since `stake` is deliberately not guarded (S006), and is never fed until the wallet hands the role over; devnet's demo pool handed the role over before opening, and only the gate's stored synthetic fixture holds such a pool (R2G-02).
- Dust that 0.2.0 left unreleased after the end waits for the next arrival, which mixes it in with `left = 0`, or for the pool to empty, when it streams again.

Nothing is lost; recorded, not gated.
The review suggested that Aviary label such a pool as not fed while its rewards recipient is not the pool, for #327.

## New findings in the gate, tests and proofs (R2G-01 to R2G-12)

| ID | Title | Status | Severity | Disposition |
| --- | --- | --- | --- | --- |
| R2G-01 | No test reached `stream_rewards`' `RewardsNotStaked` refusal any more | Confirmed | Low | Fixed |
| R2G-02 | The 0.2.0 wallet-recipient pool survived only in a stored file the documented regeneration drops | Confirmed | Low | Fixed |
| R2G-03 | A rounding-direction regression in the accumulator step escaped every Rust-level check | Confirmed | Low | Fixed |
| R2G-04 | "Catches any whole unit overpaid" overstated the half-unit slack | Confirmed | Info | Fixed |
| R2G-05 | The Z3 stake-change claim did not model a stake change | Confirmed | Low | Fixed |
| R2G-06 | The window proofs bounded the window but did not pin S005's rule | Confirmed | Info | Fixed |
| R2G-07 | The induction's coverage of steps is argued, not encoded | Confirmed | Info | Not gated |
| R2G-08 | A Kani comment was inaccurate and the unstake harness asserted nothing about the S004 window | Confirmed | Info | Fixed |
| R2G-09 | The record wiring in the gate's command line was untested | Confirmed | Low | Fixed |
| R2G-10 | S019's closure, veto and compatibility analysis | Not vulnerable | Info | Confirmation |
| R2G-11 | The new tests test what they claim | Not vulnerable | Info | Confirmation |
| R2G-12 | The register and spec changes were uncommitted at `bd37515` | Confirmed | Info | Fixed |

The re-review found every assumption set of the new Z3 claims satisfiable, and 25 of 27 mutations of them caught; the two survivors are R2G-05 and an expected one (a rounded-up pending still fails "I is kept by a settlement").

### R2G-01: `RewardsNotStaked` on `stream_rewards` untested

The LiteSVM test that used to reach the refusal now sent `stream_rewards` before any pool existed, so it failed while loading the missing pool (`tests/staking.rs:308`); in the gate, a candidate runs `stream_rewards` only where the recipient is the pool (`gate/src/keeper.rs:109-115`), and the fresh synthetic market E named its pool.
So a build that dropped the check, which stops anyone streaming a wallet recipient's owed share into a pool 0.2.0 opened, would have passed every test.
Fix: `sos_r2g_01_stream_rewards_is_refused_for_a_pool_whose_market_pays_a_wallet` (`tests/staking.rs`) writes a wallet back as the rewards recipient of a streaming market and asserts the refusal, with nothing moved into the stake vault.

### R2G-02: the 0.2.0 pool kept only by a stored file

The stored `stakes-1-synthetic.json` kept market E's pool with a wallet recipient, but the spec's route to remake it, `synthesize --kind stakes`, now built E with its pool as recipient, and no test required such a fixture.
Fix: the lab opens E's pool as the pool's market and then writes the wallet back as its rewards recipient (`gate/src/synthetic.rs`), `sos_r2g_02_a_fixture_keeps_a_pool_whose_market_pays_a_wallet` (`gate/tests/fixtures.rs`) refuses a set of fixtures without such a pool, and the spec says the stored E is a 0.2.0 state that must be kept.

### R2G-03: the accumulator step's rounding unchecked

Changing the step in `accrue` from a floor to a ceiling was caught in 0 of 2,000 cases at the property test's ranges and in 25 of 2,000 with stakes to 2^62; the Kani bound `share_of(staked, rpt) <= released` still holds under a ceiling, and only a Z3 claim caught it.
Fix: the property test checks the step's rounding directly at every release, `step x staked <= released x 2^64 < step x staked + staked`, with stakes and arrivals drawn up to 2^61 under a supply bound of 2^62 and against an exact rational model of each staker's entitlement (`num-bigint`); the bounded Kani harness `bringing_the_stream_up_to_date_conserves_rewards` asserts the same.

### R2G-04: the half-unit slack overstated (Info)

`got <= exact + 0.5` always catches a payment beyond the exact entitlement, but catches a unit beyond the floor formula only while that staker's floor shortfall is below half a unit, so the comments' "catches any whole unit overpaid" overstated it.
Fix: the fuzzer's comment corrected; the property test no longer uses f64 at all, asserting `got <= E` and the shortfall bound exactly (R2G-03).

### R2G-05: the stake-change claim

"I is kept when a settled position's stake changes" claimed a sum over the other positions that follows from I alone, and still proved with its premise `p0 == A` dropped.
Fix: restated with the new stake, `Q x R >= s0new x (A - p0) + sum over the others`, which is proven with `p0 == A` and fails without it, so it now proves that a stake change must settle first.

### R2G-06: S005's rule not pinned (Info)

The old restart rule (a fresh `seconds` at each arrival) and "keep the old end" both passed the two Z3 window claims, and the restart rule passed the Kani harness `an_arrivals_window_never_shortens_or_overruns`.
Fix: a Z3 claim, "an arrival moves the end by at most its weighted share of what the window lacked" (`window - left <= floor(a x (seconds - left) / (u + a)) + 1`), proven on the committed rule and failing on the restart rule, and the same assert in the Kani harness.

### R2G-07: step coverage argued (Info)

The induction encodes accrual, settlement, a stake change, the dust return and two consequences of I; `add`, a claim's payout, the S004 window, the paused accrual and an accrual after the end are argued, each leaving the invariant's terms unchanged, and the mirror matches `src/staking.rs`.
Not gated; encoding one transition relation over every step would make an added step without a case fail.

### R2G-08: Kani notes (Info)

`an_arrival_conserves_rewards`' doc said the window's division was sliced away, which is inaccurate, since the `Ok` branch depends on it; and the unstake harness asserted nothing about the S004 window.
Fix: the comment corrected, and `paying_a_settled_position_conserves_rewards` asserts that when the last stake leaves with something unreleased, `seconds >= 1` and no saturation, the end is after the clock.

### R2G-09: record wiring untested

Only `record::find` was tested, so a regression to an empty pool list in `verify-record` would silently have reopened S019.
Fix: the snapshot's pools come from one function, `Snapshot::stake_pools`, tested in `gate/tests/stakes.rs` to name both synthetic pools, and `verify-record` now prints the pools it covered; the wiring was exercised end to end on a local validator ([End-to-end check](#end-to-end-check)).

### R2G-10 and R2G-11: confirmations (Info)

- R2G-10: a third party can void a record by opening a pool, once per market and under the new build only where the recipient is already the pool, no worse than a new market; old lending records stay byte for byte the same, an old buy wall record counts only while no pool exists, and a pool opened after its market was read is missing from the record, so `verify-record` refuses, failing safe.
- R2G-11: `sos_s002`, `sos_s004`, `sos_s005`, `sos_s006`, `sos_s007_s017` and `sos_s008` test what they claim, with offsets and account indexes checked, and none is flaky; `sos_s007_s017` fails on either bug alone.

### R2G-12: register and spec (Info)

At `bd37515` `docs/` was unchanged; the changes to `POOL4-62` to `POOL4-65`, `POOL4-67` and `POOL4-68` and the spec landed in `2cd0188`, with `POOL4-68` saying that positions are not recorded and that the stored synthetic E must be kept.

## The branch's code review

`/code-review` at high effort ran on the branch after round 2's fixes, on 2026-12-08, and found one issue that predates this ticket and three nits, each fixed in #326:

- A pool release 0.2.0 left with something unreleased after its end stayed stuck: with nobody staked the first stake never gave it a window, and with stakers present (staked into under 0.2.0 while stuck) no accrual ever released it.
  `accrue` now releases what is unreleased after the end at once to the stakers present, as it was due by the end (a newcomer's stake brings the stream up to date before it joins, so a stake made for it takes none of it), and the first stake into such a pool with nobody staked gives it `STREAM_SECONDS` (`POOL4-65`).
  Regression test: `a_leftover_an_earlier_build_left_after_the_end_streams_to_the_next_staker` (`src/staking.rs`), and the demo's model of the stream follows.
- `add` refused a window of 0 or less as `Overflow` while `unstake` took it as one second; both now take it as one second, the program's `STREAM_SECONDS` being above 0 by a compile-time assertion.
- The spec described Aviary's staking panel offering another account to a staker whose associated token account belongs to another wallet as if it existed; it now says the panel is to offer it, in [#327](https://github.com/imDev2023/testing-pipeline/issues/327).
- ADR 0008 still said rewards are released linearly over 7 days; it now notes `POOL4-63`'s change and `POOL4-62`'s.

## End-to-end check

Run on 2026-12-08 on a local validator holding devnet's router, on ports from 8926:

- The buy wall demo passed all 17 steps on the round 1 build.
  Step 15's release gate passed the current build on both markets and refused the build with a moved field.
  Step 17 staked, streamed and claimed exactly the spec's shares: 9,374,999 units streamed, claims of 77 and 243 units, and an unstake that paid 3 more.
- The gate run with the stake pool present replayed the pool and its position under both builds and passed; its record names stake pool `FGeD43tby2UpagfpY97xS9bF1iqX3NyjeuDz68yYLPvA`, and `verify-record` accepted it.
- After a second demo run added markets and a pool, `verify-record` refused the record.

## Left open

- The owner answered both questions on 2026-12-09 (1a and 2a on #326): S001 and S010, and S012 with R2-01, are accepted Lows, disclosed, with their rows in [sign-offs.md](sign-offs.md).
- Aviary's staking panel (#327): offer another account to a wallet whose associated token account belongs to another wallet (R2-02), label a pool not fed while its rewards recipient is not the pool (R2-05), and build the rest from the spec as changed for S044.
- Before any mainnet deployment: freeze the program (H024, S016), re-run this review, and keep an independent external security review on the launch checklist, which this internal review does not replace.
