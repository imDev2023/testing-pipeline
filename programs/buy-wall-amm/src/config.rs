//! The buy wall AMM's build-time values, in one place, so each is cheap to find and change.
//!
//! These are the constants of docs/spec/pool4-for-solana.md, "Constants", and nothing else
//! in the program repeats their values. Each is compiled into the program: changing one is
//! a program upgrade, which ends when the program is frozen. Values a market's creator
//! chooses are creation parameters instead (`params.rs`), never constants.
//!
//! Like every decision in the spec, these are defaults MetalLegBob may change
//! (`POOL4-02` to `POOL4-17` in docs/decisions.md).

use anchor_lang::prelude::*;

/// The lowest fee a market may choose, in basis points of each swap (0.25%).
pub const MIN_FEE_BPS: u16 = 25;
/// The highest fee a market may choose, in basis points of each swap (3%).
pub const MAX_FEE_BPS: u16 = 300;
/// The designer share, owed to IMD and Adam, in basis points of the fee (10%).
/// Published in the IDL (`#[constant]`), where the demo script reads it (`POOL4-25`).
#[constant]
pub const DESIGNER_SHARE_BPS: u16 = 1_000;
/// The suite share, in basis points of the fee (10%).
/// Published in the IDL (`#[constant]`), where the demo script reads it (`POOL4-25`).
#[constant]
pub const SUITE_SHARE_BPS: u16 = 1_000;
// The two shares together never exceed the fee, whatever values a deploy chooses, so the
// market's part of the fee split can never go below zero and refuse every swap (Book of
// Knowledge invariant FB-3); a build with shares above 10,000 basis points does not compile.
const _: () = assert!(
    DESIGNER_SHARE_BPS as u32 + SUITE_SHARE_BPS as u32 <= 10_000,
    "DESIGNER_SHARE_BPS + SUITE_SHARE_BPS must not exceed 10,000 basis points"
);
/// The wallet the designer share is paid to. Unset (the all-zero key) while IMD and Adam
/// have no known Solana address; an upgrade sets it before the program is frozen.
/// Published in the IDL (`#[constant]`), where the demo script reads it, as is the suite
/// treasury below (`POOL4-40`).
#[cfg(not(feature = "test-designer-recipient"))]
#[constant]
pub const DESIGNER_RECIPIENT: Pubkey = Pubkey::new_from_array([0; 32]);
/// A test build's designer wallet, a key nobody holds, so the tests can show `sweep_fees`
/// paying slot 1 once `DESIGNER_RECIPIENT` is set (`POOL4-39`). Only CI's extra test build
/// turns this feature on, and that build has a program id of its own (`lib.rs`), so deployed
/// at the program's address it would refuse every instruction.
#[cfg(feature = "test-designer-recipient")]
#[constant]
pub const DESIGNER_RECIPIENT: Pubkey = pubkey!("DesignerRecipientTestKey11111111111111111111");
/// The suite treasury, the same wallet the tax AMM pays its suite share to; its key is in
/// `~/.config/testing-pipeline/devnet/suite-treasury.json` and docs/toolchain.md ("Keys").
#[constant]
pub const SUITE_TREASURY: Pubkey = pubkey!("CbqE9TtDJf67xFnXybBrzV6Tg4Mw71hX2VhWcm4R9VZF");
/// The highest reward share a market may choose, in basis points of the trimmed tokens.
pub const MAX_REWARD_SHARE_BPS: u16 = 3_000;
/// The lowest cap floor a market may choose, in basis points of the seeded tokens (0.1%).
pub const MIN_CAP_FLOOR_BPS: u16 = 10;
/// The highest cap decay a market may choose, in basis points of the seeded tokens a day.
pub const MAX_CAP_DECAY_BPS: u16 = 10_000;
/// Idle SOL, or SOL the wall has spent, that lets the wall be placed again (0.01 SOL).
/// Published in the IDL (`#[constant]`), where the demo script reads it, as are the tip cap
/// and the guard's rates below (`POOL4-35`).
#[constant]
pub const WALL_THRESHOLD: u64 = 10_000_000;
/// The most a wall placement tips its caller (0.002 SOL).
#[constant]
pub const KEEPER_TIP_CAP: u64 = 2_000_000;
/// How fast the wall's floor may rise, in basis points of the price a day.
#[constant]
pub const FLOOR_CRAWL_BPS: u64 = 400;
/// How fast the reference may follow the price: `REF_STEP_BPS` of the price per
/// `REF_STEP_WINDOW` seconds.
#[constant]
pub const REF_STEP_BPS: u64 = 200;
/// See `REF_STEP_BPS`, in seconds.
#[constant]
pub const REF_STEP_WINDOW: i64 = 12;
/// The most cap decay allowance that builds up while a market is idle, in seconds.
/// Published in the IDL (`#[constant]`), where the demo script reads it (`POOL4-30`).
#[constant]
pub const DECAY_CREDIT_WINDOW: i64 = 86_400;
/// The lowest square-root price (Q64.64) a trade may reach: 2^32.
pub const MIN_SQRT_PRICE: u128 = 1 << 32;
/// The highest square-root price (Q64.64) a trade may reach: 2^96.
pub const MAX_SQRT_PRICE: u128 = 1 << 96;
/// The least SOL a seed may bring, in lamports (0.1 SOL).
/// Published in the IDL (`#[constant]`), where the demo script reads it (#410).
#[constant]
pub const MIN_SEED_LAMPORTS: u64 = 100_000_000;
/// The lowest square-root price (Q64.64) a market may open at: 2^40.
pub const MIN_OPENING_SQRT_PRICE: u128 = 1 << 40;
/// The highest square-root price (Q64.64) a market may open at: 2^88.
pub const MAX_OPENING_SQRT_PRICE: u128 = 1 << 88;
/// The least liquidity the curve may ever hold.
/// Published in the IDL (`#[constant]`), where the demo script reads it (`POOL4-30`).
#[constant]
pub const MIN_LIQUIDITY: u128 = 1_000_000;
/// The size of every market state, in bytes, for good (docs/spec/pool4-for-solana.md,
/// "Market state").
pub const MARKET_STATE_SIZE: usize = 1_024;
/// The stake pool's stream window, in seconds (7 days, `POOL4-63`): each arrival joins what
/// is left over a window that mixes what was left of the stream's window and this by their
/// amounts, so the stream's amount-weighted lag is half of it.
/// Published in the IDL (`#[constant]`), where the demo script and Aviary read it.
#[constant]
pub const STREAM_SECONDS: i64 = 604_800;
// A window of 0 or less would never release anything (review finding S024).
const _: () = assert!(STREAM_SECONDS > 0);
/// The size of every stake pool, in bytes, for good (docs/spec/pool4-for-solana.md,
/// "Surviving an upgrade").
pub const STAKE_POOL_SIZE: usize = 256;
/// The size of every stake position, in bytes, for good.
pub const STAKE_POSITION_SIZE: usize = 160;

