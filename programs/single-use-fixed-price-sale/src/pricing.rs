//! Pricing: [`quote`] is the only pricing function. `pipeline_quote` calls it to answer quotes
//! and `pipeline_swap` calls it to settle trades, so a quote is always exactly what a swap
//! delivers (docs/spec/README.md, "Strategy rules").
//!
//! Amounts are measured at the market's vaults: input is what arrived, output is what leaves.
//! Pipeline's fee is charged by the router on top. Every division rounds down, so the market
//! never pays out more than its formula allows.

use anchor_lang::prelude::*;
use pipeline_strategy_interface::{QuoteResult, TradeMode, TradeRequest};

use crate::errors::StrategyError;
use crate::state::Market;

/// Reported to the router at market creation: exact-out is refused, as in our other
/// strategies.
pub const SUPPORTS_EXACT_OUT: bool = false;

/// Prices `trade` against `market`. Used by both `pipeline_quote` and `pipeline_swap`.
pub fn quote(market: &Market, trade: &TradeRequest) -> Result<QuoteResult> {
    require!(
        trade.mode == TradeMode::ExactIn,
        StrategyError::ExactOutNotSupported
    );
    let (input, output) = Market::sides(trade)?;
    let reserve_out = market.reserves[output];
    let _ = input;
    let (price_money, price_tokens) = (market.params.price_money, market.params.price_tokens);
    let is_buy = market.is_buy(output);
    let amount_out = fixed_price_out(trade.amount, price_money, price_tokens, is_buy)
        .ok_or(StrategyError::InsufficientLiquidity)?;
    require!(
        amount_out <= reserve_out,
        StrategyError::InsufficientLiquidity
    );
    // A trade that buys nothing would keep the trader's whole input.
    require!(amount_out > 0, StrategyError::ZeroOutput);
    // Only what the output costs at the sale price, rounding up; the swap refunds the rest, so
    // the sale keeps nothing of a trade beyond less than one unit of rounding.
    let amount_in = fixed_price_cost(amount_out, price_money, price_tokens, is_buy)
        .ok_or(StrategyError::Overflow)?;
    Ok(QuoteResult {
        amount_in,
        amount_out,
    })
}

/// What `amount_in` buys at the sale price: a buy (`is_buy`) of money pays out
/// `floor(in × price_tokens / price_money)` tokens, a sale of tokens pays out
/// `floor(in × price_money / price_tokens)` money. `None` when the result does not fit in a
/// u64 or a price part is 0.
pub fn fixed_price_out(
    amount_in: u64,
    price_money: u64,
    price_tokens: u64,
    is_buy: bool,
) -> Option<u64> {
    let (numerator, denominator) = if is_buy {
        (price_tokens, price_money)
    } else {
        (price_money, price_tokens)
    };
    if denominator == 0 {
        return None;
    }
    // Both factors are below 2^64, so the product fits in a u128.
    u64::try_from(amount_in as u128 * numerator as u128 / denominator as u128).ok()
}

/// What `amount_out` costs at the sale price, rounding up: a buy (`is_buy`) of tokens costs
/// `ceil(out × price_money / price_tokens)` money, a sale's money costs
/// `ceil(out × price_tokens / price_money)` tokens. For `amount_out = fixed_price_out(in)` it
/// is at most `in`, so a swap charges it and refunds the rest. `None` when a price part is 0
/// or the cost does not fit in a u64.
pub fn fixed_price_cost(
    amount_out: u64,
    price_money: u64,
    price_tokens: u64,
    is_buy: bool,
) -> Option<u64> {
    let (numerator, denominator) = if is_buy {
        (price_tokens, price_money)
    } else {
        (price_money, price_tokens)
    };
    if numerator == 0 {
        return None;
    }
    // Both factors are below 2^64, so the product fits in a u128.
    u64::try_from((amount_out as u128 * denominator as u128).div_ceil(numerator as u128)).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_sale_price_rounds_down_both_ways() {
        // 1,000 money units buy 3,000 tokens.
        assert_eq!(fixed_price_out(1_000, 1_000, 3_000, true), Some(3_000));
        assert_eq!(fixed_price_out(1, 1_000, 3_000, true), Some(3));
        assert_eq!(fixed_price_out(3_000, 1_000, 3_000, false), Some(1_000));
        assert_eq!(fixed_price_out(2, 1_000, 3_000, false), Some(0));
        assert_eq!(fixed_price_out(u64::MAX, 1, 2, true), None);
        assert_eq!(fixed_price_out(1, 0, 2, true), None);
    }
}

