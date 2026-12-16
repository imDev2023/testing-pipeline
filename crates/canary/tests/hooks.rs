//! Transfer-hook accounts, resolved as `pipeline-check` resolves them, for every trade of
//! every check (`docs/spec/pipescope-canary.md`, "How a run works"): a market whose token
//! has one of Pipeline's test hooks is bought and sold like any other.

mod common;

use std::collections::HashSet;

use canary::config::{HOOK_ACCOUNT_MAX_BYTES, SNAPSHOT_DATA_MAX_BYTES};
use canary::hooks::refund_sent;
use canary::market::MintFacts;
use canary::{run_market, MarketResults, Outcome, RunOptions, Source};
use common::{
    deploy, whitelist_hooked_market, Cluster, Extensions, Market, SOL, TEST_HOOK, TEST_HOOK_REFILL,
    TOKEN, TOKEN_2022,
};
use pipeline_check::{AccountSize, AccountSource, ClusterInfo, SvmSource};
use pipeline_client::Pubkey;
use solana_account::Account;
use spl_token_2022_interface::extension::transfer_fee::{TransferFee, TransferFeeConfig};

fn run(cluster: &Cluster, market: &Market) -> MarketResults {
    run_market(
        &mut SvmSource::new(cluster.svm.clone()),
        market.market,
        &RunOptions::default(),
    )
    .into_results()
    .expect("a full source never lacks an account")
}

#[test]
fn a_market_whose_token_has_a_whitelist_hook_is_bought_and_sold_at_every_size() {
    let mut cluster = Cluster::new();
    let market = whitelist_hooked_market(&mut cluster);

    let run = run(&cluster, &market);

    for check in ["exit_sizes", "quote_matches_swap", "cost"] {
        let record = run.record(check);
        assert_eq!(record.outcome, Outcome::Pass, "{check}: {}", record.reason);
    }
    let sizes = run.record("exit_sizes").numbers["pairs"][0]["sizes"].clone();
    assert!(
        sizes
            .as_array()
            .unwrap()
            .iter()
            .all(|s| s["sold_back"] == true),
        "{sizes}"
    );
    assert_control_checks_trade_through_the_hook(&run);
}

