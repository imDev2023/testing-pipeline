//! The containment hook under the invariant fuzzer on buy wall AMM home markets
//! (docs/spec/containment-hook.md, "Home markets on the buy wall AMM", "Invariants" and
//! "Compute ceilings"; docs/spec/README.md, "Test layers" 3 and 5): a second product for the
//! tax AMM's harness (`tax-amm/tests/common/fuzz/mod.rs`), beside the hook's product on tax
//! markets (`tests/support/fuzz.rs`), run on the buy wall AMM's own test support
//! (`buy-wall-amm/tests/common`, through `tests/buy_wall_support/mod.rs`).
//!
//! **Worlds**: a contained token launched on a buy wall home market as the launch does it
//! (the mint with this hook as its transfer hook and its unlock PDA as hook authority, the
//! market created through the router with both fee accounts, `bind` with an unlock goal in
//! lamports of fees and a deadline of the shape's choosing, the mint authority revoked, the
//! seed with the hook accounts), at any valid fee (0.25% to 3%), wall split, reward share, cap
//! floor and cap decay, a reward share above 0 going to its own stake pool, the one rewards
//! recipient `bind` accepts (finding C001 of #374), with staking opened or not; a shape may
//! first offer `bind` a market of the same parameters whose reward share goes to the rewards
//! wallet, which `bind` must refuse (`RewardShareNotStaked`). Around it: three traders holding
//! wrapped SOL, each of whom has bought some of the token through the router, a stranger and
//! the rewards wallet (which holds no role), each with an
//! associated token account for the token and one for wrapped SOL, the first four with a
//! second account of the token made at a keypair without the immutable owner extension, Pipeline's
//! treasury's account for the token, and copies of the config and the validation account at
//! other addresses. Every key the world creates but the mint's, the market state's and the
//! base VM's admin derives from the shape, so a printed sequence replays the same trades.
//!
//! **Steps**: router buys and sells with the hook accounts, and with them left out or
//! substituted; buys into a holder's second account; `transfer_checked` from any holder's
//! account to another wallet, a second account, the home vault, the fee account, the stake
//! vault or the treasury, with every tail; `SetAuthority(AccountOwner)` on a holder's account;
//! the keeper jobs `place_wall`, `settle`, `pay_rewards`, `sweep_fees` of every slot and the
//! router's `sweep_fees` of the token's fee account; `open_staking`, `stake`,
//! `stream_rewards` and `unstake`; `unlock` by anyone with the recorded market state or
//! another; `bind` again; `Execute` called directly; clock jumps, and the clock set around the
//! deadline. Every sequence ends with every holder selling all it holds.
//!
//! **Invariants**, after every step ([`invariants`]): the buy wall AMM's ledger invariants
//! ([`LEDGER_INVARIANTS`], from `buy-wall-amm/tests/common/ledgers.rs`, which the buy wall
//! AMM's own fuzzer shares, with value conservation and each quote equal to its swap first);
//! then the hook's five, under the names the tax market product gives them
//! ([`super::fuzzing::fuzz::INVARIANTS`]); then its hardening's three
//! ([`super::fuzzing::fuzz::HARDENING_INVARIANTS`]); then each step the spec judges is as it
//! says, staking refused while contained (`HOOK-60`) among them, and every invocation of the
//! hook stays under its compute ceiling.

use std::collections::{BTreeMap, BTreeSet};

use anchor_lang::{AccountDeserialize, Discriminator};
use buy_wall_amm::state::{MarketState, STATUS_OPEN};
use containment_hook::mint::TransferHook;
use containment_hook::state::{CONFIG_SEED, EXTRA_ACCOUNT_METAS_SEED, VALIDATION_DATA};
use containment_hook::Config;
use pipeline_client::interface::fees::amount_for_budget;
use pipeline_client::{self as client, pda, AccountMeta, Instruction, Pubkey, TradeMode};
use proptest::prelude::*;
use proptest::strategy::BoxedStrategy;
use solana_keypair::Keypair;
use solana_signer::Signer;

pub use crate::fuzzing::fuzz::{Expected, Tail};
pub use crate::fuzzing::harness::fuzz::tax::Size;
use crate::fuzzing::harness::fuzz::{Checked, Invariant, Product};

use crate::buy_wall_support::common::staking::{self, Staking};
use crate::buy_wall_support::common::{payouts, write_token_account};
use crate::buy_wall_support::*;

#[path = "../../../buy-wall-amm/tests/common/ledgers.rs"]
pub mod ledgers;

/// The buy wall AMM's ledger invariants as this product names them, in the order they run:
/// value conservation and each quote equal to its swap, then `ledgers.rs`'s, in its order.
pub const LEDGER_INVARIANTS: [&str; 8] = [
    "value_is_conserved",
    "each_quote_is_its_swap",
    "the_vaults_hold_their_ledgers",
    "lifetime_totals_never_fall",
    "the_parameters_never_change",
    "outside_a_swap_the_curve_and_counters_stand_still",
    "a_swap_moves_the_counters_and_ledgers_by_its_trades",
    "the_market_state_is_sound",
];

/// The two checks after the hardening's, as the tax market product ends.
pub const STEP_INVARIANTS: [&str; 2] = [
    "each_hook_step_is_the_specs",
    "hook_compute_stays_under_its_ceilings",
];

/// Sequences a plain `cargo test` runs, and the most steps in one. `PROPTEST_CASES` and
/// `FUZZ_STEPS` change them, as for the tax market product.
pub const DEFAULT_CASES: u32 = 3_000;
pub const DEFAULT_STEPS: usize = 50;

/// The traders, who hold wrapped SOL from the start; then the stranger and the rewards
/// wallet. The first [`SECOND_ACCOUNTS`] signers get a second account of the token.
const TRADERS: usize = 3;
const SECOND_ACCOUNTS: usize = 4;
/// What each trader holds of wrapped SOL when the world is built.
const TRADER_LAMPORTS: u64 = 1_000 * SOL;

/// The roles [`key`] derives keys for.
mod role {
    pub const TRADER: u8 = 0;
    pub const STRANGER: u8 = 1;
    pub const FEE_RECIPIENT: u8 = 2;
    pub const REWARDS_RECIPIENT: u8 = 3;
    pub const SECOND_ACCOUNT: u8 = 4;
    pub const COPY: u8 = 5;
    pub const KEEPER: u8 = 6;
    pub const PAYER: u8 = 7;
}

/// A key derived from the shape's `keys`, a role and an index, as the tax AMM's product
/// derives its own.
fn key(keys: u64, role: u8, index: usize) -> Keypair {
    let mut secret = [0u8; 32];
    secret[..8].copy_from_slice(&keys.to_le_bytes());
    secret[8] = role;
    secret[9] = index as u8;
    // Keeps this product's keys apart from the tax market product's for the same `keys`.
    secret[10] = 0xb0;
    secret[31] = 1;
    Keypair::new_from_array(secret)
}

/// The containment hook's product on buy wall home markets.
pub struct BuyWallHome;

/// A contained token's buy wall home market: its creation parameters, where its reward share
/// goes, and the unlock terms `bind` sets.
#[derive(Clone, Debug)]
pub struct BuyWallShape {
    pub fee_bps: u16,
    pub wall_split_bps: u16,
    pub reward_share_bps: u16,
    pub cap_floor_bps: u16,
    pub cap_decay_bps: u16,
    /// Staking opened at the launch; only with a reward share, which goes to the market's own
    /// stake pool.
    pub staked: bool,
    /// Before the launch, `bind` is offered a market of the same parameters whose reward share
    /// goes to the rewards wallet, and must refuse it (`RewardShareNotStaked`, finding C001 of
    /// #374); only with a reward share.
    pub wallet_offered: bool,
    /// In lamports of fees (`fees_collected`).
    pub unlock_goal: u64,
    /// The unlock deadline, in seconds after the binding.
    pub deadline_after: i64,
    pub keys: u64,
}

/// Where a transfer goes, or whose account `Execute` names as its destination.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Dest {
    /// A signer's associated token account, by index (modulo how many there are).
    Wallet(u8),
    /// One of the second accounts, by index (modulo how many there are).
    Second(u8),
    Vault,
    FeeAccount,
    StakeVault,
    Treasury,
}

/// The market state an `unlock` passes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Given {
    /// The one recorded at binding.
    Recorded,
    /// The router's `Market` account of the home market, not a market state at all.
    RouterMarket,
}

/// One thing anyone can do to a contained token or its buy wall home market. A printed
/// sequence pastes into a regression test under `use BwStep::*`, `Dest::*`, `Given::*`,
/// `Tail::*` and `Size::*` in its own scope, since the tax market product's steps share some
/// of these names.
#[derive(Clone, Debug)]
pub enum BwStep {
    /// A router swap of the token with every hook account: a buy with wrapped SOL, or a sell.
    Swap {
        wallet: u8,
        buy: bool,
        size: Size,
    },
    /// A router swap whose hook accounts are left out or substituted.
    TailedSwap {
        wallet: u8,
        buy: bool,
        size: Size,
        tail: Tail,
    },
    /// A router buy with every hook account, delivering into one of the second accounts.
    BuyIntoSecond {
        wallet: u8,
        account: u8,
        size: Size,
    },
    /// A signer sends the token from their associated token account, or from their second
    /// account when `second`, with `transfer_checked`.
    Transfer {
        from: u8,
        second: bool,
        to: Dest,
        size: Size,
        tail: Tail,
    },
    /// A holder hands its associated token account to another signer with Token-2022's
    /// `SetAuthority(AccountOwner)`.
    SetOwner {
        wallet: u8,
        to: u8,
    },
    /// `place_wall` by a fresh keeper or by a trader, in the clock's slot or the next.
    PlaceWall {
        by_trader: bool,
        next_slot: bool,
    },
    Settle,
    PayRewards,
    /// The buy wall AMM's `sweep_fees { slot }` of its wrapped SOL fees, to the slot's wallet.
    SweepFees {
        slot: u8,
    },
    /// The router's `sweep_fees` of the market's fee account for the token.
    SweepTokenFees {
        tail: Tail,
    },
    OpenStaking,
    /// `stake` from a signer's associated token account, with every hook account.
    Stake {
        wallet: u8,
        size: Size,
    },
    /// `stream_rewards`, with every hook account.
    StreamRewards,
    /// `unstake` of all a signer has staked, with every hook account.
    Unstake {
        wallet: u8,
    },
    /// `unlock`, sent and paid for by a signer.
    Unlock {
        caller: u8,
        state: Given,
    },
    /// `bind` again, by the launcher or by a signer.
    Bind {
        by: Option<u8>,
    },
    /// `Execute` called directly, as if `from` sent the token to `to`.
    Execute {
        from: u8,
        to: Dest,
    },
    /// The clock moved on.
    Warp {
        seconds: i64,
        slots: u64,
    },
    /// The clock set to the unlock deadline plus `offset` seconds, if that is later.
    ToDeadline {
        offset: i32,
    },
}

