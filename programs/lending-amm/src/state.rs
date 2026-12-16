//! The market state: one account per lending AMM market, in its final layout from the first
//! build, so later versions fill fields in and never move one.
//!
//! On 2026-11-08 an upgrade of another strategy on devnet stranded most of its markets,
//! because the new program could no longer read what older versions had written. So this
//! account holds, from the start, every field the whole spec needs (the recorded cTokens,
//! withdraw mode and the running totals deposited into and redeemed from Kamino included,
//! which later tickets fill), a version byte, and reserved space that only ever gains
//! appended fields, with a zeroed value meaning the old behaviour.
//!
//! It is Borsh-encoded with only fixed-size fields, so every field sits at a fixed offset;
//! `tests/layout.rs` pins every one.

use anchor_lang::prelude::*;

/// The newest market state layout version this build reads and writes, its byte after the
/// discriminator. Every instruction refuses a newer one (`NewerStateVersion`), so a build never
/// acts on a market a later build wrote with a meaning it does not know.
pub const STATE_VERSION: u8 = SEEDED_MARKET_VERSION;
/// The version of a market created through the router, unchanged since the first build, and
/// of a market `pipeline_seed_liquidity` created before #411: its vault authority holds its
/// vaults and its cToken account.
pub const ROUTER_MARKET_VERSION: u8 = 1;
/// The version of a market `pipeline_seed_liquidity` created since #411, whose market state
/// holds its vaults and its cToken account ([`LendingAmmMarket::vaults_held_by_state`]). Its
/// layout is version 1's, with one field taken from the reserved space, but a build before it
/// would sign for its vaults as the vault authority, which doesn't hold them, so the newer
/// version names the difference, and this build and every later one refuse a market whose
/// version and holder disagree. Published in the IDL (`#[constant]`), where the demo script
/// reads it.
#[constant]
pub const SEEDED_MARKET_VERSION: u8 = 2;
/// Every version whose market state holds its own vaults: a later version for seeded markets
/// joins this list beside version 2, so every market written at an earlier one still signs
/// for its vaults.
pub const STATE_HELD_VERSIONS: &[u8] = &[2];
// The newest version a build reads is at least every kind of market's, and the router's
// version is never one whose state holds its vaults.
const _: () = {
    assert!(STATE_VERSION >= ROUTER_MARKET_VERSION && STATE_VERSION >= SEEDED_MARKET_VERSION);
    // Version 2, the first whose state holds its vaults, stays among them for good, and the newest
    // seeded version is the last, so raising it never leaves an earlier one out.
    assert!(STATE_HELD_VERSIONS[0] == 2);
    assert!(STATE_HELD_VERSIONS[STATE_HELD_VERSIONS.len() - 1] == SEEDED_MARKET_VERSION);
    let mut i = 0;
    while i < STATE_HELD_VERSIONS.len() {
        assert!(STATE_HELD_VERSIONS[i] != ROUTER_MARKET_VERSION);
        assert!(STATE_HELD_VERSIONS[i] <= STATE_VERSION);
        i += 1;
    }
};

/// Seeds of the market state PDA, `["market", other_mint, lent_mint, lp_fee_bps as u16 LE]`.
pub const MARKET_SEED: &[u8] = b"market";
/// Seeds of a market state created by `pipeline_seed_liquidity`,
/// `["seeded", seeder, other_mint, lent_mint, lp_fee_bps as u16 LE]`: only the seeder's own
/// program can sign as the seeder, so nobody else can create or fund a market there.
pub const SEEDED_SEED: &[u8] = b"seeded";
/// Seeds of the vault authority PDA, `["authority", market_state]`: the LP mint's mint
/// authority and the lock account's owner; for a market created through the router it also
/// owns the vaults and the cToken account and signs every transfer out of them and every
/// Kamino call ([`LendingAmmMarket::vaults_held_by_state`]).
pub const AUTHORITY_SEED: &[u8] = b"authority";
/// Seeds of each vault PDA, `["vault", market_state, mint]`.
pub const VAULT_SEED: &[u8] = b"vault";
/// Seeds of the cToken account PDA, `["ctoken", market_state]`.
pub const CTOKEN_SEED: &[u8] = b"ctoken";
/// Seeds of the LP mint PDA, `["lp_mint", market_state]`.
pub const LP_MINT_SEED: &[u8] = b"lp_mint";
/// Seeds of an LP's shares account PDA, `["lp_shares", market_state, lp]`: a token account
/// of the LP mint owned by the LP, where `add_liquidity` mints their shares.
pub const LP_SHARES_SEED: &[u8] = b"lp_shares";

