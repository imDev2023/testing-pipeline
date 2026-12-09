//! Stateful invariant fuzzing of staking (docs/spec/README.md, "Test layers" 3;
//! docs/spec/pool4-for-solana.md, "Invariants for test layer 3"): Proptest generates
//! sequences of stakes, claims and unstakes by three stakers (of any amount, more than they
//! hold included), buys and sells through the router that trim the curve, `place_wall`,
//! `settle`, `stream_rewards`, `pay_rewards` (always refused for a market that streams),
//! donations to the stake vault and clock jumps from seconds to weeks, sends each in
//! LiteSVM, and checks after every step:
//!
//! - no token is created or lost: every wallet, the market's token vault and the stake vault
//!   together hold the supply, which falls by exactly what `settle` burned;
//! - the pool's parts add up to everything streamed in, and the stake vault holds at least
//!   the stakes and the rewards the pool accounts for;
//! - the pool's `staked` is the sum of the positions' stakes and `positions` counts them, a
//!   position existing exactly while its stake is above 0;
//! - each staker has been paid, is owed and has pending no more than its exact share, in real
//!   numbers, of every release while it staked, and less only by the floors of its
//!   settlements, an independent model of the spec's stream and accumulator;
//! - every staker can unstake everything at once (simulated after every step);
//! - nothing about staking changes the market's price, curve, wall, cap or counters, which
//!   only the trades move.
//!
//! At the end every staker leaves, and the pool holds only what was never released.

mod common;

use buy_wall_amm::errors::StrategyError;
use buy_wall_amm::staking::share_of;
use common::payouts::*;
use common::staking::*;
use common::*;
use pipeline_client::{pda, Pubkey, TradeMode};
use proptest::prelude::*;
use solana_keypair::Keypair;
use solana_signer::Signer;
use solana_transaction::Transaction;

const TOKENS: u64 = 1_000_000_000_000;
const STAKERS: usize = 3;
const HOLDING: u64 = 50_000_000_000;
const WEEK: i64 = buy_wall_amm::config::STREAM_SECONDS;

#[derive(Clone, Debug)]
enum Step {
    Stake(usize, u64),
    /// Unstake this many parts in 1,000 of the position, at least one unit, or more than
    /// the stake when the parts exceed 1,000.
    Unstake(usize, u16),
    Claim(usize),
    Buy(u64),
    /// Sell this many parts in 1,000 of what the trader holds.
    Sell(u16),
    PlaceWall,
    Settle,
    StreamRewards,
    PayRewards,
    Donate(u64),
    Wait(i64),
}

fn step() -> impl Strategy<Value = Step> {
    prop_oneof![
        3 => (0..STAKERS, 1..=HOLDING).prop_map(|(who, n)| Step::Stake(who, n)),
        2 => (0..STAKERS, 1..=1_100u16).prop_map(|(who, n)| Step::Unstake(who, n)),
        2 => (0..STAKERS).prop_map(Step::Claim),
        3 => (1_000_000..=3 * SOL).prop_map(Step::Buy),
        3 => (1..=1_000u16).prop_map(Step::Sell),
        1 => Just(Step::PlaceWall),
        2 => Just(Step::Settle),
        2 => Just(Step::StreamRewards),
        1 => Just(Step::PayRewards),
        1 => (1..=1_000_000u64).prop_map(Step::Donate),
        3 => prop_oneof![0..=3i64, 60..=3_600i64, 3_600..=2 * WEEK].prop_map(Step::Wait),
    ]
}

struct World {
    env: Env,
    market: Market,
    staking: Staking,
    stakers: Vec<Keypair>,
    trader: Keypair,
    keeper: Keypair,
    supply: u64,
    // The model: each staker's exact share of every release while it staked, what it has
    // been paid in rewards, and how many times it was settled.
    entitled: [f64; STAKERS],
    paid: [u128; STAKERS],
    settlements: [u32; STAKERS],
    principal_paid: [u128; STAKERS],
    staked_in: [u128; STAKERS],
}

