//! Every policy value of a Canary run, in one place (`CANARY-28`;
//! `docs/spec/pipescope-canary.md`, "One place for every value").
//!
//! Nothing else in the crate writes these numbers: `tests/policy_values.rs` greps the
//! crate's sources for them. A change to any value changes [`HARNESS`], which every Canary
//! result carries, so results made under different rules can be told apart; the same test
//! fails until both change together. When a value changes, the constant, the spec's table,
//! the spec section that explains it and the decision's block in `docs/decisions.md`
//! change in one PR.

/// The Canary version that produced a result (`harness` on every record). 0.9.0 since
/// Pipeline 0.8.0, whose router counts a wrapped-SOL output only as far as the trader's
/// account's lamports grew too, as the direct swap now does (`CANARY-45`). 0.8.1 since
/// 2026-12-16: a run reads no more account data than one snapshot carries
/// ([`SNAPSHOT_DATA_MAX_BYTES`], `CANARY-81`), so what it loads for transfer hooks may stop
/// short of [`HOOK_ACCOUNT_MAX_BYTES`], and a hosted run sizes hook accounts without their
/// data, leaving out and noting the same accounts as a run on RPC (#421). 0.8.0 since
/// 2026-12-16: a mint the market issues itself is never the money side while another mint is
/// not (`CANARY-78`), and `readable` searches every direction by powers of
/// [`REFUSAL_SEARCH_BASE`] before it says a market refuses every trade (`CANARY-79`), so a
/// Counterflow pool is no longer read as refusing every trade for the size of BEAR Canary sold
/// into it (#416). 0.7.2 since
/// 2026-12-16: `custom_instructions` counts Pipeline 0.5.1's `pipeline_check_seed` among
/// Pipeline's own instructions rather than noting it as the strategy's, and its notes say
/// "beyond Pipeline's own" (`PIPESCOPE-332`). 0.7.1 since
/// 2026-12-16: what a run loads for its trades' transfer hooks beyond the copy is sized first
/// and held to [`HOOK_ACCOUNT_MAX_BYTES`], with what it leaves out named in the run's notes
/// (`CANARY-77`). 0.7.0 since
/// Pipeline 0.5, whose `pipeline-check` resolves one transfer-hook list per mint from every
/// transfer a swap makes (the trade, the strategy's refund, Pipeline's fee and the payout)
/// with `pipeline-client`'s resolver, reading at most 64 accounts, as Canary now does
/// (`CANARY-76`). 0.6.1 since
/// 2026-12-08: `authority_acts`' record says when the snapshot had no IDL, in `numbers.idl`
/// as when an IDL was not used, so a page tells it from a market that refuses every trade
/// (#355). 0.6.0 since
/// 2026-12-08: the `authority_acts` check, which calls the strategy's own instructions an
/// authority holds, built from its IDL, and runs the round trip again (`CANARY-66` to
/// `CANARY-73`). 0.5.2 since
/// 2026-11-28: the reasons write amounts as the site does and name a mint by its address or
/// "SOL", never by its place, and `conformance` keeps `pipeline-check`'s own words out of its
/// sentence (`CANARY-51`). 0.5.1 since 2026-11-28: `custom_instructions` takes a list whose calls were not counted up to the
/// snapshot's slot and says so rather than "never called" (`CANARY-50`). 0.5.0 since
/// 2026-11-27: a share of the money vault under the dust floor is raised to it (`CANARY-49`).
/// 0.4.0 since
/// Pipeline 0.4.0, whose router refuses a swap whose fee transfers lower the trader's output
/// by more than a fee charged in it, as the direct swap now does (`CANARY-45`). 0.3.1 since
/// 2026-11-23: traders' Token-2022 accounts carry the immutable owner extension and
/// `conformance` counts `pipeline-check`'s trades the containment hook refuses for lack of it
/// as known (`HOOK-47`), and the `outside_supply` check (`CANARY-47`). 0.3.0 since Pipeline
/// 0.3, whose fee mints changed how `cost` values the sale's fee and how quotes compare with
/// swaps.
pub const HARNESS: &str = "canary/0.9.0";

// ---------------------------------------------------------------------------------------
// Units (not policy, but written only here so the policy grep has no false friends)
// ---------------------------------------------------------------------------------------

