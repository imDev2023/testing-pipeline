//! `readable`: whether the strategy's current version reads the market, and quotes each way.

mod common;

use canary::{config, run_market, Outcome, RunOptions};
use common::{mode, Cluster};
use pipeline_check::SvmSource;
use pipeline_client::Pubkey;

#[test]
fn a_market_its_strategy_reads_passes_and_every_record_carries_the_harness() {
    let mut cluster = Cluster::new();
    let market = cluster.sol_cp_market(30);

    let run = run_market(
        &mut SvmSource::new(cluster.svm.clone()),
        market.market,
        &RunOptions::default(),
    )
    .into_results()
    .expect("a full snapshot needs no more accounts");

    let readable = run.record("readable");
    assert_eq!(readable.outcome, Outcome::Pass, "{}", readable.reason);
    assert_eq!(readable.market, market.market.to_string());
    assert!(run.records.iter().all(|r| r.harness == config::HARNESS));
}

#[test]
fn a_market_whose_state_the_strategy_cannot_read_fails_as_stranded() {
    let mut cluster = Cluster::new();
    let market = cluster.sol_cp_market(30);
    // A different account discriminator, as a market created by an older layout would have.
    cluster.edit(&market.state, |data| data[0] ^= 0xff);

    let run = run(&cluster, market.market, RunOptions::default());

    let readable = run.record("readable");
    assert_eq!(readable.outcome, Outcome::Fail, "{}", readable.reason);
    assert!(readable.reason.contains("stranded"), "{}", readable.reason);
    assert!(
        readable.reason.contains("AccountDiscriminatorMismatch"),
        "{}",
        readable.reason
    );
}

#[test]
fn a_market_that_reads_but_refuses_every_trade_passes_and_names_the_refusal() {
    let mut cluster = Cluster::new();
    let sol = cluster.wrapped_sol();
    let token = cluster.create_mint(6);
    let market = cluster.cp_market(sol, token, 30, (0, 0));

    let run = run(&cluster, market.market, RunOptions::default());

    let readable = run.record("readable");
    assert_eq!(readable.outcome, Outcome::Pass, "{}", readable.reason);
    assert!(
        readable.reason.contains("refuses every trade"),
        "{}",
        readable.reason
    );
    assert!(
        readable.reason.contains("InsufficientLiquidity"),
        "{}",
        readable.reason
    );
}

#[test]
fn a_market_that_refuses_the_sizes_probed_first_but_takes_a_larger_trade_does_not_refuse_every_trade(
) {
    // Every direction refuses the smallest size and the one unit probed back, as a Counterflow
    // pool with little in it refused them (ZeroOutput) while it took a larger trade (#416).
    let mut cluster = Cluster::new();
    let sol = cluster.wrapped_sol();
    let token = cluster.create_mint(6);
    let market = cluster.fixture_market_of(
        mode::MIN_TRADE,
        Pubkey::default(),
        (sol, token),
        (1_000 * common::SOL, 10_000_000_000_000),
    );
    cluster.set_supply(&token, 100_000_000_000_000);

    let run = run(&cluster, market.market, RunOptions::default());

    let readable = run.record("readable");
    assert_eq!(readable.outcome, Outcome::Pass, "{}", readable.reason);
    assert!(
        !readable.reason.contains("refuses every trade"),
        "{}",
        readable.reason
    );
    // The first size each direction takes, searched by powers of ten: 1 SOL, and a thousand
    // tokens of 6 decimals, the fixture's least input of 10^9 base units.
    let token_words = format!("for {token}");
    for words in ["1 SOL", &token_words, "1,000 tokens of", "for SOL"] {
        assert!(
            readable.reason.contains(words),
            "{words}: {}",
            readable.reason
        );
    }
    let search = readable.numbers["search"].as_array().unwrap();
    let taken: Vec<_> = search
        .iter()
        .map(|s| {
            (
                s["input"].as_u64(),
                s["output"].as_u64(),
                s["amount"].as_u64(),
            )
        })
        .collect();
    assert_eq!(
        taken,
        vec![
            (Some(0), Some(1), Some(mode::MIN_TRADE_INPUT)),
            (Some(1), Some(0), Some(mode::MIN_TRADE_INPUT)),
        ],
        "{search:?}"
    );
    // So the trading checks run: 1 SOL and 10 SOL round-trip; the smaller sizes are not taken,
    // which is not a finding.
    let sizes = run.record("exit_sizes");
    assert_eq!(sizes.outcome, Outcome::Pass, "{}", sizes.reason);
    let swaps = run.record("quote_matches_swap");
    assert_eq!(swaps.outcome, Outcome::Pass, "{}", swaps.reason);
}