impl World {
    fn new() -> Self {
        let mut env = Env::new();
        let market_state = Keypair::new();
        let pool = Pubkey::find_program_address(
            &[b"stake_pool", market_state.pubkey().as_ref()],
            &strategy_id(),
        )
        .0;
        let params = buy_wall_amm::InitParams {
            rewards_recipient: pool,
            ..launch_params(env.admin.pubkey())
        };
        let token = env.seedable_token(&TOKEN);
        let (market, _) = env
            .create_and_seed_at(market_state, token, TOKEN, &params, TOKENS, 10 * SOL)
            .unwrap();
        let admin = env.admin.pubkey();
        env.send(&[open_staking_ix(&market, &admin)], &[]).unwrap();
        let stakers: Vec<Keypair> = (0..STAKERS)
            .map(|_| env.trader(&market, HOLDING, 0))
            .collect();
        let trader = env.trader(&market, 0, 1_000 * SOL);
        let keeper = env.keeper();
        // The harness writes balances straight into the VM, so the supply is what every
        // account holds (the seed's tokens sit in the market's vault).
        let supply = TOKENS + STAKERS as u64 * HOLDING;
        set_supply(&mut env, &market.token_mint, supply);
        let staking = Staking::of(&market);
        World {
            env,
            market,
            staking,
            stakers,
            trader,
            keeper,
            supply,
            entitled: [0.0; STAKERS],
            paid: [0; STAKERS],
            settlements: [0; STAKERS],
            principal_paid: [0; STAKERS],
            staked_in: [0; STAKERS],
        }
    }

    /// `owner`'s balance of the token, 0 when it has no token account.
    fn token_balance(&self, owner: &Pubkey) -> u64 {
        let account =
            pda::associated_token(owner, &self.market.token_mint, &self.market.token_program);
        self.env
            .svm
            .get_account(&account)
            .filter(|account| account.data.len() >= 72)
            .map_or(0, |account| {
                u64::from_le_bytes(account.data[64..72].try_into().unwrap())
            })
    }

    fn later(&mut self, seconds: i64) {
        let clock = self.env.svm.get_sysvar::<anchor_lang::prelude::Clock>();
        self.env.set_clock(
            clock.slot + seconds as u64 * 5 / 2 + 1,
            clock.unix_timestamp + seconds,
        );
    }

    fn position_staked(&self, who: usize) -> u64 {
        self.env
            .stake_position(&self.market, &self.stakers[who].pubkey())
            .map_or(0, |position| position.staked())
    }

