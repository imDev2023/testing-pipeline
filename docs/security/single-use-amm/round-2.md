# Single-use AMMs: review round 2

Round 2 of the internal adversarial review of the single-use AMM template, run on 2026-12-08 after round 1's fixes landed on the hardening branch of [Single-use AMMs: hardening of the template](https://github.com/imDev2023/testing-pipeline/issues/337).
It is not an audit and no external review has been done; [README.md](README.md) says what was reviewed and how, and [round-1.md](round-1.md) describes each original finding.
Round 2 had three parts:

1. **Verification** of every confirmed or potential finding of round 1 (39, S001 included) and of the review items S002 and S003, in Stronghold of Security's verify phase, against the branch at `cb492f05`: each finding's location read in the template and its three renders, each fix read as a diff from `b41f1906`, and each named regression test reasoned against the code at `b41f1906`.
2. **A re-review of the program code the fixes changed**, `git diff b41f1906..HEAD -- templates/single-use-amm/src`, read in the three rendered examples, by an agent looking for new weaknesses rather than checking the old findings.
3. **A re-review of everything else the fixes changed**: the generator and its tests, the test harness, the hardening tests, the fuzzer, the demo script and the metadata.

The agents read code only.
Verification and the program re-review each ran exact-integer Python models of the fixed-price sale under the new charge and refund (20,000 random sequences of buys and sales each, the refund's backing holding at every step); the other re-review ran only `node scripts/single-use-amm.mts check`.
No build, test, Kani or Z3 proof was run by the agents; the session runs those.
Code locations are relative to `templates/single-use-amm/`, which renders to every example, unless they start with `scripts/` or `programs/`.

## Summary

- Verification found 14 of round 1's findings fixed, 6 partially fixed, 19 open for the owner's decision or sign-off as round 1 recommended, none not fixed and none regressed.
- Of the partial fixes, three were completed by round 2's own fixes: H074 by the rule-set check (R2-O11), H075 by the name check whenever a program is made (R2-O09), and H003's test gap by `sos_h007` covering every quote mint; H014, H063, H067 and H022 keep the remainder round 1 lists, signed off by the owner's answer 5a.
- The per-side `settle` (S002) and the fixes that landed after their investigation (S003) were reviewed in full, with no defect found.
- The re-reviews found no Critical or High finding and no Medium in the programs.
  Two Mediums were in the tests, R2-O01 (a router error could pass for the strategy's refusal) and R2-O04 (the fuzzer no longer reached token donations), and both are fixed.
- Of the 21 new findings, 14 are fixed on the branch and 7 are open, each with its reason below; with the verify phase's two items (N2 and H008's memo test), they are signed off by the owner's answer 5a of 2026-12-09, as round 1's are ([sign-offs.md](sign-offs.md)).

## Verification of round 1

| Status | Count |
| --- | --- |
| Fixed | 14 |
| Partially fixed | 6 |
| Not fixed | 0 |
| Open for the owner (decision or sign-off) | 19 |
| Regressed | 0 |

Status is the verifier's verdict on the code at `cb492f05`; the disposition is as of 2026-12-08, with round 2's own fixes.
"Question n" is the question on #337 that decides the finding; question 5 is the sign-off of the remaining Lows and Infos, which the owner gave on 2026-12-09 (answer 5a, [sign-offs.md](sign-offs.md)); the last column records each answer.

| ID | Round 1 severity | Verification status | Disposition |
| --- | --- | --- | --- |
| H001 | High | Fixed | Fixed (`SINGLE-26`); the refund's backing re-proved under the ceil charge |
| H007 | High | Fixed | Fixed (`SINGLE-29`); residual signed off (5a) |
| H002 | Medium | Fixed | Fixed with H001 |
| H003 | Medium | Fixed | Fixed (`SINGLE-29`); its test gap, USDC only, closed in round 2 |
| H008 | Medium | Fixed | Fixed (`SINGLE-30`); residual signed off (5a); no dedicated memo test |
| H009 | Medium | Fixed | Fixed (`SINGLE-30`); residual signed off as R2-01 (5a) |
| H030 | Medium | Fixed | Fixed by the whole-supply seed on every rule set (`SINGLE-26`), kept by the owner's answer 1a |
| H016 | Low | Fixed | Fixed |
| H023 | Low | Fixed | Fixed (`SINGLE-28`) |
| H027 | Low | Fixed | Fixed (`SINGLE-27`) |
| H035 | Low | Fixed | Fixed (`SINGLE-18`); its test now covers both vaults of both token programs (R2-O07) |
| H044 | Low | Fixed | Fixed (`SINGLE-31`), an upper bound only, a past `public_at` meaning public at once |
| H015 | Low | Fixed | Fixed (`SINGLE-30`) |
| H014 | Low | Partially fixed | The settle coupling gone; the issuer's power over its own side signed off (5a) |
| H063 | Low | Partially fixed | Never-open and turned-around routes closed; an unusable list authority and extreme prices signed off (5a) |
| H067 | Low | Partially fixed | Quote-mint token refused; stranded donations and rent signed off (5a) |
| H074 | Low | Partially fixed | Completed in round 2: `check` fails unless every rule set has an example (R2-O11) |
| H075 | Low | Partially fixed | Completed in round 2: the name is checked by `update` and `check` too, and a double underscore refused (R2-O09) |
| H026 | Low | Open | Fixed after round 2 by answer 2b (`SINGLE-32`), `sos_h026` |
| H031 | Low | Open | Signed off (5a) |
| H032 | Low | Open | Signed off on devnet (4a); the mainnet rule in `SINGLE-05` |
| H033 | Low | Open | Signed off on devnet (4a); the mainnet rule in `SINGLE-05` |
| H034 | Low | Open | Signed off (5a) |
| H036 | Low | Open | Disclosed in the spec and signed off (3a) |
| H043 | Low | Open | Signed off (5a) |
| H059 | Low | Open | Signed off (5a) |
| H072 | Low | Open | Signed off (5a); mainnet checklist |
| H073 | Low | Open | Signed off (5a); mainnet checklist; fails closed |
| H080 | Low | Open | Signed off (5a) |
| S001 | Low | Open | Signed off (5a) |
| H057 | Info | Fixed | Fixed: the refund path is live and tested |
| H022 | Info | Partially fixed | The overcharge half removed; the unbounded price ratio signed off (5a) |
| H060 | Info | Open | Signed off (5a) |
| H062 | Info | Open | Signed off (5a); since `SINGLE-32` the seed leaves at least a second of buying before `closes_at` |
| H066 | Info | Open | Signed off (5a) |
| H068 | Info | Open | Signed off (5a) |
| H069 | Info | Open | Signed off (5a) |
| H046 | Info | Open | Signed off (5a) |
| H076 | Info | Open | Signed off (5a) |

Each regression test was checked to fail on `b41f1906`: there, a partial seed is accepted (`sos_h001`, `sos_h030`), creation with the token on USDC succeeds (`sos_h007`), the self-transfer swap succeeds and moves the reserves (`sos_h016`), the quote charges the whole input (`sos_h023`), the seed at the close is accepted (`sos_h027`), a frozen vault is seeded or refused by the token program rather than the strategy (`sos_h035`), a `public_at` past 90 days is accepted (`sos_h044`), and the old `settle`, taking no side, reverts on the frozen payout and holds back the other side (`sos_h009`).
None of the open findings' code changed in a way that alters round 1's analysis, and the spec sentences round 1 asked for (H031, H032, H033, H034, H036, H043, H066, H080) are still to be written.

### The per-side settle and the late fixes

- **S002**, the per-side `settle(mint_index)` (`17e41431`), was read in full: `mint_index` above 1 is refused first; `seeded` and the close are still required, and each call pays a vault's whole current balance, so a repeat pays 0 or a later donation, never a second share; every account of both sides is still checked whichever side is paid, while the unpaid side's payout account is compared by key only and never read, so its state cannot block the paid side; trades are refused from `closes_at` by time and by `settled`, so no trade can follow any settle; and the fuzzer settles single sides and both, after donations.
  Conclusion: sound, breaking every cross-party path of round 1's chain 4.
- **S003**: the swap's token-program checks and its refusal of the output vault as the trader's output account (`32c45a56`) sit before any transfer in all three renders and only refuse; the generator's name check and zero-program exit are as round 1's H075 and H074 say; the frozen-vault check (`b81f9998`) reads the state byte at offset 108, right for both token programs, and its new error is appended last, so no earlier code moved.
- A scan of the lines the fixes added for the static patterns of round 1's pre-scan found no new hot spot: every new index is bounded before use, every new cast fits, and every new check only refuses.

### Notes of the verify phase

| Note | What it says | Disposition |
| --- | --- | --- |
| N1 (Info) | `settled` is set by the first side's settle, so it no longer means both vaults were paid | Fixed as R2-03 |
| N2 (Info) | Since the refund path is live, a trader whose Token-2022 input account requires memos has every refunding fixed-price swap refused, the refund carrying no memo | Signed off (5a): it hurts only that trader, who chose the requirement and can lift it, and is the class of a memo-requiring output account, which predates the hardening |
| N3 (test gaps) | No native-mint case for H003 and H007; no dedicated memo test for H008; `sos_h006` passes on `b41f1906` while the file's header said every test fails there | The native mints are covered by `sos_h007` and the header names `sos_h006` as a guard (R2-O03); the memo test is signed off (5a), since a memo refusal is a refused transfer on one side, the path `sos_h009` exercises |
| N4 (wording) | The spec called H030's 49.7% "most" of the money side | Fixed: the spec says "a large share" |

## New findings

The 21 findings of the two re-reviews, R2-01 to R2-08 from the programs' and R2-O01 to R2-O13 from everything else's.
"Fixed" means fixed on the hardening branch in commit `a293e427`, after the verify phase.

| ID | Title | Severity | Status | Fix or reason |
| --- | --- | --- | --- | --- |
| R2-01 | A payout account frozen before the seed locks that side's settle for good | Low | Signed off (5a, as H009's residual) | See below |
| R2-02 | The whole-supply rule rests on the shared mint extension allowlist with nothing tying the two together | Low | Fixed | `sos_r2_02_the_whole_supply_seed_rests_on_the_mint_extension_allowlist` pins the allowlist, so widening it for another product fails here first |
| R2-03 | `settled` now means "one side settled", and the reserves disagree with it | Low | Fixed | The spec and `src/state.rs` say `settled` means a first settle ran, and the vaults' balances say what is left to pay |
| R2-04 | A whole-supply seed can still offer only a sliver: the check reads the vault, not the reserve | Info | Signed off (5a) | See below |
| R2-05 | `is_frozen`'s comment named the wrong field | Info | Fixed | The comment names the byte after the delegate |
| R2-06 | A round trip can lose a whole unit, not "less than one" | Info | Fixed | The spec, `SINGLE-22` and `SINGLE-28` say "at most one unit of rounding"; the Proptest asserts `charged - back <= 1` |
| R2-07 | G5's harness renders a dead assignment in two programs | Info | Fixed | The harness builds its rule without it |
| R2-08 | The "append errors last" rule is stated where the template invites breaking it | Info | Fixed | The comment says every later error, of any rule set, goes below the last one, and that `tests/idl.rs` lists the codes |
| R2-O01 | The test harness attributed errors by code number only, and the router's own errors share the numbers | Medium | Fixed | See below |
| R2-O02 | `sos_h009` asserted only that the frozen side failed | Low | Fixed | It asserts the token program's `AccountFrozen` (0x11) |
| R2-O03 | `sos_h006` does not fail on `b41f1906`, though the file's header said every test does | Low | Fixed | The header names `sos_h006` as a guard |
| R2-O04 | The fuzzer no longer reached token donations or any token held outside the market | Medium | Fixed | See below |
| R2-O05 | The fuzzer's settle tally cannot tell a first settle from a repeat, or one side from both | Low | Signed off (5a) | See below |
| R2-O06 | A raw vault edit in `tests/market.rs` lets the harness's supply drift below the balances | Low | Signed off (5a) | See below |
| R2-O07 | `sos_h035` froze only the money vault, of an SPL Token mint | Low | Fixed | It freezes each vault, of an SPL Token mint and of a Token-2022 one |
| R2-O08 | The demo shows a sale before the opening by its quote, not by a swap | Low | Signed off (5a) | See below |
| R2-O09 | A public name could still break generation or be rewritten, and was checked only by `new` | Low | Fixed | Names are checked whenever a program is made, so by `update` and `check` too, and a name with `__` is refused |
| R2-O10 | The generator drops files git ignores silently, and its edge cases are untested | Low | Signed off (5a) | See below |
| R2-O11 | `check` still passed with two of the three examples gone | Low | Fixed | `check` fails unless every rule set has an example; generator test "check needs an example of every rule set" |
| R2-O12 | The settle form's `mint_index` had no description, and the offering page did not say a sale settles each mint on its own | Info | Fixed | The metadata describes it (0 or 1, any other value refused, still with `WrongAccount`), and the offering page says each mint is settled on its own |
| R2-O13 | A duplicated line in the generator | Info | Signed off (5a) | See below |

