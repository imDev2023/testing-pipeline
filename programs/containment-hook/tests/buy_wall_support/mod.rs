//! Test setup for the containment hook on buy wall AMM home markets: the buy wall AMM's own
//! test support (`buy-wall-amm/tests/common`: the real Pipeline router and the buy wall AMM
//! in LiteSVM), with the hook added, so a buy wall market here is made exactly as the buy
//! wall AMM's own tests make one, and helpers for contained mints, `bind`, the launch,
//! trades and `unlock` (docs/spec/containment-hook.md, "Home markets on the buy wall AMM").
//!
//! Programs are loaded from files: build the buy wall AMM and the hook first
//! (`scripts/build-programs.sh`), and copy devnet's router (`scripts/fetch-router.sh`).

#![allow(dead_code)]

#[path = "../support/ceiling_table.rs"]
pub mod ceilings;
#[path = "../../../buy-wall-amm/tests/common/mod.rs"]
pub mod common;

use anchor_lang::{AccountDeserialize, InstructionData};
pub use common::*;
use containment_hook::{Config, HookError};
use pipeline_client::{self as client, pda, AccountMeta, Instruction, Pubkey, TradeMode};
use solana_keypair::Keypair;
use solana_signer::Signer;

/// A day, in seconds.
pub const DAY: i64 = 24 * 60 * 60;
/// The unlock goal the tests bind with: 1 SOL of fees, in lamports.
pub const GOAL: u64 = SOL;
/// The contained token's decimals.
pub const DECIMALS: u8 = 6;
/// What a launch mints and seeds.
pub const SUPPLY: u64 = 1_000_000_000_000_000;
pub const SEED_TOKENS: u64 = 800_000_000_000_000;
pub const SEED_LAMPORTS: u64 = 100 * SOL;

pub fn hook_id() -> Pubkey {
    Pubkey::new_from_array(containment_hook::ID.to_bytes())
}

pub fn hook_pda(seed: &[u8], mint: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[seed, mint.as_ref()], &hook_id()).0
}

pub fn config_pda(mint: &Pubkey) -> Pubkey {
    hook_pda(b"config", mint)
}

pub fn unlock_pda(mint: &Pubkey) -> Pubkey {
    hook_pda(b"unlock", mint)
}

/// The hook's compiled program, beside the buy wall AMM's.
pub fn hook_so() -> Vec<u8> {
    let dir = std::env::var("SBF_OUT_DIR")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|_| {
            std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../target/deploy")
        });
    let path = dir.join("containment_hook.so");
    std::fs::read(&path).unwrap_or_else(|e| {
        panic!(
            "{}: {e}. Build it first: cargo build-sbf --manifest-path programs/containment-hook/Cargo.toml",
            path.display()
        )
    })
}

/// A VM with the router, the buy wall AMM registered, and the hook deployed.
pub fn hook_env() -> Env {
    let mut env = Env::new();
    env.svm.add_program(hook_id(), &hook_so()).unwrap();
    env
}

/// A contained mint as the launch script creates it: Token-2022, the hook as its transfer
/// hook and its unlock PDA as hook authority, no freeze authority and the admin as mint
/// authority, which `bind` needs and a launch revokes before the seed. Its keypair is one
/// whose three hook PDAs all derive at the first bump, so no test's compute depends on a
/// bump search the mint's address decides (`tests/compute.rs` measures that cost on its own).
pub fn contained_mint(env: &mut Env) -> Pubkey {
    use spl_token_2022_interface::extension::{transfer_hook, ExtensionType};
    use spl_token_2022_interface::{instruction, state};
    let mint = loop {
        let mint = Keypair::new();
        let first_bump = |seed: &[u8]| {
            Pubkey::find_program_address(&[seed, mint.pubkey().as_ref()], &hook_id()).1 == u8::MAX
        };
        if [&b"config"[..], b"extra-account-metas", b"unlock"]
            .iter()
            .all(|seed| first_bump(seed))
        {
            break mint;
        }
    };
    let admin = env.admin.pubkey();
    let space =
        ExtensionType::try_calculate_account_len::<state::Mint>(&[ExtensionType::TransferHook])
            .unwrap();
    let instructions = vec![
        create_account(
            &admin,
            &mint.pubkey(),
            env.svm.minimum_balance_for_rent_exemption(space),
            space as u64,
            &TOKEN_2022,
        ),
        transfer_hook::instruction::initialize(
            &TOKEN_2022,
            &mint.pubkey(),
            Some(unlock_pda(&mint.pubkey())),
            Some(hook_id()),
        )
        .unwrap(),
        instruction::initialize_mint2(&TOKEN_2022, &mint.pubkey(), &admin, None, DECIMALS).unwrap(),
    ];
    env.send(&instructions, &[&mint]).unwrap();
    mint.pubkey()
}

