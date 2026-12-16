//! The stateful invariant fuzzer (docs/spec/README.md, "Test layers" 3), shared by
//! `tests/fuzz.rs`, which runs it on the real build, and `tests/broken_builds.rs`, which runs it
//! on deliberately broken builds and checks that it catches each one.
//!
//! Proptest generates WSOL-lent markets, created through the router or seeded by a launchpad
//! with their first deposit's shares locked, which may lend from the start, and sequences that
//! mix every instruction: swaps (some redeeming their shortfall from Kamino), deposits, removals
//! in cash and in kind, locks and SPL burns of LP shares, `rebalance` calls, donations of tokens
//! and cTokens and clock jumps. Between them Kamino moves (docs/spec/lending-pool.md,
//! "Invariants for test layer 3"): its rate rises as borrowers' interest accrues, by edits of
//! what they owe and by klend's own `refresh_reserve` after time passes, and now and then falls
//! by a write-off with klend's real `socialize_loss`, one in ten of them of the whole supply,
//! which deprecates the reserve for good; borrowers borrow and repay its free liquidity to
//! anywhere from 0 to 15 times the market's exposure, around withdraw mode's thresholds; and
//! `block_ctoken_usage`, both emergency modes and a failed layout check (the reserve's
//! discriminator gone, as after a Kamino upgrade) switch on and off. Everything is sent as real
//! transactions through the router copied from devnet and klend's deployed bytes, against the
//! Kamino reserve dumped from the cluster this build lends on, in LiteSVM. A market holds only
//! the cTokens klend's own deposits minted it.
//!
//! After every step it checks the bar's three shared invariants and every invariant of
//! "Invariants for test layer 3", each failure naming the invariant it breaks ([`invariant`]):
//!
//! - value is conserved: every token any step created is held by a known account or was lent
//!   to Kamino by `rebalance` (net of what it redeemed), and each vault holds exactly what the
//!   market has recorded plus what was donated to it;
//! - every holder can exit: every trader can sell all they hold of either mint, Pipeline's
//!   fee included (a holding too small to buy one unit is refused as dust, cleanly, and so is a
//!   sell paying out more of the lent side than the buffer holds plus what Kamino can pay right
//!   now, by the spec's formula, and every sell while the reserve fails its layout check);
//! - each quote equals its swap;
//! - what the market has recorded never exceeds what it holds: the buffer and the other side
//!   against their vaults, the cTokens against the cToken account;
//! - only a fall in Kamino's rate lowers the value of an LP share (`R x L / N^2`) or, in a swap,
//!   `R x L`, with `L = B + V`, the cTokens valued at the reserve's stored rate; a `rebalance`,
//!   and a swap that redeems, may lower `L` by Kamino's rounding, one unit, and a removal by the
//!   rounding down of the remaining cTokens' value, one unit, while per share none of `R`, `B`
//!   and `c` falls; and no step but a write-off ever lowers the rate;
//! - a removal pays exactly `R x lp / N`, `B x lp / N` and `c x lp / N`, rounded down, the last
//!   redeemed by klend in cash for at least its value at the stored rate, or paid as cTokens in
//!   kind;
//! - a removal in kind succeeds for every LP in every Kamino state, emergency modes, a
//!   deprecated reserve and a failed layout check included, unless every part rounds to nothing;
//! - the share count changes only by `add_liquidity`, `remove_liquidity`, seeding and SPL burns,
//!   and the lock account's balance never falls from what seeding and `lock_lp` put there;
//! - a swap never deposits into Kamino, never redeems when the buffer covers its output, and
//!   otherwise redeems exactly `ceil(s x S_ctoken / S_total)` cTokens for its shortfall `s`, never
//!   more than one cToken beyond what is worth `s`, receives at least `s` and keeps the rest in
//!   the buffer;
//! - only `rebalance`, a swap's redeem and a removal move the recorded cTokens, and outside
//!   withdraw mode `rebalance` only ever moves the buffer's share towards `BUFFER_TARGET_BPS`: a
//!   deposit only from above the band, landing on the target within Kamino's rounding, a redeem
//!   only from below it, never past the target by more than that rounding;
//! - withdraw mode (docs/spec/lending-pool.md, "Withdraw mode"): `rebalance` enters it below
//!   `WITHDRAW_MODE_ENTER` times `max(V, T)` of Kamino's free liquidity, leaves it above
//!   `WITHDRAW_MODE_EXIT` times, and keeps the mode it has between, so a market in withdraw mode
//!   stays in it across `rebalance` calls while the free liquidity is at or below the exit
//!   threshold; in withdraw mode it only redeems, everything Kamino can pay; it never deposits
//!   while cToken deposits are blocked; it refuses while Kamino redeems nothing; and refused,
//!   for the reason the rules give, it changed nothing;
//! - each call does what "When Kamino can't pay" gives for Kamino's state: a cash removal is
//!   refused while Kamino redeems nothing and the LP's part holds cTokens, adding is refused once
//!   the reserve is deprecated, and quotes, swaps, adding, `rebalance` and cash removals holding
//!   cTokens are refused while the reserve fails its layout check.

use super::remove::Payout;
use super::states::Loss;
use super::*;
use lending_amm::config::{
    ADD_MAX_RESERVE_AGE_SLOTS, BUFFER_TARGET_BPS, MINIMUM_LIQUIDITY, TRADE_MAX_RESERVE_AGE_SLOTS,
    WITHDRAW_MODE_EXIT_DELAY_SLOTS,
};
use lending_amm::kamino::offsets;
use lending_amm::StrategyError;
use pipeline_client::{pda, Pubkey};
use pipeline_strategy_interface::fees::amount_for_budget;
use proptest::prelude::*;
use solana_keypair::Keypair;
use solana_signer::Signer;

/// The invariants the fuzzer checks, one of which every failure it reports names, so a broken
/// build's test can tell which invariant caught it.
pub mod invariant {
    pub const CONSERVED: &str = "[value conserved]";
    pub const EXIT: &str = "[every holder can exit]";
    pub const QUOTE: &str = "[each quote equals its swap]";
    pub const RECORDED: &str = "[recorded never exceeds held]";
    pub const VALUE: &str = "[only a fall in Kamino's rate lowers R x L or an LP share's value]";
    pub const IN_KIND: &str = "[a removal in kind succeeds in every Kamino state]";
    pub const SWAP: &str = "[a swap never deposits and redeems only its shortfall]";
    pub const REBALANCE: &str = "[rebalance moves only towards its target, only redeems in withdraw mode and never deposits while blocked]";
    pub const WITHDRAW_MODE: &str = "[withdraw mode holds while Kamino's free liquidity is thin]";
    pub const SHARES: &str = "[the share count and the lock account move only as they may]";
    pub const STATES: &str = "[each call does what Kamino's state allows]";
    pub const FIXED: &str =
        "[a market's identity, and who holds its vaults and cToken account, never change]";
}

use invariant::*;

#[derive(Clone, Debug)]
pub enum Step {
    /// A trader swaps `fraction` (in millionths) of what they hold of `input`.
    Swap {
        trader: usize,
        input: usize,
        fraction: u32,
    },
    /// An LP adds up to `fraction` (in millionths) of what they hold of each mint.
    Deposit { lp: usize, fraction: [u32; 2] },
    /// A stranger sends `amount` of mint `side` straight to its vault.
    Donate { side: usize, amount: u64 },
    /// A stranger sends `amount` cTokens straight to the market's cToken account.
    DonateCtokens { amount: u64 },
    /// Time passes.
    Wait { slots: u64 },
    /// Anyone calls `rebalance`; a keeper that sees the reserve's stored rate is stale puts
    /// klend's `refresh_reserve` first (`refresh_first`).
    Rebalance { refresh_first: bool },
    /// A trader sells the other mint for as much of the lent mint as pays out `fraction` (in
    /// millionths) of the buffer, which can take it below the band, or, beyond a whole buffer,
    /// redeem the rest from Kamino in the swap.
    DrainBuffer { trader: usize, fraction: u32 },
    /// An LP removes `fraction` (in millionths) of the shares they hold, in cash or in kind.
    Remove {
        lp: usize,
        fraction: u32,
        in_kind: bool,
    },
    /// An LP leaves with the lent side alone for `fraction` (in millionths) of the shares they
    /// hold, as one would whose other mint can no longer move, giving up its part of the other
    /// side to the LPs who stay.
    RemoveLentSide { lp: usize, fraction: u32 },
    /// An LP locks `fraction` (in millionths) of the shares they hold.
    Lock { lp: usize, fraction: u32 },
    /// An LP burns `fraction` (in millionths) of the shares they hold with SPL Token.
    Burn { lp: usize, fraction: u32 },
    /// Kamino's borrowers borrow or repay until its freely available liquidity is `tenths`
    /// tenths of the market's exposure `X = max(V, T)`, around withdraw mode's thresholds, as far
    /// as what they owe allows; the total supply, and so the rate, stays as it was.
    Liquidity { tenths: u64 },
    /// Kamino's admin or the lending market's owner sets one of its switches: `block_ctoken_usage`
    /// (0), the reserve's emergency mode (1) or the lending market's (2); or Kamino changes the
    /// reserve's layout so it fails the program's check, or changes it back (3).
    Switch { which: u8, on: bool },
    /// Interest accrues on what Kamino's borrowers owe: their debt grows by `bps` basis points,
    /// which raises the reserve's total supply, and so its rate, without moving any token.
    Interest { bps: u16 },
    /// `slots` pass and klend's own `refresh_reserve` accrues interest at its borrow curve, as
    /// any of Kamino's users calling it would.
    Accrue { slots: u64 },
    /// Kamino's lending market owner writes off bad debt of `bps` basis points of the reserve's
    /// total supply with klend's real `socialize_loss`, which lowers its rate; at 10,000 bps, the
    /// whole supply, which deprecates the reserve for good.
    WriteOff { bps: u16 },
}

