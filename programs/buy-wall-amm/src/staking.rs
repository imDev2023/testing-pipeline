//! Staking's reward accounting, in pure functions that take no accounts
//! (docs/spec/pool4-for-solana.md, "Staking"), so the proofs, the property tests and the
//! instructions all run the same code.
//!
//! A stake pool streams what arrives linearly over `STREAM_SECONDS` from each arrival
//! (`POOL4-63`), pausing while nothing is staked, and shares what it releases among stakers
//! through a reward-per-token accumulator in Q64.64 that wraps at 2^128 (`POOL4-65`). Every
//! rounding favours the pool, and
//! `streamed_in = unreleased + released_unsettled + owed_total + claimed` always holds.

/// The accumulator's scale, 2^64.
const SHIFT: u32 = 64;

/// A stake pool's accounting, as the stake pool account stores it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Stream {
    /// The tokens staked in all positions.
    pub staked: u64,
    /// Rewards that have arrived and not been released yet.
    pub unreleased: u64,
    /// When the stream will have released all of `unreleased`, at the current rate.
    pub end: i64,
    /// When the stream was last brought up to date.
    pub time: i64,
    /// Released rewards per staked token unit, Q64.64, wrapping at 2^128.
    pub reward_per_token: u128,
    /// Released rewards not yet settled into any position.
    pub released_unsettled: u64,
    /// Rewards settled into positions and not yet claimed.
    pub owed_total: u64,
    /// Lifetime total of rewards that have arrived.
    pub streamed_in: u128,
    /// Lifetime total of rewards paid to stakers.
    pub claimed: u128,
}

/// One staker's position, as the stake position account stores it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Stake {
    pub staked: u64,
    /// The pool's `reward_per_token` when this position was last settled.
    pub reward_per_token_paid: u128,
    /// Rewards settled into this position and not yet claimed.
    pub owed: u64,
    /// What this position has claimed while open.
    pub claimed: u128,
}

/// Why a staking step is refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    /// A stake, unstake or arrival of 0.
    ZeroAmount,
    /// An unstake of more than the position holds.
    MoreThanStaked,
    /// A claim with nothing owed.
    NothingToClaim,
    /// An overflow, which the bound on every reward ever streamed rules out.
    Overflow,
}

impl From<Refusal> for crate::errors::StrategyError {
    fn from(refusal: Refusal) -> Self {
        use crate::errors::StrategyError;
        match refusal {
            Refusal::ZeroAmount => StrategyError::ZeroAmount,
            Refusal::MoreThanStaked => StrategyError::MoreThanStaked,
            Refusal::NothingToClaim => StrategyError::NothingToClaim,
            Refusal::Overflow => StrategyError::Overflow,
        }
    }
}

/// What one claim or unstake pays the staker, and the accounts after.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Payout {
    pub stream: Stream,
    pub stake: Stake,
    /// The rewards paid.
    pub rewards: u64,
    /// The stake paid back (0 for a claim).
    pub principal: u64,
}

/// `floor(staked × difference / 2^64)`, the difference a full 128 bits, computed in two
/// 128-bit halves: `staked × hi + floor(staked × lo / 2^64)` is exact, since `staked × hi ×
/// 2^64` is a multiple of 2^64. `None` when the result does not fit in 64 bits.
pub fn share_of(staked: u64, difference: u128) -> Option<u64> {
    let hi = difference >> SHIFT;
    let lo = difference & u128::from(u64::MAX);
    let high_part = u128::from(staked).checked_mul(hi)?;
    let low_part = (u128::from(staked) * lo) >> SHIFT;
    u64::try_from(high_part.checked_add(low_part)?).ok()
}

/// `floor(unreleased × (min(now, end) - time) / (end - time))`, the part of the stream
/// released between `time` and `now`; all of it once `now` reaches `end`. Requires
/// `time < end` and `time < now`.
pub fn released(unreleased: u64, time: i64, end: i64, now: i64) -> Option<u64> {
    let until = now.min(end);
    let elapsed = u128::try_from(until.checked_sub(time)?).ok()?;
    let window = u128::try_from(end.checked_sub(time)?).ok()?;
    if window == 0 {
        return None;
    }
    // `elapsed <= window < 2^64`, so the product fits.
    u64::try_from(u128::from(unreleased).checked_mul(elapsed)? / window).ok()
}

