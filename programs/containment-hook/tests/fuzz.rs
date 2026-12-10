//! The stateful invariant fuzzer of contained tokens (docs/spec/containment-hook.md,
//! "Invariants"; docs/spec/README.md, "Test layers" 3 and 5): long random sequences of
//! everything anyone can do to a contained token and its home market, as real transactions
//! through the router copied from devnet in LiteSVM, with the bar's three invariants, the
//! hook's five, the three its hardening added (#74) and the tax AMM's own checked after every
//! step. What it covers is `support/fuzz.rs`; the harness it runs on is the tax AMM's
//! (`tax-amm/tests/common/fuzz/`).
//!
//! A second product puts the contained token on a buy wall AMM home market
//! (`buy_wall_support/fuzz.rs`, on the buy wall AMM's test support), with the buy wall AMM's
//! ledger invariants (`buy-wall-amm/tests/common/ledgers.rs`, which its own fuzzer shares)
//! before the hook's five, its hardening's three and the same two step checks; each of its
//! invariants is shown to catch a deliberate fault.
//!
//! A plain `cargo test` runs 1,000 sequences of up to 50 steps on tax markets and 3,000 of
//! up to 50 on buy wall markets, each spread over every core. `PROPTEST_CASES` and `FUZZ_STEPS`
//! change both, `FUZZ_THREADS` the threads, and `FUZZ_INVARIANTS` checks only the invariants
//! it names, each product's test failing on a name it does not have.

// Both test supports load the compute ceilings' one table (`support/ceiling_table.rs`), so
// each product checks the same ceilings.
#![allow(clippy::duplicate_mod)]

#[path = "buy_wall_support/fuzz.rs"]
mod buy_wall_fuzz;
mod buy_wall_support;
#[path = "support/fuzzing.rs"]
mod fuzzing;
mod support;

use std::collections::BTreeMap;
use std::sync::Mutex;

use fuzzing::fuzz::*;
use fuzzing::harness::fuzz::tax::*;
use fuzzing::harness::fuzz::{fuzz_in_parallel, replay, sizes, threads, Product};
// Both products name these; the hook's are meant here.
use fuzzing::fuzz::{self as hook};
use support::mint_hook;

#[test]
fn the_invariants_hold_after_every_step_of_every_sequence() {
    let (cases, steps) = sizes(hook::DEFAULT_CASES, hook::DEFAULT_STEPS);
    let threads = threads();
    let started = std::time::Instant::now();
    // What the run measured and did, from every thread.
    #[derive(Default)]
    struct Run {
        sequences: u32,
        unlocked: u32,
        max_costs: BTreeMap<&'static str, u64>,
        tally: BTreeMap<String, u32>,
    }
    let run = Mutex::new(Run::default());
    fuzz_in_parallel::<ContainmentHook>(cases, steps, threads, |world| {
        let mut run = run.lock().unwrap();
        run.sequences += 1;
        if mint_hook(&world.tax.env, &world.mint).is_some_and(|hook| hook.program.is_none()) {
            run.unlocked += 1;
        }
        for (label, count) in world.tally.iter().chain(&world.tax.tally) {
            *run.tally.entry(label.clone()).or_default() += count;
        }
        for (&name, &cost) in &world.max_costs {
            let max = run.max_costs.entry(name).or_default();
            *max = (*max).max(cost);
        }
    });
    let run = run.into_inner().unwrap();
    // What the hardening of #74 added must have happened in a run of the default size or
    // more: sales paying Pipeline's fee on each side, through `swap` and through `route`
    // (ST-6), and the two attempts on ownership refused (H092).
    if cases >= hook::DEFAULT_CASES {
        for label in [
            hook::SELL_FEE_IN_THE_TOKEN,
            hook::ROUTED_SELL_FEE_IN_THE_TOKEN,
            hook::SELL_FEE_IN_WRAPPED_SOL,
            hook::ROUTED_SELL_FEE_IN_WRAPPED_SOL,
            "swap through route: settled",
            "buy into an account whose owner can change: DestinationOwnerCanChange",
            "SetAuthority(AccountOwner) on a holder's account: ImmutableOwner",
        ] {
            assert!(
                run.tally.get(label).is_some_and(|&count| count > 0),
                "no step of the run did this: {label}"
            );
        }
    }
    println!(
        "{} sequences of up to {steps} steps passed in {:.0?} on {threads} threads; {} ended unlocked",
        run.sequences,
        started.elapsed(),
        run.unlocked
    );
    for (label, count) in &run.tally {
        println!("{count:>8}  {label}");
    }
    for (name, ceiling) in [
        ("execute", support::ceilings::EXECUTE),
        ("bind", support::ceilings::BIND),
        ("unlock", support::ceilings::UNLOCK),
    ] {
        match run.max_costs.get(name) {
            Some(cost) => println!("{name}: at most {cost} CU of its {ceiling}"),
            None => println!("{name}: never ran"),
        }
    }
}

