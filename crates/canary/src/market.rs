//! The copy of one market in a local Solana VM, and the session that trades in it.
//!
//! The copy is `pipeline-check`'s own cloner over the caller's [`Source`], with the router
//! and the strategy as the cluster's own bytes. Signature checks are off, so a run can act
//! as any key, and each scenario starts from a fresh clone of the copy. Accounts a later
//! trade names that the copy lacks are read from the same source; when the source does not
//! hold them (a snapshot), the session notes which measurement needed them.

use std::collections::{BTreeSet, HashMap, HashSet};

use litesvm::LiteSVM;
use pipeline_check::{
    clone::cluster_name, clone_market, executable_sha256, AccountSize, CheckOptions, ClusterInfo,
};
use pipeline_client::{self as client, pda, pubkey, Pubkey};
use pipeline_quoter::MarketView;
use serde::Serialize;
use solana_account::Account;
use spl_token_2022_interface::extension::pausable::PausableConfig;
use spl_token_2022_interface::extension::permanent_delegate::PermanentDelegate;
use spl_token_2022_interface::extension::transfer_fee::TransferFeeConfig;
use spl_token_2022_interface::extension::transfer_hook::TransferHook;
use spl_token_2022_interface::extension::{BaseStateWithExtensions, StateWithExtensions};
use spl_token_2022_interface::state::Mint;

use crate::source::Source;

/// The classic wrapped SOL mint, and Token-2022's.
pub const WRAPPED_SOL: [Pubkey; 2] = [
    pubkey!("So11111111111111111111111111111111111111112"),
    pubkey!("9pan9bMn5HatX4EJdBwg9VgCa7Uz5HL8N1m5D3NdXejP"),
];

const SYSVAR_OWNER: Pubkey = pubkey!("Sysvar1111111111111111111111111111111111111");
const NATIVE_LOADER: Pubkey = pubkey!("NativeLoader1111111111111111111111111111111");
/// ProgramData's header: a 4-byte tag, the deploy slot, then an optional upgrade authority.
const PROGRAM_DATA_HEADER_LEN: usize = 45;
const PROGRAM_DATA_SLOT: std::ops::Range<usize> = 4..12;
/// SPL token account and mint layouts (the same base in Token-2022).
const TOKEN_OWNER: std::ops::Range<usize> = 32..64;
const TOKEN_AMOUNT: std::ops::Range<usize> = 64..72;
const MINT_AUTHORITY: std::ops::Range<usize> = 0..36;
const MINT_SUPPLY: std::ops::Range<usize> = 36..44;
const MINT_DECIMALS: usize = 44;
const MINT_FREEZE_AUTHORITY: std::ops::Range<usize> = 46..82;

/// A program version: its ProgramData deploy slot and executable hash.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Version {
    pub deploy_slot: Option<u64>,
    /// `pipeline-check`'s `executable_sha256`.
    pub executable_sha256: Option<String>,
}

impl Version {
    pub fn of(svm: &LiteSVM, program: &Pubkey) -> Self {
        let upgradeable = svm
            .get_account(program)
            .is_some_and(|a| a.owner == client::BPF_LOADER_UPGRADEABLE_ID);
        Version {
            deploy_slot: upgradeable
                .then(|| svm.get_account(&pda::program_data(program)))
                .flatten()
                .and_then(|a| {
                    a.data
                        .get(PROGRAM_DATA_SLOT)
                        .map(|b| u64::from_le_bytes(b.try_into().expect("8 bytes")))
                }),
            executable_sha256: program_elf(svm, program).map(|elf| executable_sha256(&elf).0),
        }
    }
}

/// A program's executable bytes as the VM holds them: for the upgradeable loader, its
/// ProgramData after the header; otherwise the program account's own data.
pub fn program_elf(svm: &LiteSVM, program: &Pubkey) -> Option<Vec<u8>> {
    let account = svm.get_account(program)?;
    if account.owner == client::BPF_LOADER_UPGRADEABLE_ID {
        let data = svm.get_account(&pda::program_data(program))?.data;
        return data.get(PROGRAM_DATA_HEADER_LEN..).map(|d| d.to_vec());
    }
    Some(account.data)
}

/// A mint's transfer hook extension: the program Token-2022 calls on every transfer, and
/// the authority that can change it; both unset once a contained token unlocks.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct HookExtension {
    pub program: Option<Pubkey>,
    pub authority: Option<Pubkey>,
}