/// IMD's launch values, as Aviary's create form pre-fills them, with `seeder` as the seeder.
pub fn params(seeder: Pubkey) -> buy_wall_amm::InitParams {
    launch_params(seeder)
}

/// `bind`'s arguments.
pub struct BindArgs {
    pub mint: Pubkey,
    pub market: Pubkey,
    pub market_state: Pubkey,
    pub quote_mint: Pubkey,
    pub unlock_goal: u64,
    pub unlock_deadline: i64,
}

impl BindArgs {
    /// A valid binding of `mint` to `market` with the goal [`GOAL`] and a deadline 30 days
    /// away.
    pub fn new(env: &Env, mint: Pubkey, market: &Market) -> Self {
        BindArgs {
            mint,
            market: market.market,
            market_state: market.market_state,
            quote_mint: WSOL,
            unlock_goal: GOAL,
            unlock_deadline: now(env) + 30 * DAY,
        }
    }
}

pub fn bind_instruction(env: &Env, args: &BindArgs) -> Instruction {
    let admin = env.admin.pubkey();
    let data = containment_hook::instruction::Bind {
        unlock_goal: args.unlock_goal,
        unlock_deadline: args.unlock_deadline,
    }
    .data();
    Instruction::new_with_bytes(
        hook_id(),
        &data,
        vec![
            AccountMeta::new_readonly(admin, true),
            AccountMeta::new(admin, true),
            AccountMeta::new_readonly(args.mint, false),
            AccountMeta::new(config_pda(&args.mint), false),
            AccountMeta::new(hook_pda(b"extra-account-metas", &args.mint), false),
            AccountMeta::new_readonly(unlock_pda(&args.mint), false),
            AccountMeta::new_readonly(args.market, false),
            AccountMeta::new_readonly(args.market_state, false),
            AccountMeta::new_readonly(args.quote_mint, false),
            AccountMeta::new_readonly(client::SYSTEM_PROGRAM_ID, false),
        ],
    )
}

pub fn bind(env: &mut Env, args: &BindArgs) -> Result<Vec<u8>, String> {
    let instruction = bind_instruction(env, args);
    env.send(&[instruction], &[])
}

pub fn now(env: &Env) -> i64 {
    env.svm
        .get_sysvar::<anchor_lang::prelude::Clock>()
        .unix_timestamp
}

pub fn config(env: &Env, mint: &Pubkey) -> Config {
    let data = env.svm.get_account(&config_pda(mint)).expect("config").data;
    Config::try_deserialize(&mut data.as_slice()).expect("a config")
}

/// Fails unless `result` is the hook refusing with `error`.
pub fn assert_hook_refused<T: std::fmt::Debug>(result: Result<T, String>, error: HookError) {
    let name = format!("{error:?}");
    let number = anchor_lang::error::ERROR_CODE_OFFSET + error as u32;
    match result {
        Ok(value) => panic!("expected the hook to refuse with {name}, but it passed: {value:?}"),
        Err(failure) => assert!(
            failure.contains(&format!("Custom({number})"))
                && failure.contains(&format!("Error Code: {name}.")),
            "expected the hook to refuse with {name} ({number}), got:\n{failure}"
        ),
    }
}

