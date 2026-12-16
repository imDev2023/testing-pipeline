//! The LPs' way in and their three ways out, as the gate's LP takes them on every market (#448;
//! docs/spec/lending-pool.md, "Adding", "Removing" and "Leaving with the lent side alone"): a
//! small deposit with klend's `refresh_reserve` first in the same transaction, as
//! `ADD_MAX_RESERVE_AGE_SLOTS` asks, then its shares removed in three parts, one in cash, one in
//! kind and one of the lent side alone, each built in the account order `metadata.json` lists.
//!
//! Each step passes only when the transaction succeeds and every balance it moves, and the market
//! state's books, moved by exactly what this tree's share maths ([`lending_amm::shares`]) gives
//! for the state before it: a build that pays an LP short, or keeps books that disagree with its
//! vaults, is refused as one whose exit fails is.

use lending_amm::shares;
use pipeline_client::{self as client, pda, AccountMeta, Instruction, Pubkey};
use solana_keypair::Keypair;
use solana_signer::Signer;

use crate::kamino::{self, key};
use crate::session::{role_key, MarketView, Session, SOL, TOKEN};

/// How a `remove_liquidity` pays the cTokens' part.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Exit {
    /// `remove_liquidity` in cash: the cTokens' part redeemed from Kamino, paid in the lent mint.
    Cash,
    /// `remove_liquidity` in kind: the cTokens' part paid as cTokens.
    InKind,
    /// `remove_lent_side`: the buffer's and the cTokens' parts, in kind, the other side's part
    /// left to the LPs who stay.
    LentSide,
}

/// The gate's LP of a market: a wallet of its own, the same in every replay.
pub fn lp(session: &mut Session, view: &MarketView) -> Result<Keypair, String> {
    let lp = role_key(&session.program, b"liquidity", &view.market_state);
    if session.svm.get_balance(&lp.pubkey()).unwrap_or(0) < SOL {
        session
            .svm
            .airdrop(&lp.pubkey(), SOL)
            .map_err(|e| format!("{e:?}"))?;
    }
    Ok(lp)
}

/// The accounts whose balances a step reads before and after.
struct Accounts {
    lp_tokens: [Pubkey; 2],
    lp_shares: Pubkey,
    lp_ctoken: Pubkey,
    lp_mint: Pubkey,
    collateral_mint: Pubkey,
}

fn accounts(session: &Session, view: &MarketView, lp: &Pubkey) -> Result<Accounts, String> {
    let state = session.state(&view.market_state)?;
    let lp_mint = key(&state.lp_mint);
    let collateral_mint = key(&state.collateral_mint);
    Ok(Accounts {
        lp_tokens: [0, 1]
            .map(|i| pda::associated_token(lp, &view.mints[i], &view.token_programs[i])),
        lp_shares: lp_shares(&session.program, &view.market_state, lp),
        lp_ctoken: pda::associated_token(lp, &collateral_mint, &TOKEN),
        lp_mint,
        collateral_mint,
    })
}

/// The LP's shares account, the PDA `["lp_shares", market_state, lp]`.
pub fn lp_shares(program: &Pubkey, market_state: &Pubkey, lp: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(
        &[
            lending_amm::state::LP_SHARES_SEED,
            market_state.as_ref(),
            lp.as_ref(),
        ],
        program,
    )
    .0
}

/// Everything a step moves: the LP's balances, the market's vaults, cToken account and books,
/// the LP mint's supply and what Kamino's liquidity supply holds.
#[derive(Clone, Copy, Debug)]
struct Balances {
    lp_tokens: [u64; 2],
    lp_shares: u64,
    lp_ctoken: u64,
    vaults: [u64; 2],
    ctoken_account: u64,
    lp_supply: u64,
    kamino_supply: u64,
    reserves: [u64; 2],
    ctokens: u64,
    /// The running totals deposited into and redeemed from Kamino, the lending yield's books.
    deposited: u128,
    redeemed: u128,
}

