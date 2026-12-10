//! Book of Knowledge properties of the price of washing a buy wall home market to its unlock
//! goal (#374, BH-12, BH-13 and BH-14 of the maths pass), on the buy wall AMM's own pricing
//! and fee split and Pipeline's own fee function, never a copy of them, as `tests/bok_wash.rs`
//! checks a tax AMM home market (EC-1, EC-2):
//!
//! - BH-13: a buy of `x` lamports then a sell of everything it bought, through the router,
//!   leaves the trader at least the fees both legs booked plus Pipeline's two fees poorer, so
//!   a party with no share of the fees pays at least the whole unlock goal plus Pipeline's
//!   fees to reach it, before rounding (the closed form gives exactly that; R2-06 of #374's
//!   round 2);
//! - BH-12: that cost is HOOK-61's closed form for the fees booked, `F × rate` with
//!   `rate = ((1 + f) - (1 - f)(1 - r)^2) / (r(2 - r))`, to within 2 lamports below (the
//!   model's measured bound) and, above, a few lamports plus a few units of the trip's
//!   rounding granularity: the lamports one unit of square-root price moves on the liquidity
//!   traded and the price of one token unit at the trip's top, each 1 lamport rounded up on
//!   an ordinary market;
//! - BH-14: the fee recipient, which gets the recipient's part of both fees back by
//!   `sweep_fees`, gains under 6 lamports of split rounding a round trip over `0.8(1 - w)` of
//!   the fees (BH-11, under 3 a swap), so it pays at least the closed form less its part,
//!   less that rounding and 2 lamports, hence less 8 lamports at most; and it never profits,
//!   paying at least Pipeline's fees and the parts of the fees it never gets back.
//!
//! Pipeline's fee side, as the router's `execute_swap` takes it on a buy wall market, whose
//! fee mint is wrapped SOL: on a buy, 25 bps of what was sent, on top; on a sell, 25 bps of
//! what arrived, out of it (`fees::pipeline_fee`, `settlement::settle_fee_on_output`). The
//! market's fee is in SOL on both legs, off the buy's input and out of the sell's output
//! (`buy_wall_amm::pricing`). The exact integer model with the same rules is
//! `bok374_bounds.py` (B1, B2, B3), kept with the pass's working files, not committed.

use buy_wall_amm::books::FeeSplit;
use buy_wall_amm::config::{
    DESIGNER_SHARE_BPS, MAX_FEE_BPS, MAX_SQRT_PRICE, MIN_FEE_BPS, MIN_LIQUIDITY, MIN_SQRT_PRICE,
    SUITE_SHARE_BPS,
};
use buy_wall_amm::math::U256;
use buy_wall_amm::opening::open;
use buy_wall_amm::pricing::{buy, sell, Curve};
use buy_wall_amm::wall::Wall;
use pipeline_strategy_interface::fees::pipeline_fee;
use pipeline_strategy_interface::PIPELINE_FEE_BPS;
use proptest::prelude::*;
use proptest::test_runner::{Config, TestRunner};
use std::sync::atomic::{AtomicU32, Ordering};

const CASES: u32 = 10_000;
/// Round trips must price both legs to say anything: four times the cases, and each test
/// fails unless at least `CASES` of them did.
const PAIRED_CASES: u32 = 4 * CASES;
const BPS: i128 = 10_000;

fn run_paired<S: Strategy>(strategy: S, property: impl Fn(S::Value) -> Result<bool, TestCaseError>)
where
    S::Value: std::fmt::Debug,
{
    let exercised = AtomicU32::new(0);
    TestRunner::new(Config::with_cases(PAIRED_CASES))
        .run(&strategy, |value| {
            if property(value)? {
                exercised.fetch_add(1, Ordering::Relaxed);
            }
            Ok(())
        })
        .unwrap();
    let exercised = exercised.into_inner();
    assert!(
        exercised >= CASES,
        "only {exercised} of {PAIRED_CASES} cases priced both legs"
    );
}

#[derive(Clone, Copy, Debug)]
struct Trip {
    curve: Curve,
    wall: Wall,
    fee_bps: u16,
    wall_split_bps: u16,
    /// The lamports sent to the market on the buy.
    amount: u64,
}

