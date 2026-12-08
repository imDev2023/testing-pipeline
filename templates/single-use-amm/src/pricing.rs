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

// @only time-gated allowlisted
const BPS: u128 = 10_000;
// @end

/// Prices `trade` against `market`. Used by both `pipeline_quote` and `pipeline_swap`.
pub fn quote(market: &Market, trade: &TradeRequest) -> Result<QuoteResult> {
    require!(
        trade.mode == TradeMode::ExactIn,
        StrategyError::ExactOutNotSupported
    );
    let (input, output) = Market::sides(trade)?;
    let reserve_out = market.reserves[output];
    // @only time-gated allowlisted
    let reserve_in = market.reserves[input];
    // A one-sided market has no meaningful price: either side could be drained.
    require!(
        reserve_in > 0 && reserve_out > 0,
        StrategyError::InsufficientLiquidity
    );
    let amount_out = out_given_in(reserve_in, reserve_out, trade.amount, market.params.fee_bps);
    // @end
    // @only fixed-price-sale
    let _ = input;
    let amount_out = fixed_price_out(
        trade.amount,
        market.params.price_money,
        market.params.price_tokens,
        market.is_buy(output),
    )
    .ok_or(StrategyError::InsufficientLiquidity)?;
    require!(
        amount_out <= reserve_out,
        StrategyError::InsufficientLiquidity
    );
    // @end
    // A trade that buys nothing would keep the trader's whole input.
    require!(amount_out > 0, StrategyError::ZeroOutput);
    Ok(QuoteResult {
        amount_in: trade.amount,
        amount_out,
    })
}

// @only time-gated allowlisted
/// `floor(r_out × in × (1 − fee) / (r_in + in × (1 − fee)))`, Pipeline's template's
/// constant-product price with the fee kept in the market. It is always below `reserve_out`
/// when `reserve_in` is above 0.
pub fn out_given_in(reserve_in: u64, reserve_out: u64, amount_in: u64, fee_bps: u16) -> u64 {
    let in_after_fee = amount_in as u128 * (BPS - fee_bps as u128);
    let denominator = reserve_in as u128 * BPS + in_after_fee;
    if denominator == 0 {
        return 0;
    }
    // At most `reserve_out`, so it fits in a u64.
    mul_div(reserve_out as u128, in_after_fee, denominator) as u64
}

/// `floor(a × b / d)` with a 256-bit product, so large markets and trades can't overflow.
/// The quotient saturates at `u128::MAX`; `d` must not be 0. From Pipeline's template.
fn mul_div(a: u128, b: u128, d: u128) -> u128 {
    let mask = u64::MAX as u128;
    let (a1, a0) = (a >> 64, a & mask);
    let (b1, b0) = (b >> 64, b & mask);
    let (mid, mid_carry) = (a1 * b0).overflowing_add(a0 * b1);
    let (lo, lo_carry) = (a0 * b0).overflowing_add(mid << 64);
    let hi = a1 * b1 + (mid >> 64) + ((mid_carry as u128) << 64) + lo_carry as u128;
    if hi == 0 {
        return lo / d;
    }
    if hi >= d {
        return u128::MAX;
    }
    // Long division of (hi, lo) by d. The running remainder stays below 2d, so a carry bit
    // plus a wrapping subtraction keeps it exact.
    let mut remainder = hi;
    let mut quotient = 0u128;
    for bit in (0..128).rev() {
        let carry = remainder >> 127;
        remainder = (remainder << 1) | ((lo >> bit) & 1);
        if carry == 1 || remainder >= d {
            remainder = remainder.wrapping_sub(d);
            quotient |= 1 << bit;
        }
    }
    quotient
}
// @end

// @only fixed-price-sale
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
// @end

#[cfg(test)]
mod tests {
    use super::*;

    // @only time-gated allowlisted
    #[test]
    fn exact_in_matches_the_formula_and_rounds_down() {
        // 1,000 in at 0.3% against 1,000,000 : 2,000,000.
        // 2,000,000 × 997 / (1,000,000 + 997) = 1992.01..., rounded down.
        assert_eq!(out_given_in(1_000_000, 2_000_000, 1_000, 30), 1_992);
        assert_eq!(out_given_in(1_000_000, 2_000_000, 0, 30), 0);
    }

    #[test]
    fn the_market_cannot_be_emptied() {
        assert!(out_given_in(1, 2_000_000, u64::MAX, 30) < 2_000_000);
        assert!(out_given_in(1, u64::MAX, u64::MAX, 0) < u64::MAX);
    }
    // @end

    // @only fixed-price-sale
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
    // @end
}