// Kani proofs of the pricing (`cargo kani`, docs/toolchain.md), in the tiers Book of
// Knowledge uses in Pipeline; the property IDs are
// docs/security/single-use-amm/maths-properties.md's. CBMC turns a division into a fresh
// quotient tied to its operands by a multiplier, and SAT solvers find relating that quotient
// back to its inputs very hard, so:
// - full domain, default: the maths never panicking, for every input;
// - bounded, default: properties about quotients, with the reserves, amounts and prices
//   below `SMALL`, and every fee up to the cap;
// - full domain behind `RUSTFLAGS="--cfg kani_full"`: those same properties for every input
//   (Z3 proves them for every input instead, `proofs/pricing_z3.py`).
#[cfg(kani)]
mod proofs {
    use super::*;

    /// Bound of the bounded tier on reserves, amounts and prices.
    const SMALL: u64 = 1 << 3;

    fn below(bound: u64) -> u64 {
        kani::any_where(|&value| value < bound)
    }

    /// N2: for any amount and price, both ways, the sale price is computed without
    /// panicking, and is `None` whenever the price part it divides by is 0.
    #[kani::proof]
    #[kani::solver(cadical)]
    fn fixed_price_out_never_panics() {
        let (amount, price_money, price_tokens, is_buy): (u64, u64, u64, bool) = kani::any();
        let result = fixed_price_out(amount, price_money, price_tokens, is_buy);
        let denominator = if is_buy { price_money } else { price_tokens };
        if denominator == 0 {
            assert!(result.is_none());
        }
    }

    /// P1: the sale price is exactly `floor(in × numerator / denominator)`, stated without
    /// division, and `None` exactly when that does not fit in a u64 or the denominator is 0.
    fn assert_sale_price_is_the_floor(
        amount: u64,
        price_money: u64,
        price_tokens: u64,
        is_buy: bool,
    ) {
        let (numerator, denominator) = if is_buy {
            (price_tokens, price_money)
        } else {
            (price_money, price_tokens)
        };
        let exact = amount as u128 * numerator as u128;
        match fixed_price_out(amount, price_money, price_tokens, is_buy) {
            Some(out) => {
                assert!(denominator > 0);
                assert!(out as u128 * denominator as u128 <= exact);
                assert!(exact < (out as u128 + 1) * denominator as u128);
            }
            None => {
                assert!(denominator == 0 || exact >= (u64::MAX as u128 + 1) * denominator as u128)
            }
        }
    }

    #[kani::proof]
    #[kani::solver(cadical)]
    fn the_sale_price_is_the_floor_bounded() {
        assert_sale_price_is_the_floor(below(SMALL), below(SMALL), below(SMALL), kani::any());
    }

    #[cfg(kani_full)]
    #[kani::proof]
    #[kani::solver(cadical)]
    fn the_sale_price_is_the_floor() {
        assert_sale_price_is_the_floor(kani::any(), kani::any(), kani::any(), kani::any());
    }

    /// N3: for any output and price, both ways, the cost is computed without panicking, and is
    /// `None` whenever the price part it divides by is 0.
    #[kani::proof]
    #[kani::solver(cadical)]
    fn fixed_price_cost_never_panics() {
        let (amount_out, price_money, price_tokens, is_buy): (u64, u64, u64, bool) = kani::any();
        let result = fixed_price_cost(amount_out, price_money, price_tokens, is_buy);
        let numerator = if is_buy { price_tokens } else { price_money };
        if numerator == 0 {
            assert!(result.is_none());
        }
    }

