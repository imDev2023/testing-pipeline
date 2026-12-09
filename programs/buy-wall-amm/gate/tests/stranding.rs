//! Proof that the gate catches stranding (docs/spec/pool4-for-solana.md, "A release gate"):
//! on every fixture the repo keeps, a build that moves a field, one that renames the market
//! state type so its derived discriminator changes, and one that changes the account's size
//! are each refused, a build whose payout rule can no longer sweep fee slot 2 and one whose
//! slot 2 wallet is refused as unset are each refused on every market the deployed build swept
//! it on and on the market the gate makes of its own, a build that moves a stake pool field
//! and one that resizes the stake position are each refused on every fixture with stakes, on
//! every market there with a stake pool but a contained token's, where nothing can be staked
//! (`POOL4-68`, `HOOK-60`), a build that refuses a contained token's seed is refused on every
//! contained market waiting for its seed and on the gate's own contained market (#373), a
//! build that sets the designer's wallet passes, and one that appends a field into the
//! reserve as layout version 2 passes on every market but the gate's own contained market,
//! which the containment hook refuses to bind at a layout version it was not reviewed against
//! (`HOOK-59`).
//!
//! Build the test builds first: `cargo run -p buy-wall-gate -- test-builds`.

use buy_wall_amm::state::STATUS_OPEN;
use buy_wall_gate::keeper::Job;
use buy_wall_gate::session::is_contained;
use buy_wall_gate::snapshot::{Outcome, Snapshot, StepKind};
use buy_wall_gate::stranding::TestBuild;
use buy_wall_gate::{check, programs, release::Release};

