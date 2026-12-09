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

mod buy_wall_support;

use buy_wall_support::*;
use containment_hook::HookError;
use pipeline_client::{self as client, AccountMeta, Instruction, Pubkey};
use solana_keypair::Keypair;
use solana_signer::Signer;

use anchor_lang::InstructionData;

/// The router's `create_market` for a buy wall market of `mint`, with `creator` as the
/// market's creator, and both fee accounts, sent with `creator`'s signature.
fn create_market_by(env: &mut Env, creator: &Keypair, mint: Pubkey) -> Market {
    env.svm.airdrop(&creator.pubkey(), 10 * SOL).unwrap();
    let market_state = Keypair::new();
    let market = Market::addresses(market_state.pubkey(), mint, TOKEN_2022);
    let create = client::create_market(&client::CreateMarket {
        creator: creator.pubkey(),
        strategy_program: strategy_id(),
        market_state: market_state.pubkey(),
        market_state_signs: true,
        init_data: borsh::to_vec(&params(env.admin.pubkey())).unwrap(),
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
    let own = env
        .create_market(mint, TOKEN_2022, &params(seeder))
        .unwrap();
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
