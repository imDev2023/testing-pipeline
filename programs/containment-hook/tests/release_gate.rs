//! The containment hook's release gate (hardening findings H011, H002 and R2T-01 to R2T-06,
//! #74): before a new build replaces the one deployed, it must serve every config the
//! deployed build wrote, so a redeploy strands no contained token. Tokens contained before it
//! must still trade in their home market and still unlock; appending even one byte to
//! `Config` would keep trading working but make every `unlock` fail, which nothing else would
//! notice until a deadline.
//!
//! `scripts/gate_snapshot.py` reads every account the hook owns on a cluster (the census),
//! copies every config with the accounts its binding names (the mint, the validation account,
//! the router `Market`, the market state, both mints and vaults and both fee accounts) and the
//! Token-2022 accounts of each contained mint, and writes a `manifest.json` naming the
//! program, the cluster's genesis hash, its clock, whether the hook is deployed, the census
//! and every file it wrote. The gate loads only what the manifest lists into LiteSVM with the
//! build under test, after the router's own setup ([`Env::new`]), its clock at the snapshot's
//! slot and Unix time, and checks:
//!
//! - the census: the snapshot is of the build's own program id, every config and validation
//!   account the manifest lists is there and pairs up, no other hook-owned account is, the
//!   hook deployed with no config at all is refused unless `HOOK_GATE_ALLOW_EMPTY` says why,
//!   and on devnet (known by its genesis hash) every config of the committed fixture and of
//!   every contained mint a devnet record in `deployments/` names (as the freeze gate reads
//!   them, C044) is still there unless
//!   `HOOK_GATE_ALLOW_FEWER` says why, and the hook `deployments/devnet.json` records is
//!   deployed (R2T-01, R2T-04, R2T-05);
//! - that a fresh mint binds to a fresh tax AMM home market on the router with the candidate,
//!   and is seeded through the hook (R2T-03), and another to a buy wall AMM market of its own,
//!   seeded by the buy wall AMM's `seed` through the hook (#373), each on the strategy the
//!   cluster runs when given (with `HOOK_GATE_ALLOW_STALE_BUY_WALL` set to why, the buy wall
//!   one on this tree's build when the cluster's cannot run this tree's launch, R2G-05); and
//!   on each of those fresh markets every step below that a contained token gets, none ever
//!   excused, so every run tries every rule of the hook whatever the cluster holds (R2G-04);
//! - for every config, in a VM of its own: the candidate's `Config` decodes the bytes and
//!   serialises them back identically;
//! - for each token still contained, on a tax AMM or a buy wall AMM home market (the VM
//!   registers both with the router, each strategy the cluster's build when given; both are
//!   given whenever the cluster runs them, home market or not, C005, R2-03): any router fee
//!   account of the home market the cluster lacks created with `init_fee_account`, as anyone
//!   may (C043); the home's status read through its strategy's own crate, which only the
//!   strategy's seed changes (C003); on a home open for trading, a buy into a fresh keypair
//!   account without `ImmutableOwner` refused with `DestinationOwnerCanChange` (H001), at a
//!   size the strategy quotes a unit for and on the state it priced, so only the hook can
//!   refuse it (R2G-03); a router buy, sized by doubling 0.01 of the quote mint (worked out
//!   wide, so no number of decimals overflows, R2G-01) until the strategy quotes at least two
//!   units (C025), into a fresh associated token account the associated token program
//!   creates; a direct `Execute` refused with `NotTransferring`; a sell of half of it back,
//!   at least one unit; where the sell pays Pipeline's fee in the token, the fee arriving in
//!   the fee account and a `sweep_fees` of it with the hook tail (R2T-03); a wallet-to-wallet
//!   `transfer_checked` refused with `TransferRefused`; on a buy wall home, `fees_collected`
//!   growing by exactly each swap's fee by the buy wall AMM's own rule and on no other step
//!   (C042); on a home waiting for its seed, only the direct `Execute` and the transfer
//!   refused, the trades recorded as not run. Every step runs whatever the ones before it did,
//!   the trader's account credited in the VM where a buy delivered nothing (R2G-04). Then,
//!   whatever the trades did, each in a fresh VM: `unlock` refused with `UnlockNotDue` unless
//!   it is already due; with the market state's counter written through its strategy's own
//!   account (a tax market's `tax_collected` through the tax AMM's `TaxMarket`, a buy wall
//!   market's `fees_collected` through the buy wall AMM's zero-copy `MarketState`, `HOOK-58`),
//!   `unlock` refused one below the goal before the deadline and passing at the goal, logging
//!   the goal (R2T-02); then, with the clock at its deadline, `unlock` succeeds; each unlock
//!   clears both of the mint's hook fields and changes the config only by `unlocked_at`;
//! - for each token already unlocked: `unlock` refused with `AlreadyUnlocked`.
//!
//! A failed trade or refusal step of a config copied from the cluster (the probe's sizing
//! being the buy's) is excused, and recorded as such in the step and in the report's list,
//! only when the deployed hook (`HOOK_GATE_DEPLOYED`), run on the same config, gets the
//! identical outcome and the failure did not start in the hook: the same instruction error
//! starting in the same program, which is not the hook (`POOL4-46` as review finding R2G-01
//! tightened it, C003), or for a failure no program raised, the same message (round 2 of
//! #374, `HOOK-67`). A refusal the hook let through, the decode, the home market's reading,
//! the unlock steps and everything on the gate's own fresh markets always count. A panic
//! while reading a config is that config's counted failure, never an abort of the gate.
//!
//! For each token still contained it also reports, as a warning and never a refusal, the
//! balances held in Token-2022 accounts whose owner can change (no `ImmutableOwner`), which
//! the hook's rule cannot reach (H002), and whether the accounts found add up to the supply.
//!
//! On devnet it also checks that the tax AMM and the buy wall AMM compiled into the hook
//! (`containment_hook::config::TAX_AMM_PROGRAM_ID` and `BUY_WALL_AMM_PROGRAM_ID`) are the ones
//! `deployments/devnet.json` records (H072, #373).
//!
//! - In every `cargo test`, the gate runs the build under test, with the tax AMM build the
//!   harness loads, against `tests/fixtures/release-gate/devnet/`, devnet's six configs copied
//!   on 2026-11-23, three of them still contained (the program dumps are not committed), and
//!   against `tests/fixtures/release-gate/synthetic-buy-wall/`, two buy wall home markets a
//!   LiteSVM run made (`release_gate/synthetic.rs`), one token still contained, since devnet
//!   held none when the gate learned them (#373); `gate_snapshot.py` itself runs against a
//!   stand-in cluster serving that fixture (`release_gate/stub_rpc.py`).
//! - `scripts/pre-deploy.sh`, which `scripts/deploy-devnet.sh` runs on the very bytes it is
//!   about to deploy, copies the cluster afresh and runs
//!   [`the_release_gate_passes_the_candidate_on_the_clusters_configs`] on it:
//!
//! ```sh
//! HOOK_GATE_SNAPSHOT=<dir> HOOK_GATE_CANDIDATE=<containment_hook.so> HOOK_GATE_PROGRAM=<id> \
//!   [HOOK_GATE_TAX_AMM=<dir>/tax_amm_deployed.so] \
//!   [HOOK_GATE_BUY_WALL_AMM=<dir>/buy_wall_amm_deployed.so] [HOOK_GATE_DEPLOYED=<dir>/deployed.so] \
//!   [HOOK_GATE_REPORT=<report.json>] [HOOK_GATE_ALLOW_EMPTY=<why>] [HOOK_GATE_ALLOW_FEWER=<why>] \
//!   [HOOK_GATE_ALLOW_STALE_BUY_WALL=<why>] cargo test -p containment-hook --test release_gate -- --ignored --exact \
//!   the_release_gate_passes_the_candidate_on_the_clusters_configs
//! ```
//!
//! The v1 layout of `Config` is frozen (H011): [`config_v1_bytes_are_pinned`] pins it.

// The buy wall AMM's harness beside the tax AMM's: both load the shared ceiling table.
#[allow(clippy::duplicate_mod)]
mod buy_wall_support;
#[allow(clippy::duplicate_mod)]
mod support;
#[path = "release_gate/synthetic.rs"]
mod synthetic;

use buy_wall_support as bw;

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use anchor_lang::{AccountDeserialize, AccountSerialize, Discriminator};
use base64::Engine;
use containment_hook::mint::TransferHook;
use containment_hook::{tax_market, terms, Config, HookError};
use litesvm::types::TransactionMetadata;
use pipeline_client::{self as client, pda, Instruction, Pubkey};
use solana_keypair::Keypair;
use solana_signer::Signer;
use support::*;

/// The files of a snapshot folder that are not accounts.
const MANIFEST_FILE: &str = "manifest.json";
const HOLDERS_FILE: &str = "holders.json";
/// Devnet's genesis hash, by which the gate knows devnet whatever RPC served it (R2T-04).
const DEVNET_GENESIS_HASH: &str = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
/// The validation account's size: the extra account metas `bind` writes for every mint.
const VALIDATION_LEN: usize = 51;

/// The Token-2022 accounts of one contained mint, as the snapshot found them (H002).
#[derive(Clone, Debug, Default)]
struct HolderRead {
    /// How they were found (a `getProgramAccounts`, or the mint's transaction history).
    source: String,
    /// Why they could not be read, when they could not.
    error: Option<String>,
    accounts: Vec<(Pubkey, Vec<u8>)>,
}

/// A copy of a cluster's bindings, as `scripts/gate_snapshot.py` writes it.
#[derive(Clone)]
struct Snapshot {
    accounts: Vec<(Pubkey, solana_account::Account)>,
    slot: u64,
    unix_timestamp: i64,
    url: String,
    genesis_hash: String,
    /// The program the census read.
    program: Pubkey,
    /// Whether the program is deployed on the cluster.
    deployed: bool,
    /// The census: every config and validation account the program owns.
    configs: Vec<Pubkey>,
    validation_accounts: Vec<Pubkey>,
    /// Each contained mint's Token-2022 accounts; `None` when the snapshot has none.
    holders: Option<BTreeMap<Pubkey, HolderRead>>,
}

fn read_json(path: &Path) -> Result<serde_json::Value, String> {
    let text = std::fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
    serde_json::from_str(&text).map_err(|e| format!("{}: {e}", path.display()))
}

fn keys(value: &serde_json::Value, field: &str) -> Result<Vec<Pubkey>, String> {
    value[field]
        .as_array()
        .ok_or(format!("the manifest has no {field} list"))?
        .iter()
        .map(|key| {
            key.as_str()
                .and_then(|key| key.parse().ok())
                .ok_or(format!("{field} lists {key}, not an address"))
        })
        .collect()
}

fn account_file(path: &Path) -> Result<(Pubkey, solana_account::Account), String> {
    let record = read_json(path)?;
    let account = &record["account"];
    let bad = || {
        format!(
            "{} is not an account in the solana CLI's JSON",
            path.display()
        )
    };
    let data = base64::engine::general_purpose::STANDARD
        .decode(account["data"][0].as_str().ok_or_else(bad)?)
        .map_err(|_| bad())?;
    Ok((
        record["pubkey"]
            .as_str()
            .and_then(|key| key.parse().ok())
            .ok_or_else(bad)?,
        solana_account::Account {
            lamports: account["lamports"].as_u64().ok_or_else(bad)?,
            data,
            owner: account["owner"]
                .as_str()
                .and_then(|key| key.parse().ok())
                .ok_or_else(bad)?,
            executable: account["executable"].as_bool().ok_or_else(bad)?,
            rent_epoch: 0,
        },
    ))
}

fn holders_file(path: &Path) -> Result<BTreeMap<Pubkey, HolderRead>, String> {
    let record = read_json(path)?;
    let mut holders = BTreeMap::new();
    for (mint, read) in record.as_object().ok_or("holders.json is not an object")? {
        let mint: Pubkey = mint
            .parse()
            .map_err(|_| format!("holders.json names {mint}, not a mint"))?;
        let mut accounts = vec![];
        for entry in read["accounts"].as_array().cloned().unwrap_or_default() {
            let address = entry["pubkey"]
                .as_str()
                .and_then(|key| key.parse().ok())
                .ok_or("a holder without an address")?;
            let data = base64::engine::general_purpose::STANDARD
                .decode(entry["data"].as_str().unwrap_or_default())
                .map_err(|e| format!("holder {address}: {e}"))?;
            accounts.push((address, data));
        }
        holders.insert(
            mint,
            HolderRead {
                source: read["source"].as_str().unwrap_or_default().to_string(),
                error: read["error"].as_str().map(str::to_string),
                accounts,
            },
        );
    }
    Ok(holders)
}

/// The snapshot in `dir`: exactly the accounts its manifest lists, and nothing it does not
/// (R2T-06), with the census and the cluster's clock when they were read.
fn load_snapshot(dir: &Path) -> Result<Snapshot, String> {
    let manifest = read_json(&dir.join(MANIFEST_FILE))?;
    let listed: Vec<String> = manifest["accounts"]
        .as_array()
        .ok_or("the manifest lists no accounts")?
        .iter()
        .map(|file| file.as_str().map(str::to_string).ok_or("a file name"))
        .collect::<Result<_, _>>()?;
    for entry in std::fs::read_dir(dir).map_err(|e| format!("{}: {e}", dir.display()))? {
        let name = entry
            .map_err(|e| e.to_string())?
            .file_name()
            .to_string_lossy()
            .to_string();
        if name.ends_with(".json")
            && name != MANIFEST_FILE
            && name != HOLDERS_FILE
            && !listed.contains(&name)
        {
            return Err(format!(
                "{name} is in the snapshot folder but not in its manifest; snapshot into an empty folder"
            ));
        }
    }
    let mut accounts = listed
        .iter()
        .map(|file| account_file(&dir.join(file)))
        .collect::<Result<Vec<_>, _>>()?;
    accounts.sort_by_key(|(address, _)| *address);
    let holders = match manifest["holders"].as_str() {
        Some(file) => Some(holders_file(&dir.join(file))?),
        None => None,
    };
    let text = |field: &str| {
        manifest[field]
            .as_str()
            .map(str::to_string)
            .ok_or(format!("the manifest has no {field}"))
    };
    Ok(Snapshot {
        accounts,
        slot: manifest["slot"]
            .as_u64()
            .ok_or("the manifest has no slot")?,
        unix_timestamp: manifest["unix_timestamp"]
            .as_i64()
            .ok_or("the manifest has no Unix time")?,
        url: text("url")?,
        genesis_hash: text("genesis_hash")?,
        program: text("program")?
            .parse()
            .map_err(|_| "the manifest's program is not an address")?,
        deployed: manifest["deployed"]
            .as_bool()
            .ok_or("the manifest does not say whether the hook is deployed")?,
        configs: keys(&manifest, "configs")?,
        validation_accounts: keys(&manifest, "validation_accounts")?,
        holders,
    })
}

fn snapshot(dir: &Path) -> Snapshot {
    load_snapshot(dir).unwrap_or_else(|why| panic!("{why}"))
}

impl Snapshot {
    /// The hook configs the census found, which the gate reads one by one.
    fn configs(&self) -> Vec<Pubkey> {
        self.configs.clone()
    }

    fn get(&self, address: &Pubkey) -> Option<&solana_account::Account> {
        self.accounts
            .iter()
            .find(|(key, _)| key == address)
            .map(|(_, account)| account)
    }

    fn account(&self, address: &Pubkey) -> &solana_account::Account {
        self.get(address)
            .unwrap_or_else(|| panic!("{address} is not in the snapshot"))
    }

    fn account_mut(&mut self, address: &Pubkey) -> &mut solana_account::Account {
        &mut self
            .accounts
            .iter_mut()
            .find(|(key, _)| key == address)
            .unwrap_or_else(|| panic!("{address} is not in the snapshot"))
            .1
    }

    /// Devnet, known by its genesis hash whatever RPC served it (R2T-04).
    fn is_devnet(&self) -> bool {
        self.genesis_hash == DEVNET_GENESIS_HASH
    }
}

/// The two strategies a home market may run on (docs/spec/containment-hook.md, "Checks on the
/// home market" and "Home markets on the buy wall AMM"), each known by the program id compiled
/// into the hook.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Strategy {
    TaxAmm,
    BuyWallAmm,
}

impl Strategy {
    const ALL: [Strategy; 2] = [Strategy::TaxAmm, Strategy::BuyWallAmm];

    /// The program id the hook is built for.
    fn id(self) -> Pubkey {
        match self {
            Strategy::TaxAmm => ck(&containment_hook::config::TAX_AMM_PROGRAM_ID),
            Strategy::BuyWallAmm => ck(&containment_hook::config::BUY_WALL_AMM_PROGRAM_ID),
        }
    }

    /// The strategy whose program owns a market state, if it is one of the two.
    fn owning(owner: &Pubkey) -> Option<Strategy> {
        Strategy::ALL.into_iter().find(|s| s.id() == *owner)
    }

    fn name(self) -> &'static str {
        match self {
            Strategy::TaxAmm => "tax AMM",
            Strategy::BuyWallAmm => "buy wall AMM",
        }
    }

    /// Its name in `deployments/devnet.json`.
    fn record(self) -> &'static str {
        match self {
            Strategy::TaxAmm => "tax-amm",
            Strategy::BuyWallAmm => "buy-wall-amm",
        }
    }

    /// The counter the unlock goal is measured against, read as the hook reads it: the tax a
    /// tax market collected, or the fees a buy wall market collected (`HOOK-58`).
    fn collected(self, data: &[u8]) -> Option<u128> {
        match self {
            Strategy::TaxAmm => tax_market::tax_collected(data),
            Strategy::BuyWallAmm => containment_hook::buy_wall_market::fees_collected(data),
        }
    }

    /// The harness's build of the strategy, which the gate runs when the cluster's is not
    /// given.
    fn harness_build(self) -> Vec<u8> {
        match self {
            Strategy::TaxAmm => strategy_so(),
            Strategy::BuyWallAmm => bw::strategy_so(),
        }
    }
}

/// The strategies' builds the cluster runs, dumped from it (`HOOK_GATE_TAX_AMM`,
/// `HOOK_GATE_BUY_WALL_AMM`); the harness's builds where not given.
#[derive(Clone, Copy, Default)]
struct Strategies<'a> {
    tax_amm: Option<&'a [u8]>,
    buy_wall_amm: Option<&'a [u8]>,
}

impl Strategies<'_> {
    fn given(&self, strategy: Strategy) -> Option<&[u8]> {
        match strategy {
            Strategy::TaxAmm => self.tax_amm,
            Strategy::BuyWallAmm => self.buy_wall_amm,
        }
    }
}

/// The harness's builds of both strategies.
const HARNESS: Strategies<'static> = Strategies {
    tax_amm: None,
    buy_wall_amm: None,
};

/// Rewrites the upgrade authority in an upgradeable program's ProgramData header, as if
/// `authority` had deployed it, which `register_strategy` asks to sign.
fn set_upgrade_authority(env: &mut Env, program: &Pubkey, authority: &Pubkey) {
    let address = pda::program_data(program);
    let mut account = env.svm.get_account(&address).expect("program data");
    account.data[12] = 1;
    account.data[13..45].copy_from_slice(authority.as_ref());
    env.svm.set_account(address, account).unwrap();
}

/// A VM with the router configured and the tax AMM registered ([`Env::new`]), the buy wall
/// AMM deployed and registered too, each strategy the cluster's build when given in
/// `strategies` and the harness's otherwise, `hook` as the containment hook, every account of
/// the snapshot loaded after the router's setup, and the clock at the snapshot's slot and Unix
/// time.
fn vm(snapshot: &Snapshot, hook: &[u8], strategies: Strategies) -> Result<Env, String> {
    let mut env = Env::new();
    if let Some(program) = strategies.tax_amm {
        env.svm
            .add_program(strategy_id(), program)
            .map_err(|e| format!("the tax AMM given does not load: {e}"))?;
    }
    let buy_wall = Strategy::BuyWallAmm.id();
    let program = strategies
        .buy_wall_amm
        .map(<[u8]>::to_vec)
        .unwrap_or_else(|| Strategy::BuyWallAmm.harness_build());
    env.svm
        .add_program(buy_wall, &program)
        .map_err(|e| format!("the buy wall AMM given does not load: {e}"))?;
    let admin = env.admin.pubkey();
    set_upgrade_authority(&mut env, &buy_wall, &admin);
    let router_config = env
        .svm
        .get_account(&pda::config())
        .expect("the router's config");
    let listing_fee_recipient = client::decode_config(&router_config.data)
        .expect("the router's config decodes")
        .listing_fee_recipient;
    let register = client::register_strategy(
        &admin,
        &admin,
        &buy_wall,
        &listing_fee_recipient,
        "https://example.com/metadata.json",
        10_000_000,
    );
    env.send(&[register], &[]).map_err(|e| {
        format!(
            "the buy wall AMM given does not register with the router: {}",
            error_name(&e)
        )
    })?;
    env.svm
        .add_program(hook_id(), hook)
        .map_err(|e| format!("the candidate does not load: {e}"))?;
    for (address, account) in &snapshot.accounts {
        env.svm.set_account(*address, account.clone()).unwrap();
    }
    let mut clock: solana_clock::Clock = env.svm.get_sysvar();
    clock.slot = snapshot.slot;
    clock.unix_timestamp = snapshot.unix_timestamp;
    env.svm.set_sysvar(&clock);
    Ok(env)
}

/// What one step of the gate returned: what it saw when it passed, or why it failed.
#[derive(Clone, Debug)]
struct Step {
    name: &'static str,
    outcome: Result<String, String>,
    /// Why a failed step does not count: the deployed hook fails it the same way, outside
    /// the hook ([`shared_failure`]: C003, `POOL4-46` as review finding R2G-01 tightened it,
    /// round 2 of #374).
    excused: Option<String>,
}

impl Step {
    fn failure(&self) -> Option<String> {
        if self.excused.is_some() {
            return None;
        }
        self.outcome
            .as_ref()
            .err()
            .map(|why| format!("{}: {why}", self.name))
    }

    fn report(&self) -> serde_json::Value {
        serde_json::json!({
            "step": self.name,
            "passed": self.outcome.is_ok(),
            "result": match &self.outcome { Ok(said) | Err(said) => said },
            "excused": self.excused,
        })
    }
}

/// What the gate saw of one config.
#[derive(Debug)]
struct Reading {
    config: Pubkey,
    mint: Option<Pubkey>,
    contained: Option<bool>,
    steps: Vec<Step>,
    /// What the gate reports without refusing: balances the hook's rule cannot reach (H002).
    warnings: Vec<String>,
}

impl Reading {
    /// The failed steps that count: every one the relative rule did not excuse.
    fn failures(&self) -> Vec<String> {
        self.steps
            .iter()
            .filter(|step| step.excused.is_none())
            .filter_map(|step| {
                step.outcome
                    .as_ref()
                    .err()
                    .map(|why| format!("{} ({:?}): {}: {why}", self.config, self.mint, step.name))
            })
            .collect()
    }

    fn step(&self, name: &str) -> Option<&Step> {
        self.steps.iter().find(|step| step.name == name)
    }

    fn report(&self) -> serde_json::Value {
        serde_json::json!({
            "config": self.config.to_string(),
            "mint": self.mint.map(|mint| mint.to_string()),
            "state": match self.contained {
                Some(true) => "contained",
                Some(false) => "unlocked",
                None => "unreadable",
            },
            "steps": self.steps.iter().map(Step::report).collect::<Vec<_>>(),
            "warnings": self.warnings,
        })
    }
}

/// Records a step's outcome in `steps`, and gives its value on to the next step, or `Err`
/// when it failed: the decode and the home market's reading end a config's reading there,
/// the trade and refusal steps go on ([`record`]).
fn step<T>(
    steps: &mut Vec<Step>,
    name: &'static str,
    outcome: Result<(T, String), String>,
) -> Result<T, ()> {
    match outcome {
        Ok((value, said)) => {
            steps.push(Step {
                name,
                outcome: Ok(said),
                excused: None,
            });
            Ok(value)
        }
        Err(why) => {
            steps.push(Step {
                name,
                outcome: Err(why),
                excused: None,
            });
            Err(())
        }
    }
}

/// The error name Anchor logs for a failed transaction, or the failure's first line.
fn error_name(failure: &str) -> String {
    failure
        .split("Error Code: ")
        .nth(1)
        .and_then(|rest| rest.split('.').next())
        .unwrap_or_else(|| failure.lines().next().unwrap_or(failure))
        .to_string()
}

/// How a refusal step's outcome starts when the transaction it expected the hook to refuse
/// passed: the hook let it through, which no rule ever excuses.
const PASSED_REFUSAL: &str = "passed; the hook should refuse it";

/// A transaction failure in brief, for a step that reports it inside its own words: its
/// instruction error, and the log line of the program it started in, so the relative rule
/// can still tell where it started.
fn in_brief(failure: &str) -> String {
    use release_gate::errors::{failing_program, failure_error};
    match failure.lines().find(|line| failing_program(line).is_some()) {
        Some(started) => format!("{}\n{started}", failure_error(failure)),
        None => failure_error(failure),
    }
}

/// Passes when `result` is the hook refusing with `error` (its number and its name), as
/// `assert_hook_refused` checks, without panicking; otherwise says what happened instead and
/// where it started.
fn refused_with<T>(result: Result<T, String>, error: HookError) -> Result<((), String), String> {
    let name = format!("{error:?}");
    let number = anchor_lang::error::ERROR_CODE_OFFSET + error as u32;
    match result {
        Ok(_) => Err(format!("{PASSED_REFUSAL} with {name}")),
        Err(failure)
            if failure.contains(&format!("Custom({number})"))
                && failure.contains(&format!("Error Code: {name}.")) =>
        {
            Ok(((), format!("refused with {name}")))
        }
        Err(failure) => Err(format!(
            "the hook should refuse it with {name}, got {}: {}",
            error_name(&failure),
            in_brief(&failure)
        )),
    }
}