pub fn step() -> impl Strategy<Value = Step> {
    prop_oneof![
        5 => (0..2usize, 0..2usize, 1..1_000_000u32)
            .prop_map(|(trader, input, fraction)| Step::Swap { trader, input, fraction }),
        2 => (0..2usize, [1..1_000_000u32, 1..1_000_000u32])
            .prop_map(|(lp, fraction)| Step::Deposit { lp, fraction }),
        1 => (0..2usize, 1..1_000_000_000u64).prop_map(|(side, amount)| Step::Donate { side, amount }),
        1 => (1..100_000_000_000u64).prop_map(|amount| Step::DonateCtokens { amount }),
        1 => (1..1_000_000u64).prop_map(|slots| Step::Wait { slots }),
        3 => any::<bool>().prop_map(|refresh_first| Step::Rebalance { refresh_first }),
        2 => (0..2usize, 300_000..2_000_000u32)
            .prop_map(|(trader, fraction)| Step::DrainBuffer { trader, fraction }),
        3 => (0..2usize, 1..=1_000_000u32, any::<bool>())
            .prop_map(|(lp, fraction, in_kind)| Step::Remove { lp, fraction, in_kind }),
        1 => (0..2usize, 1..=1_000_000u32)
            .prop_map(|(lp, fraction)| Step::RemoveLentSide { lp, fraction }),
        1 => (0..2usize, 1..=1_000_000u32).prop_map(|(lp, fraction)| Step::Lock { lp, fraction }),
        1 => (0..2usize, 1..=1_000_000u32).prop_map(|(lp, fraction)| Step::Burn { lp, fraction }),
        2 => (0..=150u64).prop_map(|tenths| Step::Liquidity { tenths }),
        2 => (0..4u8, any::<bool>()).prop_map(|(which, on)| Step::Switch { which, on }),
        2 => (1..=300u16).prop_map(|bps| Step::Interest { bps }),
        1 => (1..2_000_000u64).prop_map(|slots| Step::Accrue { slots }),
        1 => prop_oneof![9 => 1..=2_000u16, 1 => Just(10_000u16)]
            .prop_map(|bps| Step::WriteOff { bps }),
    ]
}

/// One generated case: a market and the steps run on it.
#[derive(Clone, Debug)]
pub struct Case {
    pub lp_fee_bps: u16,
    pub lend_first: bool,
    pub seeded: bool,
    pub steps: Vec<Step>,
}

/// Cases of up to `max_steps` steps, at LP fees of 0, 30 and 200 bps and anything between.
pub fn case(max_steps: usize) -> impl Strategy<Value = Case> {
    (
        prop_oneof![Just(0u16), Just(30), Just(200), 0u16..=200],
        any::<bool>(),
        any::<bool>(),
        proptest::collection::vec(step(), 1..max_steps),
    )
        .prop_map(|(lp_fee_bps, lend_first, seeded, steps)| Case {
            lp_fee_bps,
            lend_first,
            seeded,
            steps,
        })
}

/// Runs `case` on `program` (the real build when `None`), checking every invariant after every
/// step; returns a line saying what the case reached.
pub fn run_case(program: Option<&[u8]>, case: &Case) -> Result<String, TestCaseError> {
    let mut world = World::new(program, case.lp_fee_bps, case.lend_first, case.seeded);
    let reserves = world.effective();
    let n = world.env.share_count(&world.market);
    let mut value = (
        reserves[0] as u128 * reserves[1] as u128,
        n as u128 * n as u128,
    );
    world.check(&mut value, 0, false)?;
    for step in &case.steps {
        let rate_before = world.rate();
        let rounding = world.run(step)?;
        let rate_after = world.rate();
        // klend's deposits and redeems round in the reserve's favour, and interest only adds to
        // its supply, so only a write-off lowers the rate.
        let rate_fell = wide_mul(rate_after.0, rate_before.1 as u128)
            < wide_mul(rate_before.0, rate_after.1 as u128);
        prop_assert!(
            !rate_fell || matches!(step, Step::WriteOff { .. }),
            "{} the rate fell in {:?}",
            VALUE,
            step
        );
        world.check(&mut value, rounding, rate_fell)?;
    }
    Ok(world.summary(case.seeded))
}

/// What the fuzzer knows about one market's world.
struct World {
    env: Env,
    market: Market,
    traders: Vec<Keypair>,
    lps: Vec<Keypair>,
    /// Every token of each mint the test created, by mint index.
    created: [u128; 2],
    /// Every token donated to each vault.
    donated: [u64; 2],
    /// Tokens held by donors, whom the world does not enumerate.
    with_donors: [u128; 2],
    /// The cTokens the market should have recorded, from klend's deposits and redeems.
    ctokens: u64,
    /// The running totals the market should have recorded of the lent mint deposited into
    /// Kamino and redeemed from it.
    deposited: u128,
    redeemed: u128,
    /// Every cToken donated to the cToken account.
    donated_ctokens: u64,
    /// The share count the market should have.
    shares: u64,
    /// The reserve's account discriminator, which a failed layout check removes and restores.
    discriminator: [u8; 8],
    /// Whether the reserve fails the program's layout check right now.
    layout_failed: bool,
    /// How the case's `rebalance` calls went: deposits, redeems, refusals inside the band, below
    /// the floor, while Kamino redeemed nothing and while it blocked deposits, and calls that
    /// changed withdraw mode, and redeems klend refused on a stale reserve and that landed with
    /// its refresh first, printed with `--nocapture` to show what the fuzzer reached.
    rebalances: [usize; 8],
    /// How many swaps redeemed their shortfall from Kamino.
    redeeming_swaps: usize,
    /// The LP shares the lock account should hold.
    locked: u64,
    /// The net amount lent that cTokens paid in kind took off the market's running totals, now
    /// held by LPs as cTokens.
    taken_in_kind: i128,
    /// How many removals went through in cash and in kind, and how many locks and burns.
    removals: [usize; 2],
    /// How many removals of the lent side alone went through.
    lent_side_removals: usize,
    locks_and_burns: [usize; 2],
    /// How Kamino moved, printed with `--nocapture`.
    kamino_moves: KaminoMoves,
    /// The market state as created, whose fixed fields never change.
    initial: lending_amm::LendingAmmMarket,
    /// Who owns the vaults and the cToken account: a seeded market's state, else its vault
    /// authority (#411).
    holder: Pubkey,
}

/// How Kamino moved in a case.
#[derive(Clone, Copy, Debug, Default)]
struct KaminoMoves {
    /// Interest edits and klend refreshes that raised the rate.
    rate_rises: usize,
    /// Write-offs of part of the supply, and of all of it.
    write_offs: usize,
    total_write_offs: usize,
    /// Steps run while the reserve failed its layout check.
    steps_failing_layout: usize,
    /// Swaps and deposits refused as too stale to value the market's cTokens, then sent again
    /// with klend's refresh first, as a trader or an LP would.
    stale_retries: usize,
}

const SEED: [u64; 2] = [2_000_000_000_000, 40 * SOL];
const HOLDING: [u64; 2] = [5_000_000_000_000, 100 * SOL];

impl World {
    /// A market at `lp_fee_bps`, created through the router with its first deposit by the first
    /// LP, or, when `seeded`, seeded by the stand-in launchpad from its escrows with the shares
    /// locked (the vault authority as the LP recipient), and recorded with the router in the
    /// same transaction; it lends straight away when `lend_first`.
    fn new(program: Option<&[u8]>, lp_fee_bps: u16, lend_first: bool, seeded: bool) -> Self {
        let mut env = match program {
            Some(program) => Env::with_program(litesvm::LiteSVM::new(), program),
            None => Env::new(),
        };
        env.load_klend();
        let spec = env.wsol_market_spec(lp_fee_bps);
        let (market, first, locked) = if seeded {
            let launch = env.launch(spec.mints, SEED);
            let authority = launch.addresses(&spec.params).authority;
            let graduated = env
                .graduate(&launch, &spec.params, SEED, &authority)
                .unwrap();
            let first = env.funded_wallet(&graduated.market, [0, 0]);
            (graduated.market, first, graduated.graduation.lp_amount)
        } else {
            let (market, first) = env.create_funded_market(&spec, SEED).unwrap();
            (market, first, 0)
        };
        if lend_first {
            env.rebalance(&market, None).unwrap();
        }
        let state = env.market_state(&market.market_state);
        let holder = if seeded {
            market.market_state
        } else {
            market.addresses.authority
        };
        let shares = env.share_count(&market);
        let traders: Vec<Keypair> = (0..2)
            .map(|_| env.funded_wallet(&market, HOLDING))
            .collect();
        let second = env.funded_wallet(&market, HOLDING);
        // The first LP spent everything on the seed, or holds nothing of a seeded market; give
        // them more to add later.
        for ((mint, token_program), amount) in
            market.mints.iter().zip(&market.token_programs).zip(HOLDING)
        {
            write_token_account(&mut env.svm, mint, token_program, &first.pubkey(), amount)
                .unwrap();
        }
        let discriminator = env.data(&env.reserve_of(&market))[..8].try_into().unwrap();
        // The seed, two traders, a second LP and the first LP's top-up.
        let created = [0, 1].map(|i| (SEED[i] + 4 * HOLDING[i]) as u128);
        World {
            env,
            market,
            traders,
            lps: vec![first, second],
            created,
            donated: [0, 0],
            with_donors: [0, 0],
            ctokens: state.ctokens,
            deposited: state.deposited,
            redeemed: state.redeemed,
            donated_ctokens: 0,
            shares,
            discriminator,
            layout_failed: false,
            rebalances: [0; 8],
            redeeming_swaps: 0,
            locked,
            taken_in_kind: 0,
            removals: [0; 2],
            lent_side_removals: 0,
            locks_and_burns: [0; 2],
            kamino_moves: KaminoMoves::default(),
            initial: state,
            holder,
        }
    }

