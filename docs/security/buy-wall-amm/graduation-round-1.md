# Buy wall AMM: review of the vault signing path of #410

A review of `programs/buy-wall-amm` scoped to what [Buy wall AMM: answer pipeline_check_seed](https://github.com/imDev2023/testing-pipeline/issues/410) changed, run on 2026-12-16, as #409's round 3 was for the tax AMM ([`docs/security/tax-amm/round-3.md`](../tax-amm/round-3.md)).
It is not an audit and no external review has been done; [README.md](README.md) says what was reviewed before and how.

## What changed, and why it was reviewed

Pipeline UBC 1.3, Pipeline's launch curve, graduates only into a market whose declared vaults its market state owns, with no delegate and no close authority.
The owner chose on 2026-12-16 that seeded markets' vaults are held by their market state (`TAX-67` on #409, applied here as `POOL4-77`): a market `pipeline_seed_liquidity` creates has both vaults owned by its market state, a PDA that signs every transfer and burn out of them (a swap's payout, `place_wall`'s tip, `settle`'s burn, `pay_rewards`, `sweep_fees` and `stream_rewards`), at layout version 2, while a router-created market keeps its vault authority at version 1.
That is a new signing path for a deployed program that holds locked liquidity, so the review is scoped to it, with regression tests named `sos_<id>`.
The same ticket added `pipeline_check_seed` and the one validation of a seed request (`POOL4-74`, `POOL4-75`), reviewed as secondary scope.

## How it was run