/// A binding's home market as the harness knows markets, with the strategy it runs on and
/// where its contained mint is.
struct Home {
    market: Market,
    strategy: Strategy,
    contained: usize,
    mint: Pubkey,
    decimals: u8,
}

/// The home market the config names, read from the router `Market` in the VM.
fn home(env: &Env, config: &Config) -> Result<(Home, String), String> {
    let address = ck(&config.market);
    let data = env
        .svm
        .get_account(&address)
        .ok_or("the Market is not in the snapshot")?
        .data;
    let market = containment_hook::router::read_market(&data)
        .ok_or("the Market can't be read as the router's")?;
    if market.mint_count != 2 {
        return Err(format!("the Market trades {} mints", market.mint_count));
    }
    let mints = [ck(&market.mints[0]), ck(&market.mints[1])];
    let vaults = [ck(&market.vaults[0]), ck(&market.vaults[1])];
    let mint = ck(&config.mint);
    let contained = mints
        .iter()
        .position(|m| *m == mint)
        .ok_or("the Market does not trade the contained mint")?;
    let owner = |mint: &Pubkey| env.svm.get_account(mint).map(|account| account.owner);
    let token_programs = [
        owner(&mints[0]).ok_or("a mint of the Market is not in the snapshot")?,
        owner(&mints[1]).ok_or("a mint of the Market is not in the snapshot")?,
    ];
    let market_state = ck(&market.market_state);
    let strategy_program = ck(&market.strategy);
    let strategy = Strategy::owning(&strategy_program).ok_or(format!(
        "the Market runs on {strategy_program}, neither the tax AMM nor the buy wall AMM"
    ))?;
    let state_owner = env
        .svm
        .get_account(&market_state)
        .ok_or("the market state is not in the snapshot")?
        .owner;
    if state_owner != strategy.id() {
        return Err(format!(
            "the market state is owned by {state_owner}, not the {} the Market runs on",
            strategy.name()
        ));
    }
    let decimals = env.svm.get_account(&mint).ok_or("no mint")?.data[44];
    let authority = match strategy {
        Strategy::TaxAmm => tax_market_addresses(&market_state, mints).0,
        Strategy::BuyWallAmm => {
            Pubkey::find_program_address(&[b"authority", market_state.as_ref()], &strategy.id()).0
        }
    };
    let said = format!(
        "the Market {address} on the {} trades the contained mint at index {contained} against {}",
        strategy.name(),
        mints[1 - contained]
    );
    Ok((
        Home {
            market: Market {
                market: address,
                market_state,
                authority,
                mints,
                token_programs,
                vaults,
                created: Default::default(),
            },
            strategy,
            contained,
            mint,
            decimals,
        },
        said,
    ))
}

/// The side the router takes Pipeline's fee on in a trade into side `output` of the home
/// market, from its record of the market.
fn fee_side(env: &Env, home: &Home, output: usize) -> client::FeeSide {
    client::FeeSide::of(
        &env.router_market(&home.market.market),
        &home.market.mints[output],
    )
}

/// The strategy accounts a trade on the home market needs, from its own strategy's
/// `pipeline_resolve_accounts` (round 0, in simulation), as a terminal asks for them.
fn resolve(
    env: &Env,
    home: &Home,
    trade: &client::interface::TradeRequest,
) -> Result<Vec<client::AccountMeta>, String> {
    let request = client::interface::ResolveRequest {
        trade: trade.clone(),
        round: 0,
    };
    let mut data = client::interface::discriminator::RESOLVE_ACCOUNTS.to_vec();
    data.extend(borsh::to_vec(&request).map_err(|e| e.to_string())?);
    let instruction = Instruction::new_with_bytes(
        home.strategy.id(),
        &data,
        env.read_accounts(&home.market, trade),
    );
    let meta = env.simulate_meta(instruction)?;
    let result: client::interface::ResolveResult =
        borsh::from_slice(&meta.return_data.data).map_err(|e| e.to_string())?;
    if !result.complete {
        return Err(format!(
            "the {} did not resolve the trade's accounts in one round",
            home.strategy.name()
        ));
    }
    Ok(result
        .accounts
        .iter()
        .map(|a| {
            let address = Pubkey::new_from_array(a.address);
            if a.writable {
                client::AccountMeta::new(address, false)
            } else {
                client::AccountMeta::new_readonly(address, false)
            }
        })
        .collect())
}

/// The router's exact-in `swap` of `amount_in` from side `input` to the other side of the
/// home market, as a terminal builds it: the tax AMM's resolved accounts, then the hook
/// accounts after them on a buy, or as the input's hook accounts on a sell; into the trader's
/// associated token account, or `output_to`.
fn swap(
    env: &mut Env,
    home: &Home,
    trader: &Keypair,
    input: usize,
    amount_in: u64,
    output_to: Option<Pubkey>,
) -> Result<client::SwapResult, String> {
    let market = &home.market;
    let output = 1 - input;
    let mut strategy_accounts = resolve(env, home, &exact_in(input, output, amount_in))?;
    let mut input_hook_accounts = vec![];
    if output == home.contained {
        strategy_accounts.extend(hook_tail(&home.mint));
    } else {
        input_hook_accounts = hook_tail(&home.mint);
    }
    let accounts = client::SwapAccounts {
        trader: trader.pubkey(),
        strategy_program: home.strategy.id(),
        market_state: market.market_state,
        trader_input: pda::associated_token(
            &trader.pubkey(),
            &market.mints[input],
            &market.token_programs[input],
        ),
        trader_output: output_to.unwrap_or_else(|| {
            pda::associated_token(
                &trader.pubkey(),
                &market.mints[output],
                &market.token_programs[output],
            )
        }),
        input_vault: market.vaults[input],
        input_mint: market.mints[input],
        output_mint: market.mints[output],
        input_token_program: market.token_programs[input],
        output_token_program: market.token_programs[output],
        integrator_fee_account: None,
        strategy_accounts,
        input_hook_accounts: input_hook_accounts.clone(),
    };
    let args = client::SwapArgs {
        mode: client::TradeMode::ExactIn,
        amount_in,
        amount_out: 0,
        min_amount_out: 0,
        integrator_fee_bps: 0,
        input_hook_accounts: input_hook_accounts.len() as u8,
        extra: vec![],
    };
    let side = fee_side(env, home, output);
    let meta = env.send_meta(
        &[client::swap_with_fee_side(&accounts, &args, side)],
        &[trader],
    )?;
    borsh::from_slice(&meta.return_data.data).map_err(|e| e.to_string())
}

/// A trader holding twice `amount_in` of the quote mint (Pipeline's fee on a buy is taken in
/// the quote mint on top of it).
fn quote_trader(env: &mut Env, home: &Home, amount_in: u64) -> Keypair {
    let quote = 1 - home.contained;
    let trader = stranger(env);
    env.write_token_account(
        &home.market.mints[quote],
        &home.market.token_programs[quote],
        &trader.pubkey(),
        2 * amount_in,
    );
    trader
}

/// A Token-2022 `transfer_checked` of the contained token at its own decimals, with the hook
/// accounts after its own.
fn transfer_instruction(
    home: &Home,
    source: &Pubkey,
    destination: &Pubkey,
    owner: &Pubkey,
    amount: u64,
) -> Instruction {
    let mut instruction = spl_token_2022_interface::instruction::transfer_checked(
        &TOKEN_2022,
        source,
        &home.mint,
        destination,
        owner,
        &[],
        amount,
        home.decimals,
    )
    .unwrap();
    instruction.accounts.extend(hook_tail(&home.mint));
    instruction
}

/// Sends `unlock` for the config's mint from a fresh wallet.
fn send_unlock(env: &mut Env, config: &Config) -> Result<TransactionMetadata, String> {
    let caller = stranger(env);
    let instruction = unlock_instruction(&ck(&config.mint), &ck(&config.market_state));
    send_as(env, &caller, &[instruction])
}

/// After an `unlock` at `at`: both of the mint's hook fields are cleared, and the config is
/// unchanged but for `unlocked_at`.
fn check_unlocked(
    env: &Env,
    address: &Pubkey,
    original: &[u8],
    config: &Config,
    at: i64,
) -> Result<(), String> {
    let hook = mint_hook(env, &ck(&config.mint));
    let cleared = Some(TransferHook {
        authority: None,
        program: None,
    });
    if hook != cleared {
        return Err(format!("the mint's hook fields are {hook:?}, not cleared"));
    }
    let data = env.svm.get_account(address).unwrap().data;
    let mut expected = Config {
        unlocked_at: Some(at),
        ..*config
    };
    let after = Config::try_deserialize(&mut &data[..])
        .map_err(|e| format!("the config no longer decodes: {e}"))?;
    if data.len() != original.len() || after != expected {
        expected.unlocked_at = after.unlocked_at;
        return Err(format!(
            "the config changed otherwise than by its unlock time ({} bytes, {})",
            data.len(),
            if after == expected {
                "unlocked_at differs"
            } else {
                "other fields differ"
            }
        ));
    }
    Ok(())
}

/// Writes the counter the unlock goal is measured against into a home market state's data.
/// The gate's own writer goes through each strategy's published account, the tax AMM's
/// `TaxMarket` and the buy wall AMM's zero-copy `MarketState`, never the hook's reader, so a
/// candidate that misreads the counter fails the goal steps (R2T-02).
type CounterWriter = fn(Strategy, &mut [u8], u128) -> Result<(), String>;

fn write_counter(strategy: Strategy, data: &mut [u8], collected: u128) -> Result<(), String> {
    match strategy {
        Strategy::TaxAmm => write_tax_collected(data, collected),
        Strategy::BuyWallAmm => write_fees_collected(data, collected),
    }
}

/// Writes `fees_collected` into a buy wall market state's data through the buy wall AMM's own
/// `MarketState`, after its discriminator.
fn write_fees_collected(data: &mut [u8], fees_collected: u128) -> Result<(), String> {
    use buy_wall_amm::state::{MarketState, MARKET_STATE_DISCRIMINATOR};
    if data.get(..8) != Some(&MARKET_STATE_DISCRIMINATOR[..]) {
        return Err("the market state can't be read as the buy wall AMM's MarketState".into());
    }
    let size = std::mem::size_of::<MarketState>();
    let body = data
        .get_mut(8..8 + size)
        .ok_or("the market state is shorter than the buy wall AMM's MarketState")?;
    let state: &mut MarketState = bytemuck::try_from_bytes_mut(body)
        .map_err(|e| format!("the buy wall AMM's MarketState can't be read: {e}"))?;
    state.set_fees_collected(fees_collected);
    Ok(())
}

fn write_tax_collected(data: &mut [u8], tax_collected: u128) -> Result<(), String> {
    let mut state = tax_amm::TaxMarket::try_deserialize(&mut &data[..])
        .map_err(|e| format!("the market state can't be read as the tax AMM's TaxMarket: {e}"))?;
    state.tax_collected = tax_collected;
    let mut bytes = vec![];
    state
        .try_serialize(&mut bytes)
        .map_err(|e| format!("the TaxMarket can't be written back: {e}"))?;
    if bytes.len() > data.len() {
        return Err("the TaxMarket no longer fits its account".into());
    }
    data[..bytes.len()].copy_from_slice(&bytes);
    Ok(())
}

/// A fresh VM of the snapshot with the config's market state counting `collected`, and an
/// `unlock` sent in it at the snapshot's time.
fn unlock_at_count(
    snapshot: &Snapshot,
    hook: &[u8],
    strategies: Strategies,
    config: &Config,
    counter: CounterWriter,
    collected: u128,
) -> Result<(Env, Result<TransactionMetadata, String>), String> {
    let mut env = vm(snapshot, hook, strategies)?;
    let state_address = ck(&config.market_state);
    let mut state = env
        .svm
        .get_account(&state_address)
        .ok_or("the market state is not in the snapshot")?;
    let strategy = Strategy::owning(&state.owner).ok_or(format!(
        "the market state is owned by {}, neither the tax AMM nor the buy wall AMM",
        state.owner
    ))?;
    counter(strategy, &mut state.data, collected)?;
    env.svm.set_account(state_address, state).unwrap();
    let result = send_unlock(&mut env, config);
    Ok((env, result))
}

/// The candidate's `Config` decodes the account and serialises it back to the same bytes (a
/// contained config's spare bytes after `unlocked_at`'s tag stay zero).
fn decode(address: &Pubkey, data: &[u8]) -> Result<(Config, String), String> {
    let config = Config::try_deserialize(&mut &data[..])
        .map_err(|e| format!("the candidate's Config can't decode it: {e}"))?;
    let mut bytes = vec![];
    config
        .try_serialize(&mut bytes)
        .map_err(|e| format!("the candidate's Config can't serialise it: {e}"))?;
    if bytes.len() > data.len() {
        return Err(format!(
            "the candidate's Config serialises it to {} bytes, more than the account's {}",
            bytes.len(),
            data.len()
        ));
    }
    if bytes[..] != data[..bytes.len()] || data[bytes.len()..].iter().any(|&byte| byte != 0) {
        return Err("the candidate's Config serialises it to other bytes".into());
    }
    let mint = ck(&config.mint);
    if config_pda(&mint) != *address {
        return Err(format!("it is not the config PDA of its mint {mint}"));
    }
    let said = format!(
        "version {}, {} bytes, serialised back identically",
        config.version,
        data.len()
    );
    Ok((config, said))
}

/// One Token-2022 account holding the contained token whose owner can change (H002).
#[derive(Clone, Debug, PartialEq, Eq)]
struct MutableHolding {
    account: Pubkey,
    owner: Pubkey,
    amount: u64,
}

/// What the gate makes of a contained mint's Token-2022 accounts (H002): the balances held in
/// accounts without `ImmutableOwner`, other than `allowed` (the home market's vault and fee
/// account, which the hook allows by address), the total the accounts hold, and the accounts
/// that could not be read as token accounts of the mint.
#[derive(Debug, Default, PartialEq, Eq)]
struct Holdings {
    mutable: Vec<MutableHolding>,
    total: u128,
    unreadable: Vec<Pubkey>,
}

fn classify_holdings(
    mint: &Pubkey,
    accounts: &[(Pubkey, Vec<u8>)],
    allowed: &[Pubkey],
) -> Holdings {
    use spl_token_2022_interface::extension::{
        BaseStateWithExtensions, ExtensionType, StateWithExtensions,
    };
    use spl_token_2022_interface::state::Account as TokenAccount;
    let mut holdings = Holdings::default();
    for (address, data) in accounts {
        let Ok(state) = StateWithExtensions::<TokenAccount>::unpack(data) else {
            holdings.unreadable.push(*address);
            continue;
        };
        if state.base.mint.to_bytes() != mint.to_bytes() {
            holdings.unreadable.push(*address);
            continue;
        }
        holdings.total += u128::from(state.base.amount);
        let immutable = state
            .get_extension_types()
            .is_ok_and(|types| types.contains(&ExtensionType::ImmutableOwner));
        if state.base.amount > 0 && !immutable && !allowed.contains(address) {
            holdings.mutable.push(MutableHolding {
                account: *address,
                owner: Pubkey::new_from_array(state.base.owner.to_bytes()),
                amount: state.base.amount,
            });
        }
    }
    holdings
}

/// The gate's warnings about a contained mint's holders (H002): never a refusal.
fn holder_warnings(snapshot: &Snapshot, config: &Config, home: &Home) -> Vec<String> {
    let mint = ck(&config.mint);
    let Some(read) = snapshot
        .holders
        .as_ref()
        .and_then(|holders| holders.get(&mint))
    else {
        return vec![format!(
            "the Token-2022 accounts of {mint} were not copied, so balances whose owner can change are not reported (H002)"
        )];
    };
    if let Some(error) = &read.error {
        return vec![format!(
            "the Token-2022 accounts of {mint} could not be read ({error}), so balances whose owner can change are not reported (H002)"
        )];
    }
    let allowed = [home.market.vaults[home.contained], ck(&config.fee_account)];
    let holdings = classify_holdings(&mint, &read.accounts, &allowed);
    let mut warnings = vec![];
    let supply = snapshot
        .get(&mint)
        .and_then(|account| account.data.get(36..44))
        .map(|bytes| u64::from_le_bytes(bytes.try_into().unwrap()));
    if supply.map(u128::from) != Some(holdings.total) {
        warnings.push(format!(
            "the {} Token-2022 accounts of {mint} found ({}) hold {} of its supply {supply:?}, so some holders may be missing from this report (H002)",
            read.accounts.len(),
            read.source,
            holdings.total
        ));
    }
    for account in &holdings.unreadable {
        warnings.push(format!(
            "{account}, found among the accounts of {mint}, is not a token account of it"
        ));
    }
    for holding in &holdings.mutable {
        warnings.push(format!(
            "{} of {mint} is held in {}, owned by {}, which lacks ImmutableOwner: its owner can change, which the hook's rule cannot reach (H002)",
            holding.amount, holding.account, holding.owner
        ));
    }
    warnings
}

/// Rewrites a home market state's data after one of the gate's trade steps, named.
type Tamper = fn(&str, Strategy, &mut [u8]);

/// Leaves the market state as the step left it.
fn no_tamper(_: &str, _: Strategy, _: &mut [u8]) {}

/// How the gate runs beyond its defaults: tests change the counter writer to stand in for a
/// candidate that misreads it, and tamper with the market state after a trade step to stand
/// in for a strategy build that writes its counter otherwise (C042); the live gate gives the
/// deployed hook, which the relative rule runs (C003).
#[derive(Clone, Copy)]
struct Options<'a> {
    counter: CounterWriter,
    tamper: Tamper,
    /// The hook deployed on the cluster, run on a config only to tell whether a trade or
    /// refusal step the candidate failed is a failure the deployed hook shares outside the
    /// hook ([`shared_failure`]).
    deployed: Option<&'a [u8]>,
}

impl Default for Options<'_> {
    fn default() -> Self {
        Options {
            counter: write_counter,
            tamper: no_tamper,
            deployed: None,
        }
    }
}

/// How the step a panic ends a config's reading with starts: a bug of the gate's own, which
/// counts and is never excused (R2G-01).
const PANICKED: &str = "the gate panicked";

/// Why a step the candidate failed with `failure` does not count, given what the deployed
/// hook's run of the same step on the same config returned (hardening round 2 of #374,
/// `HOOK-67`): only when the deployed hook failed it identically, and the failure did not
/// start in the hook. A failure some program raised is identical when it starts in the same
/// program, which is not the hook, with the same instruction error (`POOL4-46` as review
/// finding R2G-01 tightened it); one no program raised, the gate's own (the probe giving up,
/// a swap that delivered nothing, a counter that moved), when the deployed hook's message is
/// the same, word for word. A refusal the hook let through and a panic of the gate never are.
fn shared_failure(failure: &str, deployed: Option<&Result<String, String>>) -> Option<String> {
    use release_gate::errors::{failing_program, failure_error, first_line};
    if failure.starts_with(PASSED_REFUSAL) || failure.starts_with(PANICKED) {
        return None;
    }
    let Some(Err(theirs)) = deployed else {
        return None;
    };
    match failing_program(failure) {
        Some(program) => {
            if program == hook_id().to_string()
                || failing_program(theirs).as_deref() != Some(program.as_str())
                || failure_error(theirs) != failure_error(failure)
            {
                return None;
            }
            Some(format!(
                "the deployed hook fails it the same way: {} starting in {program}, not the hook",
                failure_error(failure)
            ))
        }
        None if theirs == failure => Some(format!(
            "the deployed hook fails it the same way, in the gate's own reading, which no program raised: {}",
            first_line(failure)
        )),
        None => None,
    }
}

/// The steps of a config copied from the cluster whose failure the relative rule may excuse:
/// every trade and refusal step, the probe's sizing being the buy's. The decode, the home
/// market's reading and the unlock steps always count, and nothing on the gate's own fresh
/// markets is ever excused.
const EXCUSABLE_STEPS: [&str; 6] = [
    "buy into an account whose owner can change refused",
    "buy",
    "direct Execute refused",
    "sell",
    "fee account",
    "wallet-to-wallet transfer refused",
];

/// Marks each step of `reading` the candidate failed that the relative rule may excuse as
/// excused when the deployed hook, run on the same config of the same snapshot with the same
/// `options`, fails it the same way ([`shared_failure`]); the deployed hook runs only when
/// such a step failed.
fn excuse_shared_failures(
    reading: &mut Reading,
    snapshot: &Snapshot,
    deployed: &[u8],
    strategies: Strategies,
    options: Options,
) {
    let failed = |step: &Step| EXCUSABLE_STEPS.contains(&step.name) && step.outcome.is_err();
    if !reading.steps.iter().any(failed) {
        return;
    }
    let options = Options {
        deployed: None,
        ..options
    };
    let theirs = check_config_with(snapshot, deployed, strategies, reading.config, options);
    for step in reading.steps.iter_mut().filter(|step| failed(step)) {
        let Err(failure) = &step.outcome else {
            continue;
        };
        let deployed = theirs.step(step.name).map(|step| &step.outcome);
        step.excused = shared_failure(failure, deployed);
    }
}

/// The steps of the gate for one config, in a VM of its own.
fn check_config(
    snapshot: &Snapshot,
    hook: &[u8],
    strategies: Strategies,
    address: Pubkey,
) -> Reading {
    check_config_with(snapshot, hook, strategies, address, Options::default())
}

fn check_config_with(
    snapshot: &Snapshot,
    hook: &[u8],
    strategies: Strategies,
    address: Pubkey,
    options: Options,
) -> Reading {
    let mut reading = Reading {
        config: address,
        mint: None,
        contained: None,
        steps: vec![],
        warnings: vec![],
    };
    // A panic reading one config is that config's failure, never an abort of the gate
    // (R2G-01): the steps it recorded stay, and a last one names the panic.
    let run = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        run_steps(snapshot, hook, strategies, &mut reading, options)
    }));
    if let Err(panic) = run {
        reading.steps.push(Step {
            name: "the gate's own run",
            outcome: Err(format!(
                "{PANICKED} reading this config, a bug of the gate's own, which counts: {}",
                panic_message(panic)
            )),
            excused: None,
        });
    }
    reading
}

fn run_steps(
    snapshot: &Snapshot,
    hook: &[u8],
    strategies: Strategies,
    reading: &mut Reading,
    options: Options,
) -> Result<(), ()> {
    let address = reading.config;
    let mut env = match vm(snapshot, hook, strategies) {
        Ok(env) => env,
        Err(why) => {
            reading.steps.push(Step {
                excused: None,
                name: "load the programs",
                outcome: Err(why),
            });
            return Err(());
        }
    };
    let original = snapshot
        .get(&address)
        .map(|account| account.data.clone())
        .unwrap_or_default();
    let steps = &mut reading.steps;
    let config = step(steps, "decode", decode(&address, &original))?;
    reading.mint = Some(ck(&config.mint));
    reading.contained = Some(config.unlocked_at.is_none());

    if config.unlocked_at.is_some() {
        step(
            steps,
            "unlock refused",
            refused_with(send_unlock(&mut env, &config), HookError::AlreadyUnlocked),
        )?;
        return Ok(());
    }

    if let Ok(home) = step(steps, "home market", home_ready(&mut env, &config)) {
        reading.warnings = holder_warnings(snapshot, &config, &home);
        trade_steps(&mut env, address, &config, &home, options, steps);
    }
    // The unlock steps need no open market and no trade before them: each runs in a fresh
    // VM of the snapshot, whatever the trade steps did, so neither a home waiting for its
    // seed nor a failed or excused trade step ever hides a lost unlock path (C003).
    unlock_steps(
        snapshot, hook, strategies, &config, address, &original, options, steps,
    );
    Ok(())
}

/// The home market the config names ([`home`]), with any router fee account of it the
/// cluster does not hold created in the VM by the router's `init_fee_account`, as anyone may
/// on the cluster: without it the router refuses every trade of the market for everyone,
/// whatever hook runs (C043).
fn home_ready(env: &mut Env, config: &Config) -> Result<(Home, String), String> {
    let (home, said) = home(env, config)?;
    let mut created = vec![];
    for (mint, program) in home.market.mints.iter().zip(home.market.token_programs) {
        let address = pda::fee_account(&home.market.market, mint, &program);
        if env
            .svm
            .get_account(&address)
            .is_some_and(|account| account.lamports > 0)
        {
            continue;
        }
        let admin = env.admin.pubkey();
        let create = client::init_fee_account(&admin, &home.market.market, mint, &program);
        env.send_meta(&[create], &[]).map_err(|failure| {
            format!(
                "the fee account {address} of {mint} is missing, and the router's init_fee_account refused to create it: {}",
                error_name(&failure)
            )
        })?;
        created.push(address.to_string());
    }
    let said = if created.is_empty() {
        said
    } else {
        format!(
            "{said}; created {}, missing on the cluster, with the router's init_fee_account, as anyone may (C043)",
            created.join(" and ")
        )
    };
    Ok((home, said))
}

/// Where a home market is in its life, read from the market state through its strategy's
/// own crate (the buy wall AMM's zero-copy `MarketState`, the tax AMM's `TaxMarket`), never
/// through the hook: only the strategy's seed changes it, so no candidate hook can choose
/// which steps the gate runs (C003).
enum HomeStatus {
    Open(String),
    /// Created and waiting for its seed, which only its seeder can send.
    Waiting(String),
    /// Not read as either; the gate trades it as an open market, so a market it cannot read
    /// is never excused from the trades.
    Unread(String),
}

