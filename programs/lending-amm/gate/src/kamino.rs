//! Kamino Lend in the gate: the accounts of each lent mint's reserve the gate copies and
//! replays, bringing a reserve's stored rate up to date in the replay, and klend's instructions
//! the gate sends, written by hand from klend 1.28.0 as the program's own Kamino module is
//! (nothing here depends on klend's crate, BSL 1.1).
//!
//! A reserve on devnet may have gone millions of slots without a refresh, and a quote or a swap
//! refuses a reserve not refreshed within `TRADE_MAX_RESERVE_AGE_SLOTS`. A keeper or a trader
//! puts klend's `refresh_reserve` first, with the reserve's oracle; the replay has no live
//! oracle, so [`refresh_all`] writes the oracle each reserve's config names, quoting the
//! reserve's saved price as of the snapshot's clock, and refreshes the reserve through it, as a
//! keeper would. klend 1.28.1 and later (mainnet runs 1.30.0 since slot 488,191,752) read the
//! oracle at every refresh, and 1.28.0 (devnet's until Kamino upgrades it there) does too at the lending
//! market's refresh trigger of 0, which [`refresh_all`] sets, so the replay works on both
//! (#345). Klend accrues the interest since the reserve's last refresh, at the snapshot's
//! clock. Every replay of a snapshot does the same, the deployed build's and the candidate's
//! alike, so their quotes compare on the same state.

use lending_amm::config::{LentMint, KLEND_PROGRAM, LENT_MINTS};
use lending_amm::kamino::{lending_market_offsets, offsets, LENDING_MARKET_AUTHORITY_SEED};
use litesvm::LiteSVM;
use pipeline_client::{AccountMeta, Instruction, Pubkey};

/// The lending market's `price_refresh_trigger_to_max_age_pct`: klend 1.28.0 reads a reserve's
/// oracle at a refresh once its saved price is this share of its maximum age old, so at 0 at
/// every refresh, as 1.28.1 always does; 1.28.1 keeps the byte as `reserved2`.
const MARKET_PRICE_REFRESH_TRIGGER_PCT: usize = 125;
/// A reserve's `liquidity.market_price_sf` (u128, 60 fractional bits), its saved price.
const RESERVE_MARKET_PRICE_SF: usize = 248;
/// A reserve's `config.token_info`: its Scope prices account, its Switchboard price and twap
/// aggregators and its Pyth price account, as the lending AMM's tests read them
/// (`klend_layout` in `programs/lending-amm/tests/common/kamino.rs`).
const TOKEN_INFO_SCOPE_PRICE_FEED: usize = 5_112;
const TOKEN_INFO_SWITCHBOARD_PRICE: usize = 5_160;
const TOKEN_INFO_SWITCHBOARD_TWAP: usize = 5_192;
const TOKEN_INFO_PYTH_PRICE: usize = 5_224;
/// The key klend's configs hold for an oracle they do not use.
const NULL_PUBKEY: &str = "nu11111111111111111111111111111111111111111";

/// A Pyth `PriceUpdateV2` account, laid out as the lending AMM's tests write one (`klend_layout`
/// there says what each field is): owned by the Pyth receiver, 134 bytes.
mod pyth {
    pub const RECEIVER: &str = "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ";
    pub const DISCRIMINATOR: [u8; 8] = [34, 241, 35, 99, 157, 126, 244, 205];
    pub const LEN: usize = 134;
    pub const VERIFICATION_LEVEL: usize = 40;
    pub const VERIFIED_FULLY: u8 = 1;
    pub const PRICE: usize = 73;
    pub const EXPONENT: usize = 89;
    pub const PUBLISH_TIME: usize = 93;
    pub const PREVIOUS_PUBLISH_TIME: usize = 101;
    pub const EMA_PRICE: usize = 109;
    pub const POSTED_SLOT: usize = 125;
    /// The fewest decimals of the price the gate writes, as Pyth's own prices of these mints
    /// carry; more for a price under 1, up to 8 significant digits.
    pub const MIN_DECIMALS: u32 = 8;
    /// The most: up to 10^18, a price rounded up from the saved one to these decimals is read
    /// back by klend (to 60 fractional bits, rounded down) as the same price at a second
    /// refresh, since 10^18 x 2^-60 is under one unit.
    pub const MAX_DECIMALS: u32 = 18;
}

