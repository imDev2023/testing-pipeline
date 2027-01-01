//! Kamino Lend in the tests: the accounts dumped from the cluster this build lends on, and
//! klend's deployed program (docs/spec/README.md, "Test layers", layer 6).
//!
//! - The accounts are committed in `tests/fixtures/kamino/<cluster>/`, written by
//!   `scripts/kamino_accounts.py dump` with the slot they were read at, since an RPC cannot
//!   serve an account's past state. The `devnet` build loads our devnet lending market's, the
//!   `mainnet` build Kamino's main market's.
//! - klend's bytes are never committed: `scripts/fetch-klend.sh` copies them into
//!   `fixtures/klend/<cluster>.so`, checked against the hashes pinned in `fixtures/pins.env`
//!   (set `KLEND_SO` to read another file).
//!
//! klend's instructions are written by hand from klend 1.28.0, as the program's own Kamino
//! module is: nothing here depends on klend's crate (BSL 1.1).

use std::path::PathBuf;

use base64::Engine;
use litesvm::LiteSVM;
use pipeline_client::{AccountMeta, Instruction, Pubkey};
use serde_json::Value;

/// Kamino Lend's program, the same address on every cluster.
pub fn klend() -> Pubkey {
    super::ck(&lending_amm::config::KLEND_PROGRAM)
}

/// The cluster this build lends on, and whose Kamino accounts it is tested against.
pub fn cluster() -> &'static str {
    if cfg!(feature = "mainnet") {
        "mainnet"
    } else {
        "devnet"
    }
}

fn crate_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

/// One dumped account.
#[derive(Clone, Debug)]
pub struct Dumped {
    pub label: String,
    pub address: Pubkey,
    pub account: solana_account::Account,
}

/// The committed dump of a cluster's Kamino accounts.
#[derive(Clone, Debug)]
pub struct Fixtures {
    pub cluster: String,
    /// The slot every account was read at.
    pub slot: u64,
    /// That slot's Unix time.
    pub unix_timestamp: i64,
    pub accounts: Vec<Dumped>,
}

impl Fixtures {
    /// The committed dump for `cluster`.
    pub fn load(cluster: &str) -> Self {
        let dir = crate_dir().join("tests/fixtures/kamino").join(cluster);
        let read = |name: &str| -> Value {
            let path = dir.join(name);
            let text = std::fs::read_to_string(&path)
                .unwrap_or_else(|e| panic!("{}: {e}", path.display()));
            serde_json::from_str(&text).unwrap()
        };
        let manifest = read("manifest.json");
        let accounts = manifest["accounts"]
            .as_array()
            .unwrap()
            .iter()
            .map(|entry| {
                let label = entry["label"].as_str().unwrap().to_string();
                let record = read(&format!("{label}.json"));
                let account = &record["account"];
                let data = base64::engine::general_purpose::STANDARD
                    .decode(account["data"][0].as_str().unwrap())
                    .unwrap();
                Dumped {
                    address: record["pubkey"].as_str().unwrap().parse().unwrap(),
                    account: solana_account::Account {
                        lamports: account["lamports"].as_u64().unwrap(),
                        data,
                        owner: account["owner"].as_str().unwrap().parse().unwrap(),
                        executable: account["executable"].as_bool().unwrap(),
                        rent_epoch: 0,
                    },
                    label,
                }
            })
            .collect();
        Fixtures {
            cluster: manifest["cluster"].as_str().unwrap().to_string(),
            slot: manifest["slot"].as_u64().unwrap(),
            unix_timestamp: manifest["unixTimestamp"].as_i64().unwrap(),
            accounts,
        }
    }

    /// The committed dump for this build's cluster.
    pub fn of_build() -> Self {
        Self::load(cluster())
    }

    /// The dumped account labelled `label`.
    pub fn get(&self, label: &str) -> &Dumped {
        self.accounts
            .iter()
            .find(|a| a.label == label)
            .unwrap_or_else(|| panic!("no {label} in the {} dump", self.cluster))
    }

    /// The address labelled `label`; the lending market's authority may have no account.
    pub fn address(&self, label: &str) -> Pubkey {
        match self.accounts.iter().find(|a| a.label == label) {
            Some(dumped) => dumped.address,
            None if label == "lending-market-authority" => {
                let market = self.address("lending-market");
                Pubkey::find_program_address(&[b"lma", market.as_ref()], &klend()).0
            }
            None => panic!("no {label} in the {} dump", self.cluster),
        }
    }

