//! The one validation of a seed request (docs/spec/tax-amm.md, "The seed"), which
//! `pipeline_seed_liquidity` runs before it creates anything and `pipeline_check_seed`
//! runs at a launch, so the two answer alike (Pipeline's strategy guide, section 9).
//!
//! It refuses everything a graduation would refuse that the request, the two mints and
//! their token programs already decide: the amounts and the data, every creation rule, the
//! mint rules, the seed's rules on each mint's levers, a contained token (which only its
//! home market's `seed` action can seed), a side seeded with nothing, and a tax
//! recipient that is one of the market's addresses known before the market exists
//! ([`crate::params::fixed_addresses`]). What only exists at graduation it can't see: the
//! seeder and its escrows, the payer's SOL, the market's own address (a seeder seeds a pair
//! of mints once) and the addresses derived from it, which `pipeline_seed_liquidity` checks
//! after it ([`crate::params::own_addresses`]).
//!
//! Nothing it checks on a mint can turn from accepted to refused between a launch and its
//! graduation: Token-2022 adds no extension to a mint that exists and never sets an
//! authority that is none again, and the one transfer hook a market accepts with an
//! authority, the containment hook's, can only be cleared.

use anchor_lang::prelude::*;
use anchor_spl::token_interface::TokenInterface;

use crate::errors::StrategyError;
use crate::instructions::{check_mint, side_may_be_empty};
use crate::interface::SeedRequest;
use crate::params::{check_wallets, fixed_addresses, InitParams};

/// What a seed request validated: its creation parameters, with the seeder the caller
/// gave, and its two amounts.
pub(crate) struct ValidSeed {
    pub params: InitParams,
    pub amounts: [u64; 2],
}

/// Refuses a seed request a graduation would refuse on `mints` and their `token_programs`,
/// in the order `pipeline_seed_liquidity` meets the rules. `seeder` replaces the one in the
/// data: at graduation the calling program's PDA, which signs; at a launch, which has no
/// seeder yet, `None`, checked as any signer, since a signer is never the default key, the
/// one seeder the creation rules refuse.
pub(crate) fn validate_seed_request(
    request: &SeedRequest,
    mints: [&UncheckedAccount; 2],
    token_programs: [&Interface<TokenInterface>; 2],
    seeder: Option<Pubkey>,
) -> Result<ValidSeed> {
    let [amount_0, amount_1] = request.amounts[..] else {
        return err!(StrategyError::BadSeedAmounts);
    };
    let params =
        InitParams::try_from_slice(&request.data).map_err(|_| StrategyError::BadInitData)?;
    let params = InitParams {
        seeder: seeder.unwrap_or(crate::ID),
        ..params
    };

    let keys = mints.map(|mint| mint.key());
    require_keys_neq!(keys[0], keys[1], StrategyError::EqualMints);
    for i in 0..2 {
        check_mint(mints[i], token_programs[i])?;
    }
    params.validate(&keys)?;
    check_wallets(&params.recipients, &fixed_addresses(&keys))?;

    let amounts = [amount_0, amount_1];
    for i in 0..2 {
        // The seed's own rules on each mint's levers (`crate::mint_levers`).
        let data = mints[i].try_borrow_data()?;
        crate::mint_levers::check_transfer_hook(mints[i].key, &data)
            .and_then(|()| crate::mint_levers::check_not_contained(&data))
            .and_then(|()| crate::mint_levers::check_authorities(mints[i].key, &data))
            .map_err(|refusal| {
                msg!(
                    "Mint {} keeps a lever a market refuses at its seed",
                    mints[i].key
                );
                error!(refusal)
            })?;
        // The mint rules allow no transfer fee, so what arrives is what is sent.
        require!(
            amounts[i] > 0 || side_may_be_empty(params.virtual_side, params.virtual_reserve, i),
            StrategyError::ZeroSeed
        );
    }
    Ok(ValidSeed { params, amounts })
}
