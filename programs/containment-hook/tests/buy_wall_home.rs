//! A contained token whose home market is a buy wall AMM market
//! (docs/spec/containment-hook.md, "Home markets on the buy wall AMM"): `bind` accepts the
//! market, the buy wall AMM's seed takes the supply through the hook, the token trades only
//! there, staking waits for the unlock, and once the market's fee counter reaches the unlock
//! goal anyone unlocks it. A reward share goes to the market's own stake pool, so it is never
//! paid out while the token is contained (`tests/sos_buy_wall_bind.rs`, finding C001 of #374).

mod buy_wall_support;

use buy_wall_support::*;
use containment_hook::HookError;
use pipeline_client::{pda, Pubkey, TradeMode};
use solana_signer::Signer;

#[test]
fn bind_records_a_buy_wall_market_as_the_home_market() {
    let mut env = hook_env();
    let (mint, market) = contained_market(&mut env);
    let args = BindArgs::new(&env, mint, &market);
    bind(&mut env, &args).unwrap();
    let config = config(&env, &mint);
    assert_eq!(config.market.to_bytes(), market.market.to_bytes());
    assert_eq!(
        config.market_state.to_bytes(),
        market.market_state.to_bytes()
    );
    assert_eq!(config.vault.to_bytes(), market.token_vault.to_bytes());
    assert_eq!(
        config.fee_account.to_bytes(),
        pda::fee_account(&market.market, &mint, &TOKEN_2022).to_bytes()
    );
    assert_eq!(config.quote_mint.to_bytes(), WSOL.to_bytes());
    assert_eq!(config.unlock_goal, GOAL);
}

#[test]
fn the_buy_wall_seed_moves_a_bound_tokens_supply_into_its_home_vault() {
    let mut env = hook_env();
    let launched = launch(&mut env, GOAL, 30 * DAY);
    assert_eq!(env.balance(&launched.market.token_vault), SEED_TOKENS);
    assert_eq!(
        env.state(&launched.market).status,
        buy_wall_amm::state::STATUS_OPEN
    );
}

#[test]
fn a_contained_token_trades_only_in_its_buy_wall_home_market() {
    let mut env = hook_env();
    let launched = launch(&mut env, GOAL, 30 * DAY);
    let alice = trader(&mut env, &launched.mint, 10 * SOL);
    // A buy takes the token out of the home vault, through the hook.
    let bought = buy(&mut env, &launched, &alice, SOL);
    assert!(bought > 0);
    let alice_account = pda::associated_token(&alice.pubkey(), &launched.mint, &TOKEN_2022);
    assert_eq!(env.balance(&alice_account), bought);
    // A sell pays it back into the home vault, through the hook.
    let got = sell(&mut env, &launched, &alice, bought / 2);
    assert!(got > 0);
    assert_eq!(env.balance(&alice_account), bought - bought / 2);
    // Sending it to another wallet is refused.
    let bob = Pubkey::new_unique();
    assert_hook_refused(
        send_to_wallet(&mut env, &launched.mint, &alice, &bob, 1),
        HookError::TransferRefused,
    );
}

