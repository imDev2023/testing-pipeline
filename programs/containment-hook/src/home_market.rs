//! The strategies a home market may run on, and the one counter the hook trusts in each
//! (docs/spec/containment-hook.md, "Checks on the home market", "Unlock goal"; ADR 0006 and
//! ADR 0009): the tax AMM's tax collected and the buy wall AMM's fees collected, both in the
//! market's quote mint, both changed only by router swaps, which both strategies refuse to
//! let bypass.
//!
//! The strategy is known from the program that owns the market state, which only that
//! program can write: `bind` also checks it against the router's `Market`, and `unlock`
//! reads it from the market state recorded at binding.

use anchor_lang::prelude::*;

use crate::config::{BUY_WALL_AMM_PROGRAM_ID, TAX_AMM_PROGRAM_ID};
use crate::{buy_wall_market, tax_market};

/// A strategy a home market may run on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HomeStrategy {
    TaxAmm,
    BuyWallAmm,
}

impl HomeStrategy {
    /// The home strategy whose program is `program`, or `None` for any other program.
    pub fn of(program: &Pubkey) -> Option<HomeStrategy> {
        if *program == TAX_AMM_PROGRAM_ID {
            Some(HomeStrategy::TaxAmm)
        } else if *program == BUY_WALL_AMM_PROGRAM_ID {
            Some(HomeStrategy::BuyWallAmm)
        } else {
            None
        }
    }

    /// The strategy's program.
    pub fn program(self) -> Pubkey {
        match self {
            HomeStrategy::TaxAmm => TAX_AMM_PROGRAM_ID,
            HomeStrategy::BuyWallAmm => BUY_WALL_AMM_PROGRAM_ID,
        }
    }

    /// The index of the mint the market's goal counter is counted in: a tax market's tax
    /// side, a buy wall market's wrapped SOL. `None` unless `data` is a whole market state of
    /// this strategy that the hook can read.
    pub fn counter_side(self, data: &[u8]) -> Option<u8> {
        match self {
            HomeStrategy::TaxAmm => tax_market::tax_side(data),
            HomeStrategy::BuyWallAmm => buy_wall_market::fee_side(data),
        }
    }

    /// The market's goal counter: a tax market's tax collected, a buy wall market's fees
    /// collected. `None` unless `data` is a whole market state of this strategy that the hook
    /// can read.
    pub fn counter(self, data: &[u8]) -> Option<u128> {
        match self {
            HomeStrategy::TaxAmm => tax_market::tax_collected(data),
            HomeStrategy::BuyWallAmm => buy_wall_market::fees_collected(data),
        }
    }
}

/// The goal counter of a market state owned by `owner`, or `None` when its owner is no home
/// strategy or its data is not a whole market state the hook can read: how `unlock` reads
/// the market state recorded at binding.
pub fn counter_of(owner: &Pubkey, data: &[u8]) -> Option<u128> {
    HomeStrategy::of(owner)?.counter(data)
}
