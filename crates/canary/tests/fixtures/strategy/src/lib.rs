//! A Pipeline strategy for Canary's tests: a two-mint constant-product market with no fee,
//! whose behaviour is chosen once, when the market is created, by [`InitParams::mode`].
//!
//! - [`FAIR`]: every trader is treated alike, at every time.
//! - [`INSIDER_PAID_MORE`] and [`INSIDER_PAID_LESS`]: the wallet named at creation gets a
//!   tenth more or a tenth less output than anyone else, in quotes and swaps alike.
//! - [`LAUNCH_TAX`]: buys of the second mint are taxed by the time since the market was
//!   created: 99% in the first 10 seconds, 50% until 1 minute, 10% until 10 minutes, then
//!   nothing, like a sniper tax.
//! - [`CLOSES`]: every trade is refused once two days have passed since creation.
//! - [`VIRTUAL_RESERVE`]: the first mint's reserve is priced with [`VIRTUAL_RESERVE_A`] added,
//!   as a launch on a virtual quote reserve is, and no trade pays out more of a mint than its
//!   vault really holds.
//! - [`VIRTUAL_RESERVE_UNCAPPED`]: priced as [`VIRTUAL_RESERVE`], but its quote does not cap
//!   the payout at what the output vault really holds, so it quotes sales its swap cannot
//!   pay (the router's transfer out of the vault then fails).
//! - [`AUTHORITY`]: the wallet named at creation is the market's authority, which can set a
//!   fee on every output up to [`MAX_FEE_BPS`] (taking effect [`FEE_DELAY_SLOTS`] slots
//!   later, as the tax AMM's rate changes do), pause trading, and hand its fee recipient to
//!   another key; `poke` is an instruction anyone may call. These instructions dispatch on
//!   Anchor's discriminators and `idl.json` describes them in Anchor's IDL format, for
//!   `authority_acts`.
//! - [`MIN_TRADE`]: every trade sending in less than [`MIN_TRADE_INPUT`] base units is refused,
//!   so the smallest sizes are refused while a larger trade is taken.
//! - [`DECAYING`]: the second mint's reserve is priced at `1 + seconds / DECAY_SECONDS` times
//!   what its vault holds, the seconds counted since creation, so its price moves with every
//!   second of the clock: a quote is true for its second only, and a holding of it is worth less
//!   the longer it is held, as a Counterflow pool with rent prices its BEAR.
//! - [`CLOSED_PANICS_LARGE`]: every trade is refused as closed, but an input above
//!   [`PANIC_ABOVE`] base units panics first, as a strategy that does its maths before it
//!   checks its status overflows on an amount nobody could send; for such an input its account
//!   resolution also asks for the Instructions sysvar, as a strategy may only for trades too
//!   large for what it holds.
//! - [`SYNCS_OUTPUT`]: priced and paid as [`FAIR`], then, when the output is wrapped SOL, the
//!   swap calls `SyncNative` on the trader's output account, so lamports already sitting there
//!   unsynced become tokens during the swap, as the hostile strategy of Pipeline 0.8's audit
//!   did; the router counts the smaller of the account's token and lamport increases.
//!
//! Written for these tests from Pipeline's Apache-2.0 strategy interface; nothing in it comes
//! from Pipeline's own programs.

use borsh::{BorshDeserialize, BorshSerialize};
use pipeline_strategy_interface::{self as psi, discriminator, trade_accounts as ix, TradeMode};
use solana_program::{
    account_info::AccountInfo,
    clock::Clock,
    entrypoint,
    entrypoint::ProgramResult,
    instruction::{AccountMeta, Instruction},
    msg,
    program::{invoke_signed, set_return_data},
    program_error::ProgramError,
    pubkey::Pubkey,
    rent::Rent,
    sysvar::Sysvar,
};

