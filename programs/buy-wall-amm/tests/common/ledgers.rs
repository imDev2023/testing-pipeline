//! The buy wall AMM's ledger invariants (docs/spec/pool4-for-solana.md, "Ledgers"), judged
//! from a market state before and after a step, its vaults' balances and the swaps the step
//! made, each returning what broke rather than panicking, so two fuzzers share them: the buy
//! wall AMM's own (`tests/fuzz.rs`, which asserts each) and the containment hook's on buy
//! wall home markets (`containment-hook/tests/buy_wall_support/fuzz.rs`, which names each as
//! one of its invariants).
//!
//! What only a fuzzer that tracks the payouts it sent can judge (the burn, the rewards and the
//! tips measured outside the program, the recipients, a placed wall's floor, the dust
//! `place_wall` retired, the rewardable units settled) stays with that fuzzer.
//!
//! It depends on the program's crate alone, so either test binary mounts it by path:
//! `#[path = ".../buy-wall-amm/tests/common/ledgers.rs"] mod ledgers;`.

#![allow(dead_code)]

use buy_wall_amm::config::{DECAY_CREDIT_WINDOW, MIN_LIQUIDITY, REF_STEP_BPS};
use buy_wall_amm::params::BPS;
use buy_wall_amm::state::{MarketState, STATUS_CREATED, STATUS_OPEN};

/// How far a counter or ledger that may only grow grew in a step, or what broke when it fell,
/// so a faulty step is reported as the invariant it breaks rather than as an overflow.
fn grew(name: &str, after: u128, before: u128) -> Result<u128, String> {
    after
        .checked_sub(before)
        .ok_or_else(|| format!("{name} fell from {before} to {after}"))
}

/// What a successful swap did, from the trader's side, and the price the pricing function
/// gave it on the market as it was before it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Trade {
    pub buy: bool,
    pub amount_in: u64,
    pub amount_out: u64,
    pub fee: u64,
    pub sqrt_price: u128,
}

macro_rules! ensure {
    ($condition:expr, $($message:tt)+) => {
        if !$condition {
            return Err(format!($($message)+));
        }
    };
}

/// What the curve holds at its price, `floor(L × Q / s)`, with the program's own function.
pub fn held(state: &MarketState) -> u128 {
    buy_wall_amm::cap::held(state.liquidity(), state.sqrt_price())
        .expect("a seeded market's price is above 0")
}

/// The token ledgers: the pool, the retired tokens and the rewards owed.
pub fn token_ledgers(state: &MarketState) -> u128 {
    state.pool_tokens() as u128 + state.retired_tokens() as u128 + state.rewards_owed() as u128
}

/// The SOL ledgers: the pool, the idle SOL and the three fee ledgers.
pub fn sol_ledgers(state: &MarketState) -> u128 {
    state.pool_sol() as u128
        + state.idle_sol() as u128
        + state.fees_recipient() as u128
        + state.fees_designer() as u128
        + state.fees_suite() as u128
}

/// Each vault holds at least the sum of its ledgers.
pub fn vaults_hold_their_ledgers(
    state: &MarketState,
    token_vault: u128,
    sol_vault: u128,
) -> Result<(), String> {
    ensure!(
        token_vault >= token_ledgers(state),
        "token vault below its ledgers: {token_vault} < {}",
        token_ledgers(state)
    );
    ensure!(
        sol_vault >= sol_ledgers(state),
        "SOL vault below its ledgers: {sol_vault} < {}",
        sol_ledgers(state)
    );
    Ok(())
}

