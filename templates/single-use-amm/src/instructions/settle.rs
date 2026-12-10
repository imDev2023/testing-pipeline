// @file-only fixed-price-sale
//! `settle`: once the sale has closed, pays one vault's whole balance to its owner's associated
//! token account, the money vault to the proceeds owner and the token vault to the seeder, and
//! marks the market settled for good (docs/spec/single-use-amm.md, "The fixed-price sale").
//! Anyone may call it, for either mint, as often as they like; it can pay only to the two
//! owners the creation parameters named, and creates their associated token accounts at the
//! caller's expense when they are missing, so nothing has to be prepared first; an account that
//! exists is paid as it is. Each mint is settled on its own, so a payout account that refuses
//! its mint (frozen by the mint's issuer, or requiring memos) never holds back the other.

use anchor_lang::prelude::*;
use anchor_spl::associated_token::{create_idempotent, AssociatedToken, Create};
use anchor_spl::token_interface::TokenInterface;

use crate::errors::StrategyError;
use crate::state::{Market, AUTHORITY_SEED};
use crate::token::{associated_token, mint_decimals, token_balance, transfer_checked};

/// The accounts are indexed by mint, as the vaults are: `owner_i` is the wallet mint `i`'s
/// vault is paid to, the seeder for the token sold and the proceeds owner for the money.
#[derive(Accounts)]
pub struct Settle<'info> {
    /// Anyone; pays the rent of a payout account that is missing.
    #[account(mut)]
    pub payer: Signer<'info>,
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
    /// The wallet paid mint 0's vault: the seeder or the proceeds owner.
    /// CHECK: matched against the market's creation parameters.
    pub owner_0: UncheckedAccount<'info>,
    /// Owner 0's associated token account for mint 0, created when missing.
    /// CHECK: checked by address; the associated token program creates it.
    #[account(mut)]
    pub payout_0: UncheckedAccount<'info>,
    /// The wallet paid mint 1's vault: the seeder or the proceeds owner.
    /// CHECK: matched against the market's creation parameters.
    pub owner_1: UncheckedAccount<'info>,
    /// Owner 1's associated token account for mint 1, created when missing.
    /// CHECK: checked by address; the associated token program creates it.
    #[account(mut)]
    pub payout_1: UncheckedAccount<'info>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

pub fn settle_sale(ctx: Context<Settle>, mint_index: u8) -> Result<()> {
    let accounts = &ctx.accounts;
    let market = &accounts.market_state;
    require!(mint_index <= 1, StrategyError::WrongAccount);
    require!(market.seeded, StrategyError::NotSeeded);
    let now = Clock::get()?.unix_timestamp;
    require!(now >= market.params.closes_at, StrategyError::SaleOpen);

    let vaults = [&accounts.vault_0, &accounts.vault_1];
    let mints = [&accounts.mint_0, &accounts.mint_1];
    let token_programs = [&accounts.token_program_0, &accounts.token_program_1];
    let owners = [&accounts.owner_0, &accounts.owner_1];
    let payouts = [&accounts.payout_0, &accounts.payout_1];
    let token = market.params.token_index as usize;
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
        let owner = if side == token {
            market.params.seeder
        } else {
            market.params.proceeds_owner
        };
        require_keys_eq!(owners[side].key(), owner, StrategyError::WrongAccount);
        let expected = associated_token(&owner, &market.mints[side], &market.token_programs[side]);
        require_keys_eq!(payouts[side].key(), expected, StrategyError::WrongAccount);
    }

    let market_key = market.key();
    let bump = [market.authority_bump];
    let seeds: &[&[u8]] = &[AUTHORITY_SEED, market_key.as_ref(), &bump];
    let side = mint_index as usize;
    // The vault's whole balance, donations included, so nothing is left behind.
    let balance = token_balance(&vaults[side].to_account_info())?;
    if balance > 0 {
        // Created only when missing, judged as no data whatever lamports it holds: an
        // existing account is paid as it is, so an owner who handed their account to another
        // key cannot make the associated token program refuse it and block the settle.
        if payouts[side].data_is_empty() {
            create_idempotent(CpiContext::new(
                accounts.associated_token_program.key(),
                Create {
                    payer: accounts.payer.to_account_info(),
                    associated_token: payouts[side].to_account_info(),
                    authority: owners[side].to_account_info(),
                    mint: mints[side].to_account_info(),
                    system_program: accounts.system_program.to_account_info(),
                    token_program: token_programs[side].to_account_info(),
                },
            ))?;
        }
        transfer_checked(
            &token_programs[side].to_account_info(),
            &vaults[side].to_account_info(),
            &mints[side].to_account_info(),
            &payouts[side].to_account_info(),
            &accounts.authority.to_account_info(),
            balance,
            mint_decimals(&mints[side].to_account_info())?,
            &[seeds],
        )?;
    }
    let market = &mut ctx.accounts.market_state;
    market.reserves[side] = 0;
    market.settled = true;
    Ok(())
}
