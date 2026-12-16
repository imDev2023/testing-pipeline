//! `seed { token_amount, sol_amount }`: the custom action that opens a market
//! (docs/spec/pool4-for-solana.md, "The seed"). Signed by the market's seeder, from token
//! accounts the seeder owns, allowed once.
//!
//! It records what actually arrived in each vault, `x` token units and `y` lamports, so
//! anything sent to a vault earlier stays a donation, and opens the market from them
//! (`opening::open`).

use anchor_lang::prelude::*;
use anchor_spl::token::Token;
use anchor_spl::token_interface::{Mint, TokenAccount, TokenInterface};

use crate::errors::StrategyError;
use crate::events::MarketSeeded;
use crate::instructions::init_market::mint_refusal_error;
use crate::opening;
use crate::state::{is_market_state, MarketState, STATUS_CREATED, STATUS_OPEN};
use crate::token::{transfer_measured, Transfer};

/// The order is part of `metadata.json`'s `seed` action; keep them in step. Remaining
/// accounts are the token's transfer-hook accounts.
#[derive(Accounts)]
pub struct Seed<'info> {
    /// The market's stored seeder; checked in the handler.
    pub seeder: Signer<'info>,
    #[account(mut, constraint = is_market_state(&market_state.to_account_info()) @ StrategyError::NotAMarket)]
    pub market_state: AccountLoader<'info, MarketState>,
    /// The seeder's own token account (owned by the seeder, not merely delegated to them).
    #[account(mut, token::mint = token_mint, token::authority = seeder, token::token_program = token_program)]
    pub seeder_token: Box<InterfaceAccount<'info, TokenAccount>>,
    /// The seeder's own wrapped SOL account.
    #[account(mut, token::mint = wsol_mint, token::authority = seeder, token::token_program = sol_token_program)]
    pub seeder_sol: Box<InterfaceAccount<'info, TokenAccount>>,
    /// CHECK: compared with the market state's token vault.
    #[account(mut)]
    pub token_vault: UncheckedAccount<'info>,
    /// CHECK: compared with the market state's SOL vault.
    #[account(mut)]
    pub sol_vault: UncheckedAccount<'info>,
    #[account(mint::token_program = token_program)]
    pub token_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mint::token_program = sol_token_program)]
    pub wsol_mint: Box<InterfaceAccount<'info, Mint>>,
    pub token_program: Interface<'info, TokenInterface>,
    pub sol_token_program: Program<'info, Token>,
}

pub fn handle_seed<'info>(
    ctx: Context<'info, Seed<'info>>,
    token_amount: u64,
    sol_amount: u64,
) -> Result<()> {
    let accounts = &ctx.accounts;
    {
        let state = accounts.market_state.load()?;
        require!(state.status == STATUS_CREATED, StrategyError::AlreadySeeded);
        require_keys_eq!(
            accounts.seeder.key(),
            state.seeder,
            StrategyError::NotSeeder
        );
        require_keys_eq!(
            accounts.token_vault.key(),
            state.token_vault,
            StrategyError::WrongAccount
        );
        require_keys_eq!(
            accounts.sol_vault.key(),
            state.sol_vault,
            StrategyError::WrongAccount
        );
        require_keys_eq!(
            accounts.token_mint.key(),
            state.token_mint,
            StrategyError::WrongAccount
        );
        require_keys_eq!(
            accounts.wsol_mint.key(),
            state.wsol_mint,
            StrategyError::WrongAccount
        );
    }

    let (x, y) = bring_seed(
        SeedSource {
            seeder: &accounts.seeder.to_account_info(),
            token_from: &accounts.seeder_token.to_account_info(),
            sol_from: &accounts.seeder_sol.to_account_info(),
            token_vault: &accounts.token_vault.to_account_info(),
            sol_vault: &accounts.sol_vault.to_account_info(),
            token_mint: &accounts.token_mint,
            wsol_mint: &accounts.wsol_mint,
            token_program: &accounts.token_program.to_account_info(),
            sol_token_program: &accounts.sol_token_program.to_account_info(),
            hook_accounts: ctx.remaining_accounts,
        },
        token_amount,
        sol_amount,
    )?;

    let mut state = accounts.market_state.load_mut()?;
    open_market(
        &mut state,
        accounts.market_state.key(),
        x,
        y,
        &Clock::get()?,
    )
}

