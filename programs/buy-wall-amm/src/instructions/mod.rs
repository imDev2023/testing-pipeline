//! One module per instruction, so parallel tickets rarely touch the same lines.

pub mod check_seed;
pub mod init_market;
pub mod market_info;
pub mod open_staking;
pub mod pay_rewards;
pub mod place_wall;
pub mod read_trade;
pub mod seed;
pub mod seed_liquidity;
pub mod set_recipient;
pub mod settle;
pub mod stake;
pub mod stream_rewards;
pub mod swap;
pub mod sweep_fees;
pub mod withdraw_stake;

pub use check_seed::*;
pub use init_market::*;
pub use market_info::*;
pub use open_staking::*;
pub use pay_rewards::*;
pub use place_wall::*;
pub use read_trade::*;
pub use seed::*;
pub use seed_liquidity::*;
pub use set_recipient::*;
pub use settle::*;
pub use stake::*;
pub use stream_rewards::*;
pub use swap::*;
pub use sweep_fees::*;
pub use withdraw_stake::*;
