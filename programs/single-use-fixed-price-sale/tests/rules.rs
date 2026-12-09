//! The rule set, through the real router in LiteSVM (docs/spec/single-use-amm.md, "Rule
//! sets"): a buy is refused exactly when the rule says so at the market's clock, and a sale
//! never is, but by the fixed-price sale's close.

mod common;

use common::*;
use pipeline_client::Pubkey;
use single_use_fixed_price_sale::StrategyError;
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
fn a_buyer_can_sell_back_at_the_sale_price_until_the_close() {
    let mut env = Env::new();
    let (market, _) = market_with(&mut env, |seeder| InitParams {
        opens_at: START + 60,
        ..open_params(seeder)
    });
    let buyer = trader(&mut env, &market, 0);
    write_token_account(
        &mut env.svm,
        &market.mints[market.money()],
        &market.token_programs[market.money()],
        &buyer.pubkey(),
        10_000_000,
    )
    .unwrap();
    assert_refused(
        buy(&mut env, &market, &buyer, 1_000_000),
        StrategyError::BuysNotOpen,
    );
    env.set_time(START + 60);
    // 1 money unit buys 2 token units: the strategy's own price. The router takes Pipeline's
    // fee from each input on top.
    let bought = buy(&mut env, &market, &buyer, 1_000_000).unwrap();
    assert_eq!(bought, 2_000_000);
    // Half of it back at the sale price, exactly.
    assert_eq!(
        sell(&mut env, &market, &buyer, bought / 2).unwrap(),
        500_000
    );
    // A sale larger than the money the sale holds is refused, not part-filled.
    let holder = trader(&mut env, &market, 100_000_000_000);
    assert_refused(
        sell(&mut env, &market, &holder, 100_000_000_000),
        StrategyError::InsufficientLiquidity,
    );
}

#[test]
fn the_sale_closes_both_ways_and_settles_to_its_owners() {
    let mut env = Env::new();
    let (market, seeder) = market_with(&mut env, open_params);
    let buyer = trader(&mut env, &market, 10_000_000);
    let bought = buy(&mut env, &market, &buyer, 4_000_000).unwrap();
    assert_refused(env.settle(&market), StrategyError::SaleOpen);

    env.set_time(market.params.closes_at);
    assert_refused(
        buy(&mut env, &market, &buyer, 1_000),
        StrategyError::SaleClosed,
    );
    assert_refused(
        sell(&mut env, &market, &buyer, bought),
        StrategyError::SaleClosed,
    );

    let (token, money) = (market.token(), market.money());
    let raised = env.balance(&market.vaults[money]);
    let unsold = env.balance(&market.vaults[token]);
    let seeder_before = env.wallet_balance(&market, &seeder.pubkey(), token);
    env.settle(&market).unwrap();
    assert_eq!(
        env.wallet_balance(&market, &market.params.proceeds_owner, money),
        raised
    );
    assert_eq!(
        env.wallet_balance(&market, &seeder.pubkey(), token),
        seeder_before + unsold
    );
    assert_eq!(env.balance(&market.vaults[money]), 0);
    assert_eq!(env.balance(&market.vaults[token]), 0);
    assert!(env.state(&market).settled);
    // Settling again pays nothing more and changes nothing: each vault is already empty.
    env.settle(&market).unwrap();
    assert_eq!(env.balance(&market.vaults[money]), 0);
    assert!(env.state(&market).settled);
}