/// What a step tried.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BwAction {
    Start,
    Swap { buy: bool },
    TailedSwap,
    BuyIntoSecond,
    Transfer { to_inside: bool },
    SetOwner,
    PlaceWall,
    Settle,
    PayRewards,
    SweepFees,
    SweepTokenFees,
    OpenStaking,
    Stake,
    StreamRewards,
    Unstake,
    Unlock,
    Bind,
    Execute,
    Clock,
}

/// A router swap's quote beside what the swap did.
#[derive(Clone, Debug)]
pub struct Quoted {
    /// The strategy's `pipeline_quote`, its amount out, or why it was refused.
    pub quote: Result<u64, String>,
    /// What the swap delivered (the router's `received`), or why it was refused.
    pub swap: Result<u64, String>,
}

/// A router sale of the contained token that settled while it was contained: where
/// Pipeline's fee was taken.
#[derive(Clone, Copy, Debug)]
pub struct Sale {
    pub fee_mint: Pubkey,
    pub pipeline_fee: u64,
}

/// What a step did.
#[derive(Clone, Debug)]
pub struct BwOutcome {
    pub action: BwAction,
    /// What the spec says the step does, for a step whose outcome it fixes.
    pub expected: Option<Expected>,
    /// Success, or the error's name (the whole failure when it has none).
    pub result: Result<(), String>,
    /// Whether the step's transfer left out or substituted a hook account.
    pub broken_tail: bool,
    /// The swaps the step made, for the ledger invariants.
    pub trades: Vec<ledgers::Trade>,
    pub quoted: Option<Quoted>,
    pub sale: Option<Sale>,
    /// Lamports `sweep_fees` paid out of the market's fee ledgers.
    pub swept: u128,
    /// Whether a `place_wall` ran.
    pub placed: bool,
    /// Whether there was nothing to do, such as a sell of an empty account.
    pub skipped: bool,
    /// The compute each invocation of the hook took.
    pub hook_costs: Vec<(&'static str, u64)>,
}

impl BwOutcome {
    fn of(action: BwAction, expected: Option<Expected>, result: Result<(), String>) -> BwOutcome {
        BwOutcome {
            action,
            expected,
            result,
            broken_tail: false,
            trades: vec![],
            quoted: None,
            sale: None,
            swept: 0,
            placed: false,
            skipped: false,
            hook_costs: vec![],
        }
    }

    /// A step of `action` that had nothing to do.
    fn skip(action: BwAction) -> BwOutcome {
        BwOutcome {
            skipped: true,
            ..BwOutcome::of(action, None, Ok(()))
        }
    }

    /// Such as `Stake: TransferRefused`, for the run's tally.
    pub fn label(&self) -> String {
        let tail = if self.broken_tail {
            " (hook accounts broken)"
        } else {
            ""
        };
        match &self.result {
            Ok(()) if self.skipped => format!("{:?}: skipped", self.action),
            Ok(()) => format!("{:?}{tail}: settled", self.action),
            Err(name) => format!(
                "{:?}{tail}: {}",
                self.action,
                name.lines().next().unwrap_or_default()
            ),
        }
    }
}

/// A Token-2022 account of the contained mint, as Token-2022 reads it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TokenAccount {
    pub owner: Pubkey,
    pub amount: u64,
    /// Whether it carries the immutable owner extension.
    pub owner_fixed: bool,
}

impl TokenAccount {
    fn of(data: &[u8], mint: &Pubkey) -> Option<TokenAccount> {
        use spl_token_2022_interface::extension::immutable_owner::ImmutableOwner;
        use spl_token_2022_interface::extension::{BaseStateWithExtensions, StateWithExtensions};
        let state =
            StateWithExtensions::<spl_token_2022_interface::state::Account>::unpack(data).ok()?;
        (state.base.mint == *mint).then(|| TokenAccount {
            owner: state.base.owner,
            amount: state.base.amount,
            owner_fixed: state.get_extension::<ImmutableOwner>().is_ok(),
        })
    }
}

/// What the invariants compare before and after a step.
#[derive(Clone)]
pub struct BwSnapshot {
    pub state: MarketState,
    /// The market state's bytes.
    pub state_data: Vec<u8>,
    pub token_vault: u128,
    pub sol_vault: u128,
    pub config: Vec<u8>,
    pub validation: Vec<u8>,
    /// The mint's transfer hook fields.
    pub hook: Option<TransferHook>,
    /// What each of [`BuyWallWorld::accounts`] holds of the token, the vault and the fee
    /// account first.
    pub balances: Vec<u64>,
    pub clock: i64,
    pub slot: u64,
    /// The mint's supply.
    pub supply: u64,
    /// Every Token-2022 account of the token in the VM, by address.
    pub token_accounts: BTreeMap<Pubkey, TokenAccount>,
    /// What every SPL Token account of wrapped SOL in the VM holds, together.
    pub wsol_total: u128,
    /// Every account the hook program owns in the VM, with its data.
    pub hook_owned: Vec<(Pubkey, Vec<u8>)>,
}

impl std::fmt::Debug for BwSnapshot {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("BwSnapshot")
            .field("status", &self.state.status)
            .field("fees_collected", &self.state.fees_collected())
            .field("balances", &self.balances)
            .field("hook", &self.hook)
            .field("clock", &self.clock)
            .field("supply", &self.supply)
            .finish_non_exhaustive()
    }
}

impl BwSnapshot {
    /// Whether the token is contained: its mint still names a transfer hook program.
    pub fn contained(&self) -> bool {
        self.hook.is_some_and(|hook| hook.program.is_some())
    }

    pub fn config(&self) -> Config {
        Config::try_deserialize(&mut self.config.as_slice()).expect("a config")
    }
}

/// How many of [`BuyWallWorld::accounts`] are inside the home market: its vault for the token
/// and its fee account.
pub const INSIDE: usize = 2;

/// A contained token's buy wall world.
pub struct BuyWallWorld {
    pub env: Env,
    pub shape: BuyWallShape,
    pub mint: Pubkey,
    pub market: Market,
    pub staking: Staking,
    /// The traders, the stranger and the rewards wallet, in that order.
    signers: Vec<Keypair>,
    /// The second accounts of the token, the `k`th owned by the `k`th signer.
    pub second_accounts: Vec<Pubkey>,
    /// Pipeline's treasury's account for the token, where the router's `sweep_fees` pays.
    pub treasury: Pubkey,
    pub config: Pubkey,
    pub validation: Pubkey,
    pub config_copy: Pubkey,
    pub validation_copy: Pubkey,
    /// The config as `bind` wrote it.
    pub bound: Config,
    known: Vec<Pubkey>,
    /// Keepers made so far, so each gets a key of its own.
    keepers: usize,
    payers: usize,
    /// The most compute each hook instruction took.
    pub max_costs: BTreeMap<&'static str, u64>,
    /// How many steps did what, by [`BwOutcome::label`].
    pub tally: BTreeMap<String, u32>,
    /// A deliberate fault, for the tests that show an invariant catching it: the buy wall AMM
    /// served as a faulty build would serve it, refusing both the quote and the swap of a
    /// contained token's sale of more than this many units with [`SALE_FAULT`]. `None` in
    /// every fuzzed sequence.
    pub refuse_contained_sales_above: Option<u64>,
}

/// The tally's label for a router sale that settled while the token was contained, apart
/// from every sale's `Swap { buy: false }: settled`, so a run whose sales all came after the
/// unlock shows (C020 of #374).
pub const CONTAINED_SALE_SETTLED: &str = "Swap { buy: false } while contained: settled";

/// The refusal a [`BuyWallWorld::refuse_contained_sales_above`] fault gives, a name no build
/// of the buy wall AMM uses.
pub const SALE_FAULT: &str = "RefusesLargeContainedSales";

thread_local! {
    /// The buy wall AMM's base VM with the hook deployed, once per thread.
    static BASE: std::cell::RefCell<Option<Env>> = const { std::cell::RefCell::new(None) };
}

fn base_env() -> Env {
    BASE.with(|base| {
        let mut base = base.borrow_mut();
        let base = base.get_or_insert_with(hook_env);
        Env {
            svm: base.svm.clone(),
            admin: base.admin.insecure_clone(),
        }
    })
}

fn read_only(key: Pubkey) -> AccountMeta {
    AccountMeta::new_readonly(key, false)
}

/// A token account's balance, 0 when it does not exist.
fn balance_or_zero(env: &Env, account: &Pubkey) -> u64 {
    env.svm
        .get_account(account)
        .filter(|a| a.data.len() >= 72)
        .map_or(0, |a| {
            u64::from_le_bytes(a.data[64..72].try_into().unwrap())
        })
}

/// The router's treasury owner, from its config.
fn treasury_owner(env: &Env) -> Pubkey {
    client::decode_config(&env.svm.get_account(&pda::config()).expect("config").data)
        .unwrap()
        .treasury_owner
}

/// `mantissa × 10^exp` for `exp` in the range.
fn amount(exps: std::ops::RangeInclusive<u32>) -> impl Strategy<Value = u64> {
    (1u64..10, exps).prop_map(|(mantissa, exp)| mantissa * 10u64.pow(exp))
}

/// `size` of `reserve`, at most `holding`, as the tax AMM's product sizes its steps.
fn sized(size: Size, reserve: u128, holding: u64) -> u64 {
    let amount = match size {
        Size::Dust(units) => units as u64,
        Size::Part { mantissa, exp } => {
            let millionths = mantissa as u128 * 10u128.pow(exp as u32);
            (reserve * millionths / 1_000_000).clamp(1, u64::MAX as u128) as u64
        }
        Size::All => holding,
    };
    amount.min(holding)
}

