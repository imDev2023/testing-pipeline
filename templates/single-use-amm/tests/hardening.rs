//! Regression tests for the template's hardening (docs/security/single-use-amm/), each
//! named `sos_<finding id>` after the finding it closes, through the real router in LiteSVM.
//! Each fails on the template as it was before the hardening.

mod common;

use common::*;
use pipeline_client::Pubkey;
// @only fixed-price-sale
use solana_keypair::Keypair;
// @end
use solana_signer::Signer;
use __LIB__::StrategyError;

/// A quote mint as the market's token would turn its rules around, gating trades of the money
/// everyone holds rather than of the token launched, and a sale's whole supply of it could
/// never be seeded: creation refuses a market whose `token_index` names a quote mint, on either
/// side, while the same mints with the token on the other side are accepted.
#[test]
fn sos_h007_creation_refuses_a_quote_mint_as_the_token() {
    let mut env = Env::new();
    let usdc = Pubkey::new_from_array(__LIB__::config::QUOTE_MINTS[2].to_bytes());
    let template = env.create_mint(&TOKEN, 6, None);
    let account = env.svm.get_account(&template).unwrap();
    env.svm.set_account(usdc, account).unwrap();
    let seeder = Pubkey::new_unique();
    for usdc_side in 0..2u8 {
        let other = env.create_mint(&TOKEN_2022, 9, None);
        let mut mints = [(other, TOKEN_2022), (other, TOKEN_2022)];
        mints[usdc_side as usize] = (usdc, TOKEN);
        let token_on_usdc = InitParams {
            token_index: usdc_side,
            ..open_params(&seeder)
        };
        assert_refused(env.create_market(mints, token_on_usdc), StrategyError::BadInitData);
        let token_on_other = InitParams {
            token_index: 1 - usdc_side,
            ..open_params(&seeder)
        };
        env.create_market(mints, token_on_other).unwrap();
    }
}

/// A mint's freeze authority could freeze a vault and then be revoked, passing the seed's check
/// of the mints' authorities while the market could never take that mint in again (on a
/// fixed-price sale, whose empty money vault the seed puts nothing into, never take a buy):
/// the seed refuses a market with a frozen vault.
#[test]
fn sos_h035_the_seed_refuses_a_frozen_vault() {
    use spl_token_2022_interface::instruction::{freeze_account, set_authority, AuthorityType};
    let mut env = Env::new();
    let freezable = env.create_mint_with(&TOKEN, 6, MintSetup { freeze_authority: true, ..MintSetup::default() });
    let other = env.create_mint(&TOKEN_2022, 9, None);
    let mints = [(other, TOKEN_2022), (freezable, TOKEN)];
    let seeder = env.funded_wallet(&mints, SEEDER_FUNDS);
    let market = env.create_market(mints, open_params(&seeder.pubkey())).unwrap();
    let admin = env.admin.pubkey();
    let freeze = freeze_account(&TOKEN, &market.vaults[1], &freezable, &admin, &[]).unwrap();
    let revoke = set_authority(&TOKEN, &freezable, None, AuthorityType::FreezeAccount, &admin, &[]).unwrap();
    env.send(&[freeze, revoke], &[]).unwrap();
    assert_refused(env.seed(&market, &seeder, seed_amounts()), StrategyError::VaultFrozen);
}

// @only time-gated
/// A time-gated market whose buys would close at or before its creation could never open its
/// buys: creation refuses it, while a close one second later is accepted.
#[test]
fn sos_h028_creation_refuses_buys_that_have_already_closed() {
    let mut env = Env::new();
    let seeder = Pubkey::new_unique();
    for buys_close_at in [START - 1, START] {
        let mints = env.two_mints();
        let closed = InitParams {
            opens_at: START - 3_600,
            buys_close_at,
            ..open_params(&seeder)
        };
        assert_refused(env.create_market(mints, closed), StrategyError::BadInitData);
    }
    let mints = env.two_mints();
    let open = InitParams {
        opens_at: START - 3_600,
        buys_close_at: START + 1,
        ..open_params(&seeder)
    };
    env.create_market(mints, open).unwrap();
}
// @end

// @only fixed-price-sale
/// A fixed-price sale's refund holds only while every token outside the market was bought from
/// it, so the seed must leave the token vault holding the token's whole supply: a seed of part
/// of it is refused.
#[test]
fn sos_h001_the_sale_seeds_the_tokens_whole_supply() {
    let mut env = Env::new();
    let mints = env.two_mints();
    let seeder = env.funded_wallet(&mints, 1_000_000);
    let market = env.create_market(mints, open_params(&seeder.pubkey())).unwrap();
    // The seeder keeps one token of its own, which it could sell into buyers' money.
    assert_refused(env.seed(&market, &seeder, [999_999, 0]), StrategyError::BadSeed);
    env.seed(&market, &seeder, [1_000_000, 0]).unwrap();
}
// @end

