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
//! test, runs it into a folder of your choosing (see its docs). Since finding C001 of #374 the
//! run's markets pay their reward share to their own stake pools, the one rewards recipient
//! `bind` accepts; the committed fixture's were bound before that rule, naming another key,
//! and are kept, since a binding is never made again.
//!
//! The tests also make copies of their own into temporary folders, each holding one home
//! market a third party can leave the gate to find (hardening of #374):
//! [`waiting_buy_wall_home`] and [`waiting_tax_home`], bound and never seeded (C003), and
//! [`hostile_price_home`], seeded at a price where 0.01 SOL buys at most one unit (C025).
//! Round 2 of that hardening added tax AMM homes of the shapes no probe size can serve
//! ([`TaxHomeShape`]): a quote mint of 20 or more decimals (R2G-01), a virtual reserve that
//! prices two units past the probe's bound (R2G-02), two token units (R2-H1), three (R2G-03),
//! and one no buy of any size gets a unit of (every quote refused), each made with
//! [`tax_homes`].

use std::collections::BTreeMap;
use std::path::Path;

use base64::Engine;
use litesvm::LiteSVM;
use pipeline_client::{pda, Pubkey};
use solana_keypair::Keypair;
use solana_signer::Signer;

use super::bw;
use super::support as tax;
use super::{HolderRead, Snapshot};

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

/// `bindings` as they stand in `svm`, copied as `gate_snapshot.py` copies a cluster: every
/// account of each binding, sorted, the fee accounts the VM does not hold (as the script lists
/// those the cluster does not hold), and each contained mint's Token-2022 accounts.
struct Copied {
    accounts: Vec<(Pubkey, solana_account::Account)>,
    missing: Vec<Pubkey>,
    configs: Vec<Pubkey>,
    validations: Vec<Pubkey>,
    holders: BTreeMap<Pubkey, Vec<(Pubkey, Vec<u8>)>>,
}

fn copy(svm: &LiteSVM, bindings: &[Binding]) -> Result<Copied, String> {
    let mut configs: Vec<Pubkey> = bindings.iter().map(|b| b.config).collect();
    configs.sort();
    let mut validations: Vec<Pubkey> = bindings.iter().map(|b| b.validation).collect();
    validations.sort();
    let mut addresses: Vec<Pubkey> = bindings.iter().flat_map(Binding::accounts).collect();
    addresses.sort();
    addresses.dedup();
    let mut accounts = vec![];
    let mut missing = vec![];
    for address in &addresses {
        let Some(account) = svm.get_account(address) else {
            let fee_account = bindings.iter().any(|b| {
                (0..2).any(|i| {
                    pda::fee_account(&b.market, &b.mints[i], &b.token_programs[i]) == *address
                })
            });
            if fee_account {
                missing.push(*address);
                continue;
            }
            return Err(format!(
                "{address}, an account of a binding, does not exist"
            ));
        };
        accounts.push((*address, account));
    }
    // Every Token-2022 account of each contained mint, as gate_snapshot.py reads them (H002).
    let mut holders = BTreeMap::new();
    for binding in bindings {
        let Some(listed) = &binding.holders else {
            continue;
        };
        let found = listed
            .iter()
            .filter_map(|address| Some((*address, svm.get_account(address)?.data)))
            .collect();
        holders.insert(binding.mint, found);
    }
    Ok(Copied {
        accounts,
        missing,
        configs,
        validations,
        holders,
    })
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
    let copied = copy(svm, bindings)?;
    let mut files = vec![];
    for (address, account) in &copied.accounts {
        let file = format!("{address}.json");
        write_json(&dir.join(&file), &account_json(address, account))?;
        files.push(file);
    }
    files.sort();

    let mut held = BTreeMap::new();
    for (mint, accounts) in &copied.holders {
        let accounts: Vec<serde_json::Value> = accounts
            .iter()
            .map(|(address, data)| {
                serde_json::json!({
                    "pubkey": address.to_string(),
                    "data": base64::engine::general_purpose::STANDARD.encode(data),
                })
            })
            .collect();
        held.insert(
            mint.to_string(),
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
            "configs": keys(&copied.configs),
            "validation_accounts": keys(&copied.validations),
            "accounts": files,
            "fee_accounts_missing": keys(&copied.missing),
            "holders": "holders.json",
            "programs": {},
            "note": note,
        }),
    )
}

