//! The stateful invariant fuzzer across every instruction (docs/spec/single-use-amm.md,
//! "Invariants"; docs/spec/README.md, "Test layers" 3): Proptest builds a market of a random
//! shape and a random sequence of everything anyone can do to it, with clock jumps that cross
//! its rule set's times, and each step is sent as real transactions through the router copied
//! from devnet in LiteSVM. After every step the fuzzer checks the bar's three invariants and
//! the spec's three beyond them against a model kept by the test itself:
//!
//! - value is conserved: each mint's tokens only move between the wallets, the vaults and
//!   Pipeline's fee accounts, so their sum never changes;
//! - every holder can exit: a sale of a holder's whole holding is quoted at what the model
//!   prices, which pays out something whenever it can, and is never refused but by the
//!   fixed-price sale's close, after which `settle` pays out; every holder sells out at the end;
//! - each quote equals its swap, and both equal the model's price, written here from the spec
//!   and not from `pricing.rs`;
//! - a buy is refused exactly when the rule set's rule says so at the market's clock, by the
//!   model's own statement of the rule (not `rules.rs`), and a sale never is, before a
//!   fixed-price sale closes;
//! - the market's recorded reserves never exceed its vaults' balances, and are what the model
//!   says they are;
//! - a fixed-price sale's round trip never returns more than went in, and `settle` pays
//!   exactly the vaults' balances to the two owners its creation parameters named.
//!
//! A plain `cargo test` runs `DEFAULT_CASES` sequences of up to `DEFAULT_STEPS` steps from a
//! fixed seed, and fails unless every outcome of every step came up; `PROPTEST_CASES` and
//! `FUZZ_STEPS` change the sizes, and `FUZZ_SEED` the seed (`random` for a fresh one). A
//! failing sequence is shrunk to a minimal one and printed with its seed.

mod common;

use std::collections::{BTreeMap, BTreeSet};

use common::*;
use pipeline_client::interface::fees;
use pipeline_client::{pda, Pubkey};
use proptest::prelude::*;
use proptest::test_runner::{Config, RngAlgorithm, TestCaseError, TestError, TestRng, TestRunner};
use solana_keypair::Keypair;
use solana_signer::Signer;
use __LIB__::StrategyError;

const DEFAULT_CASES: u32 = 200;
const DEFAULT_STEPS: usize = 40;
/// The traders, by index in steps; index `TRADERS` is the seeder.
const TRADERS: usize = 3;
const SEEDER: usize = TRADERS;
// @only time-gated allowlisted
const BPS: u128 = 10_000;
// @end

/// How a market is set up, chosen by Proptest.
#[derive(Clone, Debug)]
struct Shape {
    token_index: u8,
    /// Whether each mint is a Token-2022 mint, else an SPL Token one.
    token_2022: [bool; 2],
    decimals: [u8; 2],
    /// What the seeder puts in, by mint index.
    seed: [u64; 2],
    /// Seeded as the world is built, else by a `Seed` step.
    seeded_at_start: bool,
    /// What each trader holds at the start, by mint index.
    holdings: [[u64; 2]; TRADERS],
    // @only time-gated allowlisted
    fee_bps: u16,
    // @end
    // @only time-gated fixed-price-sale
    /// When buys open, in seconds from the creation; below 0 for already open.
    opens_in: i64,
    // @end
    // @only time-gated
    /// How long after the opening, or after the creation when buys are already open, buys
    /// close, or `None` for never.
    closes_after: Option<i64>,
    // @end
    // @only fixed-price-sale
    price_money: u64,
    price_tokens: u64,
    /// How long after the later of the creation and the opening the sale closes.
    sale_secs: i64,
    // @end
    // @only allowlisted
    /// When anyone may buy, in seconds from the creation, or `None` for listed wallets only.
    public_in: Option<i64>,
    /// The seeder is the list authority, else a key of its own.
    seeder_lists: bool,
    /// The traders listed as the world is built.
    listed_at_start: [bool; TRADERS],
    // @end
}

/// An amount `mantissa × 10^exp`, capped at what the wallet can spend.
#[derive(Clone, Copy, Debug)]
struct Size {
    mantissa: u64,
    exp: u32,
}

impl Size {
    fn of(self) -> u64 {
        self.mantissa * 10u64.pow(self.exp)
    }
}

/// One thing anyone can do, chosen by Proptest.
#[derive(Clone, Debug)]
enum Step {
    /// A buy of the market's token with its money, by wallet `wallet` (the seeder at
    /// `SEEDER`).
    Buy { wallet: usize, size: Size },
    /// A sale of the market's token for its money.
    Sell { wallet: usize, size: Size },
    /// The largest sale of a wallet's whole holding the router lets through, its fee on top.
    SellAll { wallet: usize },
    /// Tokens sent straight to a vault: the money by a stranger, the token by its biggest holder.
    Donate { side: usize, size: Size },
    /// The clock moves on by `secs`.
    Jump { secs: i64 },
    /// The clock moves to one of the rule set's times plus `offset`, if that is ahead.
    JumpTo { time: usize, offset: i64 },
    /// `seed`, signed by the seeder or by trader 0, naming the market's terms or others, with
    /// the rule set's amounts or ones its seeding rule refuses.
    Seed { stranger: bool, wrong_terms: bool, bad_amounts: bool },
    // @only fixed-price-sale
    /// `settle` by a stranger, of mint `side`, or of both in one transaction when `None`.
    Settle { side: Option<u8> },
    // @end
    // @only allowlisted
    /// `allow` of trader `wallet`, signed by the list authority or by trader 0.
    Allow { authority: bool, wallet: usize },
    /// `disallow` of trader `wallet`, signed by the list authority or by trader 0.
    Disallow { authority: bool, wallet: usize },
    // @end
}

