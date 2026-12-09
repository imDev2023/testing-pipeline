//! The gate replays every stake pool and position (docs/spec/pool4-for-solana.md, "Surviving
//! an upgrade", `POOL4-66`, `POOL4-68`): on each market with a stake pool it runs `stream_rewards` when
//! due, in place of `pay_rewards` where the pool is the rewards recipient, then has a staker
//! of its own stake, every position stake more, claim and unstake everything, and its own
//! staker leave last, under the deployed build and the candidate.

use buy_wall_amm::errors::StrategyError;
use buy_wall_gate::snapshot::{Outcome, StepKind};
use buy_wall_gate::{check, download, programs, release::Release, synthetic};

/// The names of the steps the gate ran on each market, without their amounts.
fn steps(report: &check::Report) -> Vec<Vec<String>> {
    report
        .markets
        .iter()
        .map(|market| {
            market
                .steps
                .iter()
                .map(|step| step.name.split(" (").next().unwrap().to_string())
                .collect()
        })
        .collect()
}

#[test]
fn stake_pools_made_in_litesvm_pass_the_gate_with_the_build_that_made_them_every_position_replayed()
{
    let build = programs::current_build();
    let router = programs::pinned_router();
    let snapshot = synthetic::build_stakes(&build, &router).unwrap();
    assert!(snapshot.synthetic);
    // Market D streams to its pool and has two positions; market E's pool is not its rewards
    // recipient (the state release 0.2.0 could make) and has one.
    let positions: Vec<usize> = snapshot
        .markets
        .iter()
        .map(|m| m.stake_positions.len())
        .collect();
    assert_eq!(positions, vec![2, 1]);
    // A passing run's record names both pools (round 2 finding R2G-09 of #326).
    let pools = snapshot.stake_pools();
    assert_eq!(pools.len(), 2);
    for market in &snapshot.markets {
        assert!(pools.contains(market.stake_pool.as_ref().unwrap()));
    }
    assert!(snapshot.markets.iter().all(|m| m.stake_pool.is_some()));

    let report = check::run(&snapshot, &build, Some(&router), &Release::default());
    assert!(report.passed(), "{report}");

    let per_position = |n: usize| {
        let mut names = vec!["read the stake pool".to_string(), "stake".to_string()];
        for _ in 0..n {
            names.extend(["stake", "claim", "unstake everything"].map(String::from));
        }
        names.push("unstake everything".into());
        names
    };
    let head = || {
        let mut names = vec!["pipeline_resolve_accounts".to_string(); 2];
        names.extend(vec!["quote".to_string(); 6]);
        names.push("pipeline_market_info".into());
        names
    };
    // The trades, then the rule on the swap counters (C006 of #374).
    let trades = || ["buy", "sell", "the counters"].map(String::from).to_vec();
    // On D, stream_rewards runs where pay_rewards would, which is not run there (settle runs
    // because the deployed build, trying every job, ran it after place_wall).
    let d_jobs = [
        "place_wall",
        "settle",
        "stream_rewards",
        "sweep_fees { slot: 0 }",
        "sweep_fees { slot: 2 }",
    ];
    let d = [
        head(),
        d_jobs.map(String::from).to_vec(),
        per_position(2),
        trades(),
    ]
    .concat();
    let e = [head(), per_position(1), trades()].concat();
    assert_eq!(steps(&report), vec![d, e], "{report}");

    // The deployed build's pay_rewards on D failed (RewardsAreStaked) and was not run again;
    // its stream_rewards passed.
    let d_state = &snapshot.markets[0].market_state;
    let outcome = |job: &str| {
        snapshot
            .baseline
            .steps
            .iter()
            .find(|s| {
                s.market_state == *d_state
                    && matches!(&s.kind, StepKind::Job { job: j } if j.to_string() == job)
            })
            .map(|s| s.outcome.clone())
    };
    assert_eq!(outcome("stream_rewards"), Some(Outcome::Passed));
    let staked = format!(
        "Custom({})",
        StrategyError::RewardsAreStaked as u32 + anchor_lang::error::ERROR_CODE_OFFSET
    );
    assert!(
        matches!(outcome("pay_rewards"), Some(Outcome::Failed { error, .. }) if error.contains(&staked)),
        "{:?}",
        outcome("pay_rewards")
    );
    // E's claim finds nothing streamed, under both builds alike, so it does not count; it is
    // the only step that failed.
    let failed: Vec<_> = report
        .markets
        .iter()
        .flat_map(|m| &m.steps)
        .filter(|s| !s.passed)
        .collect();
    assert_eq!(failed.len(), 1, "{report}");
    assert!(matches!(failed[0].kind, StepKind::Claim { .. }), "{report}");
    assert!(failed[0].detail.contains("NothingToClaim"), "{report}");
    assert!(failed[0].deployed_fails_too.is_some(), "{report}");
}