/// A contained mint and its buy wall home market, created through the router with both fee
/// accounts, not yet bound or seeded.
pub fn contained_market(env: &mut Env) -> (Pubkey, Market) {
    let seeder = env.admin.pubkey();
    contained_market_with(env, &params(seeder))
}

/// [`contained_market`] with other creation parameters; the admin must be their seeder. A
/// reward share above 0 goes to the market's own stake pool, whatever rewards recipient
/// `init` names, as `bind` requires of a buy wall home market (finding C001 of #374):
/// [`create_home_market`].
pub fn contained_market_with(env: &mut Env, init: &buy_wall_amm::InitParams) -> (Pubkey, Market) {
    let mint = contained_mint(env);
    let market = create_home_market(env, &market_state_keypair(), mint, init);
    (mint, market)
}

/// The stake pool of the buy wall market whose market state is `market_state`.
pub fn stake_pool_of(market_state: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[b"stake_pool", market_state.as_ref()], &strategy_id()).0
}

/// A market state keypair whose stake pool derives at the first bump, so no test's compute
/// depends on the bump search `bind` makes for it, which the market state's address decides,
/// as [`contained_mint`] picks its mint for the hook's own PDAs.
pub fn market_state_keypair() -> Keypair {
    loop {
        let market_state = Keypair::new();
        let address = market_state.pubkey();
        let seeds: &[&[u8]] = &[b"stake_pool", address.as_ref()];
        if Pubkey::find_program_address(seeds, &strategy_id()).1 == u8::MAX {
            return market_state;
        }
    }
}

/// `init` with the stake pool of the market at `market_state` as its rewards recipient when
/// its reward share is above 0, the one rewards recipient `bind` accepts for a buy wall home
/// market (`RewardShareNotStaked`, finding C001 of #374); with no reward share, as given.
pub fn staked_params(
    init: &buy_wall_amm::InitParams,
    market_state: &Pubkey,
) -> buy_wall_amm::InitParams {
    let mut init = init.clone();
    if init.reward_share_bps > 0 {
        init.rewards_recipient = stake_pool_of(market_state);
    }
    init
}

/// Creates a buy wall market of `mint` through the router at `market_state`, with both fee
/// accounts, from `init` exactly as given.
pub fn create_market_at(
    env: &mut Env,
    market_state: &Keypair,
    mint: Pubkey,
    init: &buy_wall_amm::InitParams,
) -> Result<Market, String> {
    let (market, create) =
        env.create_market_ix(market_state, mint, TOKEN_2022, borsh::to_vec(init).unwrap());
    let mut instructions = vec![create];
    instructions.extend(env.fee_account_ixs(&market));
    env.send(&instructions, &[market_state])?;
    Ok(market)
}

/// Creates a contained token's buy wall home market at `market_state` from `init`, its reward
/// share, if above 0, going to the market's own stake pool ([`staked_params`]), so `bind`
/// accepts it.
pub fn create_home_market(
    env: &mut Env,
    market_state: &Keypair,
    mint: Pubkey,
    init: &buy_wall_amm::InitParams,
) -> Market {
    let init = staked_params(init, &market_state.pubkey());
    create_market_at(env, market_state, mint, &init).unwrap()
}

/// A wallet's associated token account for the contained mint, created by the associated
/// token program, so it carries the immutable owner extension every buy needs.
pub fn contained_account(env: &mut Env, owner: &Pubkey, mint: &Pubkey) -> Pubkey {
    let create = client::wallet::create_associated_token_idempotent(
        &env.admin.pubkey(),
        owner,
        mint,
        &TOKEN_2022,
    );
    env.send(&[create], &[]).unwrap();
    pda::associated_token(owner, mint, &TOKEN_2022)
}

/// A launched contained token: its mint and its buy wall home market, bound and seeded.
pub struct Launched {
    pub mint: Pubkey,
    pub market: Market,
}

/// Launches a contained token on a buy wall home market as the launch script does: the mint,
/// the market with both fee accounts, `bind`, the supply minted to the seeder (minting never
/// calls the hook), the mint authority revoked, then the buy wall AMM's `seed` with the hook
/// accounts after its own.
pub fn launch(env: &mut Env, unlock_goal: u64, deadline_after: i64) -> Launched {
    let seeder = env.admin.pubkey();
    launch_with(env, &params(seeder), unlock_goal, deadline_after)
}