    /// The reserve's numbers as Kamino has them, read as the program reads them, with the
    /// discriminator put back while the reserve fails its layout check.
    fn reserve(&self) -> lending_amm::kamino::Reserve {
        let entry = &lending_amm::config::LENT_MINTS[self.env.lent_entry_of(&self.market)];
        let mut data = self.env.data(&ck(&entry.reserve));
        data[..8].copy_from_slice(&self.discriminator);
        lending_amm::kamino::read_reserve(
            &entry.reserve,
            &lending_amm::config::KLEND_PROGRAM,
            &data,
            entry,
        )
        .unwrap()
    }

    /// The reserve's rate as a fraction, `(S_total in fixed point, S_ctoken)`.
    fn rate(&self) -> (u128, u64) {
        let reserve = self.reserve();
        (
            reserve.total_supply_sf().unwrap(),
            reserve.mint_total_supply,
        )
    }

    /// The effective reserves `[R, L]`, with `L = B + V`.
    fn effective(&self) -> [u64; 2] {
        let state = self.env.market_state(&self.market.market_state);
        let value = self.reserve().lent_value(state.ctokens).unwrap();
        let mut effective = state.reserves;
        effective[self.market.lent_index] += value;
        effective
    }

    fn holding(&self, wallet: &Pubkey, i: usize) -> u64 {
        self.env
            .balance_or_zero(&self.env.wallet_token_account(&self.market, wallet, i))
    }

    fn reserves(&self) -> [u64; 2] {
        self.env.market_state(&self.market.market_state).reserves
    }

    /// Whether the program counts the reserve too stale to value the market's cTokens: they are
    /// held, the reserve is not deprecated (its rate never moves again), and it was last refreshed
    /// more than `max_age` slots ago (docs/spec/lending-pool.md, "The stored rate, everywhere").
    fn stale(&self, max_age: u64) -> bool {
        // The reserve's `last_update.slot`, read here from its bytes rather than through the
        // program's own comparison, so a wrong comparison in the program is caught (R2-05).
        let reserve = self.env.reserve_of(&self.market);
        let at = super::kamino::klend_layout::RESERVE_LAST_UPDATE_SLOT;
        let refreshed = u64::from_le_bytes(self.env.data(&reserve)[at..at + 8].try_into().unwrap());
        self.env.market_state(&self.market.market_state).ctokens > 0
            && !self.deprecated()
            && self.env.clock().slot > refreshed + max_age
    }

    /// klend's `refresh_reserve`, if klend will refresh the reserve: not while it fails the
    /// layout check, is deprecated or its lending market is in emergency mode. Returns whether
    /// it refreshed.
    fn refresh_if_klend_will(&mut self) -> Result<bool, TestCaseError> {
        if self.layout_failed || self.deprecated() || self.lending_market().emergency_mode {
            return Ok(false);
        }
        let refresh = self.env.refresh_reserve_instruction(&self.market);
        self.env
            .send(&[refresh], &[])
            .map_err(|e| TestCaseError::fail(format!("{STATES} klend refused a refresh: {e}")))?;
        self.kamino_moves.stale_retries += 1;
        Ok(true)
    }

    /// Whether the reserve is deprecated: a write-off reached its whole supply.
    fn deprecated(&self) -> bool {
        self.reserve().version != lending_amm::kamino::RESERVE_VERSION
    }

    /// Runs `step`, and returns how far it may have lowered the lent side's total by Kamino's
    /// rounding: one unit after a `rebalance` that moved or a swap that redeemed, and nothing
    /// after any other step.
    fn run(&mut self, step: &Step) -> Result<u64, TestCaseError> {
        // An LP who has never deposited has no shares account to remove, lock or burn from.
        if let Step::Remove { lp, .. }
        | Step::RemoveLentSide { lp, .. }
        | Step::Lock { lp, .. }
        | Step::Burn { lp, .. } = *step
        {
            let shares_account =
                lp_shares_account(&self.lps[lp].pubkey(), &self.market.market_state);
            if self.env.svm.get_account(&shares_account).is_none() {
                return Ok(0);
            }
        }
        if self.layout_failed {
            self.kamino_moves.steps_failing_layout += 1;
        }
        let before = self.env.market_state(&self.market.market_state);
        let effective_before = self.effective();
        match *step {
            Step::Swap {
                trader,
                input,
                fraction,
            } => {
                let wallet = self.traders[trader].pubkey();
                // What the trader can spend, Pipeline's fee included.
                let budget =
                    (self.holding(&wallet, input) as u128 * fraction as u128 / 1_000_000) as u64;
                let amount = amount_for_budget(budget, 0);
                return self.swap(trader, input, amount);
            }
            Step::Deposit { lp, fraction } => {
                let wallet = self.lps[lp].pubkey();
                let max = [0, 1].map(|i| {
                    (self.holding(&wallet, i) as u128 * fraction[i] as u128 / 1_000_000) as u64
                });
                let lp = self.lps[lp].insecure_clone();
                let shares_before = self.env.share_count(&self.market);
                // Adding reads the reserve, refused when it fails its check or is deprecated.
                let refusal = if self.layout_failed {
                    Some(StrategyError::ReserveWrongDiscriminator)
                } else if self.deprecated() {
                    Some(StrategyError::ReserveDeprecated)
                } else if self.stale(ADD_MAX_RESERVE_AGE_SLOTS) {
                    // Once it holds cTokens, adding needs a reserve refreshed this slot, so the LP
                    // puts klend's refresh first, unless klend will not refresh it.
                    let refused = self.env.add_liquidity(&self.market, &lp, max, 0);
                    prop_assert!(
                        refused.is_err_and(|e| e.contains("Error Code: ReserveStale.")),
                        "{} added on a stale reserve",
                        STATES
                    );
                    prop_assert_eq!(
                        &self.env.market_state(&self.market.market_state),
                        &before,
                        "{}",
                        CONSERVED
                    );
                    if self.refresh_if_klend_will()? {
                        None
                    } else {
                        Some(StrategyError::ReserveStale)
                    }
                } else {
                    None
                };
                match self.env.add_liquidity(&self.market, &lp, max, 0) {
                    Ok(_) => {
                        prop_assert!(refusal.is_none(), "{} added despite {:?}", STATES, refusal);
                        self.shares = self.env.share_count(&self.market);
                        prop_assert!(self.shares > shares_before, "{}", SHARES);
                    }
                    Err(error) => {
                        let expected = refusal.unwrap_or(StrategyError::ZeroShares);
                        prop_assert!(
                            error.contains(&format!("Error Code: {expected:?}.")),
                            "{} expected {:?}: {}",
                            STATES,
                            expected,
                            error
                        );
                        prop_assert_eq!(
                            &self.env.market_state(&self.market.market_state),
                            &before,
                            "{}",
                            CONSERVED
                        );
                    }
                }
                return Ok(0);
            }
            Step::Donate { side, amount } => {
                let vault = self.market.vaults[side];
                self.env.donate(&self.market, side, &vault, amount);
                self.donated[side] += amount;
                // `donate` funds a fresh donor with `amount` of each mint, and the donor
                // keeps the other mint's.
                self.created[0] += amount as u128;
                self.created[1] += amount as u128;
                self.with_donors[1 - side] += amount as u128;
            }
            Step::DonateCtokens { amount } => {
                let account = self.market.addresses.ctoken_account;
                let held = self.env.balance(&account);
                self.env.patch(&account, 64, &(held + amount).to_le_bytes());
                self.donated_ctokens += amount;
            }
            Step::Wait { slots } => self.wait(slots),
            Step::Rebalance { refresh_first } => return self.rebalance(refresh_first),
            Step::Liquidity { tenths } => {
                let wanted = (self.exposure() as u128 * tenths as u128 / 10) as u64;
                let reserve = self.reserve();
                // Borrowers can repay only what they owe.
                let most =
                    reserve.total_available_amount + (reserve.borrowed_amount_sf >> 60) as u64;
                // The tests' borrowers read the reserve as the program does, so they borrow on
                // a reserve whose layout Kamino has changed as they would have before.
                let reserve = self.env.reserve_of(&self.market);
                self.env.patch(&reserve, 0, &self.discriminator);
                self.env.set_free_liquidity(&self.market, wanted.min(most));
                if self.layout_failed {
                    self.env.patch(&reserve, 0, &[0; 8]);
                }
            }
            Step::Switch { which, on } => {
                use lending_amm::kamino::lending_market_offsets;
                let reserve = self.env.reserve_of(&self.market);
                let lending_market = self.env.kamino.address("lending-market");
                match which {
                    0 => self
                        .env
                        .patch(&reserve, offsets::BLOCK_CTOKEN_USAGE, &[on as u8]),
                    1 => self
                        .env
                        .patch(&reserve, offsets::EMERGENCY_MODE, &[on as u8]),
                    2 => self.env.patch(
                        &lending_market,
                        lending_market_offsets::EMERGENCY_MODE,
                        &[on as u8],
                    ),
                    _ => {
                        let discriminator = if on { [0; 8] } else { self.discriminator };
                        self.env.patch(&reserve, 0, &discriminator);
                        self.layout_failed = on;
                    }
                }
            }
            Step::Interest { bps } => {
                let reserve = self.env.reserve_of(&self.market);
                let owed = self.reserve().borrowed_amount_sf;
                let grown = owed + owed * bps as u128 / 10_000;
                self.env
                    .patch(&reserve, offsets::BORROWED_AMOUNT_SF, &grown.to_le_bytes());
                if grown > owed {
                    self.kamino_moves.rate_rises += 1;
                }
            }
            Step::Accrue { slots } => {
                self.wait(slots);
                // klend refreshes no reserve that fails its own layout check, none in either
                // emergency mode, and a deprecated one accrues nothing worth a step.
                if !self.layout_failed && !self.redeems_stopped() {
                    let rate = self.rate();
                    let refresh = self.env.refresh_reserve_instruction(&self.market);
                    self.env
                        .send(&[refresh], &[])
                        .map_err(TestCaseError::fail)?;
                    if self.rate() != rate {
                        self.kamino_moves.rate_rises += 1;
                    }
                }
            }
            Step::WriteOff { bps } => {
                // klend refreshes no reserve in emergency mode or failing its layout check, and
                // a deprecated reserve has nothing left to write off.
                if self.layout_failed || self.redeems_stopped() {
                    return Ok(0);
                }
                let loss = if bps >= 10_000 {
                    Loss::Everything
                } else {
                    let reserve = self.reserve();
                    let supply = (reserve.total_supply_sf().unwrap() >> 60) as u64;
                    // The bad debt comes out of what is borrowed, then out of free liquidity.
                    let most =
                        reserve.total_available_amount + (reserve.borrowed_amount_sf >> 60) as u64;
                    let loss = (supply as u128 * bps as u128 / 10_000) as u64;
                    if loss.min(most) == 0 {
                        return Ok(0);
                    }
                    Loss::Part(loss.min(most))
                };
                self.env.write_off(&self.market, loss);
                if bps >= 10_000 {
                    self.kamino_moves.total_write_offs += 1;
                } else {
                    self.kamino_moves.write_offs += 1;
                }
            }
            Step::Remove {
                lp,
                fraction,
                in_kind,
            } => {
                let held = self.env.lp_shares_of(&self.market, &self.lps[lp].pubkey());
                let shares = (held as u128 * fraction as u128 / 1_000_000) as u64;
                return self.remove(lp, shares, in_kind);
            }
            Step::RemoveLentSide { lp, fraction } => {
                let held = self.env.lp_shares_of(&self.market, &self.lps[lp].pubkey());
                let shares = (held as u128 * fraction as u128 / 1_000_000) as u64;
                return self.remove_lent_side(lp, shares);
            }
            Step::Lock { lp, fraction } => {
                let wallet = self.lps[lp].insecure_clone();
                let held = self.env.lp_shares_of(&self.market, &wallet.pubkey());
                let amount = (held as u128 * fraction as u128 / 1_000_000) as u64;
                let lock = self.env.lock_account(&self.market);
                match self.env.lock_lp(&self.market, &wallet, amount) {
                    Ok(_) => {
                        self.locked += amount;
                        prop_assert_eq!(self.env.balance(&lock), self.locked, "{}", SHARES);
                        prop_assert_eq!(
                            self.env.lp_shares_of(&self.market, &wallet.pubkey()),
                            held - amount,
                            "{}",
                            SHARES
                        );
                        self.locks_and_burns[0] += 1;
                    }
                    Err(refusal) => {
                        prop_assert_eq!(amount, 0, "{} {}", SHARES, refusal);
                        prop_assert!(refusal.contains("ZeroLock"), "{} {}", SHARES, refusal);
                    }
                }
            }
            Step::Burn { lp, fraction } => {
                let wallet = self.lps[lp].insecure_clone();
                let held = self.env.lp_shares_of(&self.market, &wallet.pubkey());
                let amount = (held as u128 * fraction as u128 / 1_000_000) as u64;
                self.env
                    .burn_shares(&self.market, &wallet, amount)
                    .map_err(TestCaseError::fail)?;
                self.shares -= amount;
                self.locks_and_burns[1] += 1;
            }
            Step::DrainBuffer { trader, fraction } => {
                // out = L x a_net / (R + a_net), so a_net = out x R / (L - out), and the input
                // a is a_net plus the LP fee on it, rounded up; then it is an ordinary swap.
                let lent = self.market.lent_index;
                let other = self.market.other_index();
                let total = effective_before[lent] as u128;
                // A lent side worth nothing, as after a total write-off, has nothing to drain.
                if total == 0 {
                    return Ok(0);
                }
                // Up to twice the buffer, which redeems the rest from Kamino, and short of the
                // whole lent side.
                let out = (before.reserves[lent] as u128 * fraction as u128 / 1_000_000)
                    .min(total * 9 / 10);
                let net = (out * effective_before[other] as u128).div_ceil(total - out);
                let fee = before.lp_fee_bps as u128;
                let amount = (net * 10_000).div_ceil(10_000 - fee);
                let budget = self.holding(&self.traders[trader].pubkey(), other);
                let fraction = (amount * 1_000_000 / (budget as u128).max(1)).min(999_999) as u32;
                return self.run(&Step::Swap {
                    trader,
                    input: other,
                    fraction: fraction.max(1),
                });
            }
        }
        // None of the other steps is the market's own instruction: what it recorded stays.
        prop_assert_eq!(
            self.env.market_state(&self.market.market_state).reserves,
            before.reserves,
            "{} {:?} moved the reserves",
            CONSERVED,
            step
        );
        Ok(0)
    }

