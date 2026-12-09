# Buy wall AMM staking: maths properties

The properties the buy wall AMM's staking arithmetic always satisfies, and how each one is established, in the format of the market code's list ([maths-properties.md](maths-properties.md)).
Book of Knowledge chose them in [Buy wall AMM: hardening of staking](https://github.com/imDev2023/testing-pipeline/issues/326), on 2026-12-08, beside round 1 of the review ([staking-round-1.md](staking-round-1.md)), at the bar's "Test layers" 2 and 3 ([`docs/spec/README.md`](../../spec/README.md#test-layers)), for the formulas of [`docs/spec/pool4-for-solana.md`, Staking](../../spec/pool4-for-solana.md#staking).
It was brought up to date after round 2 of the review ([staking-round-2.md](staking-round-2.md)), whose fixes are commit `2cd0188`.
This is an internal verification, never presented as an audit.

**Result: no counterexample is open.**
Every Z3 claim in `proofs/staking_z3.py` is proven (28 of 28 at `2cd0188`, about 1.3 seconds, run on 2026-12-08 with z3-solver 5.5.0; CI runs it with 5.4.1.0); the staking Kani harnesses are in CI's default tier; the Proptest property passes its 10,000 cases; and the staking fuzzer has no known-failing invariant.
Two invariants failed on the code at `c222a6f`, and both are resolved: the spec's and the tests' dust bound was too tight (ST-7), now corrected and proved, and dust returned after the stream's end was never released (ST-21), now fixed by review finding S004 ([`POOL4-65`](../../decisions.md#pool4-65-reward-accounting-and-its-rounding)).
Neither ever created or lost value: both were pool-favouring rounding or a delay of a few units.
The review's fixes added properties of their own: the amount-weighted window of review finding S005 ([`POOL4-63`](../../decisions.md#pool4-63-the-streaming-curve)), the reward budget that `open_staking` reads (S006, [`POOL4-62`](../../decisions.md#pool4-62-how-a-markets-reward-share-reaches-its-stakers)) and the exits' independence of the market's status and the positions count (S007, S017, [`POOL4-64`](../../decisions.md#pool4-64-claim-and-unstake-rules)).
Round 2 tightened how they are checked: a Z3 claim and a Kani assert that pin the weighted window's rule itself (R2G-06), the stake-change claim restated with the new stake (R2G-05), the shortfall bound proved from the start, a Kani assert that the last exit leaves a window (R2G-08), and the accumulator step's rounding asserted by Kani and by the Proptest, which now compares every payout with an exact rational model (R2G-03, S023).
It also changed one rule: dust the last staker returns takes an arrival's weighted window (the S004 residual).

## How the properties were chosen

Book of Knowledge scanned the staking code at `c222a6f` (`src/staking.rs`, `src/stake_state.rs`, the five staking instructions, the `pay_rewards` the stream reuses and `src/config.rs`) and found 26 regions of maths: the reward accounting's floors and accumulator (13), the books of an arrival, a payout and the conservation check (4), the instructions' measured credits, counters and lamports (7), the stream's window constant (1) and the stake layouts (1).
It proposed 28 invariants in seven groups: conservation and books, solvency, fairness and rounding, the accumulator's wrap, exits and overflow, pause and time, and layout.

At `c222a6f`, before the review's fixes: 14 were established (11 by the harnesses and tests of #315, 3 newly by Book of Knowledge's own Z3 induction, not yet in the repo), 8 partially, 3 not established but held when checked, 1 by design (ST-25), and 2 failed as stated (ST-7, ST-21).
An exact-integer port of `src/staking.rs` ran 3,000 random sequences and 20,000 more at supplies of u64::MAX, 10^15 and 1,000, with clock jumps and clocks going back; every invariant held but ST-7.

It ranked the gaps by value, and the session landed them as follows.

