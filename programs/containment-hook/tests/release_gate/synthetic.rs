//! The release gate's synthetic copies of clusters: LiteSVM runs through the real router with
//! the hook and the strategies built from this tree, saved as `scripts/gate_snapshot.py`
//! saves a cluster: one account file per account in the solana CLI's JSON, `holders.json`
//! with every Token-2022 account of each contained mint, and a `manifest.json` marked
//! synthetic, whose genesis hash is no cluster's.
//!
//! The committed fixture, `tests/fixtures/release-gate/synthetic-buy-wall/` ([`synthesize`]):
//! devnet held no buy wall home market when the gate learned them (#373), so this run makes
//! two.
//!
//! - Token A, contained: launched on a buy wall market at IMD's launch values with a goal of
//!   1 SOL of fees and a deadline 30 days on, then bought and partly sold back by two traders,
//!   so its market has collected fees below the goal and holders outside the vault.
//! - Token B, unlocked: launched the same way with a deadline a day on, traded, and unlocked
//!   by a stranger at its deadline, before token A was launched.
//!
//! [`synthesize`] writes it; `the_buy_wall_fixture_is_made_by_the_synthetic_run`, an ignored
//! test, runs it into a folder of your choosing (see its docs).
//!
//! The tests also make copies of their own into temporary folders, each holding one home
//! market a third party can leave the gate to find (hardening of #374):
//! [`waiting_buy_wall_home`] and [`waiting_tax_home`], bound and never seeded (C003), and
//! [`hostile_price_home`], seeded at a price where 0.01 SOL buys at most one unit (C025).

use std::collections::BTreeMap;
use std::path::Path;

use base64::Engine;
use litesvm::LiteSVM;
use pipeline_client::{pda, Pubkey};
use solana_signer::Signer;

use super::bw;
use super::support as tax;

/// What the fixture's manifest names as its cluster: no cluster's genesis hash, so the gate
/// never holds it to devnet's records.
pub const GENESIS_HASH: &str = "synthetic: a LiteSVM run of tests/release_gate/synthetic.rs";
/// Where the run's clock starts: a devnet-like slot and Unix time (2026-12-09).
const START_SLOT: u64 = 530_000_000;
const START_TIME: i64 = 1_797_120_000;

/// The account file `gate_snapshot.py` writes for an account.
fn account_json(address: &Pubkey, account: &solana_account::Account) -> serde_json::Value {
    serde_json::json!({
        "pubkey": address.to_string(),
        "account": {
            "lamports": account.lamports,
            "data": [base64::engine::general_purpose::STANDARD.encode(&account.data), "base64"],
            "owner": account.owner.to_string(),
            "executable": account.executable,
            "rentEpoch": 0,
            "space": account.data.len(),
        },
    })
}

fn write_json(path: &Path, value: &serde_json::Value) -> Result<(), String> {
    std::fs::write(path, serde_json::to_string_pretty(value).unwrap() + "\n")
        .map_err(|e| format!("{}: {e}", path.display()))
}

/// One binding as `gate_snapshot.py` copies it: its config and validation account, and the
/// accounts its home market names (the router `Market`, the market state, both mints and
/// vaults, and both fee accounts).
pub struct Binding {
    pub mint: Pubkey,
    pub config: Pubkey,
    pub validation: Pubkey,
    pub market: Pubkey,
    pub market_state: Pubkey,
    pub mints: [Pubkey; 2],
    pub token_programs: [Pubkey; 2],
    pub vaults: [Pubkey; 2],
    /// The contained mint's Token-2022 accounts, as `gate_snapshot.py` lists them in
    /// `holders.json`; `None` for a token already unlocked, which it does not read.
    pub holders: Option<Vec<Pubkey>>,
}

impl Binding {
    /// A binding on a buy wall home market.
    pub fn buy_wall(mint: Pubkey, market: &bw::Market, holders: Option<Vec<Pubkey>>) -> Self {
        Binding {
            mint,
            config: bw::config_pda(&mint),
            validation: bw::hook_pda(b"extra-account-metas", &mint),
            market: market.market,
            market_state: market.market_state,
            mints: market.mints(),
            token_programs: market.token_programs(),
            vaults: market.vaults(),
            holders,
        }
    }

    /// A binding on a tax AMM home market.
    pub fn tax(mint: Pubkey, market: &tax::Market, holders: Option<Vec<Pubkey>>) -> Self {
        Binding {
            mint,
            config: tax::config_pda(&mint),
            validation: tax::validation_pda(&mint),
            market: market.market,
            market_state: market.market_state,
            mints: market.mints,
            token_programs: market.token_programs,
            vaults: market.vaults,
            holders,
        }
    }