/// `bindings` as they stand in `svm`, as the gate would load them from a copy [`save`]
/// wrote, without writing one: how the gate reads the fresh markets it makes itself, under
/// the URL and genesis hash `name`, which is no cluster's.
pub fn snapshot_of(svm: &LiteSVM, bindings: &[Binding], name: &str) -> Result<Snapshot, String> {
    let copied = copy(svm, bindings)?;
    let clock: solana_clock::Clock = svm.get_sysvar();
    let holders = copied
        .holders
        .into_iter()
        .map(|(mint, accounts)| {
            let read = HolderRead {
                source: "the gate's own record of the accounts it made".into(),
                error: None,
                accounts,
            };
            (mint, read)
        })
        .collect();
    Ok(Snapshot {
        accounts: copied.accounts,
        slot: clock.slot,
        unix_timestamp: clock.unix_timestamp,
        url: name.into(),
        genesis_hash: name.into(),
        program: bw::hook_id(),
        deployed: true,
        configs: copied.configs,
        validation_accounts: copied.validations,
        holders: Some(holders),
    })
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

/// A tax AMM VM with the hook deployed and its clock at the run's start.
fn tax_env() -> tax::Env {
    let mut env = tax::hook_env();
    let mut clock: solana_clock::Clock = env.svm.get_sysvar();
    clock.slot = START_SLOT;
    clock.unix_timestamp = START_TIME;
    env.svm.warp_to_slot(START_SLOT);
    env.svm.set_sysvar(&clock);
    env
}

/// A contained token bound to a tax AMM home market that was never seeded, in `env`.
fn waiting_tax_binding(env: &mut tax::Env) -> Result<Binding, String> {
    let (mint, market) = tax::contained_market(env);
    tax::bind(env, mint, &market)?;
    Ok(Binding::tax(mint, &market, Some(vec![])))
}

/// A contained token bound to a tax AMM home market that was never seeded (C003): its mint
/// authority still live and nothing minted.
pub fn waiting_tax_home(dir: &Path) -> Result<(), String> {
    let mut env = tax_env();
    let binding = waiting_tax_binding(&mut env)?;
    let note = format!(
        "{} bound to the tax AMM home market {} and never seeded",
        binding.mint, binding.market
    );
    save(&env.svm, dir, &[binding], &note)
}

/// A contained token's tax AMM home market as anyone may shape their own and bind it, since
/// neither `bind`, the tax AMM nor the router limits any of these (hardening round 2 of #374):
/// its own SPL Token quote mint's decimals, a virtual reserve on the quote side, what the
/// seed puts in each side and the buy tax.
#[derive(Clone, Copy, Debug)]
pub struct TaxHomeShape {
    pub name: &'static str,
    pub quote_decimals: u8,
    /// On the quote side; 0 for none.
    pub virtual_reserve: u64,
    pub seed_tokens: u64,
    pub seed_quote: u64,
    pub buy_tax_bps: u16,
}

/// R2G-01: a quote mint of 20 decimals, at which `10^decimals` no longer fits a `u64`,
/// seeded deep enough that 0.01 of the quote mint buys plenty.
pub const QUOTE_OF_20_DECIMALS: TaxHomeShape = TaxHomeShape {
    name: "a quote mint of 20 decimals",
    quote_decimals: 20,
    virtual_reserve: 0,
    seed_tokens: 1_000_000_000_000,
    seed_quote: 10_000_000_000_000_000_000,
    buy_tax_bps: 100,
};

/// R2G-01: a quote mint of 30 decimals, at which even 0.01 of it is past the probe's bound.
pub const QUOTE_OF_30_DECIMALS: TaxHomeShape = TaxHomeShape {
    name: "a quote mint of 30 decimals",
    quote_decimals: 30,
    ..QUOTE_OF_20_DECIMALS
};

/// R2G-02: three token units against no real quote and a virtual reserve of 5e18, so every
/// buy up to the probe's bound quotes at most one unit, the last exactly one.
pub const PRICED_PAST_THE_PROBE: TaxHomeShape = TaxHomeShape {
    name: "three units priced past the probe by a virtual reserve",
    quote_decimals: 9,
    virtual_reserve: 5_000_000_000_000_000_000,
    seed_tokens: 3,
    seed_quote: 0,
    buy_tax_bps: 100,
};

/// R2-H1: two token units against 1e9 of real quote and 1e9 more virtual, so no buy of any
/// size quotes two units.
pub const THIN: TaxHomeShape = TaxHomeShape {
    name: "two token units",
    quote_decimals: 9,
    virtual_reserve: 1_000_000_000,
    seed_tokens: 2,
    seed_quote: 1_000_000_000,
    buy_tax_bps: 100,
};

/// R2G-03: three token units against 1,000,000 of real quote, so 0.01 of the quote mint
/// buys two of them and a second buy of that size, after it, gets none.
pub const SHALLOW: TaxHomeShape = TaxHomeShape {
    name: "three token units against 0.001 of the quote mint",
    quote_decimals: 9,
    virtual_reserve: 0,
    seed_tokens: 3,
    seed_quote: 1_000_000,
    buy_tax_bps: 100,
};

/// Three token units against no real quote and a virtual reserve of 1e19: the tax AMM
/// refuses every buy up to the probe's bound with `ZeroOutput` and every sell for want of
/// real quote, under any hook.
pub const UNQUOTABLE: TaxHomeShape = TaxHomeShape {
    name: "three units no buy of any size gets one of",
    quote_decimals: 9,
    virtual_reserve: 10_000_000_000_000_000_000,
    seed_tokens: 3,
    seed_quote: 0,
    buy_tax_bps: 100,
};

/// A contained token launched in `env` on a tax AMM home market of `shape`, as a launch does
/// it (the market, `bind`, the seed tokens minted, the mint authority revoked, then the tax
/// AMM's `seed` through the hook), against a new SPL Token quote mint with no authorities.
fn tax_home_binding(env: &mut tax::Env, shape: &TaxHomeShape) -> Result<Binding, String> {
    use tax::{TOKEN, TOKEN_2022};
    let mint = tax::contained_mint(env);
    let quote = env.create_mint_with(
        &TOKEN,
        tax::MintOptions {
            decimals: shape.quote_decimals,
            ..tax::MintOptions::default()
        },
    );
    let seeder = Keypair::new();
    env.svm
        .airdrop(&seeder.pubkey(), tax::SOL)
        .map_err(|e| format!("{e:?}"))?;
    let mut params = tax::quote_taxed_params(&seeder.pubkey(), 1);
    params.virtual_side = 1;
    params.virtual_reserve = shape.virtual_reserve;
    params.buy_tax_bps = shape.buy_tax_bps;
    let market = env.create_tax_market([(mint, TOKEN_2022), (quote, TOKEN)], &params)?;
    tax::bind(env, mint, &market)?;
    let holder = tax::token_2022_account(env, &seeder.pubkey(), &mint);
    tax::mint_to(env, &mint, &holder, shape.seed_tokens)?;
    tax::revoke_mint_authority(env, &mint);
    env.write_token_account(&quote, &TOKEN, &seeder.pubkey(), shape.seed_quote);
    env.seed_with(
        &market,
        &seeder,
        [shape.seed_tokens, shape.seed_quote],
        tax::hook_tail(&mint),
    )
    .map_err(|why| format!("{}: the seed failed: {why}", shape.name))?;
    let holders = vec![market.vaults[0], tax::fee_account(&market, &mint), holder];
    Ok(Binding::tax(mint, &market, Some(holders)))
}

/// A copy holding one contained token on a tax AMM home of each of `shapes`, and, when
/// `waiting`, one more bound to a tax AMM home never seeded; the mints, in that order.
pub fn tax_homes(
    dir: &Path,
    shapes: &[TaxHomeShape],
    waiting: bool,
) -> Result<Vec<Pubkey>, String> {
    let mut env = tax_env();
    let mut bindings = vec![];
    let mut notes = vec![];
    for shape in shapes {
        let binding = tax_home_binding(&mut env, shape)?;
        notes.push(format!(
            "{} on a tax AMM home of {}",
            binding.mint, shape.name
        ));
        bindings.push(binding);
    }
    if waiting {
        let binding = waiting_tax_binding(&mut env)?;
        notes.push(format!(
            "{} bound to a tax AMM home never seeded",
            binding.mint
        ));
        bindings.push(binding);
    }
    save(&env.svm, dir, &bindings, &notes.join("; "))?;
    Ok(bindings.iter().map(|binding| binding.mint).collect())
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
