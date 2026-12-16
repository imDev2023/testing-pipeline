//! `pipeline_init_market`: the router calls it from `create_market`, which anyone can call,
//! with the creator's creation parameters (docs/spec/pool4-for-solana.md, "Creation
//! parameters" and "Addresses").
//!
//! The creator's own signature never reaches this instruction, so it cannot take tokens
//! from them; the seed comes from `seed`, which the seeder signs directly (usually in the
//! same transaction).

use anchor_lang::prelude::*;
use anchor_spl::token::{spl_token::native_mint, Token};
use anchor_spl::token_interface::{Mint, TokenInterface};
use pipeline_strategy_interface as psi;

use crate::config::MARKET_STATE_SIZE;
use crate::errors::StrategyError;
use crate::events::MarketCreated;
use crate::params::InitParams;
use crate::state::{
    check_recipients_not_own, own_addresses, MarketState, ROUTER_MARKET_LAYOUT_VERSION,
    SEEDED_MARKET_LAYOUT_VERSION, STATUS_CREATED,
};
use crate::vaults::{create_vault, VaultAccounts};

/// The router's four fixed accounts, then this strategy's own, in the order `metadata.json`'s
/// `init` lists them.
#[derive(Accounts)]
pub struct InitMarket<'info> {
    /// The router's market PDA for this market state; checked in the handler.
    pub market_signer: Signer<'info>,
    /// A fresh keypair the creator signs with (`init.market_state` is `new_keypair`).
    #[account(init, payer = payer, space = MARKET_STATE_SIZE)]
    pub market_state: AccountLoader<'info, MarketState>,
    /// A router PDA holding the SOL the creator allowed for setup. Rent comes from it; the
    /// router returns what is left to the creator.
    #[account(mut)]
    pub payer: Signer<'info>,
    pub system_program: Program<'info, System>,
    /// The token, index 0. Its extensions are checked against the allowlist before the
    /// vaults are created.
    #[account(
        mint::token_program = token_program,
        constraint = !is_wrapped_sol(&token_mint.key()) @ StrategyError::SameMint,
    )]
    pub token_mint: Box<InterfaceAccount<'info, Mint>>,
    /// Wrapped SOL, index 1.
    #[account(address = native_mint::ID @ StrategyError::WrongAccount, mint::token_program = sol_token_program)]
    pub wsol_mint: Box<InterfaceAccount<'info, Mint>>,
    /// CHECK: the PDA `["authority", market_state]`, which owns both vaults and signs every
    /// transfer and burn out of them; it holds nothing itself.
    #[account(seeds = [b"authority", market_state.key().as_ref()], bump)]
    pub vault_authority: UncheckedAccount<'info>,
    /// CHECK: the token vault, the PDA `["vault", market_state, token_mint]`; created by the
    /// handler once the parameters and the mint rules have been checked (`vaults.rs`).
    #[account(mut, seeds = [b"vault", market_state.key().as_ref(), token_mint.key().as_ref()], bump)]
    pub token_vault: UncheckedAccount<'info>,
    /// CHECK: the SOL vault, the PDA `["vault", market_state, wsol_mint]`; created like the
    /// token vault.
    #[account(mut, seeds = [b"vault", market_state.key().as_ref(), wsol_mint.key().as_ref()], bump)]
    pub sol_vault: UncheckedAccount<'info>,
    /// The token's program, SPL Token or Token-2022.
    pub token_program: Interface<'info, TokenInterface>,
    /// SPL Token, wrapped SOL's program.
    pub sol_token_program: Program<'info, Token>,
}

