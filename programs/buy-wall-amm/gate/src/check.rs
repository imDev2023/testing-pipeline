//! The gate's checks on a snapshot (docs/spec/pool4-for-solana.md, "A release gate"): on
//! every market, with the candidate build and the real router, account resolution, the
//! quotes compared with the deployed build's on the same state, `pipeline_market_info`, each
//! keeper job that is due, a buy and a sell through the router.
//!
//! The same replay, run with the deployed build when the snapshot is taken
//! ([`record_baseline`]), records the deployed build's quotes and whether each other step
//! passed with it, every keeper job tried whether due or not. A step the candidate fails
//! counts against it unless the deployed build failed the same step on the same snapshot,
//! with the same error starting in the same program (the relative rule): a market whose
//! token's hook refuses the gate's trader, or whose fee recipient made its account unpayable,
//! fails those steps under every build, so they cannot veto a release, while a candidate that
//! newly fails a step, fails it in its own code where the deployed build failed in the hook,
//! or fails it with another error, is refused. The layout checks (reading the market state, finding the market, account
//! resolution, the quotes and `pipeline_market_info`) never count as shared and run on every
//! market whatever else fails, so a build that would strand a market is refused even on a
//! market whose trades are blocked.
//!
//! On a market with a stake pool, after its keeper jobs (`stream_rewards` among them, in place
//! of `pay_rewards` where the pool is the rewards recipient), the gate reads the pool and its
//! positions with this tree's layout, then has a staker of its own stake, every position
//! stake more, claim and unstake everything, and its own staker unstake everything last
//! ([`crate::stakes`], `POOL4-68`), so a candidate under which a position could no longer
//! unstake everything is refused. Each such step's amount must be the deployed build's.
//!
//! A keeper job runs if this tree's rules say it is due or the deployed build ran it on the
//! snapshot, so a candidate that narrows a rule cannot drop that job from its own test.
//! A market the router never recorded is registered first, and a missing router fee account
//! created, as anyone could, so such a market is checked like the rest.
//!
//! Then, in a world of its own, the gate makes a market with the candidate ([`own_market`],
//! `POOL4-53`): it readies the router as on devnet, creates and seeds the market through the
//! router, trades it past its first wall and settlement, and checks it as it checks the
//! cluster's, every keeper job that has become due included, each quote required to serve.
//! Every step there counts, since the deployed build never ran it, so a cluster with no
//! market still exercises the candidate, and a build that refuses every instruction (one
//! declared for another address, say) is refused before the first market exists; and since
//! that world holds nothing of the cluster's, no state on the cluster can refuse every
//! candidate there. It also makes a contained token's market of its own there, with the
//! containment hook (`own_contained_market`, #373).
//!
//! On a contained token's market (`HOOK-60`, docs/spec/containment-hook.md, "What moves while
//! contained"), the hook must refuse the gate's staker's `stake` with `TransferRefused` and
//! `stream_rewards` with `DestinationOwnerCanChange`: that refusal is the step passing
//! ([`hook_refusal`]), and the step passing or failing otherwise counts as any failure does. A
//! contained token's market waiting for its seed is seeded with the hook kept and its accounts
//! passed, if the token's config names it as the token's home market; if it names another
//! market, or there is none, no build can ever seed it, since the hook refuses every transfer
//! into a vault not its home's, so it is not seeded, a pass saying why, in the deployed build's
//! replay and the candidate's alike (review finding C004 of #374).
//!
//! On every market, last, the rule on its swap counters ([`CounterRule`], review finding C006
//! of #374): each swap that passed grew `fees_collected` by exactly its fee as this tree prices
//! it and `swap_count` by 1, and no other step moved either, since the containment hook
//! unlocks a buy wall home market by its `fees_collected` (`HOOK-58`). It is absolute: never
//! excused as a failure the deployed build shares, and never recorded in a baseline.

use pipeline_client::{self as client, pda, Pubkey};
use pipeline_strategy_interface::fees;
use serde::Serialize;
use solana_signer::Signer;

use crate::keeper::{self, Job};
use crate::quotes;
use crate::release::Release;
use crate::session::{
    containment_hook_id, failing_program, failure_error, first_line, program_name, spendable,
    MarketView, Session,
};
use crate::snapshot::{
    parse_key, Baseline, Cluster, Outcome, Quote, QuoteOutcome, RecordedStep, Snapshot, StepKind,
};
use crate::stakes;
use crate::synthetic::{self, Lab};
use crate::world;
use buy_wall_amm::state::{MarketState, STATUS_CREATED, STATUS_OPEN};
use containment_hook::HookError;

#[derive(Clone, Debug, Serialize)]
pub struct Report {
    pub program: String,
    pub cluster: Cluster,
    pub synthetic: bool,
    pub candidate_sha256: String,
    pub baseline_sha256: Option<String>,
    /// Why the snapshot could not even be loaded with the candidate, if it could not.
    pub setup_error: Option<String>,
    /// Whether a quote passed only because the release declares a pricing change.
    pub relied_on_pricing_change: bool,
    /// Whether a stake step passed only because the release declares a stake change.
    pub relied_on_stake_change: bool,
    pub markets: Vec<MarketReport>,
    /// The market the gate made of its own in a world of its own, after the cluster's (`None`
    /// only when the snapshot did not load); every failed step there counts.
    pub own_market: Option<MarketReport>,
    /// The contained token's market the gate made of its own, in a world of its own with the
    /// containment hook, after its other market (`None` only when the snapshot did not load);
    /// every failed step there counts (`HOOK-60`, #373).
    pub own_contained_market: Option<MarketReport>,
    /// The executable hash of the containment hook build that market ran with: the cluster's,
    /// when the snapshot holds the hook, else this repo's build.
    pub contained_hook_sha256: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct MarketReport {
    pub market_state: String,
    pub steps: Vec<Step>,
}

#[derive(Clone, Debug, Serialize)]
pub struct Step {
    pub name: String,
    pub kind: StepKind,
    pub passed: bool,
    pub detail: String,
    /// For a failed step, the program the failure started in, if a program raised it.
    pub program: Option<String>,
    /// For a failed step the deployed build failed the same way on the same snapshot, how it
    /// failed there; such a step does not count against the candidate.
    pub deployed_fails_too: Option<String>,
    /// For a stake step that passed, its amount (`RecordedStep::amount`).
    pub amount: Option<u64>,
}

/// A step that failed, and where.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Failure {
    pub market_state: String,
    pub step: String,
    pub detail: String,
}

impl Report {
    pub fn passed(&self) -> bool {
        self.setup_error.is_none() && self.failures().is_empty()
    }

    /// The steps that count against the candidate: every failed step but those the deployed
    /// build failed the same way.
    pub fn failures(&self) -> Vec<Failure> {
        self.failed_steps(false)
    }

    /// The failed steps that do not count, because the deployed build failed them the same
    /// way on the same snapshot; each detail says how.
    pub fn shared_failures(&self) -> Vec<Failure> {
        self.failed_steps(true)
    }