/// What one round trip did, in lamports.
#[derive(Debug)]
struct RoundTrip {
    /// What left the trader's wrapped SOL: the amount sent and Pipeline's fee on top.
    spent: u128,
    /// What came back: the sell's output less Pipeline's fee out of it.
    kept: u128,
    /// The market's fee booked on each leg, what `fees_collected` grows by.
    fees: [u64; 2],
    /// Pipeline's fees on both legs.
    pipeline_fees: u128,
    /// The recipient's part of both legs' fees, as the split books it to `fees_recipient`.
    recipient: u128,
    /// The trip's rounding granularity: the lamports one unit of square-root price moves on
    /// the liquidity traded, rounded up, plus the price of one token unit at the trip's top
    /// price, rounded up; each is 1 on a market with less than 2^64 of liquidity, curve and
    /// wall, and a token unit worth at most a lamport.
    granularity: u128,
}

impl RoundTrip {
    fn cost(&self) -> u128 {
        self.spent - self.kept
    }

    fn fees(&self) -> u128 {
        self.fees[0] as u128 + self.fees[1] as u128
    }
}

/// A market a seed of `x` token units and `y` lamports opens, or a curve anywhere trading
/// can take one: any price within the bounds, any liquidity from `MIN_LIQUIDITY` to what two
/// u64 ledgers can back (`L <= sqrt(x × y) < 2^64`).
fn curve() -> impl Strategy<Value = Curve> {
    let side = || {
        prop_oneof![
            1_000_000u64..1_000_000_000,
            1_000_000_000u64..1_000_000_000_000_000,
            1_000_000_000_000_000u64..1 << 62,
        ]
    };
    let opened = (side(), side(), 10u16..=10_000).prop_filter_map(
        "a seed the market opens",
        |(x, y, cap_floor_bps)| {
            let opened = open(x, y, cap_floor_bps, 2_000).ok()?;
            Some(Curve {
                sqrt_price: opened.sqrt_price,
                liquidity: opened.liquidity,
            })
        },
    );
    let anywhere = (
        MIN_SQRT_PRICE..=MAX_SQRT_PRICE,
        prop_oneof![
            MIN_LIQUIDITY..MIN_LIQUIDITY * 1_000,
            MIN_LIQUIDITY..1u128 << 40,
            MIN_LIQUIDITY..1u128 << 64,
        ],
    )
        .prop_map(|(sqrt_price, liquidity)| Curve {
            sqrt_price,
            liquidity,
        });
    prop_oneof![opened, anywhere]
}

/// No wall, or a wall of up to twice the curve's liquidity, or as deep as `place_wall`
/// places from a u64 of idle SOL (`W = floor(idle × Q / top)`), with its top from half to
/// twice the price, so the trip starts inside the wall or above it.
fn wall(curve: Curve) -> impl Strategy<Value = Wall> {
    let top = (500u128..=2_000).prop_map(move |permille| {
        (curve.sqrt_price / 1_000 * permille).clamp(MIN_SQRT_PRICE, MAX_SQRT_PRICE)
    });
    prop_oneof![
        Just(Wall::NONE),
        (top.clone(), 1u128..=2_000).prop_map(move |(top, permille)| Wall {
            liquidity: (curve.liquidity / 1_000 * permille).max(1),
            top,
        }),
        (top, 1u64..=u64::MAX).prop_map(|(top, idle)| Wall {
            liquidity: (((idle as u128) << 64) / top).max(1),
            top,
        }),
    ]
}