### The Mediums

**R2-O01** (`tests/common/mod.rs`, `error_code` and `assert_refused`; `tests/fuzz.rs`, `expect`): the harness took the number in `Custom(N)` as the strategy's refusal, but Pipeline's router numbers its own Anchor errors from 6000 too, so `BadInitData` read the same as the router's `NotAdmin` and `WrongAccount` the same as `UnsupportedInterfaceVersion`.
A router refusal could pass for the strategy's, and `sos_h007`, `sos_h028`, `sos_h044` and `sos_h016` rode on it.
Fixed: `error_code` returns a code only when the logs carry the strategy program's own failure line, `Program <strategy id> failed: custom program error: <code>`, so a router error never passes for a strategy refusal.

**R2-O04** (`tests/fuzz.rs`): with the whole supply seeded, the fuzzer's donor and traders held none of the token, so every token donation step hit "nothing left" and no token sent into a vault after the seed, or moved between wallets, was ever fuzzed; money donations remained.
It was the intended narrowing of the whole-supply rule, but nothing replaced the lost paths.
Fixed: the fuzzer donates the token from the trader holding most of it, and the run must reach both "donation of the token" and "donation of the money", so neither can silently go to zero.

### Open findings

Each is signed off by the owner's answer 5a of 2026-12-09 ([sign-offs.md](sign-offs.md)), for the reason given.


