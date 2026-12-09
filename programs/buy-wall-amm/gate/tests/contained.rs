//! Markets of contained tokens (docs/spec/containment-hook.md, "Home markets on the buy wall
//! AMM"; `HOOK-60`; #373): a buy wall market can be a contained token's home market, so the
//! gate copies the containment hook with the market, seeds a contained token's market waiting
//! for its seed with the hook kept and the hook's accounts passed, expects `stake` and
//! `stream_rewards` refused by the hook while the token is contained rather than counting them
//! against the candidate, and on every run makes a contained token's market of its own, so a
//! cluster with none still tests the candidate on one.
//!
//! Needs the stranding test builds (`cargo run -p buy-wall-gate -- test-builds`) and the
//! containment hook built (`scripts/build-programs.sh`).

use buy_wall_gate::check::{self, hook_refusal, HookRefusal};
use buy_wall_gate::session::{containment_hook_id, is_contained, Session};
use buy_wall_gate::snapshot::{Outcome, Snapshot, StepKind};
use buy_wall_gate::stranding::TestBuild;
use buy_wall_gate::synthetic::{self, Lab};
use buy_wall_gate::{programs, release::Release, world};
use pipeline_client::{pda, Pubkey};

fn run(snapshot: &Snapshot, build: &[u8]) -> check::Report {
    check::run(
        snapshot,
        build,
        Some(&programs::pinned_router()),
        &Release::default(),
    )
}

/// The contained markets' snapshot as `synthesize --kind contained` writes it, programs and all.
fn contained_snapshot() -> Snapshot {
    synthetic::build_contained_with_programs(&programs::current_build(), &programs::pinned_router())
        .unwrap()
}

fn names(steps: &[check::Step]) -> Vec<String> {
    steps
        .iter()
        .map(|step| step.name.split(" (").next().unwrap().to_string())
        .collect()
}

fn account(snapshot: &Snapshot, address: &Pubkey) -> Option<solana_account::Account> {
    snapshot
        .accounts
        .iter()
        .find(|a| a.address == address.to_string())
        .map(|a| a.decode().unwrap().1)
}

#[test]
fn the_snapshot_copies_the_hook_its_program_data_its_validation_account_and_the_config() {
    let snapshot = contained_snapshot();
    let hook = containment_hook_id();
    assert!(account(&snapshot, &hook).is_some_and(|a| a.executable));
    assert!(account(&snapshot, &pda::program_data(&hook)).is_some());
    for market in &snapshot.markets {
        let state = account(&snapshot, &market.market_state.parse().unwrap()).unwrap();
        let state: &buy_wall_amm::state::MarketState = bytemuck::from_bytes(&state.data[8..]);
        let mint = Pubkey::new_from_array(state.token_mint.to_bytes());
        let mint_account = account(&snapshot, &mint).unwrap();
        assert!(is_contained(&mint, &mint_account.data), "{mint}");
        for seed in [&b"extra-account-metas"[..], b"config"] {
            let address = Pubkey::find_program_address(&[seed, mint.as_ref()], &hook).0;
            let copied = account(&snapshot, &address).unwrap_or_else(|| {
                panic!("{} of {mint} not copied", String::from_utf8_lossy(seed))
            });
            assert_eq!(copied.owner, hook);
        }
    }
    // The fixture the repo keeps leaves the hook out, as it leaves the program and the router:
    // the gate loads the hook's build in its place.
    let kept = snapshot.clone().without_programs().unwrap();
    assert!(account(&kept, &hook).is_none());
    assert!(account(&kept, &pda::program_data(&hook)).is_none());
    let svm = world::load(
        &kept,
        &programs::current_build(),
        Some(&programs::pinned_router()),
    )
    .unwrap();
    assert!(svm.get_account(&hook).is_some_and(|a| a.executable));
}

#[test]
fn contained_markets_pass_with_the_hook_kept_at_the_seed_and_staking_refused_by_the_hook() {
    let snapshot = contained_snapshot();
    let report = run(&snapshot, &programs::current_build());
    assert!(report.passed(), "{report}");
    let [waiting, open] = &report.markets[..] else {
        panic!("two contained markets: {report}");
    };

    // The market waiting for its seed is seeded with its hook kept, then traded.
    let seed = waiting
        .steps
        .iter()
        .find(|s| s.kind == StepKind::Seed)
        .unwrap();
    assert!(seed.passed, "{report}");
    assert!(seed.detail.contains("hook kept"), "{report}");
    assert!(names(&waiting.steps).ends_with(&["seed".into(), "buy".into(), "sell".into()]));

    // On the open one, stream_rewards and the gate's staker's stake are refused by the hook,
    // which is what HOOK-60 expects, so they pass; nothing was staked, so nothing is unstaked.
    let step = |name: &str| {
        open.steps
            .iter()
            .find(|s| s.name.starts_with(name))
            .unwrap_or_else(|| panic!("no step {name}: {report}"))
    };
    for (name, error) in [
        ("stream_rewards", "DestinationOwnerCanChange"),
        ("stake", "TransferRefused"),
    ] {
        let step = step(name);
        assert!(step.passed, "{report}");
        assert!(step.detail.contains(error), "{report}");
        assert!(step.detail.contains("HOOK-60"), "{report}");
    }
    let unstake = step("unstake everything");
    assert!(
        unstake.passed && unstake.detail.contains("contained"),
        "{report}"
    );
    assert!(
        names(&open.steps).ends_with(&["buy".into(), "sell".into()]),
        "{report}"
    );

    // The deployed build's replay, recorded when the snapshot was taken, records the same:
    // the seed, and the hook's refusals as passes.
    assert_eq!(
        snapshot
            .baseline
            .outcome(&waiting.market_state, &StepKind::Seed),
        Some(&Outcome::Passed)
    );
    for kind in [&step("stream_rewards").kind, &step("stake").kind] {
        assert_eq!(
            snapshot.baseline.outcome(&open.market_state, kind),
            Some(&Outcome::Passed),
            "{kind:?}"
        );
    }
}