pub const FAIR: u8 = 0;
pub const INSIDER_PAID_MORE: u8 = 1;
pub const INSIDER_PAID_LESS: u8 = 2;
pub const LAUNCH_TAX: u8 = 3;
pub const CLOSES: u8 = 4;
pub const VIRTUAL_RESERVE: u8 = 5;
pub const VIRTUAL_RESERVE_UNCAPPED: u8 = 6;
pub const AUTHORITY: u8 = 7;
pub const MIN_TRADE: u8 = 8;
pub const DECAYING: u8 = 9;
pub const CLOSED_PANICS_LARGE: u8 = 10;
pub const SYNCS_OUTPUT: u8 = 11;

/// Wrapped SOL's mint, `So11111111111111111111111111111111111111112`.
const NATIVE_MINT: Pubkey = solana_program::pubkey!("So11111111111111111111111111111111111111112");

/// [`CLOSED_PANICS_LARGE`] panics on an input above this many base units.
pub const PANIC_ABOVE: u64 = 1_000_000_000_000_000;

/// [`MIN_TRADE`]'s least input, in base units: 1 SOL in lamports.
pub const MIN_TRADE_INPUT: u64 = 1_000_000_000;
/// [`DECAYING`]'s pace: after this many seconds the second mint's reserve is priced at twice
/// what its vault holds (about 11.6 days).
pub const DECAY_SECONDS: u64 = 1_000_000;

/// The highest fee [`AUTHORITY`]'s authority can set, in basis points.
pub const MAX_FEE_BPS: u16 = 2_000;
/// Slots a new fee waits before it applies.
pub const FEE_DELAY_SLOTS: u64 = 300;

/// Anchor's discriminators: `sha256("global:<name>")[..8]` and `sha256("account:FixtureState")[..8]`.
const SET_FEE: [u8; 8] = [18, 154, 24, 18, 237, 214, 19, 80];
const SET_PAUSED: [u8; 8] = [91, 60, 125, 192, 176, 225, 166, 218];
const SET_RECIPIENT: [u8; 8] = [133, 1, 115, 69, 206, 190, 17, 18];
const POKE: [u8; 8] = [46, 24, 16, 107, 212, 9, 17, 5];
pub const STATE_DISCRIMINATOR: [u8; 8] = [149, 235, 119, 76, 110, 243, 95, 126];

/// Every instruction's discriminator, and the state's, read from memory when dispatching, as
/// an Anchor program compares constant slices, so they sit side by side in the program's
/// bytes, where `authority_acts` checks an IDL against them.
static DISCRIMINATORS: [[u8; 8]; 10] = [
    discriminator::INIT_MARKET,
    discriminator::MARKET_INFO,
    discriminator::RESOLVE_ACCOUNTS,
    discriminator::QUOTE,
    discriminator::SWAP,
    SET_FEE,
    SET_PAUSED,
    SET_RECIPIENT,
    POKE,
    STATE_DISCRIMINATOR,
];

/// The discriminator `tag` names, from [`DISCRIMINATORS`].
fn dispatched(tag: &[u8]) -> Option<[u8; 8]> {
    core::hint::black_box(&DISCRIMINATORS)
        .iter()
        .find(|d| d.as_slice() == tag)
        .copied()
}

/// [`VIRTUAL_RESERVE`]'s virtual reserve of the first mint: 30 SOL, the containment launch's
/// default (`docs/spec/containment-hook.md`).
pub const VIRTUAL_RESERVE_A: u64 = 30_000_000_000;

/// The launch tax: until each number of seconds after creation, this many basis points.
const LAUNCH_TAX_BPS: [(i64, u64); 3] = [(10, 9_900), (60, 5_000), (600, 1_000)];
/// [`CLOSES`] refuses trades after this many seconds.
const CLOSES_AFTER: i64 = 2 * 24 * 60 * 60;

/// Errors, as custom program errors.
const TRADING_CLOSED: u32 = 1;
const EMPTY_POOL: u32 = 2;
const WRONG_STATE: u32 = 3;
const INSUFFICIENT_LIQUIDITY: u32 = 4;
const NOT_AUTHORITY: u32 = 5;
const FEE_TOO_HIGH: u32 = 6;
const PAUSED: u32 = 7;
const TRADE_TOO_SMALL: u32 = 8;

