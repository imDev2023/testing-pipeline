//! `pipeline_init_market`: creates a market. The router calls it from `create_market`, which
//! anyone can call. The creator's own signature never reaches it, so it can't take tokens
//! from them; liquidity comes from `seed`, which the seeder signs directly.

use anchor_lang::prelude::*;
use anchor_lang::system_program;
use anchor_spl::token_2022::{self, GetAccountDataSize, InitializeAccount3};
use anchor_spl::token_interface::TokenInterface;

use crate::errors::StrategyError;
use crate::rules;
use crate::state::{InitParams, Market, AUTHORITY_SEED, VAULT_SEED};
use crate::token::check_mint;

/// The router's four fixed accounts, then this program's own, in this order, which a market
/// creator's `create_market` passes after the router's.
#[derive(Accounts)]
pub struct InitMarket<'info> {
    /// The router's market PDA for this market state.
    pub market_signer: Signer<'info>,
    /// A fresh keypair the creator generated, which signs. The router passes its signature on
    /// only while the account is empty and unfunded, so nobody can occupy a market's address
    /// first.
    #[account(init, payer = payer, space = Market::SPACE)]
    pub market_state: Account<'info, Market>,
    /// A router PDA holding the SOL the creator allowed for setup. Rent comes from it; the
    /// router returns what is left to the creator.
    #[account(mut)]
    pub payer: Signer<'info>,
    pub system_program: Program<'info, System>,
    /// CHECK: checked against the mint rules by the handler, before any vault exists.
    pub mint_0: UncheckedAccount<'info>,
    /// CHECK: checked against the mint rules by the handler, before any vault exists.
    pub mint_1: UncheckedAccount<'info>,
    /// CHECK: the vault authority PDA, which owns both vaults; it holds no data.
    #[account(seeds = [AUTHORITY_SEED, market_state.key().as_ref()], bump)]
    pub authority: UncheckedAccount<'info>,
    /// CHECK: the vault PDA for mint 0, created by the handler.
    #[account(mut, seeds = [VAULT_SEED, market_state.key().as_ref(), mint_0.key().as_ref()], bump)]
    pub vault_0: UncheckedAccount<'info>,
    /// CHECK: the vault PDA for mint 1, created by the handler.
    #[account(mut, seeds = [VAULT_SEED, market_state.key().as_ref(), mint_1.key().as_ref()], bump)]
    pub vault_1: UncheckedAccount<'info>,
    pub token_program_0: Interface<'info, TokenInterface>,
    pub token_program_1: Interface<'info, TokenInterface>,
}

pub fn init_market(ctx: Context<InitMarket>, data: Vec<u8>) -> Result<()> {
    let params = InitParams::try_from_slice(&data).map_err(|_| StrategyError::BadInitData)?;
    let now = Clock::get()?.unix_timestamp;
    rules::check_params(&params, now)?;

    // Only the router can sign as this market state's market PDA, so only a router market can
    // create it, and only that market may ever swap it.
    let market_state = ctx.accounts.market_state.key();
    let market_signer = crate::pipeline_market_signer(&market_state);
    require_keys_eq!(
        ctx.accounts.market_signer.key(),
        market_signer,
        StrategyError::NotPipeline
    );

    let accounts = &ctx.accounts;
    let mints = [&accounts.mint_0, &accounts.mint_1];
    let token_programs = [&accounts.token_program_0, &accounts.token_program_1];
    let vaults = [&accounts.vault_0, &accounts.vault_1];
    let vault_bumps = [ctx.bumps.vault_0, ctx.bumps.vault_1];
    require_keys_neq!(mints[0].key(), mints[1].key(), StrategyError::BadInitData);
    // The token is what the rules gate buying and what is launched; a quote mint there would
    // turn the rules around, gating trades of the money everyone holds.
    require!(
        !crate::config::QUOTE_MINTS.contains(&mints[params.token_index as usize].key()),
        StrategyError::BadInitData
    );
    for side in 0..2 {
        require_keys_eq!(
            *mints[side].owner,
            token_programs[side].key(),
            StrategyError::MintNotAllowed
        );
        check_mint(&mints[side].to_account_info())?;
    }
    for side in 0..2 {
        let bump = [vault_bumps[side]];
        let seeds: &[&[u8]] = &[
            VAULT_SEED,
            market_state.as_ref(),
            mints[side].key.as_ref(),
            &bump,
        ];
        create_vault(
            &accounts.payer,
            &accounts.system_program,
            vaults[side],
            mints[side],
            &accounts.authority,
            token_programs[side],
            seeds,
        )?;
    }

    let mints = [mints[0].key(), mints[1].key()];
    let vaults = [vaults[0].key(), vaults[1].key()];
    let token_programs = [token_programs[0].key(), token_programs[1].key()];
    let market = &mut ctx.accounts.market_state;
    market.mints = mints;
    market.vaults = vaults;
    market.token_programs = token_programs;
    market.reserves = [0, 0];
    market.params = params;
    market.market_signer = market_signer;
    market.authority_bump = ctx.bumps.authority;
    market.seeded = false;
    market.seeded_at = 0;
    market.created_at = now;
    Ok(())
}

