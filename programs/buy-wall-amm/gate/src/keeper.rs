//! The keeper jobs, and when each is due (docs/spec/pool4-for-solana.md, "For the keeper
//! runner"). [`due`] is the program's own rule, from this tree's pure functions, read off the
//! market state: `place_wall` once idle SOL or the wall's converted SOL reaches
//! `WALL_THRESHOLD`, in a slot no swap has run in, `settle` with tokens retired, with rewards
//! owed `pay_rewards`, or `stream_rewards` in its place for a market whose rewards recipient
//! is its own stake pool (`POOL4-62`), which `pay_rewards` refuses with `RewardsAreStaked`,
//! and `sweep_fees` for each slot whose ledger is above 0 and whose wallet is set (slot 1 only
//! once `DESIGNER_RECIPIENT` is).
//!
//! This tree is the candidate's, so its rules alone would let a candidate that narrows a
//! rule drop that job from its own test. The gate therefore also runs every job the deployed
//! build ran on the snapshot ([`crate::check`]): it tries each of the four, every slot of
//! `sweep_fees` on its own, with the deployed build and records which ran. Which wallet a
//! sweep pays is asked of the build being run ([`swept_wallet`]), never of this tree, so a
//! tree that refuses a slot's wallet cannot keep the deployed build from sweeping that slot
//! in its record (`POOL4-46`).

use buy_wall_amm::state::{MarketState, STATUS_OPEN};
use pipeline_client::{pda, Pubkey};
use serde::{Deserialize, Serialize};
use solana_signer::Signer;

use crate::session::{
    compared_keys, key, pay_rewards_ix, place_wall_ix, settle_ix, sweep_fees_ix, MarketView,
    Session, TOKEN, WSOL,
};
use crate::stakes;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(into = "String", try_from = "String")]
pub enum Job {
    PlaceWall,
    Settle,
    PayRewards,
    StreamRewards,
    SweepFees(u8),
}

impl Job {
    /// Every job, in the order the runner sends them.
    pub const ALL: [Job; 7] = [
        Job::PlaceWall,
        Job::Settle,
        Job::PayRewards,
        Job::StreamRewards,
        Job::SweepFees(0),
        Job::SweepFees(1),
        Job::SweepFees(2),
    ];
}

impl From<Job> for String {
    fn from(job: Job) -> String {
        job.to_string()
    }
}

impl TryFrom<String> for Job {
    type Error = String;

    fn try_from(text: String) -> Result<Job, String> {
        Job::ALL
            .into_iter()
            .find(|job| job.to_string() == text)
            .ok_or_else(|| format!("{text:?} is not a keeper job"))
    }
}

impl std::fmt::Display for Job {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Job::PlaceWall => write!(f, "place_wall"),
            Job::Settle => write!(f, "settle"),
            Job::PayRewards => write!(f, "pay_rewards"),
            Job::StreamRewards => write!(f, "stream_rewards"),
            Job::SweepFees(slot) => write!(f, "sweep_fees {{ slot: {slot} }}"),
        }
    }
}

/// Every job due on `state`, the market state at `market_state` of `program`, in the Clock's
/// `slot` at time `now`, in the order the runner would send them; `place_wall` only in a slot
/// no swap has run in (`POOL4-50`).
pub fn due(
    state: &MarketState,
    program: &Pubkey,
    market_state: &Pubkey,
    slot: u64,
    now: i64,
) -> Vec<Job> {
    if state.status != STATUS_OPEN {
        return vec![];
    }
    let owed = state.owed();
    let mut jobs = vec![];
    let placing = buy_wall_amm::wall::place_in_slot(
        state.wall_books(),
        state.wall_at(),
        state.guard(),
        slot,
        now,
    );
    if placing.is_ok() {
        jobs.push(Job::PlaceWall);
    }
    if owed.settle(state.reward_share_bps()).is_ok() {
        jobs.push(Job::Settle);
    }
    if owed.pay_rewards(&state.rewards_recipient).is_ok() {
        let staked = key(&state.rewards_recipient) == stakes::pool_address(program, market_state);
        jobs.push(if staked {
            Job::StreamRewards
        } else {
            Job::PayRewards
        });
    }
    for slot in 0..3 {
        if owed.sweep(slot, &state.fee_recipient).is_ok() {
            jobs.push(Job::SweepFees(slot));
        }
    }
    jobs
}

/// Sends `job`, as our keeper runner would; what it did, or why it failed.
pub fn run(
    session: &mut Session,
    view: &MarketView,
    state: &MarketState,
    job: Job,
) -> Result<String, String> {
    let program = session.program;
    let payer = session.payer.pubkey();
    match job {
        Job::PlaceWall => {
            let keeper = session.keeper(&view.market_state)?;
            let tips = pda::associated_token(&keeper.pubkey(), &WSOL, &TOKEN);
            let ix = place_wall_ix(&program, view, &keeper.pubkey(), &tips);
            session.send(&[ix], &[&keeper])?;
            Ok(format!(
                "tipped {}",
                session.balance(&tips).unwrap_or_default()
            ))
        }
        Job::Settle => {
            session.send(&[settle_ix(&program, view)], &[])?;
            Ok(format!("settled {}", state.retired_tokens()))
        }
        Job::PayRewards => {
            let recipient = key(&state.rewards_recipient);
            let token = view.token_index();
            let to =
                pda::associated_token(&recipient, &view.mints[token], &view.token_programs[token]);
            let hooks = session.hook_accounts(
                &view.mints[token],
                view.vaults[token],
                to,
                view.vault_authority,
            )?;
            session.send(
                &[pay_rewards_ix(&program, view, &payer, &recipient, hooks)],
                &[],
            )?;
            Ok(format!("paid {}", state.rewards_owed()))
        }
        Job::StreamRewards => {
            let token = view.token_index();
            let hooks = session.hook_accounts(
                &view.mints[token],
                view.vaults[token],
                stakes::vault_address(&program, &view.market_state),
                view.vault_authority,
            )?;
            session.send(&[stakes::stream_rewards_ix(&program, view, hooks)], &[])?;
            Ok(format!("streamed {}", state.rewards_owed()))
        }
        Job::SweepFees(slot) => {
            let wallet = swept_wallet(session, view, slot)?;
            let ix = sweep_fees_ix(&program, view, &payer, &wallet, slot);
            session.send(&[ix], &[])?;
            Ok("swept".into())
        }
    }
}

/// The wallet the build loaded in `session` pays fee slot `slot` of this market to, asked of
/// the build itself: a sweep simulated with the gate's payer as the recipient, which the
/// build refuses naming the wallet it compared that recipient with. A build that refuses the
/// sweep before that comparison (nothing owed, no wallet set) gives that refusal, which is
/// its answer for the job.
fn swept_wallet(session: &Session, view: &MarketView, slot: u8) -> Result<Pubkey, String> {
    let asked = session.payer.pubkey();
    let ix = sweep_fees_ix(&session.program, view, &asked, &asked, slot);
    match session.simulate(ix) {
        Ok(_) => Ok(asked),
        Err(refusal) => match compared_keys(&refusal) {
            Some((given, wallet)) if given == asked => Ok(wallet),
            _ => Err(refusal),
        },
    }
}