#[test]
fn every_run_makes_a_contained_market_of_its_own_and_records_the_hook_it_ran() {
    // A cluster with no market at all still tests the candidate on a contained token.
    let lab = Lab::new(&programs::current_build(), &programs::pinned_router()).unwrap();
    let snapshot = lab.snapshot(&[], "no market").unwrap();
    let report = run(&snapshot, &programs::current_build());
    assert!(report.passed(), "{report}");
    let own = report
        .own_contained_market
        .as_ref()
        .expect("a contained market of its own");
    assert_eq!(own.steps[0].name, check::MAKE_CONTAINED_MARKET);
    assert!(own.steps.iter().all(|s| s.passed), "{report}");
    let names = names(&own.steps);
    for expected in [
        "stream_rewards",
        "stake",
        "unstake everything",
        "buy",
        "sell",
    ] {
        assert!(
            names.contains(&expected.to_string()),
            "{expected}: {report}"
        );
    }
    assert_eq!(
        report.contained_hook_sha256.as_deref(),
        Some(
            pipeline_check::executable_sha256(&programs::containment_hook_build())
                .0
                .as_str()
        )
    );
    assert!(
        report.to_string().contains("contained market of its own"),
        "{report}"
    );
}

/// A deliberate fault: a build that refuses a contained token's seed, as release 0.2.1 did
/// before #316 (`POOL4-48` as it was), is refused on the contained market waiting for its seed
/// and on the gate's own contained market, and nowhere else.
#[test]
fn a_build_that_refuses_a_contained_tokens_seed_is_refused() {
    let snapshot = contained_snapshot();
    let report = run(
        &snapshot,
        &programs::test_build(TestBuild::RefusesContainedSeed),
    );
    assert!(!report.passed(), "{report}");
    let own = report.own_contained_market.as_ref().unwrap();
    let waiting = &report.markets[0].market_state;
    let mut failed: Vec<(String, String)> = report
        .failures()
        .into_iter()
        .map(|f| (f.market_state, f.step))
        .collect();
    failed.sort();
    let mut expected = vec![
        (waiting.clone(), "seed (as its seeder would)".to_string()),
        (
            own.market_state.clone(),
            check::MAKE_CONTAINED_MARKET.to_string(),
        ),
    ];
    expected.sort();
    // The trades after the refused seed are not run, which also counts.
    for (market, step) in &expected {
        assert!(failed.contains(&(market.clone(), step.clone())), "{report}");
    }
    assert!(
        failed.iter().all(|(market, step)| (market == waiting
            && ["seed", "buy", "sell"].iter().any(|s| step.starts_with(s)))
            || market == &own.market_state),
        "{report}"
    );
    let detail = &own.steps[0].detail;
    assert!(
        detail.contains("TransferHookLive") || detail.contains("6"),
        "{detail}"
    );
}

/// A deliberate fault: on a contained token's market, a stake or `stream_rewards` that passes,
/// or is refused otherwise than by the hook with the error `HOOK-60` names, is a failure.
#[test]
fn a_stake_that_passes_while_the_token_is_contained_is_a_failure() {
    use containment_hook::HookError;
    let hook = containment_hook_id();
    let refusal = |error: HookError| {
        let code = anchor_lang::error::ERROR_CODE_OFFSET + error as u32;
        format!(
            "TransactionError::InstructionError(0, Custom({code}))\nProgram {hook} invoke [3]\n\
             Program log: AnchorError occurred. Error Code: {error:?}.\nProgram {hook} failed: \
             custom program error: {code:#x}"
        )
    };
    let judged = |result: Result<String, String>, expected| hook_refusal(result, expected);
    assert!(matches!(
        judged(
            Err(refusal(HookError::TransferRefused)),
            HookError::TransferRefused
        ),
        HookRefusal::AsExpected(_)
    ));
    // It passed: the hook let a contained token into the stake vault.
    let HookRefusal::Unexpected(why) = judged(Ok("staked".into()), HookError::TransferRefused)
    else {
        panic!("a stake that passed must fail");
    };
    assert!(why.contains("HOOK-60"), "{why}");
    // Refused, but by the hook with another error, or by another program.
    assert!(matches!(
        judged(
            Err(refusal(HookError::DestinationOwnerCanChange)),
            HookError::TransferRefused
        ),
        HookRefusal::Unexpected(_)
    ));
    let elsewhere = refusal(HookError::TransferRefused)
        .replace(&hook.to_string(), &programs::program_id().to_string());
    assert!(matches!(
        judged(Err(elsewhere), HookError::TransferRefused),
        HookRefusal::Unexpected(_)
    ));
}

