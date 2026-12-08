//! How a replay brings the lent mints' reserves up to date (`kamino::refresh_all`): through
//! the oracles each reserve's config names, as klend 1.28.1 asks at every refresh, and never
//! past a reserve klend refuses to refresh, except while its lending market's emergency mode
//! stops every refresh under every build or the reserve is deprecated (#345, `LENDING-100`).

mod common;

use lending_amm::config::LENT_MINTS;
use lending_amm::kamino::{lending_market_offsets, offsets};
use lending_gate::kamino::key;
use lending_gate::programs;
use lending_gate::session::Session;
use pipeline_client::Pubkey;

/// The lending market's `price_refresh_trigger_to_max_age_pct` (klend 1.28.0's; 1.28.1 keeps
/// the byte reserved).
const MARKET_PRICE_REFRESH_TRIGGER_PCT: usize = 125;
/// A reserve's `last_update.price_status`.
const RESERVE_PRICE_STATUS: usize = 25;
/// A reserve's `liquidity.market_price_last_updated_ts`.
const RESERVE_PRICE_UPDATED_AT: usize = 264;
/// Every price check klend makes passed.
const ALL_PRICE_CHECKS: u8 = 0b11_1111;
/// A reserve's Pyth price account, in its `config.token_info`.
const TOKEN_INFO_PYTH_PRICE: usize = 5_224;
/// The Pyth receiver, which owns devnet's price update accounts.
const PYTH_RECEIVER: &str = "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ";

/// A session on devnet's Kamino accounts with the current build, nothing refreshed yet.
fn bare_session() -> Session {
    let program = programs::program_id();
    Session::new(common::bare(&programs::current_build(), program), program)
}

fn data(session: &Session, address: &Pubkey) -> Vec<u8> {
    session.svm.get_account(address).unwrap().data
}

fn patch(session: &mut Session, address: &Pubkey, at: usize, bytes: &[u8]) {
    let mut account = session.svm.get_account(address).unwrap();
    account.data[at..at + bytes.len()].copy_from_slice(bytes);
    session.svm.set_account(*address, account).unwrap();
}

fn u64_at(data: &[u8], at: usize) -> u64 {
    u64::from_le_bytes(data[at..at + 8].try_into().unwrap())
}

/// klend prices every reserve from the Pyth account the replay writes where the reserve's config
/// names one: with what the saved price says of itself cleared, the refresh leaves it checked
/// and dated the replay's second, which only a price klend read can do. The lending market's
/// refresh trigger is left at 0, so klend 1.28.0, devnet's, reads the oracle at every refresh as
/// 1.28.1 does, and the replay is shown to work on both.
#[test]
fn each_replay_refreshes_every_reserve_through_the_pyth_oracle_its_config_names() {
    let mut session = bare_session();
    let clock: solana_clock::Clock = session.svm.get_sysvar();
    for entry in &LENT_MINTS {
        let reserve = key(&entry.reserve);
        patch(&mut session, &reserve, RESERVE_PRICE_STATUS, &[0]);
        patch(&mut session, &reserve, RESERVE_PRICE_UPDATED_AT, &[0; 8]);
    }

    let notes = session.refresh_reserves().unwrap();
    assert!(notes.is_empty(), "{notes:?}");

    for entry in &LENT_MINTS {
        let reserve = key(&entry.reserve);
        let after = data(&session, &reserve);
        assert_eq!(u64_at(&after, offsets::LAST_UPDATE_SLOT), clock.slot);
        assert_eq!(after[RESERVE_PRICE_STATUS], ALL_PRICE_CHECKS, "{reserve}");
        assert_eq!(
            u64_at(&after, RESERVE_PRICE_UPDATED_AT),
            clock.unix_timestamp as u64,
            "{reserve}"
        );
        let pyth = Pubkey::new_from_array(
            after[TOKEN_INFO_PYTH_PRICE..TOKEN_INFO_PYTH_PRICE + 32]
                .try_into()
                .unwrap(),
        );
        let oracle = session.svm.get_account(&pyth).expect("the replay wrote it");
        assert_eq!(oracle.owner.to_string(), PYTH_RECEIVER);
        let lending_market = data(&session, &key(&entry.lending_market));
        assert_eq!(lending_market[MARKET_PRICE_REFRESH_TRIGGER_PCT], 0);
    }
}

