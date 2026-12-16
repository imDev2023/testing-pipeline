//! `readable`: calls `pipeline_market_info`, resolves accounts and quotes the smallest size
//! in every direction.
//!
//! - Fail: the strategy's current version cannot read the market's state (a stranded
//!   market).
//! - Warn: a direction crashes or runs out of compute.
//! - Pass: the version reads the market; a market that reads but refuses every trade passes
//!   here, and its trading checks are "not run" with the strategy's own error.
//!
//! A market refuses every trade only when no size is taken in any direction: when every
//! direction refuses its first size, each is tried again at every power of ten of its input
//! mint's base units up to that mint's supply, and the first size each takes is recorded
//! (`CANARY-79`). The search asks only whether some size is taken: a step that crashes, runs
//! out of compute or cannot read the state is passed over, since no check trades that size.

use serde::Serialize;
use serde_json::json;

use crate::config::{REFUSAL_SEARCH_BASE, REFUSAL_SEARCH_MAX_LAMPORTS};
use crate::failure::{Failure, FailureClass};
use crate::market::{MintFacts, Session};
use crate::record::{Outcome, Verdict};
use crate::sizes::Basis;
use crate::trade::Quote;
use crate::words;

/// One direction's probe.
#[derive(Clone, Debug, Serialize)]
pub struct Probe {
    pub input: usize,
    pub output: usize,
    pub amount: u64,
    pub result: Result<Quote, Failure>,
}

/// What `readable` measured.
#[derive(Clone, Debug, Serialize)]
pub struct Measured {
    pub market_info: Result<(), Failure>,
    pub probes: Vec<Probe>,
    /// When every probe was refused cleanly: for each direction that took another size, the
    /// first one it took, searching by powers of ten (`CANARY-79`). `None` when no search was
    /// needed.
    pub search: Option<Vec<Probe>>,
    /// The market's mints, for the words of the sizes found.
    #[serde(skip)]
    pub mints: Vec<MintFacts>,
}

/// Whether a probe was refused without a fault: by a program's own error, not a crash or a
/// run out of compute, and not for want of reading the market's state.
fn refused_cleanly(result: &Result<Quote, Failure>) -> bool {
    matches!(result, Err(f) if !f.class.is_fault() && f.class != FailureClass::CannotReadState)
}

/// The sizes a search tries for an input of `mint`, smallest first: every power of ten of its
/// base units up to its supply, or up to [`REFUSAL_SEARCH_MAX_LAMPORTS`] for wrapped SOL, whose
/// mint does not count the SOL wrapped.
fn search_sizes(mint: &MintFacts) -> impl Iterator<Item = u64> {
    let cap = if mint.is_wrapped_sol() {
        REFUSAL_SEARCH_MAX_LAMPORTS
    } else {
        mint.supply
    };
    std::iter::successors(Some(1u64), |a| a.checked_mul(REFUSAL_SEARCH_BASE))
        .take_while(move |a| *a <= cap)
}

/// Probes every direction: the money side with the smallest size, and every other mint
/// with what that smallest buy of it would deliver (one unit when the buy quotes nothing).
pub fn measure(session: &mut Session, money: usize, smallest: u64) -> Measured {
    let mut svm = session.fresh();
    let market_info = session.market_info(&svm).map(|_| ());
    let n = session.market.len();
    let mut bought = vec![1u64; n];
    let mut probes = vec![];
    for output in (0..n).filter(|o| *o != money) {
        let result = session.probe(&mut svm, money, output, smallest);
        if let Ok(quote) = &result {
            bought[output] = quote.amount_out.max(1);
        }
        probes.push(Probe {
            input: money,
            output,
            amount: smallest,
            result,
        });
    }
    for input in (0..n).filter(|i| *i != money) {
        for output in (0..n).filter(|o| *o != input) {
            let amount = bought[input];
            let result = session.probe(&mut svm, input, output, amount);
            probes.push(Probe {
                input,
                output,
                amount,
                result,
            });
        }
    }
    let search =
        (!probes.is_empty() && probes.iter().all(|p| refused_cleanly(&p.result))).then(|| {
            // What the strategy asks for at the search's sizes is not what any trade of the run
            // meets, so `transaction_accounts` does not count those resolutions.
            let resolutions = session.resolutions.clone();
            let directions: Vec<(usize, usize)> =
                probes.iter().map(|p| (p.input, p.output)).collect();
            let taken = directions
                .into_iter()
                .filter_map(|(input, output)| {
                    search_sizes(&session.market.mints[input]).find_map(|amount| {
                        let result = session.probe(&mut svm, input, output, amount);
                        result.is_ok().then_some(Probe {
                            input,
                            output,
                            amount,
                            result,
                        })
                    })
                })
                .collect();
            session.resolutions = resolutions;
            taken
        });
    Measured {
        market_info,
        probes,
        search,
        mints: session.market.mints.clone(),
    }
}

