//! The committed Anchor IDL (`idl/buy_wall_amm.json`, built by `scripts/build-idl.sh`)
//! against the program, its metadata and the spec's byte offset table, so none drifts from
//! the others: the metadata links the IDL and the TypeScript client is generated from it
//! (docs/agents/build-tickets.md, "A change to a program's instructions, accounts or
//! arguments changes its strategy metadata, its generated client and its demo script in the
//! same PR").

mod common;

use anchor_lang::Discriminator;
use buy_wall_amm::events::{
    CapLowered, Claimed, FeesSwept, MarketCreated, MarketSeeded, RecipientChanged, RewardsPaid,
    RewardsStreamed, Settled, Staked, StakingOpened, Trimmed, Unstaked, WallPlaced,
};
use buy_wall_amm::state::MarketState;
use common::*;
use pipeline_client::interface::discriminator;
use serde_json::Value;

const SPEC: &str = include_str!("../../../docs/spec/pool4-for-solana.md");

fn read_json(file: &str) -> Value {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(file);
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn idl() -> Value {
    read_json("idl/buy_wall_amm.json")
}

fn bytes(value: &Value) -> Vec<u8> {
    value
        .as_array()
        .unwrap()
        .iter()
        .map(|b| b.as_u64().unwrap() as u8)
        .collect()
}

fn named<'a>(list: &'a Value, name: &str) -> &'a Value {
    list.as_array()
        .unwrap()
        .iter()
        .find(|item| item["name"] == name)
        .unwrap_or_else(|| panic!("the IDL has no {name}"))
}

fn names(list: &Value) -> Vec<String> {
    list.as_array()
        .unwrap()
        .iter()
        .map(|item| item["name"].as_str().unwrap().to_string())
        .collect()
}

/// The size of a field type of the zero-copy market state.
fn size_of(ty: &Value) -> usize {
    match ty {
        Value::String(name) => match name.as_str() {
            "u8" => 1,
            "pubkey" => 32,
            other => panic!("unexpected type {other}: every integer is a byte array"),
        },
        Value::Object(map) if map.contains_key("array") => {
            let array = map["array"].as_array().unwrap();
            size_of(&array[0]) * array[1].as_u64().unwrap() as usize
        }
        other => panic!("unexpected type {other}"),
    }
}

/// The spec's byte offset table: (field, offset).
fn spec_offsets() -> Vec<(String, usize)> {
    let section = SPEC.split("### Byte offsets").nth(1).unwrap();
    let section = section.split("\n#").next().unwrap();
    section
        .lines()
        .filter(|line| line.starts_with("| `"))
        .map(|line| {
            let cells: Vec<&str> = line.trim_matches('|').split('|').map(str::trim).collect();
            (
                cells[0].trim_matches('`').to_string(),
                cells[1].parse().unwrap(),
            )
        })
        .collect()
}

#[test]
fn the_idl_names_the_release_it_was_built_from() {
    // The crate's version, as the security.txt's `source_release` is (tests/security_txt.rs),
    // so a release that forgets to rebuild the IDL fails here.
    assert_eq!(idl()["metadata"]["version"], env!("CARGO_PKG_VERSION"));
}

#[test]
fn the_idl_is_this_programs() {
    assert_eq!(idl()["address"], strategy_id().to_string());
}

#[test]
fn its_instructions_are_pipelines_and_the_custom_actions_with_their_discriminators() {
    let idl = idl();
    let expected = [
        ("pipeline_init_market", discriminator::INIT_MARKET),
        ("pipeline_market_info", discriminator::MARKET_INFO),
        ("pipeline_quote", discriminator::QUOTE),
        ("pipeline_resolve_accounts", discriminator::RESOLVE_ACCOUNTS),
        ("pipeline_swap", discriminator::SWAP),
        ("seed", pipeline_client::instruction_discriminator("seed")),
        ("pipeline_seed_liquidity", discriminator::SEED_LIQUIDITY),
        ("pipeline_check_seed", discriminator::CHECK_SEED),
        (
            "place_wall",
            pipeline_client::instruction_discriminator("place_wall"),
        ),
        (
            "settle",
            pipeline_client::instruction_discriminator("settle"),
        ),
        (
            "pay_rewards",
            pipeline_client::instruction_discriminator("pay_rewards"),
        ),
        (
            "sweep_fees",
            pipeline_client::instruction_discriminator("sweep_fees"),
        ),
        (
            "set_fee_recipient",
            pipeline_client::instruction_discriminator("set_fee_recipient"),
        ),
        (
            "set_rewards_recipient",
            pipeline_client::instruction_discriminator("set_rewards_recipient"),
        ),
        (
            "open_staking",
            pipeline_client::instruction_discriminator("open_staking"),
        ),
        ("stake", pipeline_client::instruction_discriminator("stake")),
        ("claim", pipeline_client::instruction_discriminator("claim")),
        (
            "unstake",
            pipeline_client::instruction_discriminator("unstake"),
        ),
        (
            "stream_rewards",
            pipeline_client::instruction_discriminator("stream_rewards"),
        ),
    ];
    assert_eq!(
        idl["instructions"].as_array().unwrap().len(),
        expected.len()
    );
    for (name, discriminator) in expected {
        let instruction = named(&idl["instructions"], name);
        assert_eq!(
            bytes(&instruction["discriminator"]),
            discriminator,
            "{name}"
        );
    }
}