    /// Moves the clock on by `slots`, at 400 milliseconds a slot.
    fn wait(&mut self, slots: u64) {
        let mut clock: solana_clock::Clock = self.env.svm.get_sysvar();
        clock.slot += slots;
        clock.unix_timestamp += (slots * 2 / 5) as i64;
        self.env.svm.set_sysvar(&clock);
    }

    /// What Kamino can pay the market right now for a swap's redeem, as the program plans it.
    fn kamino_can_pay(&self) -> u64 {
        let ctokens = self.env.market_state(&self.market.market_state).ctokens;
        self.kamino_can_pay_for(ctokens)
    }

    /// Whether a quote of `amount` of mint `input` may be refused: every quote while the
    /// reserve fails its layout check, dust that pays out nothing, a payout of a whole side, or a
    /// lent-side payout beyond
    /// the buffer plus what Kamino can pay right now, by the spec's formula on the market as it
    /// is.
    fn refusal_expected(&self, input: usize, amount: u64, refusal: &str) -> bool {
        if self.layout_failed {
            return refusal.contains("Error Code: ReserveWrongDiscriminator.");
        }
        if self.stale(TRADE_MAX_RESERVE_AGE_SLOTS) {
            return refusal.contains("Error Code: ReserveStale.");
        }
        let lent = self.market.lent_index;
        let effective = self.effective();
        let state = self.env.market_state(&self.market.market_state);
        let fee = (amount as u128 * state.lp_fee_bps as u128).div_ceil(10_000);
        let net = amount as u128 - fee;
        let out = effective[1 - input] as u128 * net / (effective[input] as u128 + net);
        if out == 0 {
            return refusal.contains("ZeroOutput");
        }
        // A lent side worth nothing, as after a total write-off took the cTokens' value and
        // swaps took the buffer, would pay out the whole other side.
        if out >= effective[1 - input] as u128 {
            return refusal.contains("Error Code: WouldEmptySide.");
        }
        let buffer = state.reserves[lent] as u128;
        1 - input == lent
            && out > buffer + self.kamino_can_pay() as u128
            && refusal.contains("BeyondBuffer")
    }

