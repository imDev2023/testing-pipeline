//! Staking with streamed rewards, through the real router (docs/spec/pool4-for-solana.md,
//! "Staking"): a market's reward share, earned by its trims and settled as before, streams to
//! the holders who stake its token once its rewards recipient is its stake pool, over
//! `STREAM_SECONDS` in proportion to their stake; stakers claim and unstake at any time; and
//! nothing about staking touches the market's trading.

mod common;

use buy_wall_amm::errors::StrategyError;
use buy_wall_amm::events::{RewardsStreamed, Unstaked};

use common::payouts::*;
use common::staking::*;
use common::*;
use pipeline_client::{pda, Pubkey, TradeMode};
use solana_keypair::Keypair;
use solana_signer::Signer;

const TOKENS: u64 = 1_000_000_000_000;
const LAMPORTS: u64 = 10 * SOL;
const BUY: (usize, usize) = (1, 0);
const SELL: (usize, usize) = (0, 1);
const WEEK: i64 = buy_wall_amm::config::STREAM_SECONDS;
/// The worked example's reward share, settled (docs/spec/pool4-for-solana.md, "Worked
/// example").
const REWARDS: u64 = 1_249_999_999;

/// Moves the clock `seconds` on, with slots to match.
fn later(env: &mut Env, seconds: i64) {
    let clock = env.svm.get_sysvar::<anchor_lang::prelude::Clock>();
    env.set_clock(
        clock.slot + seconds as u64 * 5 / 2 + 1,
        clock.unix_timestamp + seconds,
    );
}

fn now(env: &Env) -> i64 {
    env.svm
        .get_sysvar::<anchor_lang::prelude::Clock>()
        .unix_timestamp
}

/// Swaps `amount` through the router; returns what it paid.
fn swap(
    env: &mut Env,
    market: &Market,
    trader: &Keypair,
    direction: (usize, usize),
    amount: u64,
) -> u64 {
    env.swap_logged(market, trader, direction, TradeMode::ExactIn, amount, 0)
        .unwrap()
        .0
        .received
}

/// The worked example's market traded, walled and settled, so its rewards recipient is owed
/// `REWARDS`: an hour after the seed a buy of 1 SOL, 60 seconds later a sell of what it bought,
/// which trims, then `place_wall` and `settle`.
fn market_with_rewards(
    env: &mut Env,
    params: &buy_wall_amm::InitParams,
    market_state: Keypair,
) -> Market {
    let token = env.seedable_token(&TOKEN);
    market_with_rewards_of(env, params, market_state, token, TOKEN)
}

/// `market_with_rewards` for a given token.
fn market_with_rewards_of(
    env: &mut Env,
    params: &buy_wall_amm::InitParams,
    market_state: Keypair,
    token: Pubkey,
    token_program: Pubkey,
) -> Market {
    let (market, _) = env
        .create_and_seed_at(market_state, token, token_program, params, TOKENS, LAMPORTS)
        .unwrap();
    set_supply(env, &market.token_mint, 10 * TOKENS);
    let trader = env.trader(&market, 0, 100 * SOL);
    later(env, 3_600);
    let bought = swap(env, &market, &trader, BUY, SOL);
    later(env, 60);
    swap(env, &market, &trader, SELL, bought);
    let keeper = env.keeper();
    env.next_slot();
    env.place_wall(&market, &keeper).unwrap();
    env.send(&[settle_ix(&market)], &[]).unwrap();
    assert_eq!(env.state(&market).rewards_owed(), REWARDS);
    market
}

/// A holder of `tokens` of the market's token, with SOL for fees and rent.
fn holder(env: &mut Env, market: &Market, tokens: u64) -> Keypair {
    env.trader(market, tokens, 0)
}

/// The holder's balance of the market's token.
fn tokens_of(env: &Env, market: &Market, owner: &Pubkey) -> u64 {
    env.balance(&pda::associated_token(
        owner,
        &market.token_mint,
        &market.token_program,
    ))
}

