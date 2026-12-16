# Lending AMM: review of the vault signing path of #411

A review of `programs/lending-amm` scoped to what [Lending AMM: answer pipeline_check_seed](https://github.com/imDev2023/testing-pipeline/issues/411) changed, run on 2026-12-16, as #409's round 3 was for the tax AMM ([`docs/security/tax-amm/round-3.md`](../tax-amm/round-3.md)) and #410's for the buy wall AMM ([`docs/security/buy-wall-amm/graduation-round-1.md`](../buy-wall-amm/graduation-round-1.md)).
It is not an audit and no external review has been done; [README.md](README.md) says what was reviewed before and how.

## What changed, and why it was reviewed

Pipeline UBC 1.3, Pipeline's launch curve, asks a graduation target's `pipeline_check_seed` at every launch, and graduates only into a market whose declared vaults its market state owns, with no delegate and no close authority.
So the lending AMM gained `pipeline_check_seed`, which runs the one validation `pipeline_seed_liquidity` runs first (`seed_request.rs`, `LENDING-113`), refuses a contained token at both (`LENDING-114`), and, by the owner's choice of 2026-12-16 for all three AMMs (`TAX-67`, `POOL4-77`), gives a market `pipeline_seed_liquidity` creates vaults and a cToken account owned by its market state, a PDA that signs every transfer out of them and every Kamino deposit and redeem, at market state version 2 (`LENDING-116`); a router-created market keeps its vault authority at version 1, and every instruction refuses a newer version (`LENDING-117`).
That is a new signing path for a deployed program that holds LPs' liquidity and lends it to Kamino, so the review is scoped to it.

## How it was run

- Stronghold of Security's context phase as three agents, each through one lens on the whole program with the change marked: access control, signers and PDA authority (L1); token programs, CPI, account validation and the agreement of the check with the seed (L2); state layout, upgrades and integrations, the release gate, Pipeline UBC 1.3's graduation, Aviary, the keeper and the demo scripts (L3).
- The developer answered each finding in code, tests or the spec; a fourth agent then checked every answer against the fixed code and re-reviewed the fixes unanchored (Stronghold of Security's verify phase), finding V-01 to V-05, which were answered the same way.
- The agents read code only and built and ran nothing; the developer ran every test on both cluster builds, the demo on a local validator, and Pipeline UBC 1.3's launches into the lending AMM on a local validator with UBC cloned from devnet.
- Code locations are relative to `programs/lending-amm/`.

## Summary

- No Critical, High or Medium was found; the four Lows (L2-01, L3-01, L3-02, V-01) are fixed, every test gap but one that predates #411 (L3-03, closed since by #448) and part of L1-02 is closed, and the Info notes are fixed or recorded.
- Nothing but the intended paths gets the market state's signature: `LendingAmmMarket::vault_signer` is the one place that decides who signs, signs as the state only when its stored seeder, mints, fee and bump derive the state's own address and its version and holder agree, and every CPI it signs is to SPL Token, Token-2022 or klend (checked first by `KaminoAccounts::check`), each from an address-checked source; Token-2022 passes a transfer hook no signature of the holder.

## Findings

| ID | Severity | Finding | Disposition |
| --- | --- | --- | --- |
| L2-01 | Low | Lamports sent beforehand to a seeded market's wrapped SOL vault address, known at launch, become wrapped SOL when the vault is created, so it opens holding more than left the launchpad's escrow; a launchpad comparing the two could be blocked by anyone | Fixed (`LENDING-119`): `token::create_pda_account` moves what a vault or the cToken account held above rent to the market state, where nothing counts it, not to the payer, whose balance a launchpad may check only falls (the stand-in launchpad does); `lamports_sent_to_a_vault_before_graduation_never_become_its_balance` |
| L3-01 | Low | A rollback to a build before #411, which reads no version, would quote a version 2 market and take deposits into it while every payout failed | Fixed: the spec, `LENDING-117` and `docs/toolchain.md` say no upgrade goes back past #411 once a version 2 market exists; the release gate refuses such a build on that market (its payouts fail where the deployed build's pass) |
| L3-02 | Low | The release gate checked a candidate on a seeded market only when the cluster held one, and no test build mishandled the new path | Fixed (`LENDING-102`, `LENDING-103` changed): every gate run seeds a second market of its own whose state holds its vaults, every step counting, and the test build `seeded-signs-as-authority` is refused there and on a cluster's seeded market (`gate/tests/empty_cluster.rs`, `gate/tests/seeded.rs`) |
| V-01 | Low (gate) | The gate's own seeded market only checked that the candidate agrees with itself, so while a cluster holds no version 2 market it passed a build whose seeded markets' vaults are their vault authority's again (a rollback past #411), into which Pipeline UBC could never graduate | Fixed: the gate's seeded market asks `pipeline_check_seed` first, then checks version 2, the holder byte and that each vault and the cToken account is the market state's alone, from the bytes; the test build `seeded-vaults-held-by-authority` is refused there; the no-rollback rule covers a cluster with a UBC launch targeting the lending AMM |
| L1-04 | Info | `add_liquidity` took deposits into a market whose version and holder disagree, which signs for nothing | Fixed: `add_liquidity` refuses it (`LendingAmmMarket::holder_agrees`); `the_vault_holder_and_the_version_must_agree` |
| L1-06 | Info | The market state, or another of the market's accounts, as the LP recipient strands the first deposit's shares without counting them as locked | Fixed (`LENDING-118`): the seed refuses the market state, both vaults, the cToken account and the LP mint; `the_markets_own_accounts_are_refused_as_the_lp_recipient` |
| L1-05, L2-04, L3-04 | Info | The release gate resolved a payout's hook accounts with the vault authority as the transfer's owner, wrong for a seeded market of a hooked token | Fixed: `MarketView::vault_holder` (`gate/src/session.rs`) |
| L1-03 | Info | The list of state-held versions named the newest seeded version, so raising it would drop version 2 | Fixed: a literal list, with compile-time checks that version 2 is its first, the newest seeded version its last and the router's never in it |
| L2-02, L2-03, V-02 | Info | The validation's documentation named only a deprecated reserve among the seed's later refusals, and overclaimed that nothing on the mints can change between a launch and its graduation | Fixed in `seed_request.rs`, the spec and `LENDING-113`: any reserve check failure, a live hook or freeze authority acting, and an upgrade, which must keep every rule |
| V-03 | Info | Arithmetic in the spec's compute notes, and a seed into addresses sent lamports beforehand unmeasured | Fixed: the figures, the UBC launch's 5,681 units for the check, and the transfers' cost, inside the ceiling |
| V-04 | Info | The move of lamports at creation was described only for seeding, and the metadata did not say the check can't see the LP recipient | Fixed: the spec's "Creation parameters", `init_market.rs` and `metadata.json` |
| V-05 | Info | A misplaced doc comment in `gate/src/session.rs` | Fixed |
| L1-07, L3-08 | Info | Stale wording in `lock_lp.rs` and the spec | Fixed |
| L3-06 | Info | `metadata.json` describes the new build from `main` before devnet runs it | Recorded: the metadata is pinned to the deployed commit after the devnet upgrade, as #443 did for the buy wall AMM |
| L3-07 | Info | The crate version and `security.txt` stayed 0.1.1 | Fixed: 0.1.2 |
| L3-09 | Info | The generated client's `pipeline_seed_liquidity` builder now takes one `SeedRequest` and its instruction enum was renumbered | Accepted: the bytes on the wire are the same and nothing in the repo calls the builder or stores the numbers |
| L1-01, L3-05 | Test gap | The fuzzer never checked that a market's fixed fields, its holder and its accounts' owners stay as created | Closed: the invariant `FIXED` in `tests/common/fuzz.rs` |
| L1-02 | Test gap | Nothing showed a transfer hook never gets the market state's signature | Partly closed: `the_market_state_among_a_hooked_payouts_hook_accounts_changes_nothing` shows a caller appending the state changes nothing, but no test hook names the transfer's authority among its extra accounts, so Token-2022's removal of signer flags from a hook's accounts is relied on, not tested here, as for the tax AMM's open H002 |
| L1-08 | Test gap | The disagreement test left out the cash removal and `remove_lent_side` | Closed |
| L2-05 | Test gap | The property test graduated with the amounts it checked, never more | Closed: `graduation_takes_more_than_the_check_was_asked_about` |
| L3-03 | Test gap, before #411 | The release gate's replay never removes liquidity, whose signer this change moved | Fixed in [#448](https://github.com/imDev2023/testing-pipeline/issues/448) (`LENDING-101`, `LENDING-103` changed): on every market of the cluster and its own two, the gate's LP adds a deposit and removes it in cash, in kind and by the lent side alone, each paying exactly the share maths' parts, and the test builds `in-kind-reads-kamino`, `cash-removal-redeems-nothing`, `in-kind-keeps-the-totals`, `deposit-values-the-ctokens-alone` and `deposit-records-ctokens` are refused wherever the market holds cTokens (`gate/tests/removals.rs`); the program's tests run every removal on seeded markets too (`tests/seeded_vaults.rs`, the fuzzer) |

## Checked and holding

- Every live devnet market is version 1 with the new byte 0, read as before; a market seeded before #411 (version 1, a seeded address, its vault authority holding its vaults) keeps the authority path, and `a_market_seeded_before_411_keeps_its_vault_authority` runs every path on one.
- `NewerStateVersion` is on every account struct that loads the market state, and `a_newer_version_is_refused_by_every_instruction` covers each.
- The check writes nothing, needs no signer and agrees with the seed: the same Anchor types on the mints and token programs, then the one validation; the property test compared 2,000 draws.
- klend sees the same owner on both sides of a deposit and a redeem, run on the real devnet and mainnet klend bytes in every test.
- The IDL, the generated client, Aviary's decoders and test fixtures, the keeper, the demo and `ubc-launch.ts`'s lending target agree with the program.