    /// Writes every dumped account into the VM, at its address.
    pub fn install(&self, svm: &mut LiteSVM) {
        for dumped in &self.accounts {
            svm.set_account(dumped.address, dumped.account.clone())
                .unwrap();
        }
    }
}

/// What the second depositor keeps freely available in each reserve the tests lend to, by
/// `LENT_MINTS` entry: 2,500 SOL and 100,000 USDC (docs/spec/lending-pool.md, "Devnet").
///
/// A reserve that held only our markets' own deposits would put every market into withdraw
/// mode at its first `rebalance`; on devnet our own wallet plays the second depositor for that
/// reason. Our devnet WSOL reserve was dumped with 5 SOL free, against the tests' 50 SOL
/// markets, so the `devnet` build's tests top it up; the mainnet reserves and our devnet USDC
/// reserve hold more already and are left as dumped. 2,500 SOL keeps the WSOL reserve's total
/// supply under half its 10,000 SOL deposit limit, so klend still takes the markets' deposits
/// when a test gives the reserve as much borrowed as it has free.
pub const SECOND_DEPOSITOR_FREE: [u64; 2] = [2_500 * super::SOL, 100_000 * 1_000_000];

/// Tops each reserve the build lends to up to [`SECOND_DEPOSITOR_FREE`], as klend's own
/// `deposit_reserve_liquidity` by a second depositor would leave it: the liquidity joins the
/// reserve's liquidity supply (lamports and all, for WSOL) and its `total_available_amount`, and
/// the cTokens it is worth at the reserve's rate, rounded down as klend rounds, are minted into
/// a token account of the depositor's, so the rate never falls.
pub fn second_depositor(svm: &mut LiteSVM, fixtures: &Fixtures) {
    use lending_amm::kamino::offsets;
    let u64_at = |data: &[u8], at: usize| u64::from_le_bytes(data[at..at + 8].try_into().unwrap());
    for (i, entry) in lending_amm::config::LENT_MINTS.iter().enumerate() {
        let name = lent_name(i);
        let address = fixtures.address(&format!("reserve-{name}"));
        let mut reserve = svm.get_account(&address).unwrap();
        let read = lending_amm::kamino::read_reserve(
            &entry.reserve,
            &lending_amm::config::KLEND_PROGRAM,
            &reserve.data,
            entry,
        )
        .unwrap();
        let free = read.freely_available();
        let Some(deposit) = SECOND_DEPOSITOR_FREE[i]
            .checked_sub(free)
            .filter(|d| *d > 0)
        else {
            continue;
        };
        let ctokens = lending_amm::kamino::ctokens_for_value(
            deposit,
            read.total_supply_sf().unwrap(),
            read.mint_total_supply,
        )
        .unwrap();
        let available = u64_at(&reserve.data, offsets::TOTAL_AVAILABLE_AMOUNT) + deposit;
        reserve.data[offsets::TOTAL_AVAILABLE_AMOUNT..][..8]
            .copy_from_slice(&available.to_le_bytes());
        let supply = read.mint_total_supply + ctokens;
        reserve.data[offsets::MINT_TOTAL_SUPPLY..][..8].copy_from_slice(&supply.to_le_bytes());
        svm.set_account(address, reserve).unwrap();

        let vault_address = fixtures.address(&format!("liquidity-supply-{name}"));
        let mut vault = svm.get_account(&vault_address).unwrap();
        let held = u64_at(&vault.data, 64) + deposit;
        vault.data[64..72].copy_from_slice(&held.to_le_bytes());
        if entry.mint == lending_amm::config::WSOL {
            vault.lamports += deposit;
        }
        svm.set_account(vault_address, vault).unwrap();

        let mint_address = fixtures.address(&format!("collateral-mint-{name}"));
        let mut mint = svm.get_account(&mint_address).unwrap();
        let minted = u64_at(&mint.data, 36) + ctokens;
        mint.data[36..44].copy_from_slice(&minted.to_le_bytes());
        svm.set_account(mint_address, mint).unwrap();
        super::write_token_account(
            svm,
            &mint_address,
            &super::TOKEN,
            &Pubkey::new_unique(),
            ctokens,
        )
        .unwrap();
    }
}

/// The name a dump gives a lent mint: `sol` for the first entry of `LENT_MINTS`, `usdc` for
/// the second.
pub fn lent_name(i: usize) -> &'static str {
    ["sol", "usdc"][i]
}

/// klend's deployed program for this build's cluster.
pub fn klend_so() -> Vec<u8> {
    let path = std::env::var("KLEND_SO")
        .map(PathBuf::from)
        .unwrap_or_else(|_| {
            crate_dir()
                .join("../../fixtures/klend")
                .join(format!("{}.so", cluster()))
        });
    std::fs::read(&path).unwrap_or_else(|e| {
        panic!(
            "{}: {e}. Run `bash programs/lending-amm/scripts/fetch-klend.sh` first.",
            path.display()
        )
    })
}