/// The stake vault holds at least what the pool accounts for, and the pool's parts add up to
/// everything streamed in.
fn assert_pool_books(env: &Env, market: &Market) {
    let pool = env.stake_pool(market);
    let stream = pool.stream();
    assert_eq!(
        stream.unaccounted(),
        Some(0),
        "streamed_in is all accounted for"
    );
    let held = stream.staked as u128
        + stream.unreleased as u128
        + stream.released_unsettled as u128
        + stream.owed_total as u128;
    assert!(
        env.balance(&Staking::of(market).vault) as u128 >= held,
        "the stake vault covers the pool"
    );
}

#[test]
fn a_markets_reward_share_streams_to_two_stakers_in_proportion() {
    let mut env = Env::new();
    let recipient = Keypair::new();
    let params = buy_wall_amm::InitParams {
        rewards_recipient: recipient.pubkey(),
        ..launch_params(env.admin.pubkey())
    };
    let market = market_with_rewards(&mut env, &params, Keypair::new());
    let staking = Staking::of(&market);

    // The rewards recipient turns staking on by handing its role to the stake pool, and
    // anyone opens the pool.
    env.send(
        &[handover_ix(
            &market,
            true,
            &recipient.pubkey(),
            &staking.pool,
        )],
        &[&recipient],
    )
    .unwrap();
    env.send(&[open_staking_ix(&market, &env.admin.pubkey())], &[])
        .unwrap();

    // A stakes 1,000 tokens and B 3,000, then the share streams in.
    let (a, b) = (
        holder(&mut env, &market, 1_000_000_000),
        holder(&mut env, &market, 3_000_000_000),
    );
    env.send(&[stake_ix(&market, &a.pubkey(), 1_000_000_000)], &[&a])
        .unwrap();
    env.send(&[stake_ix(&market, &b.pubkey(), 3_000_000_000)], &[&b])
        .unwrap();
    let (_, logs) = env.send_logged(&[stream_rewards_ix(&market)], &[]).unwrap();
    let streamed_at = now(&env);
    assert_eq!(
        events::<RewardsStreamed>(&logs),
        vec![RewardsStreamed {
            market_state: market.market_state,
            amount: REWARDS,
            unreleased: REWARDS,
            stream_end: streamed_at + WEEK,
            rewards_paid: REWARDS as u128,
        }]
    );
    let state = env.state(&market);
    assert_eq!(
        (state.rewards_owed(), state.rewards_paid()),
        (0, REWARDS as u128)
    );
    assert_eq!(env.balance(&staking.vault), 4_000_000_000 + REWARDS);
    assert_pool_books(&env, &market);

    // Half way through the week, A claims a quarter of what has been released.
    later(&mut env, WEEK / 2);
    env.send(&[claim_ix(&market, &a.pubkey())], &[&a]).unwrap();
    let half = REWARDS / 2;
    let a_half = tokens_of(&env, &market, &a.pubkey());
    assert!(
        a_half <= half / 4 && half / 4 - a_half <= 1,
        "A got {a_half} of {}",
        half / 4
    );
    assert_pool_books(&env, &market);

    // At the week's end both leave with everything: their stakes and their shares.
    later(&mut env, WEEK / 2);
    env.send(&[unstake_ix(&market, &a.pubkey(), 1_000_000_000)], &[&a])
        .unwrap();
    env.send(&[unstake_ix(&market, &b.pubkey(), 3_000_000_000)], &[&b])
        .unwrap();
    let a_rewards = tokens_of(&env, &market, &a.pubkey()) - 1_000_000_000;
    let b_rewards = tokens_of(&env, &market, &b.pubkey()) - 3_000_000_000;
    // Each gets its exact share, floored, less at most one unit for each settlement.
    assert!(
        a_rewards <= REWARDS / 4 && REWARDS / 4 - a_rewards <= 2,
        "A earned {a_rewards}"
    );
    assert!(
        b_rewards <= REWARDS * 3 / 4 && REWARDS * 3 / 4 - b_rewards <= 2,
        "B earned {b_rewards}"
    );
    assert!(a_rewards + b_rewards <= REWARDS);

    // Both positions closed; what the floors left returns to the stream for the next stakers.
    assert!(env.stake_position(&market, &a.pubkey()).is_none());
    assert!(env.stake_position(&market, &b.pubkey()).is_none());
    let pool = env.stake_pool(&market);
    assert_eq!(
        (pool.staked(), pool.positions(), pool.released_unsettled()),
        (0, 0, 0)
    );
    assert_eq!(pool.stream_unreleased(), REWARDS - a_rewards - b_rewards);
    assert_eq!(env.balance(&staking.vault), pool.stream_unreleased());
    assert_pool_books(&env, &market);
}

