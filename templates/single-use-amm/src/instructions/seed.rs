//! `seed`: puts in the market's liquidity, once, signed by the seeder its creation parameters
//! name, who also names the hash of the terms they agreed to (docs/spec/single-use-amm.md,
//! "What every rule set shares"). Nothing can take the liquidity out afterwards.

use anchor_lang::prelude::*;
use anchor_spl::token_interface::TokenInterface;

use crate::errors::StrategyError;
use crate::rules;
use crate::state::{terms_hash, Market};
use crate::token::{
    check_authorities, is_frozen, mint_decimals, mint_supply, token_balance, transfer_checked,
};

#[derive(Accounts)]
pub struct Seed<'info> {
    pub seeder: Signer<'info>,
    #[account(mut)]
    pub market_state: Account<'info, Market>,
    /// CHECK: the seeder's token account for mint 0; the token program checks it and the
    /// seeder's authority.
    #[account(mut)]
    pub seeder_account_0: UncheckedAccount<'info>,
    /// CHECK: the seeder's token account for mint 1; the token program checks it and the
    /// seeder's authority.
    #[account(mut)]
    pub seeder_account_1: UncheckedAccount<'info>,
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
}

pub fn seed_market(
    ctx: Context<Seed>,
    amount_0: u64,
    amount_1: u64,
    expected_terms: [u8; 32],
) -> Result<()> {
    let accounts = &ctx.accounts;
    let market = &accounts.market_state;
    require_keys_eq!(
        accounts.seeder.key(),
        market.params.seeder,
        StrategyError::NotSeeder
    );
    require!(!market.seeded, StrategyError::AlreadySeeded);
    let now = Clock::get()?.unix_timestamp;
    rules::check_seed(&market.params, now)?;
    require!(
        terms_hash(market.mints, market.params)? == expected_terms,
        StrategyError::TermsMismatch
    );
    let amounts = [amount_0, amount_1];
    let token = market.params.token_index as usize;
    // @only time-gated allowlisted
    // Constant product prices from both sides, so both must be put in.
    require!(amount_0 > 0 && amount_1 > 0, StrategyError::BadSeed);
    // @end
    // @only fixed-price-sale
    // The sale's seed is the tokens for sale only: the money side starts empty and fills from
    // buys.
    require!(
        amounts[token] > 0 && amounts[1 - token] == 0,
        StrategyError::BadSeed
    );
    // @end

    let sources = [&accounts.seeder_account_0, &accounts.seeder_account_1];
    let vaults = [&accounts.vault_0, &accounts.vault_1];
    let mints = [&accounts.mint_0, &accounts.mint_1];
    let token_programs = [&accounts.token_program_0, &accounts.token_program_1];
    let mut arrived = [0u64; 2];
    for side in 0..2 {
        require_keys_eq!(vaults[side].key(), market.vaults[side], StrategyError::WrongAccount);
        require_keys_eq!(mints[side].key(), market.mints[side], StrategyError::WrongAccount);
        require_keys_eq!(
            token_programs[side].key(),
            market.token_programs[side],
            StrategyError::WrongAccount
        );
        check_authorities(&mints[side].to_account_info())?;
        // A freeze authority may have frozen a vault before it was revoked, which no one could
        // ever thaw: such a market could never take that mint in.
        require!(
            !is_frozen(&vaults[side].to_account_info())?,
            StrategyError::VaultFrozen
        );
        if amounts[side] == 0 {
            continue;
        }
        // Credit what arrived, so earlier donations to the vaults stay out of the reserves.
        let before = token_balance(&vaults[side].to_account_info())?;
        transfer_checked(
            &token_programs[side].to_account_info(),
            &sources[side].to_account_info(),
            &mints[side].to_account_info(),
            &vaults[side].to_account_info(),
            &accounts.seeder.to_account_info(),
            amounts[side],
            mint_decimals(&mints[side].to_account_info())?,
            &[],
        )?;
        arrived[side] = token_balance(&vaults[side].to_account_info())?
            .checked_sub(before)
            .ok_or(StrategyError::Overflow)?;
    }
    // The token vault must now hold the token's whole supply, which `check_authorities` has
    // just made final: nobody can mint more. So every token outside the market was bought from
    // it, and no supply kept back can be sold into the locked liquidity (on a fixed-price sale,
    // into the money its buyers can take back). Creation refuses a quote mint as the token,
    // whose authorities the seed would not check.
    require!(
        token_balance(&vaults[token].to_account_info())?
            == mint_supply(&mints[token].to_account_info())?,
        StrategyError::BadSeed
    );
    let market = &mut ctx.accounts.market_state;
    market.reserves = arrived;
    market.seeded = true;
    market.seeded_at = now;
    Ok(())
}