#[test]
fn its_init_and_seed_accounts_and_arguments_are_the_metadatas() {
    let idl = idl();
    let metadata = read_json("metadata.json");

    // `pipeline_init_market`: the router's four fixed accounts, then the metadata's.
    let init = named(&idl["instructions"], "pipeline_init_market");
    let accounts = names(&init["accounts"]);
    assert_eq!(
        accounts[..4],
        ["market_signer", "market_state", "payer", "system_program"]
    );
    assert_eq!(accounts[4..], names(&metadata["init"]["accounts"])[..]);
    // Its `data` is the Borsh encoding of `InitParams`, whose fields are the metadata's
    // `init.args`, in order.
    let params = named(&idl["types"], "InitParams");
    assert_eq!(
        names(&params["type"]["fields"]),
        names(&metadata["init"]["args"])
    );

    // `seed`: the metadata's accounts and arguments, in order.
    let seed = named(&idl["instructions"], "seed");
    let action = named(&metadata["aviary_actions"], "seed");
    assert_eq!(names(&seed["accounts"]), names(&action["accounts"]));
    assert_eq!(names(&seed["args"]), names(&action["args"]));

    // `place_wall`: the metadata's accounts, and no arguments.
    let place_wall = named(&idl["instructions"], "place_wall");
    let action = named(&metadata["aviary_actions"], "place_wall");
    assert_eq!(names(&place_wall["accounts"]), names(&action["accounts"]));
    assert!(names(&place_wall["args"]).is_empty() && names(&action["args"]).is_empty());

    // The payouts and the handovers: the metadata's accounts and arguments, in order.
    for name in [
        "settle",
        "pay_rewards",
        "sweep_fees",
        "set_fee_recipient",
        "set_rewards_recipient",
        "open_staking",
        "stake",
        "claim",
        "unstake",
        "stream_rewards",
    ] {
        let instruction = named(&idl["instructions"], name);
        let action = named(&metadata["aviary_actions"], name);
        assert_eq!(
            names(&instruction["accounts"]),
            names(&action["accounts"]),
            "{name}"
        );
        assert_eq!(
            names(&instruction["args"]),
            names(&action["args"]),
            "{name}"
        );
    }
}

#[test]
fn its_seed_liquidity_accounts_are_pipelines_then_the_metadatas() {
    let idl = idl();
    let metadata = read_json("metadata.json");
    let seed = named(&idl["instructions"], "pipeline_seed_liquidity");
    let accounts = names(&seed["accounts"]);
    // Pipeline's five fixed accounts (`seed_accounts`), then mint, escrow and token program
    // for the token and for wrapped SOL, then the metadata's `seed_liquidity` accounts.
    assert_eq!(
        accounts[..11],
        [
            "seeder",
            "market_state",
            "payer",
            "system_program",
            "lp_recipient",
            "token_mint",
            "token_escrow",
            "token_program",
            "wsol_mint",
            "sol_escrow",
            "sol_token_program",
        ]
    );
    assert_eq!(
        accounts[11..],
        names(&metadata["seed_liquidity"]["accounts"])[..]
    );
    // One argument, Pipeline's `SeedRequest`, whose `data` is the metadata's form.
    assert_eq!(names(&seed["args"]), ["request"]);
    let request = named(&idl["types"], "SeedRequest");
    assert_eq!(names(&request["type"]["fields"]), ["amounts", "data"]);
    assert_eq!(metadata["seed_liquidity"]["idl_type"], "InitParams");
}