/// The name of the error that refused a step: the hook's or the buy wall AMM's by Anchor's
/// log, Token-2022's by its `TokenError`; otherwise the whole failure.
fn refusal(failure: &str) -> String {
    if let Some(name) = failure
        .split("Error Code: ")
        .nth(1)
        .and_then(|rest| rest.split('.').next())
    {
        return name.to_string();
    }
    let prefix = format!("Program {TOKEN_2022} failed: custom program error: 0x");
    failure
        .lines()
        .find_map(|line| u32::from_str_radix(line.strip_prefix(&prefix)?.trim(), 16).ok())
        .and_then(|code| spl_token_2022_interface::error::TokenError::try_from(code).ok())
        .map_or_else(|| failure.to_string(), |error| format!("{error:?}"))
}

impl BuyWallWorld {
    pub fn new(shape: &BuyWallShape) -> Result<BuyWallWorld, String> {
        let mut env = base_env();
        let keys = shape.keys;
        let fee_recipient = key(keys, role::FEE_RECIPIENT, 0);
        let rewards = key(keys, role::REWARDS_RECIPIENT, 0);
        let seeder = env.admin.pubkey();
        // A reward share goes to the rewards wallet here, and to the market's own stake pool
        // in the market that is launched ([`create_home_market`]).
        let init = buy_wall_amm::InitParams {
            fee_bps: shape.fee_bps,
            wall_split_bps: shape.wall_split_bps,
            fee_recipient: fee_recipient.pubkey().to_bytes().into(),
            reward_share_bps: shape.reward_share_bps,
            rewards_recipient: if shape.reward_share_bps > 0 {
                rewards.pubkey()
            } else {
                Pubkey::default()
            },
            cap_floor_bps: shape.cap_floor_bps,
            cap_decay_bps: shape.cap_decay_bps,
            seeder: seeder.to_bytes().into(),
        };
        let mint = contained_mint(&mut env);
        if shape.wallet_offered {
            let offered = create_market_at(&mut env, &market_state_keypair(), mint, &init)?;
            let args = BindArgs::new(&env, mint, &offered);
            match bind(&mut env, &args) {
                Err(refused) if refusal(&refused) == "RewardShareNotStaked" => {}
                other => {
                    return Err(format!(
                        "bind of a market paying its reward share to a wallet: {other:?}"
                    ))
                }
            }
        }
        let market = create_home_market(&mut env, &market_state_keypair(), mint, &init);
        let mut args = BindArgs::new(&env, mint, &market);
        args.unlock_goal = shape.unlock_goal;
        args.unlock_deadline = now(&env) + shape.deadline_after;
        bind(&mut env, &args)?;
        seed(&mut env, &mint, &market)?;
        let staking = Staking::of(&market);
        if shape.staked {
            let admin = env.admin.pubkey();
            env.send(&[staking::open_staking_ix(&market, &admin)], &[])?;
        }

        let mut signers: Vec<Keypair> = (0..TRADERS).map(|k| key(keys, role::TRADER, k)).collect();
        signers.push(key(keys, role::STRANGER, 0));
        signers.push(rewards);
        for (k, signer) in signers.iter().enumerate() {
            env.svm.airdrop(&signer.pubkey(), SOL).unwrap();
            // Every signer has a wrapped SOL account a sale pays into; the traders' hold their
            // wrapped SOL.
            let lamports = if k < TRADERS { TRADER_LAMPORTS } else { 0 };
            write_token_account(&mut env.svm, &WSOL, &TOKEN, &signer.pubkey(), lamports).unwrap();
            contained_account(&mut env, &signer.pubkey(), &mint);
        }
        // Each trader starts holding some of the token, bought through the router, so a
        // sequence's sales, transfers and stakes have something to move from its first step.
        for trader in signers.iter().take(TRADERS) {
            env.swap(&market, trader, (1, 0), TradeMode::ExactIn, SOL)?;
        }
        let second_accounts = signers
            .iter()
            .take(SECOND_ACCOUNTS)
            .enumerate()
            .map(|(k, owner)| {
                second_account(
                    &mut env,
                    &key(keys, role::SECOND_ACCOUNT, k),
                    &owner.pubkey(),
                    &mint,
                )
            })
            .collect();
        let owner = treasury_owner(&env);
        let treasury = contained_account(&mut env, &owner, &mint);
        let (config, validation) = (config_pda(&mint), hook_pda(EXTRA_ACCOUNT_METAS_SEED, &mint));
        let copy = |env: &mut Env, of: Pubkey, index: usize| {
            let at = key(keys, role::COPY, index).pubkey();
            let account = env.svm.get_account(&of).expect("account to copy");
            env.svm.set_account(at, account).unwrap();
            at
        };
        let config_copy = copy(&mut env, config, 0);
        let validation_copy = copy(&mut env, validation, 1);
        let bound = crate::buy_wall_support::config(&env, &mint);
        let mut world = BuyWallWorld {
            env,
            shape: shape.clone(),
            mint,
            market,
            staking,
            signers,
            second_accounts,
            treasury,
            config,
            validation,
            config_copy,
            validation_copy,
            bound,
            known: vec![],
            keepers: 0,
            payers: 0,
            max_costs: BTreeMap::new(),
            tally: BTreeMap::new(),
            refuse_contained_sales_above: None,
        };
        world.known = world.list_accounts();
        Ok(world)
    }

    /// Every account of the token the world knows, each once: the vault and the fee account
    /// (the [`INSIDE`] ones), then every signer's associated token account, the second
    /// accounts, the stake vault and the treasury's.
    pub fn accounts(&self) -> &[Pubkey] {
        &self.known
    }

    fn list_accounts(&self) -> Vec<Pubkey> {
        let mut seen = BTreeSet::new();
        [self.market.token_vault, self.fee_account()]
            .into_iter()
            .chain(self.signers.iter().map(|s| self.ata(&s.pubkey())))
            .chain(self.second_accounts.iter().copied())
            .chain([self.staking.vault, self.treasury])
            .filter(|account| seen.insert(*account))
            .collect()
    }

    /// The traders, the stranger and the rewards wallet.
    pub fn signers(&self) -> &[Keypair] {
        &self.signers
    }

    fn signer(&self, index: u8) -> Keypair {
        self.signers[index as usize % self.signers.len()].insecure_clone()
    }

    pub fn ata(&self, owner: &Pubkey) -> Pubkey {
        pda::associated_token(owner, &self.mint, &TOKEN_2022)
    }

    /// The router's fee account for the token.
    pub fn fee_account(&self) -> Pubkey {
        pda::fee_account(&self.market.market, &self.mint, &TOKEN_2022)
    }

    fn target(&self, to: Dest) -> Pubkey {
        match to {
            Dest::Wallet(k) => self.ata(&self.signer(k).pubkey()),
            Dest::Second(k) => self.second_accounts[k as usize % self.second_accounts.len()],
            Dest::Vault => self.market.token_vault,
            Dest::FeeAccount => self.fee_account(),
            Dest::StakeVault => self.staking.vault,
            Dest::Treasury => self.treasury,
        }
    }

    /// The hook accounts `tail` describes.
    fn tail(&self, tail: Tail) -> Vec<AccountMeta> {
        let program = read_only(hook_id());
        let validation = read_only(self.validation);
        let config = read_only(self.config);
        match tail {
            Tail::Complete => vec![program, validation, config],
            Tail::Missing => vec![],
            Tail::ProgramOnly => vec![program],
            Tail::NoConfig => vec![program, validation],
            Tail::NoValidation => vec![program, config],
            Tail::OtherConfig => vec![program, validation, read_only(self.config_copy)],
            Tail::OtherValidation => vec![program, read_only(self.validation_copy), config],
        }
    }

    fn mint_hook(&self) -> Option<TransferHook> {
        let data = self.env.svm.get_account(&self.mint).expect("mint").data;
        containment_hook::mint::read_mint(&data)
            .expect("a mint")
            .transfer_hook
    }

    fn contained_now(&self) -> bool {
        self.mint_hook().is_some_and(|hook| hook.program.is_some())
    }

    fn state(&self) -> MarketState {
        self.env.state(&self.market)
    }

    fn balance(&self, account: &Pubkey) -> u64 {
        balance_or_zero(&self.env, account)
    }

    fn now(&self) -> i64 {
        now(&self.env)
    }

    /// A fresh wallet with SOL to pay for what it sends.
    fn payer(&mut self) -> Keypair {
        self.payers += 1;
        let payer = key(self.shape.keys, role::PAYER, self.payers);
        self.env.svm.airdrop(&payer.pubkey(), SOL).unwrap();
        payer
    }

    /// The router's exact-in swap of `amount` by `owner` from their associated token accounts,
    /// with `tail` as the token's hook accounts (after the strategy's accounts on a buy, as
    /// the router's input hook accounts on a sell), into `output_to` or the owner's account.
    fn router_swap(
        &self,
        owner: &Pubkey,
        buy: bool,
        amount: u64,
        tail: Vec<AccountMeta>,
        output_to: Option<Pubkey>,
    ) -> Instruction {
        let market = &self.market;
        let (input, output) = if buy { (1, 0) } else { (0, 1) };
        let account = |i: usize| {
            pda::associated_token(owner, &market.mints()[i], &market.token_programs()[i])
        };
        let mut strategy_accounts = market.strategy_accounts(output);
        let mut input_hook_accounts = vec![];
        if buy {
            strategy_accounts.extend(tail);
        } else {
            input_hook_accounts = tail;
        }
        let accounts = client::SwapAccounts {
            trader: *owner,
            strategy_program: strategy_id(),
            market_state: market.market_state,
            trader_input: account(input),
            trader_output: output_to.unwrap_or_else(|| account(output)),
            input_vault: market.vaults()[input],
            input_mint: market.mints()[input],
            output_mint: market.mints()[output],
            input_token_program: market.token_programs()[input],
            output_token_program: market.token_programs()[output],
            integrator_fee_account: None,
            strategy_accounts,
            input_hook_accounts,
        };
        let args = client::SwapArgs {
            mode: TradeMode::ExactIn,
            amount_in: amount,
            amount_out: 0,
            min_amount_out: 0,
            integrator_fee_bps: 0,
            input_hook_accounts: 0,
            extra: vec![],
        };
        client::swap(&accounts, &args)
    }