/// Creates a vault: a token account of `mint` at its PDA, owned by the vault authority,
/// sized by the token program for the mint's extensions. Lamports someone sent to the
/// address beforehand don't block it. From the tax AMM.
fn create_vault<'info>(
    payer: &Signer<'info>,
    system_program: &Program<'info, System>,
    vault: &UncheckedAccount<'info>,
    mint: &UncheckedAccount<'info>,
    authority: &UncheckedAccount<'info>,
    token_program: &Interface<'info, TokenInterface>,
    seeds: &[&[u8]],
) -> Result<()> {
    let space = token_2022::get_account_data_size(
        CpiContext::new(
            token_program.key(),
            GetAccountDataSize {
                mint: mint.to_account_info(),
            },
        ),
        &[],
    )?;
    create_pda_account(
        payer,
        system_program,
        vault,
        space,
        &token_program.key(),
        seeds,
    )?;
    token_2022::initialize_account3(CpiContext::new(
        token_program.key(),
        InitializeAccount3 {
            account: vault.to_account_info(),
            mint: mint.to_account_info(),
            authority: authority.to_account_info(),
        },
    ))
}

/// Creates an account at a PDA of this program, owned by `owner`, as Anchor's `init` does:
/// `create_account` when it holds nothing, otherwise topping it up to rent exemption and
/// allocating and assigning it, so a pre-funded address can't block creation.
fn create_pda_account<'info>(
    payer: &Signer<'info>,
    system_program: &Program<'info, System>,
    account: &UncheckedAccount<'info>,
    space: u64,
    owner: &Pubkey,
    seeds: &[&[u8]],
) -> Result<()> {
    let rent = Rent::get()?.minimum_balance(space as usize);
    let signer_seeds = &[seeds];
    let program = system_program.key();
    let lamports = account.lamports();
    if lamports == 0 {
        return system_program::create_account(
            CpiContext::new_with_signer(
                program,
                system_program::CreateAccount {
                    from: payer.to_account_info(),
                    to: account.to_account_info(),
                },
                signer_seeds,
            ),
            rent,
            space,
            owner,
        );
    }
    let top_up = rent.saturating_sub(lamports);
    if top_up > 0 {
        system_program::transfer(
            CpiContext::new(
                program,
                system_program::Transfer {
                    from: payer.to_account_info(),
                    to: account.to_account_info(),
                },
            ),
            top_up,
        )?;
    }
    system_program::allocate(
        CpiContext::new_with_signer(
            program,
            system_program::Allocate {
                account_to_allocate: account.to_account_info(),
            },
            signer_seeds,
        ),
        space,
    )?;
    system_program::assign(
        CpiContext::new_with_signer(
            program,
            system_program::Assign {
                account_to_assign: account.to_account_info(),
            },
            signer_seeds,
        ),
        owner,
    )
}
