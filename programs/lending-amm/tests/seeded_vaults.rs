//! A market `pipeline_seed_liquidity` created holds its vaults and its cToken account itself
//! (#411, as `TAX-67` for the tax AMM and `POOL4-77` for the buy wall AMM;
//! docs/spec/lending-pool.md, "Addresses"): Pipeline UBC graduates only into a market whose
//! declared vaults its market state owns, with no delegate and no close authority, so a
//! seeded market's state, a PDA, owns both vaults and the cToken account and signs every
//! transfer out of them and every Kamino call, while a market created through the router keeps
//! its vault authority. The vault authority stays the LP mint's mint authority and the lock
//! account's owner for every market, and every client passes it all the same.
//!
//! Graduations go through the stand-in launchpad and the real router's and klend's bytes.

mod common;

use common::rebalance::{self, units};
use common::remove::{self, Payout};
use common::*;
use lending_amm::events::{
    LentSideRemoved, LiquidityRemoved, RebalanceDirection, Rebalanced, ShortfallRedeemed,
};
use lending_amm::state::{layout, ROUTER_MARKET_VERSION, SEEDED_MARKET_VERSION, STATE_VERSION};
use lending_amm::{InitParams, StrategyError as E};
use pipeline_client::Pubkey;
use solana_keypair::Keypair;
use solana_signer::Signer;

/// The owner of a token account, and whether it has a delegate or a close authority
/// (SPL Token's account layout, which Token-2022's starts with).
fn holder_of(env: &Env, account: &Pubkey) -> (Pubkey, bool, bool) {
    let data = env
        .svm
        .get_account(account)
        .expect("the token account")
        .data;
    (
        Pubkey::new_from_array(data[32..64].try_into().unwrap()),
        data[72..76] != [0; 4],
        data[129..133] != [0; 4],
    )
}

/// A market graduated from the stand-in launchpad lending `LENT_MINTS[lent]` against a new
/// token of `other`'s making, the shares to a wallet LP that holds a token account of each
/// mint, as the removals pay into them. Returns the market, the LP and its shares account.
fn graduated_with(
    env: &mut Env,
    lent: usize,
    other: (Pubkey, Pubkey),
) -> (Market, Keypair, Pubkey) {
    env.load_klend();
    let lent_mint = rebalance::lent_spec(env, lent, 30).mints[1];
    let params = InitParams {
        lent_index: 1,
        lp_fee_bps: 30,
    };
    let amounts = [rebalance::OTHER, units(lent, 50)];
    let launch = env.launch([other, lent_mint], amounts);
    let lp = Keypair::new();
    env.svm.airdrop(&lp.pubkey(), 10 * SOL).unwrap();
    for (mint, program) in [other, lent_mint] {
        write_token_account(&mut env.svm, &mint, &program, &lp.pubkey(), 0).unwrap();
    }
    let graduated = env
        .graduate(&launch, &params, amounts, &lp.pubkey())
        .expect("graduation");
    (graduated.market, lp, graduated.recipient_account)
}

/// [`graduated_with`] a new SPL Token mint as the other side.
fn graduated(env: &mut Env, lent: usize) -> (Market, Keypair, Pubkey) {
    let other = env.create_mint(&TOKEN);
    graduated_with(env, lent, (other, TOKEN))
}

/// The market's three token accounts: both vaults, then the cToken account.
fn token_accounts(market: &Market) -> [Pubkey; 3] {
    [
        market.vaults[0],
        market.vaults[1],
        market.addresses.ctoken_account,
    ]
}

