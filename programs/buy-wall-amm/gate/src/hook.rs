//! Which containment hook the gate's contained market of its own runs with (`POOL4-71`, #373),
//! and the executable hash a record of that run must carry to cover a deploy.
//!
//! The cluster's hook only when the cluster holds a buy wall home market: a market of this
//! program whose token's config, owned by the hook at `["config", mint]`, records that very
//! market, so the hook deployed there has bound a buy wall market and will bind the gate's.
//! Otherwise this tree's build of the hook, which is what will be deployed beside the
//! candidate. A token that merely names the hook as its transfer hook is not enough: anyone
//! may create a buy wall market for any mint (only the seed checks the hook), and a hook from
//! before #316 refuses a buy wall `bind`, so taking the cluster's hook on that alone would let
//! anyone make the gate refuse every candidate (review finding of #373).

use anchor_lang::AccountDeserialize;
use pipeline_client::{pda, Pubkey};
use solana_account::Account;

use crate::session::{containment_hook_id, is_contained, key, TOKEN_2022};
use crate::snapshot::Snapshot;

/// Reads accounts by address, `None` where none exists: a snapshot or a cluster.
pub type Accounts<'a> = dyn FnMut(&[Pubkey]) -> Result<Vec<Option<Account>>, String> + 'a;

/// The first of `market_states` (this program's) that is a buy wall home market: its token
/// contained, and the hook's config of that token, at its PDA and owned by the hook, recording
/// that market as its home.
pub fn bound_home(
    program: &Pubkey,
    market_states: &[Pubkey],
    get: &mut Accounts,
) -> Result<Option<Pubkey>, String> {
    for market_state in market_states {
        let [state] = one(get(&[*market_state])?)?;
        let Some(mint) = state.as_ref().and_then(|account| token_mint(&account.data)) else {
            continue;
        };
        let [mint_account, config] = two(get(&[mint, config_address(&mint)])?)?;
        let contained = mint_account.is_some_and(|account| {
            account.owner == TOKEN_2022 && is_contained(&mint, &account.data)
        });
        let home = home_market(config.as_ref()) == Some(pda::market(program, market_state));
        if contained && home {
            return Ok(Some(*market_state));
        }
    }
    Ok(None)
}

/// The address of a contained mint's config, `["config", mint]` under the containment hook.
pub fn config_address(mint: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(
        &[containment_hook::state::CONFIG_SEED, mint.as_ref()],
        &containment_hook_id(),
    )
    .0
}

/// The home market, the router's `Market`, that `config`, the account at a contained mint's
/// [`config_address`], records: `None` when there is no account there, or it is not the
/// hook's, or it is not a config, in which case the hook binds the token to no market.
pub fn home_market(config: Option<&Account>) -> Option<Pubkey> {
    let account = config.filter(|account| account.owner == containment_hook_id())?;
    containment_hook::Config::try_deserialize(&mut &account.data[..])
        .ok()
        .map(|config| key(&config.market))
}

/// The hook the gate's contained market of its own runs with on `snapshot`: the copy of the
/// cluster's when the snapshot holds a buy wall home market and the hook's program (a fixture
/// keeps no program), this tree's build otherwise.
pub fn for_snapshot(snapshot: &Snapshot) -> Result<Vec<u8>, String> {
    let program = snapshot.program_id()?;
    let accounts = snapshot.accounts()?;
    let markets = snapshot
        .markets
        .iter()
        .map(|m| crate::snapshot::parse_key(&m.market_state))
        .collect::<Result<Vec<_>, _>>()?;
    let mut get = |keys: &[Pubkey]| {
        Ok(keys
            .iter()
            .map(|k| {
                accounts
                    .iter()
                    .find(|(a, _)| a == k)
                    .map(|(_, account)| account.clone())
            })
            .collect())
    };
    if bound_home(&program, &markets, &mut get)?.is_some() {
        if let Some(elf) = snapshot.program_elf(&containment_hook_id())? {
            return Ok(elf);
        }
    }
    tree_build()
}

/// This tree's build of the hook.
pub fn tree_build() -> Result<Vec<u8>, String> {
    let path = crate::programs::containment_hook_build_path();
    std::fs::read(&path).map_err(|e| {
        format!(
            "{}: {e}; build the containment hook first (scripts/build-programs.sh)",
            path.display()
        )
    })
}

/// The executable hash of the hook a run against the cluster behind `get` would use now: the
/// cluster's when it holds a buy wall home market among `market_states`, this tree's build
/// otherwise. A record covers a deploy only when it names this hash, so a hook redeployed
/// since the run, or a home market made since, means running the gate again.
pub fn expected_sha256(
    program: &Pubkey,
    market_states: &[Pubkey],
    get: &mut Accounts,
) -> Result<String, String> {
    let elf = if bound_home(program, market_states, get)?.is_some() {
        let [data] = one(get(&[pda::program_data(&containment_hook_id())])?)?;
        data.and_then(|account| {
            account
                .data
                .get(crate::snapshot::PROGRAMDATA_HEADER_LEN..)
                .map(<[u8]>::to_vec)
        })
        .ok_or("the cluster holds a buy wall home market but no containment hook program")?
    } else {
        tree_build()?
    };
    Ok(pipeline_check::executable_sha256(&elf).0)
}

/// A buy wall market state's token mint, if the data is one.
fn token_mint(data: &[u8]) -> Option<Pubkey> {
    let body = data.get(8..8 + std::mem::size_of::<buy_wall_amm::state::MarketState>())?;
    if data.get(..8)? != buy_wall_amm::state::MARKET_STATE_DISCRIMINATOR {
        return None;
    }
    let state: &buy_wall_amm::state::MarketState = bytemuck::try_from_bytes(body).ok()?;
    Some(key(&state.token_mint))
}

fn one(accounts: Vec<Option<Account>>) -> Result<[Option<Account>; 1], String> {
    accounts
        .try_into()
        .map_err(|_| "the source served the wrong number of accounts".into())
}

fn two(accounts: Vec<Option<Account>>) -> Result<[Option<Account>; 2], String> {
    accounts
        .try_into()
        .map_err(|_| "the source served the wrong number of accounts".into())
}