/// A log-uniform amount from 1 to `upper`.
fn amount_up_to(upper: u32) -> impl Strategy<Value = u64> {
    (1u64..10, 0..upper).prop_map(|(mantissa, exp)| mantissa * 10u64.pow(exp))
}

fn shapes() -> impl Strategy<Value = Shape> {
    let mints = (0u8..2, any::<[bool; 2]>(), [0u8..10, 0u8..10]);
    let funds = (
        [amount_up_to(13), amount_up_to(13)],
        prop::bool::weighted(0.6),
        [[amount_up_to(12), amount_up_to(12)], [amount_up_to(12), amount_up_to(12)], [amount_up_to(12), amount_up_to(12)]],
    );
    // @only time-gated
    // Buys close at least a second past the seed's buy delay after the creation, so a seed in
    // its own second leaves one for buying.
    let rules = (0u16..=__LIB__::config::MAX_FEE_BPS, times(), prop::option::weighted(0.6, SEED_BUY_DELAY + 1..3 * 86_400));
    // @end
    // @only fixed-price-sale
    // The sale closes at least a second past the seed's buy delay after the creation, so a seed
    // in its own second leaves one for buying.
    let rules = (amount_up_to(6), amount_up_to(6), times(), SEED_BUY_DELAY + 1..3 * 86_400);
    // @end
    // @only allowlisted
    let rules = (
        0u16..=__LIB__::config::MAX_FEE_BPS,
        prop::option::weighted(0.7, times()),
        any::<bool>(),
        any::<[bool; TRADERS]>(),
    );
    // @end
    (mints, funds, rules).prop_map(|((token_index, token_2022, decimals), (seed, seeded_at_start, holdings), rules)| {
        let token = token_index as usize;
        let mut seed = seed;
        let mut holdings = holdings;
        // Every seed is the token's whole supply, so traders hold money only and all their
        // tokens are bought from the market.
        for holding in &mut holdings {
            holding[token] = 0;
        }
        // @only fixed-price-sale
        // The sale's seed is the tokens for sale only.
        seed[1 - token] = 0;
        // @end
        let _ = (&mut seed, &mut holdings, token);
        // @only time-gated
        let (fee_bps, opens_in, closes_after) = rules;
        // @end
        // @only fixed-price-sale
        let (price_money, price_tokens, opens_in, sale_secs) = rules;
        // @end
        // @only allowlisted
        let (fee_bps, public_in, seeder_lists, listed_at_start) = rules;
        // @end
        Shape {
            token_index,
            token_2022,
            decimals,
            seed,
            seeded_at_start,
            holdings,
            // @only time-gated allowlisted
            fee_bps,
            // @end
            // @only time-gated fixed-price-sale
            opens_in,
            // @end
            // @only time-gated
            closes_after,
            // @end
            // @only fixed-price-sale
            price_money,
            price_tokens,
            sale_secs,
            // @end
            // @only allowlisted
            public_in,
            seeder_lists,
            listed_at_start,
            // @end
        }
    })
}

/// A time from the creation, mostly within days, already passed a fifth of the time.
fn times() -> impl Strategy<Value = i64> {
    prop_oneof![1 => -3_600i64..=0, 4 => 1i64..3 * 86_400]
}

fn sizes() -> impl Strategy<Value = Size> {
    (1u64..10, 0u32..14).prop_map(|(mantissa, exp)| Size { mantissa, exp })
}

fn steps() -> impl Strategy<Value = Step> {
    let wallet = 0..=SEEDER;
    prop_oneof![
        6 => (wallet.clone(), sizes()).prop_map(|(wallet, size)| Step::Buy { wallet, size }),
        5 => (wallet.clone(), sizes()).prop_map(|(wallet, size)| Step::Sell { wallet, size }),
        1 => wallet.prop_map(|wallet| Step::SellAll { wallet }),
        1 => (0usize..2, sizes()).prop_map(|(side, size)| Step::Donate { side, size }),
        2 => prop_oneof![1i64..60, 60i64..3_600, 3_600i64..2 * 86_400].prop_map(|secs| Step::Jump { secs }),
        2 => (0usize..2, -1i64..=1).prop_map(|(time, offset)| Step::JumpTo { time, offset }),
        1 => (prop::bool::weighted(0.3), prop::bool::weighted(0.3), prop::bool::weighted(0.3))
            .prop_map(|(stranger, wrong_terms, bad_amounts)| Step::Seed { stranger, wrong_terms, bad_amounts }),
        // @only fixed-price-sale
        1 => prop::option::of(0u8..2).prop_map(|side| Step::Settle { side }),
        // @end
        // @only allowlisted
        2 => (prop::bool::weighted(0.8), 0..TRADERS).prop_map(|(authority, wallet)| Step::Allow { authority, wallet }),
        1 => (prop::bool::weighted(0.8), 0..TRADERS).prop_map(|(authority, wallet)| Step::Disallow { authority, wallet }),
        // @end
    ]
}

/// Why the model says a call is refused: one of this program's errors, or another
/// program's error code (Anchor's, the system program's).
#[derive(Clone, Copy, Debug)]
enum Refusal {
    Strategy(StrategyError),
    // @only allowlisted
    Other(u32, &'static str),
    // @end
}

impl Refusal {
    fn code(self) -> u32 {
        match self {
            Refusal::Strategy(error) => code_of(error),
            // @only allowlisted
            Refusal::Other(code, _) => code,
            // @end
        }
    }