/// Kamino Lend's program, the same address on every cluster.
pub fn klend() -> Pubkey {
    key(&KLEND_PROGRAM)
}

/// The instructions sysvar, which klend's deposit and redeem introspect.
pub fn instructions_sysvar() -> Pubkey {
    key(&lending_amm::kamino::INSTRUCTIONS_SYSVAR)
}

pub fn key(anchor: &anchor_lang::prelude::Pubkey) -> Pubkey {
    Pubkey::new_from_array(anchor.to_bytes())
}

/// The Kamino accounts of one lent mint that `rebalance`, a swap's redeem and a removal touch.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Accounts {
    pub mint: Pubkey,
    pub reserve: Pubkey,
    pub lending_market: Pubkey,
    pub lending_market_authority: Pubkey,
    pub collateral_mint: Pubkey,
    /// The reserve's liquidity supply, read from the reserve.
    pub liquidity_supply: Pubkey,
}

impl Accounts {
    /// The accounts of `entry`, the liquidity supply read from the reserve's data.
    pub fn of(entry: &LentMint, reserve_data: &[u8]) -> Option<Self> {
        let lending_market = key(&entry.lending_market);
        Some(Accounts {
            mint: key(&entry.mint),
            reserve: key(&entry.reserve),
            lending_market,
            lending_market_authority: lending_market_authority(&lending_market),
            collateral_mint: key(&entry.collateral_mint),
            liquidity_supply: Pubkey::new_from_array(
                reserve_data
                    .get(offsets::LIQUIDITY_SUPPLY..offsets::LIQUIDITY_SUPPLY + 32)?
                    .try_into()
                    .ok()?,
            ),
        })
    }

    /// The accounts of the lent mint `mint`, read from `svm`.
    pub fn in_svm(svm: &LiteSVM, mint: &Pubkey) -> Result<Self, String> {
        let entry = entry_of(mint).ok_or_else(|| format!("{mint} is not a lent mint"))?;
        let reserve = svm
            .get_account(&key(&entry.reserve))
            .ok_or_else(|| format!("the reserve {} is missing", key(&entry.reserve)))?;
        Self::of(entry, &reserve.data).ok_or_else(|| "the reserve is too short".to_string())
    }

    /// Every address here, for copying them from a cluster.
    pub fn addresses(&self) -> [Pubkey; 6] {
        [
            self.mint,
            self.reserve,
            self.lending_market,
            self.lending_market_authority,
            self.collateral_mint,
            self.liquidity_supply,
        ]
    }
}

/// The `LENT_MINTS` entry of `mint`, on the cluster this tree is built for.
pub fn entry_of(mint: &Pubkey) -> Option<&'static LentMint> {
    LENT_MINTS.iter().find(|entry| key(&entry.mint) == *mint)
}

/// The lending market's authority, klend's PDA `["lma", lending_market]`.
pub fn lending_market_authority(lending_market: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(
        &[LENDING_MARKET_AUTHORITY_SEED, lending_market.as_ref()],
        &klend(),
    )
    .0
}

/// The program's view of the reserve of `mint` as `svm` holds it.
pub fn reserve(svm: &LiteSVM, mint: &Pubkey) -> Result<lending_amm::kamino::Reserve, String> {
    let entry = entry_of(mint).ok_or_else(|| format!("{mint} is not a lent mint"))?;
    let data = svm
        .get_account(&key(&entry.reserve))
        .ok_or("the reserve is missing")?
        .data;
    lending_amm::kamino::read_reserve(&entry.reserve, &KLEND_PROGRAM, &data, entry)
        .map_err(|e| format!("the reserve does not read: {e:?}"))
}