/// Where a seed comes from and goes to: the seeder's own token accounts (the escrows, when
/// another program seeds), signed for by the seeder, into the market's vaults.
pub struct SeedSource<'a, 'info> {
    pub seeder: &'a AccountInfo<'info>,
    pub token_from: &'a AccountInfo<'info>,
    pub sol_from: &'a AccountInfo<'info>,
    pub token_vault: &'a AccountInfo<'info>,
    pub sol_vault: &'a AccountInfo<'info>,
    pub token_mint: &'a InterfaceAccount<'info, Mint>,
    pub wsol_mint: &'a InterfaceAccount<'info, Mint>,
    pub token_program: &'a AccountInfo<'info>,
    pub sol_token_program: &'a AccountInfo<'info>,
    /// The token's transfer-hook accounts.
    pub hook_accounts: &'a [AccountInfo<'info>],
}

/// Refuses the seed unless the token's mint and freeze authorities are removed and its
/// transfer hook, if it has one, is cleared, then transfers `token_amount` and
/// `sol_amount` into the vaults and returns what actually arrived in each, `x` token units
/// and `y` lamports, so anything sent to a vault earlier stays a donation. Every path that
/// seeds a market brings its seed through this.
pub fn bring_seed(source: SeedSource, token_amount: u64, sol_amount: u64) -> Result<(u64, u64)> {
    check_authorities_removed(source.token_mint)?;
    let x = transfer_measured(
        Transfer {
            token_program: source.token_program,
            from: source.token_from,
            mint: &source.token_mint.to_account_info(),
            to: source.token_vault,
            authority: source.seeder,
            hook_accounts: source.hook_accounts,
        },
        token_amount,
        source.token_mint.decimals,
    )?;
    let y = transfer_measured(
        Transfer {
            token_program: source.sol_token_program,
            from: source.sol_from,
            mint: &source.wsol_mint.to_account_info(),
            to: source.sol_vault,
            authority: source.seeder,
            hook_accounts: &[],
        },
        sol_amount,
        source.wsol_mint.decimals,
    )?;
    Ok((x, y))
}

/// The token's mint and freeze authorities must both be removed before a seed: a live mint
/// authority could mint and sell into the curve and the wall, and a live freeze authority
/// could freeze the vault (the spec's "Mint rules"). So must a Token-2022 token's transfer
/// hook, both its program and its authority, unless it is the containment hook with the
/// mint's unlock PDA as its authority (`POOL4-48`): whoever could still set any other hook
/// could make it refuse every sell but their own.
pub(crate) fn check_authorities_removed(token_mint: &InterfaceAccount<'_, Mint>) -> Result<()> {
    require!(
        token_mint.mint_authority.is_none(),
        StrategyError::MintAuthorityLive
    );
    require!(
        token_mint.freeze_authority.is_none(),
        StrategyError::FreezeAuthorityLive
    );
    let info = token_mint.to_account_info();
    let data = info.try_borrow_data()?;
    check_transfer_hook(&info.key(), &info.owner.to_bytes(), &data)
        .map_err(|refusal| error!(refusal))
}

