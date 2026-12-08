//! `settle`: once the sale has closed, pays the money vault's whole balance to the proceeds
//! owner's associated token account and the token vault's whole balance to the seeder's, and
//! marks the market settled for good (docs/spec/single-use-amm.md, "The fixed-price sale").
//! Anyone may call it, once; it can pay only to the two owners the creation parameters named.

use anchor_lang::prelude::*;
use anchor_spl::token_interface::TokenInterface;

use crate::errors::StrategyError;
use crate::state::{Market, AUTHORITY_SEED};
use crate::token::{associated_token, mint_decimals, token_balance, transfer_checked};

#[derive(Accounts)]
pub struct Settle<'info> {
    #[account(mut)]
    pub market_state: Account<'info, Market>,
    /// CHECK: the vault authority PDA, which signs the payouts.
    #[account(seeds = [AUTHORITY_SEED, market_state.key().as_ref()], bump = market_state.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    /// CHECK: matched against the market.
    #[account(mut)]
    pub vault_0: UncheckedAccount<'info>,
    /// CHECK: matched against the market.
    #[account(mut)]
    pub vault_1: UncheckedAccount<'info>,
    /// CHECK: matched against the market.
    pub mint_0: UncheckedAccount<'info>,
    /// CHECK: matched against the market.
    pub mint_1: UncheckedAccount<'info>,
    pub token_program_0: Interface<'info, TokenInterface>,
    pub token_program_1: Interface<'info, TokenInterface>,
    /// CHECK: the proceeds owner's associated token account for the money mint, checked by
    /// address; the token program checks it is one.
    #[account(mut)]
    pub proceeds_account: UncheckedAccount<'info>,
    /// CHECK: the seeder's associated token account for the token mint, checked by address;
    /// the token program checks it is one.
    #[account(mut)]
    pub unsold_account: UncheckedAccount<'info>,
}

pub fn settle_sale(ctx: Context<Settle>) -> Result<()> {
    let accounts = &ctx.accounts;
    let market = &accounts.market_state;
    require!(market.seeded, StrategyError::NotSeeded);
    require!(!market.settled, StrategyError::SaleClosed);
    let now = Clock::get()?.unix_timestamp;
    require!(now >= market.params.closes_at, StrategyError::SaleOpen);

    let vaults = [&accounts.vault_0, &accounts.vault_1];
    let mints = [&accounts.mint_0, &accounts.mint_1];
    let token_programs = [&accounts.token_program_0, &accounts.token_program_1];
    for side in 0..2 {
        require_keys_eq!(
            vaults[side].key(),
            market.vaults[side],
            StrategyError::WrongAccount
        );
        require_keys_eq!(
            mints[side].key(),
            market.mints[side],
            StrategyError::WrongAccount
        );
        require_keys_eq!(
            token_programs[side].key(),
            market.token_programs[side],
            StrategyError::WrongAccount
        );
    }
    let token = market.params.token_index as usize;
    let money = 1 - token;
    let mut destinations = [&accounts.proceeds_account, &accounts.proceeds_account];
    destinations[token] = &accounts.unsold_account;
    let owners = {
        let mut owners = [market.params.proceeds_owner; 2];
        owners[token] = market.params.seeder;
        owners
    };
    for side in [money, token] {
        let expected = associated_token(
            &owners[side],
            &market.mints[side],
            &market.token_programs[side],
        );
        require_keys_eq!(
            destinations[side].key(),
            expected,
            StrategyError::WrongAccount
        );
    }

    let market_key = market.key();
    let bump = [market.authority_bump];
    let seeds: &[&[u8]] = &[AUTHORITY_SEED, market_key.as_ref(), &bump];
    for side in [money, token] {
        // The vault's whole balance, donations included, so nothing is left behind.
        let balance = token_balance(&vaults[side].to_account_info())?;
        if balance == 0 {
            continue;
        }
        transfer_checked(
            &token_programs[side].to_account_info(),
            &vaults[side].to_account_info(),
            &mints[side].to_account_info(),
            &destinations[side].to_account_info(),
            &accounts.authority.to_account_info(),
            balance,
            mint_decimals(&mints[side].to_account_info())?,
            &[seeds],
        )?;
    }
    let market = &mut ctx.accounts.market_state;
    market.reserves = [0, 0];
    market.settled = true;
    Ok(())
}
