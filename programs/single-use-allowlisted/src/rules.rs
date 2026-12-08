//! The rule set, as pure functions of a market's parameters and the clock, so the program and
//! the tests read one definition (docs/spec/single-use-amm.md, "Rule sets").
//!
//! Rules gate buys, never exits (`SINGLE-08`): no rule here refuses a sale, but for the
//! fixed-price sale's close, which is its stated end.

use anchor_lang::prelude::*;

use crate::config;
use crate::errors::StrategyError;
use crate::state::InitParams;

/// This program's rule set, as `scripts/single-use-amm.mts` made it.
pub const RULE_SET: &str = "allowlisted";

/// Checks a new market's creation parameters at the Unix time `now`.
pub fn check_params(params: &InitParams, now: i64) -> Result<()> {
    require_keys_neq!(params.seeder, Pubkey::default(), StrategyError::BadInitData);
    require!(params.token_index <= 1, StrategyError::BadInitData);
    require!(
        params.fee_bps <= config::MAX_FEE_BPS,
        StrategyError::BadInitData
    );
    // Nobody can sign as the default key, so such a market could never list a wallet.
    require_keys_neq!(
        params.list_authority,
        Pubkey::default(),
        StrategyError::BadInitData
    );
    let _ = now;
    Ok(())
}

/// Whether only listed wallets may buy at the Unix time `now`.
pub fn list_holds(params: &InitParams, now: i64) -> bool {
    params.public_at == 0 || now < params.public_at
}

/// What the rules say of a trade at the Unix time `now`: `is_buy` when it pays out the
/// market's token.
pub fn check_trade(params: &InitParams, listed: bool, is_buy: bool, now: i64) -> Result<()> {
    if !is_buy {
        return Ok(());
    }
    require!(listed || !list_holds(params, now), StrategyError::NotListed);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn params() -> InitParams {
        InitParams {
            seeder: Pubkey::new_unique(),
            token_index: 0,
            fee_bps: 30,
            list_authority: Pubkey::new_unique(),
            public_at: 1_000,
        }
    }

    #[allow(unused_variables)]
    fn allowed(params: &InitParams, is_buy: bool, now: i64) -> bool {
        check_trade(params, false, is_buy, now).is_ok()
    }

    #[test]
    fn sales_are_never_refused_by_a_buy_rule() {
        let params = params();
        for now in [0, 999, 1_000, 1_999] {
            assert!(allowed(&params, false, now), "sale at {now}");
        }
    }

    #[test]
    fn buys_follow_the_rule_set() {
        let params = params();
        assert!(!allowed(&params, true, 999));
        assert!(allowed(&params, true, 1_000));
    }

    #[test]
    fn creation_refuses_an_empty_seeder_and_a_third_mint() {
        let mut bad = params();
        bad.seeder = Pubkey::default();
        assert!(check_params(&bad, 0).is_err());
        let mut bad = params();
        bad.token_index = 2;
        assert!(check_params(&bad, 0).is_err());
        assert!(check_params(&params(), 0).is_ok());
    }

    #[test]
    fn creation_refuses_a_fee_over_the_cap() {
        let mut bad = params();
        bad.fee_bps = config::MAX_FEE_BPS + 1;
        assert!(check_params(&bad, 0).is_err());
    }

    #[test]
    fn listed_wallets_buy_while_the_list_holds_and_anyone_after() {
        let params = params();
        assert!(check_trade(&params, true, true, 999).is_ok());
        assert!(check_trade(&params, false, true, 999).is_err());
        assert!(check_trade(&params, false, true, 1_000).is_ok());
        let mut no_authority = params;
        no_authority.list_authority = Pubkey::default();
        assert!(check_params(&no_authority, 0).is_err());
        let mut for_good = params;
        for_good.public_at = 0;
        assert!(check_trade(&for_good, false, true, i64::MAX).is_err());
        assert!(check_trade(&for_good, true, true, i64::MAX).is_ok());
    }
}