    fn failed_steps(&self, shared: bool) -> Vec<Failure> {
        self.markets
            .iter()
            .chain(&self.own_market)
            .chain(&self.own_contained_market)
            .flat_map(|market| {
                market
                    .steps
                    .iter()
                    .filter(|s| !s.passed && s.deployed_fails_too.is_some() == shared)
                    .map(|step| Failure {
                        market_state: market.market_state.clone(),
                        step: step.name.clone(),
                        detail: self.describe(step),
                    })
            })
            .collect()
    }

    /// Every market checked, the cluster's then the gate's own, each with what the report
    /// calls it.
    fn labelled_markets(&self) -> impl Iterator<Item = (&MarketReport, &'static str)> {
        self.markets
            .iter()
            .map(|m| (m, "market state"))
            .chain(self.own_market.iter().map(|m| (m, "market of its own")))
            .chain(
                self.own_contained_market
                    .iter()
                    .map(|m| (m, "contained market of its own")),
            )
    }

    /// A failed step's error in one line: where it started, and for a shared one how the
    /// deployed build failed.
    fn describe(&self, step: &Step) -> String {
        let mut text = first_line(&step.detail);
        if let Some(program) = &step.program {
            let ours = parse_key(&self.program).unwrap_or_default();
            text.push_str(&format!(", in {}", program_name(program, &ours)));
        }
        if let Some(deployed) = &step.deployed_fails_too {
            text.push_str(&format!("; {deployed}"));
        }
        text
    }
}

impl std::fmt::Display for Report {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let cluster = self
            .cluster
            .name
            .clone()
            .or_else(|| self.cluster.url.clone())
            .unwrap_or_else(|| "a snapshot".into());
        writeln!(
            f,
            "Release gate for {} on {cluster}{} at slot {}",
            self.program,
            if self.synthetic { " (synthetic)" } else { "" },
            self.cluster.slot
        )?;
        writeln!(f, "  candidate build {}", self.candidate_sha256)?;
        writeln!(
            f,
            "  baseline build  {}",
            self.baseline_sha256.as_deref().unwrap_or("none")
        )?;
        if let Some(error) = &self.setup_error {
            writeln!(
                f,
                "REFUSED: the snapshot does not load with the candidate: {error}"
            )?;
            return Ok(());
        }
        for (market, what) in self.labelled_markets() {
            writeln!(f, "{what} {}", market.market_state)?;
            for step in &market.steps {
                if step.passed {
                    writeln!(f, "  ok   {}: {}", step.name, first_line(&step.detail))?;
                } else {
                    let mark = if step.deployed_fails_too.is_some() {
                        "same"
                    } else {
                        "FAIL"
                    };
                    writeln!(f, "  {mark} {}: {}", step.name, self.describe(step))?;
                }
            }
        }
        let failures = self.failures();
        let shared = self.shared_failures();
        let checked = format!(
            "{} market(s) of the cluster{}{}",
            self.markets.len(),
            if self.own_market.is_some() {
                " and one of its own"
            } else {
                ""
            },
            match &self.contained_hook_sha256 {
                Some(hook) if self.own_contained_market.is_some() => {
                    format!(" and a contained market of its own (containment hook {hook})")
                }
                _ => String::new(),
            }
        );
        if failures.is_empty() {
            if shared.is_empty() {
                writeln!(f, "PASSED: {checked}, every step")?;
            } else {
                writeln!(
                    f,
                    "PASSED: {checked}; {} step(s) failed, each as it fails under the \
                     deployed build, so none is a regression:",
                    shared.len()
                )?;
            }
        } else {
            writeln!(f, "REFUSED: {} step(s) failed", failures.len())?;
            for failure in &failures {
                let what = self
                    .labelled_markets()
                    .find(|(market, _)| market.market_state == failure.market_state)
                    .map_or("market state", |(_, what)| what);
                writeln!(
                    f,
                    "  {what} {}, step {}: {}",
                    failure.market_state, failure.step, failure.detail
                )?;
            }
            if !shared.is_empty() {
                writeln!(
                    f,
                    "and {} step(s) failed as they fail under the deployed build, which do not \
                     count:",
                    shared.len()
                )?;
            }
        }
        for failure in &shared {
            writeln!(
                f,
                "  market state {}, step {}: {}",
                failure.market_state, failure.step, failure.detail
            )?;
        }
        Ok(())
    }
}

/// Runs the gate's checks on `snapshot` with `candidate` as the program, and `router_elf`
/// (else the snapshot's own copy of the cluster's router) as the router, each step judged
/// against what the snapshot records of the deployed build.
pub fn run(
    snapshot: &Snapshot,
    candidate: &[u8],
    router_elf: Option<&[u8]>,
    release: &Release,
) -> Report {
    let mut report = Report {
        program: snapshot.program.clone(),
        cluster: snapshot.cluster.clone(),
        synthetic: snapshot.synthetic,
        candidate_sha256: pipeline_check::executable_sha256(candidate).0,
        baseline_sha256: snapshot.baseline.executable_sha256.clone(),
        setup_error: None,
        relied_on_pricing_change: false,
        relied_on_stake_change: false,
        markets: vec![],
        own_market: None,
        own_contained_market: None,
        contained_hook_sha256: None,
    };
    let loaded = snapshot
        .program_id()
        .and_then(|program| Ok((program, world::load(snapshot, candidate, router_elf)?)));
    let (program, svm) = match loaded {
        Ok(loaded) => loaded,
        Err(error) => {
            report.setup_error = Some(error);
            return report;
        }
    };
    let mut session = Session::new(svm, program);
    let mode = Mode::Check {
        baseline: &snapshot.baseline,
        release,
    };
    for saved in &snapshot.markets {
        let mut steps = Steps::default();
        match parse_key(&saved.market_state).and_then(|m| Ok((m, saved_positions(saved)?))) {
            Ok((market_state, positions)) => {
                check_market(&mut session, &market_state, &positions, &mode, &mut steps)
            }
            Err(error) => steps.fail(StepKind::ReadState, "read the snapshot", error),
        }
        compare_with_deployed(&mut steps.steps, &snapshot.baseline, &saved.market_state);
        report.relied_on_stake_change |= compare_amounts(
            &mut steps.steps,
            &snapshot.baseline,
            &saved.market_state,
            release,
        );
        report.relied_on_pricing_change |= steps.relied_on_pricing_change;
        report.markets.push(MarketReport {
            market_state: saved.market_state.clone(),
            steps: steps.steps,
        });
    }
    report.own_market = Some(own_market(snapshot, program, candidate, router_elf));
    let hook = crate::hook::for_snapshot(snapshot);
    if let Ok(elf) = &hook {
        report.contained_hook_sha256 = Some(pipeline_check::executable_sha256(elf).0);
    }
    report.own_contained_market = Some(own_contained_market(
        snapshot, program, candidate, router_elf, hook,
    ));
    report
}

