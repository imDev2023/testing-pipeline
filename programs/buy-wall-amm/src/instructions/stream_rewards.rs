//! `stream_rewards`: the permissionless keeper job that moves a market's reward share into
//! its stake pool's stream (docs/spec/pool4-for-solana.md, "Where the rewards come from",
//! `POOL4-62`). It runs only for a market whose rewards recipient is its own stake pool, in
//! place of `pay_rewards`: all of `rewards_owed` moves from the token vault into the stake
//! vault, counts in the market's lifetime rewards paid, and joins what the stream has not
//! released, which then streams over a window mixing what was left of the stream's window
//! and `STREAM_SECONDS` by their amounts (`POOL4-63`, review finding S005 of #326). No tip, and nobody signs
//! but whoever pays the transaction fee.

use anchor_lang::prelude::*;
use anchor_spl::token_interface::{Mint, TokenInterface};

use crate::config::STREAM_SECONDS;
use crate::errors::StrategyError;
use crate::events::RewardsStreamed;
use crate::stake_accounts::{check_open, check_pool};
use crate::stake_state::{is_stake_pool, StakePool};
use crate::state::{check_vault_accounts, is_market_state, MarketState, VaultSide, AUTHORITY_SEED};
use crate::token::{transfer_measured_signed, Transfer};

/// The order is part of `metadata.json`'s `stream_rewards` action; keep them in step. The
/// token's transfer-hook accounts follow these.
#[derive(Accounts)]
pub struct StreamRewards<'info> {
    #[account(mut, constraint = is_market_state(&market_state.to_account_info()) @ StrategyError::NotAMarket)]
    pub market_state: AccountLoader<'info, MarketState>,
    #[account(mut, constraint = is_stake_pool(&stake_pool.to_account_info()) @ StrategyError::WrongAccount)]
    pub stake_pool: AccountLoader<'info, StakePool>,
    /// CHECK: compared with the market state's token vault.
    #[account(mut)]
    pub token_vault: UncheckedAccount<'info>,
    /// CHECK: compared with the stake pool's stake vault.
    #[account(mut)]
    pub stake_vault: UncheckedAccount<'info>,
    #[account(mint::token_program = token_program)]
    pub token_mint: Box<InterfaceAccount<'info, Mint>>,
    /// CHECK: compared with the vault authority from the stored bump.
    pub vault_authority: UncheckedAccount<'info>,
    pub token_program: Interface<'info, TokenInterface>,
}

pub fn handle_stream_rewards<'info>(ctx: Context<'info, StreamRewards<'info>>) -> Result<()> {
    let accounts = &ctx.accounts;
    let market_state = accounts.market_state.key();
    let stake_pool = accounts.stake_pool.key();
    let (owed, amount, authority_bump) = {
        let state = accounts.market_state.load()?;
        let authority_bump = check_vault_accounts(
            &state,
            &market_state,
            VaultSide::Token,
            &accounts.token_vault.key(),
            &accounts.token_mint.key(),
            &accounts.vault_authority.key(),
        )?;
        let pool = accounts.stake_pool.load()?;
        check_open(&state)?;
        check_pool(
            &state,
            &market_state,
            &pool,
            &accounts.stake_vault.key(),
            &accounts.token_mint.key(),
        )?;
        require_keys_eq!(
            state.rewards_recipient,
            stake_pool,
            StrategyError::RewardsNotStaked
        );
        let (owed, amount) = state
            .owed()
            .pay_rewards(&stake_pool)
            .map_err(|refusal| error!(StrategyError::from(refusal)))?;
        (owed, amount, authority_bump)
    };

    let bump = [authority_bump];
    let authority_seeds: &[&[u8]] = &[AUTHORITY_SEED, market_state.as_ref(), &bump];
    let arrived = transfer_measured_signed(
        Transfer {
            token_program: &accounts.token_program.to_account_info(),
            from: &accounts.token_vault.to_account_info(),
            mint: &accounts.token_mint.to_account_info(),
            to: &accounts.stake_vault.to_account_info(),
            authority: &accounts.vault_authority.to_account_info(),
            hook_accounts: ctx.remaining_accounts,
        },
        amount,
        accounts.token_mint.decimals,
        &[authority_seeds],
    )?;

    let now = Clock::get()?.unix_timestamp;
    accounts.market_state.load_mut()?.set_owed(&owed);
    let mut pool = accounts.stake_pool.load_mut()?;
    let stream = pool
        .stream()
        .add(arrived, now, STREAM_SECONDS)
        .map_err(|refusal| error!(StrategyError::from(refusal)))?;
    pool.set_stream(&stream);
    emit!(RewardsStreamed {
        market_state,
        amount: arrived,
        unreleased: stream.unreleased,
        stream_end: stream.end,
        rewards_paid: owed.rewards_paid,
    });
    Ok(())
}
