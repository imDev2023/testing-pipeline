//! Stake pools and positions in the gate (docs/spec/pool4-for-solana.md, "Surviving an
//! upgrade", `POOL4-66`, `POOL4-68`): what staking's instructions send, built in the account order
//! `metadata.json` lists, and what each of the gate's stake steps does on a market's pool.
//!
//! On every market with a stake pool the gate reads the pool and its positions with this
//! tree's layout ([`read`]), then has a staker of its own stake, every position stake more,
//! claim and unstake everything, and its own staker unstake everything last, so the pool's
//! last stake leaves (`crate::check`). Each step's amount (the position's stake after a stake,
//! what the staker received for a claim or an unstake) is recorded with the deployed build
//! and must be the same with the candidate, since the clock does not move between them and
//! nothing a build may change on purpose touches it.
//!
//! The replay checks no signatures (`world::load`), so the gate acts as each position's owner;
//! the tokens a stake needs are written into the owner's token account, in the replay only.

use buy_wall_amm::config::{STAKE_POOL_SIZE, STAKE_POSITION_SIZE};
use buy_wall_amm::stake_state::{
    StakePool, StakePosition, DEPLOYED_STAKE_LAYOUT_VERSIONS, STAKE_POOL_DISCRIMINATOR,
    STAKE_POOL_SEED, STAKE_POSITION_DISCRIMINATOR, STAKE_POSITION_SEED, STAKE_VAULT_SEED,
};
use pipeline_client::{self as client, pda, AccountMeta, Instruction, Pubkey};
use solana_account::Account;
use solana_signer::Signer;

use crate::session::{key, role_key, MarketView, Session, ATA_PROGRAM, SOL};

/// A market's stake pool, `["stake_pool", market_state]`.
pub fn pool_address(program: &Pubkey, market_state: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[STAKE_POOL_SEED, market_state.as_ref()], program).0
}

/// A market's stake vault, `["stake_vault", market_state]`.
pub fn vault_address(program: &Pubkey, market_state: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[STAKE_VAULT_SEED, market_state.as_ref()], program).0
}

/// `owner`'s position in a market, `["stake", market_state, owner]`.
pub fn position_address(program: &Pubkey, market_state: &Pubkey, owner: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(
        &[STAKE_POSITION_SEED, market_state.as_ref(), owner.as_ref()],
        program,
    )
    .0
}

/// The staker the gate plays on a market: a key derived from the program and the market, the
/// same in every replay (`session::role_key`).
pub fn gate_staker(program: &Pubkey, market_state: &Pubkey) -> Pubkey {
    role_key(program, b"staker", market_state).pubkey()
}

/// Why `account` at `address` is not a stake pool of `program`, if it is not: another owner,
/// the wrong size or discriminator, or a layout version no build deployed.
pub fn pool_refusal(program: &Pubkey, address: &Pubkey, account: &Account) -> Option<String> {
    refusal(
        program,
        address,
        account,
        "stake pool",
        STAKE_POOL_DISCRIMINATOR,
        STAKE_POOL_SIZE,
    )
}

/// As [`pool_refusal`], for a stake position.
pub fn position_refusal(program: &Pubkey, address: &Pubkey, account: &Account) -> Option<String> {
    refusal(
        program,
        address,
        account,
        "stake position",
        STAKE_POSITION_DISCRIMINATOR,
        STAKE_POSITION_SIZE,
    )
}

fn refusal(
    program: &Pubkey,
    address: &Pubkey,
    account: &Account,
    what: &str,
    discriminator: &[u8; 8],
    size: usize,
) -> Option<String> {
    if account.owner != *program {
        return Some(format!("{what} {address} is owned by {}", account.owner));
    }
    if account.data.get(..8) != Some(&discriminator[..]) {
        return Some(format!(
            "{what} {address} does not start with {:?}",
            String::from_utf8_lossy(discriminator)
        ));
    }
    if account.data.len() != size {
        return Some(format!(
            "{address} carries the {what}'s discriminator but is {} bytes, not {size}",
            account.data.len()
        ));
    }
    let version = account.data[8];
    if !DEPLOYED_STAKE_LAYOUT_VERSIONS.contains(&version) {
        return Some(format!(
            "{what} {address} has layout version {version}, which no build deployed"
        ));
    }
    None
}

