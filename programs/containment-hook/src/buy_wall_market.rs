//! The buy wall AMM's side of the contract (docs/spec/containment-hook.md, "Home markets on
//! the buy wall AMM"): the hook reads a buy wall home market's state through the buy wall
//! AMM's own zero-copy `MarketState`, whose fields sit at offsets that crate pins in its own
//! `tests/layout.rs` and freezes for good, so the two programs read one definition and never
//! a copy of it.
//!
//! What the unlock goal counts on such a market is its `fees_collected`: every fee its swaps
//! took, in lamports of wrapped SOL, its quote mint, the counter only router swaps change.

use anchor_lang::prelude::Pubkey;
use buy_wall_amm::config::MARKET_STATE_SIZE;
use buy_wall_amm::state::{
    MarketState, DEPLOYED_LAYOUT_VERSIONS, MARKET_STATE_DISCRIMINATOR,
    ROUTER_MARKET_LAYOUT_VERSION, SEEDED_MARKET_LAYOUT_VERSION,
};

/// The market state layout versions the hook reads: version 1, a market whose vault authority
/// holds its vaults, as every home market is, being created through the router. A later buy
/// wall AMM build that writes another could append what changes the meaning of the counter, so its market states read as unreadable: `bind` refuses
/// them and `unlock` leaves them to the deadline (docs/spec/containment-hook.md, "Unlock
/// deadline"). A buy wall AMM build that deploys another version, or changes a router-created
/// market's, fails this crate's build until the hook is reviewed against it. Version 2, a
/// market a launchpad seeded, whose state holds its vaults (#410), was reviewed so: it never
/// holds a contained token, which the buy wall AMM refuses to seed by `pipeline_seed_liquidity`
/// (`ContainedMintNotSeeded`), so the hook never binds or unlocks against one and reads it as
/// unreadable.
// Written as a literal list, which the freeze script's test reads (C047); the assertion below
// pins it to a router-created market's version.
const KNOWN_VERSIONS: [u8; 1] = [1];
const _: () = assert!(
    DEPLOYED_LAYOUT_VERSIONS.len() == 2
        && DEPLOYED_LAYOUT_VERSIONS[0] == ROUTER_MARKET_LAYOUT_VERSION
        && DEPLOYED_LAYOUT_VERSIONS[1] == SEEDED_MARKET_LAYOUT_VERSION
        && ROUTER_MARKET_LAYOUT_VERSION == KNOWN_VERSIONS[0]
        && SEEDED_MARKET_LAYOUT_VERSION == 2
);

/// What a buy wall build may not change without the hook being reviewed against it, though
/// the layout version stays 1 (findings C007 and C016 of #374):
///
/// - the reserve's length, so a field appended into the reserve at version 1, which could
///   change what the counter means for markets bound after it, fails this crate's build; it was
///   273 until #410 appended who holds the vaults, two bytes a router-created market always
///   leaves 0 (its vault authority holds them), which the hook reviewed and does not read;
/// - the designer and suite shares of every fee, which the fee recipient never gets back and
///   which set what forcing the unlock costs it (`HOOK-61`): a buy wall build that changed
///   them would change that cost for tokens already bound, so it fails this crate's build
///   until `HOOK-61`, the spec's table and Aviary's panel are reviewed with it.
///
/// These are compile-time checks only: they add nothing to the hook's bytes.
const _: () = assert!(
    buy_wall_amm::state::RESERVE_LEN == 271
        && buy_wall_amm::config::DESIGNER_SHARE_BPS == 1_000
        && buy_wall_amm::config::SUITE_SHARE_BPS == 1_000
);

/// The mint index a buy wall market's fees are counted in: wrapped SOL, always its second
/// mint, the order `pipeline_market_info` reports (docs/spec/pool4-for-solana.md, "Shape").
pub const FEE_SIDE: u8 = 1;

/// The market state if the data is a whole buy wall market state the hook can read: exactly
/// `MARKET_STATE_SIZE` bytes, with its discriminator, at a version in [`KNOWN_VERSIONS`].
fn whole(data: &[u8]) -> Option<&MarketState> {
    if data.len() != MARKET_STATE_SIZE || data.get(..8)? != MARKET_STATE_DISCRIMINATOR {
        return None;
    }
    let state: &MarketState = bytemuck::try_from_bytes(data.get(8..)?).ok()?;
    KNOWN_VERSIONS
        .contains(&state.layout_version)
        .then_some(state)
}