| # | Gap | What landed |
| --- | --- | --- |
| 1 | Invariant I (ST-5) and the upper bound UB (ST-6) as Z3 induction claims, which also make the wrap exact with no lifetime bound (ST-13) and prove the settlement half of no refusal on an exit (ST-14) | Landed: 13 new claims in `proofs/staking_z3.py`, three positions, every value symbolic, each claim one step of any sequence |
| 2 | Exact Proptest and fuzzer comparisons, the correct ST-7 bound, ranges across u64 | Landed for the Proptest in round 2: an exact rational model of each staker's entitlement (`num-bigint`), the exact upper bound and the proved shortfall bound asserted after every step, stakes and arrivals drawn up to 2^61 under a supply bound of 2^62, and steps that move the clock back (R2G-03). The fuzzer keeps its f64 comparison with half a unit of slack (`got <= exact + 0.5`, S023) and its ranges |
| 3 | Kani: `accrue` at the full range with `released` stubbed | Not landed |
| 4 | Kani: settlement, claim and unstake with time passing | Not landed |
| 5 | A no-refusal-on-exit statement (ST-14) | In part: the settlement half in Z3 (gap 1), and the positions count can no longer refuse an exit (S017); the review's exit model proved the whole path by induction (S003) and stays with its working files |
| 6 | Decide CE-2 and correct CE-1's sentence | Landed: S004's window for returned dust (`POOL4-65`) and the spec's corrected dust bound (S021) |
| 7 | A `share_of` Proptest against a 256-bit reference (ST-11); a fuzzer check of `streamed_in <= rewards_paid` (ST-23) | Not landed |

Out of scope here, because another layer owns them:

