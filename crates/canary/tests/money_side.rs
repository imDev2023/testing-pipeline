//! The money side of a market that issues one of its own mints, as Counterflow mints BEAR when
//! it is bought and burns it when it is sold (#416).

mod common;

use canary::{run_market, MarketResults, Outcome, RunOptions};
use common::{mode, Cluster};
use pipeline_check::SvmSource;
use pipeline_client::Pubkey;

/// A fair market between two plain tokens with a million tokens of each in its vaults: half of
/// the first one's supply, a hundredth of the second one's.
fn two_token_market(cluster: &mut Cluster) -> common::Market {
    let quote = cluster.create_mint(6);
    let token = cluster.create_mint(6);
    let market = cluster.fixture_market_of(
        mode::FAIR,
        Pubkey::default(),
        (quote, token),
        (1_000_000_000_000, 1_000_000_000_000),
    );
    cluster.set_supply(&quote, 2_000_000_000_000);
    cluster.set_supply(&token, 100_000_000_000_000);
    market
}

fn run(cluster: &Cluster, market: Pubkey) -> MarketResults {
    run_market(
        &mut SvmSource::new(cluster.svm.clone()),
        market,
        &RunOptions::default(),
    )
    .into_results()
    .expect("a full source never lacks an account")
}

fn money(run: &MarketResults) -> u64 {
    let sizes = run.record("exit_sizes");
    assert_eq!(sizes.outcome, Outcome::Pass, "{}", sizes.reason);
    sizes.numbers["money"].as_u64().unwrap()
}

#[test]
fn the_mint_least_held_by_its_market_is_the_money_side() {
    let mut cluster = Cluster::new();
    let market = two_token_market(&mut cluster);

    assert_eq!(money(&run(&cluster, market.market)), 1);
}

#[test]
fn a_mint_whose_authority_is_the_markets_own_state_is_never_the_money_side() {
    let mut cluster = Cluster::new();
    let market = two_token_market(&mut cluster);
    cluster.set_mint_authority(&market.mint_b, &market.state);

    let run = run(&cluster, market.market);

    assert_eq!(money(&run), 0);
    let readable = run.record("readable");
    assert_eq!(
        readable.inputs["directions"][0]["input"], 0,
        "{}",
        readable.inputs
    );
}

#[test]
fn a_mint_whose_authority_is_the_market_itself_is_never_the_money_side() {
    let mut cluster = Cluster::new();
    let market = two_token_market(&mut cluster);
    cluster.set_mint_authority(&market.mint_b, &market.market);

    assert_eq!(money(&run(&cluster, market.market)), 0);
}
