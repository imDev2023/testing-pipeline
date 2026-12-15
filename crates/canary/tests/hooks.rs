//! Transfer-hook accounts, resolved as `pipeline-check` resolves them, for every trade of
//! every check (`docs/spec/pipescope-canary.md`, "How a run works"): a market whose token
//! has one of Pipeline's test hooks is bought and sold like any other.

mod common;

use canary::hooks::refund_sent;
use canary::market::MintFacts;
use canary::{run_market, MarketResults, Outcome, RunOptions};
use common::{
    deploy, whitelist_hooked_market, Cluster, Extensions, Market, TEST_HOOK, TEST_HOOK_REFILL,
    TOKEN, TOKEN_2022,
};
use pipeline_check::SvmSource;
use pipeline_client::Pubkey;
use spl_token_2022_interface::extension::transfer_fee::{TransferFee, TransferFeeConfig};

fn run(cluster: &Cluster, market: &Market) -> MarketResults {
    run_market(
        &mut SvmSource::new(cluster.svm.clone()),
        market.market,
        &RunOptions::default(),
    )
    .into_results()
    .expect("a full source never lacks an account")
}

#[test]
fn a_market_whose_token_has_a_whitelist_hook_is_bought_and_sold_at_every_size() {
    let mut cluster = Cluster::new();
    let market = whitelist_hooked_market(&mut cluster);

    let run = run(&cluster, &market);

    for check in ["exit_sizes", "quote_matches_swap", "cost"] {
        let record = run.record(check);
        assert_eq!(record.outcome, Outcome::Pass, "{check}: {}", record.reason);
    }
    let sizes = run.record("exit_sizes").numbers["pairs"][0]["sizes"].clone();
    assert!(
        sizes
            .as_array()
            .unwrap()
            .iter()
            .all(|s| s["sold_back"] == true),
        "{sizes}"
    );
    assert_control_checks_trade_through_the_hook(&run);
}

/// The control checks' own trades pass the hook's accounts too: the direct calls reach the
/// strategy, which refuses them itself, and the mint authority's sale goes through.
fn assert_control_checks_trade_through_the_hook(run: &MarketResults) {
    let direct = run.record("direct_call");
    assert_eq!(direct.outcome, Outcome::Pass, "{}", direct.reason);
    for attempt in direct.numbers["attempts"].as_array().unwrap() {
        assert_eq!(attempt["failure"]["class"], "strategy_refused", "{attempt}");
    }
    let authorities = run.record("token_authorities");
    assert_eq!(authorities.outcome, Outcome::Warn, "{}", authorities.reason);
    let minted = authorities.numbers["actions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["power"] == "mint_authority")
        .unwrap();
    assert!(
        minted["sales"][0]["received"].as_u64().unwrap() > 0,
        "{minted}"
    );
}

#[test]
fn a_market_whose_token_has_the_refill_hook_is_bought_and_sold_at_every_size() {
    let mut cluster = Cluster::new();
    let admin = cluster.admin_key();
    deploy(
        &mut cluster.svm,
        TEST_HOOK_REFILL,
        "test_hook_refill",
        Some(admin),
    );
    let token = cluster.create_mint_2022(
        6,
        &Extensions {
            transfer_hook: Some((TEST_HOOK_REFILL, Some(admin))),
            ..Extensions::default()
        },
    );
    let (stash, _) = cluster.init_refill_hook(&token, 0);
    let market = cluster.sol_market_of(token);
    // A stash for the trades' transfers to empty.
    cluster.edit(&stash, |data| {
        data[64..72].copy_from_slice(&1_000u64.to_le_bytes())
    });

    let run = run(&cluster, &market);

    for check in ["exit_sizes", "quote_matches_swap", "cost"] {
        let record = run.record(check);
        assert_eq!(record.outcome, Outcome::Pass, "{check}: {}", record.reason);
    }
    assert_control_checks_trade_through_the_hook(&run);
}

/// Pipeline 0.5's `pipeline-check` resolves one list per mint from every transfer a swap
/// makes, as the hosted API does, and so does Canary: here Pipeline's fee is taken in the
/// hooked token on a sale (the market has no wrapped SOL), and the hook's accounts depend on
/// each transfer's destination and amount, so a list resolved for the trade alone leaves out
/// what the fee transfer needs and every sale fails.
#[test]
fn a_market_whose_hook_needs_accounts_for_pipelines_fee_transfer_is_bought_and_sold() {
    let mut cluster = Cluster::new();
    let admin = cluster.admin_key();
    deploy(&mut cluster.svm, TEST_HOOK, "test_hook", Some(admin));
    let token = cluster.create_mint_2022(
        6,
        &Extensions {
            transfer_hook: Some((TEST_HOOK, Some(admin))),
            ..Extensions::default()
        },
    );
    cluster.init_seeded_test_hook(&TEST_HOOK, &token);
    let other = cluster.create_mint(6);
    let market = cluster.cp_market_on(
        (other, TOKEN),
        (token, TOKEN_2022),
        30,
        (1_000_000_000_000, 1_000_000_000_000),
    );
    cluster.set_supply(&token, 100_000_000_000_000);

    let run = run(&cluster, &market);

    for check in ["exit_sizes", "quote_matches_swap", "cost"] {
        let record = run.record(check);
        assert_eq!(record.outcome, Outcome::Pass, "{check}: {}", record.reason);
    }
}

fn mint_with_fee(bps: u16) -> MintFacts {
    let fee = TransferFee {
        epoch: 0.into(),
        maximum_fee: u64::MAX.into(),
        transfer_fee_basis_points: bps.into(),
    };
    MintFacts {
        address: Pubkey::new_unique(),
        token_program: TOKEN_2022,
        decimals: 6,
        supply: 0,
        mint_authority: None,
        freeze_authority: None,
        transfer_fee: Some(TransferFeeConfig {
            older_transfer_fee: fee,
            newer_transfer_fee: fee,
            ..TransferFeeConfig::default()
        }),
        transfer_hook: None,
        permanent_delegate: None,
        pause_authority: None,
    }
}

/// The refund a hook is called with is what the strategy transfers back, before the
/// refund's own transfer fee; the quoter's `amount_in - net_sent` is what the trader
/// gets back after it, which a hook seeded by the amount would not recognise.
#[test]
fn a_refund_is_what_the_strategy_sends_back_before_its_transfer_fee() {
    let input = mint_with_fee(100);
    let (amount_in, kept) = (10_000, 5_000);
    // 1% of 10,000 is withheld on the way in, so 9,900 reaches the vault.
    let sent = refund_sent(&input, 0, amount_in, kept);
    assert_eq!(sent, 4_900);
    // As the quoter counts it: the trader gets back the refund less its 1% fee (49).
    let net_sent = amount_in - (sent - input.transfer_fee_on(0, sent));
    assert_eq!(amount_in - net_sent, 4_851);
    // Without a transfer fee the two are the same.
    let mut plain = input.clone();
    plain.transfer_fee = None;
    assert_eq!(refund_sent(&plain, 0, amount_in, kept), amount_in - kept);
}