/// A market that streams to stakers from the start, its rewards recipient its stake pool's
/// address, computed before `create_market` from the market state's keypair, with the pool
/// open and `stakers` staking `amounts`.
fn staking_market(env: &mut Env, token_program: Pubkey) -> (Market, Staking) {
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
    let token = env.seedable_token(&token_program);
    let (market, _) = env
        .create_and_seed_at(
            market_state,
            token,
            token_program,
            &params,
            TOKENS,
            LAMPORTS,
        )
        .unwrap();
    env.send(&[open_staking_ix(&market, &env.admin.pubkey())], &[])
        .unwrap();
    let staking = Staking::of(&market);
    assert_eq!(staking.pool, pool);
    (market, staking)
}

#[test]
fn a_market_named_its_stake_pool_at_creation_streams_from_its_first_settle() {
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
    let market = market_with_rewards(&mut env, &params, market_state);
    assert_eq!(env.state(&market).rewards_recipient, pool);
    env.send(&[open_staking_ix(&market, &env.admin.pubkey())], &[])
        .unwrap();
    let a = holder(&mut env, &market, 500);
    env.send(&[stake_ix(&market, &a.pubkey(), 500)], &[&a])
        .unwrap();
    env.send(&[stream_rewards_ix(&market)], &[]).unwrap();
    later(&mut env, WEEK);
    env.send(&[unstake_ix(&market, &a.pubkey(), 500)], &[&a])
        .unwrap();
    // The only staker, there for the whole week, takes all of it but the accumulator's
    // floor, the one unit that returns to the stream when it leaves (`POOL4-65`).
    assert_eq!(tokens_of(&env, &market, &a.pubkey()), 500 + REWARDS - 1);
    assert_eq!(env.stake_pool(&market).stream_unreleased(), 1);
    assert_pool_books(&env, &market);
}

#[test]
fn pay_rewards_is_refused_for_a_market_that_streams_and_stream_rewards_for_any_other() {
    let mut env = Env::new();
    let recipient = Keypair::new();
    let params = buy_wall_amm::InitParams {
        rewards_recipient: recipient.pubkey(),
        ..launch_params(env.admin.pubkey())
    };
    let market = market_with_rewards(&mut env, &params, Keypair::new());
    let staking = Staking::of(&market);
    env.send(&[open_staking_ix(&market, &env.admin.pubkey())], &[])
        .unwrap();
    let payer = env.admin.pubkey();

    // While the recipient is a wallet, its share is paid to it, never streamed.
    assert_refused(
        env.send(&[stream_rewards_ix(&market)], &[]),
        StrategyError::RewardsNotStaked,
    );

    // Once it is the stake pool, the share is streamed, never paid into the pool's own token
    // account, where nobody could spend it.
    env.send(
        &[handover_ix(
            &market,
            true,
            &recipient.pubkey(),
            &staking.pool,
        )],
        &[&recipient],
    )
    .unwrap();
    assert_refused(
        env.send(
            &[pay_rewards_ix(&market, &payer, &staking.pool, vec![])],
            &[],
        ),
        StrategyError::RewardsAreStaked,
    );
    env.send(&[stream_rewards_ix(&market)], &[]).unwrap();
    // With nothing owed, refused.
    assert_refused(
        env.send(&[stream_rewards_ix(&market)], &[]),
        StrategyError::NothingOwed,
    );
    // The handover is for good: the old recipient can no longer sign for the role, and no
    // key signs for the stake pool.
    assert_refused(
        env.send(
            &[handover_ix(
                &market,
                true,
                &recipient.pubkey(),
                &recipient.pubkey(),
            )],
            &[&recipient],
        ),
        StrategyError::NotRecipient,
    );
}

