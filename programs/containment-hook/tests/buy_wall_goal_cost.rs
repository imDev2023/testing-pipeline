//! What reaching a buy wall home market's unlock goal costs, through the router in LiteSVM
//! (docs/spec/containment-hook.md, "Home markets on the buy wall AMM"; `HOOK-61`), as
//! `tests/sos_goal_cost.rs` measures it for a tax AMM home market.
//!
//! A round trip that sends `V` lamports to the market and sells back what it bought pays the
//! market's fee `r` on both legs and Pipeline's `f` on both, in SOL: on the buy on top of the
//! `V` sent, on the sell out of what it brings back. The curve returns everything else, since
//! the sell trades on the liquidity the buy did (a trim, which thins it, comes after the sell
//! is priced). So it books `F = rV(2 - r)` of fees and costs the trader
//! `V((1 + f) - (1 - f)(1 - r)^2)`, and a trader that is also the market's fee recipient gets
//! back the recipient's part, `(1 - 0.1 - 0.1)(1 - w)` of the fees at wall split `w`, by
//! `sweep_fees`. Reaching a goal `G` therefore costs
//! `G * (((1 + f) - (1 - f)(1 - r)^2) / (r (2 - r)) - a * 0.8 * (1 - w))`, with `a` the
//! trader's share of the recipient's part: 1 for the fee recipient, 0 for anyone else. Unlike
//! a tax market's, the rate and the split never change, and the designer and suite shares are
//! the buy wall AMM's build-time constants, which the hook's build pins (finding C007 of
//! #374), so the test also holds each cell to the spec's table written out here, apart from
//! the crate's constants it reads (finding C034).

mod buy_wall_support;

use buy_wall_amm::config::{DESIGNER_SHARE_BPS, SUITE_SHARE_BPS};
use buy_wall_support::*;
use pipeline_client::{pda, Pubkey};
use solana_keypair::Keypair;
use solana_signer::Signer;

/// The unlock goal, and what each round trip spends, so the goal takes several trips.
const GOAL_SOL: u64 = 10;
const TRIP_SOL: u64 = 50;
/// The rounding each round trip may leave beyond the closed form, in lamports: the market's
/// two fees and Pipeline's two round up, the curve and the fee split round down, each by
/// under a lamport.
const TOLERANCE_PER_TRIP: f64 = 10.0;

/// The closed form's cost of booking `fees` of fees at fee `fee_bps` and wall split
/// `wall_split_bps`, for a trader whose share of the fee recipient's part is `share`.
fn closed_form(fees: f64, fee_bps: u16, wall_split_bps: u16, share: f64) -> f64 {
    let r = fee_bps as f64 / 10_000.0;
    let w = wall_split_bps as f64 / 10_000.0;
    let f = pipeline_client::interface::PIPELINE_FEE_BPS as f64 / 10_000.0;
    let recipient_part =
        (1.0 - (DESIGNER_SHARE_BPS + SUITE_SHARE_BPS) as f64 / 10_000.0) * (1.0 - w);
    let lost = (1.0 + f) - (1.0 - f) * (1.0 - r).powi(2);
    fees * (lost / (r * (2.0 - r)) - share * recipient_part)
}