pub fn handle_init_market(ctx: Context<InitMarket>, data: Vec<u8>) -> Result<()> {
    let params = InitParams::decode(&data)?;
    let accounts = &ctx.accounts;
    let market_state = accounts.market_state.key();
    let new_market = NewMarket {
        market_state,
        market_signer: pipeline_market_signer(&market_state),
        payer: accounts.payer.to_account_info(),
        system_program: accounts.system_program.to_account_info(),
        token_mint: accounts.token_mint.to_account_info(),
        wsol_mint: accounts.wsol_mint.to_account_info(),
        vault_authority: accounts.vault_authority.to_account_info(),
        token_vault: accounts.token_vault.to_account_info(),
        sol_vault: accounts.sol_vault.to_account_info(),
        token_program: accounts.token_program.to_account_info(),
        sol_token_program: accounts.sol_token_program.to_account_info(),
        bumps: MarketBumps {
            authority: ctx.bumps.vault_authority,
            token_vault: ctx.bumps.token_vault,
            sol_vault: ctx.bumps.sol_vault,
        },
        // A keypair market state can't sign, so the vault authority holds the vaults.
        vault_holder: accounts.vault_authority.to_account_info(),
        state_bump: None,
    };
    new_market.check(&params)?;

    // Remember which router market may call `pipeline_swap` on this market (Pipeline's
    // rule 4). Only the router can sign as this PDA.
    require_keys_eq!(
        accounts.market_signer.key(),
        new_market.market_signer,
        StrategyError::NotPipeline
    );

    new_market.create_vaults()?;
    let mut state = accounts.market_state.load_init()?;
    new_market.record(&mut state, &params, &Clock::get()?);
    Ok(())
}

/// The bumps of a new market's PDAs.
pub struct MarketBumps {
    pub authority: u8,
    pub token_vault: u8,
    pub sol_vault: u8,
}

/// A market being created, through the router (`pipeline_init_market`) or by another
/// program (`pipeline_seed_liquidity`): both run exactly this code, so a seeded market is
/// held to every creation rule and mint rule a created one is, and is recorded the same way.
/// Each instruction's own constraints check the accounts first.
pub struct NewMarket<'info> {
    pub market_state: Pubkey,
    /// The router's market PDA for `market_state` ([`pipeline_market_signer`]), derived
    /// once by the caller.
    pub market_signer: Pubkey,
    pub payer: AccountInfo<'info>,
    pub system_program: AccountInfo<'info>,
    pub token_mint: AccountInfo<'info>,
    pub wsol_mint: AccountInfo<'info>,
    pub vault_authority: AccountInfo<'info>,
    pub token_vault: AccountInfo<'info>,
    pub sol_vault: AccountInfo<'info>,
    pub token_program: AccountInfo<'info>,
    pub sol_token_program: AccountInfo<'info>,
    pub bumps: MarketBumps,
    /// Who owns both vaults: the vault authority, or for a market a launchpad seeds, the
    /// market state itself ([`MarketState::vaults_held_by_state`]).
    pub vault_holder: AccountInfo<'info>,
    /// The market state's own PDA bump when it holds the vaults; `None` when the vault
    /// authority does.
    pub state_bump: Option<u8>,
}