fn balances(
    session: &Session,
    view: &MarketView,
    accounts: &Accounts,
    kamino_supply: &Pubkey,
) -> Result<Balances, String> {
    let state = session.state(&view.market_state)?;
    let balance = |account: &Pubkey| session.balance(account).unwrap_or(0);
    let supply = session
        .svm
        .get_account(&accounts.lp_mint)
        .and_then(|account| {
            Some(u64::from_le_bytes(
                account.data.get(36..44)?.try_into().ok()?,
            ))
        })
        .ok_or("the LP mint does not read")?;
    Ok(Balances {
        lp_tokens: accounts.lp_tokens.map(|a| balance(&a)),
        lp_shares: balance(&accounts.lp_shares),
        lp_ctoken: balance(&accounts.lp_ctoken),
        vaults: [0, 1].map(|i| balance(&view.vaults[i])),
        ctoken_account: balance(&view.ctoken_account),
        lp_supply: supply,
        kamino_supply: balance(kamino_supply),
        reserves: state.reserves,
        ctokens: state.ctokens,
        deposited: state.deposited,
        redeemed: state.redeemed,
    })
}

/// `a - b`, or an error naming `what` when it went the other way.
fn fell(what: &str, before: u64, after: u64) -> Result<u64, String> {
    before
        .checked_sub(after)
        .ok_or_else(|| format!("{what} rose from {before} to {after}"))
}

fn rose(what: &str, before: u64, after: u64) -> Result<u64, String> {
    after
        .checked_sub(before)
        .ok_or_else(|| format!("{what} fell from {before} to {after}"))
}

/// That `what` is `expected`: what it was before, or what this tree's maths give.
fn same<T: PartialEq + std::fmt::Display>(
    what: &str,
    expected: T,
    actual: T,
) -> Result<(), String> {
    if expected == actual {
        Ok(())
    } else {
        Err(format!("{what} is {actual}, not {expected}"))
    }
}

fn expect(what: &str, moved: u64, expected: u64) -> Result<(), String> {
    if moved == expected {
        Ok(())
    } else {
        Err(format!("{what} moved {moved}, not {expected}"))
    }
}