#[test]
fn staking_a_contained_token_waits_for_its_unlock() {
    let mut env = hook_env();
    // The market's reward share goes to its stakers: its stake pool is its rewards recipient,
    // as `bind` requires of a buy wall home market (finding C001 of #374).
    let launched = launch(&mut env, GOAL, 30 * DAY);
    let pool = common::staking::Staking::of(&launched.market).pool;
    assert_eq!(env.state(&launched.market).rewards_recipient, pool);
    // Anyone opens its stake pool.
    let admin = env.admin.pubkey();
    env.send(
        &[common::staking::open_staking_ix(&launched.market, &admin)],
        &[],
    )
    .unwrap();
    // A holder's stake would move the token into the stake vault, which the hook refuses
    // while the token is contained.
    let alice = trader(&mut env, &launched.mint, 100 * SOL);
    let bought = buy(&mut env, &launched, &alice, SOL);
    let mut stake = common::staking::stake_ix(&launched.market, &alice.pubkey(), bought);
    let source = pda::associated_token(&alice.pubkey(), &launched.mint, &TOKEN_2022);
    let stake_vault = common::staking::Staking::of(&launched.market).vault;
    stake
        .accounts
        .extend(env.hook_accounts(&launched.mint, source, stake_vault, alice.pubkey()));
    assert_hook_refused(env.send(&[stake], &[&alice]), HookError::TransferRefused);

    // The reward share the market earns waits in its vault: `stream_rewards` would move it
    // into the stake vault, a token account whose owner the hook cannot know never changes.
    let mut clock = env.svm.get_sysvar::<anchor_lang::prelude::Clock>();
    clock.unix_timestamp += DAY;
    env.svm.set_sysvar(&clock);
    let bought = buy(&mut env, &launched, &alice, 20 * SOL);
    sell(&mut env, &launched, &alice, bought);
    env.send(&[common::payouts::settle_ix(&launched.market)], &[])
        .unwrap();
    let owed = env.state(&launched.market).rewards_owed();
    assert!(owed > 0, "the round trip earned no reward share");
    let mut stream = common::staking::stream_rewards_ix(&launched.market);
    stream.accounts.extend(env.hook_accounts(
        &launched.mint,
        launched.market.token_vault,
        stake_vault,
        launched.market.vault_authority,
    ));
    assert_hook_refused(
        env.send(&[stream], &[]),
        HookError::DestinationOwnerCanChange,
    );
    assert_eq!(env.state(&launched.market).rewards_owed(), owed);
}

#[test]
fn anyone_unlocks_once_the_buy_wall_markets_fees_reach_the_goal() {
    let mut env = hook_env();
    let launched = launch(&mut env, GOAL, 30 * DAY);
    let sender = stranger(&mut env);
    assert_hook_refused(
        unlock_by(&mut env, &launched, &sender),
        HookError::UnlockNotDue,
    );

    // Round trips through the home market until its fees reach the goal; until then the
    // unlock is refused.
    let alice = trader(&mut env, &launched.mint, 1_000 * SOL);
    let mut trips = 0;
    while env.state(&launched.market).fees_collected() < u128::from(GOAL) {
        assert_hook_refused(
            unlock_by(&mut env, &launched, &sender),
            HookError::UnlockNotDue,
        );
        let bought = buy(&mut env, &launched, &alice, 20 * SOL);
        sell(&mut env, &launched, &alice, bought);
        trips += 1;
        assert!(trips < 100, "the fees never reached the goal");
    }

    let logs = unlock_by(&mut env, &launched, &sender).unwrap();
    assert!(
        logs.iter()
            .any(|line| line.contains("Unlocked by the goal")),
        "{logs:#?}"
    );
    assert!(hook_cleared(&env, &launched.mint));
    assert!(config(&env, &launched.mint).unlocked_at.is_some());
    // The token is free: it moves between wallets with no hook at all.
    let bought = buy(&mut env, &launched, &alice, SOL);
    send_to_wallet(
        &mut env,
        &launched.mint,
        &alice,
        &Pubkey::new_unique(),
        bought,
    )
    .unwrap();
}

#[test]
fn bind_refuses_a_buy_wall_market_that_has_already_collected_fees() {
    let mut env = hook_env();
    let (mint, market) = contained_market(&mut env);
    edit_market_state(&mut env, &market, |data| {
        data[FEES_COLLECTED..FEES_COLLECTED + 16].copy_from_slice(&1u128.to_le_bytes())
    });
    let args = BindArgs::new(&env, mint, &market);
    assert_hook_refused(bind(&mut env, &args), HookError::MarketAlreadyCollected);
}

/// A seeded market's layout (#410): version 2, its state holding its vaults.
fn as_seeded_market(data: &mut [u8]) {
    data[8] = buy_wall_amm::state::SEEDED_MARKET_LAYOUT_VERSION;
    data[751] = 1;
}

#[test]
fn bind_refuses_a_buy_wall_market_state_of_a_layout_the_hook_has_not_read() {
    // A launchpad-seeded market's layout, which never holds a contained token, and one no
    // build has written.
    let unknown = |data: &mut [u8]| data[8] = 3;
    for edit in [as_seeded_market as fn(&mut [u8]), unknown] {
        let mut env = hook_env();
        let (mint, market) = contained_market(&mut env);
        edit_market_state(&mut env, &market, edit);
        let args = BindArgs::new(&env, mint, &market);
        assert_hook_refused(bind(&mut env, &args), HookError::NotAHomeMarketState);
    }
}

