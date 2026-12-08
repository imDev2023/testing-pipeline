// @file-only allowlisted
//! `allow` and `disallow`: the list authority adds a wallet to the market's list and removes
//! it (docs/spec/single-use-amm.md, "The allowlisted market"). The list only ever gates buys.

use anchor_lang::prelude::*;

use crate::errors::StrategyError;
use crate::state::{Listed, Market, LISTED_SEED};

#[derive(Accounts)]
#[instruction(wallet: Pubkey)]
pub struct Allow<'info> {
    /// The market's list authority, who pays the entry's rent.
    #[account(mut)]
    pub list_authority: Signer<'info>,
    pub market_state: Account<'info, Market>,
    #[account(
        init,
        payer = list_authority,
        space = Listed::SPACE,
        seeds = [LISTED_SEED, market_state.key().as_ref(), wallet.as_ref()],
        bump,
    )]
    pub listed: Account<'info, Listed>,
    pub system_program: Program<'info, System>,
}

pub fn allow_wallet(ctx: Context<Allow>, wallet: Pubkey) -> Result<()> {
    require_keys_eq!(
        ctx.accounts.list_authority.key(),
        ctx.accounts.market_state.params.list_authority,
        StrategyError::NotListAuthority
    );
    let listed = &mut ctx.accounts.listed;
    listed.market = ctx.accounts.market_state.key();
    listed.wallet = wallet;
    Ok(())
}

#[derive(Accounts)]
#[instruction(wallet: Pubkey)]
pub struct Disallow<'info> {
    /// The market's list authority, who gets the entry's rent back.
    #[account(mut)]
    pub list_authority: Signer<'info>,
    pub market_state: Account<'info, Market>,
    #[account(
        mut,
        close = list_authority,
        seeds = [LISTED_SEED, market_state.key().as_ref(), wallet.as_ref()],
        bump,
    )]
    pub listed: Account<'info, Listed>,
}

pub fn disallow_wallet(ctx: Context<Disallow>, _wallet: Pubkey) -> Result<()> {
    require_keys_eq!(
        ctx.accounts.list_authority.key(),
        ctx.accounts.market_state.params.list_authority,
        StrategyError::NotListAuthority
    );
    Ok(())
}
