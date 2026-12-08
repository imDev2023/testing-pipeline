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
pub const RULE_SET: &str = "time-gated";

/// Checks a new market's creation parameters at the Unix time `now`.
pub fn check_params(params: &InitParams, now: i64) -> Result<()> {
    require_keys_neq!(params.seeder, Pubkey::default(), StrategyError::BadInitData);
    require!(params.token_index <= 1, StrategyError::BadInitData);
    require!(
        params.fee_bps <= config::MAX_FEE_BPS,
        StrategyError::BadInitData
    );
    let latest_open = now
        .checked_add(config::MAX_OPEN_DELAY_SECS)
        .ok_or(StrategyError::Overflow)?;
    require!(params.opens_at <= latest_open, StrategyError::BadInitData);
    require!(
        params.buys_close_at == 0 || params.buys_close_at > params.opens_at,
        StrategyError::BadInitData
    );
    Ok(())
}

/// What the rules say of a trade at the Unix time `now`: `is_buy` when it pays out the
/// market's token.
pub fn check_trade(params: &InitParams, is_buy: bool, now: i64) -> Result<()> {
    if !is_buy {
        return Ok(());
    }
    require!(now >= params.opens_at, StrategyError::BuysNotOpen);
    require!(
        params.buys_close_at == 0 || now < params.buys_close_at,
        StrategyError::BuysClosed
    );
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
            opens_at: 1_000,
            buys_close_at: 0,
        }
    }

    #[allow(unused_variables)]
    fn allowed(params: &InitParams, is_buy: bool, now: i64) -> bool {
        check_trade(params, is_buy, now).is_ok()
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
    fn creation_refuses_an_opening_past_the_longest_delay() {
        let mut bad = params();
        bad.opens_at = config::MAX_OPEN_DELAY_SECS + 1;
        assert!(check_params(&bad, 0).is_err());
    }

    #[test]
    fn buys_close_when_asked_and_sales_stay_open() {
        let mut params = params();
        params.buys_close_at = 1_500;
        assert!(allowed(&params, true, 1_499));
        assert!(!allowed(&params, true, 1_500));
        assert!(allowed(&params, false, 1_500));
        let mut bad = params;
        bad.buys_close_at = bad.opens_at;
        assert!(check_params(&bad, 0).is_err());
    }
}