/// INV-FB-15: no lifetime total ever falls.
pub fn lifetime_totals_never_fall(last: &MarketState, state: &MarketState) -> Result<(), String> {
    let totals = [
        (
            "tokens_trimmed",
            last.tokens_trimmed(),
            state.tokens_trimmed(),
        ),
        ("sol_trimmed", last.sol_trimmed(), state.sol_trimmed()),
        (
            "wall_tokens_bought",
            last.wall_tokens_bought(),
            state.wall_tokens_bought(),
        ),
        ("tokens_burned", last.tokens_burned(), state.tokens_burned()),
        ("rewards_paid", last.rewards_paid(), state.rewards_paid()),
        ("tips_paid", last.tips_paid(), state.tips_paid()),
        (
            "fees_collected",
            last.fees_collected(),
            state.fees_collected(),
        ),
        (
            "volume[0]",
            last.volume(0).unwrap(),
            state.volume(0).unwrap(),
        ),
        (
            "volume[1]",
            last.volume(1).unwrap(),
            state.volume(1).unwrap(),
        ),
        (
            "swap_count",
            last.swap_count() as u128,
            state.swap_count() as u128,
        ),
    ];
    for (name, before, after) in totals {
        ensure!(
            after >= before,
            "the lifetime total {name} fell from {before} to {after}"
        );
    }
    Ok(())
}

/// A market's creation parameters never change.
pub fn parameters_never_change(last: &MarketState, state: &MarketState) -> Result<(), String> {
    let of = |s: &MarketState| {
        (
            s.fee_bps(),
            s.wall_split_bps(),
            s.reward_share_bps(),
            s.cap_floor_bps(),
            s.cap_decay_bps(),
        )
    };
    ensure!(
        of(state) == of(last),
        "the parameters changed from {:?} to {:?}",
        of(last),
        of(state)
    );
    ensure!(state.seeder == last.seeder, "the seeder changed");
    // What creation fixes beside the parameters: the version, who holds the vaults and the
    // bumps that sign for them (#410), the mints and the vaults.
    let fixed = |s: &MarketState| {
        (
            s.layout_version,
            s.vaults_held_by_state,
            s.state_bump,
            s.authority_bump,
            s.token_mint,
            s.wsol_mint,
            s.token_vault,
            s.sol_vault,
        )
    };
    ensure!(
        fixed(state) == fixed(last),
        "what creation fixed changed from {:?} to {:?}",
        fixed(last),
        fixed(state)
    );
    Ok(())
}

/// A step that made no swap: no instruction but `pipeline_swap` moves the price, the
/// counters, the cap or the curve's liquidity (the seed sets them once); the only value that
/// leaves the ledgers is a tip out of the SOL vault, a burn or rewards paid out of the token
/// vault, and `swept` lamports of fees; of the guard only `place_wall` (`placed`) moves
/// anything, and then only the floor and its clock, and the low since the last placement,
/// which it resets to the price (`POOL4-50`).
pub fn outside_a_swap(
    last: &MarketState,
    state: &MarketState,
    swept: u128,
    placed: bool,
) -> Result<(), String> {
    if last.status == STATUS_OPEN {
        let burned = grew("tokens_burned", state.tokens_burned(), last.tokens_burned())?;
        let rewards_paid = grew("rewards_paid", state.rewards_paid(), last.rewards_paid())?;
        let tips = grew("tips_paid", state.tips_paid(), last.tips_paid())?;
        ensure!(
            state.sqrt_price() == last.sqrt_price(),
            "the price moved outside a swap"
        );
        ensure!(
            state.liquidity() == last.liquidity(),
            "the curve's liquidity moved outside a swap"
        );
        ensure!(state.cap() == last.cap(), "the cap moved outside a swap");
        ensure!(
            state.decay_credit() == last.decay_credit(),
            "the decay credit moved outside a swap"
        );
        // Only a swap moves the cap's unmatched fall, and outside a swap the rewardable part
        // only empties, in a `settle`.
        ensure!(
            state.cap_fall_unmatched() == last.cap_fall_unmatched(),
            "the cap's unmatched fall moved outside a swap"
        );
        ensure!(
            state.retired_rewardable() == last.retired_rewardable()
                || (state.retired_rewardable() == 0 && burned > 0),
            "the rewardable part moved outside a swap other than by a settle"
        );
        let token_before = last.pool_tokens() as u128 + last.retired_tokens() as u128;
        ensure!(
            (
                token_ledgers(state) + burned + rewards_paid,
                sol_ledgers(state) + tips + swept
            ) == (
                token_before + last.rewards_owed() as u128,
                sol_ledgers(last)
            ),
            "the ledgers moved by other than a tip, a burn, rewards paid and fees swept"
        );
        if placed {
            ensure!(
                state.guard()
                    == buy_wall_amm::guard::Guard {
                        floor: state.floor(),
                        floor_time: state.floor_time(),
                        low_since_placement: state.sqrt_price(),
                        ..last.guard()
                    },
                "place_wall moved the guard beyond its floor and low"
            );
        } else {
            ensure!(
                state.guard() == last.guard(),
                "the guard moved outside a swap and a place_wall"
            );
        }
        ensure!(
            (state.tokens_trimmed(), state.sol_trimmed())
                == (last.tokens_trimmed(), last.sol_trimmed()),
            "a trim was counted outside a swap"
        );
    }
    ensure!(
        state.counters() == last.counters(),
        "the counters moved outside a swap"
    );
    Ok(())
}