impl NewMarket<'_> {
    /// Every creation rule (`InitParams::validate`), no recipient among the market's own
    /// addresses ([`NewMarket::check_recipients`]), then the suite's mint rules.
    pub fn check(&self, params: &InitParams) -> Result<()> {
        params.validate()?;
        self.check_recipients(params)?;
        check_token_mint(&self.token_mint)
    }

    /// Refuses a recipient that is one of the market's own addresses, as a handover does
    /// (`POOL4-52`, `POOL4-78`): no key signs for a token account any of them owns, so a payout
    /// there would be stranded. The rewards recipient may be the market's stake pool.
    pub fn check_recipients(&self, params: &InitParams) -> Result<()> {
        let own = own_addresses(
            &self.market_state,
            self.vault_authority.key,
            [self.token_vault.key, self.sol_vault.key],
            &self.market_signer,
            [self.token_mint.key, self.wsol_mint.key],
        );
        check_recipients_not_own(&params.fee_recipient, &params.rewards_recipient, &own, true)
    }

    /// Both vaults, owned by [`NewMarket::vault_holder`], idempotently; call it once the
    /// token is known to be acceptable.
    pub fn create_vaults(&self) -> Result<()> {
        let market_state_seed = self.market_state.to_bytes();
        for (vault, mint, token_program, bump) in [
            (
                &self.token_vault,
                &self.token_mint,
                &self.token_program,
                self.bumps.token_vault,
            ),
            (
                &self.sol_vault,
                &self.wsol_mint,
                &self.sol_token_program,
                self.bumps.sol_vault,
            ),
        ] {
            let mint_seed = mint.key.to_bytes();
            create_vault(
                VaultAccounts {
                    payer: &self.payer,
                    vault,
                    mint,
                    authority: &self.vault_holder,
                    token_program,
                    system_program: &self.system_program,
                },
                &[b"vault", &market_state_seed, &mint_seed, &[bump]],
            )?;
        }
        Ok(())
    }

    /// Writes the new market state, created and waiting for its seed, with the router's
    /// market PDA as the only signer `pipeline_swap` accepts, and emits `MarketCreated`.
    pub fn record(&self, state: &mut MarketState, params: &InitParams, clock: &Clock) {
        state.layout_version = match self.state_bump {
            Some(_) => SEEDED_MARKET_LAYOUT_VERSION,
            None => ROUTER_MARKET_LAYOUT_VERSION,
        };
        state.vaults_held_by_state = self.state_bump.is_some().into();
        state.state_bump = self.state_bump.unwrap_or(0);
        state.status = STATUS_CREATED;
        state.authority_bump = self.bumps.authority;
        state.token_vault_bump = self.bumps.token_vault;
        state.sol_vault_bump = self.bumps.sol_vault;
        state.market_signer = self.market_signer;
        state.token_mint = self.token_mint.key();
        state.wsol_mint = self.wsol_mint.key();
        state.token_vault = self.token_vault.key();
        state.sol_vault = self.sol_vault.key();
        state.seeder = params.seeder;
        state.set_creation_slot(clock.slot);
        state.set_creation_time(clock.unix_timestamp);
        state.set_fee_bps(params.fee_bps);
        state.set_wall_split_bps(params.wall_split_bps);
        state.set_reward_share_bps(params.reward_share_bps);
        state.fee_recipient = params.fee_recipient;
        state.rewards_recipient = params.rewards_recipient;
        state.set_cap_floor_bps(params.cap_floor_bps);
        state.set_cap_decay_bps(params.cap_decay_bps);

        emit!(MarketCreated {
            market_state: self.market_state,
            token_mint: state.token_mint,
            params: params.clone(),
            creation_slot: clock.slot,
            creation_time: clock.unix_timestamp,
        });
    }
}

/// The router's market PDA for a market state of this program: `["market", program,
/// market_state]` under the Pipeline program.
pub fn pipeline_market_signer(market_state: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(
        &[
            psi::seeds::MARKET,
            crate::ID.as_ref(),
            market_state.as_ref(),
        ],
        &Pubkey::new_from_array(psi::PIPELINE_PROGRAM_ID),
    )
    .0
}

/// Whether `mint` is wrapped SOL, SPL Token's or Token-2022's: either would pair SOL with
/// SOL.
pub(crate) fn is_wrapped_sol(mint: &Pubkey) -> bool {
    *mint == native_mint::ID || *mint == anchor_spl::token_2022::spl_token_2022::native_mint::ID
}

/// The suite's mint rules (the shared `mint-rules` crate, `POOL4-17`): a Token-2022 token
/// may carry only the allowlisted extensions, and every other one is refused, including any
/// this program does not recognise. The buy wall AMM's stricter rule, that the mint and
/// freeze authorities are removed, is checked at the seed.
pub(crate) fn check_token_mint(mint: &AccountInfo) -> Result<()> {
    let data = mint.try_borrow_data()?;
    mint_rules::check_mint(&mint.owner.to_bytes(), &data).map_err(|refusal| {
        if let mint_rules::MintRefusal::ExtensionNotAllowed(extension) = refusal {
            msg!("Mint {} carries refused extension {}", mint.key, extension);
        }
        error!(mint_refusal_error(refusal))
    })
}

/// The error a refusal of the shared mint rules is reported as, at creation and at the seed:
/// `MintExtensionNotAllowed` for a refused extension, `WrongAccount` for an account that is
/// not a mint of either token program (Anchor has already checked it is a mint of the token
/// program passed, so only a malformed one gets here).
pub(crate) fn mint_refusal_error(refusal: mint_rules::MintRefusal) -> StrategyError {
    match refusal {
        mint_rules::MintRefusal::ExtensionNotAllowed(_) => StrategyError::MintExtensionNotAllowed,
        mint_rules::MintRefusal::NotATokenProgram | mint_rules::MintRefusal::NotAMint => {
            StrategyError::WrongAccount
        }
    }
}
