//! The creation parameters and every rule on them (docs/spec/tax-amm.md, "Creation
//! parameters"). Every policy value that is not a build-time constant (`crate::config`) is
//! one of these, chosen per market and kept in its market state.

use anchor_lang::prelude::*;

use crate::config::{MAX_RECIPIENTS, MAX_TAX_BPS};
use crate::errors::StrategyError;

/// The native SOL mints of SPL Token and Token-2022: tokens that can't be burned.
pub const NATIVE_MINTS: [Pubkey; 2] = [
    pubkey!("So11111111111111111111111111111111111111112"),
    pubkey!("9pan9bMn5HatX4EJdBwg9VgCa7Uz5HL8N1m5D3NdXejP"),
];

/// `create_market`'s `init_data`: these fields, Borsh-encoded in this order.
///
/// `metadata.json`'s `init.args` lists the same fields, with the arrays flattened into
/// `recipient_0` to `recipient_3` and `share_0` to `share_3`, because metadata arguments
/// have no arrays; a fixed-size array encodes exactly as its elements one after another,
/// so both describe the same bytes.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct InitParams {
    /// The mint index (0 or 1) every tax is taken in, fixed for the market's life.
    pub tax_side: u8,
    pub buy_tax_bps: u16,
    pub sell_tax_bps: u16,
    pub buy_tax_min_bps: u16,
    pub buy_tax_max_bps: u16,
    pub sell_tax_min_bps: u16,
    pub sell_tax_max_bps: u16,
    /// May change the rates inside their ranges and the recipients; the default key means
    /// none, so the market's taxes and recipients never change.
    pub tax_authority: Pubkey,
    /// The only signer the seed action accepts.
    pub seeder: Pubkey,
    /// Owner wallets; used slots first, unused slots the default key.
    pub recipients: [Pubkey; MAX_RECIPIENTS],
    /// Each used slot's share in basis points of the creator's part, above 0; unused 0.
    pub shares: [u16; MAX_RECIPIENTS],
    /// The burn's share of the creator's part.
    pub burn_share_bps: u16,
    /// The mint index (0 or 1) whose reserve the virtual reserve adds to in pricing.
    pub virtual_side: u8,
    /// 0 for none.
    pub virtual_reserve: u64,
}

impl InitParams {
    /// Checks every rule on the parameters of a market trading `mints`, in index order.
    pub fn validate(&self, mints: &[Pubkey; 2]) -> core::result::Result<(), StrategyError> {
        if self.tax_side > 1 {
            return Err(StrategyError::BadTaxSide);
        }
        if self.virtual_side > 1 {
            return Err(StrategyError::BadVirtualSide);
        }
        check_rates(
            [self.buy_tax_bps, self.sell_tax_bps],
            [
                [self.buy_tax_min_bps, self.buy_tax_max_bps],
                [self.sell_tax_min_bps, self.sell_tax_max_bps],
            ],
        )?;
        if self.seeder == Pubkey::default() {
            return Err(StrategyError::NoSeeder);
        }
        check_split(
            &self.recipients,
            &self.shares,
            self.burn_share_bps,
            &mints[self.tax_side as usize],
        )
    }
}

/// Whether a rate (or a range's end) is inside the cap, `MAX_TAX_BPS`: the one place this
/// rule is written, for the rules below and for the pricing, which re-checks it.
pub fn within_cap(bps: u16) -> bool {
    bps <= MAX_TAX_BPS
}

/// Whether the shares and the burn share sum to exactly 10,000, the whole of the creator's
/// part of the tax (each is in basis points of it): the one place this rule is written,
/// for the rules below and for the split, which re-checks it.
pub fn shares_are_whole(shares: &[u16; MAX_RECIPIENTS], burn_share_bps: u16) -> bool {
    let total: u32 = shares.iter().map(|&share| share as u32).sum::<u32>() + burn_share_bps as u32;
    total as u64 == pipeline_strategy_interface::BPS_DENOMINATOR
}

/// The rules on the buy and sell tax (`rates`, in that order), each inside its `[min, max]`
/// range, every range inside `[0, MAX_TAX_BPS]`: checked at creation and by `set_taxes`,
/// so no sequence of calls can take a rate past its range or the cap.
pub fn check_rates(
    rates: [u16; 2],
    ranges: [[u16; 2]; 2],
) -> core::result::Result<(), StrategyError> {
    for (rate, [min, max]) in rates.into_iter().zip(ranges) {
        if !within_cap(max) {
            return Err(StrategyError::TaxAboveCap);
        }
        if min > max {
            return Err(StrategyError::RangeInverted);
        }
        if rate < min || rate > max {
            return Err(StrategyError::RateOutsideRange);
        }
    }
    Ok(())
}

