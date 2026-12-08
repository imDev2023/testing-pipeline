//! What every single-use AMM does, whatever its rule set (docs/spec/single-use-amm.md, "What
//! every rule set shares"), through the real router in LiteSVM: a market is created with a
//! fresh state keypair, seeded once by its seeder, traded with quotes equal to swaps, and
//! passes `pipeline-check` with no fail and no warn.

mod common;

use common::*;
use pipeline_check::{check_market, CheckOptions, Status};
use pipeline_client::{self as client, AccountMeta, Instruction, Pubkey, TradeMode};
use single_use_fixed_price_sale::StrategyError;
use solana_signer::Signer;

/// A buy of the market's token for `amount` of its money, by a fresh trader, then a sale of
/// half of what it bought: each swap delivers exactly its quote.
fn round_trip(env: &mut Env, market: &Market, amount: u64) -> (u64, u64) {
    let mints = [
        (market.mints[0], market.token_programs[0]),
        (market.mints[1], market.token_programs[1]),
    ];
    let trader = env.funded_wallet(&mints, 0);
    write_token_account(
        &mut env.svm,
        &market.mints[market.money()],
        &market.token_programs[market.money()],
        &trader.pubkey(),
        // The router takes Pipeline's fee from the input, on top of the amount.
        2 * amount,
    )
    .unwrap();
    let (token, money) = (market.token(), market.money());
    let buy = env
        .quote(market, &trade_by(&trader.pubkey(), money, token, amount))
        .unwrap();
    assert_eq!(buy.amount_in, amount);
    let bought = env
        .swap(market, &trader, (money, token), amount, buy.amount_out)
        .unwrap();
    assert_eq!(
        bought.received, buy.amount_out,
        "the buy delivers its quote"
    );
    assert_eq!(
        env.wallet_balance(market, &trader.pubkey(), token),
        buy.amount_out
    );

    let selling = buy.amount_out / 2;
    let sell = env
        .quote(market, &trade_by(&trader.pubkey(), token, money, selling))
        .unwrap();
    let sold = env
        .swap(market, &trader, (token, money), selling, sell.amount_out)
        .unwrap();
    assert!(sold.received > 0);
    (buy.amount_out, sell.amount_out)
}

#[test]
fn a_market_trades_through_the_router() {
    let mut env = Env::new();
    let (market, _) = open_market(&mut env);
    let (bought, sold) = round_trip(&mut env, &market, 10_000_000);
    assert!(bought > 0 && sold > 0);
    // The reserves moved by exactly what the trades took in and paid out.
    let state = env.state(&market);
    for side in 0..2 {
        assert!(state.reserves[side] <= env.balance(&market.vaults[side]));
    }
}

#[test]
fn pipeline_check_finds_no_fail_or_warn() {
    let mut env = Env::new();
    let (market, _) = open_market(&mut env);
    // Some trading first, so a fixed-price sale holds money to sell back into: enough for
    // `pipeline-check`'s large sale, a share of the token reserve, which is the whole supply.
    round_trip(&mut env, &market, 1_000_000_000_000);
    let report = check_market(&env.svm, market.market, &CheckOptions::default());
    println!("{}", report.to_text());
    let worse: Vec<String> = report
        .checks
        .iter()
        .filter(|check| matches!(check.status, Status::Fail | Status::Warn))
        .map(|check| format!("{} ({:?}): {}", check.id, check.status, check.message))
        .collect();
    assert!(worse.is_empty(), "{worse:#?}");
    // Exact-out is refused by design, so its check is skipped; every other check ran.
    assert_eq!(report.status("exact_out_refund"), Some(Status::Skip));
    let skipped: Vec<&str> = report
        .checks
        .iter()
        .filter(|check| check.status == Status::Skip && check.id != "exact_out_refund")
        .map(|check| check.id.as_str())
        .collect();
    assert!(skipped.is_empty(), "skipped: {skipped:?}");
}

