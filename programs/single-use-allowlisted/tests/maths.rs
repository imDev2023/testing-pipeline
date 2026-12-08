//! The pricing maths' properties, on at least 10,000 cases each (docs/spec/README.md, "Test
//! layers" 2): the market never pays out what it does not hold, and no round trip returns
//! more than went in. The property IDs are docs/security/single-use-amm/maths-properties.md's,
//! where Kani and Z3 prove each one too.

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

    /// S2: a higher fee never pays out more.
    #[test]
    fn a_higher_fee_never_pays_out_more(
        reserve_in in 1u64..,
        reserve_out in 1u64..,
        amount in any::<u64>(),
        fees in (0..=MAX_FEE, 0..=MAX_FEE),
    ) {
        let (cheap, dear) = (fees.0.min(fees.1), fees.0.max(fees.1));
        prop_assert!(
            out_given_in(reserve_in, reserve_out, amount, dear)
                <= out_given_in(reserve_in, reserve_out, amount, cheap)
        );
    }

    /// S3: two trades never pay out more than one of their sum, the first trade's whole input
    /// staying in the input reserve.
    #[test]
    fn splitting_a_trade_in_two_never_pays_out_more(
        reserve_in in 1u64..1 << 62,
        reserve_out in 1u64..,
        first in 0u64..1 << 62,
        second in 0u64..1 << 62,
        fee in 0..=MAX_FEE,
    ) {
        let one = out_given_in(reserve_in, reserve_out, first, fee);
        let two = out_given_in(reserve_in + first, reserve_out - one, second, fee);
        let single = out_given_in(reserve_in, reserve_out, first + second, fee);
        prop_assert!(one as u128 + two as u128 <= single as u128);
    }

}