    /// What `trader` can put into a trade of the given side, and the reserve its size is a
    /// part of: wrapped SOL for a buy, Pipeline's fee on top, or the token for a sell.
    fn budget(&self, trader: &Pubkey, buy: bool) -> (u64, u128) {
        if buy {
            let held = self.balance(&pda::associated_token(trader, &WSOL, &TOKEN));
            let reserve = self.balance(&self.market.sol_vault) as u128;
            (amount_for_budget(held, 0), reserve.max(1_000_000))
        } else {
            let held = self.balance(&self.ata(trader));
            let reserve = self.balance(&self.market.token_vault) as u128;
            (held, reserve.max(1_000_000))
        }
    }

    /// The strategy's quote of an exact-in trade, its amount out, and the pricing function's
    /// fee and price on the market as it is.
    fn quote(&self, buy: bool, amount: u64) -> (Result<u64, String>, Option<(u64, u128)>) {
        let (input, output) = if buy { (1, 0) } else { (0, 1) };
        if !buy && self.sale_refused_by_fault(amount) {
            return (Err(SALE_FAULT.into()), None);
        }
        let quote = self
            .env
            .quote(
                &self.market,
                &trade(TradeMode::ExactIn, input, output, amount),
            )
            .map(|q| q.amount_out)
            .map_err(|failure| refusal(&failure));
        let priced = buy_wall_amm::pricing::quote(
            &self.state(),
            &buy_wall_amm::interface::TradeRequest {
                mode: buy_wall_amm::interface::TradeMode::ExactIn,
                input_index: input as u8,
                output_index: output as u8,
                amount,
                trader: None,
                extra: vec![],
            },
        )
        .ok()
        .map(|p| (p.fee, p.sqrt_price));
        (quote, priced)
    }

    /// Whether the deliberate fault, when set, refuses a sale of `amount` now.
    fn sale_refused_by_fault(&self, amount: u64) -> bool {
        self.refuse_contained_sales_above
            .is_some_and(|most| amount > most && self.contained_now())
    }

    fn snapshot(&self) -> BwSnapshot {
        use solana_account::ReadableAccount;
        let env = &self.env;
        let data = |address: &Pubkey| env.svm.get_account(address).expect("account").data;
        let (mut token_accounts, mut hook_owned, mut wsol_total) = (BTreeMap::new(), vec![], 0u128);
        for (address, account) in &env.svm.accounts_db().inner {
            if *account.owner() == TOKEN_2022 {
                if let Some(token) = TokenAccount::of(account.data(), &self.mint) {
                    token_accounts.insert(*address, token);
                }
            } else if *account.owner() == TOKEN {
                let d = account.data();
                if d.len() == 165 && d[..32] == WSOL.to_bytes() {
                    wsol_total += u64::from_le_bytes(d[64..72].try_into().unwrap()) as u128;
                }
            } else if *account.owner() == hook_id() {
                hook_owned.push((*address, account.data().to_vec()));
            }
        }
        hook_owned.sort();
        let mint = data(&self.mint);
        let clock: anchor_lang::prelude::Clock = env.svm.get_sysvar();
        BwSnapshot {
            state: self.state(),
            state_data: data(&self.market.market_state),
            token_vault: self.balance(&self.market.token_vault) as u128,
            sol_vault: self.balance(&self.market.sol_vault) as u128,
            config: data(&self.config),
            validation: data(&self.validation),
            hook: self.mint_hook(),
            balances: self.accounts().iter().map(|a| self.balance(a)).collect(),
            clock: clock.unix_timestamp,
            slot: clock.slot,
            supply: u64::from_le_bytes(mint[36..44].try_into().unwrap()),
            token_accounts,
            wsol_total,
            hook_owned,
        }
    }