/// What a run needs to know about one of the market's mints.
#[derive(Clone, Debug)]
pub struct MintFacts {
    pub address: Pubkey,
    pub token_program: Pubkey,
    pub decimals: u8,
    pub supply: u64,
    pub mint_authority: Option<Pubkey>,
    pub freeze_authority: Option<Pubkey>,
    pub transfer_fee: Option<TransferFeeConfig>,
    pub transfer_hook: Option<HookExtension>,
    pub permanent_delegate: Option<Pubkey>,
    pub pause_authority: Option<Pubkey>,
}

/// A `COption<Pubkey>` as the token programs lay it out: a 4-byte tag, then the key.
fn coption_key(bytes: &[u8]) -> Option<Pubkey> {
    (bytes.first() == Some(&1))
        .then(|| bytes.get(4..36))
        .flatten()
        .map(|key| Pubkey::new_from_array(key.try_into().expect("32 bytes")))
}

impl MintFacts {
    fn read(address: Pubkey, account: &Account) -> Result<Self, String> {
        let data = &account.data;
        if data.len() < MINT_FREEZE_AUTHORITY.end {
            return Err(format!("mint {address} is too short to be a mint"));
        }
        let mut facts = MintFacts {
            address,
            token_program: account.owner,
            decimals: data[MINT_DECIMALS],
            supply: u64::from_le_bytes(data[MINT_SUPPLY].try_into().expect("8 bytes")),
            mint_authority: coption_key(&data[MINT_AUTHORITY]),
            freeze_authority: coption_key(&data[MINT_FREEZE_AUTHORITY]),
            transfer_fee: None,
            transfer_hook: None,
            permanent_delegate: None,
            pause_authority: None,
        };
        if account.owner == client::TOKEN_2022_PROGRAM_ID {
            let state = StateWithExtensions::<Mint>::unpack(data)
                .map_err(|e| format!("mint {address} does not unpack: {e}"))?;
            facts.transfer_fee = state.get_extension::<TransferFeeConfig>().ok().copied();
            facts.transfer_hook =
                state
                    .get_extension::<TransferHook>()
                    .ok()
                    .map(|hook| HookExtension {
                        program: Option::<Pubkey>::from(hook.program_id),
                        authority: Option::<Pubkey>::from(hook.authority),
                    });
            facts.permanent_delegate = state
                .get_extension::<PermanentDelegate>()
                .ok()
                .and_then(|d| Option::<Pubkey>::from(d.delegate));
            facts.pause_authority = state
                .get_extension::<PausableConfig>()
                .ok()
                .and_then(|p| Option::<Pubkey>::from(p.authority));
        }
        Ok(facts)
    }

    /// The program Token-2022 calls on every transfer of this mint, if any.
    pub fn transfer_hook_program(&self) -> Option<Pubkey> {
        self.transfer_hook.and_then(|hook| hook.program)
    }

    pub fn is_wrapped_sol(&self) -> bool {
        WRAPPED_SOL.contains(&self.address)
    }

    /// How a sentence names the mint ([`crate::words::mint`]).
    pub fn words(&self) -> String {
        crate::words::mint(&self.address)
    }

    /// The Token-2022 transfer fee on moving `amount` in `epoch`.
    pub fn transfer_fee_on(&self, epoch: u64, amount: u64) -> u64 {
        self.transfer_fee
            .and_then(|config| config.calculate_epoch_fee(epoch, amount))
            .unwrap_or(0)
    }
}

/// A token account's balance, if the account holds one.
pub fn token_amount(svm: &LiteSVM, account: &Pubkey) -> Option<u64> {
    svm.get_account(account).and_then(|a| {
        a.data
            .get(TOKEN_AMOUNT)
            .map(|b| u64::from_le_bytes(b.try_into().expect("8 bytes")))
    })
}

/// A token account's owner, if the account is one.
pub fn token_owner(svm: &LiteSVM, account: &Pubkey) -> Option<Pubkey> {
    svm.get_account(account).and_then(|a| {
        a.data
            .get(TOKEN_OWNER)
            .map(|b| Pubkey::new_from_array(b.try_into().expect("32 bytes")))
    })
}

