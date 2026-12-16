//! The gate on a cluster holding a market `pipeline_seed_liquidity` created since #411, whose
//! market state holds its vaults and its cToken account and signs for them (`LENDING-116`), as
//! Pipeline UBC's graduations into the lending AMM create: the current build passes against
//! itself on it, every step that signs for its vaults (`rebalance`, both swaps and a sale
//! beyond the buffer, which redeems from Kamino inside the swap) included, and a build that
//! signs for it as its vault authority is refused there.
//!
//! Needs the broken builds (`python3 programs/lending-amm/scripts/broken-builds.py`).

mod common;

use lending_amm::state::SEEDED_MARKET_VERSION;
use lending_gate::snapshot::StepKind;
use lending_gate::{own, programs};

/// A cluster holding one seeded market, its whole lent side in the buffer.
fn seeded_cluster() -> (lending_gate::snapshot::Snapshot, pipeline_client::Pubkey) {
    let build = programs::current_build();
    let mut session = common::registered(&build);
    let seeded = own::seed_market(
        &mut session,
        b"cluster",
        [1_000_000_000_000, 20_000_000_000],
    )
    .unwrap();
    let state = session.state(&seeded).unwrap();
    assert_eq!(state.version, SEEDED_MARKET_VERSION);
    assert!(state.vaults_held_by_state);
    (common::snapshot(session, &[seeded]), seeded)
}

#[test]
fn a_market_whose_state_holds_its_vaults_passes_against_the_current_build() {
    let (snapshot, _) = seeded_cluster();
    assert_eq!(snapshot.markets.len(), 1);
    assert_eq!(snapshot.markets[0].layout_version, SEEDED_MARKET_VERSION);
    let report = common::run(&snapshot, &programs::current_build());
    assert!(report.passed(), "{report}");
    let market = &report.markets[0];
    // Its whole lent side is in the buffer, so `rebalance` lends it, signed by the market state,
    // and a sale beyond the buffer then redeems from Kamino inside the swap.
    let rebalance = market
        .steps
        .iter()
        .find(|s| s.kind == StepKind::Rebalance)
        .expect("the seeded market is rebalanced");
    assert!(rebalance.passed, "{report}");
    let beyond = market
        .steps
        .iter()
        .find(|s| s.kind == StepKind::SellBeyondBuffer)
        .unwrap();
    assert!(beyond.detail.starts_with("received "), "{report}");
}

#[test]
fn a_build_that_signs_for_it_as_its_vault_authority_is_refused_on_it() {
    let (snapshot, seeded) = seeded_cluster();
    let report = common::run(
        &snapshot,
        &programs::broken_build("seeded-signs-as-authority"),
    );
    assert!(!report.passed(), "{report}");
    let failures = report.failures();
    assert!(
        failures
            .iter()
            .any(|f| f.market_state == seeded.to_string()),
        "{report}"
    );
    // Its buy pays the token out of a vault the market state holds: refused in the token
    // program, where the deployed build paid it.
    let buy = report.markets[0]
        .steps
        .iter()
        .find(|s| s.name.split(" (").next() == Some("buy"))
        .unwrap();
    assert!(!buy.passed && buy.deployed_fails_too.is_none(), "{report}");
}