#[test]
fn settle_pays_only_the_named_owners_and_creates_their_accounts() {
    let mut env = Env::new();
    // The money at index 0 this time, so the owners swap places in the accounts.
    let mints = env.two_mints();
    let seeder = env.funded_wallet(&mints, 10_000_000_000_000);
    let params = InitParams {
        token_index: 1,
        ..open_params(&seeder.pubkey())
    };
    let market = env.create_market(mints, params).unwrap();
    let [tokens, _] = seed_amounts();
    env.seed(&market, &seeder, [0, tokens]).unwrap();
    env.tick();
    let buyer = trader(&mut env, &market, 10_000_000);
    buy(&mut env, &market, &buyer, 4_000_000).unwrap();
    env.set_time(market.params.closes_at);

    // Owners in the wrong slots, or a stranger's account, are refused.
    let stranger = Pubkey::new_unique();
    let mut swapped = settle_instruction(&env.admin.pubkey(), &market, 0);
    let (owner_0, owner_1) = (swapped.accounts[9].pubkey, swapped.accounts[11].pubkey);
    swapped.accounts[9].pubkey = owner_1;
    swapped.accounts[11].pubkey = owner_0;
    assert_refused(env.send(&[swapped], &[]), StrategyError::WrongAccount);
    let mut wrong_payout = settle_instruction(&env.admin.pubkey(), &market, 0);
    wrong_payout.accounts[10].pubkey = stranger;
    assert_refused(env.send(&[wrong_payout], &[]), StrategyError::WrongAccount);

    // Neither payout account needs to exist first: the caller pays for the missing one.
    let (token, money) = (market.token(), market.money());
    let proceeds = market.wallet_account(&market.params.proceeds_owner, money);
    assert!(env.svm.get_account(&proceeds).is_none());
    let raised = env.balance(&market.vaults[money]);
    env.settle(&market).unwrap();
    assert_eq!(env.balance(&proceeds), raised);
    assert_eq!(env.balance(&market.vaults[token]), 0);
}

#[test]
fn settle_pays_a_payout_account_whose_owner_was_changed() {
    // The seeder hands its SPL Token account for the token to another key before the close:
    // the account still exists at the seeder's associated address, so the settle pays into it
    // rather than asking the associated token program to create it, which would refuse an
    // account it no longer recognises and leave the sale unsettled for good.
    use spl_token_2022_interface::instruction::{set_authority, AuthorityType};
    let mut env = Env::new();
    let (market, seeder) = market_with(&mut env, open_params);
    let token = market.token();
    assert_eq!(
        market.token_programs[token], TOKEN,
        "the token is an SPL Token mint"
    );
    let buyer = trader(&mut env, &market, 10_000_000);
    buy(&mut env, &market, &buyer, 4_000_000).unwrap();
    let account = market.wallet_account(&seeder.pubkey(), token);
    let hand_over = set_authority(
        &TOKEN,
        &account,
        Some(&Pubkey::new_unique()),
        AuthorityType::AccountOwner,
        &seeder.pubkey(),
        &[],
    )
    .unwrap();
    env.send(&[hand_over], &[&seeder]).unwrap();

    env.set_time(market.params.closes_at);
    let before = env.balance(&account);
    let unsold = env.balance(&market.vaults[token]);
    env.settle(&market).unwrap();
    assert_eq!(env.balance(&account), before + unsold);
    assert!(env.state(&market).settled);
}

#[test]
fn creation_refuses_a_bad_price_or_close() {
    let mut env = Env::new();
    let mints = env.two_mints();
    let seeder = Pubkey::new_unique();
    for bad in [
        InitParams {
            price_money: 0,
            ..open_params(&seeder)
        },
        InitParams {
            closes_at: START,
            ..open_params(&seeder)
        },
        InitParams {
            closes_at: START + single_use_fixed_price_sale::config::MAX_SALE_SECS + 1,
            ..open_params(&seeder)
        },
        InitParams {
            proceeds_owner: Pubkey::default(),
            ..open_params(&seeder)
        },
    ] {
        assert_refused(env.create_market(mints, bad), StrategyError::BadInitData);
    }
}

#[test]
fn the_seed_is_the_tokens_for_sale_only() {
    let mut env = Env::new();
    let mints = env.two_mints();
    let seeder = env.funded_wallet(&mints, 10_000_000_000_000);
    let market = env
        .create_market(mints, open_params(&seeder.pubkey()))
        .unwrap();
    assert_refused(
        env.seed(&market, &seeder, [1_000, 1_000]),
        StrategyError::BadSeed,
    );
    assert_refused(
        env.seed(&market, &seeder, [0, 1_000]),
        StrategyError::BadSeed,
    );
}
