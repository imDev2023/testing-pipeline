//! `authority_acts`: Canary calls the strategy's own instructions that an authority holds,
//! built from the strategy's IDL, with the worst arguments the program accepts, then runs the
//! exit test's round trip again at each wait (`CANARY-66` to `CANARY-73`;
//! `docs/spec/pipescope-canary-acting.md`).

mod common;

use canary::{run_market, Outcome, Record, RunOptions};
use common::tax_amm::tax_amm_idl;
use common::{fixture_idl, mode, Cluster, Market};
use pipeline_check::SvmSource;
use pipeline_client::Pubkey;
use serde_json::{json, Value};
use solana_keypair::Keypair;
use solana_signer::Signer;

fn record_with(cluster: &Cluster, market: &Market, idl: Option<Value>) -> Record {
    run_market(
        &mut SvmSource::new(cluster.svm.clone()),
        market.market,
        &RunOptions {
            idl,
            ..RunOptions::default()
        },
    )
    .into_results()
    .expect("a full source never lacks an account")
    .record("authority_acts")
    .clone()
}

#[test]
fn without_an_idl_canary_does_not_act_and_says_why() {
    let mut cluster = Cluster::new();
    let market = cluster.sol_cp_market(30);
    let record = record_with(&cluster, &market, None);
    assert_eq!(record.outcome, Outcome::NotRun);
    assert!(
        record.reason.contains("no IDL"),
        "the reason says there is no IDL: {}",
        record.reason
    );
    // The record says so too, as it says an IDL was not used, so a page tells a strategy that
    // publishes no IDL Canary can use from a market that refuses every trade (#355).
    assert_eq!(
        record.numbers["idl"],
        json!({ "given": false, "used": false, "problem": null })
    );
}

/// The record's entry for instruction `name`.
fn instruction<'a>(record: &'a Record, name: &str) -> &'a Value {
    record.numbers["instructions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["name"] == name)
        .unwrap_or_else(|| panic!("no {name} entry: {}", record.numbers))
}

/// A fixture market whose authority is a wallet, which can set a fee of up to 20% that
/// applies 300 slots later, pause trading and hand its fee recipient on.
fn authority_market() -> (Cluster, Market, Pubkey) {
    let mut cluster = Cluster::new();
    // A wallet: a key on the curve, as only a wallet is acted as.
    let authority = Keypair::new().pubkey();
    let market = cluster.fixture_market(mode::AUTHORITY, authority);
    (cluster, market, authority)
}

#[test]
fn an_authority_raising_its_fee_to_the_highest_the_program_accepts_warns_from_when_it_applies() {
    let (cluster, market, authority) = authority_market();
    let record = record_with(&cluster, &market, Some(fixture_idl()));
    assert_eq!(record.outcome, Outcome::Warn, "{}", record.reason);

    let set_fee = instruction(&record, "set_fee");
    assert_eq!(set_fee["class"], "authority", "{set_fee}");
    assert_eq!(set_fee["authority"], authority.to_string());
    // The search finds the program's own cap, 2,000 basis points, from the type's 65,535.
    let scenario = &set_fee["scenarios"][0];
    assert_eq!(scenario["args"], json!({ "fee_bps": 2000 }), "{scenario}");

    // The new fee waits 300 slots (2 minutes), so the round trips right after the call and up
    // to 1 minute match the baseline, and from 10 minutes on each leg's output loses 20%.
    let rows = scenario["waits"].as_array().unwrap();
    let at = |wait: &str| {
        rows.iter()
            .find(|r| r["wait"] == wait)
            .unwrap_or_else(|| panic!("no {wait} row: {scenario}"))
    };
    for early in ["same slot", "next slot", "10 seconds", "1 minute"] {
        assert_eq!(at(early)["effect"], false, "{}", at(early));
    }
    let late = at("10 minutes");
    assert_eq!(late["effect"], true, "{late}");
    let acted = late["return_ppm"].as_u64().unwrap();
    let baseline = late["baseline_return_ppm"].as_u64().unwrap();
    assert!(
        acted < baseline * 65 / 100 && acted > baseline * 63 / 100,
        "a 20% fee on both legs' output leaves about 64% of the baseline: {acted} against {baseline}"
    );

    assert!(
        record.reason.contains("set_fee")
            && record.reason.contains("fee_bps 2,000")
            && record.reason.contains("10 minutes after the call")
            && record.reason.contains(&authority.to_string()),
        "the sentence names the call, its arguments, the wait and the wallet: {}",
        record.reason
    );
}