/// [`launch`] with other creation parameters; the admin must be their seeder.
pub fn launch_with(
    env: &mut Env,
    init: &buy_wall_amm::InitParams,
    unlock_goal: u64,
    deadline_after: i64,
) -> Launched {
    let (mint, market) = contained_market_with(env, init);
    let mut args = BindArgs::new(env, mint, &market);
    args.unlock_goal = unlock_goal;
    args.unlock_deadline = now(env) + deadline_after;
    bind(env, &args).unwrap();
    seed(env, &mint, &market).unwrap();
    Launched { mint, market }
}

/// Mints the supply to the admin, revokes the mint authority and seeds `market` from the
/// admin with the hook accounts after the seed's own.
pub fn seed(env: &mut Env, mint: &Pubkey, market: &Market) -> Result<Vec<u8>, String> {
    seed_with(env, mint, market, SEED_TOKENS, SEED_LAMPORTS)
}

/// [`seed`] with `tokens` of the supply and `lamports` of wrapped SOL.
pub fn seed_with(
    env: &mut Env,
    mint: &Pubkey,
    market: &Market,
    tokens: u64,
    lamports: u64,
) -> Result<Vec<u8>, String> {
    use spl_token_2022_interface::instruction::{mint_to, set_authority, AuthorityType};
    let admin = env.admin.pubkey();
    let holder = contained_account(env, &admin, mint);
    let mint_supply = mint_to(&TOKEN_2022, mint, &holder, &admin, &[], SUPPLY).unwrap();
    let revoke = set_authority(
        &TOKEN_2022,
        mint,
        None,
        AuthorityType::MintTokens,
        &admin,
        &[],
    )
    .unwrap();
    env.send(&[mint_supply, revoke], &[]).unwrap();
    write_token_account(&mut env.svm, &WSOL, &TOKEN, &admin, lamports).unwrap();
    // The hook accounts resolved from the validation account, or for a mint never bound,
    // which has none, the tail a caller would pass: the hook, its validation account and the
    // config, none of which exists yet.
    let hooks = if env
        .svm
        .get_account(&hook_pda(b"extra-account-metas", mint))
        .is_some()
    {
        env.hook_accounts(mint, holder, market.token_vault, admin)
    } else {
        vec![
            AccountMeta::new_readonly(hook_id(), false),
            AccountMeta::new_readonly(hook_pda(b"extra-account-metas", mint), false),
            AccountMeta::new_readonly(config_pda(mint), false),
        ]
    };
    let instruction = seed_ix(market, &admin, tokens, lamports, hooks);
    env.send(&[instruction], &[])
}

/// A trader holding `lamports` of wrapped SOL and an empty associated token account for the
/// contained mint.
pub fn trader(env: &mut Env, mint: &Pubkey, lamports: u64) -> Keypair {
    let wallet = Keypair::new();
    env.svm.airdrop(&wallet.pubkey(), SOL).unwrap();
    write_token_account(&mut env.svm, &WSOL, &TOKEN, &wallet.pubkey(), lamports).unwrap();
    contained_account(env, &wallet.pubkey(), mint);
    wallet
}

/// A buy of the contained token with `lamports` of wrapped SOL, through the router.
pub fn buy(env: &mut Env, launched: &Launched, trader: &Keypair, lamports: u64) -> u64 {
    env.swap(
        &launched.market,
        trader,
        (1, 0),
        TradeMode::ExactIn,
        lamports,
    )
    .unwrap()
    .received
}

/// A sell of `tokens` of the contained token for wrapped SOL, through the router.
pub fn sell(env: &mut Env, launched: &Launched, trader: &Keypair, tokens: u64) -> u64 {
    env.swap(&launched.market, trader, (0, 1), TradeMode::ExactIn, tokens)
        .unwrap()
        .received
}