    /// A trader swaps `amount` of mint `input` through the router; checks it paid exactly its
    /// quote, never deposited into Kamino, never redeemed while the buffer covered its output,
    /// and otherwise redeemed exactly `ceil(s x S_ctoken / S_total)` cTokens for its shortfall
    /// `s`, no more than one cToken beyond what is worth `s`, receiving at least `s`; or that
    /// its quote and the swap were refused alike, for a reason the spec gives, changing nothing.
    /// Returns how far it may have lowered the lent side's total by Kamino's rounding: one unit
    /// after a redeem, as after a `rebalance`.
    fn swap(&mut self, trader: usize, input: usize, amount: u64) -> Result<u64, TestCaseError> {
        use lending_amm::events::ShortfallRedeemed;
        let output = 1 - input;
        // On a reserve too stale to value the market's cTokens the quote and the swap refuse, and
        // the trader puts klend's refresh first, when klend will refresh it.
        if !self.layout_failed && self.stale(TRADE_MAX_RESERVE_AGE_SLOTS) {
            let before = self.env.market_state(&self.market.market_state);
            let quote = self
                .env
                .quote(&self.market, &exact_in(input, output, amount));
            let wallet = self.traders[trader].insecure_clone();
            let swapped = self
                .env
                .swap_meta(&self.market, &wallet, (input, output), amount);
            for refusal in [quote.map(|_| ()), swapped.map(|_| ())] {
                prop_assert!(
                    refusal.is_err_and(|e| e.contains("Error Code: ReserveStale.")),
                    "{} traded on a stale reserve",
                    STATES
                );
            }
            prop_assert_eq!(
                self.env.market_state(&self.market.market_state),
                before,
                "{}",
                CONSERVED
            );
            if !self.refresh_if_klend_will()? {
                return Ok(0);
            }
        }
        let lent = self.market.lent_index;
        let before = self.env.market_state(&self.market.market_state);
        let effective_before = self.effective();
        let reserve = self.reserve();
        let ctokens_held = self.env.balance(&self.market.addresses.ctoken_account);
        let quote = self
            .env
            .quote(&self.market, &exact_in(input, output, amount));
        let trader = self.traders[trader].insecure_clone();
        let swapped = self
            .env
            .swap_meta(&self.market, &trader, (input, output), amount);
        let quote = match quote {
            Ok(quote) => quote,
            Err(refusal) => {
                prop_assert!(
                    self.refusal_expected(input, amount, &refusal),
                    "{} an unexpected refusal of {} of mint {}: {}",
                    EXIT,
                    amount,
                    input,
                    refusal
                );
                prop_assert!(swapped.is_err(), "{} a refused quote swapped", QUOTE);
                prop_assert_eq!(
                    self.env.market_state(&self.market.market_state),
                    before,
                    "{}",
                    CONSERVED
                );
                return Ok(0);
            }
        };
        prop_assert!(
            !self.layout_failed,
            "{} quoted on a reserve failing its check",
            STATES
        );
        let meta = match swapped {
            Ok(meta) => meta,
            Err(refusal) => {
                prop_assert!(false, "{} quoted, but its swap failed: {}", QUOTE, refusal);
                unreachable!()
            }
        };
        let result: pipeline_client::SwapResult =
            borsh::from_slice(&meta.return_data.data).unwrap();
        prop_assert_eq!(result.received, quote.amount_out, "{}", QUOTE);
        let after = self.env.market_state(&self.market.market_state);
        prop_assert_eq!(
            after.reserves[input],
            before.reserves[input] + amount,
            "{}",
            CONSERVED
        );
        prop_assert_eq!(after.deposited, before.deposited, "{} it deposited", SWAP);
        let redeems = events::<ShortfallRedeemed>(&meta.logs);
        let buffer = before.reserves[lent];
        let shortfall = if output == lent {
            quote.amount_out.saturating_sub(buffer)
        } else {
            0
        };
        let rounding = if shortfall == 0 {
            // A swap the buffer covers, or one paying out the other side, never redeems.
            prop_assert!(redeems.is_empty(), "{} redeemed within the buffer", SWAP);
            prop_assert_eq!(after.ctokens, before.ctokens, "{}", SWAP);
            prop_assert_eq!(after.redeemed, before.redeemed, "{}", SWAP);
            prop_assert_eq!(
                after.reserves[output],
                before.reserves[output] - quote.amount_out,
                "{}",
                CONSERVED
            );
            0
        } else {
            prop_assert_eq!(redeems.len(), 1, "{}", SWAP);
            let redeem = &redeems[0];
            prop_assert_eq!(redeem.shortfall, shortfall, "{}", SWAP);
            // It burns ceil(s x S_ctoken / S_total) at the stored rate, never more than one
            // cToken beyond what is worth s, and klend pays at least s.
            let burned = redeem.ctokens;
            prop_assert_eq!(
                burned,
                super::redeem::ctokens_for_shortfall(&reserve, shortfall),
                "{}",
                SWAP
            );
            let worth = lending_amm::kamino::ctokens_for_value(
                shortfall,
                reserve.total_supply_sf().unwrap(),
                reserve.mint_total_supply,
            )
            .unwrap();
            prop_assert!(burned <= worth + 1, "{}", SWAP);
            prop_assert!(redeem.liquidity >= shortfall, "{}", SWAP);
            prop_assert_eq!(after.ctokens, before.ctokens - burned, "{}", SWAP);
            prop_assert_eq!(
                self.env.balance(&self.market.addresses.ctoken_account),
                ctokens_held - burned,
                "{}",
                SWAP
            );
            prop_assert_eq!(
                after.redeemed,
                before.redeemed + redeem.liquidity as u128,
                "{}",
                CONSERVED
            );
            // What klend paid above the shortfall stays in the buffer.
            prop_assert_eq!(
                after.reserves[lent],
                redeem.liquidity - shortfall,
                "{}",
                CONSERVED
            );
            self.ctokens = after.ctokens;
            self.redeemed = after.redeemed;
            self.redeeming_swaps += 1;
            1
        };
        // No swap lowers R x L, with L = B + V, but for Kamino's rounding of a redeem.
        let (now, was) = (self.effective(), effective_before);
        let mut allowed = now;
        allowed[lent] += rounding;
        prop_assert!(
            allowed[0] as u128 * allowed[1] as u128 >= was[0] as u128 * was[1] as u128,
            "{} a swap lowered R x L: {:?} -> {:?}",
            VALUE,
            was,
            now
        );
        Ok(rounding)
    }

    /// What Kamino can pay right now for `ctokens` of the market's cTokens, as a cash removal
    /// plans its redeem.
    fn kamino_can_pay_for(&self, ctokens: u64) -> u64 {
        self.reserve().can_pay_planned(
            &self.lending_market(),
            ctokens,
            self.env.clock().unix_timestamp,
        )
    }

    /// An LP removes `shares` in cash or in kind; checks it paid exactly the spec's parts, the
    /// cTokens' part redeemed by klend for at least its value or paid as cTokens, and that per
    /// share none of the three sides fell; or that it was refused for a reason the spec gives,
    /// changing nothing. Returns how far it may have lowered the lent side's total by rounding
    /// down the remaining cTokens' value: one unit.
    /// An LP leaves with the lent side alone: checks it paid the buffer's and the cTokens' parts,
    /// `B x lp / N` and `c x lp / N` rounded down, took nothing of the other side, which stays
    /// recorded, and that it works in every Kamino state, a failed layout check included, since it
    /// reads no Kamino account; refused only when both parts round to nothing.
    fn remove_lent_side(&mut self, lp: usize, shares: u64) -> Result<u64, TestCaseError> {
        use lending_amm::events::LentSideRemoved;
        let (o, l) = (self.market.other_index(), self.market.lent_index);
        let before = self.env.market_state(&self.market.market_state);
        let n = self.env.share_count(&self.market);
        let part = |whole: u64| (whole as u128 * shares as u128 / n as u128) as u64;
        let (other, buffer, ctokens) = (
            part(before.reserves[o]),
            part(before.reserves[l]),
            part(before.ctokens),
        );
        let wallet = self.lps[lp].insecure_clone();
        let lp_ctoken = self.env.lp_ctoken_account(&self.market, &wallet.pubkey());
        let ctokens_before = self.env.balance_or_zero(&lp_ctoken);
        let other_account = self
            .env
            .wallet_token_account(&self.market, &wallet.pubkey(), o);
        let other_before = self.env.balance_or_zero(&other_account);
        let result = self
            .env
            .remove_lent_side(&self.market, &wallet, shares, [buffer, ctokens]);
        if shares == 0 || (buffer == 0 && ctokens == 0) {
            prop_assert!(
                result
                    .as_ref()
                    .is_err_and(|e| e.contains("Error Code: ZeroRemoval.")),
                "{} left with nothing of the lent side",
                IN_KIND
            );
            prop_assert_eq!(
                self.env.market_state(&self.market.market_state),
                before,
                "{}",
                CONSERVED
            );
            return Ok(0);
        }
        let meta = match result {
            Ok(meta) => meta,
            Err(refusal) => {
                prop_assert!(
                    false,
                    "{} the lent side alone was refused: {}",
                    IN_KIND,
                    refusal
                );
                unreachable!()
            }
        };
        let event = &events::<LentSideRemoved>(&meta.logs)[0];
        prop_assert_eq!(
            (event.shares, event.lent, event.ctokens, event.other_left),
            (shares, buffer, ctokens, other),
            "{}",
            VALUE
        );
        let after = self.env.market_state(&self.market.market_state);
        prop_assert_eq!(after.reserves[o], before.reserves[o], "{}", CONSERVED);
        prop_assert_eq!(
            after.reserves[l],
            before.reserves[l] - buffer,
            "{}",
            CONSERVED
        );
        prop_assert_eq!(after.ctokens, before.ctokens - ctokens, "{}", CONSERVED);
        prop_assert_eq!(
            self.env.balance_or_zero(&other_account),
            other_before,
            "{}",
            CONSERVED
        );
        prop_assert_eq!(
            self.env.balance_or_zero(&lp_ctoken),
            ctokens_before + ctokens,
            "{}",
            CONSERVED
        );
        let net = before.deposited as i128 - before.redeemed as i128;
        let take = if ctokens == 0 {
            0
        } else {
            net * ctokens as i128 / before.ctokens as i128
        };
        let (deposited, redeemed) = if net >= 0 {
            (before.deposited as i128 - take, before.redeemed as i128)
        } else {
            (before.deposited as i128, before.redeemed as i128 + take)
        };
        prop_assert_eq!(
            (after.deposited as i128, after.redeemed as i128),
            (deposited, redeemed),
            "{}",
            CONSERVED
        );
        self.taken_in_kind += take;
        self.shares = n - shares;
        self.deposited = after.deposited;
        self.ctokens = after.ctokens;
        self.redeemed = after.redeemed;
        self.lent_side_removals += 1;
        Ok(1)
    }

