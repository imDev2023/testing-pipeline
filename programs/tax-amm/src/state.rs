//! The market state: one account per tax market, complete and final from the first build,
//! so later versions fill fields in and never move one (docs/spec/tax-amm.md, "Counters for
//! the containment hook").
//!
//! It is Borsh-encoded with only fixed-size fields, so every field sits at a fixed offset.
//! The containment hook reads the tax side and `tax_collected` straight from the account's
//! bytes, at the offsets in [`layout`], and `tests/layout.rs` pins every field's offset, so
//! the two programs cannot drift apart unnoticed.

use anchor_lang::prelude::*;

use crate::config::{MAX_RECIPIENTS, SUITE_TREASURY};
use crate::errors::StrategyError;
use crate::params::InitParams;

/// The newest market state layout version this build reads and writes, its byte after the
/// discriminator. Every instruction refuses a newer one (`NewerStateVersion`, H069).
pub const STATE_VERSION: u8 = SEEDED_MARKET_VERSION;
/// The version of a market created through the router, unchanged since the first build: the
/// one the containment hook reads, since a home market is always created through the router.
pub const ROUTER_MARKET_VERSION: u8 = 1;
/// The version of a market `pipeline_seed_liquidity` created, whose market state holds its
/// vaults ([`TaxMarket::vaults_held_by_state`], #409). Its layout is version 1's, but an
/// earlier build would sign for its vaults as the vault authority, which doesn't hold them, so
/// the newer version makes an earlier build refuse such a market outright, and the release
/// gate with it, rather than read it and fail at its first payout.
pub const SEEDED_MARKET_VERSION: u8 = 2;
// The newest version a build reads is at least every kind of market's.
const _: () =
    assert!(STATE_VERSION >= ROUTER_MARKET_VERSION && STATE_VERSION >= SEEDED_MARKET_VERSION);

/// Seeds of the vault authority PDA, `["authority", market_state]`, which owns both vaults of a
/// market created through the router ([`TaxMarket::vaults_held_by_state`]).
pub const AUTHORITY_SEED: &[u8] = b"authority";
/// Seeds of each vault PDA, `["vault", market_state, mint]`.
pub const VAULT_SEED: &[u8] = b"vault";
/// Seeds of the market state of a market a launchpad seeded through
/// `pipeline_seed_liquidity`, `["seeded", seeder, mint_0, mint_1]`.
pub const SEEDED_SEED: &[u8] = b"seeded";

/// What each tax slot is owed, by index: the tax recipients, then the burn, then the suite
/// share (docs/spec/tax-amm.md, "Payout").
pub const OWED_SLOTS: usize = MAX_RECIPIENTS + 2;
/// The burn's slot. Published in the IDL (`#[constant]`), where the demo script and Aviary
/// read which `distribute` slot burns.
#[constant]
pub const BURN_SLOT: u8 = MAX_RECIPIENTS as u8;
/// The suite share's slot. Published in the IDL (`#[constant]`), like [`BURN_SLOT`].
#[constant]
pub const SUITE_SLOT: u8 = MAX_RECIPIENTS as u8 + 1;

/// Room kept at the end of the account, all zeros, so a later version can add a field
/// without moving any and without reallocating existing markets. It was 64 bytes in the
/// first build; the pending rates took 12 of them in #67, and who holds the vaults 2 more in
/// #409, each without moving any field, so markets created before read all zeros there: no
/// pending change, and vaults the vault authority holds. The pending rates kept the version
/// byte; a market whose state holds its vaults is [`SEEDED_MARKET_VERSION`].
pub const RESERVED_LEN: usize = 50;

/// Byte offsets in the account, discriminator included. The containment hook reads these
/// directly; they never change.
pub mod layout {
    /// `tax_side`: one byte, the mint index (0 or 1) the market's tax is taken in.
    pub const TAX_SIDE: usize = 10;
    /// `tax_collected`: a little-endian u128, every tax taken so far, in the tax-side mint.
    pub const TAX_COLLECTED: usize = 460;
    /// The whole account.
    pub const LEN: usize = 596;
}

// The layout the containment hook reads is the account's real size, at compile time, so no
// build can disagree with it (hardening finding H041, #67; `tests/layout.rs` pins every
// field's offset and the discriminator).
const _: () = assert!(TaxMarket::SPACE == layout::LEN);
const _: () = assert!(layout::TAX_SIDE == TaxMarket::DISCRIMINATOR.len() + 2);
const _: () = assert!(layout::TAX_COLLECTED + 16 <= layout::LEN - RESERVED_LEN);