#[test]
fn opening_staking_is_refused_before_the_seed_without_a_reward_share_and_twice() {
    let mut env = Env::new();
    let admin = env.admin.pubkey();

    let token = env.seedable_token(&TOKEN);
    let unseeded = env
        .create_market(token, TOKEN, &launch_params(admin))
        .unwrap();
    assert_refused(
        env.send(&[open_staking_ix(&unseeded, &admin)], &[]),
        StrategyError::MarketNotOpen,
    );

    let token = env.seedable_token(&TOKEN);
    let no_share = buy_wall_amm::InitParams {
        reward_share_bps: 0,
        rewards_recipient: Pubkey::default(),
        ..launch_params(admin)
    };
    let (market, _) = env
        .create_and_seed(token, TOKEN, &no_share, TOKENS, LAMPORTS)
        .unwrap();
    assert_refused(
        env.send(&[open_staking_ix(&market, &admin)], &[]),
        StrategyError::NoRewardShare,
    );

    let (market, _) = staking_market(&mut env, TOKEN);
    env.next_slot();
    assert_fails(env.send(&[open_staking_ix(&market, &admin)], &[]));
}

#[test]
fn claiming_and_unstaking_rules() {
    let mut env = Env::new();
    let (market, staking) = staking_market(&mut env, TOKEN);
    let a = holder(&mut env, &market, 1_000);

    // Nothing to unstake or claim before a stake: there is no position.
    assert_fails(env.send(&[claim_ix(&market, &a.pubkey())], &[&a]));
    assert_refused(
        env.send(&[stake_ix(&market, &a.pubkey(), 0)], &[&a]),
        StrategyError::ZeroAmount,
    );

    let lamports_before = env.svm.get_balance(&a.pubkey()).unwrap();
    env.send(&[stake_ix(&market, &a.pubkey(), 600)], &[&a])
        .unwrap();
    let position = env.stake_position(&market, &a.pubkey()).unwrap();
    assert_eq!((position.staked(), position.owner), (600, a.pubkey()));
    assert_eq!(position.stake_time(), now(&env));
    assert_eq!(env.stake_pool(&market).positions(), 1);
    // Staking more adds to the same position.
    env.next_slot();
    env.send(&[stake_ix(&market, &a.pubkey(), 400)], &[&a])
        .unwrap();
    assert_eq!(
        env.stake_position(&market, &a.pubkey()).unwrap().staked(),
        1_000
    );
    assert_eq!(env.stake_pool(&market).positions(), 1);

    assert_refused(
        env.send(&[claim_ix(&market, &a.pubkey())], &[&a]),
        StrategyError::NothingToClaim,
    );
    assert_refused(
        env.send(&[unstake_ix(&market, &a.pubkey(), 0)], &[&a]),
        StrategyError::ZeroAmount,
    );
    assert_refused(
        env.send(&[unstake_ix(&market, &a.pubkey(), 1_001)], &[&a]),
        StrategyError::MoreThanStaked,
    );

    // No lockup: part of it comes out at once, then the rest, which closes the position and
    // returns its rent.
    env.send(&[unstake_ix(&market, &a.pubkey(), 300)], &[&a])
        .unwrap();
    assert_eq!(tokens_of(&env, &market, &a.pubkey()), 300);
    env.next_slot();
    let (_, logs) = env
        .send_logged(&[unstake_ix(&market, &a.pubkey(), 700)], &[&a])
        .unwrap();
    assert_eq!(
        events::<Unstaked>(&logs),
        vec![Unstaked {
            market_state: market.market_state,
            owner: a.pubkey(),
            amount: 700,
            rewards: 0,
            position_staked: 0,
            closed: true,
            staked: 0,
        }]
    );
    assert!(env.stake_position(&market, &a.pubkey()).is_none());
    assert_eq!(env.stake_pool(&market).positions(), 0);
    // Only the transaction fees are gone: the position's rent came back (the admin pays the
    // fees in this harness, so A's lamports are exactly as before).
    assert_eq!(env.svm.get_balance(&a.pubkey()).unwrap(), lamports_before);
    assert_eq!(env.balance(&staking.vault), 0);

    // A closed position can be opened again by a later stake.
    env.next_slot();
    env.send(&[stake_ix(&market, &a.pubkey(), 1)], &[&a])
        .unwrap();
    assert_eq!(
        env.stake_position(&market, &a.pubkey()).unwrap().staked(),
        1
    );
}

