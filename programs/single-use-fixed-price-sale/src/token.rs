//! Token helpers: the mint rules, a token account's fields, the vaults' creation and
//! `transfer_checked`, from Pipeline's strategy template.

use anchor_lang::prelude::*;
use anchor_lang::solana_program::instruction::{AccountMeta, Instruction};
use anchor_lang::solana_program::program::invoke_signed;

use crate::errors::StrategyError;

/// The length of a Token-2022 transfer hook extension: its authority and its program.
const TRANSFER_HOOK_LEN: usize = 64;

/// Checks a mint against the suite's mint extension allowlist (`mint-rules`) and refuses any
/// transfer hook that names a program (`SINGLE-18`): a hook could refuse sales while buys
/// still land, which would break "rules gate buys, never exits". A cleared hook is accepted.
pub fn check_mint(mint: &AccountInfo) -> Result<()> {
    let data = mint.try_borrow_data()?;
    mint_rules::check_mint(&mint.owner.to_bytes(), &data)
        .map_err(|_| StrategyError::MintNotAllowed)?;
    if let Some(hook) = mint_rules::find_extension(&data, mint_rules::extension::TRANSFER_HOOK) {
        let program = hook
            .get(32..TRANSFER_HOOK_LEN)
            .ok_or(StrategyError::MintNotAllowed)?;
        require!(
            hook.len() == TRANSFER_HOOK_LEN && program.iter().all(|&b| b == 0),
            StrategyError::MintNotAllowed
        );
    }
    Ok(())
}

/// The decimals of an SPL Token or Token-2022 mint, the byte after its supply.
pub fn mint_decimals(mint: &AccountInfo) -> Result<u8> {
    let data = mint.try_borrow_data()?;
    Ok(*data.get(44).ok_or(StrategyError::MintNotAllowed)?)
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

/// The associated token account of `owner` for `mint` under `token_program`.
pub fn associated_token(owner: &Pubkey, mint: &Pubkey, token_program: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(
        &[owner.as_ref(), token_program.as_ref(), mint.as_ref()],
        &anchor_spl::associated_token::ID,
    )
    .0
}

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
