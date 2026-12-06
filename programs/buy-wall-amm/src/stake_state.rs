//! The stake pool and the stake position: fixed-size, zero-copy layouts that follow the
//! market state's three rules (docs/spec/pool4-for-solana.md, "Surviving an upgrade",
//! `POOL4-66`), so an upgrade never strands a stake:
//!
//! - every stake pool is `STAKE_POOL_SIZE` bytes and every position `STAKE_POSITION_SIZE`,
//!   from creation and for good, which compile-time assertions below hold the structs to;
//! - each starts with an 8-byte discriminator written here as fixed bytes and a layout
//!   version byte;
//! - every field is a byte array or a byte, so nothing is padded and offsets are fixed, with a
//!   zeroed reserve at the end that a later version may only append into.
//!
//! The byte offset of every field is in the spec's two tables, which `tests/stake_layout.rs`
//! reads and checks against these structs.

use anchor_lang::prelude::*;

use crate::config::{STAKE_POOL_SIZE, STAKE_POSITION_SIZE};
use crate::staking::{Stake, Stream};

/// The stake pool's account discriminator, fixed for good (`POOL4-66`).
pub const STAKE_POOL_DISCRIMINATOR: &[u8; 8] = b"BWSTPOOL";
/// The stake position's account discriminator, fixed for good (`POOL4-66`).
pub const STAKE_POSITION_DISCRIMINATOR: &[u8; 8] = b"BWSTAKER";
/// The layout version this build writes, for both.
pub const STAKE_LAYOUT_VERSION: u8 = 1;
/// Every stake layout version ever deployed. Every instruction accepts all of them.
pub const DEPLOYED_STAKE_LAYOUT_VERSIONS: &[u8] = &[1];

/// The first seed of a market's stake pool, `["stake_pool", market_state]`.
pub const STAKE_POOL_SEED: &[u8] = b"stake_pool";
/// The first seed of a market's stake vault, `["stake_vault", market_state]`.
pub const STAKE_VAULT_SEED: &[u8] = b"stake_vault";
/// The first seed of a stake position, `["stake", market_state, owner]`.
pub const STAKE_POSITION_SEED: &[u8] = b"stake";

/// Bytes left zeroed and reserved after the stake pool's last field.
pub const STAKE_POOL_RESERVE_LEN: usize = 37;
/// Bytes left zeroed and reserved after the stake position's last field.
pub const STAKE_POSITION_RESERVE_LEN: usize = 30;

/// A market's stake pool, at `["stake_pool", market_state]`. Offsets in the comments are
/// from the start of the account, after the 8-byte discriminator.
#[account(zero_copy, discriminator = STAKE_POOL_DISCRIMINATOR)]
pub struct StakePool {
    /// 8
    pub layout_version: u8,
    /// 9: the bump of `["stake_pool", market_state]`.
    pub bump: u8,
    /// 10: the bump of `["stake_vault", market_state]`.
    pub stake_vault_bump: u8,
    /// 11
    pub market_state: Pubkey,
    /// 43
    pub token_mint: Pubkey,
    /// 75
    pub stake_vault: Pubkey,
    /// 107: u64
    pub staked: [u8; 8],
    /// 115: u64
    pub stream_unreleased: [u8; 8],
    /// 123: i64
    pub stream_end: [u8; 8],
    /// 131: i64
    pub stream_time: [u8; 8],
    /// 139: u128, Q64.64, wrapping
    pub reward_per_token: [u8; 16],
    /// 155: u64
    pub released_unsettled: [u8; 8],
    /// 163: u64
    pub owed_total: [u8; 8],
    /// 171: u128
    pub streamed_in: [u8; 16],
    /// 187: u128
    pub claimed: [u8; 16],
    /// 203: u64, the open positions
    pub positions: [u8; 8],
    /// 211: i64, when `open_staking` ran
    pub open_time: [u8; 8],
    /// 219 to the end: zeroed, for fields later layouts append.
    pub reserve: [u8; STAKE_POOL_RESERVE_LEN],
}

/// One wallet's stake in one market, at `["stake", market_state, owner]`.
#[account(zero_copy, discriminator = STAKE_POSITION_DISCRIMINATOR)]
pub struct StakePosition {
    /// 8
    pub layout_version: u8,
    /// 9: the bump of `["stake", market_state, owner]`.
    pub bump: u8,
    /// 10
    pub market_state: Pubkey,
    /// 42
    pub owner: Pubkey,
    /// 74: u64
    pub staked: [u8; 8],
    /// 82: u128, Q64.64
    pub reward_per_token_paid: [u8; 16],
    /// 98: u64
    pub owed: [u8; 8],
    /// 106: u128
    pub claimed: [u8; 16],
    /// 122: i64, when the position first staked
    pub stake_time: [u8; 8],
    /// 130 to the end: zeroed, for fields later layouts append.
    pub reserve: [u8; STAKE_POSITION_RESERVE_LEN],
}

const _: () = assert!(STAKE_POOL_DISCRIMINATOR.len() + size_of::<StakePool>() == STAKE_POOL_SIZE);
const _: () = assert!(align_of::<StakePool>() == 1);
const _: () =
    assert!(STAKE_POSITION_DISCRIMINATOR.len() + size_of::<StakePosition>() == STAKE_POSITION_SIZE);