/// The name of the step that judges a market's swap counters (review finding C006 of #374).
pub const COUNTERS: &str = "the counters";

/// The name of the step that makes the gate's contained market of its own.
pub const MAKE_CONTAINED_MARKET: &str = "make a contained token's market of its own";

/// Makes a contained token's market of the gate's own with `candidate` and checks it, so a
/// cluster with none still tests the candidate on one (`HOOK-60`, #373): in a world of its own
/// ([`world::own`]) with the containment hook `hook` loaded at its address, a contained mint
/// (the hook as its transfer hook, its unlock PDA the hook's authority), its market created
/// through the router at IMD's launch values with its stake pool as its rewards recipient,
/// bound with the hook's `bind`, its mint authority revoked, seeded with the hook's accounts,
/// staking opened, and traded past its first wall and settlement ([`Lab::contained_market`]);
/// then, ten minutes on, the checks every market gets, `stake` and `stream_rewards` expected
/// refused by the hook. No step is excused: the deployed build never ran it.
fn own_contained_market(
    snapshot: &Snapshot,
    program: Pubkey,
    candidate: &[u8],
    router_elf: Option<&[u8]>,
    hook: Result<Vec<u8>, String>,
) -> MarketReport {
    let mut steps = Steps::default();
    let made = hook.and_then(|hook| {
        let mut svm = world::own(snapshot, candidate, router_elf)?;
        svm.add_program(containment_hook_id(), &hook)
            .map_err(|e| format!("the containment hook does not load: {e}"))?;
        let mut lab = Lab::within(Session::new(svm, program))?;
        let view = lab.contained_market()?;
        Ok((lab, view))
    });
    let (mut lab, view) = match made {
        Ok(made) => made,
        Err(error) => {
            steps.fail(StepKind::MakeMarket, MAKE_CONTAINED_MARKET, error);
            return MarketReport {
                market_state: "(not made)".into(),
                steps: steps.steps,
            };
        }
    };
    steps.pass(
        StepKind::MakeMarket,
        MAKE_CONTAINED_MARKET,
        "contained mint, created through the router, bound to the containment hook, mint \
         authority revoked, seeded with the hook's accounts, staking opened, bought, sold, \
         place_wall, settle, bought and sold again",
    );
    synthetic::later(&mut lab.session, 600);
    check_market(
        &mut lab.session,
        &view.market_state,
        &[],
        &Mode::Own,
        &mut steps,
    );
    MarketReport {
        market_state: view.market_state.to_string(),
        steps: steps.steps,
    }
}

/// How a step the containment hook must refuse while the token is contained went
/// (`HOOK-60`): `stake` with `TransferRefused`, the stake vault being neither allowed
/// account, and `stream_rewards` with `DestinationOwnerCanChange`, the stake vault lacking
/// the immutable owner extension.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum HookRefusal {
    /// The hook refused it with that error: the step passes, saying so.
    AsExpected(String),
    /// It passed, or failed otherwise: the step fails, with this.
    Unexpected(String),
}

/// Judges `result`, a step on a contained token's market that the containment hook must
/// refuse with `error`.
pub fn hook_refusal<T>(result: Result<T, String>, error: HookError) -> HookRefusal {
    let code = anchor_lang::error::ERROR_CODE_OFFSET + error as u32;
    match result {
        Ok(_) => HookRefusal::Unexpected(format!(
            "passed, but while the token is contained the containment hook must refuse it with \
             {error:?} (HOOK-60)"
        )),
        Err(detail)
            if failing_program(&detail) == Some(containment_hook_id().to_string())
                && failure_error(&detail).ends_with(&format!("Custom({code}))")) =>
        {
            HookRefusal::AsExpected(format!(
                "refused by the containment hook with {error:?}, as HOOK-60 expects while the \
                 token is contained"
            ))
        }
        Err(detail) => HookRefusal::Unexpected(detail),
    }
}

/// The stake positions a snapshot saved with a market.
fn saved_positions(saved: &crate::snapshot::SavedMarket) -> Result<Vec<Pubkey>, String> {
    saved.stake_positions.iter().map(|p| parse_key(p)).collect()
}

/// The name of the step that makes the gate's own market.
pub const MAKE_MARKET: &str = "make a market of its own";

/// Makes a market of the gate's own with `candidate` and checks it (`POOL4-53`): in a world
/// holding nothing of the cluster's ([`world::own`]), readied as devnet is, the market created
/// and seeded through the router at IMD's launch values with its stake pool as its rewards
/// recipient, staking opened, two stakers staking and the market traded past its first wall
/// and settlement, its rewards streamed, as the synthetic stake fixture's market D is
/// ([`Lab::staked_market`]), then, from a later slot, the checks every market gets, with each
/// quote required to serve, each keeper job that has become due and the stake steps on its
/// pool. No step is excused: the deployed build never ran it.
fn own_market(
    snapshot: &Snapshot,
    program: Pubkey,
    candidate: &[u8],
    router_elf: Option<&[u8]>,
) -> MarketReport {
    let mut steps = Steps::default();
    let made = world::own(snapshot, candidate, router_elf).and_then(|svm| {
        let mut lab = Lab::within(Session::new(svm, program))?;
        let staked = lab.staked_market()?;
        Ok((lab, staked))
    });
    let (mut lab, (view, positions)) = match made {
        Ok(made) => made,
        Err(error) => {
            steps.fail(StepKind::MakeMarket, MAKE_MARKET, error);
            return MarketReport {
                market_state: "(not made)".into(),
                steps: steps.steps,
            };
        }
    };
    steps.pass(
        StepKind::MakeMarket,
        MAKE_MARKET,
        "created and seeded through the router, staking opened, staked, bought, sold, \
         place_wall, settle, stream_rewards, staked, bought, sold and settled again",
    );
    // As the fixture's snapshot was taken, ten minutes on.
    synthetic::later(&mut lab.session, 600);
    check_market(
        &mut lab.session,
        &view.market_state,
        &positions,
        &Mode::Own,
        &mut steps,
    );
    MarketReport {
        market_state: view.market_state.to_string(),
        steps: steps.steps,
    }
}

