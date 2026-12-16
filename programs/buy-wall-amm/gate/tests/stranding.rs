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
//! reserve as layout version 3 passes on every market but the gate's own contained market,
//! which the containment hook refuses to bind at a layout version it was not reviewed against
//! (`HOOK-59`). A build that books Pipeline's fee into `fees_collected`, one that stops writing
//! the swap counters and one whose keeper jobs count a swap are each refused on every fixture,
//! by the rule on the counters alone, on exactly the markets where a swap, or that job, ran
//! (review finding C006 of #374).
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
            if build.miscounts() || build.misquotes() {
                // Judged on its own by the sos_c006 tests and the code review's test below.
                continue;
            }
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
                // (HOOK-60), and one whose pool has no position: there only the gate's own staker
                // stakes and unstakes, at a clock the replay never moves, so nothing streams in
                // between and a build that misreads the pool pays what the deployed build pays
                // (devnet's pool of `2NcKYA7N…`, its stakers gone and its stream still running,
                // saved in `layout-2-devnet.json`, #410; a limit of the replay, recorded in
                // docs/spec/pool4-for-solana.md, "A release gate"); the gate's own markets may
                // fail too.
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
                for market in staked
                    .into_iter()
                    .filter(|m| !contained(snapshot, m) && has_a_position(snapshot, m))
                {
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
                // Layout version 3 strands no market, but the containment hook reads only the
                // versions it was reviewed against, so it refuses to bind the gate's own
                // contained market at version 3 (HOOK-59): such a build waits for the hook.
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

/// Whether a saved market's stake pool has a position, whose stake and claim the replay pays out
/// under each build, so a stake layout mistake shows in what they pay.
fn has_a_position(snapshot: &Snapshot, market_state: &str) -> bool {
    let market = snapshot
        .markets
        .iter()
        .find(|m| m.market_state == market_state)
        .expect("the fixture holds the market");
    let Some(pool) = market.stake_pool.as_deref() else {
        return false;
    };
    let data = snapshot
        .accounts
        .iter()
        .find(|a| a.address == pool)
        .map(|a| a.decode().unwrap().1.data)
        .expect("the fixture holds the stake pool");
    let pool = bytemuck::from_bytes::<buy_wall_amm::stake_state::StakePool>(
        &data[8..buy_wall_amm::config::STAKE_POOL_SIZE],
    );
    pool.positions() > 0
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

/// Review finding C006 of #374: a build that changes what the swap counters count, or who
/// moves them, keeps every quote and every trade, so only the gate's absolute rule on the
/// counters catches it: each swap grows `fees_collected` by exactly its fee and `swap_count` by
/// 1, and no other step moves either. On every fixture the build is refused, every failure is
/// that rule's step, and it fails on exactly the markets, the cluster's and the gate's own,
/// where a step of `moved` passed, a step the rule never excuses as one the deployed build
/// fails too.
fn refused_by_the_counters_on_every_fixture(build: TestBuild, moved: &[&str]) {
    let fixtures = programs::fixtures();
    assert!(!fixtures.is_empty(), "the repo keeps no fixture");
    let router = programs::pinned_router();
    let elf = programs::test_build(build);
    for (path, snapshot) in &fixtures {
        assert!(!snapshot.markets.is_empty(), "{}", path.display());
        let report = check::run(snapshot, &elf, Some(&router), &Release::default());
        let label = format!("{} on {}:\n{report}", build.name(), path.display());
        assert!(!report.passed(), "{label}");
        let failures = report.failures();
        for failure in &failures {
            assert!(failure.step.starts_with(check::COUNTERS), "{label}");
        }
        assert!(report
            .shared_failures()
            .iter()
            .all(|f| !f.step.starts_with(check::COUNTERS)));
        let markets: Vec<&check::MarketReport> = report
            .markets
            .iter()
            .chain(&report.own_market)
            .chain(&report.own_contained_market)
            .collect();
        let mut expected: Vec<&str> = markets
            .iter()
            .filter(|market| {
                market.steps.iter().any(|step| {
                    // A step the containment hook refused, as HOOK-60 expects, moved nothing.
                    step.passed
                        && !step.detail.starts_with("refused by the containment hook")
                        && moved
                            .iter()
                            .any(|name| step.name.split(" (").next() == Some(name))
                })
            })
            .map(|market| market.market_state.as_str())
            .collect();
        let mut failed: Vec<&str> = failures.iter().map(|f| f.market_state.as_str()).collect();
        expected.sort();
        failed.sort();
        assert!(!expected.is_empty(), "{label}");
        assert_eq!(failed, expected, "{label}");
        println!("{label}");
    }
}

#[test]
fn sos_c006_the_gate_refuses_a_build_that_counts_pipelines_fee_on_every_fixture() {
    refused_by_the_counters_on_every_fixture(TestBuild::CountsPipelinesFee, &["buy", "sell"]);
}

#[test]
fn sos_c006_the_gate_refuses_a_build_that_stops_counting_on_every_fixture() {
    refused_by_the_counters_on_every_fixture(TestBuild::StopsCounting, &["buy", "sell"]);
}

#[test]
fn sos_c006_the_gate_refuses_a_build_whose_keeper_jobs_move_the_counters_on_every_fixture() {
    refused_by_the_counters_on_every_fixture(
        TestBuild::CountsKeeperJobs,
        &["settle", "stream_rewards"],
    );
}

/// Code review of #374: a swap that lands but receives other than its quote fails its swap
/// step, but it moved the counters as a swap does, so the counter rule judges it as a swap
/// that landed and never refuses it as "a failed swap that moved them". On every fixture the
/// quote-short build is refused only on swap steps, never on the counters.
#[test]
fn a_swap_that_lands_off_its_quote_is_still_a_swap_to_the_counter_rule() {
    let fixtures = programs::fixtures();
    let router = programs::pinned_router();
    let elf = programs::test_build(TestBuild::QuoteShort);
    for (path, snapshot) in &fixtures {
        let report = check::run(snapshot, &elf, Some(&router), &Release::default());
        let label = format!("quote-short on {}:\n{report}", path.display());
        assert!(!report.passed(), "{label}");
        let failures = report.failures();
        assert!(
            failures.iter().any(|f| f.detail.contains("not the quote")),
            "{label}"
        );
        assert!(
            failures
                .iter()
                .all(|f| !f.step.starts_with(check::COUNTERS)),
            "{label}"
        );
    }
}