#[test]
fn a_position_pays_only_its_owner() {
    let mut env = Env::new();
    let (market, _) = staking_market(&mut env, TOKEN);
    let (a, b) = (holder(&mut env, &market, 100), holder(&mut env, &market, 0));
    env.send(&[stake_ix(&market, &a.pubkey(), 100)], &[&a])
        .unwrap();
    let a_position = Staking::position(&market, &a.pubkey());

    // B names A's position: refused, whether claiming or unstaking.
    for mut ix in [
        claim_ix(&market, &b.pubkey()),
        unstake_ix(&market, &b.pubkey(), 100),
    ] {
        ix.accounts[3].pubkey = a_position;
        assert_refused(env.send(&[ix], &[&b]), StrategyError::WrongAccount);
    }
    // B pays A's position into A's token account: still refused, B is not its owner.
    let mut ix = unstake_ix(&market, &b.pubkey(), 100);
    ix.accounts[3].pubkey = a_position;
    ix.accounts[5].pubkey =
        pda::associated_token(&a.pubkey(), &market.token_mint, &market.token_program);
    assert_refused(env.send(&[ix], &[&b]), StrategyError::WrongAccount);
    // A position can't be planted at another wallet's address: B stakes with A's position.
    let mut ix = stake_ix(&market, &b.pubkey(), 1);
    ix.accounts[3].pubkey = a_position;
    assert_refused(env.send(&[ix], &[&b]), StrategyError::WrongAccount);
    assert_eq!(
        env.stake_position(&market, &a.pubkey()).unwrap().staked(),
        100
    );
}

#[test]
fn staking_accounts_of_another_market_are_refused() {
    let mut env = Env::new();
    let (market, _) = staking_market(&mut env, TOKEN);
    let (other, other_staking) = staking_market(&mut env, TOKEN);
    let a = holder(&mut env, &market, 100);
    env.send(&[stake_ix(&market, &a.pubkey(), 100)], &[&a])
        .unwrap();

    // Another market's stake pool, or its stake vault, with this market.
    let mut ix = stake_ix(&market, &a.pubkey(), 1);
    ix.accounts[2].pubkey = other_staking.pool;
    assert_refused(env.send(&[ix], &[&a]), StrategyError::WrongAccount);
    let mut ix = stake_ix(&market, &a.pubkey(), 1);
    ix.accounts[5].pubkey = other_staking.vault;
    assert_refused(env.send(&[ix], &[&a]), StrategyError::WrongAccount);
    let mut ix = unstake_ix(&market, &a.pubkey(), 100);
    ix.accounts[4].pubkey = other_staking.vault;
    assert_refused(env.send(&[ix], &[&a]), StrategyError::WrongAccount);
    let mut ix = stream_rewards_ix(&market);
    ix.accounts[1].pubkey = other_staking.pool;
    assert_refused(env.send(&[ix], &[]), StrategyError::WrongAccount);
    // The market state given as a stake pool (Anchor refuses its discriminator), and a stake
    // pool as a market.
    let mut ix = stake_ix(&market, &a.pubkey(), 1);
    ix.accounts[2].pubkey = market.market_state;
    assert_fails(env.send(&[ix], &[&a]));
    let mut ix = claim_ix(&market, &a.pubkey());
    ix.accounts[1].pubkey = Staking::of(&other).pool;
    assert_fails(env.send(&[ix], &[&a]));
}

#[test]
fn the_handovers_refuse_the_stake_vault_and_the_fee_recipient_the_stake_pool() {
    let mut env = Env::new();
    let (fee, rewards) = (Keypair::new(), Keypair::new());
    let params = buy_wall_amm::InitParams {
        fee_recipient: fee.pubkey(),
        rewards_recipient: rewards.pubkey(),
        ..launch_params(env.admin.pubkey())
    };
    let token = env.seedable_token(&TOKEN);
    let (market, _) = env
        .create_and_seed(token, TOKEN, &params, TOKENS, LAMPORTS)
        .unwrap();
    let staking = Staking::of(&market);
    for (role, signer) in [(false, &fee), (true, &rewards)] {
        assert_refused(
            env.send(
                &[handover_ix(&market, role, &signer.pubkey(), &staking.vault)],
                &[signer],
            ),
            StrategyError::NotAWallet,
        );
    }
    assert_refused(
        env.send(
            &[handover_ix(&market, false, &fee.pubkey(), &staking.pool)],
            &[&fee],
        ),
        StrategyError::NotAWallet,
    );
    env.send(
        &[handover_ix(&market, true, &rewards.pubkey(), &staking.pool)],
        &[&rewards],
    )
    .unwrap();
}

