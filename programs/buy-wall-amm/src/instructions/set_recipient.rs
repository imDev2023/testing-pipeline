//! `set_fee_recipient { new }` and `set_rewards_recipient { new }`: a recipient hands its own
//! role to another wallet (docs/spec/pool4-for-solana.md, "Recipients").
//!
//! Signed only by the current recipient, never to the default key, the current wallet or
//! one of the market's own addresses (`POOL4-52`); what the role is owed
//! (its ledger) stays with the role and so follows it to the new wallet. A market created
//! with no recipient never gets one, nobody else can change a recipient, and nothing else
//! about a market can change.

use anchor_lang::prelude::*;

use crate::errors::StrategyError;
use crate::events::{RecipientChanged, RecipientRole};
use crate::payouts::handover;
use crate::stake_state::{stake_pool_address, stake_vault_address};
use crate::state::{is_market_state, vault_authority, MarketState};

/// The order is part of `metadata.json`'s handover actions; keep them in step.
#[derive(Accounts)]
pub struct SetRecipient<'info> {
    /// The role's current recipient.
    pub recipient: Signer<'info>,
    #[account(mut, constraint = is_market_state(&market_state.to_account_info()) @ StrategyError::NotAMarket)]
    pub market_state: AccountLoader<'info, MarketState>,
}

pub fn handle_set_recipient(
    ctx: Context<SetRecipient>,
    role: RecipientRole,
    new: Pubkey,
) -> Result<()> {
    let market_state = ctx.accounts.market_state.key();
    let mut state = ctx.accounts.market_state.load_mut()?;
    // The market's own addresses, none of them a wallet anyone can spend a payout from: the
    // market state, its vault authority, both vaults, the program, the router's Market
    // account (the market signer PDA, `["market", program, market_state]` under Pipeline)
    // and both mints.
    let authority =
        vault_authority(&market_state, state.authority_bump).ok_or(StrategyError::WrongAccount)?;
    // The stake vault is one too, and for the fee recipient the stake pool, whose wrapped SOL
    // account nobody could spend from; the rewards recipient may hand its role to the stake
    // pool, which streams the reward share to stakers from then on (`POOL4-62`).
    let (stake_vault, _) = stake_vault_address(&market_state);
    let (stake_pool, _) = stake_pool_address(&market_state);
    let fee_own = [
        market_state,
        authority,
        state.token_vault,
        state.sol_vault,
        stake_vault,
        crate::ID,
        state.market_signer,
        state.token_mint,
        state.wsol_mint,
        stake_pool,
    ];
    let own = match role {
        RecipientRole::Fee => &fee_own[..],
        RecipientRole::Rewards => &fee_own[..fee_own.len() - 1],
    };
    let held = match role {
        RecipientRole::Fee => &mut state.fee_recipient,
        RecipientRole::Rewards => &mut state.rewards_recipient,
    };
    let old = *held;
    handover(&old, &ctx.accounts.recipient.key(), &new, own)
        .map_err(|refusal| error!(StrategyError::from(refusal)))?;
    *held = new;
    drop(state);
    emit!(RecipientChanged {
        market_state,
        role,
        old,
        new,
    });
    Ok(())
}