/// The oracle accounts a reserve's config names, in `refresh_reserve`'s order (Pyth, the
/// Switchboard price and twap, Scope's prices), `None` where it names none.
pub fn oracles(reserve_data: &[u8]) -> Result<[Option<Pubkey>; 4], String> {
    let null: Pubkey = NULL_PUBKEY.parse().expect("a base58 key");
    let at = |offset: usize| -> Result<Option<Pubkey>, String> {
        let bytes: [u8; 32] = reserve_data
            .get(offset..offset + 32)
            .and_then(|bytes| bytes.try_into().ok())
            .ok_or("the reserve is too short")?;
        let key = Pubkey::new_from_array(bytes);
        Ok((key != Pubkey::default() && key != null).then_some(key))
    };
    Ok([
        at(TOKEN_INFO_PYTH_PRICE)?,
        at(TOKEN_INFO_SWITCHBOARD_PRICE)?,
        at(TOKEN_INFO_SWITCHBOARD_TWAP)?,
        at(TOKEN_INFO_SCOPE_PRICE_FEED)?,
    ])
}

/// klend's `refresh_reserve`, with `oracles` (as [`oracles`] reads them) and klend's own id in
/// the slots of those the reserve has none of, as a keeper sends it.
pub fn refresh_reserve(accounts: &Accounts, oracles: &[Option<Pubkey>; 4]) -> Instruction {
    let mut metas = vec![
        AccountMeta::new(accounts.reserve, false),
        AccountMeta::new_readonly(accounts.lending_market, false),
    ];
    metas.extend(
        oracles
            .iter()
            .map(|oracle| AccountMeta::new_readonly(oracle.unwrap_or_else(klend), false)),
    );
    Instruction::new_with_bytes(klend(), &lending_amm::kamino::REFRESH_RESERVE, metas)
}

/// Brings the stored rate of every lent mint's reserve in `svm` up to date at its clock, with
/// `send` sending klend's `refresh_reserve` through the reserve's oracles, written first at its
/// saved price as of that clock ([`write_oracles`]). Two reserves klend will not refresh under
/// any build are noted and left as they are: one whose lending market's emergency mode is on,
/// whose quotes and swaps then fail alike under every build while the gate's own market, Kamino's
/// stops cleared, still checks the candidate; and a deprecated one, whose rate never moves
/// again, so the program needs it fresh no more. Anything else that leaves a reserve stale is an
/// error (klend missing, a reserve or its lending market missing, an oracle the gate cannot
/// write, or klend refusing the refresh), since the replay would go on with the reserve stale
/// and pass quotes both builds refuse alike.
pub fn refresh_all(
    svm: &mut LiteSVM,
    mut send: impl FnMut(&mut LiteSVM, Instruction) -> Result<(), String>,
) -> Result<Vec<String>, String> {
    if svm.get_account(&klend()).is_none_or(|a| !a.executable) {
        return Err("klend is not loaded, so no reserve can be brought up to date".into());
    }
    let mut notes = vec![];
    for entry in &LENT_MINTS {
        let accounts = Accounts::in_svm(svm, &key(&entry.mint))?;
        let lending_market = svm.get_account(&accounts.lending_market).ok_or_else(|| {
            format!(
                "the lending market {} of reserve {} is missing",
                accounts.lending_market, accounts.reserve
            )
        })?;
        if lending_market
            .data
            .get(lending_market_offsets::EMERGENCY_MODE)
            .is_some_and(|mode| *mode != 0)
        {
            notes.push(format!(
                "reserve {} not refreshed: its lending market {} is in emergency mode, in which \
                 klend refreshes none of its reserves",
                accounts.reserve, accounts.lending_market
            ));
            continue;
        }
        let version = svm
            .get_account(&accounts.reserve)
            .and_then(|reserve| {
                reserve
                    .data
                    .get(offsets::VERSION..offsets::VERSION + 8)
                    .map(<[u8]>::to_vec)
            })
            .and_then(|bytes| bytes.try_into().ok())
            .map(u64::from_le_bytes);
        if version == Some(lending_amm::kamino::DEPRECATED_RESERVE_VERSION) {
            notes.push(format!(
                "reserve {} not refreshed: it is deprecated, which klend refreshes no more and \
                 whose rate never moves again",
                accounts.reserve
            ));
            continue;
        }
        patch(
            svm,
            &accounts.lending_market,
            MARKET_PRICE_REFRESH_TRIGGER_PCT,
            &[0],
        );
        let oracles = write_oracles(svm, &accounts)?;
        send(svm, refresh_reserve(&accounts, &oracles)).map_err(|error| {
            format!(
                "klend refused to refresh reserve {}: {}",
                accounts.reserve,
                release_gate::errors::first_line(&error)
            )
        })?;
    }
    Ok(notes)
}

