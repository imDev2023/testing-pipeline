//! Regression tests for the findings of the hardening of buy wall home markets
//! ([#374](https://github.com/imDev2023/testing-pipeline/issues/374);
//! `docs/security/containment-hook/buy-wall-home-round-1.md`) that changed `bind`, through
//! the real router and the buy wall AMM in LiteSVM.
//!
//! - C010: a market someone else created for the launcher's mint, naming the launcher as its
//!   seeder and themselves as its recipients, could be bound for good; `bind` now refuses a
//!   home market the router records as created by a key that signed neither as the mint
//!   authority nor as the payer (`MarketNotCreatedByBinder`, `HOOK-66`).
//! - C015: `bind` read the vault and the mint order from the router's `Market` alone; on a
//!   buy wall market it now also requires the market state's own market signer, token mint,
//!   wrapped SOL mint and token vault to be the `Market`'s (`WrongMarketState`, `HOOK-57` as
//!   changed), as the freeze gate already checks (`HOOK-63`).
//! - C001: a wallet holding a buy wall home market's rewards role is paid the reward share of
//!   the trim a wash creates and can force the unlock below the goal; `bind` now refuses a buy
//!   wall market whose reward share is above 0 unless its rewards recipient is the market's
//!   own stake pool (`RewardShareNotStaked`), so `pay_rewards` is refused while contained
//!   (`RewardsAreStaked`), the pool can never hand the role on, and the share reaches stakers
//!   after the unlock.

mod buy_wall_support;

use buy_wall_amm::errors::StrategyError;
use buy_wall_support::common::{payouts, staking};
use buy_wall_support::*;
use containment_hook::HookError;
use pipeline_client::{self as client, pda, AccountMeta, Instruction, Pubkey};
use solana_keypair::Keypair;
use solana_signer::Signer;

use anchor_lang::InstructionData;

/// The router's `create_market` for a buy wall market of `mint`, with `creator` as the
/// market's creator, and both fee accounts, sent with `creator`'s signature. Its reward share
/// goes to its stake pool, so only who created it decides whether `bind` accepts it.
fn create_market_by(env: &mut Env, creator: &Keypair, mint: Pubkey) -> Market {
    env.svm.airdrop(&creator.pubkey(), 10 * SOL).unwrap();
    let market_state = market_state_keypair();
    let market = Market::addresses(market_state.pubkey(), mint, TOKEN_2022);
    let init = staked_params(&params(env.admin.pubkey()), &market_state.pubkey());
    let create = client::create_market(&client::CreateMarket {
        creator: creator.pubkey(),
        strategy_program: strategy_id(),
        market_state: market_state.pubkey(),
        market_state_signs: true,
        init_data: borsh::to_vec(&init).unwrap(),
        max_creator_lamports: SOL,
        strategy_accounts: market.init_accounts(),
    });
    let mut instructions = vec![create];
    instructions.extend(env.fee_account_ixs(&market));
    env.send(&instructions, &[&market_state, creator]).unwrap();
    market
}

/// `bind` with the admin as the mint authority and `payer` paying the rent.
fn bind_paid_by(env: &mut Env, args: &BindArgs, payer: &Keypair) -> Result<Vec<u8>, String> {
    let data = containment_hook::instruction::Bind {
        unlock_goal: args.unlock_goal,
        unlock_deadline: args.unlock_deadline,
    }
    .data();
    let instruction = Instruction::new_with_bytes(
        hook_id(),
        &data,
        vec![
            AccountMeta::new_readonly(env.admin.pubkey(), true),
            AccountMeta::new(payer.pubkey(), true),
            AccountMeta::new_readonly(args.mint, false),
            AccountMeta::new(config_pda(&args.mint), false),
            AccountMeta::new(hook_pda(b"extra-account-metas", &args.mint), false),
            AccountMeta::new_readonly(unlock_pda(&args.mint), false),
            AccountMeta::new_readonly(args.market, false),
            AccountMeta::new_readonly(args.market_state, false),
            AccountMeta::new_readonly(args.quote_mint, false),
            AccountMeta::new_readonly(client::SYSTEM_PROGRAM_ID, false),
        ],
    );
    env.send(&[instruction], &[payer])
}