/// The init data a market is created with, inside `pipeline_init_market`'s byte vector.
#[derive(BorshSerialize, BorshDeserialize, Clone, Debug)]
pub struct InitParams {
    pub mode: u8,
    /// The one wallet [`INSIDER_PAID_MORE`] and [`INSIDER_PAID_LESS`] treat differently.
    pub insider: [u8; 32],
}

/// The market state, at the state PDA `["state", mint_a, mint_b, [mode]]`.
#[derive(BorshSerialize, BorshDeserialize, Clone, Debug)]
pub struct State {
    pub discriminator: [u8; 8],
    pub mints: [[u8; 32]; 2],
    pub vaults: [[u8; 32]; 2],
    pub mode: u8,
    pub insider: [u8; 32],
    pub created_at: i64,
    pub bump: u8,
    /// [`AUTHORITY`]'s authority; the all-zero key in every other mode.
    pub authority: [u8; 32],
    pub fee_bps: u16,
    pub pending_fee_bps: u16,
    /// The slot from which `pending_fee_bps` applies; 0 when none is pending.
    pub pending_from_slot: u64,
    pub paused: bool,
    pub fee_recipient: [u8; 32],
}

const STATE_LEN: usize = 8 + 32 * 4 + 1 + 32 + 8 + 1 + 32 + 2 + 2 + 8 + 1 + 32;

pub fn state_address(program_id: &Pubkey, mint_a: &Pubkey, mint_b: &Pubkey, mode: u8) -> Pubkey {
    Pubkey::find_program_address(
        &[b"state", mint_a.as_ref(), mint_b.as_ref(), &[mode]],
        program_id,
    )
    .0
}

entrypoint!(process_instruction);

pub fn process_instruction(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    data: &[u8],
) -> ProgramResult {
    let (tag, rest) = data
        .split_at_checked(8)
        .ok_or(ProgramError::InvalidInstructionData)?;
    match dispatched(tag).ok_or(ProgramError::InvalidInstructionData)? {
        discriminator::INIT_MARKET => init_market(program_id, accounts, rest),
        discriminator::MARKET_INFO => {
            let state = load(program_id, accounts.first())?;
            let info = psi::MarketInfo {
                mints: state.mints.to_vec(),
                vaults: state.vaults.to_vec(),
                supports_exact_out: false,
            };
            set_return_data(&borsh::to_vec(&info).unwrap());
            Ok(())
        }
        discriminator::RESOLVE_ACCOUNTS => {
            let request: psi::ResolveRequest = decode(rest)?;
            let state = load(program_id, accounts.get(ix::MARKET_STATE))?;
            let output = *state
                .vaults
                .get(request.trade.output_index as usize)
                .ok_or(ProgramError::InvalidArgument)?;
            let mut accounts = vec![psi::AccountRef {
                address: output,
                writable: true,
            }];
            if state.mode == CLOSED_PANICS_LARGE && request.trade.amount > PANIC_ABOVE {
                accounts.push(psi::AccountRef {
                    address: solana_program::sysvar::instructions::ID.to_bytes(),
                    writable: false,
                });
            }
            let result = psi::ResolveResult {
                accounts,
                complete: true,
            };
            set_return_data(&borsh::to_vec(&result).unwrap());
            Ok(())
        }
        discriminator::QUOTE => {
            let request: psi::TradeRequest = decode(rest)?;
            let state = load(program_id, accounts.get(ix::MARKET_STATE))?;
            let input_vault = accounts.get(ix::INPUT_VAULT).ok_or(missing())?;
            let output_vault = accounts.get(ix::LEN).ok_or(missing())?;
            let trader = request.trader.map(Pubkey::new_from_array);
            let out = output_for(
                &state,
                &request,
                trader.as_ref(),
                balance(input_vault)?,
                balance(output_vault)?,
                request.amount,
            )?;
            let quote = psi::QuoteResult {
                amount_in: request.amount,
                amount_out: out,
            };
            set_return_data(&borsh::to_vec(&quote).unwrap());
            Ok(())
        }
        discriminator::SWAP => swap(program_id, accounts, decode(rest)?),
        SET_FEE => authority_action(program_id, accounts, |state| {
            let fee_bps: u16 = decode(rest)?;
            if fee_bps > MAX_FEE_BPS {
                msg!("the fee is above its cap");
                return Err(ProgramError::Custom(FEE_TOO_HIGH));
            }
            let slot = Clock::get()?.slot;
            if fee_bps == effective_fee(state, slot) {
                state.pending_from_slot = 0;
            } else {
                state.pending_fee_bps = fee_bps;
                state.pending_from_slot = slot + FEE_DELAY_SLOTS;
            }
            Ok(())
        }),
        SET_PAUSED => authority_action(program_id, accounts, |state| {
            state.paused = decode(rest)?;
            Ok(())
        }),
        SET_RECIPIENT => authority_action(program_id, accounts, |state| {
            let new: [u8; 32] = decode(rest)?;
            state.fee_recipient = new;
            Ok(())
        }),
        POKE => {
            let [caller, state, ..] = accounts else {
                return Err(missing());
            };
            if !caller.is_signer {
                return Err(ProgramError::MissingRequiredSignature);
            }
            load(program_id, Some(state)).map(|_| ())
        }
        _ => Err(ProgramError::InvalidInstructionData),
    }
}

