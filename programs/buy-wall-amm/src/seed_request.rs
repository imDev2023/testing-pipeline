//! The one validation of a seed request (docs/spec/pool4-for-solana.md, "The seed"), which
//! `pipeline_seed_liquidity` runs before it creates anything and `pipeline_check_seed` runs
//! at a launch, so the two answer alike (Pipeline's strategy guide, section 9).
//!
//! Both instructions take the two mints with the same Anchor constraints (the token is no
//! wrapped SOL and belongs to its token program; mint 1 is SPL Token's wrapped SOL), and this
//! refuses everything else a graduation would refuse that the request and the token mint
//! already decide: the amounts and the data, every creation rule, the mint rules, the seed's
//! rules on the token's levers (its mint and freeze authorities and its transfer hook), a
//! contained token (which only its home market's `seed` action can seed), and the opening
//! rules on the amounts offered, which are what arrives since the mint rules allow no transfer
//! fee. What exists only at graduation it can't see: the seeder and its escrows, the payer's
//! SOL and the market's own address.
//!
//! Nothing it checks on the token can turn from accepted to refused between a launch and its
//! graduation: Token-2022 adds no extension to a mint that exists and never sets an authority
//! that is none again, and the one transfer hook the seed accepts with an authority, the
//! containment hook's, can only be cleared. Of the opening rules, the least SOL and the cap
//! floor's liquidity, which grow with both amounts, pass at graduation once they pass here,
//! since a launchpad offers then at least the amounts it asked about. Pipeline UBC's price
//! only rises between its check and its graduation, so a launch whose price is just under the
//! highest opening price (`MAX_OPENING_SQRT_PRICE`, 2^48 lamports a token unit, reached only
//! with a few tens of thousands of units) could pass here and open above it; no lower bound
//! can be crossed that way.

use anchor_lang::prelude::*;
use anchor_spl::token_interface::Mint;

use crate::errors::StrategyError;
use crate::instructions::init_market::check_token_mint;
use crate::instructions::seed::check_authorities_removed;
use crate::interface::SeedRequest;
use crate::params::InitParams;
use crate::state::{check_recipients_not_own, fixed_own_addresses};
use anchor_spl::token::spl_token::native_mint;

/// What a seed request validated: its creation parameters, with the seeder the caller gave,
/// and its two amounts, the token's then wrapped SOL's.
pub(crate) struct ValidSeed {
    pub params: InitParams,
    pub amounts: [u64; 2],
}

/// Refuses a seed request a graduation would refuse on `token_mint`, in the order
/// `pipeline_seed_liquidity` meets the rules. `seeder` replaces the one in the data: at
/// graduation the calling program's PDA, which signs; at a launch, which has no seeder yet,
/// `None`, checked as any signer, since a signer is never the default key, the one seeder
/// the creation rules refuse.
pub(crate) fn validate_seed_request(
    request: &SeedRequest,
    token_mint: &InterfaceAccount<Mint>,
    seeder: Option<Pubkey>,
) -> Result<ValidSeed> {
    let [token_amount, sol_amount] = request.amounts[..] else {
        return err!(StrategyError::BadSeedAmounts);
    };
    let params = InitParams {
        seeder: seeder.unwrap_or(crate::ID),
        ..InitParams::decode(&request.data)?
    };
    params.validate()?;
    // No recipient among the market's addresses that exist before it does (`POOL4-78`).
    check_recipients_not_own(
        &params.fee_recipient,
        &params.rewards_recipient,
        &fixed_own_addresses(&token_mint.key(), &native_mint::ID),
        false,
    )?;
    check_token_mint(&token_mint.to_account_info())?;
    check_authorities_removed(token_mint)?;
    check_not_contained(token_mint)?;
    crate::opening::open(
        token_amount,
        sol_amount,
        params.cap_floor_bps,
        params.cap_decay_bps,
    )
    .map_err(StrategyError::from)?;
    Ok(ValidSeed {
        params,
        amounts: [token_amount, sol_amount],
    })
}

/// Refuses a contained token, one whose transfer hook is the containment hook's and not yet
/// cleared (`POOL4-48` lets the `seed` action take it into its home market): such a token
/// moves only into or out of its home market, which is created through the router, bound
/// and then seeded with `seed` (docs/spec/containment-hook.md, "Launch in v1"), so a
/// graduation could never move it and is refused before it tries. The rule is the tax AMM's
/// own (`TAX-65`); [`check_authorities_removed`] runs first and leaves no other live hook.
fn check_not_contained(token_mint: &InterfaceAccount<Mint>) -> Result<()> {
    let info = token_mint.to_account_info();
    let data = info.try_borrow_data()?;
    tax_amm::mint_levers::check_not_contained(&data)
        .map_err(|_| error!(StrategyError::ContainedMintNotSeeded))
}
