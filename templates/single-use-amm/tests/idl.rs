//! The program's Anchor IDL (`idl/__LIB__.json`, built by `scripts/build-idl.sh`, which the
//! generator runs) against the program and its metadata, so none drifts from the others: the
//! metadata links the IDL and the TypeScript client is generated from it
//! (docs/agents/build-tickets.md, "A change to a program's instructions, accounts or
//! arguments changes its strategy metadata, its generated client and its demo script in the
//! same PR").

mod common;

use anchor_lang::{Discriminator, Space};
use common::*;
use pipeline_client::interface::discriminator;
use serde_json::Value;
use __LIB__::StrategyError as E;

fn read_json(file: &str) -> Value {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(file);
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn idl() -> Value {
    read_json("idl/__LIB__.json")
}

fn bytes(value: &Value) -> Vec<u8> {
    value.as_array().unwrap().iter().map(|b| b.as_u64().unwrap() as u8).collect()
}

fn idl_type<'a>(idl: &'a Value, name: &str) -> &'a Value {
    idl["types"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["name"] == name)
        .unwrap_or_else(|| panic!("the IDL has no type {name}"))
}

fn instruction<'a>(idl: &'a Value, name: &str) -> &'a Value {
    idl["instructions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["name"] == name)
        .unwrap_or_else(|| panic!("the IDL has no instruction {name}"))
}

fn names(list: &Value) -> Vec<String> {
    list.as_array()
        .map(|items| items.iter().map(|item| item["name"].as_str().unwrap().to_string()).collect())
        .unwrap_or_default()
}

/// The Borsh size of an IDL type, for the fixed-size types a market state holds.
fn size_of(idl: &Value, ty: &Value) -> usize {
    match ty {
        Value::String(name) => match name.as_str() {
            "u8" | "bool" => 1,
            "u16" => 2,
            "u64" | "i64" => 8,
            "pubkey" => 32,
            other => panic!("unexpected type {other}"),
        },
        Value::Object(map) if map.contains_key("array") => {
            let array = map["array"].as_array().unwrap();
            size_of(idl, &array[0]) * array[1].as_u64().unwrap() as usize
        }
        Value::Object(map) if map.contains_key("defined") => {
            let defined = idl_type(idl, map["defined"]["name"].as_str().unwrap());
            assert_eq!(defined["type"]["kind"], "struct");
            defined["type"]["fields"]
                .as_array()
                .unwrap()
                .iter()
                .map(|field| size_of(idl, &field["type"]))
                .sum()
        }
        other => panic!("unexpected type {other}"),
    }
}

#[test]
fn the_idl_is_this_programs() {
    let idl = idl();
    assert_eq!(idl["address"], strategy_id().to_string());
    assert_eq!(idl["metadata"]["name"], "__LIB__");
}

#[test]
fn its_instructions_are_pipelines_with_pipelines_discriminators_and_its_actions() {
    let idl = idl();
    #[allow(unused_mut)]
    let mut expected: Vec<(&str, [u8; 8])> = vec![
        ("pipeline_init_market", discriminator::INIT_MARKET),
        ("pipeline_market_info", discriminator::MARKET_INFO),
        ("pipeline_quote", discriminator::QUOTE),
        ("pipeline_resolve_accounts", discriminator::RESOLVE_ACCOUNTS),
        ("pipeline_swap", discriminator::SWAP),
        ("seed", __LIB__::instruction::Seed::DISCRIMINATOR.try_into().unwrap()),
    ];
    // @only fixed-price-sale
    expected.push(("settle", __LIB__::instruction::Settle::DISCRIMINATOR.try_into().unwrap()));
    // @end
    // @only allowlisted
    expected.push(("allow", __LIB__::instruction::Allow::DISCRIMINATOR.try_into().unwrap()));
    expected.push(("disallow", __LIB__::instruction::Disallow::DISCRIMINATOR.try_into().unwrap()));
    // @end
    assert_eq!(idl["instructions"].as_array().unwrap().len(), expected.len());
    for (name, discriminator) in expected {
        assert_eq!(bytes(&instruction(&idl, name)["discriminator"]), discriminator, "{name}");
    }
}

#[test]
fn its_init_accounts_are_the_routers_then_the_metadatas() {
    let idl = idl();
    let accounts = names(&instruction(&idl, "pipeline_init_market")["accounts"]);
    // The router's four fixed accounts, then the metadata's, in order.
    assert_eq!(accounts[..4], ["market_signer", "market_state", "payer", "system_program"]);
    assert_eq!(accounts[4..], names(&read_json("metadata.json")["init"]["accounts"])[..]);
}

#[test]
fn its_creation_parameters_are_the_metadatas_init_args() {
    let idl = idl();
    let fields = names(&idl_type(&idl, "InitParams")["type"]["fields"]);
    assert_eq!(fields, names(&read_json("metadata.json")["init"]["args"]));
    let ty = serde_json::json!({ "defined": { "name": "InitParams" } });
    assert_eq!(size_of(&idl, &ty), InitParams::INIT_SPACE);
}

