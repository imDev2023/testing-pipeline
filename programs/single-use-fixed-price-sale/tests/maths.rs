//! The pricing maths' properties, on at least 10,000 cases each (docs/spec/README.md, "Test
//! layers" 2): the market never pays out what it does not hold, and no round trip returns
//! more than went in. The property IDs are docs/security/single-use-amm/maths-properties.md's,
//! where Kani and Z3 prove each one too.

use proptest::prelude::*;

use single_use_fixed_price_sale::pricing::{fixed_price_cost, fixed_price_out};

fn cases() -> ProptestConfig {
    ProptestConfig::with_cases(10_000)
}

proptest! {
    #![proptest_config(cases())]


    #[test]
    fn a_trade_is_charged_its_outputs_cost_and_never_more_than_its_amount(
        amount in any::<u64>(),
        price_money in 1u64..,
        price_tokens in 1u64..,
        is_buy in any::<bool>(),
    ) {
        let (numerator, denominator) = if is_buy { (price_tokens, price_money) } else { (price_money, price_tokens) };
        if let Some(out) = fixed_price_out(amount, price_money, price_tokens, is_buy) {
            let charged = fixed_price_cost(out, price_money, price_tokens, is_buy).unwrap();
            prop_assert!(charged <= amount);
            let worth = out as u128 * denominator as u128;
            prop_assert!(charged as u128 * numerator as u128 >= worth);
            prop_assert!(charged == 0 || (charged as u128 - 1) * (numerator as u128) < worth);
        }
    }

    #[test]
    fn a_buyer_selling_back_what_it_bought_loses_less_than_one_unit(
        amount in any::<u64>(),
        price_money in 1u64..,
        price_tokens in 1u64..,
    ) {
        if let Some(tokens) = fixed_price_out(amount, price_money, price_tokens, true) {
            let charged = fixed_price_cost(tokens, price_money, price_tokens, true).unwrap();
            let back = fixed_price_out(tokens, price_money, price_tokens, false).unwrap();
            prop_assert!(back <= charged && charged - back <= 1, "charged {charged}, back {back}");
        }
    }

    #[test]
    fn a_round_trip_at_the_sale_price_never_returns_more_than_went_in(
        amount in any::<u64>(),
        price_money in 1u64..,
        price_tokens in 1u64..,
    ) {
        if let Some(tokens) = fixed_price_out(amount, price_money, price_tokens, true) {
            let back = fixed_price_out(tokens, price_money, price_tokens, false).unwrap();
            prop_assert!(back <= amount);
        }
    }

    /// P2, the other way: selling at the sale price and buying all of it straight back.
    #[test]
    fn selling_and_buying_back_at_the_sale_price_never_returns_more_than_went_in(
        amount in any::<u64>(),
        price_money in 1u64..,
        price_tokens in 1u64..,
    ) {
        if let Some(money) = fixed_price_out(amount, price_money, price_tokens, false) {
            if let Some(back) = fixed_price_out(money, price_money, price_tokens, true) {
                prop_assert!(back <= amount);
            }
        }
    }

    /// P3 and P4: more in never pays out less, and two trades never pay out more than one of
    /// their sum.
    #[test]
    fn more_in_never_pays_less_and_splitting_never_pays_more(
        first in 0u64..1 << 63,
        second in 0u64..1 << 63,
        price_money in 1u64..,
        price_tokens in 1u64..,
        is_buy in any::<bool>(),
    ) {
        if let Some(single) = fixed_price_out(first + second, price_money, price_tokens, is_buy) {
            let one = fixed_price_out(first, price_money, price_tokens, is_buy).unwrap();
            let two = fixed_price_out(second, price_money, price_tokens, is_buy).unwrap();
            prop_assert!(one <= single);
            prop_assert!(one as u128 + two as u128 <= single as u128);
        }
    }

    #[test]
    fn the_sale_price_rounds_down(
        amount in any::<u64>(),
        price_money in 1u64..,
        price_tokens in 1u64..,
        is_buy in any::<bool>(),
    ) {
        let (numerator, denominator) = if is_buy {
            (price_tokens, price_money)
        } else {
            (price_money, price_tokens)
        };
        let exact = amount as u128 * numerator as u128;
        match fixed_price_out(amount, price_money, price_tokens, is_buy) {
            Some(out) => {
                prop_assert!(out as u128 * denominator as u128 <= exact);
                prop_assert!((out as u128 + 1) * denominator as u128 > exact);
            }
            None => prop_assert!(exact / denominator as u128 > u64::MAX as u128),
        }
    }
}