    fn record(&mut self, costs: &[(&'static str, u64)]) {
        for &(name, cost) in costs {
            let max = self.max_costs.entry(name).or_default();
            *max = (*max).max(cost);
        }
    }

    fn apply(&mut self, step: &BwStep) -> BwOutcome {
        let outcome = self.step(step);
        *self.tally.entry(outcome.label()).or_default() += 1;
        if outcome.sale.is_some() {
            *self.tally.entry(CONTAINED_SALE_SETTLED.into()).or_default() += 1;
        }
        self.record(&outcome.hook_costs);
        outcome
    }

    /// Sends `instructions` paid for by the admin and signed by `signers`; the outcome's
    /// result, and the hook's compute in its logs under `name`.
    fn send(
        &mut self,
        instructions: &[Instruction],
        signers: &[&Keypair],
        name: &'static str,
    ) -> (Result<(), String>, Vec<(&'static str, u64)>) {
        match self.env.send_logged(instructions, signers) {
            Ok((_, logs)) => {
                let (costs, _) = hook_runs(&logs);
                (Ok(()), costs.into_iter().map(|c| (name, c)).collect())
            }
            Err(failure) => (Err(refusal(&failure)), vec![]),
        }
    }

    fn step(&mut self, step: &BwStep) -> BwOutcome {
        let contained = self.contained_now();
        match *step {
            BwStep::Swap { wallet, buy, size } => self.swap(wallet, buy, size),
            BwStep::TailedSwap {
                wallet,
                buy,
                size,
                tail,
            } => {
                // Once the token is unlocked integrators stop passing hook accounts, and a tail
                // left in is ignored: the swap is the buy wall AMM's own.
                if !contained {
                    return self.swap(wallet, buy, size);
                }
                let trader = self.signer(wallet);
                let (budget, reserve) = self.budget(&trader.pubkey(), buy);
                let amount = sized(size, reserve, budget);
                if amount == 0 {
                    return BwOutcome::skip(BwAction::TailedSwap);
                }
                let swap = self.router_swap(&trader.pubkey(), buy, amount, self.tail(tail), None);
                let (result, _) = self.send(&[swap], &[&trader], "execute");
                let mut outcome =
                    BwOutcome::of(BwAction::TailedSwap, Some(Expected::Refused), result);
                outcome.broken_tail = true;
                outcome
            }
            BwStep::BuyIntoSecond {
                wallet,
                account,
                size,
            } => {
                if !contained {
                    return BwOutcome::skip(BwAction::BuyIntoSecond);
                }
                let trader = self.signer(wallet);
                let (budget, reserve) = self.budget(&trader.pubkey(), true);
                let amount = sized(size, reserve, budget);
                if amount == 0 {
                    return BwOutcome::skip(BwAction::BuyIntoSecond);
                }
                let destination =
                    self.second_accounts[account as usize % self.second_accounts.len()];
                // A buy the buy wall AMM would settle pays out into an account whose owner can
                // change, which the hook refuses; any other is refused anyway.
                let expected = match self.quote(true, amount).0 {
                    Ok(_) => Expected::RefusedWith("DestinationOwnerCanChange"),
                    Err(_) => Expected::Refused,
                };
                let swap = self.router_swap(
                    &trader.pubkey(),
                    true,
                    amount,
                    self.tail(Tail::Complete),
                    Some(destination),
                );
                let (result, _) = self.send(&[swap], &[&trader], "execute");
                BwOutcome::of(BwAction::BuyIntoSecond, Some(expected), result)
            }
            BwStep::Transfer {
                from,
                second,
                to,
                size,
                tail,
            } => {
                let owner = self.signer(from);
                let index = from as usize % self.signers.len();
                let source = match self.second_accounts.get(index) {
                    Some(account) if second => *account,
                    _ => self.ata(&owner.pubkey()),
                };
                let holding = self.balance(&source);
                let amount = sized(size, holding as u128, holding);
                if amount == 0 {
                    return BwOutcome::skip(BwAction::Transfer { to_inside: false });
                }
                let destination = self.target(to);
                let to_inside = to == Dest::Vault || to == Dest::FeeAccount;
                let exists = self.env.svm.get_account(&destination).is_some();
                // Token-2022 completes a transfer from an account to itself before it calls
                // any hook, moving nothing.
                let moves = source != destination;
                let expected = if !exists {
                    Expected::Refused
                } else if !moves || !contained || (tail == Tail::Complete && to_inside) {
                    Expected::Settles
                } else if tail == Tail::Complete {
                    Expected::RefusedWith("TransferRefused")
                } else {
                    Expected::Refused
                };
                let mut instruction = spl_token_2022_interface::instruction::transfer_checked(
                    &TOKEN_2022,
                    &source,
                    &self.mint,
                    &destination,
                    &owner.pubkey(),
                    &[],
                    amount,
                    DECIMALS,
                )
                .unwrap();
                instruction.accounts.extend(self.tail(tail));
                let (result, costs) = self.send(&[instruction], &[&owner], "execute");
                let mut outcome =
                    BwOutcome::of(BwAction::Transfer { to_inside }, Some(expected), result);
                outcome.broken_tail = tail != Tail::Complete && moves;
                outcome.hook_costs = costs;
                outcome
            }
            BwStep::SetOwner { wallet, to } => {
                use spl_token_2022_interface::instruction::{set_authority, AuthorityType};
                let holder = self.signer(wallet);
                let instruction = set_authority(
                    &TOKEN_2022,
                    &self.ata(&holder.pubkey()),
                    Some(&self.signer(to).pubkey()),
                    AuthorityType::AccountOwner,
                    &holder.pubkey(),
                    &[],
                )
                .unwrap();
                let (result, _) = self.send(&[instruction], &[&holder], "execute");
                // Every associated token account carries the immutable owner extension.
                BwOutcome::of(
                    BwAction::SetOwner,
                    Some(Expected::RefusedWith("ImmutableOwner")),
                    result,
                )
            }
            BwStep::PlaceWall {
                by_trader,
                next_slot,
            } => {
                if next_slot {
                    let mut clock: solana_clock::Clock = self.env.svm.get_sysvar();
                    clock.slot += 1;
                    self.env.svm.set_sysvar(&clock);
                }
                let keeper = if by_trader {
                    self.signer(0)
                } else {
                    self.keepers += 1;
                    let keeper = key(self.shape.keys, role::KEEPER, self.keepers);
                    self.env.svm.airdrop(&keeper.pubkey(), SOL).unwrap();
                    write_token_account(&mut self.env.svm, &WSOL, &TOKEN, &keeper.pubkey(), 0)
                        .unwrap();
                    keeper
                };
                let result = self
                    .env
                    .place_wall(&self.market, &keeper)
                    .map(|_| ())
                    .map_err(|failure| refusal(&failure));
                let mut outcome = BwOutcome::of(BwAction::PlaceWall, None, result);
                outcome.placed = outcome.result.is_ok();
                outcome
            }
            BwStep::Settle => {
                let (result, _) = self.send(&[payouts::settle_ix(&self.market)], &[], "execute");
                BwOutcome::of(BwAction::Settle, None, result)
            }
            BwStep::PayRewards => {
                let state = self.state();
                let recipient = Pubkey::new_from_array(state.rewards_recipient.to_bytes());
                let account = self.ata(&recipient);
                // Out of the vault, which the hook allows, into the rewards recipient's
                // associated token account: the hook never refuses what the buy wall AMM's
                // own payouts allow. A reward share goes to the market's stake pool, which
                // `bind` requires (finding C001 of #374), so the buy wall AMM refuses every
                // payout of it, contained or not: the pool streams it instead.
                let expected = if recipient == self.staking.pool {
                    Expected::RefusedWith("RewardsAreStaked")
                } else if state.status != STATUS_OPEN {
                    Expected::Refused
                } else if state.owed().pay_rewards(&state.rewards_recipient).is_ok() {
                    Expected::Settles
                } else {
                    Expected::Refused
                };
                let hooks = self.env.hook_accounts(
                    &self.mint,
                    self.market.token_vault,
                    account,
                    self.market.vault_authority,
                );
                let payer = self.payer();
                let ix = payouts::pay_rewards_ix(&self.market, &payer.pubkey(), &recipient, hooks);
                let (result, costs) = self.send(&[ix], &[&payer], "execute");
                let mut outcome = BwOutcome::of(BwAction::PayRewards, Some(expected), result);
                outcome.hook_costs = costs;
                outcome
            }
            BwStep::SweepFees { slot } => {
                let state = self.state();
                let Ok(wallet) = buy_wall_amm::payouts::slot_wallet(slot, &state.fee_recipient)
                else {
                    return BwOutcome::skip(BwAction::SweepFees);
                };
                let wallet = Pubkey::new_from_array(wallet.to_bytes());
                if wallet == Pubkey::default() {
                    return BwOutcome::skip(BwAction::SweepFees);
                }
                let account = pda::associated_token(&wallet, &WSOL, &TOKEN);
                let held = self.balance(&account);
                let payer = self.payer();
                let ix = payouts::sweep_fees_ix(&self.market, &payer.pubkey(), &wallet, slot);
                let (result, _) = self.send(&[ix], &[&payer], "execute");
                let mut outcome = BwOutcome::of(BwAction::SweepFees, None, result);
                if outcome.result.is_ok() {
                    outcome.swept = (self.balance(&account) - held) as u128;
                }
                outcome
            }
            BwStep::SweepTokenFees { tail } => {
                if self.balance(&self.fee_account()) == 0 {
                    return BwOutcome::skip(BwAction::SweepTokenFees);
                }
                let expected = if !contained || tail == Tail::Complete {
                    Expected::Settles
                } else {
                    Expected::Refused
                };
                let sweep = client::sweep_fees(
                    &self.market.market,
                    &self.mint,
                    &TOKEN_2022,
                    &treasury_owner(&self.env),
                    self.tail(tail),
                );
                let (result, costs) = self.send(&[sweep], &[], "execute");
                let mut outcome = BwOutcome::of(BwAction::SweepTokenFees, Some(expected), result);
                outcome.broken_tail = tail != Tail::Complete;
                outcome.hook_costs = costs;
                outcome
            }
            BwStep::OpenStaking => {
                let payer = self.payer();
                let ix = staking::open_staking_ix(&self.market, &payer.pubkey());
                let (result, _) = self.send(&[ix], &[&payer], "execute");
                BwOutcome::of(BwAction::OpenStaking, None, result)
            }
            BwStep::Stake { wallet, size } => {
                let staker = self.signer(wallet);
                let source = self.ata(&staker.pubkey());
                let holding = self.balance(&source);
                let amount = sized(size, holding as u128, holding);
                if amount == 0 {
                    return BwOutcome::skip(BwAction::Stake);
                }
                // While contained, the stake vault is neither allowed account: the hook refuses
                // the stake (`HOOK-60`) once the buy wall AMM has let it reach the transfer.
                let pool_open = self.env.svm.get_account(&self.staking.pool).is_some()
                    && self.state().status == STATUS_OPEN;
                let expected = match (contained, pool_open) {
                    (true, true) => Some(Expected::RefusedWith("TransferRefused")),
                    (true, false) => Some(Expected::Refused),
                    (false, _) => None,
                };
                let mut ix = staking::stake_ix(&self.market, &staker.pubkey(), amount);
                ix.accounts.extend(self.env.hook_accounts(
                    &self.mint,
                    source,
                    self.staking.vault,
                    staker.pubkey(),
                ));
                let (result, costs) = self.send(&[ix], &[&staker], "execute");
                let mut outcome = BwOutcome::of(BwAction::Stake, expected, result);
                outcome.hook_costs = costs;
                outcome
            }
            BwStep::StreamRewards => {
                let state = self.state();
                let pool_key = self.staking.pool.to_bytes().into();
                let due = self.env.svm.get_account(&self.staking.pool).is_some()
                    && state.status == STATUS_OPEN
                    && state.rewards_recipient == pool_key
                    && state.owed().pay_rewards(&pool_key).is_ok();
                // While contained, the stake vault is a token account whose owner the hook
                // cannot know never changes: a stream that would move rewards is refused
                // (`HOOK-60`), and they wait as rewards owed.
                let expected = match (contained, due) {
                    (true, true) => Some(Expected::RefusedWith("DestinationOwnerCanChange")),
                    (true, false) => Some(Expected::Refused),
                    (false, _) => None,
                };
                let mut ix = staking::stream_rewards_ix(&self.market);
                ix.accounts.extend(self.env.hook_accounts(
                    &self.mint,
                    self.market.token_vault,
                    self.staking.vault,
                    self.market.vault_authority,
                ));
                let (result, costs) = self.send(&[ix], &[], "execute");
                let mut outcome = BwOutcome::of(BwAction::StreamRewards, expected, result);
                outcome.hook_costs = costs;
                outcome
            }
            BwStep::Unstake { wallet } => {
                let staker = self.signer(wallet);
                let Some(position) = self.env.stake_position(&self.market, &staker.pubkey()) else {
                    return BwOutcome::skip(BwAction::Unstake);
                };
                let staked = position.stake().staked;
                let mut ix = staking::unstake_ix(&self.market, &staker.pubkey(), staked);
                ix.accounts.extend(self.env.hook_accounts(
                    &self.mint,
                    self.staking.vault,
                    self.ata(&staker.pubkey()),
                    self.market.vault_authority,
                ));
                let (result, costs) = self.send(&[ix], &[&staker], "execute");
                let mut outcome = BwOutcome::of(BwAction::Unstake, None, result);
                outcome.hook_costs = costs;
                outcome
            }
            BwStep::Unlock { caller, state } => {
                let caller = self.signer(caller);
                let recorded = self.market.market_state;
                let market_state = match state {
                    Given::Recorded => recorded,
                    Given::RouterMarket => self.market.market,
                };
                let config = crate::buy_wall_support::config(&self.env, &self.mint);
                let due = self.state().fees_collected() >= config.unlock_goal as u128
                    || self.now() >= config.unlock_deadline;
                let expected = if config.unlocked_at.is_some() {
                    Expected::RefusedWith("AlreadyUnlocked")
                } else if market_state != recorded {
                    Expected::RefusedWith("WrongMarketState")
                } else if due {
                    Expected::Settles
                } else {
                    Expected::RefusedWith("UnlockNotDue")
                };
                self.env.svm.expire_blockhash();
                let tx = solana_transaction::Transaction::new_signed_with_payer(
                    &[unlock_instruction(&self.mint, &market_state)],
                    Some(&caller.pubkey()),
                    &[&caller],
                    self.env.svm.latest_blockhash(),
                );
                let (result, costs) = match self.env.svm.send_transaction(tx) {
                    Ok(meta) => (
                        Ok(()),
                        hook_runs(&meta.logs)
                            .0
                            .into_iter()
                            .map(|c| ("unlock", c))
                            .collect(),
                    ),
                    Err(failed) => (
                        Err(refusal(&format!(
                            "{:?}\n{}",
                            failed.err,
                            failed.meta.logs.join("\n")
                        ))),
                        vec![],
                    ),
                };
                let mut outcome = BwOutcome::of(BwAction::Unlock, Some(expected), result);
                outcome.hook_costs = costs;
                outcome
            }
            BwStep::Bind { by } => {
                let args = BindArgs::new(&self.env, self.mint, &self.market);
                let mut ix = bind_instruction(&self.env, &args);
                let signer = by.map(|k| self.signer(k));
                if let Some(signer) = &signer {
                    ix.accounts[0] = AccountMeta::new_readonly(signer.pubkey(), true);
                }
                let signers: Vec<&Keypair> = signer.iter().collect();
                let (result, _) = self.send(&[ix], &signers, "bind");
                BwOutcome::of(BwAction::Bind, Some(Expected::Refused), result)
            }
            BwStep::Execute { from, to } => {
                let owner = self.signer(from).pubkey();
                let mut data = containment_hook::state::EXECUTE_DISCRIMINATOR.to_vec();
                data.extend_from_slice(&1_000_000u64.to_le_bytes());
                let accounts = [
                    self.ata(&owner),
                    self.mint,
                    self.target(to),
                    owner,
                    self.validation,
                    self.config,
                ]
                .into_iter()
                .map(read_only)
                .collect();
                let ix = Instruction::new_with_bytes(hook_id(), &data, accounts);
                let (result, _) = self.send(&[ix], &[], "execute");
                BwOutcome::of(
                    BwAction::Execute,
                    Some(Expected::RefusedWith("NotTransferring")),
                    result,
                )
            }
            BwStep::Warp { seconds, slots } => {
                let mut clock: solana_clock::Clock = self.env.svm.get_sysvar();
                clock.slot += slots;
                clock.unix_timestamp += seconds;
                self.env.svm.set_sysvar(&clock);
                BwOutcome::of(BwAction::Clock, None, Ok(()))
            }
            BwStep::ToDeadline { offset } => {
                let at = self.bound.unlock_deadline + offset as i64;
                if at <= self.now() {
                    return BwOutcome::skip(BwAction::Clock);
                }
                let mut clock: solana_clock::Clock = self.env.svm.get_sysvar();
                clock.slot += 1;
                clock.unix_timestamp = at;
                self.env.svm.set_sysvar(&clock);
                BwOutcome::of(BwAction::Clock, None, Ok(()))
            }
        }
    }

    /// A router swap with every hook account, judged by the ledger invariants and against its
    /// quote.
    fn swap(&mut self, wallet: u8, buy: bool, size: Size) -> BwOutcome {
        let contained = self.contained_now();
        let trader = self.signer(wallet);
        let (budget, reserve) = self.budget(&trader.pubkey(), buy);
        let amount = sized(size, reserve, budget);
        if amount == 0 {
            return BwOutcome::skip(BwAction::Swap { buy });
        }
        let (quote, priced) = self.quote(buy, amount);
        let direction = if buy { (1, 0) } else { (0, 1) };
        if !buy && self.sale_refused_by_fault(amount) {
            let mut outcome = BwOutcome::of(BwAction::Swap { buy }, None, Err(SALE_FAULT.into()));
            outcome.quoted = Some(Quoted {
                quote,
                swap: Err(SALE_FAULT.into()),
            });
            return outcome;
        }
        let sent = self.env.swap_logged(
            &self.market,
            &trader,
            direction,
            TradeMode::ExactIn,
            amount,
            0,
        );
        let mut outcome = BwOutcome::of(BwAction::Swap { buy }, None, Ok(()));
        match sent {
            Ok((result, logs)) => {
                outcome.hook_costs = hook_runs(&logs)
                    .0
                    .into_iter()
                    .map(|c| ("execute", c))
                    .collect();
                if let Some((fee, sqrt_price)) = priced {
                    outcome.trades.push(ledgers::Trade {
                        buy,
                        amount_in: amount,
                        amount_out: result.received,
                        fee,
                        sqrt_price,
                    });
                }
                if contained && !buy {
                    outcome.sale = Some(Sale {
                        fee_mint: result.fee_mint,
                        pipeline_fee: result.pipeline_fee,
                    });
                }
                outcome.quoted = Some(Quoted {
                    quote,
                    swap: Ok(result.received),
                });
            }
            Err(failure) => {
                let why = refusal(&failure);
                outcome.result = Err(why.clone());
                outcome.quoted = Some(Quoted {
                    quote,
                    swap: Err(why),
                });
            }
        }
        outcome
    }

    /// A sale of `amount` by `seller` through the router with every hook account, in
    /// simulation: what it would deliver, or why it fails.
    fn simulate_sell(&self, seller: &Keypair, amount: u64) -> Result<u64, String> {
        if self.sale_refused_by_fault(amount) {
            return Err(SALE_FAULT.into());
        }
        let swap = self.router_swap(
            &seller.pubkey(),
            false,
            amount,
            self.tail(Tail::Complete),
            None,
        );
        let env = &self.env;
        let tx = solana_transaction::Transaction::new_signed_with_payer(
            &[swap],
            Some(&env.admin.pubkey()),
            &[&env.admin, seller],
            env.svm.latest_blockhash(),
        );
        let meta = env
            .svm
            .simulate_transaction(tx)
            .map_err(|failed| format!("{:?}\n{}", failed.err, failed.meta.logs.join("\n")))?
            .meta;
        borsh::from_slice::<client::SwapResult>(&meta.return_data.data)
            .map(|result| result.received)
            .map_err(|e| e.to_string())
    }
}

/// A Token-2022 account of `mint` for `owner` at `account`'s address rather than the
/// associated one, sized for the transfer hook account extension and without the immutable
/// owner extension: a holder's second account, whose owner can change.
fn second_account(env: &mut Env, account: &Keypair, owner: &Pubkey, mint: &Pubkey) -> Pubkey {
    use spl_token_2022_interface::extension::ExtensionType;
    let space =
        ExtensionType::try_calculate_account_len::<spl_token_2022_interface::state::Account>(&[
            ExtensionType::TransferHookAccount,
        ])
        .unwrap();
    let create = create_account(
        &env.admin.pubkey(),
        &account.pubkey(),
        env.svm.minimum_balance_for_rent_exemption(space),
        space as u64,
        &TOKEN_2022,
    );
    let initialize = spl_token_2022_interface::instruction::initialize_account3(
        &TOKEN_2022,
        &account.pubkey(),
        mint,
        owner,
    )
    .unwrap();
    env.send(&[create, initialize], &[account]).unwrap();
    account.pubkey()
}

fn size() -> impl Strategy<Value = Size> {
    prop_oneof![
        1 => (1..=1_000u16).prop_map(Size::Dust),
        6 => (1..10u8, 0..=6u8).prop_map(|(mantissa, exp)| Size::Part { mantissa, exp }),
        2 => Just(Size::All),
    ]
}

fn tail() -> impl Strategy<Value = Tail> {
    prop_oneof![6 => Just(Tail::Complete), 1 => broken_tail()]
}

fn broken_tail() -> impl Strategy<Value = Tail> {
    prop_oneof![
        Just(Tail::Missing),
        Just(Tail::ProgramOnly),
        Just(Tail::NoConfig),
        Just(Tail::NoValidation),
        Just(Tail::OtherConfig),
        Just(Tail::OtherValidation),
    ]
}

/// Mostly the traders, who hold wrapped SOL; now and then the stranger, the rewards wallet
/// or any signer.
fn wallet() -> impl Strategy<Value = u8> {
    prop_oneof![
        8 => 0..TRADERS as u8,
        2 => TRADERS as u8..TRADERS as u8 + 2,
        1 => any::<u8>(),
    ]
}

fn dest() -> impl Strategy<Value = Dest> {
    prop_oneof![
        3 => any::<u8>().prop_map(Dest::Wallet),
        2 => any::<u8>().prop_map(Dest::Second),
        2 => Just(Dest::Vault),
        1 => Just(Dest::FeeAccount),
        2 => Just(Dest::StakeVault),
        1 => Just(Dest::Treasury),
    ]
}

impl Product for BuyWallHome {
    type Shape = BuyWallShape;
    type World = BuyWallWorld;
    type Step = BwStep;
    type Snapshot = BwSnapshot;
    type Outcome = BwOutcome;

    fn shapes() -> BoxedStrategy<BuyWallShape> {
        use buy_wall_amm::config::{
            MAX_CAP_DECAY_BPS, MAX_FEE_BPS, MAX_REWARD_SHARE_BPS, MIN_CAP_FLOOR_BPS, MIN_FEE_BPS,
        };
        // Goals the sequence's own trades can reach (a thousandth of a SOL to a few SOL of
        // fees), and some it never can.
        let goal = prop_oneof![4 => amount(5..=9), 1 => amount(10..=13)];
        let deadline = prop_oneof![
            1 => 1..=3_600i64,
            1 => 1..=containment_hook::config::MAX_UNLOCK_DEADLINE_SECS,
        ];
        (
            (
                MIN_FEE_BPS..=MAX_FEE_BPS,
                prop_oneof![Just(0u16), Just(5_000), Just(10_000), 0..=10_000u16],
                prop_oneof![1 => Just(0u16), 4 => 1..=MAX_REWARD_SHARE_BPS],
                prop_oneof![Just(2_000u16), MIN_CAP_FLOOR_BPS..=10_000],
                prop_oneof![Just(2_000u16), 0..=MAX_CAP_DECAY_BPS],
            ),
            any::<bool>(),
            prop::bool::weighted(0.2),
            goal,
            deadline,
            any::<u64>(),
        )
            .prop_map(
                |(
                    (fee_bps, wall_split_bps, reward_share_bps, cap_floor_bps, cap_decay_bps),
                    staked,
                    wallet_offered,
                    unlock_goal,
                    deadline_after,
                    keys,
                )| {
                    // Staking needs a reward share (`NoRewardShare`), and with none there is no
                    // rewards recipient to offer.
                    let staked = staked && reward_share_bps > 0;
                    BuyWallShape {
                        fee_bps,
                        wall_split_bps,
                        reward_share_bps,
                        // `open_staking` refuses a market whose cap can fall no further
                        // (`NoRewardBudget`): a staked market's cap can.
                        cap_floor_bps: if staked {
                            cap_floor_bps.min(9_999)
                        } else {
                            cap_floor_bps
                        },
                        cap_decay_bps: if staked {
                            cap_decay_bps.max(1)
                        } else {
                            cap_decay_bps
                        },
                        staked,
                        wallet_offered: wallet_offered && reward_share_bps > 0,
                        unlock_goal,
                        deadline_after,
                        keys,
                    }
                },
            )
            .boxed()
    }

    fn steps() -> BoxedStrategy<BwStep> {
        prop_oneof![
            12 => (wallet(), any::<bool>(), size())
                .prop_map(|(wallet, buy, size)| BwStep::Swap { wallet, buy, size }),
            2 => (wallet(), any::<bool>(), size(), broken_tail())
                .prop_map(|(wallet, buy, size, tail)| BwStep::TailedSwap { wallet, buy, size, tail }),
            1 => (wallet(), any::<u8>(), size())
                .prop_map(|(wallet, account, size)| BwStep::BuyIntoSecond { wallet, account, size }),
            5 => (wallet(), prop::bool::weighted(0.2), dest(), size(), tail())
                .prop_map(|(from, second, to, size, tail)| BwStep::Transfer { from, second, to, size, tail }),
            1 => (wallet(), any::<u8>()).prop_map(|(wallet, to)| BwStep::SetOwner { wallet, to }),
            3 => (any::<bool>(), prop::bool::weighted(0.7))
                .prop_map(|(by_trader, next_slot)| BwStep::PlaceWall { by_trader, next_slot }),
            2 => Just(BwStep::Settle),
            2 => Just(BwStep::PayRewards),
            2 => (0..4u8).prop_map(|slot| BwStep::SweepFees { slot }),
            1 => tail().prop_map(|tail| BwStep::SweepTokenFees { tail }),
            1 => Just(BwStep::OpenStaking),
            2 => (wallet(), size()).prop_map(|(wallet, size)| BwStep::Stake { wallet, size }),
            2 => Just(BwStep::StreamRewards),
            1 => wallet().prop_map(|wallet| BwStep::Unstake { wallet }),
            3 => (any::<u8>(), prop_oneof![5 => Just(Given::Recorded), 1 => Just(Given::RouterMarket)])
                .prop_map(|(caller, state)| BwStep::Unlock { caller, state }),
            1 => prop::option::of(any::<u8>()).prop_map(|by| BwStep::Bind { by }),
            1 => (wallet(), dest()).prop_map(|(from, to)| BwStep::Execute { from, to }),
            2 => (prop_oneof![0..120i64, 120..86_400i64, 86_400..4 * 86_400i64], 0..1_000u64)
                .prop_map(|(seconds, slots)| BwStep::Warp { seconds, slots }),
            2 => prop_oneof![3 => -2..=2i32, 1 => -100_000..=100_000i32]
                .prop_map(|offset| BwStep::ToDeadline { offset }),
        ]
        .boxed()
    }

    fn world(shape: &BuyWallShape) -> Result<BuyWallWorld, String> {
        BuyWallWorld::new(shape)
    }

    fn snapshot(world: &BuyWallWorld) -> BwSnapshot {
        world.snapshot()
    }

    fn apply(world: &mut BuyWallWorld, step: &BwStep) -> BwOutcome {
        world.apply(step)
    }

    fn start(_world: &BuyWallWorld) -> BwOutcome {
        BwOutcome::of(BwAction::Start, Some(Expected::Settles), Ok(()))
    }

    /// Every signer that holds the token sells all of it.
    fn closing_steps(world: &BuyWallWorld) -> Vec<BwStep> {
        (0..world.signers.len() as u8)
            .filter(|&k| world.balance(&world.ata(&world.signer(k).pubkey())) > 0)
            .map(|wallet| BwStep::Swap {
                wallet,
                buy: false,
                size: Size::All,
            })
            .collect()
    }

    fn invariants() -> Vec<Invariant<BuyWallHome>> {
        invariants()
    }
}

/// The buy wall AMM's ledger invariants ([`LEDGER_INVARIANTS`]); the hook's five, under the
/// tax market product's names; its hardening's three; then each step the spec judges and the
/// hook's compute ceilings ([`STEP_INVARIANTS`]).
pub fn invariants() -> Vec<Invariant<BuyWallHome>> {
    use crate::fuzzing::fuzz::{HARDENING_INVARIANTS, INVARIANTS};
    vec![
        Invariant::new(LEDGER_INVARIANTS[0], value_is_conserved),
        Invariant::new(LEDGER_INVARIANTS[1], each_quote_is_its_swap),
        Invariant::new(LEDGER_INVARIANTS[2], |c: &C<'_>| {
            ledgers::vaults_hold_their_ledgers(
                &c.after.state,
                c.after.token_vault,
                c.after.sol_vault,
            )
        }),
        Invariant::new(LEDGER_INVARIANTS[3], |c: &C<'_>| {
            ledgers::lifetime_totals_never_fall(&c.before.state, &c.after.state)
        }),
        Invariant::new(LEDGER_INVARIANTS[4], |c: &C<'_>| {
            ledgers::parameters_never_change(&c.before.state, &c.after.state)
        }),
        Invariant::new(LEDGER_INVARIANTS[5], |c: &C<'_>| {
            if !c.outcome.trades.is_empty() {
                return Ok(());
            }
            ledgers::outside_a_swap(
                &c.before.state,
                &c.after.state,
                c.outcome.swept,
                c.outcome.placed,
            )
        }),
        Invariant::new(LEDGER_INVARIANTS[6], |c: &C<'_>| {
            if c.outcome.trades.is_empty() {
                return Ok(());
            }
            ledgers::a_swap(
                &c.before.state,
                &c.after.state,
                &c.outcome.trades,
                c.outcome.swept,
                c.outcome.placed,
                c.after.slot,
            )
        }),
        Invariant::new(LEDGER_INVARIANTS[7], |c: &C<'_>| {
            ledgers::the_market_state_is_sound(&c.before.state, &c.after.state)
        }),
        Invariant::new(
            INVARIANTS[0],
            contained_tokens_move_only_through_the_home_market,
        ),
        Invariant::new(INVARIANTS[1], a_transfer_missing_a_hook_account_is_refused),
        Invariant::new(INVARIANTS[2], the_config_never_changes_but_the_unlock_time),
        Invariant::new(
            INVARIANTS[3],
            unlock_passes_exactly_when_due_and_clears_the_hook,
        ),
        Invariant::new(INVARIANTS[4], every_holder_can_sell_into_the_home_market),
        Invariant::new(
            HARDENING_INVARIANTS[0],
            every_hook_owned_account_sits_at_its_pda,
        ),
        Invariant::new(
            HARDENING_INVARIANTS[1],
            contained_balances_rest_only_where_the_owner_is_fixed,
        ),
        Invariant::new(
            HARDENING_INVARIANTS[2],
            a_sell_pays_pipelines_fee_on_the_side_the_router_records,
        ),
        Invariant::new(STEP_INVARIANTS[0], each_hook_step_is_the_specs),
        Invariant::new(STEP_INVARIANTS[1], hook_compute_stays_under_its_ceilings),
    ]
}

