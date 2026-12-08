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
    let (price_money, price_tokens) = (market.params.price_money, market.params.price_tokens);
    let is_buy = market.is_buy(output);
    let amount_out = fixed_price_out(trade.amount, price_money, price_tokens, is_buy)
        .ok_or(StrategyError::InsufficientLiquidity)?;
    require!(
        amount_out <= reserve_out,
        StrategyError::InsufficientLiquidity
    );
    // @end
    // A trade that buys nothing would keep the trader's whole input.
    require!(amount_out > 0, StrategyError::ZeroOutput);
    // @only time-gated allowlisted
    let amount_in = trade.amount;
    // @end
    // @only fixed-price-sale
    // Only what the output costs at the sale price, rounding up; the swap refunds the rest, so
    // the sale keeps nothing of a trade beyond less than one unit of rounding.
    let amount_in = fixed_price_cost(amount_out, price_money, price_tokens, is_buy)
        .ok_or(StrategyError::Overflow)?;
    // @end
    Ok(QuoteResult {
        amount_in,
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
    // @only time-gated allowlisted
    use crate::config::MAX_FEE_BPS;
    // @end

    /// Bound of the bounded tier on reserves, amounts and prices.
    const SMALL: u64 = 1 << 3;

    fn below(bound: u64) -> u64 {
        kani::any_where(|&value| value < bound)
    }

    // @only time-gated allowlisted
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
    // @end

    // @only fixed-price-sale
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
            None => assert!(
                denominator == 0 || exact >= (u64::MAX as u128 + 1) * denominator as u128
            ),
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
    fn assert_charged_its_outputs_cost(amount: u64, price_money: u64, price_tokens: u64, is_buy: bool) {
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
    // @end
}