fn home_status(env: &Env, home: &Home) -> HomeStatus {
    let Some(state) = env.svm.get_account(&home.market.market_state) else {
        return HomeStatus::Unread("the market state is not in the VM".into());
    };
    let status = match home.strategy {
        Strategy::BuyWallAmm => {
            use buy_wall_amm::state::{
                MarketState, MARKET_STATE_DISCRIMINATOR, STATUS_CREATED, STATUS_OPEN,
            };
            let size = std::mem::size_of::<MarketState>();
            let read = (state.data.get(..8) == Some(&MARKET_STATE_DISCRIMINATOR[..]))
                .then(|| state.data.get(8..8 + size))
                .flatten()
                .and_then(|body| bytemuck::try_from_bytes::<MarketState>(body).ok())
                .map(|market| market.status);
            match read {
                Some(STATUS_OPEN) => Some(true),
                Some(STATUS_CREATED) => Some(false),
                Some(other) => {
                    return HomeStatus::Unread(format!(
                    "the buy wall AMM's MarketState gives status {other}, neither created nor open"
                ))
                }
                None => None,
            }
        }
        Strategy::TaxAmm => tax_amm::TaxMarket::try_deserialize(&mut &state.data[..])
            .ok()
            .map(|market| market.status == tax_amm::state::MarketStatus::Open),
    };
    let account = match home.strategy {
        Strategy::BuyWallAmm => "the buy wall AMM's MarketState",
        Strategy::TaxAmm => "the tax AMM's TaxMarket",
    };
    match status {
        Some(true) => HomeStatus::Open(format!("open, by its status read through {account}")),
        Some(false) => HomeStatus::Waiting(format!(
            "created and waiting for its seed, by its status read through {account}"
        )),
        None => HomeStatus::Unread(format!("the market state can't be read as {account}")),
    }
}

/// The name of the counter the unlock goal is measured against.
fn counter_name(strategy: Strategy) -> &'static str {
    match strategy {
        Strategy::TaxAmm => "tax_collected",
        Strategy::BuyWallAmm => "fees_collected",
    }
}

/// After the trade step `name`: applies the test's tamper to the home's market state (none
/// in the gate), and returns its counter as the hook reads it.
fn counter_after(env: &mut Env, home: &Home, options: &Options, name: &str) -> Option<u128> {
    let mut state = env.svm.get_account(&home.market.market_state)?;
    (options.tamper)(name, home.strategy, &mut state.data);
    env.svm
        .set_account(home.market.market_state, state.clone())
        .unwrap();
    home.strategy.collected(&state.data)
}

/// Passes when a trade step that is no swap left the counter at `before` (C042).
fn counter_unchanged(
    env: &mut Env,
    home: &Home,
    options: &Options,
    name: &str,
    before: Option<u128>,
) -> Result<(), String> {
    let after = counter_after(env, home, options, name);
    if after == before {
        return Ok(());
    }
    Err(format!(
        "{} changed from {before:?} to {after:?} on a step that is no swap",
        counter_name(home.strategy)
    ))
}

/// What a swap on a buy wall home must add to `fees_collected`, by the buy wall AMM's own
/// rule (C042).
enum FeeRule {
    /// Exactly this fee.
    Exact(u64, &'static str),
    /// A sell whose priced output this tree's pricing does not reproduce: the fee `f` with
    /// `f = ceil((paid + f) x fee_bps / 10,000)`, the rule's fee on a sell that paid `paid`.
    Sell { paid: u64, fee_bps: u16 },
}

fn buy_wall_fee_rule(
    state_before: &[u8],
    input: usize,
    swapped: &client::SwapResult,
) -> Result<FeeRule, String> {
    use buy_wall_amm::interface::{TradeMode, TradeRequest};
    use buy_wall_amm::state::MarketState;
    let size = std::mem::size_of::<MarketState>();
    let state: &MarketState = state_before
        .get(8..8 + size)
        .and_then(|body| bytemuck::try_from_bytes(body).ok())
        .ok_or("the market state can't be read as the buy wall AMM's MarketState")?;
    let request = TradeRequest {
        mode: TradeMode::ExactIn,
        input_index: input as u8,
        output_index: 1 - input as u8,
        amount: swapped.net_sent,
        trader: None,
        extra: vec![],
    };
    let fee_bps = state.fee_bps();
    match buy_wall_amm::pricing::quote(state, &request) {
        Ok(priced) if priced.amount_out == swapped.received => Ok(FeeRule::Exact(
            priced.fee,
            "the fee the buy wall AMM's pricing takes on it",
        )),
        // A buy's fee comes off its credited input before any pricing.
        _ if input == 1 => {
            pipeline_strategy_interface::fees::ceil_bps(swapped.net_sent, u64::from(fee_bps))
                .map(|fee| FeeRule::Exact(fee, "the buy wall AMM's fee on the credited input"))
                .ok_or_else(|| "the buy's fee overflows".to_string())
        }
        _ => Ok(FeeRule::Sell {
            paid: swapped.received,
            fee_bps,
        }),
    }
}

/// After a swap on the home market: on a buy wall home, `fees_collected` (read as the hook
/// reads it) grew by exactly the fee the swap took, so the buy wall AMM the cluster runs
/// writes what the candidate reads (C042). `None` on a tax AMM home, whose tax is not checked
/// here.
fn swap_fee_check(
    env: &mut Env,
    home: &Home,
    options: &Options,
    name: &str,
    state_before: &[u8],
    input: usize,
    swapped: &client::SwapResult,
) -> Result<Option<String>, String> {
    let before = home.strategy.collected(state_before);
    let after = counter_after(env, home, options, name);
    if home.strategy != Strategy::BuyWallAmm {
        return Ok(None);
    }
    let (Some(before), Some(after)) = (before, after) else {
        return Err("fees_collected can't be read around the swap".into());
    };
    let grew = after
        .checked_sub(before)
        .ok_or(format!("fees_collected fell from {before} to {after}"))?;
    match buy_wall_fee_rule(state_before, input, swapped)? {
        FeeRule::Exact(fee, rule) if grew == u128::from(fee) => Ok(Some(format!(
            "fees_collected grew by exactly {fee}, {rule}"
        ))),
        FeeRule::Exact(fee, rule) => {
            Err(format!("fees_collected grew by {grew}, not {fee}, {rule}"))
        }
        FeeRule::Sell { paid, fee_bps } => {
            let rule = u64::try_from(grew).ok().and_then(|fee| {
                pipeline_strategy_interface::fees::ceil_bps(paid.checked_add(fee)?, fee_bps.into())
                    .filter(|&expected| expected == fee)
            });
            match rule {
                Some(fee) => Ok(Some(format!(
                    "fees_collected grew by exactly {fee}, the buy wall AMM's fee of {fee_bps} bps on a sell that paid {paid}"
                ))),
                None => Err(format!(
                    "fees_collected grew by {grew}, which is not the buy wall AMM's fee of {fee_bps} bps on a sell that paid {paid}"
                )),
            }
        }
    }
}

/// The most times the gate doubles its probe buy (C025).
const MAX_DOUBLINGS: u32 = 64;

/// The largest probe buy: a quarter of the largest amount, so the trader's funding of twice
/// it and any fee on top still fit.
const PROBE_BOUND: u64 = u64::MAX / 4;

/// The strategy's `pipeline_quote` of an exact-in trade of `amount` from side `input` of the
/// home market, in simulation, with the strategy accounts it resolves, as a terminal quotes.
fn quote_home(
    env: &Env,
    home: &Home,
    input: usize,
    amount: u64,
) -> Result<client::interface::QuoteResult, String> {
    let trade = exact_in(input, 1 - input, amount);
    let strategy_accounts = resolve(env, home, &trade)?;
    let mut accounts = env.read_accounts(&home.market, &trade);
    accounts.extend(
        strategy_accounts
            .iter()
            .map(|a| client::AccountMeta::new_readonly(a.pubkey, false)),
    );
    let mut data = client::interface::discriminator::QUOTE.to_vec();
    data.extend(borsh::to_vec(&trade).map_err(|e| e.to_string())?);
    let meta = env.simulate_meta(Instruction::new_with_bytes(
        home.strategy.id(),
        &data,
        accounts,
    ))?;
    borsh::from_slice(&meta.return_data.data).map_err(|e| e.to_string())
}

/// The probe buy's first size: 0.01 of the quote mint, worked out wide so that no number of
/// decimals overflows (R2G-01: neither `bind`, the strategies nor the router limits a quote
/// mint's decimals, and at 20 or more `10^decimals` is past a `u64`), at least one unit and
/// at most [`PROBE_BOUND`].
fn probe_start(decimals: u8) -> u64 {
    10u128
        .checked_pow(decimals.into())
        .map_or(PROBE_BOUND, |whole| {
            (whole / 100).clamp(1, u128::from(PROBE_BOUND)) as u64
        })
}

/// What the gate's probe of a home's price found (C025).
struct Probe {
    /// The buy's size and how many times the probe doubled it to reach it, or why no size up
    /// to its bound was quoted two units kept: the gate's own failure, which the relative
    /// rule may excuse.
    buy: Result<(u64, u32), String>,
    /// The refused buy's size: one the strategy quoted at least one unit kept for (the buy's
    /// own when there is one), so that the strategy delivers and only the hook can refuse
    /// it; the probe's first size when no size was quoted a unit (R2G-03, R2-H1).
    refused_buy: u64,
}

/// The probe buy: from [`probe_start`], doubled until the home's strategy quotes a buy the
/// trader keeps at least two units of (Pipeline's fee off them when it is taken in the
/// token), so the sell after it sells at least one, at most [`MAX_DOUBLINGS`] times and never
/// past [`PROBE_BOUND`]. The market's price is its creator's choice and the hook never reads an
/// amount, so the size says nothing about the hook (C025); it only simulates the strategy, so
/// no hook can change what it finds.
fn probe_buy(env: &Env, home: &Home) -> Probe {
    let quote = 1 - home.contained;
    let quote_mint = home.market.mints[quote];
    let Some(decimals) = env
        .svm
        .get_account(&quote_mint)
        .and_then(|account| account.data.get(44).copied())
    else {
        return Probe {
            buy: Err(format!("the quote mint {quote_mint} can't be read")),
            refused_buy: 1,
        };
    };
    let fee_in_token = matches!(fee_side(env, home, home.contained), client::FeeSide::Output);
    let start = probe_start(decimals);
    let mut amount = start;
    let mut one_unit = None;
    let mut last = String::new();
    for doublings in 0..=MAX_DOUBLINGS {
        match quote_home(env, home, quote, amount) {
            Ok(quoted) => {
                let fee = if fee_in_token {
                    pipeline_strategy_interface::fees::ceil_bps(
                        quoted.amount_out,
                        pipeline_strategy_interface::PIPELINE_FEE_BPS,
                    )
                    .unwrap_or(u64::MAX)
                } else {
                    0
                };
                let kept = quoted.amount_out.saturating_sub(fee);
                if kept >= 2 {
                    return Probe {
                        buy: Ok((amount, doublings)),
                        refused_buy: amount,
                    };
                }
                if kept >= 1 && one_unit.is_none() {
                    one_unit = Some(amount);
                }
                last = format!("it quoted {} units of the token", quoted.amount_out);
            }
            Err(failure) => last = failure,
        }
        match amount.checked_mul(2) {
            Some(next) if next <= PROBE_BOUND => amount = next,
            _ => break,
        }
    }
    Probe {
        buy: Err(format!(
            "no buy of up to {amount} of {quote_mint} quotes two units of the token; the last quote: {last}"
        )),
        refused_buy: one_unit.unwrap_or(start),
    }
}

/// Records a step's outcome in `steps` and says whether it passed; the steps after it run
/// whatever it did.
fn record(
    steps: &mut Vec<Step>,
    name: &'static str,
    outcome: Result<((), String), String>,
) -> bool {
    step(steps, name, outcome).is_ok()
}

/// The trade steps of a contained config on its home market, in the VM `env`: for a market
/// waiting for its seed only those that need no open market, the direct `Execute` and the
/// wallet-to-wallet transfer refused; for an open one the refused buy, at a size the strategy
/// quotes a unit for and on the state it priced, so only the hook can refuse it (R2G-03), the
/// probe buy, the sell and the fee account too. The counter moves by exactly each swap's fee
/// on a buy wall home and on no other step (C042). Every step runs whatever the ones before it
/// did (R2G-04): where the buy delivered nothing the trader's account is credited in the VM,
/// so the steps after it still have the token to try.
fn trade_steps(
    env: &mut Env,
    address: Pubkey,
    config: &Config,
    home: &Home,
    options: Options,
    steps: &mut Vec<Step>,
) {
    let quote = 1 - home.contained;
    let (quote_mint, quote_program) = (home.market.mints[quote], home.market.token_programs[quote]);
    let state = |env: &Env| {
        env.svm
            .get_account(&home.market.market_state)
            .map(|account| account.data)
            .unwrap_or_default()
    };
    let (open, said) = match home_status(env, home) {
        HomeStatus::Waiting(said) => {
            let strategy = home.strategy.name();
            (
                false,
                format!(
                    "no: {said}, which only the {strategy}'s seed changes, so the buys and the sell are not run under any build (C003)"
                ),
            )
        }
        HomeStatus::Open(said) => (true, said),
        HomeStatus::Unread(why) => (true, format!("{why}; traded as an open market")),
    };
    record(steps, "home market open", Ok(((), said)));

    let trader = stranger(env);
    let holding = token_2022_account(env, &trader.pubkey(), &home.mint);
    let quote_account = pda::associated_token(&trader.pubkey(), &quote_mint, &quote_program);
    if open {
        let probe = probe_buy(env, home);

        // A buy into a keypair account without ImmutableOwner, whose owner can change, which
        // the hook refuses to deliver to (H001); first, at a size the strategy quoted a unit
        // for, so the strategy prices it as it priced the quote and delivers (R2G-03).
        let before = home.strategy.collected(&state(env));
        let other = quote_trader(env, home, probe.refused_buy);
        let mutable = second_token_account(env, &other.pubkey(), &home.mint);
        let result = refused_with(
            swap(env, home, &other, quote, probe.refused_buy, Some(mutable)),
            HookError::DestinationOwnerCanChange,
        )
        .and_then(|done| {
            counter_unchanged(
                env,
                home,
                &options,
                "buy into an account whose owner can change refused",
                before,
            )?;
            Ok(done)
        });
        record(
            steps,
            "buy into an account whose owner can change refused",
            result,
        );

        // A buy into a fresh associated token account the associated token program creates,
        // sized from the market's price (C025).
        let before = state(env);
        let result = probe.buy.and_then(|(amount, doublings)| {
            env.write_token_account(&quote_mint, &quote_program, &trader.pubkey(), 2 * amount);
            let swapped = swap(env, home, &trader, quote, amount, None)?;
            let balance = env.balance(&holding);
            if balance == 0 {
                return Err(format!(
                    "the swap passed but delivered nothing: {swapped:?}"
                ));
            }
            let sized = if doublings == 0 {
                String::new()
            } else {
                format!(
                    ", 0.01 of it doubled {doublings} times until its strategy quoted two units,"
                )
            };
            let mut said = format!("{amount} of {quote_mint}{sized} bought {balance} of the token");
            if let Some(fee) = swap_fee_check(env, home, &options, "buy", &before, quote, &swapped)?
            {
                said = format!("{said}; {fee}");
            }
            Ok(((), said))
        });
        if !record(steps, "buy", result) {
            // Two units, so the sell below can sell one with Pipeline's fee on top of it in
            // the token; and a quote account for the sell to pay into.
            if env.balance_or_zero(&holding) == 0 {
                credit(env, &home.mint, &holding, 2);
            }
            if env.svm.get_account(&quote_account).is_none() {
                env.write_token_account(&quote_mint, &quote_program, &trader.pubkey(), 0);
            }
        }
    } else {
        // Nothing can be bought from a market waiting for its seed: the trader's account is
        // credited one unit in the VM, for the transfer below.
        credit(env, &home.mint, &holding, 1);
    }

    // The hook's Execute called directly, outside any transfer.
    let before = home.strategy.collected(&state(env));
    let caller = stranger(env);
    let execute = execute_instruction(
        home.market.vaults[home.contained],
        home.mint,
        holding,
        home.market.authority,
        validation_pda(&home.mint),
        address,
    );
    let result = refused_with(
        send_as(env, &caller, &[execute]),
        HookError::NotTransferring,
    )
    .and_then(|done| {
        counter_unchanged(env, home, &options, "direct Execute refused", before)?;
        Ok(done)
    });
    record(steps, "direct Execute refused", result);

    if open {
        // A sell of half of it back, at least one unit.
        let quote_before = env.balance_or_zero(&quote_account);
        let fees_before = env.balance_or_zero(&ck(&config.fee_account));
        let sold = (env.balance(&holding) / 2).max(1);
        let before = state(env);
        let result = swap(env, home, &trader, home.contained, sold, None).and_then(|swapped| {
            let received = env.balance_or_zero(&quote_account) - quote_before;
            if received == 0 {
                return Err("the sell passed but delivered nothing".into());
            }
            let mut said = format!("{sold} of the token sold for {received} of {quote_mint}");
            if let Some(fee) = swap_fee_check(
                env,
                home,
                &options,
                "sell",
                &before,
                home.contained,
                &swapped,
            )? {
                said = format!("{said}; {fee}");
            }
            Ok(((), said))
        });
        let sold_it = record(steps, "sell", result);

        // Where the sell pays Pipeline's fee in the token: the fee arrived in the config's
        // fee account, and the router sweeps it out with the hook tail (R2T-03).
        let before = home.strategy.collected(&state(env));
        let result = match fee_side(env, home, quote) {
            client::FeeSide::Output => Ok((
                (),
                format!(
                    "not applicable: a sell pays Pipeline's fee in {quote_mint}, not in the token"
                ),
            )),
            client::FeeSide::Input if !sold_it => Err(
                "not run: the sell before it failed, so it paid no fee into the fee account"
                    .to_string(),
            ),
            client::FeeSide::Input => {
                let fees = ck(&config.fee_account);
                let collected = env.balance_or_zero(&fees) - fees_before;
                if collected == 0 {
                    Err(format!(
                        "the sell paid Pipeline's fee in the token, but the config's fee account {fees} received none"
                    ))
                } else {
                    let owner = treasury_owner(env);
                    let treasury = token_2022_account(env, &owner, &home.mint);
                    let held = env.balance(&fees);
                    let sweep = client::sweep_fees(
                        &home.market.market,
                        &home.mint,
                        &TOKEN_2022,
                        &owner,
                        hook_tail(&home.mint),
                    );
                    env.send_meta(&[sweep], &[])
                        .map_err(|failure| {
                            format!(
                                "sweep_fees refused with {}: {}",
                                error_name(&failure),
                                in_brief(&failure)
                            )
                        })
                        .and_then(|_| {
                            if env.balance(&fees) != 0 || env.balance(&treasury) != held {
                                return Err(format!(
                                    "sweep_fees left {} in the fee account and moved {} of {held}",
                                    env.balance(&fees),
                                    env.balance(&treasury)
                                ));
                            }
                            Ok((
                                (),
                                format!("the sell paid {collected} of the token into the fee account; sweep_fees moved all {held} to the treasury"),
                            ))
                        })
                }
            }
        }
        .and_then(|done| {
            counter_unchanged(env, home, &options, "fee account", before)?;
            Ok(done)
        });
        record(steps, "fee account", result);
    }

    // A wallet-to-wallet transfer, which the hook refuses, of a unit the trader holds: one
    // credited in the VM when the sell left none, so Token-2022 reaches the hook.
    if env.balance(&holding) == 0 {
        credit(env, &home.mint, &holding, 1);
    }
    let before = home.strategy.collected(&state(env));
    let friend = stranger(env);
    let friend_account = token_2022_account(env, &friend.pubkey(), &home.mint);
    let transfer = transfer_instruction(home, &holding, &friend_account, &trader.pubkey(), 1);
    let result = refused_with(
        env.send_meta(&[transfer], &[&trader]),
        HookError::TransferRefused,
    )
    .and_then(|done| {
        counter_unchanged(
            env,
            home,
            &options,
            "wallet-to-wallet transfer refused",
            before,
        )?;
        Ok(done)
    });
    record(steps, "wallet-to-wallet transfer refused", result);
}

/// The unlock steps of a contained config, each in a fresh VM of the snapshot, all run and
/// all recorded whatever came before (C003): `unlock` refused before it is due unless it
/// already is; with the counter written through its strategy's own account, refused one below
/// the goal before the deadline and passing at the goal, saying so (R2T-02); and passing with
/// the clock at its deadline.
#[allow(clippy::too_many_arguments)]
fn unlock_steps(
    snapshot: &Snapshot,
    hook: &[u8],
    strategies: Strategies,
    config: &Config,
    address: Pubkey,
    original: &[u8],
    options: Options,
    steps: &mut Vec<Step>,
) {
    // `unlock` before it is due.
    let result = vm(snapshot, hook, strategies).and_then(|mut env| {
        let state = env
            .svm
            .get_account(&ck(&config.market_state))
            .ok_or("the market state is not in the snapshot")?;
        let strategy = Strategy::owning(&state.owner).ok_or(format!(
            "the market state is owned by {}, neither the tax AMM nor the buy wall AMM",
            state.owner
        ))?;
        let collected = strategy.collected(&state.data);
        let due = terms::unlock_due(
            collected,
            config.unlock_goal,
            now(&env),
            config.unlock_deadline,
        );
        match due {
            None => refused_with(send_unlock(&mut env, config), HookError::UnlockNotDue),
            Some(by) => Ok((
                (),
                format!("already due by the {by:?} ({collected:?} of {} collected, deadline {}), so not tried", config.unlock_goal, config.unlock_deadline),
            )),
        }
    });
    let _ = step(steps, "unlock refused before it is due", result);

    // The goal path: one below the goal is not due before the deadline, the goal itself
    // unlocks, and says so (R2T-02).
    let goal = u128::from(config.unlock_goal);
    let result = if snapshot.unix_timestamp >= config.unlock_deadline {
        Ok((
            (),
            format!(
                "not tried: the deadline {} has passed, so one below the goal unlocks by it",
                config.unlock_deadline
            ),
        ))
    } else if goal == 0 {
        Err("the config's goal is zero".to_string())
    } else {
        unlock_at_count(
            snapshot,
            hook,
            strategies,
            config,
            options.counter,
            goal - 1,
        )
        .and_then(|(_, result)| refused_with(result, HookError::UnlockNotDue))
        .map(|(value, said)| {
            (
                value,
                format!("{said} with {} of {goal} collected", goal - 1),
            )
        })
    };
    let _ = step(steps, "unlock refused one below the goal", result);
    let result = unlock_at_count(snapshot, hook, strategies, config, options.counter, goal)
        .and_then(|(env, result)| {
            let meta =
                result.map_err(|failure| format!("refused with {}", error_name(&failure)))?;
            let said = format!("Unlocked by the goal: {goal} of {goal} collected");
            if !meta.logs.iter().any(|line| line.ends_with(&said)) {
                return Err(format!("unlocked, but the logs do not say \"{said}\""));
            }
            check_unlocked(&env, &address, original, config, snapshot.unix_timestamp)?;
            Ok((
                (),
                format!("{said}; both hook fields cleared, the config changed only by unlocked_at"),
            ))
        });
    let _ = step(steps, "unlock by the goal", result);

    // `unlock` at the deadline.
    let result = vm(snapshot, hook, strategies).and_then(|mut env| {
        let at = now(&env).max(config.unlock_deadline);
        warp_to(&mut env, at);
        send_unlock(&mut env, config)
            .map_err(|failure| format!("refused with {}", error_name(&failure)))?;
        check_unlocked(&env, &address, original, config, at)?;
        Ok((
            (),
            format!("unlocked at {at}, both hook fields cleared, the config changed only by unlocked_at"),
        ))
    });
    let _ = step(steps, "unlock at the deadline", result);
}

/// The strategy's program id compiled into the hook, against `records.devnet`'s when the
/// snapshot is devnet's (H072 for the tax AMM, #373 for the buy wall AMM); elsewhere there is
/// no record to compare with.
fn program_id_check(snapshot: &Snapshot, records: &Records, strategy: Strategy) -> Step {
    let compiled = strategy.id();
    let outcome = if snapshot.is_devnet() {
        let recorded = records.devnet["programs"][strategy.record()]["programId"]
            .as_str()
            .unwrap_or_default()
            .to_string();
        if recorded == compiled.to_string() {
            Ok(format!("{compiled}, as deployments/devnet.json records"))
        } else {
            Err(format!(
                "the hook is built for the {} {compiled}, but deployments/devnet.json records {recorded:?}",
                strategy.name()
            ))
        }
    } else {
        Ok(format!("{compiled} (not devnet, so no record to compare)"))
    };
    Step {
        excused: None,
        name: match strategy {
            Strategy::TaxAmm => "tax AMM program id",
            Strategy::BuyWallAmm => "buy wall AMM program id",
        },
        outcome,
    }
}

/// Both strategies' program id checks.
fn program_id_checks(snapshot: &Snapshot, records: &Records) -> Vec<Step> {
    Strategy::ALL
        .into_iter()
        .map(|strategy| program_id_check(snapshot, records, strategy))
        .collect()
}

/// What the repository records about devnet, which the gate holds a devnet snapshot to.
#[derive(Clone)]
struct Records {
    /// `deployments/devnet.json`.
    devnet: serde_json::Value,
    /// Every contained mint a devnet record in `deployments/` names, with the records naming
    /// it ([`recorded_mints`], C044).
    recorded_mints: BTreeMap<Pubkey, Vec<String>>,
    /// The configs of the committed fixture, `tests/fixtures/release-gate/devnet/`.
    fixture_configs: Vec<Pubkey>,
}

fn repo_file(path: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .join(path)
}

/// Every string anywhere in a JSON value, its object keys left out.
fn strings_of(value: &serde_json::Value, into: &mut std::collections::BTreeSet<String>) {
    match value {
        serde_json::Value::String(text) => {
            into.insert(text.clone());
        }
        serde_json::Value::Array(items) => items.iter().for_each(|item| strings_of(item, into)),
        serde_json::Value::Object(fields) => {
            fields.values().for_each(|item| strings_of(item, into))
        }
        _ => {}
    }
}

/// The contained mints a devnet record names, whatever its shape, as the freeze gate reads
/// them (`recordedSourcesOnDevnet` in `scripts/freeze.ts`, C044): every address it names
/// together with that address's config PDA under the hook, which only a contained mint has;
/// in a record that names the hook itself, each `["mint", <mint>]` row of its `record`; and in
/// one of the hook gate's census reports, the mint of each config it read.
fn contained_mints_of_record(record: &serde_json::Value, census_report: bool) -> Vec<Pubkey> {
    // A census report also names the gate's own fresh mints with their configs (its fresh
    // markets and binds), which live only in the gate's VM, so only its configs' mints are
    // recorded mints (code review of #374).
    if census_report {
        let mut mints: Vec<Pubkey> = record["configs"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|config| config["mint"].as_str()?.parse().ok())
            .collect();
        mints.sort();
        mints.dedup();
        return mints;
    }
    let mut strings = std::collections::BTreeSet::new();
    strings_of(record, &mut strings);
    let mut mints = std::collections::BTreeSet::new();
    let mut add = |text: Option<&str>| {
        if let Some(mint) = text.and_then(|text| text.parse::<Pubkey>().ok()) {
            mints.insert(mint);
        }
    };
    if strings.contains(&hook_id().to_string()) {
        for row in record["record"].as_array().into_iter().flatten() {
            if row[0] == "mint" {
                add(row[1].as_str());
            }
        }
    }
    for text in &strings {
        if let Ok(candidate) = text.parse::<Pubkey>() {
            if strings.contains(&config_pda(&candidate).to_string()) {
                mints.insert(candidate);
            }
        }
    }
    mints.into_iter().collect()
}

/// Every JSON file under `root`'s folder `dir` whose name starts with `devnet`, its path
/// relative to `root`, sorted.
fn devnet_records(root: &Path, dir: &str) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(root.join(dir)) else {
        return vec![];
    };
    let mut paths = vec![];
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let path = format!("{dir}/{name}");
        if entry.path().is_dir() {
            paths.extend(devnet_records(root, &path));
        } else if name.starts_with("devnet") && name.ends_with(".json") {
            paths.push(path);
        }
    }
    paths.sort();
    paths
}

