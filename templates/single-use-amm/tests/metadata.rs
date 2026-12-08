//! `metadata.json` against the program (docs/spec/README.md, "Metadata, IDL and conformance
//! report"; docs/spec/single-use-amm.md, "In Aviary"): it passes `pipeline-client`'s
//! validator with zero warnings, keeps every author text within Aviary's caps, its `init`
//! form encodes exactly the program's creation parameters and lists exactly the accounts the
//! program takes, and each of its `aviary_actions` builds exactly the program's instruction.

mod common;

use std::collections::HashMap;

use common::*;
use pipeline_client::metadata::{parse_account_source, parse_strategy_metadata, AccountSource, PdaSeed};
use pipeline_client::{Instruction, Pubkey};
use serde_json::Value;
use solana_keypair::Keypair;
use solana_signer::Signer;

fn metadata() -> Value {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("metadata.json");
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

#[test]
fn the_metadata_passes_the_validator_with_zero_warnings() {
    let warnings = parse_strategy_metadata(&metadata()).expect("valid metadata");
    assert!(warnings.is_empty(), "warnings: {warnings:?}");
}

#[test]
fn the_metadata_describes_this_single_use_amm() {
    let m = metadata();
    assert_eq!(m["name"], "__PUBLIC_NAME__");
    assert_eq!(m["category"], "amm");
    let tags = m["tags"].as_array().unwrap();
    assert!(tags.contains(&Value::from("single-use")), "{tags:?}");
    assert!(tags.contains(&Value::from(__LIB__::rules::RULE_SET)), "{tags:?}");
    assert!(m["links"]["source"].as_str().unwrap().ends_with("/programs/__CRATE__"));
    assert!(m["links"]["idl"].as_str().unwrap().ends_with("/programs/__CRATE__/idl/__LIB__.json"));
    assert_eq!(m["source"]["path"], "programs/__CRATE__");
    assert_eq!(
        m["security"]["contact"],
        "https://github.com/imDev2023/testing-pipeline/security/advisories/new"
    );
    // Internal reviews are never presented as audits (docs/spec/README.md).
    assert_eq!(m["security"]["audits"], Value::Array(vec![]));
    assert_eq!(m["init"]["market_state"], "new_keypair");
    assert_eq!(m["init"]["idl_type"], "InitParams");
    let actions: Vec<&str> = m["aviary_actions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["name"].as_str().unwrap())
        .collect();
    // @only time-gated
    assert_eq!(actions, ["seed"]);
    // @end
    // @only fixed-price-sale
    assert_eq!(actions, ["seed", "settle"]);
    // @end
    // @only allowlisted
    assert_eq!(actions, ["seed", "allow", "disallow"]);
    // @end
}

/// Aviary's caps on author text (`AUTHOR_TEXT_CAPS` in packages/terminal-explainer/src/rules.ts):
/// a name 64 characters, a description 600, a label or a tag 64. Aviary cuts what is longer,
/// so nothing of ours may be.
const NAME_CAP: usize = 64;
const DESCRIPTION_CAP: usize = 600;
const LABEL_CAP: usize = 64;

/// Every string field under `value` whose key is `name`, `description` or `label`, with its path.
fn author_texts(value: &Value, path: String, out: &mut Vec<(String, String, usize)>) {
    match value {
        Value::Object(map) => {
            for (key, child) in map {
                let child_path = format!("{path}.{key}");
                let cap = match key.as_str() {
                    "name" => Some(NAME_CAP),
                    "description" => Some(DESCRIPTION_CAP),
                    "label" => Some(LABEL_CAP),
                    _ => None,
                };
                match (cap, child.as_str()) {
                    (Some(cap), Some(text)) => out.push((child_path, text.to_string(), cap)),
                    _ => author_texts(child, child_path, out),
                }
            }
        }
        Value::Array(items) => {
            for (i, item) in items.iter().enumerate() {
                author_texts(item, format!("{path}[{i}]"), out);
            }
        }
        _ => {}
    }
}

#[test]
fn every_author_text_is_within_aviarys_caps() {
    let m = metadata();
    let mut texts = vec![];
    author_texts(&m, "$".into(), &mut texts);
    for tag in m["tags"].as_array().unwrap() {
        texts.push(("tags".into(), tag.as_str().unwrap().to_string(), LABEL_CAP));
    }
    assert!(texts.len() > 20, "found the author texts");
    for (path, text, cap) in texts {
        assert!(text.chars().count() <= cap, "{path} is {} characters, over its cap of {cap}", text.chars().count());
        assert!(!text.contains('\u{2014}') && !text.contains('\u{2013}'), "{path} uses a long dash");
    }
}

/// Encodes `value` as metadata `type` says Borsh encodes it.
fn encode_arg(kind: &str, value: &Value) -> Vec<u8> {
    match kind {
        "u8" => vec![u8::try_from(value.as_u64().unwrap()).unwrap()],
        "u16" => u16::try_from(value.as_u64().unwrap()).unwrap().to_le_bytes().to_vec(),
        "u64" => value.as_u64().unwrap().to_le_bytes().to_vec(),
        "i64" => value.as_i64().unwrap().to_le_bytes().to_vec(),
        "pubkey" => value.as_str().unwrap().parse::<Pubkey>().unwrap().to_bytes().to_vec(),
        other => panic!("no argument has type {other}"),
    }
}

fn key(key: &Pubkey) -> Value {
    Value::from(key.to_string())
}

#[test]
fn the_init_args_encode_exactly_the_programs_creation_parameters() {
    // Every field different from its neighbours, so a swapped pair of arguments would show.
    let params = InitParams {
        seeder: Pubkey::new_unique(),
        token_index: 1,
        // @only time-gated allowlisted
        fee_bps: 77,
        // @end
        // @only time-gated
        opens_at: START + 11,
        buys_close_at: START + 99,
        // @end
        // @only fixed-price-sale
        price_money: 3,
        price_tokens: 7,
        opens_at: START + 11,
        closes_at: START + 99,
        proceeds_owner: Pubkey::new_unique(),
        // @end
        // @only allowlisted
        list_authority: Pubkey::new_unique(),
        public_at: START + 55,
        // @end
    };
    let values: HashMap<&str, Value> = HashMap::from([
        ("seeder", key(&params.seeder)),
        ("token_index", params.token_index.into()),
        // @only time-gated allowlisted
        ("fee_bps", params.fee_bps.into()),
        // @end
        // @only time-gated
        ("opens_at", params.opens_at.into()),
        ("buys_close_at", params.buys_close_at.into()),
        // @end
        // @only fixed-price-sale
        ("price_money", params.price_money.into()),
        ("price_tokens", params.price_tokens.into()),
        ("opens_at", params.opens_at.into()),
        ("closes_at", params.closes_at.into()),
        ("proceeds_owner", key(&params.proceeds_owner)),
        // @end
        // @only allowlisted
        ("list_authority", key(&params.list_authority)),
        ("public_at", params.public_at.into()),
        // @end
    ]);
    let args = metadata()["init"]["args"].as_array().unwrap().clone();
    assert_eq!(args.len(), values.len(), "one argument per creation parameter");
    let encoded: Vec<u8> = args
        .iter()
        .flat_map(|arg| {
            let name = arg["name"].as_str().unwrap();
            let value = values.get(name).unwrap_or_else(|| panic!("unknown argument {name}"));
            encode_arg(arg["type"].as_str().unwrap(), value)
        })
        .collect();
    assert_eq!(encoded, borsh::to_vec(&params).unwrap());
}

/// What an account source resolves to, as the SDK resolves it: before the market exists
/// (`init`, from `inputs`) or for an existing market (actions).
struct Resolver<'a> {
    state: Pubkey,
    wallet: Pubkey,
    market: Option<&'a Market>,
    inputs: HashMap<&'a str, Pubkey>,
    token_programs: HashMap<Pubkey, Pubkey>,
    args: HashMap<String, Vec<u8>>,
}

impl Resolver<'_> {
    fn resolve(&self, source: &AccountSource) -> Pubkey {
        let market = || self.market.expect("a source of an existing market");
        match source {
            AccountSource::Wallet => self.wallet,
            AccountSource::MarketState => self.state,
            AccountSource::Input(name) => *self.inputs.get(name.as_str()).unwrap_or_else(|| panic!("no input {name}")),
            AccountSource::SystemProgram => pipeline_client::SYSTEM_PROGRAM_ID,
            AccountSource::AssociatedTokenProgram => pipeline_client::ASSOCIATED_TOKEN_PROGRAM_ID,
            AccountSource::Mint(i) => market().mints[*i as usize],
            AccountSource::Vault(i) => market().vaults[*i as usize],
            AccountSource::TokenProgram(i) => market().token_programs[*i as usize],
            AccountSource::WalletTokenAccount(i) => market().wallet_account(&self.wallet, *i as usize),
            AccountSource::TokenProgramOf(mint) => self.token_programs[&self.resolve(mint)],
            AccountSource::Ata { owner, mint } => {
                let mint = self.resolve(mint);
                pipeline_client::pda::associated_token(&self.resolve(owner), &mint, &self.token_programs[&mint])
            }
            AccountSource::Pda { program, seeds } => {
                assert!(program.is_none(), "the program's PDAs are its own");
                let bytes: Vec<Vec<u8>> = seeds
                    .iter()
                    .map(|seed| match seed {
                        PdaSeed::Str(text) => text.as_bytes().to_vec(),
                        PdaSeed::Key(source) => self.resolve(source).to_bytes().to_vec(),
                        PdaSeed::Arg(name) => self.args[name.as_str()].clone(),
                        other => panic!("unexpected seed {other:?}"),
                    })
                    .collect();
                let refs: Vec<&[u8]> = bytes.iter().map(Vec::as_slice).collect();
                Pubkey::find_program_address(&refs, &strategy_id()).0
            }
            other => panic!("unexpected source {other:?}"),
        }
    }
}

