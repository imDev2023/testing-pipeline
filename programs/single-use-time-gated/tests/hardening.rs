//! Regression tests for the template's hardening (docs/security/single-use-amm/), each
//! named `sos_<finding id>` after the finding it closes, through the real router in LiteSVM.
//! Each fails on the template as it was before the hardening.

mod common;

use common::*;
use pipeline_client::Pubkey;
use single_use_time_gated::StrategyError;
use solana_signer::Signer;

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

/// A market seeded once its buys can never open again would lock the seed with no buyer ever
/// able to come: the seed is refused from `buys_close_at` on the time-gated market and from
/// `closes_at` on the sale, and accepted the second before.
#[test]
fn sos_bok05_the_seed_is_refused_once_buys_can_never_open() {
    let mut env = Env::new();
    let mints = env.two_mints();
    let seeder = env.funded_wallet(&mints, SEEDER_FUNDS);
    let params = InitParams {
        buys_close_at: START + 3_600,
        ..open_params(&seeder.pubkey())
    };
    let (end, refusal) = (params.buys_close_at, StrategyError::BuysClosed);
    let market = env.create_market(mints, params).unwrap();
    env.set_time(end);
    assert_refused(env.seed(&market, &seeder, seed_amounts()), refusal);
    env.set_time(end - 1);
    env.seed(&market, &seeder, seed_amounts()).unwrap();
}