/// A step that made `trades` (at least one), all in the clock's `slot`: a swap pays nothing
/// out; a trim's totals count exactly what it moved; each trade's fee is the spec's and
/// `fees_collected` adds them all; the counters grow by exactly the trades; a trim never moves
/// the price from where the last swap's pricing put it; the trades' flows move the ledgers;
/// the reference and the floor move only at a slot's first update, and then only so far.
pub fn a_swap(
    last: &MarketState,
    state: &MarketState,
    trades: &[Trade],
    swept: u128,
    placed: bool,
    slot: u64,
) -> Result<(), String> {
    let Some(final_trade) = trades.last() else {
        return Err("no trade to judge".into());
    };
    let burned = grew("tokens_burned", state.tokens_burned(), last.tokens_burned())?;
    let rewards_paid = grew("rewards_paid", state.rewards_paid(), last.rewards_paid())?;
    let tips = grew("tips_paid", state.tips_paid(), last.tips_paid())?;
    // A swap pays nothing out.
    ensure!(
        (burned, rewards_paid, swept) == (0, 0, 0),
        "a swap paid out: {burned} burned, {rewards_paid} rewards, {swept} fees"
    );
    ensure!(
        state.rewards_owed() == last.rewards_owed(),
        "a swap moved the rewards owed"
    );
    // The fuzzers check between a `place_wall` and a swap, so a trim is measured on its own.
    ensure!(!placed, "a place_wall checked with a swap");
    // INV-FB-15: a trim's totals count exactly what it moved, the tokens into
    // `retired_tokens` and the SOL into `idle_sol`, where the fee's wall share also goes, the
    // rest of the fee going to the fee ledgers.
    let fees: u128 = trades.iter().map(|t| t.fee as u128).sum();
    let idle_and_fees = |s: &MarketState| {
        s.idle_sol() as u128
            + s.fees_recipient() as u128
            + s.fees_designer() as u128
            + s.fees_suite() as u128
    };
    ensure!(
        grew(
            "tokens_trimmed",
            state.tokens_trimmed(),
            last.tokens_trimmed()
        )? == grew(
            "retired_tokens",
            state.retired_tokens() as u128,
            last.retired_tokens() as u128
        )?,
        "tokens_trimmed grew by other than the tokens a trim retired"
    );
    ensure!(
        grew("sol_trimmed", state.sol_trimmed(), last.sol_trimmed())? + fees
            == grew(
                "the idle SOL and fee ledgers",
                idle_and_fees(state),
                idle_and_fees(last)
            )?,
        "sol_trimmed grew by other than the SOL a trim idled"
    );
    let (mut tokens_in, mut sol_in) = (0i128, 0i128);
    let (mut volume_in, mut volume_out) = ([0u128; 2], [0u128; 2]);
    for trade in trades {
        let (input, output) = if trade.buy { (1, 0) } else { (0, 1) };
        volume_in[input] += trade.amount_in as u128;
        volume_out[output] += trade.amount_out as u128;
        if trade.buy {
            tokens_in -= trade.amount_out as i128;
            sol_in += trade.amount_in as i128;
        } else {
            tokens_in += trade.amount_in as i128;
            sol_in -= trade.amount_out as i128;
        }
    }
    // Each trade's fee is the spec's, charged on its SOL side and rounded up, and the counter
    // adds them all.
    let fee_bps = state.fee_bps() as u128;
    for trade in trades {
        let charged_on = if trade.buy {
            trade.amount_in as u128
        } else {
            trade.amount_out as u128 + trade.fee as u128
        };
        ensure!(
            trade.fee as u128 == (charged_on * fee_bps).div_ceil(10_000),
            "a trade's fee of {} is not the spec's on {charged_on} at {fee_bps} bps",
            trade.fee
        );
    }
    let fee = grew(
        "fees_collected",
        state.fees_collected(),
        last.fees_collected(),
    )?;
    ensure!(
        fee == fees,
        "fees_collected grew by {fee}, the trades' fees are {fees}"
    );
    ensure!(
        state.swap_count() == last.swap_count() + trades.len() as u64,
        "swap_count grew by other than the trades"
    );
    for mint in 0..2 {
        ensure!(
            grew(
                "a volume",
                state.volume(mint).unwrap(),
                last.volume(mint).unwrap()
            )? == volume_in[mint] + volume_out[mint],
            "volume[{mint}] grew by other than the trades"
        );
    }
    if let [trade] = trades {
        if trade.buy {
            ensure!(
                state.sqrt_price() > last.sqrt_price(),
                "a buy did not raise the price"
            );
        } else {
            ensure!(
                state.sqrt_price() < last.sqrt_price(),
                "a sell did not lower the price"
            );
        }
    }
    // A trim never moves the price: it is exactly where the last swap's pricing put it.
    ensure!(
        state.sqrt_price() == final_trade.sqrt_price,
        "the price {} is not where the last swap's pricing put it, {}",
        state.sqrt_price(),
        final_trade.sqrt_price
    );
    ensure!(
        state.last_close() == state.sqrt_price(),
        "the last close is not the price"
    );
    // The lowest close since the last placement (`POOL4-50`): the step's swaps lower it to
    // their lowest close and never raise it, in any slot (a 0, a market written before the
    // field, never stays).
    let lowest = trades.iter().map(|t| t.sqrt_price).min().unwrap();
    let expected_low = if last.low_since_placement() == 0 {
        lowest
    } else {
        last.low_since_placement().min(lowest)
    };
    ensure!(
        state.low_since_placement() == expected_low,
        "low_since_placement is {}, not {expected_low}",
        state.low_since_placement()
    );
    // The trades' token flow moves the pool and retired ledgers together, and their SOL flow
    // the SOL ledgers (the fee stays in the vault): a trim only moves value from the pool to
    // the retired tokens and idle SOL.
    let token_before = last.pool_tokens() as u128 + last.retired_tokens() as u128;
    ensure!(
        (state.pool_tokens() as u128 + state.retired_tokens() as u128) as i128
            - token_before as i128
            == tokens_in,
        "the token ledgers moved by other than the trades' token flow"
    );
    ensure!(
        sol_ledgers(state) as i128 + tips as i128 - sol_ledgers(last) as i128 == sol_in,
        "the SOL ledgers moved by other than the trades' SOL flow"
    );
    ensure!(
        state.liquidity() <= last.liquidity(),
        "a swap raised the curve's liquidity"
    );
    // The reference: every trade of a step lands in the step's one slot, so in the slot it
    // was last updated in it never moves; in a later slot the first trade moves it toward the
    // last close, by at most `REF_STEP_BPS / 2` of itself, and the rest of the slot's trades
    // never. The floor likewise (`POOL4-50`): in the slot last updated in it never moves; in
    // a later slot the first trade brings it up to date, never above the price that slot
    // opened at, the last close before the step.
    let (reference, before) = (state.reference(), last.reference());
    if slot <= last.last_slot() {
        ensure!(
            (state.floor(), state.floor_time()) == (last.floor(), last.floor_time()),
            "the floor moved on a trade in its own slot"
        );
        ensure!(
            (reference, state.ref_time(), state.last_slot())
                == (before, last.ref_time(), last.last_slot()),
            "the reference moved on a trade in its own slot"
        );
    } else {
        ensure!(
            state.floor() <= last.last_close(),
            "the floor is above the price its slot opened at"
        );
        let close = last.last_close();
        ensure!(
            reference >= before.min(close) && reference <= before.max(close),
            "the reference moved away from the last close"
        );
        ensure!(
            reference.abs_diff(before) * 2 * BPS as u128 <= before * REF_STEP_BPS as u128,
            "the reference moved by more than its step"
        );
        ensure!(
            state.last_slot() == slot,
            "the market's last slot is not the clock's"
        );
    }
    Ok(())
}

