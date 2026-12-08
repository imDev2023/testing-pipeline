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
pub const RULE_SET: &str = "__RULE_SET__";

/// Checks a new market's creation parameters at the Unix time `now`.
pub fn check_params(params: &InitParams, now: i64) -> Result<()> {
    require_keys_neq!(params.seeder, Pubkey::default(), StrategyError::BadInitData);
    require!(params.token_index <= 1, StrategyError::BadInitData);
    // @only time-gated allowlisted
    require!(
        params.fee_bps <= config::MAX_FEE_BPS,
        StrategyError::BadInitData
    );
    // @end
    // @only time-gated fixed-price-sale
    let latest_open = now
        .checked_add(config::MAX_OPEN_DELAY_SECS)
        .ok_or(StrategyError::Overflow)?;
    require!(params.opens_at <= latest_open, StrategyError::BadInitData);
    // @end
    // @only time-gated
    require!(
        params.buys_close_at == 0 || params.buys_close_at > params.opens_at,
        StrategyError::BadInitData
    );
    // @end
    // @only fixed-price-sale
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
    // @end
    // @only allowlisted
    // Nobody can sign as the default key, so such a market could never list a wallet.
    require_keys_neq!(
        params.list_authority,
        Pubkey::default(),
        StrategyError::BadInitData
    );
    let _ = now;
    // @end
    Ok(())
}

// @only allowlisted
/// Whether only listed wallets may buy at the Unix time `now`.
pub fn list_holds(params: &InitParams, now: i64) -> bool {
    params.public_at == 0 || now < params.public_at
}
// @end

/// What the rules say of a trade at the Unix time `now`: `is_buy` when it pays out the
/// market's token.
pub fn check_trade(
    params: &InitParams,
    // @only fixed-price-sale
    settled: bool,
    // @end
    // @only allowlisted
    listed: bool,
    // @end
    is_buy: bool,
    now: i64,
) -> Result<()> {
    // @only fixed-price-sale
    require!(
        !settled && now < params.closes_at,
        StrategyError::SaleClosed
    );
    // @end
    if !is_buy {
        return Ok(());
    }
    // @only time-gated fixed-price-sale
    require!(now >= params.opens_at, StrategyError::BuysNotOpen);
    // @end
    // @only time-gated
    require!(
        params.buys_close_at == 0 || now < params.buys_close_at,
        StrategyError::BuysClosed
    );
    // @end
    // @only allowlisted
    require!(listed || !list_holds(params, now), StrategyError::NotListed);
    // @end
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn params() -> InitParams {
        InitParams {
            seeder: Pubkey::new_unique(),
            token_index: 0,
            // @only time-gated allowlisted
            fee_bps: 30,
            // @end
            // @only time-gated
            opens_at: 1_000,
            buys_close_at: 0,
            // @end
            // @only fixed-price-sale
            price_money: 1_000,
            price_tokens: 3_000,
            opens_at: 1_000,
            closes_at: 2_000,
            proceeds_owner: Pubkey::new_unique(),
            // @end
            // @only allowlisted
            list_authority: Pubkey::new_unique(),
            public_at: 1_000,
            // @end
        }
    }

    #[allow(unused_variables)]
    fn allowed(params: &InitParams, is_buy: bool, now: i64) -> bool {
        check_trade(
            params,
            // @only fixed-price-sale
            false,
            // @end
            // @only allowlisted
            false,
            // @end
            is_buy,
            now,
        )
        .is_ok()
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

    // @only time-gated allowlisted
    #[test]
    fn creation_refuses_a_fee_over_the_cap() {
        let mut bad = params();
        bad.fee_bps = config::MAX_FEE_BPS + 1;
        assert!(check_params(&bad, 0).is_err());
    }
    // @end

    // @only time-gated fixed-price-sale
    #[test]
    fn creation_refuses_an_opening_past_the_longest_delay() {
        let mut bad = params();
        bad.opens_at = config::MAX_OPEN_DELAY_SECS + 1;
        // @only fixed-price-sale
        bad.closes_at = bad.opens_at + 1;
        // @end
        assert!(check_params(&bad, 0).is_err());
    }
    // @end

    // @only time-gated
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
    // @end

    // @only fixed-price-sale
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
    // @end

    // @only allowlisted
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
    // @end
}