    fn remove(&mut self, lp: usize, shares: u64, in_kind: bool) -> Result<u64, TestCaseError> {
        use lending_amm::events::LiquidityRemoved;
        let (o, l) = (self.market.other_index(), self.market.lent_index);
        let before = self.env.market_state(&self.market.market_state);
        let n = self.env.share_count(&self.market);
        let reserve = self.reserve();
        // The spec's parts, computed here on their own.
        let part = |whole: u64| (whole as u128 * shares as u128 / n as u128) as u64;
        let (other, buffer, ctokens) = (
            part(before.reserves[o]),
            part(before.reserves[l]),
            part(before.ctokens),
        );
        let worth = reserve.lent_value(ctokens).unwrap();
        let wallet = self.lps[lp].insecure_clone();
        let payout = if in_kind {
            Payout::InKind
        } else {
            Payout::Cash
        };
        let lp_ctoken = self.env.lp_ctoken_account(&self.market, &wallet.pubkey());
        let ctokens_before = self.env.balance_or_zero(&lp_ctoken);
        // What the spec's rules give: the refusal a removal meets, if any.
        let expected = if shares == 0 || (other == 0 && buffer == 0 && ctokens == 0) {
            Some(StrategyError::ZeroRemoval)
        } else if in_kind || ctokens == 0 {
            None
        } else if self.layout_failed {
            // In cash, the cTokens' part reads the reserve, which fails its check.
            Some(StrategyError::ReserveWrongDiscriminator)
        } else if self.redeems_stopped() {
            // klend redeems nothing: the cTokens' part goes in kind only.
            Some(StrategyError::KaminoCannotPay)
        } else if worth == 0 && other == 0 && buffer == 0 {
            Some(StrategyError::ZeroRemoval)
        } else if worth > 0 && worth > self.kamino_can_pay_for(ctokens) {
            Some(StrategyError::KaminoCannotPay)
        } else {
            None
        };
        let tag = if in_kind { IN_KIND } else { STATES };
        match self
            .env
            .remove_liquidity(&self.market, &wallet, shares, [0, 0], payout)
        {
            Ok(meta) => {
                prop_assert!(
                    expected.is_none(),
                    "{} removed {} shares in kind {} despite {:?}",
                    tag,
                    shares,
                    in_kind,
                    expected
                );
                let removed = events::<LiquidityRemoved>(&meta.logs);
                prop_assert_eq!(removed.len(), 1, "{}", VALUE);
                let event = &removed[0];
                prop_assert_eq!(event.shares, shares, "{}", SHARES);
                prop_assert_eq!(event.amounts[o], other, "{} the other side's part", VALUE);
                let after = self.env.market_state(&self.market.market_state);
                prop_assert_eq!(
                    after.reserves[o],
                    before.reserves[o] - other,
                    "{}",
                    CONSERVED
                );
                prop_assert_eq!(
                    after.reserves[l],
                    before.reserves[l] - buffer,
                    "{}",
                    CONSERVED
                );
                if in_kind {
                    prop_assert_eq!(event.amounts[l], buffer, "{} the buffer's part", VALUE);
                    prop_assert_eq!(
                        (event.ctokens, event.redeemed),
                        (ctokens, 0),
                        "{} the cTokens' part",
                        VALUE
                    );
                    prop_assert_eq!(
                        self.env.balance_or_zero(&lp_ctoken),
                        ctokens_before + ctokens,
                        "{}",
                        CONSERVED
                    );
                    prop_assert_eq!(after.ctokens, before.ctokens - ctokens, "{}", CONSERVED);
                    // The cTokens take their part of the net amount lent, rounded towards zero,
                    // off whichever running total is the larger.
                    let net = before.deposited as i128 - before.redeemed as i128;
                    let take = if ctokens == 0 {
                        0
                    } else {
                        net * ctokens as i128 / before.ctokens as i128
                    };
                    let (deposited, redeemed) = if net >= 0 {
                        (before.deposited as i128 - take, before.redeemed as i128)
                    } else {
                        (before.deposited as i128, before.redeemed as i128 + take)
                    };
                    prop_assert_eq!(
                        (after.deposited as i128, after.redeemed as i128),
                        (deposited, redeemed),
                        "{}",
                        CONSERVED
                    );
                    self.taken_in_kind += take;
                } else {
                    // Redeemed only when worth a unit at the stored rate; then klend pays at least
                    // that, and the LP receives it with the buffer's part.
                    let burned = if worth > 0 { ctokens } else { 0 };
                    prop_assert_eq!(event.ctokens, burned, "{} the cTokens' part", VALUE);
                    prop_assert!(event.redeemed >= worth, "{} redeemed short", VALUE);
                    prop_assert_eq!(
                        event.amounts[l],
                        buffer + event.redeemed,
                        "{} the lent side's part",
                        VALUE
                    );
                    prop_assert_eq!(after.ctokens, before.ctokens - burned, "{}", CONSERVED);
                    prop_assert_eq!(
                        after.redeemed,
                        before.redeemed + event.redeemed as u128,
                        "{}",
                        CONSERVED
                    );
                    prop_assert_eq!(
                        self.env.balance_or_zero(&lp_ctoken),
                        ctokens_before,
                        "{}",
                        CONSERVED
                    );
                    prop_assert_eq!(after.deposited, before.deposited, "{}", CONSERVED);
                }
                // Per share, none of R, B and c falls: X' x N >= X x N'.
                let n_after = n - shares;
                for (now, was) in [
                    (after.reserves[o], before.reserves[o]),
                    (after.reserves[l], before.reserves[l]),
                    (after.ctokens, before.ctokens),
                ] {
                    prop_assert!(
                        now as u128 * n as u128 >= was as u128 * n_after as u128,
                        "{} a removal lowered a side per share",
                        VALUE
                    );
                }
                self.shares = n_after;
                self.deposited = after.deposited;
                self.ctokens = after.ctokens;
                self.redeemed = after.redeemed;
                self.removals[in_kind as usize] += 1;
                Ok(1)
            }
            Err(refusal) => {
                let expected = expected.map(|e| format!("{e:?}"));
                let expected = expected.as_deref().unwrap_or("an unexpected refusal");
                prop_assert!(
                    refusal.contains(&format!("Error Code: {expected}.")),
                    "{} {} of {} shares, in kind {}: {}",
                    tag,
                    expected,
                    shares,
                    in_kind,
                    refusal
                );
                prop_assert_eq!(
                    self.env.market_state(&self.market.market_state),
                    before,
                    "{}",
                    CONSERVED
                );
                Ok(0)
            }
        }
    }

    /// The lending market as the program reads it.
    fn lending_market(&self) -> lending_amm::kamino::LendingMarket {
        let entry = &lending_amm::config::LENT_MINTS[self.env.lent_entry_of(&self.market)];
        let data = self.env.data(&ck(&entry.lending_market));
        lending_amm::kamino::read_lending_market(
            &entry.lending_market,
            &lending_amm::config::KLEND_PROGRAM,
            &data,
            entry,
        )
        .unwrap()
    }

    /// Whether klend redeems nothing right now: either emergency mode, or a deprecated reserve.
    fn redeems_stopped(&self) -> bool {
        self.lending_market().emergency_mode || self.reserve().emergency_mode || self.deprecated()
    }

    /// The market's exposure, `X = max(V, T)` with `T = L - floor(L x BUFFER_TARGET_BPS /
    /// 10,000)`, by the spec's formula on the market as it is.
    fn exposure(&self) -> u64 {
        let lent = self.market.lent_index;
        let total = self.effective()[lent];
        let value = total - self.env.market_state(&self.market.market_state).reserves[lent];
        let target = (total as u128 * BUFFER_TARGET_BPS as u128 / 10_000) as u64;
        value.max(total - target)
    }