fn trip() -> impl Strategy<Value = Trip> {
    curve()
        .prop_flat_map(|curve| {
            // The lamports the curve holds at its price, for sizes relative to the pool.
            let pool_sol = U256::mul(curve.liquidity, curve.sqrt_price)
                .and_then(U256::checked_shr64)
                .unwrap_or(u128::MAX)
                .min(u64::MAX as u128) as u64;
            let relative = (1u64..=2_000_000).prop_map(move |millionths| {
                (pool_sol as u128 * millionths as u128 / 1_000_000).clamp(1, u64::MAX as u128)
                    as u64
            });
            let amount = prop_oneof![
                1u64..1_000,
                1_000u64..1_000_000,
                1_000_000u64..1_000_000_000_000,
                relative,
                1u64..=u64::MAX >> 2,
            ];
            let fee_bps = prop_oneof![
                Just(MIN_FEE_BPS),
                Just(MAX_FEE_BPS),
                MIN_FEE_BPS..=MAX_FEE_BPS
            ];
            let wall_split_bps = prop_oneof![Just(0u16), Just(10_000u16), 0u16..=10_000];
            (Just(curve), wall(curve), fee_bps, wall_split_bps, amount)
        })
        .prop_map(|(curve, wall, fee_bps, wall_split_bps, amount)| Trip {
            curve,
            wall,
            fee_bps,
            wall_split_bps,
            amount,
        })
}

/// A buy sending `trip.amount` lamports, then a sell of everything it bought, on the curve
/// the buy left and the same wall, or `None` if either leg is refused.
fn round_trip(trip: &Trip) -> Option<RoundTrip> {
    let bought = buy(trip.curve, trip.wall, trip.amount, trip.fee_bps).ok()?;
    let after = Curve {
        sqrt_price: bought.sqrt_price,
        ..trip.curve
    };
    let sold = sell(after, trip.wall, bought.amount_out, trip.fee_bps).ok()?;
    let buy_fee = pipeline_fee(trip.amount) as u128;
    let sell_fee = pipeline_fee(sold.amount_out) as u128;
    let recipient = [bought.fee, sold.fee]
        .into_iter()
        .map(|fee| {
            FeeSplit::of(fee, trip.wall_split_bps)
                .expect("a split of at most 10,000 bps")
                .recipient as u128
        })
        .sum();
    // ceil((L + W) / Q) and ceil(s^2 / Q^2), the second as two ceilings of halves.
    let traded = (trip.curve.liquidity + trip.wall.liquidity).div_ceil(1 << 64);
    let unit_price = U256::square(bought.sqrt_price)
        .checked_ceil_shr64()?
        .div_ceil(1 << 64);
    Some(RoundTrip {
        spent: trip.amount as u128 + buy_fee,
        kept: sold.amount_out as u128 - sell_fee,
        fees: [bought.fee, sold.fee],
        pipeline_fees: buy_fee + sell_fee,
        recipient,
        granularity: traded + unit_price,
    })
}

/// HOOK-61's cost per lamport of fees booked for a trader with no share of them, exactly:
/// `((1 + f) - (1 - f)(1 - r)^2) / (r(2 - r))` as `(numerator, denominator)`, with `r` the
/// market's fee and `f` Pipeline's, both over 10,000 basis points.
fn outsider_rate(fee_bps: u16) -> (i128, i128) {
    let (r, f) = (fee_bps as i128, PIPELINE_FEE_BPS as i128);
    (
        (BPS + f) * BPS * BPS - (BPS - f) * (BPS - r) * (BPS - r),
        BPS * r * (2 * BPS - r),
    )
}

/// The fee recipient's: the outsider's less its part of the fees, `0.8(1 - w)`, exactly,
/// with the denominator `BPS²r(2 - r)`. Also returns that part as `(numerator, BPS²)`.
fn recipient_rate(fee_bps: u16, wall_split_bps: u16) -> ((i128, i128), i128) {
    let (n, d) = outsider_rate(fee_bps);
    let market_part = BPS - DESIGNER_SHARE_BPS as i128 - SUITE_SHARE_BPS as i128;
    let part = market_part * (BPS - wall_split_bps as i128);
    ((n * BPS - part * (d / BPS), d * BPS), part)
}

/// BH-13: an outsider's loss on a round trip is at least the fees it booked and Pipeline's
/// two fees, on any pool, liquidity, wall, fee and size: washing to the unlock goal costs it
/// at least the goal plus Pipeline's fees, before rounding.
#[test]
fn bh_13_an_outsider_never_books_fees_for_less_than_they_cost() {
    run_paired(trip(), |trip| {
        let Some(rt) = round_trip(&trip) else {
            return Ok(false);
        };
        prop_assert!(rt.spent >= rt.kept, "a round trip profited: {:?}", rt);
        prop_assert!(
            rt.cost() >= rt.fees() + rt.pipeline_fees,
            "lost {} for {} of fees and {} of Pipeline's: {:?} {:?}",
            rt.cost(),
            rt.fees(),
            rt.pipeline_fees,
            trip,
            rt
        );
        Ok(true)
    });
}