/// The same replay with `deployed` as the program: its quotes, and whether each other step
/// passed with it, every keeper job tried, which is what a snapshot records of the deployed
/// build. `router_elf` as in [`run`].
pub fn record_baseline(
    snapshot: &Snapshot,
    deployed: &[u8],
    router_elf: Option<&[u8]>,
) -> Result<Baseline, String> {
    let program = snapshot.program_id()?;
    let mut session = Session::new(world::load(snapshot, deployed, router_elf)?, program);
    let mut baseline = Baseline {
        executable_sha256: Some(pipeline_check::executable_sha256(deployed).0),
        quotes: vec![],
        steps: vec![],
    };
    for saved in &snapshot.markets {
        let market_state = parse_key(&saved.market_state)?;
        let positions = saved_positions(saved)?;
        let mut steps = Steps::default();
        check_market(
            &mut session,
            &market_state,
            &positions,
            &Mode::Record,
            &mut steps,
        );
        baseline.quotes.append(&mut steps.quotes);
        baseline.steps.extend(
            steps
                .steps
                .into_iter()
                // The rule on the counters is judged on its own, never against a record.
                .filter(|step| !matches!(step.kind, StepKind::Quote { .. } | StepKind::Counters))
                .map(|step| RecordedStep {
                    market_state: saved.market_state.clone(),
                    outcome: if step.passed {
                        Outcome::Passed
                    } else {
                        Outcome::Failed {
                            program: step.program,
                            error: first_line(&step.detail),
                        }
                    },
                    amount: step.amount,
                    kind: step.kind,
                }),
        );
    }
    Ok(baseline)
}

/// Marks each failed step the deployed build failed the same way, with the same error
/// starting in the same program, as not counting; never a layout check.
fn compare_with_deployed(steps: &mut [Step], baseline: &Baseline, market_state: &str) {
    for step in steps.iter_mut() {
        if step.passed || !step.kind.may_fail_under_any_build() {
            continue;
        }
        let Some(Outcome::Failed { program, error }) = baseline.outcome(market_state, &step.kind)
        else {
            continue;
        };
        if *program != step.program || failure_error(error) != failure_error(&step.detail) {
            continue;
        }
        step.deployed_fails_too = Some(if *error == first_line(&step.detail) {
            "the deployed build fails it the same way".into()
        } else {
            format!("the deployed build fails it there too, with {error}")
        });
    }
}

/// Fails each stake step that passed with another amount than the deployed build's on the
/// same snapshot, unless the release declares a stake change from that build; whether a step
/// passed only by that declaration. The clock does not move between them (but for the gate's
/// own staker on a pool it alone stakes in, alike in both replays, `STREAM_PROBE_SECONDS`), so a build that
/// pays a position differently, or keeps more of its stake, reads or writes the pool or the
/// position elsewhere than the deployed build does. Once a step that can change the state
/// went otherwise than under the deployed build (a keeper job or stake step one build passed
/// and the other failed, or a step the deployed build never ran), the pool after it is not
/// the deployed build's, so the amounts after it are not compared: a candidate that fixes a
/// step the deployed build failed is not refused for what that fix changes.
fn compare_amounts(
    steps: &mut [Step],
    baseline: &Baseline,
    market_state: &str,
    release: &Release,
) -> bool {
    let hash = baseline.executable_sha256.as_deref();
    let mut diverged = false;
    let mut relied = false;
    for step in steps.iter_mut() {
        // Quotes and the layout checks only read.
        if matches!(
            step.kind,
            StepKind::Quote { .. }
                | StepKind::Resolve { .. }
                | StepKind::MarketInfo
                | StepKind::ReadState
                | StepKind::FindMarket
                | StepKind::ReadStakes
                | StepKind::Counters
        ) {
            continue;
        }
        let recorded = baseline.step(market_state, &step.kind);
        let deployed_passed = recorded.is_some_and(|r| r.outcome == Outcome::Passed);
        if let (true, Some(amount), Some(deployed)) =
            (step.passed, step.amount, recorded.and_then(|r| r.amount))
        {
            if diverged {
                step.detail = format!(
                    "{}; not compared with the deployed build's {deployed}, since an earlier \
                     step went otherwise than under it",
                    first_line(&step.detail)
                );
            } else if deployed_passed && deployed != amount {
                if release.changes_stakes_of(hash) {
                    relied = true;
                    step.detail = format!(
                        "{}, the deployed build {deployed}: a stake change the release declares",
                        first_line(&step.detail)
                    );
                } else {
                    step.passed = false;
                    step.detail = format!(
                        "{} where the deployed build gave {deployed} on the same state",
                        first_line(&step.detail)
                    );
                }
            }
        }
        // A step that passed under one build and not the other left the state otherwise.
        diverged |= step.passed != deployed_passed;
    }
    relied
}

/// Whether the replay records the deployed build, checks a candidate against it, or checks
/// the gate's own market, which no baseline covers.
enum Mode<'a> {
    Record,
    Check {
        baseline: &'a Baseline,
        release: &'a Release,
    },
    Own,
}

#[derive(Default)]
struct Steps {
    steps: Vec<Step>,
    relied_on_pricing_change: bool,
    /// The quotes taken, when recording.
    quotes: Vec<Quote>,
}

impl Steps {
    fn pass(&mut self, kind: StepKind, name: impl Into<String>, detail: impl Into<String>) {
        self.steps.push(Step {
            name: name.into(),
            kind,
            passed: true,
            detail: detail.into(),
            program: None,
            deployed_fails_too: None,
            amount: None,
        });
    }

    /// A stake step that passed with `amount`, which the deployed build must have matched.
    fn pass_amount(&mut self, kind: StepKind, name: String, detail: String, amount: u64) {
        self.pass(kind, name, detail);
        if let Some(step) = self.steps.last_mut() {
            step.amount = Some(amount);
        }
    }

    fn fail(&mut self, kind: StepKind, name: impl Into<String>, error: impl Into<String>) {
        let detail = error.into();
        self.steps.push(Step {
            name: name.into(),
            kind,
            passed: false,
            program: failing_program(&detail),
            detail,
            deployed_fails_too: None,
            amount: None,
        });
    }

    /// A step on a contained token's market that the containment hook must refuse with
    /// `error` ([`hook_refusal`]).
    fn expect_hook_refusal<T>(
        &mut self,
        kind: StepKind,
        name: impl Into<String>,
        result: Result<T, String>,
        error: HookError,
    ) {
        match hook_refusal(result, error) {
            HookRefusal::AsExpected(detail) => self.pass(kind, name, detail),
            HookRefusal::Unexpected(detail) => self.fail(kind, name, detail),
        }
    }

    fn record<T>(
        &mut self,
        kind: StepKind,
        name: impl Into<String>,
        result: Result<T, String>,
        detail: impl FnOnce(T) -> String,
    ) {
        match result {
            Ok(value) => self.pass(kind, name, detail(value)),
            Err(error) => self.fail(kind, name, error),
        }
    }
}

fn direction(view: &MarketView, input: u8) -> &'static str {
    if input as usize == view.sol_index() {
        "buy"
    } else {
        "sell"
    }
}

/// Every check on one market, then the rule on its swap counters ([`CounterRule`]), judged
/// on everything the checks sent.
fn check_market(
    session: &mut Session,
    market_state: &Pubkey,
    positions: &[Pubkey],
    mode: &Mode,
    steps: &mut Steps,
) {
    let mut counters = CounterRule::new(session, market_state);
    replay_market(session, market_state, positions, mode, steps, &mut counters);
    counters.judge(steps);
}