/// The gate's LP adds `max` of each mint (by mint index) at the market's ratio, with klend's
/// `refresh_reserve` for the lent mint first in the same transaction: the shares minted, and
/// what was done. Passes only when it minted shares and what it took left the LP, reached the
/// vaults and was recorded, each exactly.
pub fn add(
    session: &mut Session,
    view: &MarketView,
    lp: &Keypair,
    max: [u64; 2],
) -> Result<(u64, String), String> {
    let owner = lp.pubkey();
    let accounts = accounts(session, view, &owner)?;
    for (i, amount) in max.into_iter().enumerate() {
        pipeline_check::write_token_account(
            &mut session.svm,
            &view.mints[i],
            &view.token_programs[i],
            &owner,
            amount,
        )?;
    }
    let kamino = kamino::Accounts::in_svm(&session.svm, &view.mints[view.lent])?;
    let reserve = session
        .svm
        .get_account(&kamino.reserve)
        .ok_or("the reserve is missing")?;
    let refresh = kamino::refresh_reserve(&kamino, &kamino::oracles(&reserve.data)?);
    let other = view.other();
    let mut data = client::instruction_discriminator("add_liquidity").to_vec();
    for value in [max[0], max[1], 0] {
        data.extend_from_slice(&value.to_le_bytes());
    }
    let state = session.state(&view.market_state)?;
    let mut metas = vec![
        AccountMeta::new(owner, true),
        AccountMeta::new(view.market_state, false),
        AccountMeta::new(accounts.lp_tokens[0], false),
        AccountMeta::new(accounts.lp_tokens[1], false),
        AccountMeta::new(view.vaults[0], false),
        AccountMeta::new(view.vaults[1], false),
        AccountMeta::new_readonly(view.mints[0], false),
        AccountMeta::new_readonly(view.mints[1], false),
        AccountMeta::new(accounts.lp_mint, false),
        AccountMeta::new(accounts.lp_shares, false),
        AccountMeta::new_readonly(view.vault_authority, false),
        AccountMeta::new_readonly(view.token_programs[0], false),
        AccountMeta::new_readonly(view.token_programs[1], false),
        AccountMeta::new_readonly(TOKEN, false),
        AccountMeta::new_readonly(client::SYSTEM_PROGRAM_ID, false),
        AccountMeta::new_readonly(key(&state.reserve), false),
    ];
    metas.extend(session.hook_accounts(
        &view.mints[other],
        accounts.lp_tokens[other],
        view.vaults[other],
        owner,
    )?);
    let add = Instruction::new_with_bytes(session.program, &data, metas);
    let before = balances(session, view, &accounts, &kamino.liquidity_supply)?;
    session.send(&[refresh, add], &[lp])?;
    let after = balances(session, view, &accounts, &kamino.liquidity_supply)?;
    // What this tree's share maths give for the state before, the lent side valued at the rate
    // the reserve was refreshed to in the same transaction, which adding leaves as it was.
    let lent_total = kamino::reserve(&session.svm, &view.mints[view.lent])?
        .lent_value(before.ctokens)
        .ok()
        .and_then(|value| before.reserves[view.lent].checked_add(value))
        .ok_or("the lent side's total does not compute")?;
    let deposit = if state.is_open() {
        shares::later_deposit(
            max[other],
            max[view.lent],
            before.reserves[other],
            lent_total,
            shares::share_count(before.lp_supply).map_err(|e| format!("{e:?}"))?,
        )
    } else {
        shares::first_deposit(max[other], max[view.lent])
    }
    .map_err(|e| format!("this tree's share maths refuse the deposit: {e:?}"))?;
    let shares = rose("the LP's shares", before.lp_shares, after.lp_shares)?;
    expect("the LP's shares", shares, deposit.shares)?;
    expect(
        "the LP mint's supply",
        rose("the LP mint's supply", before.lp_supply, after.lp_supply)?,
        shares,
    )?;
    let mut taken = [0u64; 2];
    for (i, taken) in taken.iter_mut().enumerate() {
        let paid = fell("the LP's balance", before.lp_tokens[i], after.lp_tokens[i])?;
        expect(
            &format!("vault {i}"),
            rose(&format!("vault {i}"), before.vaults[i], after.vaults[i])?,
            paid,
        )?;
        let recorded = if i == view.lent {
            // The lent side's deposit joins the buffer: adding never calls Kamino.
            rose("the buffer", before.reserves[i], after.reserves[i])?
        } else {
            rose(
                "the other side's reserve",
                before.reserves[i],
                after.reserves[i],
            )?
        };
        expect(&format!("the books of mint {i}"), recorded, paid)?;
        let worth = if i == view.lent {
            deposit.lent
        } else {
            deposit.other
        };
        expect(&format!("what it took of mint {i}"), paid, worth)?;
        *taken = paid;
    }
    // Adding never calls Kamino: the cTokens, held and recorded, and the totals stay as they were.
    same(
        "the market's recorded cTokens",
        before.ctokens,
        after.ctokens,
    )?;
    same(
        "the market's cToken account",
        before.ctoken_account,
        after.ctoken_account,
    )?;
    same("the LP's cTokens", before.lp_ctoken, after.lp_ctoken)?;
    same(
        "Kamino's liquidity supply",
        before.kamino_supply,
        after.kamino_supply,
    )?;
    same("the total deposited", before.deposited, after.deposited)?;
    same("the total redeemed", before.redeemed, after.redeemed)?;
    Ok((
        shares,
        format!(
            "{shares} shares for {} of the other mint and {} of the lent mint, the reserve \
             refreshed first",
            taken[other], taken[view.lent]
        ),
    ))
}

/// The LP shares the gate's LP holds in the market: what its deposit minted, landed or not.
pub fn held(session: &Session, view: &MarketView, lp: &Pubkey) -> u64 {
    session
        .balance(&lp_shares(&session.program, &view.market_state, lp))
        .unwrap_or(0)
}

