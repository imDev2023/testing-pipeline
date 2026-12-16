//! The signing path of a market whose state holds its vaults (#409, `TAX-67`;
//! docs/spec/tax-amm.md, "Addresses"): a market `pipeline_seed_liquidity` created signs every
//! transfer out of its vaults as its market state, and nothing else ever signs for them. The
//! regression tests of the review of that path (docs/security/tax-amm/round-3.md), each named
//! `sos_<finding>`.

mod common;

use common::*;
use pipeline_client::{AccountMeta, Pubkey};
use solana_signer::Signer;
use tax_amm::StrategyError as E;

const AMOUNTS: [u64; 2] = [500_000_000_000, 200_000_000_000];

/// A market graduated from the stand-in launchpad on two SPL Token mints, and a trader
/// holding both mints.
fn seeded(env: &mut Env) -> (Market, solana_keypair::Keypair) {
    let mints = [
        (env.create_mint(&TOKEN), TOKEN),
        (env.create_mint(&TOKEN), TOKEN),
    ];
    let launch = env.launch(mints, AMOUNTS);
    let market = env
        .graduate(&launch, &valid_params(&Pubkey::new_unique()), AMOUNTS)
        .unwrap()
        .market;
    let trader = env.funded_wallet(&market, 10_000_000_000);
    (market, trader)
}

/// A swap of 1,000,000,000 from mint 0 to mint 1 with `edit` applied to its resolved
/// strategy accounts (the output vault, then the vault authority).
fn swap_with_accounts(
    env: &mut Env,
    market: &Market,
    trader: &solana_keypair::Keypair,
    edit: impl FnOnce(&mut Vec<AccountMeta>),
) -> Result<litesvm::types::TransactionMetadata, String> {
    let mut accounts = env
        .resolve_accounts(market, &exact_in(0, 1, 1_000_000_000))
        .unwrap();
    edit(&mut accounts);
    let options = SwapOptions {
        strategy_accounts: Some(accounts),
        ..SwapOptions::default()
    };
    env.swap_with(market, trader, (0, 1), 1_000_000_000, &options)
}

#[test]
fn sos_v03_the_vault_authority_stays_the_resolved_account_and_the_market_state_cannot_replace_it() {
    let mut env = Env::new();
    let (market, trader) = seeded(&mut env);
    // Resolved as for every tax market: the output vault, then the vault authority.
    let resolved = env
        .resolve_accounts(&market, &exact_in(0, 1, 1_000_000_000))
        .unwrap();
    assert_eq!(resolved[0].pubkey, market.vaults[1]);
    assert_eq!(resolved[1].pubkey, market.authority);
    // The market state in the vault authority's place is refused, though it is the signer.
    assert_refused(
        swap_with_accounts(&mut env, &market, &trader, |accounts| {
            accounts[1].pubkey = market.market_state;
        }),
        E::WrongAccount,
    );
    // So is any other account the market state owns as the output vault: here a token account
    // of the output mint someone opened for it and funded.
    let decoy = write_token_account(
        &mut env.svm,
        &market.mints[1],
        &TOKEN,
        &market.market_state,
        1_000_000_000_000,
    )
    .unwrap();
    assert_refused(
        swap_with_accounts(&mut env, &market, &trader, |accounts| {
            accounts[0] = AccountMeta::new(decoy, false);
        }),
        E::WrongAccount,
    );
    assert_eq!(env.balance(&decoy), 1_000_000_000_000);
}

#[test]
fn sos_v03_the_market_state_among_the_hook_accounts_changes_nothing() {
    // A caller may append the market state, writable, after the strategy's accounts, where the
    // output transfer forwards hook accounts: the swap still pays exactly its quote from the
    // output vault, and the market books it as any swap.
    let mut env = Env::new();
    let (market, trader) = seeded(&mut env);
    let quote = env.quote(&market, &exact_in(0, 1, 1_000_000_000)).unwrap();
    let before = env.balance(&market.vaults[1]);
    swap_with_accounts(&mut env, &market, &trader, |accounts| {
        accounts.push(AccountMeta::new(market.market_state, false));
    })
    .unwrap();
    assert_eq!(env.balance(&market.vaults[1]), before - quote.amount_out);
    let state = env.tax_market(&market.market_state);
    assert_eq!(state.swap_count, 1);
    // The tax side is mint 1, so the sale's tax stays in its vault, owed to the slots.
    let owed: u64 = state.owed.iter().sum();
    assert!(owed > 0);
    assert_eq!(env.balance(&market.vaults[1]), state.reserves[1] + owed);
}

#[test]
fn sos_v03_distribute_takes_the_vault_authority_and_never_the_market_state_in_its_place() {
    let mut env = Env::new();
    let (market, trader) = seeded(&mut env);
    env.swap(&market, &trader, (0, 1), 1_000_000_000).unwrap();
    env.swap(&market, &trader, (1, 0), 1_000_000_000).unwrap();
    let state = env.tax_market(&market.market_state);
    let tax_side = state.tax_side as usize;
    let caller = env.funded_wallet(&market, 0);
    let wallet = slot_wallet(&state, 0);
    assert!(state.owed[0] > 0);
    let mut distribute =
        distribute_instruction(&market, tax_side, &caller.pubkey(), 0, &wallet, vec![]);
    distribute.accounts[2].pubkey = market.market_state;
    assert_refused(env.send_meta(&[distribute], &[&caller]), E::WrongAccount);
    // With the vault authority, as every client passes it, the slot is paid in full.
    env.distribute(&market, &caller, 0).unwrap();
    assert_eq!(env.tax_market(&market.market_state).owed[0], 0);
}

#[test]
fn sos_v01_a_build_that_reads_only_router_markets_refuses_a_seeded_one() {
    // A seeded market is version 2 (`SEEDED_MARKET_VERSION`): a build that writes and reads
    // only version 1, as every build from #67 (`410f4b3`, devnet's since 2026-11-23) to #409
    // does, refuses it (`NewerStateVersion`, H069)
    // rather than sign for its vaults as a vault authority that doesn't hold them, and so does
    // the release gate's run of such a build. Stood in for here by the market's version byte
    // set one past what this build reads, which every instruction refuses the same way.
    let mut env = Env::new();
    let (market, trader) = seeded(&mut env);
    let mut account = env.svm.get_account(&market.market_state).unwrap();
    assert_eq!(account.data[8], tax_amm::state::SEEDED_MARKET_VERSION);
    account.data[8] = tax_amm::state::STATE_VERSION + 1;
    env.svm.set_account(market.market_state, account).unwrap();
    assert_refused(
        env.quote(&market, &exact_in(0, 1, 1_000_000_000)),
        E::NewerStateVersion,
    );
    assert_refused(
        env.swap(&market, &trader, (0, 1), 1_000_000_000),
        E::NewerStateVersion,
    );
    let caller = env.funded_wallet(&market, 0);
    assert_refused(env.distribute(&market, &caller, 0), E::NewerStateVersion);
}
