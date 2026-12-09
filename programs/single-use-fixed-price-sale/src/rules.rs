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
            && closes_after_first_buy(params.closes_at, now)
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

/// Checks that a market may be seeded at the Unix time `now`: not once its buys can never
/// open again, which would lock the seed with no buyer ever able to come. Buys open no
/// earlier than `SEED_BUY_DELAY_SECS` after the seed (`check_trade`), so that time must come
/// before they close.
#[allow(unused_variables)]
pub fn check_seed(params: &InitParams, now: i64) -> Result<()> {
    // Each rule set refuses with one error, built in one place: Kani's cost grows with every
    // place a refusal is built.
    require!(
        closes_after_first_buy(params.closes_at, now),
        StrategyError::SaleClosed
    );
    Ok(())
}

/// Whether a close at `close` comes after the first buy a seed at `now` allows,
/// `now + SEED_BUY_DELAY_SECS`, without an addition that could overflow.
#[allow(dead_code)]
fn closes_after_first_buy(close: i64, now: i64) -> bool {
    close
        .checked_sub(config::SEED_BUY_DELAY_SECS)
        .is_some_and(|last_seed| last_seed > now)
}

/// What the rules say of a trade at the Unix time `now`: `is_buy` when it pays out the
/// market's token, on a market seeded at `seeded_at`.
pub fn check_trade(
    params: &InitParams,
    seeded_at: i64,
    settled: bool,
    is_buy: bool,
    now: i64,
) -> Result<()> {
    require!(
        !settled && now < params.closes_at,
        StrategyError::SaleClosed
    );
    if !is_buy {
        return Ok(());
    }
    require!(now >= params.opens_at, StrategyError::BuysNotOpen);
    // Buys open `SEED_BUY_DELAY_SECS` after the seed, on every rule set, so nobody, the seeder
    // included, buys in the seed's own transaction or its second, ahead of buyers who can see
    // the market only once it is seeded (`SINGLE-32`). A delay past `i64::MAX` never opens.
    require!(
        seeded_at
            .checked_add(config::SEED_BUY_DELAY_SECS)
            .is_some_and(|first_buy| now >= first_buy),
        StrategyError::JustSeeded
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
            price_money: 1_000,
            price_tokens: 3_000,
            opens_at: 1_000,
            closes_at: 2_000,
            proceeds_owner: Pubkey::new_unique(),
        }
    }

    #[allow(unused_variables)]
    fn allowed(params: &InitParams, is_buy: bool, now: i64) -> bool {
        check_trade(params, 0, false, is_buy, now).is_ok()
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
    fn buys_open_the_seeds_buy_delay_after_it() {
        let params = params();
        let at = |seeded_at, is_buy, now| check_trade(&params, seeded_at, false, is_buy, now);
        let delay = config::SEED_BUY_DELAY_SECS;
        assert!(at(1_200, true, 1_200).is_err());
        assert!(at(1_200, true, 1_200 + delay - 1).is_err());
        assert!(at(1_200, true, 1_200 + delay).is_ok());
        assert!(at(1_200, false, 1_200).is_ok());
        assert!(check_seed(&params, i64::MAX).is_err());
        assert!(check_seed(&params, 1_999 - delay).is_ok());
        assert!(check_seed(&params, 2_000 - delay).is_err());
        let mut closing = params;
        closing.opens_at = 0;
        closing.closes_at = delay;
        assert!(check_params(&closing, 0).is_err());
        closing.closes_at = delay + 1;
        assert!(check_params(&closing, 0).is_ok());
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
        assert!(check_trade(&params, 0, true, false, 1_500).is_err());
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

// Kani proofs of the rules (`cargo kani`, docs/toolchain.md), for every parameter and every
// Unix time; the property IDs are docs/security/single-use-amm/maths-properties.md's. The
// rules hold only comparisons and checked additions, so every harness runs over the full
// domain in the default tier. Each states the rule again, independently of `check_trade`
// and `check_params`, from docs/spec/single-use-amm.md's "Rule sets" and "Creation
// parameters".
#[cfg(kani)]
mod proofs {
    use super::*;

    fn any_key() -> Pubkey {
        Pubkey::new_from_array(kani::any())
    }

    fn any_params() -> InitParams {
        InitParams {
            seeder: any_key(),
            token_index: kani::any(),
            price_money: kani::any(),
            price_tokens: kani::any(),
            opens_at: kani::any(),
            closes_at: kani::any(),
            proceeds_owner: any_key(),
        }
    }

    /// What a market knows of a trade besides its parameters and the clock: when it was
    /// seeded, whether the sale is settled, and whether the trader is listed.
    #[derive(Clone, Copy)]
    struct Standing {
        seeded_at: i64,
        settled: bool,
    }

    fn any_standing() -> Standing {
        Standing {
            seeded_at: kani::any(),
            settled: kani::any(),
        }
    }

    #[allow(unused_variables)]
    fn allowed(params: &InitParams, standing: Standing, is_buy: bool, now: i64) -> bool {
        check_trade(params, standing.seeded_at, standing.settled, is_buy, now).is_ok()
    }

    /// Whether the market still trades at all at `now`: only the fixed-price sale ever
    /// stops, at its close or once settled.
    #[allow(unused_variables)]
    fn trading(params: &InitParams, standing: Standing, now: i64) -> bool {
        !standing.settled && now < params.closes_at
    }

    /// The rule set's buy rule, stated from the spec: buys open at `opens_at` (inclusive)
    /// and close at `buys_close_at` or `closes_at` (exclusive), so the windows are
    /// half-open and meet without a gap or an overlap; on an allowlisted market a listed
    /// wallet buys always, and anyone from `public_at` when it is not 0. On every rule set a
    /// buy comes no earlier than `SEED_BUY_DELAY_SECS` after the seed (`SINGLE-32`).
    #[allow(unused_variables)]
    fn buy_rule(params: &InitParams, standing: Standing, now: i64) -> bool {
        let after_seed =
            now as i128 >= standing.seeded_at as i128 + config::SEED_BUY_DELAY_SECS as i128;
        after_seed && trading(params, standing, now) && now >= params.opens_at
    }

    /// G1, rules gate buys, never exits (`SINGLE-08`): for every market, standing and time,
    /// a sale is refused only once a fixed-price sale has closed or been settled, its
    /// stated end; on the other rule sets never.
    #[kani::proof]
    fn a_sale_is_refused_only_by_the_sales_end() {
        let params = any_params();
        let standing = any_standing();
        let now: i64 = kani::any();
        assert_eq!(
            allowed(&params, standing, false, now),
            trading(&params, standing, now)
        );
    }

    /// G2: for every market, standing and time, a buy is allowed exactly when the rule set's
    /// rule says so.
    #[kani::proof]
    fn a_buy_is_refused_exactly_when_the_rule_says() {
        let params = any_params();
        let standing = any_standing();
        let now: i64 = kani::any();
        assert_eq!(
            allowed(&params, standing, true, now),
            buy_rule(&params, standing, now)
        );
    }

    /// `base + delay` when it fits in an i64, the Unix time a bound reaches.
    #[allow(dead_code)]
    fn latest(base: i64, delay: i64) -> Option<i128> {
        let sum = base as i128 + delay as i128;
        (sum <= i64::MAX as i128).then_some(sum)
    }

    /// The creation rules, stated from the spec's "Creation parameters" table, with every
    /// bound from `crate::config`. A time a bound would reach past `i64::MAX` refuses the
    /// market rather than wrapping (VP-089).
    fn creation_rule(params: &InitParams, now: i64) -> bool {
        let mut ok = params.seeder != Pubkey::default() && params.token_index <= 1;
        ok = ok
            && matches!(latest(now, config::MAX_OPEN_DELAY_SECS), Some(at) if params.opens_at as i128 <= at);
        ok = ok
            && params.price_money > 0
            && params.price_tokens > 0
            && params.closes_at > params.opens_at
            && params.closes_at as i128 > now as i128 + config::SEED_BUY_DELAY_SECS as i128
            && matches!(latest(now, config::MAX_SALE_SECS), Some(at) if params.closes_at as i128 <= at)
            && params.proceeds_owner != Pubkey::default();
        ok
    }

    /// G3: for every set of parameters and every creation time, a market is created exactly
    /// when the creation rules allow it, and never with a bound past its limit.
    #[kani::proof]
    fn creation_accepts_exactly_what_the_rules_allow() {
        let params = any_params();
        let now: i64 = kani::any();
        assert_eq!(
            check_params(&params, now).is_ok(),
            creation_rule(&params, now)
        );
    }

    /// G5: a seed is accepted exactly when the market's buys can still open `SEED_BUY_DELAY_SECS`
    /// after it (time-gated: that time before `buys_close_at` when it is not 0; the sale:
    /// before `closes_at`; allowlisted: always, while that time fits in an i64), and every seed
    /// accepted on a market creation accepts leaves buys that do open after it: from `opens_at`
    /// or that time, whichever is later, on the time-gated market and the sale; from that time
    /// for a listed wallet on the allowlisted market. No buy is ever allowed before it (G2).
    #[kani::proof]
    fn a_seed_is_accepted_exactly_while_buys_can_still_open() {
        let params = any_params();
        let created: i64 = kani::any();
        let now: i64 = kani::any();
        let next = now as i128 + config::SEED_BUY_DELAY_SECS as i128;
        let rule = next < params.closes_at as i128;
        assert_eq!(check_seed(&params, now).is_ok(), rule);
        kani::assume(check_params(&params, created).is_ok() && check_seed(&params, now).is_ok());
        let first = first_buy(&params, now);
        assert!(allowed(
            &params,
            Standing {
                seeded_at: now,
                settled: false
            },
            true,
            first
        ));
    }

    /// The first second a market seeded at `seeded_at` takes a buy, for a listed wallet on the
    /// allowlisted market: `SEED_BUY_DELAY_SECS` after the seed, or `opens_at` when that is
    /// later. The callers have checked that time fits in an i64.
    #[allow(unused_variables)]
    fn first_buy(params: &InitParams, seeded_at: i64) -> i64 {
        let next = seeded_at + config::SEED_BUY_DELAY_SECS;
        let next = params.opens_at.max(next);
        next
    }

    /// G4: every market creation accepts can be seeded in its own second and then has buys
    /// that do open: at `opens_at` or `SEED_BUY_DELAY_SECS` after the creation, whichever is
    /// later, for the time-gated market and the fixed-price sale (whose buys then stay open, and
    /// whose buyers can sell back, until its close, so its refund window is never empty), and
    /// from that time for a listed wallet, or from `public_at` or that time for anyone, for the
    /// allowlisted market.
    #[kani::proof]
    fn every_market_creation_accepts_opens_its_buys() {
        let params = any_params();
        let now: i64 = kani::any();
        kani::assume(check_params(&params, now).is_ok());
        assert!(check_seed(&params, now).is_ok());
        let first = first_buy(&params, now);
        let open = Standing {
            seeded_at: now,
            settled: false,
        };
        assert!(allowed(&params, open, true, first));
        assert!(allowed(&params, open, false, first));
        assert!(allowed(&params, open, false, now));
    }
}