/// A Token-2022 `transfer_checked` of the contained token from `owner`'s account to `to`'s,
/// with the hook accounts the transfer needs (none once the hook is cleared).
pub fn send_to_wallet(
    env: &mut Env,
    mint: &Pubkey,
    owner: &Keypair,
    to: &Pubkey,
    amount: u64,
) -> Result<Vec<u8>, String> {
    let source = pda::associated_token(&owner.pubkey(), mint, &TOKEN_2022);
    let destination = contained_account(env, to, mint);
    let mut instruction = spl_token_2022_interface::instruction::transfer_checked(
        &TOKEN_2022,
        &source,
        mint,
        &destination,
        &owner.pubkey(),
        &[],
        amount,
        DECIMALS,
    )
    .unwrap();
    instruction
        .accounts
        .extend(env.hook_accounts(mint, source, destination, owner.pubkey()));
    env.send(&[instruction], &[owner])
}

/// The hook's `unlock` of `mint`, on the market state its config records.
pub fn unlock_instruction(mint: &Pubkey, market_state: &Pubkey) -> Instruction {
    Instruction::new_with_bytes(
        hook_id(),
        &containment_hook::instruction::Unlock {}.data(),
        vec![
            AccountMeta::new(*mint, false),
            AccountMeta::new(config_pda(mint), false),
            AccountMeta::new_readonly(unlock_pda(mint), false),
            AccountMeta::new_readonly(*market_state, false),
            AccountMeta::new_readonly(TOKEN_2022, false),
        ],
    )
}

/// Sends `unlock` paid for and signed by `sender` alone: anyone may unlock.
pub fn unlock_by(
    env: &mut Env,
    launched: &Launched,
    sender: &Keypair,
) -> Result<Vec<String>, String> {
    env.svm.expire_blockhash();
    let tx = solana_transaction::Transaction::new_signed_with_payer(
        &[unlock_instruction(
            &launched.mint,
            &launched.market.market_state,
        )],
        Some(&sender.pubkey()),
        &[sender],
        env.svm.latest_blockhash(),
    );
    env.svm
        .send_transaction(tx)
        .map(|meta| meta.logs)
        .map_err(|failed| format!("{:?}\n{}", failed.err, failed.meta.logs.join("\n")))
}

/// A wallet with SOL for fees and nothing else to do with the token.
pub fn stranger(env: &mut Env) -> Keypair {
    let wallet = Keypair::new();
    env.svm.airdrop(&wallet.pubkey(), SOL).unwrap();
    wallet
}

/// Whether the mint's transfer hook is cleared for good: its authority and its program both
/// unset, all 64 bytes of the extension zero.
pub fn hook_cleared(env: &Env, mint: &Pubkey) -> bool {
    let data = env.svm.get_account(mint).unwrap().data;
    let hook = mint_rules::find_extension(&data, mint_rules::extension::TRANSFER_HOOK).unwrap();
    hook.iter().all(|&byte| byte == 0)
}

/// Rewrites the market state's bytes in place.
pub fn edit_market_state(env: &mut Env, market: &Market, edit: impl FnOnce(&mut [u8])) {
    let mut account = env.svm.get_account(&market.market_state).unwrap();
    edit(&mut account.data);
    env.svm.set_account(market.market_state, account).unwrap();
}

/// `fees_collected`'s offset in a buy wall market state (docs/spec/pool4-for-solana.md,
/// "Byte offsets").
pub const FEES_COLLECTED: usize = 261;

/// The compute units each invocation of the hook consumed, in order, from a transaction's
/// logs, and the call depth of each.
pub fn hook_runs(logs: &[String]) -> (Vec<u64>, Vec<u32>) {
    let consumed = format!("Program {} consumed ", hook_id());
    let invoked = format!("Program {} invoke [", hook_id());
    let costs = logs
        .iter()
        .filter_map(|line| line.strip_prefix(&consumed))
        .map(|rest| rest.split(' ').next().unwrap().parse().unwrap())
        .collect();
    let depths = logs
        .iter()
        .filter_map(|line| line.strip_prefix(&invoked))
        .map(|rest| rest.trim_end_matches(']').parse().unwrap())
        .collect();
    (costs, depths)
}