/// Anchor's instruction discriminator for one of klend's instructions.
fn klend_discriminator(name: &str) -> [u8; 8] {
    super::anchor_discriminator(name)
}

/// klend's `redeem_reserve_collateral { collateral_amount }`: burns `owner`'s cTokens from
/// `source_collateral` and pays the lent mint into `destination_liquidity`. The accounts in
/// the order klend 1.28.0 declares them.
pub fn redeem_reserve_collateral(
    fixtures: &Fixtures,
    lent: usize,
    owner: &Pubkey,
    source_collateral: &Pubkey,
    destination_liquidity: &Pubkey,
    collateral_amount: u64,
) -> Instruction {
    let name = lent_name(lent);
    let mut data = klend_discriminator("redeem_reserve_collateral").to_vec();
    data.extend_from_slice(&collateral_amount.to_le_bytes());
    Instruction::new_with_bytes(
        klend(),
        &data,
        vec![
            AccountMeta::new_readonly(*owner, true),
            AccountMeta::new_readonly(fixtures.address("lending-market"), false),
            AccountMeta::new(fixtures.address(&format!("reserve-{name}")), false),
            AccountMeta::new_readonly(fixtures.address("lending-market-authority"), false),
            AccountMeta::new_readonly(fixtures.address(&format!("liquidity-mint-{name}")), false),
            AccountMeta::new(fixtures.address(&format!("collateral-mint-{name}")), false),
            AccountMeta::new(fixtures.address(&format!("liquidity-supply-{name}")), false),
            AccountMeta::new(*source_collateral, false),
            AccountMeta::new(*destination_liquidity, false),
            AccountMeta::new_readonly(super::TOKEN, false),
            AccountMeta::new_readonly(super::TOKEN, false),
            AccountMeta::new_readonly(instructions_sysvar(), false),
        ],
    )
}

/// The instructions sysvar, which klend's redeem introspects.
pub fn instructions_sysvar() -> Pubkey {
    "Sysvar1nstructions1111111111111111111111111"
        .parse()
        .unwrap()
}

/// The oracle accounts a reserve's `config.token_info` names, `None` where it names none
/// (klend's `NULL_PUBKEY` or the default key), which `refresh_reserve` must be passed exactly:
/// klend refuses any other account in a slot whose oracle is configured, and anything but its
/// own id in one that is not.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Oracles {
    pub pyth: Option<Pubkey>,
    pub switchboard_price: Option<Pubkey>,
    pub switchboard_twap: Option<Pubkey>,
    pub scope_prices: Option<Pubkey>,
}

impl Oracles {
    /// Read from a reserve account's data.
    pub fn of_reserve(data: &[u8]) -> Self {
        use klend_layout as k;
        let at = |offset: usize| {
            let key = Pubkey::new_from_array(data[offset..offset + 32].try_into().unwrap());
            let null: Pubkey = k::NULL_PUBKEY.parse().unwrap();
            (key != Pubkey::default() && key != null).then_some(key)
        };
        Oracles {
            pyth: at(k::TOKEN_INFO_PYTH_PRICE),
            switchboard_price: at(k::TOKEN_INFO_SWITCHBOARD_PRICE),
            switchboard_twap: at(k::TOKEN_INFO_SWITCHBOARD_TWAP),
            scope_prices: at(k::TOKEN_INFO_SCOPE_PRICE_FEED),
        }
    }
}

/// klend's `refresh_reserve`, with the oracle accounts the reserve's config names and klend's
/// own id in the slots of those it has none of, as a keeper sends it
/// (`packages/keeper-jobs/lending-amm.ts`). Accounts as klend 1.28 declares them. The VM has no
/// live oracle: [`super::Env::refresh_reserve_instruction`] writes what klend reads first.
pub fn refresh_reserve(fixtures: &Fixtures, lent: usize, oracles: &Oracles) -> Instruction {
    let name = lent_name(lent);
    let optional =
        |oracle: Option<Pubkey>| AccountMeta::new_readonly(oracle.unwrap_or(klend()), false);
    Instruction::new_with_bytes(
        klend(),
        &klend_discriminator("refresh_reserve"),
        vec![
            AccountMeta::new(fixtures.address(&format!("reserve-{name}")), false),
            AccountMeta::new_readonly(fixtures.address("lending-market"), false),
            optional(oracles.pyth),
            optional(oracles.switchboard_price),
            optional(oracles.switchboard_twap),
            optional(oracles.scope_prices),
        ],
    )
}