impl Stream {
    /// Brings the stream up to date at `now` (the spec's three steps); a `now` no later than
    /// `time` changes nothing, so a clock that goes back never releases anything twice.
    pub fn accrue(self, now: i64) -> Option<Stream> {
        if now <= self.time {
            return Some(self);
        }
        let mut next = self;
        if self.time < self.end {
            if self.staked == 0 {
                // Paused: the end moves later by the time that passes.
                next.end = self.end.checked_add(now.checked_sub(self.time)?)?;
            } else {
                let released = released(self.unreleased, self.time, self.end, now)?;
                next.unreleased = self.unreleased.checked_sub(released)?;
                next.released_unsettled = self.released_unsettled.checked_add(released)?;
                // `released < 2^64`, so `released × 2^64` fits in 128 bits.
                let step = (u128::from(released) << SHIFT) / u128::from(self.staked);
                next.reward_per_token = self.reward_per_token.wrapping_add(step);
            }
        }
        next.time = now;
        Some(next)
    }

    /// Settles `stake` against the accumulator: its pending rewards move from
    /// `released_unsettled` into its `owed` and `owed_total`.
    pub fn settle(self, stake: Stake) -> Option<(Stream, Stake)> {
        let difference = self
            .reward_per_token
            .wrapping_sub(stake.reward_per_token_paid);
        let pending = share_of(stake.staked, difference)?;
        let stream = Stream {
            released_unsettled: self.released_unsettled.checked_sub(pending)?,
            owed_total: self.owed_total.checked_add(pending)?,
            ..self
        };
        let stake = Stake {
            reward_per_token_paid: self.reward_per_token,
            owed: stake.owed.checked_add(pending)?,
            ..stake
        };
        Some((stream, stake))
    }

    /// `stake { amount }` at `now`: up to date, settled, then `amount` added to the position
    /// and to `staked`. A new position is `Stake::default()`.
    pub fn stake(self, stake: Stake, amount: u64, now: i64) -> Result<(Stream, Stake), Refusal> {
        if amount == 0 {
            return Err(Refusal::ZeroAmount);
        }
        let (stream, stake) = self.up_to_date(stake, now)?;
        let stream = Stream {
            staked: stream.staked.checked_add(amount).ok_or(Refusal::Overflow)?,
            ..stream
        };
        let stake = Stake {
            staked: stake.staked.checked_add(amount).ok_or(Refusal::Overflow)?,
            ..stake
        };
        Ok((stream, stake))
    }

    /// `claim` at `now`: up to date, settled, and all of the position's `owed` paid.
    pub fn claim(self, stake: Stake, now: i64) -> Result<Payout, Refusal> {
        let (stream, stake) = self.up_to_date(stake, now)?;
        if stake.owed == 0 {
            return Err(Refusal::NothingToClaim);
        }
        stream.pay(stake, 0)
    }

    /// `unstake { amount }` at `now`: up to date, settled, and `amount` of the stake paid back
    /// with all of the position's `owed`. When the last stake leaves, the settlement dust in
    /// `released_unsettled`, which belongs to nobody, returns to the stream; if the stream
    /// has ended by then, what it holds streams again over `seconds` from now, so the next
    /// stakers earn it (review finding S004). The new end only ever saturates, so it can
    /// never refuse an exit.
    pub fn unstake(
        self,
        stake: Stake,
        amount: u64,
        now: i64,
        seconds: i64,
    ) -> Result<Payout, Refusal> {
        if amount == 0 {
            return Err(Refusal::ZeroAmount);
        }
        if amount > stake.staked {
            return Err(Refusal::MoreThanStaked);
        }
        let (stream, stake) = self.up_to_date(stake, now)?;
        let mut payout = stream.pay(stake, amount)?;
        if payout.stream.staked == 0 {
            let dust = payout.stream.released_unsettled;
            payout.stream.unreleased = payout
                .stream
                .unreleased
                .checked_add(dust)
                .ok_or(Refusal::Overflow)?;
            payout.stream.released_unsettled = 0;
            if payout.stream.unreleased > 0 && payout.stream.end <= payout.stream.time {
                payout.stream.end = payout.stream.time.saturating_add(seconds);
            }
        }
        Ok(payout)
    }

