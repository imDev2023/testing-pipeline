//! Regression tests for the template's hardening (docs/security/single-use-amm/), each
//! named `sos_<finding id>` after the finding it closes, through the real router in LiteSVM.
//! Each fails on the template as it was before the hardening.

mod common;

use common::*;
use pipeline_client::Pubkey;
// @only fixed-price-sale
use solana_keypair::Keypair;
use solana_signer::Signer;
// @end
use __LIB__::StrategyError;

// @only time-gated
/// A time-gated market whose buys would close at or before its creation could never open its
/// buys: creation refuses it, while a close one second later is accepted.
#[test]
fn sos_k02_creation_refuses_buys_that_have_already_closed() {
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
/// of it is refused, and so is a quote mint as the token, whose supply nobody can hold whole.
#[test]
fn sos_k01_the_sale_seeds_the_tokens_whole_supply() {
    let mut env = Env::new();
    let mints = env.two_mints();
    let seeder = env.funded_wallet(&mints, 1_000_000);
    let market = env.create_market(mints, open_params(&seeder.pubkey())).unwrap();
    // The seeder keeps one token of its own, which it could sell into buyers' money.
    assert_refused(env.seed(&market, &seeder, [999_999, 0]), StrategyError::BadSeed);
    env.seed(&market, &seeder, [1_000_000, 0]).unwrap();

    // USDC as the token: even holding all of it, a quote mint is never the token for sale.
    let usdc = Pubkey::new_from_array(__LIB__::config::QUOTE_MINTS[2].to_bytes());
    let template = env.create_mint(&TOKEN, 6, None);
    let account = env.svm.get_account(&template).unwrap();
    env.svm.set_account(usdc, account).unwrap();
    let mints = [(usdc, TOKEN), env.two_mints()[1]];
    let seeder = Keypair::new();
    env.svm.airdrop(&seeder.pubkey(), SOL).unwrap();
    write_token_account(&mut env.svm, &usdc, &TOKEN, &seeder.pubkey(), 1_000_000).unwrap();
    let market = env.create_market(mints, open_params(&seeder.pubkey())).unwrap();
    assert_refused(env.seed(&market, &seeder, [1_000_000, 0]), StrategyError::BadSeed);
}
// @end