/// A reserve klend refuses to refresh while its lending market runs is an error, never a note:
/// the replay would otherwise go on with the reserve stale, where every quote and swap fails
/// alike under every build and so passes as the deployed build's own answer.
#[test]
fn a_reserve_klend_refuses_to_refresh_is_an_error() {
    let mut session = bare_session();
    let reserve = key(&LENT_MINTS[0].reserve);
    // A reserve version klend was not built for, which it refuses to refresh.
    patch(
        &mut session,
        &reserve,
        offsets::VERSION,
        &2u64.to_le_bytes(),
    );

    let error = session.refresh_reserves().unwrap_err();
    assert!(
        error.contains(&format!("klend refused to refresh reserve {reserve}")),
        "{error}"
    );
}

/// While a lending market's emergency mode is on, klend refreshes none of its reserves under
/// any build, so the replay notes it and goes on, as the spec has it: every build fails those
/// markets' trades alike, and the gate's own market, with Kamino's stops cleared, still checks
/// the candidate.
#[test]
fn a_lending_market_in_emergency_mode_is_noted_and_the_replay_goes_on() {
    let mut session = bare_session();
    for entry in &LENT_MINTS {
        patch(
            &mut session,
            &key(&entry.lending_market),
            lending_market_offsets::EMERGENCY_MODE,
            &[1],
        );
    }

    let notes = session.refresh_reserves().unwrap();
    assert_eq!(notes.len(), LENT_MINTS.len(), "{notes:?}");
    for note in &notes {
        assert!(note.contains("emergency mode"), "{note}");
    }
}

/// A deprecated reserve, which klend refreshes no more and whose rate never moves again, so the
/// program needs it fresh no more, is noted and the replay goes on with the other reserves.
#[test]
fn a_deprecated_reserve_is_noted_and_the_others_are_refreshed() {
    let mut session = bare_session();
    let clock: solana_clock::Clock = session.svm.get_sysvar();
    let deprecated = key(&LENT_MINTS[0].reserve);
    patch(
        &mut session,
        &deprecated,
        offsets::VERSION,
        &lending_amm::kamino::DEPRECATED_RESERVE_VERSION.to_le_bytes(),
    );

    let notes = session.refresh_reserves().unwrap();
    assert_eq!(notes.len(), 1, "{notes:?}");
    assert!(
        notes[0].contains(&deprecated.to_string()) && notes[0].contains("deprecated"),
        "{notes:?}"
    );
    for entry in &LENT_MINTS[1..] {
        let reserve = data(&session, &key(&entry.reserve));
        assert_eq!(u64_at(&reserve, offsets::LAST_UPDATE_SLOT), clock.slot);
    }
}

/// The run refuses a snapshot in which klend refuses to refresh a reserve, naming the reserve,
/// rather than passing its markets on quotes both builds refuse alike.
#[test]
fn a_snapshot_whose_reserve_klend_refuses_to_refresh_is_refused() {
    let build = programs::current_build();
    let (session, markets) = common::with_markets(&build);
    let mut snapshot = common::snapshot(session, &markets);
    let reserve = key(&LENT_MINTS[0].reserve);
    let saved = snapshot
        .accounts
        .iter_mut()
        .find(|a| a.address == reserve.to_string())
        .unwrap();
    let (address, mut account) = saved.decode().unwrap();
    account.data[offsets::VERSION..offsets::VERSION + 8].copy_from_slice(&2u64.to_le_bytes());
    *saved = lending_gate::snapshot::SavedAccount::new(&address, &account);

    let report = common::run(&snapshot, &build);
    assert!(!report.passed(), "{report}");
    let error = report.setup_error.as_deref().unwrap_or_default();
    assert!(
        error.contains(&format!("klend refused to refresh reserve {reserve}")),
        "{report}"
    );
}