    fn accounts(&self) -> Vec<Pubkey> {
        let mut accounts = vec![self.config, self.validation, self.market, self.market_state];
        accounts.extend(self.mints);
        accounts.extend(self.vaults);
        for (mint, program) in self.mints.iter().zip(self.token_programs) {
            accounts.push(pda::fee_account(&self.market, mint, &program));
        }
        accounts
    }
}

/// Saves `bindings` as they stand in `svm` into `dir`, which must be empty or new, as
/// `gate_snapshot.py` saves a cluster, with `note` in the manifest. A fee account the VM does
/// not hold is listed as missing, as the script lists one the cluster does not hold.
pub fn save(svm: &LiteSVM, dir: &Path, bindings: &[Binding], note: &str) -> Result<(), String> {
    if dir.exists()
        && std::fs::read_dir(dir)
            .map_err(|e| e.to_string())?
            .next()
            .is_some()
    {
        return Err(format!("{} is not empty", dir.display()));
    }
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let mut configs: Vec<Pubkey> = bindings.iter().map(|b| b.config).collect();
    configs.sort();
    let mut validations: Vec<Pubkey> = bindings.iter().map(|b| b.validation).collect();
    validations.sort();
    let mut addresses: Vec<Pubkey> = bindings.iter().flat_map(Binding::accounts).collect();
    addresses.sort();
    addresses.dedup();
    let mut files = vec![];
    let mut missing = vec![];
    for address in &addresses {
        let Some(account) = svm.get_account(address) else {
            let fee_account = bindings.iter().any(|b| {
                (0..2).any(|i| {
                    pda::fee_account(&b.market, &b.mints[i], &b.token_programs[i]) == *address
                })
            });
            if fee_account {
                missing.push(address.to_string());
                continue;
            }
            return Err(format!(
                "{address}, an account of a binding, does not exist"
            ));
        };
        let file = format!("{address}.json");
        write_json(&dir.join(&file), &account_json(address, &account))?;
        files.push(file);
    }
    files.sort();

    // Every Token-2022 account of each contained mint, as gate_snapshot.py reads them (H002).
    let mut held = BTreeMap::new();
    for binding in bindings {
        let Some(holders) = &binding.holders else {
            continue;
        };
        let accounts: Vec<serde_json::Value> = holders
            .iter()
            .filter_map(|address| Some((address, svm.get_account(address)?)))
            .map(|(address, account)| {
                serde_json::json!({
                    "pubkey": address.to_string(),
                    "data": base64::engine::general_purpose::STANDARD.encode(&account.data),
                })
            })
            .collect();
        held.insert(
            binding.mint.to_string(),
            serde_json::json!({
                "source": "the synthetic run's own record of the accounts it made",
                "accounts": accounts,
            }),
        );
    }
    write_json(
        &dir.join("holders.json"),
        &serde_json::to_value(held).unwrap(),
    )?;

    let clock: solana_clock::Clock = svm.get_sysvar();
    let keys = |list: &[Pubkey]| list.iter().map(|k| k.to_string()).collect::<Vec<_>>();
    write_json(
        &dir.join("manifest.json"),
        &serde_json::json!({
            "program": bw::hook_id().to_string(),
            "url": "synthetic",
            "genesis_hash": GENESIS_HASH,
            "slot": clock.slot,
            "unix_timestamp": clock.unix_timestamp,
            "deployed": true,
            "configs": keys(&configs),
            "validation_accounts": keys(&validations),
            "accounts": files,
            "fee_accounts_missing": missing,
            "holders": "holders.json",
            "programs": {},
            "note": note,
        }),
    )
}

