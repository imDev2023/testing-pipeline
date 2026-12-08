//! The pricing maths' properties, on at least 10,000 cases each (docs/spec/README.md, "Test
//! layers" 2): the market never pays out what it does not hold, and no round trip returns
//! more than went in.

use proptest::prelude::*;

use single_use_allowlisted::pricing::out_given_in;

const MAX_FEE: u16 = single_use_allowlisted::config::MAX_FEE_BPS;

fn cases() -> ProptestConfig {
    ProptestConfig::with_cases(10_000)
}

proptest! {
    #![proptest_config(cases())]

    #[test]
    fn a_trade_never_pays_out_the_whole_side(
        reserve_in in 1u64..,
        reserve_out in 1u64..,
        amount in any::<u64>(),
        fee in 0..=MAX_FEE,
    ) {
        prop_assert!(out_given_in(reserve_in, reserve_out, amount, fee) < reserve_out);
    }

    #[test]
    fn more_in_never_pays_out_less(
        reserve_in in 1u64..,
        reserve_out in 1u64..,
        amount in 0u64..u64::MAX,
        fee in 0..=MAX_FEE,
    ) {
        let less = out_given_in(reserve_in, reserve_out, amount, fee);
        let more = out_given_in(reserve_in, reserve_out, amount + 1, fee);
        prop_assert!(more >= less);
    }

    #[test]
    fn the_product_of_the_reserves_never_falls(
        reserve_in in 1u64..1 << 62,
        reserve_out in 1u64..1 << 62,
        amount in 0u64..1 << 62,
        fee in 0..=MAX_FEE,
    ) {
        let out = out_given_in(reserve_in, reserve_out, amount, fee);
        let before = reserve_in as u128 * reserve_out as u128;
        let after = (reserve_in + amount) as u128 * (reserve_out - out) as u128;
        prop_assert!(after >= before);
    }

    #[test]
    fn a_round_trip_never_returns_more_than_went_in(
        reserve_in in 1u64..1 << 62,
        reserve_out in 1u64..1 << 62,
        amount in 0u64..1 << 62,
        fee in 0..=MAX_FEE,
    ) {
        let out = out_given_in(reserve_in, reserve_out, amount, fee);
        let back = out_given_in(reserve_out - out, reserve_in + amount, out, fee);
        prop_assert!(back <= amount);
    }

}