    fn name(self) -> String {
        match self {
            Refusal::Strategy(error) => format!("{error:?}"),
            // @only allowlisted
            Refusal::Other(_, name) => name.to_string(),
            // @end
        }
    }
}

use Refusal::Strategy as S;

/// A trade the model prices: the input it is charged, the rest refunded, and its output.
#[derive(Clone, Copy, Debug)]
struct Priced {
    charged: u64,
    out: u64,
}

/// What the test knows of the market, kept from the spec, never read from the program.
struct Model {
    params: InitParams,
    seeded: bool,
    /// The Unix time of the seed, 0 before it.
    seeded_at: i64,
    reserves: [u64; 2],
    // @only fixed-price-sale
    settled: bool,
    /// Per wallet, the money the market took in for its buys and paid out for its sales.
    paid_in: [u64; SEEDER + 1],
    got_out: [u64; SEEDER + 1],
    // @end
    // @only allowlisted
    listed: [bool; TRADERS],
    // @end
}

impl Model {
    fn token(&self) -> usize {
        self.params.token_index as usize
    }

    /// The rule set's refusal of a trade at the Unix time `now`, stated from the spec's
    /// "Rule sets" table.
    #[allow(unused_variables)]
    fn rule_refusal(&self, wallet: usize, is_buy: bool, now: i64) -> Option<StrategyError> {
        let p = &self.params;
        // @only fixed-price-sale
        // From its close, the sale refuses both ways.
        if self.settled || now >= p.closes_at {
            return Some(StrategyError::SaleClosed);
        }
        // @end
        if !is_buy {
            return None;
        }
        // @only time-gated fixed-price-sale
        if now < p.opens_at {
            return Some(StrategyError::BuysNotOpen);
        }
        // @end
        // @only time-gated
        if p.buys_close_at != 0 && now >= p.buys_close_at {
            return Some(StrategyError::BuysClosed);
        }
        // @end
        // @only allowlisted
        let listed = wallet < TRADERS && self.listed[wallet];
        let public = p.public_at != 0 && now >= p.public_at;
        if !listed && !public {
            return Some(StrategyError::NotListed);
        }
        // @end
        // On every rule set, buys open the seed's buy delay after it.
        if now < self.seeded_at + SEED_BUY_DELAY {
            return Some(StrategyError::JustSeeded);
        }
        None
    }

    /// Why the rule set refuses a seed at the Unix time `now`: once the market's buys can
    /// never open again, the seed's buy delay after it, from the spec's "What every rule set
    /// shares".
    #[allow(unused_variables)]
    fn seed_refusal(&self, now: i64) -> Option<StrategyError> {
        let p = &self.params;
        // @only time-gated
        if p.buys_close_at != 0 && now + SEED_BUY_DELAY >= p.buys_close_at {
            return Some(StrategyError::BuysClosed);
        }
        // @end
        // @only fixed-price-sale
        if now + SEED_BUY_DELAY >= p.closes_at {
            return Some(StrategyError::SaleClosed);
        }
        // @end
        None
    }

    /// What `amount` of mint `input` is charged and pays out against the recorded reserves,
    /// from the spec's formulas, the output rounding down, or why it is refused. A
    /// constant-product trade is charged its whole amount; a fixed-price one only what its
    /// output costs at the sale price, rounding up, the rest refunded.
    fn price(&self, input: usize, amount: u64) -> Result<Priced, StrategyError> {
        let output = 1 - input;
        let reserve_out = self.reserves[output] as u128;
        // @only time-gated allowlisted
        let reserve_in = self.reserves[input] as u128;
        if reserve_in == 0 || reserve_out == 0 {
            return Err(StrategyError::InsufficientLiquidity);
        }
        let in_after_fee = amount as u128 * (BPS - self.params.fee_bps as u128);
        // The shapes keep every amount below 2^47, so these fit.
        let out = (reserve_out * in_after_fee) / (reserve_in * BPS + in_after_fee);
        let charged = amount;
        // @end
        // @only fixed-price-sale
        let (money, tokens) = (self.params.price_money as u128, self.params.price_tokens as u128);
        let out = if output == self.token() {
            amount as u128 * tokens / money
        } else {
            amount as u128 * money / tokens
        };
        if out > reserve_out {
            return Err(StrategyError::InsufficientLiquidity);
        }
        let charged = if output == self.token() {
            (out * money).div_ceil(tokens)
        } else {
            (out * tokens).div_ceil(money)
        } as u64;
        // @end
        if out == 0 {
            return Err(StrategyError::ZeroOutput);
        }
        Ok(Priced { charged, out: out as u64 })
    }

    /// What a quote of the trade says: the rule first, then the price.
    fn quote(&self, wallet: usize, input: usize, amount: u64, now: i64) -> Result<Priced, Refusal> {
        if let Some(error) = self.rule_refusal(wallet, 1 - input == self.token(), now) {
            return Err(S(error));
        }
        self.price(input, amount).map_err(S)
    }