/// Writes the oracle the reserve's config names, quoting the reserve's saved price at the VM's
/// clock, and returns the reserve's oracles as [`oracles`] reads them. Our devnet reserves are
/// priced by Pyth alone, so the gate writes Pyth price updates and refuses a reserve priced by
/// any other oracle rather than replay it stale.
fn write_oracles(svm: &mut LiteSVM, accounts: &Accounts) -> Result<[Option<Pubkey>; 4], String> {
    let reserve = svm
        .get_account(&accounts.reserve)
        .ok_or("the reserve is missing")?
        .data;
    let oracles = oracles(&reserve)?;
    let [pyth, switchboard_price, switchboard_twap, scope] = oracles;
    if switchboard_price.is_some() || switchboard_twap.is_some() || scope.is_some() {
        return Err(format!(
            "reserve {} names an oracle the gate cannot write (it writes Pyth's only): {oracles:?}",
            accounts.reserve
        ));
    }
    let Some(pyth) = pyth else {
        return Err(format!("reserve {} names no oracle", accounts.reserve));
    };
    let price_sf = u128::from_le_bytes(
        reserve
            .get(RESERVE_MARKET_PRICE_SF..RESERVE_MARKET_PRICE_SF + 16)
            .and_then(|bytes| bytes.try_into().ok())
            .ok_or("the reserve is too short")?,
    );
    write_pyth_price(svm, &pyth, price_sf)?;
    Ok(oracles)
}

/// Writes a fully verified Pyth price update at `address` quoting `price_sf` (60 fractional
/// bits) to 8 decimals, or more for a price under 1 (up to 8 significant digits, at most 18
/// decimals), rounded up as the lending AMM's tests round it, so klend saves the price to within
/// one unit of the last decimal of what it was and again exactly at a second refresh; with no
/// confidence interval and its EMA price, klend's twap, the same, published at the VM's second
/// and posted in its slot. A reserve with no saved price is refused.
fn write_pyth_price(svm: &mut LiteSVM, address: &Pubkey, price_sf: u128) -> Result<(), String> {
    let clock: solana_clock::Clock = svm.get_sysvar();
    let quote = |decimals: u32| {
        price_sf
            .checked_mul(10u128.pow(decimals))
            .map(|scaled| scaled.div_ceil(1 << lending_amm::kamino::FRACTION_BITS))
            .and_then(|price| i64::try_from(price).ok())
            .ok_or("the reserve's saved price is beyond what a Pyth price holds")
    };
    if price_sf == 0 {
        return Err(format!(
            "the reserve priced by {address} has no saved price to quote"
        ));
    }
    let mut decimals = pyth::MIN_DECIMALS;
    let mut price = quote(decimals)?;
    while price < 100_000_000 && decimals < pyth::MAX_DECIMALS {
        decimals += 1;
        price = quote(decimals)?;
    }
    let mut data = vec![0u8; pyth::LEN];
    data[..8].copy_from_slice(&pyth::DISCRIMINATOR);
    data[pyth::VERIFICATION_LEVEL] = pyth::VERIFIED_FULLY;
    let mut put = |at: usize, bytes: &[u8]| data[at..at + bytes.len()].copy_from_slice(bytes);
    put(pyth::PRICE, &price.to_le_bytes());
    put(pyth::EXPONENT, &(-(decimals as i32)).to_le_bytes());
    put(pyth::PUBLISH_TIME, &clock.unix_timestamp.to_le_bytes());
    put(
        pyth::PREVIOUS_PUBLISH_TIME,
        &(clock.unix_timestamp - 1).to_le_bytes(),
    );
    put(pyth::EMA_PRICE, &price.to_le_bytes());
    put(pyth::POSTED_SLOT, &clock.slot.to_le_bytes());
    let account = solana_account::Account {
        lamports: svm.minimum_balance_for_rent_exemption(data.len()),
        data,
        owner: pyth::RECEIVER.parse().expect("a base58 key"),
        executable: false,
        rent_epoch: 0,
    };
    svm.set_account(*address, account)
        .map_err(|e| format!("the Pyth price {address} does not load: {e}"))
}

