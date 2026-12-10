//! Every error the program returns.

use anchor_lang::prelude::*;

#[error_code]
pub enum StrategyError {
    #[msg("Init data is not valid InitParams")]
    BadInitData,
    #[msg("Caller is not this market's Pipeline market")]
    NotPipeline,
    #[msg("Unexpected account")]
    WrongAccount,
    #[msg("Not a mint, or a mint this program refuses")]
    MintNotAllowed,
    #[msg("Only exact-in trades are supported")]
    ExactOutNotSupported,
    #[msg("Not enough input for the requested output")]
    InsufficientInput,
    #[msg("The market cannot provide that much output")]
    InsufficientLiquidity,
    #[msg("Arithmetic overflow")]
    Overflow,
    #[msg("Only the market's seeder may seed it")]
    NotSeeder,
    #[msg("The market is already seeded")]
    AlreadySeeded,
    #[msg("The market is not seeded yet")]
    NotSeeded,
    #[msg("The terms do not match the market's")]
    TermsMismatch,
    #[msg("The seed amounts break the rule set's seeding rule")]
    BadSeed,
    #[msg("A mint outside the quote mints keeps a mint or freeze authority")]
    MintAuthorityLive,
    #[msg("The trade would pay out nothing")]
    ZeroOutput,
    // @only time-gated fixed-price-sale
    #[msg("Buys have not opened yet")]
    BuysNotOpen,
    // @end
    // @only time-gated
    #[msg("Buys have closed")]
    BuysClosed,
    // @end
    // @only fixed-price-sale
    #[msg("The sale has closed")]
    SaleClosed,
    #[msg("The sale is still open")]
    SaleOpen,
    // @end
    // @only allowlisted
    #[msg("Only listed wallets may buy now")]
    NotListed,
    #[msg("Only the market's list authority may change its list")]
    NotListAuthority,
    // @end
    // Errors added after the first release go last, below every rule set's own, so no earlier
    // code moves; a later error, of any rule set, goes below this one. `tests/idl.rs` lists
    // the codes in order.
    #[msg("A vault of the market is frozen")]
    VaultFrozen,
    #[msg("Buys are not open yet: the seed's buy delay has not passed")]
    JustSeeded,
}
