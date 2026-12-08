//! Regression tests for the template's hardening (docs/security/single-use-amm/), each
//! named `sos_<finding id>` after the finding it closes, through the real router in LiteSVM.
//! Each fails on the template as it was before the hardening.

mod common;

use common::*;
use pipeline_client::Pubkey;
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
