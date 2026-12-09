//! The buy wall AMM's side of the contract (docs/spec/containment-hook.md, "Home markets on
//! the buy wall AMM"): the hook reads a buy wall home market's state through the buy wall
//! AMM's own zero-copy `MarketState`, whose fields sit at offsets that crate pins in its own
//! `tests/layout.rs` and freezes for good, so the two programs read one definition and never
//! a copy of it.
//!
//! What the unlock goal counts on such a market is its `fees_collected`: every fee its swaps
//! took, in lamports of wrapped SOL, its quote mint, the counter only router swaps change.

use buy_wall_amm::config::MARKET_STATE_SIZE;
use buy_wall_amm::state::{MarketState, DEPLOYED_LAYOUT_VERSIONS, MARKET_STATE_DISCRIMINATOR};

/// The market state layout versions the hook reads. A later buy wall AMM build that writes
/// another could append what changes the meaning of the counter, so its market states read as
/// unreadable: `bind` refuses them and `unlock` leaves them to the deadline
/// (docs/spec/containment-hook.md, "Unlock deadline"). A buy wall AMM build that deploys
/// another version fails this crate's build until the hook is reviewed against it.
const KNOWN_VERSIONS: [u8; 1] = [1];
const _: () = assert!(
    DEPLOYED_LAYOUT_VERSIONS.len() == KNOWN_VERSIONS.len()
        && DEPLOYED_LAYOUT_VERSIONS[0] == KNOWN_VERSIONS[0]
        && buy_wall_amm::state::LAYOUT_VERSION == KNOWN_VERSIONS[0]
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