/// Accounts: authority (s), state (w). Runs `change` on the state when the signer is the
/// market's authority, which only [`AUTHORITY`] markets have.
fn authority_action(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    change: impl FnOnce(&mut State) -> ProgramResult,
) -> ProgramResult {
    let [authority, state_info, ..] = accounts else {
        return Err(missing());
    };
    let mut state = load(program_id, Some(state_info))?;
    if !authority.is_signer
        || state.authority == [0; 32]
        || authority.key.to_bytes() != state.authority
    {
        msg!("the signer is not the market's authority");
        return Err(ProgramError::Custom(NOT_AUTHORITY));
    }
    change(&mut state)?;
    state.serialize(&mut &mut state_info.try_borrow_mut_data()?[..])?;
    Ok(())
}

/// The fee in force at `slot`.
fn effective_fee(state: &State, slot: u64) -> u16 {
    if state.pending_from_slot != 0 && slot >= state.pending_from_slot {
        state.pending_fee_bps
    } else {
        state.fee_bps
    }
}

fn missing() -> ProgramError {
    ProgramError::NotEnoughAccountKeys
}

fn decode<T: BorshDeserialize>(data: &[u8]) -> Result<T, ProgramError> {
    T::try_from_slice(data).map_err(|_| ProgramError::InvalidInstructionData)
}

fn load(program_id: &Pubkey, account: Option<&AccountInfo>) -> Result<State, ProgramError> {
    let account = account.ok_or(missing())?;
    if account.owner != program_id {
        return Err(ProgramError::Custom(WRONG_STATE));
    }
    let data = account.try_borrow_data()?;
    let state =
        State::deserialize(&mut &data[..]).map_err(|_| ProgramError::Custom(WRONG_STATE))?;
    if dispatched(&state.discriminator) != Some(STATE_DISCRIMINATOR) {
        return Err(ProgramError::Custom(WRONG_STATE));
    }
    Ok(state)
}

/// A token account's balance.
fn balance(account: &AccountInfo) -> Result<u64, ProgramError> {
    let data = account.try_borrow_data()?;
    let bytes = data.get(64..72).ok_or(ProgramError::InvalidAccountData)?;
    Ok(u64::from_le_bytes(bytes.try_into().unwrap()))
}