#[test]
fn donations_to_the_stake_vault_are_never_credited() {
    let mut env = Env::new();
    let (market, staking) = staking_market(&mut env, TOKEN);
    let a = holder(&mut env, &market, 100);
    env.send(&[stake_ix(&market, &a.pubkey(), 100)], &[&a])
        .unwrap();
    // Someone sends 5,000 tokens straight to the stake vault.
    let vault = env.svm.get_account(&staking.vault).unwrap();
    let mut data = vault.data.clone();
    let held = u64::from_le_bytes(data[64..72].try_into().unwrap());
    data[64..72].copy_from_slice(&(held + 5_000).to_le_bytes());
    env.svm
        .set_account(staking.vault, solana_account::Account { data, ..vault })
        .unwrap();
    let before = env.stake_pool(&market).stream();
    later(&mut env, WEEK);
    env.send(&[unstake_ix(&market, &a.pubkey(), 100)], &[&a])
        .unwrap();
    assert_eq!(tokens_of(&env, &market, &a.pubkey()), 100);
    assert_eq!(env.balance(&staking.vault), 5_000);
    assert_eq!(env.stake_pool(&market).streamed_in(), before.streamed_in);
}

#[test]
fn staking_never_touches_the_markets_trading() {
    let mut env = Env::new();
    let (market, _) = staking_market(&mut env, TOKEN);
    let trade = exact_in(1, 0, SOL);
    let quote_before = env.quote(&market, &trade).unwrap();
    let state_before = env.state(&market);
    let a = holder(&mut env, &market, 1_000_000);
    env.send(&[stake_ix(&market, &a.pubkey(), 1_000_000)], &[&a])
        .unwrap();
    later(&mut env, 100);
    env.send(&[unstake_ix(&market, &a.pubkey(), 400_000)], &[&a])
        .unwrap();
    assert_eq!(env.quote(&market, &trade).unwrap(), quote_before);
    assert_eq!(
        bytemuck::bytes_of(&env.state(&market)),
        bytemuck::bytes_of(&state_before)
    );
    // Trading goes on, and a staker can sell what it unstaked.
    let trader = env.trader(&market, 0, 10 * SOL);
    swap(&mut env, &market, &trader, BUY, SOL);
    swap(&mut env, &market, &a, SELL, 400_000);
}

#[test]
fn staking_works_for_token_2022_and_a_cleared_hook() {
    for kind in ["token-2022", "cleared hook"] {
        let mut env = Env::new();
        let market = if kind == "token-2022" {
            staking_market(&mut env, TOKEN_2022).0
        } else {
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
            let token = env.seedable_hooked_token();
            let (market, _) = env
                .create_and_seed_at(market_state, token, TOKEN_2022, &params, TOKENS, LAMPORTS)
                .unwrap();
            env.send(&[open_staking_ix(&market, &env.admin.pubkey())], &[])
                .unwrap();
            market
        };
        let a = holder(&mut env, &market, 1_000);
        env.send(&[stake_ix(&market, &a.pubkey(), 1_000)], &[&a])
            .unwrap();
        later(&mut env, 60);
        env.send(&[unstake_ix(&market, &a.pubkey(), 1_000)], &[&a])
            .unwrap();
        assert_eq!(tokens_of(&env, &market, &a.pubkey()), 1_000, "{kind}");
    }
}

#[test]
fn a_staker_whose_token_account_was_closed_is_paid_into_a_new_one() {
    let mut env = Env::new();
    let (market, _) = staking_market(&mut env, TOKEN);
    let a = holder(&mut env, &market, 100);
    env.send(&[stake_ix(&market, &a.pubkey(), 100)], &[&a])
        .unwrap();
    let account = pda::associated_token(&a.pubkey(), &market.token_mint, &market.token_program);
    env.svm
        .set_account(account, solana_account::Account::default())
        .unwrap();
    env.send(&[unstake_ix(&market, &a.pubkey(), 100)], &[&a])
        .unwrap();
    assert_eq!(tokens_of(&env, &market, &a.pubkey()), 100);
}