/// The rules on the tax recipients, their shares and the burn share of a market whose tax
/// is taken in `tax_mint`: checked at creation and by `set_recipients`, which follows the
/// rules of creation exactly.
pub fn check_split(
    recipients: &[Pubkey; MAX_RECIPIENTS],
    shares: &[u16; MAX_RECIPIENTS],
    burn_share_bps: u16,
    tax_mint: &Pubkey,
) -> core::result::Result<(), StrategyError> {
    let used = used_slots(recipients);
    if used == 0 {
        return Err(StrategyError::NoRecipient);
    }
    if recipients[used..]
        .iter()
        .any(|recipient| *recipient != Pubkey::default())
    {
        return Err(StrategyError::RecipientsOutOfOrder);
    }
    if shares[..used].contains(&0) {
        return Err(StrategyError::ZeroShare);
    }
    if shares[used..].iter().any(|&share| share != 0) {
        return Err(StrategyError::ShareWithoutRecipient);
    }
    if !shares_are_whole(shares, burn_share_bps) {
        return Err(StrategyError::SharesNotWhole);
    }
    if burn_share_bps > 0 && NATIVE_MINTS.contains(tax_mint) {
        return Err(StrategyError::BurnOnNativeSol);
    }
    Ok(())
}

/// The market's own addresses and the programs it runs on: its market state, vault
/// authority, vaults and market signer, then its [`fixed_addresses`]. None of them can
/// ever move a token out of its associated token account, so none can be a tax recipient
/// ([`check_wallets`]).
pub fn own_addresses(
    market_state: &Pubkey,
    vault_authority: &Pubkey,
    mints: &[Pubkey; 2],
    vaults: &[Pubkey; 2],
    market_signer: &Pubkey,
) -> [Pubkey; 13] {
    let fixed = fixed_addresses(mints);
    [
        *market_state,
        *vault_authority,
        vaults[0],
        vaults[1],
        fixed[0],
        fixed[1],
        fixed[2],
        fixed[3],
        *market_signer,
        fixed[4],
        fixed[5],
        fixed[6],
        fixed[7],
    ]
}

/// The [`own_addresses`] a market on `mints` has whatever its address: its mints, this
/// program, the router, the token programs, and the containment hook
/// (`crate::config::CONTAINMENT_HOOK_ID`), the one hook program a market's mint may run,
/// which never moves a token it holds. `pipeline_check_seed` checks a launch's recipients
/// against these, before the market's address exists (`crate::seed_request`).
pub fn fixed_addresses(mints: &[Pubkey; 2]) -> [Pubkey; 8] {
    [
        mints[0],
        mints[1],
        crate::ID,
        Pubkey::new_from_array(pipeline_strategy_interface::PIPELINE_PROGRAM_ID),
        anchor_spl::token::ID,
        anchor_spl::token_2022::ID,
        anchor_spl::associated_token::ID,
        crate::config::CONTAINMENT_HOOK_ID,
    ]
}

/// Refuses a used recipient slot that names one of `own` ([`own_addresses`]), where tax
/// would be stuck for good while its payout event reads as paid (hardening finding H024,
/// #67). Checked at creation and by `set_recipients`, beside [`check_split`].
pub fn check_wallets(
    recipients: &[Pubkey; MAX_RECIPIENTS],
    own: &[Pubkey],
) -> core::result::Result<(), StrategyError> {
    if recipients[..used_slots(recipients)]
        .iter()
        .any(|recipient| own.contains(recipient))
    {
        return Err(StrategyError::NotAWallet);
    }
    Ok(())
}

/// How many recipient slots are used: the leading slots that name a wallet.
pub fn used_slots(recipients: &[Pubkey; MAX_RECIPIENTS]) -> usize {
    recipients
        .iter()
        .take_while(|recipient| **recipient != Pubkey::default())
        .count()
}

// Kani proof of the rule on rates (`cargo kani`, docs/toolchain.md), which creation and
// `set_taxes` both apply; the property IDs are docs/security/tax-amm/maths-properties.md's.
// The rule on shares has no harness: `check_split`'s slices at a symbolic number of used
// slots did not finish in 30 minutes. The split itself refuses shares that are not whole for
// every tax (`split::proofs`), which is what P1 rests on, and the LiteSVM tests check the
// refusal at creation and in `set_recipients`.
#[cfg(kani)]
mod proofs {
    use super::*;

    /// T2 where rates are stored: for any rates and ranges, the rules accept them only
    /// with every range inside `[0, MAX_TAX_BPS]` and each rate inside its range, so no
    /// market state ever holds a rate above the cap, at creation or after `set_taxes`.
    #[kani::proof]
    #[kani::solver(cadical)]
    fn the_rules_accept_only_capped_rates() {
        let rates: [u16; 2] = kani::any();
        let ranges: [[u16; 2]; 2] = kani::any();
        if check_rates(rates, ranges).is_ok() {
            for (rate, [min, max]) in rates.into_iter().zip(ranges) {
                assert!(min <= rate && rate <= max && max <= MAX_TAX_BPS);
            }
        }
    }
}
