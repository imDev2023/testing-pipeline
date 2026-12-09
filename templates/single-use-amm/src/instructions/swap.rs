//! `pipeline_swap`: settles a trade. The router has just moved the trader's input into the
//! input vault; this checks the rules, pays the output and refunds any unused input.
//!
//! Remaining accounts, as `pipeline_resolve_accounts` lists them: the output vault, the vault
//! authority, and on an allowlisted market, for a buy while the list holds, the trader's list
//! entry.

use anchor_lang::prelude::*;
use anchor_spl::token_interface::{Mint, TokenInterface};
use pipeline_strategy_interface as psi;

use crate::errors::StrategyError;
use crate::pricing;
use crate::rules;
use crate::state::{Market, AUTHORITY_SEED};
use crate::token::{token_balance, transfer_checked};

/// The router's ten fixed trade accounts, as passed to `pipeline_swap`.
#[derive(Accounts)]
pub struct SwapAccounts<'info> {
    /// The router's market PDA; compared with the market's `market_signer`.
    pub market_signer: Signer<'info>,
    #[account(mut)]
    pub market_state: Account<'info, Market>,
    /// CHECK: the trader's wallet, for identity only: the rules read it. It never signs here.
    pub trader: UncheckedAccount<'info>,
    /// CHECK: receives refunds; the token program checks it.
    #[account(mut)]
    pub trader_input: UncheckedAccount<'info>,
    /// CHECK: receives the output; the token program checks it.
    #[account(mut)]
    pub trader_output: UncheckedAccount<'info>,
    /// CHECK: compared with the market's vault for the input mint.
    #[account(mut)]
    pub input_vault: UncheckedAccount<'info>,
    pub input_mint: InterfaceAccount<'info, Mint>,
    pub output_mint: InterfaceAccount<'info, Mint>,
    pub input_token_program: Interface<'info, TokenInterface>,
    pub output_token_program: Interface<'info, TokenInterface>,
}

pub fn swap<'info>(ctx: Context<'info, SwapAccounts<'info>>, request: psi::SwapRequest) -> Result<()> {
    let market = &ctx.accounts.market_state;
    // Only this market's router market may trade it, so every trade pays Pipeline's fee and
    // appears in Pipeline's events (ADR 0001).
    require_keys_eq!(
        ctx.accounts.market_signer.key(),
        market.market_signer,
        StrategyError::NotPipeline
    );
    require!(market.seeded, StrategyError::NotSeeded);
    let trade = &request.trade;
    let (input, output) = Market::sides(trade)?;
    require_keys_eq!(
        ctx.accounts.input_vault.key(),
        market.vaults[input],
        StrategyError::WrongAccount
    );
    require_keys_eq!(
        ctx.accounts.input_mint.key(),
        market.mints[input],
        StrategyError::WrongAccount
    );
    require_keys_eq!(
        ctx.accounts.output_mint.key(),
        market.mints[output],
        StrategyError::WrongAccount
    );
    // The router checks each mint's owner against its token program; checked here too, so the
    // program's own accounts never rest on another program's checks.
    require_keys_eq!(
        ctx.accounts.input_token_program.key(),
        market.token_programs[input],
        StrategyError::WrongAccount
    );
    require_keys_eq!(
        ctx.accounts.output_token_program.key(),
        market.token_programs[output],
        StrategyError::WrongAccount
    );
    // The output vault paying itself would keep the tokens while the reserve fell, moving the
    // price for the input alone.
    require_keys_neq!(
        ctx.accounts.trader_output.key(),
        market.vaults[output],
        StrategyError::WrongAccount
    );
    let output_vault = ctx
        .remaining_accounts
        .first()
        .ok_or(StrategyError::WrongAccount)?;
    require_keys_eq!(
        output_vault.key(),
        market.vaults[output],
        StrategyError::WrongAccount
    );
    let market_key = market.key();
    let bump = [market.authority_bump];
    let seeds: &[&[u8]] = &[AUTHORITY_SEED, market_key.as_ref(), &bump];
    let authority = ctx
        .remaining_accounts
        .get(1)
        .ok_or(StrategyError::WrongAccount)?;
    let expected_authority = Pubkey::create_program_address(seeds, &crate::ID)
        .map_err(|_| StrategyError::WrongAccount)?;
    require_keys_eq!(
        authority.key(),
        expected_authority,
        StrategyError::WrongAccount
    );

    let now = Clock::get()?.unix_timestamp;
    // @only allowlisted
    let listed = crate::instructions::read::is_listed(
        ctx.remaining_accounts.get(2),
        &market_key,
        &ctx.accounts.trader.key(),
    );
    // @end
    rules::check_trade(
        &market.params,
        market.seeded_at,
        // @only fixed-price-sale
        market.settled,
        // @end
        // @only allowlisted
        listed,
        // @end
        market.is_buy(output),
        now,
    )?;

    // Credit what actually arrived in the vault beyond the recorded reserve, capped at what
    // the router sent in this call, so tokens sent to the vault earlier never count as input.
    let reserve_in = market.reserves[input];
    let vault_balance = token_balance(&ctx.accounts.input_vault.to_account_info())?;
    let credited = psi::credited_input(vault_balance, reserve_in, request.amount_sent);

    // Price with the same function as `pipeline_quote`, so quotes and swaps agree.
    let priced = psi::TradeRequest {
        amount: credited,
        ..trade.clone()
    };
    let quote = pricing::quote(market, &priced)?;
    require!(
        quote.amount_in <= credited,
        StrategyError::InsufficientInput
    );
    let refund = credited - quote.amount_in;

    if refund > 0 {
        transfer_checked(
            &ctx.accounts.input_token_program.to_account_info(),
            &ctx.accounts.input_vault.to_account_info(),
            &ctx.accounts.input_mint.to_account_info(),
            &ctx.accounts.trader_input.to_account_info(),
            authority,
            refund,
            ctx.accounts.input_mint.decimals,
            &[seeds],
        )?;
    }
    if quote.amount_out > 0 {
        transfer_checked(
            &ctx.accounts.output_token_program.to_account_info(),
            output_vault,
            &ctx.accounts.output_mint.to_account_info(),
            &ctx.accounts.trader_output.to_account_info(),
            authority,
            quote.amount_out,
            ctx.accounts.output_mint.decimals,
            &[seeds],
        )?;
    }

    // Move the reserves by exactly what the trade took in and paid out, never by vault
    // balances, so donations stay out of the price.
    let market = &mut ctx.accounts.market_state;
    market.reserves[input] = market.reserves[input]
        .checked_add(quote.amount_in)
        .ok_or(StrategyError::Overflow)?;
    market.reserves[output] = market.reserves[output]
        .checked_sub(quote.amount_out)
        .ok_or(StrategyError::InsufficientLiquidity)?;
    Ok(())
}
