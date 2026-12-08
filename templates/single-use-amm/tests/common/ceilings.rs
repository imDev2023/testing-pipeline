//! The compute ceilings (docs/spec/single-use-amm.md, "Compute ceilings"; docs/spec/README.md,
//! "Test layers" 5): the spec's table, and its one place in the tests. A ceiling changes only
//! by a PR to the spec file and this table together; `tests/compute.rs` checks they agree.
//!
//! A cost is what this program's own invocation consumes, its token program calls included,
//! measured on mints without a transfer hook (the mint rules refuse any hook that is not
//! cleared for good). `settle` includes creating a payout account, whose address search
//! costs 1,500 units for each bump it tries after the first, three times over (the program
//! derives the address once and the associated token program twice): its ceiling leaves room
//! for that.

#![allow(dead_code)]

/// The spec's table, in compute units.
pub const PIPELINE_QUOTE: u64 = 20_000;
pub const PIPELINE_SWAP: u64 = 40_000;
pub const PIPELINE_MARKET_INFO: u64 = 10_000;
pub const PIPELINE_RESOLVE_ACCOUNTS: u64 = 15_000;
pub const PIPELINE_INIT_MARKET: u64 = 100_000;
pub const SEED: u64 = 40_000;
// @only fixed-price-sale
pub const SETTLE: u64 = 160_000;
// @end
// @only allowlisted
pub const ALLOW: u64 = 25_000;
pub const DISALLOW: u64 = 25_000;
// @end