fn replay_market(
    session: &mut Session,
    market_state: &Pubkey,
    positions: &[Pubkey],
    mode: &Mode,
    steps: &mut Steps,
    counters: &mut CounterRule,
) {
    let state = match session.state(market_state) {
        Ok(state) => state,
        Err(error) => return steps.fail(StepKind::ReadState, "read the market state", error),
    };

    // A market the router never recorded (a wallet may seed one through
    // `pipeline_seed_liquidity` itself) is registered as anyone could, so it is checked like
    // the rest; if even that fails, every step that needs no router still runs.
    let mut registered = session.market(market_state).is_ok();
    if !registered {
        let result = register(session, market_state, &state);
        registered = result.is_ok();
        steps.record(
            StepKind::Register,
            "register (as anyone could)",
            result,
            |d| d,
        );
        counters.still(session, "register");
    }
    let view = if registered {
        session.market(market_state)
    } else {
        MarketView::from_state(&session.svm, &session.program, market_state, &state)
    };
    let view = match view.and_then(|view| view.sides().map(|_| view)) {
        Ok(view) => view,
        Err(error) => return steps.fail(StepKind::FindMarket, "find the market", error),
    };
    if registered {
        let missing = missing_fee_accounts(session, &view);
        if !missing.is_empty() {
            steps.record(
                StepKind::FeeAccounts,
                "init_fee_account (as anyone could)",
                create_fee_accounts(session, &view, &missing),
                |d| d,
            );
            counters.still(session, "init_fee_account");
        }
    }
    let (token, sol) = (view.token_index(), view.sol_index());
    // A contained token's market: the hook refuses staking until the unlock (HOOK-60).
    let contained = session.contained(&view.mints[token]);

    // Account resolution, both ways.
    for (input, output) in [(sol, token), (token, sol)] {
        let amount = quotes::amounts(session, &view, input)[0];
        let name = format!(
            "pipeline_resolve_accounts ({})",
            direction(&view, input as u8)
        );
        steps.record(
            StepKind::Resolve {
                input_index: input as u8,
            },
            name,
            session.resolve(&view, input, output, amount),
            |accounts| format!("{} accounts", accounts.len()),
        );
    }

    check_quotes(session, &view, mode, steps);
    steps.record(
        StepKind::MarketInfo,
        "pipeline_market_info",
        market_info(session, &view),
        |d| d,
    );

    // A market waiting for its seed is seeded as its seeder would seed it, so a build that
    // could not seed it is refused; then it is traded like every open market.
    let mut state = state;
    if state.status == STATUS_CREATED {
        let name = "seed (as its seeder would)";
        // A contained token's market its config does not name can be seeded by no build: the
        // hook refuses every transfer into a vault that is not its home market's (HOOK-01,
        // HOOK-03). Release 0.2.1 refused that seed in its own code and every build since #316
        // has the hook refuse it, so seeding it would read where the refusal sits as a
        // regression and let anyone veto a release for rent (review finding C004 of #374).
        // It is not seeded, under every build alike, and nothing on it can trade.
        if contained {
            let ours = pda::market(&session.program, market_state);
            match session.contained_home(&view.mints[token]) {
                Some(home) if home == ours => {}
                home => {
                    let bound = home.map_or(
                        "no market (no config of the hook's for its mint)".into(),
                        |home| format!("{home}, another market"),
                    );
                    steps.pass(
                        StepKind::Seed,
                        name,
                        format!(
                            "not seeded: the containment hook binds this token to {bound}, so \
                             it refuses every seed into this market under every build \
                             (HOOK-01, HOOK-03), and nothing on it can trade"
                        ),
                    );
                    return;
                }
            }
        }
        match seed_pending(session, &view, &state)
            .and_then(|detail| Ok((detail, session.state(market_state)?)))
        {
            Ok((detail, seeded)) => {
                steps.pass(StepKind::Seed, name, detail);
                state = seeded;
            }
            Err(error) => steps.fail(StepKind::Seed, name, error),
        }
        counters.still(session, "the seed");
    } else if state.status != STATUS_OPEN {
        return steps.fail(
            StepKind::ReadState,
            "read the market state",
            format!("status {} is neither created nor open", state.status),
        );
    }
    let open = state.status == STATUS_OPEN;

    // Keeper jobs, from the state as it was: recording, every job; checking, each this
    // tree's rules say is due and each the deployed build ran; on the gate's own market, each
    // that is due.
    if open {
        let clock: solana_clock::Clock = session.svm.get_sysvar();
        let due = keeper::due(
            &state,
            &session.program,
            market_state,
            clock.slot,
            clock.unix_timestamp,
        );
        let jobs: Vec<Job> = match mode {
            Mode::Record => Job::ALL.to_vec(),
            Mode::Own => due,
            Mode::Check { baseline, .. } => Job::ALL
                .into_iter()
                .filter(|job| {
                    due.contains(job)
                        || baseline.outcome(&market_state.to_string(), &StepKind::Job { job: *job })
                            == Some(&Outcome::Passed)
                })
                .collect(),
        };
        for job in jobs {
            let current = session.state(market_state).unwrap_or(state);
            let result = keeper::run(session, &view, &current, job);
            if contained && job == Job::StreamRewards {
                steps.expect_hook_refusal(
                    StepKind::Job { job },
                    job.to_string(),
                    result,
                    HookError::DestinationOwnerCanChange,
                );
            } else {
                steps.record(StepKind::Job { job }, job.to_string(), result, |done| done);
            }
            counters.still(session, &job.to_string());
        }
    }

    // The stake pool and its positions, before the trades, at the snapshot's clock.
    let pool = stakes::pool_address(&session.program, market_state);
    if open && (session.svm.get_account(&pool).is_some() || !positions.is_empty()) {
        replay_stakes(session, &view, positions, contained, steps);
        counters.still(session, "the stake steps");
    }

    // A buy, then a sell of what it bought, each at its quote.
    let not_run = if !registered {
        Some("not run: the router has no Market for it")
    } else if !open {
        Some("not run: the market is not open")
    } else {
        None
    };
    if let Some(why) = not_run {
        steps.fail(StepKind::Buy, "buy", why);
        steps.fail(StepKind::Sell, "sell", why);
        return;
    }
    let held = session.balance(&view.vaults[sol]).unwrap_or_default();
    let buy = (held / quotes::BUY_DIVISOR).max(1);
    let bought = trade(
        session,
        &view,
        (sol, token),
        buy,
        steps,
        counters,
        format!("buy ({buy} lamports)"),
    );
    match bought {
        Some(bought) => {
            let sell = spendable(bought);
            trade(
                session,
                &view,
                (token, sol),
                sell,
                steps,
                counters,
                format!("sell ({sell} units)"),
            );
        }
        None => steps.fail(StepKind::Sell, "sell", "not run: the buy before it failed"),
    }
}