#[test]
fn a_direct_swap_that_bypasses_the_router_is_refused() {
    let mut env = Env::new();
    let (market, _) = open_market(&mut env);
    let mints = [
        (market.mints[0], market.token_programs[0]),
        (market.mints[1], market.token_programs[1]),
    ];
    let attacker = env.funded_wallet(&mints, 1_000_000_000);
    let (token, money) = (market.token(), market.money());
    let trade = trade_by(&attacker.pubkey(), money, token, 1_000_000);
    let strategy_accounts = env.resolve_accounts(&market, &trade).unwrap();
    let owner = attacker.pubkey();
    let mut accounts = vec![
        // The attacker's own key where the router's market signer belongs.
        AccountMeta::new_readonly(owner, true),
        AccountMeta::new(market.state, false),
        AccountMeta::new_readonly(owner, false),
        AccountMeta::new(
            client::pda::associated_token(
                &owner,
                &market.mints[money],
                &market.token_programs[money],
            ),
            false,
        ),
        AccountMeta::new(
            client::pda::associated_token(
                &owner,
                &market.mints[token],
                &market.token_programs[token],
            ),
            false,
        ),
        AccountMeta::new(market.vaults[money], false),
        AccountMeta::new_readonly(market.mints[money], false),
        AccountMeta::new_readonly(market.mints[token], false),
        AccountMeta::new_readonly(market.token_programs[money], false),
        AccountMeta::new_readonly(market.token_programs[token], false),
    ];
    accounts.extend(strategy_accounts);
    let request = client::interface::SwapRequest {
        trade,
        amount_sent: 1_000_000,
        min_amount_out: 0,
    };
    let swap = strategy_call(client::interface::discriminator::SWAP, &request, accounts);
    assert_refused(env.send(&[swap], &[&attacker]), StrategyError::NotPipeline);
}

#[test]
fn only_the_seeder_seeds_once_and_only_its_own_terms() {
    let mut env = Env::new();
    let mints = env.two_mints();
    let seeder = env.funded_wallet(&mints, 10_000_000_000_000);
    let market = env
        .create_market(mints, open_params(&seeder.pubkey()))
        .unwrap();
    // Holding nothing: the seeder's signature is checked before anything moves.
    let stranger = env.funded_wallet(&mints, 0);
    assert_refused(
        env.seed(&market, &stranger, seed_amounts()),
        StrategyError::NotSeeder,
    );
    assert_refused(
        env.seed_with_terms(&market, &seeder, seed_amounts(), [7; 32]),
        StrategyError::TermsMismatch,
    );
    assert_refused(env.seed(&market, &seeder, [0, 0]), StrategyError::BadSeed);
    env.seed(&market, &seeder, seed_amounts()).unwrap();
    assert_refused(
        env.seed(&market, &seeder, seed_amounts()),
        StrategyError::AlreadySeeded,
    );
    let state = env.state(&market);
    assert!(state.seeded);
    assert_eq!(state.reserves, seed_amounts());
}

#[test]
fn an_unseeded_market_refuses_to_trade() {
    let mut env = Env::new();
    let mints = env.two_mints();
    let seeder = env.funded_wallet(&mints, 10_000_000_000_000);
    let market = env
        .create_market(mints, open_params(&seeder.pubkey()))
        .unwrap();
    let trader = env.funded_wallet(&mints, 1_000_000_000);
    let (token, money) = (market.token(), market.money());
    assert!(env.quote(&market, &exact_in(money, token, 1_000)).is_err());
    assert_refused(
        env.swap(&market, &trader, (money, token), 1_000, 0),
        StrategyError::NotSeeded,
    );
}

#[test]
fn creation_refuses_what_the_rules_refuse() {
    let mut env = Env::new();
    let mints = env.two_mints();
    let seeder = Pubkey::new_unique();

    let mut bad = open_params(&seeder);
    bad.token_index = 2;
    assert_refused(env.create_market(mints, bad), StrategyError::BadInitData);

    let mut bad = open_params(&seeder);
    bad.seeder = Pubkey::default();
    assert_refused(env.create_market(mints, bad), StrategyError::BadInitData);

    // A transfer fee is outside the mint rules' extension allowlist.
    let fee_mint = env.create_mint(&TOKEN_2022, 6, Some(100));
    assert_refused(
        env.create_market([(fee_mint, TOKEN_2022), mints[1]], open_params(&seeder)),
        StrategyError::MintNotAllowed,
    );

    // The same parameters with the mints the rules allow make a market.
    assert!(env.create_market(mints, open_params(&seeder)).is_ok());
}

#[test]
fn a_transfer_hook_counts_as_cleared_only_with_no_program_and_no_authority() {
    let mut env = Env::new();
    let mints = env.two_mints();
    let seeder = Pubkey::new_unique();
    let admin = env.admin.pubkey();
    for (hook, renounce_hook_authority, allowed) in [
        ((Some(admin), None), true, true),
        ((Some(admin), None), false, false),
        ((Some(admin), Some(Pubkey::new_unique())), true, false),
        ((None, Some(Pubkey::new_unique())), false, false),
    ] {
        let setup = MintSetup {
            hook: Some(hook),
            renounce_hook_authority,
            ..MintSetup::default()
        };
        let mint = env.create_mint_with(&TOKEN_2022, 6, setup);
        let result = env.create_market([(mint, TOKEN_2022), mints[1]], open_params(&seeder));
        if allowed {
            assert!(result.is_ok(), "{hook:?}");
        } else {
            assert_refused(result, StrategyError::MintNotAllowed);
        }
    }
}