/// The copied market's fixed facts.
#[derive(Clone, Debug)]
pub struct Market {
    pub address: Pubkey,
    pub record: client::Market,
    pub view: MarketView,
    pub mints: Vec<MintFacts>,
}

impl Market {
    pub fn len(&self) -> usize {
        self.record.mint_count as usize
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    pub fn strategy(&self) -> Pubkey {
        self.record.strategy_program
    }

    pub fn mint(&self, i: usize) -> Pubkey {
        self.mints[i].address
    }

    /// How a sentence names the market's mint `i` ([`crate::words::mint`]).
    pub fn mint_words(&self, i: usize) -> String {
        self.mints[i].words()
    }

    pub fn token_program(&self, i: usize) -> Pubkey {
        self.mints[i].token_program
    }

    pub fn vault(&self, i: usize) -> Pubkey {
        self.record.vaults[i]
    }

    pub fn ata(&self, owner: &Pubkey, i: usize) -> Pubkey {
        pda::associated_token(owner, &self.mint(i), &self.token_program(i))
    }
}

/// The copy, before any trade.
pub struct Copy {
    pub cluster: ClusterInfo,
    /// The VM exactly as the cloner built it, for `pipeline-check`.
    pub pristine: LiteSVM,
    pub market: Market,
    pub strategy_version: Version,
    pub router_version: Version,
    pub notes: Vec<String>,
    /// The data the cloner read from the source, in bytes, each account once: what a
    /// snapshot carries for the copy.
    pub read_bytes: usize,
}

impl Copy {
    /// Where the copy's state came from, as `pipeline-check`'s report describes it.
    pub fn report_source(&self) -> pipeline_check::Source {
        pipeline_check::Source {
            kind: "rpc".into(),
            cluster: self
                .cluster
                .genesis_hash
                .as_deref()
                .and_then(cluster_name)
                .map(str::to_string),
            genesis_hash: self.cluster.genesis_hash.clone(),
            slot: self.cluster.slot,
            unix_timestamp: self.cluster.unix_timestamp,
        }
    }

    /// Copies `market` from `source`. `options` decides which trades' accounts the cloner
    /// resolves up front; later trades read any others from the source.
    pub fn build(
        source: &mut dyn Source,
        market: Pubkey,
        options: &CheckOptions,
    ) -> Result<Self, String> {
        let mut counted = crate::source::ReadCounter::new(source);
        let cloned = clone_market(&mut counted, market, None, options)?;
        let read_bytes = counted.read_bytes();
        let svm = cloned.svm;
        let record = svm
            .get_account(&market)
            .and_then(|a| client::decode_market(&a.data))
            .ok_or_else(|| format!("{market} is not a Pipeline Market account"))?;
        let mut mints = vec![];
        for address in record.mints() {
            let account = svm
                .get_account(address)
                .ok_or_else(|| format!("mint {address} does not exist"))?;
            mints.push(MintFacts::read(*address, &account)?);
        }
        let view = MarketView::from_market(
            market,
            &record,
            mints.iter().map(|m| m.token_program).collect(),
        )
        .map_err(|e| format!("cannot describe the market: {e}"))?;
        Ok(Copy {
            cluster: cloned.cluster,
            strategy_version: Version::of(&svm, &record.strategy_program),
            router_version: Version::of(&svm, &client::PROGRAM_ID),
            market: Market {
                address: market,
                record,
                view,
                mints,
            },
            pristine: svm,
            notes: cloned.notes,
            read_bytes,
        })
    }
}

/// A run's state on one market: the copy ready to trade, and the source behind it.
pub struct Session<'a> {
    pub market: Market,
    base: LiteSVM,
    source: &'a mut dyn Source,
    /// Accounts read after the copy, so each is read once.
    cache: HashMap<Pubkey, Option<Account>>,
    /// Addresses the source lacks.
    lacking: HashSet<Pubkey>,
    /// Lacking addresses the current measurement asked for.
    touched: BTreeSet<Pubkey>,
    /// Pays for the run's own read-only calls.
    pub payer: Pubkey,
    /// `TradeRequest::extra` on every quote and swap.
    pub extra: Vec<u8>,
    /// The run's seed, from which every wallet comes.
    pub seed: crate::wallets::Seed,
    /// Every account the strategy listed in the run's completed account resolutions.
    pub resolutions: crate::checks::transaction_accounts::Resolutions,
    pub notes: Vec<String>,
    /// What is left of [`crate::config::HOOK_ACCOUNT_MAX_BYTES`] for transfer hooks' accounts.
    hook_bytes_left: usize,
    /// Hook accounts left out, each with its size.
    hook_left_out: HashMap<Pubkey, usize>,
    /// The data the copy read from the source, which a snapshot carries beside what the
    /// session reads ([`crate::config::SNAPSHOT_DATA_MAX_BYTES`]).
    copy_read_bytes: usize,
    /// Whether the source lacked accounts the copy asked for: a run that will ask for them
    /// reads no hook account yet, since what fits depends on what the copy holds.
    copy_lacked: bool,
    /// Hook accounts accepted by their size whose data the source lacks, with that size: they
    /// stay charged, and count as read, until a later round brings them.
    awaited: HashMap<Pubkey, usize>,
}