#[test]
fn the_invariants_are_the_specs_then_the_hardenings() {
    let names: Vec<&str> = ContainmentHook::invariants()
        .iter()
        .map(|i| i.name)
        .collect();
    // The bar's three come first, as the tax AMM checks them.
    assert_eq!(&names[..3], &fuzzing::harness::fuzz::tax::INVARIANTS[..3]);
    // Then the hook's five, after the rest of the tax AMM's, in the spec's order.
    let at = names
        .iter()
        .position(|&n| n == hook::INVARIANTS[0])
        .unwrap();
    assert_eq!(&names[at..at + 5], &hook::INVARIANTS[..]);
    // Then the three the hardening of #74 added.
    assert_eq!(&names[at + 5..at + 8], &hook::HARDENING_INVARIANTS[..]);
    let spec = std::fs::read_to_string(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../docs/spec/containment-hook.md"),
    )
    .unwrap();
    let section = spec
        .split("### Invariants")
        .nth(1)
        .and_then(|rest| rest.split("\n### ").next())
        .unwrap();
    let numbered = section
        .lines()
        .filter(|line| line.chars().next().is_some_and(|c| c.is_ascii_digit()))
        .count();
    assert_eq!(numbered, 5, "the spec lists five of its own");
}

/// The fuzzer's first failure (2026-11-16), minimised: a holder's `transfer_checked` to their
/// own account settled while the token was contained, where the fuzzer expected the hook to
/// refuse it. Token-2022 completes a transfer from an account to itself before it calls any
/// hook, so nothing moves and the hook never runs; the spec now says so ("What this allows",
/// and invariant 2), and the fuzzer expects it.
#[test]
fn regression_a_transfer_to_the_same_account_moves_nothing_and_skips_the_hook() {
    replay::<ContainmentHook>(
        &HookShape {
            tax: Shape {
                mints: [Outside, SplToken],
                tax_side: 1,
                ranges: [[0, 0], [0, 0]],
                rates: [0, 0],
                recipients: 1,
                weights: [1, 1, 1, 1, 1],
                burn: false,
                tax_authority: false,
                virtual_side: 0,
                virtual_reserve: 0,
                seed: [1000, 1000],
                creation: CreateAndSeed,
                keys: 0,
            },
            contained: 0,
            unlock_goal: 1,
            deadline_after: 1,
        },
        &[Transfer {
            from: 2,
            own: false,
            to: Holder(2),
            size: Dust(1),
            tail: Complete,
        }],
    );
}