- Account, signer and CPI checks are the review's ([staking-round-1.md](staking-round-1.md)), not maths properties.
- Where the rewards come from (the cap's fall and the reward budget of [`POOL4-49`](../../decisions.md#pool4-49-which-retired-tokens-earn-the-reward-share)) is the market's, in [maths-properties.md](maths-properties.md) (C7, R1, R2).

## How the properties are checked

| Tool | What it gives | Where |
| --- | --- | --- |
| **Kani** | A proof of the Rust itself, for every input in the stated bound; all six staking harnesses are in the default tier, which CI runs | the `proofs` module of `src/staking.rs`; `paying_rewards_empties_its_own_ledger_and_nothing_else` in `src/payouts.rs` |
| **Z3** | A proof for every input of the arithmetic, modelled step by step from the Rust; induction claims cover every sequence of any length | `programs/buy-wall-amm/proofs/staking_z3.py`: 28 claims |
| **Proptest** | 10,000 random sequences of stakes, unstakes, claims, arrivals, waits and clocks going back by three stakers against the real functions, amounts up to 2^61 under a supply bound of 2^62, with an independent model of each staker's exact share in rational numbers (`num-bigint`) and the accumulator step's rounding checked at every release | `rewards_are_conserved_and_shared_in_proportion` in `src/staking.rs` |
| **Staking fuzzer** | Random instruction sequences in LiteSVM (stakes, claims and unstakes of any amount, trades that trim, `place_wall`, `settle`, `stream_rewards`, `pay_rewards`, donations, clock jumps), every invariant checked after every step | `tests/staking_fuzz.rs`: 256 sequences of up to 47 steps by default (`PROPTEST_CASES`) |
| **Unit and LiteSVM tests** | Worked cases and the review's named attacks (`sos_<finding id>`) | `src/staking.rs`, `src/payouts.rs`, `tests/staking.rs`, `tests/stake_layout.rs`, `tests/policy_values.rs`, `gate/tests/records.rs` |

Kani's SAT back end cannot relate a 128-bit quotient to its inputs over the full range in reasonable time, so the statements about the accumulator's step, the release and the arrival's window are proven for every input by Z3, with Kani proving the same Rust at the stream's own time for every value or on small values, and Proptest and the fuzzer tying the two to the compiled code.

Run them (`docs/toolchain.md` has the setup):

```sh
source scripts/toolchain-env.sh && cd programs
cargo kani -p buy-wall-amm -j --output-format=terse    # the default tier, the staking harnesses among them
cd .. && python programs/buy-wall-amm/proofs/staking_z3.py   # with z3-solver 5.4.1.0 or later
cd programs && cargo test -p buy-wall-amm --lib          # unit tests and Proptest
cargo test -p buy-wall-amm --test staking_fuzz           # the staking fuzzer
cargo test -p buy-wall-amm --test staking                # the LiteSVM tests and sos_ regressions
```

## Regions of maths

Line numbers are at `c222a6f`, in `src/staking.rs` unless another file is named.

| # | Where | What |
| --- | --- | --- |
| R1 | 88-94 `share_of` | `floor(staked x difference / 2^64)` in two 128-bit halves; `None` past 64 bits |
| R2 | 99-108 `released` | `floor(unreleased x (min(now, end) - time) / (end - time))`; a window of 0 is `None` |
| R3 | 114-116 `accrue` | The clock guard: `now <= time` changes nothing |
| R4 | 118-121 `accrue` | The pause: `end += now - time` while `staked == 0` |
| R5 | 123-125 `accrue` | A release moves from `unreleased` to `released_unsettled` (checked) |
| R6 | 127-128 `accrue` | The accumulator step `floor(released x 2^64 / staked)`, a wrapping add |
| R7 | 131 `accrue` | `time = now` |
| R8 | 138-140 `settle` | The wrapping difference `reward_per_token - reward_per_token_paid` modulo 2^128 |
| R9 | 141-152 `settle` | Pending moves from `released_unsettled` to `owed_total` and `owed`; the snapshot |
| R10 | 157-171 `stake` | The amount added to the pool and the position (checked) |
| R11 | 174-180 `claim` | `NothingToClaim` after settlement |
| R12 | 185-193 `unstake` | `ZeroAmount`, `MoreThanStaked` before settlement, the principal |
| R13 | 194-202 `unstake` | The last leaver's dust returns from `released_unsettled` to `unreleased` |
| R14 | 208-225 `add` | An arrival: `unreleased += amount`, the new end, `streamed_in += amount` |
| R15 | 234-259 `pay` | `staked -= principal`, `owed_total -= owed`, `claimed += owed` |
| R16 | 262-270 `unaccounted` | `streamed_in - (unreleased + released_unsettled + owed_total + claimed)` in i128 |
| R17 | `stake.rs` 112-133 | The stake credited with the measured `arrived` |
| R18 | `stake.rs` 136-142 | `positions += 1` on creation |
| R19 | `withdraw_stake.rs` 118-138 | `principal + rewards` (checked), one transfer out of the stake vault |
| R20 | `withdraw_stake.rs` 142-148 | `positions -= 1` when a position empties |
| R21 | `withdraw_stake.rs` 161-168 | The close: the position's lamports to the staker |
| R22 | `stream_rewards.rs` 68-98 | The `pay_rewards` amount, the measured `arrived`, `add(arrived, now, STREAM_SECONDS)` |
| R23 | `payouts.rs` 116-131 | `Owed::pay_rewards`: `rewards_owed` emptied into the u128 `rewards_paid` |
| R24 | `open_staking.rs` 85-87 | The stream starts with `time = end = now` |
| R25 | `config.rs` 99 | `STREAM_SECONDS = 604,800` |
| R26 | `stake_state.rs` 158-201 | `stream()`, `set_stream()`, `stake()`, `set_stake()`: u128 little-endian round trips |

Since the fixes, R13 gives the returned dust an arrival's amount-weighted window and restarts over `STREAM_SECONDS` what an earlier build left unreleased after the end (S004 and its round 2 residual), R14's end is the amount-weighted window (S005), both through one function, `weighted_window`, R20 saturates and runs only for an `unstake` that closes a position (S017), and R25 is asserted above 0 at build time (S024).

## The properties

Notation: `Q = 2^64`; `S` the pool's `staked`; for position i, `s_i` its stake, `p_i` its snapshot and `A` the accumulator, both unwrapped; `E_i` its exact share, in real numbers, of every release while it staked.
"At the stream's own time" means a harness runs a step at the stream's `time` on a settled position, so no time passes and nothing is pending.
"Before" is the status at `c222a6f`; "Now" is the status after the review's fixes.

### Conservation and books

| ID | Invariant | Before | Now | How |
| --- | --- | --- | --- | --- |
| ST-1 | `unaccounted() == 0` after every step | Partial | Partial | Kani for every value at the stream's own time: `paying_a_settled_position_conserves_rewards` (claim and unstake, the dust return and its window included), `an_arrival_conserves_rewards`, `staking_moves_no_reward`; Kani bounded: `bringing_the_stream_up_to_date_conserves_rewards` (stakes and unreleased below 2^6), `two_stakers_are_never_owed_more_than_was_released`; Proptest; fuzzer. Gap: bringing the stream up to date and settling at the full range, and a claim or unstake with time passing; the exact model held over 23,000 full-range sequences |
| ST-2 | `pool.staked` is the sum of the positions' stakes; `positions` counts the open positions; a position exists exactly while its stake is above 0 | Established (tested) | Established (tested) | Proptest (the sum); fuzzer (all three); unit and LiteSVM tests; `sos_s007_s017_claim_and_unstake_never_read_the_markets_status_or_the_position_count` shows a drifted count can no longer refuse an exit |
| ST-3 | `owed_total` is the sum of the positions' `owed` | Partial | Partial | Proptest; fuzzer. Inductive by inspection (a settlement adds pending to both, a payout removes `owed` from both), with no Kani or Z3 statement |
| ST-24 | `streamed_in`, `claimed` and each position's `claimed` never fall, and grow by exactly what arrived or was paid | Established | Established | Kani at the stream's own time, every value; only checked additions touch them |

### Solvency

| ID | Invariant | Before | Now | How |
| --- | --- | --- | --- | --- |
| ST-4 | The stake vault holds at least `staked + unreleased + released_unsettled + owed_total` | Partial | Partial | Fuzzer after every step, donations included. Follows from ST-1 and the measured transfers (no transfer-fee extension is admitted, so `arrived == amount`); the review proved it by induction in its exit model (S009), kept with its working files, not as a repo statement |
| ST-5 | **I**: `Q x released_unsettled >= sum_i s_i x (A - p_i)`, so the positions' pending rewards together never exceed `released_unsettled` | Established by Book of Knowledge, not in the repo | Established | Z3 induction (`staking_z3.py`): "I is kept by bringing the stream up to date", "I is kept by a settlement", "I is kept when a settled position's stake changes" (since round 2 stated with the new stake, `Q x R >= s0new x (A - p0) + sum over the others`, so it holds only for a settled position and proves that a stake change must settle first, R2G-05), "I is kept when the last staker leaves and the dust returns to the stream", "with I, the positions' pending rewards together never exceed released_unsettled"; beside them Kani `two_stakers_are_never_owed_more_than_was_released`, the one-release Z3 claims for 2 to 4 stakers, Proptest and fuzzer |
| ST-26 | A claim pays exactly the position's `owed`; an unstake exactly `amount` plus `owed`, in one transfer | Established | Established | Kani `paying_a_settled_position_conserves_rewards`, every value; fuzzer (`received >= amount + owed_before`) |
| ST-22 | `stream_rewards` empties `rewards_owed` into `rewards_paid` and adds exactly that amount to the stake vault, `unreleased` and `streamed_in` | Established | Established | Kani `paying_rewards_empties_its_own_ledger_and_nothing_else` (`src/payouts.rs`) and `an_arrival_conserves_rewards`, every value; fuzzer token conservation |
| ST-23 | Lifetime `streamed_in <= market.rewards_paid`, so below the `POOL4-49` reward budget | Not established; holds | Not established; holds | Follows from ST-22 and the rewards role being the pool for good; no test states it. Low value, since the wrap no longer leans on it (ST-13) |

### Fairness and rounding

| ID | Invariant | Before | Now | How |
| --- | --- | --- | --- | --- |
| ST-6 | **UB**: no staker is ever paid, owed and pending more than `E_i` | Partial (Z3 for one release; tests with an f64 slack that hid up to about 40 units) | Established | Z3 induction: "no staker is paid more than its exact share: kept by bringing the stream up to date", "no staker is paid more than its exact share: kept by a settlement and a payout"; the Proptest asserts `got <= E_i` exactly, in rational numbers, after every step (R2G-03); the fuzzer refuses a staker paid a whole unit or more beyond `E_i` (`got <= exact + 0.5`, S023, R2G-04) |
| ST-7 | Lower bound: a staker's shortfall below `E_i` | **Failed** as stated ("at most one unit for each settlement") | Established, bound corrected | The correct bound, shortfall `<= settlements_i + (sum over accruals of s_i) / 2^64`, is in the spec ("Rounding and conservation", S021) and proved by Z3 induction: "a staker's shortfall bound holds from the start" (round 2, which made the bound non-strict so that it holds before anything is released), "a staker's shortfall bound is kept by bringing the stream up to date", "a staker's shortfall bound is kept by a settlement"; the Proptest asserts exactly this bound in rational numbers after every step (R2G-03), and the fuzzer `got + settlements + 1.5 >= exact`, which the proved bound implies at its stakes (see CE-1) |
| ST-8 | A stake earns nothing released before it was made, and staking just before an arrival earns no more than at any other time | Established (tested) | Established (tested) | Every instruction brings the stream up to date before a stake changes; Proptest and fuzzer model; unit `a_stake_made_after_an_arrival_shares_only_what_is_released_after_it` |
| ST-9 | A release is at most `unreleased`, never negative, and all of it once `now >= end` | Established | Established | Z3: "a release is never more than what is unreleased", "a release at the stream's end is all of it", "a release is never negative"; Kani bounded `bringing_the_stream_up_to_date_conserves_rewards` |
| ST-10 | The accumulator step rounds down: `step x S <= released x Q` and `> released x Q - S` | Established | Established | Z3: "the release's product lies within one stake below it"; since round 2 (R2G-03, where a step rounded up passed every Rust-level check) Kani bounded `bringing_the_stream_up_to_date_conserves_rewards` and the Proptest, at every release with stakes up to 2^61, assert both inequalities on the compiled code |
| ST-11 | `share_of` is exactly `floor(staked x difference / Q)`, `None` exactly when that is 2^64 or more | Partial | Partial | Z3: "share_of's two halves are the floor of the whole product"; unit `share_of_is_the_floor_of_the_full_product`. Gap: the `None` boundary only by unit tests. Low value |
| ST-12 | Bringing the stream up to date in several steps never releases more by a time than the linear schedule | Not established; holds | Not established; holds | Each floor's remainder stays in `unreleased`, so a split release is at most the exact linear amount. Low value; the opposite direction, releasing less under per-second pokes, is review finding S012 |

### The accumulator's wrap

| ID | Invariant | Before | Now | How |
| --- | --- | --- | --- | --- |
| ST-13 | For every staked position the difference modulo 2^128 is the true difference, so a settlement pays exactly its floor | Partial (Z3 over three releases, assuming lifetime releases below 2^64) | Established | Z3: "with I, every staked position's difference is below 2^128, whatever was streamed", which needs only I and `released_unsettled < 2^64`, beside the older "a position's unsettled difference stays below 2^128" on the lifetime premise; unit `the_accumulator_wraps_exactly`. The spec and `POOL4-65` now cite I (S022), since returned dust and recycled rewards can make lifetime releases exceed 2^64 |

### Exits and overflow

| ID | Invariant | Before | Now | How |
| --- | --- | --- | --- | --- |
| ST-14 | No reachable `Overflow` on a claim or an unstake of everything | Partial | Partial | Z3: "a settlement never takes more than released_unsettled, so it never refuses an exit"; the positions count saturates and runs only on a closing `unstake` (S017); the fuzzer simulates every staker unstaking everything after every step. Gap: no single repo statement for the whole path; the review's model proved it end to end (S003) |
| ST-15 | No reachable `Overflow` on a stake or an arrival | Partial | Partial | Every sum is at most the vault's balance, at most the supply; fuzzer. The arrival's window is computed in u128 with both products below 2^127 |
| ST-27 | `positions` never underflows; closing a position moves all its lamports to the staker | Established (tested) | Established | The decrement now saturates, so it cannot underflow by construction (S017); fuzzer (the count); LiteSVM `claiming_and_unstaking_rules` and `sos_s007_s017_claim_and_unstake_never_read_the_markets_status_or_the_position_count` |

### Pause and time

| ID | Invariant | Before | Now | How |
| --- | --- | --- | --- | --- |
| ST-16 | While `staked == 0`: nothing released, the accumulator unchanged, `end` moving by exactly the time passed | Partial | Partial | Kani bounded (nothing released, `unreleased` unchanged); unit `the_stream_pauses_while_nothing_is_staked` checks `end`. The branch has no division, so a Kani harness over every i64 would be cheap |
| ST-17 | Nothing is released while nothing is staked | Established | Established | Kani bounded; fuzzer after every step |
| ST-18 | When the last stake leaves, `released_unsettled` moves to `unreleased` exactly | Established | Established | Kani `paying_a_settled_position_conserves_rewards`, every value; unit `unstaking_pays_the_stake_with_the_rewards_and_the_last_leaver_returns_the_dust`; fuzzer's last step |
| ST-19 | `time` never falls; a clock at or before `time` changes nothing | Partial | Partial | Kani bounded (clocks below 2^4); unit `a_clock_that_goes_back_releases_nothing`; the Proptest's steps move the clock back by up to an hour, with every other property checked after them (round 2); the model ran clocks going back |
| ST-20 | `end - time <= STREAM_SECONDS` always | Not established; holds | Partial | An arrival's window: Z3 "an arrival's window is never longer than its seconds, and at least one second", Kani bounded `an_arrivals_window_never_shortens_or_overruns`, unit `an_arrival_never_shortens_the_window_or_runs_past_its_seconds`; returned dust takes the same window, and an earlier build's stock left after the end restarts at exactly `STREAM_SECONDS`; the Proptest asserts it after every step; `STREAM_SECONDS > 0` is a compile-time assertion (S024) and pinned to the spec's table (`sos_s019_the_stream_window_is_the_specs`). A pause keeps it and an accrual only shrinks it, by inspection |
| ST-21 | Whatever is unreleased is released by the stream's end while anyone stakes, and returned dust streams to the next stakers, so no reward is lost for good | **Failed** (CE-2) | Established (tested) | Fixed by S004 (`POOL4-65`): returned dust takes an arrival's weighted window, `STREAM_SECONDS` once the stream has ended, and since round 2 also when it returns shortly before the end, where it used to keep the seconds left; Kani `paying_a_settled_position_conserves_rewards` asserts that the last exit leaves the end after the clock whenever something is unreleased (R2G-08); unit and LiteSVM `sos_s004_dust_returned_after_the_stream_ends_streams_to_the_next_staker`, unit `sos_r2_dust_returned_just_before_the_end_streams_over_an_arrivals_window` |
| ST-25 | How an arrival joins the stream | By design: an arrival restarted the window over everything unreleased | Established, rule changed | Re-rated as review finding S005 and changed (`POOL4-63`): an arrival streams with what is left over `max(1, floor((unreleased x left + amount x STREAM_SECONDS) / (unreleased + amount)))` seconds; Z3 "an arrival never shortens what was left of the stream's window" and the window's upper bound above, and since round 2 "an arrival moves the end by at most its weighted share of what the window lacked" (`window - left <= floor(a x (seconds - left) / (u + a)) + 1`), which pins the rule itself, since the old restart and "keep the old end" both met the two bounds (R2G-06); Kani bounded `an_arrivals_window_never_shortens_or_overruns`, with the same assert since round 2; unit `a_new_arrival_streams_with_what_is_left_over_a_window_weighted_by_their_amounts`; unit and LiteSVM `sos_s005_a_dust_arrival_does_not_stretch_the_stream` |

### Layout

| ID | Invariant | Before | Now | How |
| --- | --- | --- | --- | --- |
| ST-28 | The stream and a stake round-trip through the account layout | Established (tested) | Established (tested) | `tests/stake_layout.rs`, every field against the spec's tables |

Now: 17 established, 9 partial, 2 not established but holding, none failing.

### Beyond the 28

The fixes added properties of their own:

- The reward budget `open_staking` reads (S006, `POOL4-62`): `reward_budget_left` is `rewards_owed + floor(reward_share_bps x (retired_rewardable + cap_fall_unmatched + future_fall) / 10,000)`, 0 exactly when the cap never decays or has reached its floor with nothing owed or pending; unit `the_reward_budget_left_is_zero_exactly_when_nothing_can_arrive` (`src/payouts.rs`) and LiteSVM `sos_s006_staking_opens_only_for_a_market_that_streams_to_its_pool`.
  Computed in u128 from u64 terms and basis points below 2^14, it cannot overflow.
- An exit pays exactly the books into any token account of the mint the staker owns (S002, `POOL4-64`); LiteSVM `sos_s002_a_staker_whose_ata_was_reassigned_unstakes_into_another_account_it_owns`.

## Counterexamples

### CE-1 (ST-7): the shortfall bound omitted the accumulator's floors

```
stream: 604,800 units arrive over a week (1 unit released a second)
A stakes 3 x 2^62; B stakes 1, then 1 more each second for 12 seconds (each only brings the stream up to date)
step of each accrual: floor(1 x 2^64 / (3 x 2^62 + k)) = 1
A's share: floor(3 x 2^62 x 12 / 2^64) = 9; exact share 12.000; settlements 1
9 + 1 + 1 = 11 < 12: the old bound fails; released_unsettled holds 12 units of dust
```

Each accrual loses up to `S / 2^64` units to dust, so the old "at most one unit for each settlement" undercounted by up to a unit per accrual when `S` nears 2^64 (a token whose supply in base units is near 1.8 x 10^19, such as 10^10 tokens at 9 decimals).
At typical sizes it is negligible (S = 10^15 loses under 6 x 10^-5 units an accrual), and it only delays value, which returns when the last staker leaves.
Resolved: the spec states the correct bound and `proofs/staking_z3.py` proves it by induction (S021).
The fuzzer's stakes stay below about 4 x 10^13, where the accruals' term over a sequence is far below the half unit of slack it allows; since round 2 the Proptest draws stakes up to 2^61 and asserts the corrected bound exactly, accruals' term included.

### CE-2 (ST-21): dust returned after the end was frozen

```
three stakers of 3, 10 units arrive over 100 s, all unstake at 100 -> unreleased = 1, end = time = 100
a new staker stakes 1,000 at 200 and claims a year later -> NothingToClaim; unreleased is still 1
```

The unit was released only by the next `stream_rewards`, and once a market's reward budget is spent no arrival ever comes.
Resolved by S004: the returned dust takes an arrival's weighted window, which is `STREAM_SECONDS` when the stream has ended, so the next staker earns it; the unit test `sos_s004_dust_returned_after_the_stream_ends_streams_to_the_next_staker` is a one-staker form of this counterexample with the fix (a staker of 4 at 400 claims the 1 unit at 500).

## Gaps still open, by value

1. An exact comparison in the fuzzer too (it keeps f64 with half a unit of slack and stakes below about 4 x 10^13), and an accumulator starting near 2^128; the Proptest landed the rest in round 2 (exact rational model, stakes and arrivals up to 2^61 under a supply bound, clocks going back).
2. Kani: bringing the stream up to date at the full range with `released` stubbed, giving ST-1, ST-16 and ST-19 for every i64; and settlement, claim and unstake with time passing, with `share_of` stubbed by its floor, giving ST-1 and ST-3 for every value.
3. A repo statement of no refusal on an exit (ST-14) and of the vault's backing (ST-4), from I, ST-3 and a supply below 2^64, as the review's model proved them.
4. Low: a `share_of` Proptest against a 256-bit reference (ST-11); a fuzzer check of `streamed_in <= rewards_paid` (ST-23).

## Run times

- **Z3** (`proofs/staking_z3.py` at `2cd0188`, z3-solver 5.5.0, run on 2026-12-08): 28 of 28 claims proven in about 1.3 seconds in all, none over about half a second; Book of Knowledge's own induction script, from which the 13 new claims came, proved 12 of 12 in about a second with z3-solver 4.15.4 before they landed.
- **Kani, default tier**: six staking harnesses in `src/staking.rs`, none in the full tier; no times were recorded in this record.
- **Proptest**: 10,000 cases.
- **Staking fuzzer**: 256 sequences of up to 47 steps by default.
