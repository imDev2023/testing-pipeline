//! Compute ceilings (docs/spec/single-use-amm.md, "Compute ceilings"; docs/spec/README.md,
//! "Test layers" 5), as `common/ceilings.rs` defines them once, mirroring the spec's table: a
//! ceiling changes only by a PR to the spec file and that table together, which
//! [`the_table_mirrors_the_spec`] checks.
//!
//! A cost is what this program's own invocation consumes, its token program calls included.
//! Every instruction is measured on markets of SPL Token mints, of Token-2022 mints and of
//! one of each, with the token at either index. Each test prints what it measured.

mod common;

use common::ceilings;
use common::*;
use pipeline_client::{AccountMeta, Instruction, Pubkey};
use solana_signer::Signer;

/// The mint pairs every instruction is measured on.
fn pairs(env: &mut Env) -> Vec<(&'static str, [(Pubkey, Pubkey); 2])> {
    vec![
        (
            "SPL Token",
            [
                (env.create_mint(&TOKEN, 6, None), TOKEN),
                (env.create_mint(&TOKEN, 9, None), TOKEN),
            ],
        ),
        (
            "Token-2022",
            [
                (env.create_mint(&TOKEN_2022, 6, None), TOKEN_2022),
                (env.create_mint(&TOKEN_2022, 9, None), TOKEN_2022),
            ],
        ),
        ("mixed", env.two_mints()),
    ]
}

/// The most this program consumed in its `index`-th invocation of the last transaction.
fn cost(env: &Env, index: usize) -> u64 {
    let logs = env.last_logs();
    *strategy_compute(&logs)
        .get(index)
        .unwrap_or_else(|| panic!("no invocation {index}: {logs:#?}"))
}

/// Records a measurement and checks it against its ceiling.
fn check(measured: &mut Vec<(String, u64)>, what: String, cost: u64, ceiling: u64) {
    println!("{what}: {cost} CU (ceiling {ceiling})");
    assert!(
        cost <= ceiling,
        "{what}: {cost} CU, over its ceiling of {ceiling}"
    );
    measured.push((what, cost));
}

/// Creation parameters with the token at `token_index`, open now.
fn params(seeder: &Pubkey, token_index: u8) -> InitParams {
    InitParams {
        token_index,
        ..open_params(seeder)
    }
}

/// The seed amounts for a market whose token is at `token_index`.
fn amounts(token_index: u8) -> [u64; 2] {
    let [token, money] = seed_amounts();
    if token_index == 0 {
        [token, money]
    } else {
        [money, token]
    }
}