/// Every contained mint a devnet record in `root`'s `deployments/` names
/// ([`contained_mints_of_record`]): the launch records, Aviary's runs, a buy wall home's
/// record whatever it is called and the hook gate's census reports, the set the freeze gate
/// reads (C044); each with the records that name it.
fn recorded_mints(root: &Path) -> BTreeMap<Pubkey, Vec<String>> {
    let mut recorded: BTreeMap<Pubkey, Vec<String>> = BTreeMap::new();
    for path in devnet_records(root, "deployments") {
        let record = read_json(&root.join(&path)).unwrap_or_else(|why| panic!("{why}"));
        let census_report = path.starts_with("deployments/release-gate/containment-hook/");
        for mint in contained_mints_of_record(&record, census_report) {
            recorded.entry(mint).or_default().push(path.clone());
        }
    }
    recorded
}

impl Records {
    fn committed() -> Records {
        let manifest = read_json(&fixture().join(MANIFEST_FILE)).unwrap();
        Records {
            devnet: read_json(&repo_file("deployments/devnet.json")).unwrap(),
            recorded_mints: recorded_mints(&repo_file("")),
            fixture_configs: keys(&manifest, "configs").unwrap(),
        }
    }

    /// The records as the committed fixture, copied on 2026-11-23, could know them: only the
    /// records every contained mint of which the fixture holds, so tests of the other checks
    /// can run on it; contained mints launched since are recorded only in later records.
    fn as_of_fixture() -> Records {
        let mut records = Records::committed();
        let fixture = snapshot(&fixture());
        let held: Vec<Pubkey> = fixture
            .configs
            .iter()
            .map(|config| Config::try_deserialize(&mut &fixture.account(config).data[..]).unwrap())
            .map(|config| ck(&config.mint))
            .collect();
        let later: Vec<String> = records
            .recorded_mints
            .iter()
            .filter(|(mint, _)| !held.contains(mint))
            .flat_map(|(_, sources)| sources.clone())
            .collect();
        records.recorded_mints.retain(|_, sources| {
            sources.retain(|source| !later.contains(source));
            !sources.is_empty()
        });
        records
    }
}

/// The census checks' explicit exceptions, each naming why (R2T-01).
#[derive(Clone, Default)]
struct Overrides {
    /// Lets a deployed hook with no config at all pass.
    allow_empty: Option<String>,
    /// Lets a devnet snapshot miss configs of the fixture or of recorded contained mints.
    allow_fewer: Option<String>,
    /// Lets the fresh buy wall bind run on this tree's harness build of the buy wall AMM when
    /// the cluster's cannot run this tree's launch (R2G-05).
    allow_stale_buy_wall: Option<String>,
}

/// The census of the snapshot, checked (R2T-01, R2T-04, R2T-05).
fn census_steps(snapshot: &Snapshot, records: &Records, overrides: &Overrides) -> Vec<Step> {
    let mut steps = vec![];
    let hook = hook_id();
    steps.push(Step {
        excused: None,
        name: "program id",
        outcome: if snapshot.program == hook {
            Ok(format!("the snapshot is of {hook}, the build's declare_id!"))
        } else {
            Err(format!(
                "the snapshot is of {}, but the build under test is the hook {hook} (its declare_id!)",
                snapshot.program
            ))
        },
    });

    let mut problems = vec![];
    let mut mints = vec![];
    for config in &snapshot.configs {
        match snapshot.get(config) {
            None => problems.push(format!(
                "the config {config} the census lists is not in the snapshot"
            )),
            Some(account)
                if account.owner != hook
                    || account.data.len() != Config::SPACE
                    || account.data[..8] != *Config::DISCRIMINATOR =>
            {
                problems.push(format!(
                    "{config}, listed as a config, is not one of the hook's"
                ))
            }
            Some(account) => mints.push(Pubkey::new_from_array(
                account.data[9..41].try_into().unwrap(),
            )),
        }
    }
    let expected: Vec<Pubkey> = mints.iter().map(validation_pda).collect();
    for validation in &snapshot.validation_accounts {
        match snapshot.get(validation) {
            None => problems.push(format!(
                "the validation account {validation} the census lists is not in the snapshot"
            )),
            Some(account) if account.owner != hook || account.data.len() != VALIDATION_LEN => {
                problems.push(format!(
                    "{validation}, listed as a validation account, is not one of the hook's"
                ))
            }
            Some(_) if !expected.contains(validation) => problems.push(format!(
                "the validation account {validation} belongs to no config"
            )),
            Some(_) => {}
        }
    }
    for (validation, mint) in expected.iter().zip(&mints) {
        if !snapshot.validation_accounts.contains(validation) {
            problems.push(format!(
                "the config of mint {mint} has no validation account at {validation}"
            ));
        }
    }
    for (address, account) in &snapshot.accounts {
        if account.owner == hook
            && !snapshot.configs.contains(address)
            && !snapshot.validation_accounts.contains(address)
        {
            problems.push(format!(
                "{address}, owned by the hook, is not in the census"
            ));
        }
    }
    steps.push(Step {
        excused: None,
        name: "census",
        outcome: if problems.is_empty() {
            Ok(format!(
                "{} configs and {} validation accounts, paired, and no other hook account",
                snapshot.configs.len(),
                snapshot.validation_accounts.len()
            ))
        } else {
            Err(problems.join("; "))
        },
    });

    steps.push(Step {
        excused: None,
        name: "configs found",
        outcome: match (&overrides.allow_empty, snapshot.deployed, snapshot.configs.len()) {
            (_, false, 0) => Ok("the hook is not deployed yet and holds no config".into()),
            (Some(why), true, 0) => Ok(format!("no config, allowed by HOOK_GATE_ALLOW_EMPTY: {why}")),
            (None, true, 0) => Err(format!(
                "the hook is deployed on {} but the census found no config; an RPC that answered with an empty list must not pass the gate (set HOOK_GATE_ALLOW_EMPTY to why, if the cluster really holds none)",
                snapshot.url
            )),
            (_, _, count) => Ok(format!("{count} configs")),
        },
    });

    if snapshot.is_devnet() {
        let mut problems = vec![];
        let recorded_hook = records.devnet["programs"]["containment-hook"]["programId"].as_str();
        if recorded_hook == Some(hook.to_string().as_str()) && !snapshot.deployed {
            problems.push(format!(
                "deployments/devnet.json records the hook {hook}, but the snapshot read it as not deployed"
            ));
        }
        let mut fewer = vec![];
        for config in &records.fixture_configs {
            if !snapshot.configs.contains(config) {
                fewer.push(format!(
                    "the config {config} of the committed fixture is missing"
                ));
            }
        }
        for (mint, sources) in &records.recorded_mints {
            if !mints.contains(mint) {
                fewer.push(format!(
                    "the contained mint {mint} recorded in {} has no config",
                    sources.join(", ")
                ));
            }
        }
        let allowed = match (&overrides.allow_fewer, fewer.is_empty()) {
            (Some(why), false) => format!(
                " (missing, allowed by HOOK_GATE_ALLOW_FEWER: {why}: {})",
                fewer.join("; ")
            ),
            (None, false) => {
                problems.extend(fewer);
                String::new()
            }
            (_, true) => String::new(),
        };
        steps.push(Step {
            excused: None,
            name: "devnet records",
            outcome: if problems.is_empty() {
                Ok(format!(
                    "every config of the fixture ({}) and every contained mint recorded in deployments/ ({}) is there, and the recorded hook is deployed{allowed}",
                    records.fixture_configs.len(),
                    records.recorded_mints.len()
                ))
            } else {
                Err(problems.join("; "))
            },
        });
    }
    steps
}

/// What a panic said.
fn panic_message(panic: Box<dyn std::any::Any + Send>) -> String {
    panic
        .downcast_ref::<String>()
        .cloned()
        .or_else(|| panic.downcast_ref::<&str>().map(|s| s.to_string()))
        .unwrap_or_default()
}

/// Why a launch panicked, as the step reports it.
fn launch_failure(panic: Box<dyn std::any::Any + Send>) -> String {
    format!("the launch failed: {}", error_name(&panic_message(panic)))
}

/// Passes when a freshly launched mint's config is contained and bound to `market`, and the
/// mint's hook fields name the hook and its unlock PDA.
fn check_fresh_binding(
    config_data: &[u8],
    mint_data: &[u8],
    mint: &Pubkey,
    market: &Pubkey,
    what: &str,
) -> Result<String, String> {
    let bound = Config::try_deserialize(&mut &config_data[..])
        .map_err(|e| format!("the config does not decode: {e}"))?;
    let hook_fields = containment_hook::mint::read_mint(mint_data)
        .ok_or("the mint does not read")?
        .transfer_hook;
    let expected = Some(TransferHook {
        authority: Some(unlock_pda(mint).to_bytes()),
        program: Some(hook_id().to_bytes()),
    });
    if bound.unlocked_at.is_some() || ck(&bound.market) != *market || hook_fields != expected {
        return Err(format!(
            "bound, but the config is {bound:?} and the mint's hook fields {hook_fields:?}"
        ));
    }
    Ok(format!(
        "the fresh mint {mint} bound to its home market {market} on the {what} and seeded through the hook"
    ))
}

/// The URL and genesis hash the gate reads its own fresh markets under: no cluster's.
const FRESH_MARKET: &str = "the gate's own fresh market";

/// A fresh market the gate made itself and bound a fresh mint to: the bind step, and when it
/// passed, the market copied as a snapshot ([`synthetic::snapshot_of`]) with the strategies
/// its reading runs on.
struct FreshMarket<'a> {
    bind: Step,
    copy: Option<(Snapshot, Strategies<'a>)>,
}

/// A fresh mint bound to a fresh tax AMM home market on the router with the candidate, and
/// seeded through the hook tail as the launch script does (R2T-03), on the tax AMM the cluster
/// runs when given.
fn fresh_tax_market<'a>(hook: &[u8], strategies: Strategies<'a>) -> FreshMarket<'a> {
    let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let mut env = Env::new();
        if let Some(program) = strategies.tax_amm {
            env.svm.add_program(strategy_id(), program).unwrap();
        }
        env.svm.add_program(hook_id(), hook).unwrap();
        let launched = launch(&mut env);
        (env, launched)
    }))
    .map_err(launch_failure)
    .and_then(|(env, launched)| {
        let account = |address: &Pubkey| env.svm.get_account(address).unwrap_or_default().data;
        let said = check_fresh_binding(
            &account(&config_pda(&launched.mint)),
            &account(&launched.mint),
            &launched.mint,
            &launched.market.market,
            "tax AMM",
        )?;
        let holders = vec![
            launched.market.vaults[CONTAINED],
            fee_account(&launched.market, &launched.mint),
            launched.holder,
        ];
        let binding = synthetic::Binding::tax(launched.mint, &launched.market, Some(holders));
        let copy = synthetic::snapshot_of(&env.svm, &[binding], FRESH_MARKET)?;
        Ok((said, copy))
    });
    fresh_market("bind a fresh mint", outcome, strategies)
}

/// A fresh mint bound with the candidate to a buy wall AMM market of its own, created through
/// the router, and seeded by the buy wall AMM's `seed` through the hook, as the launch's buy
/// wall home market is (docs/spec/containment-hook.md, "Home markets on the buy wall AMM",
/// "Launch"); the buy wall AMM the cluster runs when given, the harness's build otherwise.
fn fresh_buy_wall_launch(
    hook: &[u8],
    strategies: Strategies,
) -> Result<(String, Snapshot), String> {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let mut env = bw::Env::new();
        if let Some(program) = strategies.buy_wall_amm {
            env.svm.add_program(bw::strategy_id(), program).unwrap();
        }
        env.svm.add_program(hook_id(), hook).unwrap();
        let launched = bw::launch(&mut env, bw::GOAL, 30 * DAY);
        (env, launched)
    }))
    .map_err(launch_failure)
    .and_then(|(env, launched)| {
        let account = |address: &Pubkey| env.svm.get_account(address).unwrap_or_default().data;
        let said = check_fresh_binding(
            &account(&config_pda(&launched.mint)),
            &account(&launched.mint),
            &launched.mint,
            &launched.market.market,
            "buy wall AMM",
        )?;
        let holders = vec![
            launched.market.token_vault,
            pda::fee_account(&launched.market.market, &launched.mint, &TOKEN_2022),
            pda::associated_token(&env.admin.pubkey(), &launched.mint, &TOKEN_2022),
        ];
        let binding = synthetic::Binding::buy_wall(launched.mint, &launched.market, Some(holders));
        let copy = synthetic::snapshot_of(&env.svm, &[binding], FRESH_MARKET)?;
        Ok((said, copy))
    })
}

/// [`fresh_buy_wall_launch`] on the buy wall AMM given; when that fails and
/// `HOOK_GATE_ALLOW_STALE_BUY_WALL` says why, on this tree's harness build instead, saying
/// both (R2G-05).
fn fresh_buy_wall_market<'a>(
    hook: &[u8],
    strategies: Strategies<'a>,
    overrides: &Overrides,
) -> FreshMarket<'a> {
    let name = "bind a fresh mint on a buy wall market";
    let outcome = fresh_buy_wall_launch(hook, strategies);
    match (
        &outcome,
        &overrides.allow_stale_buy_wall,
        strategies.buy_wall_amm,
    ) {
        (Err(refused), Some(why), Some(_)) => {
            let harness = Strategies {
                buy_wall_amm: None,
                ..strategies
            };
            let outcome = fresh_buy_wall_launch(hook, harness)
                .map(|(said, copy)| {
                    (
                        format!(
                            "{said}, on this tree's harness build of the buy wall AMM, since the cluster's refused it ({refused}), allowed by HOOK_GATE_ALLOW_STALE_BUY_WALL: {why}"
                        ),
                        copy,
                    )
                })
                .map_err(|again| {
                    format!("the cluster's buy wall AMM refused it ({refused}), and so did this tree's harness build: {again}")
                });
            fresh_market(name, outcome, harness)
        }
        _ => fresh_market(name, outcome, strategies),
    }
}

fn fresh_market<'a>(
    name: &'static str,
    outcome: Result<(String, Snapshot), String>,
    strategies: Strategies<'a>,
) -> FreshMarket<'a> {
    let (outcome, copy) = match outcome {
        Ok((said, copy)) => (Ok(said), Some((copy, strategies))),
        Err(why) => (Err(why), None),
    };
    FreshMarket {
        bind: Step {
            excused: None,
            name,
            outcome,
        },
        copy,
    }
}

/// [`fresh_tax_market`]'s bind step alone.
fn bind_fresh_mint(hook: &[u8], strategies: Strategies) -> Step {
    fresh_tax_market(hook, strategies).bind
}

/// [`fresh_buy_wall_market`]'s bind step alone, with no override.
fn bind_fresh_buy_wall_mint(hook: &[u8], strategies: Strategies) -> Step {
    fresh_buy_wall_market(hook, strategies, &Overrides::default()).bind
}

/// The gate's own fresh markets, one on each strategy, each bound and seeded with the
/// candidate, and on each that bound, every trade and refusal step and every unlock step a
/// contained config gets, none ever excused (R2G-04, as the buy wall gate's own contained
/// market does, `POOL4-53`): so every run tries every rule of the hook with the strategies the
/// cluster runs, whatever the cluster holds.
fn fresh_markets(
    hook: &[u8],
    strategies: Strategies,
    overrides: &Overrides,
    options: Options,
) -> (Vec<Step>, Vec<Reading>) {
    let options = Options {
        deployed: None,
        ..options
    };
    let mut binds = vec![];
    let mut readings = vec![];
    for fresh in [
        fresh_tax_market(hook, strategies),
        fresh_buy_wall_market(hook, strategies, overrides),
    ] {
        binds.push(fresh.bind);
        if let Some((copy, strategies)) = fresh.copy {
            for config in copy.configs() {
                readings.push(check_config_with(&copy, hook, strategies, config, options));
            }
        }
    }
    (binds, readings)
}

/// The gate's whole reading of a snapshot with `hook`, and the strategies' builds given.
struct Gate {
    census: Vec<Step>,
    /// Each strategy's program id compiled into the hook, against the devnet record.
    program_ids: Vec<Step>,
    /// A fresh mint bound on each strategy.
    binds: Vec<Step>,
    /// The reading of each fresh market that bound, never excused (R2G-04).
    fresh: Vec<Reading>,
    /// The reading of each config the cluster holds.
    readings: Vec<Reading>,
}

impl Gate {
    /// The steps that are not a config's: the census, the program ids and the fresh binds.
    fn cluster_steps(&self) -> impl Iterator<Item = &Step> {
        self.census
            .iter()
            .chain(&self.program_ids)
            .chain(&self.binds)
    }

    fn failures(&self) -> Vec<String> {
        let mut failures: Vec<String> = self.cluster_steps().filter_map(Step::failure).collect();
        for reading in self.fresh.iter().chain(&self.readings) {
            failures.extend(reading.failures());
        }
        failures
    }

    /// Every step the relative rule excused, with why.
    fn excused(&self) -> Vec<String> {
        self.readings
            .iter()
            .flat_map(|reading| {
                reading.steps.iter().filter_map(move |step| {
                    step.excused.as_ref().map(|why| {
                        format!(
                            "{} ({:?}): {}: {why}",
                            reading.config, reading.mint, step.name
                        )
                    })
                })
            })
            .collect()
    }

    fn census_step(&self, name: &str) -> &Step {
        self.census
            .iter()
            .find(|step| step.name == name)
            .unwrap_or_else(|| panic!("no census step {name}: {:#?}", self.census))
    }

    fn bind_step(&self, name: &str) -> &Step {
        self.binds
            .iter()
            .find(|step| step.name == name)
            .unwrap_or_else(|| panic!("no bind step {name}: {:#?}", self.binds))
    }
}

/// The gate's reading with the records the committed devnet fixture could know of
/// ([`Records::as_of_fixture`]); the live gate holds devnet to every record.
fn gate(snapshot: &Snapshot, hook: &[u8], strategies: Strategies) -> Gate {
    gate_with(
        snapshot,
        hook,
        strategies,
        &Records::as_of_fixture(),
        &Overrides::default(),
        Options::default(),
    )
}

fn gate_with(
    snapshot: &Snapshot,
    hook: &[u8],
    strategies: Strategies,
    records: &Records,
    overrides: &Overrides,
    options: Options,
) -> Gate {
    let (binds, fresh) = fresh_markets(hook, strategies, overrides, options);
    Gate {
        census: census_steps(snapshot, records, overrides),
        program_ids: program_id_checks(snapshot, records),
        binds,
        fresh,
        readings: snapshot
            .configs()
            .into_iter()
            .map(|config| {
                let mut reading = check_config_with(snapshot, hook, strategies, config, options);
                if let Some(deployed) = options.deployed {
                    excuse_shared_failures(&mut reading, snapshot, deployed, strategies, options);
                }
                reading
            })
            .collect(),
    }
}

/// A program's executable hash as `solana-verify get-program-hash` gives it: the SHA-256 of
/// its bytes without the trailing zeros a program account pads them with.
fn executable_hash(program: &[u8]) -> String {
    use sha2::Digest;
    let end = program
        .iter()
        .rposition(|&byte| byte != 0)
        .map_or(0, |i| i + 1);
    sha2::Sha256::digest(&program[..end])
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn fixture() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/release-gate/devnet")
}

/// The synthetic fixture of buy wall home markets, made by [`synthetic::synthesize`].
fn buy_wall_fixture() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/release-gate/synthetic-buy-wall")
}

/// The steps of a contained config's reading, in order.
const CONTAINED_STEPS: [&str; 13] = [
    "decode",
    "home market",
    "home market open",
    "buy into an account whose owner can change refused",
    "buy",
    "direct Execute refused",
    "sell",
    "fee account",
    "wallet-to-wallet transfer refused",
    "unlock refused before it is due",
    "unlock refused one below the goal",
    "unlock by the goal",
    "unlock at the deadline",
];

/// The build under test serves every config devnet held on 2026-11-23: each of the three
/// contained tokens trades, refuses a buy into an account whose owner can change, a direct
/// `Execute` and a wallet-to-wallet transfer, unlocks by its goal and at its deadline, and
/// each of the three unlocked ones stays unlocked; a fresh mint binds.
#[test]
fn sos_h011_the_build_serves_every_devnet_config() {
    let snapshot = snapshot(&fixture());
    let gate = gate(&snapshot, &hook_so(), HARNESS);
    let failures = gate.failures();
    assert!(failures.is_empty(), "{failures:#?}");
    let contained: Vec<_> = gate
        .readings
        .iter()
        .filter(|reading| reading.contained == Some(true))
        .collect();
    assert_eq!(gate.readings.len(), 6, "devnet's six configs");
    assert_eq!(contained.len(), 3, "three of them still contained");
    for reading in contained {
        let names: Vec<_> = reading.steps.iter().map(|step| step.name).collect();
        assert_eq!(names, CONTAINED_STEPS, "{reading:#?}");
    }
}

/// The build under test serves every config of the synthetic buy wall fixture (#373): its
/// contained token, on a buy wall home market, buys, refuses a buy into an account whose owner
/// can change, a direct `Execute` and a wallet-to-wallet transfer, sells (Pipeline's fee in
/// SOL, so the fee account step does not apply), unlocks by its goal with the market's
/// `fees_collected` written through the buy wall AMM's own `MarketState`, and at its deadline;
/// its unlocked token stays unlocked; and a fresh mint binds on each strategy.
#[test]
fn the_build_serves_every_buy_wall_home_config() {
    let snapshot = snapshot(&buy_wall_fixture());
    assert!(!snapshot.is_devnet());
    let gate = gate(&snapshot, &hook_so(), HARNESS);
    let failures = gate.failures();
    assert!(failures.is_empty(), "{failures:#?}");
    assert_eq!(gate.readings.len(), 2, "the fixture's two configs");
    let contained: Vec<_> = gate
        .readings
        .iter()
        .filter(|reading| reading.contained == Some(true))
        .collect();
    assert_eq!(contained.len(), 1, "one of them still contained");
    let reading = contained[0];
    let names: Vec<_> = reading.steps.iter().map(|step| step.name).collect();
    assert_eq!(names, CONTAINED_STEPS, "{reading:#?}");
    let said = |name: &str| reading.step(name).unwrap().outcome.clone().unwrap();
    assert!(
        said("home market").contains("on the buy wall AMM"),
        "{reading:#?}"
    );
    assert!(
        said("fee account").starts_with("not applicable"),
        "{reading:#?}"
    );
    assert!(
        said("unlock by the goal").starts_with("Unlocked by the goal: "),
        "{reading:#?}"
    );
    assert!(reading.warnings.is_empty(), "{reading:#?}");
    for name in [
        "bind a fresh mint",
        "bind a fresh mint on a buy wall market",
    ] {
        let bind = gate.bind_step(name);
        assert!(bind.outcome.is_ok(), "{bind:?}");
    }
}