/// Where no deposit lands (a reserve klend will not refresh, one deprecated after a write-off, a
/// token that refuses the LP), writes `lp` a `divisor`th of the market's shares into the replay,
/// the LP mint's supply raised to match, so the exits, the in-kind ones above all, are checked on
/// every market whatever state Kamino is in; and the LP's token accounts it is paid into, empty,
/// where missing; added to what the LP holds, where a deposit minted too few to split in three.
/// The shares written.
pub fn grant(
    session: &mut Session,
    view: &MarketView,
    lp: &Pubkey,
    divisor: u64,
) -> Result<u64, String> {
    let accounts = accounts(session, view, lp)?;
    let mut mint = session
        .svm
        .get_account(&accounts.lp_mint)
        .ok_or("the LP mint is missing")?;
    let supply = mint
        .data
        .get(36..44)
        .and_then(|bytes| bytes.try_into().ok())
        .map(u64::from_le_bytes)
        .ok_or("the LP mint does not read")?;
    if supply == 0 {
        return Err("the market has no shares to take a part of".into());
    }
    let shares = (supply / divisor).max(3);
    let raised = supply
        .checked_add(shares)
        .ok_or("the LP mint's supply overflows")?;
    mint.data[36..44].copy_from_slice(&raised.to_le_bytes());
    session
        .svm
        .set_account(accounts.lp_mint, mint)
        .map_err(|e| e.to_string())?;
    // An initialized SPL Token account of the LP mint, owned by the LP, holding the shares and
    // whatever it held.
    let held = held(session, view, lp);
    let mut data = vec![0u8; 165];
    data[..32].copy_from_slice(accounts.lp_mint.as_ref());
    data[32..64].copy_from_slice(lp.as_ref());
    data[64..72].copy_from_slice(&(held + shares).to_le_bytes());
    data[108] = 1;
    let account = solana_account::Account {
        lamports: session.svm.minimum_balance_for_rent_exemption(data.len()),
        data,
        owner: TOKEN,
        executable: false,
        rent_epoch: 0,
    };
    session
        .svm
        .set_account(accounts.lp_shares, account)
        .map_err(|e| e.to_string())?;
    for i in 0..2 {
        if session.svm.get_account(&accounts.lp_tokens[i]).is_none() {
            pipeline_check::write_token_account(
                &mut session.svm,
                &view.mints[i],
                &view.token_programs[i],
                lp,
                0,
            )?;
        }
    }
    Ok(shares)
}