    /// `stream_rewards` at `now`: up to date, then `amount` joins what has not been released
    /// and the whole streams over the window `floor((unreleased × left + amount × seconds) /
    /// (unreleased + amount))`, at least 1 second, where `left` is what remained of the
    /// stream's window: each part keeps its own share of the window, so an arrival of a few
    /// units barely moves the end and nobody can stretch the stream with dust (review
    /// finding S005, `POOL4-63`). The window never shortens, since `left <= seconds`, and
    /// never runs past `seconds` from now.
    pub fn add(self, amount: u64, now: i64, seconds: i64) -> Result<Stream, Refusal> {
        if amount == 0 {
            return Err(Refusal::ZeroAmount);
        }
        let stream = self.accrue(now).ok_or(Refusal::Overflow)?;
        let unreleased = stream
            .unreleased
            .checked_add(amount)
            .ok_or(Refusal::Overflow)?;
        let seconds = u128::try_from(seconds).map_err(|_| Refusal::Overflow)?;
        let left = u128::try_from(stream.end.saturating_sub(stream.time).max(0))
            .map_err(|_| Refusal::Overflow)?
            .min(seconds);
        // Each product is below 2^64 × 2^63, and the sum below 2^128.
        let window = (u128::from(stream.unreleased) * left + u128::from(amount) * seconds)
            / u128::from(unreleased);
        let window = i64::try_from(window.max(1)).map_err(|_| Refusal::Overflow)?;
        Ok(Stream {
            unreleased,
            end: stream.time.checked_add(window).ok_or(Refusal::Overflow)?,
            streamed_in: stream
                .streamed_in
                .checked_add(u128::from(amount))
                .ok_or(Refusal::Overflow)?,
            ..stream
        })
    }

    fn up_to_date(self, stake: Stake, now: i64) -> Result<(Stream, Stake), Refusal> {
        self.accrue(now)
            .and_then(|stream| stream.settle(stake))
            .ok_or(Refusal::Overflow)
    }

    /// Pays a settled position all its `owed` and `principal` of its stake.
    fn pay(self, stake: Stake, principal: u64) -> Result<Payout, Refusal> {
        let rewards = stake.owed;
        let overflow = Refusal::Overflow;
        Ok(Payout {
            stream: Stream {
                staked: self.staked.checked_sub(principal).ok_or(overflow)?,
                owed_total: self.owed_total.checked_sub(rewards).ok_or(overflow)?,
                claimed: self
                    .claimed
                    .checked_add(u128::from(rewards))
                    .ok_or(overflow)?,
                ..self
            },
            stake: Stake {
                staked: stake.staked.checked_sub(principal).ok_or(overflow)?,
                owed: 0,
                claimed: stake
                    .claimed
                    .checked_add(u128::from(rewards))
                    .ok_or(overflow)?,
                ..stake
            },
            rewards,
            principal,
        })
    }

    /// `streamed_in` less everything it is made of: 0 for every pool.
    pub fn unaccounted(&self) -> Option<i128> {
        let parts = u128::from(self.unreleased)
            + u128::from(self.released_unsettled)
            + u128::from(self.owed_total)
            + self.claimed;
        i128::try_from(self.streamed_in)
            .ok()?
            .checked_sub(i128::try_from(parts).ok()?)
    }
}

// Kani proofs of the reward accounting (`POOL4-65`, docs/spec/pool4-for-solana.md,
// "Rounding and conservation"): no reward is created or lost across `stake`, `claim`,
// `unstake` and an arrival, and the pool always covers what stakers are owed. The steps that
// only move value between ledgers are proved for every u64 value; the steps with a division
// (bringing the stream up to date) and a 128-bit product (a settlement) are proved on bounded
// values, as CBMC relates a wide division's output to its inputs slowly
// (docs/toolchain.md, Kani), and `proofs/staking_z3.py` proves their rounding for every input.
#[cfg(kani)]
mod proofs {
    use super::*;

    /// A stream whose parts add up to `streamed_in`, every ledger any u64.
    fn conserved_stream() -> Stream {
        let stream = Stream {
            staked: kani::any(),
            unreleased: kani::any(),
            end: kani::any(),
            time: kani::any(),
            reward_per_token: kani::any(),
            released_unsettled: kani::any(),
            owed_total: kani::any(),
            streamed_in: 0,
            claimed: u128::from(kani::any::<u64>()),
        };
        Stream {
            streamed_in: u128::from(stream.unreleased)
                + u128::from(stream.released_unsettled)
                + u128::from(stream.owed_total)
                + stream.claimed,
            ..stream
        }
    }