    /// Anyone calls `rebalance`; checks it did what the spec's rules give for Kamino's state,
    /// stated here on their own: while the reserve fails its layout check or Kamino redeems
    /// nothing it refuses; withdraw mode is entered below `WITHDRAW_MODE_ENTER x X` of free
    /// liquidity, left above `WITHDRAW_MODE_EXIT x X` and kept between, so a market in withdraw
    /// mode stays in it while the free liquidity is at or below the exit threshold; in withdraw
    /// mode it only redeems, everything Kamino can pay; outside it it moves the buffer's share
    /// only towards its target; it never deposits while Kamino blocks cToken deposits; a call
    /// that changes the mode succeeds even when it moves nothing; and a refused call changes
    /// nothing.
    ///
    /// klend pays at the rate it refreshes to, so a redeem planned right up to Kamino's free
    /// liquidity or withdrawal cap on a reserve whose stored rate is older than
    /// `KAMINO_RATE_HEADROOM_BPS` covers overshoots it, and klend refuses it; then nothing
    /// changed, and the keeper's way, klend's `refresh_reserve` first, lands it
    /// (docs/spec/lending-pool.md, "The rule").
    fn rebalance(&mut self, refresh_first: bool) -> Result<u64, TestCaseError> {
        use lending_amm::buffer::{band, plan, target, Band, Move};
        use lending_amm::config::{WITHDRAW_MODE_ENTER, WITHDRAW_MODE_EXIT};
        if self.layout_failed {
            let before = self.env.market_state(&self.market.market_state);
            let result = self.env.rebalance(&self.market, None);
            prop_assert!(
                matches!(&result, Err(e) if e.contains("Error Code: ReserveWrongDiscriminator.")),
                "{} rebalance on a reserve failing its check: {:?}",
                STATES,
                result.map(|_| ())
            );
            prop_assert_eq!(
                self.env.market_state(&self.market.market_state),
                before,
                "{}",
                CONSERVED
            );
            self.rebalances[5] += 1;
            return Ok(0);
        }
        // klend refuses a refresh in emergency mode, where `rebalance` refuses anyway.
        if refresh_first && !self.redeems_stopped() {
            let refresh = self.env.refresh_reserve_instruction(&self.market);
            self.env.send(&[refresh], &[]).map_err(|e| {
                TestCaseError::fail(format!(
                    "{REBALANCE} klend refused the keeper's refresh: {e}"
                ))
            })?;
        }
        let refreshed_slot = {
            let reserve = self.env.reserve_of(&self.market);
            let at = super::kamino::klend_layout::RESERVE_LAST_UPDATE_SLOT;
            u64::from_le_bytes(self.env.data(&reserve)[at..at + 8].try_into().unwrap())
        };
        let stale = refreshed_slot != self.env.clock().slot;
        let lent = self.market.lent_index;
        let before = self.env.market_state(&self.market.market_state);
        let reserve = self.reserve();
        let total = self.effective()[lent];
        let buffer = before.reserves[lent];
        let value = total - buffer;
        let entry = &lending_amm::config::LENT_MINTS[self.env.lent_entry_of(&self.market)];
        let can_pay = reserve.can_pay_planned(
            &self.lending_market(),
            before.ctokens,
            self.env.clock().unix_timestamp,
        );
        let free = reserve.freely_available() as u128;
        let exposure = self.exposure() as u128;
        let stopped = self.redeems_stopped();
        let blocked = reserve.block_ctoken_usage;
        let by_thresholds = if free < WITHDRAW_MODE_ENTER as u128 * exposure {
            true
        } else if free > WITHDRAW_MODE_EXIT as u128 * exposure {
            false
        } else {
            before.withdraw_mode
        };
        // A market in withdraw mode leaves only once it has seen the free liquidity above the
        // exit threshold for `WITHDRAW_MODE_EXIT_DELAY_SLOTS`; meanwhile it stays, recording when
        // it first saw it so, and a reading at or below the threshold starts the wait again.
        let slot = self.env.clock().slot;
        let wants_out = before.withdraw_mode && !by_thresholds;
        // Stated apart from the program's own comparison: the slots since the sighting.
        let waited = before.exit_seen_slot > 0
            && slot.saturating_sub(before.exit_seen_slot) >= WITHDRAW_MODE_EXIT_DELAY_SLOTS;
        let (mode, seen) = if stopped {
            // While Kamino redeems nothing it only forgets a wait.
            (before.withdraw_mode, 0)
        } else if wants_out && !waited {
            let first = if before.exit_seen_slot == 0 {
                slot.max(1)
            } else {
                before.exit_seen_slot
            };
            (true, first)
        } else {
            (by_thresholds, 0)
        };
        // What the spec's rules give: a move, or no move with the mode changed, or a refusal.
        let planned: Result<Option<Move>, StrategyError> = if stopped {
            if before.exit_seen_slot != 0 {
                Ok(None)
            } else {
                Err(StrategyError::KaminoStopped)
            }
        } else {
            let moved = if mode {
                let asked = value.min(can_pay);
                if asked == 0 || (asked < entry.min_rebalance && asked < value) {
                    Err(StrategyError::BelowMinRebalance)
                } else {
                    Ok(Move::Redeem(asked))
                }
            } else {
                match plan(buffer, total, can_pay, entry.min_rebalance) {
                    Ok(Move::Deposit(_)) if blocked => Err(StrategyError::KaminoDepositsBlocked),
                    other => other,
                }
            };
            match moved {
                Ok(moved) => Ok(Some(moved)),
                Err(_) if mode != before.withdraw_mode || seen != before.exit_seen_slot => Ok(None),
                Err(rule) => Err(rule),
            }
        };
        let result = self.env.rebalance(&self.market, None);
        let after = self.env.market_state(&self.market.market_state);
        // A market in withdraw mode stays in it while Kamino's free liquidity is at or below the
        // exit threshold, however much it has redeemed.
        // Nor does it wait to leave: a reading at or below the threshold forgets any wait, unless
        // Kamino has stopped redeems, when `rebalance` refuses before reading anything else.
        if before.withdraw_mode && free <= WITHDRAW_MODE_EXIT as u128 * exposure {
            prop_assert!(
                after.withdraw_mode,
                "{} left withdraw mode at {} free, X {}",
                WITHDRAW_MODE,
                free,
                exposure
            );
            prop_assert!(
                after.exit_seen_slot == 0,
                "{} waits to leave withdraw mode at {} free, X {}",
                WITHDRAW_MODE,
                free,
                exposure
            );
        }
        // ...and leaves only after the wait: one reading, which a bundle could inflate, never
        // takes it out.
        if before.withdraw_mode && !after.withdraw_mode {
            prop_assert!(
                waited,
                "{} left withdraw mode without waiting",
                WITHDRAW_MODE
            );
        }
        match (planned, result) {
            (Ok(planned), Ok(_)) => {
                prop_assert_eq!(after.withdraw_mode, mode, "{}", WITHDRAW_MODE);
                prop_assert_eq!(after.exit_seen_slot, seen, "{}", WITHDRAW_MODE);
                let total_after = self.effective()[lent];
                let buffer_after = after.reserves[lent];
                // Within Kamino's rounding: one cToken's worth, rounded up, and a unit.
                let one_ctoken = reserve
                    .total_supply_sf()
                    .unwrap()
                    .div_ceil((reserve.mint_total_supply as u128) << 60)
                    as u64
                    + 1;
                match planned {
                    None => {
                        // Only the mode, or the wait to leave it, changed.
                        prop_assert!(
                            mode != before.withdraw_mode || seen != before.exit_seen_slot,
                            "{} changed nothing",
                            WITHDRAW_MODE
                        );
                        prop_assert_eq!(
                            (
                                after.reserves,
                                after.ctokens,
                                after.deposited,
                                after.redeemed
                            ),
                            (
                                before.reserves,
                                before.ctokens,
                                before.deposited,
                                before.redeemed
                            ),
                            "{}",
                            REBALANCE
                        );
                    }
                    Some(Move::Deposit(asked)) => {
                        prop_assert!(
                            !mode && !blocked,
                            "{} deposited in withdraw mode or while blocked",
                            REBALANCE
                        );
                        prop_assert_eq!(band(buffer, total), Band::Above, "{}", REBALANCE);
                        let taken = buffer - buffer_after;
                        prop_assert!(
                            taken <= asked && asked - taken <= one_ctoken,
                            "{} deposited {} of {}",
                            REBALANCE,
                            taken,
                            asked
                        );
                        prop_assert!(after.ctokens > before.ctokens, "{}", REBALANCE);
                        prop_assert_eq!(
                            after.deposited,
                            before.deposited + taken as u128,
                            "{}",
                            CONSERVED
                        );
                        prop_assert_eq!(after.redeemed, before.redeemed, "{}", CONSERVED);
                        // On the target it was planned at, within klend's rounding; klend's
                        // refresh then accrues interest that raises L, and the target, a little.
                        let planned_target = target(total);
                        prop_assert!(buffer_after >= planned_target, "{}", REBALANCE);
                        prop_assert!(buffer_after - planned_target <= one_ctoken, "{}", REBALANCE);
                    }
                    Some(Move::Redeem(asked)) => {
                        if !mode {
                            prop_assert_eq!(band(buffer, total), Band::Below, "{}", REBALANCE);
                        }
                        let received = buffer_after - buffer;
                        // klend pays at the rate it refreshes to, at most the rate it leaves:
                        // the cTokens it burned are worth at most what was asked at the stored
                        // rate, so it pays at most that, grown by the rate's rise.
                        let reserve_after = self.reserve();
                        let rate = |r: &lending_amm::kamino::Reserve| {
                            r.total_supply_sf().unwrap() as f64 / r.mint_total_supply as f64
                        };
                        let accrual = asked as f64 * (rate(&reserve_after) / rate(&reserve) - 1.0);
                        let allowed = asked + one_ctoken + accrual.max(0.0).ceil() as u64;
                        prop_assert!(
                            received <= allowed,
                            "{} redeemed {} > {}",
                            REBALANCE,
                            received,
                            allowed
                        );
                        prop_assert!(after.ctokens < before.ctokens, "{}", REBALANCE);
                        prop_assert_eq!(
                            after.redeemed,
                            before.redeemed + received as u128,
                            "{}",
                            CONSERVED
                        );
                        prop_assert_eq!(after.deposited, before.deposited, "{}", CONSERVED);
                        if !mode {
                            prop_assert!(
                                buffer_after <= target(total) + (allowed - asked),
                                "{} redeemed past the target",
                                REBALANCE
                            );
                        }
                    }
                }
                // Outside withdraw mode, towards the target: the distance from it in basis
                // points of the lent side never grows.
                if !mode && planned.is_some() {
                    let distance = |b: u64, l: u64| {
                        (b as i128 * 10_000 - l as i128 * BUFFER_TARGET_BPS as i128).abs()
                            * 1_000_000
                            / (l as i128).max(1)
                    };
                    prop_assert!(
                        distance(buffer_after, total_after) <= distance(buffer, total),
                        "{} moved away from the target",
                        REBALANCE
                    );
                }
                self.ctokens = after.ctokens;
                self.deposited = after.deposited;
                self.redeemed = after.redeemed;
                match planned {
                    Some(Move::Deposit(_)) => self.rebalances[0] += 1,
                    Some(Move::Redeem(_)) => self.rebalances[1] += 1,
                    None => {}
                }
                if mode != before.withdraw_mode {
                    self.rebalances[6] += 1;
                }
                Ok(planned.is_some() as u64)
            }
            (Ok(Some(Move::Redeem(asked))), Err(refusal))
                if stale
                    && asked == can_pay
                    && (refusal.contains("Error Code: InsufficientLiquidity.")
                        || refusal.contains("Error Code: WithdrawalCapReached.")) =>
            {
                prop_assert_eq!(after, before, "{}", CONSERVED);
                self.rebalances[7] += 1;
                self.rebalance(true)
            }
            (Err(rule), Err(refusal)) => {
                prop_assert!(
                    refusal.contains(&format!("Error Code: {rule:?}.")),
                    "{} planned {:?}, refused with {}",
                    REBALANCE,
                    rule,
                    refusal
                );
                prop_assert_eq!(after, before, "{}", CONSERVED);
                let slot = match rule {
                    StrategyError::WithinBand => 2,
                    StrategyError::BelowMinRebalance => 3,
                    StrategyError::KaminoStopped => 4,
                    _ => 5,
                };
                self.rebalances[slot] += 1;
                Ok(0)
            }
            (planned, result) => {
                let tag = if after.withdraw_mode != before.withdraw_mode {
                    WITHDRAW_MODE
                } else {
                    REBALANCE
                };
                prop_assert!(
                    false,
                    "{} planned {:?}, got {:?}",
                    tag,
                    planned,
                    result.map(|_| ())
                );
                Ok(0)
            }
        }
    }