/// What a market state must hold at any moment, given the state it was in before the step:
/// a market waiting for its seed holds nothing; an open one's pool ledgers cover what the
/// curve and the wall could pay out, its floor is never above the reference, its cap never
/// rises and never falls below the cap floor, its curve holds no more than the cap but where
/// `MIN_LIQUIDITY` stopped a trim, its decay credit never exceeds a day's allowance, the
/// rewardable part is a part of the retired tokens, at most a day's allowance of the cap's
/// fall waits unmatched, and its liquidity is never below `MIN_LIQUIDITY`; and the reserve
/// stays zeroed.
pub fn the_market_state_is_sound(last: &MarketState, state: &MarketState) -> Result<(), String> {
    match state.status {
        STATUS_CREATED => {
            ensure!(
                state.sqrt_price() == 0,
                "a market waiting for its seed has a price"
            );
            ensure!(
                (token_ledgers(state), sol_ledgers(state)) == (0, 0),
                "a market waiting for its seed holds ledgers"
            );
            ensure!(
                (state.cap_fall_unmatched(), state.retired_rewardable()) == (0, 0),
                "a market waiting for its seed has a cap fall"
            );
        }
        STATUS_OPEN => {
            let (s, l) = (state.sqrt_price(), state.liquidity());
            // The pool ledgers cover what the curve and the wall could ever pay out, compared
            // exactly, an overflow counting as not covered.
            ensure!(
                buy_wall_amm::wall::covers(
                    l,
                    s,
                    state.wall(),
                    state.pool_tokens(),
                    state.pool_sol()
                ),
                "the pool ledgers do not cover the curve and the wall"
            );
            // The wall's floor is never above the reference (SOS finding H091; it may be above
            // the price, which a sell lowers at once and the floor only at the next slot's
            // first update).
            ensure!(
                state.floor() <= state.reference(),
                "the floor is above the reference"
            );
            // The cap never rises and never falls below the floor.
            if last.status == STATUS_OPEN {
                ensure!(
                    state.cap() <= last.cap(),
                    "the cap rose from {} to {}",
                    last.cap(),
                    state.cap()
                );
            }
            ensure!(
                state.cap() >= state.cap_floor() && state.cap_floor() >= 1,
                "the cap {} is below its floor {}",
                state.cap(),
                state.cap_floor()
            );
            ensure!(
                state.cap_floor() <= state.seeded_tokens(),
                "the cap floor is above the seeded tokens"
            );
            // The curve holds no more than the cap, except where MIN_LIQUIDITY stopped a trim.
            ensure!(
                held(state) <= state.cap() as u128 || l == MIN_LIQUIDITY,
                "the curve holds {} over a cap of {} at liquidity {l}",
                held(state),
                state.cap()
            );
            // The decay credit never exceeds one day's allowance.
            ensure!(
                state.decay_credit()
                    <= state.cap_decay_per_day() as u128 * DECAY_CREDIT_WINDOW as u128,
                "the decay credit exceeds a day's allowance"
            );
            // POOL4-49: the rewardable part is a part of the retired tokens; at most one day's
            // allowance of the cap's fall waits unmatched (R2-01).
            ensure!(
                state.retired_rewardable() <= state.retired_tokens(),
                "more is rewardable than is retired"
            );
            ensure!(
                state.cap_fall_unmatched() <= state.cap_decay_per_day(),
                "more than one day's allowance of the cap's fall waits unmatched"
            );
            ensure!(
                l >= MIN_LIQUIDITY,
                "the curve's liquidity {l} is below MIN_LIQUIDITY"
            );
        }
        other => return Err(format!("status {other}")),
    }
    ensure!(
        state.reserve.iter().all(|&b| b == 0),
        "the reserve is not zeroed"
    );
    Ok(())
}