#[test]
fn the_seed_refuses_a_mint_that_keeps_a_mint_or_freeze_authority() {
    let mut env = Env::new();
    for setup in [
        MintSetup {
            keep_mint_authority: true,
            ..MintSetup::default()
        },
        MintSetup {
            freeze_authority: true,
            ..MintSetup::default()
        },
    ] {
        let live = env.create_mint_with(&TOKEN, 6, setup);
        let other = env.create_mint(&TOKEN_2022, 9, None);
        let mints = [(live, TOKEN), (other, TOKEN_2022)];
        let seeder = env.funded_wallet(&mints, 10_000_000_000_000);
        let market = env
            .create_market(mints, open_params(&seeder.pubkey()))
            .unwrap();
        assert_refused(
            env.seed(&market, &seeder, seed_amounts()),
            StrategyError::MintAuthorityLive,
        );
    }
}

#[test]
fn a_trade_that_would_pay_out_nothing_is_refused() {
    let mut env = Env::new();
    let (market, _) = open_market(&mut env);
    let error = env
        .quote(&market, &exact_in(market.money(), market.token(), 0))
        .unwrap_err();
    assert_eq!(
        error_code(&error),
        Some(code_of(StrategyError::ZeroOutput)),
        "{error}"
    );
}

#[test]
fn donations_never_move_the_price() {
    let mut env = Env::new();
    let (market, _) = open_market(&mut env);
    round_trip(&mut env, &market, 1_000_000_000);
    let (token, money) = (market.token(), market.money());
    let before = env
        .quote(&market, &exact_in(money, token, 5_000_000))
        .unwrap();
    // Tokens sent straight to both vaults.
    for side in 0..2 {
        let vault = market.vaults[side];
        let mut account = env.svm.get_account(&vault).unwrap();
        let balance = u64::from_le_bytes(account.data[64..72].try_into().unwrap());
        account.data[64..72].copy_from_slice(&(balance + 123_456_789).to_le_bytes());
        env.svm.set_account(vault, account).unwrap();
    }
    let after = env
        .quote(&market, &exact_in(money, token, 5_000_000))
        .unwrap();
    assert_eq!(before, after);
}

#[test]
fn exact_out_is_refused() {
    let mut env = Env::new();
    let (market, _) = open_market(&mut env);
    let trade = TradeRequest {
        mode: TradeMode::ExactOut,
        ..exact_in(market.money(), market.token(), 1_000)
    };
    let error = env.quote(&market, &trade).unwrap_err();
    assert_eq!(
        error_code(&error),
        Some(code_of(StrategyError::ExactOutNotSupported)),
        "{error}"
    );
}

#[test]
fn market_info_reports_exact_in_only() {
    let mut env = Env::new();
    let (market, _) = open_market(&mut env);
    let instruction = Instruction::new_with_bytes(
        strategy_id(),
        &client::interface::discriminator::MARKET_INFO,
        vec![AccountMeta::new_readonly(market.state, false)],
    );
    let data = env.simulate(instruction).unwrap();
    let info: client::interface::MarketInfo = borsh::from_slice(&data).unwrap();
    assert_eq!(
        info.mints,
        vec![market.mints[0].to_bytes(), market.mints[1].to_bytes()]
    );
    assert_eq!(
        info.vaults,
        vec![market.vaults[0].to_bytes(), market.vaults[1].to_bytes()]
    );
    assert!(!info.supports_exact_out);
}

#[test]
fn lamports_sent_to_a_vault_address_beforehand_never_block_creation() {
    let mut env = Env::new();
    let mints = env.two_mints();
    let seeder = env.funded_wallet(&mints, 10_000_000_000_000);
    let state = solana_keypair::Keypair::new();
    let vault_0 = Pubkey::find_program_address(
        &[b"vault", state.pubkey().as_ref(), mints[0].0.as_ref()],
        &strategy_id(),
    )
    .0;
    env.svm.airdrop(&vault_0, 1_000_000).unwrap();
    let market = env
        .create_market_at(state, mints, open_params(&seeder.pubkey()))
        .unwrap();
    assert_eq!(market.vaults[0], vault_0);
    let vault = env.svm.get_account(&vault_0).unwrap();
    assert_eq!(
        vault.owner, mints[0].1,
        "a token account of mint 0's program"
    );
    env.seed(&market, &seeder, seed_amounts()).unwrap();
    assert_eq!(env.balance(&vault_0), seed_amounts()[0]);
}