/// The control checks' own trades pass the hook's accounts too: the direct calls reach the
/// strategy, which refuses them itself, and the mint authority's sale goes through.
fn assert_control_checks_trade_through_the_hook(run: &MarketResults) {
    let direct = run.record("direct_call");
    assert_eq!(direct.outcome, Outcome::Pass, "{}", direct.reason);
    for attempt in direct.numbers["attempts"].as_array().unwrap() {
        assert_eq!(attempt["failure"]["class"], "strategy_refused", "{attempt}");
    }
    let authorities = run.record("token_authorities");
    assert_eq!(authorities.outcome, Outcome::Warn, "{}", authorities.reason);
    let minted = authorities.numbers["actions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["power"] == "mint_authority")
        .unwrap();
    assert!(
        minted["sales"][0]["received"].as_u64().unwrap() > 0,
        "{minted}"
    );
}

#[test]
fn a_market_whose_token_has_the_refill_hook_is_bought_and_sold_at_every_size() {
    let mut cluster = Cluster::new();
    let admin = cluster.admin_key();
    deploy(
        &mut cluster.svm,
        TEST_HOOK_REFILL,
        "test_hook_refill",
        Some(admin),
    );
    let token = cluster.create_mint_2022(
        6,
        &Extensions {
            transfer_hook: Some((TEST_HOOK_REFILL, Some(admin))),
            ..Extensions::default()
        },
    );
    let (stash, _) = cluster.init_refill_hook(&token, 0);
    let market = cluster.sol_market_of(token);
    // A stash for the trades' transfers to empty.
    cluster.edit(&stash, |data| {
        data[64..72].copy_from_slice(&1_000u64.to_le_bytes())
    });

    let run = run(&cluster, &market);

    for check in ["exit_sizes", "quote_matches_swap", "cost"] {
        let record = run.record(check);
        assert_eq!(record.outcome, Outcome::Pass, "{check}: {}", record.reason);
    }
    assert_control_checks_trade_through_the_hook(&run);
}

/// Pipeline 0.5's `pipeline-check` resolves one list per mint from every transfer a swap
/// makes, as the hosted API does, and so does Canary: here Pipeline's fee is taken in the
/// hooked token on a sale (the market has no wrapped SOL), and the hook's accounts depend on
/// each transfer's destination and amount, so a list resolved for the trade alone leaves out
/// what the fee transfer needs and every sale fails.
#[test]
fn a_market_whose_hook_needs_accounts_for_pipelines_fee_transfer_is_bought_and_sold() {
    let mut cluster = Cluster::new();
    let admin = cluster.admin_key();
    deploy(&mut cluster.svm, TEST_HOOK, "test_hook", Some(admin));
    let token = cluster.create_mint_2022(
        6,
        &Extensions {
            transfer_hook: Some((TEST_HOOK, Some(admin))),
            ..Extensions::default()
        },
    );
    cluster.init_seeded_test_hook(&TEST_HOOK, &token);
    let other = cluster.create_mint(6);
    let market = cluster.cp_market_on(
        (other, TOKEN),
        (token, TOKEN_2022),
        30,
        (1_000_000_000_000, 1_000_000_000_000),
    );
    cluster.set_supply(&token, 100_000_000_000_000);

    let run = run(&cluster, &market);

    for check in ["exit_sizes", "quote_matches_swap", "cost"] {
        let record = run.record(check);
        assert_eq!(record.outcome, Outcome::Pass, "{check}: {}", record.reason);
    }
}

fn mint_with_fee(bps: u16) -> MintFacts {
    let fee = TransferFee {
        epoch: 0.into(),
        maximum_fee: u64::MAX.into(),
        transfer_fee_basis_points: bps.into(),
    };
    MintFacts {
        address: Pubkey::new_unique(),
        token_program: TOKEN_2022,
        decimals: 6,
        supply: 0,
        mint_authority: None,
        freeze_authority: None,
        transfer_fee: Some(TransferFeeConfig {
            older_transfer_fee: fee,
            newer_transfer_fee: fee,
            ..TransferFeeConfig::default()
        }),
        transfer_hook: None,
        permanent_delegate: None,
        pause_authority: None,
    }
}

/// The refund a hook is called with is what the strategy transfers back, before the
/// refund's own transfer fee; the quoter's `amount_in - net_sent` is what the trader
/// gets back after it, which a hook seeded by the amount would not recognise.
#[test]
fn a_refund_is_what_the_strategy_sends_back_before_its_transfer_fee() {
    let input = mint_with_fee(100);
    let (amount_in, kept) = (10_000, 5_000);
    // 1% of 10,000 is withheld on the way in, so 9,900 reaches the vault.
    let sent = refund_sent(&input, 0, amount_in, kept);
    assert_eq!(sent, 4_900);
    // As the quoter counts it: the trader gets back the refund less its 1% fee (49).
    let net_sent = amount_in - (sent - input.transfer_fee_on(0, sent));
    assert_eq!(amount_in - net_sent, 4_851);
    // Without a transfer fee the two are the same.
    let mut plain = input.clone();
    plain.transfer_fee = None;
    assert_eq!(refund_sent(&plain, 0, amount_in, kept), amount_in - kept);
}

/// A source that tells apart the accounts downloaded whole from those only sized, as an RPC
/// source sizes them without their data, and can fail the first read of one account.
struct Downloads {
    inner: SvmSource,
    whole: HashSet<Pubkey>,
    /// The first read naming any of these fails.
    fail_first_read_of: Vec<Pubkey>,
}

impl Downloads {
    fn new(cluster: &Cluster) -> Self {
        Downloads {
            inner: SvmSource::new(cluster.svm.clone()),
            whole: HashSet::new(),
            fail_first_read_of: vec![],
        }
    }
}

impl AccountSource for Downloads {
    fn get_accounts(&mut self, keys: &[Pubkey]) -> Result<Vec<Option<Account>>, String> {
        if keys.iter().any(|k| self.fail_first_read_of.contains(k)) {
            self.fail_first_read_of.clear();
            return Err("the connection dropped".to_string());
        }
        self.whole.extend(keys.iter().copied());
        self.inner.get_accounts(keys)
    }

    fn cluster_info(&mut self) -> Result<ClusterInfo, String> {
        self.inner.cluster_info()
    }

    fn account_sizes(
        &mut self,
        keys: &[Pubkey],
        max_download: usize,
    ) -> Result<Vec<Option<AccountSize>>, String> {
        self.inner.account_sizes(keys, max_download)
    }
}

impl Source for Downloads {}

/// `pipeline-check` 0.5's own budget for the hook accounts it copies (`MAX_HOOK_ACCOUNT_BYTES`
/// in its `clone.rs`, private there).
const PIPELINE_CHECK_HOOK_BYTES: usize = 32 << 20;
/// The largest account a program can make.
const LARGE: usize = 10 << 20;
/// Eight such accounts, 80 MiB, more than the copy's budget and Canary's together.
const LARGE_ACCOUNTS: usize = 8;

/// A Token-2022 mint whose transfer hook is Pipeline's `test-hook`, approving every
/// transfer given its list.
fn hooked_mint(cluster: &mut Cluster) -> Pubkey {
    let admin = cluster.admin_key();
    if cluster.svm.get_account(&TEST_HOOK).is_none() {
        deploy(&mut cluster.svm, TEST_HOOK, "test_hook", Some(admin));
    }
    let token = cluster.create_mint_2022(
        6,
        &Extensions {
            transfer_hook: Some((TEST_HOOK, Some(admin))),
            ..Extensions::default()
        },
    );
    // No whitelist: the hook approves every transfer given its list.
    cluster.init_test_hook(&TEST_HOOK, &token, &[]);
    token
}

/// Rewrites `mint`'s list, once its market exists, to name `accounts` as fixed accounts.
fn name_in_list(cluster: &mut Cluster, mint: &Pubkey, accounts: &[Pubkey]) {
    let validation = pipeline_check::hooks::validation_address(&TEST_HOOK, mint);
    let mut list = cluster.svm.get_account(&validation).unwrap();
    list.data = fixed_list(accounts);
    cluster.svm.set_account(validation, list).unwrap();
}

/// A wrapped SOL market whose token's hook list names `accounts`.
fn market_whose_hook_names(cluster: &mut Cluster, accounts: &[Pubkey]) -> Market {
    let token = hooked_mint(cluster);
    let market = cluster.sol_market_of(token);
    name_in_list(cluster, &token, accounts);
    market
}

/// A new account holding `len` bytes.
fn account_of(cluster: &mut Cluster, len: usize) -> Pubkey {
    let key = Pubkey::new_unique();
    cluster
        .svm
        .set_account(
            key,
            Account {
                lamports: SOL,
                data: vec![0; len],
                owner: Pubkey::new_unique(),
                executable: false,
                rent_epoch: 0,
            },
        )
        .unwrap();
    key
}

fn run_on(source: &mut Downloads, market: &Market) -> MarketResults {
    run_market(source, market.market, &RunOptions::default())
        .into_results()
        .expect("a full source never lacks an account")
}

/// Whether the run's notes say Canary left `key` out of a hook's accounts for `limit`: its
/// own hook budget ("a run loads for transfer hooks") or what one snapshot carries.
fn left_out_for(run: &MarketResults, key: &Pubkey, limit: &str) -> bool {
    run.notes.iter().any(|note| {
        note.contains(&key.to_string()) && note.contains("was not loaded") && note.contains(limit)
    })
}

const FOR_HOOKS: &str = "a run loads for transfer hooks";
const FOR_SNAPSHOTS: &str = "one snapshot carries";

/// `pipeline-check` 0.5 copies at most this many accounts for a market's hooks
/// (`MAX_HOOK_ACCOUNTS` in its `clone.rs`, private there).
const PIPELINE_CHECK_HOOK_ACCOUNTS: usize = 64;

/// As many one-byte accounts as the copy clones for hooks at most: named first in a list,
/// they take the copy's whole count, so it clones none of what the list names after them
/// and Canary's own budget is what holds those back.
fn copy_fillers(cluster: &mut Cluster) -> Vec<Pubkey> {
    (0..PIPELINE_CHECK_HOOK_ACCOUNTS)
        .map(|_| account_of(cluster, 1))
        .collect()
}

/// The data of the accounts `source` downloaded whole, in bytes.
fn downloaded_bytes(cluster: &Cluster, source: &Downloads) -> usize {
    source
        .whole
        .iter()
        .filter_map(|k| cluster.svm.get_account(k))
        .map(|a| a.data.len())
        .sum()
}

/// A token's hook list is its issuer's, and can name any accounts: here, after accounts
/// that take the copy's whole count, eight of the largest an account can be. Canary loads
/// what fits its byte budget (`CANARY-77`), sizing each account before reading it, and names
/// in the run's notes every account it left out.
#[test]
fn a_hook_list_naming_more_than_the_byte_budget_loads_no_more_than_it() {
    let mut cluster = Cluster::new();
    let mut named = copy_fillers(&mut cluster);
    let large: Vec<Pubkey> = (0..LARGE_ACCOUNTS)
        .map(|_| account_of(&mut cluster, LARGE))
        .collect();
    named.extend(&large);
    let market = market_whose_hook_names(&mut cluster, &named);
    let mut source = Downloads::new(&cluster);

    let run = run_on(&mut source, &market);

    let left_out: Vec<&Pubkey> = large.iter().filter(|k| !source.whole.contains(k)).collect();
    assert_eq!(
        left_out.len(),
        LARGE_ACCOUNTS - HOOK_ACCOUNT_MAX_BYTES / LARGE,
        "{:#?}",
        run.notes
    );
    for key in left_out {
        assert!(
            left_out_for(&run, key, FOR_HOOKS),
            "no note names {key}: {:#?}",
            run.notes
        );
    }
}

/// #413's list, eight of the largest accounts with nothing before them: the copy clones what
/// fits its own budget, and Canary then loads only what keeps all the run read within what
/// one snapshot carries (`CANARY-81`), less than its own budget would allow, so a hosted run
/// can carry the same; the rest is noted as left out for that.
#[test]
fn a_run_reads_no_more_than_one_snapshot_carries() {
    let mut cluster = Cluster::new();
    let large: Vec<Pubkey> = (0..LARGE_ACCOUNTS)
        .map(|_| account_of(&mut cluster, LARGE))
        .collect();
    let market = market_whose_hook_names(&mut cluster, &large);
    let mut source = Downloads::new(&cluster);

    let run = run_on(&mut source, &market);

    let read = downloaded_bytes(&cluster, &source);
    assert!(read <= SNAPSHOT_DATA_MAX_BYTES, "{read}");
    assert!(
        read + LARGE > SNAPSHOT_DATA_MAX_BYTES,
        "{read}: room for one more"
    );
    let left_out: Vec<&Pubkey> = large.iter().filter(|k| !source.whole.contains(k)).collect();
    let by_canary: Vec<&&Pubkey> = left_out
        .iter()
        .filter(|k| left_out_for(&run, k, FOR_SNAPSHOTS))
        .collect();
    assert!(!by_canary.is_empty(), "{:#?}", run.notes);
    assert!(
        large.len() - left_out.len() > PIPELINE_CHECK_HOOK_BYTES / LARGE,
        "Canary loaded none: {:#?}",
        run.notes
    );
}

/// An account whose read fails stays charged to the budget: the next load reads it again,
/// and that read is not free, so a later list's accounts get no more than is left. Here
/// both of a market's mints have hooks, with lists of their own: the copy's whole count goes
/// to the first list's small accounts, and Canary's first read of the large ones fails once.
#[test]
fn a_hook_account_whose_read_failed_stays_charged_to_the_budget() {
    let mut cluster = Cluster::new();
    let (first, second) = (hooked_mint(&mut cluster), hooked_mint(&mut cluster));
    let market = cluster.cp_market_on(
        (first, TOKEN_2022),
        (second, TOKEN_2022),
        30,
        (1_000_000_000_000, 1_000_000_000_000),
    );
    cluster.set_supply(&first, 100_000_000_000_000);
    cluster.set_supply(&second, 100_000_000_000_000);
    let fillers = copy_fillers(&mut cluster);
    let firsts: Vec<Pubkey> = (0..4).map(|_| account_of(&mut cluster, LARGE)).collect();
    let seconds: Vec<Pubkey> = (0..3).map(|_| account_of(&mut cluster, LARGE)).collect();
    name_in_list(&mut cluster, &first, &[fillers, firsts.clone()].concat());
    name_in_list(&mut cluster, &second, &seconds);
    let for_canary: Vec<Pubkey> = firsts.iter().chain(&seconds).copied().collect();
    let mut source = Downloads::new(&cluster);
    source.fail_first_read_of = for_canary.clone();

    let run = run_on(&mut source, &market);

    assert!(
        run.notes
            .iter()
            .any(|n| n.contains("the connection dropped")),
        "{:#?}",
        run.notes
    );
    let left_out: Vec<&Pubkey> = for_canary
        .iter()
        .filter(|k| !source.whole.contains(k))
        .collect();
    assert_eq!(
        left_out.len(),
        for_canary.len() - HOOK_ACCOUNT_MAX_BYTES / LARGE,
        "{:#?}",
        run.notes
    );
    for key in left_out {
        assert!(left_out_for(&run, key, FOR_HOOKS), "{:#?}", run.notes);
    }
}

/// A list that names an upgradeable program's ProgramData and the program itself charges
/// the ProgramData once, so the rest of the budget still holds accounts that fill it
/// exactly.
#[test]
fn a_programs_data_named_beside_it_is_charged_once() {
    let mut cluster = Cluster::new();
    let admin = cluster.admin_key();
    // Accounts that take the copy's whole count, so it leaves the rest to Canary.
    let mut accounts = copy_fillers(&mut cluster);
    deploy(
        &mut cluster.svm,
        TEST_HOOK_REFILL,
        "test_hook_refill",
        Some(admin),
    );
    let program_data = pipeline_client::pda::program_data(&TEST_HOOK_REFILL);
    let program_len = cluster
        .svm
        .get_account(&TEST_HOOK_REFILL)
        .unwrap()
        .data
        .len();
    let data_len = cluster.svm.get_account(&program_data).unwrap().data.len();
    accounts.extend([program_data, TEST_HOOK_REFILL]);
    // Then accounts that take exactly what is left of Canary's budget.
    let rest = HOOK_ACCOUNT_MAX_BYTES - data_len - program_len;
    let part = rest / 4;
    let filling: Vec<Pubkey> = (0..4)
        .map(|i| account_of(&mut cluster, if i == 3 { rest - 3 * part } else { part }))
        .collect();
    accounts.extend(&filling);
    let market = market_whose_hook_names(&mut cluster, &accounts);
    let mut source = Downloads::new(&cluster);

    let run = run_on(&mut source, &market);

    for key in [program_data, TEST_HOOK_REFILL].iter().chain(&filling) {
        assert!(
            source.whole.contains(key),
            "{key} not loaded: {:#?}",
            run.notes
        );
        assert!(
            !left_out_for(&run, key, "was not loaded"),
            "{:#?}",
            run.notes
        );
    }
}

/// An extra-account-meta list for the Execute instruction naming `keys` as fixed,
/// read-only accounts.
fn fixed_list(keys: &[Pubkey]) -> Vec<u8> {
    const ENTRY_LEN: usize = 35;
    let mut data = pipeline_client::hooks::EXECUTE_DISCRIMINATOR.to_vec();
    data.extend_from_slice(&((4 + keys.len() * ENTRY_LEN) as u32).to_le_bytes());
    data.extend_from_slice(&(keys.len() as u32).to_le_bytes());
    for key in keys {
        data.push(0);
        data.extend_from_slice(key.as_ref());
        data.extend_from_slice(&[0, 0]);
    }
    data
}

/// Posts a snapshot body to the container's endpoint, as the `CanaryRun` Durable Object does.
async fn post(body: String) -> (axum::http::StatusCode, serde_json::Value) {
    use http_body_util::BodyExt;
    use tower::ServiceExt;
    let response = canary::http::router()
        .oneshot(
            axum::http::Request::post("/run")
                .header("content-type", "application/json")
                .body(axum::body::Body::from(body))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let answer = serde_json::from_slice(&bytes)
        .unwrap_or_else(|_| serde_json::json!({ "body": String::from_utf8_lossy(&bytes) }));
    (status, answer)
}

/// What a hosted run posted and was answered, round by round.
struct Hosted {
    answer: serde_json::Value,
    /// Every snapshot posted, in order.
    posted: Vec<canary::source::Snapshot>,
    /// The largest body posted, in bytes.
    largest_body: usize,
}

/// Drives `snapshot` through the endpoint as the `CanaryRun` Durable Object does
/// (`apps/terminal-api/src/canarySnapshot.ts`, `addMissing`): each `missing` answer's
/// `addresses` are read whole from the cluster and its `sizes` only sized, at most
/// `SNAPSHOT_ROUNDS` posts.
async fn hosted(cluster: &Cluster, mut snapshot: canary::source::Snapshot) -> Hosted {
    use canary::source::{SnapshotAccount, SnapshotSize};
    let mut posted = vec![];
    let mut largest_body = 0;
    loop {
        let body = serde_json::to_string(&snapshot).unwrap();
        largest_body = largest_body.max(body.len());
        let (status, answer) = post(body).await;
        posted.push(snapshot.clone());
        assert_eq!(
            status,
            axum::http::StatusCode::OK,
            "round {}: {answer}",
            snapshot.round
        );
        if answer["status"] != "missing" {
            return Hosted {
                answer,
                posted,
                largest_body,
            };
        }
        assert!(
            snapshot.round < canary::config::SNAPSHOT_ROUNDS,
            "missing after the last round: {answer}"
        );
        let addresses = |field: &str| -> Vec<Pubkey> {
            answer[field]
                .as_array()
                .map(|a| {
                    a.iter()
                        .map(|k| k.as_str().unwrap().parse().unwrap())
                        .collect()
                })
                .unwrap_or_default()
        };
        for key in addresses("addresses") {
            let account = cluster.svm.get_account(&key);
            snapshot.accounts.insert(
                key.to_string(),
                account.as_ref().map(SnapshotAccount::from_account),
            );
        }
        for key in addresses("sizes") {
            let size = cluster.svm.get_account(&key).map(|a| SnapshotSize {
                len: a.data.len(),
                owner: a.owner.to_string(),
                executable: a.executable,
            });
            snapshot.sizes.insert(key.to_string(), size);
        }
        snapshot.round += 1;
        snapshot.seed = answer["seed"].as_str().map(str::to_string);
    }
}

/// The notes of a run that name any of `keys`.
fn notes_naming(notes: &[String], keys: &[Pubkey]) -> Vec<String> {
    notes
        .iter()
        .filter(|note| keys.iter().any(|k| note.contains(&k.to_string())))
        .cloned()
        .collect()
}

/// Runs `market`, whose hook list names `named`, hosted: the snapshot starts as the Durable
/// Object's first one does, without any account the list names, and the endpoint is posted
/// round by round. The run must leave out and note the same accounts as a run on RPC with the
/// same seed, never have an account it leaves out downloaded, and fit every body in the
/// endpoint, within the rounds a run is given (#421). Returns the notes naming `named`.
async fn assert_hosted_matches_rpc(
    cluster: &Cluster,
    market: &Market,
    named: &[Pubkey],
) -> Vec<String> {
    let mut first =
        canary::source::record_snapshot(&mut Downloads::new(cluster), market.market).unwrap();
    for key in named {
        first.accounts.remove(&key.to_string());
    }
    first.sizes.clear();

    let hosted = hosted(cluster, first).await;

    assert_eq!(hosted.answer["status"], "results", "{}", hosted.answer);
    assert!(
        hosted.largest_body <= canary::config::SNAPSHOT_MAX_BYTES,
        "{}",
        hosted.largest_body
    );
    let last = hosted.posted.last().unwrap();
    let seed = canary::wallets::Seed::from_hex(last.seed.as_deref().unwrap()).unwrap();
    let mut source = Downloads::new(cluster);
    let on_rpc = run_market(
        &mut source,
        market.market,
        &RunOptions {
            seed: Some(seed),
            ..RunOptions::default()
        },
    )
    .into_results()
    .unwrap();
    let hosted_notes: Vec<String> = serde_json::from_value(hosted.answer["notes"].clone()).unwrap();
    let noted = notes_naming(&on_rpc.notes, named);
    assert_eq!(notes_naming(&hosted_notes, named), noted);
    let left_out: Vec<&Pubkey> = named.iter().filter(|k| !source.whole.contains(k)).collect();
    assert!(!left_out.is_empty(), "{:#?}", on_rpc.notes);
    for key in left_out {
        assert!(
            !last.accounts.contains_key(&key.to_string()),
            "{key} was downloaded"
        );
    }
    noted
}

/// #413's list run hosted: what the copy clones and what one snapshot carries hold it back.
#[tokio::test]
async fn a_hosted_run_leaves_out_the_same_hook_accounts_as_a_run_on_rpc() {
    let mut cluster = Cluster::new();
    let large: Vec<Pubkey> = (0..LARGE_ACCOUNTS)
        .map(|_| account_of(&mut cluster, LARGE))
        .collect();
    let market = market_whose_hook_names(&mut cluster, &large);

    let noted = assert_hosted_matches_rpc(&cluster, &market, &large).await;

    assert!(
        noted.iter().any(|n| n.contains(FOR_SNAPSHOTS)),
        "{noted:#?}"
    );
}

/// A list Canary's own hook budget holds back, run hosted.
#[tokio::test]
async fn a_hosted_run_leaves_out_what_the_hook_budget_does_on_rpc() {
    let mut cluster = Cluster::new();
    let mut named = copy_fillers(&mut cluster);
    named.extend((0..LARGE_ACCOUNTS).map(|_| account_of(&mut cluster, LARGE)));
    let market = market_whose_hook_names(&mut cluster, &named);

    let noted = assert_hosted_matches_rpc(&cluster, &market, &named).await;

    assert!(noted.iter().any(|n| n.contains(FOR_HOOKS)), "{noted:#?}");
}

/// `canary snapshot` (a `Recorder`) on #413's list keeps the sizes of what it sized apart
/// from the data of what it read: the snapshot holds none of the accounts the run left out,
/// and a run on it answers at once with the same notes (#421).
#[test]
fn a_recorded_snapshot_holds_sizes_not_data_for_what_the_run_left_out() {
    let mut cluster = Cluster::new();
    let large: Vec<Pubkey> = (0..LARGE_ACCOUNTS)
        .map(|_| account_of(&mut cluster, LARGE))
        .collect();
    let market = market_whose_hook_names(&mut cluster, &large);
    let mut source = Downloads::new(&cluster);
    let snapshot = canary::source::record_snapshot(&mut source, market.market).unwrap();

    let left_out: Vec<&Pubkey> = large.iter().filter(|k| !source.whole.contains(k)).collect();
    assert!(!left_out.is_empty());
    for key in &left_out {
        assert!(!snapshot.accounts.contains_key(&key.to_string()), "{key}");
        assert!(snapshot.sizes.contains_key(&key.to_string()), "{key}");
    }
    let seed = canary::wallets::Seed::from_hex(snapshot.seed.as_deref().unwrap()).unwrap();
    let options = RunOptions {
        seed: Some(seed),
        ..RunOptions::default()
    };
    let replayed = run_market(
        &mut canary::SnapshotSource::new(&snapshot).unwrap(),
        market.market,
        &options,
    )
    .into_results()
    .expect("a recorded snapshot holds every size and account the run asks for");
    let direct = run_market(&mut Downloads::new(&cluster), market.market, &options)
        .into_results()
        .unwrap();
    assert_eq!(
        notes_naming(&replayed.notes, &large),
        notes_naming(&direct.notes, &large)
    );
}

/// Two mints' lists, each naming three of the largest accounts after the copy's fillers, run
/// hosted: in the round Canary reads them, the first list's accounts are not in the snapshot
/// yet, and stay charged to both limits while the second list is loaded, so the round asks
/// for no more than the budget keeps and every body still fits the endpoint (#421, found by
/// the review of #434).
#[tokio::test]
async fn a_hosted_run_charges_accounts_the_snapshot_lacks_until_they_come() {
    let mut cluster = Cluster::new();
    let (first, second) = (hooked_mint(&mut cluster), hooked_mint(&mut cluster));
    let market = cluster.cp_market_on(
        (first, TOKEN_2022),
        (second, TOKEN_2022),
        30,
        (1_000_000_000_000, 1_000_000_000_000),
    );
    cluster.set_supply(&first, 100_000_000_000_000);
    cluster.set_supply(&second, 100_000_000_000_000);
    let fillers = copy_fillers(&mut cluster);
    let firsts: Vec<Pubkey> = (0..3).map(|_| account_of(&mut cluster, LARGE)).collect();
    let seconds: Vec<Pubkey> = (0..3).map(|_| account_of(&mut cluster, LARGE)).collect();
    name_in_list(
        &mut cluster,
        &first,
        &[fillers.clone(), firsts.clone()].concat(),
    );
    name_in_list(&mut cluster, &second, &seconds);
    let named: Vec<Pubkey> = [fillers, firsts, seconds].concat();

    let noted = assert_hosted_matches_rpc(&cluster, &market, &named).await;

    assert!(noted.iter().any(|n| n.contains(FOR_HOOKS)), "{noted:#?}");
}