/// The spec's compute ceilings for staking (docs/spec/pool4-for-solana.md, "Compute
/// ceilings").
const OPEN_STAKING: u64 = 60_000;
const STAKE: u64 = 40_000;
const WITHDRAW: u64 = 60_000;
const STREAM_REWARDS: u64 = 30_000;

#[test]
fn staking_stays_under_its_ceilings() {
    let mut worst = [0u64; 4];
    for kind in [
        "SPL Token",
        "Token-2022",
        "Token-2022 with a cleared transfer hook",
    ] {
        let mut env = Env::new();
        let (token, token_program) = match kind {
            "SPL Token" => (env.seedable_token(&TOKEN), TOKEN),
            "Token-2022" => (env.seedable_token(&TOKEN_2022), TOKEN_2022),
            _ => (env.seedable_hooked_token(), TOKEN_2022),
        };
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
        let market = market_with_rewards_of(&mut env, &params, market_state, token, token_program);
        let units = |env: &mut Env, ix, signers: &[&Keypair]| {
            env.next_slot();
            let (_, logs) = env.send_logged(&[ix], signers).unwrap();
            strategy_units(&logs, 0)
        };
        let admin = env.admin.pubkey();
        let open = units(&mut env, open_staking_ix(&market, &admin), &[]);
        // A staker whose associated token account and position both derive at bump 255: each
        // address the program derives costs 1,500 units for every bump below it tried, a cost
        // of the staker's address and not of the program (as `recipient_with_first_bump`).
        let a = loop {
            let wallet = recipient_with_first_bump(&market.token_mint, &market.token_program);
            let owner = wallet.pubkey();
            let seeds: &[&[u8]] = &[b"stake", market.market_state.as_ref(), owner.as_ref()];
            if Pubkey::find_program_address(seeds, &strategy_id()).1 == u8::MAX {
                break wallet;
            }
        };
        env.svm.airdrop(&a.pubkey(), SOL).unwrap();
        env.fund(
            &a.pubkey(),
            &market.token_mint,
            &market.token_program,
            1_000_000,
            0,
        );
        let stake_new = units(&mut env, stake_ix(&market, &a.pubkey(), 500_000), &[&a]);
        let stream = units(&mut env, stream_rewards_ix(&market), &[]);
        later(&mut env, 3_600);
        let stake_again = units(&mut env, stake_ix(&market, &a.pubkey(), 500_000), &[&a]);
        later(&mut env, 3_600);
        let claim = units(&mut env, claim_ix(&market, &a.pubkey()), &[&a]);
        // Its token account closed, so the payout creates it.
        let account = pda::associated_token(&a.pubkey(), &market.token_mint, &market.token_program);
        env.svm
            .set_account(account, solana_account::Account::default())
            .unwrap();
        later(&mut env, 3_600);
        let claim_creating = units(&mut env, claim_ix(&market, &a.pubkey()), &[&a]);
        later(&mut env, 3_600);
        let unstake_part = units(&mut env, unstake_ix(&market, &a.pubkey(), 1), &[&a]);
        let unstake_all = units(&mut env, unstake_ix(&market, &a.pubkey(), 999_999), &[&a]);
        println!(
            "{kind}: open_staking {open} CU; stake creating the position {stake_new}, into it \
             {stake_again}; stream_rewards {stream}; claim {claim}, creating the token account \
             {claim_creating}; unstake {unstake_part}, closing the position {unstake_all}"
        );
        let staking = stake_new.max(stake_again);
        let withdrawing = claim.max(claim_creating).max(unstake_part).max(unstake_all);
        assert!(open <= OPEN_STAKING, "{kind}: open_staking used {open}");
        assert!(staking <= STAKE, "{kind}: stake used {staking}");
        assert!(
            withdrawing <= WITHDRAW,
            "{kind}: claim or unstake used {withdrawing}"
        );
        assert!(
            stream <= STREAM_REWARDS,
            "{kind}: stream_rewards used {stream}"
        );
        worst = [
            worst[0].max(open),
            worst[1].max(staking),
            worst[2].max(withdrawing),
            worst[3].max(stream),
        ];
    }
    println!(
        "worst: open_staking {}, stake {}, claim or unstake {}, stream_rewards {}",
        worst[0], worst[1], worst[2], worst[3]
    );
}