/// Room kept at the end of the account, all zeros, so a later version can add a field
/// without moving any and without reallocating existing markets: 248 bytes until #411, which
/// took one for who holds the vaults, so a market written before reads 0 there, its vault
/// authority holding them.
pub const RESERVED_LEN: usize = 247;

/// Byte offsets in the account, discriminator included. They never change.
pub mod layout {
    pub const VERSION: usize = 8;
    pub const LENT_INDEX: usize = 11;
    pub const LP_FEE_BPS: usize = 12;
    pub const WITHDRAW_MODE: usize = 14;
    pub const MINTS: usize = 15;
    pub const RESERVES: usize = 335;
    pub const CTOKENS: usize = 351;
    pub const DEPOSITED: usize = 359;
    pub const REDEEMED: usize = 375;
    /// `exit_seen_slot`, the first field taken from the reserved space.
    pub const EXIT_SEEN_SLOT: usize = 407;
    /// `vaults_held_by_state`, the second field taken from the reserved space (#411).
    pub const VAULTS_HELD_BY_STATE: usize = 415;
    pub const RESERVED: usize = 416;
    /// The whole account.
    pub const LEN: usize = 663;
}

/// A lending AMM market: the market state account the router records and passes to every
/// call.
#[account]
#[derive(InitSpace, Debug, PartialEq, Eq)]
pub struct LendingAmmMarket {
    /// [`ROUTER_MARKET_VERSION`] for a market created through the router (or seeded before
    /// #411), [`SEEDED_MARKET_VERSION`] for one `pipeline_seed_liquidity` created since.
    pub version: u8,
    /// The bump of the market state's own PDA.
    pub bump: u8,
    /// The bump of the vault authority PDA.
    pub authority_bump: u8,
    /// The mint index (0 or 1) that is lent; the other is never lent.
    pub lent_index: u8,
    /// The LP fee, in basis points of every swap's input; it stays in the market.
    pub lp_fee_bps: u16,
    /// Set while the market is in withdraw mode (docs/spec/lending-pool.md, "Withdraw mode").
    pub withdraw_mode: bool,
    /// The two mints, in the creator's order.
    pub mints: [Pubkey; 2],
    /// The vault for each mint, in the same order; the lent mint's vault holds the buffer.
    pub vaults: [Pubkey; 2],
    /// The router's market PDA for this market state, the only caller allowed to swap.
    pub market_signer: Pubkey,
    /// The market's LP mint.
    pub lp_mint: Pubkey,
    /// The token account holding the market's cTokens.
    pub ctoken_account: Pubkey,
    /// The Kamino reserve the lent side is deposited into, from `LENT_MINTS`.
    pub reserve: Pubkey,
    /// That reserve's collateral (cToken) mint.
    pub collateral_mint: Pubkey,
    /// For a market created by `pipeline_seed_liquidity`, the seeder whose address scopes
    /// it; the default key for a market created through the router.
    pub seeder: Pubkey,
    /// What the market has recorded in each vault, by mint index: the other side's reserve
    /// `R`, and on the lent side the buffer `B`. Tokens sent to a vault any other way are
    /// donations, never counted.
    pub reserves: [u64; 2],
    /// The cTokens the market has recorded in its cToken account, `c`.
    pub ctokens: u64,
    /// Running total of the lent mint deposited into Kamino.
    pub deposited: u128,
    /// Running total of the lent mint redeemed from Kamino, in swaps, removals and
    /// `rebalance`.
    pub redeemed: u128,
    /// When the market was created.
    pub created_slot: u64,
    pub created_at: i64,
    /// For a market in withdraw mode, the slot of the `rebalance` that first saw Kamino's freely
    /// available liquidity above the exit threshold, since when every `rebalance` has; 0
    /// otherwise, as in markets created before the field was taken from the reserved space
    /// (docs/spec/lending-pool.md, "Withdraw mode").
    pub exit_seen_slot: u64,
    /// Set on a market `pipeline_seed_liquidity` created since #411: its market state, a PDA,
    /// owns both vaults and the cToken account and signs every transfer out of them and every
    /// Kamino call, as a launchpad such as Pipeline UBC requires of the vaults a new market
    /// declares. Clear on a market created through the router, and on one seeded before, whose
    /// vault authority holds them ([`LendingAmmMarket::vault_signer`]).
    pub vaults_held_by_state: bool,
    pub reserved: [u8; RESERVED_LEN],
}

