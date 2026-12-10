# Buy wall home markets: review round 1

Round 1 of the internal adversarial review of buy wall home markets, the change that lets a buy wall AMM market be a contained token's home market, run in [Containment hook and buy wall AMM: hardening of buy wall home markets](https://github.com/imDev2023/testing-pipeline/issues/374) with Stronghold of Security on 2026-12-09, at commit `da6033e`.
It is not an audit and no external review has been done; it follows the format of the hook's earlier review ([README.md](README.md), [round-1.md](round-1.md)) and of the buy wall AMM's staking review ([staking-round-1.md](../buy-wall-amm/staking-round-1.md)).
Code locations are at `da6033e`, relative to the repository root.
The maths properties chosen beside it are in [buy-wall-home-maths-properties.md](buy-wall-home-maths-properties.md).
Dispositions are as of 2026-12-10: "fixed" means fixed on the branch `imDev2023/build-374`, in the commit named, with the regression test named; round 2 ([buy-wall-home-round-2.md](buy-wall-home-round-2.md)) verified the fixes it lists.
The owner answered questions 1, 2 and 3 on #374 ([the questions](https://github.com/imDev2023/testing-pipeline/issues/374#issuecomment-7563116053)) on 2026-12-10, in the hardening session, recorded on #374 ([the answers](https://github.com/imDev2023/testing-pipeline/issues/374#issuecomment-7573692761)): **1a 2a 3a**, each the recommended answer and each a default MetalLegBob may change.
By 1a C001 is fixed, and C008 and C013 are closed by the same fix; by 2a C018 is accepted as a disclosed Low; by 3a C002, C012, C019 and C024 are signed off as disclosed Lows ([sign-offs.md](sign-offs.md)).

## Scope and method

- In scope, program code: in the containment hook, `home_market.rs` and `buy_wall_market.rs` (new), `bind`'s `check_home_market` and `check_quote_mint`, and `unlock`'s read of the counter, all added by #316 (`7c55574`); in the buy wall AMM, the seed's transfer hook rule (`POOL4-48` as changed, through `programs/tax-amm/src/mint_levers.rs`), and how a contained token meets every buy wall action: swaps, the seed and the launchpad graduation, the four keeper jobs, staking and the handovers.
- In scope, gates and tooling, taught about buy wall homes by #373 (`da6033e`) and never deployed: the buy wall AMM's release gate (`programs/buy-wall-amm/gate/`), the hook's release gate (`programs/containment-hook/scripts/pre-deploy.sh`, `scripts/gate_snapshot.py`, `tests/release_gate.rs`), the freeze gate (`scripts/freeze-gate.ts`, `scripts/freeze.ts`) and the hook's fuzzer.
- Context only: the hook's allow rule, frozen config layout and readers, unchanged by #316; the spec ([`docs/spec/containment-hook.md`](../../spec/containment-hook.md), [`docs/spec/pool4-for-solana.md`](../../spec/pool4-for-solana.md)), `HOOK-57` to `HOOK-65` and the decisions they rest on; and both programs' earlier reviews and sign-offs, whose accepted findings count as new only where buy wall home markets make them reachable, worse, or void a sign-off's premise.
- Pipeline's router is closed source under BSL 1.1 and was treated as a trusted caller, read from the project's fixture at `b1e6b6b` and never copied; Token-2022 is trusted, and its behaviour (hooks run on `transfer_checked` only) is the allow rule's premise.
- The upgrade authority of all three programs is one devnet key; upgrades were in scope only through the release gates and the freeze gate.

How:

1. Analysis: eight context reviewers, one per lens (access control, Token-2022 and CPI, state machine, arithmetic, the economic model, upgrade and coupling, timing, gates and tooling), then one architecture document.
2. Strategy: 57 hypotheses (C001 to C057; 7 in tier 1, 19 in tier 2, 31 in tier 3; 4 novel: C009, C026, C029, C056).
3. Investigation: every hypothesis taken to a verdict in 8 batches, read only (no `cargo`, no writes to the repo), with exact-integer Python models (integers and `fractions`, no floats for a verdict) wherever money was involved, read-only devnet reads where state mattered, and a devil's-advocate challenge of each verdict.
4. Book of Knowledge beside it: the cost formula of `HOOK-61` derived from the code and checked in an integer model, the scope of the reader's Kani proof, 18 properties BH-1 to BH-18 and four candidate findings ([buy-wall-home-maths-properties.md](buy-wall-home-maths-properties.md)).

The review's working files (the hypotheses, the per-finding notes and the exact models) are kept out of the repo; this file and the maths record are the record.

## Summary

No lens and no investigation found a way for a contained token to leave its home market other than as the spec allows.
The only accounts a contained token leaves from are the home vault and the router's fee account, every other destination has an owner that can never change, and seeding another market, delegated sells, vault surplus and stale hook accounts were each cleared (C021, C036, C022, C051).
The create, bind, revoke, seed order holds because `bind` needs a live mint authority, every buy wall seed refuses one, and Token-2022 never sets a removed authority again (C028).
No Critical or High finding was confirmed.

What was found sat in three other places:

- Economics: the buy wall AMM's accepted reward-share residuals meet the unlock goal, so whoever holds the rewards role forces the unlock below the goal `HOOK-61` publishes, at a profit at extreme parameters (C001, C008), and whoever stakes first after the unlock takes a linear share of the whole containment's backlog (C002); the signed-off wall starvation and relocation residuals fall on holders who have no other venue for up to 90 days (C018, C019).
- Liveness of the tooling: both release gates could be vetoed by state any third party plants for a little devnet rent (about 0.022 SOL for the first), a never-seeded bound home (C003) and a contained token's buy wall sibling waiting for its seed (C004), and the two programs' deploys were neither ordered nor tested as the pair devnet will run (C005).
- Coupling: the hook trusts a counter that another upgradeable program writes, whose gate never checked that counter (C006, C042), whose build-time share constants moved the cost the spec called fixed at creation (C007), and whose layout could change at the same version (C016).

| Result | Count |
| --- | --- |
| Hypotheses investigated | 57 |
| Confirmed | 25 |
| Potential | 8 |
| Not vulnerable | 23 (10 with an Info note, 13 cleared outright) |
| Needing manual review | 1 (C049) |

| Calibrated severity | Confirmed | Potential | Needs manual review | Not vulnerable, with a note |
| --- | --- | --- | --- | --- |
| Critical | 0 | 0 | 0 | - |
| High | 0 | 0 | 0 | - |
| Medium | 3 (C001, C003, C004) | 1 (C018) | 0 | - |
| Low | 11 (C002, C005, C007, C008, C012, C013, C020, C023, C025, C026, C044) | 5 (C006, C010, C016, C019, C024) | 0 | - |
| Info | 11 (C011, C014, C027, C034, C035, C040, C043, C045, C048, C054, C057) | 2 (C042, C047) | 1 (C049) | 10 (C009, C015, C017, C030, C033, C039, C041, C046, C055, C056) |

| Root-cause class | Count | Findings |
| --- | --- | --- |
| Economic design (an accepted residual meets containment) | 7 | C001, C002, C008, C013, C018, C019, C040 |
| Deploy and freeze process | 7 | C005, C023, C024, C044, C045, C047, C049 |
| Gate design (liveness against planted state) | 5 | C003, C004, C025, C026, C043 |
| Spec-level design (binding and launch) | 4 | C010, C012, C014, C054 |
| Cross-program coupling (what the counter means) | 4 | C006, C007, C016, C042 |
| Test gap | 4 | C020, C034, C048, C057 |
| Documentation | 3 | C011, C027, C035 |

The classes count the 34 confirmed, potential and manual-review findings; the not-vulnerable notes carry a class in the findings table only.

