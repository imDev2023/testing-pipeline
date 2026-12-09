//! The rule set, through the real router in LiteSVM (docs/spec/single-use-amm.md, "Rule
//! sets"): a buy is refused exactly when the rule says so at the market's clock, and a sale
//! never is, but by the fixed-price sale's close.

mod common;

use common::*;
use pipeline_client::Pubkey;
use single_use_allowlisted::StrategyError;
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
fn only_listed_wallets_buy_while_the_list_holds() {
    let mut env = Env::new();
    let (market, authority) = market_with(&mut env, |seeder| InitParams {
        public_at: START + 3_600,
        ..open_params(seeder)
    });
    let listed = trader(&mut env, &market, 1_000_000_000);
    let unlisted = trader(&mut env, &market, 1_000_000_000);
    env.allow(&market, &authority, &listed.pubkey()).unwrap();

    let bought = buy(&mut env, &market, &listed, 1_000_000).unwrap();
    assert!(bought > 0);
    assert_refused(
        buy(&mut env, &market, &unlisted, 1_000_000),
        StrategyError::NotListed,
    );
    // An anonymous quote of a buy is refused while the list holds; a sale's is not.
    let (token, money) = (market.token(), market.money());
    assert!(env.quote(&market, &exact_in(money, token, 1_000)).is_err());
    assert!(env.quote(&market, &exact_in(token, money, 1_000)).is_ok());
    // Anyone may sell, listed or not.
    assert!(sell(&mut env, &market, &unlisted, 1_000_000).unwrap() > 0);

    // Removed from the list, a wallet can no longer buy, and can still sell.
    env.disallow(&market, &authority, &listed.pubkey()).unwrap();
    assert_refused(
        buy(&mut env, &market, &listed, 1_000_000),
        StrategyError::NotListed,
    );
    assert!(sell(&mut env, &market, &listed, bought).unwrap() > 0);

    // From public_at anyone may buy.
    env.set_time(START + 3_600);
    assert!(buy(&mut env, &market, &unlisted, 1_000_000).unwrap() > 0);
}

#[test]
fn another_wallets_entry_does_not_list_a_trader() {
    let mut env = Env::new();
    let (market, authority) = market_with(&mut env, |seeder| InitParams {
        public_at: 0,
        ..open_params(seeder)
    });
    let listed = trader(&mut env, &market, 1_000_000_000);
    let unlisted = trader(&mut env, &market, 1_000_000_000);
    env.allow(&market, &authority, &listed.pubkey()).unwrap();
    // The unlisted trader's swap, resolved as if it were the listed wallet's.
    let (token, money) = (market.token(), market.money());
    let error = env
        .swap_resolved_for(
            &market,
            &unlisted,
            &listed.pubkey(),
            (money, token),
            1_000_000,
        )
        .unwrap_err();
    assert_eq!(
        error_code(&error),
        Some(code_of(StrategyError::NotListed)),
        "{error}"
    );
}

#[test]
fn only_the_list_authority_changes_the_list() {
    let mut env = Env::new();
    let (market, authority) = market_with(&mut env, open_params);
    let stranger = trader(&mut env, &market, 0);
    let wallet = Pubkey::new_unique();
    assert_refused(
        env.allow(&market, &stranger, &wallet),
        StrategyError::NotListAuthority,
    );
    env.allow(&market, &authority, &wallet).unwrap();
    assert!(
        env.allow(&market, &authority, &wallet).is_err(),
        "listed once"
    );
    assert_refused(
        env.disallow(&market, &stranger, &wallet),
        StrategyError::NotListAuthority,
    );
    env.disallow(&market, &authority, &wallet).unwrap();
}