/// Checks a list of metadata accounts against an instruction's, address, signer and writable
/// alike.
fn assert_accounts_are(what: &str, accounts: &[Value], expected: &[pipeline_client::AccountMeta], resolver: &Resolver) {
    assert_eq!(accounts.len(), expected.len(), "{what}: one account per account the program takes");
    for (account, meta) in accounts.iter().zip(expected) {
        let name = account["name"].as_str().unwrap();
        let source = parse_account_source(account["source"].as_str().unwrap()).unwrap();
        assert_eq!(resolver.resolve(&source), meta.pubkey, "{what}.{name}");
        assert_eq!(account["signer"].as_bool().unwrap_or(false), meta.is_signer, "{what}.{name}");
        assert_eq!(account["writable"].as_bool().unwrap_or(false), meta.is_writable, "{what}.{name}");
    }
}

#[test]
fn the_init_accounts_are_exactly_the_accounts_the_program_takes() {
    let state = Keypair::new().pubkey();
    let mints = [(Pubkey::new_unique(), TOKEN), (Pubkey::new_unique(), TOKEN_2022)];
    let resolver = Resolver {
        state,
        wallet: Pubkey::new_unique(),
        market: None,
        inputs: HashMap::from([("mint_0", mints[0].0), ("mint_1", mints[1].0)]),
        token_programs: HashMap::from(mints),
        args: HashMap::new(),
    };
    let accounts = metadata()["init"]["accounts"].as_array().unwrap().clone();
    assert_accounts_are("init", &accounts, &init_accounts(&state, mints), &resolver);
}