/// C010: a decoy market a stranger created for the launcher's mint, naming the launcher as
/// its seeder, is refused, though every other check on it passes.
#[test]
fn sos_c010_bind_refuses_a_buy_wall_market_another_key_created() {
    let mut env = hook_env();
    let mint = contained_mint(&mut env);
    let attacker = stranger(&mut env);
    let decoy = create_market_by(&mut env, &attacker, mint);
    let args = BindArgs::new(&env, mint, &decoy);
    assert_hook_refused(bind(&mut env, &args), HookError::MarketNotCreatedByBinder);
    // Nothing was written: the launcher can still bind a market of its own.
    let seeder = env.admin.pubkey();
    let own = create_home_market(&mut env, &market_state_keypair(), mint, &params(seeder));
    let args = BindArgs::new(&env, mint, &own);
    bind(&mut env, &args).unwrap();
    assert_eq!(config(&env, &mint).market, own.market);
}

/// C010: the payer of `bind`, the other key that signs it, may be the market's creator, so a
/// launcher whose market was created by the wallet that pays still binds.
#[test]
fn sos_c010_bind_accepts_a_market_its_payer_created() {
    let mut env = hook_env();
    let mint = contained_mint(&mut env);
    let payer = stranger(&mut env);
    let market = create_market_by(&mut env, &payer, mint);
    let args = BindArgs::new(&env, mint, &market);
    bind_paid_by(&mut env, &args, &payer).unwrap();
    assert_eq!(config(&env, &mint).market, market.market);
}

/// C010: a payer that did not create the market does not make another key's market
/// bindable.
#[test]
fn sos_c010_a_payer_who_did_not_create_the_market_does_not_help() {
    let mut env = hook_env();
    let mint = contained_mint(&mut env);
    let attacker = stranger(&mut env);
    let payer = stranger(&mut env);
    let decoy = create_market_by(&mut env, &attacker, mint);
    let args = BindArgs::new(&env, mint, &decoy);
    assert_hook_refused(
        bind_paid_by(&mut env, &args, &payer),
        HookError::MarketNotCreatedByBinder,
    );
}

/// The byte offsets of the buy wall market state's fields `bind` now compares with the
/// router's `Market` (docs/spec/pool4-for-solana.md, "Byte offsets").
const MARKET_SIGNER: usize = 13;
const TOKEN_MINT: usize = 45;
const WSOL_MINT: usize = 77;
const TOKEN_VAULT: usize = 109;

/// C015: a buy wall market state whose own market signer, token mint, wrapped SOL mint or
/// token vault is not the `Market`'s is refused, each on its own.
#[test]
fn sos_c015_bind_refuses_a_buy_wall_market_state_that_disagrees_with_the_market() {
    for offset in [MARKET_SIGNER, TOKEN_MINT, WSOL_MINT, TOKEN_VAULT] {
        let mut env = hook_env();
        let (mint, market) = contained_market(&mut env);
        let other = Pubkey::new_unique();
        edit_market_state(&mut env, &market, |data| {
            data[offset..offset + 32].copy_from_slice(other.as_ref())
        });
        let args = BindArgs::new(&env, mint, &market);
        assert_hook_refused(bind(&mut env, &args), HookError::WrongMarketState);
    }
}

/// Whether `mint` has a config or a validation account: whether `bind` wrote anything.
fn bound_anything(env: &Env, mint: &Pubkey) -> bool {
    [config_pda(mint), hook_pda(b"extra-account-metas", mint)]
        .iter()
        .any(|address| env.svm.get_account(address).is_some_and(|a| a.lamports > 0))
}

/// C001: a buy wall market whose reward share (1,500 bps, IMD's launch value) goes to a
/// wallet is refused, and nothing is written, so the launcher can still bind a market whose
/// share goes to its stake pool.
#[test]
fn sos_c001_bind_refuses_a_buy_wall_market_whose_reward_share_goes_to_a_wallet() {
    let mut env = hook_env();
    let mint = contained_mint(&mut env);
    let wallet = stranger(&mut env);
    let mut init = params(env.admin.pubkey());
    assert_eq!(init.reward_share_bps, 1_500);
    init.rewards_recipient = wallet.pubkey();
    let market = create_market_at(&mut env, &market_state_keypair(), mint, &init).unwrap();
    let args = BindArgs::new(&env, mint, &market);
    assert_hook_refused(bind(&mut env, &args), HookError::RewardShareNotStaked);
    assert!(!bound_anything(&env, &mint));
    // Nothing was written: the launcher still binds a market of its own whose share goes to
    // its stake pool.
    let own = create_home_market(&mut env, &market_state_keypair(), mint, &init);
    let args = BindArgs::new(&env, mint, &own);
    bind(&mut env, &args).unwrap();
    assert_eq!(config(&env, &mint).market, own.market);
}