#[test]
fn an_unreadable_buy_wall_market_state_leaves_the_unlock_to_the_deadline() {
    let mut env = hook_env();
    let launched = launch(&mut env, GOAL, 30 * DAY);
    edit_market_state(&mut env, &launched.market, as_seeded_market);
    let sender = stranger(&mut env);
    assert_hook_refused(
        unlock_by(&mut env, &launched, &sender),
        HookError::NotAHomeMarketState,
    );
    let mut clock = env.svm.get_sysvar::<anchor_lang::prelude::Clock>();
    clock.unix_timestamp += 30 * DAY;
    env.svm.set_sysvar(&clock);
    let logs = unlock_by(&mut env, &launched, &sender).unwrap();
    assert!(logs
        .iter()
        .any(|line| line.contains("Unlocked by the deadline")));
    assert!(hook_cleared(&env, &launched.mint));
}

#[test]
fn a_contained_token_bound_elsewhere_or_not_at_all_cannot_be_seeded_into_a_buy_wall_market() {
    // Not bound: the mint has no validation account yet, so Token-2022 refuses every
    // transfer of it before any hook could run.
    let mut env = hook_env();
    let (mint, unbound) = contained_market(&mut env);
    let refused = seed(&mut env, &mint, &unbound).unwrap_err();
    assert!(
        refused.contains(&format!("Program {TOKEN_2022} failed")),
        "{refused}"
    );
    assert_eq!(env.balance(&unbound.token_vault), 0);

    // Bound to another market: the seed's transfer into this vault is refused.
    let mut env = hook_env();
    let (mint, home) = contained_market(&mut env);
    let args = BindArgs::new(&env, mint, &home);
    bind(&mut env, &args).unwrap();
    let seeder = env.admin.pubkey();
    let other = env
        .create_market(mint, TOKEN_2022, &params(seeder))
        .unwrap();
    assert_hook_refused(seed(&mut env, &mint, &other), HookError::TransferRefused);
}

#[test]
fn every_hook_instruction_on_a_buy_wall_home_stays_under_its_ceiling() {
    let mut env = hook_env();
    let (mint, market) = contained_market(&mut env);
    let args = BindArgs::new(&env, mint, &market);
    let bind_ix = bind_instruction(&env, &args);
    let (_, logs) = env.send_logged(&[bind_ix], &[]).unwrap();
    let (bind_costs, _) = hook_runs(&logs);
    seed(&mut env, &mint, &market).unwrap();
    let launched = Launched { mint, market };
    let alice = trader(&mut env, &launched.mint, 1_000 * SOL);

    // A buy runs the hook once, out of the vault, at the fourth call level: router, buy wall
    // AMM, Token-2022, hook.
    let (result, logs) = env
        .swap_logged(
            &launched.market,
            &alice,
            (1, 0),
            TradeMode::ExactIn,
            20 * SOL,
            0,
        )
        .unwrap();
    let (buy_costs, buy_depths) = hook_runs(&logs);
    assert_eq!(buy_depths, vec![4]);
    // A sell runs it once, into the vault: Pipeline's fee on a market quoted in wrapped SOL
    // is taken in SOL, so the token never moves into its fee account.
    let (_, logs) = env
        .swap_logged(
            &launched.market,
            &alice,
            (0, 1),
            TradeMode::ExactIn,
            result.received,
            0,
        )
        .unwrap();
    let (sell_costs, sell_depths) = hook_runs(&logs);
    assert_eq!(sell_depths, vec![3]);

    while env.state(&launched.market).fees_collected() < u128::from(GOAL) {
        let bought = buy(&mut env, &launched, &alice, 20 * SOL);
        sell(&mut env, &launched, &alice, bought);
    }
    let sender = stranger(&mut env);
    let (unlock_costs, _) = hook_runs(&unlock_by(&mut env, &launched, &sender).unwrap());

    eprintln!(
        "bind {bind_costs:?}, Execute on a buy {buy_costs:?} and a sell {sell_costs:?}, unlock by the goal {unlock_costs:?}"
    );
    assert!(bind_costs[0] <= ceilings::BIND);
    assert!(buy_costs[0] <= ceilings::EXECUTE && sell_costs[0] <= ceilings::EXECUTE);
    assert!(unlock_costs[0] <= ceilings::UNLOCK);
}