/// The fuzzer's second failure (2026-11-16), minimised: on a market created without its seed,
/// the deadline came and went, the token was unlocked, and the seeder sent away part of what
/// it was to seed, so the seed failed for want of funds where the tax AMM's model expected it
/// to settle. The model now expects a seed bigger than the seeder holds to be refused with
/// `InsufficientFunds`, which only a product built on the tax AMM, whose transfers let the
/// seeder spend its seed first, can reach.
#[test]
fn regression_the_seeder_keeps_its_seed_until_the_seed() {
    replay::<ContainmentHook>(
        &HookShape {
            tax: Shape {
                mints: [Outside, SplToken],
                tax_side: 1,
                ranges: [[0, 0], [0, 0]],
                rates: [0, 0],
                recipients: 1,
                weights: [1, 1, 1, 1, 1],
                burn: false,
                tax_authority: false,
                virtual_side: 0,
                virtual_reserve: 0,
                seed: [1000, 1000],
                creation: CreateOnly,
                keys: 0,
            },
            contained: 0,
            unlock_goal: 1,
            deadline_after: 1,
        },
        &[
            ToDeadline { offset: 0 },
            Unlock {
                caller: 0,
                state: RecordedState,
            },
            Transfer {
                from: 54,
                own: false,
                to: Holder(143),
                size: Dust(1),
                tail: Complete,
            },
            Tax(Seed {
                who: Seeder,
                empty_side: None,
            }),
        ],
    );
}

/// The fuzzer's third failure (2026-11-16), minimised: the seeder sent one unit of its seed
/// straight into the home vault while the token was contained, as the hook allows, then
/// seeded with its quote side left empty, and the token program refused the first side for
/// want of funds where the tax AMM's model expected `ZeroSeed` for the second. The model now
/// takes the sides in the program's order, each side's transfer before its check that
/// something arrived.
#[test]
fn regression_a_seed_is_judged_side_by_side() {
    replay::<ContainmentHook>(
        &HookShape {
            tax: Shape {
                mints: [Outside, SplToken],
                tax_side: 1,
                ranges: [[0, 0], [0, 0]],
                rates: [0, 0],
                recipients: 1,
                weights: [1, 1, 1, 1, 1],
                burn: false,
                tax_authority: false,
                virtual_side: 0,
                virtual_reserve: 0,
                seed: [1000, 1000],
                creation: CreateOnly,
                keys: 0,
            },
            contained: 0,
            unlock_goal: 1,
            deadline_after: 1,
        },
        &[
            Transfer {
                from: 76,
                own: false,
                to: HomeVault,
                size: Dust(1),
                tail: Complete,
            },
            Tax(Seed {
                who: Seeder,
                empty_side: Some(1),
            }),
        ],
    );
}

/// The buy wall home product's invariants: the buy wall AMM's ledger invariants, then the
/// hook's five under the tax market product's names, its hardening's three and the two step
/// checks, in that order.
#[test]
fn buy_wall_home_invariants_are_the_ledgers_then_the_hooks() {
    let names: Vec<&str> = buy_wall_fuzz::BuyWallHome::invariants()
        .iter()
        .map(|i| i.name)
        .collect();
    let expected: Vec<&str> = buy_wall_fuzz::LEDGER_INVARIANTS
        .iter()
        .chain(&hook::INVARIANTS)
        .chain(&hook::HARDENING_INVARIANTS)
        .chain(&buy_wall_fuzz::STEP_INVARIANTS)
        .copied()
        .collect();
    assert_eq!(names, expected);
}