#[test]
fn a_graduated_markets_vaults_and_ctokens_are_held_by_its_market_state_and_a_created_markets_by_its_authority(
) {
    for lent in 0..lending_amm::config::LENT_MINTS.len() {
        let mut env = Env::new();
        let (market, _, _) = graduated(&mut env, lent);
        // Each vault the market declares is owned by the market state, with no delegate and no
        // close authority: what Pipeline UBC checks after it seeds a market. The cToken account
        // is the market state's too, so one signer makes every Kamino call.
        let info: pipeline_client::interface::MarketInfo = borsh::from_slice(
            &env.market_info_meta(&market.market_state)
                .unwrap()
                .return_data
                .data,
        )
        .unwrap();
        assert_eq!(info.vaults, market.vaults.map(|k| k.to_bytes()).to_vec());
        for account in token_accounts(&market) {
            assert_eq!(
                holder_of(&env, &account),
                (market.market_state, false, false)
            );
        }
        let state = env.market_state(&market.market_state);
        assert_eq!(state.version, SEEDED_MARKET_VERSION);
        assert!(state.vaults_held_by_state);
        // The vault authority still mints the LP shares.
        let lp_mint = env.svm.get_account(&market.addresses.lp_mint).unwrap().data;
        assert_eq!(&lp_mint[4..36], market.addresses.authority.as_ref());

        // A market created through the router keeps its vault authority, at version 1.
        let spec = rebalance::lent_spec(&mut env, lent, 30);
        let (created, _) = env
            .create_funded_market(&spec, [rebalance::OTHER, units(lent, 50)])
            .unwrap();
        for account in token_accounts(&created) {
            assert_eq!(
                holder_of(&env, &account),
                (created.addresses.authority, false, false)
            );
        }
        let state = env.market_state(&created.market_state);
        assert_eq!(state.version, ROUTER_MARKET_VERSION);
        assert!(!state.vaults_held_by_state);
    }
    assert_eq!(STATE_VERSION, SEEDED_MARKET_VERSION);
}

/// Lends, sells beyond the buffer so the swap redeems from Kamino, rebalances back so
/// `rebalance` redeems, buys back, then removes a quarter of the LP's shares in cash, a quarter
/// in kind and a quarter of the lent side alone, and locks some: every path that signs for the
/// vaults or the cToken account, or calls Kamino. Returns each step's figures.
fn every_signing_path(
    env: &mut Env,
    market: &Market,
    lp: &Keypair,
    shares_account: Pubkey,
    lent: usize,
) -> Vec<u64> {
    let mut seen = vec![];
    let lent_side = market.lent_index;
    let other = market.other_index();

    let lend = env.rebalance(market, None).unwrap();
    let lent_out = &events::<Rebalanced>(&lend.logs)[0];
    assert_eq!(lent_out.direction, RebalanceDirection::Deposit);
    seen.extend([lent_out.liquidity, lent_out.ctokens]);

    let trader = env.funded_wallet(market, [rebalance::OTHER, units(lent, 50)]);
    let beyond = env.buffer(market) + units(lent, 2);
    let amount = env.sell_paying(market, beyond);
    let sold = env
        .swap_meta(market, &trader, (other, lent_side), amount)
        .unwrap();
    let redeemed = &events::<ShortfallRedeemed>(&sold.logs)[0];
    seen.extend([redeemed.liquidity, redeemed.ctokens]);

    let refill = env.rebalance(market, None).unwrap();
    let refilled = &events::<Rebalanced>(&refill.logs)[0];
    assert_eq!(refilled.direction, RebalanceDirection::Redeem);
    seen.extend([refilled.liquidity, refilled.ctokens]);

    let bought = env
        .swap(market, &trader, (lent_side, other), units(lent, 1))
        .unwrap();
    seen.push(bought.received);

    let held = env.balance(&shares_account);
    for payout in [Payout::Cash, Payout::InKind] {
        let mut remove =
            env.remove_liquidity_instruction(market, &lp.pubkey(), held / 4, [0, 0], payout);
        remove.accounts[remove::position("lp_shares")].pubkey = shares_account;
        env.load_klend();
        let meta = env.send_meta(&[remove], &[lp]).unwrap();
        let event = &events::<LiquidityRemoved>(&meta.logs)[0];
        seen.extend(event.amounts);
        seen.push(event.ctokens);
    }
    let mut lent_alone = env.remove_lent_side_instruction(market, &lp.pubkey(), held / 4, [0, 0]);
    lent_alone.accounts[remove::position("lp_shares")].pubkey = shares_account;
    let meta = env.send_meta(&[lent_alone], &[lp]).unwrap();
    let event = &events::<LentSideRemoved>(&meta.logs)[0];
    seen.extend([event.lent, event.ctokens]);

    let mut lock = env.lock_lp_instruction(market, &lp.pubkey(), held / 8);
    for meta in lock.accounts.iter_mut() {
        if meta.pubkey == lp_shares_account(&lp.pubkey(), &market.market_state) {
            meta.pubkey = shares_account;
        }
    }
    env.send_meta(&[lock], &[lp]).unwrap();
    seen.push(env.balance(&env.lock_account(market)));
    seen
}

