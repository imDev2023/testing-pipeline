//! A market `pipeline_seed_liquidity` created holds its vaults itself (#410, as `TAX-67` for
//! the tax AMM; docs/spec/pool4-for-solana.md, "Addresses"): Pipeline UBC graduates only into
//! a market whose declared vaults its market state owns, with no delegate and no close
//! authority, so a seeded market's state, a PDA, owns both vaults and signs every transfer
//! and burn out of them, while a market created through the router, whose keypair state can't
//! sign, keeps its vault authority. Every client passes the vault authority all the same.
//!
//! Graduations go through the stand-in launchpad and the real router's bytes from devnet.

mod common;

use buy_wall_amm::errors::StrategyError as E;
use buy_wall_amm::state::{ROUTER_MARKET_LAYOUT_VERSION, SEEDED_MARKET_LAYOUT_VERSION};
use buy_wall_amm::InitParams;
use common::payouts::*;
use common::staking::*;
use common::*;
use pipeline_client::{pda, Pubkey, TradeMode};
use solana_keypair::Keypair;
use solana_signer::Signer;

const TOKENS: u64 = 1_000_000_000_000;
const LAMPORTS: u64 = 10 * SOL;
const BUY: (usize, usize) = (1, 0);
const SELL: (usize, usize) = (0, 1);

/// Moves the clock `seconds` on, with slots to match.
fn later(env: &mut Env, seconds: i64) {
    let clock = env.svm.get_sysvar::<anchor_lang::prelude::Clock>();
    env.set_clock(
        clock.slot + seconds as u64 * 5 / 2 + 1,
        clock.unix_timestamp + seconds,
    );
}

/// The owner of a token account, and whether it has a delegate or a close authority
/// (SPL Token's account layout, which Token-2022's starts with).
fn holder_of(env: &Env, account: &Pubkey) -> (Pubkey, bool, bool) {
    let data = env.svm.get_account(account).expect("the vault").data;
    (
        Pubkey::new_from_array(data[32..64].try_into().unwrap()),
        data[72..76] != [0; 4],
        data[129..133] != [0; 4],
    )
}

/// A market graduated from the stand-in launchpad with `params`, its token of
/// `token_program`, seeded with the worked example's amounts.
fn graduated(env: &mut Env, token_program: Pubkey, params: &InitParams) -> Market {
    let token = env.seedable_token(&token_program);
    let launch = env.launch(token, token_program, TOKENS, LAMPORTS);
    env.graduate(&launch, params, TOKENS, LAMPORTS)
        .unwrap()
        .market
}

#[test]
fn a_graduated_markets_vaults_are_held_by_its_market_state_and_a_created_markets_by_its_authority()
{
    let mut env = Env::new();
    for program in [TOKEN, TOKEN_2022] {
        let market = graduated(&mut env, program, &launch_params(Pubkey::new_unique()));
        // Each vault the market declares is owned by the market state, with no delegate and no
        // close authority: what Pipeline UBC checks after it seeds a market.
        let info = env.market_info(&market.market_state).unwrap();
        assert_eq!(info.vaults, market.vaults().map(|k| k.to_bytes()).to_vec());
        for vault in market.vaults() {
            assert_eq!(holder_of(&env, &vault), (market.market_state, false, false));
        }
        assert_eq!(
            env.state(&market).layout_version,
            SEEDED_MARKET_LAYOUT_VERSION
        );

        // A market created through the router keeps its vault authority, at layout version 1.
        let token = env.seedable_token(&program);
        let (created, _) = env
            .create_and_seed(
                token,
                program,
                &launch_params(env.admin.pubkey()),
                TOKENS,
                LAMPORTS,
            )
            .unwrap();
        for vault in created.vaults() {
            assert_eq!(
                holder_of(&env, &vault),
                (created.vault_authority, false, false)
            );
        }
        assert_eq!(
            env.state(&created).layout_version,
            ROUTER_MARKET_LAYOUT_VERSION
        );
    }
}