/// A stake pool's fields, read with this tree's layout.
pub fn pool_in(data: &[u8]) -> Option<StakePool> {
    data.get(8..STAKE_POOL_SIZE)
        .and_then(|body| bytemuck::try_from_bytes::<StakePool>(body).ok())
        .copied()
}

/// A stake position's fields, read with this tree's layout.
pub fn position_in(data: &[u8]) -> Option<StakePosition> {
    data.get(8..STAKE_POSITION_SIZE)
        .and_then(|body| bytemuck::try_from_bytes::<StakePosition>(body).ok())
        .copied()
}

/// The owner of each position at `positions`, read and checked with this tree's layout: the
/// market's stake pool and every position are accounts of the program of the right size,
/// discriminator and layout version, the pool is the market's, and each position is its
/// owner's in this market. A layout check: it never fails under every build alike.
pub fn read(
    session: &Session,
    view: &MarketView,
    positions: &[Pubkey],
) -> Result<Vec<Pubkey>, String> {
    let program = session.program;
    let pool_key = pool_address(&program, &view.market_state);
    let account = session
        .svm
        .get_account(&pool_key)
        .ok_or_else(|| format!("the stake pool {pool_key} is missing"))?;
    if let Some(why) = pool_refusal(&program, &pool_key, &account) {
        return Err(why);
    }
    let pool = pool_in(&account.data).ok_or("the stake pool does not read")?;
    if key(&pool.market_state) != view.market_state {
        return Err(format!(
            "the stake pool names market state {}",
            key(&pool.market_state)
        ));
    }
    positions
        .iter()
        .map(|address| {
            let account = session
                .svm
                .get_account(address)
                .ok_or_else(|| format!("the stake position {address} is missing"))?;
            if let Some(why) = position_refusal(&program, address, &account) {
                return Err(why);
            }
            let position = position_in(&account.data).ok_or("a stake position does not read")?;
            let owner = key(&position.owner);
            if key(&position.market_state) != view.market_state
                || position_address(&program, &view.market_state, &owner) != *address
            {
                return Err(format!(
                    "the stake position {address} is not {owner}'s in this market"
                ));
            }
            Ok(owner)
        })
        .collect()
}

/// What a position holds now, or 0 when it is closed or missing.
pub fn staked(session: &Session, view: &MarketView, owner: &Pubkey) -> u64 {
    let address = position_address(&session.program, &view.market_state, owner);
    session
        .svm
        .get_account(&address)
        .and_then(|account| position_in(&account.data))
        .map_or(0, |position| position.staked())
}

/// What the pool holds staked now, or 0 when it is missing.
pub fn pool_staked(session: &Session, view: &MarketView) -> u64 {
    let address = pool_address(&session.program, &view.market_state);
    session
        .svm
        .get_account(&address)
        .and_then(|account| pool_in(&account.data))
        .map_or(0, |pool| pool.staked())
}

/// Whether the pool streams anything still unreleased now, read with this tree's layout.
pub fn pool_streaming(session: &Session, view: &MarketView) -> bool {
    let address = pool_address(&session.program, &view.market_state);
    session
        .svm
        .get_account(&address)
        .and_then(|account| pool_in(&account.data))
        .is_some_and(|pool| pool.stream_unreleased() > 0)
}

/// `owner` stakes `amount`, which is written into its token account first, in the replay
/// only; the position's stake after it.
pub fn stake(
    session: &mut Session,
    view: &MarketView,
    owner: &Pubkey,
    amount: u64,
) -> Result<u64, String> {
    let token = view.token_index();
    let (mint, token_program) = (view.mints[token], view.token_programs[token]);
    credit(session, &mint, &token_program, owner, amount)?;
    fund(session, owner)?;
    let from = pda::associated_token(owner, &mint, &token_program);
    let vault = vault_address(&session.program, &view.market_state);
    let hooks = session.hook_accounts(&mint, from, vault, *owner)?;
    let ix = stake_ix(&session.program, view, owner, amount, hooks);
    session.send_as(&[ix], &[*owner])?;
    Ok(staked(session, view, owner))
}

