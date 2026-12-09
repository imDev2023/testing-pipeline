# Buy wall AMM staking: review round 1

Round 1 of the internal adversarial review of the buy wall AMM's staking, run in [Buy wall AMM: hardening of staking](https://github.com/imDev2023/testing-pipeline/issues/326) with Stronghold of Security at a scoped standard tier on 2026-12-08, at commit `c222a6f`.
It is not an audit and no external review has been done; it follows the format of the market code's earlier review ([README.md](README.md), [round-1.md](round-1.md)).
Code locations are at `c222a6f`, relative to `programs/buy-wall-amm/` unless they start with `docs/`.
Dispositions are as of 2026-12-08: "fixed" means fixed in #326 (commit `bd37515` and the spec and register changes beside it, which landed in `2cd0188`) and verified in round 2 ([staking-round-2.md](staking-round-2.md)), whose own fixes, also in `2cd0188`, are noted where they changed a fix below.

## Scope and method

- In scope: the staking code added by #315 (`1414e72`), unchanged since: `src/staking.rs`, `src/stake_state.rs`, `src/stake_accounts.rs`, the instructions `open_staking`, `stake`, `claim` and `unstake` (`src/instructions/withdraw_stake.rs`) and `stream_rewards`, the staking changes to `pay_rewards` (`RewardsAreStaked`) and `set_recipient` (the stake vault and stake pool in `NotAWallet`), and how all of it meets the market (`settle`, the shared vault authority, the market's vaults, the mint rules).
- Context only: the market code, the release gate (reviewed in #325; a gate issue is reported only where staking makes it reachable), the spec's "Staking" section, `POOL4-61` to `POOL4-68` and the earlier review's sign-offs.
- Pipeline's router is closed source under BSL 1.1 and plays no part in staking, whose instructions are direct calls to the program.

How:

1. Scan: an index of the scope and the list of knowledge-base patterns that match it.
2. Analysis: eight context reviewers, one per lens (access control, arithmetic, state machine, CPI and tokens, token economics, upgrade and layout, timing and ordering, the economic model); the oracle lens does not apply, since staking reads no price.
3. Strategy: one architecture document, then 51 hypotheses (S001 to S051; 9 in tier 1, 11 in tier 2, 31 in tier 3; 14 novel, not derived from a knowledge-base pattern).
4. Investigation: every hypothesis taken to a verdict in 12 batches, with exact-integer models of the reward accounting and the market's cap where money was involved, and a devil's-advocate challenge of each verdict.
5. Book of Knowledge beside it: 26 regions of maths and 28 invariants, ST-1 to ST-28 ([staking-maths-properties.md](staking-maths-properties.md)).

The review's working files (the hypotheses, the per-finding notes and the exact models) are kept out of the repo; this file and the maths record are the record.

## Summary

The staking surface held up under 51 hypotheses.
No missing signer, owner, PDA or relationship check was found; every signature of the vault authority pins its source to a key the program stored, so no market instruction can move the stake vault and no staking instruction can move a market vault but `stream_rewards`, by design; every inflow books the measured amount that arrived; and the reward arithmetic rounds in the pool's favour everywhere, with no staker ever paid more than its exact share.
No Critical or High finding was confirmed, and no finding let a stranger take a staker's principal or rewards.

What was found sat in the design, as in the market code's review:

- One Medium: on an SPL Token market, a staker whose associated token account was handed to another wallet could never claim or unstake, so the new owner held the whole stake to ransom (S002).
- The reward share's signed-off wash (H002) now pays whoever dominates the stake pool, a lone first staker included, rather than one role the creator chose (S001, S010).
- The stream's time shape: any arrival restarted the whole week, so anyone could stretch it (S005); dust returned after the stream's end was never released (S004); small streams on low-decimal mints release late under per-second pokes (S012).
- Staking opened on markets that can never stream to it (S006), and the release gate's records and fixed-clock replay could not see a pool opened after a run or a changed window (S019).

| Result | Count |
| --- | --- |
| Hypotheses investigated | 51 |
| Confirmed | 6 |
| Potential | 5 |
| Not vulnerable | 40 (17 with an Info note, 23 cleared outright) |
| Needing manual review | 0 |

| Calibrated severity | Confirmed | Potential | Not vulnerable, with a note |
| --- | --- | --- | --- |
| Critical | 0 | 0 | - |
| High | 0 | 0 | - |
| Medium | 1 (S002) | 0 | - |
| Low | 5 (S001, S004, S005, S006, S045) | 5 (S010, S012, S017, S019, S044) | - |
| Info | 0 | 0 | 17 (S007, S008, S011, S013, S014, S016, S018, S020, S021, S022, S023, S024, S025, S026, S027, S039, S049) |

| Root-cause class | Count | Findings |
| --- | --- | --- |
| Spec-level design | 7 | S001, S002, S005, S006, S010, S017, S044 |
| Spec-level design (gate) | 1 | S019 |
| Code defect | 1 | S004 |
| Arithmetic precision | 1 | S012 |
| Documentation | 1 | S045 |

Several findings also carried a test or proof gap: the Proptest and the fuzzer compared payouts in f64 with a relative slack that hid up to about 40 units of over-payment, the spec's dust bound was too tight for stakes near 2^64, and the wrap's proof leaned on a lifetime bound the code does not need (S021, S022, S023).

| Severity | Found | Fixed in #326 | Signed off by the owner | Not gated |
| --- | --- | --- | --- | --- |
| Medium | 1 | 1 (S002) | - | - |
| Low | 10 | 7 (S004, S005, S006, S017, S019, S044, S045) | 3 (S001 with S010, answer 1a; S012, answer 2a) | - |
| Info | 17 | 8 (S007 hardened, S008 pinned by a test, S016, S021, S022, S023, S024, S026) | 1 (S018, disclosed with answer 1a) | 8 (S011, S013, S014, S020, S025, S027, S039, S049) |

## Findings

| ID | Title | Status | Severity | Root-cause class | Disposition |
| --- | --- | --- | --- | --- | --- |
| S001 | H002's wash by the dominant staker once the stake pool is the rewards recipient | Confirmed | Low | Spec-level design | Signed off by the owner on 2026-12-09 (answer 1a on #326), disclosed |
| S002 | Staker locked out by a reassigned SPL Token associated token account | Confirmed | Medium | Spec-level design | Fixed ([`POOL4-64`](../../decisions.md#pool4-64-claim-and-unstake-rules) changed) |
| S004 | Dust returned after the stream ends is frozen | Confirmed | Low | Code defect | Fixed ([`POOL4-65`](../../decisions.md#pool4-65-reward-accounting-and-its-rounding) changed) |
| S005 | Any arrival restarts the window: griefing and cadence control | Confirmed | Low | Spec-level design | Fixed ([`POOL4-63`](../../decisions.md#pool4-63-the-streaming-curve) changed to the amount-weighted window) |
| S006 | `open_staking` on markets that can never stream | Confirmed | Low | Spec-level design | Fixed ([`POOL4-62`](../../decisions.md#pool4-62-how-a-markets-reward-share-reaches-its-stakers) changed) |
| S007 | Exits gated on the market's status and layout versions | Not vulnerable | Info | Spec-level design (latent) | Hardened: `claim` and `unstake` no longer read the status (`POOL4-64`) |
| S008 | The stake vault shares the market's vault authority | Not vulnerable | Info | Design note | Not vulnerable; pinned by a regression test |
| S010 | Staking voids the H002 and H040 sign-off premises | Potential | Low | Spec-level design | Signed off by the owner on 2026-12-09 (answer 1a on #326), with S001 |
| S011 | A first staker captures a backlog | Not vulnerable | Info | Economic | Not gated |
| S012 | Release floors back-load small streams under per-second pokes | Potential | Low | Arithmetic precision | Signed off by the owner on 2026-12-09 (answer 2a on #326), disclosed |
| S013 | An irreversible rewards handover to a foreign PDA | Not vulnerable | Info | Spec-level design (accepted, `POOL4-52`) | Not gated |
| S014 | Creation-time recipients set to the market's own staking addresses | Not vulnerable | Info | Spec-level design (H025) | Not gated |
| S016 | H024's reach now includes stakers' principal | Not vulnerable | Info | Operational | Spec wording fixed; accepted H024 unchanged |
| S017 | No principal-only exit; the positions counter could block a last exit | Potential | Low | Spec-level design | Fixed (`POOL4-64`) |
| S018 | A creator who also holds the fee role breaks even at a lower stake share | Not vulnerable | Info | Economic (disclosure) | Disclosure, part of question 1 on #326 |
| S019 | Release-gate blind spots created by staking | Potential | Low | Spec-level design (gate) | Fixed ([`POOL4-68`](../../decisions.md#pool4-68-how-the-release-gate-replays-stakes) changed) |
| S020 | A reassigned or memo-required staker account vetoes the release gate | Not vulnerable | Info | Gate (shared failure) | Not gated |
| S021 | Accumulator-step dust at scale; the spec's dust bound fails | Not vulnerable | Info | Documentation | Fixed (spec bound corrected and proved) |
| S022 | The wrap's premise: a lifetime bound against recycled rewards and re-released dust | Not vulnerable | Info | Documentation | Fixed (the spec and `POOL4-65` cite invariant I, proved) |
| S023 | Proof and test gaps hide over-payment or refusals | Not vulnerable | Info | Test or proof gap | Fixed (Z3 induction claims; the Proptest's exact rational oracle, wide stakes and clock-back steps) |
| S024 | `STREAM_SECONDS` unbounded at build time | Not vulnerable | Info | Test or proof gap | Fixed (a compile-time assertion) |
| S025 | `arrived` against `amount` in `stream_rewards` | Not vulnerable | Info | Defence in depth | Not gated |
| S026 | A delegate stakes another wallet's tokens | Not vulnerable | Info | Documentation | Fixed (comment) |
| S027 | A staker's own account extensions or missing rent block it | Not vulnerable | Info | External token behaviour | Not gated |
| S039 | Forwarded remaining accounts in signed transfers | Not vulnerable | Info | External token behaviour | Not gated |
| S044 | The yield cliff, the displayed rate and ledgers that read as paid | Potential | Low | Spec-level design | Fixed ([`POOL4-67`](../../decisions.md#pool4-67-how-aviary-shows-and-signs-staking), spec) |
| S045 | Spec, decision and comment misstatements about staking | Confirmed | Low | Documentation | Fixed in the spec and comments |
| S049 | The compute budget of the heaviest exit | Not vulnerable | Info | Test or proof gap | Not gated |

The 23 hypotheses cleared outright are in [Not vulnerable](#not-vulnerable).

## Medium finding

### S002: Staker locked out by a reassigned SPL Token associated token account

What: `claim` and `unstake` paid only the staker's associated token account, and `recipient::ensure` refused an existing one whose owner field was no longer the staker (`RecipientAccountNotTheirs`).
SPL Token lets an account's owner hand it to another wallet with `SetAuthority(AccountOwner)`, and neither the token program nor the associated token program can undo that without the new owner.
A position cannot name another destination, cannot be transferred and has no handover, so once the account was reassigned the staker's whole principal and every reward it would ever earn stayed in the stake vault until the new owner emptied and closed that account.

Why it matters: a hostile new owner never closes it (keeping one unit in it is enough if the victim had set a close authority), so the stake becomes ransom, and for good once the program is frozen.
The reassignment needs the victim's own signature, which owner-permission phishing obtains and which a wallet migrating its accounts this way also gives.
It made the spec's promise that every staker can always take out their stake (`POOL4-66`) false on SPL Token markets.
Token-2022 markets were immune: every Token-2022 associated token account carries ImmutableOwner.
CVSS 5.3; rated Medium rather than Low because, unlike a recipient's payout refusal (H021, H058), the locked value is principal and no handover remedies it.

Evidence: `src/stake_accounts.rs:74-88` (`pay_staker` calls `ensure` with the staker as recipient), `src/recipient.rs:53-55` (only the associated token account's address is accepted, else `WrongAccount`) and `:67-70` (owner field must be the staker); positions are PDAs `["stake", market_state, owner]` with no owner-change instruction; `tests/payouts.rs:823-834` reassigns an SPL Token account in LiteSVM, and `ensure` refuses it.

Fix: [`POOL4-64`](../../decisions.md#pool4-64-claim-and-unstake-rules) changed on 2026-12-08.
Both pay a token account of the token that the staker owns and names: its associated token account, created at its expense if missing, or any other existing account of the mint whose owner field is the staker (`ensure_staker_account` in `src/stake_accounts.rs`).
An account someone else owns, the stake vault among them, is still refused with `RecipientAccountNotTheirs`, and a missing account other than the staker's associated token account with `WrongAccount`, so the exit still pays only the staker.
Payouts to recipients are unchanged (`POOL4-37`): a recipient can hand its role on instead.
The metadata forms still name the associated token account and pass as before; a locked staker names another account it owns through a client, and since round 2 the forms' descriptions say so and Aviary's staking panel offers it (R2-02, [`POOL4-67`](../../decisions.md#pool4-67-how-aviary-shows-and-signs-staking)).

Regression test: `sos_s002_a_staker_whose_ata_was_reassigned_unstakes_into_another_account_it_owns` (`tests/staking.rs`).

## Low findings

### S001 and S010: H002's wash by the dominant staker once the stake pool is the rewards recipient

What: with the market's rewards recipient its stake pool, `stream_rewards`, which anyone may call, moves every reward unit H002's wash creates into the pool, where it streams to stakers by stake-weighted time.
The wash itself is unchanged: a buy and its sell back in one transaction, legs borrowable, retire tokens matched by the cap's fall, which `POOL4-49` left reward-eligible as H002's signed-off residual (`src/cap.rs:196-226`, `src/payouts.rs:27-36`, `src/instructions/stream_rewards.rs:63-98`).
So any staker holding a share f of the pool above about `2 x (fee_bps + 25) / reward_share_bps` profits from it, and in a pool where nobody else stakes, one token unit is f = 1.

Why it matters: the residual's actor set widens from "a role the creator chose and published" to any staker, and two premises of H002's sign-off and one of H040's ("a role the creator chose and published", "disclosed in the explainer", "no profit for a third party") no longer describe a staked market (S010).
Neither the take per actor nor the holders' loss grows, and the lifetime bound of `POOL4-49` holds in every run.
The exact model (10 SOL curve, 1e15 units seeded; net in % of the curve's SOL; checked against a second model written from the Rust over 9,000 random steps):

| Market (bps: fee, wall split, reward, floor, decay) | H002 (recipient paid at once) | f = 1 | 1/2 | 1/4 | 1/6 | 1/10 | 1/20 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Defaults (100, 5000, 1500, 2000, 2000) | +7.91% | +6.28% | +2.67% | +0.56% | 0 | 0 | 0 |
| 25, 10000, 3000, 2000, 2000 | +15.82% | +12.40% | +6.83% | +3.57% | +2.28% | +1.15% | +0.23% |
| Extremes (25, 5000, 3000, 10, 10000) | +11.57% | +11.57% | +7.01% | +3.76% | +2.48% | +1.30% | +0.29% |

The break-even share is about 0.17 at the defaults and 0.033 at a 0.25% fee and a 30% reward share.
The stake's own price exposure costs a small or medium staker under 0.7 points; a staker holding 10% of the supply at f = 1 still nets +1.47% at the defaults, +5.96% at the second row and +5.10% at the extremes.
Followers who stake after the first arrival dilute but do not remove it where the reward share is high and the fee low: with 99 times the washer's stake joining a day later, a lone washer still nets -0.06% at the defaults, +0.69% at the second row and +2.22% at the extremes, because it alone takes the first day's release.
Non-staking holders bear the loss of exit liquidity as under H002 (about 0.75 SOL per 10 SOL of curve at the defaults).
S005's fix changes these figures by at most 0.05 points.

Evidence: `src/staking.rs:157-171` (`stake` accepts an amount of 1), `:113-153` (pay by stake-weighted time), `src/instructions/stream_rewards.rs:63-67` (only the pool's own market), `docs/spec/pool4-for-solana.md:818` at `c222a6f` (the explainer named only "the rewards recipient").

Fix: waiting for the owner's answer (question 1 on #326).
The options the review put forward: disclose the widened actor set and re-sign H002 and H040 for staked markets (spec only); the one-slot ratchet lag, H002's and H040's own recorded fix, which closes the atomic form for every actor at once (a new decision beside `POOL4-31` and `POOL4-49`); or a lower `MAX_CAP_DECAY_BPS`, which only slows the drain.
The spec's explainer risks already name the dominant staker (`docs/spec/pool4-for-solana.md`, Aviary's panel), whatever the answer.

> **The owner's answer, 2026-12-09 (answer 1a on #326, relayed by the coordinator):** S001 and S010 are accepted as a disclosed Low for markets that stream to stakers: the explainer's risk names stakers as well as the rewards recipient (`docs/spec/pool4-for-solana.md`, Aviary's panel), and the staking panel shows the reward budget left to earn beside the rate (`POOL4-67`); a default MetalLegBob may change. The structural fix, a one-slot lag on the ratchet, is not taken; it stays in [sign-offs.md](sign-offs.md) as what would change it.

Regression test: none yet; the review proposed `sos_s001_a_dominant_stakers_wash_streams_no_more_than_the_budget_and_pays_it_by_stake` and `sos_s010_staker_wash_never_exceeds_budget_or_h002` (`tests/staking.rs`), which land with the answer.

### S004: Dust returned after the stream ends is frozen

What: when the last stake left at or after `stream_end`, `unstake` moved the settlement and accumulator dust from `released_unsettled` into `stream_unreleased` without moving `stream_end` (`src/staking.rs:194-202`).
`accrue` releases only while `stream_time < stream_end` (`:118`), so that dust was never released to anyone who staked later; only a later arrival freed it, and once the market's reward budget is spent no arrival ever comes.

Why it matters: it broke the spec's promise that no reward is lost for good and `POOL4-65`'s "returns to the stream", with no attacker, at a market's natural end of life.
Conservation and solvency were untouched: the dust stayed counted and held in the stake vault.
The amount is under 2 units per staking transaction since the pool last emptied, about 0.5 a settlement: in the exact model, 4,974 units (0.50% of a stream) frozen for 0-decimal stakers after 10,200 settlements, 192 units (1.92%) in a smaller pool, and a negligible share at 6 or 9 decimals.
Info for usual mints; Low because the mint rules accept 0-decimal mints.

Evidence: `src/staking.rs:185-204` (`unstake`'s dust return), `:113-133` (`accrue`), `:208-225` (only `add` sets `end`); Book of Knowledge counterexample CE-2 (ST-21).

Fix: [`POOL4-65`](../../decisions.md#pool4-65-reward-accounting-and-its-rounding) changed on 2026-12-08.
Returned dust joins what is unreleased as an arrival would, over S005's amount-weighted window, `max(1, floor((u x left + dust x STREAM_SECONDS) / (u + dust)))` with `u` what was unreleased before the dust, so once the stream has ended it streams again over `STREAM_SECONDS` from that moment and the next stakers earn it by stake-time; the new end never fails, so an exit gains no refusal path.
Round 1's fix (`bd37515`) restarted the window only when the stream had ended, so dust returned a few seconds before the end kept those seconds and the next staker, even of one unit, took it at once; round 2 found this and `2cd0188` gave returned dust the weighted window ([staking-round-2.md](staking-round-2.md), S004 residual).
What an earlier build left unreleased after the end, with no dust returned, still streams again over `STREAM_SECONDS`.
Releasing the dust at once was rejected: a 1-unit stake held for a second would take it all.

Regression tests: `sos_s004_dust_returned_after_the_stream_ends_streams_to_the_next_staker` (a unit test in `src/staking.rs` and a LiteSVM test in `tests/staking.rs`) and `sos_r2_dust_returned_just_before_the_end_streams_over_an_arrivals_window` (a unit test in `src/staking.rs`), with an assert in the Kani unstake harness that the last exit leaves a window whenever something is unreleased.

### S005: Any arrival restarts the window

What: `stream_rewards` added the arrival to `unreleased` and set `end = now + STREAM_SECONDS` whatever the arrival's size (`src/staking.rs:218`), so every arrival re-spread everything left over a fresh week.
Both `settle` and `stream_rewards` are permissionless, and any trim matched by the cap's fall makes a reward unit owed, so the cadence belonged to anyone: a 1,000-lamport buy and sell back that loses 27 lamports to fees makes 14,805,009 reward units owed at the defaults.

Why it matters: the code did what `POOL4-63`'s text said, but contradicted the decision's own rationale (it rejected "an exponential release, which never ends") and the spec's "a lag of a few days".
Measured in the exact model, a lump under the designed daily keeper was 34.0% unreleased at day 7, 11.6% at day 14 and 0.98% at day 30, a mean lag of 6.49 days instead of 3.50; with hourly 1-unit arrivals 36.7% at day 7, and 36.8% (e^-1) at a one-minute cadence.
In a cohort case (an incumbent from the start leaving at day 7, a whale of nine times its stake joining at day 3) the incumbent's share fell from a fair 48.57% to 39.92% under the honest daily keeper and 37.78% under hourly dust, the whale's rising from 51.43% to 62.20%.
No reward was created, lost or misdirected; value moved between cohorts in time.

Evidence: `src/staking.rs:208-225` (`add`), `src/instructions/stream_rewards.rs:91-98`, `src/instructions/settle.rs:32-87`, `src/cap.rs:216-226`; the spec's "The stream" at `c222a6f`.

Fix: [`POOL4-63`](../../decisions.md#pool4-63-the-streaming-curve) changed on 2026-12-08 to the amount-weighted window.
An arrival joins what is unreleased over `max(1, floor((unreleased x left + amount x STREAM_SECONDS) / (unreleased + amount)))` seconds, where `left` is what remained of the window, so each part keeps about its own week and a dust arrival barely moves the end.
In the model the tail at any cadence is 0, the mean lag exactly 3.50 days and the cohort case 48.57% / 51.43%, and every invariant held over 32,000 random steps.
Its one cost, recorded in the spec: an arrival much smaller than the stock, landing late in a window, releases faster than 7 days, a just-in-time edge of at most the staker's share of that small arrival.

Regression tests: `sos_s005_a_dust_arrival_does_not_stretch_the_stream` (a unit test in `src/staking.rs` and a LiteSVM test in `tests/staking.rs`), with the window's bounds proved for every input in `proofs/staking_z3.py` and on bounded values by the Kani harness `an_arrivals_window_never_shortens_or_overruns`; since round 2 a Z3 claim and an assert in that harness also pin the rule itself, which the old restart fails (R2G-06).

### S006: `open_staking` on markets that can never stream

What: `open_staking` refused only an unseeded market, a reward share of 0 and a second pool (`src/instructions/open_staking.rs:50-51`).
Two kinds of market passed that check yet can never stream: one whose reward budget is 0 (creation accepts a reward share with `cap_decay_bps == 0` or `cap_floor_bps == 10,000`, and a tiny seed can floor the daily decay to 0), and one whose rewards recipient is still a wallet, where `stream_rewards` refuses with `RewardsNotStaked` until the holder hands the role over, which nothing obliges it to do.

Why it matters: holders could stake into a pool that advertises a reward share it can never pay, losing rent, fees and the yield they expected, and a creator could choose the zero-budget parameters on purpose.
Principal was never at risk.
Both kinds were reachable on devnet on 2026-12-08: four of its five markets had a 15% reward share, a wallet recipient and no pool, and Aviary's generic Actions offered the staking forms for every buy wall market.

Evidence: `src/instructions/open_staking.rs:45-62`, `src/params.rs:54-65`, `src/opening.rs:90-98`, `src/cap.rs:114-150`, `src/instructions/stream_rewards.rs:63-67`; the spec's rationale ("A market with a reward share of 0 earns nothing to stream, so it cannot open staking") contradicted by reachable markets.

Fix: [`POOL4-62`](../../decisions.md#pool4-62-how-a-markets-reward-share-reaches-its-stakers) changed on 2026-12-08.
`open_staking` is refused while the rewards recipient is not yet the stake pool (`RewardsNotStaked`) and when the market's reward budget left, `rewards_owed + floor(reward_share_bps x (retired_rewardable + cap_fall_unmatched + future_fall) / 10,000)`, is 0 (a new error, `NoRewardBudget`, appended).
`stake` is deliberately not guarded: a guard there would let anyone plant a gate veto before the redeploy with a pool release 0.2.0 opened, and a budget that runs out later is the market's natural end, disclosed rather than refused.
The gate's synthetic market E opens its pool as the pool's market and then has the wallet written back as its rewards recipient, the state 0.2.0 could leave, which a fixture must keep (round 2's R2G-02).

Regression tests: `sos_s006_staking_opens_only_for_a_market_that_streams_to_its_pool` (`tests/staking.rs`) and the unit test `the_reward_budget_left_is_zero_exactly_when_nothing_can_arrive` (`src/payouts.rs`), with `sos_r2g_01_stream_rewards_is_refused_for_a_pool_whose_market_pays_a_wallet` (`tests/staking.rs`) for the pools 0.2.0 opened.

### S012: Release floors back-load small streams under per-second pokes

What: a release is `floor(unreleased x elapsed / window)` with the remainder left in `unreleased` (`src/staking.rs:99-108`), and any instruction by anyone brings the stream up to date, so a poke every second applies the floor 604,800 times; while `unreleased` is below the window, each poke releases 0.

Why it matters: on 0- to 2-decimal mints, which the program accepts, a small stream is held back until its last hours, and a staker entering then takes what honest stakers lose; the pool loses nothing, and everything is released by the end.
Exact model, poke every second:

| Units streamed | First unit released | Unreleased at 3 h before the end | Linear |
| --- | --- | --- | --- |
| 10,000 | 2.78 h before the end | 100% | 1.79% |
| 100,000 | 27.8 h before the end | 10.8% | 1.79% |
| 1,000,000 | 1 s | 2.16% | 1.79% |
| 1e9 and up | 1 s | 1.79% | 1.79% |

A staker holding half the pool from 3 hours before the end gains 4,910 units of a 10,000-unit stream for about 3.02 SOL of base fees, so it pays only for a unit worth more than about 0.0006 SOL on a curve large enough for the budget to matter; at 6 or more decimals the effect is noise.

Evidence: `src/staking.rs:99-108`, `:113-133`; `src/instructions/seed.rs` has no decimals rule.

Round 2 found the cost far lower than this: spaced pokes back-load a 10,000-unit stream in 46,710 transactions, about 0.23 SOL, and returned dust is now such a small stream ([staking-round-2.md](staking-round-2.md), S012).

Fix: waiting for the owner's answer (question 2 on #326, revised on 2026-12-08 with round 2's numbers and its R2-01).
The options the review put forward: a decimals floor at the seed (a new decision beside `POOL4-61` to `POOL4-68`); carrying the release's sub-unit remainder so the schedule is exactly linear whatever the cadence; or documenting that markets of 0 to 2 decimals stream back-loaded.
Rounding the release up instead was rejected: it front-loads the same stream.

> **The owner's answer, 2026-12-09 (answer 2a on #326, relayed by the coordinator):** question 2 as revised on 2026-12-08, S012 and R2-01 together, is accepted as one Low, disclosed in the spec (`docs/spec/pool4-for-solana.md`, The stream); a default MetalLegBob may change. (The relayed note names S012; answer 2a of the revised question accepts both.)

Regression test: none yet; the review proposed `sos_s012_per_second_pokes_do_not_back_load_small_streams` (`tests/staking.rs`), which lands with the answer.

### S017: The positions counter could block a last exit

What: principal left only after the reward accounting succeeded, and `withdraw` decremented the pool's `positions` with `checked_sub(1)` whenever a position emptied, refusing the whole exit with `Overflow` on an underflow (`src/instructions/withdraw_stake.rs:65-68`, `:142-148`).
The counter is informational: no instruction reads it for logic.

Why it matters: today the counter is exact, so no input reaches the refusal; but a later build that kept empty positions, or any drift, would have refused the last exit of a stake for a display field, and the release gate replays only states that exist when it runs.
Potential and latent; Low because it gated principal on something that protects nothing.

Evidence: `src/instructions/withdraw_stake.rs:142-148`, `src/instructions/stake.rs:136-142` (increment only on creation), `src/staking.rs:185-205`, `:228-243`.

Fix: the count now saturates and is decremented only by an `unstake` that closes a position, so it can never refuse an exit; with S007, neither `claim` nor `unstake` reads the market's status ([`POOL4-64`](../../decisions.md#pool4-64-claim-and-unstake-rules)).
A principal-only exit that forfeits rewards was not added: the review's exit proof (S003) found every reward refusal on the path unreachable.

Regression test: `sos_s007_s017_claim_and_unstake_never_read_the_markets_status_or_the_position_count` (`tests/staking.rs`), which also writes the count to 0 before a last exit.

### S019: Release-gate blind spots created by staking

What: a gate record covered a cluster's markets by their keys, so a stake pool anyone opened after the run on one of those markets left the record valid, and the candidate was never replayed on that pool or its positions (`gate/src/cli.rs:348-377`); `POOL4-68` had named recording the pools as left out.
And the gate replays stakes at the snapshot's clock, so a candidate that changed `STREAM_SECONDS` or the window rule changed only future releases, invisible at one instant, while every test read the window from the constant itself.

Why it matters: an accidental regression could ship onto pools no run had seen; for example `STREAM_SECONDS = 0` makes the stream release nothing for good, stakers keeping principal but losing every future reward, and the gate passes it.
Low: devnet only, the gate guards accidents rather than a malicious upgrade key, and mainnet is frozen first.

Evidence: `gate/src/cli.rs:348-377`, `gate/src/stakes.rs:1-12`, `src/config.rs:99`, `tests/idl.rs:420`; the accepted R2G-07 ("a record covers a market by its key forever") predates pools.

Fix: [`POOL4-68`](../../decisions.md#pool4-68-how-the-release-gate-replays-stakes) changed on 2026-12-08.
A record now names the stake pools the run replayed and stops counting once a pool it did not replay exists, as for a new market; new positions do not void a record, since anyone stakes at any moment and the run's own staker already replays a new position on every pool.
`STREAM_SECONDS` is pinned to the spec's table, so changing it is a deliberate edit of the spec and of `POOL4-63`, and a compile-time assertion keeps it above 0 (S024).

Regression tests: `sos_s019_a_record_no_longer_counts_after_a_stake_pool_opens` (`gate/tests/records.rs`) and `sos_s019_the_stream_window_is_the_specs` (`tests/policy_values.rs`).

### S044: The yield cliff, the displayed rate and ledgers that read as paid

What: the spec's staking panel showed "the rate now in tokens a day" and "what is left to stream and until when", but not the market's remaining reward budget, and did not say that the stored `stream_end` goes stale while nothing is staked (the end moves only at the next accrual).

Why it matters: at the defaults the rate is 4.29e12 units a day on day 1, peaks at 13.8e12 on days 4 to 7 and is 0 from about day 11 for good, as the cap's decay drains the budget; a week-one rate annualized reads as a 5,040% yield.
Nothing on-chain is wrong; Low for what stakers would be shown once the panel (#327) is built.

Evidence: `docs/spec/pool4-for-solana.md:543` at `c222a6f`, `src/staking.rs:119-121` (the pause rule), `src/instructions/stream_rewards.rs:92-97` (`rewards_paid` counts what moved into the stream).

Fix: [`POOL4-67`](../../decisions.md#pool4-67-how-aviary-shows-and-signs-staking) changed on 2026-12-08, spec only.
The panel shows the market's reward budget left beside the rate, so a week's rate is never read as a lasting yield, says the stream is paused while nothing is staked rather than showing a stale end, and offers `open_staking` only once the rewards recipient is the stake pool and budget is left.

Regression test: none on-chain; the review proposed `sos_s044_the_panel_end_time_applies_the_pause_rule` for the panel's ticket.

### S045: Spec, decision and comment misstatements about staking

What: sentences that the code contradicted or did not support: the stream's description as linear from each arrival (S005), the stake comment's "the staker owns it" (S026), "a lag of a few days", the wrap's premise (S022), the dust sentence's bound and its "no reward is lost for good" (S021, S004), the stake vault as something "no upgrade of ours can change" (S016), the explainer's risk naming only the rewards recipient (S001), and an offset comment in `src/stake_state.rs`.

Why it matters: the spec and the explainer reach users and reviewers; a risk missing from the explainer is the one that matters most.
No code or funds were affected.

Evidence: `src/staking.rs:5-6`, `src/instructions/stake.rs:37-38`, `src/stake_state.rs:41-42`; `docs/spec/pool4-for-solana.md:421`, `:450`, `:460`, `:495`, `:818` at `c222a6f`.

Fix: fixed in the spec and comments, with `POOL4-63`, `POOL4-65` and `POOL4-67`; each sentence's correction is the fix of the finding named beside it above.
Round 2 found comments, IDL docs, an error message and metadata descriptions that still described the code before the fixes (R2-03, R2-04); they were corrected in `2cd0188`.

Regression test: none; documentation.

## Info findings

- **S007** (`src/stake_accounts.rs:22`): `claim` and `unstake` ran `check_pool`, which required the market to be OPEN; today OPEN is terminal and no exit is refused, but a later build that added a status would have frozen every exit on markets in it, unseen by the gate.
  Hardened: `check_pool` no longer reads the status, `stake` and `stream_rewards` check it with `check_open`, and the exits depend only on the pool, the position, the stake vault and the token (`POOL4-64`); with S017's test.
- **S008**: the vault authority owns the token vault, the SOL vault and the stake vault, so separation rests on every signing site comparing its source with a stored key; all six sites do, and no authority-changing instruction is ever signed.
  Not vulnerable; pinned by `sos_s008_market_and_staking_instructions_refuse_each_others_vaults` (`tests/staking.rs`).
- **S011**: a first staker earns the release rate only while the pool is otherwise empty; entry is permissionless and pro rata at every slot, so with a whale joining after an hour it keeps 0.595% of a lump; its one real advantage, f = 1 for a wash, is S001's.
  Not gated.
- **S013**: a rewards holder can hand its role to another market's stake pool or any foreign PDA, stranding its own future income; only the holder's signature can, as `POOL4-52` accepts.
  Not gated.
- **S014**: creation applies no own-address list to recipients, so a creator can strand its own income at creation; only the creator is affected, the class of the signed-off H025.
  Not gated.
- **S016**: the stake vault's authority is the program's, so until the program is frozen the upgrade key can move stakers' principal, as the accepted H024 already says of every vault.
  The spec's "no upgrade of ours can change" now says it is the layout that cannot change, and names H024; H024 itself is unchanged (devnet only, freeze before mainnet, `POOL4-18`).
- **S018**: a creator who also holds the fee role recovers part of a wash's fees, so it breaks even at a stake share of about 0.113 at the defaults (against 0.167 for a third party) and 0.0267 at the extremes (against 0.033); per actor it still never beats H002.
  Disclosure, part of question 1 on #326.
- **S020**: a staker's reassigned or memo-required account fails the gate's replay under both builds, so `POOL4-46` counts it as a shared failure and it cannot veto a release.
  Not gated.
- **S021**: each accumulator step floors and loses up to `staked / 2^64` units, beside the settlement floors, so the spec's "at most one unit for each settlement" fails for stakes near 2^64 (302,400 units withheld from a whale of 2^63 over a week of per-second accruals, conserved and returned when the pool empties).
  Fixed: the spec's bound is corrected and proved by induction in `proofs/staking_z3.py`.
- **S022**: the spec and the proof justified the wrapping accumulator by every reward ever streamed being below 2^64, which recycled rewards and re-released dust can exceed; the code is exact for another reason, invariant I with `released_unsettled < 2^64`.
  Fixed: the spec and `POOL4-65` cite I, proved in `proofs/staking_z3.py`.
- **S023**: the Kani harnesses ran at the stream's own time or on small values, and the Proptest and fuzzer compared in f64 with a relative slack that hid up to about 40 units.
  Fixed: the Z3 induction claims cover every sequence, and both tests refused any staker paid a whole unit or more beyond its exact entitlement (`got <= exact + 0.5`) in `bd37515`.
  Round 2 finished it in `2cd0188` (R2G-03, R2G-04): the Proptest now models each staker's entitlement as an exact rational number (`num-bigint`), asserting the exact upper bound and the proved shortfall bound, with stakes and arrivals drawn up to 2^61 under a supply bound, steps that move the clock back, and the accumulator step's rounding checked at every release; the fuzzer keeps its f64 comparison with half a unit of slack.
- **S024**: `end - time <= STREAM_SECONDS` holds by induction, but nothing stopped a build with `STREAM_SECONDS <= 0`, which would release nothing.
  Fixed: a compile-time assertion in `src/config.rs`.
- **S025**: `stream_rewards` books `amount` in the market and the measured `arrived` in the pool; they are equal because the mint rules admit no transfer fee, and a shortfall would revert or sit as an uncredited donation, never be lost.
  Not gated.
- **S026**: a delegate can stake another wallet's tokens into its own position, which is no more than the transfer it could already make; the comment said the staker must own the account.
  Fixed: the comment.
- **S027**: CPI guard or required memos on a staker's own account, or too little SOL for its account's rent, block that staker until it reverses its own setting; no third party can cause it.
  Not gated.
- **S039**: forwarded remaining accounts in transfers the vault authority signs are inert: never signers, no multisig authority, and the transfer hook cleared at the seed.
  Not gated.
- **S049**: the heaviest exit, an `unstake` that creates the staker's account and closes the position, stays under the spec's 60,000 compute-unit ceiling at bump 255; a deep-bump account is the wallet's own, and a wallet can raise its limit.
  Not gated.

## Not vulnerable

The 23 hypotheses investigated and cleared outright, with what protects each.

| ID | Hypothesis | Why it holds |
| --- | --- | --- |
| S003 | A reachable `Overflow` or other refusal on `claim` or `unstake` | Every checked step on the exit path is bounded by four invariants every instruction keeps (the sum ledgers, invariant I, the vault's backing under a u64 supply, the positions counter); proved by the review's Z3 induction (27 of 27 claims) and no refusal in 3,000 full-range model sequences |
| S009 | The stake vault left short, or a staker over-paid | Backing is an exact linear induction, every rounding floors, and no staker exceeds its exact share; checked exactly after every step of 3,000 adversarial sequences |
| S015 | A pre-funded pool, stake vault or position address blocks creation | Anchor's `init` tops up a pre-funded pool (active on devnet and mainnet); the vault and position creation tops up, allocates and assigns |
| S028 | A flash stake or just-in-time stake around `stream_rewards` | Nothing is released at the same clock, a stake settles before it changes, and an arrival releases over time: a 1 s stake earns exactly 1 s of rate |
| S029 | Same-slot ordering or front-running a victim's exit | The first instruction in a clock value fixes the accumulator; the victim's payout was unchanged in all 2,000 model trials |
| S030 | Donations or inflation through the stake vault | Credits are measured deltas, no ledger reads the vault's balance, and there is no shares-to-assets ratio to skew |
| S031 | Cross-market substitution of pool, vault or position | `check_pool` and `check_position` compare stored keys, and every account type is gated by owner, size, discriminator and version |
| S032 | Type cosplay among market, pool and position | Distinct sizes (1,024, 256 and 160 bytes) and discriminators, checked twice |
| S033 | PDA seed collisions or non-canonical bumps | Preimages differ in length or prefix; every bump is canonical and no stored bump is trusted for an address |
| S034 | Aliased mutable accounts | Each pair is refused by the token program or a key comparison |
| S035 | A position closed and re-created in one transaction | The closed account is empty and system-owned, re-created zeroed, and the counter nets to 0 |
| S036 | A new position's zero snapshot | Settling a zero stake pays 0 and takes the current accumulator before the stake is added |
| S037 | Reentrancy and check-effects order | Every CPI goes to a pinned token, associated token or system program; the hook is cleared at the seed; the runtime refuses reentry |
| S038 | Token program, associated token program or mint substitution | `Interface<TokenInterface>`, `mint::token_program`, key comparisons and the associated token program's ID |
| S040 | Mint extensions that block or tax stake-vault outflows | The mint allowlist and seed rules admit no fee, freeze, pause, permanent delegate or live hook |
| S041 | Front-running `open_staking` | Whoever opens it creates the same canonical pool and pays its rent; a bundled script only retries |
| S042 | Decoy stake pools on a shared mint | Each pool is bound to its own market and stake vault; a decoy is a listing matter for Aviary |
| S043 | Owed rewards follow the role at the handover, before or without a pool | As specified: `rewards_owed` waits in the token vault until anyone opens the pool |
| S046 | Layout versions and rollback | The gate's layout check refuses a candidate that cannot read a live position (`POOL4-46`, `POOL4-68`) |
| S047 | Staking moves the price, the cap or a trim | The market never reads the stake vault or the supply |
| S048 | Clock drift or a stall lumps the release | The stream catches up before a stake changes, so the lump goes to those staked through it |
| S050 | Metadata derivations of the staking actions | Each action matches its accounts, and `tests/metadata.rs` pins them for both token programs |
| S051 | Tip or rent farming through `stream_rewards` and `open_staking` | No tip is paid, the pool's rent is never refunded, and a close returns only the staker's own position's lamports |

## Combination analysis

Each chain names the critical node whose fix breaks it.

1. **A dominant staker drains the reward budget** (Low): H002's atomic wash paid into the pool (S001), by a lone first staker after the handover, who is f = 1 (S011), more cheaply for a creator who keeps the fee role (S018), with the sign-off premises it voids (S010); before S005's fix every wash's arrival also restarted the window.
   Critical node: the atomic wash, H002's residual; the one-slot ratchet lag closes it for every actor, disclosure only names it; question 1 on #326 decides.
   Bounded throughout by `POOL4-49`'s published budget.
2. **The stream's time shape belongs to anyone** (Low): dust arrivals restarting the window (S005) compounded per-second pokes that back-load small streams (S012), and accumulator dust (S021) fed the dust frozen after the end (S004).
   Critical nodes: the amount-weighted window (S005) and the window given to returned dust (S004), both fixed; S012's back-loading on low-decimal mints remains, waiting for question 2, and no longer compounds with restarts.
3. **A stake that cannot leave** (Medium): a reassigned associated token account (S002), which the gate excuses as a shared failure so it never rescues the position either (S020), self-inflicted variants (S027), and latent refusals by status, layout or counter (S007, S017); arithmetic refusals were cleared (S003).
   Critical node: S002's fix (`POOL4-64`), with the exits made independent of the status and the count.
4. **Pools that never stream, and decoys** (Low): a pool opened for a wallet recipient or a zero budget (S006), decoys on a shared mint (S042), recipients stranded by handover or at creation (S013, S014, S043).
   Critical node: `open_staking`'s guard (`POOL4-62`).
5. **Upgrade-time states the gate cannot see** (Low): a pool opened after a run, a changed window (S019), a status or layout the exits depended on (S007, S046), and the upgrade key's reach (S016).
   Critical nodes: records that name the pools (`POOL4-68`), exits that never read the status, and the freeze before mainnet.
6. **One authority for three vaults** (Info): the stake vault shares the market's vault authority (S008), forwarded accounts in its signed transfers (S039), the upgrade key over all of it (S016).
   Critical node: the stored source key at every signing site, pinned by S008's test.

No chain reached High: none moves a staker's principal to anyone else, and the economic chain is bounded by the budget the creator published.

Findings that enable others: S011 enables S001 at f = 1; S018 lowers S001's break-even; S021 feeds S004; S005 compounded S012 and S001's arrivals; S002 is what S020 excuses; S007 and S017 are the latent forms of chain 3.

## Coverage

| Area | Hypotheses | Confirmed or potential |
| --- | --- | --- |
| Access control and account validation | 11 (S002, S008, S013, S014, S026, S031 to S034, S038, S042) | 1 (S002) |
| Arithmetic | 8 (S003, S004, S009, S012, S021 to S023, S036) | 2 (S004, S012) |
| State machine and liveness | 6 (S006, S007, S017, S035, S041, S043) | 2 (S006, S017) |
| CPI and token | 6 (S025, S027, S037, S039, S040, S049) | 0 |
| Token and economic | 8 (S001, S010, S011, S018, S028, S030, S044, S047) | 3 (S001, S010, S044) |
| Upgrade and gate | 6 (S015, S016, S019, S020, S046, S050) | 1 (S019) |
| Timing and ordering | 4 (S005, S024, S029, S048) | 1 (S005) |
| Docs and incentives | 2 (S045, S051) | 1 (S045) |

Every staking instruction was reached by several hypotheses:

| Instruction or code | Hypotheses |
| --- | --- |
| `open_staking` | S006, S014, S015, S032, S033, S038, S041, S043, S050, S051 |
| `stake` | S011, S015, S026, S027, S028, S030, S031, S032, S034, S035, S036, S038, S050 |
| `claim` and `unstake` | S002, S003, S007, S009, S017, S020, S027, S029, S035, S037, S039, S049, S050, S051 |
| `stream_rewards` | S001, S005, S008, S012, S025, S028, S031, S039, S044, S050, S051 |
| `pay_rewards` (`RewardsAreStaked`) | S006, S013, S043 |
| `set_recipient` (handovers) | S013, S014, S043 |
| The reward accounting (`src/staking.rs`) | S003, S004, S009, S012, S021, S022, S023, S024, S036, S048 |
| The seams with the market | S001, S008, S010, S016, S018, S047 |

Every exploit pattern the knowledge-base index matched to the scope was addressed by at least one hypothesis, 47 in all:

| Patterns | Hypotheses |
| --- | --- |
| EP-003, EP-004, EP-005, EP-007, EP-008, EP-009, EP-010 (account validation) | S031, S032, S033, S034, S038 |
| EP-015, EP-016, EP-017, EP-019, EP-077 (arithmetic and precision) | S003, S009, S012, S021, S022, S036 |
| EP-027, EP-028, EP-032, EP-102, EP-103, EP-119 (authority and destinations) | S002, S008, S013, S014, S026 |
| EP-029, EP-033, EP-047, EP-048, EP-049, EP-050, EP-051, EP-054, EP-055, EP-057, EP-108 (CPI and token) | S002, S025, S027, S037, S038, S039, S040 |
| EP-034, EP-035, EP-036, EP-040, EP-076 (state and lifecycle) | S006, S007, S015, S017, S035, S041 |
| EP-011, EP-058, EP-059, EP-062, EP-064, EP-116 (economic and incentives) | S001, S028, S030, S047, S051 |
| EP-068, EP-071, EP-083, EP-084, EP-117 (upgrade, layout and compute) | S016, S046, S049 |
| EP-089, EP-090 (timing and ordering) | S024, S029, S048 |

- The staking playbook's reward-distribution, donation and owner-reassignment items were matched too (S011, S028, S030, S002).
- EP-045 (CPI return data) and EP-046 (unchecked CPI results) do not apply: no staking instruction reads return data, and every CPI result is propagated.
- Oracle patterns do not apply: staking reads no price.

## Recommendations carried beyond round 1

- Aviary's staking panel (#327): build it from the spec as changed for S044, and warn when a handover names a buy wall PDA other than the market's own pool (S013).
- Before any mainnet deployment: freeze the program (H024, S016), re-run this review, and keep an independent external security review on the launch checklist, which this internal review does not replace.
