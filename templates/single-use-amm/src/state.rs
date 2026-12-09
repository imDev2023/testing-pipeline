//! A market's state, its creation parameters and the addresses derived from it
//! (docs/spec/single-use-amm.md, "What every rule set shares" and "Creation parameters").

use anchor_lang::prelude::*;
use pipeline_strategy_interface as psi;

use crate::errors::StrategyError;

/// The vault authority, `["authority", market_state]`: it owns both vaults and signs for
/// them.
pub const AUTHORITY_SEED: &[u8] = b"authority";
/// A vault, `["vault", market_state, mint]`: a token account of the mint at this program's
/// PDA, owned by the vault authority.
pub const VAULT_SEED: &[u8] = b"vault";
// @only allowlisted
/// A wallet's list entry, `["listed", market_state, wallet]`.
pub const LISTED_SEED: &[u8] = b"listed";
// @end

/// The market creator's choices: `create_market`'s `init_data`, Borsh-encoded in this order.
/// Every bound is a build-time constant in `crate::config`.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq, InitSpace)]
pub struct InitParams {
    /// The only signer `seed` accepts.
    pub seeder: Pubkey,
    /// The mint the rules gate buying, 0 or 1: a buy is a trade whose output is this mint.
    pub token_index: u8,
    // @only time-gated allowlisted
    /// The market's own fee on every trade's input, kept in the market, in basis points.
    pub fee_bps: u16,
    // @end
    // @only time-gated
    /// The Unix time buys open.
    pub opens_at: i64,
    /// The Unix time buys close, or 0 for never.
    pub buys_close_at: i64,
    // @end
    // @only fixed-price-sale
    /// With `price_tokens`, the sale price: `price_money` money units buy `price_tokens`
    /// token units.
    pub price_money: u64,
    pub price_tokens: u64,
    /// The Unix time buys open.
    pub opens_at: i64,
    /// The Unix time the sale closes both ways and may be settled.
    pub closes_at: i64,
    /// The wallet `settle` pays the money vault to, into its associated token account.
    pub proceeds_owner: Pubkey,
    // @end
    // @only allowlisted
    /// The key that adds wallets to the list and removes them.
    pub list_authority: Pubkey,
    /// The Unix time anyone may buy from, or 0 for listed wallets only, for good.
    pub public_at: i64,
    // @end
}

/// A market: the state account the router records and passes to every call.
#[account]
#[derive(InitSpace)]
pub struct Market {
    pub mints: [Pubkey; 2],
    /// The vaults of the two mints, `["vault", market_state, mint]`.
    pub vaults: [Pubkey; 2],
    pub token_programs: [Pubkey; 2],
    /// What the market owns in each vault, as far as pricing is concerned: tokens sent
    /// straight to a vault are a donation that never moves the price.
    pub reserves: [u64; 2],
    pub params: InitParams,
    /// The router's market PDA for this market, the only caller allowed to swap.
    pub market_signer: Pubkey,
    pub authority_bump: u8,
    /// Set by `seed`, which runs once.
    pub seeded: bool,
    /// The Unix time of the seed, 0 before it: buys open no earlier than
    /// `config::SEED_BUY_DELAY_SECS` after it. Placed beside `seeded` while no single-use program
    /// is deployed; once one is, a new field goes after every earlier one, as errors do.
    pub seeded_at: i64,
    /// The Unix time the market was created.
    pub created_at: i64,
    // @only fixed-price-sale
    /// Set by the first `settle`, of either mint, after which the sale refuses every trade.
    /// It does not say both vaults were paid: each mint is settled on its own, and a vault's
    /// balance says what is left to pay.
    pub settled: bool,
    // @end
}

impl Market {
    /// The space the account takes, its discriminator included.
    pub const SPACE: usize = 8 + Self::INIT_SPACE;

    /// A trade's input and output mint indices, which must be 0 and 1 in either order.
    pub fn sides(trade: &psi::TradeRequest) -> Result<(usize, usize)> {
        match (trade.input_index, trade.output_index) {
            (0, 1) => Ok((0, 1)),
            (1, 0) => Ok((1, 0)),
            _ => err!(StrategyError::WrongAccount),
        }
    }

    /// Whether a trade paying out mint `output` is a buy of the market's token.
    pub fn is_buy(&self, output: usize) -> bool {
        output == self.params.token_index as usize
    }
}

// @only allowlisted
/// A wallet's place on a market's list: while the list holds, only a wallet with an entry may
/// buy. The list authority pays its rent and gets it back when the wallet is removed.
#[account]
#[derive(InitSpace)]
pub struct Listed {
    pub market: Pubkey,
    pub wallet: Pubkey,
}

impl Listed {
    pub const SPACE: usize = 8 + Self::INIT_SPACE;
}

/// The address of `wallet`'s entry on `market`'s list.
pub fn listed_address(market: &Pubkey, wallet: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[LISTED_SEED, market.as_ref(), wallet.as_ref()], &crate::ID).0
}
// @end

/// The terms a seeder agrees to, in the order they are hashed: the two mints and the
/// creation parameters as stored.
#[derive(AnchorSerialize)]
struct Terms {
    mints: [Pubkey; 2],
    params: InitParams,
}

/// The SHA-256 of a market's terms, which `seed` checks, so nobody can lure a seeder into
/// funding a look-alike market whose terms it did not choose.
pub fn terms_hash(mints: [Pubkey; 2], params: InitParams) -> Result<[u8; 32]> {
    let bytes = crate::borsh_encode(&Terms { mints, params })?;
    Ok(solana_sha256_hasher::hash(&bytes).to_bytes())
}