/// The stake steps on a market's pool (`POOL4-68`): the pool and every position read with
/// this tree's layout, a stake by a staker of the gate's own (a tenth of what the pool holds,
/// at least 1 unit), then for every position a stake of a tenth of what it holds (at least 1),
/// a claim and an unstake of everything, and last the gate's staker unstakes everything, so
/// the pool's last stake leaves. If the pool or a position does not read, none is run.
///
/// While the token is `contained`, the hook refuses the gate's staker's stake with
/// `TransferRefused`, which is the step passing (`HOOK-60`), and its last unstake is then not
/// run, nothing being staked.
///
/// On a pool with no position whose stream still runs, the gate's staker is its only staker,
/// so its last unstake runs [`STREAM_PROBE_SECONDS`] on, the clock moved alike in every build's
/// replay and set back after it: what it is paid is then the stream's release, which a build
/// that misreads the pool pays otherwise, where at an unmoved clock every build pays the stake
/// alone (`POOL4-79`; the code review of #442, on devnet's pool of `2NcKYA7N…`).
fn replay_stakes(
    session: &mut Session,
    view: &MarketView,
    positions: &[Pubkey],
    contained: bool,
    steps: &mut Steps,
) {
    let name = format!("read the stake pool (and {} position(s))", positions.len());
    let owners = match stakes::read(session, view, positions) {
        Ok(owners) => {
            steps.pass(StepKind::ReadStakes, name, "the layout every build writes");
            owners
        }
        Err(error) => return steps.fail(StepKind::ReadStakes, name, error),
    };
    let ours = stakes::gate_staker(&session.program, &view.market_state);
    let first = (stakes::pool_staked(session, view) / 10).max(1);
    if contained {
        steps.expect_hook_refusal(
            StepKind::Stake {
                owner: ours.to_string(),
            },
            format!("stake (a staker of the gate's own, {ours}, {first} units)"),
            stakes::stake(session, view, &ours, first),
            HookError::TransferRefused,
        );
    } else {
        stake_step(
            session,
            view,
            &ours,
            first,
            "a staker of the gate's own, ",
            steps,
        );
    }
    for owner in &owners {
        let more = (stakes::staked(session, view, owner) / 10).max(1);
        stake_step(session, view, owner, more, "", steps);
        let kind = StepKind::Claim {
            owner: owner.to_string(),
        };
        let name = format!("claim ({owner})");
        match stakes::claim(session, view, owner) {
            Ok(paid) => steps.pass_amount(kind, name, format!("received {paid}"), paid),
            Err(error) => steps.fail(kind, name, error),
        }
        unstake_step(session, view, owner, steps);
    }
    if contained && stakes::staked(session, view, &ours) == 0 {
        steps.pass(
            StepKind::Unstake {
                owner: ours.to_string(),
            },
            format!("unstake everything ({ours})"),
            "not run: nothing staked, since the token is contained (HOOK-60)",
        );
    } else if owners.is_empty() && stakes::pool_streaming(session, view) {
        let clock: solana_clock::Clock = session.svm.get_sysvar();
        let mut later = clock.clone();
        later.unix_timestamp += STREAM_PROBE_SECONDS;
        session.svm.set_sysvar(&later);
        unstake_step(session, view, &ours, steps);
        session.svm.set_sysvar(&clock);
    } else {
        unstake_step(session, view, &ours, steps);
    }
}

/// How far on the gate's own staker unstakes from a pool it alone stakes in while its stream
/// runs, so the stream releases into what it is paid (`POOL4-79`).
pub const STREAM_PROBE_SECONDS: i64 = 3_600;

fn stake_step(
    session: &mut Session,
    view: &MarketView,
    owner: &Pubkey,
    amount: u64,
    who: &str,
    steps: &mut Steps,
) {
    let kind = StepKind::Stake {
        owner: owner.to_string(),
    };
    let name = format!("stake ({who}{owner}, {amount} units)");
    match stakes::stake(session, view, owner, amount) {
        Ok(held) => steps.pass_amount(kind, name, format!("its position holds {held}"), held),
        Err(error) => steps.fail(kind, name, error),
    }
}

fn unstake_step(session: &mut Session, view: &MarketView, owner: &Pubkey, steps: &mut Steps) {
    let kind = StepKind::Unstake {
        owner: owner.to_string(),
    };
    let name = format!("unstake everything ({owner})");
    match stakes::unstake_all(session, view, owner) {
        Ok((stake, paid)) => steps.pass_amount(
            kind,
            name,
            format!("received {paid} for its stake of {stake}, the position closed"),
            paid,
        ),
        Err(error) => steps.fail(kind, name, error),
    }
}

/// The quotes: recording, at a tenth, a hundredth and a thousandth of each input vault;
/// checking, each the deployed build gave, compared with it; on the gate's own market, the
/// same amounts as recording, each of which must serve.
fn check_quotes(session: &Session, view: &MarketView, mode: &Mode, steps: &mut Steps) {
    let (token, sol) = (view.token_index(), view.sol_index());
    let market_state = view.market_state.to_string();
    let (baseline, release) = match mode {
        Mode::Record => {
            for (input, output) in [(sol, token), (token, sol)] {
                for amount in quotes::amounts(session, view, input) {
                    let result = quotes::quote(session, view, input, output, amount);
                    steps.pass(
                        StepKind::Quote {
                            input_index: input as u8,
                            amount,
                        },
                        format!("quote ({} {amount})", direction(view, input as u8)),
                        format!("{result}, recorded"),
                    );
                    steps.quotes.push(Quote {
                        market_state: market_state.clone(),
                        input_index: input as u8,
                        output_index: output as u8,
                        amount,
                        result,
                    });
                }
            }
            return;
        }
        Mode::Own => {
            for (input, output) in [(sol, token), (token, sol)] {
                for amount in quotes::amounts(session, view, input) {
                    let kind = StepKind::Quote {
                        input_index: input as u8,
                        amount,
                    };
                    let name = format!("quote ({} {amount})", direction(view, input as u8));
                    match quotes::quote(session, view, input, output, amount) {
                        QuoteOutcome::AmountOut(out) => steps.pass(kind, name, out.to_string()),
                        refused @ QuoteOutcome::Refused(_) => steps.fail(
                            kind,
                            name,
                            format!("{refused} on a market of the gate's own, which must serve it"),
                        ),
                    }
                }
            }
            return;
        }
        Mode::Check { baseline, release } => (*baseline, *release),
    };
    let hash = baseline.executable_sha256.as_deref();
    let recorded: Vec<_> = baseline
        .quotes
        .iter()
        .filter(|q| q.market_state == market_state)
        .collect();
    if recorded.is_empty() {
        steps.fail(
            StepKind::Quote {
                input_index: sol as u8,
                amount: 0,
            },
            "quote",
            "the snapshot records no baseline quote for this market",
        );
    }
    for q in recorded {
        let kind = StepKind::Quote {
            input_index: q.input_index,
            amount: q.amount,
        };
        let name = format!("quote ({} {})", direction(view, q.input_index), q.amount);
        let candidate = quotes::quote(
            session,
            view,
            q.input_index as usize,
            q.output_index as usize,
            q.amount,
        );
        // A declared pricing change lets amounts differ, never a quote the baseline served
        // turn into a refusal.
        let now_refused = matches!(q.result, QuoteOutcome::AmountOut(_))
            && matches!(candidate, QuoteOutcome::Refused(_));
        if candidate == q.result {
            steps.pass(kind, name, format!("{candidate}, as the baseline build"));
        } else if release.changes_pricing_of(hash) && !now_refused {
            steps.relied_on_pricing_change = true;
            steps.pass(
                kind,
                name,
                format!(
                    "{candidate}, the baseline build {}: a pricing change the release declares",
                    q.result
                ),
            );
        } else {
            let why = if now_refused {
                "and no pricing change covers refusing a quote the baseline served"
            } else {
                "and the release declares no pricing change from it"
            };
            steps.fail(
                kind,
                name,
                format!(
                    "the candidate quotes {candidate}; the baseline build {} quoted {} on the same \
                     state, {why}",
                    hash.unwrap_or("(unknown)"),
                    q.result
                ),
            );
        }
    }
}