#[test]
fn a_graduated_market_signs_every_transfer_and_kamino_call_as_its_market_state() {
    for lent in 0..lending_amm::config::LENT_MINTS.len() {
        let mut env = Env::new();
        let (market, lp, shares) = graduated(&mut env, lent);
        let seen = every_signing_path(&mut env, &market, &lp, shares, lent);
        assert!(seen.iter().all(|&figure| figure > 0), "{seen:?}");
        // The holder never changed, and nothing was left delegated or closable.
        for account in token_accounts(&market) {
            assert_eq!(
                holder_of(&env, &account),
                (market.market_state, false, false)
            );
        }
    }
}

#[test]
fn a_graduated_hooked_token_pays_out_through_its_hook_with_the_market_state_signing() {
    // The other side's transfer hook sees the market state as the payout's authority.
    let mut env = Env::new();
    let (token, _) = env.create_hooked_mint();
    let (market, lp, shares) = graduated_with(&mut env, 0, (token, TOKEN_2022));
    let seen = every_signing_path(&mut env, &market, &lp, shares, 0);
    assert!(seen.iter().all(|&figure| figure > 0), "{seen:?}");
}

#[test]
fn a_graduated_market_lives_exactly_as_one_created_through_the_router() {
    // Who signs changes nothing a market does: the same steps on the same amounts give the
    // same figures whichever account holds the vaults.
    for lent in 0..lending_amm::config::LENT_MINTS.len() {
        let mut env = Env::new();
        let (market, lp, shares) = graduated(&mut env, lent);
        let seeded = every_signing_path(&mut env, &market, &lp, shares, lent);

        let mut env = Env::new();
        env.load_klend();
        let spec = rebalance::lent_spec(&mut env, lent, 30);
        let (created, lp) = env
            .create_funded_market(&spec, [rebalance::OTHER, units(lent, 50)])
            .unwrap();
        let shares = lp_shares_account(&lp.pubkey(), &created.market_state);
        let routed = every_signing_path(&mut env, &created, &lp, shares, lent);
        assert_eq!(seeded, routed, "lent mint {lent}");
    }
}

#[test]
fn the_market_state_in_the_vault_authoritys_place_is_refused_everywhere() {
    // Every client passes the vault authority, which the program checks, whoever holds the
    // vaults; the market state, though it is the signer, is refused in its place.
    let mut env = Env::new();
    let (market, lp, shares) = graduated(&mut env, 0);
    env.rebalance(&market, None).unwrap();
    let mut posing = market.clone();
    posing.addresses.authority = market.market_state;
    let trader = env.funded_wallet(&market, [rebalance::OTHER, units(0, 50)]);
    for sides in [(0, 1), (1, 0)] {
        // The vault authority, which the swap's accounts resolve, swapped for the market state.
        let mut swap = env
            .swap_instruction(
                &market,
                &trader.pubkey(),
                sides,
                units(0, 1),
                pipeline_client::TradeMode::ExactIn,
            )
            .unwrap();
        let slots = swap
            .accounts
            .iter_mut()
            .filter(|meta| meta.pubkey == market.addresses.authority)
            .map(|meta| meta.pubkey = market.market_state)
            .count();
        assert_eq!(slots, 1);
        assert_refused(env.send_meta(&[swap], &[&trader]), E::WrongAccount);
    }
    // The instructions an LP or a keeper calls check the vault authority's address in their
    // accounts (Anchor's ConstraintSeeds, 2006).
    let caller = Keypair::new();
    env.svm.airdrop(&caller.pubkey(), SOL).unwrap();
    let rebalance = env.rebalance_instruction(&posing, &caller.pubkey());
    assert_anchor_error(env.send_meta(&[rebalance], &[&caller]), 2006);
    for payout in [Payout::Cash, Payout::InKind] {
        let mut remove =
            env.remove_liquidity_instruction(&posing, &lp.pubkey(), 1_000, [0, 0], payout);
        remove.accounts[remove::position("lp_shares")].pubkey = shares;
        assert_anchor_error(env.send_meta(&[remove], &[&lp]), 2006);
    }
    let mut lent_alone = env.remove_lent_side_instruction(&posing, &lp.pubkey(), 1_000, [0, 0]);
    lent_alone.accounts[remove::position("lp_shares")].pubkey = shares;
    assert_anchor_error(env.send_meta(&[lent_alone], &[&lp]), 2006);
}