/// The gate's LP removes `shares` by `exit`: what was paid. Passes only when the LP was paid
/// exactly the parts [`shares::removal`] gives for the state before (in cash, the buffer's part
/// plus exactly what Kamino paid for the cTokens' part, all of it passed on), every part left the
/// market's accounts and its books, and the shares were burned.
pub fn remove(
    session: &mut Session,
    view: &MarketView,
    lp: &Keypair,
    shares: u64,
    exit: Exit,
) -> Result<String, String> {
    let owner = lp.pubkey();
    let accounts = accounts(session, view, &owner)?;
    let kamino = kamino::Accounts::in_svm(&session.svm, &view.mints[view.lent])?;
    let (lent, other) = (view.lent, view.other());
    let ix = removal_ix(session, view, &owner, &accounts, &kamino, shares, exit)?;
    let before = balances(session, view, &accounts, &kamino.liquidity_supply)?;
    let part = shares::removal(
        shares,
        before.lp_supply,
        before.reserves[other],
        before.reserves[lent],
        before.ctokens,
    )
    .map_err(|e| format!("this tree's share maths refuse the removal: {e:?}"))?;
    // In cash, the cTokens' part is redeemed whenever klend would pay anything for it at the
    // stored rate, as the program decides.
    let redeems = exit == Exit::Cash
        && part.ctokens > 0
        && kamino::reserve(&session.svm, &view.mints[lent])?
            .lent_value(part.ctokens)
            .map_err(|e| format!("{e:?}"))?
            > 0;
    session.send(&[ix], &[lp])?;
    let after = balances(session, view, &accounts, &kamino.liquidity_supply)?;

    expect(
        "the LP's shares",
        fell("the LP's shares", before.lp_shares, after.lp_shares)?,
        shares,
    )?;
    expect(
        "the LP mint's supply",
        fell("the LP mint's supply", before.lp_supply, after.lp_supply)?,
        shares,
    )?;
    // The other side: paid in full, except by `remove_lent_side`, which leaves it recorded.
    let other_paid = if exit == Exit::LentSide {
        0
    } else {
        part.other
    };
    for (what, moved) in [
        (
            "the LP's other mint",
            rose(
                "the LP's other mint",
                before.lp_tokens[other],
                after.lp_tokens[other],
            )?,
        ),
        (
            "the other side's vault",
            fell(
                "the other side's vault",
                before.vaults[other],
                after.vaults[other],
            )?,
        ),
        (
            "the other side's reserve",
            fell(
                "the other side's reserve",
                before.reserves[other],
                after.reserves[other],
            )?,
        ),
    ] {
        expect(what, moved, other_paid)?;
    }
    // The buffer loses only its part: what Kamino paid in cash passes through it to the LP.
    for (what, moved) in [
        (
            "the buffer vault",
            fell("the buffer vault", before.vaults[lent], after.vaults[lent])?,
        ),
        (
            "the buffer",
            fell("the buffer", before.reserves[lent], after.reserves[lent])?,
        ),
    ] {
        expect(what, moved, part.buffer)?;
    }
    let lent_paid = rose(
        "the LP's lent mint",
        before.lp_tokens[lent],
        after.lp_tokens[lent],
    )?;
    let ctokens_left = fell(
        "the market's cToken account",
        before.ctoken_account,
        after.ctoken_account,
    )?;
    expect(
        "the market's recorded cTokens",
        fell(
            "the market's recorded cTokens",
            before.ctokens,
            after.ctokens,
        )?,
        ctokens_left,
    )?;
    let lp_ctokens = rose("the LP's cTokens", before.lp_ctoken, after.lp_ctoken)?;
    let paid = match exit {
        Exit::Cash => {
            let redeemed = fell(
                "Kamino's liquidity supply",
                before.kamino_supply,
                after.kamino_supply,
            )?;
            expect("the LP's lent mint", lent_paid, part.buffer + redeemed)?;
            expect("the LP's cTokens", lp_ctokens, 0)?;
            // What Kamino paid counts as redeemed, and nothing as deposited.
            same("the total deposited", before.deposited, after.deposited)?;
            same(
                "the total redeemed",
                before.redeemed + redeemed as u128,
                after.redeemed,
            )?;
            // cTokens klend would pay nothing for stay in the market, as the program says; any
            // others are all redeemed, for something.
            if redeems {
                expect("the cTokens redeemed", ctokens_left, part.ctokens)?;
                if redeemed == 0 {
                    return Err(format!(
                        "Kamino paid nothing for the {} cTokens' part",
                        part.ctokens
                    ));
                }
            } else {
                expect("the cTokens redeemed", ctokens_left, 0)?;
                expect("what Kamino paid", redeemed, 0)?;
            }
            format!(
                "{} cTokens redeemed from Kamino for {redeemed}",
                ctokens_left
            )
        }
        Exit::InKind | Exit::LentSide => {
            expect("the LP's lent mint", lent_paid, part.buffer)?;
            expect("the LP's cTokens", lp_ctokens, part.ctokens)?;
            expect(
                "the cTokens that left the market",
                ctokens_left,
                part.ctokens,
            )?;
            same(
                "Kamino's liquidity supply",
                before.kamino_supply,
                after.kamino_supply,
            )?;
            // The cTokens that left take their part of the net amount lent with them.
            let (deposited, redeemed) = if part.ctokens > 0 {
                shares::totals_after_in_kind(
                    before.deposited,
                    before.redeemed,
                    part.ctokens,
                    before.ctokens,
                )
                .map_err(|e| format!("this tree's share maths refuse the totals: {e:?}"))?
            } else {
                (before.deposited, before.redeemed)
            };
            same("the total deposited", deposited, after.deposited)?;
            same("the total redeemed", redeemed, after.redeemed)?;
            format!("{lp_ctokens} cTokens in kind")
        }
    };
    Ok(format!(
        "{shares} shares burned: paid {other_paid} of the other mint, {lent_paid} of the lent \
         mint and {paid}"
    ))
}

