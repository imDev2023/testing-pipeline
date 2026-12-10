//! __PUBLIC_NAME__: a single-use AMM, made by `scripts/single-use-amm.mts` from the
//! `__RULE_SET__` rule set of the template in `templates/single-use-amm/`
//! (docs/spec/single-use-amm.md). Pipeline's router sends trades to it, makes sure the trader
//! gets at least their minimum, charges Pipeline's fee and publishes a standard swap event.
//!
//! | Instruction                 | Called by                        | Does                                  |
//! |-----------------------------|----------------------------------|---------------------------------------|
//! | `pipeline_init_market`      | the router, from `create_market` | creates a market and its vaults       |
//! | `pipeline_market_info`      | the router, at market creation   | reports mints, vaults, exact-in only  |
//! | `pipeline_resolve_accounts` | quoters and SDKs, in simulation  | lists the accounts a swap needs       |
//! | `pipeline_quote`            | quoters and SDKs, in simulation  | prices a trade, read-only             |
//! | `pipeline_swap`             | the router, from `swap`          | takes the input, pays the output      |
//! | `seed`                      | the market's seeder, once        | puts in the market's locked liquidity |
// @only fixed-price-sale
//! | `settle`                    | anyone, once the sale has closed | pays out the proceeds or the unsold   |
// @end
// @only allowlisted
//! | `allow`, `disallow`         | the market's list authority      | adds a wallet to the list, removes it |
// @end
//!
//! The template is copied from Pipeline's Apache-2.0 strategy template (`templates/strategy`
//! at `b1e6b6b`) and owned here.

use anchor_lang::prelude::*;
use pipeline_strategy_interface as psi;

pub mod config;
pub mod errors;
pub mod instructions;
pub mod interface;
pub mod pricing;
pub mod rules;
pub mod state;
pub mod token;

pub use errors::StrategyError;
pub use instructions::*;
pub use state::{InitParams, Market};

declare_id!("__PROGRAM_ID__");

#[program]
pub mod __LIB__ {
    use super::*;

    /// Creates a market. The router calls this from `create_market`, which anyone can call;
    /// `data` is a Borsh-encoded [`InitParams`].
    pub fn pipeline_init_market(ctx: Context<InitMarket>, data: Vec<u8>) -> Result<()> {
        instructions::init_market(ctx, data)
    }

    /// Reports the market's mints, vaults and that it trades exact-in only.
    pub fn pipeline_market_info(ctx: Context<MarketInfoAccounts>) -> Result<()> {
        instructions::market_info(ctx)
    }

    /// Lists the accounts a swap needs after the router's ten fixed trade accounts.
    pub fn pipeline_resolve_accounts(
        ctx: Context<ReadTrade>,
        request: interface::ResolveRequest,
    ) -> Result<()> {
        instructions::resolve_accounts(ctx, request.into())
    }

    /// Prices a trade without changing anything.
    pub fn pipeline_quote(
        ctx: Context<ReadTrade>,
        request: interface::TradeRequest,
    ) -> Result<()> {
        instructions::quote(ctx, request.into())
    }

    /// Settles a trade the router has just sent the input of.
    pub fn pipeline_swap<'info>(
        ctx: Context<'info, SwapAccounts<'info>>,
        request: interface::SwapRequest,
    ) -> Result<()> {
        instructions::swap(ctx, request.into())
    }

    /// Puts in the market's liquidity, once, signed by its seeder, who names the hash of the
    /// terms they agreed to.
    pub fn seed(
        ctx: Context<Seed>,
        amount_0: u64,
        amount_1: u64,
        expected_terms: [u8; 32],
    ) -> Result<()> {
        instructions::seed_market(ctx, amount_0, amount_1, expected_terms)
    }

    // @only fixed-price-sale
    /// Once the sale has closed: pays the vault of mint `mint_index` to its owner, the money
    /// vault to the proceeds owner and the token vault to the seeder. Anyone may call it, for
    /// either mint, as often as they like.
    pub fn settle(ctx: Context<Settle>, mint_index: u8) -> Result<()> {
        instructions::settle_sale(ctx, mint_index)
    }
    // @end

    // @only allowlisted
    /// Adds `wallet` to the market's list, signed by the list authority, who pays the entry's
    /// rent.
    pub fn allow(ctx: Context<Allow>, wallet: Pubkey) -> Result<()> {
        instructions::allow_wallet(ctx, wallet)
    }

    /// Removes `wallet` from the market's list, returning the entry's rent to the list
    /// authority. It stops the wallet's buys, never its sales.
    pub fn disallow(ctx: Context<Disallow>, wallet: Pubkey) -> Result<()> {
        instructions::disallow_wallet(ctx, wallet)
    }
    // @end
}

fn borsh_encode<T: AnchorSerialize>(value: &T) -> Result<Vec<u8>> {
    let mut encoded = Vec::new();
    value.serialize(&mut encoded)?;
    Ok(encoded)
}

/// The router's market PDA for a market state of this program: `["market", program,
/// market_state]` under the Pipeline program.
fn pipeline_market_signer(market_state: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(
        &[psi::seeds::MARKET, crate::ID.as_ref(), market_state.as_ref()],
        &Pubkey::new_from_array(psi::PIPELINE_PROGRAM_ID),
    )
    .0
}
