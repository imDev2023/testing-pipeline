//! The arguments of Pipeline's strategy instructions, as this program declares them.
//!
//! They are the same Borsh types as `pipeline-strategy-interface`'s, field for field, so the
//! router's bytes decode into them unchanged. They are declared here only because Anchor's
//! IDL needs every instruction argument to derive Anchor's traits, which the interface
//! crate's types don't; each converts into the interface crate's own type as it enters the
//! program, and the tests below check both encode identically. Return data uses the
//! interface crate's own types.

use anchor_lang::prelude::*;
use pipeline_strategy_interface as psi;

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub enum TradeMode {
    ExactIn,
    ExactOut,
}

/// `pipeline_strategy_interface::TradeRequest`.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug, PartialEq, Eq)]
pub struct TradeRequest {
    pub mode: TradeMode,
    pub input_index: u8,
    pub output_index: u8,
    pub amount: u64,
    pub trader: Option<[u8; 32]>,
    pub extra: Vec<u8>,
}

/// `pipeline_strategy_interface::SwapRequest`.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug, PartialEq, Eq)]
pub struct SwapRequest {
    pub trade: TradeRequest,
    pub amount_sent: u64,
    pub min_amount_out: u64,
}

/// `pipeline_strategy_interface::ResolveRequest`.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug, PartialEq, Eq)]
pub struct ResolveRequest {
    pub trade: TradeRequest,
    pub round: u8,
}

impl From<TradeMode> for psi::TradeMode {
    fn from(mode: TradeMode) -> Self {
        match mode {
            TradeMode::ExactIn => psi::TradeMode::ExactIn,
            TradeMode::ExactOut => psi::TradeMode::ExactOut,
        }
    }
}

impl From<TradeRequest> for psi::TradeRequest {
    fn from(trade: TradeRequest) -> Self {
        psi::TradeRequest {
            mode: trade.mode.into(),
            input_index: trade.input_index,
            output_index: trade.output_index,
            amount: trade.amount,
            trader: trade.trader,
            extra: trade.extra,
        }
    }
}

impl From<SwapRequest> for psi::SwapRequest {
    fn from(request: SwapRequest) -> Self {
        psi::SwapRequest {
            trade: request.trade.into(),
            amount_sent: request.amount_sent,
            min_amount_out: request.min_amount_out,
        }
    }
}

impl From<ResolveRequest> for psi::ResolveRequest {
    fn from(request: ResolveRequest) -> Self {
        psi::ResolveRequest {
            trade: request.trade.into(),
            round: request.round,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn trades() -> Vec<TradeRequest> {
        let mut cases = vec![];
        for mode in [TradeMode::ExactIn, TradeMode::ExactOut] {
            for (trader, extra) in [(None, vec![]), (Some([9u8; 32]), vec![1, 2, 3])] {
                cases.push(TradeRequest {
                    mode,
                    input_index: 1,
                    output_index: 0,
                    amount: u64::MAX - 7,
                    trader,
                    extra,
                });
            }
        }
        cases
    }

    fn encode<T: AnchorSerialize>(value: &T) -> Vec<u8> {
        let mut bytes = vec![];
        value.serialize(&mut bytes).unwrap();
        bytes
    }

    fn psi_encode<T: borsh::BorshSerialize>(value: &T) -> Vec<u8> {
        borsh::to_vec(value).unwrap()
    }

    #[test]
    fn arguments_encode_and_convert_exactly_as_pipelines() {
        for ours in trades() {
            let theirs = psi::TradeRequest::from(ours.clone());
            let theirs_bytes = psi_encode(&theirs);
            assert_eq!(encode(&ours), theirs_bytes);
            assert_eq!(TradeRequest::try_from_slice(&theirs_bytes).unwrap(), ours);

            let swap = SwapRequest {
                trade: ours.clone(),
                amount_sent: 5,
                min_amount_out: 6,
            };
            assert_eq!(
                encode(&swap),
                psi_encode(&psi::SwapRequest::from(swap.clone()))
            );

            let resolve = ResolveRequest {
                trade: ours,
                round: 3,
            };
            assert_eq!(
                encode(&resolve),
                psi_encode(&psi::ResolveRequest::from(resolve.clone()))
            );
        }
    }
}
