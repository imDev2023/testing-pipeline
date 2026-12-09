//! The release gate's synthetic fixture of buy wall home markets
//! (`tests/fixtures/release-gate/synthetic-buy-wall/`): devnet held no buy wall home market
//! when the gate learned them (#373), so this LiteSVM run makes two through the real router
//! with the hook and the buy wall AMM built from this tree, and saves them as
//! `scripts/gate_snapshot.py` saves a cluster: one account file per account in the solana
//! CLI's JSON, `holders.json` with every Token-2022 account of each contained mint, and a
//! `manifest.json` marked synthetic, whose genesis hash is no cluster's.
//!
//! - Token A, contained: launched on a buy wall market at IMD's launch values with a goal of
//!   1 SOL of fees and a deadline 30 days on, then bought and partly sold back by two traders,
//!   so its market has collected fees below the goal and holders outside the vault.
//! - Token B, unlocked: launched the same way with a deadline a day on, traded, and unlocked
//!   by a stranger at its deadline, before token A was launched.
//!
//! [`synthesize`] writes it; `the_buy_wall_fixture_is_made_by_the_synthetic_run`, an ignored
//! test, runs it into a folder of your choosing (see its docs).

use std::collections::BTreeMap;
use std::path::Path;

use base64::Engine;
use pipeline_client::{pda, Pubkey};
use solana_signer::Signer;

use super::bw;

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

/// The accounts a binding names, as `gate_snapshot.py` copies them: the config, its
/// validation account, the mint, the router `Market`, the market state, both mints and vaults
/// the Market records, and both fee accounts.
fn binding_accounts(launched: &bw::Launched) -> Vec<Pubkey> {
    let market = &launched.market;
    let mut accounts = vec![
        bw::config_pda(&launched.mint),
        bw::hook_pda(b"extra-account-metas", &launched.mint),
        market.market,
        market.market_state,
    ];
    accounts.extend(market.mints());
    accounts.extend(market.vaults());
    for (mint, program) in market.mints().iter().zip(market.token_programs()) {
        accounts.push(pda::fee_account(&market.market, mint, &program));
    }
    accounts
}

/// Runs the synthetic launch and saves it into `dir`, which must be empty or new.
pub fn synthesize(dir: &Path) -> Result<(), String> {
    if dir.exists()
        && std::fs::read_dir(dir)
            .map_err(|e| e.to_string())?
            .next()
            .is_some()
    {
        return Err(format!("{} is not empty", dir.display()));
    }
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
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

    let mut configs: Vec<Pubkey> = [&unlocked, &contained]
        .iter()
        .map(|launched| bw::config_pda(&launched.mint))
        .collect();
    configs.sort();
    let mut validations: Vec<Pubkey> = [&unlocked, &contained]
        .iter()
        .map(|launched| bw::hook_pda(b"extra-account-metas", &launched.mint))
        .collect();
    validations.sort();
    let mut files = vec![];
    let mut addresses: Vec<Pubkey> = binding_accounts(&unlocked)
        .into_iter()
        .chain(binding_accounts(&contained))
        .collect();
    addresses.sort();
    addresses.dedup();
    for address in &addresses {
        let account = env
            .svm
            .get_account(address)
            .ok_or_else(|| format!("{address}, an account of a binding, does not exist"))?;
        let file = format!("{address}.json");
        write_json(&dir.join(&file), &account_json(address, &account))?;
        files.push(file);
    }
    files.sort();

    // Every Token-2022 account of the contained mint, as gate_snapshot.py reads them (H002).
    let mut held = BTreeMap::new();
    let accounts: Vec<serde_json::Value> = holders
        .iter()
        .filter_map(|address| Some((address, env.svm.get_account(address)?)))
        .map(|(address, account)| {
            serde_json::json!({
                "pubkey": address.to_string(),
                "data": base64::engine::general_purpose::STANDARD.encode(&account.data),
            })
        })
        .collect();
    held.insert(
        contained.mint.to_string(),
        serde_json::json!({
            "source": "the synthetic run's own record of the accounts it made",
            "accounts": accounts,
        }),
    );
    write_json(
        &dir.join("holders.json"),
        &serde_json::to_value(held).unwrap(),
    )?;

    let clock: solana_clock::Clock = env.svm.get_sysvar();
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
            "fee_accounts_missing": [],
            "holders": "holders.json",
            "programs": {},
            "note": format!(
                "Token A {} contained on its buy wall home market {} ({collected} of {} lamports of fees collected); token B {} unlocked at its deadline on {}",
                contained.mint, contained.market.market, bw::GOAL, unlocked.mint, unlocked.market.market
            ),
        }),
    )
}
