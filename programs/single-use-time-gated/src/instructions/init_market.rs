//! `pipeline_init_market`: creates a market. The router calls it from `create_market`, which
//! anyone can call. The creator's own signature never reaches it, so it can't take tokens
//! from them; liquidity comes from `seed`, which the seeder signs directly.

use anchor_lang::prelude::*;
use anchor_spl::associated_token::{create_idempotent, AssociatedToken, Create};
use anchor_spl::token_interface::TokenInterface;

use crate::errors::StrategyError;
use crate::rules;
use crate::state::{InitParams, Market, AUTHORITY_SEED};
use crate::token::{associated_token, check_mint};

/// The router's four fixed accounts, then this program's own, in this order, which a market
/// creator's `create_market` passes after the router's.
#[derive(Accounts)]
pub struct InitMarket<'info> {
    /// The router's market PDA for this market state.
    pub market_signer: Signer<'info>,
    /// A fresh keypair the creator generated, which signs. The router passes its signature on
    /// only while the account is empty and unfunded, so nobody can occupy a market's address
    /// first.
    #[account(init, payer = payer, space = Market::SPACE)]
    pub market_state: Account<'info, Market>,
    /// A router PDA holding the SOL the creator allowed for setup. Rent comes from it; the
    /// router returns what is left to the creator.
    #[account(mut)]
    pub payer: Signer<'info>,
    pub system_program: Program<'info, System>,
    /// CHECK: checked against the mint rules by the handler, before any vault exists.
    pub mint_0: UncheckedAccount<'info>,
    /// CHECK: checked against the mint rules by the handler, before any vault exists.
    pub mint_1: UncheckedAccount<'info>,
    /// CHECK: the vault authority PDA, which owns both vaults; it holds no data.
    #[account(seeds = [AUTHORITY_SEED, market_state.key().as_ref()], bump)]
    pub authority: UncheckedAccount<'info>,
    /// CHECK: the authority's associated token account for mint 0, created by the handler.
    #[account(mut)]
    pub vault_0: UncheckedAccount<'info>,
    /// CHECK: the authority's associated token account for mint 1, created by the handler.
    #[account(mut)]
    pub vault_1: UncheckedAccount<'info>,
    pub token_program_0: Interface<'info, TokenInterface>,
    pub token_program_1: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
}

pub fn init_market(ctx: Context<InitMarket>, data: Vec<u8>) -> Result<()> {
    let params = InitParams::try_from_slice(&data).map_err(|_| StrategyError::BadInitData)?;
    let now = Clock::get()?.unix_timestamp;
    rules::check_params(&params, now)?;

    // Only the router can sign as this market state's market PDA, so only a router market can
    // create it, and only that market may ever swap it.
    let market_state = ctx.accounts.market_state.key();
    let market_signer = crate::pipeline_market_signer(&market_state);
    require_keys_eq!(
        ctx.accounts.market_signer.key(),
        market_signer,
        StrategyError::NotPipeline
    );

    let accounts = &ctx.accounts;
    let mints = [&accounts.mint_0, &accounts.mint_1];
    let token_programs = [&accounts.token_program_0, &accounts.token_program_1];
    let vaults = [&accounts.vault_0, &accounts.vault_1];
    require_keys_neq!(mints[0].key(), mints[1].key(), StrategyError::BadInitData);
    for side in 0..2 {
        require_keys_eq!(
            *mints[side].owner,
            token_programs[side].key(),
            StrategyError::MintNotAllowed
        );
        check_mint(&mints[side].to_account_info())?;
        let expected = associated_token(
            &accounts.authority.key(),
            &mints[side].key(),
            &token_programs[side].key(),
        );
        require_keys_eq!(vaults[side].key(), expected, StrategyError::WrongAccount);
        // Idempotent, as Pipeline's guide asks: a vault someone created beforehand is
        // accepted as it is.
        create_idempotent(CpiContext::new(
            accounts.associated_token_program.key(),
            Create {
                payer: accounts.payer.to_account_info(),
                associated_token: vaults[side].to_account_info(),
                authority: accounts.authority.to_account_info(),
                mint: mints[side].to_account_info(),
                system_program: accounts.system_program.to_account_info(),
                token_program: token_programs[side].to_account_info(),
            },
        ))?;
    }

    let mints = [mints[0].key(), mints[1].key()];
    let vaults = [vaults[0].key(), vaults[1].key()];
    let token_programs = [token_programs[0].key(), token_programs[1].key()];
    let market = &mut ctx.accounts.market_state;
    market.mints = mints;
    market.vaults = vaults;
    market.token_programs = token_programs;
    market.reserves = [0, 0];
    market.params = params;
    market.market_signer = market_signer;
    market.authority_bump = ctx.bumps.authority;
    market.seeded = false;
    market.created_at = now;
    Ok(())
}