/// Refuses `mint` when its `data` carries a transfer hook that could run code other than the
/// containment hook's, with `TransferHookLive`. It passes one with no TransferHook extension
/// at all (an SPL Token mint, or a Token-2022 mint without one), one whose hook program and
/// hook authority are both unset, the state a contained token reaches after its unlock, which
/// Token-2022 can never set again, and one whose hook is the containment hook with the mint's
/// unlock PDA as its authority, which only ever clears the hook: a contained token being
/// seeded into its home market, whose transfer into the vault the hook itself refuses unless
/// the mint is bound to this market. That rule is the tax AMM's own
/// (`tax_amm::mint_levers::check_transfer_hook`), so it and the containment hook's address
/// are written once. The extension is read after walking the mint's entries again with the
/// shared `mint-rules` crate, as creation did, so a malformed walk, in which no entry can be
/// found, is refused rather than taken for "no hook" (review finding R2-06), with the error
/// creation reports for it (`mint_refusal_error`).
fn check_transfer_hook(
    mint: &Pubkey,
    owner: &[u8; 32],
    data: &[u8],
) -> core::result::Result<(), StrategyError> {
    mint_rules::check_mint(owner, data).map_err(mint_refusal_error)?;
    tax_amm::mint_levers::check_transfer_hook(mint, data)
        .map_err(|_| StrategyError::TransferHookLive)
}

