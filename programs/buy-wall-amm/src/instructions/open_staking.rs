//! `open_staking`: creates a market's stake pool and stake vault, paid by whoever calls it
//! (docs/spec/pool4-for-solana.md, "Staking", "Instructions"). Refused until the market is
//! seeded, for a market with no reward share, which has nothing to stream, for a market whose
//! rewards recipient is not yet the stake pool or that can earn no more reward share, which
//! would never feed it (review finding S006), and once the pool exists.

use anchor_lang::prelude::*;
use anchor_spl::token_interface::{Mint, TokenInterface};

use crate::config::STAKE_POOL_SIZE;
use crate::errors::StrategyError;
use crate::events::StakingOpened;
use crate::payouts::{reward_budget_left, RewardBudget};
use crate::stake_accounts::check_authority;
use crate::stake_state::{StakePool, STAKE_LAYOUT_VERSION, STAKE_POOL_SEED, STAKE_VAULT_SEED};
use crate::state::{is_market_state, MarketState, STATUS_OPEN};
use crate::vaults::{create_vault, VaultAccounts};

/// The order is part of `metadata.json`'s `open_staking` action; keep them in step.
#[derive(Accounts)]
pub struct OpenStaking<'info> {
    /// Anyone; pays the rent of the stake pool and the stake vault.
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(constraint = is_market_state(&market_state.to_account_info()) @ StrategyError::NotAMarket)]
    pub market_state: AccountLoader<'info, MarketState>,
    #[account(
        init,
        payer = payer,
        space = STAKE_POOL_SIZE,
        seeds = [STAKE_POOL_SEED, market_state.key().as_ref()],
        bump,
    )]
    pub stake_pool: AccountLoader<'info, StakePool>,
    /// The stake vault, the PDA `["stake_vault", market_state]`, owned by the vault authority.
    /// CHECK: created by the handler as a token account (`vaults.rs`).
    #[account(mut, seeds = [STAKE_VAULT_SEED, market_state.key().as_ref()], bump)]
    pub stake_vault: UncheckedAccount<'info>,
    #[account(mint::token_program = token_program)]
    pub token_mint: Box<InterfaceAccount<'info, Mint>>,
    /// CHECK: compared with the vault authority from the stored bump.
    pub vault_authority: UncheckedAccount<'info>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

pub fn handle_open_staking(ctx: Context<OpenStaking>) -> Result<()> {
    let accounts = &ctx.accounts;
    let market_state = accounts.market_state.key();
    {
        let state = accounts.market_state.load()?;
        require!(state.status == STATUS_OPEN, StrategyError::MarketNotOpen);
        require!(state.reward_share_bps() > 0, StrategyError::NoRewardShare);
        // Staking opens only where it will be fed: the rewards recipient has handed its role
        // to the stake pool, for good, and the market can still earn a reward share (review
        // finding S006, `POOL4-62`). A budget that runs out later is the market's natural end.
        require_keys_eq!(
            state.rewards_recipient,
            accounts.stake_pool.key(),
            StrategyError::RewardsNotStaked
        );
        require!(
            reward_budget_left(RewardBudget {
                rewards_owed: state.rewards_owed(),
                retired_rewardable: state.retired_rewardable(),
                cap_fall_unmatched: state.cap_fall_unmatched(),
                cap: state.cap(),
                cap_floor: state.cap_floor(),
                cap_decay_per_day: state.cap_decay_per_day(),
                reward_share_bps: state.reward_share_bps(),
            }) > 0,
            StrategyError::NoRewardBudget
        );
        require_keys_eq!(
            accounts.token_mint.key(),
            state.token_mint,
            StrategyError::WrongAccount
        );
        check_authority(
            &market_state,
            state.authority_bump,
            &accounts.vault_authority.key(),
        )?;
    }

    let vault_bump = ctx.bumps.stake_vault;
    create_vault(
        VaultAccounts {
            payer: &accounts.payer.to_account_info(),
            vault: &accounts.stake_vault.to_account_info(),
            mint: &accounts.token_mint.to_account_info(),
            authority: &accounts.vault_authority.to_account_info(),
            token_program: &accounts.token_program.to_account_info(),
            system_program: &accounts.system_program.to_account_info(),
        },
        &[STAKE_VAULT_SEED, market_state.as_ref(), &[vault_bump]],
    )?;

    let now = Clock::get()?.unix_timestamp;
    let mut pool = accounts.stake_pool.load_init()?;
    pool.layout_version = STAKE_LAYOUT_VERSION;
    pool.bump = ctx.bumps.stake_pool;
    pool.stake_vault_bump = vault_bump;
    pool.market_state = market_state;
    pool.token_mint = accounts.token_mint.key();
    pool.stake_vault = accounts.stake_vault.key();
    pool.set_stream_time(now);
    pool.set_stream_end(now);
    pool.set_open_time(now);
    drop(pool);
    emit!(StakingOpened {
        market_state,
        stake_pool: accounts.stake_pool.key(),
        stake_vault: accounts.stake_vault.key(),
        open_time: now,
    });
    Ok(())
}