/// A Lab with market D, ready to snapshot.
fn lab_with_d() -> (
    synthetic::Lab,
    pipeline_client::Pubkey,
    Vec<pipeline_client::Pubkey>,
) {
    let mut lab =
        synthetic::Lab::new(&programs::current_build(), &programs::pinned_router()).unwrap();
    let (d, positions) = lab.staked_market().unwrap();
    (lab, d.market_state, positions)
}

/// `address`'s account in the lab with `bytes` more data.
fn grow(lab: &mut synthetic::Lab, address: &pipeline_client::Pubkey, bytes: usize) {
    let mut account = lab.session.svm.get_account(address).unwrap();
    account.data.extend(vec![0; bytes]);
    lab.session.svm.set_account(*address, account).unwrap();
}

#[test]
fn a_stake_pool_or_position_of_the_wrong_size_refuses_the_snapshot() {
    let (mut lab, d, _) = lab_with_d();
    let pool = buy_wall_gate::stakes::pool_address(&lab.session.program, &d);
    grow(&mut lab, &pool, 8);
    let error = lab.snapshot(&[d], "wrong size").unwrap_err();
    assert!(
        error.contains(&format!(
            "{pool} carries the stake pool's discriminator but is 264 bytes, not 256"
        )),
        "{error}"
    );

    let (mut lab, d, positions) = lab_with_d();
    grow(&mut lab, &positions[1], 8);
    let error = lab.snapshot(&[d], "wrong size").unwrap_err();
    assert!(
        error.contains(&format!(
            "{} carries the stake position's discriminator but is 168 bytes, not 160",
            positions[1]
        )),
        "{error}"
    );
}

#[test]
fn a_stake_pool_or_position_of_no_saved_market_refuses_the_snapshot() {
    let (lab, d, positions) = lab_with_d();
    let program = lab.session.program;
    let pool = buy_wall_gate::stakes::pool_address(&program, &d);
    let mut source = pipeline_check::SvmSource::new(lab.session.svm);
    let snapshot = |source: &mut pipeline_check::SvmSource, stakes: &download::Stakes| {
        download::snapshot(source, &program, &[], stakes, None, true, "no market")
    };
    let error = snapshot(
        &mut source,
        &download::Stakes {
            pools: vec![pool],
            positions: vec![],
        },
    )
    .unwrap_err();
    assert!(
        error.contains(&format!("stake pool {pool} belongs to no market")),
        "{error}"
    );
    let error = snapshot(
        &mut source,
        &download::Stakes {
            pools: vec![],
            positions: vec![positions[0]],
        },
    )
    .unwrap_err();
    assert!(
        error.contains(&format!(
            "stake position {} belongs to no market",
            positions[0]
        )),
        "{error}"
    );
}

/// The synthetic stake snapshot, its first claim on market D as if the deployed build had
/// paid one unit more; with that claim's step name.
fn snapshot_with_a_different_claim() -> (buy_wall_gate::snapshot::Snapshot, String) {
    let mut snapshot =
        synthetic::build_stakes(&programs::current_build(), &programs::pinned_router()).unwrap();
    let d = snapshot.markets[0].market_state.clone();
    let claim = snapshot
        .baseline
        .steps
        .iter_mut()
        .find(|s| s.market_state == d && matches!(s.kind, StepKind::Claim { .. }))
        .unwrap();
    *claim.amount.as_mut().unwrap() += 1;
    let StepKind::Claim { owner } = &claim.kind else {
        unreachable!()
    };
    let name = format!("claim ({owner})");
    (snapshot, name)
}

