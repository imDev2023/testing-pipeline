//! `pipeline_check_seed`: Pipeline's read-only companion of `pipeline_seed_liquidity`,
//! which a launchpad calls when a token launches, to learn whether graduating into a tax
//! market with that `SeedRequest` and those mints would be accepted (docs/spec/tax-amm.md,
//! "The seed"; Pipeline's strategy guide, section 9). Pipeline's launch curve refuses to
//! launch into a target whose check refuses, with the check's error.
//!
//! It answers with the seed's own validation ([`validate_seed_request`]), which
//! `pipeline_seed_liquidity` runs first, so the two agree on everything a launch can know.
//! It reads the two mints and writes nothing; no account signs.

use anchor_lang::prelude::*;
use anchor_spl::token_interface::TokenInterface;

use crate::interface::SeedRequest;
use crate::seed_request::validate_seed_request;

/// Pipeline's `check_seed_accounts`: the two mints with their token programs, in the order
/// `pipeline_seed_liquidity` gets them, every one read-only. Accounts after them are
/// ignored.
#[derive(Accounts)]
pub struct CheckSeed<'info> {
    /// CHECK: checked against the mint rules, as `pipeline_seed_liquidity` checks it.
    pub mint_0: UncheckedAccount<'info>,
    pub token_program_0: Interface<'info, TokenInterface>,
    /// CHECK: checked as `mint_0` is.
    pub mint_1: UncheckedAccount<'info>,
    pub token_program_1: Interface<'info, TokenInterface>,
}

pub fn check_seed(ctx: Context<CheckSeed>, request: SeedRequest) -> Result<()> {
    let accounts = &ctx.accounts;
    validate_seed_request(
        &request,
        [&accounts.mint_0, &accounts.mint_1],
        [&accounts.token_program_0, &accounts.token_program_1],
        None,
    )?;
    Ok(())
}