    fn apply(&mut self, step: &Step) {
        let stakes: Vec<u64> = (0..STAKERS).map(|who| self.position_staked(who)).collect();
        let total_before = self.env.stake_pool(&self.market).staked();
        let stream_before = self.env.stake_pool(&self.market).stream();
        let market = self.market.clone();
        match step {
            Step::Stake(who, amount) => {
                let staker = &self.stakers[*who];
                let ix = stake_ix(&market, &staker.pubkey(), *amount);
                let holds = self.token_balance(&staker.pubkey());
                let result = self.env.send(&[ix], &[staker]);
                if *amount <= holds {
                    result.unwrap();
                    self.settlements[*who] += 1;
                    self.staked_in[*who] += *amount as u128;
                } else {
                    assert_fails(result);
                }
            }
            Step::Unstake(who, parts) => {
                let staker = &self.stakers[*who];
                let staked = stakes[*who];
                let amount = (staked as u128 * *parts as u128 / 1_000).max(1) as u64;
                let before = self.token_balance(&staker.pubkey());
                let owed_before = self
                    .env
                    .stake_position(&market, &staker.pubkey())
                    .map_or(0, |position| position.owed());
                let result = self
                    .env
                    .send(&[unstake_ix(&market, &staker.pubkey(), amount)], &[staker]);
                if staked == 0 {
                    assert_fails(result);
                } else if amount > staked {
                    assert_refused(result, StrategyError::MoreThanStaked);
                } else {
                    result.unwrap();
                    let received = (self.token_balance(&staker.pubkey()) - before) as u128;
                    assert!(received >= amount as u128 + owed_before as u128);
                    self.paid[*who] += received - amount as u128;
                    self.principal_paid[*who] += amount as u128;
                    self.settlements[*who] += 1;
                }
            }
            Step::Claim(who) => {
                let staker = &self.stakers[*who];
                let before = self.token_balance(&staker.pubkey());
                match self
                    .env
                    .send(&[claim_ix(&market, &staker.pubkey())], &[staker])
                {
                    Ok(_) => {
                        self.paid[*who] += (self.token_balance(&staker.pubkey()) - before) as u128;
                        self.settlements[*who] += 1;
                    }
                    Err(_) if stakes[*who] == 0 => {}
                    Err(message) => assert!(
                        message.contains(&format!(
                            "Custom({})",
                            u32::from(StrategyError::NothingToClaim)
                        )),
                        "{message}"
                    ),
                }
            }
            Step::Buy(lamports) => {
                let _ = self.env.swap_logged(
                    &market,
                    &self.trader,
                    (1, 0),
                    TradeMode::ExactIn,
                    *lamports,
                    0,
                );
            }
            Step::Sell(parts) => {
                let holds = self.token_balance(&self.trader.pubkey());
                let amount = holds as u128 * *parts as u128 / 1_000;
                if amount > 0 {
                    let _ = self.env.swap_logged(
                        &market,
                        &self.trader,
                        (0, 1),
                        TradeMode::ExactIn,
                        amount as u64,
                        0,
                    );
                }
            }
            Step::PlaceWall => {
                self.env.next_slot();
                let keeper = self.keeper.insecure_clone();
                let _ = self.env.place_wall(&market, &keeper);
            }
            Step::Settle => {
                let before = self.env.state(&market);
                if self.env.send(&[settle_ix(&market)], &[]).is_ok() {
                    let burned = self.env.state(&market).tokens_burned() - before.tokens_burned();
                    self.supply -= burned as u64;
                }
            }
            Step::StreamRewards => {
                let owed = self.env.state(&market).rewards_owed();
                let result = self.env.send(&[stream_rewards_ix(&market)], &[]);
                if owed > 0 {
                    result.unwrap();
                    assert_eq!(self.env.state(&market).rewards_owed(), 0);
                } else {
                    assert_refused(result, StrategyError::NothingOwed);
                }
            }
            Step::PayRewards => {
                let payer = self.env.admin.pubkey();
                let ix = pay_rewards_ix(&market, &payer, &self.staking.pool, vec![]);
                assert_refused(self.env.send(&[ix], &[]), StrategyError::RewardsAreStaked);
            }
            Step::Donate(amount) => {
                let vault = self.env.svm.get_account(&self.staking.vault).unwrap();
                let mut data = vault.data.clone();
                let held = u64::from_le_bytes(data[64..72].try_into().unwrap());
                data[64..72].copy_from_slice(&(held + amount).to_le_bytes());
                self.env
                    .svm
                    .set_account(
                        self.staking.vault,
                        solana_account::Account { data, ..vault },
                    )
                    .unwrap();
                self.supply += amount;
            }
            Step::Wait(seconds) => self.later(*seconds),
        }
        // The model: whatever this step released is shared in proportion to the stakes in
        // force before it. A step that brought the stream up to date moved its clock, and
        // released what bringing the stream as it was up to that time releases (the
        // release's own rounding is proved in `staking.rs` and `proofs/staking_z3.py`).
        let stream_after = self.env.stake_pool(&self.market).stream();
        let released = if stream_after.time > stream_before.time {
            let caught_up = stream_before.accrue(stream_after.time).unwrap();
            caught_up.released_unsettled - stream_before.released_unsettled
        } else {
            0
        };
        if released > 0 {
            assert!(
                total_before > 0,
                "nothing is released while nothing is staked"
            );
            for (entitled, stake) in self.entitled.iter_mut().zip(&stakes) {
                *entitled += released as f64 * *stake as f64 / total_before as f64;
            }
        }
    }