    /// A claim or unstake at the stream's own time of a settled position (so no time passes
    /// and nothing is pending) moves exactly its `owed` from `owed_total` to `claimed` and
    /// exactly `amount` out of `staked`, for every value: nothing is created or lost, and the
    /// staker is paid exactly what it held.
    #[kani::proof]
    fn paying_a_settled_position_conserves_rewards() {
        let stream = conserved_stream();
        let stake = Stake {
            staked: kani::any(),
            reward_per_token_paid: stream.reward_per_token,
            owed: kani::any(),
            claimed: u128::from(kani::any::<u64>()),
        };
        kani::assume(stake.staked <= stream.staked && stake.owed <= stream.owed_total);
        let amount: u64 = kani::any();
        let unstake: bool = kani::any();
        let result = if unstake {
            stream.unstake(stake, amount, stream.time, kani::any())
        } else {
            stream.claim(stake, stream.time)
        };
        if let Ok(payout) = result {
            assert!(payout.stream.unaccounted() == Some(0));
            assert!(payout.rewards == stake.owed);
            assert!(payout.stake.owed == 0);
            assert!(payout.stream.claimed == stream.claimed + u128::from(stake.owed));
            if unstake {
                assert!(payout.principal == amount && amount <= stake.staked);
                assert!(payout.stream.staked == stream.staked - amount);
                assert!(payout.stake.staked == stake.staked - amount);
                if payout.stream.staked == 0 {
                    // The last staker out returns the dust to the stream.
                    assert!(payout.stream.released_unsettled == 0);
                }
            } else {
                assert!(payout.principal == 0 && payout.stake.staked == stake.staked);
            }
        }
    }

    /// An arrival at the stream's own time adds exactly its amount to `unreleased` and
    /// `streamed_in` and leaves the clock where it was, for every value. (Its window, a
    /// 128-bit division, is proved on bounded values below and for every input by
    /// `proofs/staking_z3.py`; nothing here reads it, so CBMC slices the division away.)
    #[kani::proof]
    fn an_arrival_conserves_rewards() {
        let stream = conserved_stream();
        let amount: u64 = kani::any();
        let seconds: i64 = kani::any();
        if let Ok(after) = stream.add(amount, stream.time, seconds) {
            assert!(after.unaccounted() == Some(0));
            assert!(after.unreleased == stream.unreleased + amount);
            assert!(after.time == stream.time);
        }
    }

    /// An arrival's window (review finding S005) ends after the arrival, never more than
    /// `seconds` after it, and never before the old end where that was within `seconds`, so
    /// no arrival shortens a stream or runs it past `seconds`; on bounded values.
    #[kani::proof]
    fn an_arrivals_window_never_shortens_or_overruns() {
        let (unreleased, amount): (u64, u64) = (kani::any(), kani::any());
        let (time, end, seconds): (i64, i64, i64) = (kani::any(), kani::any(), kani::any());
        kani::assume(unreleased < SMALL && amount < SMALL);
        kani::assume((0..1 << 6).contains(&time) && (0..1 << 7).contains(&end));
        kani::assume((1..1 << 6).contains(&seconds));
        let stream = Stream {
            unreleased,
            end,
            time,
            streamed_in: u128::from(unreleased),
            ..Stream::default()
        };
        if let Ok(after) = stream.add(amount, time, seconds) {
            assert!(after.end > time && after.end <= time + seconds);
            assert!(after.end >= end.min(time + seconds));
        }
    }

    /// A stake at the stream's own time of a settled position adds exactly its amount to the
    /// position and the pool and moves no reward, for every value.
    #[kani::proof]
    fn staking_moves_no_reward() {
        let stream = conserved_stream();
        let stake = Stake {
            staked: kani::any(),
            reward_per_token_paid: stream.reward_per_token,
            owed: kani::any(),
            claimed: u128::from(kani::any::<u64>()),
        };
        let amount: u64 = kani::any();
        if let Ok((after, position)) = stream.stake(stake, amount, stream.time) {
            assert!(after.unaccounted() == Some(0));
            assert!(after.staked == stream.staked + amount);
            assert!(position.staked == stake.staked + amount);
            assert!(position.owed == stake.owed);
            assert!(after.released_unsettled == stream.released_unsettled);
        }
    }

    /// Bounds of the bounded harnesses: CBMC proves a 128-bit division and product on
    /// operands this small in seconds.
    const SMALL: u64 = 1 << 6;