    /// What a swap of the trade does: refused before any seed, then as its quote.
    fn swap(&self, wallet: usize, input: usize, amount: u64, now: i64) -> Result<Priced, Refusal> {
        if !self.seeded {
            return Err(S(StrategyError::NotSeeded));
        }
        self.quote(wallet, input, amount, now)
    }
}

/// Everything the steps act on.
struct World {
    env: Env,
    market: Market,
    model: Model,
    traders: Vec<Keypair>,
    seeder: Keypair,
    /// Sends the donations.
    donor: Keypair,
    // @only allowlisted
    list_authority: Keypair,
    // @end
    /// What a right seed puts in.
    seed_amounts: [u64; 2],
    /// Every mint's total across the accounts it can be in, as built.
    totals: [u128; 2],
    /// What the steps did, across the sequence.
    tally: BTreeMap<String, u32>,
}

impl World {
    fn new(shape: &Shape) -> Result<World, String> {
        let mut env = Env::new();
        let programs = shape.token_2022.map(|t| if t { TOKEN_2022 } else { TOKEN });
        let mints = [0, 1].map(|side| (env.create_mint(&programs[side], shape.decimals[side], None), programs[side]));
        let seeder = Keypair::new();
        let traders: Vec<Keypair> = (0..TRADERS).map(|_| Keypair::new()).collect();
        let donor = Keypair::new();
        let fund = |env: &mut Env, wallet: &Pubkey, amounts: [u64; 2]| {
            env.svm.airdrop(wallet, SOL).unwrap();
            for side in 0..2 {
                write_token_account(&mut env.svm, &mints[side].0, &mints[side].1, wallet, amounts[side]).unwrap();
            }
        };
        // A seed is the token's whole supply (docs/spec/single-use-amm.md, "What every rule set
        // shares"), so the seeder holds exactly the tokens it seeds and nobody else holds any;
        // of the money it holds twice its seed and one unit more, so a wrongly sized seed is
        // refused by the program, never by the token program.
        let token = shape.token_index as usize;
        let mut seeder_holds = shape.seed.map(|amount| 2 * amount + 1);
        seeder_holds[token] = shape.seed[token];
        fund(&mut env, &seeder.pubkey(), seeder_holds);
        for (trader, holding) in traders.iter().zip(shape.holdings) {
            fund(&mut env, &trader.pubkey(), holding);
        }
        // The donor gives money only: holding none of the token, which is all in the seed.
        let mut donor_holds = [1u64 << 46, 1 << 46];
        donor_holds[token] = 0;
        fund(&mut env, &donor.pubkey(), donor_holds);
        // @only allowlisted
        let list_authority = if shape.seeder_lists {
            seeder.insecure_clone()
        } else {
            let authority = Keypair::new();
            env.svm.airdrop(&authority.pubkey(), SOL).unwrap();
            authority
        };
        // @end

        let now = env.now();
        let params = InitParams {
            seeder: seeder.pubkey(),
            token_index: shape.token_index,
            // @only time-gated allowlisted
            fee_bps: shape.fee_bps,
            // @end
            // @only time-gated
            opens_at: now + shape.opens_in,
            buys_close_at: shape.closes_after.map_or(0, |after| now + shape.opens_in.max(0) + after),
            // @end
            // @only fixed-price-sale
            price_money: shape.price_money,
            price_tokens: shape.price_tokens,
            opens_at: now + shape.opens_in,
            closes_at: now + shape.opens_in.max(0) + shape.sale_secs,
            proceeds_owner: Pubkey::new_unique(),
            // @end
            // @only allowlisted
            list_authority: list_authority.pubkey(),
            public_at: shape.public_in.map_or(0, |public_in| (now + public_in).max(1)),
            // @end
        };
        let market = env.create_market(mints, params)?;
        let model = Model {
            params,
            seeded: false,
            seeded_at: 0,
            reserves: [0, 0],
            // @only fixed-price-sale
            settled: false,
            paid_in: [0; SEEDER + 1],
            got_out: [0; SEEDER + 1],
            // @end
            // @only allowlisted
            listed: [false; TRADERS],
            // @end
        };
        let mut world = World {
            env,
            market,
            model,
            traders,
            seeder,
            donor,
            // @only allowlisted
            list_authority,
            // @end
            seed_amounts: shape.seed,
            totals: [0, 0],
            tally: BTreeMap::new(),
        };
        world.totals = [0, 1].map(|side| world.total(side));
        if shape.seeded_at_start {
            if let Err(refusal) = world.seed(false, false, false)? {
                return Err(format!("seeding at the start was refused: {}", refusal.name()));
            }
        }
        // @only allowlisted
        for (wallet, listed) in shape.listed_at_start.iter().enumerate() {
            if *listed {
                if let Err(refusal) = world.allow(true, wallet)? {
                    return Err(format!("listing at the start was refused: {}", refusal.name()));
                }
            }
        }
        // @end
        Ok(world)
    }

    fn wallet(&self, index: usize) -> &Keypair {
        if index == SEEDER {
            &self.seeder
        } else {
            &self.traders[index]
        }
    }

    /// A token account's balance, 0 when it does not exist.
    fn held(&self, account: &Pubkey) -> u64 {
        self.env
            .svm
            .get_account(account)
            .filter(|account| account.data.len() >= 72)
            .map_or(0, |account| u64::from_le_bytes(account.data[64..72].try_into().unwrap()))
    }

    fn holding(&self, owner: &Pubkey, side: usize) -> u64 {
        self.held(&pda::associated_token(owner, &self.market.mints[side], &self.market.token_programs[side]))
    }

    /// Every account mint `side` can be in: the wallets', the vault and Pipeline's fee account.
    fn accounts(&self, side: usize) -> Vec<Pubkey> {
        let mut owners: Vec<Pubkey> = self.traders.iter().map(|t| t.pubkey()).collect();
        owners.push(self.seeder.pubkey());
        owners.push(self.donor.pubkey());
        // @only fixed-price-sale
        owners.push(self.model.params.proceeds_owner);
        // @end
        let (mint, program) = (self.market.mints[side], self.market.token_programs[side]);
        let mut accounts: Vec<Pubkey> = owners.iter().map(|owner| pda::associated_token(owner, &mint, &program)).collect();
        accounts.push(self.market.vaults[side]);
        accounts.push(pda::fee_account(&self.market.market, &mint, &program));
        accounts
    }

    fn total(&self, side: usize) -> u128 {
        self.accounts(side).iter().map(|account| self.held(account) as u128).sum()
    }

    fn record(&mut self, what: &str, outcome: &Result<(), Refusal>) {
        let label = match outcome {
            Ok(()) => format!("{what}: settled"),
            Err(refusal) => format!("{what}: {}", refusal.name()),
        };
        *self.tally.entry(label).or_default() += 1;
    }

