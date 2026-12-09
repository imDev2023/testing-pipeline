//! This single-use AMM's build-time values, in one place, so each is cheap to find and change
//! (docs/spec/single-use-amm.md, "Where its policy values live").
//!
//! Every value here is compiled into the program: changing one is a program upgrade, which
//! ends when the program is frozen. What a market's creator chooses is a creation parameter
//! instead (`crate::state::InitParams`), and the mint extension allowlist lives in the
//! `mint-rules` crate, which the suite's programs share. The template's values are the
//! defaults every new single-use AMM starts with; like every decision in the spec, they are
//! defaults MetalLegBob may change.

use anchor_lang::prelude::*;

// @only time-gated allowlisted
/// The highest fee a market may keep from each trade's input, in basis points: 1%
/// (`SINGLE-14`).
#[constant]
pub const MAX_FEE_BPS: u16 = 100;
// @end
// @only time-gated fixed-price-sale
/// How long after its creation a market may make buyers wait for its buys to open: 90 days
/// (`SINGLE-15`), so seeded liquidity never sits behind a gate for years.
#[constant]
pub const MAX_OPEN_DELAY_SECS: i64 = 90 * 24 * 60 * 60;
// @end
// @only fixed-price-sale
/// How long after its creation a fixed-price sale may run before it closes: 90 days
/// (`SINGLE-16`).
#[constant]
pub const MAX_SALE_SECS: i64 = 90 * 24 * 60 * 60;
// @end
// @only allowlisted
/// How long after its creation an allowlisted market may keep its list before anyone may buy,
/// when `public_at` is not 0: 90 days (`SINGLE-31`). A `public_at` of 0 keeps the list for
/// good, which the creator states plainly.
#[constant]
pub const MAX_PUBLIC_DELAY_SECS: i64 = 90 * 24 * 60 * 60;
// @end

/// How long after its seed a market takes its first buy: one second (`SINGLE-32`), so nobody,
/// the seeder included, can buy in the seed's own transaction or its second, ahead of buyers
/// who can see the market only once it is seeded. The clock is a slot's Unix time in whole
/// seconds, so the first buy can come in the very next slot when the seed lands at the end of
/// its second: a longer delay widens the gap a seeder's prepared buy must race across.
#[constant]
pub const SEED_BUY_DELAY_SECS: i64 = 1;

/// The quote mints, which may keep a mint or a freeze authority when a market is seeded, as
/// the tax AMM's may: both native SOL mints, whose authorities are none anyway, and the
/// cluster's USDC, Circle's devnet mint, which a mainnet build must replace with Circle's
/// mainnet mint. Every other mint must have neither when its market is seeded (`SINGLE-18`).
pub const QUOTE_MINTS: [Pubkey; 3] = [
    pubkey!("So11111111111111111111111111111111111111112"),
    pubkey!("9pan9bMn5HatX4EJdBwg9VgCa7Uz5HL8N1m5D3NdXejP"),
    pubkey!("4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU"),
];

// Each value's safe range, at compile time, so no build can carry one outside it.
const _: () = assert!(SEED_BUY_DELAY_SECS > 0);
// @only time-gated allowlisted
const _: () = assert!(MAX_FEE_BPS < 10_000);
// @end
// @only time-gated fixed-price-sale
const _: () = assert!(MAX_OPEN_DELAY_SECS > 0);
// @end
// @only fixed-price-sale
const _: () = assert!(MAX_SALE_SECS > 0);
// @end
// @only allowlisted
const _: () = assert!(MAX_PUBLIC_DELAY_SECS > 0);
// @end

// The `security.txt` every program of ours embeds (docs/spec/README.md, "Verified builds").
// `name` is the program's public name, which lives only here and in `metadata.json`
// (docs/spec/README.md, "Names"). The contact is this repo's private vulnerability
// reporting page, never a personal address. Internal reviews are never presented as audits,
// so `auditors` stays "None".
//
// The macro joins its values with `concat!`, so they must be string literals.
#[cfg(not(feature = "no-entrypoint"))]
solana_security_txt::security_txt! {
    name: "__PUBLIC_NAME__",
    project_url: "https://github.com/imDev2023/testing-pipeline",
    contacts: "link:https://github.com/imDev2023/testing-pipeline/security/advisories/new",
    policy: "https://github.com/imDev2023/testing-pipeline/security/policy",
    preferred_languages: "en",
    source_code: "https://github.com/imDev2023/testing-pipeline",
    auditors: "None"
}