#[test]
fn a_market_that_refuses_every_size_searched_still_refuses_every_trade() {
    let mut cluster = Cluster::new();
    let market = cluster.fixture_market(mode::CLOSES, Pubkey::default());
    cluster.pass_time(3 * 86_400);

    let run = run(&cluster, market.market, RunOptions::default());

    let readable = run.record("readable");
    assert_eq!(readable.outcome, Outcome::Pass, "{}", readable.reason);
    assert!(
        readable.reason.contains("refuses every trade"),
        "{}",
        readable.reason
    );
    // Every direction was searched up to its mint's supply and took nothing.
    let search = readable.numbers["search"].as_array().unwrap();
    assert!(search.is_empty(), "{search:?}");
    assert_eq!(run.record("exit_sizes").outcome, Outcome::NotRun);
}

#[test]
fn a_crash_only_at_sizes_the_search_tries_keeps_a_closed_market_refusing_every_trade() {
    // The search asks only whether some size is taken; no check trades the sizes it tries, so
    // a panic on an amount nobody could send is not a finding of `readable` (#416 review).
    let mut cluster = Cluster::new();
    let market = cluster.fixture_market(mode::CLOSED_PANICS_LARGE, Pubkey::default());

    let run = run(&cluster, market.market, RunOptions::default());

    let readable = run.record("readable");
    assert_eq!(readable.outcome, Outcome::Pass, "{}", readable.reason);
    assert!(
        readable.reason.contains("refuses every trade"),
        "{}",
        readable.reason
    );
    assert_eq!(run.record("exit_sizes").outcome, Outcome::NotRun);
    // What the strategy asks for at those sizes is no finding either: the lending AMM names the
    // Instructions sysvar only for a trade too large for its idle liquidity.
    let accounts = run.record("transaction_accounts");
    assert_eq!(accounts.outcome, Outcome::Pass, "{}", accounts.reason);
}

#[test]
fn a_direction_that_crashes_warns_and_names_the_panic() {
    let mut cluster = Cluster::new();
    let market = cluster.evil_market(1_000 * common::SOL);
    cluster.add_third_mint(&market, 1_000 * common::SOL);

    let run = run(&cluster, market.market, RunOptions::default());

    let readable = run.record("readable");
    assert_eq!(readable.outcome, Outcome::Warn, "{}", readable.reason);
    assert!(readable.reason.contains("crash"), "{}", readable.reason);
    // The panic names its source line.
    assert!(
        readable
            .reason
            .contains("test-strategy-evil/src/lib.rs at "),
        "{}",
        readable.reason
    );
}

#[test]
fn a_direction_that_runs_out_of_compute_warns() {
    let mut cluster = Cluster::new();
    let market = cluster.evil_market(1_000 * common::SOL);
    const QUOTE_HOG: u8 = 8;

    let run = run(
        &cluster,
        market.market,
        RunOptions {
            extra: vec![QUOTE_HOG],
            ..RunOptions::default()
        },
    );

    let readable = run.record("readable");
    assert_eq!(readable.outcome, Outcome::Warn, "{}", readable.reason);
    assert!(
        readable.reason.contains("out of compute"),
        "{}",
        readable.reason
    );
}

fn run(
    cluster: &Cluster,
    market: pipeline_client::Pubkey,
    options: RunOptions,
) -> canary::MarketResults {
    run_market(&mut SvmSource::new(cluster.svm.clone()), market, &options)
        .into_results()
        .expect("a full source never lacks an account")
}
