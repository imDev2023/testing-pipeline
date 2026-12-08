//! Token helpers: the mint rules, a token account's fields, the vaults' creation and
//! `transfer_checked`, from Pipeline's strategy template.

use anchor_lang::prelude::*;
use anchor_lang::solana_program::instruction::{AccountMeta, Instruction};
use anchor_lang::solana_program::program::invoke_signed;

use crate::errors::StrategyError;

/// The length of a Token-2022 transfer hook extension: its authority and its program.
const TRANSFER_HOOK_LEN: usize = 64;

/// Checks a mint against the suite's mint extension allowlist (`mint-rules`) and refuses any
/// transfer hook that is not cleared for good (`SINGLE-18`): a hook could refuse sales while
/// buys still land, which would break "rules gate buys, never exits". Cleared means both its
/// program and its authority are empty, so nobody can set a program later.
pub fn check_mint(mint: &AccountInfo) -> Result<()> {
    let data = mint.try_borrow_data()?;
    mint_rules::check_mint(&mint.owner.to_bytes(), &data)
        .map_err(|_| StrategyError::MintNotAllowed)?;
    if let Some(hook) = mint_rules::find_extension(&data, mint_rules::extension::TRANSFER_HOOK) {
        require!(
            hook.len() == TRANSFER_HOOK_LEN && hook.iter().all(|&b| b == 0),
            StrategyError::MintNotAllowed
        );
    }
    Ok(())
}

/// The byte offsets of an SPL Token or Token-2022 mint's mint authority and freeze authority
/// options, whose first four bytes are 0 when the authority is none.
const MINT_AUTHORITY_TAG: usize = 0;
const FREEZE_AUTHORITY_TAG: usize = 46;

/// Refuses a mint that keeps a mint authority or a freeze authority, unless it is one of the
/// quote mints in `config::QUOTE_MINTS` (`SINGLE-18`): with either, its issuer could mint into
/// the market and sell the locked liquidity away, or freeze a vault and stop every trade. The
/// seed checks it, so a creator may revoke both between creating a market and seeding it;
/// a revoked authority can never come back.
pub fn check_authorities(mint: &AccountInfo) -> Result<()> {
    if crate::config::QUOTE_MINTS.contains(&mint.key()) {
        return Ok(());
    }
    let data = mint.try_borrow_data()?;
    for tag in [MINT_AUTHORITY_TAG, FREEZE_AUTHORITY_TAG] {
        let option = data
            .get(tag..tag + 4)
            .ok_or(StrategyError::MintNotAllowed)?;
        require!(
            option.iter().all(|&b| b == 0),
            StrategyError::MintAuthorityLive
        );
    }
    Ok(())
}

/// The decimals of an SPL Token or Token-2022 mint, the byte after its supply.
pub fn mint_decimals(mint: &AccountInfo) -> Result<u8> {
    let data = mint.try_borrow_data()?;
    Ok(*data.get(44).ok_or(StrategyError::MintNotAllowed)?)
}

// @only fixed-price-sale
/// The supply of an SPL Token or Token-2022 mint, the eight bytes after its mint authority.
pub fn mint_supply(mint: &AccountInfo) -> Result<u64> {
    let data = mint.try_borrow_data()?;
    let supply = data
        .get(36..44)
        .ok_or(StrategyError::MintNotAllowed)?
        .try_into()
        .map_err(|_| StrategyError::MintNotAllowed)?;
    Ok(u64::from_le_bytes(supply))
}
// @end

/// Whether an SPL Token or Token-2022 account is frozen: its state, the byte after its
/// delegated amount, is 2.
pub fn is_frozen(account: &AccountInfo) -> Result<bool> {
    let data = account.try_borrow_data()?;
    Ok(*data.get(108).ok_or(StrategyError::WrongAccount)? == 2)
}

/// The amount field of an SPL Token or Token-2022 account.
pub fn token_balance(account: &AccountInfo) -> Result<u64> {
    let data = account.try_borrow_data()?;
    let amount = data
        .get(64..72)
        .ok_or(StrategyError::WrongAccount)?
        .try_into()
        .map_err(|_| StrategyError::WrongAccount)?;
    Ok(u64::from_le_bytes(amount))
}

// @only fixed-price-sale
/// The associated token account of `owner` for `mint` under `token_program`.
pub fn associated_token(owner: &Pubkey, mint: &Pubkey, token_program: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(
        &[owner.as_ref(), token_program.as_ref(), mint.as_ref()],
        &anchor_spl::associated_token::ID,
    )
    .0
}
// @end

/// SPL Token's `TransferChecked` (tag 12), signed by a PDA of this program when
/// `signer_seeds` is given. Mints with a transfer hook that names a program are refused at
/// creation, so no hook accounts are ever needed.
#[allow(clippy::too_many_arguments)]
pub fn transfer_checked<'info>(
    token_program: &AccountInfo<'info>,
    from: &AccountInfo<'info>,
    mint: &AccountInfo<'info>,
    to: &AccountInfo<'info>,
    authority: &AccountInfo<'info>,
    amount: u64,
    decimals: u8,
    signer_seeds: &[&[&[u8]]],
) -> Result<()> {
    let mut data = vec![12u8];
    data.extend_from_slice(&amount.to_le_bytes());
    data.push(decimals);
    let instruction = Instruction {
        program_id: token_program.key(),
        accounts: vec![
            AccountMeta::new(from.key(), false),
            AccountMeta::new_readonly(mint.key(), false),
            AccountMeta::new(to.key(), false),
            AccountMeta::new_readonly(authority.key(), true),
        ],
        data,
    };
    invoke_signed(
        &instruction,
        &[
            from.clone(),
            mint.clone(),
            to.clone(),
            authority.clone(),
            token_program.clone(),
        ],
        signer_seeds,
    )?;
    Ok(())
}