/// `owner` claims its rewards; what arrived in its token account.
pub fn claim(session: &mut Session, view: &MarketView, owner: &Pubkey) -> Result<u64, String> {
    let ix = withdraw_ix(session, view, owner, None)?;
    received(session, view, owner, |session| {
        session.send_as(&[ix], &[*owner]).map(|_| ())
    })
}

/// `owner` unstakes everything its position holds; what arrived in its token account, which
/// must be at least that stake, and the stake.
pub fn unstake_all(
    session: &mut Session,
    view: &MarketView,
    owner: &Pubkey,
) -> Result<(u64, u64), String> {
    let stake = staked(session, view, owner);
    let ix = withdraw_ix(session, view, owner, Some(stake))?;
    let arrived = received(session, view, owner, |session| {
        session.send_as(&[ix], &[*owner]).map(|_| ())
    })?;
    if arrived < stake {
        return Err(format!(
            "received {arrived}, less than its stake of {stake}"
        ));
    }
    let left = staked(session, view, owner);
    if left != 0 {
        return Err(format!("unstaking all of {stake} left {left} staked"));
    }
    Ok((stake, arrived))
}

/// What `send` paid into `owner`'s token account for the market's token.
fn received(
    session: &mut Session,
    view: &MarketView,
    owner: &Pubkey,
    send: impl FnOnce(&mut Session) -> Result<(), String>,
) -> Result<u64, String> {
    let token = view.token_index();
    let account = pda::associated_token(owner, &view.mints[token], &view.token_programs[token]);
    let before = session.balance(&account).unwrap_or_default();
    send(session)?;
    let after = session.balance(&account).unwrap_or_default();
    after
        .checked_sub(before)
        .ok_or_else(|| format!("its token account went from {before} to {after}"))
}

/// `claim` (no amount) or `unstake { amount }` by `owner`, with the token's hook accounts.
fn withdraw_ix(
    session: &mut Session,
    view: &MarketView,
    owner: &Pubkey,
    amount: Option<u64>,
) -> Result<Instruction, String> {
    fund(session, owner)?;
    let token = view.token_index();
    let (mint, token_program) = (view.mints[token], view.token_programs[token]);
    let to = pda::associated_token(owner, &mint, &token_program);
    let vault = vault_address(&session.program, &view.market_state);
    let hooks = session.hook_accounts(&mint, vault, to, view.vault_authority)?;
    let data = match amount {
        None => client::instruction_discriminator("claim").to_vec(),
        Some(amount) => {
            let mut data = client::instruction_discriminator("unstake").to_vec();
            data.extend_from_slice(&amount.to_le_bytes());
            data
        }
    };
    let program = session.program;
    let mut accounts = vec![
        AccountMeta::new(*owner, true),
        AccountMeta::new_readonly(view.market_state, false),
        AccountMeta::new(pool_address(&program, &view.market_state), false),
        AccountMeta::new(position_address(&program, &view.market_state, owner), false),
        AccountMeta::new(vault, false),
        AccountMeta::new(to, false),
        AccountMeta::new_readonly(mint, false),
        AccountMeta::new_readonly(view.vault_authority, false),
        AccountMeta::new_readonly(token_program, false),
        AccountMeta::new_readonly(ATA_PROGRAM, false),
        AccountMeta::new_readonly(client::SYSTEM_PROGRAM_ID, false),
    ];
    accounts.extend(hooks);
    Ok(Instruction::new_with_bytes(program, &data, accounts))
}

/// Gives `owner` the lamports a staker spends (a new position's rent, a missing token
/// account), in the replay only; an owner that has some already keeps them.
fn fund(session: &mut Session, owner: &Pubkey) -> Result<(), String> {
    if session.svm.get_balance(owner).unwrap_or_default() < SOL {
        session
            .svm
            .airdrop(owner, SOL)
            .map_err(|e| format!("{e:?}"))?;
    }
    Ok(())
}