/// `pipeline_market_info` with the candidate, which must give the mints and vaults the
/// router records (or, for a market it has not recorded, the ones the market state holds).
fn market_info(session: &Session, view: &MarketView) -> Result<String, String> {
    let info = session.market_info(&view.market_state)?;
    let keys = |list: &[[u8; 32]]| list.iter().map(|k| Pubkey::new_from_array(*k)).collect();
    let (mints, vaults): (Vec<Pubkey>, Vec<Pubkey>) = (keys(&info.mints), keys(&info.vaults));
    if mints != view.mints || vaults != view.vaults {
        return Err(format!(
            "it gives mints {mints:?} and vaults {vaults:?}, where the router records mints {:?} \
             and vaults {:?}",
            view.mints, view.vaults
        ));
    }
    Ok("the mints and vaults the router records".into())
}

/// Registers a market the router has no Market for, as anyone may: the router's
/// `register_existing_market`, which asks the program's `pipeline_market_info`, and
/// `init_fee_account` for both mints, from the gate's payer.
fn register(
    session: &mut Session,
    market_state: &Pubkey,
    state: &MarketState,
) -> Result<String, String> {
    let program = session.program;
    let payer = session.payer.pubkey();
    let view = MarketView::from_state(&session.svm, &program, market_state, state)?;
    let mut instructions = vec![client::register_existing_market(
        &payer,
        &program,
        market_state,
        vec![],
    )];
    instructions.extend(view.mints.iter().zip(&view.token_programs).map(
        |(mint, token_program)| client::init_fee_account(&payer, &view.market, mint, token_program),
    ));
    session.send(&instructions, &[])?;
    Ok("registered with the router's register_existing_market, both fee accounts created".into())
}

/// The indices of the market's mints whose router fee account does not exist, which a swap
/// selling that mint needs.
fn missing_fee_accounts(session: &Session, view: &MarketView) -> Vec<usize> {
    (0..view.mints.len())
        .filter(|&i| {
            let account = pda::fee_account(&view.market, &view.mints[i], &view.token_programs[i]);
            session.svm.get_account(&account).is_none()
        })
        .collect()
}

/// Creates the router's fee accounts at `missing`, as anyone may.
fn create_fee_accounts(
    session: &mut Session,
    view: &MarketView,
    missing: &[usize],
) -> Result<String, String> {
    let payer = session.payer.pubkey();
    let instructions: Vec<_> = missing
        .iter()
        .map(|&i| {
            client::init_fee_account(
                &payer,
                &view.market,
                &view.mints[i],
                &view.token_programs[i],
            )
        })
        .collect();
    session.send(&instructions, &[])?;
    let mints: Vec<String> = missing.iter().map(|&i| view.mints[i].to_string()).collect();
    Ok(format!(
        "created the router's fee account for mint(s) {}",
        mints.join(", ")
    ))
}

/// A swap through the router of `amount` of mint `input`, by the market's trader, with the
/// candidate's quote as the minimum to arrive; passes only if exactly the quote arrived (the
/// router's `received`, before any Pipeline fee taken from the output since Pipeline 0.3).
fn trade(
    session: &mut Session,
    view: &MarketView,
    (input, output): (usize, usize),
    amount: u64,
    steps: &mut Steps,
    counters: &mut CounterRule,
    name: String,
) -> Option<u64> {
    let kind = if input == view.sol_index() {
        StepKind::Buy
    } else {
        StepKind::Sell
    };
    // The fee this swap must book, as this tree prices it on the state it runs on.
    let mut fee = Err("the market state did not read before the swap".to_string());
    // Whether the swap's transaction landed, which moved the counters as a swap does even when
    // it then received other than its quote and the step fails (code review of #374).
    let mut landed = false;
    let result = (|| {
        let resolved = session.resolve(view, input, output, amount)?;
        let quoted = session
            .quote_amount(view, input, output, amount, &resolved)
            .map_err(|error| format!("its quote was refused: {error}"))?;
        let trader = if input == view.sol_index() {
            let budget = fees::max_total_spend(amount, 0).ok_or("the budget overflows")?;
            session.trader(view, budget)?
        } else {
            session
                .held_trader()
                .ok_or("no trader holds the tokens bought")?
        };
        if let Ok(state) = session.state(&view.market_state) {
            fee = swap_fee(&state, input, output, amount);
        }
        let swapped = session.swap(view, &trader, input, output, amount, quoted, &resolved)?;
        landed = true;
        session.keep_trader(trader);
        if swapped.received != quoted {
            return Err(format!(
                "received {}, not the quote {quoted}",
                swapped.received
            ));
        }
        Ok(quoted)
    })();
    let what = name.split(" (").next().unwrap_or_default().to_string();
    match result {
        Ok(out) => {
            steps.pass(kind, name, format!("received {out}, the quote"));
            counters.swapped(session, &what, fee);
            Some(out)
        }
        Err(error) => {
            steps.fail(kind, name, error);
            if landed {
                counters.swapped(session, &what, fee);
            } else {
                counters.still(session, &format!("the failed {what}"));
            }
            None
        }
    }
}

/// The market fee of an exact-in swap of `amount` from mint `input`, the trader's whole
/// `amount` credited, as this tree prices it on `state` (`pricing::quote`): what the swap must
/// add to `fees_collected`. The tree is the candidate's, so a declared pricing change moves it
/// with the candidate's quotes, while a change to what the counter counts does not.
fn swap_fee(state: &MarketState, input: usize, output: usize, amount: u64) -> Result<u64, String> {
    use buy_wall_amm::interface::{TradeMode, TradeRequest};
    let request = TradeRequest {
        mode: TradeMode::ExactIn,
        input_index: input as u8,
        output_index: output as u8,
        amount,
        trader: None,
        extra: vec![],
    };
    buy_wall_amm::pricing::quote(state, &request)
        .map(|priced| priced.fee)
        .map_err(|error| format!("this tree does not price the swap: {error}"))
}