/// klend's `refresh_obligation` for an obligation whose only reserve is `LENT_MINTS[lent]`'s,
/// passed after the two declared accounts as klend expects (deposits, then borrows).
pub fn refresh_obligation(fixtures: &Fixtures, lent: usize, obligation: &Pubkey) -> Instruction {
    let name = lent_name(lent);
    Instruction::new_with_bytes(
        klend(),
        &klend_discriminator("refresh_obligation"),
        vec![
            AccountMeta::new_readonly(fixtures.address("lending-market"), false),
            AccountMeta::new(*obligation, false),
            AccountMeta::new_readonly(fixtures.address(&format!("reserve-{name}")), false),
        ],
    )
}

/// klend's `socialize_loss { liquidity_amount }`: the lending market's owner forgives up to
/// `liquidity_amount` of an obligation's debt to `LENT_MINTS[lent]`'s reserve, which lowers the
/// reserve's total supply, and so its rate. klend requires `refresh_reserve` and
/// `refresh_obligation` right before it in the same transaction.
pub fn socialize_loss(
    fixtures: &Fixtures,
    lent: usize,
    owner: &Pubkey,
    obligation: &Pubkey,
    liquidity_amount: u64,
) -> Instruction {
    let name = lent_name(lent);
    let mut data = klend_discriminator("socialize_loss").to_vec();
    data.extend_from_slice(&liquidity_amount.to_le_bytes());
    Instruction::new_with_bytes(
        klend(),
        &data,
        vec![
            AccountMeta::new_readonly(*owner, true),
            AccountMeta::new(*obligation, false),
            AccountMeta::new_readonly(fixtures.address("lending-market"), false),
            AccountMeta::new(fixtures.address(&format!("reserve-{name}")), false),
            AccountMeta::new_readonly(instructions_sysvar(), false),
        ],
    )
}

