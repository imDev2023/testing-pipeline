//! Regression tests for the template's hardening (docs/security/single-use-amm/), each
//! named `sos_<finding id>` after the finding it closes, through the real router in LiteSVM.
//! Each fails on the template as it was before the hardening.

mod common;

use common::*;
use pipeline_client::Pubkey;
use single_use_allowlisted::StrategyError;
use solana_signer::Signer;

/// A quote mint as the market's token would turn its rules around, gating trades of the money
/// everyone holds rather than of the token launched, and a sale's whole supply of it could
/// never be seeded: creation refuses a market whose `token_index` names a quote mint, on either
/// side, while the same mints with the token on the other side are accepted.
#[test]
fn sos_h007_creation_refuses_a_quote_mint_as_the_token() {
    let mut env = Env::new();
    let usdc = Pubkey::new_from_array(single_use_allowlisted::config::QUOTE_MINTS[2].to_bytes());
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
        assert_refused(
            env.create_market(mints, token_on_usdc),
            StrategyError::BadInitData,
        );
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
    let freezable = env.create_mint_with(
        &TOKEN,
        6,
        MintSetup {
            freeze_authority: true,
            ..MintSetup::default()
        },
    );
    let other = env.create_mint(&TOKEN_2022, 9, None);
    let mints = [(other, TOKEN_2022), (freezable, TOKEN)];
    let seeder = env.funded_wallet(&mints, SEEDER_FUNDS);
    let market = env
        .create_market(mints, open_params(&seeder.pubkey()))
        .unwrap();
    let admin = env.admin.pubkey();
    let freeze = freeze_account(&TOKEN, &market.vaults[1], &freezable, &admin, &[]).unwrap();
    let revoke = set_authority(
        &TOKEN,
        &freezable,
        None,
        AuthorityType::FreezeAccount,
        &admin,
        &[],
    )
    .unwrap();
    env.send(&[freeze, revoke], &[]).unwrap();
    assert_refused(
        env.seed(&market, &seeder, seed_amounts()),
        StrategyError::VaultFrozen,
    );
}

/// A trader naming the market's own output vault as its output account would make the payout a
/// transfer from the vault to itself: the vault keeps the tokens while the recorded reserve
/// falls, moving the price for the input alone. The swap refuses it.
#[test]
fn sos_h016_a_swap_cannot_pay_out_into_the_markets_own_vault() {
    let mut env = Env::new();
    let (market, _) = open_market(&mut env);
    let mints = [
        (market.mints[0], market.token_programs[0]),
        (market.mints[1], market.token_programs[1]),
    ];
    let trader = env.funded_wallet(&mints, 0);
    let (token, money) = (market.token(), market.money());
    write_token_account(
        &mut env.svm,
        &market.mints[money],
        &market.token_programs[money],
        &trader.pubkey(),
        1_000_000_000,
    )
    .unwrap();
    let owner = trader.pubkey();
    let trade = trade_by(&owner, money, token, 1_000_000);
    let accounts = pipeline_client::SwapAccounts {
        trader: owner,
        strategy_program: strategy_id(),
        market_state: market.state,
        trader_input: market.wallet_account(&owner, money),
        trader_output: market.vaults[token],
        input_vault: market.vaults[money],
        input_mint: market.mints[money],
        output_mint: market.mints[token],
        input_token_program: market.token_programs[money],
        output_token_program: market.token_programs[token],
        integrator_fee_account: None,
        strategy_accounts: env.resolve_accounts(&market, &trade).unwrap(),
        input_hook_accounts: vec![],
    };
    let args = pipeline_client::SwapArgs {
        mode: pipeline_client::TradeMode::ExactIn,
        amount_in: 1_000_000,
        amount_out: 0,
        min_amount_out: 0,
        integrator_fee_bps: 0,
        input_hook_accounts: 0,
        extra: vec![],
    };
    let reserves = env.state(&market).reserves;
    assert_refused(
        env.send(&[pipeline_client::swap(&accounts, &args)], &[&trader]),
        StrategyError::WrongAccount,
    );
    assert_eq!(env.state(&market).reserves, reserves);
}

/// Supply kept outside a constant-product pool could be sold into it and take most of its
/// locked money side, so the seed must leave the token vault holding the token's whole supply,
/// as a fixed-price sale's must: a seed of part of it is refused.
#[test]
fn sos_h030_the_pool_seeds_the_tokens_whole_supply() {
    let mut env = Env::new();
    let mints = env.two_mints();
    let seeder = env.funded_wallet(&mints, 1_000_000);
    let market = env
        .create_market(mints, open_params(&seeder.pubkey()))
        .unwrap();
    // The seeder keeps one token of its own, which it could sell into the pool's money.
    assert_refused(
        env.seed(&market, &seeder, [999_999, 500_000]),
        StrategyError::BadSeed,
    );
    env.seed(&market, &seeder, [1_000_000, 500_000]).unwrap();
}

/// A `public_at` years away would keep a market's list far longer than any other rule set may
/// make its buyers wait: when it is not 0 it may be at most `MAX_PUBLIC_DELAY_SECS` after
/// creation, and 0 still keeps the list for good.
#[test]
fn sos_h044_the_list_may_hold_no_longer_than_the_longest_delay() {
    let mut env = Env::new();
    let seeder = Pubkey::new_unique();
    let longest = single_use_allowlisted::config::MAX_PUBLIC_DELAY_SECS;
    let late = InitParams {
        public_at: START + longest + 1,
        ..open_params(&seeder)
    };
    let mints = env.two_mints();
    assert_refused(env.create_market(mints, late), StrategyError::BadInitData);
    for public_at in [START + longest, 0, START - 1] {
        let ok = InitParams {
            public_at,
            ..open_params(&seeder)
        };
        let mints = env.two_mints();
        env.create_market(mints, ok).unwrap();
    }
}
