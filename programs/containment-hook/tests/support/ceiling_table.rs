//! The compute ceilings' table (docs/spec/containment-hook.md, "Compute ceilings"), in
//! compute units: its one place in the tests, shared by `support/ceilings.rs` and by
//! `tests/buy_wall_home.rs`, which runs on the buy wall AMM's test support instead.

pub const EXECUTE: u64 = 10_000;
pub const BIND: u64 = 60_000;
pub const UNLOCK: u64 = 30_000;