- **R2-01** (Low; `src/instructions/settle.rs:111-133`, `src/instructions/seed.rs:91-97`): round 1's H009 residual, seen from the fixed code.
  A non-quote mint's issuer freezes a named owner's associated token account, the proceeds owner's for the money or the seeder's for the token, then revokes its freeze authority as the seed requires; the sale runs, and from `closes_at` every settle of that side fails with `AccountFrozen` and no one can ever thaw it, so that vault's balance stays in the market for good.
  Buyers lose nothing; the named owner does, through an issuer the creator chose, and since `SINGLE-30` the other side is never held back.
  What would close it: at the seed, refuse when a non-quote mint's owner account exists and is frozen, as the vault check does, or let the named owner, signing, settle its side to any account of its own.
  Signed off by the owner's answer 5a, as the H009 residual.
- **R2-04** (Info; `src/instructions/seed.rs:113-126`): the seeder can send all but one unit straight into the token vault and seed one unit, so the check passes while the market trades one unit; nobody is robbed, since every token outside is still a bought one and P6 and the H030 argument hold.
  Open because the stricter check, every unit arriving through the seed, would lose the tolerance of donations before the seed that `sos_h006` pins; any reader that presents a market as "whole supply for sale" must read `reserves[token]`.
- **R2-O05** (Low; `tests/fuzz.rs`): the fuzzer's "settle: settled" outcome does not separate a first settle from a repeat, or one side from both, so a generator change could drop a per-side path from the fuzzer unnoticed.
  Open because the per-side paths are pinned by named tests (`sos_h009` and the rules tests' settle-twice and both-owner cases), so only the fuzzer's tally is coarse; separate outcome labels would close it.
- **R2-O06** (Low; `tests/market.rs:254`): one test adds to each vault with a raw account write, bypassing the harness's supply bookkeeping, and that bookkeeping's cast would wrap silently if the supply ever went negative.
  Open because no seed follows the raw write, so nothing it tests is wrong; a donation helper that goes through the bookkeeping, and a checked conversion, would close it before a whole-supply test copies the pattern.
- **R2-O08** (Low; `scripts/demo.ts`): with the whole supply seeded the demo's payer holds no token before its first buy, so the time-gated and allowlisted demos show a sale before the opening by its quote, not by a swap (`f3863aa3`).
  Open because the rule is proven by G1 and exercised by swaps in the rules tests; a swap back after the first buy would close it.
- **R2-O10** (Low; `scripts/single-use-amm.mts:142-174`): a new template file whose path git ignores is never rendered, silently; a tracked symlink to a directory fails with a bare error; and git's errors and environment are not handled.
  Open because each case touches only a contributor's own files and shows in review or fails loudly, and the ignored-folder case, the one that mattered, is tested; failing on ignored template files and testing the edge cases would close it.
- **R2-O13** (Info; `scripts/single-use-amm.mts:199-200`): one `mkdirSync` line is repeated, predating the hardening; harmless, and open as a tidy-up.

## What was checked and found sound

- The whole-supply rule cannot be bypassed: the mint allowlist admits only a cleared transfer hook and the metadata and group extensions, so a mint's supply is exactly the sum of its accounts' public balances, with no withheld transfer fees, confidential balances, confidential mint and burn, permanent delegate, non-transferable or default-frozen accounts; the native mints are refused as the token and could never pass the check anyway; and the supply's offset is right for both token programs.
- It cannot be griefed: before the seed only the issuer or the seeder can hold the token, a burn only lowers supply, a donation into the vault helps, and the market state is a fresh keypair nobody can occupy first; only the issuer can make a market unseedable.
- Supply borrowed to pass the check can leave the vault only by a buy at the market's price, so repaying the loan is a real purchase whose money, on the sale, backs the lenders' tokens (P6).
- The ceil charge never exceeds the input (P5 in Kani and Z3), so the refund never underflows and comes out of the credited surplus, never out of proceeds or donations; the router measures the net amount sent after the call, so Pipeline's fee is taken on the charge; extreme prices charge correctly.
- Canary's outside-supply check passes a whole-supply seed, and its quoter models the strategy's refund, so `quote_matches_swap` agrees on the now-live refund path.
- The new creation bounds overflow only for clocks within 90 days of `i64::MAX`, refusing then, and Kani's creation rule treats an unreachable bound as a refusal, so the two agree; the new Kani harnesses (N3, P5, G4, G5) and Z3 claims (P5, P6) prove what their comments say, and P6's assumption, that every token outside was bought, is exactly what the whole-supply check enforces.
- Every `sos_` test but `sos_h006` and the round-2 guard `sos_r2_02` fails on `b41f1906`, `sos_h001` and `sos_h030` refuse through the whole-supply check alone, `sos_h023`'s figures are right, the demo's pricing matches the program's for both families, and the settle action's `mint_index` matches the program and fits Aviary's form.

## After round 2

The owner answered #337's questions on 2026-12-09, and answer 2b added a change to the programs after round 2: buys open no earlier than `SEED_BUY_DELAY_SECS`, one second, after the seed, on every rule set, `seed` recording `seeded_at` in the market state and a buy before then refused with `JustSeeded`, appended last (H026, [`SINGLE-32`](../../decisions.md#single-32-buys-open-a-second-after-the-seed)).
A fresh agent re-reviewed that change adversarially, reading code only, as round 2's re-reviews did.
It found no Critical or High finding, and sound: no buy can land in the seed's transaction or second through the quote, the swap or the list; `JustSeeded` is last in every program and `tests/idl.rs` expects it; nothing reads the market account at fixed offsets and no single-use program is deployed; no accepted market is left unseedable or without a buy, and the Kani restatements match the code without a vacuous assumption; the fuzzer states the rule on its own and checks `seeded_at` after every step; and the moved boundaries of `sos_h027` and `sos_h028` are no weaker.

| ID | Finding | Severity | Disposition |
| --- | --- | --- | --- |
| R3-01 | The clock is a slot's time in whole seconds, so after a seed in the last slot of its second the first buyable second is one slot away, and the seeder can have its own buy ready; the spec and `round-1.md` claimed every buyer then reached the market on the same terms | Medium as a claim, Info as a residual | The claims corrected: the spec states the race, and H026's residual is an Info in H066's class ([`sign-offs.md`](sign-offs.md)) |
| R3-02 | The one-second delay was written inline in `rules.rs`, the fuzzer, the harnesses and the demo, not in one named place | Low | Fixed: `SEED_BUY_DELAY_SECS` in `config.rs`, asserted above 0 at compile time, published in the IDL and used everywhere, the demo reading it from the generated client |
| R3-03 | The offering page still gave the earlier mainnet terms and "for everyone at once", and did not list `SINGLE-27` and `SINGLE-32` | Low | Fixed in `apps/terminal-web/src/content/singleUse.ts`, with its test |
| R3-04 | A fixed-price sale seeded two seconds before `closes_at` has one second to buy and the same second to sell back | Info | Stated in the spec's "The fixed-price sale" |

CI's Kani job then failed to finish: the first version of the delay built its refusals in more places, and the fixed-price G5 harness ran for over 16 minutes.
Each rule set now refuses from one place per rule, as before, with the same meaning, and the default tiers verify in 147 s, 250 s and 126 s ([`maths-properties.md`](maths-properties.md)).