macro_rules! ensure {
    ($condition:expr, $($message:tt)+) => {
        if !$condition {
            return Err(format!($($message)+));
        }
    };
}

type C<'a> = Checked<'a, BuyWallHome>;

/// No token unit or lamport of wrapped SOL is created or lost: every Token-2022 account of
/// the token together holds its supply, the supply falls only by what `settle` burned, which
/// `tokens_burned` counts, and the wrapped SOL in the VM never changes.
fn value_is_conserved(c: &C<'_>) -> Result<(), String> {
    let held: u128 = c
        .after
        .token_accounts
        .values()
        .map(|a| a.amount as u128)
        .sum();
    ensure!(
        held == c.after.supply as u128,
        "the token's accounts hold {held}, its supply is {}",
        c.after.supply
    );
    let burned = c.after.state.tokens_burned() - c.before.state.tokens_burned();
    ensure!(
        c.before.supply as u128 - c.after.supply as u128 == burned,
        "the supply fell from {} to {}, but settle burned {burned}",
        c.before.supply,
        c.after.supply
    );
    ensure!(
        c.after.wsol_total == c.before.wsol_total,
        "wrapped SOL went from {} to {}",
        c.before.wsol_total,
        c.after.wsol_total
    );
    Ok(())
}

/// Whether a refused sale's reason is the buy wall AMM's own, as its exit rule names them
/// (`buy-wall-amm/tests/common/exit.rs`, `POOL4-36`): a sale worth nothing, or one past the
/// curve's price bound. Any other refusal of a contained token's sale is a holder who cannot
/// exit (C020 of #374).
fn the_amms_own_refusal(why: &str) -> bool {
    use buy_wall_amm::errors::StrategyError;
    [StrategyError::ZeroOutput, StrategyError::PriceBoundReached]
        .iter()
        .any(|refusal| why == refusal.name())
}