// @only fixed-price-sale
/// A seeded sale at `price_money` money units for `price_tokens` token units, and a buyer
/// holding `money` of the money mint and none of the token.
fn sale_at(env: &mut Env, price_money: u64, price_tokens: u64, money: u64) -> (Market, Keypair) {
    let mints = env.two_mints();
    let seeder = env.funded_wallet(&mints, SEEDER_FUNDS);
    let params = InitParams {
        price_money,
        price_tokens,
        ..open_params(&seeder.pubkey())
    };
    let market = env.create_market(mints, params).unwrap();
    env.seed(&market, &seeder, seed_amounts()).unwrap();
    let buyer = env.funded_wallet(&mints, 0);
    write_token_account(&mut env.svm, &mints[market.money()].0, &mints[market.money()].1, &buyer.pubkey(), money).unwrap();
    (market, buyer)
}

/// A swap of `amount` from mint `input` at its quote, which must charge `charged` of it.
fn swap_charging(env: &mut Env, market: &Market, trader: &Keypair, input: usize, amount: u64, charged: u64) -> pipeline_client::SwapResult {
    let quote = env.quote(market, &trade_by(&trader.pubkey(), input, 1 - input, amount)).unwrap();
    assert_eq!(quote.amount_in, charged, "the quote charges only what its output costs");
    let swapped = env.swap(market, trader, (input, 1 - input), amount, quote.amount_out).unwrap();
    assert_eq!(swapped.net_sent, charged, "the swap refunds the rest of the input");
    assert_eq!(swapped.received, quote.amount_out);
    swapped
}

/// The sale pays out whole token units, rounding down, so it charges a buy only what those
/// units cost at the sale price, rounding up, and refunds the rest, and a sale back only the
/// tokens its money costs: nothing a buyer pays is kept beyond less than one unit of rounding,
/// so a buyer can always sell back what they bought for what it cost them.
#[test]
fn sos_h023_the_sale_charges_only_what_its_output_costs() {
    let mut env = Env::new();
    // 3 money units buy 2 tokens: 10 money buys 6 tokens, which cost 9.
    let (market, buyer) = sale_at(&mut env, 3, 2, 1_000);
    let (token, money) = (market.token(), market.money());
    assert_eq!(swap_charging(&mut env, &market, &buyer, money, 10, 9).received, 6);
    assert_eq!(env.state(&market).reserves[money], 9);
    assert_eq!(env.balance(&market.vaults[money]), 9);
    // Selling 4 of them back returns what they cost, 6, with room left for the router's fee,
    // which it takes from the input on top.
    assert_eq!(swap_charging(&mut env, &market, &buyer, token, 4, 4).received, 6);

    // 2 money units buy 5 tokens: selling 4 tokens pays 1 money, which costs 3 of them.
    let (market, buyer) = sale_at(&mut env, 2, 5, 1_000);
    let (token, money) = (market.token(), market.money());
    assert_eq!(swap_charging(&mut env, &market, &buyer, money, 4, 4).received, 10);
    let sold = swap_charging(&mut env, &market, &buyer, token, 4, 3);
    assert_eq!(sold.received, 1);
    // The unneeded token came back: only the 3 charged and the router's fee on them left.
    assert_eq!(env.wallet_balance(&market, &buyer.pubkey(), token), 10 - 3 - sold.pipeline_fee);
}
// @end

// @only time-gated fixed-price-sale
/// A market seeded once its buys can never open again would lock the seed with no buyer ever
/// able to come: the seed is refused from `buys_close_at` on the time-gated market and from
/// `closes_at` on the sale, and accepted the second before.
#[test]
fn sos_h027_the_seed_is_refused_once_buys_can_never_open() {
    let mut env = Env::new();
    let mints = env.two_mints();
    let seeder = env.funded_wallet(&mints, SEEDER_FUNDS);
    // @only time-gated
    let params = InitParams {
        buys_close_at: START + 3_600,
        ..open_params(&seeder.pubkey())
    };
    let (end, refusal) = (params.buys_close_at, StrategyError::BuysClosed);
    // @end
    // @only fixed-price-sale
    let params = open_params(&seeder.pubkey());
    let (end, refusal) = (params.closes_at, StrategyError::SaleClosed);
    // @end
    let market = env.create_market(mints, params).unwrap();
    env.set_time(end);
    assert_refused(env.seed(&market, &seeder, seed_amounts()), refusal);
    env.set_time(end - 1);
    env.seed(&market, &seeder, seed_amounts()).unwrap();
}
// @end