    /// Checks every invariant; `rounding` is how far the last step may have lowered the lent
    /// side's total by Kamino's rounding, and `rate_fell` whether it lowered Kamino's rate.
    fn check(
        &self,
        value_per_share: &mut (u128, u128),
        rounding: u64,
        rate_fell: bool,
    ) -> Result<(), TestCaseError> {
        let env = &self.env;
        let market = &self.market;
        let state = env.market_state(&market.market_state);

        // A market's identity never changes, nor who holds its vaults and its cToken account,
        // which no step may delegate or make closable (#411).
        let fixed = |s: &lending_amm::LendingAmmMarket| {
            (
                (s.version, s.vaults_held_by_state, s.bump, s.authority_bump),
                (s.lent_index, s.lp_fee_bps, s.mints, s.vaults),
                (s.market_signer, s.lp_mint, s.ctoken_account, s.reserve),
                (s.collateral_mint, s.seeder, s.created_slot, s.created_at),
            )
        };
        prop_assert_eq!(fixed(&state), fixed(&self.initial), "{}", FIXED);
        for account in [
            market.vaults[0],
            market.vaults[1],
            market.addresses.ctoken_account,
        ] {
            let data = env.data(&account);
            prop_assert_eq!(&data[32..64], self.holder.as_ref(), "{} owner", FIXED);
            prop_assert!(
                data[72..76] == [0; 4] && data[129..133] == [0; 4],
                "{} {} delegated or closable",
                FIXED,
                account
            );
        }

        // What was recorded never exceeds what is held.
        let ctokens_held = env.balance(&market.addresses.ctoken_account);
        prop_assert!(state.ctokens <= ctokens_held, "{} cTokens", RECORDED);
        for i in 0..2 {
            let vault = env.balance(&market.vaults[i]);
            prop_assert!(state.reserves[i] <= vault, "{} vault {}", RECORDED, i);
        }

        // Value conserved: each vault holds what is recorded plus what was donated, and no
        // token went anywhere but known holders and Pipeline's fee accounts.
        for i in 0..2 {
            let vault = env.balance(&market.vaults[i]);
            prop_assert_eq!(
                vault,
                state.reserves[i] + self.donated[i],
                "{} vault {}",
                CONSERVED,
                i
            );
            let fees = env.balance_or_zero(&pda::fee_account(
                &market.market,
                &market.mints[i],
                &market.token_programs[i],
            ));
            let mut held = vault as u128 + fees as u128;
            for wallet in self.traders.iter().chain(&self.lps) {
                held += self.holding(&wallet.pubkey(), i) as u128;
            }
            held += self.with_donors[i];
            // The lent mint `rebalance` deposited into Kamino and has not redeemed, the part
            // LPs took as cTokens included.
            let mut lent_to_kamino = 0i128;
            if i == market.lent_index {
                lent_to_kamino =
                    self.deposited as i128 - self.redeemed as i128 + self.taken_in_kind;
            }
            prop_assert_eq!(
                held as i128 + lent_to_kamino,
                self.created[i] as i128,
                "{} mint {}",
                CONSERVED,
                i
            );
        }

        // Only rebalance, a swap's redeem and a removal move the recorded cTokens and the running
        // totals, and the cToken account holds them plus what was donated.
        prop_assert_eq!(state.ctokens, self.ctokens, "{} cTokens", CONSERVED);
        prop_assert_eq!(
            (state.deposited, state.redeemed),
            (self.deposited, self.redeemed),
            "{}",
            CONSERVED
        );
        prop_assert_eq!(
            ctokens_held,
            self.ctokens + self.donated_ctokens,
            "{}",
            CONSERVED
        );

        // The share count changes only by add_liquidity, remove_liquidity and SPL burns, and the
        // lock account's balance never falls.
        let n = env.share_count(market);
        prop_assert_eq!(n, self.shares, "{}", SHARES);
        prop_assert!(n >= MINIMUM_LIQUIDITY, "{}", SHARES);
        // Once open, a market never goes back to the first-deposit path, which would mint shares
        // at a price of the depositor's choosing: the other side's reserve never returns to 0
        // (Book of Knowledge's SH-10, docs/security/lending-amm/maths-properties.md).
        prop_assert!(
            state.reserves[market.other_index()] > 0,
            "{} the other side's reserve fell to 0",
            SHARES
        );
        prop_assert_eq!(
            env.balance_or_zero(&env.lock_account(market)),
            self.locked,
            "{}",
            SHARES
        );

        // The value of an LP share, R x L / N^2, never falls but for a fall in Kamino's rate and
        // Kamino's rounding of the lent side: compare R'(L' + rounding) x N^2 >= R L x N'^2 in
        // 256 bits.
        let effective = self.effective();
        let product = effective[0] as u128 * effective[1] as u128;
        let mut with_rounding = effective;
        with_rounding[market.lent_index] += rounding;
        let allowed = with_rounding[0] as u128 * with_rounding[1] as u128;
        let square = n as u128 * n as u128;
        let (old_product, old_square) = *value_per_share;
        prop_assert!(
            rate_fell || wide_mul(allowed, old_square) >= wide_mul(old_product, square),
            "{} an LP share lost value",
            VALUE
        );
        *value_per_share = (product, square);

        // Every holder can exit: every LP can remove all their shares in kind, whatever Kamino's
        // state, unless every part of what they hold rounds to nothing...
        for lp in &self.lps {
            let held = env.lp_shares_of(market, &lp.pubkey());
            if held == 0 {
                continue;
            }
            let remove = env.remove_liquidity_instruction(
                market,
                &lp.pubkey(),
                held,
                [0, 0],
                Payout::InKind,
            );
            if let Err(refusal) = env.simulate_signed(&[remove], &[lp]) {
                let part = |whole: u64| whole as u128 * held as u128 / n as u128;
                let nothing = part(state.reserves[0]) == 0
                    && part(state.reserves[1]) == 0
                    && part(state.ctokens) == 0;
                prop_assert!(
                    nothing && refusal.contains("Error Code: ZeroRemoval."),
                    "{} an LP can't exit: {}",
                    IN_KIND,
                    refusal
                );
            }
        }
        // ...and every trader can sell everything they hold of each mint.
        for trader in &self.traders {
            for input in 0..2 {
                // All they hold, less Pipeline's fee on top.
                let amount = amount_for_budget(self.holding(&trader.pubkey(), input), 0);
                if amount == 0 {
                    continue;
                }
                if let Err(refusal) = env.quote(market, &exact_in(input, 1 - input, amount)) {
                    prop_assert!(
                        self.refusal_expected(input, amount, &refusal),
                        "{} a trader can't exit: {}",
                        EXIT,
                        refusal
                    );
                }
            }
        }
        Ok(())
    }

    /// What the case reached, printed with `--nocapture`.
    fn summary(&self, seeded: bool) -> String {
        let [deposits, redeems, within, below, stopped, blocked, mode_changes, stale] =
            self.rebalances;
        let [cash, in_kind] = self.removals;
        let [locks, burns] = self.locks_and_burns;
        let KaminoMoves {
            rate_rises,
            write_offs,
            total_write_offs,
            steps_failing_layout: layout_failed,
            stale_retries,
        } = self.kamino_moves;
        format!(
            "{}: rebalance: {deposits} deposits, {redeems} redeems, refused {within} inside the band, \
             {below} below the floor, {stopped} while Kamino redeemed nothing and {blocked} for \
             another state, {mode_changes} withdraw mode changes, {stale} stale redeems retried with \
             klend's refresh first; {} swaps redeemed their shortfall; removals: {cash} in cash, \
             {in_kind} in kind, {} of the lent side alone; {locks} locks and {burns} burns; Kamino: {rate_rises} rate rises, \
             {write_offs} write-offs, {total_write_offs} total, {layout_failed} steps failing the \
             layout check; {stale_retries} swaps and deposits refused on a stale reserve and sent \
             again with klend's refresh first",
            if seeded { "seeded" } else { "created" },
            self.redeeming_swaps,
            self.lent_side_removals
        )
    }
}

/// `a x b` as a 256-bit number, high half first, so two products compare correctly.
pub fn wide_mul(a: u128, b: u128) -> (u128, u128) {
    let mask = u64::MAX as u128;
    let (a1, a0) = (a >> 64, a & mask);
    let (b1, b0) = (b >> 64, b & mask);
    let (mid, mid_carry) = (a1 * b0).overflowing_add(a0 * b1);
    let (lo, lo_carry) = (a0 * b0).overflowing_add(mid << 64);
    let hi = a1 * b1 + (mid >> 64) + ((mid_carry as u128) << 64) + lo_carry as u128;
    (hi, lo)
}
