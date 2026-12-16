//! The money side and the sizes Canary trades (`CANARY-05` to `CANARY-07`;
//! `docs/spec/pipescope-canary.md`, "The money side and sizes").

use serde::Serialize;

use crate::config::{
    DUST_FLOOR_HUNDREDTHS, HUNDREDTHS, PPM, SMALL_VAULT_REFERENCE_HUNDREDTHS,
    SMALL_VAULT_SIZES_HUNDREDTHS, SMALL_VAULT_UNITS, SOL_REFERENCE_SIZE, SOL_SIZES,
    VAULT_REFERENCE_PPM, VAULT_SIZES_PPM,
};

/// What the money side needs to know about one mint of a market.
#[derive(Clone, Copy, Debug)]
pub struct Side {
    pub is_wrapped_sol: bool,
    pub supply: u64,
    pub vault: u64,
    /// Whether the market issues this mint: its mint authority is the market, its state, or
    /// another account of the copy its strategy owns, as Counterflow's pool mints BEAR when it
    /// is bought and burns it when it is sold (`CANARY-78`).
    pub issued_by_market: bool,
}

/// The money side: the wrapped SOL mint when the market has one; otherwise, among the mints
/// the market does not issue (all of them when it issues every one), the mint whose vault
/// holds the smallest share of that mint's supply (the first such mint on a tie).
///
/// A mint the market issues is a token a trader can only get from it, never what they bring:
/// its vault can stay empty while all of its supply is outside, which made Counterflow's BEAR
/// the money side and every size a sale of it (#416).
pub fn money_side(sides: &[Side]) -> usize {
    if let Some(sol) = sides.iter().position(|s| s.is_wrapped_sol) {
        return sol;
    }
    let every_one_issued = sides.iter().all(|s| s.issued_by_market);
    let candidate = |s: &Side| every_one_issued || !s.issued_by_market;
    // Compare vault / supply as cross products; a mint with no supply counts as wholly in
    // its vault, so it is never chosen over one with supply outside the market.
    let share = |s: &Side| match s.supply {
        0 => (1u128, 1u128),
        supply => (s.vault as u128, supply as u128),
    };
    (0..sides.len())
        .filter(|i| candidate(&sides[*i]))
        .min_by(|a, b| {
            let (na, da) = share(&sides[*a]);
            let (nb, db) = share(&sides[*b]);
            (na * db).cmp(&(nb * da)).then(a.cmp(b))
        })
        .unwrap_or(0)
}

/// How a ladder's sizes were set.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Basis {
    /// Fixed amounts of SOL.
    Sol,
    /// Parts per million of the money vault, a size under the dust floor raised to it
    /// (`CANARY-49`).
    ShareOfVault,
    /// Whole tokens, because the money vault is nearly empty.
    WholeTokens,
}

/// The sizes to trade, smallest first, and the reference size among them.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Ladder {
    pub basis: Basis,
    pub sizes: Vec<u64>,
    pub reference: u64,
}

/// The ladder for a money side holding `vault` units of a mint with `decimals`.
pub fn ladder(is_wrapped_sol: bool, vault: u64, decimals: u8) -> Ladder {
    if is_wrapped_sol {
        return Ladder {
            basis: Basis::Sol,
            sizes: SOL_SIZES.to_vec(),
            reference: SOL_REFERENCE_SIZE,
        };
    }
    // A mint may claim up to 255 decimals; past what fits, a size saturates.
    let in_hundredths = |h: u64| {
        10u128
            .checked_pow(decimals as u32)
            .and_then(|one| one.checked_mul(h as u128))
            .map_or(u128::MAX, |units| units / HUNDREDTHS as u128)
            .clamp(1, u64::MAX as u128) as u64
    };
    let sorted = |mut sizes: Vec<u64>| {
        sizes.sort_unstable();
        sizes.dedup();
        sizes
    };
    if vault < SMALL_VAULT_UNITS {
        return Ladder {
            basis: Basis::WholeTokens,
            sizes: sorted(
                SMALL_VAULT_SIZES_HUNDREDTHS
                    .iter()
                    .map(|h| in_hundredths(*h))
                    .collect(),
            ),
            reference: in_hundredths(SMALL_VAULT_REFERENCE_HUNDREDTHS),
        };
    }
    // A share of the vault under the dust floor is raised to it, the floor never above the ladder's
    // largest share, so the ladder keeps its order and moves with the vault (`CANARY-49`).
    let of_vault = |ppm: u64| ((vault as u128 * ppm as u128) / PPM as u128).max(1) as u64;
    let largest = VAULT_SIZES_PPM
        .iter()
        .map(|p| of_vault(*p))
        .max()
        .unwrap_or(1);
    let floor = in_hundredths(DUST_FLOOR_HUNDREDTHS).min(largest);
    let size = |ppm: u64| of_vault(ppm).max(floor);
    Ladder {
        basis: Basis::ShareOfVault,
        sizes: sorted(VAULT_SIZES_PPM.iter().map(|p| size(*p)).collect()),
        reference: size(VAULT_REFERENCE_PPM),
    }
}

/// `amount` as parts per million of `vault`, rounded down; `None` for an empty vault.
pub fn share_of_vault_ppm(amount: u64, vault: u64) -> Option<u64> {
    (vault > 0)
        .then(|| ((amount as u128 * PPM as u128) / vault as u128).min(u64::MAX as u128) as u64)
}