| Severity | Found | Fixed in #374 | Signed off by the owner | Not gated, spec wording or handed on |
| --- | --- | --- | --- | --- |
| Medium | 4 | 3 (C001 by answer 1a, C003, C004) | 1 (C018, accepted as a disclosed Low by answer 2a) | - |
| Low | 16 | 12 (C005, C006, C007, C010, C016, C020, C023, C025, C044; C026 closed by C003's fix; C008 and C013 closed by C001's fix) | 4 (C002, C012, C019, C024, by answer 3a) | - |
| Info | 24 | 9 (C011 in the spec, C015 hardened, C034, C035, C042, C043, C045, C047, C048 with C020) | - | 15 (spec wording: C027, C030, C033; handed to #376: C040, C054; not gated: C009, C014, C017, C039, C041, C046, C049, C055, C056, C057) |

## Findings

| ID | Title | Status | Severity | Root-cause class | Disposition |
| --- | --- | --- | --- | --- | --- |
| C001 | The rewards-role holder forces the unlock below the goal, often at a profit, while `HOOK-61` and the panel price only the fee recipient | Confirmed | Medium | Economic design | Fixed by answer 1a: `bind` refuses a reward share above 0 unless the rewards recipient is the market's own stake pool ([`HOOK-71`](../../decisions.md#hook-71-a-buy-wall-home-markets-reward-share-goes-to-its-stake-pool)) |
| C002 | The unlocker becomes the lone first staker of the whole containment backlog | Confirmed | Low | Economic design | Signed off (answer 3a): disclosure in the spec; #376's panel offers unlock-and-stake |
| C003 | A contained token bound to a never-seeded buy wall market vetoes every hook deploy | Confirmed | Medium | Gate design | Fixed, `bbef8a4` ([`HOOK-67`](../../decisions.md#hook-67-when-a-step-of-the-hooks-release-gate-counts-against-a-candidate)) |
| C004 | A tax-homed contained token's CREATED buy wall sibling vetoes the buy wall AMM's #316 upgrade | Confirmed | Medium | Gate design | Fixed, `254b75a` ([`POOL4-71`](../../decisions.md#pool4-71-the-release-gate-and-contained-tokens) changed) |
| C005 | The deploy order of hook 0.2.0 and buy wall 0.2.2 is unordered, and no gate runs the pair devnet will run | Confirmed | Low (Medium with C004) | Deploy and freeze process | Fixed, `bbef8a4` ([`HOOK-64`](../../decisions.md#hook-64-the-hooks-release-gate-on-buy-wall-home-markets) changed); the revocation and seed in one transaction handed to #375 |
| C006 | A buy wall build that changes what `fees_collected` counts passes both release gates | Potential | Low | Cross-program coupling | Fixed, `254b75a` ([`POOL4-72`](../../decisions.md#pool4-72-the-release-gate-checks-the-swap-counters)) |
| C007 | Build-time designer and suite shares move the forcing cost of already-bound tokens | Confirmed | Low | Cross-program coupling | Fixed: compile-time pin of the shares ([`HOOK-61`](../../decisions.md#hook-61-what-forcing-an-unlock-costs-on-a-buy-wall-home-market) corrected) |
| C008 | Repeated daily, the rewards key's wash pays for goals several times the pool | Confirmed | Low | Economic design | Closed by C001's fix (answer 1a, `HOOK-71`) |
| C009 | The lone first staker shortens the backlog's weighted window with tiny arrivals (novel) | Not vulnerable | Info | Economic design | Not gated |
| C010 | A decoy CREATED buy wall market is bound for good, with an attacker's recipients | Potential | Low | Spec-level design | Fixed ([`HOOK-66`](../../decisions.md#hook-66-only-a-market-the-launchers-keys-created-is-bound)) |
| C011 | The spec and tests claim a buy wall launch path that no tool builds | Confirmed | Info | Documentation | Fixed in the spec (the launch script's buy wall path is #375's) |
| C012 | A bound home market that never opens freezes pre-revocation holders until the deadline | Confirmed | Low | Spec-level design | Signed off (answer 3a): by design, disclosed in the spec; #376's panel says "not open yet" |
| C013 | The rewards role moves contained tokens between wallets with no trade | Confirmed | Low | Economic design | Closed by C001's fix (answer 1a, `HOOK-71`): no wallet holds the role while contained |
| C014 | Creation-time recipients are never checked against the market's own addresses, the router's fee authority or the hook's PDAs | Confirmed | Info | Spec-level design | Not gated: self-harm only; noted for a later buy wall release |
| C015 | `bind` never cross-checks the buy wall state's own mints, vault and signer; `FEE_SIDE` is a constant | Not vulnerable | Info | Defence in depth | Hardened ([`HOOK-57`](../../decisions.md#hook-57-buy-wall-markets-as-home-markets) changed) |
| C016 | A field appended into the reserve at layout version 1 changes the counter's meaning past the hook's guard | Potential | Low | Cross-program coupling | Fixed: compile-time pin of `RESERVE_LEN == 273` ([`HOOK-59`](../../decisions.md#hook-59-a-buy-wall-home-markets-state-the-hook-cannot-read) changed) |
| C017 | `HOOK-60`'s refusal of `stream_rewards` rests on the stake vault lacking `ImmutableOwner` | Not vulnerable | Info | Cross-program coupling (latent) | Not gated |
| C018 | Wall starvation (the buy wall AMM's R2-03) falls on captive holders for up to 90 days | Potential | Medium | Economic design | Accepted as a disclosed Low by answer 2a: disclosed in the spec's "The wall while contained"; the keeper runner's mitigation handed to #375 |
| C019 | Wall relocation (the buy wall AMM's R2-02) with no dip-buying bots for a contained token | Potential | Low | Economic design | Signed off (answer 3a): R2-02's premise restated for contained tokens, disclosed in the spec's "The wall while contained" |
| C020 | The hook fuzzer cannot see a build that refuses both the quote and the swap of a contained sale | Confirmed | Low | Test gap | Fixed, `a37033f` ([`HOOK-65`](../../decisions.md#hook-65-the-invariant-fuzzer-on-buy-wall-home-markets) changed) |
| C023 | The freeze gate freezes three individually recorded builds never gated as a pair, and checks no compiled ids | Confirmed | Low | Deploy and freeze process | Fixed, `d626864` ([`HOOK-63`](../../decisions.md#hook-63-how-the-freeze-gate-judges-a-buy-wall-home-market) changed; `docs/mainnet.md` and [`SUITE-77`](../../decisions.md#suite-77-mainnet-the-order-of-the-day) corrected) |
| C024 | Mainnet features of the strategies are not forwarded through the hook's dependencies | Potential | Low (latent) | Deploy and freeze process | Fixed in the plan (`docs/mainnet.md`); signed off (answer 3a) until the mainnet ticket builds the features |
| C025 | A hostile price on a buy wall home vetoes the hook gate through its fixed 0.01 SOL buy | Confirmed | Low | Gate design | Fixed, `bbef8a4` ([`HOOK-68`](../../decisions.md#hook-68-the-hooks-release-gates-probe-trades-and-missing-fee-accounts)) |
| C026 | The two vetoes together block the remedy for a broken goal path (novel) | Confirmed | Low | Gate design | Closed by C003's fix; no named override added |
| C027 | `HOOK-61` omits keeper tips and the wall part's recovery | Confirmed (tips) | Info | Documentation | Not gated; spec wording |
| C030 | Sandwiches book the goal with victims' money | Not vulnerable | Info | Documentation | Spec wording |
| C033 | The fee-split floors make `HOOK-61` no floor for the fee recipient on dust trips | Not vulnerable | Info | Documentation | Spec wording |
| C034 | The goal-cost test and property tests miss the regimes where the formula could drift | Confirmed | Info | Test gap | Fixed: the goal cost test holds each cell to the spec's table as literals |
| C035 | Spec and runbook wording out of step with the code | Confirmed | Info | Documentation | Fixed in the spec, `docs/mainnet.md` and `SUITE-77` |
| C039 | Keeper runner sends `stream_rewards` while contained or omits hook accounts on `pay_rewards` | Not vulnerable | Info | Documentation | Not gated; two stale comments handed to #375 |
| C040 | "Unlocked by the goal" is a signal an insider can buy | Confirmed | Info | Economic design | Disclosure handed to #376 |
| C041 | Containment funnels every exit through the trim and keeps holders from staking | Not vulnerable | Info | Economic design | Not gated |
| C042 | The hook gate never ties the deployed buy wall's counter writes to the candidate's reads | Potential | Info | Cross-program coupling | Fixed in both gates: the buy wall half with C006, the hook half in `bbef8a4` ([`HOOK-69`](../../decisions.md#hook-69-the-hooks-release-gate-checks-a-buy-wall-homes-counter-on-real-swaps)) |
| C043 | A buy wall home with no SOL-side router fee account vetoes the hook gate | Confirmed | Info | Gate design | Fixed, `bbef8a4` (`HOOK-68`) |
| C044 | The freeze gate's recorded mints miss demo and buy wall home records | Confirmed | Low | Deploy and freeze process | Fixed, `cbeed1f` and `a64b007` (`HOOK-63` changed, [`HOOK-70`](../../decisions.md#hook-70-what-the-hooks-pre-deploy-passes-on-and-which-contained-mints-its-census-must-hold)) |
| C045 | `pre-deploy.sh` passes vacuously off devnet if the live test is renamed or moved | Confirmed | Info | Deploy and freeze process | Fixed, `bbef8a4` (`HOOK-70`) |
| C046 | A buy wall build that refuses `stream_rewards` with no stakers is refused forever | Not vulnerable | Info | Gate design (by design) | Not gated |
| C047 | The freeze gate's TS copy of the version list drifts from `KNOWN_VERSIONS` | Potential | Info | Deploy and freeze process | Fixed, `7307e60` |
| C048 | A buy wall build that refuses contained sells only conditionally escapes the gate's fixed script | Confirmed | Info | Test gap | Covered by C020's fix |
| C049 | Hook bytes change when unrelated buy wall code changes | Needs manual review | Info | Deploy and freeze process | Not gated: needs two verified builds; checked at #375's redeploy |
| C054 | The deadline is anchored at `bound_at`, so containment may be zero-length in practice | Confirmed | Info | Spec-level design | Handed to #376 (weak terms from the seed) |
| C055 | Gate test assertions and snapshot races | Not vulnerable | Info | Test gap | Not gated |
| C056 | A config already due but not unlocked fails the hook gate (novel) | Not vulnerable | Info | Test gap | Not gated |
| C057 | The buy wall gate never sends `unlock`, nor `pay_rewards` into a wallet, on a contained token | Confirmed | Info | Test gap | Not gated: the hook's tests and fuzzer cover the paths |

The 13 hypotheses cleared outright are in [Not vulnerable](#not-vulnerable).

## Medium findings

### C001: The rewards-role holder forces the unlock below the goal

What: the round trip of a wash costs exactly `HOOK-61`'s figure per lamport of fees booked, for every actor, in all 60 modelled runs; what `HOOK-61` leaves out is income.
After a day without trades, the wash's first buy spends the hoarded decay credit and the cap ratchets down by up to a day's allowance (`programs/buy-wall-amm/src/cap.rs:114-119`, `:196-213`); the sell back is priced first, then the trim retires that fall, all of it matched (`programs/buy-wall-amm/src/instructions/swap.rs:171-182`, `programs/buy-wall-amm/src/cap.rs:214-232`).
`settle` then owes `reward_share` of it to the rewards recipient (`programs/buy-wall-amm/src/payouts.rs:27-36`), `pay_rewards` pays it in tokens out of the home vault, which the hook admits (`programs/buy-wall-amm/src/instructions/pay_rewards.rs:47-78`, `programs/containment-hook/src/instructions/execute.rs:71-80`), and in the next slot the role sells those tokens into the curve and into the wall the trimmed SOL funded.
The real guard does not cut that sale: on a market that has not dipped since its last placement, `place_wall` puts the wall's top at the seed price in every run (`programs/buy-wall-amm/src/wall.rs:198-205`, `:340-367`; `programs/buy-wall-amm/src/instructions/seed.rs:232-238`).

Why it matters: `HOOK-61` publishes that anyone but the fee recipient pays 108.21% to 199.88% of the goal, [`HOOK-49`](../../decisions.md#hook-49-what-the-unlock-goal-promises) that a third party pays at least the goal, and [`HOOK-62`](../../decisions.md#hook-62-buy-wall-home-markets-in-aviary) puts those lines on Aviary's panel; all three are wrong for an on-chain role the panel does not show.
Cost per goal on a 10 SOL pool, idle a day after the seed (exact model; negative is a profit):

| Market (fee, wall split, reward share, cap floor, decay) | Goal | Outsider | Fee recipient | Rewards recipient | Both roles | Reward tokens sold for (lamports) |
| --- | --- | --- | --- | --- | --- | --- |
| Create form defaults: 1%, 50%, 15%, 20%, 20% (`HOOK-61`: 124.88% and 84.88%) | 0.1x pool | 124.68% | 84.68% | 95.88% | 55.76% | 287,949,660 |
| | 1x pool | 124.86% | 84.86% | 121.96% | 81.94% | 290,041,437 |
| 1%, 50%, 30%, 0.1%, 100% | 0.1x pool | 124.68% | 84.68% | -100.21% | -141.12% | 2,248,806,918 |
| | 1x pool | 124.86% | 84.86% | 100.48% | 60.38% | 2,437,696,658 |
| 3%, 0, 30%, 0.1%, 100% (`HOOK-61`: 108.21% and 28.21%) | 0.1x pool | 108.01% | 28.01% | -75.77% | -160.33% | 1,837,832,583 |
| | 1x pool | 108.19% | 28.19% | 85.88% | 5.33% | 2,230,598,134 |
| 1%, 100% (no fee recipient), 30%, 0.1%, 100% | 0.1x pool | 124.68% | - | -102.04% | - | 2,267,200,267 |

The outsider and the fee recipient sit 0.2 points under their cells at a 1 SOL goal only by one 2,000,000-lamport keeper tip (C027).
The rewards role alone forces the unlock below the goal up to 0.117 times `pool_sol` at the create form's defaults, 0.98 times at 1% with a 30% reward share and 2.72 times at 3%, and at a profit up to 0.115 to 0.195 times the pool at the extreme parameters (up to 0.81 times for both roles at 3%); the weak-terms warning ([`HOOK-53`](../../decisions.md#hook-53-weak-terms), a goal under a tenth of the pool) covers none of the extreme rows' profitable range above a tenth.
The sale proceeds are a fixed amount per day of credit that does not grow with the goal, so the discount fades for goals several times the pool; over the reward budget's life they are at most the sale value of `reward_share x (seeded - cap_floor)` (C008).
The value comes out of the pool's depth: in the model, holders who bought 2 SOL at the launch lose 432,328,027 lamports of their exit to the reward sale alone at 1% with a 30% reward share, and the rest of the sale comes out of the seed's permanent SOL.

The buy wall AMM's H002 sign-off still holds ([sign-offs.md](../buy-wall-amm/sign-offs.md)): the take is bounded by the creator's published budget and by one day's fall per transaction, and the model reproduces buy wall round 2's multi-day H002 figure (+0.7806 SOL against +0.776 SOL).
What it voids are the hook's premises: `HOOK-61` and the spec's "What forcing the unlock costs", `HOOK-49` for buy wall homes whose rewards role is outside the launcher's hand, and `HOOK-62`'s panel lines.
The hook's H023, H024 and H061 were accepted as Low because the panel names the recipients and the numbers are published ([sign-offs.md](sign-offs.md)); here the role is unnamed and the published numbers are wrong, hence Medium.
Not High: no value is taken beyond H002's accepted, budget-bounded residual; a third party holds the role only by the launcher's choice, a handover, a decoy market the launcher bound (C010, now refused) or collusion; an outsider holding no role pays its `HOOK-61` cell less one tip; and the profit needs a quiet day with the curve at its cap.
A market whose rewards recipient is its own stake pool cannot be washed this way while contained, since `pay_rewards` is refused (`programs/buy-wall-amm/src/instructions/pay_rewards.rs:52-57`) and the hook refuses `stream_rewards` ([`HOOK-60`](../../decisions.md#hook-60-staking-a-contained-token-waits-for-the-unlock)); its share waits for the unlock instead (C002).

Evidence: `programs/buy-wall-amm/src/cap.rs:114-119`, `:142-150`, `:196-237`; `programs/buy-wall-amm/src/payouts.rs:27-37`, `:57-67`; `programs/buy-wall-amm/src/instructions/pay_rewards.rs:47-78`; `programs/buy-wall-amm/src/wall.rs:198-205`, `:340-367`; `programs/containment-hook/src/instructions/unlock.rs:59-82`; `programs/containment-hook/src/instructions/bind.rs` (reads neither recipient); `programs/buy-wall-amm/src/instructions/set_recipient.rs:21-22`, `:66` (the role moves only by its holder's signature); `docs/spec/containment-hook.md:249-264`.
The Aviary create form starts both recipients and the seeder as the creator's wallet (`apps/terminal-web/src/products/buyWall/BuyWallCreate.tsx:182`), so the "both roles" row is the default launch.
`programs/containment-hook/tests/buy_wall_goal_cost.rs` cannot see this class: its clock never moves, so the cap never falls (Book of Knowledge's C-BOK-4).

Fix: answer 1a on #374, [`HOOK-71`](../../decisions.md#hook-71-a-buy-wall-home-markets-reward-share-goes-to-its-stake-pool).
`bind` refuses a buy wall market whose reward share is above 0 unless its rewards recipient is the market's own stake pool (`RewardShareNotStaked`), so while the token is contained `pay_rewards` is refused and the share waits as `rewards_owed`, reaching stakers after the unlock; the pool can never hand the role on.
The same fix closes C008, this finding repeated daily, and C013, the rewards role passing the share to any wallet with no trade.
`HOOK-61` and `HOOK-62` were changed with it, and the spec's "What moves while contained" says why.
The residual is C002, signed off by answer 3a.
The options put to the owner:

- 1a (recommended): `bind` refuses a buy wall market whose reward share is above 0 unless its rewards recipient is the market's own stake pool.
  The pool can never hand the role on, `pay_rewards` is refused while contained, and the share reaches stakers after the unlock.
  The residual is C002, a Low: the first staker after the unlock earns `lead / 604,800` of the backlog until others stake (10 minutes is 0.099%).
  Contained launches then choose a reward share of 0 or the stake pool.
- 1b: disclose only: `HOOK-61`, the spec's cost table and Aviary's panel (#376) add the rewards recipient's line, bounded by the sale value of the reward budget left, and C001 is re-rated Low.
- 1c: the root fix on the buy wall AMM, a one-slot lag on the cap's ratchet, H002's own listed remedy, which also closes H040 and S001 for every market; a buy wall program change needing its own review.

> **The owner's answer:** 1a, on 2026-12-10, recorded on #374 ([the answers](https://github.com/imDev2023/testing-pipeline/issues/374#issuecomment-7573692761)); a default MetalLegBob may change.

Regression tests (`programs/containment-hook/tests/sos_buy_wall_bind.rs`): `sos_c001_bind_refuses_a_buy_wall_market_whose_reward_share_goes_to_a_wallet`, `sos_c001_bind_accepts_a_buy_wall_market_whose_reward_share_goes_to_its_stake_pool`, `sos_c001_bind_accepts_a_buy_wall_market_with_no_reward_share` and `sos_c001_staked_rewards_cannot_be_paid_while_contained`.

### C003: A contained token bound to a never-seeded buy wall market vetoes every hook deploy

What: the hook's release gate gave every contained config the same fixed script and had no rule that excused a failed step.
Its first trade step is a router buy of `10^quote_decimals / 100` (0.01 SOL) on the config's home market (`programs/containment-hook/tests/release_gate.rs:1150-1169`), and nothing read the home's status.
A buy wall market waiting for its seed refuses every quote and swap with `MarketNotOpen` (`programs/buy-wall-amm/src/pricing.rs:308`), and `bind` accepts such a market by design, since `bind` needs a live mint authority and every seed refuses one, so the launch binds before the seed (`programs/containment-hook/src/instructions/bind.rs:187-249`).
So anyone who creates a buy wall market naming themselves seeder, binds a fresh contained mint to it and never seeds made the buy step fail, the live test's final assertion fail (`programs/containment-hook/tests/release_gate.rs:3012-3015`), `pre-deploy.sh` exit 1 (`programs/containment-hook/scripts/pre-deploy.sh:74-79`) and `scripts/deploy-devnet.sh` stop (`scripts/deploy-devnet.sh:179-185`).

Why it matters: nobody but the stored seeder can open the market (`programs/buy-wall-amm/src/instructions/seed.rs:56-61`) and nothing raises `fees_collected` without a swap, so the veto held until the deadline (at most 90 days, `programs/containment-hook/src/config.rs:17`) and then until someone sent `unlock`, and a new mint planted before the old deadline renewed it.
Planting cost 21,950,960 lamports of rent and fees (about 0.022 SOL), none of it recoverable, or 0.13 SOL to hold the veto for a year.
It blocked every hook upgrade through the sanctioned path, emergency fixes included (C026); no funds were at risk and mainnet is unaffected, since the hook is frozen before mainnet use.
It also arose with no attacker: an honest launcher who stops between `bind` and the seed, or the deploy-order window of C005.
The tax AMM refuses swaps before its seed the same way (`programs/tax-amm/src/pricing.rs:154`), so the route was open through tax homes on the deployed hook before #373, and no earlier finding, decision or sign-off named it.
The gate's only overrides, `HOOK_GATE_ALLOW_EMPTY` and `HOOK_GATE_ALLOW_FEWER`, cover the census, not a config's steps (`programs/containment-hook/tests/release_gate.rs:1430-1438`, `:1524-1569`).
Medium, the rating of the buy wall gate's permissionless veto H058 (CVSS 4.3, the same score).

Evidence: `programs/containment-hook/tests/release_gate.rs:1109-1169`, `:1430-1438`, `:1524-1569`, `:3012-3015`; `programs/containment-hook/src/instructions/bind.rs:187-249`; `programs/buy-wall-amm/src/pricing.rs:308`; `programs/buy-wall-amm/src/instructions/seed.rs:56-61`; `programs/containment-hook/scripts/pre-deploy.sh:74-79`; `scripts/deploy-devnet.sh:179-185`.

Fix: [`HOOK-67`](../../decisions.md#hook-67-when-a-step-of-the-hooks-release-gate-counts-against-a-candidate), in the hook's release gate, `bbef8a4`.
The gate reads the home's status through the strategy's own crate, which only the strategy's seed changes, and a home waiting for its seed skips the trade steps; the unlock steps always run, each in a fresh VM; and a buy or sell failure the deployed hook shares on the same config, with the same error starting in the same program outside the hook, is excused, while the fresh binds are never excused.
The review's first choice, seeding the waiting home in the VM as its seeder would, was not taken: `HOOK-67` records it as more code for the same coverage.

Regression tests: `sos_c003_a_buy_wall_home_waiting_for_its_seed_does_not_veto_the_gate`, `sos_c003_a_tax_home_waiting_for_its_seed_does_not_veto_the_gate`, `sos_c003_a_broken_build_still_fails_on_a_waiting_home`, `sos_c003_a_failure_both_hooks_share_outside_the_hook_is_excused` and `sos_c003_only_a_shared_failure_outside_the_hook_is_excused`.

### C004: A tax-homed contained token's CREATED buy wall sibling vetoes the buy wall AMM's #316 upgrade

What: a stranger creates, through the router's permissionless `create_market`, a buy wall market for a token still contained on a tax market, and leaves it waiting for its seed.
On every run the buy wall gate's replay seeded that market as its seeder would, keeping the containment hook because the mint names it with its unlock PDA (`programs/buy-wall-amm/gate/src/check.rs:1286-1334`, `programs/buy-wall-amm/gate/src/session.rs:49-61`).
Under devnet's deployed 0.2.1 the seed fails in the buy wall AMM with `TransferHookLive` before any transfer (at `6b53d12`, `programs/buy-wall-amm/src/instructions/seed.rs:133`, `:188-193`); under any #316 candidate it passes the seed rule (`programs/buy-wall-amm/src/instructions/seed.rs:195-202`) and the hook refuses the transfer with `TransferRefused`, since the sibling's vault is not the config's (`programs/containment-hook/src/instructions/execute.rs:71-76`).
The gate excuses a failure only for the same program and the same error (`programs/buy-wall-amm/gate/src/check.rs:568-586`, failing program per `programs/release-gate/src/errors.rs:13-20`), so the step counted, no record was written and `pre-deploy.sh` refused the deploy; the CLI's only override, `--release`, covers pricing and stake changes (`programs/release-gate/src/release.rs:23-29`).

Why it matters: it blocked exactly the deploy #375 exists for, every build of `main` from `7c55574` on, for one `create_market` of rent, renewable with a fresh tax-homed token for as long as devnet runs 0.2.1.
The planted market cannot be seeded by anyone but its seeder and has no close instruction (the buy wall AMM's H070).
Devnet on 2026-12-09 (public RPC, read only) held five buy wall market states, none CREATED, and one contained config with about 13 days to its deadline, so the veto was not planted yet and needed no launch of its own.
By blocking the buy-wall-first order it pushed the operator to the hook-first order, whose window strands honest launchers (C005).
Medium, by the buy wall AMM's calibration (H020, R2G-02): a third-party veto for rent; not High, since it never blocked an emergency fix built on the 0.2.1 seed rule, no funds were at risk, devnet only, and a host-only gate change recovers it.

Evidence: `programs/buy-wall-amm/gate/src/check.rs:568-586`, `:817-829`, `:1286-1334`; `programs/buy-wall-amm/gate/src/session.rs:49-61`; `programs/release-gate/src/errors.rs:13-20`; `programs/containment-hook/src/instructions/execute.rs:71-76`; `programs/buy-wall-amm/gate/tests/contained.rs:131-146` (no fixture held a contained token's sibling market or a 0.2.1 baseline).

Fix: [`POOL4-71`](../../decisions.md#pool4-71-the-release-gate-and-contained-tokens) changed, in the buy wall release gate, `254b75a`.
A contained market waiting for its seed is seeded with its hook kept only when its token's config records that market, and otherwise passes unseeded with nothing traded, in both replays, from state no build controls.
Excusing a candidate that fails such a seed in the hook where the deployed build failed it in the buy wall AMM was rejected: it writes one release pair into the general rule and would also excuse a seed newly sent to the wrong vault on a market bound to itself.

Regression test: `sos_c004_a_contained_tokens_sibling_market_waiting_for_its_seed_does_not_veto_the_316_upgrade` (`programs/buy-wall-amm/gate/tests/contained.rs`).

### C018: Wall starvation falls on captive holders for up to 90 days

What: `place_wall` is refused in any slot a swap ran in (`programs/buy-wall-amm/src/wall.rs:347-348`; every swap sets `guard.last_slot`, `programs/buy-wall-amm/src/guard.rs:104-116`), so anyone swapping first in every slot keeps the wall out, the buy wall AMM's R2-03, signed off as "no value leaves the market and nothing is stranded; the griefer pays per slot; the keeper lands at the top of a slot" (`docs/security/buy-wall-amm/sign-offs.md:33`).
On a market whose cap is tight each sale trims the curve and moves curve SOL into `idle_sol` (`programs/buy-wall-amm/src/cap.rs:214-233`), so with the wall starved the curve gets thinner as the price falls, and the first placement afterwards puts the whole idle pile at the bottom (`programs/buy-wall-amm/src/wall.rs:197-206`).

Why it matters: the delay the sign-off accepted is a measured loss to whoever sells during it, and containment removes the mitigations (a second venue, arbitrage) for up to 90 days, so a captive holder's only choices are to sell into the starved market or wait.
Exact model, seed of 1e15 units and 10 SOL, every buyer selling everything one sale a slot, the keeper landing every slot (A) against one placement after the sell-off (B):

| Market | A: sellers get (lamports) | B: sellers get | Holders' loss | Of A's proceeds | Griefer pays |
| --- | --- | --- | --- | --- | --- |
| 1%, wall 50%, floor 20%, decay 20%, 40 sales of 0.5 SOL (cap slack) | 19,598,817,566 | 19,250,359,930 | 348,457,636 | 1.7780% | 250,000 |
| same, 200 sales of 0.1 SOL (cap tight) | 19,584,951,173 | 14,634,865,098 | 4,950,086,075 | 25.2749% | 1,250,000 |
| 1%, wall 100%, floor 10%, decay 100%, 40 sales of 0.5 SOL | 19,640,697,420 | 15,162,586,593 | 4,478,110,827 | 22.8002% | 250,000 |
| 0.25%, wall 50%, defaults otherwise | 19,857,751,297 | 19,515,969,340 | 341,781,957 | 1.7212% | 220,000 |
| 3%, wall 50%, defaults otherwise | 18,909,749,324 | 18,545,000,303 | 364,749,021 | 1.9289% | 330,000 |

The loss is 1,100 to 17,900 times the griefer's cost (6,250 lamports a slot: a base fee and a 100,000-lamport dust buy's fees); the market keeps the difference as a wall at the bottom.
The sign-off's third premise does not hold today: the keeper runner sends with a priority fee of 0 by default and no bundle, retries 400 ms after each `SwapThisSlot`, and charges each landed refusal to a per-market daily cap of 0.01 SOL, about 2,000 refusals (`apps/keeper/src/settings.ts:92`, `:94-95`; `apps/keeper/src/runner.ts:497-499`, `:550-566`).
Potential, Medium: no attacker profit and no value leaves the market, so it is griefing, but it voids the sign-off's premise for contained home markets; confidence 7, since the model was not run in LiteSVM and the keeper's landing under competition was reasoned from its source.

Evidence: `programs/buy-wall-amm/src/wall.rs:197-206`, `:340-371`; `programs/buy-wall-amm/src/guard.rs:104-116`, `:127-139`; `programs/buy-wall-amm/src/cap.rs:214-233`; `apps/keeper/src/settings.ts:91-101`; `apps/keeper/src/runner.ts:485-503`, `:540-566`; `programs/containment-hook/src/config.rs:17`.

Fix: answer 2a on #374: accepted as a disclosed Low for contained buy wall homes ([sign-offs.md](sign-offs.md)).
It is disclosed in the spec's "The wall while contained" ([`docs/spec/containment-hook.md`](../../spec/containment-hook.md#the-wall-while-contained)), and the keeper runner's mitigation, `place_wall` sent with a priority fee and landed `SwapThisSlot` refusals not counted towards the market's daily cap, is handed to #375.
No buy wall program behaviour changed.
The options put to the owner:

- 2a (recommended): accept as a disclosed Low for contained buy wall homes, with the keeper's mitigation built in #375: `place_wall` sent with a priority fee, and `SwapThisSlot` refusals not counted towards the market's daily cap.
- 2b: change the buy wall AMM so a placement in a traded slot is allowed when capped at `min(price, floor, low_since_placement)`; this reopens the buy wall AMM's H003 back-run analysis, so it needs its own review.

> **The owner's answer:** 2a, on 2026-12-10, recorded on #374 ([the answers](https://github.com/imDev2023/testing-pipeline/issues/374#issuecomment-7573692761)); a default MetalLegBob may change.

Regression test: none in #374, since no code changed for it; the review proposed `sos_c018_a_griefed_sell_off_on_a_contained_home_loses_no_more_than_the_signed_off_bound` and, for the keeper's mitigation now handed to #375, `sos_c018_keeper_swap_this_slot_refusals_do_not_exhaust_the_market_cap` in `apps/keeper/test/`.

## Low findings

### C002: The unlocker becomes the lone first staker of the whole containment backlog

What: `HOOK-60` refuses `stake` and `stream_rewards` for the whole containment, so on a home market whose rewards recipient is its stake pool the pool is empty at the unlock and all of `rewards_owed` arrives in one `stream_rewards`.
Whoever bundles `unlock`, `stake { 1 }` and `stream_rewards` is the only staker until somebody else stakes.

Why it matters: the stream is linear over `STREAM_SECONDS` (604,800 s) and pauses while nothing is staked, so there is no lump to snipe: a lead of `d` seconds takes exactly `floor(B x d / 604,800)` of a backlog `B`, then everything is pro rata.
On the exact port a one-slot lead takes 0.000165% of the backlog, 10 minutes 0.099206%, 1 hour 0.595238% and 1 day 14.285714%, for every backlog, containment length and market parameter; the backlog itself is capped by the published reward budget (12% of the seeded supply at IMD's launch values, 29.97% at the extremes), and a day alone on a 10 SOL curve at IMD's values is about 0.17 SOL.
It stays within the buy wall AMM's S001 and S010 sign-off, which names "a lone first staker all of it" and relies on dilution, open from the unlock slot on; what containment voids is S011's premise that entry is open at every slot, since the forcer of the goal chooses the unlock moment and nothing tells holders that a week's stream of the whole containment's reward share starts there.

Evidence: `programs/buy-wall-amm/src/staking.rs:100-110`, `:117-157`, `:136-140` (the pause); `programs/buy-wall-amm/src/instructions/stream_rewards.rs:70-100`; `programs/containment-hook/src/instructions/unlock.rs:84-113`; `docs/spec/containment-hook.md:244` ("until the unlock, when the stream carries it on").

Fix: signed off by answer 3a on 2026-12-10 ([sign-offs.md](sign-offs.md)): a disclosure in the spec ("What moves while contained"), and #376's panel offers unlock-and-stake in one transaction to any holder, so the lead is not left to bundlers.
Since answer 1a (`HOOK-71`) every contained buy wall market with a reward share is in this state; it is C001's residual.

Regression test: none; the review proposed `sos_c002_the_containment_backlog_streams_over_a_week_from_the_first_stake_after_the_unlock`.

### C005: The deploy order of hook 0.2.0 and buy wall 0.2.2

What: nothing ordered the two deploys (`scripts/deploy-devnet.sh` deploys one program per call), #375 and the #373 handoff said either order works, and neither gate tested its candidate beside the partner devnet would run: the buy wall gate's own contained market ran this tree's hook unless a bound buy wall home existed (`programs/buy-wall-amm/gate/src/hook.rs:62-98`), and the hook gate's fresh buy wall launch ran the harness's buy wall build unless a config's home ran on the buy wall AMM (`programs/containment-hook/scripts/gate_snapshot.py:318-340`, `:380-395`; `programs/containment-hook/tests/release_gate.rs:409-423`, `:1655-1668`).

Why it matters: in the hook-first order the hook gate passed hook 0.2.0 against the tree's buy wall 0.2.2 while devnet kept 0.2.1, whose seed refuses the containment hook with `TransferHookLive` (at `6b53d12`, `programs/buy-wall-amm/src/instructions/seed.rs:133`, `:188-193`).
A launcher following the spec binds and revokes in separate steps (`docs/spec/containment-hook.md:273-275`), then cannot seed; the supply sits in its wallet, movable only into the home vault the live seed refuses, until the buy wall upgrade or the deadline, and that home then vetoes the hook gate (C003).
Low alone, since it needs the hook-first order and a launcher using other tooling than ours; Medium with C004, which blocked the safe buy-wall-first order, so the window had no end the operator controlled.

Evidence: `scripts/deploy-devnet.sh`; `programs/buy-wall-amm/gate/src/hook.rs:26-122`; `programs/containment-hook/tests/release_gate.rs:364-371`, `:409-423`, `:1651-1680`; `deployments/release-gate/buy-wall-amm/devnet.json`.

Fix: [`HOOK-64`](../../decisions.md#hook-64-the-hooks-release-gate-on-buy-wall-home-markets) changed, `bbef8a4`: the hook gate's fresh buy wall launch always runs on devnet's deployed buy wall AMM, which the snapshot dumps whenever it is deployed, and the gate refuses to run on devnet without it, so the buy wall AMM must deploy first and a hook deployed first is refused.
The launch's revocation and seed in one transaction, so a refused seed reverts the revocation, is handed to #375.

Regression tests: `sos_c005_pre_deploy_gives_the_gate_the_clusters_buy_wall_amm`, `sos_c005_gate_snapshot_dumps_the_buy_wall_amm_without_a_home`, `sos_c005_the_live_gate_on_devnet_needs_devnets_buy_wall_amm` and `sos_c005_the_hook_gate_refuses_a_hook_whose_buy_wall_launch_devnets_buy_wall_refuses`.

### C006: A buy wall build that changes what `fees_collected` counts passes both release gates

What: neither release gate checked what a buy wall swap adds to `fees_collected`: the buy wall gate compared quotes, amounts and step outcomes but never read the counter, the hook gate wrote the counter by hand through the buy wall crate's `MarketState`, testing the hook's reader rather than the buy wall's writer, and the hook's layout guard notices only a new layout version.

Why it matters: a buy wall release that changed the counter's meaning would change what every buy wall home's goal means.
What stopped an accidental change was CI's required `gate` job ([`BAR-34`](../../decisions.md#bar-34-cis-required-check)), whose ledger invariant, Kani proof of `Counters::after`, trading tests and the hook's goal-cost test each catch it; only a deliberate change that also edits those tests gets past, the trusted-key class the hook's H018 (signed off, answer 7a) and the buy wall AMM's H034 accepted.
Potential, Low: our own release is needed, the undercount direction is fail-safe (the deadline still unlocks), and the class ends at the freeze; a new instruction calling `set_counters` would not be in the fuzzer's action set.

Evidence: `programs/buy-wall-amm/src/books.rs:118-133`; `programs/buy-wall-amm/src/instructions/swap.rs:200-203`; `programs/containment-hook/tests/release_gate.rs:878-893`; `programs/containment-hook/src/buy_wall_market.rs:18-23`; `scripts/deploy-devnet.sh:135-150`.

Fix: [`POOL4-72`](../../decisions.md#pool4-72-the-release-gate-checks-the-swap-counters), `254b75a`: on every market the buy wall gate checks that each swap that passed grew `fees_collected` by exactly its fee and `swap_count` by 1, and that no other step moved either, in a step never excused and never recorded in a baseline.

Regression tests: `sos_c006_*`, three counting test builds.

### C007: Build-time designer and suite shares move the forcing cost of already-bound tokens

What: the designer and suite shares are build-time constants applied at every swap, not stored per market, so a buy wall upgrade that lowers them lowers what the fee recipient pays to force the unlock of every token already bound; the spec said the cost "is fixed when the token is bound" (`docs/spec/containment-hook.md:263`) and `HOOK-61` "fixed at creation since the fee and split never change".

Why it matters: at a 3% fee with no wall split the fee recipient's cost falls from 66689/236400 (28.21%) of the goal to 19409/236400 (8.21%) with both shares at 0, and at 0.25% from 119.88% to 99.88%, which also falsifies "at the lowest fee even the fee recipient pays more than the goal".
The outsider's cost has no share term and is identical under every share, so the protection that matters holds; what breaks is a disclosed figure for the one party who can already undo its own protection.
Low: our own share-lowering release is needed, before the freeze.

Evidence: `programs/buy-wall-amm/src/books.rs:28-52`; `docs/spec/containment-hook.md:263`; `docs/decisions.md:6748`.

Fix: a compile-time pin of the designer and suite shares in `programs/containment-hook/src/buy_wall_market.rs`, so a buy wall build that changes them fails the hook's build until the cost is reviewed with it; the spec and `HOOK-61` corrected, and the outsider floor stated (a trader holding neither recipient role pays at least the goal, whatever the shares and Pipeline's fee).

Regression test: the compile-time assertion.

### C008: Repeated daily, the rewards key's wash pays for goals several times the pool

What: C001 repeated each day over the reward budget's life: each day's wash collects that day's reward share, and each day's sale drains the wall it sells into, so later days fetch less.

Why it matters: it adds no mechanism but sets the bound C001's disclosure must state, the sale value of the whole budget `reward_share x (seeded - cap_floor)` (`programs/buy-wall-amm/src/payouts.rs:57-67`), about 0.107 times `pool_sol` at the create form's defaults and about 0.23 times at a 30% reward share.
At the defaults the reward tokens fetch 1,066,472,838 lamports over 4 days against one day's 0.29 SOL, 3.7 times; at a 30% reward share 2,250,751,215 to 2,314,657,308 lamports over 10 days, no more than the same budget drawn in one day at a 100% decay.
Goals several times the pool are forced below the goal only at a 3% fee with a 30% reward share (up to 2.7 times, as in C001's single day); at the defaults up to 0.43 times.

Evidence: `programs/buy-wall-amm/src/payouts.rs:57-67`; `programs/buy-wall-amm/src/cap.rs:114-119`.

Fix: closed by C001's fix (answer 1a, `HOOK-71`): no wallet holds a contained buy wall market's rewards role, so no day's wash pays anyone a reward share to sell while the token is contained.

### C010: A decoy CREATED buy wall market is bound for good, with an attacker's recipients

What: anyone can create a buy wall market for any mint, naming any seeder, recipients, fee, split and reward share (`programs/buy-wall-amm/src/instructions/init_market.rs:63-99`, `:171-191`), and `bind` read none of them nor the router's `created_by` (`programs/containment-hook/src/instructions/bind.rs:188-249`).
So a launcher whose tooling picked "the CREATED buy wall market for my mint where I am the seeder" bound the attacker's market for good, and the buy wall seed, which takes amounts only, would seed it without noticing (`programs/buy-wall-amm/src/instructions/seed.rs:47-108`).

Why it matters: the attacker then receives `0.8 x (1 - w)` of every fee (24,000,000 lamports of each 1 SOL buy at 3% with no wall split), the reward share of every trim, and the fee recipient's discount on forcing the unlock (28.21% of the goal at 3%), for the token's whole life, and the launcher cannot rebind.
Potential, Low (likelihood Low, impact Medium): no tool at `da6033e` binds a market it did not create, and both planned tools create the market in the flow that binds it; the class of the buy wall AMM's signed-off H025, which containment moves from the seed to `bind`, where it is irreversible.

Evidence: `programs/buy-wall-amm/src/instructions/init_market.rs:63-99`, `:171-191`; `programs/buy-wall-amm/src/params.rs:43-70`; `programs/containment-hook/src/instructions/bind.rs:188-249`; `programs/containment-hook/src/instructions/execute.rs:67-72`.

Fix: [`HOOK-66`](../../decisions.md#hook-66-only-a-market-the-launchers-keys-created-is-bound): `bind` refuses a `Market` the router records as created by a key that signed `bind` neither as the mint authority nor as the payer (`MarketNotCreatedByBinder`), on either strategy.

Regression tests: `sos_c010_bind_refuses_a_buy_wall_market_another_key_created`, `sos_c010_bind_accepts_a_market_its_payer_created`, `sos_c010_a_payer_who_did_not_create_the_market_does_not_help` and `sos_c010_a_tax_market_another_key_created_is_refused`.

### C012: A bound home market that never opens freezes pre-revocation holders until the deadline

What: `bind` binds a CREATED buy wall market without reading its status or seeder, only the stored seeder can open it (`programs/buy-wall-amm/src/instructions/seed.rs:56-61`), and holders who got supply by `mint_to` before the revocation can move their tokens only into the bound vault or fee account as uncredited donations (`programs/containment-hook/src/instructions/execute.rs:67-72`).

Why it matters: if the seeder never seeds, those holders are frozen until the deadline, at most 90 days after binding, when anyone unlocks and the token is free; no value is lost on-chain and only the launcher or its tooling can cause it.
It is not new with buy wall homes (`bind` accepts a CREATED tax market the same way); what they add is a market with no terms hash at the seed and a seeder anyone can set at creation (C010, now refused by `HOOK-66`).

Evidence: `programs/containment-hook/src/instructions/bind.rs:232-235`; `programs/buy-wall-amm/src/pricing.rs:308`; `programs/containment-hook/src/terms.rs:60-73`.

Fix: signed off by answer 3a on 2026-12-10 ([sign-offs.md](sign-offs.md)): by design, bounded by the deadline, and disclosed in the spec ("Unlock deadline"); #376's panel says a bound home is "not open yet".

Regression test: none; the review proposed `sos_c012_a_bound_home_that_is_never_seeded_unlocks_at_its_deadline`.

### C013: The rewards role moves contained tokens between wallets with no trade

What: a rewards recipient A can hand its role to B (`programs/buy-wall-amm/src/instructions/set_recipient.rs:27-77`); `rewards_owed` stays with the role, and anyone's `pay_rewards` pays it from the home vault into B's associated token account (`programs/buy-wall-amm/src/instructions/pay_rewards.rs:47-87`), which the hook admits (`programs/containment-hook/src/instructions/execute.rs:71-76`).
Repeated, the role is an off-chain-priced sale or an airdrop channel for the market's reward share for the whole containment, with no buy and no fee booked.

Why it matters: containment's invariant 1 holds, no holder can move its own balance this way, the amount is at most the published budget, and the units can only be sold back into the home market.
What breaks is the premise of the hook's H003 sign-off, "Every unit in such a structure came in by a taxed buy and leaves only by a taxed sell" (`docs/spec/containment-hook.md:121`), which reward units, paid out of the vault with no buy, do not meet.

Evidence: `programs/buy-wall-amm/src/instructions/set_recipient.rs:27-77`; `programs/buy-wall-amm/src/instructions/pay_rewards.rs:47-87`; `programs/containment-hook/src/instructions/execute.rs:71-76`; `docs/spec/containment-hook.md:106`, `:121`.

Fix: closed by C001's fix (answer 1a, `HOOK-71`), not signed off as first proposed: a contained buy wall market's rewards recipient is its own stake pool or its reward share is 0, the pool can never hand the role on, since a handover needs the recipient's signature, and `pay_rewards` is refused while the token is contained.
So no reward unit leaves the vault with no trade before the unlock, and the hook's H003 premise, that every unit in such a structure came in by a taxed buy, holds again; the spec's restated H003 disclosure was withdrawn with the fix.

Regression test: covered by `sos_c001_bind_refuses_a_buy_wall_market_whose_reward_share_goes_to_a_wallet` and `sos_c001_staked_rewards_cannot_be_paid_while_contained` (`programs/containment-hook/tests/sos_buy_wall_bind.rs`).

### C016: A field appended into the reserve at layout version 1 changes the counter's meaning past the hook's guard

What: the hook's guard tied only `LAYOUT_VERSION` and `DEPLOYED_LAYOUT_VERSIONS` to `[1]` (`programs/containment-hook/src/buy_wall_market.rs:18-23`); appending a field into `reserve` at version 1 keeps the size at 1,024 bytes, and the const assert, `whole()` and the Kani proof all still pass.

Why it matters: a release could add, say, a per-market fee mode at version 1, and new markets that set it could be bound with a `fees_collected` the hook was never reviewed against; markets already bound are protected by the buy wall AMM's rule that a zeroed new field means the old behaviour (`programs/buy-wall-amm/src/state.rs:12-14`), since no instruction writes `reserve`.
Potential, Low: our own release, new binds only.

Evidence: `programs/containment-hook/src/buy_wall_market.rs:18-23`; `programs/buy-wall-amm/gate/src/stranding.rs:29-33`, `:142-161` (the only append test build bumps the version); `docs/spec/pool4-for-solana.md:721`.

Fix: a compile-time pin of `RESERVE_LEN == 273` in the hook ([`HOOK-59`](../../decisions.md#hook-59-a-buy-wall-home-markets-state-the-hook-cannot-read) changed), so any append, at whatever version, fails the hook's build until the hook is reviewed against it.

Regression test: the compile-time assertion.

### C019: Wall relocation with no dip-buying bots for a contained token

What: the buy wall AMM's R2-02 was re-rated from Medium to Low on the premise that bots buying dips within the slot make it Low by themselves (`docs/security/buy-wall-amm/sign-offs.md:10`, `:20`); a contained token has no such bots by construction: no second venue to arbitrage against, Pipeline's hosted swap API refuses hooked input mints (`fixtures/pipeline/docs/API.md:152`), and a hooked buy fits only from a transaction's own instruction or one program (`fixtures/pipeline/docs/CPI-GUIDE.md:155-190`).
So a holder selling as a slot's last swap always gets the floor dropped to the low at the next slot's first update, places the wall there itself and buys back (`programs/buy-wall-amm/src/guard.rs:127-139`, `programs/buy-wall-amm/src/wall.rs:340-371`).

Why it matters: the relocation is reliable on a contained market, but in every modelled run it does not pay: the attacker ends with fewer tokens worth about as much as the later sellers lose, 0.02% to 1.08% of their proceeds.
So it stays Low, on a different ground than the one signed off.

Evidence: `programs/buy-wall-amm/src/guard.rs:104-139`; `programs/buy-wall-amm/src/wall.rs:197-206`, `:247-249`, `:340-371`.

Fix: signed off by answer 3a on 2026-12-10 ([sign-offs.md](sign-offs.md)): R2-02's premise (dip-buying bots) restated for contained tokens, the loss bounded at 0.02% to 1.08% of later sellers' proceeds, and disclosed in the spec's "The wall while contained".

Regression test: none; the review proposed `sos_c019_relocating_a_contained_home_markets_wall_never_pays`.

### C020: The hook fuzzer cannot see a build that refuses both the quote and the swap of a contained sale

What: invariant 5, `every_holder_can_sell_into_the_home_market`, skipped a holder whenever the buy wall AMM's quote of its sale was refused for any reason (`programs/containment-hook/tests/buy_wall_support/fuzz.rs:1886`), though its doc limits the skip to the buy wall AMM's own reasons (`:1862-1866`), and `each_quote_is_its_swap` accepted any refused quote paired with a refused swap (`:1732`).

Why it matters: a buy wall tree change that refuses contained sales by size or by holder, refusing the quote too, broke no invariant of the hook's fuzzer and was caught by nothing else, since every other sell in the tests and gates is one fixed amount; a wholesale refusal was caught elsewhere.
Low: it needs our own reviewed change, and containment ends at the deadline.

Evidence: `programs/containment-hook/tests/buy_wall_support/fuzz.rs:1724-1736`, `:1862-1900`; `programs/containment-hook/tests/fuzz.rs:331-349`; `programs/buy-wall-amm/tests/common/exit.rs:30-60` (the buy wall AMM's own narrow rule, on markets with no containment hook).

Fix: [`HOOK-65`](../../decisions.md#hook-65-the-invariant-fuzzer-on-buy-wall-home-markets) changed, `a37033f`: the exit invariant and `each_quote_is_its_swap` accept a refused contained sale only for the buy wall AMM's own reasons (`ZeroOutput`, or `PriceBoundReached` with its exit rule holding), shown catching a world that refuses large contained sales.

Regression tests: `sos_c020_*`.

### C023: The freeze gate freezes three individually recorded builds never gated as a pair

What: the freeze gate held each program to its own recorded hash and refused a mix of frozen and upgradeable (`programs/containment-hook/scripts/freeze-gate.ts:207-212`, `:371-383`; `programs/containment-hook/scripts/freeze.ts:386-395`), but did not check that the three hashes were ever tested together, nor that the ids compiled into each build name the other two.
The evidence existed and was ignored: the hook gate's report names the hook, tax AMM and buy wall AMM builds it ran (`programs/containment-hook/tests/release_gate.rs:2990-2999`), and the buy wall gate's record names its contained hook (`programs/buy-wall-amm/gate/src/cli.rs:352-355`).
`docs/mainnet.md:73`, `:79` and `:198` and `SUITE-77` still described the old pairing, against `HOOK-51` as changed on 2026-12-09.

Why it matters: a freeze cannot be undone, and its failure modes include a frozen hook that can never bind a buy wall home or a frozen buy wall build whose `fees_collected` no gate compared with what the frozen hook reads.
Low now, since the precondition is an operator mistake and the freeze is refused on devnet; it had to be fixed before the mainnet freeze.

Evidence: `programs/containment-hook/scripts/freeze-gate.ts:207-212`, `:371-383`, `:484-489`; `programs/containment-hook/scripts/freeze.ts:386-395`, `:483-487`; `programs/containment-hook/tests/release_gate.rs:1356-1385`, `:2990-2999`; `programs/tax-amm/src/config.rs:39`.

Fix: `HOOK-63` changed, `d626864`: with `--freeze` the gate refuses unless the three builds were tested together (the hook gate's passing report ran them, and the buy wall gate's newest record of that build naming a contained hook names this hook) and each ELF names the others' ids; `docs/mainnet.md` and `SUITE-77` corrected.

Regression tests: `sos_c023 *` (TypeScript).

### C024: Mainnet features of the strategies are not forwarded through the hook's dependencies

What: the hook depends on both strategy crates through workspace entries that enable only `no-entrypoint` (`programs/Cargo.toml:43`, `:45`) and has no cluster feature of its own (`programs/containment-hook/Cargo.toml:13-22`), yet it compiles in the tax AMM's id and `QUOTE_MINTS` (devnet USDC, `programs/tax-amm/src/config.rs:54-58`) and the buy wall AMM's id.

Why it matters: once `SUITE-75` adds `mainnet` features to the strategies, a mainnet hook that does not forward them keeps devnet USDC in its exemption list, so `check_quote_mint` would refuse mainnet USDC with `QuoteMintHasAuthority` and no USDC-quoted tax market could ever be a home once the hook is frozen; fail-closed, not an escape.
Potential and latent, Low: neither strategy has a cluster feature yet, so today a hook build compiles exactly what the strategies do.

Evidence: `programs/Cargo.toml:43`, `:45`; `programs/containment-hook/Cargo.toml:13-22`, `:32-35`; `programs/containment-hook/src/instructions/bind.rs:171`; `docs/mainnet.md:78`, `:233`.

Fix: in the plan: `docs/mainnet.md` says the hook's `mainnet` feature forwards both strategies', and the freeze gate's id check (C023) would catch a miss; signed off by answer 3a on 2026-12-10 until the mainnet ticket builds the features ([sign-offs.md](sign-offs.md)).

### C025: A hostile price on a buy wall home vetoes the hook gate through its fixed 0.01 SOL buy

What: the gate's buy was a fixed 10,000,000 lamports and its sell `bought / 2` (`programs/containment-hook/tests/release_gate.rs:1151-1152`, `:1207`); at about 4.8 to 5.0 million lamports per base unit or more the buy delivers at most one unit, and either the buy or the sell of zero is refused (`programs/buy-wall-amm/src/pricing.rs:201-203`, `:259-261`).

Why it matters: the seed's bounds do not prevent such a price (the cheapest such seed is 455 token units against 2.198 SOL at a 3% fee and a 100% cap floor, `programs/buy-wall-amm/src/opening.rs:147-176`), so a planter vetoes the gate as in C003 at about a hundred times the capital, most of it recoverable, and an unusual honest launch can trip it.
Low: C003 is cheaper, but this route survives a status fix.

Evidence: `programs/containment-hook/tests/release_gate.rs:1151-1152`, `:1207`; `programs/buy-wall-amm/src/pricing.rs:201-203`, `:259-261`; `programs/buy-wall-amm/src/opening.rs:147-176`.

Fix: [`HOOK-68`](../../decisions.md#hook-68-the-hooks-release-gates-probe-trades-and-missing-fee-accounts), `bbef8a4`: the probe buy doubles from 0.01 of the quote mint, at most 64 times, until the strategy quotes at least two units kept, and the sell is half of it and at least one unit.

Regression test: `sos_c025_a_home_priced_above_the_gates_buy_still_trades`.

### C026: The two vetoes together block the remedy for a broken goal path (novel)

What: if the goal path broke on buy wall homes, the remedy is a redeploy; the hook's sanctioned path runs `pre-deploy.sh` and stops on any failure (`scripts/deploy-devnet.sh:179-185`), whose only overrides cover the census, and the buy wall's needs a passing record, which C004 could withhold from every #316 candidate.
Neither the spec nor `docs/toolchain.md` said what the operator does when a gate is vetoed by planted state, and deploying by hand is forbidden by [`HOOK-46`](../../decisions.md#hook-46-the-frozen-config-layout-and-the-hooks-release-gate) and the upgrade policy.

Why it matters: a planted veto blocked every remedy through the only sanctioned path, emergency fixes included; the harm is bounded, since every contained token still unlocks at its own deadline through a path that needs no counter (`programs/containment-hook/src/instructions/unlock.rs:61-74`).
Low on its own; the availability impact is counted in C003.

Evidence: `programs/containment-hook/tests/release_gate.rs:1430-1438`, `:1524-1569`; `programs/containment-hook/scripts/pre-deploy.sh:23-27`; `programs/buy-wall-amm/scripts/pre-deploy.sh:31-40`; `docs/spec/containment-hook.md:398`.

Fix: closed by C003's fix: the relative rule excuses shared failures outside the hook; no named override was added (an alternative `HOOK-67` records).

### C044: The freeze gate's recorded mints miss demo and buy wall home records

What: on devnet the freeze gate built its list of mints that must still have configs from `deployments/devnet-demo-containment-hook.json`, the hook gate's fixture and the hook gate's report (`programs/containment-hook/scripts/freeze-gate.ts:466-491`), and `pre-deploy.sh` overwrote that report at every gated deploy (`programs/containment-hook/scripts/pre-deploy.sh:81-83`).
Six contained mints recorded in `deployments/devnet-demo-containment-hook-0.1.1.json` and `deployments/devnet-demo-containment-hook-aviary.json` were outside every source it read, and the hook gate's own records check had the same blind spot (`programs/containment-hook/tests/release_gate.rs:1399-1413`, `:1554`).

Why it matters: the check exists to catch a hostile pre-freeze hook build that closed configs (the hook's R2-B), and the gate's claim, "every contained mint ever recorded", was false on devnet; the first buy wall home demo would also be recorded under a name neither reader knew.
Low: the build must come from the trusted key through the hook gate, and at the mainnet freeze only our own demo configs exist.

Evidence: `programs/containment-hook/scripts/freeze-gate.ts:466-491`; `programs/containment-hook/scripts/pre-deploy.sh:81-83`; `programs/containment-hook/tests/release_gate.rs:1399-1413`.

Fix: in the freeze gate, `cbeed1f`, and the hook gate, `a64b007`: both read every contained mint any devnet record under `deployments/` names, whatever the record is called, and `pre-deploy.sh` keeps each passing census report under its slot and candidate hash (`HOOK-63` changed, `HOOK-70`).

Regression tests: `sos_c044 *` (freeze gate), `sos_c044_the_gate_holds_devnet_to_every_recorded_contained_mint`, `sos_c044_a_record_of_any_name_naming_a_contained_mint_is_read` and `sos_c044_pre_deploy_keeps_each_census_report`.

## Info findings

- **C009** (novel): tiny arrivals cannot shorten a large backlog's stream, since the weighted window `max(1, floor((unreleased x left + amount x 604,800) / (unreleased + amount)))` is never below `left` (`programs/buy-wall-amm/src/staking.rs:117-126`); a lone 1-unit staker of a 10^12-unit backlog with 8 arrivals a second for an hour gains at most 856,816 units (0.000086%), the arrivals' own fair share.
  Not vulnerable; not gated.
- **C011**: `docs/spec/containment-hook.md:275` and `programs/containment-hook/tests/buy_wall_support/mod.rs:237-240` stated a buy wall launch path that `programs/containment-hook/scripts/launch.ts` does not build (it launches tax homes only); #375 plans it.
  Fixed in the spec, which now says the launch script is to gain it in #375.
- **C014**: creation applies no own-address list to recipients, and the handover list misses the router's fee authority and the hook's PDAs, so a creator can name a recipient whose account is the hook's allowed fee account (the hook's signed-off H012 channel) or one no key signs for; only the role holder's own income is affected and containment holds.
  Not gated: self-harm only; noted for a later buy wall release.
- **C015**: under the pinned router the `Market`'s mints and vaults are exactly the buy wall state's own, written once (`programs/buy-wall-amm/src/instructions/market_info.rs:19-27`, `programs/buy-wall-amm/src/instructions/init_market.rs:177-181`), so `bind`'s trust in them could fail only through a router change or our own build; a divergence would be a wallet-to-wallet route.
  Hardened: `bind` compares the buy wall state's signer, mints and token vault with the `Market` (`HOOK-57` changed); `sos_c015_bind_refuses_a_buy_wall_market_state_that_disagrees_with_the_market`.
- **C017**: `stream_rewards` is refused while contained only because the stake vault lacks `ImmutableOwner` (`programs/buy-wall-amm/src/vaults.rs:39-69`); a build that added it would fail the buy wall gate, the hook's LiteSVM test and the hook's fuzzer, and even deployed would lose nothing, the rewards sitting paused until the unlock.
  Not vulnerable; not gated.
- **C027**: `place_wall` tips its caller up to 2,000,000 lamports (`programs/buy-wall-amm/src/wall.rs:209-212`), which returns at most `0.8 x w x r` of the fees booked on a multi-slot wash (2.4% at a 3% fee with everything to the wall); nobody reaches the goal's line from below by tips (the best outsider case is 105.83%), and the wall part is not recovered by a washer whose inventory was bought after the last placement.
  Not gated; spec wording ("the wall's part is never returned" omits the tip).
- **C030**: a sandwich's legs book fees towards the goal out of the victim's slippage, at 0.0003 to 0.19 SOL a sandwich on a 10 SOL pool, while the victim's own trade books 0.8 to 28 times as much; generic MEV, the class of the hook's signed-off H065.
  Not vulnerable; spec wording (`HOOK-49` holds read as "from its own capital").
- **C033**: the split's floors put the fee recipient's part of a fee in `[0.8(1 - w) fee, 0.8(1 - w) fee + 3)` (`programs/buy-wall-amm/src/books.rs:40-52`), so on round trips of a few hundred lamports it books fees below its `HOOK-61` cell before transaction fees (16.67% against 28.21% at 3%), but beating its cell needs at least 4,588 swaps in one transaction once the signature fee is counted (Book of Knowledge's C-BOK-1).
  Not vulnerable; spec wording (the formula holds for fees large against a lamport).
- **C034**: `programs/containment-hook/tests/buy_wall_goal_cost.rs` kept the clock still, placed no wall, compared in `f64` within 10 lamports a trip and read the shares from the crate, so it asserted no spec figure and would follow a share change (C007).
  Fixed: the goal cost test holds each cell to the spec's table as literals.
- **C035**: five sentences out of step with the code: fees as "a fixed proportion" of SOL volume (`docs/spec/containment-hook.md:212`), invariant 4 naming only the tax collected (`:435`), the freeze order in `docs/mainnet.md:79` and `:198`, `docs/spec/keeper-runner.md:74` and `packages/keeper-jobs/buy-wall-amm.ts:11-13` saying a buy wall token never has a live hook, and the backlog sentence at `:244` (C002).
  Fixed in the spec, `docs/mainnet.md` and `SUITE-77`; the keeper lines are C039's.
- **C039**: #375 lists the keeper runner's contained behaviour (hook accounts on `pay_rewards`, no `stream_rewards`) as a deliverable, and the runner parks only the refused job on that market (`docs/spec/keeper-runner.md:85-91`), so one refusal never starves another.
  Not vulnerable; two stale comments handed to #375.
- **C040**: `unlock` logs "Unlocked by the goal" whenever the counter reached the goal (`programs/containment-hook/src/instructions/unlock.rs:75-80`), and nothing on the specified panel separates a one-transaction wash from demand; C001 makes the signal cheaper and buyable by a role the panel did not name.
  Disclosure handed to #376.
- **C041**: containment routes every exit through the home market and its trim, but the reward share's total, rate and recipient are unchanged: at most the published budget, one day's fall per transaction.
  Not vulnerable; not gated.
- **C042**: the hook gate wrote and read `fees_collected` through the tree crate and never compared the counter around its real swaps (`programs/containment-hook/tests/release_gate.rs:878-893`, `:1145-1218`); offsets are covered by the Kani proof and `tests/layout.rs`, but a deployed build that writes a different amount or was not built from a green tree would pass.
  Fixed in both gates: the buy wall half with C006, the hook half in `bbef8a4` (`sos_c042_the_gate_checks_a_real_swaps_fee_delta`, `HOOK-69`).
- **C043**: a buy wall home whose wrapped SOL router fee account does not exist fails the gate's buy (`fixtures/pipeline/programs/pipeline/src/lib.rs:913-939`); anyone cures it with `init_fee_account` for 2,039,280 lamports, which the buy wall gate does in its replay and the hook gate did not.
  Fixed, `bbef8a4`: missing fee accounts are created in the VM (`sos_c043_a_home_without_its_sol_fee_account_still_trades_in_the_gate`, `HOOK-68`).
- **C045**: `pre-deploy.sh` runs the live gate by bare name with `--exact` (`programs/containment-hook/scripts/pre-deploy.sh:72-79`), so a renamed or moved test runs zero tests and exits 0; on devnet the missing report still stopped the deploy, off devnet a local rehearsal printed "the release gate passed".
  Fixed, `bbef8a4`: pre-deploy requires a passed report (`sos_c045_pre_deploy_refuses_when_the_live_gate_writes_no_report`, `HOOK-70`).
- **C046**: the buy wall gate requires `stream_rewards` on a contained market to be refused by the hook with `DestinationOwnerCanChange` (`programs/buy-wall-amm/gate/src/check.rs:867-873`), so a build that added a "nothing staked" guard is refused until the same pull request updates the expectation; that is the gate's design, and no third party can trigger it.
  Not vulnerable; not gated.
- **C047**: the freeze gate kept its own copy of the buy wall layout versions (`programs/containment-hook/scripts/freeze.ts:146-147`), which no test compared with the hook's `KNOWN_VERSIONS`.
  Fixed, `7307e60`: a TypeScript test holds the list to `KNOWN_VERSIONS`.
- **C048**: neither gate has a randomised or size-swept sell, so a build that refuses contained sells only conditionally passes the gates; the hook fuzzer, which randomises, skipped such refusals when the quote refused too (C020).
  Covered by C020's fix (state-keyed refusals).
- **C049**: whether a buy-wall-only change moves the hook's bytes could not be settled by reading; source edits look inert, a crate version bump is open, and the cost would be churn, not funds (confidence 4).
  Settled at #375's redeploy with two more verified builds of the hook from throwaway commits off `9918d59`: a buy wall AMM log line changed alone left the hook's hash at `fe0e8d1e…`, and the buy wall AMM's crate version moved to 0.2.3 as well made it `dd803fe6…`; so every buy wall AMM release changes the hook's verified bytes, which are rebuilt and verified with it (`docs/toolchain.md`, "Containment hook").
  Needs manual review; not gated: needs two verified builds, checked at #375's redeploy.
- **C054**: the deadline counts from `bound_at`, not the seed (`programs/containment-hook/src/instructions/bind.rs:66-73`, `:90-92`), so a launcher who binds with a deadline of 7 days and a second and seeds 7 days later shows a fresh market with about one second of containment and no weak-terms warning (`apps/terminal-api/src/products/containment/read.ts:94`); the hook's accepted H049 class, the same for tax homes.
  Handed to #376 (weak terms from the seed).
- **C055**: one buy wall gate test assertion passes on any detail containing the digit 6 (`programs/buy-wall-amm/gate/tests/contained.rs:225-229`), and an `unlock` landing mid-snapshot gives a stale copy that can only make a step fail.
  Not vulnerable; not gated.
- **C056**: a config washed to its goal and left, or past its deadline and not unlocked, passes every step of the hook gate (`programs/containment-hook/tests/release_gate.rs:1278-1352`); only a pinning test is missing.
  Not vulnerable; not gated.
- **C057**: the buy wall gate's own contained market streams to its stake pool, so it never sends `pay_rewards` into a wallet on a contained token, and neither replay sends `unlock` (`programs/buy-wall-amm/gate/src/synthetic.rs:344-345`, `programs/buy-wall-amm/gate/src/keeper.rs:109-114`); the hook crate's tests and fuzzer run both on the tree build.
  Not gated: the hook's tests and fuzzer cover the paths.

## Not vulnerable

The 13 hypotheses investigated and cleared outright, with what protects each.

| ID | Hypothesis | Why it holds |
| --- | --- | --- |
| C021 | Seeding a non-home buy wall market with tokens out of an allowed account | Another market's vault is never the home's vault or fee account, and both allowed accounts are owned by PDAs that sign only inside fixed instructions of their own programs; the seed is refused `TransferRefused` and nothing moves |
| C022 | Vault surplus (integrator fee, the hook's H013 sells, donations) turned into credit or rewards | The token vault's balance is read only by the swap's `credited_input`, capped at `amount_sent`, and no transfer fee is admitted, so surplus is never credited, retired or paid out; it stays as the payer's donation |
| C028 | Bind after seed with a live mint authority | The seed refuses a live mint authority `bind` needs, and a mint hooked to the containment hook cannot move a token before `bind`; the reverse order rests on the buy wall seed rule, tested in its suite and frozen with the hook |
| C029 | A tax AMM change to `check_transfer_hook` widens the buy wall seed rule | The buy wall AMM's own unit, integration and fuzzer tests pin the rule on every PR; the residual is a missing comment in `mint_levers.rs` |
| C031 | `unlock` re-derives the strategy from the market state's current owner | No instruction of either strategy closes, resizes or reassigns a market state, only the trusted key could add one, and no build can after the freeze; defence in depth was recommended |
| C032 | Feature unification flips the hook's buy wall program id | No manifest enables `test-designer-recipient`; the only commands that do are scoped to the buy wall AMM, which does not depend on the hook, and a hand-enabled build would fail loudly |
| C036 | Delegated sells move a holder's value to another wallet | What moves between wallets is the sale's wrapped SOL; the token goes into the home vault by a priced sell that books its fee, the spec's own exit, consistent with `HOOK-60` |
| C037 | The contained buy's compute and call depth are pinned nowhere | The depth is pinned (a buy runs the hook once at level 4, a sell at level 3); the whole transaction's compute is unasserted, a test gap with no exploit, and stays well under the default limit by its asserted parts |
| C038 | Pipeline's fee mint default is an unchecked premise | The router records the fee mint once per market and never rewrites it, so a bound home keeps wrapped SOL for life; tests pin it for new markets |
| C050 | The launch window between `create_market` and `bind` | Everything a watcher can do is idempotent with the launcher's steps, an uncredited donation, or a decoy that matters only if bound (C010); the market cannot trade or be seeded and the token cannot move before `bind` |
| C051 | Unlock racing a trade built with stale hook accounts | After `unlock` Token-2022 invokes no hook and ignores the extra accounts; a trade built for after the unlock that lands before it reverts atomically; no test sends a stale-tailed buy wall swap after the unlock, a test gap |
| C052 | Counter overflow or a stale counter read mid-swap | The u128 counters need over 2^64 swaps; `Execute` never reads the market state and invokes nothing, and a stale value could only delay an unlock |
| C053 | Wrong-strategy and other-market states at `bind`, tested for tax homes only | Every substitution is refused by strategy-agnostic identity checks before any buy wall field is read; the buy wall half of the negative tests is a coverage gap |

## Combination analysis

Each chain names the critical node whose fix breaks it.

1. **The rewards role forces the unlock** (Medium): the wash's trim pays the rewards recipient (C001), over days up to the budget's sale value (C008), by a decoy creator holding the role of a token bound to its decoy (C010), with a keeper tip on top (C027), and the cheap unlock logged as "Unlocked by the goal" (C040).
   Critical node: question 1 on #374, answered 1a: `HOOK-71` leaves no wallet holding the role while contained, which breaks the chain; the decoy route is closed by `HOOK-66`.
2. **The backlog after the unlock** (Low): the staked alternative moves the same reward share to the first staker after the unlock (C002), which tiny arrivals cannot speed up (C009) and which rests on the stake vault lacking `ImmutableOwner` (C017).
   Answer 1a puts every contained buy wall market with a reward share in this state; C002 is signed off by answer 3a.
3. **Planted state vetoes the gates and the deploy order** (Medium): a never-seeded bound home (C003), a hostile price (C025) or a missing fee account (C043) vetoes the hook gate; a contained token's sibling vetoes the buy wall gate (C004), which pushed the operator to the hook-first order that strands launchers (C005); together they blocked every remedy (C026).
   Critical nodes: `HOOK-67`'s status branch and relative rule, `POOL4-71`'s config read, `HOOK-68`, and `HOOK-64`'s deploy order, all fixed.
4. **What the counter means across buy wall upgrades** (Low): a counting change (C006), a share change (C007) or a same-version append (C016) moves what the goal means with no gate failing, and the hook gate never compared writer and reader on a real swap (C042).
   Critical nodes: `POOL4-72` and `HOOK-69` in the gates, the compile-time pins in the hook, and the freeze of all three programs together (`HOOK-51`).
5. **Wall residuals on captive holders** (Medium): wall starvation (C018) and relocation (C019), whose sign-offs counted on a second venue, dip buyers and a keeper landing first.
   Critical node: question 2 on #374, decided with the buy wall AMM's H003; answered 2a (C018 accepted as a disclosed Low, the keeper's mitigation handed to #375), and C019 signed off by 3a.
6. **The freeze and mainnet** (Low): builds never gated as a pair (C023), strategy features not forwarded (C024), recorded mints missed (C044), a version list copied apart (C047) and runbook lines out of step (C035).
   Critical node: the freeze gate's pairing and id checks (`HOOK-63`), all before the mainnet freeze.

No chain moves a contained token out of its home market other than as the spec allows, and the economic chains are bounded by the reward budget the creator published.

## Coverage

| Batch and theme | Hypotheses | Confirmed, potential or manual review |
| --- | --- | --- |
| 1. Who recovers a wash's fees | 7 (C001, C008, C027, C030, C033, C040, C041) | 4 (C001, C008, C027, C040) |
| 2. Rewards and staking across the unlock | 7 (C002, C009, C013, C017, C035, C039, C046) | 3 (C002, C013, C035) |
| 3. The hook gate's liveness and overrides | 7 (C003, C025, C026, C043, C045, C055, C056) | 5 (C003, C025, C026, C043, C045) |
| 4. The buy wall gate, deploy order and which builds each gate runs | 6 (C004, C005, C020, C048, C049, C057) | 6 (C004, C005, C020, C048, C049, C057) |
| 5. What the goal counter means across buy wall upgrades | 7 (C006, C007, C016, C032, C034, C042, C052) | 5 (C006, C007, C016, C034, C042) |
| 6. `bind`'s trust in its market and the launch path | 8 (C010, C011, C012, C015, C028, C050, C053, C054) | 4 (C010, C011, C012, C054) |
| 7. Token flows against the allow rule | 8 (C014, C021, C022, C029, C036, C037, C038, C051) | 1 (C014) |
| 8. The wall's sign-offs, the freeze and mainnet coupling | 7 (C018, C019, C023, C024, C031, C044, C047) | 6 (C018, C019, C023, C024, C044, C047) |

The earlier sign-offs whose premises the hypotheses tested: the buy wall AMM's H002 and H040 (C001), S001, S010 and S011 (C002), H025 (C010), H070 (C003, C004), R2-02 (C019) and R2-03 (C018); the hook's H003 (C013), H012 (C014), H018 (C006), H023, H024 and H061 (C001), H049 (C054) and H065 (C030).

## Recommendations carried beyond round 1

- The owner: answered on 2026-12-10, **1a 2a 3a** (C001 fixed with C008 and C013 closed by the same fix; C018 accepted as a disclosed Low; C002, C012, C019 and C024 signed off).
- #375 (the redeploy, the launch script and the keeper runner): the buy wall AMM deploys before the hook (C005, now enforced by the hook gate); the launch sends the revocation and the seed in one transaction (C005); the launch script's buy wall path (C011); the keeper's two stale comments (C039); the hook bytes check across the redeploy (C049); and, by answer 2a, `place_wall` with a priority fee and landed `SwapThisSlot` refusals not counted towards the daily cap (C018).
- #376 (Aviary's panel): "not open yet" for a bound home not seeded (C012), unlock-and-stake (C002), weak terms from the seed (C054), and the "Unlocked by the goal" disclosure (C040); by answer 1a the create form, when it contains a mint, sets the rewards recipient to the market's stake pool or the reward share to 0 (`HOOK-62`, `HOOK-71`).
- The mainnet ticket: the hook's `mainnet` feature forwards both strategies' (C024).
- Before any mainnet deployment: freeze the three programs together through the freeze gate, re-run this review, and keep an independent external security review on the launch checklist, which this internal review does not replace.
