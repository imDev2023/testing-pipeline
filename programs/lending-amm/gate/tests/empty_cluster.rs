//! A cluster with no market must not pass a broken build (the buy wall AMM's `POOL4-53`, made
//! for the lending AMM): besides replaying every market the cluster has, every gate run makes a
//! market of its own with the candidate, through the router, lends its surplus to Kamino,
//! trades it, sells beyond its buffer and adds and removes liquidity by each exit (#448), then
//! the same with a market seeded through `pipeline_seed_liquidity`, whose state holds its vaults
//! (#411), and refuses the candidate if any step fails.
//!
//! Needs the broken builds (`python3 programs/lending-amm/scripts/broken-builds.py`).

mod common;

use lending_gate::programs;
use lending_gate::snapshot::StepKind;
use pipeline_client::Pubkey;

#[test]
fn an_empty_cluster_passes_the_current_build_by_trading_a_market_of_its_own() {
    let build = programs::current_build();
    let bare = common::bare(&build, programs::program_id());
    let program = programs::program_id();
    let bare = lending_gate::session::Session::new(bare, program);
    for session in [bare, common::registered(&build)] {
        let snapshot = common::snapshot(session, &[]);
        assert!(snapshot.markets.is_empty());
        let report = common::run(&snapshot, &build);
        assert!(report.passed(), "{report}");
        let own = report.own_market.as_ref().expect("a market of its own");
        let mut expected = vec!["make a market of its own".to_string()];
        expected.extend(vec!["pipeline_resolve_accounts".to_string(); 2]);
        expected.extend(vec!["quote".to_string(); 6]);
        expected.push("pipeline_market_info".into());
        // Its LP adds and leaves by each exit (#448), then it trades.
        expected.extend(
            [
                "add_liquidity",
                "remove_liquidity in cash",
                "remove_liquidity in kind",
                "remove_lent_side",
            ]
            .map(String::from),
        );
        expected.extend(["buy", "sell", "sell beyond the buffer"].map(String::from));
        assert_eq!(common::step_names(own), expected, "{report}");
        // The sale beyond the buffer really traded, redeeming from Kamino.
        let beyond = own
            .steps
            .iter()
            .find(|s| s.kind == StepKind::SellBeyondBuffer)
            .unwrap();
        assert!(beyond.detail.starts_with("received "), "{report}");
        // The seeded market of its own, every step the same, signed by its market state.
        let seeded = report
            .own_seeded
            .as_ref()
            .expect("a seeded market of its own");
        expected[0] = lending_gate::check::MAKE_SEEDED_MARKET.to_string();
        assert_eq!(common::step_names(seeded), expected, "{report}");
        let beyond = seeded
            .steps
            .iter()
            .find(|s| s.kind == StepKind::SellBeyondBuffer)
            .unwrap();
        assert!(beyond.detail.starts_with("received "), "{report}");
    }
}

#[test]
fn an_empty_cluster_refuses_a_build_that_signs_for_a_seeded_market_as_its_vault_authority() {
    // A market whose state holds its vaults, as Pipeline UBC's graduations make, signed for as a
    // router market is: every payout fails in the token program. The router market of its own
    // still passes, so only the seeded one shows it.
    let snapshot = common::snapshot(common::registered(&programs::current_build()), &[]);
    let report = common::run(
        &snapshot,
        &programs::broken_build("seeded-signs-as-authority"),
    );
    assert!(!report.passed(), "{report}");
    let seeded = report.own_seeded.as_ref().unwrap();
    let failures = report.failures();
    assert!(
        failures
            .iter()
            .all(|f| f.market_state == seeded.market_state),
        "{report}"
    );
    let make = seeded.steps.first().unwrap();
    assert!(
        !make.passed,
        "the seeded market's first rebalance fails: {report}"
    );
}

#[test]
fn an_empty_cluster_refuses_a_build_that_cannot_sell_beyond_the_buffer() {
    let snapshot = common::snapshot(common::registered(&programs::current_build()), &[]);
    let report = common::run(
        &snapshot,
        &programs::broken_build("no-sale-beyond-the-buffer"),
    );
    assert!(!report.passed(), "{report}");
    let failures = report.failures();
    let own = report.own_market.as_ref().unwrap();
    let seeded = report.own_seeded.as_ref().unwrap();
    assert!(
        failures
            .iter()
            .all(|f| [&own.market_state, &seeded.market_state].contains(&&f.market_state)),
        "{report}"
    );
    let beyond = own
        .steps
        .iter()
        .find(|s| s.kind == StepKind::SellBeyondBuffer)
        .unwrap();
    assert!(!beyond.passed, "{report}");
    assert!(beyond.deployed_fails_too.is_none());
}

#[test]
fn an_empty_cluster_refuses_a_build_declared_for_another_address() {
    // The current build, which declares the real address, deployed at another: it refuses every
    // instruction there with Anchor's DeclaredProgramIdMismatch, as a build declared for another
    // address would at the real one.
    let elsewhere = Pubkey::new_from_array([0x4c; 32]);
    let build = programs::current_build();
    let session = lending_gate::session::Session::new(common::bare(&build, elsewhere), elsewhere);
    let snapshot = common::snapshot(session, &[]);
    let report = common::run(&snapshot, &build);
    assert!(!report.passed(), "{report}");
    let failures = report.failures();
    assert_eq!(failures.len(), 1, "{report}");
    assert_eq!(failures[0].step, "make a market of its own", "{report}");
    assert!(failures[0].detail.contains("4100"), "{report}");
}

#[test]
fn an_empty_cluster_refuses_a_build_whose_rebalance_lends_nothing() {
    // Its rebalance succeeds but deposits nothing, so its own market never holds cTokens and a
    // sale beyond the buffer has nothing to redeem: the market must still be shown lending.
    let snapshot = common::snapshot(common::registered(&programs::current_build()), &[]);
    let report = common::run(
        &snapshot,
        &programs::broken_build("rebalance-lends-nothing"),
    );
    assert!(!report.passed(), "{report}");
    let own = report.own_market.as_ref().unwrap();
    let make = own.steps.first().unwrap();
    assert_eq!(make.name, "make a market of its own", "{report}");
    assert!(!make.passed, "{report}");
    assert!(make.detail.contains("lent nothing"), "{report}");
}

#[test]
fn an_empty_cluster_refuses_a_build_whose_seeded_markets_vaults_are_its_authoritys() {
    // A rollback to a build before #411, or a careless edit to creation: a seeded market trades,
    // but its vaults are not its state's, so Pipeline UBC could never graduate into it.
    let snapshot = common::snapshot(common::registered(&programs::current_build()), &[]);
    let report = common::run(
        &snapshot,
        &programs::broken_build("seeded-vaults-held-by-authority"),
    );
    assert!(!report.passed(), "{report}");
    let seeded = report.own_seeded.as_ref().unwrap();
    let make = seeded.steps.first().unwrap();
    assert!(!make.passed, "{report}");
    assert!(make.detail.contains("not"), "{report}");
    assert!(
        report
            .failures()
            .iter()
            .all(|f| f.market_state == seeded.market_state),
        "{report}"
    );
}
