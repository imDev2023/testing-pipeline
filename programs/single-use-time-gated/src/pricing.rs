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

const BPS: u128 = 10_000;

/// Prices `trade` against `market`. Used by both `pipeline_quote` and `pipeline_swap`.
pub fn quote(market: &Market, trade: &TradeRequest) -> Result<QuoteResult> {
    require!(
        trade.mode == TradeMode::ExactIn,
        StrategyError::ExactOutNotSupported
    );
    let (input, output) = Market::sides(trade)?;
    let reserve_out = market.reserves[output];
    let reserve_in = market.reserves[input];
    // A one-sided market has no meaningful price: either side could be drained.
    require!(
        reserve_in > 0 && reserve_out > 0,
        StrategyError::InsufficientLiquidity
    );
    let amount_out = out_given_in(reserve_in, reserve_out, trade.amount, market.params.fee_bps);
    // A trade that buys nothing would keep the trader's whole input.
    require!(amount_out > 0, StrategyError::ZeroOutput);
    Ok(QuoteResult {
        amount_in: trade.amount,
        amount_out,
    })
}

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

#[cfg(test)]
mod tests {
    use super::*;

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
}
