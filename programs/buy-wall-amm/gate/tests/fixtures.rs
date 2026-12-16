//! The fixtures the repo keeps (docs/spec/pool4-for-solana.md, "Fixtures in CI"): a saved
//! market state for every layout version ever deployed, with its mints and vaults, each
//! passing the gate's checks against the current build.

use buy_wall_amm::state::DEPLOYED_LAYOUT_VERSIONS;
use buy_wall_gate::{check, programs, release::Release};

#[test]
fn every_fixture_passes_the_gate_against_the_current_build() {
    let build = programs::current_build();
    let router = programs::pinned_router();
    let release = Release::read(&programs::release_path()).unwrap();
    for (path, snapshot) in programs::fixtures() {
        let report = check::run(&snapshot, &build, Some(&router), &release);
        assert!(report.passed(), "{}:\n{report}", path.display());
    }
}

/// Layout versions this tree writes that no cluster held when it was written, so their fixture
/// is synthetic until the devnet deploy saves a real market of them (`POOL4-20`). None now:
/// version 2, a market `pipeline_seed_liquidity` created (#410), waited here until its devnet
/// graduation was saved in `layout-2-devnet.json`. The test below fails once a real fixture
/// holds a version listed here, so an exception goes with its fixture.
const AWAITING_A_REAL_FIXTURE: &[u8] = &[];

#[test]
fn every_deployed_layout_version_has_a_fixture_with_its_mints_and_vaults() {
    let fixtures = programs::fixtures();
    for version in DEPLOYED_LAYOUT_VERSIONS {
        let holding: Vec<_> = fixtures
            .iter()
            .filter(|(_, s)| s.markets.iter().any(|m| m.layout_version == *version))
            .collect();
        assert!(
            !holding.is_empty(),
            "no fixture holds a layout version {version} market"
        );
        // Every deployed version has one taken from a real market, not only a synthetic one
        // (POOL4-20): layout version 1's is the devnet demo market.
        let real = holding.iter().any(|(_, s)| !s.synthetic);
        if AWAITING_A_REAL_FIXTURE.contains(version) {
            assert!(
                !real,
                "a real fixture holds layout version {version}: remove it from AWAITING_A_REAL_FIXTURE"
            );
        } else {
            assert!(
                real,
                "no fixture of a real market holds a layout version {version} market"
            );
        }
    }
    for (path, snapshot) in &fixtures {
        let addresses: Vec<&str> = snapshot
            .accounts
            .iter()
            .map(|a| a.address.as_str())
            .collect();
        for market in &snapshot.markets {
            assert!(
                addresses.contains(&market.market_state.as_str()),
                "{}",
                path.display()
            );
            assert!(
                addresses.contains(&market.market.as_str()),
                "{}",
                path.display()
            );
        }
        // A fixture leaves the programs out: CI loads the pinned router and the build under test.
        assert!(
            snapshot.clone().without_programs().unwrap().accounts.len() == snapshot.accounts.len()
        );
        // A fixture is a real cluster's snapshot or is marked synthetic (POOL4-20).
        assert!(
            snapshot.synthetic || snapshot.cluster.name.is_some(),
            "{}",
            path.display()
        );
        let mints_and_vaults = snapshot.markets.len() * 4;
        assert!(
            snapshot.accounts.len() > mints_and_vaults,
            "{}",
            path.display()
        );
    }
}

#[test]
fn every_deployed_stake_layout_version_has_a_fixture_with_a_pool_and_positions() {
    use buy_wall_amm::stake_state::DEPLOYED_STAKE_LAYOUT_VERSIONS;
    let fixtures = programs::fixtures();
    for version in DEPLOYED_STAKE_LAYOUT_VERSIONS {
        // The fixtures whose markets hold a stake pool of this layout version and positions.
        let holding: Vec<_> = fixtures
            .iter()
            .filter(|(_, snapshot)| {
                snapshot.markets.iter().any(|market| {
                    let version_of = |address: &str| {
                        snapshot
                            .accounts
                            .iter()
                            .find(|a| a.address == address)
                            .map(|a| a.decode().unwrap().1.data[8])
                    };
                    market.stake_pool.as_deref().and_then(version_of) == Some(*version)
                        && !market.stake_positions.is_empty()
                        && market
                            .stake_positions
                            .iter()
                            .all(|p| version_of(p) == Some(*version))
                })
            })
            .collect();
        assert!(
            holding.iter().any(|(_, s)| s.synthetic),
            "no synthetic fixture holds a stake layout version {version} pool with positions"
        );
        // And one from a real cluster: stake layout version 1's is devnet's demo pool.
        assert!(
            holding.iter().any(|(_, s)| !s.synthetic),
            "no fixture of a real cluster holds a stake layout version {version} pool with \
             positions"
        );
    }
}

/// Round 2 finding R2G-02 (#326): release 0.2.0 opened stake pools whose market still pays its
/// reward share to a wallet, which no later build can make, so some stored fixture must keep
/// one for every build to be replayed against; the synthetic stake fixture's market E is that
/// pool, and `synthesize --kind stakes` rebuilds it so.
#[test]
fn sos_r2g_02_a_fixture_keeps_a_pool_whose_market_pays_a_wallet() {
    let fixtures = programs::fixtures();
    let found = fixtures.iter().any(|(_, snapshot)| {
        snapshot.markets.iter().any(|market| {
            let Some(pool) = market.stake_pool.as_deref() else {
                return false;
            };
            let state = snapshot
                .accounts
                .iter()
                .find(|a| a.address == market.market_state)
                .map(|a| a.decode().unwrap().1.data);
            state.is_some_and(|data| {
                let state = bytemuck::from_bytes::<buy_wall_amm::state::MarketState>(
                    &data[8..buy_wall_amm::config::MARKET_STATE_SIZE],
                );
                state.rewards_recipient.to_string() != pool
            })
        })
    });
    assert!(
        found,
        "no fixture keeps a stake pool whose market pays its reward share to a wallet"
    );
}

/// #373: a buy wall market can be a contained token's home market (`HOOK-57` to `HOOK-62`),
/// and no cluster held one when the gate learned them, so a synthetic fixture keeps a contained
/// token's market waiting for its seed, which the gate seeds with the hook kept, and an open
/// one with a stake pool, on which the hook refuses staking (`HOOK-60`); `synthesize --kind
/// contained` rebuilds it.
#[test]
fn a_fixture_keeps_contained_markets_waiting_for_their_seed_and_open_with_a_stake_pool() {
    use buy_wall_amm::state::{MarketState, STATUS_CREATED, STATUS_OPEN};
    use buy_wall_gate::session::is_contained;
    let fixtures = programs::fixtures();
    let mut found = (false, false);
    for (_, snapshot) in &fixtures {
        let data = |address: &str| {
            snapshot
                .accounts
                .iter()
                .find(|a| a.address == address)
                .map(|a| a.decode().unwrap().1.data)
        };
        for market in &snapshot.markets {
            let state = data(&market.market_state).unwrap();
            let state = bytemuck::from_bytes::<MarketState>(
                &state[8..buy_wall_amm::config::MARKET_STATE_SIZE],
            );
            let mint = pipeline_client::Pubkey::new_from_array(state.token_mint.to_bytes());
            if !data(&mint.to_string()).is_some_and(|mint_data| is_contained(&mint, &mint_data)) {
                continue;
            }
            found.0 |= state.status == STATUS_CREATED;
            found.1 |= state.status == STATUS_OPEN && market.stake_pool.is_some();
        }
    }
    assert_eq!(
        found,
        (true, true),
        "a contained market (waiting for its seed, open with a stake pool)"
    );
}