impl LendingAmmMarket {
    /// The account's size, discriminator included.
    pub const SPACE: usize = LendingAmmMarket::DISCRIMINATOR.len() + LendingAmmMarket::INIT_SPACE;

    /// The mint index that is lent.
    pub fn lent_side(&self) -> usize {
        self.lent_index as usize & 1
    }

    /// The mint index that is not lent.
    pub fn other_index(&self) -> usize {
        1 - self.lent_side()
    }

    /// The lent mint.
    pub fn lent_mint(&self) -> Pubkey {
        self.mints[self.lent_side()]
    }

    /// The lent mint's entry in `LENT_MINTS`, which must still name the reserve and the collateral
    /// mint the market recorded at creation: a program upgrade that edits a row then stops the
    /// market's trading, adding and lending, while its LPs leave in kind, rather than pointing it
    /// at another reserve (finding H007, docs/security/lending-amm/).
    pub fn lent_entry(&self) -> Result<&'static crate::config::LentMint> {
        let entry = crate::config::lent_mint(&self.lent_mint())
            .ok_or(crate::errors::StrategyError::LentMintNotListed)?;
        require!(
            entry.reserve == self.reserve && entry.collateral_mint == self.collateral_mint,
            crate::errors::StrategyError::ReserveWrongAddress
        );
        Ok(entry)
    }

    /// Whether the first deposit has been made, which opens the market to quotes and swaps.
    ///
    /// Keyed on the other side alone: once the first deposit has put something there, no
    /// instruction can take it back to 0 (a swap pays out less than a side's whole reserve,
    /// and the locked minimum's share of it never leaves). The buffer can reach 0 while
    /// cTokens are lent, and that must never make a later deposit a first deposit, which
    /// would mint shares at a price of the depositor's choosing.
    pub fn is_open(&self) -> bool {
        self.reserves[self.other_index()] > 0
    }

    /// The vault authority PDA `["authority", market_state]`, from its stored bump.
    pub fn authority(&self, market_state: &Pubkey) -> Result<Pubkey> {
        Pubkey::create_program_address(
            &[
                AUTHORITY_SEED,
                market_state.as_ref(),
                &[self.authority_bump],
            ],
            &crate::ID,
        )
        .map_err(|_| error!(crate::errors::StrategyError::WrongAccount))
    }

    /// The input and output mint indices of a trade, if it is one this market can make.
    pub fn trade_sides(&self, input: u8, output: u8) -> Option<(usize, usize)> {
        match (input, output) {
            (0, 1) => Some((0, 1)),
            (1, 0) => Some((1, 0)),
            _ => None,
        }
    }
}

/// Who signs a transfer out of a market's vaults or its cToken account, and every Kamino call,
/// and with what seeds: the market state itself when it holds them, otherwise the vault
/// authority ([`LendingAmmMarket::vaults_held_by_state`]). The LP mint's mint authority is
/// always the vault authority.
pub struct VaultSigner {
    /// The account that holds the vaults and the cToken account.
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
        other_mint: Pubkey,
        lent_mint: Pubkey,
        lp_fee_bps: [u8; 2],
        bump: [u8; 1],
    },
}

impl VaultSignerSeeds {
    fn seeds(&self) -> Vec<&[u8]> {
        match self {
            VaultSignerSeeds::Authority { market_state, bump } => {
                vec![AUTHORITY_SEED, market_state.as_ref(), bump]
            }
            VaultSignerSeeds::State {
                seeder,
                other_mint,
                lent_mint,
                lp_fee_bps,
                bump,
            } => vec![
                SEEDED_SEED,
                seeder.as_ref(),
                other_mint.as_ref(),
                lent_mint.as_ref(),
                lp_fee_bps,
                bump,
            ],
        }
    }
}