    /// Checks a sent transaction against what the model expected of it.
    fn expect<T>(what: &str, result: Result<T, String>, expected: Result<(), Refusal>) -> Result<Option<T>, String> {
        match (result, expected) {
            (Ok(value), Ok(())) => Ok(Some(value)),
            (Err(error), Err(refusal)) if error_code(&error) == Some(refusal.code()) => Ok(None),
            (Ok(_), Err(refusal)) => Err(format!("{what} went through; the model refuses it with {}", refusal.name())),
            (Err(error), expected) => Err(format!("{what} failed, the model expected {expected:?}:\n{error}")),
        }
    }

    /// A trade of `amount` of mint `input` by wallet `wallet`: quoted with the trader named,
    /// then swapped at the quote. The quote and the swap must both be what the model says.
    fn trade(&mut self, wallet: usize, input: usize, amount: u64) -> Result<Result<(), Refusal>, String> {
        let output = 1 - input;
        let now = self.env.now();
        let owner = self.wallet(wallet).pubkey();
        let quoted = self.env.quote(&self.market, &trade_by(&owner, input, output, amount));
        let expected_quote = self.model.quote(wallet, input, amount, now);
        let quote = Self::expect("the quote", quoted, expected_quote.map(|_| ()))?;
        if let (Some(quote), Ok(priced)) = (&quote, expected_quote) {
            if quote.amount_in != priced.charged || quote.amount_out != priced.out {
                return Err(format!("quoted {quote:?} for {amount} in; the model prices {priced:?}"));
            }
        }

        let expected = self.model.swap(wallet, input, amount, now);
        let vaults_before = [0, 1].map(|side| self.held(&self.market.vaults[side]));
        let held_before = [0, 1].map(|side| self.holding(&owner, side));
        let trader = self.wallet(wallet).insecure_clone();
        let min_out = expected.map_or(0, |priced| priced.out);
        let swapped = self.env.swap(&self.market, &trader, (input, output), amount, min_out);
        let outcome = expected.map(|_| ());
        let Some(result) = Self::expect("the swap", swapped, outcome)? else {
            return Ok(outcome);
        };
        let Priced { charged, out } = expected.unwrap();
        // Each quote equals its swap: the vaults moved by exactly the quote, the trader got
        // it and was refunded what it was not charged, and Pipeline's fee was 0.25% of the
        // input charged, on top.
        let fee = fees::pipeline_fee(charged);
        let vaults_after = [0, 1].map(|side| self.held(&self.market.vaults[side]));
        let held_after = [0, 1].map(|side| self.holding(&owner, side));
        if vaults_after[input] != vaults_before[input] + charged
            || vaults_before[output] - vaults_after[output] != out
            || result.received != out
            || result.net_sent != charged
            || result.pipeline_fee != fee
            || result.fee_mint != self.market.mints[input]
            || held_before[input] - held_after[input] != charged + fee
            || held_after[output] - held_before[output] != out
        {
            return Err(format!(
                "the swap of {amount} for the quoted {out} moved the vaults {vaults_before:?} -> {vaults_after:?} and the trader {held_before:?} -> {held_after:?}: {result:?}"
            ));
        }
        self.model.reserves[input] += charged;
        self.model.reserves[output] -= out;
        // @only fixed-price-sale
        if output == self.model.token() {
            self.model.paid_in[wallet] += charged;
        } else {
            self.model.got_out[wallet] += out;
        }
        // @end
        Ok(outcome)
    }

    /// What wallet `wallet` can spend of mint `side` with Pipeline's fee on top.
    fn spendable(&self, wallet: usize, side: usize) -> u64 {
        fees::amount_for_budget(self.holding(&self.wallet(wallet).pubkey(), side), 0)
    }

    fn seed(&mut self, stranger: bool, wrong_terms: bool, bad_amounts: bool) -> Result<Result<(), Refusal>, String> {
        let token = self.model.token();
        let mut amounts = self.seed_amounts;
        if bad_amounts {
            // Less than the token's whole supply, else no token for constant product and money
            // beside the tokens for a sale.
            if amounts[token] > 1 {
                amounts[token] -= 1;
            } else {
                // @only time-gated allowlisted
                amounts[token] = 0;
                // @end
                // @only fixed-price-sale
                amounts[1 - token] = 1;
                // @end
            }
        }
        let seed_refusal = self.model.seed_refusal(self.env.now());
        let expected = if stranger {
            Err(S(StrategyError::NotSeeder))
        } else if self.model.seeded {
            Err(S(StrategyError::AlreadySeeded))
        } else if let Some(refusal) = seed_refusal {
            Err(S(refusal))
        } else if wrong_terms {
            Err(S(StrategyError::TermsMismatch))
        } else if bad_amounts {
            Err(S(StrategyError::BadSeed))
        } else {
            Ok(())
        };
        let mut terms = terms_hash(&self.market);
        if wrong_terms {
            terms[0] ^= 1;
        }
        let signer = if stranger { self.traders[0].insecure_clone() } else { self.seeder.insecure_clone() };
        let result = self.env.seed_with_terms(&self.market, &signer, amounts, terms);
        if Self::expect("the seed", result, expected)?.is_some() {
            self.model.seeded = true;
            self.model.seeded_at = self.env.now();
            self.model.reserves = amounts;
        }
        Ok(expected)
    }