/// C001: a buy wall market whose reward share goes to its own stake pool binds.
#[test]
fn sos_c001_bind_accepts_a_buy_wall_market_whose_reward_share_goes_to_its_stake_pool() {
    let mut env = hook_env();
    let mint = contained_mint(&mut env);
    let market_state = market_state_keypair();
    let mut init = params(env.admin.pubkey());
    init.rewards_recipient = stake_pool_of(&market_state.pubkey());
    let market = create_market_at(&mut env, &market_state, mint, &init).unwrap();
    assert_eq!(
        env.state(&market).rewards_recipient,
        stake_pool_of(&market.market_state)
    );
    let args = BindArgs::new(&env, mint, &market);
    bind(&mut env, &args).unwrap();
    assert_eq!(config(&env, &mint).market, market.market);
}

/// C001: a buy wall market with no reward share, whose rewards recipient the creation
/// parameters require to be unset, binds.
#[test]
fn sos_c001_bind_accepts_a_buy_wall_market_with_no_reward_share() {
    let mut env = hook_env();
    let mint = contained_mint(&mut env);
    let mut init = params(env.admin.pubkey());
    init.reward_share_bps = 0;
    init.rewards_recipient = Pubkey::default();
    let market = create_market_at(&mut env, &market_state_keypair(), mint, &init).unwrap();
    let args = BindArgs::new(&env, mint, &market);
    bind(&mut env, &args).unwrap();
    assert_eq!(config(&env, &mint).market, market.market);
}

/// C001: on a launched contained market whose reward share goes to its stake pool, the share a
/// trim earns can't be paid out while the token is contained (`pay_rewards` refuses a staked
/// share, `RewardsAreStaked`) and waits as rewards owed; after the unlock, staking opens and
/// `stream_rewards` carries it on to the stakers.
#[test]
fn sos_c001_staked_rewards_cannot_be_paid_while_contained() {
    let mut env = hook_env();
    let launched = launch(&mut env, GOAL, 30 * DAY);
    let market = &launched.market;
    let pool = stake_pool_of(&market.market_state);
    assert_eq!(env.state(market).rewards_recipient, pool);

    // A day's cap decay builds up, so a buy lowers the cap and selling back trims the curve,
    // whose matched part earns the reward share.
    let mut clock = env.svm.get_sysvar::<anchor_lang::prelude::Clock>();
    clock.unix_timestamp += DAY;
    env.svm.set_sysvar(&clock);
    let alice = trader(&mut env, &launched.mint, 1_000 * SOL);
    let bought = buy(&mut env, &launched, &alice, 20 * SOL);
    sell(&mut env, &launched, &alice, bought);
    env.send(&[payouts::settle_ix(market)], &[]).unwrap();
    let owed = env.state(market).rewards_owed();
    assert!(owed > 0, "the round trip earned no reward share");
    assert!(
        env.state(market).fees_collected() < u128::from(GOAL),
        "the goal was reached before the payout was tried"
    );

    // The rewards role is the pool's, which can't sign a handover, and `pay_rewards` refuses
    // a share that goes to it: the share stays owed.
    let account = pda::associated_token(&pool, &launched.mint, &TOKEN_2022);
    let admin = env.admin.pubkey();
    let hooks = env.hook_accounts(
        &launched.mint,
        market.token_vault,
        account,
        market.vault_authority,
    );
    let pay = payouts::pay_rewards_ix(market, &admin, &pool, hooks);
    assert_refused(env.send(&[pay], &[]), StrategyError::RewardsAreStaked);
    assert_eq!(env.state(market).rewards_owed(), owed);

    // Round trips to the goal (no time passes, so no further trim), then the unlock.
    while env.state(market).fees_collected() < u128::from(GOAL) {
        let bought = buy(&mut env, &launched, &alice, 20 * SOL);
        sell(&mut env, &launched, &alice, bought);
    }
    let sender = stranger(&mut env);
    unlock_by(&mut env, &launched, &sender).unwrap();
    assert!(hook_cleared(&env, &launched.mint));
    env.send(&[payouts::settle_ix(market)], &[]).unwrap();
    let owed = env.state(market).rewards_owed();
    assert!(owed > 0);

    // Free now: staking opens, a holder stakes, and the owed share streams to the pool.
    env.send(&[staking::open_staking_ix(market, &admin)], &[])
        .unwrap();
    let held = buy(&mut env, &launched, &alice, SOL);
    env.send(
        &[staking::stake_ix(market, &alice.pubkey(), held)],
        &[&alice],
    )
    .unwrap();
    let stake_vault = staking::Staking::of(market).vault;
    let staked = env.balance(&stake_vault);
    assert_eq!(staked, held);
    env.send(&[staking::stream_rewards_ix(market)], &[])
        .unwrap();
    assert_eq!(env.state(market).rewards_owed(), 0);
    assert_eq!(env.balance(&stake_vault), staked + owed);
}
