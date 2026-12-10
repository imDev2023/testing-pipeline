# Buy wall home markets: review round 2

Round 2 of the internal adversarial review of buy wall home markets, run in [Containment hook and buy wall AMM: hardening of buy wall home markets](https://github.com/imDev2023/testing-pipeline/issues/374) with Stronghold of Security on 2026-12-09, after round 1's fixes landed on the branch `imDev2023/build-374` at `448d51b`.
It is not an audit and no external review has been done; [buy-wall-home-round-1.md](buy-wall-home-round-1.md) describes each original finding, and this file follows the format of the buy wall AMM's [staking-round-2.md](../buy-wall-amm/staking-round-2.md).
Round 2 had three parts:

1. **Verification** of 19 round 1 findings against `448d51b`, every one round 1 fixed (C003 to C007, C010, C015, C016, C020, C023, C025, C026, C034, C042 to C045, C047, C048), each attack re-run by reading the fixed code, with exact-integer models where money was involved, and each named regression test read for whether it would fail on `da6033e`; it also checked both containment invariants and raised R2-H1, R2-H2 and R2-F1.
2. **A re-review of the program code, the freeze gate, the fuzzer and the property tests** the fixes changed (`da6033e..448d51b`: `bind`'s `created_by` rule, the buy wall state cross-check, `router.rs`, the compile-time pins, the appended error with the IDL and client, the freeze gate's C023, C044 and C047 changes, the fuzzer's C020 change and BH-11 to BH-15), looking for new weaknesses rather than re-checking round 1 (R2-01 to R2-07).
3. **A re-review of the two release gates** round 1 changed: every function the diff `da6033e..448d51b` touches in the buy wall AMM's gate and the hook's gate, with `gate_snapshot.py` and `pre-deploy.sh` and the code they lean on (R2G-01 to R2G-08).

All three parts were read only: no `cargo`, `anchor` or git writes, so "would fail on the unfixed code" is a reading, not a run, and only exact-integer Python models were run; Pipeline's router was read from the project's fixture at `b1e6b6b` (0.4.0) and never copied.
The reports overlap, so each problem appears once below under the re-reviews' IDs, with the verification's as aliases: R2-01 is the verification's R2-F1 and the gate re-review's R2G-06, R2G-01 is R2-H2, and R2G-02 takes in R2-H1, a near variant.
These IDs are scoped to #374; the hook's own [round-2.md](round-2.md) and the buy wall AMM's [round-2.md](../buy-wall-amm/round-2.md) use the same prefixes for other findings.

Round 2's fixes are `4e22798` (merged in `0b09408`), with the spec and register in `39abfc4`; `17211e0`, `e97c09a` and `63593bd` (merged in `547ccb7`), with the spec and register in `5ce0625`; and the spec note of `10b4390`.
Code locations are relative to the repository root: in the evidence at `448d51b`, the commit every part read, and in what was done at the fix commit named.
Dispositions are as of 2026-12-10, after the owner's answers: "fixed" means fixed on the branch `imDev2023/build-374`, in the commit named, with the regression test named; each test named `sos_r2g_0n_*`, `sos_r2_h1_*`, `sos_r2_f1_*` or `sos_r2_03_*` was seen failing before its fix.
The review's working files (the verification report, the two re-review notes and their exact models) are kept out of the repo; this file is the record.

## Summary

- Of the 19 round 1 findings verified, 17 are fixed, two of them with an Info residual (C006, C020), and 2 were partly fixed (C025, C026); none was not fixed.
- Both invariants hold at `448d51b`: a contained token never moves between two wallets without a trade, and every legitimate launch still binds and seeds.
- The verification found one Info regression from combining two fixes (R2-F1, the freeze gate reading a report `pre-deploy.sh` no longer wrote) and one finding round 1 did not raise (R2-H2), and showed that the spec's new sentence "no state a third party plants can veto it" was false: a tax home seeded with 2 token units still vetoed every hook deploy for about 0.019 SOL (R2-H1).
- The program re-review found two Lows (R2-01, R2-02) and five Info, and no Critical, High or Medium.
- The gate re-review found three Mediums (R2G-01 to R2G-03, planted tax homes that still vetoed every hook deploy for rent), two Lows (R2G-04, R2G-05) and three Info, one of them R2-01 again (R2G-06), and no Critical or High.
- What was done: patching hostile home shapes one at a time did not converge, so the hook's release gate was redesigned in `4e22798`, which fixes R2G-01 to R2G-05, R2-01 and R2-03, and with them C025 and C026; R2-02, R2-04 and R2-06 are fixed in `17211e0`, `e97c09a` and `63593bd`; R2-05 is a spec note; R2-07 is handed to #375; R2G-07 and R2G-08 are Info and not gated.
- The redesign leaves one Info residual: at a first deploy, with no deployed hook to compare against, every failure counts.
- Round 2's fixes change no program's behaviour: the only edits under a program's `src/` since `448d51b` are inside the hook's `#[cfg(kani)]` proofs and the buy wall AMM's `#[cfg(test)]` tests.
- The full suite passed on the merged branch, 550 tests and 0 failed (`cargo test -p containment-hook -p buy-wall-amm -p buy-wall-gate`), and `cargo kani` reported 0 of 286 checks failed with R2-04's assert.
- The code review of the branch's pull request, [#379](https://github.com/imDev2023/testing-pipeline/pull/379), found three bugs in the branch's own new code, each fixed with a test, and one nit, kept on purpose ([The code review of #379](#the-code-review-of-379)).
- `main` was merged into the branch on 2026-12-10 (`eacae46`) and the full suite passed again, 551 tests and 0 failed.
- The owner answered questions 1, 2 and 3 on #374 on 2026-12-10 ([the answers](https://github.com/imDev2023/testing-pipeline/issues/374#issuecomment-7573692761)): **1a 2a 3a**, each the recommended answer and each a default MetalLegBob may change.
  By 1a C001 is fixed (`HOOK-71`), and C008 and C013 are closed by the same fix; by 2a C018 is accepted as a disclosed Low; by 3a C002, C012, C019 and C024 are signed off ([The owner's answers](#the-owners-answers)).

Decisions this round rests on: `HOOK-63`, `HOOK-64`, `HOOK-67`, `HOOK-68` and `HOOK-70`, each changed in round 2, and `HOOK-66`, which R2-05 names; the owner's answers rest on [`HOOK-71`](../../decisions.md#hook-71-a-buy-wall-home-markets-reward-share-goes-to-its-stake-pool), new, and on `HOOK-61` and `HOOK-62`, changed with it; each is a default MetalLegBob may change.

| Severity | Found in round 2 | Fixed in #374 | Spec note or handed on | Not gated |
| --- | --- | --- | --- | --- |
| Medium | 3 (R2G-01, R2G-02, R2G-03) | 3 | - | - |
| Low | 4 (R2-01, R2-02, R2G-04, R2G-05) | 4 | - | - |
| Info | 7, and the redesign's residual | 3 (R2-03, R2-04, R2-06) | 2 (R2-05 in the spec, R2-07 to #375) | 2 (R2G-07, R2G-08) and the residual |

Each problem counts once, at the higher of the ratings the reports gave it: R2-01 is Info in the verification and the gate re-review, and R2G-01 is Low in the verification.

## Verification of round 1

The verdict is the verifier's on the code at `448d51b`; the disposition is as of 2026-12-09.

| ID | Round 1 | Verdict | Evidence | Regression tests | Disposition |
| --- | --- | --- | --- | --- | --- |
| C003 | Confirmed, Medium | Fixed | The home's status is read through the strategy's crate, and only a buy wall `STATUS_CREATED` or a tax status other than Open counts as waiting (`programs/containment-hook/tests/release_gate.rs:1290-1340`, `:1587-1591`); the unlock steps always run in fresh VMs (`:1240-1245`); the excuse covered buy and sell only, with the same program and instruction error under the deployed hook, never the hook (`:1123-1141`), the program taken from the first `Program X failed` line, which a `msg!` cannot forge (`programs/release-gate/src/errors.rs:13-20`) | All five `sos_c003_*` would fail on `da6033e`; the excuse was shown on a failed quote, not a failed router swap | Fixed; its residuals (an excused buy ended the config's other trade steps, and nothing made any config run the full script) closed by R2G-04's fix |
| C004 | Confirmed, Medium | Fixed | `programs/buy-wall-amm/gate/src/check.rs:853-879` reads the token's config at the hook's PDA; a market whose token's config names another `Market`, or no config, passes unseeded and untraded in both replays; a bound home is still seeded with the hook kept | Strong: `programs/buy-wall-amm/gate/tests/contained.rs:412`, four markets, would fail on `da6033e` | Fixed; the sibling was not added to the stored fixture, and the weak `contains("6")` check (`programs/buy-wall-amm/gate/tests/contained.rs:234`, round 1's C055) remains |
| C005 | Confirmed, Low | Fixed | `programs/containment-hook/scripts/pre-deploy.sh:61-64` passes the buy wall id from `deployments/devnet.json`, `programs/containment-hook/scripts/gate_snapshot.py:324-327`, `:398-407` dumps that program whenever deployed, and on devnet the gate refuses to run without it (`programs/containment-hook/tests/release_gate.rs:3465-3470`) | Three of the four `sos_c005_*` would fail on `da6033e`; one is a characterisation test | Fixed; the revocation and seed in one transaction is #375's; R2-03 and R2G-05 extended the fix |
| C006 | Potential, Low | Fixed, Info residual | Every replay is wrapped in `CounterRule` (`programs/buy-wall-amm/gate/src/check.rs:758-767`, `:1376-1490`): only a passed swap may move the counters, by exactly `pricing::quote`'s fee and 1 swap, never baselined or excused; a build booking 12,500,000 instead of 10,000,000 lamports on a 1 SOL buy at 100 bps is caught at every fee tried | Strong: three test builds, each refused by the counters step only (`programs/buy-wall-amm/gate/tests/stranding.rs:276-339`) | Fixed; the residual is R2G-07, Info, not gated |
| C007 | Confirmed, Low | Fixed | Compile-time pin of the designer and suite shares at 1,000 bps each (`programs/containment-hook/src/buy_wall_market.rs:37-41`); spec and `HOOK-61` corrected, the outsider floor stated | The const assert; C034's literals fail all six fee-recipient cells on a 1% share change | Fixed |
| C010 | Potential, Low | Fixed | `bind` refuses unless the router's `created_by` is the mint authority or the payer (`programs/containment-hook/src/instructions/bind.rs:76-81`, `:213-219`); in the pinned router it is `create_market`'s `creator` signer or `register_existing_market`'s payer (`fixtures/pipeline/programs/pipeline/src/lib.rs:287-295`, `:316-324`); the error is appended last, 6029 | Three `sos_c010_*` would fail on `da6033e`; `sos_c010_bind_accepts_a_market_its_payer_created` is a liveness test | Fixed; R2-04 extended the Kani proof (`e97c09a`); Info residuals recorded: a third-party fee payer is trusted as the mint authority is, and a market's registrar through `register_existing_market` becomes `created_by` (R2-05) |
| C015 | Not vulnerable, Info | Fixed (hardened) | `agrees_with_market` (`programs/containment-hook/src/buy_wall_market.rs:78-91`) compares the state's signer, mints and token vault with the `Market`, called for buy wall homes only (`programs/containment-hook/src/instructions/bind.rs:257-262`) | `sos_c015_*` edits each field alone and would fail on `da6033e` | Hardened |
| C016 | Potential, Low | Fixed | `RESERVE_LEN == 273` in the same compile-time assert (`programs/containment-hook/src/buy_wall_market.rs:37-41`) | The const assert | Fixed; a reinterpretation of the reserve that keeps its length is C006's class |
| C020 | Confirmed, Low | Fixed, Info residual | Invariant 5 accepts a refused contained sale only for `ZeroOutput` or `PriceBoundReached`, matched by error name, and runs the exit check on those (`programs/containment-hook/tests/buy_wall_support/fuzz.rs:1763-1768`, `:545-559`); a new required tally, `CONTAINED_SALE_SETTLED`, keeps it from being vacuous | Both `sos_c020_*` (`programs/containment-hook/tests/fuzz.rs:680`, `:712`) would fail on `da6033e`; the second's message check tightened by R2-06 | Fixed; Info residuals not changed in round 2: a `ZeroOutput` refusal is trusted unchecked, the price-bound partial exit is quoted but never routed, and the tax home's invariant 5 keeps its broad skip (`programs/containment-hook/tests/support/fuzz.rs:1627-1629`) |
| C023 | Confirmed, Low | Fixed on `--freeze` | `judgeTestedTogether` (`programs/containment-hook/scripts/freeze.ts:473-525`) holds the hook gate report to this hook and the three live hashes, and `elfNamesId` with `judgeCompiledIds` (`:431-470`) checks each ELF names the others' ids, re-run on the local builds | Adequate (`programs/containment-hook/scripts/freeze.test.ts:562-662`); `evidence()` untested; the real-ELF test skipped in CI | Fixed; R2-F1 is R2-01, fixed in `4e22798`; R2-02 tightened it in `17211e0`, which also compares the report's genesis hash |
| C025 | Confirmed, Low | Partly fixed | Buy wall homes fixed: the probe doubles from 0.01, at most 39 quotes, and the sell is `max(1, balance / 2)` (`programs/containment-hook/tests/release_gate.rs:1511-1549`, `:1683`), so round 1's hostile seed opens after one doubling; tax homes not: `size_buy` needs 2 units quoted (`:1535`), which a 2-unit token reserve never quotes (R2-H1) | `sos_c025_*` (`:3940`) would fail on `da6033e`; no tax home case | Fixed in `4e22798` (R2G-02 with R2-H1, R2G-03) |
| C026 | Confirmed, Low | Partly fixed | Round 1's named vetoes are closed and no override was added, by choice (`HOOK-67`); R2-H1 and R2-H2 had no remedy but a manual deploy, so the spec's "no state a third party plants can veto it" (`docs/spec/containment-hook.md:419`) was false | None | Fixed in `4e22798`: once a hook is deployed, no planted config vetoes the gate; the spec sentence corrected in `39abfc4` (`docs/spec/containment-hook.md:425`) |
| C034 | Confirmed, Info | Fixed | The nine cells as literals (`programs/containment-hook/tests/buy_wall_goal_cost.rs:115-119`), each measured share within 0.01 point (`:122-148`), margins at least 39 times the tolerance | Would fail on any share change; not flaky | Fixed |
| C042 | Potential, Info | Fixed | Buy wall half as C006; hook half: `swap_fee_check` (`programs/containment-hook/tests/release_gate.rs:1432-1474`) holds each swap's `fees_collected` delta to the buy wall AMM's fee rule, never excused, and `counter_unchanged` guards the other steps (`:1362-1377`) | Buy wall: `programs/buy-wall-amm/gate/tests/stranding.rs:324-339`; hook: `sos_c042` (`:4003`), a tamper stand-in | Fixed; the tax side was not built (optional in round 1) |
| C043 | Confirmed, Info | Fixed | `home_ready` (`programs/containment-hook/tests/release_gate.rs:1253-1284`) creates a missing fee account with `init_fee_account`, as anyone may | `sos_c043` (`:3957`) would fail on `da6033e` | Fixed; an address prefunded with lamports is still skipped (R2G-04) |
| C044 | Confirmed, Low | Fixed | The freeze gate reads every `deployments/**/devnet*.json` and the fixture, all six mints round 1 found (`programs/containment-hook/scripts/freeze.ts:649-700`); the hook gate holds the same rule (`programs/containment-hook/tests/release_gate.rs:1965-2030`) and keeps each report under its slot and candidate (`programs/containment-hook/scripts/pre-deploy.sh:99-105`) | Strong; the live devnet census was not run | Fixed; R2-F1 is R2-01; R2-07 handed to #375 |
| C045 | Confirmed, Info | Fixed | `programs/containment-hook/scripts/pre-deploy.sh:88-97` refuses with no report or one that did not pass, on every cluster, and the folder must start empty (`:51-55`) | `sos_c045` (`programs/containment-hook/tests/release_gate.rs:4130`) would fail on `da6033e` | Fixed |
| C047 | Potential, Info | Fixed | `programs/containment-hook/scripts/freeze.ts:146-152` held to `KNOWN_VERSIONS` (`programs/containment-hook/src/buy_wall_market.rs:19`) | A drift guard (`programs/containment-hook/scripts/freeze.test.ts:671-679`), which passes on `da6033e` too, as expected | Fixed |
| C048 | Confirmed, Info | Fixed via C020 | The fuzzer keys on why a contained sale was refused, not what triggered it | Covered by C020's tests | Fixed |

### The invariants

- A contained token never moves between two wallets without a trade: the hook's source diff touches only `buy_wall_market.rs` (compile-time asserts and `agrees_with_market`, used by `bind` only), `errors.rs` (one appended error), `bind.rs` (two new refusals, nothing newly accepted) and `router.rs` (`created_by` read inside the old `LEN`); `execute.rs`, `mint.rs`, `token_account.rs`, `config.rs`, `unlock.rs` and `lib.rs` are unchanged, and the fuzzer's two containment invariants and their fault tests are untouched (`programs/containment-hook/tests/buy_wall_support/fuzz.rs:1802-1834`, `programs/containment-hook/tests/fuzz.rs:461`, `:471`).
- Every legitimate launch still binds and seeds: every bind call site meets the `created_by` rule, the launch script (`programs/containment-hook/scripts/launch.ts:731-755`), both test harnesses, the release gate's fresh binds, the buy wall gate's synthetic market (`programs/buy-wall-amm/gate/src/synthetic.rs:744-779`, the payer branch of the rule) and the fuzzers; Canary writes configs directly and Aviary has no `bind` builder.
- The disclosed exception C013, the rewards role passing the reward share without a trade, was unchanged at `448d51b`; it was closed afterwards by C001's fix under answer 1a (`HOOK-71`), so no reward unit leaves the vault with no trade before the unlock.

### Round 1 findings not re-verified

- C001 (question 1 on #374): at `448d51b` the decoy route to the rewards role was closed by C010, but a launcher who names another key as rewards recipient on its own market was unchanged, so the question stood; answered 1a on 2026-12-10 and fixed (below).
- C018 (question 2 on #374): no buy wall program change on the branch, so its facts are unchanged; answered 2a on 2026-12-10, accepted as a disclosed Low.
- C002, C013 and C019: unchanged at `448d51b`; their sign-off was question 3 on #374 ([the sign-off list](https://github.com/imDev2023/testing-pipeline/issues/374#issuecomment-7565438251)); answered 3a, which signs off C002 and C019, while C013 is closed by C001's fix instead.
- C012: a third party can no longer make a bindable home that never opens (C010), but a launcher's own market with another seeder still binds; the panel disclosure handed to #376 still applies; signed off by answer 3a.
- C024: unchanged; C023's id check would catch a mainnet id miss at the freeze; signed off by answer 3a until the mainnet ticket builds the features.

## New findings in the program, the freeze gate and the tests (R2-01 to R2-07)

| ID | Title | Status | Severity | Disposition |
| --- | --- | --- | --- | --- |
| R2-01 (R2-F1, R2G-06) | The freeze gate's devnet hook gate report is a file nothing writes any more | Confirmed | Low (Info in the verification and the gate re-review) | Fixed, `4e22798` |
| R2-02 | C023's pairing can pass without evidence that the three builds traded a contained token together | Confirmed | Low | Fixed, `17211e0` (`HOOK-63` changed) |
| R2-03 | No tax home market, no freeze | Confirmed | Info | Fixed, `4e22798` |
| R2-04 | The `read_market` Kani proof does not cover `created_by` | Confirmed | Info | Fixed, `e97c09a` |
| R2-05 | `register_existing_market`'s first caller becomes `created_by` | Confirmed | Info | Spec note, `10b4390` |
| R2-06 | Test tightness: C020's second fault test, BH-11's bound, BH-13's doc | Confirmed | Info | Fixed, `63593bd` |
| R2-07 | Recorded contained mints rest on record conventions | Confirmed | Info | Handed to #375 |

The re-review checked as sound: `created_by` is read from the right offset (330) after the length check, with no panic path; only the router writes it, from `create_market`'s signer or `register_existing_market`'s payer, and both keys `bind` accepts are signers of `bind`, so only a key the launcher put in the transaction can match; no legitimate launch is refused; the C015 cross-check compares the right fields; the added compute is a few hundred CU at most against `bind`'s 60,000 ceiling; `MarketNotCreatedByBinder` is appended last and the IDL, client and `tests/idl.rs` agree; the compile-time pins add no bytes; the freeze gate's `lddw` match fits SBPF v3 and fails closed on v2, with 0 of 9,000 random ids found; the fuzzer's `refusal()` cannot take a router error for the AMM's own; and BH-12's lower bound holds with margin in exact integers, BH-14 follows from BH-11 and BH-15 holds by construction without being vacuous.

### R2-01 (R2-F1, R2G-06): the freeze gate's devnet hook gate report is a file nothing writes any more

What: on devnet the freeze gate reads C023's evidence from `deployments/release-gate/containment-hook/devnet.json` (`programs/containment-hook/scripts/freeze-gate.ts:398`, usage text `:75`), but since C044's fix `pre-deploy.sh` keeps each passing report as `devnet-<slot>-<candidate>.json` and never writes `devnet.json` (`programs/containment-hook/scripts/pre-deploy.sh:99-105`; it did at `da6033e`), and nothing else in the repository writes it.
The committed `devnet.json` is the 2026-11 report of hook build `53626e3d...` (slot 525,494,243), with no `buy_wall_amm` field, so devnet's freeze check always says `--freeze` would refuse (`programs/containment-hook/scripts/freeze.ts:495-503`), and after the next hook deploy it would name an old `candidate` for good; the spec said both names (`docs/spec/containment-hook.md:407`, `:427`).
Why it matters: no security impact today, since `--freeze` is refused on devnet (`programs/containment-hook/scripts/freeze-gate.ts:226-228`, `:279-281`) and a local freeze is given `--hook-gate-report`; but C023's devnet evidence path was dead, an operator's natural remedy of copying the newest report by hand would bring back the overwrite C044 removed, and the mainnet extension (`SUITE-76`) would inherit the path.
The program re-review rated it Low for that path; the verification and the gate re-review rated it Info, fail-safe.

What was done: on devnet `pre-deploy.sh` also refreshes `devnet.json` with the newest passing report, beside the kept `devnet-<slot>-<candidate>.json` (`programs/containment-hook/scripts/pre-deploy.sh:115-116` at `4e22798`), so the census loses no kept report ([`HOOK-70`](../../decisions.md#hook-70-what-the-hooks-pre-deploy-passes-on-and-which-contained-mints-its-census-must-hold) changed in `39abfc4`).
This is the verification's second option; the re-reviews' first, the newest `devnet-*.json` by `slot`, was not taken.
The committed `devnet.json` is replaced at the next gated devnet deploy.

Regression test: `sos_r2_f1_pre_deploy_refreshes_the_devnet_report_the_freeze_gate_reads` (`programs/containment-hook/tests/release_gate.rs:5082`), which also checks that nothing is written off devnet.

### R2-02: C023's pairing can pass without evidence that the three builds traded a contained token together

What: four gaps in `judgeTestedTogether`, each checked against the code.
The buy wall half was optional: it refused only when a record of this buy wall build naming a contained hook named another (`programs/containment-hook/scripts/freeze.ts:507-521`), and accepted no records file or no such record (`programs/containment-hook/scripts/freeze.test.ts:564-566`); on devnet all four buy wall records lack `contained_hook_sha256` (`deployments/release-gate/buy-wall-amm/devnet.json`).
The hook gate report was not tied to the cluster: it carries `genesis_hash` (`programs/containment-hook/tests/release_gate.rs:3689`), which `judgeTestedTogether` never compared (`programs/containment-hook/scripts/freeze.ts:473-505`).
It was not tied to the census: a report from before any buy wall home was bound passed for a cluster that now holds some.
And excused steps passed (`programs/containment-hook/tests/release_gate.rs:1123-1141`, `:2403-2406`), so a report could say `passed: true` while every contained trade failed in a strategy.
Why it matters: a freeze cannot be undone, and C023 exists to stop freezing builds never tested together; Low, since the freeze runs only on a local validator today and exploiting it needs the operator to freeze on thin evidence.

What was done (`17211e0`, [`HOOK-63`](../../decisions.md#hook-63-how-the-freeze-gate-judges-a-buy-wall-home-market) changed in `5ce0625`): with `--freeze` the hook gate report must be of the cluster's genesis hash (`programs/containment-hook/scripts/freeze.ts:504-505`), must have read a config of every contained mint the census reads at the freeze, every config the hook owns and every recorded mint (`:507-517`, `programs/containment-hook/scripts/freeze-gate.ts:450`), and a buy wall gate record of the build being frozen that names a contained hook must exist, the newest naming this hook (`programs/containment-hook/scripts/freeze.ts:529-530`, `:541-544`).
The re-review's fourth point was not taken: excused steps stay allowed, since the hook gate excuses a cluster config's step only when the deployed hook fails it identically and its own fresh markets carry the coverage (R2G-04); `HOOK-63` records requiring no excused step as an alternative that would make the freeze unpassable without adding coverage.

Regression tests: `sos_r2_02 the freeze refuses a hook gate report of another cluster`, `sos_r2_02 the freeze refuses a hook gate report whose configs miss a contained mint the census reads now`, `sos_r2_02 an excused step in the hook gate report does not refuse the freeze` and `sos_r2_02 the freeze refuses without a buy wall gate record of this build that names a contained hook` (`programs/containment-hook/scripts/freeze.test.ts:609-634`).

### R2-03: no tax home market, no freeze (Info)

`gate_snapshot.py` saved the buy wall AMM whenever it was deployed (`programs/containment-hook/scripts/gate_snapshot.py:327`) but the tax AMM only when a home market ran on it (`:340-344`), so without one the gate's report named the harness's tax AMM (`programs/containment-hook/tests/release_gate.rs:3695`), whose hash never equals the deployed one, and `judgeTestedTogether` refused (`programs/containment-hook/scripts/freeze.ts:500-503`): a cluster whose contained tokens all live on buy wall homes could never pass `--freeze`.
It fails closed, a liveness trap.

What was done (`4e22798`): `pre-deploy.sh` passes the tax AMM id `deployments/devnet.json` records (`programs/containment-hook/scripts/pre-deploy.sh:69-74`), `gate_snapshot.py` saves each strategy given whenever it is deployed (`programs/containment-hook/scripts/gate_snapshot.py:328-333`), and on devnet the gate refuses to run without the tax AMM's dump (`programs/containment-hook/tests/release_gate.rs:3768-3772`); [`HOOK-64`](../../decisions.md#hook-64-the-hooks-release-gate-on-buy-wall-home-markets) changed in `39abfc4`.

Regression tests: `sos_r2_03_pre_deploy_gives_the_gate_the_clusters_tax_amm` and `sos_r2_03_gate_snapshot_dumps_the_tax_amm_without_a_tax_home` (`programs/containment-hook/tests/release_gate.rs:5119`, `:5144`).

### R2-04: the `read_market` Kani proof does not cover `created_by` (Info)

`bind` now refuses on `created_by` (`programs/containment-hook/src/instructions/bind.rs:216-219`), read at `offset::CREATED_BY`, 330 (`programs/containment-hook/src/router.rs:87`); the offset is right and `tests/layout.rs:167` checks the field against `pipeline-client`, but the Kani proof `read_market_never_panics_and_bounds_the_mint_count` (`programs/containment-hook/src/router.rs:146-174`) asserted the strategy, the bumps and the mint count, not the one field `bind` newly trusts.

What was done (`e97c09a`): the proof asserts that the creator read equals the 32 bytes at the router's Borsh offset, written apart from `offset` as `8 + 32 + 32 + 1 + 4 x 32 + 4 x 32 + 1` (`programs/containment-hook/src/router.rs:146-149`, `:171-174`).
`cargo kani` reported 0 of 286 checks failed, and the proof failed when the offset was moved by one.

### R2-05: `register_existing_market`'s first caller becomes `created_by` (Info)

The router's `register_existing_market` records its payer as `created_by` and anyone can call it (`fixtures/pipeline/programs/pipeline/src/lib.rs:307-321`), and a buy wall market made by `pipeline_seed_liquidity` lives at one PDA per seeder and mint (`programs/buy-wall-amm/src/instructions/seed_liquidity.rs:38-44`), so if graduation into a contained home were ever supported, a front-runner of the registration would own `created_by` and `HOOK-66` would refuse the launcher's bind for good.
Unreachable in v1: the seed moves tokens before any `Market` exists (`docs/spec/containment-hook.md:200`, `:234`).

What was done: the spec's line that graduation into a contained home is not supported in v1 now names this as a second reason (`docs/spec/containment-hook.md:202` at `10b4390`; [`HOOK-66`](../../decisions.md#hook-66-only-a-market-the-launchers-keys-created-is-bound)).

### R2-06: test tightness (Info)

- C020's second fault test, `sos_c020_a_refused_contained_sale_breaks_each_quote_is_its_swap`, checked only that `each_quote_is_its_swap` failed, not that the failure named the injected fault, unlike its companion.
- BH-11 (`programs/buy-wall-amm/src/books.rs:449-468`) allowed the recipient's part up to 3 lamports above `m(1 - w) fee`, where `FeeSplit::of` (`:40-52`) gives under `2(1 - w) + 1`, so at a wall split of 10,000 (recipient always 0) a defect adding 1 or 2 lamports passed.
- BH-13 (`programs/containment-hook/tests/bok_buy_wall_wash.rs:258-284`) tests the curve's rounding direction, the right thing, but its doc said an outsider pays "more than the whole unlock goal", where the closed form gives exactly the goal plus Pipeline's fees, before rounding.

What was done (`63593bd`): the fault test asserts that its failure names `SALE_FAULT` (`programs/containment-hook/tests/fuzz.rs:737-740`); BH-11 asserts the exact bound, `booked < share + (2(1 - w) + 1)` lamports (`programs/buy-wall-amm/src/books.rs:469-474`), with the maths record updated in `5ce0625`; BH-13's docs say "at least the goal plus Pipeline's fees, before rounding" (`programs/containment-hook/tests/bok_buy_wall_wash.rs:8-10`, `:257-259`).

### R2-07: recorded contained mints rest on record conventions (Info)

`containedMintsOfRecord` counts an address as a contained mint only when the record also names its config PDA, or names the hook and has a `["mint", <mint>]` row (`programs/containment-hook/scripts/freeze.ts:649-659`, `:608-611`), and the hook gate's census reads the same way (`HOOK-70`).
Every launch record follows one of the two today, but nothing makes the buy wall launch record #375 will write do so; one naming only the mint and market would be missed by both gates, the C044 gap again.

What was done: handed to #375: its buy wall launch record names each mint with its config PDA.

## New findings in the release gates (R2G-01 to R2G-08)

| ID | Title | Status | Severity | Disposition |
| --- | --- | --- | --- | --- |
| R2G-01 (R2-H2) | A quote mint of 20 or more decimals panics the hook gate | Confirmed | Medium (Low in the verification) | Fixed, `4e22798` |
| R2G-02 (with R2-H1) | A thin or priced-past tax home makes the probe give up with a failure no rule excused | Confirmed | Medium | Fixed, `4e22798` |
| R2G-03 | A shallow tax home fails the refused buy in the tax AMM before the hook runs | Confirmed | Medium | Fixed, `4e22798` |
| R2G-04 | The live gate can pass a candidate having run no trade and no hook refusal | Confirmed | Low | Fixed, `4e22798` |
| R2G-05 | The hook gate depends absolutely on devnet's buy wall AMM accepting the tree's launch | Confirmed | Low | Fixed, `4e22798` |
| R2G-06 | The freeze gate reads a hook gate report pre-deploy no longer writes | Confirmed | Info | See R2-01 |
| R2G-07 | The buy wall counters rule checks the wiring, not what the fee means | Confirmed | Info | Not gated |
| R2G-08 | Kept census reports and per-config cost grow with planted configs | Confirmed | Info | Not gated |

The re-review calibrated severity as round 1 did: a veto any third party plants for rent, renewable, refusing every hook deploy including emergency fixes, is Medium (C003); a gap only our own keys or tree can cause is Low; tooling inconsistency with a fail-safe outcome is Info.
It checked as sound: the buy wall gate's C004 skip reads only a config the hook wrote, which no third party can turn against an honest home; the C006 counters rule is exact on every swap it judges and can false-fail only safe; the hook gate's C003 status read and relative rule cannot be steered by any third party or hook build; the probe is bounded at about 130 simulations a config; C042's rule is exact whenever devnet's buy wall prices as the tree does; and C044's and C045's reports can only be the run's own.

### The hook release gate's redesign (`4e22798`)

R2G-01 to R2G-03 and R2-H1 were each a hostile tax home shape planted for rent; patching them one at a time did not converge, so the judgement changed ([`HOOK-67`](../../decisions.md#hook-67-when-a-step-of-the-hooks-release-gate-counts-against-a-candidate) and [`HOOK-68`](../../decisions.md#hook-68-the-hooks-release-gates-probe-trades-and-missing-fee-accounts) changed in `39abfc4`, with `HOOK-64` and `HOOK-70`):

- On a config copied from the cluster, any trade or refusal step, the probe's sizing counting as the buy's, is excused when the deployed hook, run on the same config, gets the identical outcome and the failure did not start in the hook: the same instruction error starting in the same program, which is not the hook, or for a failure no program raised, the same message (`programs/containment-hook/tests/release_gate.rs:1163-1190`, `:1196-1203`, `:1209-1232`).
- A refusal the hook let through, a panic of the gate, the decode, the home market's reading and the unlock steps always count, and each excuse is recorded in its step and in the report's `excused` list.
- The gate's own fresh tax and buy wall markets, each bound and seeded with the candidate, run every trade, refusal and unlock step a contained config gets, never excused (`programs/containment-hook/tests/release_gate.rs:2579-2602`), so every run tries every rule of the hook on the strategies the cluster runs, whatever the cluster holds.
- An excused or failed step no longer ends the config's steps: where the buy delivered nothing the trader's account is credited in the VM (`programs/containment-hook/tests/release_gate.rs:1780-1789`).
- The refused buy runs first, at a size the strategy quotes at least one unit kept for, on the state the probe priced, so the strategy delivers and only the hook can refuse it (`programs/containment-hook/tests/release_gate.rs:1604-1608`, `:1669`, `:1726-1752`).
- The probe's first size is worked out in 128 bits and clamped (`programs/containment-hook/tests/release_gate.rs:1590-1596`), and a panic while reading one config is that config's counted failure, never an abort of the gate (`:1258-1273`).

`buy-wall-gate test-builds` now also builds two broken hooks (`programs/buy-wall-amm/gate/src/stranding.rs:405-450`), and the suite passed on the merged branch, 550 tests and 0 failed.

### R2G-01 (R2-H2): a quote mint of 20 or more decimals panics the hook gate

What: `size_buy` started at `10u64.pow(decimals) / 100` (`programs/containment-hook/tests/release_gate.rs:1512-1519`), and `10^20` is past `u64::MAX`, so it panicked with overflow checks on (`programs/Cargo.toml:78-79`); nothing contained it, since `gate_with` mapped every config with no `catch_unwind` (`programs/containment-hook/tests/release_gate.rs:2399-2409`), and the panic ended the live test before it wrote its report (`:3686-3707`), so `pre-deploy.sh` refused (`programs/containment-hook/scripts/pre-deploy.sh:81-87`).
Neither `bind` (`programs/containment-hook/src/instructions/bind.rs:161-180`), the router nor the tax AMM (`programs/tax-amm/src/params.rs:50-73`) limits a quote mint's decimals.
The expression dates from #74 (`af01f5b`) and C025's fix (`bbef8a4`) kept it.
Why it matters: one planted open tax home, about 0.022 SOL of rent, renewable with a new mint, refused every hook deploy, emergency fixes included, until the config unlocked.
The gate re-review rated it Medium, as C003; the verification rated it Low; not High, since no funds move and a host-only change cures it.

What was done: the probe starts at 0.01 of the quote mint where that fits and at its bound where it does not, worked out in 128 bits (`programs/containment-hook/tests/release_gate.rs:1590-1596`), and each config runs under `catch_unwind` (`:1258-1273`), a panic being that config's counted failure, never excused (`:1152-1153`).

Regression tests: `sos_r2g_01_a_quote_mint_of_20_or_more_decimals_does_not_abort_the_gate` (quote mints of 20 and 30 decimals) and `sos_r2g_01_a_panic_on_one_config_is_that_configs_failure` (`programs/containment-hook/tests/release_gate.rs:4865`, `:5039`).

### R2G-02 (with R2-H1): a thin or priced-past tax home makes the probe give up with a failure no rule excused

What: the probe doubled until the strategy quoted two units kept, and otherwise failed with "the last quote: it quoted N units of the token" (`programs/containment-hook/tests/release_gate.rs:1521-1548`), a message naming no program, so `shared_failure` never excused it, even when the deployed hook's run gave it word for word (`:1123-1128`).
Two shapes reach it for rent, since the tax AMM accepts any virtual reserve and lets the virtual side be seeded with nothing (`programs/tax-amm/src/params.rs:50-73`, `programs/tax-amm/src/instructions/seed.rs:132-133`, `:174`):

- R2-H1, a thin home: 2 token units with the virtual reserve on the quote side quote at most 1 unit to any buy under constant product (`programs/tax-amm/src/pricing.rs:255-263`); the probe gave up after 39 quotes, the last at 2,748,779,069,440,000,000 lamports, for about 0.019 SOL (18,952,080 lamports of rent, about 30,000 in fees and 1 seeded lamport).
- R2G-02, a priced-past home: 3 token units and a virtual SOL reserve of 4e18 or 5e18 lamports quote at most 1 unit to every probe up to the same bound (`programs/tax-amm/src/pricing.rs:106-118`, `:185-200`).

Why it matters: C025 was Low because pricing a buy wall home past the probe locked about 2.2 SOL; a tax home's virtual reserve does it with no capital, so the veto of every hook deploy, emergency fixes included, cost rent only, as C003: Medium.
The verification counted R2-H1 as C025's residual and C026's case, and showed the spec's new sentence that no planted state can veto the gate false.

What was done: the probe's give-up is a trade step's failure like any other, excused when the deployed hook's run gives the identical message, which it does, since the probe only simulates the strategy and no hook can change what it finds; and the refused buy runs at a size quoted one unit, so on a thin home the hook alone refuses it (the redesign above; spec corrected at `docs/spec/containment-hook.md:425`).
Without a deployed hook, as at a first deploy, the failure still counts (the residual in [Left open](#left-open)).

Regression tests: `sos_r2g_02_a_tax_home_priced_past_the_probe_does_not_veto_the_gate`, which also checks that the failure counts with no deployed hook, and `sos_r2_h1_a_thin_tax_home_does_not_veto_the_gate` (`programs/containment-hook/tests/release_gate.rs:4892`, `:4947`).

### R2G-03: a shallow tax home fails the refused buy in the tax AMM before the hook runs

What: the probe buy ran first, then the buy into an account whose owner can change with the same amount on the state the probe left (`programs/containment-hook/tests/release_gate.rs:1600-1650`); on a pool the probe nearly drained, the tax AMM priced the second buy at 0 and refused it with `ZeroOutput` before any token left the vault (`programs/tax-amm/src/pricing.rs:205-243`), so the hook never ran, the step failed (`:591-607`), and refusal steps were never excused (`:1146`).
The tax AMM sets no minimum seed (`programs/tax-amm/src/instructions/seed.rs:174`) and `bind` reads no reserve.
In the exact model, 3 token units against 1,000,000 lamports (real or virtual) at 0 to 300 bps: the 0.01 SOL probe buys 2 units and the refused buy of 0.01 SOL is priced at 0; a 1,000-unit control still prices it (43 units).
Why it matters: planted for rent plus 3 token units and 0.001 SOL, renewable, refusing every hook deploy with no rule to help: Medium.
It predates #373, round 1 did not report it, and it voided the invariant the round 1 fixes state (`programs/containment-hook/tests/release_gate.rs:3724-3727`).
The buy wall AMM is not a practical route: `MIN_LIQUIDITY` makes a 4-unit curve cost about 250 SOL.

What was done: the refused buy runs first, on the state the probe priced, at the probe's size or the first size quoted one unit kept, so the strategy prices it as it priced the quote and only the hook can refuse it (the redesign above).

Regression test: `sos_r2g_03_a_shallow_tax_home_does_not_veto_the_gate` (`programs/containment-hook/tests/release_gate.rs:4975`), which passes with no deployed hook at all.

### R2G-04: the live gate can pass a candidate having run no trade and no hook refusal

What: an excused buy or sell returned from the config's trade steps (`programs/containment-hook/tests/release_gate.rs:1625`, `:1704`, the excuse applied afterwards at `:1151-1169`), so the refused buy, the direct `Execute`, the sell, the fee account and the wallet-to-wallet transfer did not run for that config; a waiting home never ran the account-owner refusal (`:1651-1655`); and the fresh binds bound, revoked and seeded but never traded (`:2269-2327`, `programs/containment-hook/tests/support/mod.rs:493-523`).
So a candidate that refuses buys out of the vault, or drops the `ImmutableOwner` check, passed the live gate on a devnet whose contained configs were all waiting, excused or unlocked, which devnet will be once its last contained config unlocks (round 1 counted one, about 13 days from 2026-12-09) until #375's homes exist.
Why it matters: CI still ran every step on the committed fixtures and `deploy-devnet.sh` deploys only `origin/main`, but the deploy path's own check of the candidate binary depended on cluster state: Low, as the buy wall gate's R2G-03.

What was done: the gate's own fresh tax and buy wall markets run every trade, refusal and unlock step, never excused, and an excused step no longer stops the later steps (the redesign above).
The two broken hook test builds, `hook-lets-transfers-through` and `hook-skips-immutable-owner` (`programs/buy-wall-amm/gate/src/stranding.rs:405-450`), are each refused on the fresh markets with every cluster config hostile or waiting.
The re-review's side point, that the C043 cure skips a fee account address holding any lamports, is unchanged (`programs/containment-hook/tests/release_gate.rs:1335-1341` at `4e22798`); such a home's trade steps fall under the relative rule, and the fresh markets carry the coverage.

Regression tests: `sos_r2g_04_every_gate_run_trades_and_refuses_on_its_own_fresh_markets`, `sos_r2g_04_an_excused_step_does_not_stop_the_later_steps`, `sos_r2g_04_a_broken_hook_is_refused_on_the_gates_own_markets_whatever_the_cluster_holds` and `sos_r2g_04_a_hook_skipping_immutable_owner_is_refused_with_only_a_waiting_home` (`programs/containment-hook/tests/release_gate.rs:4289`, `:4997`, `:5190`, `:5225`).

### R2G-05: the hook gate depends absolutely on devnet's buy wall AMM accepting the tree's launch

What: since C005 devnet's buy wall AMM is dumped whenever deployed and the gate refuses a devnet run without it (`programs/containment-hook/scripts/pre-deploy.sh:61-78`, `programs/containment-hook/tests/release_gate.rs:3465-3470`); the fresh buy wall bind runs the tree's harness launch on that ELF (`:2301-2327`) and is never excused (`:2348-2354`, `:1146`).
So any tree change to the buy wall's creation or seed interface, or any buy wall regression of contained seeds on devnet, refused every hook candidate, emergency fixes included, until a buy wall release landed, with no override.
Why it matters: only our own deploys or tree cause it, so Low.

What was done: `HOOK_GATE_ALLOW_STALE_BUY_WALL`, set to why, runs the fresh buy wall bind and its market's steps on this tree's harness build when the cluster's buy wall AMM refuses the launch, saying both (`programs/containment-hook/tests/release_gate.rs:2510-2543`), and the report records the reason (`:3955`); without it nothing changes, so C005's deploy order still holds.
The re-review's fix, excusing the bind by the relative rule, was not taken: `HOOK-64` records that it could pass a hook that binds no buy wall market.

Regression test: `sos_r2g_05_an_override_runs_the_fresh_buy_wall_market_on_the_trees_build` (`programs/containment-hook/tests/release_gate.rs:5258`).

### R2G-06: the freeze gate reads a hook gate report pre-deploy no longer writes (Info)

The same problem as R2-01, rated Info as fail-safe; fixed with it in `4e22798`.

### R2G-07: the buy wall counters rule checks the wiring, not what the fee means (Info)

The counters rule takes the expected fee from `buy_wall_amm::pricing::quote` of the gate's tree, which is the candidate's tree (`programs/buy-wall-amm/gate/src/check.rs:1352-1368`, `programs/buy-wall-amm/src/books.rs:130`), so it pins that a swap books `priced.fee` and that nothing else moves the counters, not that `priced.fee` is the spec's fee; a build reporting a fee decoupled from what it subtracts keeps every quote.
It also never judges the own markets' wall-crossing swaps, which `Lab` makes before the rule starts (`programs/buy-wall-amm/gate/src/check.rs:492-515`, `:396-421`).
Not gated: it needs our own deliberate change, within the trusted-key class of C006 (the hook's H018, the buy wall AMM's H034), and the fuzzer's independent ledger rule stops an accidental one in CI.

### R2G-08: kept census reports and per-config cost grow with planted configs (Info)

Every passing devnet run keeps a report holding every config's reading (`programs/containment-hook/scripts/pre-deploy.sh:99-105`), and anyone adds configs for rent, so the committed files grow by deploys times configs; a census report's mints are read whatever hook program it records (`programs/containment-hook/tests/release_gate.rs:1981-1985`, `recordedSourcesOnDevnet` in `programs/containment-hook/scripts/freeze.ts`); and each contained config costs five VMs, ten with an excuse, each loading the whole snapshot (`programs/containment-hook/tests/release_gate.rs:1207`, `:1161`, `:466-468`), so planted configs cost the gate quadratically.
No veto and no false pass: a slower gate and a heavier repository; not gated.

## The code review of #379

The branch's pull request, [#379](https://github.com/imDev2023/testing-pipeline/pull/379), was reviewed with `/code-review` at high effort on 2026-12-09.
It found three bugs, all in the branch's own new code and none in a program, and one nit; each bug is fixed with a test.

- **The hook gate's report listed its own fresh markets as recorded mints** (`13cb41d`): a census report names the gate's own fresh mints with their configs, in its fresh markets and binds, which live only in the gate's VM, and both record scanners, Rust `contained_mints_of_record` in `programs/containment-hook/tests/release_gate.rs` and TypeScript `recordedSourcesOnDevnet` in `programs/containment-hook/scripts/freeze.ts`, would have taken them as recorded devnet mints, blocking the next deploy and the freeze.
  A census report's recorded mints are now its configs only; pinned by `sos_c044_a_record_of_any_name_naming_a_contained_mint_is_read`, extended with a fresh market and bind, and the freeze gate test "a census report names only its configs as recorded mints, never the fresh mints of the gate".
- **The freeze gate did not read the report's overrides** (`591fe66`, with the spec and `HOOK-63` in `f3c1c5f`): `--freeze` now refuses a hook gate report made with `HOOK_GATE_ALLOW_STALE_BUY_WALL` or `HOOK_GATE_ALLOW_FEWER`, since such a report does not show the three builds were tested together; pinned by the freeze gate test "the freeze refuses a hook gate report made with an override that weakens what it shows".
- **The buy wall gate's counter rule judged a swap that landed but received other than its quote as "no swap"** (`c711fb4`): such a swap fails its swap step but moved the counters as a swap does, so the rule refused it as a failed swap that moved them; it now counts any landed swap, proven by a new test build, `quote-short`, which `a_swap_that_lands_off_its_quote_is_still_a_swap_to_the_counter_rule` (`programs/buy-wall-amm/gate/tests/stranding.rs`) shows refused on its swap steps only, never on the counters.
- **Nit, kept on purpose**: the hook repeats the buy wall AMM's share numbers (and its reserve length) as a compile-time pin in `programs/containment-hook/src/buy_wall_market.rs`; the register's Follow-ups record it as a deliberate review tripwire, which fails the hook's build when those values move, so `HOOK-61`'s cost table and Aviary's panel are reviewed with the change.

`main` was merged into the branch on 2026-12-10 (`eacae46`), and the full suite passed again, 551 tests and 0 failed.

## The owner's answers

The owner answered on 2026-12-10, in the hardening session, recorded on #374 ([the answers](https://github.com/imDev2023/testing-pipeline/issues/374#issuecomment-7573692761)): **1a 2a 3a**, each the recommended answer, each a default MetalLegBob may change.

- **1a (C001, Medium): fixed.** `bind` refuses a buy wall market whose reward share is above 0 unless its rewards recipient is the market's own stake pool (`RewardShareNotStaked`, [`HOOK-71`](../../decisions.md#hook-71-a-buy-wall-home-markets-reward-share-goes-to-its-stake-pool)); `pay_rewards` is refused while the token is contained and the share reaches stakers after the unlock.
  C008, C001's multi-day extension, and C013, the rewards role passing the share to any wallet with no trade, are closed by the same fix.
  `HOOK-61` and `HOOK-62` were changed with it.
  Regression tests (`programs/containment-hook/tests/sos_buy_wall_bind.rs`): `sos_c001_bind_refuses_a_buy_wall_market_whose_reward_share_goes_to_a_wallet`, `sos_c001_bind_accepts_a_buy_wall_market_whose_reward_share_goes_to_its_stake_pool`, `sos_c001_bind_accepts_a_buy_wall_market_with_no_reward_share` and `sos_c001_staked_rewards_cannot_be_paid_while_contained`.
  The residual is C002, signed off by 3a.
- **2a (C018, Medium): accepted as a disclosed Low.** It is disclosed in the spec's "The wall while contained" ([`docs/spec/containment-hook.md`](../../spec/containment-hook.md#the-wall-while-contained)); the keeper runner's mitigation, a priority fee on `place_wall` and landed `SwapThisSlot` refusals not counted towards the daily cap, is handed to #375.
- **3a: C002, C012, C019 and C024 signed off as disclosed Lows.** C013 was on the sign-off list too, but is now closed by 1a's fix.

Each accepted Low has a row in [sign-offs.md](sign-offs.md).

## Left open

- The redesign's residual (Info): at a first deploy, with no deployed hook, every failure counts, so a hostile home could veto it; devnet's hook is deployed, and a new cluster has no planted configs before its first deploy.
- On devnet every buy wall gate record lacks `contained_hook_sha256` (R2-02's evidence), so since `17211e0` the devnet dry run of `--freeze` reports a refusal until a buy wall gate run records one naming this hook.
- Residuals the verification recorded and round 2 did not change: C004's stored fixture and weak `contains("6")` check, C010's trusted third-party payer, C020's unchecked `ZeroOutput` and the tax home's broad skip in invariant 5, C042's tax side and C043's prefunded fee address.
- The Lows the owner accepted on 2026-12-10 (answers 2a and 3a on #374): C018, C002, C012, C019 and C024, each with its row in [sign-offs.md](sign-offs.md).
- #375: its buy wall launch record names each mint with its config PDA (R2-07), beside round 1's hand-offs (the revocation and seed in one transaction, the launch script's buy wall path, the keeper's comments, the hook bytes check) and, by answer 2a, the keeper runner's `place_wall` with a priority fee and landed `SwapThisSlot` refusals not counted towards the daily cap (C018).
- Before any mainnet deployment: freeze the three programs together through the freeze gate, re-run this review, and keep an independent external security review on the launch checklist, which this internal review does not replace.