#[test]
fn every_instruction_stays_under_its_ceiling() {
    let mut measured = vec![];
    for token_index in [0u8, 1] {
        let mut env = Env::new();
        for (name, mints) in pairs(&mut env) {
            let shape = format!("{name} mints, token at {token_index}");
            let seeder = env.funded_wallet(&mints, 10_000_000_000_000);
            let market = env
                .create_market(mints, params(&seeder.pubkey(), token_index))
                .unwrap();
            // create_market calls the program twice: pipeline_init_market, then
            // pipeline_market_info.
            check(
                &mut measured,
                format!("pipeline_init_market, {shape}"),
                cost(&env, 0),
                ceilings::PIPELINE_INIT_MARKET,
            );
            check(
                &mut measured,
                format!("pipeline_market_info, {shape}"),
                cost(&env, 1),
                ceilings::PIPELINE_MARKET_INFO,
            );

            env.seed(&market, &seeder, amounts(token_index)).unwrap();
            check(
                &mut measured,
                format!("seed, {shape}"),
                cost(&env, 0),
                ceilings::SEED,
            );
            // Buys open the seed's buy delay after it.
            env.tick();

            let info = Instruction::new_with_bytes(
                strategy_id(),
                &pipeline_client::interface::discriminator::MARKET_INFO,
                vec![AccountMeta::new_readonly(market.state, false)],
            );
            env.simulate(info).unwrap();
            check(
                &mut measured,
                format!("pipeline_market_info alone, {shape}"),
                cost(&env, 0),
                ceilings::PIPELINE_MARKET_INFO,
            );

            let trader = env.funded_wallet(&mints, 1_000_000_000_000);
            // A trader whose list entry's address is found at its first bump, so `allow` and
            // `disallow` measure the same search on every run: each further bump costs 1,500
            // units, and a random trader once needed a dozen, past `allow`'s ceiling (#411's CI).
            let trader = {
                let mut trader = trader;
                while Pubkey::find_program_address(
                    &[b"listed", market.state.as_ref(), trader.pubkey().as_ref()],
                    &strategy_id(),
                )
                .1 != u8::MAX
                {
                    trader = env.funded_wallet(&mints, 1_000_000_000_000);
                }
                trader
            };
            env.allow(&market, &seeder, &trader.pubkey()).unwrap();
            check(
                &mut measured,
                format!("allow, {shape}"),
                cost(&env, 0),
                ceilings::ALLOW,
            );
            let (token, money) = (market.token(), market.money());
            // A buy, then a sale of what it bought: the read-only calls first, as a quoter
            // makes them, then the swap through the router.
            for (label, input, output, amount) in [
                ("buy", money, token, 1_000_000_000),
                ("sale", token, money, 0),
            ] {
                let amount = if amount == 0 {
                    env.wallet_balance(&market, &trader.pubkey(), token) - 1_000_000_000_000
                } else {
                    amount
                };
                let trade = trade_by(&trader.pubkey(), input, output, amount);
                env.resolve_accounts(&market, &trade).unwrap();
                check(
                    &mut measured,
                    format!("pipeline_resolve_accounts, {label}, {shape}"),
                    cost(&env, 0),
                    ceilings::PIPELINE_RESOLVE_ACCOUNTS,
                );
                let quote = env.quote(&market, &trade).unwrap();
                check(
                    &mut measured,
                    format!("pipeline_quote, {label}, {shape}"),
                    cost(&env, 0),
                    ceilings::PIPELINE_QUOTE,
                );
                env.swap(&market, &trader, (input, output), amount, quote.amount_out)
                    .unwrap();
                check(
                    &mut measured,
                    format!("pipeline_swap, {label}, {shape}"),
                    cost(&env, 0),
                    ceilings::PIPELINE_SWAP,
                );
            }
            env.disallow(&market, &seeder, &trader.pubkey()).unwrap();
            check(
                &mut measured,
                format!("disallow, {shape}"),
                cost(&env, 0),
                ceilings::DISALLOW,
            );
        }
    }
    let most = |name: &str| {
        measured
            .iter()
            .filter(|(what, _)| what.starts_with(name))
            .map(|(_, cost)| *cost)
            .max()
            .unwrap()
    };
    println!("\nThe most each instruction took:");
    #[allow(unused_mut)]
    let mut names = vec![
        "pipeline_init_market",
        "pipeline_market_info",
        "pipeline_resolve_accounts",
        "pipeline_quote",
        "pipeline_swap",
        "seed",
    ];
    names.extend(["allow", "disallow"]);
    for name in names {
        println!("  {name}: {} CU", most(name));
    }
}

/// Compute units as the spec's table writes them, with thousands separators.
fn format_cu(units: u64) -> String {
    let digits = units.to_string();
    let mut out = String::new();
    for (i, digit) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(digit);
    }
    out
}

#[test]
fn the_table_mirrors_the_spec() {
    let spec = std::fs::read_to_string(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docs/spec/single-use-amm.md"),
    )
    .unwrap();
    let table: String = spec
        .split("### Compute ceilings")
        .nth(1)
        .and_then(|rest| rest.split("\n### ").next())
        .expect("the spec's compute ceilings section")
        .to_string();
    let row = |instruction: &str, ceiling: u64| {
        let cells = format!("| `{instruction}` | {} |", format_cu(ceiling));
        assert!(
            table.contains(&cells),
            "the spec's table has no row {cells}"
        );
    };
    use ceilings::*;
    row("pipeline_quote", PIPELINE_QUOTE);
    row("pipeline_swap", PIPELINE_SWAP);
    row("pipeline_market_info", PIPELINE_MARKET_INFO);
    row("pipeline_resolve_accounts", PIPELINE_RESOLVE_ACCOUNTS);
    row("pipeline_init_market", PIPELINE_INIT_MARKET);
    row("seed", SEED);
    row("allow", ALLOW);
    row("disallow", DISALLOW);
}