/// Rewrites a market state's bytes in the VM.
fn edit_state(env: &mut Env, market: &Market, edit: impl FnOnce(&mut [u8])) {
    let mut account = env.svm.get_account(&market.market_state).unwrap();
    edit(&mut account.data);
    env.svm.set_account(market.market_state, account).unwrap();
}

/// Makes a token account's owner `owner` (SPL Token's layout, the owner at 32).
fn set_owner(env: &mut Env, account: &Pubkey, owner: &Pubkey) {
    let mut data = env.svm.get_account(account).unwrap();
    data.data[32..64].copy_from_slice(owner.as_ref());
    env.svm.set_account(*account, data).unwrap();
}

#[test]
fn the_vault_holder_and_the_version_must_agree() {
    // Only creation writes both, always together (version 2 with the state holding its vaults,
    // 1 with the vault authority); a market state where they disagree signs for nothing
    // (`WrongAccount`) rather than take either path.
    for (version, held) in [(SEEDED_MARKET_VERSION, 0u8), (ROUTER_MARKET_VERSION, 1u8)] {
        let mut env = Env::new();
        let (market, lp, shares) = graduated(&mut env, 0);
        let trader = env.funded_wallet(&market, [rebalance::OTHER, units(0, 50)]);
        edit_state(&mut env, &market, |data| {
            data[layout::VERSION] = version;
            data[layout::VAULTS_HELD_BY_STATE] = held;
        });
        for sides in [(0, 1), (1, 0)] {
            assert_refused(
                env.swap(&market, &trader, sides, units(0, 1)),
                E::WrongAccount,
            );
        }
        assert_refused(env.rebalance(&market, None), E::WrongAccount);
        for payout in [Payout::Cash, Payout::InKind] {
            let mut remove =
                env.remove_liquidity_instruction(&market, &lp.pubkey(), 1_000, [0, 0], payout);
            remove.accounts[remove::position("lp_shares")].pubkey = shares;
            env.load_klend();
            assert_refused(env.send_meta(&[remove], &[&lp]), E::WrongAccount);
        }
        let mut lent_alone = env.remove_lent_side_instruction(&market, &lp.pubkey(), 1_000, [0, 0]);
        lent_alone.accounts[remove::position("lp_shares")].pubkey = shares;
        assert_refused(env.send_meta(&[lent_alone], &[&lp]), E::WrongAccount);
        // Nor does it take a deposit it could never pay out.
        let add =
            env.add_liquidity_instruction(&market, &trader.pubkey(), [1_000_000, units(0, 1)], 0);
        assert_refused(env.send_meta(&[add], &[&trader]), E::WrongAccount);
    }
}

#[test]
fn the_market_state_among_a_hooked_payouts_hook_accounts_changes_nothing() {
    // A caller may append the market state, writable, after the hook accounts a payout of the
    // hooked token forwards: Token-2022 passes the hook no signature of it, and the swap pays
    // exactly its quote out of the vault, the books holding (finding L1-02 of #411).
    let mut env = Env::new();
    let (token, _) = env.create_hooked_mint();
    let (market, _, _) = graduated_with(&mut env, 0, (token, TOKEN_2022));
    let trader = env.funded_wallet(&market, [rebalance::OTHER, units(0, 50)]);
    let amount = units(0, 1);
    let quote = env.quote(&market, &exact_in(1, 0, amount)).unwrap();
    let before = env.balance(&market.vaults[0]);
    let mut swap = env
        .swap_instruction(
            &market,
            &trader.pubkey(),
            (1, 0),
            amount,
            pipeline_client::TradeMode::ExactIn,
        )
        .unwrap();
    swap.accounts.push(pipeline_client::AccountMeta::new(
        market.market_state,
        false,
    ));
    env.send_meta(&[swap], &[&trader]).unwrap();
    assert_eq!(env.balance(&market.vaults[0]), before - quote.amount_out);
    let state = env.market_state(&market.market_state);
    assert_eq!(state.reserves[0], env.balance(&market.vaults[0]));
}

