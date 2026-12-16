# Tax AMM: review round 3, the vault signing path of #409

Round 3 of the internal adversarial review of `programs/tax-amm`, scoped to what [Tax AMM: answer pipeline_check_seed](https://github.com/imDev2023/testing-pipeline/issues/409) changed, run on 2026-12-16.
It is not an audit and no external review has been done; [README.md](README.md) says what was reviewed before and how.

## What changed, and why it was reviewed

Pipeline UBC 1.3, Pipeline's launch curve, graduates only into a market whose declared vaults its market state owns, with no delegate and no close authority.
The owner chose on 2026-12-16 (`TAX-67`) that a market `pipeline_seed_liquidity` creates has both vaults owned by its market state, a PDA that signs every transfer and burn out of them in `pipeline_swap` and `distribute`, while a router-created market keeps its vault authority.
That is a new signing path for a deployed program that holds locked liquidity, so the owner asked for a review scoped to it, with regression tests named `sos_<id>`.
The same ticket added `pipeline_check_seed` and the one validation of a seed request (`TAX-64`, `TAX-65`), reviewed as secondary scope.

## How it was run

- Stronghold of Security's context phase as three agents, each through one lens on the whole program with the change marked: access control, signers and PDA authority; token programs, CPI and account validation; state layout, upgrades and integrations (the release gate, the containment hook, Pipeline UBC 1.3's graduation, Aviary and the keeper).
- Their attack ideas were few and concrete enough to settle directly: the developer answered each in code or in the spec, and a fourth agent verified every answer against the fixed code and re-reviewed the changed code unanchored (Stronghold of Security's verify phase).
- The agents read code only, built and ran nothing, and kept their working files in the gitignored `programs/tax-amm/.audit/409/`; the developer rehearsed the outcome on a local validator with devnet's router and UBC 1.3 cloned from devnet.
- Code locations are relative to `programs/tax-amm/`.

## Summary

- No Critical, High or Medium remains; one Medium (V01) and one Low (V02) were found and fixed, one test gap (V03) closed, one design note (V04) accepted as documented, and five Info notes (I1 to I5) closed or recorded.
- Nothing can move or burn a vault's tokens except a router swap's payout and `distribute` of what a slot is owed, on either kind of market: the market state's signature reaches only `TransferChecked` and `BurnChecked`, each with a stored vault as its source, no seeded market's mint can run a transfer hook, and a router-created market can never take the new path, since `TaxMarket::vault_signer` signs as the state only when its stored seeder, mints and bump derive the state's own address, which a keypair never is.

## Findings

| ID | Severity | Finding | Disposition |
| --- | --- | --- | --- |
| V01 | Medium | A rollback to an earlier build would read a seeded market, sign for its vaults as the vault authority, which no longer holds them, and fail every swap and payout in the token program, while the release gate, which only reads and quotes, passed it: graduated markets would quote trades they could not pay, nothing lost | Fixed: a seeded market is version 2 (`SEEDED_MARKET_VERSION`), a router-created one stays 1 (`ROUTER_MARKET_VERSION`, the one the containment hook reads), so every build from #67 on refuses a seeded market (`NewerStateVersion`) and the gate with it; `sos_v01_a_build_that_reads_only_router_markets_refuses_a_seeded_one`; rehearsed on a local validator, where the gate refused devnet's deployed build (`7891f0a9…`) on a graduated market and passed this build |
| V02 | Low | `pipeline_swap` and `distribute` chose the signing account and the seeds in two separate branches; they agreed, but a refactor could part them (liveness only, the token program would refuse) | Fixed: `VaultSigner::account` picks the account whose key the seeds derive |
| V03 | Test gap | The hostile-account tests ran on router-created markets only | Closed: `tests/seeded_vaults.rs` (`sos_v03_*`): the market state in the vault authority's place refused in a swap and in `distribute`, a funded token account the market state owns refused as the output vault, the market state appended among the hook accounts changing nothing |
| V04 | Info | `pipeline_check_seed` accepts a tax recipient equal to the seeded market's own future addresses, which derive from the seeder, so such a launch fails at graduation (`NotAWallet`) | Accepted as documented (`TAX-64`, docs/spec/tax-amm.md "The seed"): only the launcher chooses it, and it can already make any UBC launch ungraduatable by its own unequal taxes or virtual reserve under a tight price tolerance, which no check can see; UBC gives the check no trustworthy seeder |
| I1 | Info | Wording left from before the fixes (who owns the vaults, the version byte, `TAX-56`, `HOOK-43`) | Fixed; `TAX-56` changed with the date |
| I2 | Info | The version guard protects rollbacks to #67's build (`410f4b3`) or later; the first deploy (`274038e`) reads no version byte | Recorded in docs/spec/tax-amm.md, "Upgrades and freezing": the oldest build a rollback may go to once a market has graduated |
| I3 | Info | `STATE_VERSION` should cover every kind of market's version | A compile-time assertion |
| I4 | Info | The invariant fuzzer's fields fixed at creation left out the two new ones | Added |
| I5 | Info | A router-created market derived its vault authority twice per swap and payout (about 1,500 compute units) | Derived once |

## Checked and holding

- Account aliasing: the market state is writable as the strategy's account and a readonly signer in the token CPI; the CPI never changes its data and Anchor writes it after.
- Token-2022: vaults are created with `InitializeAccount3` and no account extensions; changing their owner, delegate or close authority needs the market state's signature on an instruction the program never builds, and CPI guard can't be enabled from a CPI.
- The containment hook reads only version 1, a router-created market; a seeded market never holds a contained token (`TAX-65`), and the hook's verified build is unchanged by #409 (executable hash `3e571bdc…` on main and on the branch).
- Pipeline UBC 1.3's graduation, end to end on a local validator: the seed, `pipeline_market_info`, its price probes through `pipeline_quote`, the router's registration and both fee accounts, then a buy and a sell on the graduated market, the sale paying exactly its quote less Pipeline's fee.
- The keeper and Aviary read the market state through the generated client, which keeps its size; no reader keys on the version byte but Aviary's containment view, which reads home markets only.