/// Where a market is in its life. New states are only ever added after the last.
#[derive(AnchorSerialize, AnchorDeserialize, InitSpace, Clone, Copy, Debug, PartialEq, Eq)]
pub enum MarketStatus {
    /// Created and not yet seeded: every quote and swap is refused.
    Created,
    /// Seeded: open for swaps through the router, for good.
    Open,
}

/// A tax market: the market state account the router records and passes to every call.
#[account]
#[derive(InitSpace, Debug)]
pub struct TaxMarket {
    /// [`ROUTER_MARKET_VERSION`] for a market created through the router,
    /// [`SEEDED_MARKET_VERSION`] for one `pipeline_seed_liquidity` created.
    pub version: u8,
    pub status: MarketStatus,
    /// The mint index (0 or 1) every tax is taken in; fixed at creation.
    pub tax_side: u8,
    /// The mint index (0 or 1) whose reserve `virtual_reserve` adds to; fixed at creation.
    pub virtual_side: u8,
    /// The bump of the vault authority PDA.
    pub authority_bump: u8,
    /// Set once the tax authority renounces, after which taxes and recipients never change.
    pub tax_authority_renounced: bool,
    /// The two mints, in the creator's order.
    pub mints: [Pubkey; 2],
    /// The vault for each mint, in the same order.
    pub vaults: [Pubkey; 2],
    /// The router's market PDA for this market state, the only caller allowed to swap.
    pub market_signer: Pubkey,
    pub buy_tax_bps: u16,
    pub sell_tax_bps: u16,
    pub buy_tax_min_bps: u16,
    pub buy_tax_max_bps: u16,
    pub sell_tax_min_bps: u16,
    pub sell_tax_max_bps: u16,
    /// The default key when the market has none.
    pub tax_authority: Pubkey,
    pub seeder: Pubkey,
    pub recipients: [Pubkey; MAX_RECIPIENTS],
    pub shares: [u16; MAX_RECIPIENTS],
    pub burn_share_bps: u16,
    pub virtual_reserve: u64,
    /// What the market owns in each vault, as far as pricing is concerned.
    pub reserves: [u64; 2],
    /// Tax booked to each slot and not yet paid out, in the tax-side mint (see
    /// [`OWED_SLOTS`]).
    pub owed: [u64; OWED_SLOTS],
    /// Counters for the containment hook, changed only by router swaps.
    pub tax_collected: u128,
    pub volume: [u128; 2],
    pub swap_count: u64,
    /// When the market was created.
    pub created_slot: u64,
    pub created_at: i64,
    /// The buy and sell tax `set_taxes` set, which apply from `pending_from_slot`
    /// ([`TaxMarket::rates_at`]; docs/spec/tax-amm.md, "Rates").
    pub pending_buy_tax_bps: u16,
    pub pending_sell_tax_bps: u16,
    /// The slot the pending rates apply from; 0 when no change is pending.
    pub pending_from_slot: u64,
    /// Set on a market `pipeline_seed_liquidity` created, whose market state, a PDA, holds
    /// both vaults and signs every transfer out of them, as a launchpad such as Pipeline
    /// UBC requires; clear on a market the router created, whose keypair market state can't
    /// sign, so the vault authority holds them ([`TaxMarket::vault_signer`]).
    pub vaults_held_by_state: bool,
    /// The bump of the seeded market state's PDA, `["seeded", seeder, mint_0, mint_1]`, when
    /// [`TaxMarket::vaults_held_by_state`]; 0 otherwise.
    pub state_bump: u8,
    pub reserved: [u8; RESERVED_LEN],
}

impl TaxMarket {
    /// The account's size, discriminator included.
    pub const SPACE: usize = TaxMarket::DISCRIMINATOR.len() + TaxMarket::INIT_SPACE;

