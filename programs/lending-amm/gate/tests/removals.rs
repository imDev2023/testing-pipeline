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
        let tail: Vec<&str> = names
            .iter()
            .rev()
            .take(4)
            .rev()
            .map(String::as_str)
            .collect();
        assert_eq!(
            tail,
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
            // from Kamino in cash, handed over in kind.
            assert!(removal.detail.contains("cTokens"), "{report}");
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