    // @only fixed-price-sale
    fn settle(&mut self, side: Option<u8>) -> Result<Result<(), Refusal>, String> {
        let now = self.env.now();
        // Each mint is settled on its own, as often as anyone likes once the sale has closed.
        let expected = if !self.model.seeded {
            Err(S(StrategyError::NotSeeded))
        } else if now < self.model.params.closes_at {
            Err(S(StrategyError::SaleOpen))
        } else {
            Ok(())
        };
        let token = self.model.token();
        let sides: Vec<usize> = side.map_or(vec![0, 1], |side| vec![side as usize]);
        let owners = {
            let mut owners = [self.model.params.proceeds_owner; 2];
            owners[token] = self.seeder.pubkey();
            owners
        };
        let vaults_before = [0, 1].map(|side| self.held(&self.market.vaults[side]));
        let owed_before = [0, 1].map(|side| self.holding(&owners[side], side));
        let result = match side {
            Some(side) => self.env.settle_side(&self.market, side),
            None => self.env.settle(&self.market),
        };
        if Self::expect("settle", result, expected)?.is_some() {
            // Exactly the settled vaults' balances, donations included, to their named owners;
            // the other vault untouched.
            for other in (0..2).filter(|other| !sides.contains(other)) {
                if self.held(&self.market.vaults[other]) != vaults_before[other] {
                    return Err(format!("the settle of mint {side:?} moved mint {other}'s vault"));
                }
            }
            for &side in &sides {
                let paid = self.holding(&owners[side], side) - owed_before[side];
                let left = self.held(&self.market.vaults[side]);
                if paid != vaults_before[side] || left != 0 {
                    return Err(format!(
                        "settle paid {paid} of mint {side}'s vault of {} to its owner and left {left}",
                        vaults_before[side]
                    ));
                }
            }
            if !self.env.state(&self.market).settled {
                return Err("settle did not mark the sale settled".into());
            }
            self.model.settled = true;
            for &side in &sides {
                self.model.reserves[side] = 0;
            }
        }
        Ok(expected)
    }
    // @end

    // @only allowlisted
    fn allow(&mut self, authority: bool, wallet: usize) -> Result<Result<(), Refusal>, String> {
        // Anchor's `init` of the entry runs before the handler checks the signer.
        let expected = if self.model.listed[wallet] {
            Err(Refusal::Other(0, "AccountAlreadyInUse"))
        } else if !authority {
            Err(S(StrategyError::NotListAuthority))
        } else {
            Ok(())
        };
        let signer = if authority { self.list_authority.insecure_clone() } else { self.traders[0].insecure_clone() };
        let wallet_key = self.traders[wallet].pubkey();
        let result = self.env.allow(&self.market, &signer, &wallet_key);
        if Self::expect("allow", result, expected)?.is_some() {
            self.model.listed[wallet] = true;
        }
        Ok(expected)
    }

    fn disallow(&mut self, authority: bool, wallet: usize) -> Result<Result<(), Refusal>, String> {
        let expected = if !self.model.listed[wallet] {
            Err(Refusal::Other(3012, "AccountNotInitialized"))
        } else if !authority {
            Err(S(StrategyError::NotListAuthority))
        } else {
            Ok(())
        };
        let signer = if authority { self.list_authority.insecure_clone() } else { self.traders[0].insecure_clone() };
        let wallet_key = self.traders[wallet].pubkey();
        let result = self.env.disallow(&self.market, &signer, &wallet_key);
        if Self::expect("disallow", result, expected)?.is_some() {
            self.model.listed[wallet] = false;
        }
        Ok(expected)
    }
    // @end

    /// The rule set's times, which `JumpTo` aims at.
    fn times(&self) -> [i64; 2] {
        let p = &self.model.params;
        // @only time-gated
        [p.opens_at, p.buys_close_at]
        // @end
        // @only fixed-price-sale
        [p.opens_at, p.closes_at]
        // @end
        // @only allowlisted
        [p.public_at, p.public_at]
        // @end
    }

    fn apply(&mut self, step: &Step) -> Result<(), String> {
        let token = self.model.token();
        let money = 1 - token;
        match *step {
            Step::Buy { wallet, size } | Step::Sell { wallet, size } => {
                let (what, input) = match step {
                    Step::Buy { .. } => ("buy", money),
                    _ => ("sale", token),
                };
                let amount = size.of().min(self.spendable(wallet, input));
                if amount == 0 {
                    *self.tally.entry(format!("{what}: nothing to spend")).or_default() += 1;
                    return Ok(());
                }
                let outcome = self.trade(wallet, input, amount)?;
                self.record(what, &outcome);
            }
            Step::SellAll { wallet } => {
                let amount = self.spendable(wallet, token);
                if amount == 0 {
                    *self.tally.entry("sale of a whole holding: nothing held".into()).or_default() += 1;
                    return Ok(());
                }
                let outcome = self.trade(wallet, token, amount)?;
                self.record("sale of a whole holding", &outcome);
            }
            Step::Donate { side, size } => {
                // The donor holds money only, the token's whole supply being seeded, so the
                // token is donated by whichever trader holds the most of it, tokens bought from
                // the market (never the seeder, whose holding is the seed).
                let giver = if side == self.model.token() {
                    (0..TRADERS)
                        .map(|wallet| self.wallet(wallet).insecure_clone())
                        .max_by_key(|wallet| self.holding(&wallet.pubkey(), side))
                        .unwrap()
                } else {
                    self.donor.insecure_clone()
                };
                let donor = giver.pubkey();
                let amount = size.of().min(self.holding(&donor, side));
                if amount == 0 {
                    *self.tally.entry("donation: nothing left".into()).or_default() += 1;
                    return Ok(());
                }
                let (mint, program) = (self.market.mints[side], self.market.token_programs[side]);
                let decimals = self.env.svm.get_account(&mint).unwrap().data[44];
                let transfer = spl_token_2022_interface::instruction::transfer_checked(
                    &program,
                    &pda::associated_token(&donor, &mint, &program),
                    &mint,
                    &self.market.vaults[side],
                    &donor,
                    &[],
                    amount,
                    decimals,
                )
                .unwrap();
                self.env.send(&[transfer], &[&giver])?;
                let label = if side == self.model.token() { "donation of the token" } else { "donation of the money" };
                self.record(label, &Ok(()));
            }
            Step::Jump { secs } => {
                let now = self.env.now();
                self.env.set_time(now + secs);
                self.record("clock jump", &Ok(()));
            }
            Step::JumpTo { time, offset } => {
                let now = self.env.now();
                let target = self.times()[time];
                if target != 0 && target + offset > now {
                    self.env.set_time(target + offset);
                    self.record("clock jump to a rule's time", &Ok(()));
                } else {
                    self.env.set_time(now + 1);
                    self.record("clock jump to a passed time", &Ok(()));
                }
            }
            Step::Seed { stranger, wrong_terms, bad_amounts } => {
                let outcome = self.seed(stranger, wrong_terms, bad_amounts)?;
                self.record("seed", &outcome);
            }
            // @only fixed-price-sale
            Step::Settle { side } => {
                let outcome = self.settle(side)?;
                self.record("settle", &outcome);
            }
            // @end
            // @only allowlisted
            Step::Allow { authority, wallet } => {
                let outcome = self.allow(authority, wallet)?;
                self.record("allow", &outcome);
            }
            Step::Disallow { authority, wallet } => {
                let outcome = self.disallow(authority, wallet)?;
                self.record("disallow", &outcome);
            }
            // @end
        }
        Ok(())
    }