    /// The creation parameters as they stand in the market state now.
    pub fn params(&self) -> InitParams {
        InitParams {
            tax_side: self.tax_side,
            buy_tax_bps: self.buy_tax_bps,
            sell_tax_bps: self.sell_tax_bps,
            buy_tax_min_bps: self.buy_tax_min_bps,
            buy_tax_max_bps: self.buy_tax_max_bps,
            sell_tax_min_bps: self.sell_tax_min_bps,
            sell_tax_max_bps: self.sell_tax_max_bps,
            tax_authority: self.tax_authority,
            seeder: self.seeder,
            recipients: self.recipients,
            shares: self.shares,
            burn_share_bps: self.burn_share_bps,
            virtual_side: self.virtual_side,
            virtual_reserve: self.virtual_reserve,
        }
    }

    /// Fails unless `signer` is the market's tax authority, the one key that may change its
    /// taxes and recipients (docs/spec/tax-amm.md, "Tax authority"). A market that renounced,
    /// or was created with the default key as its tax authority, refuses everyone for good.
    pub fn authorize_tax_authority(
        &self,
        signer: &Pubkey,
    ) -> core::result::Result<(), StrategyError> {
        if self.tax_authority_renounced {
            return Err(StrategyError::AlreadyRenounced);
        }
        if self.tax_authority == Pubkey::default() {
            return Err(StrategyError::NoTaxAuthority);
        }
        if *signer != self.tax_authority {
            return Err(StrategyError::NotTaxAuthority);
        }
        Ok(())
    }

    /// The buy and sell tax quotes and swaps apply at `slot`: the pending rates once `slot`
    /// reaches the slot they apply from, the market's rates before then.
    pub fn rates_at(&self, slot: u64) -> [u16; 2] {
        if self.pending_from_slot != 0 && slot >= self.pending_from_slot {
            [self.pending_buy_tax_bps, self.pending_sell_tax_bps]
        } else {
            [self.buy_tax_bps, self.sell_tax_bps]
        }
    }

    /// Makes due pending rates the market's rates, leaving nothing pending; a change not yet
    /// due stays pending. Every instruction that writes the rates or the pending ones does
    /// this first, so a due change is never lost and never undone at once.
    pub fn apply_due_rates(&mut self, slot: u64) {
        if self.pending_from_slot != 0 && slot >= self.pending_from_slot {
            [self.buy_tax_bps, self.sell_tax_bps] = self.rates_at(slot);
            self.clear_pending_rates();
        }
    }

    /// Cancels any pending change.
    pub fn clear_pending_rates(&mut self) {
        self.pending_buy_tax_bps = 0;
        self.pending_sell_tax_bps = 0;
        self.pending_from_slot = 0;
    }

    /// The fixed `[min, max]` range of the buy tax, then of the sell tax.
    pub fn tax_ranges(&self) -> [[u16; 2]; 2] {
        [
            [self.buy_tax_min_bps, self.buy_tax_max_bps],
            [self.sell_tax_min_bps, self.sell_tax_max_bps],
        ]
    }

    /// The input and output mint indexes of a trade from `input` to `output`, if it is one
    /// of the market's two directions. Every instruction that trades asks this, so there is
    /// one rule for a valid direction.
    pub fn direction(input: u8, output: u8) -> Option<(usize, usize)> {
        match (input, output) {
            (0, 1) => Some((0, 1)),
            (1, 0) => Some((1, 0)),
            _ => None,
        }
    }

    /// The wallet tax slot `slot` is paid to (docs/spec/tax-amm.md, "Payout"): its tax
    /// recipient for slots 0 to 3 (the default key when the slot is unused), none (the
    /// default key) for the burn, which is burned from the vault, and [`SUITE_TREASURY`]
    /// for the suite share; `None` for a slot number out of range.
    pub fn slot_wallet(&self, slot: usize) -> Option<Pubkey> {
        match slot {
            slot if slot == BURN_SLOT as usize => Some(Pubkey::default()),
            slot if slot == SUITE_SLOT as usize => Some(SUITE_TREASURY),
            recipient => self.recipients.get(recipient).copied(),
        }
    }

    /// The input and output vaults of a trade from mint index `input` to `output`.
    pub fn trade_vaults(&self, input: u8, output: u8) -> Option<(Pubkey, Pubkey)> {
        let (i, o) = Self::direction(input, output)?;
        Some((self.vaults[i], self.vaults[o]))
    }

    /// The addresses of this market and the programs it runs on, which can't be tax
    /// recipients ([`crate::params::own_addresses`]).
    pub fn own_addresses(&self, market_state: &Pubkey, vault_authority: &Pubkey) -> [Pubkey; 13] {
        crate::params::own_addresses(
            market_state,
            vault_authority,
            &self.mints,
            &self.vaults,
            &self.market_signer,
        )
    }
}

