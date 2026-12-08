//! The pricing maths' properties, on at least 10,000 cases each (docs/spec/README.md, "Test
//! layers" 2): the market never pays out what it does not hold, and no round trip returns
//! more than went in.

use proptest::prelude::*;

use single_use_fixed_price_sale::pricing::fixed_price_out;

fn cases() -> ProptestConfig {
    ProptestConfig::with_cases(10_000)
}

proptest! {
    #![proptest_config(cases())]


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