/// The synthetic fixture's contained config, which sits on a buy wall home market.
fn contained_buy_wall_config(snapshot: &Snapshot) -> Pubkey {
    contained_before_its_deadline(snapshot)
}

/// `fees_collected` written 16 bytes past where the buy wall AMM keeps it: what a candidate
/// that reads the counter at a moved offset sees of a market that reached its goal.
fn write_fees_misread(_: Strategy, data: &mut [u8], fees_collected: u128) -> Result<(), String> {
    let at = bw::FEES_COLLECTED + 16;
    data[at..at + 16].copy_from_slice(&fees_collected.to_le_bytes());
    Ok(())
}

/// #373, the goal on a buy wall home: a candidate that misreads `fees_collected` low passes
/// the "not due" step but fails the goal step, which writes the counter through the buy wall
/// AMM's own `MarketState`; the gate's own writer unlocks it.
#[test]
fn the_gate_refuses_a_buy_wall_counter_misread() {
    let snapshot = snapshot(&buy_wall_fixture());
    let address = contained_buy_wall_config(&snapshot);
    let options = Options {
        counter: write_fees_misread,
        ..Options::default()
    };
    let reading = check_config_with(&snapshot, &hook_so(), HARNESS, address, options);
    assert!(
        reading
            .step("unlock refused before it is due")
            .unwrap()
            .outcome
            .is_ok(),
        "{reading:#?}"
    );
    let why = reading
        .step("unlock by the goal")
        .unwrap_or_else(|| panic!("{reading:#?}"))
        .outcome
        .clone()
        .expect_err("the goal step must fail");
    assert!(why.contains("UnlockNotDue"), "{why}");
}

/// #373: on devnet, known by its genesis hash, the buy wall AMM compiled into the hook must be
/// the one `deployments/devnet.json` records, as the tax AMM's must (H072); the committed
/// record matches the build.
#[test]
fn the_hooks_buy_wall_amm_is_devnets() {
    let devnet = snapshot(&fixture());
    let step = program_id_check(&devnet, &Records::committed(), Strategy::BuyWallAmm);
    assert!(step.outcome.is_ok(), "{step:?}");
    let mut wrong = Records::committed();
    wrong.devnet["programs"]["buy-wall-amm"]["programId"] = strategy_id().to_string().into();
    let why = program_id_check(&devnet, &wrong, Strategy::BuyWallAmm)
        .outcome
        .expect_err("refused");
    assert!(
        why.contains("the hook is built for the buy wall AMM"),
        "{why}"
    );
    let gate = Gate {
        census: vec![],
        program_ids: program_id_checks(&devnet, &wrong),
        binds: vec![],
        fresh: vec![],
        readings: vec![],
    };
    assert_eq!(gate.failures().len(), 1, "{:#?}", gate.program_ids);
    // Off devnet there is no record to hold it to.
    let synthetic = snapshot(&buy_wall_fixture());
    assert!(program_id_check(&synthetic, &wrong, Strategy::BuyWallAmm)
        .outcome
        .is_ok());
}

/// #373: with buy wall home configs to serve, the live gate refuses to run them against the
/// harness's buy wall AMM: the cluster's build must be given, as the tax AMM's must (R2T-05).
#[test]
fn the_live_gate_needs_the_clusters_buy_wall_amm() {
    let synthetic = snapshot(&buy_wall_fixture());
    assert_eq!(home_strategies(&synthetic), [Strategy::BuyWallAmm]);
    let harness = bw::strategy_so();
    let why = strategies_given_check(&synthetic, HARNESS)
        .outcome
        .expect_err("refused");
    assert!(
        why.contains("on the buy wall AMM but no deployed build"),
        "{why}"
    );
    let given = Strategies {
        tax_amm: None,
        buy_wall_amm: Some(&harness),
    };
    assert!(strategies_given_check(&synthetic, given).outcome.is_ok());
    // Devnet's configs all sit on tax markets.
    let devnet = snapshot(&fixture());
    assert_eq!(home_strategies(&devnet), [Strategy::TaxAmm]);
    assert!(strategies_given_check(&devnet, given).outcome.is_err());
}

/// #373: a buy wall Market whose market state another program owns is no home market the
/// gate trades: the reading stops at the home market step.
#[test]
fn the_gate_refuses_a_home_market_state_of_another_owner() {
    let mut snapshot = snapshot(&buy_wall_fixture());
    let address = contained_buy_wall_config(&snapshot);
    let config = Config::try_deserialize(&mut &snapshot.account(&address).data[..]).unwrap();
    snapshot.account_mut(&ck(&config.market_state)).owner = strategy_id();
    let reading = check_config(&snapshot, &hook_so(), HARNESS, address);
    let why = reading
        .step("home market")
        .unwrap()
        .outcome
        .clone()
        .expect_err("refused");
    assert!(
        why.contains("not the buy wall AMM the Market runs on"),
        "{why}"
    );
    assert!(reading.step("buy").is_none(), "{reading:#?}");
}

/// A stand-in cluster serving a snapshot folder (`tests/release_gate/stub_rpc.py`), killed
/// when dropped.
struct StubRpc {
    child: std::process::Child,
    url: String,
}

impl StubRpc {
    fn serve(snapshot: &Path, programs: &[(Pubkey, PathBuf)]) -> StubRpc {
        use std::io::BufRead;
        let mut command = std::process::Command::new("python3");
        command
            .arg("-I")
            .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/release_gate/stub_rpc.py"))
            .arg("--snapshot")
            .arg(snapshot)
            .stdout(std::process::Stdio::piped());
        for (id, file) in programs {
            command
                .arg("--program")
                .arg(format!("{id}={}", file.display()));
        }
        let mut child = command.spawn().expect("python3");
        let mut port = String::new();
        std::io::BufReader::new(child.stdout.take().unwrap())
            .read_line(&mut port)
            .unwrap();
        let Ok(port) = port.trim().parse::<u16>() else {
            let status = child.wait();
            panic!(
                "the stand-in cluster did not start ({status:?}, it printed {port:?} for its port); its error is above"
            );
        };
        StubRpc {
            child,
            url: format!("http://127.0.0.1:{port}"),
        }
    }
}