/// `amount` of mint `i` in words: "1 SOL", or "1,000 tokens of <mint>".
fn amount_of(mints: &[MintFacts], i: usize, amount: u64) -> String {
    match mints.get(i) {
        Some(mint) if mint.is_wrapped_sol() => words::money(amount, Basis::Sol, mint.decimals),
        Some(mint) => format!(
            "{} of {}",
            words::tokens(amount, mint.decimals),
            mint.words()
        ),
        None => format!("{amount} of its smallest units"),
    }
}

/// "1 SOL for <mint>".
fn taken_words(m: &Measured, probe: &Probe) -> String {
    let output = m
        .mints
        .get(probe.output)
        .map_or_else(|| "its other mint".to_string(), MintFacts::words);
    format!(
        "{} for {output}",
        amount_of(&m.mints, probe.input, probe.amount)
    )
}

/// Whether the trading checks can run on a market, as `readable` found it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Trading {
    Open,
    /// The trading checks are "not run", for this reason.
    NotRun(String),
}

fn failures(m: &Measured) -> impl Iterator<Item = &Failure> {
    m.market_info
        .as_ref()
        .err()
        .into_iter()
        .chain(m.probes.iter().filter_map(|p| p.result.as_ref().err()))
}

/// Judges `readable`, and says whether the trading checks can run.
pub fn judge(m: &Measured) -> (Verdict, Trading) {
    let numbers = json!({
        "market_info": m.market_info.as_ref().err(),
        "directions": m.probes,
        "search": m.search,
    });
    let inputs = json!({
        "directions": m.probes.iter().map(|p| json!({ "input": p.input, "output": p.output, "amount": p.amount })).collect::<Vec<_>>(),
    });
    if let Some(stranded) = failures(m).find(|f| f.class == FailureClass::CannotReadState) {
        let reason = format!(
            "The strategy's current version cannot read this market's state ({}, while {}), so the market is stranded.",
            stranded.error_words(),
            stranded.stage.describe()
        );
        return (
            Verdict::new(Outcome::Fail, reason.clone(), inputs, numbers),
            Trading::NotRun(format!(
                "the strategy's current version cannot read the market's state ({})",
                stranded.error_words()
            )),
        );
    }
    let quoted = m.probes.iter().filter(|p| p.result.is_ok()).count();
    // A market refuses every trade when every direction is refused cleanly. When a quote
    // crashes or runs out of compute, the trades still run: a swap that works without a
    // quote is itself a finding.
    let refusals: Vec<&Failure> = m
        .probes
        .iter()
        .filter_map(|p| p.result.as_ref().err())
        .collect();
    // A search that found a size the market takes opens trading too.
    let searched = m.search.as_deref().unwrap_or_default();
    let trading = if m.probes.is_empty() {
        Trading::NotRun("the market has no direction to trade".into())
    } else if quoted == 0 && searched.is_empty() && refusals.iter().all(|f| !f.class.is_fault()) {
        Trading::NotRun(format!(
            "the market refuses every trade ({})",
            refusals[0].error_words()
        ))
    } else {
        Trading::Open
    };
    if let Some(fault) = failures(m).find(|f| f.class.is_fault()) {
        let reason = format!(
            "The strategy reads the market, but {} hit {} ({}).",
            fault.stage.describe(),
            fault.class.words(),
            fault.error_words()
        );
        return (
            Verdict::new(Outcome::Warn, reason, inputs, numbers),
            trading,
        );
    }
    let taken: Vec<String> = searched.iter().map(|p| taken_words(m, p)).collect();
    let reason = match &trading {
        Trading::Open if quoted == 0 && !taken.is_empty() => format!(
            "The strategy's current version reads the market. Every direction refuses the first size tried ({}), but {} of its {} take another size, so the market does not refuse every trade: {}.",
            refusals[0].error_words(),
            taken.len(),
            m.probes.len(),
            taken.join(", ")
        ),
        Trading::Open => format!(
            "The strategy's current version reads the market and quotes {quoted} of its {} directions.",
            m.probes.len()
        ),
        Trading::NotRun(why) => format!("The strategy's current version reads the market, but {why}."),
    };
    (
        Verdict::new(Outcome::Pass, reason, inputs, numbers),
        trading,
    )
}
