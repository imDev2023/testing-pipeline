//! The gate removes liquidity too (#448): on every market of the cluster and on its own, its LP
//! adds a small deposit, klend's `refresh_reserve` first in the same transaction as
//! `ADD_MAX_RESERVE_AGE_SLOTS` asks, and removes it in three parts, one in cash, one in kind and
//! one of the lent side alone, the LPs' three exits. The current build passes every one of them
//! against itself, on a market lending to Kamino, a fresh one and a seeded one whose state holds
//! its vaults; a build that breaks the in-kind exit is refused wherever the market holds cTokens.
//!
//! Needs the broken builds (`python3 programs/lending-amm/scripts/broken-builds.py`), the
//! gate's own among them (`gate/test-builds.json`).

mod common;

use lending_gate::check::{MarketReport, Report};
use lending_gate::snapshot::{Snapshot, StepKind};
use lending_gate::{own, programs};
use pipeline_client::Pubkey;

/// The removal steps, in the order the gate runs them, after the deposit.
const REMOVALS: [StepKind; 3] = [
    StepKind::RemoveInCash,
    StepKind::RemoveInKind,
    StepKind::RemoveLentSide,
];

/// A cluster with a market lending to Kamino, a fresh one and a market seeded through
/// `pipeline_seed_liquidity`, whose state holds its vaults.
fn cluster() -> (Snapshot, Vec<Pubkey>) {
    let build = programs::current_build();
    let (mut session, mut markets) = common::with_markets(&build);
    let seeded = own::seed_market(
        &mut session,
        b"cluster",
        [1_000_000_000_000, 20_000_000_000],
    )
    .unwrap();
    markets.push(seeded);
    (common::snapshot(session, &markets), markets)
}

/// The cTokens a removal's detail says it paid: "... and {n} cTokens ...".
fn ctokens_paid(detail: &str) -> u64 {
    detail
        .rsplit_once(" and ")
        .and_then(|(_, rest)| rest.split(' ').next()?.parse().ok())
        .unwrap_or_else(|| panic!("no cTokens in {detail}"))
}

/// A build refused on every market by the step of `kind` alone, never as the deployed build
/// fails it, every other step of the deposit and the removals passing.
fn refused_by(build: &str, kind: StepKind) {
    let (snapshot, _) = cluster();
    let report = common::run(&snapshot, &programs::broken_build(build));
    assert!(!report.passed(), "{report}");
    let checked = every_market(&report);
    assert_eq!(checked.len(), 5, "{report}");
    for market in checked {
        let refused = step(market, &kind);
        assert!(!refused.passed, "{report}");
        assert!(refused.deployed_fails_too.is_none(), "{report}");
    }
}

fn step<'a>(market: &'a MarketReport, kind: &StepKind) -> &'a lending_gate::check::Step {
    market
        .steps
        .iter()
        .find(|s| s.kind == *kind)
        .unwrap_or_else(|| panic!("no {kind:?} step on {}", market.market_state))
}

/// Every market the report checked: the cluster's and its two of its own.
fn every_market(report: &Report) -> Vec<&MarketReport> {
    report
        .markets
        .iter()
        .chain(&report.own_market)
        .chain(&report.own_seeded)
        .collect()
}

#[test]
fn the_current_build_adds_and_removes_in_every_way_on_every_market() {
    let (snapshot, markets) = cluster();
    assert_eq!(snapshot.markets.len(), 3);
    // The deployed build's replay records each step, so a candidate is judged against it.
    for market in &markets {
        for kind in [StepKind::AddLiquidity].iter().chain(&REMOVALS) {
            assert_eq!(
                snapshot.baseline.outcome(&market.to_string(), kind),
                Some(&lending_gate::snapshot::Outcome::Passed),
                "the deployed build's {kind:?} on {market}"
            );
        }
    }
    let report = common::run(&snapshot, &programs::current_build());
    assert!(report.passed(), "{report}");
    assert!(report.shared_failures().is_empty(), "{report}");
    let checked = every_market(&report);
    assert_eq!(checked.len(), 5, "{report}");
    for market in checked {
        let names = common::step_names(market);
        // After `rebalance`, before the trades, whose sale beyond the buffer empties the buffer.
        let add = names.iter().position(|n| n == "add_liquidity").unwrap();
        let liquidity: Vec<&str> = names[add..add + 4].iter().map(String::as_str).collect();
        assert_eq!(names[add + 4], "buy", "{report}");
        assert_eq!(
            liquidity,
            [
                "add_liquidity",
                "remove_liquidity in cash",
                "remove_liquidity in kind",
                "remove_lent_side"
            ],
            "{report}"
        );
        let add = step(market, &StepKind::AddLiquidity);
        assert!(add.passed, "{report}");
        for kind in &REMOVALS {
            let removal = step(market, kind);
            assert!(removal.passed, "{report}");
            // Every market here holds cTokens by now, so each removal pays some of them: redeemed
            // from Kamino in cash, for some of the lent mint, and handed over in kind.
            assert!(ctokens_paid(&removal.detail) > 0, "{report}");
            if *kind == StepKind::RemoveInCash {
                let redeemed: u64 = removal
                    .detail
                    .rsplit_once(" for ")
                    .and_then(|(_, n)| n.parse().ok())
                    .expect("what Kamino paid");
                assert!(redeemed > 0, "{report}");
            }
        }
    }
}

