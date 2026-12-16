//! The one validation of a seed request (docs/spec/lending-pool.md, "Seeding"), which
//! `pipeline_seed_liquidity` runs before it creates anything and `pipeline_check_seed` runs at
//! a launch, so the two answer alike (Pipeline's strategy guide, section 9).
//!
//! Both instructions take the two mints with the same Anchor types (each mint unchecked, each
//! token program SPL Token or Token-2022), and this refuses everything else a graduation would
//! refuse that the request and the two mints already decide: the number of amounts, the data
//! and every creation rule on it, the two mints being one, the first deposit's rules on the
//! amounts offered (both above 0, enough for a share above the locked minimum), the lent mint
//! listed and owned by SPL Token, the mint rules on both mints and their token programs, and a
//! contained token. The amounts offered are what arrives, since the mint rules allow no
//! transfer fee.
//!
//! What exists only at graduation it can't see: the seeder and its escrows, the payer's SOL,
//! the market's own address and accounts, the LP recipient and its shares account, the
//! collateral mint and Kamino reserve a launchpad passes, and the reserve's own state, which the
//! seed refuses while it fails its check (a deprecated reserve, or a Kamino upgrade that changes
//! its layout) as the first deposit does.
//!
//! Between a launch and its graduation, what it checks on the request stays as it was, and the
//! first deposit's rules pass at graduation once they pass here, since a launchpad then offers at
//! least the amounts it asked about. What it checks on the mints holds while nobody holding an
//! authority over the token acts: a live transfer-hook authority could point the hook at the
//! containment hook, a live freeze authority could freeze an escrow, and Token-2022 adds only
//! metadata and group extensions, which the mint rules allow, to a mint that exists. Pipeline
//! UBC's tokens are its own, minted at the launch; this build, or a later one, must answer as
//! this one does for a launch it accepted, so an upgrade between a launch and its graduation
//! keeps every rule here.

use anchor_lang::prelude::*;
use anchor_spl::token_interface::TokenInterface;

use crate::errors::StrategyError;
use crate::instructions::init_market::{check_lent_mint, check_other_mint};
use crate::interface::SeedRequest;
use crate::params::InitParams;
use crate::shares::{self, Deposit};

/// What a seed request validated: its creation parameters, its two amounts by mint index, and
/// the first deposit they make.
pub(crate) struct ValidSeed {
    pub params: InitParams,
    pub amounts: [u64; 2],
    pub deposit: Deposit,
}

/// Refuses a seed request a graduation would refuse on `mints` with `token_programs`, in mint
/// index order, before anything else `pipeline_seed_liquidity` checks.
pub(crate) fn validate_seed_request(
    request: &SeedRequest,
    mints: [&UncheckedAccount; 2],
    token_programs: [&Interface<TokenInterface>; 2],
) -> Result<ValidSeed> {
    let [amount_0, amount_1] = request.amounts[..] else {
        return err!(StrategyError::BadSeedAmounts);
    };
    let params =
        InitParams::try_from_slice(&request.data).map_err(|_| StrategyError::BadInitData)?;
    params.validate()?;
    require_keys_neq!(mints[0].key(), mints[1].key(), StrategyError::EqualMints);
    let lent_index = params.lent_index as usize;
    let other_index = 1 - lent_index;
    let amounts = [amount_0, amount_1];
    let deposit = shares::first_deposit(amounts[other_index], amounts[lent_index])?;
    crate::config::lent_mint(&mints[lent_index].key()).ok_or(StrategyError::LentMintNotListed)?;
    check_lent_mint(mints[lent_index], token_programs[lent_index])?;
    check_other_mint(mints[other_index], token_programs[other_index])?;
    check_not_contained(mints[other_index])?;
    Ok(ValidSeed {
        params,
        amounts,
        deposit,
    })
}

/// Refuses a contained token, one whose transfer hook is the containment hook's
/// (`CONTAINMENT_HOOK_ID`): it moves only into or out of its tax AMM home market
/// (docs/spec/containment-hook.md), so a graduation's transfer into a lending AMM market could
/// never land, and is refused before it tries, as the tax AMM and the buy wall AMM refuse it
/// (`TAX-65`, `POOL4-75`). A token whose hook the containment hook has cleared is not
/// contained. Call it after the mint rules, which have read the mint.
fn check_not_contained(mint: &UncheckedAccount) -> Result<()> {
    let data = mint.try_borrow_data()?;
    // The transfer hook extension: its authority, then its program, 32 bytes each.
    let program = mint_rules::find_extension(&data, mint_rules::extension::TRANSFER_HOOK)
        .and_then(|hook| hook.get(32..64));
    require!(
        program != Some(crate::config::CONTAINMENT_HOOK_ID.as_ref()),
        StrategyError::ContainedMintNotSeeded
    );
    Ok(())
}