#[test]
fn its_check_seed_accounts_are_pipelines_and_read_only() {
    use pipeline_client::interface::check_seed_accounts as fixed;
    let idl = idl();
    let check = named(&idl["instructions"], "pipeline_check_seed");
    let accounts = check["accounts"].as_array().unwrap();
    let names: Vec<&str> = accounts
        .iter()
        .map(|a| a["name"].as_str().unwrap())
        .collect();
    // Pipeline's four fixed accounts (`check_seed_accounts`), and nothing of its own.
    assert_eq!(names.len(), fixed::LEN);
    for (index, name) in [
        (fixed::MINT_0, "mint_0"),
        (fixed::TOKEN_PROGRAM_0, "token_program_0"),
        (fixed::MINT_1, "mint_1"),
        (fixed::TOKEN_PROGRAM_1, "token_program_1"),
    ] {
        assert_eq!(names[index], name);
    }
    for account in accounts {
        assert!(account.get("writable").is_none() && account.get("signer").is_none());
    }
    // Its argument is the `SeedRequest` `pipeline_seed_liquidity` takes.
    let seed = named(&idl["instructions"], "pipeline_seed_liquidity");
    assert_eq!(check["args"], seed["args"]);
}

#[test]
fn its_market_state_has_the_fixed_discriminator_and_the_specs_offsets() {
    let idl = idl();
    let account = named(&idl["accounts"], "MarketState");
    assert_eq!(bytes(&account["discriminator"]), MarketState::DISCRIMINATOR);
    assert_eq!(bytes(&account["discriminator"]), b"BWMARKET");
    let ty = named(&idl["types"], "MarketState");
    assert_eq!(ty["serialization"], "bytemuck");

    // Walk the IDL's fields from after the discriminator, naming them as the spec does.
    let mut offset = MarketState::DISCRIMINATOR.len();
    let mut idl_offsets = vec![("discriminator".to_string(), 0)];
    for field in ty["type"]["fields"].as_array().unwrap() {
        let name = field["name"].as_str().unwrap();
        let size = size_of(&field["type"]);
        match name {
            "volume" => {
                idl_offsets.push(("volume[0]".into(), offset));
                idl_offsets.push(("volume[1]".into(), offset + size / 2));
            }
            "reference" => idl_offsets.push(("ref".into(), offset)),
            _ => idl_offsets.push((name.to_string(), offset)),
        }
        offset += size;
    }
    assert_eq!(offset, buy_wall_amm::config::MARKET_STATE_SIZE);
    assert_eq!(idl_offsets, spec_offsets());
}

#[test]
fn its_events_and_errors_are_the_programs() {
    let idl = idl();
    let created = named(&idl["events"], "MarketCreated");
    assert_eq!(
        bytes(&created["discriminator"]),
        MarketCreated::DISCRIMINATOR
    );
    let seeded = named(&idl["events"], "MarketSeeded");
    assert_eq!(bytes(&seeded["discriminator"]), MarketSeeded::DISCRIMINATOR);
    // A swap that lowers the cap or trims emits one (the spec's "Custom actions and
    // metadata").
    let lowered = named(&idl["events"], "CapLowered");
    assert_eq!(bytes(&lowered["discriminator"]), CapLowered::DISCRIMINATOR);
    let trimmed = named(&idl["events"], "Trimmed");
    assert_eq!(bytes(&trimmed["discriminator"]), Trimmed::DISCRIMINATOR);
    // `place_wall` emits one.
    let placed = named(&idl["events"], "WallPlaced");
    assert_eq!(bytes(&placed["discriminator"]), WallPlaced::DISCRIMINATOR);
    // The payouts and the handovers emit one each.
    for (name, discriminator) in [
        ("Settled", Settled::DISCRIMINATOR),
        ("RewardsPaid", RewardsPaid::DISCRIMINATOR),
        ("FeesSwept", FeesSwept::DISCRIMINATOR),
        ("RecipientChanged", RecipientChanged::DISCRIMINATOR),
        // Staking's (docs/spec/pool4-for-solana.md, "Instructions" under "Staking").
        ("StakingOpened", StakingOpened::DISCRIMINATOR),
        ("Staked", Staked::DISCRIMINATOR),
        ("Claimed", Claimed::DISCRIMINATOR),
        ("Unstaked", Unstaked::DISCRIMINATOR),
        ("RewardsStreamed", RewardsStreamed::DISCRIMINATOR),
    ] {
        assert_eq!(
            bytes(&named(&idl["events"], name)["discriminator"]),
            discriminator
        );
    }
    assert_eq!(
        names(&idl["events"]),
        [
            "CapLowered",
            "Claimed",
            "FeesSwept",
            "MarketCreated",
            "MarketSeeded",
            "RecipientChanged",
            "RewardsPaid",
            "RewardsStreamed",
            "Settled",
            "Staked",
            "StakingOpened",
            "Trimmed",
            "Unstaked",
            "WallPlaced"
        ]
    );

    // Errors are numbered from 6000 in the enum's order, new ones only ever at the end.
    let errors = idl["errors"].as_array().unwrap();
    for (i, error) in errors.iter().enumerate() {
        assert_eq!(error["code"].as_u64().unwrap(), 6_000 + i as u64);
    }
    let last = errors.last().unwrap();
    assert_eq!(last["name"], "ContainedMintNotSeeded");
    let last_code: u32 = buy_wall_amm::errors::StrategyError::ContainedMintNotSeeded.into();
    assert_eq!(last["code"].as_u64().unwrap() as u32, last_code);
    // The four trading refusals follow `Overflow`, then the seed request's, then
    // `place_wall`'s, then the payouts' and handovers', then the live transfer hook's,
    // `place_wall`'s slot refusal and the handovers' refusals of `POOL4-52`, then staking's,
    // then `open_staking`'s refusal of a market with no reward budget left (review finding S006
    // of #326), then a contained token's refusal at graduation (#410), so every earlier error
    // keeps its number.
    let names: Vec<_> = errors.iter().map(|e| e["name"].as_str().unwrap()).collect();
    assert_eq!(
        names[names.len() - 26..],
        [
            "Overflow",
            "ZeroInput",
            "ZeroOutput",
            "NothingAfterFee",
            "PriceBoundReached",
            "BadSeedAmounts",
            "WallBelowThreshold",
            "NothingToSettle",
            "NothingOwed",
            "RecipientUnset",
            "BadFeeSlot",
            "NotRecipient",
            "NewRecipientRequired",
            "RecipientAccountNotTheirs",
            "TransferHookLive",
            "SwapThisSlot",
            "SameRecipient",
            "NotAWallet",
            "ZeroAmount",
            "MoreThanStaked",
            "NothingToClaim",
            "NoRewardShare",
            "RewardsAreStaked",
            "RewardsNotStaked",
            "NoRewardBudget",
            "ContainedMintNotSeeded"
        ]
    );
}