/// Each router swap delivers exactly the strategy's quote on the market as it was, and a
/// refused quote is a refused swap: a quote the buy wall AMM serves on a contained token is
/// never refused by its hook. A contained token's sale may be refused, quote and swap alike,
/// only for a reason of the buy wall AMM's own ([`the_amms_own_refusal`]); a build refusing it
/// for any other, such as above some size, keeps its holders from exiting (C020 of #374).
fn each_quote_is_its_swap(c: &C<'_>) -> Result<(), String> {
    let Some(quoted) = &c.outcome.quoted else {
        return Ok(());
    };
    match (&quoted.quote, &quoted.swap) {
        (Ok(quote), Ok(swap)) => {
            ensure!(quote == swap, "quoted {quote}, the swap delivered {swap}")
        }
        (Err(quote), Err(swap)) => {
            let contained_sale =
                c.outcome.action == BwAction::Swap { buy: false } && c.before.contained();
            ensure!(
                !contained_sale || the_amms_own_refusal(quote),
                "a contained sale's quote and swap were both refused, the quote with {quote}, \
                 neither for the price bound nor as worth nothing: the swap with {swap}"
            );
        }
        (quote, swap) => return Err(format!("quote {quote:?}, swap {swap:?}")),
    }
    Ok(())
}

/// Spec 1: while the token is contained, no step moves it between two accounts that are both
/// outside the home vault and the fee account: over every account of the token the world
/// knows, what left the outside accounts went into the vault or the fee account, and what
/// reached the outside accounts came out of them; what left the vault and reached no account
/// was burned by `settle`.
fn contained_tokens_move_only_through_the_home_market(c: &C<'_>) -> Result<(), String> {
    if !c.before.contained() {
        return Ok(());
    }
    let [mut out_fell, mut out_rose, mut in_fell, mut in_rose] = [0u128; 4];
    for (k, (&before, &after)) in c.before.balances.iter().zip(&c.after.balances).enumerate() {
        let (fell, rose) = if k < INSIDE {
            (&mut in_fell, &mut in_rose)
        } else {
            (&mut out_fell, &mut out_rose)
        };
        if after < before {
            *fell += (before - after) as u128;
        } else {
            *rose += (after - before) as u128;
        }
    }
    let burned = c.before.supply as u128 - c.after.supply as u128;
    ensure!(
        out_fell == in_rose && out_rose + burned == in_fell,
        "outside accounts gave {out_fell} and got {out_rose}, the vault and the fee account got {in_rose} and gave {in_fell}, {burned} burned"
    );
    Ok(())
}

/// Spec 2: while the token is contained, a transfer that leaves out or substitutes any hook
/// account is refused.
fn a_transfer_missing_a_hook_account_is_refused(c: &C<'_>) -> Result<(), String> {
    ensure!(
        !(c.before.contained() && c.outcome.broken_tail && c.outcome.result.is_ok()),
        "{:?} settled with a hook account left out or substituted",
        c.outcome.action
    );
    Ok(())
}