#[test]
fn the_markets_own_accounts_are_refused_as_the_lp_recipient() {
    // Shares minted to an account of the market's own would be stranded for good without
    // counting as locked, which naming the vault authority does (`LENDING-118`).
    let mut env = Env::new();
    let token = env.create_mint(&TOKEN);
    let mints = [
        (token, TOKEN),
        (ck(&lending_amm::config::LENT_MINTS[0].mint), TOKEN),
    ];
    let params = InitParams {
        lent_index: 1,
        lp_fee_bps: 30,
    };
    let amounts = [rebalance::OTHER, units(0, 50)];
    let launch = env.launch(mints, amounts);
    let a = launch.addresses(&params);
    for own in [
        a.market_state,
        a.vaults[0],
        a.vaults[1],
        a.ctoken_account,
        a.lp_mint,
    ] {
        assert_refused(
            env.graduate(&launch, &params, amounts, &own).map(|_| ()),
            E::WrongAccount,
        );
    }
    // The vault authority is the lock, and is taken.
    env.graduate(&launch, &params, amounts, &a.authority)
        .unwrap();
}

#[test]
fn lamports_sent_to_a_vault_before_graduation_never_become_its_balance() {
    // The wrapped SOL vault's address is known at launch; lamports sent there beforehand would
    // otherwise become wrapped SOL in it, so the vault would open holding more than left the
    // escrow, which a launchpad comparing the two may refuse (finding L2-01 of #411). Each vault
    // and the cToken account moves what it held above rent to the market state, where nothing
    // counts it, and the launchpad's payer only ever pays.
    let mut env = Env::new();
    let token = env.create_mint(&TOKEN);
    let mints = [
        (token, TOKEN),
        (ck(&lending_amm::config::LENT_MINTS[0].mint), TOKEN),
    ];
    let params = InitParams {
        lent_index: 1,
        lp_fee_bps: 30,
    };
    let amounts = [rebalance::OTHER, units(0, 50)];
    let launch = env.launch(mints, amounts);
    let a = launch.addresses(&params);
    let sent = SOL;
    let swept = [a.vaults[0], a.vaults[1], a.ctoken_account];
    for address in swept {
        env.svm.airdrop(&address, sent).unwrap();
    }
    let graduated = env
        .graduate(&launch, &params, amounts, &Keypair::new().pubkey())
        .unwrap();
    assert_eq!(graduated.graduation.taken, amounts.to_vec());
    assert_eq!(env.balance(&a.vaults[0]), amounts[0], "the token vault");
    assert_eq!(env.balance(&a.vaults[1]), amounts[1], "the WSOL vault");
    let rent = |env: &Env, address: &Pubkey| {
        let account = env.svm.get_account(address).unwrap();
        (
            account.lamports,
            env.svm
                .minimum_balance_for_rent_exemption(account.data.len()),
        )
    };
    let (held, floor) = rent(&env, &a.vaults[1]);
    assert_eq!(held, floor + amounts[1]);
    for address in [a.vaults[0], a.ctoken_account] {
        let (held, floor) = rent(&env, &address);
        assert_eq!(held, floor, "{address}");
    }
    // What was sent paid those three accounts' rent, and the rest is the market state's.
    let rents: u64 = swept.iter().map(|address| rent(&env, address).1).sum();
    let (held, floor) = rent(&env, &a.market_state);
    assert_eq!(
        held,
        floor + 3 * sent - rents,
        "the market state holds what was sent"
    );
    // The market's books hold only the seed, and it trades.
    let state = env.market_state(&a.market_state);
    assert_eq!(state.reserves, amounts);
    let trader = env.funded_wallet(&graduated.market, [rebalance::OTHER, units(0, 50)]);
    env.swap(&graduated.market, &trader, (0, 1), 1_000_000_000)
        .unwrap();
}

#[test]
fn a_market_seeded_before_411_keeps_its_vault_authority() {
    // A market `pipeline_seed_liquidity` made under an earlier build: version 1, its state a
    // PDA but its vaults and cToken account held by its vault authority. This build signs for
    // it as the vault authority, as every build before did, through every path.
    for lent in 0..lending_amm::config::LENT_MINTS.len() {
        let mut env = Env::new();
        let (market, lp, shares) = graduated(&mut env, lent);
        edit_state(&mut env, &market, |data| {
            data[layout::VERSION] = ROUTER_MARKET_VERSION;
            data[layout::VAULTS_HELD_BY_STATE] = 0;
        });
        for account in token_accounts(&market) {
            set_owner(&mut env, &account, &market.addresses.authority);
        }
        let seen = every_signing_path(&mut env, &market, &lp, shares, lent);
        assert!(seen.iter().all(|&figure| figure > 0), "{seen:?}");
        for account in token_accounts(&market) {
            assert_eq!(
                holder_of(&env, &account),
                (market.addresses.authority, false, false)
            );
        }
    }
}