/// Why a transfer hook's account was left out.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LeftOutBy {
    /// What is left of [`crate::config::HOOK_ACCOUNT_MAX_BYTES`] does not cover it.
    HookBudget,
    /// It would take what the run has read past [`crate::config::SNAPSHOT_DATA_MAX_BYTES`].
    Snapshot,
}

/// A hook account left out: its address, its size (with any ProgramData) and why.
pub type LeftOut = (Pubkey, usize, LeftOutBy);

/// What a budgeted read did.
struct Budgeted {
    left_out: Vec<LeftOut>,
    /// Accounts whose size the source lacks, or whose ProgramData's it lacks: neither read
    /// nor left out, asked for instead.
    size_unknown: Vec<Pubkey>,
}

impl<'a> Session<'a> {
    /// Turns the copy into a VM a trader can use: signature checks off and no transaction
    /// history, so any key can act and repeated trades are not refused as duplicates; and
    /// each mint's fee account created where it does not exist yet, as anyone may.
    pub fn new(
        copy: &Copy,
        source: &'a mut dyn Source,
        extra: Vec<u8>,
        seed: crate::wallets::Seed,
    ) -> Self {
        let mut base = copy
            .pristine
            .clone()
            .with_sigverify(false)
            .with_blockhash_check(false)
            .with_transaction_history(0);
        let payer = Pubkey::new_unique();
        fund_lamports(&mut base, &payer);
        let market = copy.market.clone();
        let mut notes = vec![];
        for i in 0..market.len() {
            let fee_account =
                pda::fee_account(&market.address, &market.mint(i), &market.token_program(i));
            if base.get_account(&fee_account).is_some() {
                continue;
            }
            let ix = client::init_fee_account(
                &payer,
                &market.address,
                &market.mint(i),
                &market.token_program(i),
            );
            let mut tx = solana_transaction::Transaction::new_with_payer(&[ix], Some(&payer));
            tx.message.recent_blockhash = base.latest_blockhash();
            match base.send_transaction(tx) {
                Ok(_) => notes.push(format!(
                    "created the missing fee account for mint {} in the copy",
                    market.mint(i)
                )),
                Err(failed) => notes.push(format!(
                    "could not create the missing fee account for mint {}: {:?}",
                    market.mint(i),
                    failed.err
                )),
            }
        }
        let lacking: HashSet<Pubkey> = source.missing().into_iter().collect();
        Session {
            market,
            base,
            cache: HashMap::new(),
            copy_lacked: !lacking.is_empty(),
            lacking,
            copy_read_bytes: copy.read_bytes,
            awaited: HashMap::new(),
            source,
            touched: BTreeSet::new(),
            payer,
            extra,
            seed,
            resolutions: Default::default(),
            notes,
            hook_bytes_left: crate::config::HOOK_ACCOUNT_MAX_BYTES,
            hook_left_out: HashMap::new(),
        }
    }

    /// A fresh copy for one scenario.
    pub fn fresh(&self) -> LiteSVM {
        self.base.clone()
    }

    /// The copy as it stands, for read-only probes.
    pub fn base(&self) -> &LiteSVM {
        &self.base
    }

    /// Every address the source has been asked for and lacks, in the order first asked.
    pub fn source_missing(&self) -> Vec<Pubkey> {
        self.source.missing()
    }