#[test]
fn a_graduated_market_signs_every_transfer_and_burn_out_of_its_vaults_as_its_market_state() {
    for program in [TOKEN, TOKEN_2022] {
        let mut env = Env::new();
        let wallet_recipient = Keypair::new();
        env.svm.airdrop(&wallet_recipient.pubkey(), SOL).unwrap();
        let params = InitParams {
            rewards_recipient: wallet_recipient.pubkey(),
            ..launch_params(Pubkey::new_unique())
        };
        let market = graduated(&mut env, program, &params);
        set_supply(&mut env, &market.token_mint, 10 * TOKENS);

        // Both swaps: a buy pays tokens out of the token vault, a sell SOL out of the SOL
        // vault; an hour after the seed, the sell back trims.
        let trader = env.trader(&market, 0, 100 * SOL);
        later(&mut env, 3_600);
        let bought = env
            .swap(&market, &trader, BUY, TradeMode::ExactIn, SOL)
            .unwrap()
            .received;
        assert!(bought > 0);
        later(&mut env, 60);
        let sold = env
            .swap(&market, &trader, SELL, TradeMode::ExactIn, bought)
            .unwrap()
            .received;
        assert!(sold > 0);
        assert!(env.state(&market).retired_tokens() > 0);

        // `place_wall` tips its caller out of the SOL vault, `settle` burns from the token
        // vault, `pay_rewards` pays the rewards recipient from it, and `sweep_fees` pays each
        // fee slot with a wallet from the SOL vault.
        let keeper = env.keeper();
        env.next_slot();
        let (tip, _) = env.place_wall(&market, &keeper).unwrap();
        assert!(tip > 0);
        let state = env.state(&market);
        env.send(&[settle_ix(&market)], &[]).unwrap();
        assert!(env.state(&market).tokens_burned() > state.tokens_burned());
        let owed = env.state(&market).rewards_owed();
        assert!(owed > 0);
        let payer = env.admin.pubkey();
        let pay = pay_rewards_ix(&market, &payer, &wallet_recipient.pubkey(), vec![]);
        env.send(&[pay], &[]).unwrap();
        let rewards_account =
            pda::associated_token(&wallet_recipient.pubkey(), &market.token_mint, &program);
        assert_eq!(env.balance(&rewards_account), owed);
        for (slot, wallet) in [
            (0, params.fee_recipient),
            (2, buy_wall_amm::config::SUITE_TREASURY),
        ] {
            let before = env.state(&market);
            let owed = [
                before.fees_recipient(),
                before.fees_designer(),
                before.fees_suite(),
            ][slot as usize];
            assert!(owed > 0, "slot {slot} owed");
            env.send(&[sweep_fees_ix(&market, &payer, &wallet, slot)], &[])
                .unwrap();
            assert_eq!(
                env.balance(&pda::associated_token(&wallet, &WSOL, &TOKEN)),
                owed
            );
        }
        // Every vault still holds exactly its ledgers.
        let state = env.state(&market);
        assert_eq!(
            env.balance(&market.token_vault),
            state.pool_tokens() + state.retired_tokens() + state.rewards_owed()
        );
    }
}