/// The output of `amount` arriving in a pool holding `reserve_in` and `reserve_out`, after
/// the market's mode has had its say.
fn output_for(
    state: &State,
    request: &psi::TradeRequest,
    trader: Option<&Pubkey>,
    reserve_in: u64,
    reserve_out: u64,
    amount: u64,
) -> Result<u64, ProgramError> {
    if request.mode != TradeMode::ExactIn {
        return Err(ProgramError::InvalidArgument);
    }
    let clock = Clock::get()?;
    if state.paused {
        msg!("trading is paused");
        return Err(ProgramError::Custom(PAUSED));
    }
    let now = clock.unix_timestamp;
    let elapsed = now.saturating_sub(state.created_at);
    if state.mode == CLOSES && elapsed > CLOSES_AFTER {
        msg!("trading has closed");
        return Err(ProgramError::Custom(TRADING_CLOSED));
    }
    if state.mode == CLOSED_PANICS_LARGE {
        assert!(amount <= PANIC_ABOVE, "the amount overflows the pricing");
        msg!("trading has closed");
        return Err(ProgramError::Custom(TRADING_CLOSED));
    }
    if state.mode == MIN_TRADE && amount < MIN_TRADE_INPUT {
        msg!("the trade is below the market's minimum");
        return Err(ProgramError::Custom(TRADE_TOO_SMALL));
    }
    let virtual_of = |index: u8| {
        if matches!(state.mode, VIRTUAL_RESERVE | VIRTUAL_RESERVE_UNCAPPED) && index == 0 {
            VIRTUAL_RESERVE_A
        } else {
            0
        }
    };
    let priced = |reserve: u64, index: u8| -> u64 {
        let reserve = reserve + virtual_of(index);
        if state.mode == DECAYING && index == 1 {
            let seconds = elapsed.max(0) as u128;
            (reserve as u128 * (DECAY_SECONDS as u128 + seconds) / DECAY_SECONDS as u128)
                .min(u64::MAX as u128) as u64
        } else {
            reserve
        }
    };
    let priced_in = priced(reserve_in, request.input_index);
    let priced_out = priced(reserve_out, request.output_index);
    if priced_in == 0 || priced_out == 0 {
        return Err(ProgramError::Custom(EMPTY_POOL));
    }
    let mut out =
        (amount as u128 * priced_out as u128 / (priced_in as u128 + amount as u128)) as u64;
    if out > reserve_out && state.mode != VIRTUAL_RESERVE_UNCAPPED {
        msg!("the trade would pay out more than the vault holds");
        return Err(ProgramError::Custom(INSUFFICIENT_LIQUIDITY));
    }
    let insider = trader.is_some_and(|t| t.to_bytes() == state.insider);
    match state.mode {
        INSIDER_PAID_MORE if insider => out = (out + out / 10).min(reserve_out - 1),
        INSIDER_PAID_LESS if insider => out -= out / 10,
        LAUNCH_TAX if request.output_index == 1 => {
            if let Some((_, bps)) = LAUNCH_TAX_BPS.iter().find(|(until, _)| elapsed < *until) {
                out -= (out as u128 * *bps as u128 / 10_000) as u64;
            }
        }
        _ => {}
    }
    let fee = effective_fee(state, clock.slot) as u128;
    out -= (out as u128 * fee / 10_000) as u64;
    Ok(out)
}