fn action(name: &str) -> Value {
    metadata()["aviary_actions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["name"] == name)
        .unwrap_or_else(|| panic!("no action {name}"))
        .clone()
}

/// Checks a metadata action against the program's instruction `expected`: `values` encode, in
/// the action's argument order, exactly the instruction's data after Anchor's discriminator
/// for its name, and the accounts resolve to exactly the instruction's.
fn assert_action_is(name: &str, values: &[Value], expected: &Instruction, resolver: &mut Resolver) {
    let action = action(name);
    // Anchor's default discriminator, so the metadata needs none of its own.
    assert!(action.get("discriminator").is_none(), "{name}");
    assert_eq!(&expected.data[..8], discriminator(&format!("global:{name}")), "{name}");
    let args = action["args"].as_array().cloned().unwrap_or_default();
    assert_eq!(args.len(), values.len(), "{name}: one value per argument");
    let mut data = expected.data[..8].to_vec();
    for (arg, value) in args.iter().zip(values) {
        let encoded = encode_arg(arg["type"].as_str().unwrap(), value);
        resolver.args.insert(arg["name"].as_str().unwrap().to_string(), encoded.clone());
        data.extend(encoded);
    }
    assert_eq!(data, expected.data, "{name}");
    assert_accounts_are(name, action["accounts"].as_array().unwrap(), &expected.accounts, resolver);
}

/// A market on fresh mints, the money at index 0, so a mixed-up index would show.
fn market(env: &mut Env) -> (Market, Keypair) {
    let mints = env.two_mints();
    let seeder = env.funded_wallet(&mints, 10_000_000_000_000);
    let params = InitParams {
        token_index: 1,
        ..open_params(&seeder.pubkey())
    };
    (env.create_market(mints, params).unwrap(), seeder)
}

fn resolver_for<'a>(market: &'a Market, wallet: Pubkey) -> Resolver<'a> {
    Resolver {
        state: market.state,
        wallet,
        market: Some(market),
        inputs: HashMap::new(),
        token_programs: HashMap::from([
            (market.mints[0], market.token_programs[0]),
            (market.mints[1], market.token_programs[1]),
        ]),
        args: HashMap::new(),
    }
}