#[test]
fn a_graduated_market_streams_its_reward_share_to_its_stake_pool() {
    // The stake vault stays held by the vault authority, as on every market; only the
    // market's own two vaults are its state's.
    let mut env = Env::new();
    let token = env.seedable_token(&TOKEN);
    let launch = env.launch(token, TOKEN, TOKENS, LAMPORTS);
    let pool = Pubkey::find_program_address(
        &[b"stake_pool", launch.market_state().as_ref()],
        &strategy_id(),
    )
    .0;
    let params = InitParams {
        rewards_recipient: pool,
        ..launch_params(Pubkey::new_unique())
    };
    let market = env
        .graduate(&launch, &params, TOKENS, LAMPORTS)
        .unwrap()
        .market;
    set_supply(&mut env, &market.token_mint, 10 * TOKENS);
    env.send(&[open_staking_ix(&market, &env.admin.pubkey())], &[])
        .unwrap();
    let staking = Staking::of(&market);
    assert_eq!(
        holder_of(&env, &staking.vault).0,
        market.vault_authority,
        "the stake vault"
    );
    let trader = env.trader(&market, 0, 100 * SOL);
    later(&mut env, 3_600);
    let bought = env
        .swap(&market, &trader, BUY, TradeMode::ExactIn, SOL)
        .unwrap()
        .received;
    later(&mut env, 60);
    env.swap(&market, &trader, SELL, TradeMode::ExactIn, bought)
        .unwrap();
    let keeper = env.keeper();
    env.next_slot();
    env.place_wall(&market, &keeper).unwrap();
    env.send(&[settle_ix(&market)], &[]).unwrap();
    let owed = env.state(&market).rewards_owed();
    assert!(owed > 0);
    env.send(&[stream_rewards_ix(&market)], &[]).unwrap();
    assert_eq!(env.balance(&staking.vault), owed);
    assert_eq!(env.state(&market).rewards_owed(), 0);
}

#[test]
fn the_market_state_in_the_vault_authoritys_place_is_refused_everywhere() {
    // Every client passes the vault authority, which the program checks, whoever holds the
    // vaults; the market state, though it is the signer, is refused in its place.
    let mut env = Env::new();
    let market = graduated(&mut env, TOKEN, &launch_params(Pubkey::new_unique()));
    let mut posing = market.clone();
    posing.vault_authority = market.market_state;
    let trader = env.trader(&market, TOKENS / 100, 10 * SOL);
    for direction in [BUY, SELL] {
        assert_refused(
            env.swap(&posing, &trader, direction, TradeMode::ExactIn, SOL / 100),
            E::WrongAccount,
        );
    }
    let payer = env.admin.pubkey();
    write_token_account(&mut env.svm, &WSOL, &TOKEN, &payer, 0).unwrap();
    for ix in [
        settle_ix(&posing),
        sweep_fees_ix(&posing, &payer, &Pubkey::new_unique(), 0),
        pay_rewards_ix(&posing, &payer, &Pubkey::new_unique(), vec![]),
        place_wall_ix(
            &posing,
            &payer,
            &pda::associated_token(&payer, &WSOL, &TOKEN),
        ),
    ] {
        assert_refused(env.send(&[ix], &[]), E::WrongAccount);
    }
}

#[test]
fn a_build_that_reads_only_router_markets_refuses_a_seeded_one() {
    // A seeded market is layout version 2: every build before #410 deploys only version 1
    // (`DEPLOYED_LAYOUT_VERSIONS`), so it refuses such a market outright (`NotAMarket`) rather
    // than sign for its vaults as a vault authority that doesn't hold them, and so does the
    // release gate's replay of such a build. Stood in for here by the market's version byte
    // set to one this build doesn't read, which every instruction refuses the same way.
    let mut env = Env::new();
    let market = graduated(&mut env, TOKEN, &launch_params(Pubkey::new_unique()));
    let trader = env.trader(&market, TOKENS / 100, 10 * SOL);
    let mut account = env.svm.get_account(&market.market_state).unwrap();
    assert_eq!(account.data[8], SEEDED_MARKET_LAYOUT_VERSION);
    account.data[8] = SEEDED_MARKET_LAYOUT_VERSION + 1;
    env.svm.set_account(market.market_state, account).unwrap();
    assert_refused(env.quote(&market, &exact_in(1, 0, SOL)), E::NotAMarket);
    assert_refused(
        env.swap(&market, &trader, BUY, TradeMode::ExactIn, SOL),
        E::NotAMarket,
    );
    let payer = env.admin.pubkey();
    assert_refused(env.send(&[settle_ix(&market)], &[]), E::NotAMarket);
    assert_refused(
        env.send(&[sweep_fees_ix(&market, &payer, &payer, 0)], &[]),
        E::NotAMarket,
    );
}