/// Spec 3: the config never changes after binding, except the unlock time, which only a
/// successful `unlock` sets, once, to the clock's time; nor does the validation account.
fn the_config_never_changes_but_the_unlock_time(c: &C<'_>) -> Result<(), String> {
    let (before, after) = (c.before.config(), c.after.config());
    ensure!(
        c.after.config.len() == c.before.config.len(),
        "the config's size changed"
    );
    ensure!(
        Config {
            unlocked_at: None,
            ..after.clone()
        } == c.world.bound,
        "the config {after:?} where bind wrote {:?}",
        c.world.bound
    );
    ensure!(
        c.after.validation == c.before.validation,
        "the validation account changed"
    );
    let unlocked = c.outcome.action == BwAction::Unlock && c.outcome.result.is_ok();
    match (before.unlocked_at, after.unlocked_at) {
        (Some(at), now) => ensure!(
            now == Some(at),
            "the unlock time changed from {at} to {now:?}"
        ),
        (None, None) => {}
        (None, Some(at)) => ensure!(
            unlocked && at == c.after.clock,
            "the unlock time became {at} by {:?} at {}",
            c.outcome.action,
            c.after.clock
        ),
    }
    Ok(())
}

/// Spec 4: `unlock` succeeds exactly when the market's fees collected have reached the goal
/// or the deadline has passed; a successful one leaves both of the mint's hook fields unset,
/// and nothing else ever changes them.
fn unlock_passes_exactly_when_due_and_clears_the_hook(c: &C<'_>) -> Result<(), String> {
    let unlock = c.outcome.action == BwAction::Unlock;
    if unlock {
        let expected = c
            .outcome
            .expected
            .as_ref()
            .expect("unlock has an expectation");
        ensure!(
            matches(expected, &c.outcome.result),
            "unlock: the spec gives {expected:?}, the program {:?}",
            c.outcome.result
        );
    }
    let cleared = Some(TransferHook {
        authority: None,
        program: None,
    });
    if unlock && c.outcome.result.is_ok() {
        ensure!(
            c.after.hook == cleared,
            "after the unlock the mint's hook is {:?}",
            c.after.hook
        );
    } else {
        ensure!(
            c.after.hook == c.before.hook,
            "{:?} changed the mint's hook from {:?} to {:?}",
            c.outcome.action,
            c.before.hook,
            c.after.hook
        );
    }
    if c.after.config().unlocked_at.is_some() {
        ensure!(
            c.after.hook == cleared,
            "unlocked, but the mint's hook is {:?}",
            c.after.hook
        );
    }
    Ok(())
}

/// Spec 5: every holder can still exit a contained token by selling into the home market.
/// While it is contained, every signer's whole holding sells through the router with the
/// hook accounts in simulation, delivering the strategy's quote. The quote may be refused
/// only for a reason of the buy wall AMM's own ([`the_amms_own_refusal`]): a sale worth
/// nothing, or one past the curve's price bound, where the buy wall AMM's exit rule
/// (`exit::can_exit`, `POOL4-36`) must then hold, so the most the curve takes sells and one
/// unit more is refused for the bound. Any other refusal of the quote is a holder who cannot
/// exit (C020 of #374). A step that changed neither the market, the holdings nor the hook's
/// accounts leaves the last check standing.
fn every_holder_can_sell_into_the_home_market(c: &C<'_>) -> Result<(), String> {
    let w = c.world;
    if !c.after.contained() || c.after.state.status != STATUS_OPEN {
        return Ok(());
    }
    let unchanged = c.before.state_data == c.after.state_data
        && c.before.balances == c.after.balances
        && c.before.config == c.after.config
        && c.before.validation == c.after.validation
        && c.before.hook == c.after.hook;
    if unchanged && c.outcome.action != BwAction::Start {
        return Ok(());
    }
    for seller in w.signers() {
        let holding = w.balance(&w.ata(&seller.pubkey()));
        if holding == 0 {
            continue;
        }
        let quote = match w.quote(false, holding).0 {
            Ok(quote) => quote,
            Err(why) if the_amms_own_refusal(&why) => {
                crate::buy_wall_support::common::exit::can_exit(&w.env, &w.market, holding)
                    .map_err(|e| format!("{}: {e}", seller.pubkey()))?;
                continue;
            }
            Err(why) => {
                return Err(format!(
                    "{} can't sell its {holding} into the home market: the quote is refused \
                     with {why}, neither for the price bound nor as worth nothing",
                    seller.pubkey()
                ))
            }
        };
        let sold = w.simulate_sell(seller, holding);
        ensure!(
            sold.as_ref() == Ok(&quote),
            "{} can't sell its {holding} into the home market, quoted {quote}: {sold:?}",
            seller.pubkey()
        );
    }
    Ok(())
}

/// The hardening's HA-1: every account the hook program owns sits at its PDA for its mint,
/// with the canonical bumps the config records; the two copies the world planted are the
/// harness's and are passed over.
fn every_hook_owned_account_sits_at_its_pda(c: &C<'_>) -> Result<(), String> {
    let w = c.world;
    let planted = [w.config_copy, w.validation_copy];
    let owned = c
        .after
        .hook_owned
        .iter()
        .filter(|(address, _)| !planted.contains(address));
    let (configs, others): (Vec<_>, Vec<_>) =
        owned.partition(|(_, data)| data.starts_with(Config::DISCRIMINATOR));
    let mut mints = vec![];
    for (address, data) in configs {
        let config = Config::try_deserialize(&mut data.as_slice())
            .map_err(|e| format!("the hook owns {address}, a config that does not decode: {e}"))?;
        let mint = Pubkey::new_from_array(config.mint.to_bytes());
        let pda = |seed: &[u8]| Pubkey::find_program_address(&[seed, mint.as_ref()], &hook_id());
        let (at, bump) = pda(CONFIG_SEED);
        ensure!(
            *address == at && config.config_bump == bump,
            "the config of {mint} sits at {address} with bump {}, its PDA is {at} with bump {bump}",
            config.config_bump
        );
        let (_, validation_bump) = pda(EXTRA_ACCOUNT_METAS_SEED);
        ensure!(
            config.extra_account_metas_bump == validation_bump,
            "the config of {mint} records the validation account's bump {}, the canonical one is {validation_bump}",
            config.extra_account_metas_bump
        );
        mints.push(mint);
    }
    for (address, data) in others {
        ensure!(
            data.as_slice() == VALIDATION_DATA,
            "the hook owns {address}, which holds neither a config nor the validation data"
        );
        ensure!(
            mints
                .iter()
                .any(|mint| hook_pda(EXTRA_ACCOUNT_METAS_SEED, mint) == *address),
            "the hook owns a validation account at {address}, the PDA of no bound mint"
        );
    }
    Ok(())
}

/// The hardening's H092: while the token is contained, every account outside the home vault
/// and the fee account that holds it carries the immutable owner extension (so the stake
/// vault, which lacks it, never holds any), and no account holding it changes owner.
fn contained_balances_rest_only_where_the_owner_is_fixed(c: &C<'_>) -> Result<(), String> {
    let w = c.world;
    let inside = [w.market.token_vault, w.fee_account()];
    if c.after.contained() {
        for (address, account) in &c.after.token_accounts {
            ensure!(
                inside.contains(address) || account.amount == 0 || account.owner_fixed,
                "{address} holds {} of the contained token, and its owner {} can change",
                account.amount,
                account.owner
            );
        }
    }
    if c.before.contained() {
        for (address, before) in &c.before.token_accounts {
            let Some(after) = c.after.token_accounts.get(address) else {
                continue;
            };
            ensure!(
                after.owner == before.owner || (before.amount == 0 && after.amount == 0),
                "{address}, holding {} of the contained token, changed owner from {} to {}",
                before.amount.max(after.amount),
                before.owner,
                after.owner
            );
        }
    }
    Ok(())
}

/// The hardening's ST-6 on a buy wall home market, whose quote mint is always wrapped SOL:
/// while the token is contained, every router sale of it that settles pays Pipeline's fee in
/// wrapped SOL out of what it brought back, the token's fee account never moves, and the hook
/// runs once, on the transfer into the vault.
fn a_sell_pays_pipelines_fee_on_the_side_the_router_records(c: &C<'_>) -> Result<(), String> {
    let Some(sale) = c.outcome.sale else {
        return Ok(());
    };
    let fees = c.after.balances[1] as i128 - c.before.balances[1] as i128;
    let runs = c
        .outcome
        .hook_costs
        .iter()
        .filter(|(name, _)| *name == "execute")
        .count();
    ensure!(
        sale.fee_mint == WSOL && fees == 0 && runs == 1,
        "a sale paid Pipeline's fee of {} in {}, the token's fee account moved by {fees} and the hook ran {runs} times, where the router's record gives wrapped SOL, 0 and 1",
        sale.pipeline_fee,
        sale.fee_mint
    );
    Ok(())
}

/// Each step the spec fixes passes or is refused as it says: a transfer passes only into the
/// home vault or the fee account while the token is contained, and with every hook account;
/// `pay_rewards` passes whenever the buy wall AMM's payouts allow it, which they never do
/// for a reward share bound to the stake pool (`RewardsAreStaked`); `stake` and
/// `stream_rewards` are refused while contained (`HOOK-60`); a second `bind`, a buy into an
/// account whose owner can change and `Execute` called directly are refused.
fn each_hook_step_is_the_specs(c: &C<'_>) -> Result<(), String> {
    let Some(expected) = &c.outcome.expected else {
        return Ok(());
    };
    ensure!(
        matches(expected, &c.outcome.result),
        "{:?}: the spec gives {expected:?}, the program {:?}",
        c.outcome.action,
        c.outcome.result
    );
    Ok(())
}

/// The limits layer: every invocation of the hook a step ran stayed under its ceiling.
fn hook_compute_stays_under_its_ceilings(c: &C<'_>) -> Result<(), String> {
    for &(name, cost) in &c.outcome.hook_costs {
        let ceiling = match name {
            "execute" => ceilings::EXECUTE,
            "bind" => ceilings::BIND,
            "unlock" => ceilings::UNLOCK,
            other => return Err(format!("no ceiling for {other}")),
        };
        ensure!(
            cost <= ceiling,
            "{name} took {cost} CU, over its ceiling of {ceiling}"
        );
    }
    Ok(())
}

/// Whether a step's `result` is what `expected` says.
fn matches(expected: &Expected, result: &Result<(), String>) -> bool {
    match (expected, result) {
        (Expected::Settles, Ok(())) | (Expected::Refused, Err(_)) => true,
        (Expected::RefusedWith(name), Err(got)) => got == name,
        _ => false,
    }
}