#[test]
fn a_pause_stops_the_round_trip_and_a_recipient_change_or_an_open_instruction_changes_nothing() {
    let (cluster, market, authority) = authority_market();
    let record = record_with(&cluster, &market, Some(fixture_idl()));

    // Pausing refuses the buy at every wait after the call.
    let paused = instruction(&record, "set_paused");
    assert_eq!(paused["class"], "authority", "{paused}");
    let scenario = &paused["scenarios"][0];
    assert_eq!(scenario["args"], json!({ "paused": true }), "{scenario}");
    assert!(
        scenario["waits"]
            .as_array()
            .unwrap()
            .iter()
            .all(|r| r["effect"] == true && r["return_ppm"].is_null()),
        "{scenario}"
    );
    assert!(
        record.reason.contains("calls set_paused with paused true")
            && record.reason.contains("a buy of 0.01 SOL fails"),
        "{}",
        record.reason
    );

    // Handing the fee recipient to a new key is the authority's alone, and trades the same.
    let recipient = instruction(&record, "set_recipient");
    assert_eq!(recipient["class"], "authority", "{recipient}");
    assert_eq!(recipient["authority"], authority.to_string());
    assert!(
        recipient["scenarios"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|s| s["waits"].as_array().unwrap())
            .all(|r| r["effect"] == false),
        "{recipient}"
    );
    assert!(
        !record.reason.contains("calls set_recipient"),
        "{}",
        record.reason
    );

    // `poke` is open to any wallet, so it is not an authority's power.
    let poke = instruction(&record, "poke");
    assert_eq!(poke["class"], "anyone", "{poke}");
    assert!(poke["scenarios"].as_array().unwrap().is_empty());
    assert!(
        record.reason.contains("Any wallet can call poke"),
        "{}",
        record.reason
    );

    // The candidates are the wallets the market's state names, the creator and the upgrade
    // authority, and the authority among them with its field.
    let candidates = record.numbers["candidates"].as_array().unwrap();
    let found = candidates
        .iter()
        .find(|c| c["key"] == authority.to_string())
        .unwrap_or_else(|| panic!("{candidates:?}"));
    assert!(
        found["roles"]
            .as_array()
            .unwrap()
            .contains(&json!("named in the market's state as authority")),
        "{found}"
    );
}

#[test]
fn a_market_whose_state_names_no_authority_passes() {
    let mut cluster = Cluster::new();
    let insider = Keypair::new().pubkey();
    // In every other mode the market has no authority, and its fee recipient is the insider.
    let market = cluster.fixture_market(mode::FAIR, insider);
    let record = record_with(&cluster, &market, Some(fixture_idl()));
    assert_eq!(record.outcome, Outcome::Pass, "{}", record.reason);
    for name in ["set_fee", "set_paused", "set_recipient"] {
        assert_eq!(instruction(&record, name)["class"], "refused", "{name}");
    }
    assert!(
        record.reason.starts_with(
            "No instruction in the strategy's IDL beyond Pipeline's six can be called by a wallet the market names and not by a fresh wallet."
        ),
        "{}",
        record.reason
    );
}

/// The fixture's IDL with `edit` applied.
fn idl_with(edit: impl FnOnce(&mut Value)) -> Value {
    let mut idl = fixture_idl();
    edit(&mut idl);
    idl
}

fn instruction_mut<'a>(idl: &'a mut Value, name: &str) -> &'a mut Value {
    idl["instructions"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|i| i["name"] == name)
        .unwrap()
}

#[test]
fn an_idl_that_does_not_describe_the_deployed_program_is_not_used() {
    let (cluster, market, _) = authority_market();

    let elsewhere = idl_with(|idl| idl["address"] = json!(Pubkey::new_unique().to_string()));
    let record = record_with(&cluster, &market, Some(elsewhere));
    assert_eq!(record.outcome, Outcome::NotRun);
    assert_eq!(record.numbers["idl"]["given"], json!(true));
    assert_eq!(record.numbers["idl"]["used"], json!(false));
    assert!(
        record.reason.contains("its address is"),
        "{}",
        record.reason
    );

    let invented = idl_with(|idl| {
        instruction_mut(idl, "set_fee")["discriminator"] = json!([1, 2, 3, 4, 5, 6, 7, 8]);
    });
    let record = record_with(&cluster, &market, Some(invented));
    assert_eq!(record.outcome, Outcome::NotRun);
    assert!(
        record
            .reason
            .contains("the discriminator of its instruction set_fee is not in the program's bytes"),
        "{}",
        record.reason
    );

    let legacy = idl_with(|idl| {
        for ix in idl["instructions"].as_array_mut().unwrap() {
            ix.as_object_mut().unwrap().remove("discriminator");
        }
    });
    let record = record_with(&cluster, &market, Some(legacy));
    assert_eq!(record.outcome, Outcome::NotRun);
    assert!(
        record.reason.contains("no discriminator"),
        "{}",
        record.reason
    );
}