/// Runs the synthetic launch of the committed fixture and saves it into `dir`, which must be
/// empty or new.
pub fn synthesize(dir: &Path) -> Result<(), String> {
    let mut env = bw::hook_env();
    env.set_clock(START_SLOT, START_TIME);

    // Token B: launched, traded and unlocked at its deadline.
    let unlocked = bw::launch(&mut env, bw::GOAL, bw::DAY);
    let trader = bw::trader(&mut env, &unlocked.mint, 2 * bw::SOL);
    let bought = bw::buy(&mut env, &unlocked, &trader, bw::SOL / 5);
    bw::sell(&mut env, &unlocked, &trader, bought / 2);
    env.set_clock(START_SLOT + 216_000, START_TIME + bw::DAY);
    let stranger = bw::stranger(&mut env);
    bw::unlock_by(&mut env, &unlocked, &stranger)?;

    // Token A: launched and traded, still contained, its fees below the goal.
    env.next_slot();
    let contained = bw::launch(&mut env, bw::GOAL, 30 * bw::DAY);
    let mut holders = vec![
        contained.market.token_vault,
        pda::fee_account(&contained.market.market, &contained.mint, &bw::TOKEN_2022),
        pda::associated_token(&env.admin.pubkey(), &contained.mint, &bw::TOKEN_2022),
    ];
    for lamports in [bw::SOL / 10, bw::SOL / 4] {
        let trader = bw::trader(&mut env, &contained.mint, 2 * bw::SOL);
        let bought = bw::buy(&mut env, &contained, &trader, lamports);
        env.next_slot();
        bw::sell(&mut env, &contained, &trader, bought / 3);
        holders.push(pda::associated_token(
            &trader.pubkey(),
            &contained.mint,
            &bw::TOKEN_2022,
        ));
    }
    let fees = bw::FEES_COLLECTED;
    let state = env.market_state(&contained.market);
    let collected = u128::from_le_bytes(state[fees..fees + 16].try_into().unwrap());
    if collected == 0 || collected >= u128::from(bw::GOAL) {
        return Err(format!(
            "token A's market collected {collected} lamports of fees, not between 0 and the goal"
        ));
    }
    let note = format!(
        "Token A {} contained on its buy wall home market {} ({collected} of {} lamports of fees collected); token B {} unlocked at its deadline on {}",
        contained.mint, contained.market.market, bw::GOAL, unlocked.mint, unlocked.market.market
    );
    save(
        &env.svm,
        dir,
        &[
            Binding::buy_wall(unlocked.mint, &unlocked.market, None),
            Binding::buy_wall(contained.mint, &contained.market, Some(holders)),
        ],
        &note,
    )
}

/// A contained token bound to a buy wall home market that was never seeded, as a launcher
/// who stops between `bind` and the seed leaves it, or a third party plants it (C003): its
/// mint authority still live and nothing minted.
pub fn waiting_buy_wall_home(dir: &Path) -> Result<(), String> {
    let mut env = bw::hook_env();
    env.set_clock(START_SLOT, START_TIME);
    let (mint, market) = bw::contained_market(&mut env);
    let args = bw::BindArgs::new(&env, mint, &market);
    bw::bind(&mut env, &args)?;
    let note = format!(
        "{mint} bound to the buy wall home market {} and never seeded",
        market.market
    );
    save(
        &env.svm,
        dir,
        &[Binding::buy_wall(mint, &market, Some(vec![]))],
        &note,
    )
}

/// A contained token bound to a tax AMM home market that was never seeded (C003): its mint
/// authority still live and nothing minted.
pub fn waiting_tax_home(dir: &Path) -> Result<(), String> {
    let mut env = tax::hook_env();
    let mut clock: solana_clock::Clock = env.svm.get_sysvar();
    clock.slot = START_SLOT;
    clock.unix_timestamp = START_TIME;
    env.svm.warp_to_slot(START_SLOT);
    env.svm.set_sysvar(&clock);
    let (mint, market) = tax::contained_market(&mut env);
    tax::bind(&mut env, mint, &market)?;
    let note = format!(
        "{mint} bound to the tax AMM home market {} and never seeded",
        market.market
    );
    save(
        &env.svm,
        dir,
        &[Binding::tax(mint, &market, Some(vec![]))],
        &note,
    )
}

/// The seed of [`hostile_price_home`]: the cheapest seed C025 found at which 0.01 SOL buys at
/// most one unit, at a 3% fee and a 100% cap floor.
pub const HOSTILE_SEED_TOKENS: u64 = 455;
pub const HOSTILE_SEED_LAMPORTS: u64 = 2_197_802_198;

/// A contained token on a buy wall home market seeded at about 4.83 million lamports a unit,
/// so the gate's old fixed 0.01 SOL buy got one unit and its sell of half of it was zero
/// (C025).
pub fn hostile_price_home(dir: &Path) -> Result<(), String> {
    let mut env = bw::hook_env();
    env.set_clock(START_SLOT, START_TIME);
    let mut params = bw::params(env.admin.pubkey());
    params.fee_bps = 300;
    params.cap_floor_bps = 10_000;
    let (mint, market) = bw::contained_market_with(&mut env, &params);
    let args = bw::BindArgs::new(&env, mint, &market);
    bw::bind(&mut env, &args)?;
    bw::seed_with(
        &mut env,
        &mint,
        &market,
        HOSTILE_SEED_TOKENS,
        HOSTILE_SEED_LAMPORTS,
    )?;
    let holders = vec![
        market.token_vault,
        pda::fee_account(&market.market, &mint, &bw::TOKEN_2022),
        pda::associated_token(&env.admin.pubkey(), &mint, &bw::TOKEN_2022),
    ];
    let note = format!(
        "{mint} on the buy wall home market {} seeded with {HOSTILE_SEED_TOKENS} units against {HOSTILE_SEED_LAMPORTS} lamports at a 3% fee and a 100% cap floor",
        market.market
    );
    save(
        &env.svm,
        dir,
        &[Binding::buy_wall(mint, &market, Some(holders))],
        &note,
    )
}