/// The rounding a round trip may leave above the closed form: Pipeline's two fees round up
/// (2 lamports), and the curve rounds down on each of at most four steps, each by under a
/// lamport, a unit of square-root price and a token unit (`granularity`); each lamport of
/// curve rounding moves the cost less the closed form by under `1 + r × rate`, below 2.
fn above_the_closed_form(rt: &RoundTrip) -> i128 {
    2 + 2 * 4 * (1 + rt.granularity as i128)
}

/// BH-12: an outsider's round trip costs HOOK-61's closed form for the fees it booked, to
/// within 2 lamports below and the trip's rounding above, in exact rationals.
#[test]
fn bh_12_a_round_trip_costs_the_closed_form_to_within_its_rounding() {
    let fine = AtomicU32::new(0);
    run_paired(trip(), |trip| {
        let Some(rt) = round_trip(&trip) else {
            return Ok(false);
        };
        let (n, d) = outsider_rate(trip.fee_bps);
        // (cost - rate × fees) × d, exactly.
        let deviation = rt.cost() as i128 * d - n * rt.fees() as i128;
        prop_assert!(
            deviation >= -2 * d,
            "{} lamports below the closed form: {:?} {:?}",
            deviation as f64 / d as f64,
            trip,
            rt
        );
        prop_assert!(
            deviation <= above_the_closed_form(&rt) * d,
            "{} lamports above the closed form: {:?} {:?}",
            deviation as f64 / d as f64,
            trip,
            rt
        );
        if rt.granularity == 2 {
            fine.fetch_add(1, Ordering::Relaxed);
        }
        Ok(true)
    });
    // A good share of the cases are ordinary markets, liquidity below 2^64 and a token unit
    // worth at most a lamport, where the trip's rounding is a few lamports in all.
    assert!(fine.into_inner() >= CASES / 4);
}

/// BH-14: the fee recipient, which sweeps its part of both legs' fees back, pays at least
/// the closed form less its part, less the split rounding it gained and 2 lamports, and the
/// split rounding is under 3 lamports a swap; so it pays at least the closed form less 8
/// lamports, and at least Pipeline's fees and the parts it never gets back.
#[test]
fn bh_14_the_fee_recipient_pays_at_least_its_closed_form() {
    run_paired(trip(), |trip| {
        let Some(rt) = round_trip(&trip) else {
            return Ok(false);
        };
        let ((n, d), part) = recipient_rate(trip.fee_bps, trip.wall_split_bps);
        let fees = rt.fees() as i128;
        prop_assert!(
            rt.cost() >= rt.recipient,
            "the fee recipient profited: {:?}",
            rt
        );
        let net = (rt.cost() - rt.recipient) as i128;
        // Gained, over BPS²: the recipient's part as booked less `part / BPS²` of the fees.
        let gained = rt.recipient as i128 * BPS * BPS - part * fees;
        prop_assert!(
            (0..6 * BPS * BPS).contains(&gained),
            "split gained {}",
            gained
        );
        // (net - rate × fees) × d >= -(gained + 2) × d, with d a multiple of BPS².
        let deviation = net * d - n * fees;
        prop_assert!(
            deviation >= -(gained * (d / (BPS * BPS)) + 2 * d),
            "{} lamports below the recipient's closed form, split gained {}: {:?} {:?}",
            deviation as f64 / d as f64,
            gained as f64 / (BPS * BPS) as f64,
            trip,
            rt
        );
        prop_assert!(deviation >= -8 * d);
        // What it never gets back: Pipeline's fees, the designer, suite and wall parts.
        prop_assert!(net as u128 >= rt.pipeline_fees + rt.fees() - rt.recipient);
        Ok(true)
    });
}
