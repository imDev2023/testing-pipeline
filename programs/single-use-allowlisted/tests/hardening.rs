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