#[test]
fn the_seed_action_is_exactly_the_programs_seed() {
    let seed = action("seed");
    assert_eq!(seed["kind"], "add_liquidity");
    let args = seed["args"].as_array().unwrap();
    assert_eq!(args[0]["decimals_of"], "mint:0");
    assert_eq!(args[1]["decimals_of"], "mint:1");

    let mut env = Env::new();
    let (market, seeder) = market(&mut env);
    let amounts = [123_456_789, 987_654_321];
    let terms = terms_hash(&market);
    let expected = seed_instruction(&market, &seeder.pubkey(), amounts, terms);
    // The hash of the terms is 32 bytes, which the metadata writes in base58 as a key.
    let values = [
        Value::from(amounts[0]),
        Value::from(amounts[1]),
        key(&Pubkey::new_from_array(terms)),
    ];
    assert_action_is("seed", &values, &expected, &mut resolver_for(&market, seeder.pubkey()));
}

// @only fixed-price-sale
#[test]
fn the_settle_action_is_exactly_the_programs_settle() {
    assert_eq!(action("settle")["kind"], "claim");
    let mut env = Env::new();
    let (market, _) = market(&mut env);
    let caller = Pubkey::new_unique();
    // Each side on its own, by its mint index.
    for side in 0..2u8 {
        let expected = settle_instruction(&caller, &market, side);
        let mut resolver = resolver_for(&market, caller);
        // The inputs its description says to read from the market state: mint 1 is the token
        // sold here, so the seeder is owner 1 and the proceeds owner owner 0.
        resolver.inputs.insert("owner_0", market.params.proceeds_owner);
        resolver.inputs.insert("owner_1", market.params.seeder);
        assert_action_is("settle", &[Value::from(side)], &expected, &mut resolver);
    }
}
// @end

// @only allowlisted
#[test]
fn the_list_actions_are_exactly_the_programs_allow_and_disallow() {
    let mut env = Env::new();
    let (market, authority) = market(&mut env);
    let wallet = Pubkey::new_unique();
    for name in ["allow", "disallow"] {
        let expected = list_instruction(name, &market, &authority.pubkey(), &wallet);
        assert_action_is(name, &[key(&wallet)], &expected, &mut resolver_for(&market, authority.pubkey()));
    }
}
// @end