/// The mint index (always [`FEE_SIDE`]) a buy wall market's fees are counted in. `None`
/// unless the data is a whole market state the hook can read.
pub fn fee_side(data: &[u8]) -> Option<u8> {
    whole(data).map(|_| FEE_SIDE)
}

/// The fees a buy wall market has collected so far, in lamports: the counter only router
/// swaps change, which the unlock goal is measured against (docs/spec/containment-hook.md,
/// "Unlock goal"). `None` unless the data is a whole market state the hook can read.
pub fn fees_collected(data: &[u8]) -> Option<u128> {
    Some(whole(data)?.fees_collected())
}

/// Whether the data is a whole buy wall market state the hook can read whose own market
/// signer, token mint, wrapped SOL mint and token vault are `market`, `token_mint`,
/// `quote_mint` and `token_vault`, the router `Market`'s: `bind` reads the vault and the mint
/// order from the `Market`, which the router copied from this state at creation, and checks
/// the state agrees, as the freeze gate does (`HOOK-57` as changed by #374, finding C015;
/// `HOOK-63`), so the binding never rests on the router's copy alone.
pub fn agrees_with_market(
    data: &[u8],
    market: &Pubkey,
    token_mint: &Pubkey,
    quote_mint: &Pubkey,
    token_vault: &Pubkey,
) -> bool {
    whole(data).is_some_and(|state| {
        state.market_signer == *market
            && state.token_mint == *token_mint
            && state.wsol_mint == *quote_mint
            && state.token_vault == *token_vault
    })
}

/// Whether the data is a whole buy wall market state the hook can read whose reward share,
/// if above 0, goes to the market's own stake pool (finding C001 of #374): a wallet holding
/// the rewards role is paid the reward share of the trim a wash creates, which can force the
/// unlock below the goal. With the stake pool as the recipient, the buy wall AMM refuses
/// `pay_rewards` (`RewardsAreStaked`), the pool can never hand the role on (a handover needs
/// the recipient's signature) and the share reaches stakers by `stream_rewards`, which the
/// hook refuses while the token is contained (`HOOK-60`), so only after the unlock.
/// `market_state` is the state's own address, which the stake pool is derived from: one
/// `find_program_address`, made only when the reward share is above 0.
pub fn reward_share_staked(data: &[u8], market_state: &Pubkey) -> bool {
    whole(data).is_some_and(|state| {
        state.reward_share_bps() == 0
            || state.rewards_recipient
                == buy_wall_amm::stake_state::stake_pool_address(market_state).0
    })
}

/// Where the hook trusts the buy wall AMM's counter (docs/spec/README.md, "Test layers" 2):
/// for every byte string up to one byte longer than a market state, `fees_collected` and
/// `fee_side` never panic, read a value only from a whole market state the hook can read
/// (exactly `MARKET_STATE_SIZE` bytes, the `BWMARKET` discriminator, layout version 1), and
/// the value read is exactly the little-endian u128 at byte 261, `fees_collected`'s offset
/// in the spec's frozen table (docs/spec/pool4-for-solana.md, "Byte offsets"), written here
/// apart from the struct the reader goes through so that a field moved in the struct fails it.
#[cfg(kani)]
mod proofs {
    use super::*;

    /// `fees_collected`'s offset in the spec's table, frozen since the first deployment.
    const SPEC_FEES_COLLECTED: usize = 261;

    /// The unwind covers the 8-byte discriminator comparison and the 16-byte counter.
    #[kani::proof]
    #[kani::unwind(17)]
    fn the_hook_reads_exactly_a_whole_buy_wall_market_states_fee_counter() {
        let bytes: [u8; MARKET_STATE_SIZE + 1] = kani::any();
        let len: usize = kani::any();
        kani::assume(len <= MARKET_STATE_SIZE + 1);
        let data = &bytes[..len];
        let whole = len == MARKET_STATE_SIZE
            && data[..8] == MARKET_STATE_DISCRIMINATOR[..]
            && data[8] == KNOWN_VERSIONS[0];
        match fees_collected(data) {
            Some(counter) => {
                assert!(whole);
                let mut le = [0u8; 16];
                le.copy_from_slice(&data[SPEC_FEES_COLLECTED..SPEC_FEES_COLLECTED + 16]);
                assert!(counter == u128::from_le_bytes(le));
                assert!(fee_side(data) == Some(FEE_SIDE));
            }
            None => {
                assert!(!whole);
                assert!(fee_side(data).is_none());
            }
        }
    }
}
