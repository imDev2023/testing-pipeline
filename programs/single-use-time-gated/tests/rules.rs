//! The rule set, through the real router in LiteSVM (docs/spec/single-use-amm.md, "Rule
//! sets"): a buy is refused exactly when the rule says so at the market's clock, and a sale
//! never is, but by the fixed-price sale's close.

mod common;

use common::*;
use pipeline_client::Pubkey;
use single_use_time_gated::StrategyError;
use solana_keypair::Keypair;
use solana_signer::Signer;

/// A fresh trader holding `amount` of both mints.
fn trader(env: &mut Env, market: &Market, amount: u64) -> Keypair {
    let mints = [
        (market.mints[0], market.token_programs[0]),
        (market.mints[1], market.token_programs[1]),
    ];
    env.funded_wallet(&mints, amount)
}

/// A seeded market with `params`, on two fresh mints, the clock at the first second it takes
/// a buy.
fn market_with(env: &mut Env, params: impl FnOnce(&Pubkey) -> InitParams) -> (Market, Keypair) {
    let mints = env.two_mints();
    let seeder = env.funded_wallet(&mints, 10_000_000_000_000);
    let market = env.create_market(mints, params(&seeder.pubkey())).unwrap();
    env.seed(&market, &seeder, seed_amounts()).unwrap();
    env.tick();
    (market, seeder)
}

/// A buy of the token for `amount` of money: the quote, then the swap at it.
fn buy(env: &mut Env, market: &Market, trader: &Keypair, amount: u64) -> Result<u64, String> {
    let (token, money) = (market.token(), market.money());
    let quote = env.quote(market, &trade_by(&trader.pubkey(), money, token, amount))?;
    env.swap(market, trader, (money, token), amount, quote.amount_out)
        .map(|result| result.received)
}

/// A sale of `amount` of the token: the quote, then the swap at it.
fn sell(env: &mut Env, market: &Market, trader: &Keypair, amount: u64) -> Result<u64, String> {
    let (token, money) = (market.token(), market.money());
    let quote = env.quote(market, &trade_by(&trader.pubkey(), token, money, amount))?;
    env.swap(market, trader, (token, money), amount, quote.amount_out)
        .map(|result| result.received)
}

#[test]
fn buys_wait_for_the_opening_and_sales_never_do() {
    let mut env = Env::new();
    let (market, _) = market_with(&mut env, |seeder| InitParams {
        opens_at: START + 60,
        ..open_params(seeder)
    });
    let holder = trader(&mut env, &market, 1_000_000_000);
    assert_refused(
        buy(&mut env, &market, &holder, 1_000_000),
        StrategyError::BuysNotOpen,
    );
    // Whoever already holds the token can sell before the opening.
    assert!(sell(&mut env, &market, &holder, 1_000_000).unwrap() > 0);
    env.set_time(START + 60);
    assert!(buy(&mut env, &market, &holder, 1_000_000).unwrap() > 0);
}

#[test]
fn buys_close_when_the_market_says_and_sales_stay_open() {
    let mut env = Env::new();
    let (market, _) = market_with(&mut env, |seeder| InitParams {
        buys_close_at: START + 3_600,
        ..open_params(seeder)
    });
    let holder = trader(&mut env, &market, 0);
    let bought = {
        write_token_account(
            &mut env.svm,
            &market.mints[market.money()],
            &market.token_programs[market.money()],
            &holder.pubkey(),
            2_000_000_000,
        )
        .unwrap();
        buy(&mut env, &market, &holder, 1_000_000).unwrap()
    };
    env.set_time(START + 3_600);
    assert_refused(
        buy(&mut env, &market, &holder, 1_000_000),
        StrategyError::BuysClosed,
    );
    // Half, since the router takes Pipeline's fee from the input on top.
    assert!(sell(&mut env, &market, &holder, bought / 2).unwrap() > 0);
}

#[test]
fn creation_refuses_an_opening_past_the_longest_delay() {
    let mut env = Env::new();
    let mints = env.two_mints();
    let seeder = Pubkey::new_unique();
    let late = InitParams {
        opens_at: START + single_use_time_gated::config::MAX_OPEN_DELAY_SECS + 1,
        ..open_params(&seeder)
    };
    assert_refused(env.create_market(mints, late), StrategyError::BadInitData);
    let fee = InitParams {
        fee_bps: single_use_time_gated::config::MAX_FEE_BPS + 1,
        ..open_params(&seeder)
    };
    assert_refused(env.create_market(mints, fee), StrategyError::BadInitData);
}