/// Who signs a transfer out of a market's vaults, and with what seeds: the market state
/// itself when it holds them, otherwise the vault authority ([`TaxMarket::vaults_held_by_state`]).
pub struct VaultSigner {
    /// The account that holds the vaults.
    pub key: Pubkey,
    seeds: VaultSignerSeeds,
}

enum VaultSignerSeeds {
    Authority {
        market_state: Pubkey,
        bump: [u8; 1],
    },
    State {
        seeder: Pubkey,
        mints: [Pubkey; 2],
        bump: [u8; 1],
    },
}

impl VaultSigner {
    /// The PDA seeds that sign as [`VaultSigner::key`].
    pub fn seeds(&self) -> Vec<&[u8]> {
        self.seeds.seeds()
    }

    /// The one of `accounts` that is [`VaultSigner::key`], to pass as the transfer's
    /// authority, so the account that signs and the seeds it signs with are chosen together.
    pub fn account<'info>(&self, accounts: [&AccountInfo<'info>; 2]) -> Option<AccountInfo<'info>> {
        accounts
            .into_iter()
            .find(|account| *account.key == self.key)
            .cloned()
    }
}

impl VaultSignerSeeds {
    fn seeds(&self) -> Vec<&[u8]> {
        match self {
            VaultSignerSeeds::Authority { market_state, bump } => {
                vec![AUTHORITY_SEED, market_state.as_ref(), bump]
            }
            VaultSignerSeeds::State {
                seeder,
                mints,
                bump,
            } => vec![
                SEEDED_SEED,
                seeder.as_ref(),
                mints[0].as_ref(),
                mints[1].as_ref(),
                bump,
            ],
        }
    }
}

impl TaxMarket {
    /// Who signs for this market's vaults, `market_state` being its address: the market state
    /// itself when it holds them, which its stored seeder, mints and bump must derive
    /// exactly, otherwise the vault authority from its stored bump. `None` when the stored
    /// seeds make no such address. The one place that decides it, for `pipeline_swap` and
    /// `distribute`; one derivation either way.
    pub fn vault_signer(&self, market_state: &Pubkey) -> Option<VaultSigner> {
        let seeds = if self.vaults_held_by_state {
            VaultSignerSeeds::State {
                seeder: self.seeder,
                mints: self.mints,
                bump: [self.state_bump],
            }
        } else {
            VaultSignerSeeds::Authority {
                market_state: *market_state,
                bump: [self.authority_bump],
            }
        };
        let key = Pubkey::create_program_address(&seeds.seeds(), &crate::ID).ok()?;
        if self.vaults_held_by_state && key != *market_state {
            return None;
        }
        Some(VaultSigner { key, seeds })
    }

    /// [`TaxMarket::vault_signer`] for the market whose state is `state`, and the one of
    /// `state` and `authority` that signs, after checking `authority` is the market's vault
    /// authority. Every client passes the vault authority, whoever holds the vaults, so the
    /// accounts are the same for every tax market; a router-created market's vault signer is
    /// its vault authority, so it derives it once. Signing with the wrong account would fail in
    /// the token program anyway; checking here names the mistake (`WrongAccount`).
    pub fn checked_vault_signer<'info>(
        &self,
        state: &AccountInfo<'info>,
        authority: &AccountInfo<'info>,
    ) -> Result<(VaultSigner, AccountInfo<'info>)> {
        let signer = self
            .vault_signer(state.key)
            .ok_or(StrategyError::WrongAccount)?;
        let authority_key = if self.vaults_held_by_state {
            vault_authority(state.key, self.authority_bump).ok_or(StrategyError::WrongAccount)?
        } else {
            signer.key
        };
        require_keys_eq!(*authority.key, authority_key, StrategyError::WrongAccount);
        let signing = signer
            .account([state, authority])
            .ok_or(StrategyError::WrongAccount)?;
        Ok((signer, signing))
    }
}

/// The vault authority of a market state, `["authority", market_state]` with the bump the
/// market state stores, or `None` if that bump does not make a PDA.
pub fn vault_authority(market_state: &Pubkey, bump: u8) -> Option<Pubkey> {
    Pubkey::create_program_address(
        &[AUTHORITY_SEED, market_state.as_ref(), &[bump]],
        &crate::ID,
    )
    .ok()
}