#[test]
fn buy_wall_home_invariants_hold_after_every_step_of_every_sequence() {
    use buy_wall_fuzz::BuyWallHome;
    let (cases, steps) = sizes(buy_wall_fuzz::DEFAULT_CASES, buy_wall_fuzz::DEFAULT_STEPS);
    let threads = threads();
    let started = std::time::Instant::now();
    #[derive(Default)]
    struct Run {
        sequences: u32,
        unlocked: u32,
        max_costs: BTreeMap<&'static str, u64>,
        tally: BTreeMap<String, u32>,
    }
    let run = Mutex::new(Run::default());
    fuzz_in_parallel::<BuyWallHome>(cases, steps, threads, |world| {
        let mut run = run.lock().unwrap();
        run.sequences += 1;
        if world.bound.unlocked_at.is_some()
            || buy_wall_support::config(&world.env, &world.mint)
                .unlocked_at
                .is_some()
        {
            run.unlocked += 1;
        }
        for (label, count) in &world.tally {
            *run.tally.entry(label.clone()).or_default() += count;
        }
        for (&name, &cost) in &world.max_costs {
            let max = run.max_costs.entry(name).or_default();
            *max = (*max).max(cost);
        }
    });
    let run = run.into_inner().unwrap();
    // What the buy wall home market adds must have happened in a run of the default size:
    // staking refused while contained (HOOK-60), the reward share never paid out, since it
    // goes to the stake pool (finding C001 of #374), and streamed to stakers once unlocked,
    // both ways of trading, the unlock by the market's fees or deadline.
    if cases >= buy_wall_fuzz::DEFAULT_CASES {
        for label in [
            "Stake: TransferRefused",
            "StreamRewards: DestinationOwnerCanChange",
            "PayRewards: RewardsAreStaked",
            "StreamRewards: settled",
            "BuyIntoSecond: DestinationOwnerCanChange",
            "Transfer { to_inside: false }: TransferRefused",
            "Swap { buy: true }: settled",
            "Swap { buy: false }: settled",
            buy_wall_fuzz::CONTAINED_SALE_SETTLED,
            "Unlock: settled",
            "Unlock: UnlockNotDue",
            "PlaceWall: settled",
            "Settle: settled",
        ] {
            assert!(
                run.tally.get(label).is_some_and(|&count| count > 0),
                "no step of the run did this: {label}"
            );
        }
    }
    println!(
        "{} buy wall home sequences of up to {steps} steps passed in {:.0?} on {threads} threads; {} ended unlocked",
        run.sequences,
        started.elapsed(),
        run.unlocked
    );
    for (label, count) in &run.tally {
        println!("{count:>8}  {label}");
    }
    for (name, ceiling) in [
        ("execute", support::ceilings::EXECUTE),
        ("unlock", support::ceilings::UNLOCK),
    ] {
        match run.max_costs.get(name) {
            Some(cost) => println!("{name}: at most {cost} CU of its {ceiling}"),
            None => println!("{name}: never ran"),
        }
    }
}