impl VaultSigner {
    /// The PDA seeds that sign as [`VaultSigner::key`].
    pub fn seeds(&self) -> Vec<&[u8]> {
        self.seeds.seeds()
    }
}

impl LendingAmmMarket {
    /// Whether the market's holder and version agree, as creation always writes them: a
    /// state-held version exactly when the state holds the vaults. A market where they disagree
    /// signs for nothing, so `add_liquidity` refuses to take deposits into it.
    pub fn holder_agrees(&self) -> bool {
        self.vaults_held_by_state == STATE_HELD_VERSIONS.contains(&self.version)
    }

    /// Who signs for this market's vaults and cToken account, `market_state` being its address:
    /// the market state itself when it holds them, which its stored seeder, mints, fee and bump
    /// must derive exactly, otherwise the vault authority from its stored bump. `None` when the
    /// stored seeds make no such address, or the holder and the version disagree, which no
    /// build writes. The one place that decides it.
    pub fn vault_signer(&self, market_state: &Pubkey) -> Option<VaultSigner> {
        let held_by_state = self.vaults_held_by_state;
        if !self.holder_agrees() {
            return None;
        }
        let seeds = if held_by_state {
            VaultSignerSeeds::State {
                seeder: self.seeder,
                other_mint: self.mints[self.other_index()],
                lent_mint: self.lent_mint(),
                lp_fee_bps: self.lp_fee_bps.to_le_bytes(),
                bump: [self.bump],
            }
        } else {
            VaultSignerSeeds::Authority {
                market_state: *market_state,
                bump: [self.authority_bump],
            }
        };
        let key = Pubkey::create_program_address(&seeds.seeds(), &crate::ID).ok()?;
        if held_by_state && key != *market_state {
            return None;
        }
        Some(VaultSigner { key, seeds })
    }

    /// [`LendingAmmMarket::vault_signer`] for the market whose state is `state`, and the one of
    /// `state` and `authority` that signs, after checking that `authority` is the market's
    /// vault authority. Every client passes the vault authority, whoever holds the vaults, so
    /// the accounts are the same for every lending AMM market; a router-created market's vault
    /// signer is its vault authority, so it derives it once. Signing with the wrong account
    /// would fail in the token program anyway; checking here names the mistake
    /// (`WrongAccount`).
    pub fn checked_vault_signer<'info>(
        &self,
        state: &AccountInfo<'info>,
        authority: &AccountInfo<'info>,
    ) -> Result<(VaultSigner, AccountInfo<'info>)> {
        let signer = self
            .vault_signer(state.key)
            .ok_or(crate::errors::StrategyError::WrongAccount)?;
        let authority_key = if self.vaults_held_by_state {
            self.authority(state.key)?
        } else {
            signer.key
        };
        require_keys_eq!(
            *authority.key,
            authority_key,
            crate::errors::StrategyError::WrongAccount
        );
        let signing = if signer.key == *state.key {
            state.clone()
        } else {
            authority.clone()
        };
        Ok((signer, signing))
    }
}

/// The market state's address for a pair, a lent side and a fee, with its bump.
pub fn market_state_address(
    other_mint: &Pubkey,
    lent_mint: &Pubkey,
    lp_fee_bps: u16,
) -> (Pubkey, u8) {
    Pubkey::find_program_address(
        &[
            MARKET_SEED,
            other_mint.as_ref(),
            lent_mint.as_ref(),
            &lp_fee_bps.to_le_bytes(),
        ],
        &crate::ID,
    )
}

/// The address of the market state `seeder` creates through `pipeline_seed_liquidity` for a
/// pair, a lent side and a fee, with its bump.
pub fn seeded_market_state_address(
    seeder: &Pubkey,
    other_mint: &Pubkey,
    lent_mint: &Pubkey,
    lp_fee_bps: u16,
) -> (Pubkey, u8) {
    Pubkey::find_program_address(
        &[
            SEEDED_SEED,
            seeder.as_ref(),
            other_mint.as_ref(),
            lent_mint.as_ref(),
            &lp_fee_bps.to_le_bytes(),
        ],
        &crate::ID,
    )
}