    /// Bringing the stream up to date releases at most what is unreleased, all of it once
    /// the stream ends, moves exactly what it releases into `released_unsettled` and the
    /// accumulator by at most its share per staked unit, and conserves every reward.
    #[kani::proof]
    fn bringing_the_stream_up_to_date_conserves_rewards() {
        let (staked, unreleased): (u64, u64) = (kani::any(), kani::any());
        let (time, end, now): (i64, i64, i64) = (kani::any(), kani::any(), kani::any());
        kani::assume(staked < SMALL && unreleased < SMALL);
        kani::assume(
            0 <= time && time < 1 << 4 && 0 <= end && end < 1 << 4 && 0 <= now && now < 1 << 4,
        );
        let stream = Stream {
            staked,
            unreleased,
            end,
            time,
            streamed_in: u128::from(unreleased),
            ..Stream::default()
        };
        let after = stream.accrue(now).unwrap();
        assert!(after.unaccounted() == Some(0));
        let released = after.released_unsettled;
        assert!(released <= unreleased);
        if staked > 0 && now >= end && time < end && time < now {
            assert!(released == unreleased);
        }
        if staked == 0 {
            assert!(released == 0 && after.unreleased == unreleased);
        }
        // The accumulator's step never shares more than was released.
        assert!(share_of(staked, after.reward_per_token).unwrap() <= released);
        assert!(after.time == now.max(time));
    }