/// Each of the buy wall home product's invariants catches a deliberate fault: a world of a
/// fixed shape is brought to a step that every invariant passes, then what the step left
/// (its snapshots, its outcome or the world itself) is changed as a faulty hook or buy wall
/// AMM would have left it, and that invariant must refuse it. Every invariant has its fault.
#[test]
fn buy_wall_home_each_invariant_catches_a_deliberate_fault() {
    use buy_wall_fuzz::{
        ledgers, BuyWallHome, BuyWallWorld, BwOutcome, BwSnapshot, BwStep, Dest, Given, Size, Tail,
    };
    use fuzzing::harness::fuzz::{Checked, Invariant};
    type Corrupt = fn(&mut BuyWallWorld, &mut BwSnapshot, &mut BwSnapshot, &mut BwOutcome);
    let shape = fault_shape();
    let buy = BwStep::Swap {
        wallet: 0,
        buy: true,
        size: Size::Part {
            mantissa: 1,
            exp: 4,
        },
    };
    let sell = BwStep::Swap {
        wallet: 0,
        buy: false,
        size: Size::Part {
            mantissa: 1,
            exp: 2,
        },
    };
    let place = BwStep::PlaceWall {
        by_trader: false,
        next_slot: true,
    };
    let faults: Vec<(&str, Vec<BwStep>, BwStep, Corrupt)> = vec![
        (
            "value_is_conserved",
            vec![],
            buy.clone(),
            |_, _, after, _| after.supply += 1,
        ),
        (
            "each_quote_is_its_swap",
            vec![],
            buy.clone(),
            |_, _, _, outcome| {
                let quoted = outcome.quoted.as_mut().unwrap();
                quoted.swap = quoted.swap.clone().map(|delivered| delivered + 1);
            },
        ),
        (
            "the_vaults_hold_their_ledgers",
            vec![],
            buy.clone(),
            |_, _, after, _| after.token_vault = ledgers::token_ledgers(&after.state) - 1,
        ),
        (
            "lifetime_totals_never_fall",
            vec![buy.clone()],
            sell.clone(),
            |_, before, after, _| {
                after.state.fees_collected = (before.state.fees_collected() - 1).to_le_bytes()
            },
        ),
        (
            "the_parameters_never_change",
            vec![],
            buy.clone(),
            |_, _, after, _| after.state.fee_bps = 101u16.to_le_bytes(),
        ),
        (
            "outside_a_swap_the_curve_and_counters_stand_still",
            vec![buy.clone()],
            place.clone(),
            |_, _, after, _| after.state.sqrt_price = (after.state.sqrt_price() + 1).to_le_bytes(),
        ),
        (
            "a_swap_moves_the_counters_and_ledgers_by_its_trades",
            vec![],
            buy.clone(),
            |_, _, after, _| {
                after.state.fees_collected = (after.state.fees_collected() + 1).to_le_bytes()
            },
        ),
        (
            "the_market_state_is_sound",
            vec![],
            buy.clone(),
            |_, _, after, _| after.state.reserve[0] = 1,
        ),
        (
            hook::INVARIANTS[0],
            vec![buy.clone()],
            sell.clone(),
            // A token moved from a holder's account into another wallet's.
            |_, _, after, _| {
                after.balances[2] -= 1;
                after.balances[3] += 1;
            },
        ),
        (
            hook::INVARIANTS[1],
            vec![buy.clone()],
            BwStep::Transfer {
                from: 0,
                second: false,
                to: Dest::Wallet(1),
                size: Size::Dust(5),
                tail: Tail::OtherConfig,
            },
            |_, _, _, outcome| outcome.result = Ok(()),
        ),
        (
            hook::INVARIANTS[2],
            vec![],
            buy.clone(),
            // The goal, at its offset in the config, changed.
            |_, _, after, _| after.config[201] ^= 1,
        ),
        (
            hook::INVARIANTS[3],
            vec![],
            BwStep::Unlock {
                caller: 0,
                state: Given::Recorded,
            },
            |_, _, _, outcome| outcome.result = Ok(()),
        ),
        (
            hook::INVARIANTS[4],
            vec![buy.clone()],
            buy.clone(),
            // The config, in the VM, names another vault: the hook refuses every sale.
            |world, _, _, _| {
                let config = world.config;
                let mut account = world.env.svm.get_account(&config).unwrap();
                account.data[105] ^= 1;
                world.env.svm.set_account(config, account).unwrap();
            },
        ),
        (
            hook::HARDENING_INVARIANTS[0],
            vec![],
            buy.clone(),
            |_, _, after, _| {
                after.hook_owned.push((
                    pipeline_client::Pubkey::new_unique(),
                    containment_hook::state::VALIDATION_DATA.to_vec(),
                ))
            },
        ),
        (
            hook::HARDENING_INVARIANTS[1],
            vec![],
            buy.clone(),
            |world, _, after, _| {
                let second = world.second_accounts[0];
                let account = after.token_accounts.get_mut(&second).unwrap();
                account.amount = 5;
                assert!(!account.owner_fixed);
            },
        ),
        (
            hook::HARDENING_INVARIANTS[2],
            vec![buy.clone()],
            sell.clone(),
            // The hook ran twice: the sale paid a fee in the token through it.
            |_, _, _, outcome| outcome.hook_costs.push(("execute", 5_000)),
        ),
        (
            buy_wall_fuzz::STEP_INVARIANTS[0],
            vec![buy.clone()],
            BwStep::Stake {
                wallet: 0,
                size: Size::All,
            },
            // A stake let into the stake vault while contained.
            |_, _, _, outcome| outcome.result = Ok(()),
        ),
        (
            buy_wall_fuzz::STEP_INVARIANTS[1],
            vec![],
            buy.clone(),
            |_, _, _, outcome| {
                outcome.hook_costs = vec![("execute", support::ceilings::EXECUTE + 1)]
            },
        ),
    ];
    let checks: Vec<Invariant<BuyWallHome>> = BuyWallHome::invariants();
    let covered: Vec<&str> = faults.iter().map(|(name, ..)| *name).collect();
    for invariant in &checks {
        assert!(
            covered.contains(&invariant.name),
            "no deliberate fault for {}",
            invariant.name
        );
    }
    let check_all =
        |world: &BuyWallWorld, before: &BwSnapshot, after: &BwSnapshot, outcome: &BwOutcome| {
            let checked = Checked {
                world,
                before,
                after,
                outcome,
            };
            checks
                .iter()
                .map(|i| (i.name, (i.check)(&checked)))
                .collect::<Vec<_>>()
        };
    for (name, prefix, step, corrupt) in faults {
        let mut world = BuyWallHome::world(&shape).unwrap();
        for earlier in &prefix {
            let before = BuyWallHome::snapshot(&world);
            let outcome = BuyWallHome::apply(&mut world, earlier);
            let after = BuyWallHome::snapshot(&world);
            for (n, held) in check_all(&world, &before, &after, &outcome) {
                assert!(
                    held.is_ok(),
                    "{n} broke before the fault of {name}: {held:?}"
                );
            }
        }
        let mut before = BuyWallHome::snapshot(&world);
        let mut outcome = BuyWallHome::apply(&mut world, &step);
        let mut after = BuyWallHome::snapshot(&world);
        for (n, held) in check_all(&world, &before, &after, &outcome) {
            assert!(
                held.is_ok(),
                "{n} broke on the step before the fault of {name}: {held:?}"
            );
        }
        corrupt(&mut world, &mut before, &mut after, &mut outcome);
        let invariant = checks.iter().find(|i| i.name == name).unwrap();
        let caught = (invariant.check)(&Checked {
            world: &world,
            before: &before,
            after: &after,
            outcome: &outcome,
        });
        match caught {
            Err(why) => println!("{name} caught its fault: {why}"),
            Ok(()) => panic!("{name} let its deliberate fault through: {outcome:?}"),
        }
    }
}