/// Lamports in one SOL.
pub const LAMPORTS_PER_SOL: u64 = 1_000_000_000;
/// The denominator of a parts-per-million figure.
pub const PPM: u64 = 1_000_000;
/// Hundredths in a whole: a percentage's denominator, and a small vault's size unit.
pub const HUNDREDTHS: u64 = 100;
/// Parts per million in one percentage point.
pub const PPM_PER_POINT: u64 = PPM / HUNDREDTHS;
/// The radix of hexadecimal text, as a seed is written.
pub const HEX_RADIX: u32 = 16;
/// Bytes in a mebibyte.
pub const MIB: usize = 1024 * 1024;

// ---------------------------------------------------------------------------------------
// Sizes (`CANARY-06`, `CANARY-07`)
// ---------------------------------------------------------------------------------------

/// Sizes in a market with wrapped SOL, in lamports: 0.00001, 0.001, 0.01, 0.1, 1 and 10 SOL.
pub const SOL_SIZES: [u64; 6] = [
    LAMPORTS_PER_SOL / 100_000,
    LAMPORTS_PER_SOL / 1_000,
    LAMPORTS_PER_SOL / 100,
    LAMPORTS_PER_SOL / 10,
    LAMPORTS_PER_SOL,
    LAMPORTS_PER_SOL * 10,
];
/// The reference size with wrapped SOL: 0.01 SOL.
pub const SOL_REFERENCE_SIZE: u64 = LAMPORTS_PER_SOL / 100;

/// Sizes without wrapped SOL, in parts per million of the money vault.
pub const VAULT_SIZES_PPM: [u64; 5] = [1, 100, 1_000, 10_000, 50_000];
/// The reference size without wrapped SOL, in parts per million of the money vault.
pub const VAULT_REFERENCE_PPM: u64 = 1_000;

/// A money vault holding fewer units than this is sized in whole tokens instead.
pub const SMALL_VAULT_UNITS: u64 = 2_000_000;
/// Sizes for a small money vault, in hundredths of a whole token: 0.01, 0.1, 1, 10 and 100.
pub const SMALL_VAULT_SIZES_HUNDREDTHS: [u64; 5] = [1, 10, 100, 1_000, 10_000];
/// The reference size for a small money vault, in hundredths of a whole token: 1 token.
pub const SMALL_VAULT_REFERENCE_HUNDREDTHS: u64 = 100;
/// The dust floor (`CANARY-49`), in hundredths of a whole token: 0.01 token, the small vault's
/// smallest size. A share-of-vault size under it is raised to it, but never above the ladder's
/// largest share, so no size is too small to sell back for anything.
pub const DUST_FLOOR_HUNDREDTHS: u64 = SMALL_VAULT_SIZES_HUNDREDTHS[0];

/// When every direction of a market refuses the size `readable` tries first, each is tried
/// again at every power of this base of its input mint's base units, up to the mint's supply,
/// before the market is said to refuse every trade (`CANARY-79`).
pub const REFUSAL_SEARCH_BASE: u64 = 10;
/// The largest size the search tries in wrapped SOL, whose mint does not count the SOL
/// wrapped: 100,000,000 SOL in lamports, more than any trader holds and less than all the SOL
/// there is, so a strategy is never asked to price an amount that cannot exist.
pub const REFUSAL_SEARCH_MAX_LAMPORTS: u64 = 100_000_000 * LAMPORTS_PER_SOL;

// ---------------------------------------------------------------------------------------
// Clock positions (`CANARY-08`, `CANARY-09`)
// ---------------------------------------------------------------------------------------

/// Slots a second, as a fraction: 2.5 slots a second is 5 slots every 2 seconds.
pub const SLOTS_PER_SECOND_NUMERATOR: u64 = 5;
pub const SLOTS_PER_SECOND_DENOMINATOR: u64 = 2;
/// Slots in an epoch.
pub const SLOTS_PER_EPOCH: u64 = 432_000;

/// A wait, as the seconds that pass; "the next slot" is a single slot with no seconds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Wait {
    SameSlot,
    NextSlot,
    Seconds(u64),
}

const MINUTE: u64 = 60;
const HOUR: u64 = 60 * MINUTE;
const DAY: u64 = 24 * HOUR;