    /// Of what the source lacks, those in `lacking`, in the order first asked for: those to
    /// read whole, then those only to size.
    pub fn split_missing(&self, lacking: &BTreeSet<Pubkey>) -> (Vec<Pubkey>, Vec<Pubkey>) {
        crate::run::split_missing(&*self.source, lacking)
    }

    /// Starts a measurement: forgets which lacking addresses were asked for.
    pub fn begin_measurement(&mut self) {
        self.touched.clear();
    }

    /// The lacking addresses the measurement since [`Session::begin_measurement`] asked for.
    pub fn lacking_since_begin(&self) -> BTreeSet<Pubkey> {
        self.touched.clone()
    }

    /// Loads the accounts at `keys` that `svm` does not hold, reading each from the source
    /// once. Programs come with their ProgramData. Accounts also go into the base copy, so
    /// later scenarios start with them.
    pub fn load(&mut self, svm: &mut LiteSVM, keys: &[Pubkey]) {
        let wanted: Vec<Pubkey> = keys
            .iter()
            .filter(|k| svm.get_account(k).is_none())
            .copied()
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();
        let unread: Vec<Pubkey> = wanted
            .iter()
            .filter(|k| !self.cache.contains_key(*k))
            .copied()
            .collect();
        if !unread.is_empty() {
            self.read(&unread);
        }
        let program_data: Vec<Pubkey> = wanted
            .iter()
            .filter_map(|k| self.cache.get(k).cloned().flatten().map(|a| (*k, a)))
            .filter(|(_, a)| a.executable && a.owner == client::BPF_LOADER_UPGRADEABLE_ID)
            .map(|(k, _)| pda::program_data(&k))
            .filter(|k| !self.cache.contains_key(k))
            .collect();
        if !program_data.is_empty() {
            self.read(&program_data);
        }
        for key in wanted {
            if self.lacking.contains(&key) {
                self.touched.insert(key);
            }
            let Some(account) = self.cache.get(&key).cloned().flatten() else {
                continue;
            };
            if account.owner == SYSVAR_OWNER || account.owner == NATIVE_LOADER {
                continue;
            }
            if account.executable && account.owner == client::BPF_LOADER_UPGRADEABLE_ID {
                let data_key = pda::program_data(&key);
                if self.lacking.contains(&data_key) {
                    self.touched.insert(data_key);
                }
                if let Some(data) = self.cache.get(&data_key).cloned().flatten() {
                    install(svm, &mut self.base, data_key, data, &mut self.notes);
                }
            }
            install(svm, &mut self.base, key, account, &mut self.notes);
        }
    }

    /// [`Session::load`] for the accounts a transfer hook's list reads or names, within
    /// [`crate::config::HOOK_ACCOUNT_MAX_BYTES`] for the whole run (`CANARY-77`) and within
    /// what one snapshot carries ([`crate::config::SNAPSHOT_DATA_MAX_BYTES`], `CANARY-81`):
    /// each account not read yet is sized first, with the ProgramData of an upgradeable
    /// program, and read only if what is left of both covers it. An account read before, for
    /// anything, costs nothing. An account whose size the source lacks is asked for, not
    /// read; and while the copy lacked accounts nothing unread is read, only sized, since what
    /// fits depends on what the copy holds. Returns the accounts this call left out, each with
    /// its size and why; one left out is never read for a hook again, but anything else may
    /// still load it.
    pub(crate) fn load_hook_accounts(
        &mut self,
        svm: &mut LiteSVM,
        keys: &[Pubkey],
    ) -> Vec<LeftOut> {
        let mut unread: Vec<Pubkey> = vec![];
        for key in keys {
            if !unread.contains(key)
                && svm.get_account(key).is_none()
                && !self.cache.contains_key(key)
                && !self.hook_left_out.contains_key(key)
            {
                unread.push(*key);
            }
        }
        let mut left_out = vec![];
        let mut not_loaded: HashSet<Pubkey> = HashSet::new();
        if !unread.is_empty() {
            match self.budgeted_read(&unread) {
                Ok(budgeted) => {
                    left_out = budgeted.left_out;
                    for key in budgeted.size_unknown {
                        if self.lacking.contains(&key) {
                            self.touched.insert(key);
                        }
                        not_loaded.insert(key);
                    }
                    if self.copy_lacked {
                        not_loaded.extend(unread.iter().copied());
                    }
                }
                Err(error) => {
                    // Nothing unread is loaded when its size cannot be told.
                    self.notes.push(format!(
                        "sizing {} transfer-hook accounts failed: {error}",
                        unread.len()
                    ));
                    for key in &unread {
                        self.hook_left_out.insert(*key, 0);
                    }
                }
            }
        }
        let loadable: Vec<Pubkey> = keys
            .iter()
            .filter(|k| !self.hook_left_out.contains_key(*k) && !not_loaded.contains(*k))
            .copied()
            .collect();
        self.load(svm, &loadable);
        left_out
    }

