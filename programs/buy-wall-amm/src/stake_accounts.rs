//! What every staking instruction checks of the accounts it is given, and the one payout
//! from the stake vault that `claim` and `unstake` share (docs/spec/pool4-for-solana.md,
//! "Staking"), so the instructions can never check them differently.

use anchor_lang::prelude::*;

use crate::errors::StrategyError;
use crate::recipient::{ensure, RecipientAccounts};
use crate::stake_state::{StakePool, StakePosition};
use crate::state::{vault_authority, MarketState, AUTHORITY_SEED, STATUS_OPEN};
use crate::token::{transfer_checked, Transfer};

/// Checks a stake pool against its market: the pool is the market's, its stake vault and mint
/// are the ones named, and the market is open. Returns the vault authority's bump.
pub fn check_pool(
    state: &MarketState,
    market_state: &Pubkey,
    pool: &StakePool,
    stake_vault: &Pubkey,
    mint: &Pubkey,
) -> Result<u8> {
    require!(state.status == STATUS_OPEN, StrategyError::MarketNotOpen);
    require_keys_eq!(
        pool.market_state,
        *market_state,
        StrategyError::WrongAccount
    );
    require_keys_eq!(pool.stake_vault, *stake_vault, StrategyError::WrongAccount);
    require_keys_eq!(pool.token_mint, *mint, StrategyError::WrongAccount);
    require_keys_eq!(state.token_mint, *mint, StrategyError::WrongAccount);
    Ok(state.authority_bump)
}

/// Checks that `authority` is the market's vault authority from its stored bump.
pub fn check_authority(market_state: &Pubkey, bump: u8, authority: &Pubkey) -> Result<()> {
    let expected = vault_authority(market_state, bump).ok_or(StrategyError::WrongAccount)?;
    require_keys_eq!(*authority, expected, StrategyError::WrongAccount);
    Ok(())
}

/// Checks that a position is `owner`'s in this market. A position is created only at its PDA
/// `["stake", market_state, owner]`, so its stored market and owner identify it.
pub fn check_position(
    position: &StakePosition,
    market_state: &Pubkey,
    owner: &Pubkey,
) -> Result<()> {
    require_keys_eq!(
        position.market_state,
        *market_state,
        StrategyError::WrongAccount
    );
    require_keys_eq!(position.owner, *owner, StrategyError::WrongAccount);
    Ok(())
}

/// The accounts one payout from the stake vault to a staker names.
pub struct StakerPayout<'a, 'info> {
    pub staker: &'a AccountInfo<'info>,
    pub market_state: &'a Pubkey,
    pub stake_vault: &'a AccountInfo<'info>,
    pub staker_token: &'a AccountInfo<'info>,
    pub mint: &'a AccountInfo<'info>,
    pub vault_authority: &'a AccountInfo<'info>,
    pub token_program: &'a AccountInfo<'info>,
    pub associated_token_program: &'a AccountInfo<'info>,
    pub system_program: &'a AccountInfo<'info>,
    pub hook_accounts: &'a [AccountInfo<'info>],
}

/// Pays `amount` from the stake vault to the staker's associated token account, created at
/// the staker's expense if missing and refused if it belongs to anyone else, as payouts to
/// recipients are (`recipient::ensure`).
pub fn pay_staker(
    accounts: StakerPayout,
    amount: u64,
    decimals: u8,
    authority_bump: u8,
) -> Result<()> {
    ensure(RecipientAccounts {
        payer: accounts.staker,
        recipient: accounts.staker,
        token_account: accounts.staker_token,
        mint: accounts.mint,
        token_program: accounts.token_program,
        associated_token_program: accounts.associated_token_program,
        system_program: accounts.system_program,
    })?;
    let bump = [authority_bump];
    let authority_seeds: &[&[u8]] = &[AUTHORITY_SEED, accounts.market_state.as_ref(), &bump];
    transfer_checked(
        Transfer {
            token_program: accounts.token_program,
            from: accounts.stake_vault,
            mint: accounts.mint,
            to: accounts.staker_token,
            authority: accounts.vault_authority,
            hook_accounts: accounts.hook_accounts,
        },
        amount,
        decimals,
        &[authority_seeds],
    )
}