/// The buy wall home world the deliberate-fault tests start from.
fn fault_shape() -> buy_wall_fuzz::BuyWallShape {
    buy_wall_fuzz::BuyWallShape {
        fee_bps: 100,
        wall_split_bps: 5_000,
        reward_share_bps: 1_500,
        cap_floor_bps: 2_000,
        cap_decay_bps: 2_000,
        staked: true,
        wallet_offered: false,
        unlock_goal: 1_000_000_000,
        deadline_after: 30 * 86_400,
        keys: 7,
    }
}

/// The buy wall home product's invariant `name`, checked on one step.
fn buy_wall_check(
    name: &str,
    world: &buy_wall_fuzz::BuyWallWorld,
    before: &buy_wall_fuzz::BwSnapshot,
    after: &buy_wall_fuzz::BwSnapshot,
    outcome: &buy_wall_fuzz::BwOutcome,
) -> Result<(), String> {
    use fuzzing::harness::fuzz::Checked;
    let checks = buy_wall_fuzz::BuyWallHome::invariants();
    let invariant = checks.iter().find(|i| i.name == name).unwrap();
    (invariant.check)(&Checked {
        world,
        before,
        after,
        outcome,
    })
}

/// What each signer holds of the contained token in `snapshot`, by signer index: their
/// associated token accounts follow the [`buy_wall_fuzz::INSIDE`] accounts.
fn signer_holdings(
    world: &buy_wall_fuzz::BuyWallWorld,
    snapshot: &buy_wall_fuzz::BwSnapshot,
) -> Vec<u64> {
    let at = buy_wall_fuzz::INSIDE;
    snapshot.balances[at..at + world.signers().len()].to_vec()
}

/// A buy by the first trader, which every invariant passes.
fn fault_buy() -> buy_wall_fuzz::BwStep {
    buy_wall_fuzz::BwStep::Swap {
        wallet: 0,
        buy: true,
        size: buy_wall_fuzz::Size::Part {
            mantissa: 1,
            exp: 4,
        },
    }
}