    /// The invariants that are checked on the world as it stands, after every step (the
    /// trades check theirs as they go).
    fn check(&self) -> Result<(), String> {
        // Value is conserved.
        for side in 0..2 {
            let total = self.total(side);
            if total != self.totals[side] {
                return Err(format!("mint {side}'s total moved from {} to {total}", self.totals[side]));
            }
        }
        // The recorded reserves never exceed the vaults, and are the model's.
        let state = self.env.state(&self.market);
        for side in 0..2 {
            let vault = self.held(&self.market.vaults[side]);
            if state.reserves[side] > vault {
                return Err(format!("reserve {side} is {} but its vault holds {vault}", state.reserves[side]));
            }
        }
        if state.seeded_at != self.model.seeded_at {
            return Err(format!(
                "the market records its seed at {}, the model at {}",
                state.seeded_at, self.model.seeded_at
            ));
        }
        if state.reserves != self.model.reserves || state.seeded != self.model.seeded {
            return Err(format!(
                "the market records reserves {:?} (seeded {}), the model {:?} (seeded {})",
                state.reserves, state.seeded, self.model.reserves, self.model.seeded
            ));
        }
        // @only fixed-price-sale
        // A round trip at the sale price never returns more than went in.
        for wallet in 0..=SEEDER {
            if self.model.got_out[wallet] > self.model.paid_in[wallet] {
                return Err(format!(
                    "wallet {wallet} got {} money back for {} paid in",
                    self.model.got_out[wallet], self.model.paid_in[wallet]
                ));
            }
        }
        // The refund is backed: the money the sale holds covers, at the sale price, every
        // token it has paid out, which with the token's whole supply seeded is every token
        // outside it (docs/security/single-use-amm/maths-properties.md, P6).
        if self.model.seeded && !self.model.settled {
            let token = self.model.token();
            let paid_out = (self.seed_amounts[token] - state.reserves[token]) as u128;
            let money = state.reserves[1 - token] as u128;
            let p = &self.model.params;
            if money * (p.price_tokens as u128) < paid_out * (p.price_money as u128) {
                return Err(format!("the sale holds {money} money for {paid_out} tokens paid out at {p:?}"));
            }
        }
        // @end
        // Every holder can exit: a sale of a whole holding is quoted at the model's price,
        // and pays out something whenever the market can price it, every quote of one state
        // simulated once per amount.
        if !self.model.seeded {
            return Ok(());
        }
        let now = self.env.now();
        let token = self.model.token();
        let mut quoted = BTreeSet::new();
        for wallet in 0..=SEEDER {
            let held = self.holding(&self.wallet(wallet).pubkey(), token);
            if held == 0 || !quoted.insert(held) {
                continue;
            }
            let expected = self.model.quote(wallet, token, held, now);
            match expected {
                Ok(_) | Err(S(StrategyError::ZeroOutput)) => {}
                // @only fixed-price-sale
                Err(S(StrategyError::SaleClosed)) => {}
                // @end
                Err(refusal) => {
                    return Err(format!("wallet {wallet} could not sell its {held} tokens: {}", refusal.name()));
                }
            }
            let quote = self.env.quote(&self.market, &exact_in(token, 1 - token, held));
            let quote = Self::expect("the exit quote", quote, expected.map(|_| ()))?;
            if let (Some(quote), Ok(priced)) = (quote, expected) {
                if quote.amount_out != priced.out || quote.amount_in != priced.charged {
                    return Err(format!("the exit quote of {held} is {quote:?}, the model {priced:?}"));
                }
            }
        }
        Ok(())
    }

    /// The steps that end every sequence: every holder sells out, and a fixed-price sale is
    /// settled once it has closed.
    fn close(&mut self) -> Result<(), String> {
        if !self.model.seeded {
            let outcome = self.seed(false, false, false)?;
            self.record("closing seed", &outcome);
            self.check()?;
            if outcome.is_err() {
                // Its buys can never open, so it was never seeded and holds nothing to settle
                // or sell into; the holders keep what they hold.
                return Ok(());
            }
        }
        // @only fixed-price-sale
        if !self.model.settled && self.env.now() < self.model.params.closes_at {
            for wallet in 0..=SEEDER {
                self.sell_out(wallet)?;
            }
        }
        let closes_at = self.model.params.closes_at;
        if self.env.now() < closes_at {
            self.env.set_time(closes_at);
        }
        // Both mints, whatever was settled before: each vault is left empty.
        let outcome = self.settle(None)?;
        self.record("closing settle", &outcome);
        if outcome.is_err() {
            return Err(format!("a closed sale could not be settled: {outcome:?}"));
        }
        self.check()?;
        // @end
        // @only time-gated allowlisted
        for wallet in 0..=SEEDER {
            self.sell_out(wallet)?;
        }
        // @end
        Ok(())
    }

