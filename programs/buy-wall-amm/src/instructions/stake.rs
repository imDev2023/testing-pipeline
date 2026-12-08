//! `stake { amount }`: a holder stakes the market's token in its stake pool
//! (docs/spec/pool4-for-solana.md, "Staking"). The stream is brought up to date, the staker's
//! position created if missing (at the staker's expense, returned when it empties) or settled,
//! and what arrives in the stake vault is added to the position and to the pool.

use anchor_lang::prelude::*;
use anchor_spl::token_interface::{Mint, TokenInterface};

use crate::config::{STAKE_POSITION_SIZE, STREAM_SECONDS};
use crate::errors::StrategyError;
use crate::events::Staked;
use crate::stake_accounts::{check_open, check_pool, check_position};
use crate::stake_state::{
    is_stake_pool, is_stake_position, position_in, position_in_mut, StakePool,
    STAKE_LAYOUT_VERSION, STAKE_POSITION_DISCRIMINATOR, STAKE_POSITION_SEED,
};
use crate::staking::Stake;
use crate::state::{is_market_state, MarketState};
use crate::token::{transfer_measured, Transfer};
use crate::vaults::create_pda_account;

/// The order is part of `metadata.json`'s `stake` action; keep them in step. The token's
/// transfer-hook accounts follow these.
#[derive(Accounts)]
pub struct StakeTokens<'info> {
    /// Signs the transfer in and pays for a new position.
    #[account(mut)]
    pub staker: Signer<'info>,
    #[account(constraint = is_market_state(&market_state.to_account_info()) @ StrategyError::NotAMarket)]
    pub market_state: AccountLoader<'info, MarketState>,
    #[account(mut, constraint = is_stake_pool(&stake_pool.to_account_info()) @ StrategyError::WrongAccount)]
    pub stake_pool: AccountLoader<'info, StakePool>,
    /// The staker's position, the PDA `["stake", market_state, staker]`, created if missing.
    /// CHECK: otherwise checked against the market and the staker.
    #[account(mut)]
    pub position: UncheckedAccount<'info>,
    /// The token account the stake comes from: the staker's own, or one it is a delegate of,
    /// since the stake is credited to the signer's position either way (review finding S026).
    /// CHECK: the token program checks its mint and the staker's authority over it.
    #[account(mut)]
    pub staker_token: UncheckedAccount<'info>,
    /// CHECK: compared with the stake pool's stake vault.
    #[account(mut)]
    pub stake_vault: UncheckedAccount<'info>,
    #[account(mint::token_program = token_program)]
    pub token_mint: Box<InterfaceAccount<'info, Mint>>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

pub fn handle_stake<'info>(ctx: Context<'info, StakeTokens<'info>>, amount: u64) -> Result<()> {
    let accounts = &ctx.accounts;
    let market_state = accounts.market_state.key();
    let staker = accounts.staker.key();
    require!(amount > 0, StrategyError::ZeroAmount);
    {
        let state = accounts.market_state.load()?;
        let pool = accounts.stake_pool.load()?;
        check_open(&state)?;
        check_pool(
            &state,
            &market_state,
            &pool,
            &accounts.stake_vault.key(),
            &accounts.token_mint.key(),
        )?;
    }

    let position_info = accounts.position.to_account_info();
    let created = *position_info.owner != crate::ID;
    if created {
        require_keys_eq!(
            *position_info.owner,
            System::id(),
            StrategyError::WrongAccount
        );
        let (address, bump) = Pubkey::find_program_address(
            &[STAKE_POSITION_SEED, market_state.as_ref(), staker.as_ref()],
            &crate::ID,
        );
        require_keys_eq!(position_info.key(), address, StrategyError::WrongAccount);
        create_pda_account(
            &accounts.staker.to_account_info(),
            &position_info,
            STAKE_POSITION_SIZE,
            &crate::ID,
            &accounts.system_program.to_account_info(),
            &[
                STAKE_POSITION_SEED,
                market_state.as_ref(),
                staker.as_ref(),
                &[bump],
            ],
        )?;
        let mut data = position_info.try_borrow_mut_data()?;
        data.get_mut(..8)
            .ok_or(StrategyError::WrongAccount)?
            .copy_from_slice(STAKE_POSITION_DISCRIMINATOR);
        let position = position_in_mut(&mut data)?;
        position.layout_version = STAKE_LAYOUT_VERSION;
        position.bump = bump;
        position.market_state = market_state;
        position.owner = staker;
        position.set_stake_time(Clock::get()?.unix_timestamp);
    } else {
        require!(
            is_stake_position(&position_info),
            StrategyError::WrongAccount
        );
        let data = position_info.try_borrow_data()?;
        check_position(position_in(&data)?, &market_state, &staker)?;
    }

    let arrived = transfer_measured(
        Transfer {
            token_program: &accounts.token_program.to_account_info(),
            from: &accounts.staker_token.to_account_info(),
            mint: &accounts.token_mint.to_account_info(),
            to: &accounts.stake_vault.to_account_info(),
            authority: &accounts.staker.to_account_info(),
            hook_accounts: ctx.remaining_accounts,
        },
        amount,
        accounts.token_mint.decimals,
    )?;

    let now = Clock::get()?.unix_timestamp;
    let mut pool = accounts.stake_pool.load_mut()?;
    let mut data = position_info.try_borrow_mut_data()?;
    let position = position_in_mut(&mut data)?;
    let held: Stake = position.stake();
    let (stream, stake) = pool
        .stream()
        .stake(held, arrived, now, STREAM_SECONDS)
        .map_err(|refusal| error!(StrategyError::from(refusal)))?;
    pool.set_stream(&stream);
    position.set_stake(&stake);
    if created {
        let positions = pool
            .positions()
            .checked_add(1)
            .ok_or(StrategyError::Overflow)?;
        pool.set_positions(positions);
    }
    emit!(Staked {
        market_state,
        owner: staker,
        amount: arrived,
        position_staked: stake.staked,
        staked: stream.staked,
    });
    Ok(())
}
