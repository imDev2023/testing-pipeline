//! A passing run against a cluster records the build's executable hash, and the deploy
//! script accepts only a build with a passing record against the cluster it deploys to,
//! made against the build deployed there now and covering every market there now.

use buy_wall_gate::record::{self, Record, Target};

fn scratch_dir(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "buy-wall-gate-{name}-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

const DEVNET: &str = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";

fn passing() -> Record {
    Record {
        program: "BmXEmoN2PubGxDFae8BzxKZv4ZPaXULWYVGGLHsZg4V6".into(),
        genesis_hash: DEVNET.into(),
        cluster: Some("devnet".into()),
        url: "https://api.devnet.solana.com".into(),
        slot: 523_000_000,
        unix_timestamp: 1_763_280_000,
        recorded_at: 1_763_280_100,
        candidate_sha256: "c".repeat(64),
        deployed_sha256: Some("d".repeat(64)),
        market_states: vec!["A".into(), "B".into()],
        stake_pools: vec!["P".into()],
        pricing_change_declared: false,
        stake_change_declared: false,
        shared_failures: vec![],
        own_market: true,
        contained_hook_sha256: Some("h".repeat(64)),
    }
}

fn target() -> Target {
    Target {
        program: "BmXEmoN2PubGxDFae8BzxKZv4ZPaXULWYVGGLHsZg4V6".into(),
        genesis_hash: DEVNET.into(),
        candidate_sha256: "c".repeat(64),
        deployed_sha256: Some("d".repeat(64)),
        market_states: vec!["A".into(), "B".into()],
        stake_pools: vec!["P".into()],
    }
}

#[test]
fn a_passing_record_is_kept_per_cluster_and_found_for_the_same_build_state_and_markets() {
    let dir = scratch_dir("found");
    record::append(&dir, &passing()).unwrap();
    assert!(dir.join("devnet.json").exists());
    assert_eq!(record::find(&dir, &target()).unwrap(), passing());
}

#[test]
fn a_local_validators_records_go_to_a_file_named_after_its_genesis_hash() {
    let dir = scratch_dir("local");
    let local = Record {
        genesis_hash: "8XgSpTzQ4TaqxaMxyVkeU9GsFpv5Gq9JCvbFJv1Q7mFB".into(),
        cluster: None,
        ..passing()
    };
    record::append(&dir, &local).unwrap();
    assert!(dir.join("local-8XgSpTzQ.json").exists());
}

#[test]
fn the_deploy_is_refused_without_a_passing_record_for_this_build_on_this_cluster() {
    let dir = scratch_dir("refused");
    let none = record::find(&dir, &target()).unwrap_err();
    assert!(none.contains("no passing release gate run"), "{none}");
    record::append(&dir, &passing()).unwrap();

    let other_build = Target {
        candidate_sha256: "e".repeat(64),
        ..target()
    };
    assert!(record::find(&dir, &other_build).is_err());

    let other_cluster = Target {
        genesis_hash: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d".into(),
        ..target()
    };
    assert!(record::find(&dir, &other_cluster).is_err());
}

#[test]
fn a_record_made_against_another_deployed_build_or_fewer_markets_no_longer_counts() {
    let dir = scratch_dir("stale");
    record::append(&dir, &passing()).unwrap();

    let upgraded_since = Target {
        deployed_sha256: Some("f".repeat(64)),
        ..target()
    };
    let error = record::find(&dir, &upgraded_since).unwrap_err();
    assert!(error.contains("deployed build"), "{error}");

    let new_market = Target {
        market_states: vec!["A".into(), "B".into(), "C".into()],
        ..target()
    };
    let error = record::find(&dir, &new_market).unwrap_err();
    assert!(error.contains("C"), "{error}");
}

#[test]
fn the_newest_passing_record_that_fits_is_the_one_found() {
    let dir = scratch_dir("newest");
    let older = Record {
        recorded_at: 1,
        ..passing()
    };
    record::append(&dir, &older).unwrap();
    record::append(&dir, &passing()).unwrap();
    assert_eq!(
        record::find(&dir, &target()).unwrap().recorded_at,
        passing().recorded_at
    );
}

#[test]
fn sos_h097_a_record_from_a_gate_that_traded_no_market_of_its_own_no_longer_counts() {
    // A pass recorded by the gate before POOL4-53, which on a cluster with no market checked
    // nothing: saved without the field, as that gate wrote it.
    let dir = scratch_dir("vacuous");
    let vacuous = Record {
        market_states: vec![],
        stake_pools: vec![],
        ..passing()
    };
    let mut json = serde_json::to_value(vec![vacuous]).unwrap();
    json[0]
        .as_object_mut()
        .unwrap()
        .remove("own_market")
        .unwrap();
    std::fs::write(dir.join("devnet.json"), json.to_string()).unwrap();
    let empty = Target {
        market_states: vec![],
        stake_pools: vec![],
        ..target()
    };
    let error = record::find(&dir, &empty).unwrap_err();
    assert!(error.contains("market of its own"), "{error}");

    // The same run by today's gate counts.
    record::append(
        &dir,
        &Record {
            market_states: vec![],
            stake_pools: vec![],
            recorded_at: passing().recorded_at + 1,
            ..passing()
        },
    )
    .unwrap();
    assert!(record::find(&dir, &empty).unwrap().own_market);
}

/// Review finding S019 (#326): a record covered the markets there were when the gate ran,
/// but a stake pool anyone opened since on one of those markets was never replayed by the
/// candidate, and the record still counted. A record now names the pools it replayed and
/// stops counting once a pool it did not replay exists, as for a new market; a record from
/// before stake pools, which names none, counts only while there are none.
#[test]
fn sos_s019_a_record_no_longer_counts_after_a_stake_pool_opens() {
    let dir = scratch_dir("new-pool");
    record::append(&dir, &passing()).unwrap();
    let new_pool = Target {
        stake_pools: vec!["P".into(), "Q".into()],
        ..target()
    };
    let error = record::find(&dir, &new_pool).unwrap_err();
    assert!(
        error.contains("stake pool") && error.contains("Q"),
        "{error}"
    );

    let dir = scratch_dir("before-pools");
    let mut json = serde_json::to_value(vec![Record {
        stake_pools: vec![],
        ..passing()
    }])
    .unwrap();
    assert!(
        json[0].get("stake_pools").is_none(),
        "an empty list is left out"
    );
    json[0]["market_states"] = serde_json::json!(["A", "B"]);
    std::fs::write(dir.join("devnet.json"), json.to_string()).unwrap();
    assert!(record::find(&dir, &target()).is_err());
    let no_pools = Target {
        stake_pools: vec![],
        ..target()
    };
    assert!(record::find(&dir, &no_pools).is_ok());
}

/// #373: every run of the gate also makes a contained token's market of its own (`HOOK-60`); a
/// pass recorded by the gate before it, which never tested the candidate on a contained token,
/// does not cover a deploy, while the same run recorded by today's gate does.
#[test]
fn a_record_from_a_gate_that_traded_no_contained_market_of_its_own_does_not_cover_a_deploy() {
    let dir = scratch_dir("no-contained");
    let mut json = serde_json::to_value(vec![passing()]).unwrap();
    json[0]
        .as_object_mut()
        .unwrap()
        .remove("contained_hook_sha256")
        .unwrap();
    std::fs::write(dir.join("devnet.json"), json.to_string()).unwrap();
    // The shared rule still finds it: it covers the markets, the pools and the builds.
    assert!(record::find(&dir, &target()).is_ok());
    let hook = "h".repeat(64);
    let error = buy_wall_gate::cli::covering_record(&dir, &target(), &hook).unwrap_err();
    assert!(error.contains("contained"), "{error}");

    record::append(
        &dir,
        &Record {
            recorded_at: passing().recorded_at + 1,
            ..passing()
        },
    )
    .unwrap();
    let found = buy_wall_gate::cli::covering_record(&dir, &target(), &hook).unwrap();
    assert_eq!(found.contained_hook_sha256, Some(hook));
}

/// Review finding of #373: a pass covers a deploy only while the containment hook the run
/// traded its contained market with is the one a run would use now (the cluster's, where it
/// holds a buy wall home market, else this tree's build): a hook redeployed or rebuilt since
/// means running the gate again.
#[test]
fn a_record_made_with_another_containment_hook_does_not_cover_a_deploy() {
    let dir = scratch_dir("other-hook");
    record::append(&dir, &passing()).unwrap();
    let now = "e".repeat(64);
    let error = buy_wall_gate::cli::covering_record(&dir, &target(), &now).unwrap_err();
    assert!(
        error.contains("containment hook") && error.contains(&now),
        "{error}"
    );
    assert!(buy_wall_gate::cli::covering_record(&dir, &target(), &"h".repeat(64)).is_ok());
}