    /// Wallet `wallet` sells the most of its holding the router lets through.
    fn sell_out(&mut self, wallet: usize) -> Result<(), String> {
        let token = self.model.token();
        let amount = self.spendable(wallet, token);
        if amount == 0 {
            return Ok(());
        }
        let outcome = self.trade(wallet, token, amount)?;
        self.record("closing sale", &outcome);
        match outcome {
            Ok(()) | Err(S(StrategyError::ZeroOutput)) => self.check(),
            Err(refusal) => Err(format!("wallet {wallet} could not sell out: {}", refusal.name())),
        }
    }
}

/// Builds the world, applies the steps and the closing steps, and checks the invariants
/// after each.
fn run(shape: &Shape, steps: &[Step]) -> Result<World, String> {
    let mut world = World::new(shape)?;
    world.check().map_err(|e| format!("at the start: {e}"))?;
    for (index, step) in steps.iter().enumerate() {
        world
            .apply(step)
            .and_then(|()| world.check())
            .map_err(|e| format!("after step {index}, {step:?}: {e}"))?;
    }
    world.close().map_err(|e| format!("closing: {e}"))?;
    Ok(world)
}

/// The seed of a default run, so its coverage check below sees the same sequences every time
/// and CI never fails on a seed that happened to miss a rare outcome. `FUZZ_SEED` explores
/// others, and `FUZZ_SEED=random` a fresh one each run; the seed is printed either way.
const DEFAULT_SEED: u64 = 336;

fn seed_from_env() -> u64 {
    match std::env::var("FUZZ_SEED").ok().as_deref() {
        None => DEFAULT_SEED,
        Some("random") => std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos() as u64,
        Some(seed) => seed.parse().expect("FUZZ_SEED is a number or `random`"),
    }
}

fn sizes_from_env() -> (u32, usize) {
    let read = |name: &str| std::env::var(name).ok().and_then(|v| v.parse().ok());
    (
        read("PROPTEST_CASES").unwrap_or(DEFAULT_CASES),
        read("FUZZ_STEPS").map(|steps: u32| steps as usize).unwrap_or(DEFAULT_STEPS),
    )
}

/// Every outcome a default run reaches: one missing means a step or a refusal became
/// unreachable, which no invariant would notice.
const OUTCOMES_REACHED: &[&str] = &[
    "buy: settled",
    "buy: ZeroOutput",
    "buy: NotSeeded",
    "sale: settled",
    "sale: ZeroOutput",
    "sale: NotSeeded",
    "sale of a whole holding: settled",
    "closing sale: settled",
    "donation of the token: settled",
    "donation of the money: settled",
    "clock jump: settled",
    "clock jump to a rule's time: settled",
    "seed: settled",
    "seed: NotSeeder",
    "seed: AlreadySeeded",
    "seed: TermsMismatch",
    "seed: BadSeed",
    "buy: JustSeeded",
    // @only time-gated
    "buy: BuysNotOpen",
    "buy: BuysClosed",
    "seed: BuysClosed",
    // @end
    // @only fixed-price-sale
    "buy: BuysNotOpen",
    "buy: SaleClosed",
    "buy: InsufficientLiquidity",
    "sale: SaleClosed",
    "seed: SaleClosed",
    "settle: settled",
    "settle: SaleOpen",
    "settle: NotSeeded",
    "closing settle: settled",
    // @end
    // @only allowlisted
    "buy: NotListed",
    "allow: settled",
    "allow: NotListAuthority",
    "allow: AccountAlreadyInUse",
    "disallow: settled",
    "disallow: NotListAuthority",
    "disallow: AccountNotInitialized",
    // @end
];

#[test]
fn the_invariants_hold_after_every_step_of_every_sequence() {
    let (cases, max_steps) = sizes_from_env();
    let started = std::time::Instant::now();
    let tally = std::cell::RefCell::new(BTreeMap::<String, u32>::new());
    let seed = seed_from_env();
    let mut seed_bytes = [0u8; 32];
    seed_bytes[..8].copy_from_slice(&seed.to_le_bytes());
    let mut runner = TestRunner::new_with_rng(
        Config {
            cases,
            failure_persistence: None,
            ..Config::default()
        },
        TestRng::from_seed(RngAlgorithm::ChaCha, &seed_bytes),
    );
    let strategy = (shapes(), prop::collection::vec(steps(), 1..=max_steps));
    let result = runner.run(&strategy, |(shape, steps)| {
        let world = run(&shape, &steps).map_err(TestCaseError::fail)?;
        let mut tally = tally.borrow_mut();
        for (label, count) in world.tally {
            *tally.entry(label).or_default() += count;
        }
        Ok(())
    });
    match result {
        Ok(()) => {}
        Err(TestError::Fail(reason, (shape, steps))) => {
            panic!("{reason}\n\nFUZZ_SEED={seed}; minimal failing case:\n\nrun(\n&{shape:#?},\n&{steps:#?},\n);")
        }
        Err(TestError::Abort(reason)) => panic!("the fuzzer aborted: {reason}"),
    }
    let tally = tally.into_inner();
    println!("{cases} sequences of up to {max_steps} steps passed in {:.0?} (FUZZ_SEED={seed})", started.elapsed());
    for (label, count) in &tally {
        println!("{count:>8}  {label}");
    }
    if seed == DEFAULT_SEED && cases >= DEFAULT_CASES && max_steps >= DEFAULT_STEPS {
        let missing: Vec<&str> = OUTCOMES_REACHED.iter().copied().filter(|o| !tally.contains_key(*o)).collect();
        assert!(missing.is_empty(), "the run never reached: {missing:?}");
    }
}
