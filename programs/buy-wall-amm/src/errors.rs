//! The program's errors. Their numbers are part of what clients see, so new errors are
//! only ever appended.

use anchor_lang::prelude::*;

#[error_code]
pub enum StrategyError {
    #[msg("Init data is not valid creation parameters")]
    BadInitData,
    #[msg("Caller is not this market's Pipeline market")]
    NotPipeline,
    #[msg("Unexpected account")]
    WrongAccount,
    #[msg("Not a buy wall market state of a deployed layout")]
    NotAMarket,
    #[msg("The fee must be between MIN_FEE_BPS and MAX_FEE_BPS")]
    FeeOutOfRange,
    #[msg("The wall split must be at most 10,000 basis points")]
    WallSplitOutOfRange,
    #[msg("A fee recipient is required unless the whole market share goes to the wall")]
    FeeRecipientRequired,
    #[msg("The reward share must be at most MAX_REWARD_SHARE_BPS")]
    RewardShareOutOfRange,
    #[msg("A rewards recipient is required exactly when the reward share is above 0")]
    RewardsRecipientMismatch,
    #[msg("The cap floor must be between MIN_CAP_FLOOR_BPS and 10,000 basis points")]
    CapFloorOutOfRange,
    #[msg("The cap decay must be at most MAX_CAP_DECAY_BPS")]
    CapDecayOutOfRange,
    #[msg("The seeder must not be the default key")]
    SeederRequired,
    #[msg("The token must not be wrapped SOL, SPL Token's or Token-2022's")]
    SameMint,
    #[msg("The token carries a Token-2022 extension outside the allowlist")]
    MintExtensionNotAllowed,
    #[msg("Only the market's seeder may seed it")]
    NotSeeder,
    #[msg("The market is already seeded")]
    AlreadySeeded,
    #[msg("The token's mint authority must be removed before the seed")]
    MintAuthorityLive,
    #[msg("The token's freeze authority must be removed before the seed")]
    FreezeAuthorityLive,
    #[msg("The seed brought no tokens")]
    EmptySeed,
    #[msg("The seed must bring at least MIN_SEED_LAMPORTS")]
    SeedTooSmall,
    #[msg("The opening price is outside the opening bounds")]
    OpeningPriceOutOfBounds,
    #[msg("The curve at the cap floor would hold less than MIN_LIQUIDITY")]
    CapFloorTooThin,
    #[msg("The market is not seeded yet")]
    MarketNotOpen,
    #[msg("Exact-out trades are not supported")]
    ExactOutNotSupported,
    /// Returned by no instruction since plain trading landed; kept so later errors keep
    /// their numbers.
    #[msg("Trading is not available in this build")]
    TradingNotAvailable,
    #[msg("Arithmetic overflow")]
    Overflow,
    #[msg("The input is zero")]
    ZeroInput,
    #[msg("The trade would pay out nothing")]
    ZeroOutput,
    #[msg("Nothing is left of the input after the fee")]
    NothingAfterFee,
    #[msg("The trade reaches a price bound with input left over")]
    PriceBoundReached,
    #[msg("A seed request needs exactly one amount per mint: the token's, then wrapped SOL's")]
    BadSeedAmounts,
    #[msg("Neither idle SOL nor the SOL the wall has spent reaches WALL_THRESHOLD")]
    WallBelowThreshold,
    #[msg("No retired tokens to settle")]
    NothingToSettle,
    #[msg("Nothing is owed")]
    NothingOwed,
    #[msg("This role or fee slot has no wallet")]
    RecipientUnset,
    #[msg("The fee slot must be 0, 1 or 2")]
    BadFeeSlot,
    #[msg("Only the current recipient may hand its role over")]
    NotRecipient,
    #[msg("The new recipient must not be the default key")]
    NewRecipientRequired,
    #[msg("The recipient's token account belongs to someone else")]
    RecipientAccountNotTheirs,
    #[msg("The token's transfer hook program and authority must both be removed before the seed, unless it is the containment hook with the mint's unlock PDA as its authority")]
    TransferHookLive,
    #[msg(
        "A swap or the seed already ran in this slot; the wall can be placed from the next slot"
    )]
    SwapThisSlot,
    #[msg("The new recipient is the role's current recipient")]
    SameRecipient,
    #[msg("The new recipient is one of the market's own addresses, not a wallet")]
    NotAWallet,
    // Staking (docs/spec/pool4-for-solana.md, "Staking"), appended so earlier codes keep
    // their numbers.
    #[msg("The amount must be above 0")]
    ZeroAmount,
    #[msg("The position holds less than that")]
    MoreThanStaked,
    #[msg("This position has no rewards to claim")]
    NothingToClaim,
    #[msg("A market with no reward share has nothing to stream to stakers")]
    NoRewardShare,
    #[msg(
        "The market's rewards recipient is its stake pool: stream_rewards moves its reward share"
    )]
    RewardsAreStaked,
    #[msg("The market's rewards recipient is not its stake pool")]
    RewardsNotStaked,
    #[msg("The market can earn no more reward share to stream: nothing is owed or pending, and its cap can fall no further")]
    NoRewardBudget,
    // Graduation (`pipeline_check_seed`, #410), appended so earlier codes keep their numbers.
    #[msg("A contained token's market is created, bound and then seeded with the seed action, never by pipeline_seed_liquidity")]
    ContainedMintNotSeeded,
}