/// `remove_liquidity` (in cash with the lent mint's Kamino accounts, or in kind with the
/// program's id in their place, Anchor's way to leave optional accounts out) or
/// `remove_lent_side`, whose accounts are `remove_liquidity`'s first nineteen.
fn removal_ix(
    session: &Session,
    view: &MarketView,
    owner: &Pubkey,
    accounts: &Accounts,
    kamino: &kamino::Accounts,
    shares: u64,
    exit: Exit,
) -> Result<Instruction, String> {
    let program = session.program;
    let state = session.state(&view.market_state)?;
    let mut metas = vec![
        AccountMeta::new(*owner, true),
        AccountMeta::new(view.market_state, false),
        AccountMeta::new(accounts.lp_mint, false),
        AccountMeta::new(accounts.lp_shares, false),
        AccountMeta::new(accounts.lp_tokens[0], false),
        AccountMeta::new(accounts.lp_tokens[1], false),
        AccountMeta::new(view.vaults[0], false),
        AccountMeta::new(view.vaults[1], false),
        AccountMeta::new_readonly(view.mints[0], false),
        AccountMeta::new_readonly(view.mints[1], false),
        AccountMeta::new_readonly(view.vault_authority, false),
        AccountMeta::new(view.ctoken_account, false),
        AccountMeta::new_readonly(accounts.collateral_mint, false),
        AccountMeta::new(accounts.lp_ctoken, false),
        AccountMeta::new_readonly(view.token_programs[0], false),
        AccountMeta::new_readonly(view.token_programs[1], false),
        AccountMeta::new_readonly(TOKEN, false),
        AccountMeta::new_readonly(client::ASSOCIATED_TOKEN_PROGRAM_ID, false),
        AccountMeta::new_readonly(client::SYSTEM_PROGRAM_ID, false),
    ];
    let mut data;
    match exit {
        Exit::Cash | Exit::InKind => {
            data = client::instruction_discriminator("remove_liquidity").to_vec();
            data.extend(
                borsh::to_vec(&(shares, 0u64, 0u64, exit == Exit::InKind))
                    .map_err(|e| e.to_string())?,
            );
            if exit == Exit::Cash {
                metas.extend([
                    AccountMeta::new_readonly(kamino::klend(), false),
                    AccountMeta::new(key(&state.reserve), false),
                    AccountMeta::new_readonly(kamino.lending_market, false),
                    AccountMeta::new_readonly(kamino.lending_market_authority, false),
                    AccountMeta::new(kamino.liquidity_supply, false),
                    AccountMeta::new_readonly(kamino::instructions_sysvar(), false),
                    AccountMeta::new(accounts.collateral_mint, false),
                ]);
            } else {
                metas.extend((0..7).map(|_| AccountMeta::new_readonly(program, false)));
            }
            // The other mint's transfer-hook accounts, for its payout out of the vault its
            // holder signs for.
            let other = view.other();
            metas.extend(session.hook_accounts(
                &view.mints[other],
                view.vaults[other],
                accounts.lp_tokens[other],
                view.vault_holder,
            )?);
        }
        Exit::LentSide => {
            data = client::instruction_discriminator("remove_lent_side").to_vec();
            data.extend(borsh::to_vec(&(shares, 0u64, 0u64)).map_err(|e| e.to_string())?);
        }
    }
    Ok(Instruction::new_with_bytes(program, &data, metas))
}