- Stronghold of Security's context phase as three agents, each through one lens on the whole program with the change marked: access control, signers and PDA authority (L1); token programs, CPI, account validation and the agreement of the check with the seed (L2); state layout, upgrades and integrations, the release gate, the containment hook, Pipeline UBC 1.3's graduation, Aviary and the keeper (L3).
- Their findings were few and concrete enough to settle directly: the developer answered each in code or in the spec, and a fourth agent verified every answer against the fixed code and re-reviewed the fixes unanchored (Stronghold of Security's verify phase), finding V-01 to V-04.
- The agents read code only and built and ran nothing; the developer rehearsed the outcome on a local validator with devnet's router and Pipeline UBC 1.3 (`ETrmUeg…`) cloned from devnet, and ran the release gate there with devnet's deployed build as the candidate.
- Code locations are relative to `programs/buy-wall-amm/`.

## Summary

- No Critical, High or Medium remains in the program; the one High (L3-01) was in the release gate's own test builds and is fixed, one Low in the program (L1-01 with L2-02) and one in its maintenance (V-01) are fixed, the test gaps (L1-03, L3-02, L3-03) are closed, and the Info notes are fixed or recorded.
- Nothing can move or burn a vault's tokens but a router swap's payout and the keeper jobs' own transfers and burn, on either kind of market: the market state's signature reaches only SPL Token's or Token-2022's `TransferChecked` and `BurnChecked`, each with a stored vault as its source, no seeded market's token can run a transfer hook (`POOL4-75`, `POOL4-48`), and a router-created market can never take the new path, since `MarketState::vault_signer` signs as the state only when its stored seeder, mints and bump derive the state's own address, which a keypair never is, and only at a state-held layout version.

## Findings

| ID | Severity | Finding | Disposition |
| --- | --- | --- | --- |
| L3-01 | High (gate) | The release gate's appended-field stranding test build matched the layout version list as written before `cargo fmt` reflowed it, so it could no longer be built and every test build after it in the list was skipped: CI's proof that the gate catches stranding (`POOL4-44`) would have failed | Fixed: the edit matches `&[ROUTER_MARKET_LAYOUT_VERSION, SEEDED_MARKET_LAYOUT_VERSION]`; every test build rebuilt and passing after the last `cargo fmt` |
| L1-01, L2-02 | Low | Neither creation path refused a fee or rewards recipient that is one of the market's own addresses, which a handover refuses (`POOL4-52`); a launcher could compute a seeded market's state before its launch and strand that role's payouts in a token account no key signs for | Fixed (`POOL4-78`): one list, `state::own_addresses`, refused at creation through the router and through `pipeline_seed_liquidity` and at a handover alike; `pipeline_check_seed` refuses those that exist before the market (the program and both mints); `tests/create.rs`, `tests/check_seed.rs`, and the property test draws them |
| V-01 | Low | The holder rule tied "the state holds the vaults" to one version, so a later layout for seeded markets would have made every version-2 market sign for nothing | Fixed: `STATE_HELD_LAYOUT_VERSIONS`, which a later seeded layout joins, with compile-time checks that each is deployed and not the router's |
| L1-02, L3-05 | Info | The holder flag and the layout version were not checked against each other | Fixed: `vault_signer` signs for nothing where they disagree; `sos_l1_02_the_vault_holder_and_the_layout_version_must_agree` |
| L1-03 | Test gap | Hostile accounts on a seeded market were tested for some instructions only, and the fuzzer's fixed fields left out the new ones | Closed: `tests/seeded_vaults.rs` (`sos_l1_03_*`: `stream_rewards` with the market state as the vault authority, a funded token account the state owns as any vault, the state among the hook accounts), and `parameters_never_change` covers the version, the holder, the bumps, the mints and the vaults |
| L3-02 | Test gap | No test covered a market `pipeline_seed_liquidity` made before #410: a PDA state at version 1 whose vault authority holds its vaults | Closed: `sos_l3_02_a_market_seeded_before_410_keeps_its_vault_authority` runs every path on one |
| L3-03 | Test gap | The layout-2 fixture never replayed staking on a market whose state holds its vaults | Closed: market I in `gate/fixtures/layout-2-synthetic.json`, its stake pool its rewards recipient, two stakers and its stream running |
| L3-04 | Info | The layout-2 fixture is synthetic until devnet's graduation is saved | Accepted: `gate/tests/fixtures.rs` lists version 2 as awaiting a real fixture and fails once one holds it; #410's record PR saves the devnet graduation |
| L2-01 | Info | The check's documentation claimed every opening rule passes at graduation once it passes at launch; UBC's price only rises in between, so the highest opening price could be crossed | Fixed in `seed_request.rs` and the spec: only a launch priced just under 2^48 lamports a unit, a supply of a few tens of thousands of units, could |
| V-02 | Info | A launch whose recipient is one of the seeded market's own addresses passes the check and is refused at graduation | Documented in the spec's "The seed": the check can't see the seeder, the launcher alone chooses that data, and Pipeline's launchpad refunds such a launch |
| L1-04, V-04 | Info | Wording: version 1 is any market whose vault authority holds its vaults, seeded ones before #410 included; a long comment line | Fixed |
| L3-06 | Info | The keeper runner and the gate resolve hook accounts with the vault authority as the transfer's owner | Accepted and noted in `gate/src/session.rs`: no seeded market's token runs a hook |
| V-03 | Info | Creation now derives the stake vault and the stake pool for the recipient rule | Within the ceilings (`tests/compute.rs`) |

## Checked and holding

- Account aliasing and borrows: every path drops its `load()` or `load_mut()` of the market state before the token CPI that takes it as the authority, and writes after the CPI take a fresh `load_mut`; the token programs never write the market state.
- Vaults: created by this program at its PDAs with the market state as owner, no delegate, no close authority and no account extension a holder could later set; an existing vault is accepted only so.
- The check writes nothing and needs no signer, and agrees with the seed: the same Anchor constraints on the mints and token programs, then the one validation; a 5,000-draw property test and a mutation run showed it.
- Rollback: every build before #410 refuses a version-2 market with `NotAMarket`; rehearsed on a local validator, where the release gate refused devnet's deployed build (`46273832…`) on a graduated market and passed every other step.
- The containment hook reads only version 1; a seeded market never holds a contained token; its compile-time checks pin both versions and the 271-byte reserve.
- Pipeline UBC 1.3's graduation, end to end on a local validator: the launch's check, the seed, UBC's check of the vaults' holder, its price probes through `pipeline_quote`, the router's registration and both fee accounts, then a buy and a sell on the graduated market; and a launch offering less than `MIN_SEED_LAMPORTS` refused at launch with `SeedTooSmall`.