// The `security.txt` every program of ours embeds (docs/spec/README.md, "Verified builds").
// `name` is the program's public name, Aviary Buy Wall AMM, which lives only here and in
// `metadata.json` (docs/spec/README.md, "Names"). The contact is this repo's private
// vulnerability reporting page, never a personal address. Internal reviews are never
// presented as audits, so `auditors` stays "None". `source_release` is the crate's version,
// which each release raises (tests/security_txt.rs keeps the two equal): 0.1.0, the first
// devnet deploy, had none; 0.1.1 adds it, the first upgrade, which the release gate must
// pass against the live devnet demo market; 0.2.0 adds staking (POOL4-61 to POOL4-67); 0.2.1
// is the hardening of staking (#326); 0.2.2 seeds a contained token into its home market
// (POOL4-48 as changed by #316).
//
// The macro joins its values with `concat!`, so they must be string literals.
#[cfg(not(feature = "no-entrypoint"))]
solana_security_txt::security_txt! {
    name: "Aviary Buy Wall AMM",
    project_url: "https://github.com/imDev2023/testing-pipeline",
    contacts: "link:https://github.com/imDev2023/testing-pipeline/security/advisories/new",
    policy: "https://github.com/imDev2023/testing-pipeline/security/policy",
    preferred_languages: "en",
    source_code: "https://github.com/imDev2023/testing-pipeline",
    source_release: "0.2.2",
    auditors: "None"
}