    fn check(&mut self) {
        // A fresh blockhash, so no simulated unstake below can be byte for byte a transaction a
        // step just sent (unstaking half leaves exactly what was unstaked), which LiteSVM refuses
        // as `AlreadyProcessed` (`a_check_after_unstaking_half_simulates_a_transaction_of_its_own`).
        self.env.svm.expire_blockhash();
        let env = &self.env;
        let pool = env.stake_pool(&self.market);
        let stream = pool.stream();

        // No token created or lost.
        let mut held: u128 = env.balance(&self.market.token_vault) as u128
            + env.balance(&self.staking.vault) as u128
            + self.token_balance(&self.trader.pubkey()) as u128
            + self.token_balance(&self.keeper.pubkey()) as u128;
        for staker in &self.stakers {
            held += self.token_balance(&staker.pubkey()) as u128;
        }
        assert_eq!(held, self.supply as u128, "every token is accounted for");

        // The pool's books.
        assert_eq!(stream.unaccounted(), Some(0));
        let covered = stream.staked as u128
            + stream.unreleased as u128
            + stream.released_unsettled as u128
            + stream.owed_total as u128;
        assert!(
            env.balance(&self.staking.vault) as u128 >= covered,
            "the stake vault covers the pool"
        );

        // Positions.
        let mut staked = 0u128;
        let mut open = 0u64;
        let mut owed = 0u128;
        for (who, staker) in self.stakers.iter().enumerate() {
            let Some(position) = env.stake_position(&self.market, &staker.pubkey()) else {
                continue;
            };
            assert!(
                position.staked() > 0,
                "a position exists only while its stake is above 0"
            );
            staked += position.staked() as u128;
            owed += position.owed() as u128;
            open += 1;
            // Pending against the accumulator, which a claim right now would settle; the
            // stream itself may not be up to date, so this counts only what was released.
            let difference = stream
                .reward_per_token
                .wrapping_sub(position.reward_per_token_paid());
            let pending = share_of(position.staked(), difference).unwrap() as u128;
            let got = (self.paid[who] + position.owed() as u128 + pending) as f64;
            let exact = self.entitled[who];
            // `exact` sums f64 terms well below 2^53, so it is within far less than half a unit
            // of the true share, and half a unit of slack catches any payment beyond it (review
            // finding S023, where a relative slack of 1e-12 hid up to 40 units); the exact
            // rational model is the property test's in `src/staking.rs`. The shortfall's bound is one unit for each
            // settlement plus the stake over 2^64 for each accrual (`proofs/staking_z3.py`),
            // which at these stakes is far below that half unit.
            assert!(got <= exact + 0.5, "staker {who} got {got} of {exact}");
            assert!(
                got + self.settlements[who] as f64 + 1.5 >= exact,
                "staker {who} got {got} of {exact}"
            );
            // Every staker can unstake everything at once.
            let tx = Transaction::new_signed_with_payer(
                &[unstake_ix(
                    &self.market,
                    &staker.pubkey(),
                    position.staked(),
                )],
                Some(&env.admin.pubkey()),
                &[&env.admin, staker],
                env.svm.latest_blockhash(),
            );
            env.svm
                .simulate_transaction(tx)
                .unwrap_or_else(|failed| panic!("staker {who} cannot leave: {:?}", failed.err));
        }
        assert_eq!(staked, stream.staked as u128);
        assert_eq!(open, pool.positions());
        assert_eq!(owed, stream.owed_total as u128);
        // A staker's principal is never lost: what it put in is what it holds and took out.
        for who in 0..STAKERS {
            assert_eq!(
                self.staked_in[who],
                self.principal_paid[who] + self.position_staked(who) as u128
            );
        }
    }

    /// Every staker leaves; the pool then holds only what it never released.
    fn finish(&mut self) {
        self.later(3 * WEEK);
        for who in 0..STAKERS {
            let staked = self.position_staked(who);
            if staked > 0 {
                self.apply(&Step::Unstake(who, 1_000));
                self.check();
            }
        }
        let pool = self.env.stake_pool(&self.market);
        assert_eq!(
            (pool.staked(), pool.positions(), pool.owed_total()),
            (0, 0, 0)
        );
        assert_eq!(pool.released_unsettled(), 0);
        assert_eq!(
            pool.streamed_in(),
            pool.claimed() + pool.stream_unreleased() as u128
        );
    }
}

fn cases() -> u32 {
    std::env::var("PROPTEST_CASES")
        .ok()
        .and_then(|n| n.parse().ok())
        .unwrap_or(256)
}

proptest! {
    #![proptest_config(ProptestConfig { cases: cases(), ..ProptestConfig::default() })]

    #[test]
    fn staking_invariants_hold_after_every_step(steps in prop::collection::vec(step(), 1..48)) {
        let mut world = World::new();
        world.check();
        for step in &steps {
            let state_before = world.env.state(&world.market);
            world.apply(step);
            world.check();
            // Staking never moves the market's trading: only trades move the price and
            // the counters.
            if !matches!(step, Step::Buy(_) | Step::Sell(_) | Step::PlaceWall | Step::Settle | Step::StreamRewards) {
                let after = world.env.state(&world.market);
                assert_eq!(after.sqrt_price(), state_before.sqrt_price());
                assert_eq!(after.counters(), state_before.counters());
                assert_eq!(after.books(), state_before.books());
                assert_eq!(after.cap(), state_before.cap());
            }
        }
        world.finish();
    }
}

/// Proptest's counterexample of 2026-12-06 (#321's CI, run 47711118821): unstaking half a
/// stake leaves exactly what was just unstaken, so the check's simulated full unstake was the
/// same transaction under the same blockhash, which LiteSVM refuses as `AlreadyProcessed`.
#[test]
fn a_check_after_unstaking_half_simulates_a_transaction_of_its_own() {
    let mut world = World::new();
    world.check();
    for step in [Step::Stake(2, 5_750_417_930), Step::Unstake(2, 500)] {
        world.apply(&step);
        world.check();
    }
    world.finish();
}
