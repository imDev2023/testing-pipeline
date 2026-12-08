//! `claim` and `unstake { amount }`: a staker takes out its rewards, or part or all of its
//! stake with all its rewards (docs/spec/pool4-for-solana.md, "Claim and unstake"). Both
//! bring the stream up to date and settle the position first, and pay a token account the
//! staker owns: its associated token account, created at the staker's expense if missing, or
//! any other account of the token it names (review finding S002 of #326). A position that
//! unstakes everything is closed and its rent returned; when the last stake leaves, the
//! pool's settlement dust returns to the stream (`POOL4-65`). No lockup and no cooldown
//! (`POOL4-64`), and nothing read of the market's status (review finding S007).

use anchor_lang::prelude::*;
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token_interface::{Mint, TokenInterface};

use crate::config::STREAM_SECONDS;
use crate::errors::StrategyError;
use crate::events::{Claimed, Unstaked};
use crate::stake_accounts::{
    check_authority, check_pool, check_position, pay_staker, StakerPayout,
};
use crate::stake_state::{is_stake_pool, is_stake_position, StakePool, StakePosition};
use crate::staking::Payout;
use crate::state::{is_market_state, MarketState};

/// The order is part of `metadata.json`'s `claim` and `unstake` actions; keep them in step.
/// The token's transfer-hook accounts follow these.
#[derive(Accounts)]
pub struct WithdrawStake<'info> {
    /// The position's owner; pays for its token account if it is missing.
    #[account(mut)]
    pub staker: Signer<'info>,
    #[account(constraint = is_market_state(&market_state.to_account_info()) @ StrategyError::NotAMarket)]
    pub market_state: AccountLoader<'info, MarketState>,
    #[account(mut, constraint = is_stake_pool(&stake_pool.to_account_info()) @ StrategyError::WrongAccount)]
    pub stake_pool: AccountLoader<'info, StakePool>,
    /// The staker's position, checked against the market and the staker.
    #[account(mut, constraint = is_stake_position(&position.to_account_info()) @ StrategyError::WrongAccount)]
    pub position: AccountLoader<'info, StakePosition>,
    /// CHECK: compared with the stake pool's stake vault.
    #[account(mut)]
    pub stake_vault: UncheckedAccount<'info>,
    /// A token account of the token the staker owns: its associated token account, created if
    /// missing, or any other it names.
    /// CHECK: checked by `stake_accounts::pay_staker`.
    #[account(mut)]
    pub staker_token: UncheckedAccount<'info>,
    #[account(mint::token_program = token_program)]
    pub token_mint: Box<InterfaceAccount<'info, Mint>>,
    /// CHECK: compared with the vault authority from the stored bump.
    pub vault_authority: UncheckedAccount<'info>,
    pub token_program: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

pub fn handle_claim<'info>(ctx: Context<'info, WithdrawStake<'info>>) -> Result<()> {
    let paid = withdraw(&ctx, None)?;
    emit!(Claimed {
        market_state: ctx.accounts.market_state.key(),
        owner: ctx.accounts.staker.key(),
        rewards: paid.rewards,
        claimed: paid.stream.claimed,
    });
    Ok(())
}

pub fn handle_unstake<'info>(ctx: Context<'info, WithdrawStake<'info>>, amount: u64) -> Result<()> {
    let paid = withdraw(&ctx, Some(amount))?;
    let closed = paid.stake.staked == 0;
    if closed {
        close_position(&ctx.accounts.position, &ctx.accounts.staker)?;
    }
    emit!(Unstaked {
        market_state: ctx.accounts.market_state.key(),
        owner: ctx.accounts.staker.key(),
        amount: paid.principal,
        rewards: paid.rewards,
        position_staked: paid.stake.staked,
        closed,
        staked: paid.stream.staked,
    });
    Ok(())
}

/// Brings the stream up to date, settles the position, computes the payout (`unstake`'s when
/// `amount` is given, `claim`'s otherwise), pays it and writes the pool and the position.
fn withdraw<'info>(
    ctx: &Context<'info, WithdrawStake<'info>>,
    amount: Option<u64>,
) -> Result<Payout> {
    let accounts = &ctx.accounts;
    let market_state = accounts.market_state.key();
    let staker = accounts.staker.key();
    let now = Clock::get()?.unix_timestamp;

    let (payout, authority_bump) = {
        let state = accounts.market_state.load()?;
        let pool = accounts.stake_pool.load()?;
        let authority_bump = check_pool(
            &state,
            &market_state,
            &pool,
            &accounts.stake_vault.key(),
            &accounts.token_mint.key(),
        )?;
        check_authority(
            &market_state,
            authority_bump,
            &accounts.vault_authority.key(),
        )?;
        let position = accounts.position.load()?;
        check_position(&position, &market_state, &staker)?;
        let stream = pool.stream();
        let payout = match amount {
            Some(amount) => stream.unstake(position.stake(), amount, now, STREAM_SECONDS),
            None => stream.claim(position.stake(), now),
        }
        .map_err(|refusal| error!(StrategyError::from(refusal)))?;
        (payout, authority_bump)
    };

    let total = payout
        .principal
        .checked_add(payout.rewards)
        .ok_or(StrategyError::Overflow)?;
    pay_staker(
        StakerPayout {
            staker: &accounts.staker.to_account_info(),
            market_state: &market_state,
            stake_vault: &accounts.stake_vault.to_account_info(),
            staker_token: &accounts.staker_token.to_account_info(),
            mint: &accounts.token_mint.to_account_info(),
            vault_authority: &accounts.vault_authority.to_account_info(),
            token_program: &accounts.token_program.to_account_info(),
            associated_token_program: &accounts.associated_token_program.to_account_info(),
            system_program: &accounts.system_program.to_account_info(),
            hook_accounts: ctx.remaining_accounts,
        },
        total,
        accounts.token_mint.decimals,
        authority_bump,
    )?;

    let mut pool = accounts.stake_pool.load_mut()?;
    pool.set_stream(&payout.stream);
    if amount.is_some() && payout.stake.staked == 0 {
        // The count is only informational, so it never refuses the exit that closes a
        // position (review finding S017).
        let positions = pool.positions().saturating_sub(1);
        pool.set_positions(positions);
    }
    accounts.position.load_mut()?.set_stake(&payout.stake);
    Ok(payout)
}

/// Closes an emptied position: its lamports go to the staker and the account returns to the
/// system program with no data, so the same address can be created again by a later stake.
fn close_position<'info>(
    position: &AccountLoader<'info, StakePosition>,
    staker: &Signer<'info>,
) -> Result<()> {
    let position = position.to_account_info();
    let staker = staker.to_account_info();
    let lamports = position.lamports();
    **staker.try_borrow_mut_lamports()? = staker
        .lamports()
        .checked_add(lamports)
        .ok_or(StrategyError::Overflow)?;
    **position.try_borrow_mut_lamports()? = 0;
    position.assign(&System::id());
    position.resize(0)?;
    Ok(())
}
