//! Numbers as the code-written reasons say them.

use pipeline_client::Pubkey;

use crate::config::{LAMPORTS_PER_SOL, PPM, PPM_PER_POINT};
use crate::market::WRAPPED_SOL;
use crate::sizes::Basis;

/// The significant figures the site writes an amount to (`formatAmount` in
/// `apps/terminal-web/src/format.ts`).
const SIGNIFICANT: usize = 4;

/// `units` of a mint with `decimals` as the site writes an amount in tokens (#244): rounded to
/// four significant figures, grouped by thousands, with "M" for millions and "B" for billions;
/// "277,000", "0.009169", "1.235M". Worked as the site works it, from the nearest double to
/// the amount and rounded half up, so the same amount reads the same in a sentence and on the
/// page; the cases are in `apps/terminal-web/test/fixtures/token-amounts.json`.
pub fn amount(units: u64, decimals: u8) -> String {
    if units == 0 {
        return "0".to_string();
    }
    let scale: f64 = format!("1e{decimals}").parse().expect("a power of ten");
    let value = units as f64 / scale;
    // The double's whole decimal expansion (no double has more than 767 significant digits,
    // and Rust writes the digits asked for exactly), then rounded half up to four significant
    // figures, as `toPrecision` rounds the exact double.
    let exact = format!("{value:.800e}");
    let (mantissa, exponent) = exact.split_once('e').expect("scientific notation");
    let mut exponent: i32 = exponent.parse().expect("an exponent");
    let digits: Vec<u32> = mantissa.chars().filter_map(|c| c.to_digit(10)).collect();
    let mut kept = digits[..SIGNIFICANT].iter().fold(0u32, |n, d| n * 10 + d);
    if digits[SIGNIFICANT] >= 5 {
        kept += 1;
    }
    if kept == 10u32.pow(SIGNIFICANT as u32) {
        kept /= 10;
        exponent += 1;
    }
    let (exponent, unit) = match exponent {
        e if e >= 9 => (e - 9, "B"),
        e if e >= 6 => (e - 6, "M"),
        e => (e, ""),
    };
    format!("{}{unit}", place(kept, exponent))
}

/// Four significant digits `kept` with the first in the place `exponent` of ten, grouped by
/// thousands, with trailing zeros after the point cut.
fn place(kept: u32, exponent: i32) -> String {
    let digits = kept.to_string();
    let whole_len = exponent + 1;
    let (whole, fraction) = if whole_len <= 0 {
        (
            "0".to_string(),
            format!("{}{digits}", "0".repeat((-whole_len) as usize)),
        )
    } else if whole_len as usize >= digits.len() {
        (
            format!("{digits}{}", "0".repeat(whole_len as usize - digits.len())),
            String::new(),
        )
    } else {
        let (w, f) = digits.split_at(whole_len as usize);
        (w.to_string(), f.to_string())
    };
    let grouped = whole
        .as_bytes()
        .rchunks(3)
        .rev()
        .map(|c| std::str::from_utf8(c).expect("ascii digits"))
        .collect::<Vec<_>>()
        .join(",");
    let fraction = fraction.trim_end_matches('0');
    if fraction.is_empty() {
        grouped
    } else {
        format!("{grouped}.{fraction}")
    }
}

/// An amount in whole tokens: "277,000 tokens", "1 token".
pub fn tokens(units: u64, decimals: u8) -> String {
    let said = amount(units, decimals);
    let unit = if said == "1" { "token" } else { "tokens" };
    format!("{said} {unit}")
}

/// An amount on the money side: SOL for wrapped SOL, otherwise whole tokens.
pub fn money(amount_: u64, basis: Basis, decimals: u8) -> String {
    match basis {
        Basis::Sol => format!("{} SOL", amount(amount_, decimals_of_lamports())),
        Basis::ShareOfVault | Basis::WholeTokens => tokens(amount_, decimals),
    }
}

fn decimals_of_lamports() -> u8 {
    LAMPORTS_PER_SOL.ilog10() as u8
}

/// Parts per million as a percentage with one decimal place, rounded down.
pub fn percent(ppm: u64) -> String {
    let tenths = ppm / (PPM_PER_POINT / 10);
    format!("{}.{}%", tenths / 10, tenths % 10)
}

/// Parts per million of a whole, as a percentage, for shares of a vault.
pub fn share(ppm: u64) -> String {
    if ppm >= PPM {
        return "all of it or more".to_string();
    }
    percent(ppm)
}

/// Parts per million as percentage points with one decimal place, rounded down: "1.0 point".
pub fn points(ppm: u64) -> String {
    let tenths = ppm / (PPM_PER_POINT / 10);
    let unit = if tenths == 10 { "point" } else { "points" };
    format!("{}.{} {unit}", tenths / 10, tenths % 10)
}

/// How a sentence names a mint (#244): "SOL" for wrapped SOL, which Aviary names itself, and
/// any other mint by its address, never by its place in the market ("mint 0"). The pages show
/// each address in a sentence as they show it anywhere, by the token's name and short address,
/// so a sentence never carries a token author's own name as if Canary vouched for it.
pub fn mint(address: &Pubkey) -> String {
    if WRAPPED_SOL.contains(address) {
        "SOL".to_string()
    } else {
        address.to_string()
    }
}