const _: () = assert!(align_of::<StakePosition>() == 1);

/// Little-endian getters and setters for one account type's integer fields.
macro_rules! le_fields {
    ($account:ty { $($field:ident, $set:ident: $ty:ty;)* }) => {
        impl $account {
            $(
                pub fn $field(&self) -> $ty {
                    <$ty>::from_le_bytes(self.$field)
                }
                pub fn $set(&mut self, value: $ty) {
                    self.$field = value.to_le_bytes();
                }
            )*
        }
    };
}

le_fields! {
    StakePool {
        staked, set_staked: u64;
        stream_unreleased, set_stream_unreleased: u64;
        stream_end, set_stream_end: i64;
        stream_time, set_stream_time: i64;
        reward_per_token, set_reward_per_token: u128;
        released_unsettled, set_released_unsettled: u64;
        owed_total, set_owed_total: u64;
        streamed_in, set_streamed_in: u128;
        claimed, set_claimed: u128;
        positions, set_positions: u64;
        open_time, set_open_time: i64;
    }
}

le_fields! {
    StakePosition {
        staked, set_staked: u64;
        reward_per_token_paid, set_reward_per_token_paid: u128;
        owed, set_owed: u64;
        claimed, set_claimed: u128;
        stake_time, set_stake_time: i64;
    }
}

impl StakePool {
    /// The accounting `staking.rs` reads and writes.
    pub fn stream(&self) -> Stream {
        Stream {
            staked: self.staked(),
            unreleased: self.stream_unreleased(),
            end: self.stream_end(),
            time: self.stream_time(),
            reward_per_token: self.reward_per_token(),
            released_unsettled: self.released_unsettled(),
            owed_total: self.owed_total(),
            streamed_in: self.streamed_in(),
            claimed: self.claimed(),
        }
    }

    pub fn set_stream(&mut self, stream: &Stream) {
        self.set_staked(stream.staked);
        self.set_stream_unreleased(stream.unreleased);
        self.set_stream_end(stream.end);
        self.set_stream_time(stream.time);
        self.set_reward_per_token(stream.reward_per_token);
        self.set_released_unsettled(stream.released_unsettled);
        self.set_owed_total(stream.owed_total);
        self.set_streamed_in(stream.streamed_in);
        self.set_claimed(stream.claimed);
    }
}

impl StakePosition {
    /// The accounting `staking.rs` reads and writes.
    pub fn stake(&self) -> Stake {
        Stake {
            staked: self.staked(),
            reward_per_token_paid: self.reward_per_token_paid(),
            owed: self.owed(),
            claimed: self.claimed(),
        }
    }

    pub fn set_stake(&mut self, stake: &Stake) {
        self.set_staked(stake.staked);
        self.set_reward_per_token_paid(stake.reward_per_token_paid);
        self.set_owed(stake.owed);
        self.set_claimed(stake.claimed);
    }
}

/// Whether `account` is an account of this program of exactly `size` bytes, starting with
/// `discriminator` and a deployed stake layout version. Anchor's `AccountLoader` checks the
/// owner and the discriminator; this adds the size and the version, which it does not.
fn is_stake_account(account: &AccountInfo, discriminator: &[u8; 8], size: usize) -> bool {
    if *account.owner != crate::ID || account.data_len() != size {
        return false;
    }
    let Ok(data) = account.try_borrow_data() else {
        return false;
    };
    data.get(..8) == Some(&discriminator[..])
        && data
            .get(8)
            .is_some_and(|version| DEPLOYED_STAKE_LAYOUT_VERSIONS.contains(version))
}

/// Whether `account` is a stake pool this program can read.
pub fn is_stake_pool(account: &AccountInfo) -> bool {
    is_stake_account(account, STAKE_POOL_DISCRIMINATOR, STAKE_POOL_SIZE)
}

/// Whether `account` is a stake position this program can read.
pub fn is_stake_position(account: &AccountInfo) -> bool {
    is_stake_account(account, STAKE_POSITION_DISCRIMINATOR, STAKE_POSITION_SIZE)
}

/// The stake pool address of `market_state`, with its bump.
pub fn stake_pool_address(market_state: &Pubkey) -> (Pubkey, u8) {
    Pubkey::find_program_address(&[STAKE_POOL_SEED, market_state.as_ref()], &crate::ID)
}

/// The stake vault address of `market_state`, with its bump.
pub fn stake_vault_address(market_state: &Pubkey) -> (Pubkey, u8) {
    Pubkey::find_program_address(&[STAKE_VAULT_SEED, market_state.as_ref()], &crate::ID)
}

/// A stake position's fields in an account's data, after its discriminator.
pub fn position_in(data: &[u8]) -> Result<&StakePosition> {
    data.get(8..STAKE_POSITION_SIZE)
        .and_then(|body| bytemuck::try_from_bytes(body).ok())
        .ok_or_else(|| error!(crate::errors::StrategyError::WrongAccount))
}

/// A stake position's fields in an account's data, after its discriminator, to write.
pub fn position_in_mut(data: &mut [u8]) -> Result<&mut StakePosition> {
    data.get_mut(8..STAKE_POSITION_SIZE)
        .and_then(|body| bytemuck::try_from_bytes_mut(body).ok())
        .ok_or_else(|| error!(crate::errors::StrategyError::WrongAccount))
}