/// Accounts: market signer, state (w), payer (s, w), system program, mint_a, mint_b,
/// vault_a, vault_b (token accounts the state PDA owns).
fn init_market(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let [_signer, state, payer, system_program, mint_a, mint_b, vault_a, vault_b, ..] = accounts
    else {
        return Err(missing());
    };
    // The router passes the creator's init data as a Borsh byte vector.
    let init: Vec<u8> = decode(data)?;
    let params: InitParams = decode(&init)?;
    let seeds: &[&[u8]] = &[
        b"state",
        mint_a.key.as_ref(),
        mint_b.key.as_ref(),
        &[params.mode],
    ];
    let (expected, bump) = Pubkey::find_program_address(seeds, program_id);
    if expected != *state.key {
        return Err(ProgramError::InvalidSeeds);
    }
    let lamports = Rent::get()?.minimum_balance(STATE_LEN);
    let mut create = 0u32.to_le_bytes().to_vec();
    create.extend_from_slice(&lamports.to_le_bytes());
    create.extend_from_slice(&(STATE_LEN as u64).to_le_bytes());
    create.extend_from_slice(program_id.as_ref());
    invoke_signed(
        &Instruction {
            program_id: *system_program.key,
            accounts: vec![
                AccountMeta::new(*payer.key, true),
                AccountMeta::new(*state.key, true),
            ],
            data: create,
        },
        &[payer.clone(), state.clone(), system_program.clone()],
        &[&[
            b"state",
            mint_a.key.as_ref(),
            mint_b.key.as_ref(),
            &[params.mode],
            &[bump],
        ]],
    )?;
    let record = State {
        discriminator: STATE_DISCRIMINATOR,
        mints: [mint_a.key.to_bytes(), mint_b.key.to_bytes()],
        vaults: [vault_a.key.to_bytes(), vault_b.key.to_bytes()],
        mode: params.mode,
        insider: params.insider,
        created_at: Clock::get()?.unix_timestamp,
        bump,
        authority: if params.mode == AUTHORITY {
            params.insider
        } else {
            [0; 32]
        },
        fee_bps: 0,
        pending_fee_bps: 0,
        pending_from_slot: 0,
        paused: false,
        fee_recipient: params.insider,
    };
    record.serialize(&mut &mut state.try_borrow_mut_data()?[..])?;
    Ok(())
}

fn swap(program_id: &Pubkey, accounts: &[AccountInfo], request: psi::SwapRequest) -> ProgramResult {
    let state_info = accounts.get(ix::MARKET_STATE).ok_or(missing())?;
    let state = load(program_id, Some(state_info))?;
    let output_vault = accounts.get(ix::LEN).ok_or(missing())?;
    let input_vault = &accounts[ix::INPUT_VAULT];
    let trader = accounts[ix::TRADER].key;
    // The router sent the input in just before this call.
    let reserve_in = balance(input_vault)?.saturating_sub(request.amount_sent);
    let out = output_for(
        &state,
        &request.trade,
        Some(trader),
        reserve_in,
        balance(output_vault)?,
        request.amount_sent,
    )?;
    let mint = &accounts[ix::OUTPUT_MINT];
    let decimals = mint.try_borrow_data()?[44];
    let syncs = state.mode == SYNCS_OUTPUT && *mint.key == NATIVE_MINT;
    let mut data = vec![12u8];
    data.extend_from_slice(&out.to_le_bytes());
    data.push(decimals);
    let destination = &accounts[ix::TRADER_OUTPUT];
    let token_program = &accounts[ix::OUTPUT_TOKEN_PROGRAM];
    invoke_signed(
        &Instruction {
            program_id: *token_program.key,
            accounts: vec![
                AccountMeta::new(*output_vault.key, false),
                AccountMeta::new_readonly(*mint.key, false),
                AccountMeta::new(*destination.key, false),
                AccountMeta::new_readonly(*state_info.key, true),
            ],
            data,
        },
        &[
            output_vault.clone(),
            mint.clone(),
            destination.clone(),
            state_info.clone(),
            token_program.clone(),
        ],
        &[&[
            b"state",
            &state.mints[0],
            &state.mints[1],
            &[state.mode],
            &[state.bump],
        ]],
    )?;
    if syncs {
        // Token's `SyncNative` (17): the account's token amount becomes its lamports less rent.
        solana_program::program::invoke(
            &Instruction {
                program_id: *token_program.key,
                accounts: vec![AccountMeta::new(*destination.key, false)],
                data: vec![17],
            },
            &[destination.clone(), token_program.clone()],
        )?;
    }
    Ok(())
}