impl Drop for StubRpc {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// The folder the harness's programs are built into.
fn deploy_dir() -> PathBuf {
    std::env::var("SBF_OUT_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| Path::new(env!("CARGO_MANIFEST_DIR")).join("../target/deploy"))
}

/// #373: `gate_snapshot.py` copies a cluster whose home markets run on the buy wall AMM (it
/// needs the toolchain's `solana` on PATH, for its addresses and program dumps): run
/// against a stand-in cluster serving the synthetic fixture, it copies every account the
/// fixture holds, the holders and the clock, dumps the deployed hook and the buy wall AMM the
/// home markets run on as `buy_wall_amm_deployed.so`, which the manifest names, and the gate
/// passes what it copied with those dumps.
#[test]
fn the_snapshot_copies_buy_wall_home_markets() {
    let fixture = buy_wall_fixture();
    let deploy = deploy_dir();
    let stub = StubRpc::serve(
        &fixture,
        &[
            (hook_id(), deploy.join("containment_hook.so")),
            (Strategy::BuyWallAmm.id(), deploy.join("buy_wall_amm.so")),
        ],
    );
    let dir = temp_folder("buy-wall-snapshot");
    let out = dir.join("snapshot");
    let run = std::process::Command::new("python3")
        .arg("-I")
        .arg(script("gate_snapshot.py"))
        .args([
            "--url",
            &stub.url,
            "--program",
            &hook_id().to_string(),
            "--out",
        ])
        .arg(&out)
        .output()
        .expect("python3");
    assert!(run.status.success(), "{run:?}");

    let copied = snapshot(&out);
    let expected = snapshot(&fixture);
    assert_eq!(copied.configs, expected.configs);
    assert_eq!(copied.validation_accounts, expected.validation_accounts);
    assert_eq!(
        copied.accounts.iter().map(|(k, _)| *k).collect::<Vec<_>>(),
        expected
            .accounts
            .iter()
            .map(|(k, _)| *k)
            .collect::<Vec<_>>()
    );
    assert_eq!(
        (copied.slot, copied.unix_timestamp),
        (expected.slot, expected.unix_timestamp)
    );
    let manifest = read_json(&out.join(MANIFEST_FILE)).unwrap();
    let programs = &manifest["programs"];
    assert_eq!(
        programs["buy_wall_amm"], "buy_wall_amm_deployed.so",
        "{programs}"
    );
    assert_eq!(
        programs["buy_wall_amm_id"],
        Strategy::BuyWallAmm.id().to_string(),
        "{programs}"
    );
    assert!(programs.get("tax_amm").is_none(), "{programs}");
    let dumped = std::fs::read(out.join("buy_wall_amm_deployed.so")).unwrap();
    assert_eq!(
        executable_hash(&dumped),
        executable_hash(&bw::strategy_so())
    );
    let given = Strategies {
        tax_amm: None,
        buy_wall_amm: Some(&dumped),
    };
    let gate = gate(&copied, &hook_so(), given);
    assert!(gate.failures().is_empty(), "{:#?}", gate.failures());
    assert!(strategies_given_check(&copied, given).outcome.is_ok());
    drop(stub);
    std::fs::remove_dir_all(&dir).unwrap();
}

/// `pre-deploy.sh` runs the live gate alone, by its exact name: the other ignored tests (the
/// fixture's synthetic run) need settings of their own, so `--ignored` alone would fail every
/// deploy (found running `pre-deploy.sh` against the stand-in cluster, #373).
#[test]
fn pre_deploy_runs_the_live_gate_alone() {
    let script = std::fs::read_to_string(script("pre-deploy.sh")).unwrap();
    let live = "the_release_gate_passes_the_candidate_on_the_clusters_configs";
    assert!(script.contains(&format!("--exact {live}")), "{script}");
    let source = std::fs::read_to_string(
        Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/release_gate.rs"),
    )
    .unwrap();
    assert!(source.contains(&format!("fn {live}()")));
}

/// Review finding of #373: a dump of a strategy that does not load fails each reading's first
/// step, so the live gate still writes its report, rather than panicking before it.
#[test]
fn a_strategy_dump_that_does_not_load_fails_a_step() {
    let snapshot = snapshot(&buy_wall_fixture());
    let broken = Strategies {
        tax_amm: None,
        buy_wall_amm: Some(b"not a program"),
    };
    let reading = check_config(&snapshot, &hook_so(), broken, snapshot.configs()[0]);
    let step = reading
        .step("load the programs")
        .unwrap_or_else(|| panic!("{reading:#?}"));
    let why = step.outcome.clone().expect_err("refused");
    assert!(
        why.contains("the buy wall AMM given does not load"),
        "{why}"
    );
    assert_eq!(reading.steps.len(), 1, "{reading:#?}");
}

/// Writes the synthetic buy wall fixture: `HOOK_GATE_SYNTHESIZE_OUT=<empty or new folder>
/// cargo test -p containment-hook --test release_gate -- --ignored
/// the_buy_wall_fixture_is_made_by_the_synthetic_run`, then move the folder to
/// `tests/fixtures/release-gate/synthetic-buy-wall/`.
#[test]
#[ignore = "writes the synthetic buy wall fixture into HOOK_GATE_SYNTHESIZE_OUT"]
fn the_buy_wall_fixture_is_made_by_the_synthetic_run() {
    let out = std::env::var("HOOK_GATE_SYNTHESIZE_OUT").expect("set HOOK_GATE_SYNTHESIZE_OUT");
    synthetic::synthesize(Path::new(&out)).unwrap();
    let snapshot = snapshot(Path::new(&out));
    let failures = gate(&snapshot, &hook_so(), HARNESS).failures();
    assert!(failures.is_empty(), "{failures:#?}");
}

/// The gate refuses a build whose `Config` no longer fits the deployed build's accounts.
/// The one-byte-larger `Config` of H011 is shown here from the other side: a contained
/// config one byte shorter than the build's `Config` still decodes and trades, but `unlock`
/// can't write it back, which only the gate's unlock catches.
#[test]
fn sos_h011_the_gate_refuses_a_config_the_build_cant_write_back() {
    let mut snapshot = snapshot(&fixture());
    let contained = snapshot
        .configs()
        .into_iter()
        .find(|address| snapshot.account(address).data[228] == 0)
        .expect("a contained config");
    snapshot.account_mut(&contained).data.pop();
    let reading = check_config(&snapshot, &hook_so(), HARNESS, contained);
    let outcome = |name: &str| {
        reading
            .step(name)
            .unwrap_or_else(|| panic!("no step {name}: {reading:#?}"))
            .outcome
            .clone()
    };
    assert!(outcome("buy").is_ok(), "{reading:#?}");
    assert!(outcome("sell").is_ok(), "{reading:#?}");
    let unlock = outcome("unlock by the goal").expect_err("the unlock must fail");
    assert!(unlock.contains("AccountDidNotSerialize"), "{unlock}");
}

/// H072: the tax AMM compiled into the hook is the one deployed on devnet.
#[test]
fn sos_h072_the_hooks_tax_amm_is_devnets() {
    let step = program_id_check(
        &snapshot(&fixture()),
        &Records::committed(),
        Strategy::TaxAmm,
    );
    assert!(step.outcome.is_ok(), "{step:?}");
}

/// The fixture's first contained config whose deadline is still ahead of the snapshot.
fn contained_before_its_deadline(snapshot: &Snapshot) -> Pubkey {
    snapshot
        .configs()
        .into_iter()
        .find(|address| {
            let config = Config::try_deserialize(&mut &snapshot.account(address).data[..]).unwrap();
            config.unlocked_at.is_none() && config.unlock_deadline > snapshot.unix_timestamp
        })
        .expect("a contained config before its deadline")
}

/// R2T-01: a snapshot whose census lists a config it does not hold, as a partial or failed
/// read leaves it, is refused; and one whose census itself misses a config devnet held is
/// refused against the committed fixture, unless an override names why.
#[test]
fn sos_r2t01_the_gate_refuses_a_snapshot_missing_a_config() {
    let full = snapshot(&fixture());
    let records = Records::as_of_fixture();
    let census = |snapshot: &Snapshot, overrides: &Overrides| Gate {
        census: census_steps(snapshot, &records, overrides),
        program_ids: program_id_checks(snapshot, &records),
        binds: vec![],
        fresh: vec![],
        readings: vec![],
    };
    let whole = census(&full, &Overrides::default());
    assert!(whole.failures().is_empty(), "{:#?}", whole.census);

    // The census lists six configs; one of their files is gone.
    let dropped = full.configs[0];
    let mut missing_file = full.clone();
    missing_file
        .accounts
        .retain(|(address, _)| *address != dropped);
    let gate = census(&missing_file, &Overrides::default());
    let why = gate
        .census_step("census")
        .outcome
        .clone()
        .expect_err("refused");
    assert!(
        why.contains(&format!(
            "the config {dropped} the census lists is not in the snapshot"
        )),
        "{why}"
    );

    // An RPC that answered with five of the six: the census and its files agree, but devnet
    // held six.
    let mut partial = missing_file.clone();
    let mint = Config::try_deserialize(&mut &full.account(&dropped).data[..])
        .unwrap()
        .mint;
    let validation = validation_pda(&ck(&mint));
    partial.configs.retain(|address| *address != dropped);
    partial
        .validation_accounts
        .retain(|address| *address != validation);
    partial
        .accounts
        .retain(|(address, _)| *address != validation);
    let gate = census(&partial, &Overrides::default());
    assert!(
        gate.census_step("census").outcome.is_ok(),
        "{:#?}",
        gate.census
    );
    let why = gate
        .census_step("devnet records")
        .outcome
        .clone()
        .expect_err("refused");
    assert!(
        why.contains(&format!(
            "the config {dropped} of the committed fixture is missing"
        )),
        "{why}"
    );
    let allowed = census(
        &partial,
        &Overrides {
            allow_fewer: Some("the config was closed on purpose".into()),
            ..Overrides::default()
        },
    );
    assert!(allowed.failures().is_empty(), "{:#?}", allowed.census);

    // A hook-owned account the census does not list.
    let mut unlisted = full.clone();
    unlisted.configs.retain(|address| *address != dropped);
    let why = census(&unlisted, &Overrides::default())
        .census_step("census")
        .outcome
        .clone()
        .expect_err("refused");
    assert!(
        why.contains(&format!(
            "{dropped}, owned by the hook, is not in the census"
        )),
        "{why}"
    );
}

/// R2T-01: a snapshot of another program than the build's own id is refused, by the
/// manifest's program and by the `--program` `pre-deploy.sh` passed.
#[test]
fn sos_r2t01_the_gate_refuses_another_program_id() {
    let mut other = snapshot(&fixture());
    other.program = strategy_id();
    let steps = census_steps(&other, &Records::committed(), &Overrides::default());
    let program = steps.iter().find(|step| step.name == "program id").unwrap();
    let why = program.outcome.clone().expect_err("refused");
    assert!(
        why.contains(&format!("the snapshot is of {}", strategy_id())),
        "{why}"
    );

    assert!(program_given_check(&strategy_id().to_string())
        .outcome
        .is_err());
    assert!(program_given_check(&hook_id().to_string()).outcome.is_ok());
}

/// R2T-01: a deployed hook with no config at all is refused, unless an override names why;
/// a hook not yet deployed may hold none.
#[test]
fn sos_r2t01_a_deployed_hook_with_no_config_is_refused_unless_allowed() {
    let mut empty = snapshot(&fixture());
    empty
        .accounts
        .retain(|(_, account)| account.owner != hook_id());
    empty.configs.clear();
    empty.validation_accounts.clear();
    empty.genesis_hash = "a local validator".into();
    let records = Records::committed();
    let found = |snapshot: &Snapshot, overrides: &Overrides| {
        census_steps(snapshot, &records, overrides)
            .into_iter()
            .find(|step| step.name == "configs found")
            .unwrap()
            .outcome
    };
    let why = found(&empty, &Overrides::default()).expect_err("refused");
    assert!(why.contains("the census found no config"), "{why}");
    let allowed = Overrides {
        allow_empty: Some("a fresh local validator".into()),
        ..Overrides::default()
    };
    assert!(found(&empty, &allowed).is_ok());
    empty.deployed = false;
    assert!(found(&empty, &Overrides::default()).is_ok());

    // On devnet the empty census also misses every recorded config.
    empty.genesis_hash = DEVNET_GENESIS_HASH.into();
    empty.deployed = true;
    let steps = census_steps(&empty, &records, &allowed);
    let devnet = steps
        .iter()
        .find(|step| step.name == "devnet records")
        .unwrap();
    assert!(devnet.outcome.is_err(), "{devnet:?}");
}

/// R2T-02: each contained token unlocks by its goal, and the goal step logs the goal.
#[test]
fn sos_r2t02_the_gate_unlocks_by_the_goal() {
    let snapshot = snapshot(&fixture());
    let address = contained_before_its_deadline(&snapshot);
    let reading = check_config(&snapshot, &hook_so(), HARNESS, address);
    assert!(reading.failures().is_empty(), "{reading:#?}");
    let below = reading.step("unlock refused one below the goal").unwrap();
    assert!(
        below
            .outcome
            .as_ref()
            .unwrap()
            .starts_with("refused with UnlockNotDue"),
        "{below:?}"
    );
    let goal = reading.step("unlock by the goal").unwrap();
    assert!(
        goal.outcome
            .as_ref()
            .unwrap()
            .starts_with("Unlocked by the goal: "),
        "{goal:?}"
    );
}

/// The counter written 16 bytes off the tax AMM's `tax_collected`: what a candidate that
/// reads the counter at a moved offset sees of a market that reached its goal.
fn write_counter_misread(_: Strategy, data: &mut [u8], tax_collected: u128) -> Result<(), String> {
    let at = tax_amm::state::layout::TAX_COLLECTED + 16;
    data[at..at + 16].copy_from_slice(&tax_collected.to_le_bytes());
    Ok(())
}

/// R2T-02: a candidate that misreads the counter low passes the old gate's "not due" step,
/// but fails the goal step: the token would stay contained past its goal.
#[test]
fn sos_r2t02_the_gate_refuses_a_counter_misread() {
    let snapshot = snapshot(&fixture());
    let address = contained_before_its_deadline(&snapshot);
    let options = Options {
        counter: write_counter_misread,
        ..Options::default()
    };
    let reading = check_config_with(&snapshot, &hook_so(), HARNESS, address, options);
    assert!(
        reading
            .step("unlock refused before it is due")
            .unwrap()
            .outcome
            .is_ok(),
        "{reading:#?}"
    );
    let why = reading
        .step("unlock by the goal")
        .unwrap_or_else(|| panic!("{reading:#?}"))
        .outcome
        .clone()
        .expect_err("the goal step must fail");
    assert!(why.contains("UnlockNotDue"), "{why}");
}

/// R2T-03: on a home market whose sell pays Pipeline's fee in the token (devnet's token 3,
/// quoted in its own SPL Token quote mint), the fee arrives in the config's fee account and
/// `sweep_fees` moves it out through the hook; on a wrapped SOL market the step says why it
/// does not apply. Every contained reading has the buy into an account whose owner can
/// change refused and a direct `Execute` refused.
#[test]
fn sos_r2t03_the_gate_runs_the_fee_account_and_the_refusals() {
    let snapshot = snapshot(&fixture());
    let gate = gate(&snapshot, &hook_so(), HARNESS);
    let bind = gate.bind_step("bind a fresh mint");
    assert!(bind.outcome.is_ok(), "{bind:?}");
    let contained: Vec<_> = gate
        .readings
        .iter()
        .filter(|reading| reading.contained == Some(true))
        .collect();
    let fee = |reading: &Reading| {
        reading
            .step("fee account")
            .unwrap()
            .outcome
            .clone()
            .unwrap()
    };
    assert!(
        contained
            .iter()
            .any(|reading| fee(reading).contains("sweep_fees moved all")),
        "{contained:#?}"
    );
    assert!(
        contained
            .iter()
            .any(|reading| fee(reading).starts_with("not applicable")),
        "{contained:#?}"
    );
    for reading in contained {
        for name in [
            "buy into an account whose owner can change refused",
            "direct Execute refused",
        ] {
            assert!(reading.step(name).unwrap().outcome.is_ok(), "{reading:#?}");
        }
    }
}

/// R2T-03: a candidate that cannot bind fails the gate's fresh bind.
#[test]
fn sos_r2t03_a_build_that_cannot_bind_fails_the_gate() {
    // Pipeline's constant-product test strategy stands in for a build that is no hook.
    let not_a_hook = std::fs::read(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../fixtures/pipeline/programs/target/deploy/test_strategy_cp.so"),
    )
    .expect("scripts/fetch-pipeline.sh builds test_strategy_cp.so");
    let step = bind_fresh_mint(&not_a_hook, HARNESS);
    assert!(step.outcome.is_err(), "{step:?}");
    assert!(bind_fresh_mint(&hook_so(), HARNESS).outcome.is_ok());
    // And on a buy wall market of its own (#373).
    let step = bind_fresh_buy_wall_mint(&not_a_hook, HARNESS);
    assert!(step.outcome.is_err(), "{step:?}");
    assert!(bind_fresh_buy_wall_mint(&hook_so(), HARNESS)
        .outcome
        .is_ok());
    // A buy wall AMM that cannot make the market fails it too: the tax AMM's build in its
    // place, as a cluster's broken buy wall AMM would.
    let tax_amm = strategy_so();
    let broken = Strategies {
        tax_amm: None,
        buy_wall_amm: Some(&tax_amm),
    };
    let step = bind_fresh_buy_wall_mint(&hook_so(), broken);
    assert!(step.outcome.is_err(), "{step:?}");
}

/// R2T-04: devnet is known by its genesis hash, so a snapshot read through another devnet
/// RPC is still held to `deployments/devnet.json`.
#[test]
fn sos_r2t04_devnet_is_known_by_its_genesis_hash() {
    let mut other_rpc = snapshot(&fixture());
    other_rpc.url = "https://devnet.helius-rpc.com/".into();
    assert!(other_rpc.is_devnet());
    let mut wrong = Records::committed();
    wrong.devnet["programs"]["tax-amm"]["programId"] = cp_strategy_id().to_string().into();
    let step = program_id_check(&other_rpc, &wrong, Strategy::TaxAmm);
    assert!(step.outcome.is_err(), "{step:?}");

    other_rpc.genesis_hash = "a local validator".into();
    other_rpc.url = "https://api.devnet.solana.com".into();
    assert!(
        !other_rpc.is_devnet(),
        "the URL alone does not make it devnet"
    );
}

/// A new empty folder under the system's temporary folder.
fn temp_folder(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("release-gate-{tag}-{}", Keypair::new().pubkey()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn script(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("scripts")
        .join(name)
}

/// R2T-05: an RPC that cannot be reached stops the snapshot; it is never read as "the hook is
/// not deployed".
#[test]
fn sos_r2t05_the_snapshot_stops_on_an_rpc_error() {
    let out = temp_folder("unreachable").join("snapshot");
    let run = std::process::Command::new("python3")
        .arg("-I")
        .arg(script("gate_snapshot.py"))
        .args([
            "--url",
            "http://127.0.0.1:9",
            "--program",
            &hook_id().to_string(),
            "--out",
        ])
        .arg(&out)
        .output()
        .expect("python3");
    assert!(!run.status.success(), "{run:?}");
    assert!(!out.join(MANIFEST_FILE).exists());
    std::fs::remove_dir_all(out.parent().unwrap()).unwrap();
}

/// The python3 on `PATH`, for stand-ins that hand it the calls they do not stand in for.
fn real_python3() -> String {
    let found = std::process::Command::new("sh")
        .args(["-c", "command -v python3"])
        .output()
        .expect("sh");
    String::from_utf8(found.stdout).unwrap().trim().to_string()
}

/// R2T-06: the gate loads only what the manifest lists, the snapshot script and
/// `pre-deploy.sh` refuse a folder that is not empty.
#[test]
fn sos_r2t06_a_stale_snapshot_folder_is_refused() {
    let dir = temp_folder("stale");
    for entry in std::fs::read_dir(fixture()).unwrap() {
        let path = entry.unwrap().path();
        std::fs::copy(&path, dir.join(path.file_name().unwrap())).unwrap();
    }
    assert!(load_snapshot(&dir).is_ok());
    let extra = fixture().join(format!("{}.json", snapshot(&fixture()).configs[0]));
    std::fs::copy(extra, dir.join("11111111111111111111111111111111.json")).unwrap();
    let why = load_snapshot(&dir).err().expect("refused");
    assert!(why.contains("not in its manifest"), "{why}");

    let run = std::process::Command::new("python3")
        .arg("-I")
        .arg(script("gate_snapshot.py"))
        .args([
            "--url",
            "http://127.0.0.1:9",
            "--program",
            &hook_id().to_string(),
            "--out",
        ])
        .arg(&dir)
        .output()
        .expect("python3");
    assert!(!run.status.success(), "{run:?}");
    assert!(
        String::from_utf8_lossy(&run.stderr).contains("is not empty"),
        "{run:?}"
    );

    let run = std::process::Command::new("bash")
        .arg(script("pre-deploy.sh"))
        .args(["--url", "http://127.0.0.1:9", "--so"])
        .arg(script("pre-deploy.sh"))
        .args(["--program", &hook_id().to_string()])
        .env("HOOK_GATE_DIR", &dir)
        .output()
        .expect("bash");
    assert!(!run.status.success(), "{run:?}");
    assert!(
        String::from_utf8_lossy(&run.stderr).contains("is not empty"),
        "{run:?}"
    );
    std::fs::remove_dir_all(&dir).unwrap();
}

/// `pre-deploy.sh` given a relative `HOOK_GATE_DIR` passes absolute paths on: the gate's
/// `cargo test` runs from `programs/`, where a relative snapshot or report path would name
/// another folder. A stand-in `python3` records what the snapshot step was given and stops the
/// script there, before it needs a cluster.
#[test]
fn a_relative_gate_folder_is_passed_on_as_an_absolute_path() {
    let cwd = temp_folder("relative");
    let bin = cwd.join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    let args = cwd.join("python3-args");
    let python = bin.join("python3");
    // Only the snapshot script's call stops the script; the others (reading the buy wall
    // AMM's id from deployments/devnet.json) go to the real python3.
    std::fs::write(
        &python,
        "#!/usr/bin/env bash\ncase \"$*\" in *gate_snapshot.py*) printf '%s\\n' \"$@\" > \"$PYTHON_ARGS\"; exit 3 ;; esac\nexec \"$REAL_PYTHON\" \"$@\"\n",
    )
    .unwrap();
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&python, std::fs::Permissions::from_mode(0o755)).unwrap();
    let path = format!(
        "{}:{}",
        bin.display(),
        std::env::var("PATH").unwrap_or_default()
    );

    let run = std::process::Command::new("bash")
        .arg(script("pre-deploy.sh"))
        .args(["--url", "http://127.0.0.1:9", "--so"])
        .arg(script("pre-deploy.sh"))
        .args(["--program", &hook_id().to_string()])
        .current_dir(&cwd)
        .env("HOOK_GATE_DIR", "gate")
        .env("REAL_PYTHON", real_python3())
        .env("PYTHON_ARGS", &args)
        .env("PATH", path)
        .output()
        .expect("bash");
    assert_eq!(run.status.code(), Some(3), "{run:?}");
    let given = std::fs::read_to_string(&args).unwrap();
    let given: Vec<&str> = given.lines().collect();
    let out = given
        .iter()
        .position(|arg| *arg == "--out")
        .map(|i| Path::new(given[i + 1]))
        .unwrap_or_else(|| panic!("no --out in {given:?}"));
    assert!(out.is_absolute(), "--out {}", out.display());
    assert_eq!(out.file_name().unwrap(), "snapshot");
    assert_eq!(
        std::fs::canonicalize(out.parent().unwrap()).unwrap(),
        std::fs::canonicalize(cwd.join("gate")).unwrap()
    );
    std::fs::remove_dir_all(&cwd).unwrap();
}

/// H002: of a contained mint's Token-2022 accounts, the gate reports the balances in accounts
/// without `ImmutableOwner`, other than the home market's vault and fee account, and counts
/// what they all hold.
#[test]
fn sos_h002_balances_whose_owner_can_change_are_classified() {
    let mut env = hook_env();
    let launched = launch(&mut env);
    let wallet = Keypair::new().pubkey();
    let keypair_account = second_token_account(&mut env, &wallet, &launched.mint);
    // Seven tokens in it, written directly: the launch has revoked the mint authority.
    edit_account(&mut env, &keypair_account, |account| {
        account.data[64..72].copy_from_slice(&7u64.to_le_bytes());
    });
    let empty_keypair_account =
        second_token_account(&mut env, &Keypair::new().pubkey(), &launched.mint);
    let fees = fee_account(&launched.market, &launched.mint);
    let vault = launched.market.vaults[CONTAINED];
    let not_a_token_account = Pubkey::new_unique();
    let mut accounts: Vec<(Pubkey, Vec<u8>)> = [
        launched.holder,
        keypair_account,
        empty_keypair_account,
        fees,
        vault,
    ]
    .iter()
    .map(|address| (*address, env.svm.get_account(address).unwrap().data))
    .collect();
    accounts.push((not_a_token_account, vec![0; 10]));

    let holdings = classify_holdings(&launched.mint, &accounts, &[vault, fees]);

    assert_eq!(
        holdings.mutable,
        vec![MutableHolding {
            account: keypair_account,
            owner: wallet,
            amount: 7
        }]
    );
    assert_eq!(holdings.unreadable, vec![not_a_token_account]);
    assert_eq!(holdings.total, u128::from(SUPPLY) + 7);
    // The associated token account carries ImmutableOwner; the vault does not, but the hook
    // allows it by address.
    assert!(classify_holdings(&launched.mint, &accounts[..1], &[])
        .mutable
        .is_empty());
    assert_eq!(
        classify_holdings(&launched.mint, &accounts[4..5], &[])
            .mutable
            .len(),
        1
    );
}

/// H002: devnet's three contained mints, read through their transaction history, hold their
/// whole supply and nothing in an account whose owner can change, so the gate warns of
/// nothing; a snapshot without their accounts warns that it cannot tell.
#[test]
fn sos_h002_the_gate_reports_devnets_holders() {
    let mut snapshot = snapshot(&fixture());
    let gate = gate(&snapshot, &hook_so(), HARNESS);
    for reading in gate
        .readings
        .iter()
        .filter(|reading| reading.contained == Some(true))
    {
        assert!(reading.warnings.is_empty(), "{reading:#?}");
    }
    snapshot.holders = None;
    let address = contained_before_its_deadline(&snapshot);
    let reading = check_config(&snapshot, &hook_so(), HARNESS, address);
    assert_eq!(reading.warnings.len(), 1, "{reading:#?}");
    assert!(
        reading.warnings[0].contains("were not copied"),
        "{reading:#?}"
    );
}

/// The `--program` `pre-deploy.sh` gave, against the build's own id (R2T-01).
fn program_given_check(given: &str) -> Step {
    let hook = hook_id();
    Step {
        excused: None,
        name: "program given",
        outcome: if given == hook.to_string() {
            Ok(format!("--program {given} is the build's declare_id!"))
        } else {
            Err(format!(
                "--program {given} is not the build's declare_id! {hook}; deployed there, the build would refuse every Execute and unlock"
            ))
        },
    }
}

/// The strategies the snapshot's home markets run on: each config's market state's owner,
/// when it is one of the two.
fn home_strategies(snapshot: &Snapshot) -> Vec<Strategy> {
    let mut strategies = vec![];
    for address in &snapshot.configs {
        let Some(config) = snapshot
            .get(address)
            .and_then(|account| Config::try_deserialize(&mut &account.data[..]).ok())
        else {
            continue;
        };
        let owner = snapshot.get(&ck(&config.market_state)).map(|a| a.owner);
        if let Some(strategy) = owner.as_ref().and_then(Strategy::owning) {
            if !strategies.contains(&strategy) {
                strategies.push(strategy);
            }
        }
    }
    strategies
}

/// With configs to serve, the gate runs each strategy their home markets run on as the
/// cluster deployed it, never the harness's build (R2T-05; the buy wall AMM since #373); on
/// devnet it also runs devnet's buy wall AMM and tax AMM whether or not a home market runs on
/// them, so each fresh market runs on the build devnet will run beside the candidate (C005,
/// R2-03).
fn strategies_given_check(snapshot: &Snapshot, given: Strategies) -> Step {
    let missing: Vec<String> = home_strategies(snapshot)
        .into_iter()
        .filter(|strategy| given.given(*strategy).is_none())
        .map(|strategy| strategy.name().to_string())
        .collect();
    let mut problems = vec![];
    if !snapshot.configs.is_empty() && !missing.is_empty() {
        problems.push(format!(
            "the snapshot holds configs on the {} but no deployed build of it (tax_amm_deployed.so, buy_wall_amm_deployed.so); the gate would run them against the harness's build",
            missing.join(" and the ")
        ));
    }
    if snapshot.is_devnet() && given.buy_wall_amm.is_none() {
        problems.push(
            "devnet runs the buy wall AMM deployments/devnet.json records, but no dump of it was given (buy_wall_amm_deployed.so); the gate's fresh buy wall launch would run this tree's build instead of devnet's (C005)".into(),
        );
    }
    if snapshot.is_devnet() && given.tax_amm.is_none() {
        problems.push(
            "devnet runs the tax AMM deployments/devnet.json records, but no dump of it was given (tax_amm_deployed.so); the gate's fresh tax market would run this tree's build instead of devnet's, and the report would name it (R2-03)".into(),
        );
    }
    Step {
        excused: None,
        name: "deployed strategies given",
        outcome: if !problems.is_empty() {
            Err(problems.join("; "))
        } else if snapshot.configs.is_empty() {
            Ok("no config, so no home market's strategy to run".into())
        } else {
            Ok("each strategy the home markets run on, dumped from the cluster".into())
        },
    }
}

/// `Config`'s v1 layout, byte for byte. It is frozen (H011): every build that serves
/// existing bindings must read and write exactly these bytes, since configs are never
/// reallocated and `unlock` writes the whole struct back into the 237 bytes `bind` made.
/// New state goes in a new account, never in `Config`.
mod v1 {
    pub const VERSION: usize = 8;
    pub const MINT: usize = 9;
    pub const MARKET: usize = 41;
    pub const MARKET_STATE: usize = 73;
    pub const VAULT: usize = 105;
    pub const FEE_ACCOUNT: usize = 137;
    pub const QUOTE_MINT: usize = 169;
    pub const UNLOCK_GOAL: usize = 201;
    pub const UNLOCK_DEADLINE: usize = 209;
    pub const BOUND_AT: usize = 217;
    pub const CONFIG_BUMP: usize = 225;
    pub const EXTRA_ACCOUNT_METAS_BUMP: usize = 226;
    pub const UNLOCK_BUMP: usize = 227;
    pub const UNLOCKED_AT_TAG: usize = 228;
    pub const UNLOCKED_AT: usize = 229;
    pub const LEN: usize = 237;
    /// `sha256("account:Config")[..8]`.
    pub const DISCRIMINATOR: [u8; 8] = [155, 12, 170, 224, 30, 250, 204, 130];
}

/// Fails unless `data` holds `config` at the v1 offsets.
fn assert_v1_bytes(data: &[u8], config: &Config) {
    let key = |at: usize| &data[at..at + 32];
    let int = |at: usize| <[u8; 8]>::try_from(&data[at..at + 8]).unwrap();
    assert_eq!(data[..8], v1::DISCRIMINATOR);
    assert_eq!(data[v1::VERSION], config.version);
    assert_eq!(key(v1::MINT), config.mint.as_ref());
    assert_eq!(key(v1::MARKET), config.market.as_ref());
    assert_eq!(key(v1::MARKET_STATE), config.market_state.as_ref());
    assert_eq!(key(v1::VAULT), config.vault.as_ref());
    assert_eq!(key(v1::FEE_ACCOUNT), config.fee_account.as_ref());
    assert_eq!(key(v1::QUOTE_MINT), config.quote_mint.as_ref());
    assert_eq!(u64::from_le_bytes(int(v1::UNLOCK_GOAL)), config.unlock_goal);
    assert_eq!(
        i64::from_le_bytes(int(v1::UNLOCK_DEADLINE)),
        config.unlock_deadline
    );
    assert_eq!(i64::from_le_bytes(int(v1::BOUND_AT)), config.bound_at);
    assert_eq!(data[v1::CONFIG_BUMP], config.config_bump);
    assert_eq!(
        data[v1::EXTRA_ACCOUNT_METAS_BUMP],
        config.extra_account_metas_bump
    );
    assert_eq!(data[v1::UNLOCK_BUMP], config.unlock_bump);
    match config.unlocked_at {
        None => {
            assert_eq!(data[v1::UNLOCKED_AT_TAG], 0);
            assert!(data[v1::UNLOCKED_AT..].iter().all(|&byte| byte == 0));
        }
        Some(at) => {
            assert_eq!(data[v1::UNLOCKED_AT_TAG], 1);
            assert_eq!(i64::from_le_bytes(int(v1::UNLOCKED_AT)), at);
        }
    }
}

/// The v1 layout of `Config` is pinned: a config of distinct field values serialises to
/// exactly these bytes, 237 with the discriminator, and every real config in the devnet
/// fixture decodes at these offsets.
#[test]
fn config_v1_bytes_are_pinned() {
    use anchor_lang::prelude::Pubkey as Key;
    use sha2::Digest;
    assert_eq!(
        sha2::Sha256::digest(b"account:Config")[..8],
        v1::DISCRIMINATOR
    );
    assert_eq!(*Config::DISCRIMINATOR, v1::DISCRIMINATOR);
    assert_eq!(Config::SPACE, v1::LEN);
    assert_eq!(containment_hook::state::CONFIG_VERSION, 1);

    let config = Config {
        version: 1,
        mint: Key::new_from_array([0x11; 32]),
        market: Key::new_from_array([0x22; 32]),
        market_state: Key::new_from_array([0x33; 32]),
        vault: Key::new_from_array([0x44; 32]),
        fee_account: Key::new_from_array([0x55; 32]),
        quote_mint: Key::new_from_array([0x66; 32]),
        unlock_goal: 0x0807_0605_0403_0201,
        unlock_deadline: 0x1817_1615_1413_1211,
        bound_at: 0x2827_2625_2423_2221,
        config_bump: 0xf1,
        extra_account_metas_bump: 0xf2,
        unlock_bump: 0xf3,
        unlocked_at: Some(0x3837_3635_3433_3231),
    };
    let mut bytes = vec![];
    config.try_serialize(&mut bytes).unwrap();
    assert_eq!(bytes.len(), v1::LEN);
    let mut expected = v1::DISCRIMINATOR.to_vec();
    expected.push(1);
    for fill in [0x11, 0x22, 0x33, 0x44, 0x55, 0x66] {
        expected.extend([fill; 32]);
    }
    for start in [0x01u8, 0x11, 0x21] {
        expected.extend((start..start + 8).collect::<Vec<u8>>());
    }
    expected.extend([0xf1, 0xf2, 0xf3, 1]);
    expected.extend((0x31u8..0x39).collect::<Vec<u8>>());
    assert_eq!(bytes, expected);
    assert_v1_bytes(&bytes, &config);

    let contained = Config {
        unlocked_at: None,
        ..config
    };
    let mut bytes = vec![];
    contained.try_serialize(&mut bytes).unwrap();
    assert_eq!(
        bytes.len(),
        v1::UNLOCKED_AT,
        "a contained config leaves 8 spare bytes"
    );
    let mut expected_contained = expected[..v1::UNLOCKED_AT].to_vec();
    expected_contained[v1::UNLOCKED_AT_TAG] = 0;
    assert_eq!(bytes, expected_contained);

    let snapshot = snapshot(&fixture());
    let configs = snapshot.configs();
    assert_eq!(configs.len(), 6, "devnet's six configs");
    for address in configs {
        let data = &snapshot.account(&address).data;
        assert_eq!(data.len(), v1::LEN);
        let config = Config::try_deserialize(&mut &data[..]).unwrap();
        assert_v1_bytes(data, &config);
        let mint = ck(&config.mint);
        assert_eq!(address, config_pda(&mint));
        let bump = |seed: &[u8]| Pubkey::find_program_address(&[seed, mint.as_ref()], &hook_id()).1;
        assert_eq!(config.config_bump, bump(b"config"));
        assert_eq!(
            config.extra_account_metas_bump,
            bump(b"extra-account-metas")
        );
        assert_eq!(config.unlock_bump, bump(b"unlock"));
    }
}

/// What the live gate writes to `HOOK_GATE_REPORT`: the cluster and the builds it ran (the
/// strategies the cluster's when given, the harness's otherwise), the overrides with their
/// reasons, every step of the census, the program ids and the fresh binds, the gate's own
/// fresh markets' readings, each config's reading, every step the relative rule excused with
/// why, and whether it passed.
fn gate_report(
    snapshot: &Snapshot,
    candidate: &[u8],
    deployed: Option<&[u8]>,
    strategies: Strategies,
    overrides: &Overrides,
    gate: &Gate,
) -> serde_json::Value {
    serde_json::json!({
        "cluster": snapshot.url,
        "genesis_hash": snapshot.genesis_hash,
        "program": snapshot.program.to_string(),
        "slot": snapshot.slot,
        "unix_timestamp": snapshot.unix_timestamp,
        "candidate": executable_hash(candidate),
        "deployed": deployed.map(executable_hash),
        "tax_amm": executable_hash(strategies.tax_amm.unwrap_or(&strategy_so())),
        "buy_wall_amm": executable_hash(strategies.buy_wall_amm.unwrap_or(&bw::strategy_so())),
        "overrides": {
            "allow_empty": overrides.allow_empty,
            "allow_fewer": overrides.allow_fewer,
            "allow_stale_buy_wall": overrides.allow_stale_buy_wall,
        },
        "census": gate.census.iter().map(Step::report).collect::<Vec<_>>(),
        "program_ids": gate.program_ids.iter().map(Step::report).collect::<Vec<_>>(),
        "binds": gate.binds.iter().map(Step::report).collect::<Vec<_>>(),
        "fresh_markets": gate.fresh.iter().map(Reading::report).collect::<Vec<_>>(),
        "excused": gate.excused(),
        "passed": gate.failures().is_empty(),
        "configs": gate.readings.iter().map(Reading::report).collect::<Vec<_>>(),
    })
}

/// The live gate, which `scripts/pre-deploy.sh` runs on a fresh copy of the cluster's
/// bindings (see the module's docs for its environment variables). It writes what it read
/// to `HOOK_GATE_REPORT` when that is set, then fails if any step failed.
#[test]
#[ignore = "run by scripts/pre-deploy.sh on a copy of the cluster's bindings"]
fn the_release_gate_passes_the_candidate_on_the_clusters_configs() {
    let var = |name: &str| std::env::var(name).unwrap_or_else(|_| panic!("set {name}"));
    let set = |name: &str| std::env::var(name).ok().filter(|value| !value.is_empty());
    let optional = |name: &str| {
        set(name).map(|path| std::fs::read(&path).unwrap_or_else(|e| panic!("{path}: {e}")))
    };
    let snapshot = snapshot(Path::new(&var("HOOK_GATE_SNAPSHOT")));
    let candidate = std::fs::read(var("HOOK_GATE_CANDIDATE")).unwrap();
    let program = var("HOOK_GATE_PROGRAM");
    let tax_amm = optional("HOOK_GATE_TAX_AMM");
    let buy_wall_amm = optional("HOOK_GATE_BUY_WALL_AMM");
    let strategies = Strategies {
        tax_amm: tax_amm.as_deref(),
        buy_wall_amm: buy_wall_amm.as_deref(),
    };
    let deployed = optional("HOOK_GATE_DEPLOYED");
    let overrides = Overrides {
        allow_empty: set("HOOK_GATE_ALLOW_EMPTY"),
        allow_fewer: set("HOOK_GATE_ALLOW_FEWER"),
        allow_stale_buy_wall: set("HOOK_GATE_ALLOW_STALE_BUY_WALL"),
    };
    let options = Options {
        deployed: deployed.as_deref(),
        ..Options::default()
    };
    let mut gate = gate_with(
        &snapshot,
        &candidate,
        strategies,
        &Records::committed(),
        &overrides,
        options,
    );
    gate.census.push(program_given_check(&program));
    gate.census
        .push(strategies_given_check(&snapshot, strategies));
    let failures = gate.failures();
    for step in gate.cluster_steps() {
        println!("{step:?}");
    }
    for reading in &gate.fresh {
        println!("fresh market: {reading:?}");
    }
    for reading in &gate.readings {
        println!("{reading:?}");
        for warning in &reading.warnings {
            println!("warning: {warning}");
        }
    }
    for excused in gate.excused() {
        println!("excused: {excused}");
    }
    if let Ok(path) = std::env::var("HOOK_GATE_REPORT") {
        let record = gate_report(
            &snapshot,
            &candidate,
            deployed.as_deref(),
            strategies,
            &overrides,
            &gate,
        );
        std::fs::write(&path, serde_json::to_string_pretty(&record).unwrap() + "\n").unwrap();
    }
    assert!(
        failures.is_empty(),
        "the candidate strands a contained token:\n{}",
        failures.join("\n")
    );
    println!(
        "the candidate served all {} configs ({} still contained)",
        gate.readings.len(),
        gate.readings
            .iter()
            .filter(|reading| reading.contained == Some(true))
            .count()
    );
}

// Hardening of buy wall home markets (#374): the gate refuses a candidate only for what the
// candidate does, never for cluster state a third party controls (C003, C025, C043), checks a
// real swap's counter delta (C042), runs its fresh buy wall launch on devnet's buy wall AMM
// (C005), and `pre-deploy.sh` passes only on a report of a run that passed (C045).

/// A synthetic copy `make` writes into a new temporary folder, loaded as the gate loads one.
fn synthetic_copy(tag: &str, make: fn(&Path) -> Result<(), String>) -> (PathBuf, Snapshot) {
    let dir = temp_folder(tag);
    let out = dir.join("snapshot");
    make(&out).unwrap_or_else(|why| panic!("the synthetic run {tag} failed: {why}"));
    let copy = snapshot(&out);
    (dir, copy)
}

/// The steps of a contained config whose home market waits for its seed, in order.
const WAITING_STEPS: [&str; 9] = [
    "decode",
    "home market",
    "home market open",
    "direct Execute refused",
    "wallet-to-wallet transfer refused",
    "unlock refused before it is due",
    "unlock refused one below the goal",
    "unlock by the goal",
    "unlock at the deadline",
];

/// The four unlock steps, which run in fresh VMs whatever the trade steps did (C003).
const UNLOCK_STEPS: [&str; 4] = [
    "unlock refused before it is due",
    "unlock refused one below the goal",
    "unlock by the goal",
    "unlock at the deadline",
];

/// Checks that a copy holding one contained config on a home market waiting for its seed
/// passes the gate: its status, read through the strategy's own crate, skips the trade steps
/// with a recorded outcome, and every unlock step runs and passes.
fn assert_waiting_home_passes(copy: &Snapshot, strategy: &str) {
    let gate = gate(copy, &hook_so(), HARNESS);
    let failures = gate.failures();
    assert!(failures.is_empty(), "{failures:#?}");
    assert_eq!(gate.readings.len(), 1);
    let reading = &gate.readings[0];
    let names: Vec<_> = reading.steps.iter().map(|step| step.name).collect();
    assert_eq!(names, WAITING_STEPS, "{reading:#?}");
    let open = reading.step("home market open").unwrap().outcome.clone();
    let open = open.unwrap_or_else(|why| panic!("{why}"));
    assert!(open.contains("waiting for its seed"), "{open}");
    assert!(open.contains(strategy), "{open}");
    for name in UNLOCK_STEPS {
        assert!(reading.step(name).unwrap().outcome.is_ok(), "{reading:#?}");
    }
}

/// C003: a buy wall home market bound and never seeded refuses every quote with
/// `MarketNotOpen`, so the gate's fixed buy failed under every build and vetoed every hook
/// deploy; now the gate reads the home's status through the buy wall AMM's own
/// `MarketState`, skips the trades, and still runs the refusals and every unlock step.
#[test]
fn sos_c003_a_buy_wall_home_waiting_for_its_seed_does_not_veto_the_gate() {
    let (dir, copy) = synthetic_copy("c003-buy-wall", synthetic::waiting_buy_wall_home);
    assert_waiting_home_passes(&copy, "buy wall AMM");
    std::fs::remove_dir_all(dir).unwrap();
}

/// C003: the same for a tax AMM home market bound and never seeded, which the deployed hook
/// binds the same way.
#[test]
fn sos_c003_a_tax_home_waiting_for_its_seed_does_not_veto_the_gate() {
    let (dir, copy) = synthetic_copy("c003-tax", synthetic::waiting_tax_home);
    assert_waiting_home_passes(&copy, "tax AMM");
    std::fs::remove_dir_all(dir).unwrap();
}

/// C003: skipping a waiting home's trades hides no broken build: a candidate that misreads
/// the counter fails the waiting home's goal step, and a build that is no hook fails its
/// unlock steps and both fresh binds.
#[test]
fn sos_c003_a_broken_build_still_fails_on_a_waiting_home() {
    let (dir, copy) = synthetic_copy("c003-broken", synthetic::waiting_buy_wall_home);
    let address = copy.configs()[0];
    let options = Options {
        counter: write_fees_misread,
        ..Options::default()
    };
    let reading = check_config_with(&copy, &hook_so(), HARNESS, address, options);
    let why = reading
        .step("unlock by the goal")
        .unwrap_or_else(|| panic!("{reading:#?}"))
        .outcome
        .clone()
        .expect_err("the goal step must fail");
    assert!(why.contains("UnlockNotDue"), "{why}");

    let not_a_hook = std::fs::read(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../fixtures/pipeline/programs/target/deploy/test_strategy_cp.so"),
    )
    .expect("scripts/fetch-pipeline.sh builds test_strategy_cp.so");
    let gate = gate(&copy, &not_a_hook, HARNESS);
    let failures = gate.failures();
    assert!(
        failures.iter().any(|f| f.contains("unlock by the goal")),
        "{failures:#?}"
    );
    assert!(
        failures
            .iter()
            .any(|f| f.contains("unlock at the deadline")),
        "{failures:#?}"
    );
    for name in [
        "bind a fresh mint",
        "bind a fresh mint on a buy wall market",
    ] {
        assert!(gate.bind_step(name).outcome.is_err(), "{name}");
    }
    std::fs::remove_dir_all(dir).unwrap();
}

/// The synthetic fixture with its contained config's buy wall market moved to the top
/// square-root price the buy wall AMM allows, where it refuses every buy with
/// `PriceBoundReached` whatever hook runs, as only the strategy and its trades can leave it.
fn priced_at_the_bound() -> (Snapshot, Pubkey) {
    use buy_wall_amm::state::MarketState;
    let mut copy = snapshot(&buy_wall_fixture());
    let address = contained_buy_wall_config(&copy);
    let config = Config::try_deserialize(&mut &copy.account(&address).data[..]).unwrap();
    let state = copy.account_mut(&ck(&config.market_state));
    let size = std::mem::size_of::<MarketState>();
    let market: &mut MarketState = bytemuck::from_bytes_mut(&mut state.data[8..8 + size]);
    market.set_sqrt_price(buy_wall_amm::config::MAX_SQRT_PRICE);
    (copy, address)
}

/// C003, the relative rule (`POOL4-46` as review finding R2G-01 tightened it): a trade step
/// the candidate fails is excused only when the deployed hook fails the same step with the
/// same error starting in the same program, and that program is not the hook; the unlock
/// steps still run and count.
#[test]
fn sos_c003_a_failure_both_hooks_share_outside_the_hook_is_excused() {
    let (copy, address) = priced_at_the_bound();
    let hook = hook_so();
    // Without the deployed hook the failure counts.
    let alone = check_config(&copy, &hook, HARNESS, address);
    let buy = alone.step("buy").unwrap_or_else(|| panic!("{alone:#?}"));
    let why = buy.outcome.clone().expect_err("the buy is refused");
    assert!(why.contains("PriceBoundReached"), "{why}");
    assert!(!alone.failures().is_empty());
    // The deployed hook fails it the same way, in the buy wall AMM: excused, and recorded.
    let options = Options {
        deployed: Some(&hook),
        ..Options::default()
    };
    let gate = gate_with(
        &copy,
        &hook,
        HARNESS,
        &Records::committed(),
        &Overrides::default(),
        options,
    );
    assert!(gate.failures().is_empty(), "{:#?}", gate.failures());
    let reading = gate
        .readings
        .iter()
        .find(|reading| reading.config == address)
        .unwrap();
    let buy = reading.step("buy").unwrap();
    assert!(buy.outcome.is_err(), "{buy:?}");
    let excused = buy.excused.clone().unwrap_or_else(|| panic!("{buy:?}"));
    assert!(
        excused.contains(&Strategy::BuyWallAmm.id().to_string()),
        "{excused}"
    );
    assert_eq!(buy.report()["excused"], serde_json::json!(excused));
    for name in UNLOCK_STEPS {
        assert!(reading.step(name).unwrap().outcome.is_ok(), "{reading:#?}");
    }
}

/// C003, as round 2 widened it (`HOOK-67`): what the relative rule compares: the instruction
/// error and the program a failure started in, or for a failure no program raised the whole
/// message; never a failure in the hook, a refusal the hook let through, a panic of the gate,
/// a step the deployed hook passed or one it failed otherwise.
#[test]
fn sos_c003_only_a_shared_failure_outside_the_hook_is_excused() {
    let strategy = Strategy::BuyWallAmm.id();
    let hook = hook_id();
    let failed = |program: &Pubkey, code: u32| {
        format!(
            "InstructionError(0, Custom({code}))\nProgram {strategy} invoke [1]\nProgram {program} failed: custom program error: {code:#x}"
        )
    };
    let shared = failed(&strategy, 6033);
    assert!(shared_failure(&shared, Some(&Err(shared.clone()))).is_some());
    // Another error, or another program.
    assert!(shared_failure(&shared, Some(&Err(failed(&strategy, 6034)))).is_none());
    let tax = Strategy::TaxAmm.id();
    assert!(shared_failure(&failed(&tax, 6033), Some(&Err(shared.clone()))).is_none());
    // In the hook, even when both fail it alike.
    let in_hook = failed(&hook, 6000);
    assert!(shared_failure(&in_hook, Some(&Err(in_hook.clone()))).is_none());
    // The deployed hook passed it, or never ran it.
    assert!(shared_failure(&shared, Some(&Ok("passed".into()))).is_none());
    assert!(shared_failure(&shared, None).is_none());
    // A failure no program raised: excused when the deployed hook's message is the same.
    let gate_own = "the swap passed but delivered nothing".to_string();
    let excused = shared_failure(&gate_own, Some(&Err(gate_own.clone())))
        .unwrap_or_else(|| panic!("{gate_own}"));
    assert!(excused.contains("no program raised"), "{excused}");
    let other = "the sell passed but delivered nothing".to_string();
    assert!(shared_failure(&gate_own, Some(&Err(other))).is_none());
    assert!(shared_failure(&gate_own, Some(&Ok("passed".into()))).is_none());
    // A refusal the hook let through, and a panic of the gate, even when both hooks alike.
    let let_through = format!("{PASSED_REFUSAL} with TransferRefused");
    assert!(shared_failure(&let_through, Some(&Err(let_through.clone()))).is_none());
    let panicked = format!("{PANICKED} reading this config: a bug");
    assert!(shared_failure(&panicked, Some(&Err(panicked.clone()))).is_none());
    // A refusal step that got another error keeps where it started, so a strategy's is
    // excusable and the hook's is not.
    let wrapped = |program: &Pubkey| {
        refused_with::<()>(
            Err(failed(program, 6040)),
            HookError::DestinationOwnerCanChange,
        )
        .unwrap_err()
    };
    let by_strategy = wrapped(&strategy);
    assert!(shared_failure(&by_strategy, Some(&Err(by_strategy.clone()))).is_some());
    let by_hook = wrapped(&hook);
    assert!(shared_failure(&by_hook, Some(&Err(by_hook.clone()))).is_none());
}

/// R2G-04: every gate run binds a fresh mint on each strategy and, on each of those fresh
/// markets, runs every trade and refusal step and every unlock step a contained config gets,
/// whatever the cluster holds: here a copy with no contained config at all.
#[test]
fn sos_r2g_04_every_gate_run_trades_and_refuses_on_its_own_fresh_markets() {
    // Only the unlocked configs are read; the census, which this test does not judge, then
    // finds the others' accounts unlisted.
    let mut copy = snapshot(&fixture());
    let unlocked: Vec<Pubkey> = copy
        .configs()
        .into_iter()
        .filter(|config| copy.account(config).data[228] == 1)
        .collect();
    copy.configs = unlocked;
    let gate = gate(&copy, &hook_so(), HARNESS);
    assert!(gate
        .readings
        .iter()
        .all(|reading| reading.contained == Some(false)));
    assert_eq!(gate.fresh.len(), 2, "{:#?}", gate.binds);
    for reading in &gate.fresh {
        let names: Vec<_> = reading.steps.iter().map(|step| step.name).collect();
        assert_eq!(names, CONTAINED_STEPS, "{reading:#?}");
        assert!(reading.failures().is_empty(), "{reading:#?}");
        assert!(reading.steps.iter().all(|step| step.excused.is_none()));
    }
    let homes: Vec<String> = gate
        .fresh
        .iter()
        .map(|reading| outcome_of(reading, "home market").unwrap())
        .collect();
    assert!(homes[0].contains("on the tax AMM"), "{homes:?}");
    assert!(homes[1].contains("on the buy wall AMM"), "{homes:?}");
}

/// C025: a buy wall home seeded at about 4.83 million lamports a unit made the gate's fixed
/// 0.01 SOL buy get one unit and its sell of half of it zero, under every build; now the gate
/// doubles the buy until its strategy quotes at least two units, sells at least one, and says
/// what it bought with.
#[test]
fn sos_c025_a_home_priced_above_the_gates_buy_still_trades() {
    let (dir, copy) = synthetic_copy("c025", synthetic::hostile_price_home);
    let gate = gate(&copy, &hook_so(), HARNESS);
    let failures = gate.failures();
    assert!(failures.is_empty(), "{failures:#?}");
    let reading = &gate.readings[0];
    let names: Vec<_> = reading.steps.iter().map(|step| step.name).collect();
    assert_eq!(names, CONTAINED_STEPS, "{reading:#?}");
    let buy = reading.step("buy").unwrap().outcome.clone().unwrap();
    assert!(buy.contains("doubled"), "{buy}");
    std::fs::remove_dir_all(dir).unwrap();
}

/// C043: a home market whose wrapped SOL fee account the router never created refuses every
/// trade for everyone, until anyone sends `init_fee_account`; the gate now creates it in its
/// VM, as anyone may, and says so.
#[test]
fn sos_c043_a_home_without_its_sol_fee_account_still_trades_in_the_gate() {
    let mut copy = snapshot(&buy_wall_fixture());
    let address = contained_buy_wall_config(&copy);
    let config = Config::try_deserialize(&mut &copy.account(&address).data[..]).unwrap();
    let wsol = client::wallet::NATIVE_MINT;
    let missing = pda::fee_account(&ck(&config.market), &wsol, &client::TOKEN_PROGRAM_ID);
    assert!(copy.get(&missing).is_some());
    copy.accounts.retain(|(key, _)| *key != missing);
    let reading = check_config(&copy, &hook_so(), HARNESS, address);
    assert!(reading.failures().is_empty(), "{reading:#?}");
    let home = reading
        .step("home market")
        .unwrap()
        .outcome
        .clone()
        .unwrap();
    assert!(home.contains(&format!("created {missing}")), "{home}");
    assert!(home.contains("init_fee_account"), "{home}");
}

/// Adds one lamport to a buy wall market's `fees_collected` after the gate's buy: what a
/// strategy build whose swaps count something besides the swap's fee leaves (C042, the
/// stand-in for C006's `CountsOtherFees`).
fn counts_one_more_on_the_buy(step: &str, strategy: Strategy, data: &mut [u8]) {
    if step == "buy" && strategy == Strategy::BuyWallAmm {
        add_to_fees_collected(data);
    }
}

/// Adds one lamport to `fees_collected` outside any swap.
fn counts_one_more_on_execute(step: &str, strategy: Strategy, data: &mut [u8]) {
    if step == "direct Execute refused" && strategy == Strategy::BuyWallAmm {
        add_to_fees_collected(data);
    }
}

fn add_to_fees_collected(data: &mut [u8]) {
    let at = bw::FEES_COLLECTED;
    let collected = u128::from_le_bytes(data[at..at + 16].try_into().unwrap());
    data[at..at + 16].copy_from_slice(&(collected + 1).to_le_bytes());
}

/// C042: around the gate's real buy and sell on a buy wall home, `fees_collected`, read as
/// the hook reads it, grows by exactly the fee the swap took under the buy wall AMM's own
/// rule, and on no other step: a build whose swaps write another amount is refused.
#[test]
fn sos_c042_the_gate_checks_a_real_swaps_fee_delta() {
    let copy = snapshot(&buy_wall_fixture());
    let address = contained_buy_wall_config(&copy);
    let reading = check_config(&copy, &hook_so(), HARNESS, address);
    assert!(reading.failures().is_empty(), "{reading:#?}");
    for name in ["buy", "sell"] {
        let said = reading.step(name).unwrap().outcome.clone().unwrap();
        assert!(said.contains("fees_collected grew by exactly"), "{said}");
    }

    let options = Options {
        tamper: counts_one_more_on_the_buy,
        ..Options::default()
    };
    let reading = check_config_with(&copy, &hook_so(), HARNESS, address, options);
    let why = reading
        .step("buy")
        .unwrap()
        .outcome
        .clone()
        .expect_err("refused");
    assert!(why.contains("fees_collected grew by"), "{why}");

    let options = Options {
        tamper: counts_one_more_on_execute,
        ..Options::default()
    };
    let reading = check_config_with(&copy, &hook_so(), HARNESS, address, options);
    let why = reading
        .step("direct Execute refused")
        .unwrap()
        .outcome
        .clone()
        .expect_err("refused");
    assert!(why.contains("fees_collected changed"), "{why}");
}

/// Runs `pre-deploy.sh` against a local URL with stand-ins for `python3`'s snapshot script
/// (which writes a non-devnet manifest saying the hook is not deployed, a dump of a buy wall
/// AMM, and one of a tax AMM when asked for it) and for `cargo` (which records the gate's
/// settings and writes `report` as the gate's report, or nothing when `None`). Returns the
/// run, what the snapshot script was given and the gate's settings.
fn pre_deploy_with_stand_ins(report: Option<&str>) -> (std::process::Output, String, String) {
    pre_deploy_on(
        report,
        r#"{"genesis_hash": "a local validator", "deployed": false}"#,
        None,
    )
}

/// [`pre_deploy_with_stand_ins`] with `manifest` as the snapshot's manifest, and `records` as
/// the folder `pre-deploy.sh` keeps devnet's census reports in (`HOOK_GATE_RECORDS`).
fn pre_deploy_on(
    report: Option<&str>,
    manifest: &str,
    records: Option<&Path>,
) -> (std::process::Output, String, String) {
    use std::os::unix::fs::PermissionsExt;
    let cwd = temp_folder("pre-deploy-stand-ins");
    let bin = cwd.join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    let real_python = real_python3();
    let stand_in = |name: &str, body: &str| {
        let path = bin.join(name);
        std::fs::write(&path, body).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    };
    stand_in(
        "python3",
        r#"#!/usr/bin/env bash
for arg in "$@"; do
  case "$arg" in
    *gate_snapshot.py)
      printf '%s\n' "$@" > "$SNAPSHOT_ARGS"
      out="" prev=""
      for a in "$@"; do [ "$prev" = "--out" ] && out="$a"; prev="$a"; done
      mkdir -p "$out"
      printf '%s' "$STAND_IN_MANIFEST" > "$out/manifest.json"
      printf 'a buy wall AMM' > "$out/buy_wall_amm_deployed.so"
      for a in "$@"; do [ "$a" = "--tax-amm" ] && printf 'a tax AMM' > "$out/tax_amm_deployed.so"; done
      exit 0 ;;
  esac
done
exec "$REAL_PYTHON" "$@"
"#,
    );
    stand_in(
        "cargo",
        r#"#!/usr/bin/env bash
env | grep '^HOOK_GATE_' | sort > "$CARGO_SETTINGS"
if [ -n "$STAND_IN_REPORT" ]; then printf '%s' "$STAND_IN_REPORT" > "$HOOK_GATE_REPORT"; fi
exit 0
"#,
    );
    let path = format!(
        "{}:{}",
        bin.display(),
        std::env::var("PATH").unwrap_or_default()
    );
    let (args, settings) = (cwd.join("snapshot-args"), cwd.join("cargo-settings"));
    let mut command = std::process::Command::new("bash");
    if let Some(records) = records {
        command.env("HOOK_GATE_RECORDS", records);
    }
    let run = command
        .arg(script("pre-deploy.sh"))
        .args(["--url", "http://127.0.0.1:9", "--so"])
        .arg(script("pre-deploy.sh"))
        .args(["--program", &hook_id().to_string()])
        .env("HOOK_GATE_DIR", cwd.join("gate"))
        .env("STAND_IN_MANIFEST", manifest)
        .env("REAL_PYTHON", real_python)
        .env("SNAPSHOT_ARGS", &args)
        .env("CARGO_SETTINGS", &settings)
        .env("STAND_IN_REPORT", report.unwrap_or_default())
        .env("PATH", path)
        .output()
        .expect("bash");
    let read = |path: &Path| std::fs::read_to_string(path).unwrap_or_default();
    let result = (run, read(&args), read(&settings));
    std::fs::remove_dir_all(&cwd).unwrap();
    result
}

/// C045: `pre-deploy.sh` passes only on a report of the live gate that passed, on every
/// cluster: a `cargo test` that ran no test (its `--exact` filter matching nothing, say)
/// writes no report and is refused, as is a report that did not pass.
#[test]
fn sos_c045_pre_deploy_refuses_when_the_live_gate_writes_no_report() {
    let (run, _, _) = pre_deploy_with_stand_ins(None);
    assert!(!run.status.success(), "{run:?}");
    let stderr = String::from_utf8_lossy(&run.stderr);
    assert!(stderr.contains("release-gate.json"), "{stderr}");
    assert!(stderr.contains("no report"), "{stderr}");

    let (run, _, _) = pre_deploy_with_stand_ins(Some(r#"{"passed": false}"#));
    assert!(!run.status.success(), "{run:?}");
    let stderr = String::from_utf8_lossy(&run.stderr);
    assert!(stderr.contains("did not pass"), "{stderr}");

    let (run, _, _) = pre_deploy_with_stand_ins(Some(r#"{"passed": true}"#));
    assert!(run.status.success(), "{run:?}");
    assert!(String::from_utf8_lossy(&run.stdout).contains("the release gate passed"));
}

/// C005: `pre-deploy.sh` asks the snapshot for the buy wall AMM `deployments/devnet.json`
/// records whatever the home markets run on, and gives the gate its dump whenever there is
/// one, so the gate's fresh buy wall launch runs on the buy wall AMM the cluster runs.
#[test]
fn sos_c005_pre_deploy_gives_the_gate_the_clusters_buy_wall_amm() {
    let (run, args, settings) = pre_deploy_with_stand_ins(Some(r#"{"passed": true}"#));
    assert!(run.status.success(), "{run:?}");
    let recorded = Records::committed().devnet["programs"]["buy-wall-amm"]["programId"]
        .as_str()
        .unwrap()
        .to_string();
    let args: Vec<&str> = args.lines().collect();
    let at = args
        .iter()
        .position(|arg| *arg == "--buy-wall-amm")
        .unwrap_or_else(|| panic!("no --buy-wall-amm in {args:?}"));
    assert_eq!(args[at + 1], recorded);
    assert!(
        settings
            .lines()
            .any(|line| line.starts_with("HOOK_GATE_BUY_WALL_AMM=/")
                && line.ends_with("/buy_wall_amm_deployed.so")),
        "{settings}"
    );
}

/// C005: given the buy wall AMM's id, `gate_snapshot.py` dumps it from a cluster whose home
/// markets all run on the tax AMM, and the manifest names the dump.
#[test]
fn sos_c005_gate_snapshot_dumps_the_buy_wall_amm_without_a_home() {
    let fixture = fixture();
    let deploy = deploy_dir();
    let stub = StubRpc::serve(
        &fixture,
        &[
            (hook_id(), deploy.join("containment_hook.so")),
            (strategy_id(), deploy.join("tax_amm.so")),
            (Strategy::BuyWallAmm.id(), deploy.join("buy_wall_amm.so")),
        ],
    );
    let dir = temp_folder("c005-snapshot");
    let out = dir.join("snapshot");
    let run = std::process::Command::new("python3")
        .arg("-I")
        .arg(script("gate_snapshot.py"))
        .args([
            "--url",
            &stub.url,
            "--program",
            &hook_id().to_string(),
            "--buy-wall-amm",
            &Strategy::BuyWallAmm.id().to_string(),
            "--out",
        ])
        .arg(&out)
        .output()
        .expect("python3");
    assert!(run.status.success(), "{run:?}");
    let copied = snapshot(&out);
    assert_eq!(home_strategies(&copied), [Strategy::TaxAmm]);
    let manifest = read_json(&out.join(MANIFEST_FILE)).unwrap();
    let programs = &manifest["programs"];
    assert_eq!(
        programs["buy_wall_amm"], "buy_wall_amm_deployed.so",
        "{programs}"
    );
    assert_eq!(
        programs["buy_wall_amm_id"],
        Strategy::BuyWallAmm.id().to_string()
    );
    let dumped = std::fs::read(out.join("buy_wall_amm_deployed.so")).unwrap();
    assert_eq!(
        executable_hash(&dumped),
        executable_hash(&bw::strategy_so())
    );
    drop(stub);
    std::fs::remove_dir_all(&dir).unwrap();
}

/// C005: on devnet the live gate refuses to run without devnet's buy wall AMM, even when no
/// home market runs on it, since its fresh buy wall launch would otherwise run on this
/// tree's build.
#[test]
fn sos_c005_the_live_gate_on_devnet_needs_devnets_buy_wall_amm() {
    let devnet = snapshot(&fixture());
    let tax_amm = strategy_so();
    let buy_wall = bw::strategy_so();
    let tax_only = Strategies {
        tax_amm: Some(&tax_amm),
        buy_wall_amm: None,
    };
    let why = strategies_given_check(&devnet, tax_only)
        .outcome
        .expect_err("refused");
    assert!(why.contains("buy wall AMM"), "{why}");
    let both = Strategies {
        tax_amm: Some(&tax_amm),
        buy_wall_amm: Some(&buy_wall),
    };
    assert!(strategies_given_check(&devnet, both).outcome.is_ok());
    // Off devnet there is no record of a buy wall AMM to hold the cluster to.
    let mut local = devnet.clone();
    local.genesis_hash = "a local validator".into();
    assert!(strategies_given_check(&local, tax_only).outcome.is_ok());
}

/// A stranding test build of the buy wall AMM (`cargo run -p buy-wall-gate -- test-builds`,
/// which CI runs before the tests).
fn buy_wall_test_build(name: &str) -> Vec<u8> {
    gate_test_build(name, "buy_wall_amm.so")
}

/// A broken test build of the hook, made by the same command (round 2 of #374).
fn hook_test_build(name: &str) -> Vec<u8> {
    gate_test_build(name, "containment_hook.so")
}

fn gate_test_build(name: &str, file: &str) -> Vec<u8> {
    let dir = std::env::var("GATE_TEST_BUILDS")
        .map(PathBuf::from)
        .unwrap_or_else(|_| {
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../target/gate-test-builds")
        });
    let path = dir.join(name).join(file);
    std::fs::read(&path).unwrap_or_else(|e| {
        panic!(
            "{}: {e}. Build the test builds first: cargo run -p buy-wall-gate -- test-builds",
            path.display()
        )
    })
}

/// C005: with devnet's buy wall AMM refusing a contained token's seed (release 0.2.1, the
/// `refuses-contained-seed` test build), the gate's fresh buy wall launch fails its seed, so
/// a hook that binds buy wall markets cannot be deployed before the buy wall AMM that admits
/// it; with the buy wall AMM that admits it, it passes.
#[test]
fn sos_c005_the_hook_gate_refuses_a_hook_whose_buy_wall_launch_devnets_buy_wall_refuses() {
    let refuses = buy_wall_test_build("refuses-contained-seed");
    let old = Strategies {
        tax_amm: None,
        buy_wall_amm: Some(&refuses),
    };
    let step = bind_fresh_buy_wall_mint(&hook_so(), old);
    let why = step.outcome.expect_err("refused");
    assert!(why.contains("TransferHookLive"), "{why}");
    let current = bw::strategy_so();
    let admits = Strategies {
        tax_amm: None,
        buy_wall_amm: Some(&current),
    };
    assert!(bind_fresh_buy_wall_mint(&hook_so(), admits).outcome.is_ok());
}

/// The six contained mints C044 found recorded in `deployments/` but read by neither gate:
/// four of the 0.1.1 run's record and two of Aviary's.
const C044_MINTS: [&str; 6] = [
    "3atHKsakN3R7inNbzPr7QESziKCqYfECzMMn7mV4QLxj",
    "Fx78hi14vU8w7W27PkNLfuhkA7qG5e2i9XBxvgdk9vo1",
    "EQoeDhoBRGq8MK3MHAAiemXoshtePcDuriV49mtwtqKQ",
    "2mJB5AmTpcLKT9c5V8mQSiZxu1BqatqEyHpzSdpthqpD",
    "CZBmorSG2sf69MwCE2fTnQCUrqpWKPP6cWQWwgSE1iRe",
    "71UT1HcBf1VE6y6phQaVBy3GZgnijEvRJ2xPv4QGR99i",
];

/// C044: on devnet the census must hold a config for every contained mint any devnet record
/// in `deployments/` names, not only those of `devnet-demo-containment-hook.json`: the
/// committed fixture, copied before the 0.1.1 and Aviary runs, misses their six, and the
/// "devnet records" step names each with the records naming it.
#[test]
fn sos_c044_the_gate_holds_devnet_to_every_recorded_contained_mint() {
    let fixture = snapshot(&fixture());
    let records = Records::committed();
    for mint in C044_MINTS {
        let mint: Pubkey = mint.parse().unwrap();
        assert!(
            records.recorded_mints.contains_key(&mint),
            "{mint} is not read"
        );
    }
    let step = |records: &Records| {
        census_steps(&fixture, records, &Overrides::default())
            .into_iter()
            .find(|step| step.name == "devnet records")
            .unwrap()
    };
    let why = step(&records).outcome.expect_err("refused");
    for mint in C044_MINTS {
        assert!(why.contains(mint), "{why}");
    }
    assert!(
        why.contains("deployments/devnet-demo-containment-hook-0.1.1.json"),
        "{why}"
    );
    assert!(
        why.contains("deployments/devnet-demo-containment-hook-aviary.json"),
        "{why}"
    );
    // The records the fixture could know of all hold.
    assert!(step(&Records::as_of_fixture()).outcome.is_ok());
}

/// C044: a devnet record of any name is read for the contained mints it names: an address
/// named with its config PDA under the hook (a buy wall home's record, say), the `["mint", X]`
/// rows of a record naming the hook, and the configs of a census report; an address named
/// without its config PDA, and a file whose name does not start with `devnet`, are not.
#[test]
fn sos_c044_a_record_of_any_name_naming_a_contained_mint_is_read() {
    let root = temp_folder("c044-records");
    let write = |path: &str, value: serde_json::Value| {
        let file = root.join(path);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(file, value.to_string()).unwrap();
    };
    let [home, row, census, bare, elsewhere] =
        std::array::from_fn::<Pubkey, 5, _>(|_| Pubkey::new_unique());
    write(
        "deployments/devnet-demo-buy-wall-home-any-name.json",
        serde_json::json!({ "token": { "mint": home.to_string(), "config": config_pda(&home).to_string() }, "other": bare.to_string() }),
    );
    write(
        "deployments/devnet-demo-launch.json",
        serde_json::json!({ "record": [["containment hook program", hook_id().to_string()], ["mint", row.to_string()]] }),
    );
    // A census report names its configs' mints, and also the gate's own fresh mints, each
    // with its config, in its fresh markets and binds: those live only in the gate's VM, so
    // they are no recorded mint (code review of #374).
    let fresh = Pubkey::new_unique();
    let fresh_reading =
        serde_json::json!({ "config": config_pda(&fresh).to_string(), "mint": fresh.to_string() });
    write(
        "deployments/release-gate/containment-hook/devnet-530000000-0123abcd.json",
        serde_json::json!({
            "configs": [{ "config": "x", "mint": census.to_string() }],
            "fresh_markets": [fresh_reading.clone()],
            "binds": [{ "name": "bind a fresh mint", "detail": format!("{fresh} bound, its config {}", config_pda(&fresh)), "outcome": fresh_reading }],
        }),
    );
    write(
        "deployments/mainnet-demo.json",
        serde_json::json!({ "mint": elsewhere.to_string(), "config": config_pda(&elsewhere).to_string() }),
    );
    let recorded = recorded_mints(&root);
    let mut found: Vec<Pubkey> = recorded.keys().copied().collect();
    found.sort();
    let mut expected = vec![home, row, census];
    expected.sort();
    assert_eq!(found, expected, "{recorded:#?}");
    assert_eq!(
        recorded[&home],
        ["deployments/devnet-demo-buy-wall-home-any-name.json"]
    );
    std::fs::remove_dir_all(&root).unwrap();
}

/// C044: on devnet `pre-deploy.sh` keeps each census report under a name of its own (the
/// snapshot's slot and the candidate's hash), never overwriting an earlier one, so the freeze
/// gate's census source keeps every config any gated deploy saw.
#[test]
fn sos_c044_pre_deploy_keeps_each_census_report() {
    let records = temp_folder("c044-reports");
    std::fs::write(
        records.join("devnet.json"),
        "{\"passed\": true, \"configs\": []}",
    )
    .unwrap();
    let manifest = format!(
        r#"{{"genesis_hash": "{DEVNET_GENESIS_HASH}", "deployed": false, "slot": 530000123}}"#
    );
    let report = r#"{"passed": true, "candidate": "0123abcd4567ef", "configs": []}"#;
    let (run, _, _) = pre_deploy_on(Some(report), &manifest, Some(&records));
    assert!(run.status.success(), "{run:?}");
    let mut kept: Vec<String> = std::fs::read_dir(&records)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().to_string())
        .collect();
    kept.sort();
    assert_eq!(kept, ["devnet-530000123-0123abcd.json", "devnet.json"]);
    assert_eq!(
        std::fs::read_to_string(records.join("devnet-530000123-0123abcd.json")).unwrap(),
        report
    );
    std::fs::remove_dir_all(&records).unwrap();
}

// Round 2 of the hardening of #374: no home shape a third party can bind vetoes the gate,
// since the gate's own fresh markets run every step and a cluster config's step is judged
// against the deployed hook's run of it (R2G-01 to R2G-06, R2-H1, R2-H2, R2-F1, R2-01, R2-03).

/// A copy of tax AMM homes of `shapes` (and one never seeded, when `waiting`), loaded as the
/// gate loads one, with their mints in that order.
fn tax_home_copy(
    tag: &str,
    shapes: &[synthetic::TaxHomeShape],
    waiting: bool,
) -> (PathBuf, Snapshot, Vec<Pubkey>) {
    let dir = temp_folder(tag);
    let out = dir.join("snapshot");
    let mints = synthetic::tax_homes(&out, shapes, waiting)
        .unwrap_or_else(|why| panic!("the synthetic run {tag} failed: {why}"));
    let copy = snapshot(&out);
    (dir, copy, mints)
}

/// The gate's reading of `copy` with `candidate`, the deployed hook `deployed` beside it.
fn gate_beside(copy: &Snapshot, candidate: &[u8], deployed: Option<&[u8]>) -> Gate {
    let options = Options {
        deployed,
        ..Options::default()
    };
    gate_with(
        copy,
        candidate,
        HARNESS,
        &Records::as_of_fixture(),
        &Overrides::default(),
        options,
    )
}

/// The reading of the config of `mint`.
fn reading_of<'a>(gate: &'a Gate, mint: &Pubkey) -> &'a Reading {
    gate.readings
        .iter()
        .find(|reading| reading.mint == Some(*mint))
        .unwrap_or_else(|| panic!("no reading of {mint}: {:#?}", gate.readings))
}

/// The outcome of the step `name` of `reading`.
fn outcome_of(reading: &Reading, name: &str) -> Result<String, String> {
    reading
        .step(name)
        .unwrap_or_else(|| panic!("no step {name}: {reading:#?}"))
        .outcome
        .clone()
}

/// R2G-01 and R2-H2: a home whose quote mint has 20 or more decimals, which no program
/// limits, made the probe's `10u64.pow(decimals)` overflow and panic, aborting the whole gate;
/// now the probe starts at 0.01 of the quote mint where that fits and at its bound where it
/// does not, and both homes trade.
#[test]
fn sos_r2g_01_a_quote_mint_of_20_or_more_decimals_does_not_abort_the_gate() {
    let (dir, copy, mints) = tax_home_copy(
        "r2g01",
        &[
            synthetic::QUOTE_OF_20_DECIMALS,
            synthetic::QUOTE_OF_30_DECIMALS,
        ],
        false,
    );
    let gate = gate(&copy, &hook_so(), HARNESS);
    let failures = gate.failures();
    assert!(failures.is_empty(), "{failures:#?}");
    for mint in &mints {
        let reading = reading_of(&gate, mint);
        let names: Vec<_> = reading.steps.iter().map(|step| step.name).collect();
        assert_eq!(names, CONTAINED_STEPS, "{reading:#?}");
        assert!(reading.steps.iter().all(|step| step.excused.is_none()));
    }
    std::fs::remove_dir_all(dir).unwrap();
}

/// R2G-02: a tax home whose virtual reserve prices two units past the probe's bound made the
/// probe give up with a message naming no program, which the relative rule never excused;
/// now a failure the deployed hook's run gives identically, starting outside the hook (or in
/// no program at all, as the probe's sizing), is excused and recorded, and the config's other
/// steps still run. Without a deployed hook (a first deploy) it still counts.
#[test]
fn sos_r2g_02_a_tax_home_priced_past_the_probe_does_not_veto_the_gate() {
    let (dir, copy, mints) = tax_home_copy("r2g02", &[synthetic::PRICED_PAST_THE_PROBE], false);
    let hook = hook_so();
    let alone = gate_beside(&copy, &hook, None);
    let why = outcome_of(reading_of(&alone, &mints[0]), "buy").expect_err("refused");
    assert!(why.contains("quotes two units"), "{why}");
    assert!(!alone.failures().is_empty());

    let gate = gate_beside(&copy, &hook, Some(&hook));
    assert!(gate.failures().is_empty(), "{:#?}", gate.failures());
    let reading = reading_of(&gate, &mints[0]);
    let buy = reading.step("buy").unwrap();
    let excused = buy.excused.clone().unwrap_or_else(|| panic!("{buy:?}"));
    assert!(excused.contains("the deployed hook"), "{excused}");
    assert!(
        outcome_of(reading, "buy")
            .unwrap_err()
            .contains("quoted 1 units"),
        "{reading:#?}"
    );
    for name in [
        "buy into an account whose owner can change refused",
        "direct Execute refused",
        "wallet-to-wallet transfer refused",
    ] {
        assert!(outcome_of(reading, name).is_ok(), "{reading:#?}");
    }
    // The report records each excuse, in the step and in one list.
    let report = gate_report(
        &copy,
        &hook,
        Some(&hook),
        HARNESS,
        &Overrides::default(),
        &gate,
    );
    assert_eq!(report["passed"], true);
    let listed = report["excused"].as_array().unwrap();
    assert!(
        listed
            .iter()
            .any(|line| line.as_str().unwrap().contains(": buy: the deployed hook")),
        "{listed:#?}"
    );
    let steps = report["configs"][0]["steps"].as_array().unwrap();
    let buy = steps.iter().find(|step| step["step"] == "buy").unwrap();
    assert_eq!(buy["excused"], serde_json::json!(excused));
    std::fs::remove_dir_all(dir).unwrap();
}

/// R2-H1 (C025's residual): a tax home seeded with two token units, about 0.019 SOL of rent,
/// quotes at most one unit to any buy, so the probe's two units never came and every hook
/// deploy was vetoed; now the refused buy runs at a size the strategy quotes a unit for, so
/// the hook alone refuses it, and the probe's give-up is excused beside the deployed hook.
#[test]
fn sos_r2_h1_a_thin_tax_home_does_not_veto_the_gate() {
    let (dir, copy, mints) = tax_home_copy("r2h1", &[synthetic::THIN], false);
    let hook = hook_so();
    let gate = gate_beside(&copy, &hook, Some(&hook));
    assert!(gate.failures().is_empty(), "{:#?}", gate.failures());
    let reading = reading_of(&gate, &mints[0]);
    assert_eq!(
        outcome_of(
            reading,
            "buy into an account whose owner can change refused"
        )
        .unwrap(),
        "refused with DestinationOwnerCanChange",
        "{reading:#?}"
    );
    assert!(
        reading.step("buy").unwrap().excused.is_some(),
        "{reading:#?}"
    );
    std::fs::remove_dir_all(dir).unwrap();
}

/// R2G-03: on a tax home of three token units the probe's buy took two, so the refused buy
/// of the same size after it was refused by the tax AMM (`ZeroOutput`) before the hook ran,
/// and refusals were never excused; now the refused buy runs first, on the state the probe
/// priced, so the strategy prices it as it priced the passing quote and only the hook refuses
/// it: the gate passes with no deployed hook at all.
#[test]
fn sos_r2g_03_a_shallow_tax_home_does_not_veto_the_gate() {
    let (dir, copy, mints) = tax_home_copy("r2g03", &[synthetic::SHALLOW], false);
    let gate = gate_beside(&copy, &hook_so(), None);
    assert!(gate.failures().is_empty(), "{:#?}", gate.failures());
    let reading = reading_of(&gate, &mints[0]);
    assert_eq!(
        outcome_of(
            reading,
            "buy into an account whose owner can change refused"
        )
        .unwrap(),
        "refused with DestinationOwnerCanChange",
        "{reading:#?}"
    );
    std::fs::remove_dir_all(dir).unwrap();
}

/// R2G-04 and C003's residual: an excused step no longer ends the config's steps. On a home
/// whose strategy refuses every buy and sell under any hook, the refused buy and the buy are
/// excused beside the deployed hook (a refusal step too), and the direct `Execute`, the sell,
/// the fee account and the wallet-to-wallet transfer still run, each recorded.
#[test]
fn sos_r2g_04_an_excused_step_does_not_stop_the_later_steps() {
    let (dir, copy, mints) = tax_home_copy("r2g04-excused", &[synthetic::UNQUOTABLE], false);
    let hook = hook_so();
    let gate = gate_beside(&copy, &hook, Some(&hook));
    assert!(gate.failures().is_empty(), "{:#?}", gate.failures());
    let reading = reading_of(&gate, &mints[0]);
    let names: Vec<_> = reading.steps.iter().map(|step| step.name).collect();
    assert_eq!(names, CONTAINED_STEPS, "{reading:#?}");
    for name in ["buy into an account whose owner can change refused", "buy"] {
        let step = reading.step(name).unwrap();
        assert!(step.outcome.is_err(), "{step:?}");
        let excused = step.excused.clone().unwrap_or_else(|| panic!("{step:?}"));
        assert!(
            excused.contains(&Strategy::TaxAmm.id().to_string()),
            "{excused}"
        );
    }
    for name in [
        "direct Execute refused",
        "wallet-to-wallet transfer refused",
    ] {
        assert!(outcome_of(reading, name).is_ok(), "{reading:#?}");
    }
    for name in UNLOCK_STEPS {
        let step = reading.step(name).unwrap();
        assert!(step.outcome.is_ok() && step.excused.is_none(), "{step:?}");
    }
    std::fs::remove_dir_all(dir).unwrap();
}

/// Panics when the gate's buy on a home market is done: a stand-in for a gate bug that one
/// planted config reaches.
fn panics_after_the_buy(step: &str, _: Strategy, _: &mut [u8]) {
    if step == "buy" {
        panic!("a gate bug on this config");
    }
}

/// R2G-01: a panic while the gate reads one config is a counted failure of that config,
/// named with the panic's message, never an abort of the whole gate and never excused, even
/// when the deployed hook's run panics alike; the other configs are still read.
#[test]
fn sos_r2g_01_a_panic_on_one_config_is_that_configs_failure() {
    let copy = snapshot(&buy_wall_fixture());
    let contained = contained_buy_wall_config(&copy);
    let hook = hook_so();
    let options = Options {
        tamper: panics_after_the_buy,
        deployed: Some(&hook),
        ..Options::default()
    };
    let gate = gate_with(
        &copy,
        &hook,
        HARNESS,
        &Records::as_of_fixture(),
        &Overrides::default(),
        options,
    );
    assert_eq!(gate.readings.len(), 2, "{:#?}", gate.readings);
    let reading = gate
        .readings
        .iter()
        .find(|reading| reading.config == contained)
        .unwrap();
    let failures = reading.failures();
    assert_eq!(failures.len(), 1, "{failures:#?}");
    assert!(failures[0].contains("panicked"), "{failures:#?}");
    assert!(
        failures[0].contains("a gate bug on this config"),
        "{failures:#?}"
    );
    let other = gate
        .readings
        .iter()
        .find(|reading| reading.config != contained)
        .unwrap();
    assert!(other.failures().is_empty(), "{other:#?}");
}

/// R2-F1, R2-01 and R2G-06: on devnet `pre-deploy.sh` also refreshes
/// `deployments/release-gate/containment-hook/devnet.json`, the report the freeze gate reads
/// for C023's evidence, with the newest passing report, besides keeping it under its slot and
/// candidate.
#[test]
fn sos_r2_f1_pre_deploy_refreshes_the_devnet_report_the_freeze_gate_reads() {
    let records = temp_folder("r2f1-reports");
    std::fs::write(
        records.join("devnet.json"),
        "{\"passed\": true, \"candidate\": \"an old build\", \"configs\": []}",
    )
    .unwrap();
    let manifest = format!(
        r#"{{"genesis_hash": "{DEVNET_GENESIS_HASH}", "deployed": false, "slot": 530000456}}"#
    );
    let report = r#"{"passed": true, "candidate": "89abcdef01234567", "configs": []}"#;
    let (run, _, _) = pre_deploy_on(Some(report), &manifest, Some(&records));
    assert!(run.status.success(), "{run:?}");
    for name in ["devnet.json", "devnet-530000456-89abcdef.json"] {
        assert_eq!(
            std::fs::read_to_string(records.join(name)).unwrap(),
            report,
            "{name}"
        );
    }
    // Off devnet nothing is written there.
    let local = temp_folder("r2f1-local");
    let (run, _, _) = pre_deploy_on(
        Some(report),
        r#"{"genesis_hash": "a local validator", "deployed": false, "slot": 1}"#,
        Some(&local),
    );
    assert!(run.status.success(), "{run:?}");
    assert_eq!(std::fs::read_dir(&local).unwrap().count(), 0);
    std::fs::remove_dir_all(&records).unwrap();
    std::fs::remove_dir_all(&local).unwrap();
}

/// R2-03: `pre-deploy.sh` asks the snapshot for the tax AMM `deployments/devnet.json` records,
/// as for the buy wall AMM (C005), and gives the gate its dump, so the report names the tax
/// AMM the cluster runs even when no home market runs on it.
#[test]
fn sos_r2_03_pre_deploy_gives_the_gate_the_clusters_tax_amm() {
    let (run, args, settings) = pre_deploy_with_stand_ins(Some(r#"{"passed": true}"#));
    assert!(run.status.success(), "{run:?}");
    let recorded = Records::committed().devnet["programs"]["tax-amm"]["programId"]
        .as_str()
        .unwrap()
        .to_string();
    let args: Vec<&str> = args.lines().collect();
    let at = args
        .iter()
        .position(|arg| *arg == "--tax-amm")
        .unwrap_or_else(|| panic!("no --tax-amm in {args:?}"));
    assert_eq!(args[at + 1], recorded);
    assert!(
        settings
            .lines()
            .any(|line| line.starts_with("HOOK_GATE_TAX_AMM=/")
                && line.ends_with("/tax_amm_deployed.so")),
        "{settings}"
    );
}

/// R2-03: given the tax AMM's id, `gate_snapshot.py` dumps it from a cluster whose home
/// markets all run on the buy wall AMM, and the manifest names the dump.
#[test]
fn sos_r2_03_gate_snapshot_dumps_the_tax_amm_without_a_tax_home() {
    let fixture = buy_wall_fixture();
    let deploy = deploy_dir();
    let stub = StubRpc::serve(
        &fixture,
        &[
            (hook_id(), deploy.join("containment_hook.so")),
            (strategy_id(), deploy.join("tax_amm.so")),
            (Strategy::BuyWallAmm.id(), deploy.join("buy_wall_amm.so")),
        ],
    );
    let dir = temp_folder("r2-03-snapshot");
    let out = dir.join("snapshot");
    let run = std::process::Command::new("python3")
        .arg("-I")
        .arg(script("gate_snapshot.py"))
        .args([
            "--url",
            &stub.url,
            "--program",
            &hook_id().to_string(),
            "--tax-amm",
            &strategy_id().to_string(),
            "--out",
        ])
        .arg(&out)
        .output()
        .expect("python3");
    assert!(run.status.success(), "{run:?}");
    let copied = snapshot(&out);
    assert_eq!(home_strategies(&copied), [Strategy::BuyWallAmm]);
    let manifest = read_json(&out.join(MANIFEST_FILE)).unwrap();
    let programs = &manifest["programs"];
    assert_eq!(programs["tax_amm"], "tax_amm_deployed.so", "{programs}");
    assert_eq!(programs["tax_amm_id"], strategy_id().to_string());
    let dumped = std::fs::read(out.join("tax_amm_deployed.so")).unwrap();
    assert_eq!(executable_hash(&dumped), executable_hash(&strategy_so()));
    drop(stub);
    std::fs::remove_dir_all(&dir).unwrap();
}

/// R2G-04: a hook that lets a wallet-to-wallet transfer through is refused on the gate's own
/// fresh markets, where nothing is excused, even when every config the cluster holds is
/// hostile (two units, priced past the probe, quoted nothing, never seeded) and the deployed
/// hook runs beside it; the current build passes the same copy, its excuses recorded.
#[test]
fn sos_r2g_04_a_broken_hook_is_refused_on_the_gates_own_markets_whatever_the_cluster_holds() {
    let (dir, copy, _) = tax_home_copy(
        "r2g04-broken",
        &[
            synthetic::THIN,
            synthetic::PRICED_PAST_THE_PROBE,
            synthetic::UNQUOTABLE,
        ],
        true,
    );
    let hook = hook_so();
    let current = gate_beside(&copy, &hook, Some(&hook));
    assert!(current.failures().is_empty(), "{:#?}", current.failures());
    assert!(!current.excused().is_empty());

    let broken = hook_test_build("hook-lets-transfers-through");
    let gate = gate_beside(&copy, &broken, Some(&hook));
    assert_eq!(gate.fresh.len(), 2, "{:#?}", gate.binds);
    for reading in &gate.fresh {
        let step = reading.step("wallet-to-wallet transfer refused").unwrap();
        let why = step.outcome.clone().expect_err("let through");
        assert!(why.starts_with(PASSED_REFUSAL), "{why}");
        assert!(step.excused.is_none(), "{step:?}");
    }
    let failures = gate.failures();
    let fresh_failures: Vec<String> = gate.fresh.iter().flat_map(Reading::failures).collect();
    assert_eq!(fresh_failures.len(), 2, "{fresh_failures:#?}");
    assert!(fresh_failures.iter().all(|f| failures.contains(f)));
    std::fs::remove_dir_all(dir).unwrap();
}

/// R2G-04: a hook that skips the `ImmutableOwner` check (H001) is refused on the gate's own
/// fresh markets when the cluster's only contained config waits for its seed, where the gate
/// never tries a buy: before them, nothing on such a cluster tried that rule.
#[test]
fn sos_r2g_04_a_hook_skipping_immutable_owner_is_refused_with_only_a_waiting_home() {
    let (dir, copy, _) = tax_home_copy("r2g04-waiting", &[], true);
    let hook = hook_so();
    assert!(gate_beside(&copy, &hook, Some(&hook)).failures().is_empty());

    let skips = hook_test_build("hook-skips-immutable-owner");
    let gate = gate_beside(&copy, &skips, Some(&hook));
    let cluster: Vec<String> = gate.readings.iter().flat_map(Reading::failures).collect();
    assert!(cluster.is_empty(), "{cluster:#?}");
    for reading in &gate.fresh {
        let why = outcome_of(
            reading,
            "buy into an account whose owner can change refused",
        )
        .expect_err("let through");
        assert!(why.starts_with(PASSED_REFUSAL), "{why}");
    }
    let failures = gate.failures();
    assert_eq!(failures.len(), 2, "{failures:#?}");
    assert!(
        failures
            .iter()
            .all(|f| f.contains("buy into an account whose owner can change refused")),
        "{failures:#?}"
    );
    std::fs::remove_dir_all(dir).unwrap();
}

/// R2G-05: when the cluster's buy wall AMM cannot run this tree's launch (here release
/// 0.2.1's refusal of a contained seed), `HOOK_GATE_ALLOW_STALE_BUY_WALL`, set to why, lets
/// the fresh buy wall bind and its market's steps run on this tree's harness build instead,
/// saying both, and the report records the reason; without it nothing changes.
#[test]
fn sos_r2g_05_an_override_runs_the_fresh_buy_wall_market_on_the_trees_build() {
    let refuses = buy_wall_test_build("refuses-contained-seed");
    let stale = Strategies {
        tax_amm: None,
        buy_wall_amm: Some(&refuses),
    };
    let copy = snapshot(&fixture());
    let hook = hook_so();
    let run = |overrides: &Overrides| {
        gate_with(
            &copy,
            &hook,
            stale,
            &Records::as_of_fixture(),
            overrides,
            Options::default(),
        )
    };
    let name = "bind a fresh mint on a buy wall market";
    let gate = run(&Overrides::default());
    let why = gate.bind_step(name).outcome.clone().expect_err("refused");
    assert!(why.contains("TransferHookLive"), "{why}");
    assert_eq!(gate.failures().len(), 1, "{:#?}", gate.failures());
    assert_eq!(gate.fresh.len(), 1);

    let reason = "buy wall AMM 0.2.2 deploys right after this hook fix";
    let overrides = Overrides {
        allow_stale_buy_wall: Some(reason.into()),
        ..Overrides::default()
    };
    let gate = run(&overrides);
    assert!(gate.failures().is_empty(), "{:#?}", gate.failures());
    let said = gate.bind_step(name).outcome.clone().unwrap();
    assert!(
        said.contains(&format!("HOOK_GATE_ALLOW_STALE_BUY_WALL: {reason}")),
        "{said}"
    );
    assert!(said.contains("TransferHookLive"), "{said}");
    assert_eq!(gate.fresh.len(), 2);
    let names: Vec<_> = gate.fresh[1].steps.iter().map(|step| step.name).collect();
    assert_eq!(names, CONTAINED_STEPS, "{:#?}", gate.fresh[1]);
    let report = gate_report(&copy, &hook, None, stale, &overrides, &gate);
    assert_eq!(report["overrides"]["allow_stale_buy_wall"], reason);
    assert_eq!(report["passed"], true);

    // With a buy wall AMM that runs the launch the override changes nothing.
    let current = bw::strategy_so();
    let fresh = fresh_buy_wall_market(
        &hook,
        Strategies {
            tax_amm: None,
            buy_wall_amm: Some(&current),
        },
        &overrides,
    );
    let said = fresh.bind.outcome.unwrap();
    assert!(!said.contains("HOOK_GATE_ALLOW_STALE_BUY_WALL"), "{said}");
}
