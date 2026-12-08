//! One module per instruction, so a client's changes rarely touch the same lines.

pub mod init_market;
pub mod read;
pub mod seed;
pub mod swap;
// @only fixed-price-sale
pub mod settle;
// @end
// @only allowlisted
pub mod allowlist;
// @end

pub use init_market::*;
pub use read::*;
pub use seed::*;
pub use swap::*;
// @only fixed-price-sale
pub use settle::*;
// @end
// @only allowlisted
pub use allowlist::*;
// @end