#[test]
fn its_market_state_has_the_programs_discriminator_and_layout() {
    let idl = idl();
    let account = |name: &str| {
        idl["accounts"]
            .as_array()
            .unwrap()
            .iter()
            .find(|a| a["name"] == name)
            .unwrap_or_else(|| panic!("the IDL has no account {name}"))
            .clone()
    };
    // @only time-gated fixed-price-sale
    let accounts = ["Market"];
    // @end
    // @only allowlisted
    let accounts = ["Market", "Listed"];
    // @end
    assert_eq!(bytes(&account("Market")["discriminator"]), __LIB__::Market::DISCRIMINATOR);
    let ty = serde_json::json!({ "defined": { "name": "Market" } });
    assert_eq!(8 + size_of(&idl, &ty), __LIB__::Market::SPACE);
    // @only allowlisted
    assert_eq!(bytes(&account("Listed")["discriminator"]), __LIB__::state::Listed::DISCRIMINATOR);
    let ty = serde_json::json!({ "defined": { "name": "Listed" } });
    assert_eq!(8 + size_of(&idl, &ty), __LIB__::state::Listed::SPACE);
    // @end
    assert_eq!(idl["accounts"].as_array().unwrap().len(), accounts.len());
}

#[test]
fn it_publishes_the_programs_bounds() {
    let idl = idl();
    let constant = |name: &str| -> i128 {
        idl["constants"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["name"] == name)
            .unwrap_or_else(|| panic!("the IDL has no constant {name}"))["value"]
            .as_str()
            .unwrap()
            .parse()
            .unwrap()
    };
    assert_eq!(constant("SEED_BUY_DELAY_SECS"), __LIB__::config::SEED_BUY_DELAY_SECS as i128);
    let mut published = 1;
    // @only time-gated allowlisted
    assert_eq!(constant("MAX_FEE_BPS"), __LIB__::config::MAX_FEE_BPS as i128);
    published += 1;
    // @end
    // @only time-gated fixed-price-sale
    assert_eq!(constant("MAX_OPEN_DELAY_SECS"), __LIB__::config::MAX_OPEN_DELAY_SECS as i128);
    published += 1;
    // @end
    // @only allowlisted
    assert_eq!(constant("MAX_PUBLIC_DELAY_SECS"), __LIB__::config::MAX_PUBLIC_DELAY_SECS as i128);
    published += 1;
    // @end
    // @only fixed-price-sale
    assert_eq!(constant("MAX_SALE_SECS"), __LIB__::config::MAX_SALE_SECS as i128);
    published += 1;
    // @end
    assert_eq!(idl["constants"].as_array().map_or(0, Vec::len), published);
}

#[test]
fn its_errors_are_the_programs() {
    let idl = idl();
    let errors = idl["errors"].as_array().unwrap();
    // Every error of this rule set, in the enum's order: Anchor numbers them from 6000.
    let mut expected = vec![
        E::BadInitData,
        E::NotPipeline,
        E::WrongAccount,
        E::MintNotAllowed,
        E::ExactOutNotSupported,
        E::InsufficientInput,
        E::InsufficientLiquidity,
        E::Overflow,
        E::NotSeeder,
        E::AlreadySeeded,
        E::NotSeeded,
        E::TermsMismatch,
        E::BadSeed,
        E::MintAuthorityLive,
        E::ZeroOutput,
    ];
    // @only time-gated fixed-price-sale
    expected.push(E::BuysNotOpen);
    // @end
    // @only time-gated
    expected.push(E::BuysClosed);
    // @end
    // @only fixed-price-sale
    expected.extend([E::SaleClosed, E::SaleOpen]);
    // @end
    // @only allowlisted
    expected.extend([E::NotListed, E::NotListAuthority]);
    // @end
    // Added after the first release, last, so no earlier code moved.
    expected.extend([E::VaultFrozen, E::JustSeeded]);
    assert_eq!(errors.len(), expected.len());
    for (error, expected) in errors.iter().zip(expected) {
        assert_eq!(error["name"], format!("{expected:?}"));
        assert_eq!(error["code"].as_u64().unwrap() as u32, code_of(expected));
    }
}

#[test]
fn its_actions_accounts_and_args_are_the_metadatas() {
    let idl = idl();
    let metadata = read_json("metadata.json");
    for action in metadata["aviary_actions"].as_array().unwrap() {
        let name = action["name"].as_str().unwrap();
        let instruction = instruction(&idl, name);
        let flags = |account: &Value, key: &str| account[key].as_bool().unwrap_or(false);
        let shape = |accounts: &Value| -> Vec<(String, bool, bool)> {
            accounts
                .as_array()
                .unwrap()
                .iter()
                .map(|a| (a["name"].as_str().unwrap().to_string(), flags(a, "writable"), flags(a, "signer")))
                .collect()
        };
        assert_eq!(shape(&action["accounts"]), shape(&instruction["accounts"]), "{name}");
        assert_eq!(names(&action["args"]), names(&instruction["args"]), "{name}");
    }
}