/// The absolute rule on a market's swap counters (review finding C006 of #374; `HOOK-58`):
/// each swap that passes grows `fees_collected` by exactly its fee ([`swap_fee`]) and
/// `swap_count` by exactly 1, and no other step the gate sends (registering, the seed, a
/// keeper job, the stake steps, a failed swap) moves either. The containment hook unlocks a
/// buy wall home market by its `fees_collected`, so a build that counts otherwise moves every
/// such unlock while its quotes and trades stay the same. Judged in a step of its own at the
/// end of the market's checks ([`COUNTERS`]), which never counts as one the deployed build
/// fails too and never needs a baseline: a relative rule would wave through a counting change
/// the deployed build already had.
struct CounterRule {
    market_state: Pubkey,
    /// `fees_collected` and `swap_count` after the last step judged, `None` while the market
    /// state does not read.
    last: Option<(u128, u64)>,
    /// Whether the market state read before the first step: if not, there is nothing to judge.
    read: bool,
    swaps: Vec<String>,
    broken: Vec<String>,
}

impl CounterRule {
    fn new(session: &Session, market_state: &Pubkey) -> Self {
        let last = Self::read(session, market_state);
        CounterRule {
            market_state: *market_state,
            last,
            read: last.is_some(),
            swaps: vec![],
            broken: vec![],
        }
    }

    fn read(session: &Session, market_state: &Pubkey) -> Option<(u128, u64)> {
        session
            .state(market_state)
            .ok()
            .map(|state| (state.fees_collected(), state.swap_count()))
    }

    /// The counters after `step`, which must have moved them by exactly `expected` (a swap's
    /// fee and 1), or not at all when `expected` is `None`; a broken rule is noted.
    fn after(&mut self, session: &Session, step: &str, expected: Option<(u128, u64)>) {
        let now = Self::read(session, &self.market_state);
        match (self.last, now) {
            (Some((fees, swaps)), Some((fees_now, swaps_now))) => {
                let (fee, swap) = expected.unwrap_or((0, 0));
                if (fees_now, swaps_now) != (fees + fee, swaps + swap) {
                    let grew = |from: u128, to: u128| {
                        if to >= from {
                            format!("grew by {}", to - from)
                        } else {
                            format!("fell by {}", from - to)
                        }
                    };
                    self.broken.push(match expected {
                        Some(_) => format!(
                            "the {step}: fees_collected {} where its fee is {fee}, and swap_count \
                             {} where a swap adds 1",
                            grew(fees, fees_now),
                            grew(swaps.into(), swaps_now.into())
                        ),
                        None => format!(
                            "{step}, no swap, moved them: fees_collected {}, swap_count {}",
                            grew(fees, fees_now),
                            grew(swaps.into(), swaps_now.into())
                        ),
                    });
                }
            }
            (Some(_), None) => self
                .broken
                .push(format!("the market state does not read after {step}")),
            _ => {}
        }
        self.last = now;
    }

    /// After `step`, which is no swap: neither counter moved.
    fn still(&mut self, session: &Session, step: &str) {
        self.after(session, step, None);
    }

    /// After `step`, a swap that passed, whose fee is `fee`.
    fn swapped(&mut self, session: &Session, step: &str, fee: Result<u64, String>) {
        match fee {
            Ok(fee) => {
                self.swaps.push(format!("{step} {fee}"));
                self.after(session, step, Some((fee.into(), 1)));
            }
            Err(error) => {
                self.broken.push(format!("the {step}'s fee: {error}"));
                self.last = Self::read(session, &self.market_state);
            }
        }
    }

    /// The rule's step, if the market state read at all.
    fn judge(self, steps: &mut Steps) {
        if !self.read {
            return;
        }
        let name = format!("{COUNTERS} (fees_collected and swap_count)");
        if self.broken.is_empty() {
            let swaps = if self.swaps.is_empty() {
                "no swap ran".to_string()
            } else {
                format!(
                    "each swap grew fees_collected by its fee ({}) and swap_count by 1",
                    self.swaps.join(", ")
                )
            };
            steps.pass(
                StepKind::Counters,
                name,
                format!("{swaps}; no other step moved them"),
            );
        } else {
            steps.fail(
                StepKind::Counters,
                name,
                format!(
                    "{} (C006: a build that counts otherwise moves every contained token's \
                     unlock, HOOK-58)",
                    self.broken.join("; ")
                ),
            );
        }
    }
}

/// The seed the gate gives a market waiting for one: the worked example's, 1,000,000 tokens
/// of 6 decimals against 10 SOL.
pub const PENDING_SEED_TOKENS: u64 = 1_000_000_000_000;
pub const PENDING_SEED_LAMPORTS: u64 = 10 * crate::session::SOL;

/// Seeds a market waiting for its seed, as its seeder would: funded with the gate's seed, the
/// mint's authorities removed and its transfer hook cleared as a seed requires (`POOL4-17`,
/// `POOL4-48`), in the replay only. A contained token's hook is kept, as the seed admits the
/// containment hook with the mint's unlock PDA, and the seed passes the hook's accounts, so a
/// build that refuses a contained token's seed is refused (#373); the caller seeds a contained
/// token's market only when the token's config names it as the home market (C004 of #374).
/// The replay does not check signatures, so the seeder's own signature is not needed.
fn seed_pending(
    session: &mut Session,
    view: &MarketView,
    state: &MarketState,
) -> Result<String, String> {
    use crate::session::{key, seed_ix, TOKEN, WSOL};
    let seeder = key(&state.seeder);
    let token = view.token_index();
    let (mint, program) = (view.mints[token], view.token_programs[token]);
    session.remove_mint_authorities(&mint)?;
    let contained = session.contained(&mint);
    if !contained {
        session.clear_transfer_hook(&mint)?;
    }
    crate::session::write_token_account(
        &mut session.svm,
        &mint,
        &program,
        &seeder,
        PENDING_SEED_TOKENS,
    )?;
    crate::session::write_token_account(
        &mut session.svm,
        &WSOL,
        &TOKEN,
        &seeder,
        PENDING_SEED_LAMPORTS,
    )?;
    session.add_supply(&mint, PENDING_SEED_TOKENS)?;
    let from = pipeline_client::pda::associated_token(&seeder, &mint, &program);
    let hooks = session.hook_accounts(&mint, from, view.vaults[token], seeder)?;
    let ix = seed_ix(
        &session.program,
        view,
        &seeder,
        PENDING_SEED_TOKENS,
        PENDING_SEED_LAMPORTS,
        hooks,
    );
    session.send_as(&[ix], &[seeder])?;
    Ok(format!(
        "seeded with {PENDING_SEED_TOKENS} units and {PENDING_SEED_LAMPORTS} lamports{}",
        if contained {
            ", the containment hook kept and its accounts passed"
        } else {
            ""
        }
    ))
}
