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
pub const RULE_SET: &str = "fixed-price-sale";

/// Checks a new market's creation parameters at the Unix time `now`.
pub fn check_params(params: &InitParams, now: i64) -> Result<()> {
    require_keys_neq!(params.seeder, Pubkey::default(), StrategyError::BadInitData);
    require!(params.token_index <= 1, StrategyError::BadInitData);
    let latest_open = now
        .checked_add(config::MAX_OPEN_DELAY_SECS)
        .ok_or(StrategyError::Overflow)?;
    require!(params.opens_at <= latest_open, StrategyError::BadInitData);
    require!(
        params.price_money > 0 && params.price_tokens > 0,
        StrategyError::BadInitData
    );
    let latest_close = now
        .checked_add(config::MAX_SALE_SECS)
        .ok_or(StrategyError::Overflow)?;
    require!(
        params.closes_at > params.opens_at
            && params.closes_at > now
            && params.closes_at <= latest_close,
        StrategyError::BadInitData
    );
    require_keys_neq!(
        params.proceeds_owner,
        Pubkey::default(),
        StrategyError::BadInitData
    );
    Ok(())
}

/// What the rules say of a trade at the Unix time `now`: `is_buy` when it pays out the
/// market's token.
pub fn check_trade(params: &InitParams, settled: bool, is_buy: bool, now: i64) -> Result<()> {
    require!(
        !settled && now < params.closes_at,
        StrategyError::SaleClosed
    );
    if !is_buy {
        return Ok(());
    }
    require!(now >= params.opens_at, StrategyError::BuysNotOpen);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn params() -> InitParams {
        InitParams {
            seeder: Pubkey::new_unique(),
            token_index: 0,
            price_money: 1_000,
            price_tokens: 3_000,
            opens_at: 1_000,
            closes_at: 2_000,
            proceeds_owner: Pubkey::new_unique(),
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
    fn creation_refuses_an_opening_past_the_longest_delay() {
        let mut bad = params();
        bad.opens_at = config::MAX_OPEN_DELAY_SECS + 1;
        bad.closes_at = bad.opens_at + 1;
        assert!(check_params(&bad, 0).is_err());
    }

    #[test]
    fn the_sale_closes_both_ways_at_its_close_and_when_settled() {
        let params = params();
        assert!(!allowed(&params, true, 2_000));
        assert!(!allowed(&params, false, 2_000));
        assert!(check_trade(&params, true, false, 1_500).is_err());
    }

    #[test]
    fn creation_refuses_a_bad_price_or_close() {
        let mut bad = params();
        bad.price_money = 0;
        assert!(check_params(&bad, 0).is_err());
        let mut bad = params();
        bad.closes_at = bad.opens_at;
        assert!(check_params(&bad, 0).is_err());
        let mut bad = params();
        bad.closes_at = config::MAX_SALE_SECS + 1;
        assert!(check_params(&bad, 0).is_err());
        let mut bad = params();
        bad.proceeds_owner = Pubkey::default();
        assert!(check_params(&bad, 0).is_err());
    }
}
