//! The read-only instructions: `pipeline_market_info`, `pipeline_resolve_accounts` and
//! `pipeline_quote`. Quotes and account resolution run in simulation, where nothing signs and
//! the trader accounts may be placeholders, so they read only the market state, the clock and
//! the accounts this program listed.

use anchor_lang::prelude::*;
use anchor_lang::solana_program::program::set_return_data;
use pipeline_strategy_interface as psi;

use crate::errors::StrategyError;
use crate::pricing;
use crate::rules;
use crate::state::{Market, AUTHORITY_SEED};

#[derive(Accounts)]
pub struct MarketInfoAccounts<'info> {
    /// `Account<Market>` checks the account is owned by this program and is a market: anyone
    /// can call the router's `register_existing_market` on any account this program owns.
    pub market_state: Account<'info, Market>,
}

/// Reports the market's mints, vaults and exact-in only. No fee mint is declared (`BAR-44`).
pub fn market_info(ctx: Context<MarketInfoAccounts>) -> Result<()> {
    let market = &ctx.accounts.market_state;
    let info = psi::MarketInfo {
        mints: vec![market.mints[0].to_bytes(), market.mints[1].to_bytes()],
        vaults: vec![market.vaults[0].to_bytes(), market.vaults[1].to_bytes()],
        supports_exact_out: pricing::SUPPORTS_EXACT_OUT,
    };
    set_return_data(&crate::borsh_encode(&info)?);
    Ok(())
}

/// The router's ten fixed trade accounts, for quotes and account resolution. Only the market
/// state is read; in simulation the others may be placeholders.
#[derive(Accounts)]
pub struct ReadTrade<'info> {
    /// CHECK: unused in reads.
    pub market_signer: UncheckedAccount<'info>,
    pub market_state: Account<'info, Market>,
    /// CHECK: unused in reads.
    pub trader: UncheckedAccount<'info>,
    /// CHECK: unused in reads.
    pub trader_input: UncheckedAccount<'info>,
    /// CHECK: unused in reads.
    pub trader_output: UncheckedAccount<'info>,
    /// CHECK: unused in reads.
    pub input_vault: UncheckedAccount<'info>,
    /// CHECK: unused in reads.
    pub input_mint: UncheckedAccount<'info>,
    /// CHECK: unused in reads.
    pub output_mint: UncheckedAccount<'info>,
    /// CHECK: unused in reads.
    pub input_token_program: UncheckedAccount<'info>,
    /// CHECK: unused in reads.
    pub output_token_program: UncheckedAccount<'info>,
}

/// Lists the output vault and the vault authority, and on an allowlisted market, for a buy while the list holds, the
/// trader's list entry.
pub fn resolve_accounts(ctx: Context<ReadTrade>, request: psi::ResolveRequest) -> Result<()> {
    let market = &ctx.accounts.market_state;
    let (_, output) = Market::sides(&request.trade)?;
    let authority = Pubkey::create_program_address(
        &[
            AUTHORITY_SEED,
            market.key().as_ref(),
            &[market.authority_bump],
        ],
        &crate::ID,
    )
    .map_err(|_| StrategyError::WrongAccount)?;
    #[allow(unused_mut)]
    let mut accounts = vec![
        psi::AccountRef {
            address: market.vaults[output].to_bytes(),
            writable: true,
        },
        psi::AccountRef {
            address: authority.to_bytes(),
            writable: false,
        },
    ];
    let result = psi::ResolveResult {
        accounts,
        complete: true,
    };
    set_return_data(&crate::borsh_encode(&result)?);
    Ok(())
}

/// Prices a trade as the swap would at this moment, refusing what the rules refuse.
pub fn quote(ctx: Context<ReadTrade>, request: psi::TradeRequest) -> Result<()> {
    let market = &ctx.accounts.market_state;
    let (_, output) = Market::sides(&request)?;
    let now = Clock::get()?.unix_timestamp;
    rules::check_trade(
        &market.params,
        market.seeded_at,
        market.settled,
        market.is_buy(output),
        now,
    )?;
    let quote = pricing::quote(market, &request)?;
    set_return_data(&crate::borsh_encode(&quote)?);
    Ok(())
}
