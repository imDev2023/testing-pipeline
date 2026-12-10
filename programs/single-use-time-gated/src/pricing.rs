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
    let amount_in = trade.amount;
    Ok(QuoteResult {
        amount_in,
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
    use crate::config::MAX_FEE_BPS;

    /// Bound of the bounded tier on reserves, amounts and prices.
    const SMALL: u64 = 1 << 3;

    fn below(bound: u64) -> u64 {
        kani::any_where(|&value| value < bound)
    }

    fn any_fee() -> u16 {
        kani::any_where(|&bps| bps <= MAX_FEE_BPS)
    }

    /// N1: for any reserves, amount and fee up to 100%, the price is computed without
    /// panicking: no overflow, no division by zero, no shift out of range.
    #[kani::proof]
    #[kani::solver(cadical)]
    fn out_given_in_never_panics() {
        let fee: u16 = kani::any_where(|&bps| bps as u128 <= BPS);
        let _ = out_given_in(kani::any(), kani::any(), kani::any(), fee);
    }

    /// E1: the output is exactly `floor(r_out × in × (10,000 − fee) / (r_in × 10,000 +
    /// in × (10,000 − fee)))`, stated without division; and C1 for the same inputs.
    fn assert_out_is_the_floor(reserve_in: u64, reserve_out: u64, amount: u64, fee: u16) {
        let out = out_given_in(reserve_in, reserve_out, amount, fee) as u128;
        let in_after_fee = amount as u128 * (BPS - fee as u128);
        let denominator = reserve_in as u128 * BPS + in_after_fee;
        if denominator == 0 {
            assert!(out == 0);
            return;
        }
        let exact = reserve_out as u128 * in_after_fee;
        assert!(out * denominator <= exact);
        assert!(exact < (out + 1) * denominator);
        assert_never_empties(reserve_in, reserve_out, amount, fee);
    }

    #[kani::proof]
    #[kani::solver(cadical)]
    fn the_output_is_the_formulas_floor_bounded() {
        assert_out_is_the_floor(below(SMALL), below(SMALL), below(SMALL), any_fee());
    }

    /// C1: no trade can empty a side of a two-sided market, and nothing in pays out
    /// nothing.
    fn assert_never_empties(reserve_in: u64, reserve_out: u64, amount: u64, fee: u16) {
        let out = out_given_in(reserve_in, reserve_out, amount, fee);
        assert!(out <= reserve_out);
        if reserve_in > 0 && reserve_out > 0 {
            assert!(out < reserve_out);
        }
        if amount == 0 {
            assert!(out == 0);
        }
    }

    #[cfg(kani_full)]
    #[kani::proof]
    #[kani::solver(cadical)]
    fn a_trade_never_empties_the_market() {
        assert_never_empties(kani::any(), kani::any(), kani::any(), any_fee());
    }

    /// S1: a swap never lowers the product of the reserves: the input reserve grows by the
    /// whole input, the fee included, and the output reserve falls by the output. Within the
    /// bound the products fit in a u128.
    fn assert_k_never_falls(reserve_in: u64, reserve_out: u64, amount: u64, fee: u16) {
        let out = out_given_in(reserve_in, reserve_out, amount, fee);
        let before = reserve_in as u128 * reserve_out as u128;
        let after = (reserve_in as u128 + amount as u128) * (reserve_out - out) as u128;
        assert!(after >= before);
    }

    #[kani::proof]
    #[kani::solver(cadical)]
    fn a_swap_never_lowers_the_product_of_the_reserves_bounded() {
        assert_k_never_falls(below(SMALL), below(SMALL), below(SMALL), any_fee());
    }

    #[cfg(kani_full)]
    #[kani::proof]
    #[kani::solver(cadical)]
    fn a_swap_never_lowers_the_product_of_the_reserves() {
        // The products can pass 2^128, so they are compared through `mul_div`'s exact
        // 256-bit product: floor(r_out' × r_in' / r_in) >= r_out whenever r_in > 0.
        let (reserve_in, reserve_out, amount): (u64, u64, u64) = kani::any();
        let out = out_given_in(reserve_in, reserve_out, amount, any_fee());
        if reserve_in > 0 {
            let after_in = reserve_in as u128 + amount as u128;
            let after_out = (reserve_out - out) as u128;
            assert!(mul_div(after_out, after_in, reserve_in as u128) >= reserve_out as u128);
        }
    }

    /// S2: the output never falls as the input rises, and never rises as the fee rises.
    fn assert_output_is_monotone(reserves: (u64, u64), amounts: (u64, u64), fees: (u16, u16)) {
        let (reserve_in, reserve_out) = reserves;
        let (low, high) = (amounts.0.min(amounts.1), amounts.0.max(amounts.1));
        let (cheap, dear) = (fees.0.min(fees.1), fees.0.max(fees.1));
        assert!(
            out_given_in(reserve_in, reserve_out, low, cheap)
                <= out_given_in(reserve_in, reserve_out, high, cheap)
        );
        assert!(
            out_given_in(reserve_in, reserve_out, high, dear)
                <= out_given_in(reserve_in, reserve_out, high, cheap)
        );
    }

    #[kani::proof]
    #[kani::solver(cadical)]
    fn the_output_never_falls_as_the_input_rises_or_the_fee_falls_bounded() {
        assert_output_is_monotone(
            (below(SMALL), below(SMALL)),
            (below(SMALL), below(SMALL)),
            (any_fee(), any_fee()),
        );
    }

    #[cfg(kani_full)]
    #[kani::proof]
    #[kani::solver(cadical)]
    fn the_output_never_falls_as_the_input_rises_or_the_fee_falls() {
        assert_output_is_monotone(kani::any(), kani::any(), (any_fee(), any_fee()));
    }

    /// S3: two trades in the same direction never pay out more than one of their sum, with
    /// the first trade's whole input, fee included, kept in the input reserve.
    fn assert_split_never_pays_more(
        reserve_in: u64,
        reserve_out: u64,
        first: u64,
        second: u64,
        fee: u16,
    ) {
        let (Some(whole), Some(later_in)) =
            (first.checked_add(second), reserve_in.checked_add(first))
        else {
            return;
        };
        let one = out_given_in(reserve_in, reserve_out, first, fee);
        let two = out_given_in(later_in, reserve_out - one, second, fee);
        let single = out_given_in(reserve_in, reserve_out, whole, fee);
        assert!(one as u128 + two as u128 <= single as u128);
    }

    #[kani::proof]
    #[kani::solver(cadical)]
    fn splitting_a_trade_in_two_never_pays_out_more_bounded() {
        assert_split_never_pays_more(
            below(SMALL),
            below(SMALL),
            below(SMALL),
            below(SMALL),
            any_fee(),
        );
    }

    #[cfg(kani_full)]
    #[kani::proof]
    #[kani::solver(cadical)]
    fn splitting_a_trade_in_two_never_pays_out_more() {
        assert_split_never_pays_more(
            kani::any(),
            kani::any(),
            kani::any(),
            kani::any(),
            any_fee(),
        );
    }

    /// S4: trading `amount` for the other side and all of it straight back never returns
    /// more than `amount`.
    fn assert_round_trip_never_gains(reserve_in: u64, reserve_out: u64, amount: u64, fee: u16) {
        let Some(later_in) = reserve_in.checked_add(amount) else {
            return;
        };
        let out = out_given_in(reserve_in, reserve_out, amount, fee);
        let back = out_given_in(reserve_out - out, later_in, out, fee);
        assert!(back <= amount);
    }

    #[kani::proof]
    #[kani::solver(cadical)]
    fn buying_and_selling_straight_back_never_returns_more_bounded() {
        assert_round_trip_never_gains(below(SMALL), below(SMALL), below(SMALL), any_fee());
    }

    #[cfg(kani_full)]
    #[kani::proof]
    #[kani::solver(cadical)]
    fn buying_and_selling_straight_back_never_returns_more() {
        assert_round_trip_never_gains(kani::any(), kani::any(), kani::any(), any_fee());
    }
}