    /// The data the run has read from the source so far, the copy's included, in bytes, with
    /// what it awaits counted at its size.
    fn data_read(&self) -> usize {
        self.copy_read_bytes
            + self.awaited.values().sum::<usize>()
            + self
                .cache
                .values()
                .flatten()
                .map(|a| a.data.len())
                .sum::<usize>()
    }

    /// Reads into the cache those of `keys` (none read yet) that fit what is left of the hook
    /// budget and of what a snapshot carries, sized first, as `pipeline-check` 0.5 copies a
    /// market's hook accounts; returns those left out, and those whose size the source lacks.
    /// An upgradeable program is charged with its ProgramData unless that is cached already,
    /// and an account is charged once however often it is named, on its own or as a
    /// program's ProgramData. An account that came in larger than it was sized is kept only if
    /// both limits still cover it; one whose read failed stays charged to the hook budget,
    /// since the next load reads it again. While the copy lacked accounts it only sizes.
    fn budgeted_read(&mut self, keys: &[Pubkey]) -> Result<Budgeted, String> {
        use crate::config::SNAPSHOT_DATA_MAX_BYTES;
        let sizes = self.sizes(keys)?;
        let upgradeable = |size: &Option<AccountSize>| {
            size.is_some_and(|s| s.executable && s.owner == client::BPF_LOADER_UPGRADEABLE_ID)
        };
        let program_data: Vec<Pubkey> = keys
            .iter()
            .zip(&sizes)
            .filter(|(_, size)| upgradeable(size))
            .map(|(key, _)| pda::program_data(key))
            .filter(|key| !self.cache.contains_key(key))
            .collect();
        let program_data_sizes: HashMap<Pubkey, Option<AccountSize>> = if program_data.is_empty() {
            HashMap::new()
        } else {
            let sizes = self.sizes(&program_data)?;
            program_data.into_iter().zip(sizes).collect()
        };
        let mut size_unknown = vec![];
        let mut known = vec![];
        for (key, size) in keys.iter().zip(&sizes) {
            let data = pda::program_data(key);
            let unknown =
                |k: &Pubkey, size: &Option<AccountSize>| size.is_none() && self.lacking.contains(k);
            let data_unknown = upgradeable(size)
                && program_data_sizes
                    .get(&data)
                    .is_some_and(|s| unknown(&data, s));
            if data_unknown {
                // The program waits for its ProgramData's size, which is what is asked for.
                size_unknown.push(data);
            }
            if unknown(key, size) || data_unknown {
                size_unknown.push(*key);
            } else {
                known.push((*key, *size));
            }
        }
        let mut left_out = vec![];
        if self.copy_lacked {
            return Ok(Budgeted {
                left_out,
                size_unknown,
            });
        }
        let mut snapshot_room = SNAPSHOT_DATA_MAX_BYTES.saturating_sub(self.data_read());
        // What each accepted entry was charged for: the account itself, and the ProgramData
        // read with it.
        let mut charged: HashSet<Pubkey> = HashSet::new();
        let mut accepted: Vec<(Pubkey, Vec<Pubkey>, usize)> = vec![];
        for (key, size) in known {
            let mut parts = vec![];
            let mut total: usize = 0;
            if !charged.contains(&key) {
                parts.push(key);
                total = size.map_or(0, |s| s.len);
            }
            if upgradeable(&size) {
                let data = pda::program_data(&key);
                if let Some(len) = program_data_sizes.get(&data) {
                    if !charged.contains(&data) && !parts.contains(&data) {
                        parts.push(data);
                        total = total.saturating_add(len.map_or(0, |s| s.len));
                    }
                }
            }
            let by = if total > self.hook_bytes_left {
                Some(LeftOutBy::HookBudget)
            } else if total > snapshot_room {
                Some(LeftOutBy::Snapshot)
            } else {
                None
            };
            if let Some(by) = by {
                self.hook_left_out.insert(key, total);
                left_out.push((key, total, by));
            } else {
                self.hook_bytes_left -= total;
                snapshot_room -= total;
                charged.extend(parts.iter().copied());
                accepted.push((key, parts, total));
            }
        }
        let read: Vec<Pubkey> = accepted
            .iter()
            .flat_map(|(_, parts, _)| parts.iter().copied())
            .collect();
        if !read.is_empty() {
            self.read(&read);
        }
        for (key, parts, sized) in accepted {
            if parts.iter().any(|part| !self.cache.contains_key(part)) {
                // The read failed: the charge stays.
                continue;
            }
            if parts.iter().any(|part| {
                matches!(self.cache.get(part), Some(None)) && self.lacking.contains(part)
            }) {
                // The source lacks its data: asked for, it stays charged at its size, and counts
                // as read, so nothing else this round is accepted in its place.
                self.awaited.insert(key, sized);
                continue;
            }
            let actual: usize = parts
                .iter()
                .map(|part| {
                    self.cache
                        .get(part)
                        .cloned()
                        .flatten()
                        .map_or(0, |a| a.data.len())
                })
                .sum();
            if actual <= sized {
                self.hook_bytes_left += sized - actual;
                continue;
            }
            let grown = actual - sized;
            let by = if grown > self.hook_bytes_left {
                Some(LeftOutBy::HookBudget)
            } else if self.data_read() > SNAPSHOT_DATA_MAX_BYTES {
                Some(LeftOutBy::Snapshot)
            } else {
                None
            };
            match by {
                None => self.hook_bytes_left -= grown,
                Some(by) => {
                    self.hook_bytes_left += sized;
                    for part in &parts {
                        self.cache.remove(part);
                    }
                    self.hook_left_out.insert(key, actual);
                    left_out.push((key, actual, by));
                }
            }
        }
        Ok(Budgeted {
            left_out,
            size_unknown,
        })
    }

