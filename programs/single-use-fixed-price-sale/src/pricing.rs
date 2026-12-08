//! Pricing: [`quote`] is the only pricing function. `pipeline_quote` calls it to answer quotes
//! and `pipeline_swap` calls it to settle trades, so a quote is always exactly what a swap
//! delivers (docs/spec/README.md, "Strategy rules").
//!
//! Amounts are measured at the market's vaults: input is what arrived, output is what leaves.
//! Pipeline's fee is charged by the router on top. Every division rounds down, so the market
//! never pays out more than its formula allows.

use anchor_lang::prelude::*;
use pipeline_strategy_interface::{QuoteResult, TradeMode, TradeRequest};

use crate::errors::StrategyError;
use crate::state::Market;

/// Reported to the router at market creation: exact-out is refused, as in our other
/// strategies.
pub const SUPPORTS_EXACT_OUT: bool = false;

/// Prices `trade` against `market`. Used by both `pipeline_quote` and `pipeline_swap`.
pub fn quote(market: &Market, trade: &TradeRequest) -> Result<QuoteResult> {
    require!(
        trade.mode == TradeMode::ExactIn,
        StrategyError::ExactOutNotSupported
    );
    let (input, output) = Market::sides(trade)?;
    let reserve_out = market.reserves[output];
    let _ = input;
    let amount_out = fixed_price_out(
        trade.amount,
        market.params.price_money,
        market.params.price_tokens,
        market.is_buy(output),
    )
    .ok_or(StrategyError::InsufficientLiquidity)?;
    require!(
        amount_out <= reserve_out,
        StrategyError::InsufficientLiquidity
    );
    // A trade that buys nothing would keep the trader's whole input.
    require!(amount_out > 0, StrategyError::ZeroOutput);
    Ok(QuoteResult {
        amount_in: trade.amount,
        amount_out,
    })
}

/// What `amount_in` buys at the sale price: a buy (`is_buy`) of money pays out
/// `floor(in × price_tokens / price_money)` tokens, a sale of tokens pays out
/// `floor(in × price_money / price_tokens)` money. `None` when the result does not fit in a
/// u64 or a price part is 0.
pub fn fixed_price_out(
    amount_in: u64,
    price_money: u64,
    price_tokens: u64,
    is_buy: bool,
) -> Option<u64> {
    let (numerator, denominator) = if is_buy {
        (price_tokens, price_money)
    } else {
        (price_money, price_tokens)
    };
    if denominator == 0 {
        return None;
    }
    // Both factors are below 2^64, so the product fits in a u128.
    u64::try_from(amount_in as u128 * numerator as u128 / denominator as u128).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_sale_price_rounds_down_both_ways() {
        // 1,000 money units buy 3,000 tokens.
        assert_eq!(fixed_price_out(1_000, 1_000, 3_000, true), Some(3_000));
        assert_eq!(fixed_price_out(1, 1_000, 3_000, true), Some(3));
        assert_eq!(fixed_price_out(3_000, 1_000, 3_000, false), Some(1_000));
        assert_eq!(fixed_price_out(2, 1_000, 3_000, false), Some(0));
        assert_eq!(fixed_price_out(u64::MAX, 1, 2, true), None);
        assert_eq!(fixed_price_out(1, 0, 2, true), None);
    }
}