/// A contained token is one whose mint names the containment hook with its unlock PDA as the
/// hook's authority; a mint whose hook was cleared at its unlock is not.
#[test]
fn a_token_is_contained_while_its_mint_names_the_hook_and_its_unlock_pda() {
    let snapshot = contained_snapshot();
    let state = account(
        &snapshot,
        &snapshot.markets[1].market_state.parse().unwrap(),
    )
    .unwrap();
    let state: &buy_wall_amm::state::MarketState = bytemuck::from_bytes(&state.data[8..]);
    let mint = Pubkey::new_from_array(state.token_mint.to_bytes());
    let svm = world::load(&snapshot, &programs::current_build(), None).unwrap();
    let mut session = Session::new(svm, programs::program_id());
    assert!(session.contained(&mint));
    let data = session.svm.get_account(&mint).unwrap().data;
    assert!(is_contained(&mint, &data));
    assert!(
        !is_contained(&Pubkey::new_unique(), &data),
        "another mint's unlock PDA"
    );
    // Its unlock clears both of the hook's fields for good.
    session.clear_transfer_hook(&mint).unwrap();
    assert!(!session.contained(&mint));
}

/// Review finding of #373: the gate's contained market of its own runs the cluster's hook only
/// when the cluster holds a buy wall home market, a market whose token's config records it.
/// Anyone may create a buy wall market for a mint that merely names the hook (only the seed
/// checks it), and a hook from before #316 refuses a buy wall `bind`, so a copy of such a hook
/// must not replace this tree's build: here a program that is no hook stands in for it.
#[test]
fn the_clusters_hook_is_taken_only_for_a_bound_buy_wall_home() {
    use buy_wall_gate::snapshot::{SavedAccount, PROGRAMDATA_HEADER_LEN};
    let mut snapshot = contained_snapshot();
    let not_a_hook = programs::test_hook();
    let program_data = pda::program_data(&containment_hook_id()).to_string();
    let rewrite = |snapshot: &mut Snapshot, address: &str, edit: &dyn Fn(&mut Vec<u8>)| {
        let saved = snapshot
            .accounts
            .iter_mut()
            .find(|a| a.address == address)
            .unwrap_or_else(|| panic!("{address} is not in the snapshot"));
        let (key, mut account) = saved.decode().unwrap();
        edit(&mut account.data);
        *saved = SavedAccount::new(&key, &account);
    };
    rewrite(&mut snapshot, &program_data, &|data| {
        data.truncate(PROGRAMDATA_HEADER_LEN);
        data.extend_from_slice(&not_a_hook);
    });
    let program = snapshot.program_id().unwrap();
    let markets: Vec<Pubkey> = snapshot
        .markets
        .iter()
        .map(|m| m.market_state.parse().unwrap())
        .collect();
    let accounts = snapshot.accounts().unwrap();
    let mut get = |keys: &[Pubkey]| {
        Ok(keys
            .iter()
            .map(|k| {
                accounts
                    .iter()
                    .find(|(a, _)| a == k)
                    .map(|(_, a)| a.clone())
            })
            .collect())
    };
    assert!(
        buy_wall_gate::hook::bound_home(&program, &markets, &mut get)
            .unwrap()
            .is_some()
    );
    // A bound home: the cluster's copy, here the stand-in that is no hook.
    assert_eq!(
        buy_wall_gate::hook::for_snapshot(&snapshot).unwrap(),
        not_a_hook
    );

    // Every config naming another market: no bound home, so this tree's build.
    let configs: Vec<String> = snapshot
        .accounts()
        .unwrap()
        .into_iter()
        .filter(|(_, a)| a.owner == containment_hook_id() && a.data.len() == 237)
        .map(|(k, _)| k.to_string())
        .collect();
    assert!(!configs.is_empty());
    for config in &configs {
        rewrite(&mut snapshot, config, &|data| data[41..73].fill(7));
    }
    let accounts = snapshot.accounts().unwrap();
    let mut get = |keys: &[Pubkey]| {
        Ok(keys
            .iter()
            .map(|k| {
                accounts
                    .iter()
                    .find(|(a, _)| a == k)
                    .map(|(_, a)| a.clone())
            })
            .collect())
    };
    assert!(
        buy_wall_gate::hook::bound_home(&program, &markets, &mut get)
            .unwrap()
            .is_none()
    );
    assert_eq!(
        buy_wall_gate::hook::for_snapshot(&snapshot).unwrap(),
        programs::containment_hook_build()
    );
    let report = run(&snapshot, &programs::current_build());
    let own = report.own_contained_market.as_ref().unwrap();
    assert!(own.steps.iter().all(|s| s.passed), "{report}");
}
