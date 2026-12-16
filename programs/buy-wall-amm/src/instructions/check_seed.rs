//! `pipeline_check_seed`: Pipeline's read-only companion of `pipeline_seed_liquidity`, which
//! a launchpad calls when a token launches, to learn whether graduating into a buy wall
//! market with that `SeedRequest` and those mints would be accepted (docs/spec/pool4-for-solana.md,
//! "The seed"; Pipeline's strategy guide, section 9). Pipeline's launch curve refuses to
//! launch into a target whose check refuses, with the check's error.
//!
//! It answers with the seed's own validation ([`validate_seed_request`]), which
//! `pipeline_seed_liquidity` runs first, on its four accounts under the same constraints
//! `pipeline_seed_liquidity` puts on its mints and token programs, so the two agree on
//! everything a launch can know. It reads the two mints and writes nothing; no account
//! signs.

use anchor_lang::prelude::*;
use anchor_spl::token::{spl_token::native_mint, Token};
use anchor_spl::token_interface::{Mint, TokenInterface};

use super::init_market::is_wrapped_sol;
use crate::errors::StrategyError;
use crate::interface::SeedRequest;
use crate::seed_request::validate_seed_request;

/// Pipeline's `check_seed_accounts`: the two mints with their token programs, in the order
/// `pipeline_seed_liquidity` gets them (the token, then wrapped SOL), every one read-only and
/// checked as `pipeline_seed_liquidity` checks its own. Accounts after them are ignored.
#[derive(Accounts)]
pub struct CheckSeed<'info> {
    /// The token, index 0.
    #[account(
        mint::token_program = token_program_0,
        constraint = !is_wrapped_sol(&mint_0.key()) @ StrategyError::SameMint,
    )]
    pub mint_0: Box<InterfaceAccount<'info, Mint>>,
    /// The token's program, SPL Token or Token-2022.
    pub token_program_0: Interface<'info, TokenInterface>,
    /// Wrapped SOL, index 1.
    #[account(address = native_mint::ID @ StrategyError::WrongAccount, mint::token_program = token_program_1)]
    pub mint_1: Box<InterfaceAccount<'info, Mint>>,
    /// SPL Token, wrapped SOL's program.
    pub token_program_1: Program<'info, Token>,
}

pub fn handle_check_seed(ctx: Context<CheckSeed>, request: SeedRequest) -> Result<()> {
    validate_seed_request(&request, &ctx.accounts.mint_0, None)?;
    Ok(())
}