/// Byte offsets in klend 1.28.0's accounts (1.28.1's, 1.29.0's and 1.30.0's are the same) that only the tests edit,
/// read from the Rust structs and checked against the generated layouts of Kamino's
/// MIT-licensed SDK (`@kamino-finance/klend-sdk`, as `scripts/kamino-devnet` pins it).
pub mod klend_layout {
    /// The lending market's owner, who signs `socialize_loss`.
    pub const MARKET_OWNER: usize = 24;
    /// The lending market's `price_refresh_trigger_to_max_age_pct`: klend 1.28.0 (devnet's)
    /// reads a reserve's oracle at a refresh once its saved price is this share of its maximum
    /// age old; at 0, the value both dumps hold and the one the tests' refresh keeps, it reads
    /// it at every refresh. klend 1.28.1 and later (mainnet runs 1.30.0 since slot 488,191,752)
    /// read the oracle at every refresh and keep this byte as `reserved2`.
    pub const MARKET_PRICE_REFRESH_TRIGGER_PCT: usize = 125;
    /// A reserve's `last_update.slot` (u64) and `last_update.timestamp` (u32), from which klend
    /// accrues interest at a refresh.
    pub const RESERVE_LAST_UPDATE_SLOT: usize = 16;
    pub const RESERVE_LAST_UPDATE_TIMESTAMP: usize = 28;
    /// A reserve's `last_update.price_status` byte.
    pub const RESERVE_PRICE_STATUS: usize = 25;
    /// A reserve's debt farm, which klend refreshes around `socialize_loss` when it is set.
    pub const RESERVE_FARM_DEBT: usize = 96;
    /// A reserve's `liquidity.market_price_sf` (u128, 60 fractional bits), its saved price.
    pub const RESERVE_MARKET_PRICE_SF: usize = 248;
    /// A reserve's `liquidity.market_price_last_updated_ts`.
    pub const RESERVE_PRICE_UPDATED_AT: usize = 264;
    /// A reserve's `config.token_info`: the Scope prices account it reads and its price and
    /// twap chains (`[u16; 4]` each, ended by `u16::MAX`), its Switchboard price and twap
    /// aggregators and its Pyth price account. `programs/lending-amm/scripts/kamino.ts` reads the
    /// same four oracle keys; the two chains' offsets follow the Scope key's 32 bytes, and only
    /// klend's refresh in `tests/kamino.rs` checks them.
    pub const TOKEN_INFO_SCOPE_PRICE_FEED: usize = 5_112;
    pub const TOKEN_INFO_SCOPE_PRICE_CHAIN: usize = 5_144;
    pub const TOKEN_INFO_SCOPE_TWAP_CHAIN: usize = 5_152;
    pub const TOKEN_INFO_SWITCHBOARD_PRICE: usize = 5_160;
    pub const TOKEN_INFO_SWITCHBOARD_TWAP: usize = 5_192;
    pub const TOKEN_INFO_PYTH_PRICE: usize = 5_224;
    /// The key klend's configs hold for an oracle they do not use.
    pub const NULL_PUBKEY: &str = "nu11111111111111111111111111111111111111111";
    /// Scope's program, which owns its prices accounts.
    pub const SCOPE_PROGRAM: &str = "HFn8GnPADiny6XqUoWE8uRPPxb29ikn4yTuPa9MF2fWJ";
    /// A Scope `OraclePrices` account (`scope-types`, which klend reads it with): the Anchor
    /// discriminator `sha256("account:OraclePrices")[..8]`, the oracle mappings' key, then 512
    /// `DatedPrice`s of 56 bytes from byte 40, each a price (`value: u64`, `exp: u64`, the price
    /// being `value / 10^exp`), its `last_updated_slot` and its `unix_timestamp` (u64 each),
    /// then 24 bytes of generic data. Checked against mainnet's live account on 2026-12-08.
    pub const SCOPE_PRICES_DISCRIMINATOR: [u8; 8] = [89, 128, 118, 221, 6, 72, 180, 146];
    pub const SCOPE_PRICES_LEN: usize = 28_712;
    pub const SCOPE_PRICES_ENTRIES: usize = 40;
    pub const SCOPE_DATED_PRICE_LEN: usize = 56;
    /// The Pyth receiver, which owns Pyth's price update accounts, devnet's reserves' oracles.
    pub const PYTH_RECEIVER: &str = "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ";
    /// A Pyth `PriceUpdateV2` account (`pyth-solana-receiver-sdk`, which klend reads it with):
    /// the Anchor discriminator `sha256("account:PriceUpdateV2")[..8]`, the write authority, the
    /// verification level (`Full`, one byte, the only one klend accepts), then the price
    /// message: the feed id, the price (i64), its confidence (u64), the exponent (i32, the price
    /// being `price x 10^exponent`), the publish time and the one before it (i64 each), the EMA
    /// price, which klend takes as the twap, and its confidence; then the slot it was posted
    /// in. 134 bytes, the last unused, as devnet's two live accounts were on 2026-12-08
    /// (`programs/lending-amm/scripts/kamino_accounts.py` edits the same publish time).
    pub const PYTH_PRICE_UPDATE_DISCRIMINATOR: [u8; 8] = [34, 241, 35, 99, 157, 126, 244, 205];
    pub const PYTH_PRICE_UPDATE_LEN: usize = 134;
    pub const PYTH_VERIFICATION_LEVEL: usize = 40;
    pub const PYTH_VERIFIED_FULLY: u8 = 1;
    pub const PYTH_PRICE: usize = 73;
    pub const PYTH_EXPONENT: usize = 89;
    pub const PYTH_PUBLISH_TIME: usize = 93;
    pub const PYTH_PREVIOUS_PUBLISH_TIME: usize = 101;
    pub const PYTH_EMA_PRICE: usize = 109;
    pub const PYTH_POSTED_SLOT: usize = 125;
    /// A reserve's `liquidity.cumulative_borrow_rate_bsf`, 48 bytes.
    pub const RESERVE_CUMULATIVE_BORROW_RATE: usize = 296;
    /// An obligation's size, discriminator included.
    pub const OBLIGATION_LEN: usize = 3_344;
    pub const OBLIGATION_LENDING_MARKET: usize = 32;
    pub const OBLIGATION_OWNER: usize = 64;
    /// `borrows[0]`: its reserve, its cumulative borrow rate (48 bytes), when it was borrowed
    /// and how much is borrowed (u128, 60 fractional bits).
    pub const OBLIGATION_BORROW_RESERVE: usize = 1_208;
    pub const OBLIGATION_BORROW_RATE: usize = 1_240;
    pub const OBLIGATION_BORROWED_AT: usize = 1_288;
    pub const OBLIGATION_BORROWED_SF: usize = 1_296;
    pub const OBLIGATION_HAS_DEBT: usize = 2_287;
    /// Every price check klend makes passed (`PriceStatusFlags::ALL_CHECKS`).
    pub const ALL_PRICE_CHECKS: u8 = 0b11_1111;
    /// `sha256("account:Obligation")[..8]`.
    pub const OBLIGATION_DISCRIMINATOR: [u8; 8] = [168, 206, 141, 106, 88, 76, 172, 167];
}