/// C020 (#374): spec invariant 5 must not pass a buy wall AMM build that refuses both the
/// quote and the swap of a contained token's sale above some size, a honeypot for its largest
/// holders that every fixed-size sell of the gates misses (C048). The world is served as such
/// a build would serve it, refusing the sales of the largest holding and nothing smaller, and
/// `every_holder_can_sell_into_the_home_market` must refuse, where it once skipped every
/// holder whose quote was refused for any reason.
#[test]
fn sos_c020_a_build_refusing_large_contained_sales_breaks_every_holder_can_sell() {
    use buy_wall_fuzz::BuyWallHome;
    let mut world = BuyWallHome::world(&fault_shape()).unwrap();
    let before = BuyWallHome::snapshot(&world);
    let outcome = BuyWallHome::apply(&mut world, &fault_buy());
    let after = BuyWallHome::snapshot(&world);
    let name = hook::INVARIANTS[4];
    buy_wall_check(name, &world, &before, &after, &outcome)
        .expect("the invariant holds on the sound build");
    let holdings = signer_holdings(&world, &after);
    let largest = *holdings.iter().max().unwrap();
    assert!(
        holdings.iter().any(|&h| h > 0 && h < largest),
        "a smaller holder still sells: {holdings:?}"
    );
    world.refuse_contained_sales_above = Some(largest - 1);
    let caught = buy_wall_check(name, &world, &before, &after, &outcome);
    match caught {
        Err(why) => {
            assert!(why.contains(buy_wall_fuzz::SALE_FAULT), "{why}");
            println!("{name} caught the fault: {why}");
        }
        Ok(()) => panic!("{name} let a build refusing the largest holder's sale through"),
    }
}

/// C020 (#374): a contained sale whose quote and swap are both refused is a refused sale, not
/// a quote equal to its swap, unless the refusal is one the buy wall AMM's own exit rule
/// names (`POOL4-36`): the price bound, or a sale worth nothing. The sale of the largest
/// holding, through the router, on a world served as a build refusing it would serve it, must
/// fail `each_quote_is_its_swap`, its failure naming the injected fault; the same pair refused
/// for either named reason passes.
#[test]
fn sos_c020_a_refused_contained_sale_breaks_each_quote_is_its_swap() {
    use buy_wall_fuzz::{BuyWallHome, BwStep, Quoted, Size};
    let mut world = BuyWallHome::world(&fault_shape()).unwrap();
    BuyWallHome::apply(&mut world, &fault_buy());
    let holdings = signer_holdings(&world, &BuyWallHome::snapshot(&world));
    let (wallet, &largest) = holdings
        .iter()
        .enumerate()
        .max_by_key(|&(_, h)| *h)
        .unwrap();
    world.refuse_contained_sales_above = Some(largest - 1);
    let sell = BwStep::Swap {
        wallet: wallet as u8,
        buy: false,
        size: Size::All,
    };
    let before = BuyWallHome::snapshot(&world);
    let mut outcome = BuyWallHome::apply(&mut world, &sell);
    let after = BuyWallHome::snapshot(&world);
    let quoted = outcome.quoted.clone().expect("the sale was quoted");
    assert_eq!(quoted.quote, Err(buy_wall_fuzz::SALE_FAULT.to_string()));
    assert_eq!(quoted.swap, Err(buy_wall_fuzz::SALE_FAULT.to_string()));
    let name = buy_wall_fuzz::LEDGER_INVARIANTS[1];
    match buy_wall_check(name, &world, &before, &after, &outcome) {
        Err(why) => {
            assert!(why.contains(buy_wall_fuzz::SALE_FAULT), "{why}");
            println!("{name} caught the fault: {why}");
        }
        Ok(()) => panic!("{name} let a refused contained sale through: {quoted:?}"),
    }
    for named in ["ZeroOutput", "PriceBoundReached"] {
        outcome.quoted = Some(Quoted {
            quote: Err(named.into()),
            swap: Err(named.into()),
        });
        buy_wall_check(name, &world, &before, &after, &outcome)
            .unwrap_or_else(|why| panic!("a sale refused with {named} is the AMM's own: {why}"));
    }
}