/// Adds `amount` to `owner`'s associated token account for `mint`, creating it if missing,
/// and to the mint's supply, in the replay only.
pub fn credit(
    session: &mut Session,
    mint: &Pubkey,
    token_program: &Pubkey,
    owner: &Pubkey,
    amount: u64,
) -> Result<(), String> {
    let address = pda::associated_token(owner, mint, token_program);
    match session.svm.get_account(&address) {
        Some(mut account) if account.owner == *token_program => {
            let bytes = account
                .data
                .get_mut(64..72)
                .ok_or("a short token account")?;
            let held = u64::from_le_bytes(bytes.try_into().map_err(|_| "a short token account")?);
            let total = held.checked_add(amount).ok_or("the balance overflows")?;
            bytes.copy_from_slice(&total.to_le_bytes());
            session
                .svm
                .set_account(address, account)
                .map_err(|e| e.to_string())?;
        }
        _ => {
            crate::session::write_token_account(
                &mut session.svm,
                mint,
                token_program,
                owner,
                amount,
            )?;
        }
    }
    session.add_supply(mint, amount)
}

/// `open_staking`, paid for by `payer`.
pub fn open_staking_ix(program: &Pubkey, view: &MarketView, payer: &Pubkey) -> Instruction {
    let token = view.token_index();
    Instruction::new_with_bytes(
        *program,
        &client::instruction_discriminator("open_staking"),
        vec![
            AccountMeta::new(*payer, true),
            AccountMeta::new_readonly(view.market_state, false),
            AccountMeta::new(pool_address(program, &view.market_state), false),
            AccountMeta::new(vault_address(program, &view.market_state), false),
            AccountMeta::new_readonly(view.mints[token], false),
            AccountMeta::new_readonly(view.vault_authority, false),
            AccountMeta::new_readonly(view.token_programs[token], false),
            AccountMeta::new_readonly(client::SYSTEM_PROGRAM_ID, false),
        ],
    )
}

/// `stake { amount }` by `staker` from its associated token account, with `hook_accounts`
/// after.
pub fn stake_ix(
    program: &Pubkey,
    view: &MarketView,
    staker: &Pubkey,
    amount: u64,
    hook_accounts: Vec<AccountMeta>,
) -> Instruction {
    let token = view.token_index();
    let (mint, token_program) = (view.mints[token], view.token_programs[token]);
    let mut data = client::instruction_discriminator("stake").to_vec();
    data.extend_from_slice(&amount.to_le_bytes());
    let mut accounts = vec![
        AccountMeta::new(*staker, true),
        AccountMeta::new_readonly(view.market_state, false),
        AccountMeta::new(pool_address(program, &view.market_state), false),
        AccountMeta::new(position_address(program, &view.market_state, staker), false),
        AccountMeta::new(pda::associated_token(staker, &mint, &token_program), false),
        AccountMeta::new(vault_address(program, &view.market_state), false),
        AccountMeta::new_readonly(mint, false),
        AccountMeta::new_readonly(token_program, false),
        AccountMeta::new_readonly(client::SYSTEM_PROGRAM_ID, false),
    ];
    accounts.extend(hook_accounts);
    Instruction::new_with_bytes(*program, &data, accounts)
}

/// `stream_rewards`, with `hook_accounts` after: nobody signs it but the fee payer.
pub fn stream_rewards_ix(
    program: &Pubkey,
    view: &MarketView,
    hook_accounts: Vec<AccountMeta>,
) -> Instruction {
    let token = view.token_index();
    let mut accounts = vec![
        AccountMeta::new(view.market_state, false),
        AccountMeta::new(pool_address(program, &view.market_state), false),
        AccountMeta::new(view.vaults[token], false),
        AccountMeta::new(vault_address(program, &view.market_state), false),
        AccountMeta::new_readonly(view.mints[token], false),
        AccountMeta::new_readonly(view.vault_authority, false),
        AccountMeta::new_readonly(view.token_programs[token], false),
    ];
    accounts.extend(hook_accounts);
    Instruction::new_with_bytes(
        *program,
        &client::instruction_discriminator("stream_rewards"),
        accounts,
    )
}