/// Washes a fresh launch at `fee_bps` and `wall_split_bps` to its goal from a trader that is
/// the market's fee recipient when `is_recipient`, sweeps the recipient's fees back to it,
/// unlocks, and returns the cost as a share of the goal.
fn wash_to_the_goal(fee_bps: u16, wall_split_bps: u16, is_recipient: bool) -> f64 {
    let mut env = hook_env();
    let washer = Keypair::new();
    let mut init = params(env.admin.pubkey());
    init.fee_bps = fee_bps;
    init.wall_split_bps = wall_split_bps;
    init.fee_recipient = if is_recipient {
        washer.pubkey()
    } else {
        Pubkey::new_unique()
    };
    let goal = GOAL_SOL * SOL;
    let launched = launch_with(&mut env, &init, goal, 30 * DAY);

    env.svm.airdrop(&washer.pubkey(), SOL).unwrap();
    write_token_account(&mut env.svm, &WSOL, &TOKEN, &washer.pubkey(), 10_000 * SOL).unwrap();
    contained_account(&mut env, &washer.pubkey(), &launched.mint);
    let wsol = pda::associated_token(&washer.pubkey(), &WSOL, &TOKEN);
    let before = env.balance(&wsol);

    let mut trips = 0u32;
    while env.state(&launched.market).fees_collected() < u128::from(goal) {
        let bought = buy(&mut env, &launched, &washer, TRIP_SOL * SOL);
        sell(&mut env, &launched, &washer, bought);
        trips += 1;
        assert!(trips < 200, "the fees never reached the goal");
    }
    let fees = env.state(&launched.market).fees_collected() as f64;
    if is_recipient {
        let admin = env.admin.pubkey();
        let sweep = common::payouts::sweep_fees_ix(&launched.market, &admin, &washer.pubkey(), 0);
        env.send(&[sweep], &[]).unwrap();
    }
    let cost = before as f64 - env.balance(&wsol) as f64;
    let expected = closed_form(
        fees,
        fee_bps,
        wall_split_bps,
        if is_recipient { 1.0 } else { 0.0 },
    );
    assert!(
        (cost - expected).abs() <= TOLERANCE_PER_TRIP * trips as f64,
        "fee {fee_bps}, wall split {wall_split_bps}, recipient {is_recipient}: cost {cost} lamports, the closed form {expected}, over {trips} trips"
    );

    let sender = stranger(&mut env);
    let logs = unlock_by(&mut env, &launched, &sender).unwrap();
    assert!(logs
        .iter()
        .any(|line| line.contains("Unlocked by the goal")));
    // Per unit of fees booked, which the last trip takes past the goal: what the spec's table
    // states, the cost of a goal many trips long.
    let share = cost / fees;
    eprintln!(
        "fee {fee_bps} bps, wall split {wall_split_bps} bps, {}: {:.2}% of the fees booked, over {trips} trips",
        if is_recipient { "the fee recipient" } else { "an outsider" },
        share * 100.0
    );
    share
}

/// The spec's table ("What forcing the unlock costs"), in percent of the fees booked: the
/// market fee, then the fee recipient with no wall split, with half to the wall, and anyone
/// else.
const SPEC_TABLE: [(u16, [f64; 3]); 3] = [
    (300, [28.21, 68.21, 108.21]),
    (100, [44.88, 84.88, 124.88]),
    (25, [119.88, 159.88, 199.88]),
];

/// Fails unless `share` (of the fees booked) rounds to `cell` percent at the hundredth.
fn assert_cell(share: f64, cell: f64, what: &str) {
    let percent = (share * 10_000.0).round() / 100.0;
    assert!(
        (percent - cell).abs() < 0.005,
        "{what}: measured {percent:.2}%, the spec's table says {cell:.2}%"
    );
}

#[test]
fn reaching_a_buy_wall_home_markets_goal_costs_what_the_spec_says() {
    // The spec's table: the highest fee, the launch default and the lowest, for the fee
    // recipient with no wall split and half of it, and for an outsider.
    for (fee_bps, cells) in SPEC_TABLE {
        let sole = wash_to_the_goal(fee_bps, 0, true);
        let half = wash_to_the_goal(fee_bps, 5_000, true);
        let outsider = wash_to_the_goal(fee_bps, 0, false);
        assert_cell(
            sole,
            cells[0],
            &format!("fee {fee_bps}, the fee recipient, no wall split"),
        );
        assert_cell(
            half,
            cells[1],
            &format!("fee {fee_bps}, the fee recipient, half to the wall"),
        );
        assert_cell(outsider, cells[2], &format!("fee {fee_bps}, anyone else"));
        // An outsider always pays more than the goal, and the fee recipient less than an
        // outsider by the part it gets back.
        assert!(outsider > 1.0);
        assert!(sole < half && half < outsider);
    }
}