/// Opens a created market from what its seed brought, `x` token units and `y` lamports
/// (`opening::open`, refusing a seed the spec refuses), and emits `MarketSeeded`. Both
/// `seed` and `pipeline_seed_liquidity` open a market through this.
pub fn open_market(
    state: &mut MarketState,
    market_state: Pubkey,
    x: u64,
    y: u64,
    clock: &Clock,
) -> Result<()> {
    let opened = opening::open(x, y, state.cap_floor_bps(), state.cap_decay_bps())
        .map_err(StrategyError::from)?;
    let now = clock.unix_timestamp;
    state.status = STATUS_OPEN;
    state.set_seed_time(now);
    state.set_seeded_tokens(x);
    state.set_cap_floor(opened.cap_floor);
    state.set_cap_decay_per_day(opened.cap_decay_per_day);
    state.set_sqrt_price(opened.sqrt_price);
    state.set_liquidity(opened.liquidity);
    state.set_pool_tokens(x);
    state.set_pool_sol(y);
    state.set_cap(opened.cap);
    state.set_decay_time(now);
    // The wall guard starts at the opening price, and every clock field at now: the seed's
    // slot is the last that traded, and the seed counts as the last placement, so the lowest
    // close since it is the opening price (`POOL4-50`).
    state.set_reference(opened.sqrt_price);
    state.set_ref_time(now);
    state.set_floor(opened.sqrt_price);
    state.set_floor_time(now);
    state.set_last_slot(clock.slot);
    state.set_last_close(opened.sqrt_price);
    state.set_low_since_placement(opened.sqrt_price);

    emit!(MarketSeeded {
        market_state,
        token_amount: x,
        sol_amount: y,
        sqrt_price: opened.sqrt_price,
        liquidity: opened.liquidity,
        cap: opened.cap,
        cap_floor: opened.cap_floor,
        cap_decay_per_day: opened.cap_decay_per_day,
        seed_time: now,
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A Token-2022 mint initialised with no authorities, padded to 165 bytes, its account
    /// type at 165, then `entries` (type-length-value) after it.
    fn token_2022_mint(entries: &[u8]) -> Vec<u8> {
        let mut data = vec![0; 166];
        data[45] = 1; // is_initialized
        data[165] = 1; // AccountType::Mint
        data.extend_from_slice(entries);
        data
    }

    /// A TransferHook entry (type 14) with `value`.
    fn hook_entry(value: &[u8]) -> Vec<u8> {
        let mut entry = 14u16.to_le_bytes().to_vec();
        entry.extend_from_slice(&(value.len() as u16).to_le_bytes());
        entry.extend_from_slice(value);
        entry
    }

    /// `POOL4-48` as changed by #316: the seed admits a live hook only when it is the
    /// containment hook with the mint's own unlock PDA as its authority, the hook that refuses
    /// the seed's transfer unless the mint is bound to this market and only ever clears
    /// itself; the containment hook with any other authority, or any other hook program, is
    /// refused.
    #[test]
    fn the_seed_admits_only_the_containment_hook_with_the_mints_unlock_pda() {
        let token_2022 = anchor_spl::token_2022::ID.to_bytes();
        let hook = tax_amm::config::CONTAINMENT_HOOK_ID;
        let mint = Pubkey::new_unique();
        let unlock = Pubkey::find_program_address(&[b"unlock", mint.as_ref()], &hook).0;
        let with = |authority: &Pubkey, program: &Pubkey| {
            let mut value = authority.to_bytes().to_vec();
            value.extend_from_slice(program.as_ref());
            check_transfer_hook(&mint, &token_2022, &token_2022_mint(&hook_entry(&value)))
                .map_err(|e| e as u32)
        };
        assert_eq!(with(&unlock, &hook), Ok(()));
        let live = Err(StrategyError::TransferHookLive as u32);
        // Another mint's unlock PDA, or any other authority, is refused.
        let other_unlock =
            Pubkey::find_program_address(&[b"unlock", Pubkey::new_unique().as_ref()], &hook).0;
        assert_eq!(with(&other_unlock, &hook), live);
        assert_eq!(with(&Pubkey::default(), &hook), live);
        // Another hook program with the unlock PDA as its authority is refused.
        assert_eq!(with(&unlock, &Pubkey::new_unique()), live);
    }

    /// Round 2 finding R2-06: the seed reads the transfer hook only from a mint whose
    /// extension entries walk cleanly, so a malformed walk, which finds no entry, is refused
    /// rather than taken for "no hook"; a mint the shared mint rules refuse is refused as
    /// creation refuses it (code review finding 6: `WrongAccount` for a malformed mint,
    /// `MintExtensionNotAllowed` for a refused extension), and `TransferHookLive` names only
    /// a hook that is actually set.
    #[test]
    fn sos_r2_06_a_malformed_extension_walk_is_not_taken_for_no_hook() {
        let token_2022 = anchor_spl::token_2022::ID.to_bytes();
        let mint = Pubkey::new_unique();
        let refusal =
            |data: &[u8]| check_transfer_hook(&mint, &token_2022, data).map_err(|e| e as u32);
        // A cleared hook, and no hook at all, pass.
        assert_eq!(refusal(&token_2022_mint(&hook_entry(&[0; 64]))), Ok(()));
        assert_eq!(refusal(&token_2022_mint(&[])), Ok(()));
        // A live hook is refused as one.
        let mut live = [0; 64];
        live[40] = 7;
        assert_eq!(
            refusal(&token_2022_mint(&hook_entry(&live))),
            Err(StrategyError::TransferHookLive as u32)
        );
        // An entry whose length runs past the account is malformed: refused as a malformed
        // mint, as creation refuses it.
        let mut malformed = 14u16.to_le_bytes().to_vec();
        malformed.extend_from_slice(&200u16.to_le_bytes());
        malformed.extend_from_slice(&[1; 64]);
        assert_eq!(
            refusal(&token_2022_mint(&malformed)),
            Err(StrategyError::WrongAccount as u32)
        );
        // An extension outside the allowlist (PermanentDelegate, 12) is refused as one.
        let mut delegate = 12u16.to_le_bytes().to_vec();
        delegate.extend_from_slice(&32u16.to_le_bytes());
        delegate.extend_from_slice(&[0; 32]);
        assert_eq!(
            refusal(&token_2022_mint(&delegate)),
            Err(StrategyError::MintExtensionNotAllowed as u32)
        );
        // An account of neither token program is refused as the wrong account.
        assert_eq!(
            check_transfer_hook(&mint, &[9; 32], &token_2022_mint(&[])).map_err(|e| e as u32),
            Err(StrategyError::WrongAccount as u32)
        );
    }
}