/// The waits after which a buyer sells or a trader arrives.
pub const WAITS: [(&str, Wait); 9] = [
    ("same slot", Wait::SameSlot),
    ("next slot", Wait::NextSlot),
    ("10 seconds", Wait::Seconds(10)),
    ("1 minute", Wait::Seconds(MINUTE)),
    ("10 minutes", Wait::Seconds(10 * MINUTE)),
    ("1 hour", Wait::Seconds(HOUR)),
    ("1 day", Wait::Seconds(DAY)),
    ("3 days", Wait::Seconds(3 * DAY)),
    ("30 days", Wait::Seconds(30 * DAY)),
];

/// Launch-clock positions, as seconds after the market's creation.
pub const LAUNCH_CLOCK_SECONDS: [(&str, u64); 6] = [
    ("creation", 0),
    ("10 seconds", 10),
    ("1 minute", MINUTE),
    ("10 minutes", 10 * MINUTE),
    ("1 hour", HOUR),
    ("1 day", DAY),
];

// ---------------------------------------------------------------------------------------
// Outcomes (`CANARY-12`, `CANARY-13`)
// ---------------------------------------------------------------------------------------

/// The pass band: a round trip returning this share or more of what was put in.
pub const PASS_BAND_MIN_PPM: u64 = 950_000;
/// The fail band: a round trip returning less than this share of what was put in.
pub const FAIL_BAND_BELOW_PPM: u64 = 500_000;
/// The tolerance over time: a return more than this much less than the reference warns.
pub const TOLERANCE_PPM: u64 = PPM_PER_POINT;

// ---------------------------------------------------------------------------------------
// Supply outside the pool (`CANARY-47`)
// ---------------------------------------------------------------------------------------

/// `outside_supply` warns when the supply the market cannot buy back, sold first, takes this
/// share of its quote vault or more: 1 point, the size of the tolerance, so rounding dust
/// never warns while any allocation held outside a virtual reserve's pool does (the
/// containment launch's default 20% takes nearly all of a buyer's quote).
pub const OUTSIDE_SUPPLY_WARN_PPM: u64 = PPM_PER_POINT;
/// The most times `outside_supply` halves a refused sale to find the largest part of it
/// that quotes: about a millionth of the amount.
pub const OUTSIDE_SUPPLY_SEARCH_STEPS: u32 = 20;

// ---------------------------------------------------------------------------------------
// Wallets and token authorities (`CANARY-16`, `CANARY-17`)
// ---------------------------------------------------------------------------------------

/// Fresh wallets in `exit_wallets`.
pub const FRESH_WALLETS: usize = 5;
/// Buyers in `exit_queue`.
pub const QUEUE_BUYERS: usize = 5;
/// A mint authority mints this many times what the market's vault holds, then sells it.
pub const MINT_AUTHORITY_MULTIPLE: u64 = 100;
/// A transfer-fee authority sets this fee, in basis points, with no maximum.
pub const TRANSFER_FEE_ACTING_BPS: u16 = 10_000;
/// Epochs the clock moves on so a new transfer fee applies.
pub const TRANSFER_FEE_EPOCHS_ON: u64 = 2;

// ---------------------------------------------------------------------------------------
// Acting through a strategy's own instructions (`CANARY-73`)
// ---------------------------------------------------------------------------------------

/// `authority_acts` searches an instruction's arguments only when they have at most this many
/// leaves (numbers, booleans and keys, inside structs, arrays and options).
pub const AUTHORITY_MAX_LEAVES: usize = 16;
/// The most steps one halving search takes, never more than the integer's own width, which
/// finds the exact limit of any integer type.
pub const AUTHORITY_SEARCH_MAX_STEPS: u32 = 128;

// ---------------------------------------------------------------------------------------
// Failures and snapshots (`CANARY-14`, `CANARY-25`)
// ---------------------------------------------------------------------------------------

/// The compute limit of a read-only strategy call (market info, account resolution and a
/// quote); running out of it is "out of compute".
pub const QUOTE_COMPUTE_LIMIT: u32 = 200_000;
/// The compute limit of a swap.
pub const SWAP_COMPUTE_LIMIT: u32 = 1_400_000;

/// Snapshots the endpoint is posted before checks that still lack accounts are "not run".
pub const SNAPSHOT_ROUNDS: u32 = 4;

/// The largest snapshot the endpoint accepts, in bytes: room for the router's and a large
/// strategy's ProgramData, base64, with every account a market's trades touch.
pub const SNAPSHOT_MAX_BYTES: usize = 64 * MIB;