    /// The sizes of the accounts at `keys` from the source, without reading their data where
    /// the source can tell a size without it; noting, as a read does, the addresses it lacks.
    fn sizes(&mut self, keys: &[Pubkey]) -> Result<Vec<Option<AccountSize>>, String> {
        let before: HashSet<Pubkey> = self.source.missing().into_iter().collect();
        let room = crate::config::SNAPSHOT_DATA_MAX_BYTES.saturating_sub(self.data_read());
        let sizes = self
            .source
            .account_sizes(keys, self.hook_bytes_left.min(room))?;
        self.note_lacking(&before);
        Ok(sizes)
    }

    fn read(&mut self, keys: &[Pubkey]) {
        let before: HashSet<Pubkey> = self.source.missing().into_iter().collect();
        match self.source.get_accounts(keys) {
            Ok(accounts) => {
                for (key, account) in keys.iter().zip(accounts) {
                    self.cache.insert(*key, account);
                }
            }
            Err(error) => {
                self.notes
                    .push(format!("reading {} accounts failed: {error}", keys.len()));
                return;
            }
        }
        self.note_lacking(&before);
    }

    /// Adds to the lacking addresses those the source reports missing since `before`.
    fn note_lacking(&mut self, before: &HashSet<Pubkey>) {
        for key in self.source.missing() {
            if !before.contains(&key) {
                self.lacking.insert(key);
            }
        }
    }
}

fn install(
    svm: &mut LiteSVM,
    base: &mut LiteSVM,
    key: Pubkey,
    account: Account,
    notes: &mut Vec<String>,
) {
    for vm in [svm, base] {
        if vm.get_account(&key).is_some() {
            continue;
        }
        if let Err(error) = vm.set_account(key, account.clone()) {
            notes.push(format!(
                "account {key} could not be loaded locally: {error}"
            ));
        }
    }
}

/// Gives `key` SOL for transaction fees and rent.
pub fn fund_lamports(svm: &mut LiteSVM, key: &Pubkey) {
    const FUNDING: u64 = u64::MAX / 4;
    svm.set_account(
        *key,
        Account {
            lamports: FUNDING,
            data: vec![],
            owner: client::SYSTEM_PROGRAM_ID,
            executable: false,
            rent_epoch: 0,
        },
    )
    .expect("a system account can always be written");
}