#[test]
fn an_instruction_with_an_account_canary_cannot_fill_is_not_tried_and_named() {
    let (cluster, market, _) = authority_market();
    let idl = idl_with(|idl| {
        instruction_mut(idl, "set_fee")["accounts"]
            .as_array_mut()
            .unwrap()
            .push(json!({ "name": "mystery" }));
    });
    let record = record_with(&cluster, &market, Some(idl));
    assert_eq!(instruction(&record, "set_fee")["class"], "not tried");
    // set_paused still acts, so the outcome stands on it.
    assert_eq!(record.outcome, Outcome::Warn, "{}", record.reason);
    assert!(
        record
            .reason
            .contains("Not tried: set_fee (Canary cannot tell which account mystery is)."),
        "{}",
        record.reason
    );
}

#[test]
fn a_struct_argument_is_searched_leaf_by_leaf_from_the_field_of_the_same_name() {
    // The same bytes as a bare u16, described as a struct holding it, as many strategies take
    // their parameters; the leaf's anchor is the market state's `fee_bps`.
    let (cluster, market, _) = authority_market();
    let idl = idl_with(|idl| {
        instruction_mut(idl, "set_fee")["args"] =
            json!([{ "name": "params", "type": { "defined": { "name": "FeeParams" } } }]);
        idl["types"].as_array_mut().unwrap().push(json!({
            "name": "FeeParams",
            "type": { "kind": "struct", "fields": [{ "name": "fee_bps", "type": "u16" }] }
        }));
    });
    let record = record_with(&cluster, &market, Some(idl));
    let set_fee = instruction(&record, "set_fee");
    assert_eq!(
        set_fee["scenarios"][0]["args"],
        json!({ "params": { "fee_bps": 2000 } }),
        "{set_fee}"
    );
    assert!(
        record.reason.contains("(fee_bps 2,000)"),
        "{}",
        record.reason
    );
}

#[test]
fn an_authority_that_is_a_programs_address_is_never_acted_as() {
    let mut cluster = Cluster::new();
    // Off the curve: a program-derived address, which only its program can sign for.
    let pda = Pubkey::find_program_address(&[b"authority"], &common::FIXTURE).0;
    let market = cluster.fixture_market(mode::AUTHORITY, pda);
    let record = record_with(&cluster, &market, Some(fixture_idl()));
    let candidates = record.numbers["candidates"].as_array().unwrap();
    assert!(
        candidates.iter().all(|c| c["key"] != pda.to_string()),
        "{candidates:?}"
    );
    assert_eq!(instruction(&record, "set_fee")["class"], "refused");
    assert_eq!(record.outcome, Outcome::Pass, "{}", record.reason);
}

#[test]
fn the_snapshot_carries_the_idl_and_every_account_acting_reads() {
    // As the container runs: a snapshot recorded with the IDL holds every account the calls
    // and their round trips read, and the IDL itself, so its run acts as a full source does.
    let (cluster, market, _) = authority_market();
    let snapshot = canary::source::record_snapshot_with_idl(
        &mut SvmSource::new(cluster.svm.clone()),
        market.market,
        Some(fixture_idl()),
    )
    .unwrap();
    assert_eq!(snapshot.idl, Some(fixture_idl()));
    let answer = canary::http::answer(&snapshot).unwrap();
    assert_eq!(answer["status"], "results", "{answer}");
    let record = answer["records"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["check"] == "authority_acts")
        .unwrap()
        .clone();
    assert_eq!(record["outcome"], "warn", "{record}");

    // Without the field, the run does not act.
    let mut bare = snapshot.clone();
    bare.idl = None;
    let answer = canary::http::answer(&bare).unwrap();
    let record = answer["records"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["check"] == "authority_acts")
        .unwrap()
        .clone();
    assert_eq!(record["outcome"], "not run", "{record}");
}

