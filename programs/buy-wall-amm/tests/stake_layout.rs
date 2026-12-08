//! The stake pool's and the stake position's layouts are the ones in the spec, for good
//! (docs/spec/pool4-for-solana.md, "Surviving an upgrade", `POOL4-66`).
//!
//! As `tests/layout.rs` does for the market state: the test reads each of the spec's two
//! tables, writes a distinct value into every field through the program's own setters, and
//! reads each value back from the raw account bytes at the offset, size and type the table
//! states, so the tables, the structs and the bytes on chain can never disagree.

use anchor_lang::prelude::Pubkey;
use anchor_lang::Discriminator;
use buy_wall_amm::config::{STAKE_POOL_SIZE, STAKE_POSITION_SIZE};
use buy_wall_amm::stake_state::{
    StakePool, StakePosition, DEPLOYED_STAKE_LAYOUT_VERSIONS, STAKE_LAYOUT_VERSION,
    STAKE_POOL_DISCRIMINATOR, STAKE_POOL_RESERVE_LEN, STAKE_POSITION_DISCRIMINATOR,
    STAKE_POSITION_RESERVE_LEN,
};

const SPEC: &str = include_str!("../../../docs/spec/pool4-for-solana.md");

struct Row {
    field: String,
    offset: usize,
    size: usize,
    kind: String,
}

/// The rows of the spec's table whose header starts `| <heading> |`.
fn spec_rows(heading: &str) -> Vec<Row> {
    let section = SPEC
        .split("### Surviving an upgrade")
        .nth(1)
        .expect("the spec has a Surviving an upgrade section")
        .split("\n#")
        .next()
        .unwrap();
    let table = section
        .split(&format!("| {heading} |"))
        .nth(1)
        .unwrap_or_else(|| panic!("the section has a table headed {heading}"));
    table
        .lines()
        .skip(2)
        .take_while(|line| line.starts_with('|'))
        .map(|line| {
            let cells: Vec<&str> = line.trim_matches('|').split('|').map(str::trim).collect();
            assert_eq!(
                cells.len(),
                4,
                "a row has field, offset, size and type: {line}"
            );
            Row {
                field: cells[0].trim_matches('`').to_string(),
                offset: cells[1].parse().unwrap(),
                size: cells[2].parse().unwrap(),
                kind: cells[3].to_string(),
            }
        })
        .collect()
}

fn pattern(i: usize, size: usize) -> Vec<u8> {
    (0..size).map(|j| (i * 37 + j * 11 + 1) as u8).collect()
}

struct Value<'a>(&'a [u8]);

impl Value<'_> {
    fn u8(&self) -> u8 {
        self.0[0]
    }
    fn u64(&self) -> u64 {
        u64::from_le_bytes(self.0.try_into().unwrap())
    }
    fn i64(&self) -> i64 {
        i64::from_le_bytes(self.0.try_into().unwrap())
    }
    fn u128(&self) -> u128 {
        u128::from_le_bytes(self.0.try_into().unwrap())
    }
    fn key(&self) -> Pubkey {
        Pubkey::new_from_array(self.0.try_into().unwrap())
    }
}

fn set_pool(pool: &mut StakePool, field: &str, value: Value) {
    match field {
        "layout_version" => pool.layout_version = value.u8(),
        "bump" => pool.bump = value.u8(),
        "stake_vault_bump" => pool.stake_vault_bump = value.u8(),
        "market_state" => pool.market_state = value.key(),
        "token_mint" => pool.token_mint = value.key(),
        "stake_vault" => pool.stake_vault = value.key(),
        "staked" => pool.set_staked(value.u64()),
        "stream_unreleased" => pool.set_stream_unreleased(value.u64()),
        "stream_end" => pool.set_stream_end(value.i64()),
        "stream_time" => pool.set_stream_time(value.i64()),
        "reward_per_token" => pool.set_reward_per_token(value.u128()),
        "released_unsettled" => pool.set_released_unsettled(value.u64()),
        "owed_total" => pool.set_owed_total(value.u64()),
        "streamed_in" => pool.set_streamed_in(value.u128()),
        "claimed" => pool.set_claimed(value.u128()),
        "positions" => pool.set_positions(value.u64()),
        "open_time" => pool.set_open_time(value.i64()),
        other => panic!("the spec names a stake pool field the program has no setter for: {other}"),
    }
}