#[test]
fn it_publishes_the_constants_the_demo_reads() {
    // The demo reads these from the generated client rather than repeating them
    // (`POOL4-25`, `POOL4-30`, `POOL4-35`): the fee shares, and what its models of the cap,
    // the wall and the guard need.
    let idl = idl();
    let value = |name: &str| -> String {
        named(&idl["constants"], name)["value"]
            .as_str()
            .unwrap()
            .replace('_', "")
    };
    use buy_wall_amm::config::*;
    assert_eq!(value("DESIGNER_SHARE_BPS"), DESIGNER_SHARE_BPS.to_string());
    assert_eq!(value("SUITE_SHARE_BPS"), SUITE_SHARE_BPS.to_string());
    assert_eq!(
        value("DECAY_CREDIT_WINDOW"),
        DECAY_CREDIT_WINDOW.to_string()
    );
    assert_eq!(value("MIN_LIQUIDITY"), MIN_LIQUIDITY.to_string());
    assert_eq!(value("WALL_THRESHOLD"), WALL_THRESHOLD.to_string());
    assert_eq!(value("KEEPER_TIP_CAP"), KEEPER_TIP_CAP.to_string());
    assert_eq!(value("FLOOR_CRAWL_BPS"), FLOOR_CRAWL_BPS.to_string());
    assert_eq!(value("REF_STEP_BPS"), REF_STEP_BPS.to_string());
    assert_eq!(value("REF_STEP_WINDOW"), REF_STEP_WINDOW.to_string());
    // How long the stake pool streams each arrival over, which the demo and Aviary read
    // (`POOL4-63`).
    assert_eq!(value("STREAM_SECONDS"), STREAM_SECONDS.to_string());
    // The wallets fee slots 1 and 2 are paid to (`POOL4-40`).
    assert_eq!(value("SUITE_TREASURY"), SUITE_TREASURY.to_string());
    assert_eq!(value("DESIGNER_RECIPIENT"), DESIGNER_RECIPIENT.to_string());
    // The least SOL a seed brings, and a seeded market's layout version (#410).
    assert_eq!(value("MIN_SEED_LAMPORTS"), MIN_SEED_LAMPORTS.to_string());
    assert_eq!(
        value("SEEDED_MARKET_LAYOUT_VERSION"),
        buy_wall_amm::state::SEEDED_MARKET_LAYOUT_VERSION.to_string()
    );
}