    /// Two stakers sharing one release: their pending rewards together never exceed what was
    /// released, settling either moves exactly its pending reward, and the release less both
    /// shares is the dust left behind, at most one unit for each (2 of 3 released to stakes
    /// of 3 and 6 leaves 2: the accumulator's floor puts each share just below a whole unit).
    #[kani::proof]
    fn two_stakers_are_never_owed_more_than_was_released() {
        let (a, b, released): (u64, u64, u64) = (kani::any(), kani::any(), kani::any());
        kani::assume(a < SMALL && b < SMALL && a + b > 0 && released < SMALL);
        let staked = a + b;
        let step = (u128::from(released) << 64) / u128::from(staked);
        let stream = Stream {
            staked,
            reward_per_token: step,
            released_unsettled: released,
            streamed_in: u128::from(released),
            ..Stream::default()
        };
        let position = |staked| Stake {
            staked,
            ..Stake::default()
        };
        let (stream, settled_a) = stream.settle(position(a)).unwrap();
        let (stream, settled_b) = stream.settle(position(b)).unwrap();
        assert!(stream.unaccounted() == Some(0));
        assert!(settled_a.owed + settled_b.owed <= released);
        assert!(released - (settled_a.owed + settled_b.owed) <= 2);
        assert!(stream.owed_total == settled_a.owed + settled_b.owed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    const WEEK: i64 = 604_800;

    #[test]
    fn one_staker_earns_the_whole_stream_by_its_end() {
        let (stream, stake) = Stream::default()
            .stake(Stake::default(), 100, 1_000)
            .unwrap();
        let stream = stream.add(700, 1_000, WEEK).unwrap();
        let payout = stream.claim(stake, 1_000 + WEEK).unwrap();
        assert_eq!(payout.rewards, 700);
        assert_eq!(payout.stream.unaccounted(), Some(0));
    }

    #[test]
    fn half_way_through_the_stream_half_is_released() {
        let (stream, stake) = Stream::default().stake(Stake::default(), 3, 0).unwrap();
        let stream = stream.add(1_000, 0, WEEK).unwrap();
        // 500 released over 3 staked units: the accumulator floors 500 / 3 and the share
        // floors again, so the pool keeps the last unit, in `released_unsettled`.
        let payout = stream.claim(stake, WEEK / 2).unwrap();
        assert_eq!(payout.rewards, 499);
        assert_eq!(payout.stream.released_unsettled, 1);
        assert_eq!(payout.stream.unreleased, 500);
    }

    #[test]
    fn a_new_arrival_streams_with_what_is_left_over_a_window_weighted_by_their_amounts() {
        let (stream, stake) = Stream::default().stake(Stake::default(), 1, 0).unwrap();
        let stream = stream.add(1_000, 0, WEEK).unwrap();
        // Half released, then 500 more arrive: the 500 left had half a week to go and the
        // new 500 a whole week, so the 1,000 stream over three quarters of a week.
        let stream = stream.add(500, WEEK / 2, WEEK).unwrap();
        assert_eq!(stream.unreleased, 1_000);
        assert_eq!(stream.end, WEEK / 2 + WEEK * 3 / 4);
        let payout = stream.claim(stake, WEEK).unwrap();
        // Two thirds of the 1,000 in the half week since.
        assert_eq!(payout.rewards, 500 + 666);
    }

    /// Review finding S005 (#326): an arrival used to restart the whole window, so anyone
    /// could stretch a stream with arrivals of one unit and nothing ever finished within
    /// `STREAM_SECONDS`; a dust arrival now barely moves the end.
    #[test]
    fn sos_s005_a_dust_arrival_does_not_stretch_the_stream() {
        let (stream, stake) = Stream::default().stake(Stake::default(), 1, 0).unwrap();
        let mut stream = stream.add(1_000_000, 0, WEEK).unwrap();
        // Before the fix each hourly unit pushed the end a week past itself; now each unit
        // keeps its own week, mixed in by weight, and the end moves 405 seconds in all.
        for hour in 1..WEEK / 3_600 {
            stream = stream.add(1, hour * 3_600, WEEK).unwrap();
            assert!(stream.end <= WEEK + 600, "hour {hour}: end {}", stream.end);
        }
        let payout = stream.claim(stake, WEEK + 600).unwrap();
        assert!(payout.rewards >= 1_000_000, "paid {}", payout.rewards);
    }

    /// The window never shortens and never runs past `seconds` from the arrival.
    #[test]
    fn an_arrival_never_shortens_the_window_or_runs_past_its_seconds() {
        let (stream, _) = Stream::default().stake(Stake::default(), 7, 0).unwrap();
        let stream = stream.add(10, 0, 100).unwrap();
        for (amount, at) in [(1, 10), (1_000, 50), (3, 99), (5, 100), (9, 400)] {
            let after = stream.add(amount, at, 100).unwrap();
            assert!(after.end >= stream.end.max(at + 1), "{amount} at {at}");
            assert!(after.end <= at + 100, "{amount} at {at}");
        }
    }

    #[test]
    fn the_stream_pauses_while_nothing_is_staked() {
        let stream = Stream::default().add(1_000, 0, WEEK).unwrap();
        // Nobody stakes for three days; the stream's end moves three days later.
        let (stream, stake) = stream.stake(Stake::default(), 10, 3 * 86_400).unwrap();
        assert_eq!(stream.end, WEEK + 3 * 86_400);
        assert_eq!(stream.unreleased, 1_000);
        let payout = stream.claim(stake, WEEK + 3 * 86_400).unwrap();
        assert_eq!(payout.rewards, 1_000);
    }

    #[test]
    fn a_stake_made_after_an_arrival_shares_only_what_is_released_after_it() {
        let (stream, a) = Stream::default().stake(Stake::default(), 100, 0).unwrap();
        let stream = stream.add(1_000, 0, 1_000).unwrap();
        // B joins half way: A had 500 alone, then the two share the other 500.
        let (stream, b) = stream.stake(Stake::default(), 100, 500).unwrap();
        let paid_a = stream.claim(a, 1_000).unwrap();
        let paid_b = paid_a.stream.claim(b, 1_000).unwrap();
        assert_eq!((paid_a.rewards, paid_b.rewards), (750, 250));
    }

    #[test]
    fn a_clock_that_goes_back_releases_nothing() {
        let (stream, _) = Stream::default().stake(Stake::default(), 1, 100).unwrap();
        let stream = stream.add(1_000, 100, WEEK).unwrap().accrue(5_000).unwrap();
        assert_eq!(stream.accrue(4_000).unwrap(), stream);
    }

    #[test]
    fn unstaking_pays_the_stake_with_the_rewards_and_the_last_leaver_returns_the_dust() {
        let (stream, a) = Stream::default().stake(Stake::default(), 3, 0).unwrap();
        let (stream, b) = stream.stake(Stake::default(), 3, 0).unwrap();
        let (stream, c) = stream.stake(Stake::default(), 3, 0).unwrap();
        // 10 over 9 staked units: each staker's share is floored to 3, 1 unit of dust.
        let stream = stream.add(10, 0, 100).unwrap();
        let mut stream = stream;
        for stake in [a, b, c] {
            let payout = stream.unstake(stake, 3, 100, 100).unwrap();
            assert_eq!((payout.principal, payout.rewards), (3, 3));
            assert_eq!(payout.stake.staked, 0);
            stream = payout.stream;
        }
        assert_eq!((stream.staked, stream.released_unsettled), (0, 0));
        assert_eq!((stream.unreleased, stream.claimed), (1, 9));
        assert_eq!(stream.unaccounted(), Some(0));
    }

    /// Review finding S004 (#326): dust returned when the last staker leaves after the
    /// stream's end stayed unreleased until the next arrival, and for good once the market's
    /// reward budget was spent; it now streams to the next stakers over `seconds`.
    #[test]
    fn sos_s004_dust_returned_after_the_stream_ends_streams_to_the_next_staker() {
        let (stream, a) = Stream::default().stake(Stake::default(), 3, 0).unwrap();
        let stream = stream.add(10, 0, 100).unwrap();
        let payout = stream.unstake(a, 3, 150, 100).unwrap();
        assert_eq!((payout.rewards, payout.stream.unreleased), (9, 1));
        assert_eq!(payout.stream.end, 250);
        let (stream, b) = payout.stream.stake(Stake::default(), 4, 400).unwrap();
        let payout = stream.claim(b, 400 + 100).unwrap();
        assert_eq!(payout.rewards, 1);
        assert_eq!(payout.stream.unaccounted(), Some(0));
    }

    #[test]
    fn refusals() {
        let (stream, stake) = Stream::default().stake(Stake::default(), 5, 0).unwrap();
        assert_eq!(stream.stake(stake, 0, 1), Err(Refusal::ZeroAmount));
        assert_eq!(
            stream.unstake(stake, 0, 1, WEEK).unwrap_err(),
            Refusal::ZeroAmount
        );
        assert_eq!(
            stream.unstake(stake, 6, 1, WEEK).unwrap_err(),
            Refusal::MoreThanStaked
        );
        assert_eq!(stream.claim(stake, 1).unwrap_err(), Refusal::NothingToClaim);
        assert_eq!(stream.add(0, 1, WEEK), Err(Refusal::ZeroAmount));
    }

    #[test]
    fn the_accumulator_wraps_exactly() {
        // A position settled just below the wrap, with the accumulator past it.
        let stream = Stream {
            staked: 1,
            reward_per_token: 5 << 64,
            released_unsettled: 12,
            ..Stream::default()
        };
        let stake = Stake {
            staked: 1,
            reward_per_token_paid: u128::MAX - (7 << 64) + 1,
            ..Stake::default()
        };
        let (_, stake) = stream.settle(stake).unwrap();
        assert_eq!(stake.owed, 12);
    }

    #[test]
    fn share_of_is_the_floor_of_the_full_product() {
        for (staked, difference) in [
            (u64::MAX, u128::MAX >> 64),
            (3, (1u128 << 64) + 5),
            (7, u128::from(u64::MAX)),
            (1, 1),
        ] {
            let exact = (staked as u128 * (difference >> 64))
                + ((staked as u128 * (difference & u64::MAX as u128)) >> 64);
            assert_eq!(share_of(staked, difference), u64::try_from(exact).ok());
        }
        assert_eq!(share_of(2, u128::MAX), None);
    }

    /// One step of a generated sequence: who acts and with how much.
    #[derive(Clone, Debug)]
    enum Step {
        Stake(usize, u64),
        Unstake(usize, u64),
        Claim(usize),
        Arrive(u64),
        Wait(i64),
    }

    fn step() -> impl Strategy<Value = Step> {
        prop_oneof![
            (0..3usize, 1..=1_000_000_000_000u64).prop_map(|(who, n)| Step::Stake(who, n)),
            (0..3usize, 1..=1_000_000_000_000u64).prop_map(|(who, n)| Step::Unstake(who, n)),
            (0..3usize).prop_map(Step::Claim),
            (1..=1_000_000_000_000u64).prop_map(Step::Arrive),
            prop_oneof![0..=3i64, 0..=WEEK, 0..=3 * WEEK].prop_map(Step::Wait),
        ]
    }

    /// The pending rewards of a position, as a claim right now would settle them.
    fn pending(stream: &Stream, stake: &Stake) -> u64 {
        stream.settle(*stake).unwrap().1.owed - stake.owed
    }

    proptest! {
        #![proptest_config(ProptestConfig::with_cases(10_000))]

        /// No reward is created or lost, the pool always covers what stakers are owed, and
        /// each staker is paid no more than its exact share of what was released while it
        /// staked, and less only by the floors of its settlements: checked after every step
        /// against an independent model of each staker's share in real numbers.
        #[test]
        fn rewards_are_conserved_and_shared_in_proportion(
            steps in proptest::collection::vec(step(), 1..40),
        ) {
            let mut stream = Stream::default();
            let mut stakes = [Stake::default(); 3];
            let mut now: i64 = 1_000;
            // The model: each staker's exact entitlement, and its settlement count.
            let mut entitled = [0f64; 3];
            let mut settlements = [0u32; 3];
            let mut paid = [0u128; 3];
            for step in steps {
                // The model takes each release in proportion to the stakes in force before it.
                let before = stream.accrue(now).unwrap();
                let released = before.released_unsettled - stream.released_unsettled;
                if stream.staked > 0 && released > 0 {
                    for who in 0..3 {
                        entitled[who] += released as f64 * stakes[who].staked as f64
                            / stream.staked as f64;
                    }
                }
                // Any instruction may bring the stream up to date; doing it at every step
                // keeps the model's releases exactly the stream's.
                stream = before;
                match step {
                    Step::Stake(who, n) => {
                        if let Ok((s, p)) = stream.stake(stakes[who], n, now) {
                            stream = s;
                            stakes[who] = p;
                            settlements[who] += 1;
                        }
                    }
                    Step::Unstake(who, n) => {
                        let n = n % (stakes[who].staked + 1);
                        if let Ok(payout) = stream.unstake(stakes[who], n, now, WEEK) {
                            prop_assert_eq!(payout.principal, n);
                            paid[who] += u128::from(payout.rewards);
                            stream = payout.stream;
                            stakes[who] = payout.stake;
                            settlements[who] += 1;
                        }
                    }
                    Step::Claim(who) => {
                        match stream.claim(stakes[who], now) {
                            Ok(payout) => {
                                paid[who] += u128::from(payout.rewards);
                                stream = payout.stream;
                                stakes[who] = payout.stake;
                                settlements[who] += 1;
                            }
                            Err(refusal) => prop_assert_eq!(refusal, Refusal::NothingToClaim),
                        }
                    }
                    Step::Arrive(n) => stream = stream.add(n, now, WEEK).unwrap(),
                    Step::Wait(seconds) => now += seconds,
                }
                prop_assert_eq!(stream.unaccounted(), Some(0));
                let staked: u128 = stakes.iter().map(|p| u128::from(p.staked)).sum();
                prop_assert_eq!(u128::from(stream.staked), staked);
                let view = stream;
                let owed: u128 = stakes
                    .iter()
                    .map(|p| u128::from(p.owed) + u128::from(pending(&view, p)))
                    .sum();
                prop_assert!(owed <= u128::from(view.released_unsettled) + u128::from(view.owed_total));
                prop_assert_eq!(
                    u128::from(view.owed_total),
                    stakes.iter().map(|p| u128::from(p.owed)).sum::<u128>()
                );
                for who in 0..3 {
                    let got = (paid[who] + u128::from(stakes[who].owed)
                        + u128::from(pending(&view, &stakes[who]))) as f64;
                    // The model's entitlement up to the last accrual the real stream made.
                    let exact = entitled[who];
                    // Half a unit of slack catches any whole unit overpaid: `exact` sums at
                    // most 40 f64 terms below 2^53 (review finding S023, where a relative
                    // slack of 1e-12 hid up to 40 units). The shortfall's bound is one unit
                    // for each settlement plus the stake over 2^64 for each accrual, proved
                    // in `proofs/staking_z3.py`, far below half a unit at these stakes.
                    prop_assert!(got <= exact + 0.5,
                        "staker {} got {} of {}", who, got, exact);
                    prop_assert!(got + f64::from(settlements[who]) + 1.5 >= exact,
                        "staker {} got {} of {}", who, got, exact);
                }
            }
            // Everyone leaves once the stream has ended: everything streamed in has been
            // paid, but for the settlement dust returned to the stream.
            now += 4 * WEEK;
            for who in 0..3 {
                if stakes[who].staked > 0 {
                    let payout = stream.unstake(stakes[who], stakes[who].staked, now, WEEK).unwrap();
                    stream = payout.stream;
                    stakes[who] = payout.stake;
                    settlements[who] += 1;
                }
            }
            prop_assert_eq!(stream.staked, 0);
            prop_assert_eq!(stream.owed_total, 0);
            prop_assert_eq!(stream.released_unsettled, 0);
            prop_assert_eq!(stream.unaccounted(), Some(0));
        }
    }
}