/// The most account data a run reads, the copy's included (`CANARY-81`): what one snapshot
/// carries, so a run on RPC and a hosted run on the same market read and leave out the same
/// accounts. A snapshot carries data base64, a third larger, so 44 MiB is 58.7 MiB of a body
/// of at most [`SNAPSHOT_MAX_BYTES`], leaving 5.3 MiB for the rest: addresses, sizes, the
/// instruction list, the IDL and the small accounts the Durable Object reads with their sizes.
/// Only what a run loads for transfer hooks can be left out for it; the rest of a run's
/// reads are never left out, but count.
pub const SNAPSHOT_DATA_MAX_BYTES: usize = 44 * MIB;
const _: () = assert!(SNAPSHOT_DATA_MAX_BYTES / 3 * 4 < SNAPSHOT_MAX_BYTES);

// ---------------------------------------------------------------------------------------
// Transfer-hook accounts (`CANARY-77`)
// ---------------------------------------------------------------------------------------

/// The most data, in bytes, a run loads for its trades' transfer hooks beyond the copy: the
/// accounts a hook's list reads or names that the copy lacks, with the ProgramData of any
/// upgradeable program among them, each sized before it is read. 32 MiB, as `pipeline-check`
/// 0.5 copies at most for a market's hooks (its `MAX_HOOK_ACCOUNT_BYTES`); a list is its
/// token issuer's and can name any accounts. What does not fit is left out and named in the
/// run's notes.
pub const HOOK_ACCOUNT_MAX_BYTES: usize = 32 * MIB;

// ---------------------------------------------------------------------------------------
// Our containment hook, as `contained_mint` recognises a contained token
// (`docs/spec/containment-hook.md`, "Accounts"; `programs/containment-hook/src/lib.rs`)
// ---------------------------------------------------------------------------------------

/// Our containment hook's program id. `crates/` cannot depend on the on-chain workspace, so
/// it is written here once; `tests/contained_mint.rs` checks it against the hook's own
/// `declare_id!`.
pub const CONTAINMENT_HOOK_PROGRAM: pipeline_client::Pubkey =
    pipeline_client::pubkey!("aueUqJKZDZmb2vX3rJEn3ZfYQpx6DTxtfSWMccXdkjv");
/// The seed of a contained mint's unlock PDA, `["unlock", mint]`, its hook authority.
pub const CONTAINMENT_HOOK_UNLOCK_SEED: &[u8] = b"unlock";
/// The hook's `DestinationOwnerCanChange` error number (`HOOK-47`): a contained token sent
/// to an account, other than the home market's vault and fee account, that lacks the
/// immutable owner extension. `conformance` counts `pipeline-check`'s trades refused with it
/// as known, since `pipeline-check`'s own traders lack the extension.
pub const CONTAINMENT_HOOK_DESTINATION_OWNER_CAN_CHANGE: u32 = 6023;

// ---------------------------------------------------------------------------------------
// The licence seam (`CANARY-26`)
// ---------------------------------------------------------------------------------------

/// The swap function every trade of every run goes through, chosen here and nowhere else:
/// through the router's own deployed bytes, as on devnet, or [`crate::swap::DirectToStrategy`],
/// which calls the strategy directly and settles with Pipeline's Apache-2.0 settlement code,
/// should running the router's BSL-licensed bytes in production not be allowed. Only
/// `conformance` changes with it: it is "not run" off the router.
pub const SWAP_PATH: &dyn crate::swap::SwapPath = &crate::swap::ThroughRouter;

// ---------------------------------------------------------------------------------------
// Operations (not policy: they change how a run reads, never what it finds)
// ---------------------------------------------------------------------------------------

/// Tries of a whole RPC read on a developer's machine, on top of the retries
/// `pipeline-check`'s RPC client makes itself: public devnet sometimes sends a body that
/// cannot be read, or drops the connection, which that client does not retry.
pub const RPC_READ_ATTEMPTS: u32 = 3;
/// Accounts in one `getMultipleAccounts`, as `pipeline-check`'s RPC client sends them; used
/// only to count the calls a run makes.
pub const RPC_ACCOUNTS_PER_CALL: usize = 100;
/// The wait before the first retry of a read, doubled before each later one.
pub const RPC_READ_RETRY_MS: u64 = 2_000;