/// Clears what lets Kamino's owner and council stop a reserve (its emergency mode, its
/// `block_ctoken_usage`, the lending market's emergency mode), for the gate's own market only:
/// a stop on the cluster must not refuse every candidate there, an emergency fix among them.
pub fn clear_stops(svm: &mut LiteSVM) {
    for entry in &LENT_MINTS {
        let Ok(accounts) = Accounts::in_svm(svm, &key(&entry.mint)) else {
            continue;
        };
        patch(svm, &accounts.reserve, offsets::EMERGENCY_MODE, &[0]);
        patch(svm, &accounts.reserve, offsets::BLOCK_CTOKEN_USAGE, &[0]);
        patch(
            svm,
            &accounts.lending_market,
            lending_market_offsets::EMERGENCY_MODE,
            &[0],
        );
    }
}

/// What a second depositor keeps freely available in each reserve for the gate's own market,
/// by `LENT_MINTS` entry: 2,500 SOL and 100,000 USDC, as in the lending AMM's tests
/// (`programs/lending-amm/tests/common/kamino.rs`), so the cluster's Kamino liquidity at the
/// time of the run, which a test borrower may have borrowed down, cannot put that market into
/// withdraw mode or leave its sale beyond the buffer unpaid.
pub const OWN_MARKET_FREE: [u64; 2] = [2_500_000_000_000, 100_000_000_000];

/// Tops each reserve up to [`OWN_MARKET_FREE`] as klend's own deposit by a second depositor
/// would leave it: the liquidity joins the reserve's liquidity supply (lamports and all, for
/// WSOL) and its `total_available_amount`, and the cTokens it is worth at the reserve's rate,
/// rounded down as klend rounds, join the reserve's and the collateral mint's supply, so the
/// rate never falls.
pub fn second_depositor(svm: &mut LiteSVM) -> Result<(), String> {
    for (i, entry) in LENT_MINTS.iter().enumerate() {
        let Ok(accounts) = Accounts::in_svm(svm, &key(&entry.mint)) else {
            continue;
        };
        let read = reserve(svm, &accounts.mint)?;
        let Some(deposit) = OWN_MARKET_FREE[i]
            .checked_sub(read.freely_available())
            .filter(|d| *d > 0)
        else {
            continue;
        };
        let ctokens = lending_amm::kamino::ctokens_for_value(
            deposit,
            read.total_supply_sf().map_err(|e| format!("{e:?}"))?,
            read.mint_total_supply,
        )
        .ok_or("the reserve has no supply")?;
        add_u64(
            svm,
            &accounts.reserve,
            offsets::TOTAL_AVAILABLE_AMOUNT,
            deposit,
        )?;
        add_u64(svm, &accounts.reserve, offsets::MINT_TOTAL_SUPPLY, ctokens)?;
        add_u64(svm, &accounts.liquidity_supply, 64, deposit)?;
        if entry.mint == lending_amm::config::WSOL {
            let mut vault = svm
                .get_account(&accounts.liquidity_supply)
                .ok_or("the liquidity supply is missing")?;
            vault.lamports += deposit;
            svm.set_account(accounts.liquidity_supply, vault)
                .map_err(|e| e.to_string())?;
        }
        add_u64(svm, &accounts.collateral_mint, 36, ctokens)?;
    }
    Ok(())
}

fn add_u64(svm: &mut LiteSVM, address: &Pubkey, at: usize, amount: u64) -> Result<(), String> {
    let mut account = svm
        .get_account(address)
        .ok_or_else(|| format!("{address} is missing"))?;
    let field = account
        .data
        .get_mut(at..at + 8)
        .ok_or_else(|| format!("{address} is too short"))?;
    let value = u64::from_le_bytes(field.try_into().expect("8 bytes")) + amount;
    field.copy_from_slice(&value.to_le_bytes());
    svm.set_account(*address, account)
        .map_err(|e| e.to_string())
}

fn patch(svm: &mut LiteSVM, address: &Pubkey, at: usize, bytes: &[u8]) {
    if let Some(mut account) = svm.get_account(address) {
        if let Some(field) = account.data.get_mut(at..at + bytes.len()) {
            field.copy_from_slice(bytes);
            let _ = svm.set_account(*address, account);
        }
    }
}