    /// P5: a trade is charged the cost of its output at the sale price rounded up, stated
    /// without division: at most its amount, so the swap only ever refunds, and never less
    /// than the output is worth at the price.
    fn assert_charged_its_outputs_cost(
        amount: u64,
        price_money: u64,
        price_tokens: u64,
        is_buy: bool,
    ) {
        let (numerator, denominator) = if is_buy {
            (price_tokens, price_money)
        } else {
            (price_money, price_tokens)
        };
        let Some(out) = fixed_price_out(amount, price_money, price_tokens, is_buy) else {
            return;
        };
        if numerator == 0 {
            return;
        }
        let charged = fixed_price_cost(out, price_money, price_tokens, is_buy).unwrap();
        assert!(charged <= amount);
        let worth = out as u128 * denominator as u128;
        assert!(charged as u128 * numerator as u128 >= worth);
        assert!(charged == 0 || (charged as u128 - 1) * (numerator as u128) < worth);
    }

    #[kani::proof]
    #[kani::solver(cadical)]
    fn a_trade_is_charged_its_outputs_cost_bounded() {
        assert_charged_its_outputs_cost(below(SMALL), below(SMALL), below(SMALL), kani::any());
    }

    #[cfg(kani_full)]
    #[kani::proof]
    #[kani::solver(cadical)]
    fn a_trade_is_charged_its_outputs_cost() {
        assert_charged_its_outputs_cost(kani::any(), kani::any(), kani::any(), kani::any());
    }

    /// P2: buying at the sale price and selling all of it straight back, or selling and
    /// buying straight back, never returns more than went in.
    fn assert_round_trip_never_gains(
        amount: u64,
        price_money: u64,
        price_tokens: u64,
        buy_first: bool,
    ) {
        if let Some(out) = fixed_price_out(amount, price_money, price_tokens, buy_first) {
            if let Some(back) = fixed_price_out(out, price_money, price_tokens, !buy_first) {
                assert!(back <= amount);
            }
        }
    }

    #[kani::proof]
    #[kani::solver(cadical)]
    fn a_round_trip_at_the_sale_price_never_returns_more_bounded() {
        assert_round_trip_never_gains(below(SMALL), below(SMALL), below(SMALL), kani::any());
    }

    #[cfg(kani_full)]
    #[kani::proof]
    #[kani::solver(cadical)]
    fn a_round_trip_at_the_sale_price_never_returns_more() {
        assert_round_trip_never_gains(kani::any(), kani::any(), kani::any(), kani::any());
    }

    /// P3 and P4: more in never pays out less, and two trades never pay out more than one
    /// of their sum.
    fn assert_monotone_and_split(
        first: u64,
        second: u64,
        price_money: u64,
        price_tokens: u64,
        is_buy: bool,
    ) {
        let Some(whole) = first.checked_add(second) else {
            return;
        };
        if let Some(single) = fixed_price_out(whole, price_money, price_tokens, is_buy) {
            let one = fixed_price_out(first, price_money, price_tokens, is_buy);
            let two = fixed_price_out(second, price_money, price_tokens, is_buy);
            // A part of a trade whose whole fits always fits.
            let (Some(one), Some(two)) = (one, two) else {
                panic!("a part of a trade that fits did not fit");
            };
            assert!(one <= single);
            assert!(one as u128 + two as u128 <= single as u128);
        }
    }

    #[kani::proof]
    #[kani::solver(cadical)]
    fn more_in_never_pays_less_and_splitting_never_pays_more_bounded() {
        assert_monotone_and_split(
            below(SMALL),
            below(SMALL),
            below(SMALL),
            below(SMALL),
            kani::any(),
        );
    }

    #[cfg(kani_full)]
    #[kani::proof]
    #[kani::solver(cadical)]
    fn more_in_never_pays_less_and_splitting_never_pays_more() {
        assert_monotone_and_split(
            kani::any(),
            kani::any(),
            kani::any(),
            kani::any(),
            kani::any(),
        );
    }
}