#[test]
fn a_stake_step_paying_another_amount_than_the_deployed_build_refuses_the_build() {
    let (snapshot, name) = snapshot_with_a_different_claim();
    let report = check::run(
        &snapshot,
        &programs::current_build(),
        Some(&programs::pinned_router()),
        &Release::default(),
    );
    assert!(!report.passed(), "{report}");
    let failures = report.failures();
    assert_eq!(failures.len(), 1, "{report}");
    assert_eq!(failures[0].step, name, "{report}");
    assert!(
        failures[0].detail.contains("where the deployed build gave"),
        "{report}"
    );
}

#[test]
fn a_release_declaring_a_stake_change_from_the_deployed_build_lets_stake_amounts_differ() {
    use buy_wall_gate::release::PricingChange;
    let (snapshot, _) = snapshot_with_a_different_claim();
    let baseline = snapshot.baseline.executable_sha256.clone().unwrap();
    let declaring = |from: &str| Release {
        stake_change: Some(PricingChange {
            from: vec![from.to_string()],
            why: "a test".into(),
        }),
        ..Release::default()
    };
    let run = |release: &Release| {
        check::run(
            &snapshot,
            &programs::current_build(),
            Some(&programs::pinned_router()),
            release,
        )
    };
    let report = run(&declaring(&baseline));
    assert!(report.passed(), "{report}");
    assert!(report.relied_on_stake_change);
    assert!(!report.relied_on_pricing_change);
    // A declaration from another build covers nothing.
    let report = run(&declaring("another build"));
    assert!(!report.passed(), "{report}");
    assert!(!report.relied_on_stake_change);
}

#[test]
fn stake_amounts_are_not_compared_after_a_step_that_went_otherwise_than_under_the_deployed_build() {
    // As if the deployed build had failed D's stream_rewards, which the candidate fixes: the
    // stream it fills changes what every later stake step pays, so those amounts can no
    // longer be compared with the deployed build's.
    let (mut snapshot, name) = snapshot_with_a_different_claim();
    let d = snapshot.markets[0].market_state.clone();
    let stream = snapshot
        .baseline
        .steps
        .iter_mut()
        .find(|s| {
            s.market_state == d
                && matches!(&s.kind, StepKind::Job { job } if job.to_string() == "stream_rewards")
        })
        .unwrap();
    stream.outcome = Outcome::Failed {
        program: None,
        error: "a bug since fixed".into(),
    };
    let report = check::run(
        &snapshot,
        &programs::current_build(),
        Some(&programs::pinned_router()),
        &Release::default(),
    );
    assert!(report.passed(), "{report}");
    let claim = report.markets[0]
        .steps
        .iter()
        .find(|s| s.name == name)
        .unwrap();
    assert!(claim.detail.contains("not compared"), "{report}");
}

#[test]
fn a_position_closed_before_it_is_read_is_left_out_of_the_snapshot() {
    // A position listed by find_stakes and closed by its owner before the snapshot reads it.
    let (lab, d, positions) = lab_with_d();
    let program = lab.session.program;
    let closed = buy_wall_gate::stakes::position_address(
        &program,
        &d,
        &pipeline_client::Pubkey::new_unique(),
    );
    let mut source = pipeline_check::SvmSource::new(lab.session.svm);
    let stakes = download::Stakes {
        pools: vec![buy_wall_gate::stakes::pool_address(&program, &d)],
        positions: [positions.clone(), vec![closed]].concat(),
    };
    let snapshot =
        download::snapshot(&mut source, &program, &[d], &stakes, None, true, "closed").unwrap();
    let mut expected: Vec<String> = positions.iter().map(|p| p.to_string()).collect();
    expected.sort();
    assert_eq!(snapshot.markets[0].stake_positions, expected);
}