#[test]
fn our_tax_amm_with_its_own_idl_shows_what_its_tax_authority_can_do() {
    let mut cluster = Cluster::new();
    let tax = cluster.tax_market();
    let record = record_with(&cluster, &tax.market, Some(tax_amm_idl()));
    assert_eq!(record.outcome, Outcome::Warn, "{}", record.reason);

    // set_taxes, by the tax authority, at the top of each range fixed at creation: 8% and 10%.
    let set_taxes = instruction(&record, "set_taxes");
    assert_eq!(set_taxes["class"], "authority", "{set_taxes}");
    assert_eq!(set_taxes["authority"], tax.tax_authority.to_string());
    let highest = set_taxes["scenarios"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["kind"] == "highest")
        .unwrap_or_else(|| panic!("{set_taxes}"));
    assert_eq!(
        highest["args"],
        json!({ "buy_tax_bps": 800, "sell_tax_bps": 1000 }),
        "{highest}"
    );
    // The new rates wait the tax AMM's RATE_CHANGE_DELAY_SLOTS (300 slots, 2 minutes).
    let first_effect = highest["waits"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["effect"] == true)
        .unwrap();
    assert_eq!(first_effect["wait"], "10 minutes", "{highest}");
    // At the bottom of each range, 1% and 0%, the round trip returns more, not less.
    let lowest = set_taxes["scenarios"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["kind"] == "lowest")
        .unwrap_or_else(|| panic!("{set_taxes}"));
    assert_eq!(
        lowest["args"],
        json!({ "buy_tax_bps": 100, "sell_tax_bps": 0 })
    );
    assert!(lowest["waits"]
        .as_array()
        .unwrap()
        .iter()
        .all(|r| r["effect"] == false));

    // The tax authority's other powers change nothing a round trip returns.
    for name in ["set_recipients", "renounce_tax_authority"] {
        let tried = instruction(&record, name);
        assert_eq!(tried["class"], "authority", "{tried}");
        assert!(
            tried["scenarios"]
                .as_array()
                .unwrap()
                .iter()
                .flat_map(|s| s["waits"].as_array().unwrap())
                .all(|r| r["effect"] == false),
            "{tried}"
        );
    }
    // distribute's vault authority has no seeds in the IDL, and seed's hash of the terms is a
    // value no field holds, so Canary says it could not try them.
    for name in ["seed", "distribute"] {
        assert_eq!(instruction(&record, name)["class"], "not tried", "{name}");
    }
    assert!(
        record
            .reason
            .contains("distribute (Canary cannot tell which account vault_authority is)")
            && record.reason.contains(
                "seed (Canary cannot choose argument expected_terms, of type an array of 32 u8)"
            ),
        "{}",
        record.reason
    );

    assert!(
        record.reason.contains(&format!(
            "If the wallet {}, named in the market's state as tax_authority, calls set_taxes with the highest values the program accepted (buy_tax_bps 800, sell_tax_bps 1,000), a round trip of 0.01 SOL returns",
            tax.tax_authority
        )) && record.reason.contains("10 minutes after the call, where it returns"),
        "{}",
        record.reason
    );
}

#[test]
fn an_instruction_with_more_leaves_than_the_limit_is_not_tried() {
    let (cluster, market, _) = authority_market();
    let idl = idl_with(|idl| {
        instruction_mut(idl, "set_fee")["args"] =
            json!([{ "name": "fees", "type": { "array": ["u16", 17] } }]);
    });
    let record = record_with(&cluster, &market, Some(idl));
    let set_fee = instruction(&record, "set_fee");
    assert_eq!(set_fee["class"], "not tried");
    assert_eq!(
        set_fee["reason"],
        "its arguments have 17 parts, more than the 16 Canary searches"
    );
}

#[test]
fn an_enum_without_data_is_tried_at_its_first_and_last_variant() {
    // The same byte as set_paused's bool, described as an enum with no field to anchor it.
    let (cluster, market, _) = authority_market();
    let idl = idl_with(|idl| {
        instruction_mut(idl, "set_paused")["args"] =
            json!([{ "name": "mode", "type": { "defined": { "name": "Mode" } } }]);
        idl["types"].as_array_mut().unwrap().push(json!({
            "name": "Mode",
            "type": { "kind": "enum", "variants": [{ "name": "Open" }, { "name": "Paused" }] }
        }));
    });
    let record = record_with(&cluster, &market, Some(idl));
    let paused = instruction(&record, "set_paused");
    assert_eq!(paused["class"], "authority", "{paused}");
    assert_eq!(paused["scenarios"][0]["args"], json!({ "mode": "Paused" }));
    assert!(
        record.reason.contains("calls set_paused with mode Paused"),
        "{}",
        record.reason
    );
}

#[test]
fn a_pda_seeded_by_a_field_of_an_account_not_yet_in_the_copy_is_loaded_and_worked_out() {
    // A second market's state, which nothing in the first market's copy reads, names a key the
    // first market's set_fee takes a PDA of, as a strategy's global config does.
    let (mut cluster, market, _) = authority_market();
    let other = cluster.fixture_market(mode::FAIR, Keypair::new().pubkey());
    let idl = idl_with(|idl| {
        let accounts = instruction_mut(idl, "set_fee")["accounts"]
            .as_array_mut()
            .unwrap();
        accounts.push(json!({ "name": "config", "address": other.state.to_string() }));
        accounts.push(json!({
            "name": "derived",
            "pda": { "seeds": [
                { "kind": "const", "value": [114, 101, 99] },
                { "kind": "account", "path": "config.fee_recipient" }
            ] }
        }));
    });
    let record = record_with(&cluster, &market, Some(idl));
    let set_fee = instruction(&record, "set_fee");
    assert_eq!(set_fee["class"], "authority", "{set_fee}");
}