#[test]
fn a_newer_version_is_refused_by_every_instruction() {
    // A market a later build wrote is never read with this build's meaning
    // (`NewerStateVersion`), whatever it holds.
    let mut env = Env::new();
    let (market, lp, shares) = graduated(&mut env, 0);
    let trader = env.funded_wallet(&market, [rebalance::OTHER, units(0, 50)]);
    let trade = exact_in(0, 1, 1_000_000);
    // Resolved before the edit, which account resolution refuses too.
    let accounts = env.resolve_accounts(&market, &trade).unwrap();
    edit_state(&mut env, &market, |data| {
        data[layout::VERSION] = STATE_VERSION + 1
    });
    assert_refused(env.resolve_accounts(&market, &trade), E::NewerStateVersion);
    assert_refused(
        env.quote_with(&market, &trade, &accounts),
        E::NewerStateVersion,
    );
    assert_refused(
        env.market_info_meta(&market.market_state),
        E::NewerStateVersion,
    );
    assert_refused(
        env.swap(&market, &trader, (0, 1), units(0, 1)),
        E::NewerStateVersion,
    );
    assert_refused(env.rebalance(&market, None), E::NewerStateVersion);
    let add = env.add_liquidity_instruction(&market, &trader.pubkey(), [1_000_000, units(0, 1)], 0);
    assert_refused(env.send_meta(&[add], &[&trader]), E::NewerStateVersion);
    for payout in [Payout::Cash, Payout::InKind] {
        let mut remove =
            env.remove_liquidity_instruction(&market, &lp.pubkey(), 1_000, [0, 0], payout);
        remove.accounts[remove::position("lp_shares")].pubkey = shares;
        assert_refused(env.send_meta(&[remove], &[&lp]), E::NewerStateVersion);
    }
    let mut lent_alone = env.remove_lent_side_instruction(&market, &lp.pubkey(), 1_000, [0, 0]);
    lent_alone.accounts[remove::position("lp_shares")].pubkey = shares;
    assert_refused(env.send_meta(&[lent_alone], &[&lp]), E::NewerStateVersion);
    let mut lock = env.lock_lp_instruction(&market, &lp.pubkey(), 1_000);
    for meta in lock.accounts.iter_mut() {
        if meta.pubkey == lp_shares_account(&lp.pubkey(), &market.market_state) {
            meta.pubkey = shares;
        }
    }
    assert_refused(env.send_meta(&[lock], &[&lp]), E::NewerStateVersion);
}

#[test]
fn a_token_account_the_market_state_owns_is_never_taken_for_its_vault() {
    // Someone opens and funds a token account the market state owns, which the state could
    // sign for: as a swap's output vault it is refused, and it keeps what it holds.
    let mut env = Env::new();
    let (market, _, _) = graduated(&mut env, 0);
    let decoys = [0, 1].map(|i| {
        write_token_account(
            &mut env.svm,
            &market.mints[i],
            &market.token_programs[i],
            &market.market_state,
            units(0, 5),
        )
        .unwrap()
    });
    let trader = env.funded_wallet(&market, [rebalance::OTHER, units(0, 50)]);
    for (input, output) in [(0, 1), (1, 0)] {
        let mut swap = env
            .swap_instruction(
                &market,
                &trader.pubkey(),
                (input, output),
                units(0, 1),
                pipeline_client::TradeMode::ExactIn,
            )
            .unwrap();
        // The resolved output vault, writable, after the router's ten fixed accounts.
        let resolved = swap
            .accounts
            .iter_mut()
            .find(|meta| meta.pubkey == market.vaults[output] && meta.is_writable)
            .unwrap();
        resolved.pubkey = decoys[output];
        assert!(env.send_meta(&[swap], &[&trader]).is_err());
    }
    for (i, decoy) in decoys.iter().enumerate() {
        assert_eq!(env.balance(decoy), units(0, 5), "decoy {i}");
    }
}