fn set_position(position: &mut StakePosition, field: &str, value: Value) {
    match field {
        "layout_version" => position.layout_version = value.u8(),
        "bump" => position.bump = value.u8(),
        "market_state" => position.market_state = value.key(),
        "owner" => position.owner = value.key(),
        "staked" => position.set_staked(value.u64()),
        "reward_per_token_paid" => position.set_reward_per_token_paid(value.u128()),
        "owed" => position.set_owed(value.u64()),
        "claimed" => position.set_claimed(value.u128()),
        "stake_time" => position.set_stake_time(value.i64()),
        other => {
            panic!("the spec names a stake position field the program has no setter for: {other}")
        }
    }
}

/// Checks one table against one account type: no gap or overlap, the stated size, the
/// discriminator first and the reserve last, and every field at its stated offset.
fn check<T: bytemuck::Pod + Discriminator>(
    heading: &str,
    size: usize,
    reserve_len: usize,
    set: impl Fn(&mut T, &str, Value),
) {
    let rows = spec_rows(heading);
    let mut next = 0;
    for row in &rows {
        assert_eq!(
            row.offset, next,
            "{heading}: {} starts at {}, not {next}",
            row.field, row.offset
        );
        let expected = match row.kind.as_str() {
            "u8" => Some(1),
            "u64" | "i64" => Some(8),
            "u128" => Some(16),
            "pubkey" => Some(32),
            "bytes" => None,
            other => panic!("unknown type {other} for {}", row.field),
        };
        if let Some(expected) = expected {
            assert_eq!(
                row.size, expected,
                "{heading}: {} is a {}",
                row.field, row.kind
            );
        }
        next += row.size;
    }
    assert_eq!(next, size, "{heading}: the table covers the whole account");
    assert_eq!(rows.first().unwrap().field, "discriminator");
    let reserve = rows.last().unwrap();
    assert_eq!(
        (reserve.field.as_str(), reserve.size),
        ("reserve", reserve_len)
    );

    let mut account: T = bytemuck::Zeroable::zeroed();
    let mut written = vec![];
    for (i, row) in rows.iter().enumerate() {
        if row.kind == "bytes" {
            continue;
        }
        let value = pattern(i, row.size);
        set(&mut account, &row.field, Value(&value));
        written.push((row, value));
    }
    let mut bytes = T::DISCRIMINATOR.to_vec();
    bytes.extend_from_slice(bytemuck::bytes_of(&account));
    assert_eq!(bytes.len(), size);
    for (row, value) in &written {
        assert_eq!(
            &bytes[row.offset..row.offset + row.size],
            &value[..],
            "{heading}: {} read back from offset {}",
            row.field,
            row.offset
        );
    }
    // Nothing was written into the reserve.
    assert!(bytes[reserve.offset..].iter().all(|byte| *byte == 0));
}

#[test]
fn the_stake_pool_is_laid_out_as_the_spec_says() {
    check::<StakePool>(
        "Stake pool field",
        STAKE_POOL_SIZE,
        STAKE_POOL_RESERVE_LEN,
        set_pool,
    );
}

#[test]
fn the_stake_position_is_laid_out_as_the_spec_says() {
    check::<StakePosition>(
        "Stake position field",
        STAKE_POSITION_SIZE,
        STAKE_POSITION_RESERVE_LEN,
        set_position,
    );
}

#[test]
fn the_discriminators_are_fixed_bytes_and_layout_version_1_is_deployed() {
    assert_eq!(StakePool::DISCRIMINATOR, b"BWSTPOOL");
    assert_eq!(STAKE_POOL_DISCRIMINATOR, b"BWSTPOOL");
    assert_eq!(StakePosition::DISCRIMINATOR, b"BWSTAKER");
    assert_eq!(STAKE_POSITION_DISCRIMINATOR, b"BWSTAKER");
    assert_eq!(STAKE_LAYOUT_VERSION, 1);
    assert!(DEPLOYED_STAKE_LAYOUT_VERSIONS.contains(&STAKE_LAYOUT_VERSION));
    let spec = SPEC.split("### Surviving an upgrade").nth(1).unwrap();
    assert!(spec.contains("`BWSTPOOL` and `BWSTAKER`"));
}