#[test]
fn builds_that_would_strand_a_market_are_refused_on_every_fixture_and_an_append_passes() {
    let fixtures = programs::fixtures();
    assert!(!fixtures.is_empty(), "the repo keeps no fixture");
    let router = programs::pinned_router();
    assert!(
        fixtures.iter().any(|(_, s)| has_stakes(s)),
        "the repo keeps no fixture with stakes"
    );
    for build in TestBuild::ALL {
        let elf = programs::test_build(build);
        for (path, snapshot) in &fixtures {
            let report = check::run(snapshot, &elf, Some(&router), &Release::default());
            // The markets the gate made of its own, which every run has.
            let own = [&report.own_market, &report.own_contained_market]
                .map(|market| market.as_ref().unwrap().market_state.clone());
            let ours = |market: &str| own.iter().any(|o| o == market);
            if build.refuses_contained_seed() {
                assert!(
                    !report.passed(),
                    "{} on {}:\n{report}",
                    build.name(),
                    path.display()
                );
                let waiting: Vec<&str> = snapshot
                    .markets
                    .iter()
                    .map(|m| m.market_state.as_str())
                    .filter(|m| contained(snapshot, m) && status(snapshot, m) != STATUS_OPEN)
                    .collect();
                let failures = report.failures();
                for failure in &failures {
                    if failure.market_state == own[1] {
                        assert_eq!(failure.step, check::MAKE_CONTAINED_MARKET, "{report}");
                        continue;
                    }
                    assert!(waiting.contains(&failure.market_state.as_str()), "{report}");
                    assert!(
                        ["seed", "buy", "sell"]
                            .iter()
                            .any(|s| failure.step.starts_with(s)),
                        "{report}"
                    );
                }
                for market in waiting.iter().copied().chain([own[1].as_str()]) {
                    assert!(
                        failures.iter().any(|f| f.market_state == market),
                        "{} seeded contained market {market} on {}:\n{report}",
                        build.name(),
                        path.display()
                    );
                }
                println!("{} on {}:\n{report}", build.name(), path.display());
                continue;
            }
            if build.breaks_stakes() {
                if !has_stakes(snapshot) {
                    // No stake of the cluster's to strand: no market of the fixture fails. (The
                    // gate's own market's stakes are all made by the candidate, which reads what
                    // it writes; this gate's tree may still refuse them, as it refuses the
                    // resized position's size.)
                    assert!(
                        report.failures().iter().all(|f| ours(&f.market_state)),
                        "{} on {}:\n{report}",
                        build.name(),
                        path.display()
                    );
                    continue;
                }
                assert!(
                    !report.passed(),
                    "{} passed on {}:\n{report}",
                    build.name(),
                    path.display()
                );
                // Every failure on the fixture's markets is a stake step on a market with a
                // stake pool, and every such market has one, but a contained token's, whose
                // pool holds nothing a stake layout could strand, the hook refusing every stake
                // (HOOK-60); the gate's own markets may fail too.
                let staked: Vec<&str> = snapshot
                    .markets
                    .iter()
                    .filter(|m| m.stake_pool.is_some())
                    .map(|m| m.market_state.as_str())
                    .collect();
                let failures = report.failures();
                for failure in failures.iter().filter(|f| !ours(&f.market_state)) {
                    assert!(staked.contains(&failure.market_state.as_str()), "{report}");
                    assert!(
                        ["stake", "claim", "unstake"]
                            .iter()
                            .any(|s| failure.step.starts_with(s)),
                        "{report}"
                    );
                }
                for market in staked.into_iter().filter(|m| !contained(snapshot, m)) {
                    assert!(
                        failures.iter().any(|f| f.market_state == market),
                        "{} left stake pool of {market} working on {}:\n{report}",
                        build.name(),
                        path.display()
                    );
                }
                println!("{} on {}:\n{report}", build.name(), path.display());
                continue;
            }
            if build == TestBuild::AppendedField {
                // Layout version 2 strands no market, but the containment hook reads only the
                // versions it was reviewed against, so it refuses to bind the gate's own
                // contained market at version 2 (HOOK-59): such a build waits for the hook.
                let failures = report.failures();
                assert_eq!(
                    failures.len(),
                    1,
                    "{} on {}:\n{report}",
                    build.name(),
                    path.display()
                );
                assert_eq!(failures[0].market_state, own[1], "{report}");
                assert_eq!(failures[0].step, check::MAKE_CONTAINED_MARKET, "{report}");
                let code = anchor_lang::error::ERROR_CODE_OFFSET
                    + containment_hook::HookError::NotAHomeMarketState as u32;
                assert!(
                    failures[0].detail.contains(&format!("Custom({code})")),
                    "{report}"
                );
                continue;
            }
            if build.must_pass() {
                assert!(
                    report.passed(),
                    "{} on {}:\n{report}",
                    build.name(),
                    path.display()
                );
            } else {
                assert!(
                    !report.passed(),
                    "{} passed on {}:\n{report}",
                    build.name(),
                    path.display()
                );
                let failures = report.failures();
                if build.breaks_the_layout() {
                    // Every open market of the fixture fails, and the report says where. A
                    // market waiting for its seed may still work: its seed writes every field
                    // it moves.
                    for market in &report.markets {
                        if status(snapshot, &market.market_state) != STATUS_OPEN {
                            continue;
                        }
                        assert!(
                            failures
                                .iter()
                                .any(|f| f.market_state == market.market_state),
                            "{} left open market {} working on {}:\n{report}",
                            build.name(),
                            market.market_state,
                            path.display()
                        );
                    }
                } else {
                    // Slot 2 fails on every market the deployed build swept it on and on the
                    // gate's own markets (POOL4-53, #373), and nothing else does.
                    let slot_2 = StepKind::Job {
                        job: Job::SweepFees(2),
                    };
                    let swept: Vec<&str> = snapshot
                        .baseline
                        .steps
                        .iter()
                        .filter(|s| s.kind == slot_2 && s.outcome == Outcome::Passed)
                        .map(|s| s.market_state.as_str())
                        .collect();
                    assert!(
                        !swept.is_empty(),
                        "{} sweeps slot 2 nowhere",
                        path.display()
                    );
                    let failed: Vec<&str> = failures
                        .iter()
                        .map(|f| {
                            assert_eq!(f.step, "sweep_fees { slot: 2 }", "{report}");
                            f.market_state.as_str()
                        })
                        .collect();
                    let (theirs, mine): (Vec<&str>, Vec<&str>) =
                        failed.into_iter().partition(|m| !ours(m));
                    assert_eq!(
                        mine,
                        own.iter().map(String::as_str).collect::<Vec<_>>(),
                        "{report}"
                    );
                    assert_eq!(theirs, swept, "{report}");
                }
                println!("{} on {}:\n{report}", build.name(), path.display());
            }
        }
    }
}

/// Whether the fixture holds a stake pool a stake layout could strand: one of a token that is
/// not contained, since the hook refuses every stake of a contained token (`HOOK-60`).
fn has_stakes(snapshot: &Snapshot) -> bool {
    snapshot
        .markets
        .iter()
        .any(|m| m.stake_pool.is_some() && !contained(snapshot, &m.market_state))
}

/// Whether a saved market's token is contained (`HOOK-60`).
fn contained(snapshot: &Snapshot, market_state: &str) -> bool {
    let data = |address: &str| {
        snapshot
            .accounts
            .iter()
            .find(|a| a.address == address)
            .map(|a| a.decode().unwrap().1.data)
    };
    let state = data(market_state).expect("the fixture holds the market state");
    let state = bytemuck::from_bytes::<buy_wall_amm::state::MarketState>(
        &state[8..buy_wall_amm::config::MARKET_STATE_SIZE],
    );
    let mint = pipeline_client::Pubkey::new_from_array(state.token_mint.to_bytes());
    data(&mint.to_string()).is_some_and(|mint_data| is_contained(&mint, &mint_data))
}

/// A saved market state's `status` byte.
fn status(snapshot: &Snapshot, market_state: &str) -> u8 {
    let saved = snapshot
        .accounts
        .iter()
        .find(|a| a.address == market_state)
        .expect("the fixture holds the market state");
    saved.decode().unwrap().1.data[9]
}
