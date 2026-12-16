//! A market priced at the second of the cluster's clock, as Counterflow prices BEAR on a pool
//! with rent (#416): the fixture strategy's `DECAYING` mode prices its token's reserve higher
//! with every second since creation, so a quote is true for its second only and a holding of
//! the token is worth less the longer it is held.

mod common;

use canary::config::Wait;
use canary::market::{Copy, Session};
use canary::swap::ThroughRouter;
use canary::wallets::Seed;
use canary::{run_market, MarketResults, Outcome, RunOptions};
use common::{mode, Cluster, SOL};
use pipeline_check::{CheckOptions, SvmSource};
use pipeline_client::Pubkey;

fn decaying_market() -> (Cluster, common::Market) {
    let mut cluster = Cluster::new();
    let market = cluster.fixture_market(mode::DECAYING, Pubkey::default());
    // Two days on, so every launch-clock position is in the past.
    cluster.pass_time(2 * 86_400);
    (cluster, market)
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

#[test]
fn a_quote_is_true_for_its_second_only_and_canary_swaps_in_the_second_it_quoted() {
    let (cluster, market) = decaying_market();
    let mut source = SvmSource::new(cluster.svm.clone());
    let copy = Copy::build(&mut source, market.market, &CheckOptions::default()).unwrap();
    let mut session = Session::new(&copy, &mut source, vec![], Seed::random());
    let mut svm = session.fresh();
    let trader = Pubkey::new_unique();
    session.fund(&mut svm, &trader, 0, 1, SOL / 100);
    let buy = session.leg(&mut svm, &ThroughRouter, &trader, 0, 1, SOL / 100);
    let bought = buy.swap.as_ref().unwrap().trader_received;

    // The sale's quote in this second, and the same sale swapped one second later.
    let quoted = session.probe(&mut svm, 1, 0, bought).unwrap().amount_out;
    let now: solana_clock::Clock = svm.get_sysvar();
    canary::clock::set(&mut svm, &canary::clock::after(&now, Wait::Seconds(1)));
    let sale = session.leg(&mut svm, &ThroughRouter, &trader, 1, 0, bought);

    let received = sale.swap.as_ref().unwrap().trader_received;
    assert!(received < quoted, "{received} against {quoted}");
    // Canary's own comparison quotes in the second it swaps, so the swap equals its quote.
    assert_eq!(sale.disagreement(), None, "{sale:?}");
    assert_eq!(sale.quote.as_ref().unwrap().amount_out, received);
}

#[test]
fn on_a_market_priced_at_its_second_every_swap_equals_its_quote() {
    let (cluster, market) = decaying_market();

    let run = run(&cluster, market.market);

    let swaps = run.record("quote_matches_swap");
    assert_eq!(swaps.outcome, Outcome::Pass, "{}", swaps.reason);
    assert!(
        swaps.numbers["compared"].as_u64().unwrap() > 20,
        "{}",
        swaps.numbers
    );
}

#[test]
fn a_holding_that_loses_value_over_time_reads_as_the_loss_its_sale_pays_never_a_gain() {
    let (cluster, market) = decaying_market();

    let run = run(&cluster, market.market);

    // Held a day or more, the token sells for less: a warn, with what each sale really paid.
    let hold = run.record("exit_hold");
    assert_eq!(hold.outcome, Outcome::Warn, "{}", hold.reason);
    assert!(hold.reason.contains("after 1 day"), "{}", hold.reason);
    let rows = hold.numbers["pairs"][0]["rows"].as_array().unwrap();
    let same_slot = rows[0]["return_ppm"].as_u64().unwrap();
    let returns: Vec<u64> = rows
        .iter()
        .map(|r| r["return_ppm"].as_u64().unwrap())
        .collect();
    assert!(returns.iter().all(|r| *r <= same_slot), "{returns:?}");
    assert!(returns.windows(2).all(|w| w[1] <= w[0]), "{returns:?}");
    let thirty_days = *returns.last().unwrap();
    assert!(thirty_days < same_slot / 2, "{returns:?}");
    // A round trip made later is as fair as one made now: only holding loses.
    let late = run.record("exit_late");
    assert_eq!(late.outcome, Outcome::Pass, "{}", late.reason);
    // SOL is the money side, and what comes back is SOL, whose worth does not move with the
    // market's clock.
    assert_eq!(run.record("exit_sizes").numbers["money"], 0);
}