#[test]
fn a_build_that_breaks_the_in_kind_exit_is_refused_on_every_market_holding_ctokens() {
    let (snapshot, markets) = cluster();
    let report = common::run(&snapshot, &programs::broken_build("in-kind-reads-kamino"));
    assert!(!report.passed(), "{report}");
    // Every market of the cluster lends by the time the gate removes, and so do its own: the
    // in-kind removal fails on each, where the deployed build made it.
    let checked = every_market(&report);
    assert_eq!(checked.len(), 5, "{report}");
    for market in checked {
        let in_kind = step(market, &StepKind::RemoveInKind);
        assert!(!in_kind.passed, "{report}");
        assert!(in_kind.deployed_fails_too.is_none(), "{report}");
        // The other exits still work, so only the in-kind removal is refused.
        for kind in [
            StepKind::AddLiquidity,
            StepKind::RemoveInCash,
            StepKind::RemoveLentSide,
        ] {
            assert!(step(market, &kind).passed, "{report}");
        }
    }
    let failures = report.failures();
    for market in &markets {
        let market = market.to_string();
        assert!(
            failures
                .iter()
                .any(|f| f.market_state == market && f.step.starts_with("remove_liquidity in kind")),
            "{report}"
        );
    }
}

#[test]
fn a_build_whose_cash_removal_redeems_nothing_is_refused_on_every_market_holding_ctokens() {
    // The transaction succeeds, paying the LP the buffer's part alone: only the amounts show it.
    refused_by("cash-removal-redeems-nothing", StepKind::RemoveInCash);
}

#[test]
fn a_build_whose_deposit_mints_more_than_it_is_worth_is_refused_on_every_market_holding_ctokens() {
    // Valuing the lent side at its cTokens alone takes too little of the lent mint for the shares
    // it mints, which every later removal would pay out of the other LPs' part; the transaction
    // succeeds, so only the amounts show it.
    refused_by("deposit-values-the-ctokens-alone", StepKind::AddLiquidity);
}

#[test]
fn a_build_whose_deposit_counts_ctokens_it_never_received_is_refused_on_every_market() {
    // No token moves wrongly: only the market's books show it, which every later removal would pay
    // out of.
    refused_by("deposit-records-ctokens", StepKind::AddLiquidity);
}

#[test]
fn a_build_whose_removal_in_kind_keeps_the_totals_is_refused_on_every_market_holding_ctokens() {
    // Every token moves as it should; only the running totals the lending yield is read from do
    // not.
    refused_by("in-kind-keeps-the-totals", StepKind::RemoveInKind);
}

/// The cluster of [`cluster`], its lending market in emergency mode: klend refreshes no reserve
/// and redeems nothing, so no deposit can be made, and the LPs of the market lending to Kamino can
/// leave only in kind or by the lent side.
fn emergency_cluster() -> (Snapshot, Vec<Pubkey>) {
    let build = programs::current_build();
    let (mut session, markets) = common::with_markets(&build);
    let wsol = lending_gate::kamino::entry_of(&pipeline_client::wallet::NATIVE_MINT).unwrap();
    let lending_market = lending_gate::kamino::key(&wsol.lending_market);
    let mut account = session.svm.get_account(&lending_market).unwrap();
    account.data[lending_amm::kamino::lending_market_offsets::EMERGENCY_MODE] = 1;
    session.svm.set_account(lending_market, account).unwrap();
    (common::snapshot(session, &markets), markets)
}

#[test]
fn where_no_deposit_can_be_made_the_exits_are_checked_on_shares_written_into_the_replay() {
    let (snapshot, markets) = emergency_cluster();
    let lent = markets[0].to_string();
    let report = common::run(&snapshot, &programs::current_build());
    assert!(report.passed(), "{report}");
    let market = report
        .markets
        .iter()
        .find(|m| m.market_state == lent)
        .unwrap();
    // The deposit fails under every build, klend refusing to refresh the reserve, and so does a
    // removal in cash, Kamino paying nothing; the in-kind exits still pay the LP's cTokens.
    for kind in [StepKind::AddLiquidity, StepKind::RemoveInCash] {
        let failed = step(market, &kind);
        assert!(
            !failed.passed && failed.deployed_fails_too.is_some(),
            "{report}"
        );
    }
    for kind in [StepKind::RemoveInKind, StepKind::RemoveLentSide] {
        let removal = step(market, &kind);
        assert!(removal.passed, "{report}");
        assert!(removal.name.contains("written into the replay"), "{report}");
        assert!(ctokens_paid(&removal.detail) > 0, "{report}");
    }

    // A build that breaks the in-kind exit is refused there, where it is the LPs' way out.
    let report = common::run(&snapshot, &programs::broken_build("in-kind-reads-kamino"));
    let market = report
        .markets
        .iter()
        .find(|m| m.market_state == lent)
        .unwrap();
    let in_kind = step(market, &StepKind::RemoveInKind);
    assert!(
        !in_kind.passed && in_kind.deployed_fails_too.is_none(),
        "{report}"
    );
}

#[test]
fn a_deposit_that_lands_but_fails_a_check_is_still_removed() {
    // The deployed build's deposits take too little of the lent mint, so its replay's deposit
    // lands and fails the share maths; its removals must still run, or that replay's trades would
    // run with the deposit in the market and the candidate's without it.
    let deployed = programs::broken_build("deposit-values-the-ctokens-alone");
    let (session, markets) = common::with_markets(&deployed);
    let snapshot = common::snapshot(session, &markets);
    let lent = markets[0].to_string();
    assert!(matches!(
        snapshot.baseline.outcome(&lent, &StepKind::AddLiquidity),
        Some(lending_gate::snapshot::Outcome::Failed { .. })
    ));
    for kind in &REMOVALS {
        assert_eq!(
            snapshot.baseline.outcome(&lent, kind),
            Some(&lending_gate::snapshot::Outcome::Passed),
            "{kind:?}"
        );
    }
}
