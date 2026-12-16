//! The synthetic layout fixture (`POOL4-20`): made before devnet had a market of ours, layout
//! version 1's markets from a LiteSVM run through the real router, snapshotted exactly as a
//! cluster is, through pipeline-check's cloning from that LiteSVM; CI keeps it beside the
//! fixture of the devnet demo market, `layout-1-devnet.json`.
//!
//! Three markets, so the gate meets a market with every keeper job due, one with none, and
//! one waiting for its seed:
//!
//! - market A, an SPL Token at IMD's launch values, is the worked example's market traded on
//!   past its first wall and settlement: an hour after the seed a buy of 1 SOL, a minute
//!   later the sell of what it bought (trimmed), the wall placed from the next slot, the
//!   retired tokens settled, then an hour on a buy of 3 SOL and a minute later its sell
//!   (trimmed again). It is left with a wall placed, idle SOL past `WALL_THRESHOLD`, tokens
//!   retired, rewards owed and fees in slots 0, 1 and 2, so `place_wall`, `settle`,
//!   `pay_rewards` and `sweep_fees` slots 0 and 2 are due (slot 1 waits for
//!   `DESIGNER_RECIPIENT`);
//! - market B, a Token-2022 token with other parameters (a 2.5% fee all to the wall, no
//!   rewards, the ratchet off), is only seeded, so nothing is due;
//! - market C, an SPL Token at the launch values, is created but not seeded, its mint
//!   authority still set, so the gate seeds it as its seeder would before trading it.
//!
//! The synthetic stake fixture (`stakes-1-synthetic.json`, `POOL4-68`) is made the same way,
//! before devnet had a stake pool, with two markets whose stake pools the gate replays:
//!
//! - market D, market A's twin whose rewards recipient is its own stake pool from creation:
//!   staking opened after the seed and staker 1 staking, then traded and settled as A is, its
//!   rewards streamed after the first settle, staker 2 staking before the second trades and
//!   the market settled again after them, so the stream runs, both stakers have rewards to
//!   claim and `stream_rewards` is due in place of `pay_rewards`;
//! - market E, a Token-2022 token at the launch values whose rewards go to a wallet, only
//!   seeded, with staking opened and staker 3 staking, so its stream is empty and a claim
//!   finds nothing, under every build alike. Release 0.2.0 opened such a pool; since 0.2.1
//!   `open_staking` needs the rewards recipient to be the pool (review finding S006 of #326),
//!   so the lab opens it as the pool's market and then writes the wallet back as its rewards
//!   recipient, the state 0.2.0 left on a cluster, which every later build must keep serving
//!   (round 2 finding R2G-02).
//!
//! The synthetic contained fixture (`contained-1-synthetic.json`, #373) holds two markets of
//! contained tokens (docs/spec/containment-hook.md, "Home markets on the buy wall AMM"), made
//! as the containment hook's launch makes one, with the hook as each mint's transfer hook and
//! its unlock PDA as the hook's authority, before any cluster had such a market:
//!
//! - market F, created through the router and bound with the hook's `bind`, its supply minted
//!   to the seeder and its mint authority revoked, waiting for its seed, which the gate gives
//!   it with the hook kept and the hook's accounts passed (since finding C001 of #374 it is
//!   made with its stake pool as its rewards recipient, which `bind` requires; the committed
//!   fixture's F, bound before the rule, names another key);
//! - market G, market D's contained twin ([`Lab::contained_market`]): its stake pool its
//!   rewards recipient, bound, seeded with the hook's accounts, staking opened and traded past
//!   its first wall and settlement, so its rewards are owed to the pool, `stream_rewards` is
//!   due and the hook refuses it, and the hook refuses every stake (`HOOK-60`).
//!
//! The synthetic graduated fixture (`layout-2-synthetic.json`, #410) holds layout version 2, a
//! market `pipeline_seed_liquidity` created, whose state holds its vaults, made before any
//! cluster had one, until the devnet deploy saves a real one:
//!
//! - market H, market A's twin graduated by `pipeline_seed_liquidity` with the admin's wallet as
//!   its seeder (any signer may seed so, `POOL4-29`), recorded with the router's
//!   `register_existing_market` and both fee accounts in the same transaction, then traded past
//!   its first wall and settlement as A is, so every keeper job but slot 1's is due and each
//!   signs as the market state;
//! - market I, market D's graduated twin: its stake pool its rewards recipient, staking opened
//!   and two stakers, traded and settled as D is, so `stream_rewards` moves the reward share
//!   out of a vault the market state holds into the stake vault the vault authority holds, and
//!   the gate replays every stake step on a market whose state holds its vaults (review finding
//!   L3-03 of #410).

use borsh::BorshSerialize;
use buy_wall_amm::InitParams;
use litesvm::LiteSVM;
use pipeline_check::SvmSource;
use pipeline_client::{self as client, pda, AccountMeta, Instruction, Pubkey};
use solana_keypair::Keypair;
use solana_signer::Signer;

use crate::download;
use crate::keeper::{self, Job};
use crate::session::{
    containment_hook_id, seed_ix, spendable, unlock_pda, MarketView, Session, SOL, TOKEN,
    TOKEN_2022, WSOL,
};
use crate::snapshot::Snapshot;
use crate::stakes;

/// The clock the run starts at: devnet's slot and time on 2026-11-16, roughly.
const START_SLOT: u64 = 523_000_000;
const START_TIME: i64 = 1_763_280_000;
const EPOCH: u64 = 1_210;

pub const NOTE: &str =
    "Layout version 1, synthetic (POOL4-20): three markets made by a LiteSVM run \
through devnet's router (gate/src/synthetic.rs), until the devnet deploy saves one from a real \
market.";

pub const STAKES_NOTE: &str =
    "Stake layout version 1, synthetic (POOL4-68): two markets with stake pools made by a \
LiteSVM run through devnet's router (gate/src/synthetic.rs), D streaming its reward share to \
two stakers and E with one staker and nothing streamed.";

pub const CONTAINED_NOTE: &str =
    "Contained tokens' markets, synthetic (#373, HOOK-60): F waiting for its seed and G traded \
with its stake pool its rewards recipient, both bound to the containment hook, made by a LiteSVM \
run through devnet's router with the containment hook built from this tree \
(gate/src/synthetic.rs).";

pub const GRADUATED_NOTE: &str =
    "Layout version 2, synthetic (POOL4-20, #410): markets H and I, graduated by \
pipeline_seed_liquidity so their states hold their vaults, registered with the router and traded \
past their first wall and settlement, I streaming its reward share to two stakers, made by a \
LiteSVM run through devnet's router (gate/src/synthetic.rs), until the devnet deploy saves one \
from a real market.";

/// Builds market H with `build` as the program and `router` as the router, and returns its
/// snapshot, without the programs, as the repo keeps it.
pub fn build_graduated(build: &[u8], router: &[u8]) -> Result<Snapshot, String> {
    let mut lab = Lab::new(build, router)?;
    let h = lab.graduated_market()?;
    let (i, _) = lab.graduated_staked_market()?;
    later(&mut lab.session, 600);
    lab.snapshot(&[h.market_state, i.market_state], GRADUATED_NOTE)?
        .without_programs()
}

/// Builds markets F and G with `build` as the program, `router` as the router and this
/// tree's containment hook, and returns their snapshot without the programs (the hook
/// included), as the repo keeps it.
pub fn build_contained(build: &[u8], router: &[u8]) -> Result<Snapshot, String> {
    build_contained_with_programs(build, router)?.without_programs()
}

/// [`build_contained`], the programs and the hook kept, as a cluster's snapshot holds them.
pub fn build_contained_with_programs(build: &[u8], router: &[u8]) -> Result<Snapshot, String> {
    let mut lab = Lab::new(build, router)?;
    lab.add_containment_hook(&crate::programs::containment_hook_build())?;
    let f = lab.waiting_contained_market()?;
    let g = lab.contained_market()?;
    later(&mut lab.session, 600);
    lab.snapshot(&[f.market_state, g.market_state], CONTAINED_NOTE)
}

/// Builds markets D and E with `build` as the program and `router` as the router, and returns
/// their snapshot, without the programs, as the repo keeps it.
pub fn build_stakes(build: &[u8], router: &[u8]) -> Result<Snapshot, String> {
    let mut lab = Lab::new(build, router)?;
    let (d, _) = lab.staked_market()?;
    let (e, _) = lab.staking_market()?;
    later(&mut lab.session, 600);
    lab.snapshot(&[d.market_state, e.market_state], STAKES_NOTE)?
        .without_programs()
}

/// Builds the markets with `build` as the program and `router` as the router, and returns
/// their snapshot, without the programs, as the repo keeps it.
pub fn build(build: &[u8], router: &[u8]) -> Result<Snapshot, String> {
    let mut lab = Lab::new(build, router)?;
    let a = lab.traded_market()?;
    let b = lab.seeded_market()?;
    let c = lab.waiting_market()?;
    later(&mut lab.session, 600);
    lab.snapshot(&[a.market_state, b.market_state, c.market_state], NOTE)?
        .without_programs()
}

/// A LiteSVM run through the real router that makes markets as their creators would, for
/// the synthetic fixture and for tests that need markets of other kinds beside its own.
pub struct Lab {
    pub session: Session,
    /// The wallet that creates and seeds the markets.
    pub admin: Keypair,
    /// Every stake position made, with its market state.
    positions: Vec<(Pubkey, Pubkey)>,
}

impl Lab {
    /// The router configured as on devnet and `build` deployed and registered with it, at
    /// the starting clock, with an admin holding 1,000 SOL.
    pub fn new(build: &[u8], router: &[u8]) -> Result<Self, String> {
        let program = crate::programs::program_id();
        Lab::within(setup(build, router, program)?)
    }

    /// A lab in `session`'s world, such as the bare one the gate makes a market of its own in
    /// (`world::own`, `POOL4-53`). What a market needs and the world lacks is added as devnet
    /// has it: the wrapped SOL mint, the router's config, and the program's registration.
    pub fn within(mut session: Session) -> Result<Self, String> {
        prepare(&mut session)?;
        let admin = Keypair::new();
        session
            .svm
            .airdrop(&admin.pubkey(), 1_000 * SOL)
            .map_err(|e| format!("{e:?}"))?;
        Ok(Lab {
            session,
            admin,
            positions: vec![],
        })
    }

    /// Market A: the worked example's market, an SPL Token at IMD's launch values, traded on
    /// past its first wall and settlement, so every keeper job but slot 1's is due. An error
    /// names the step that failed.
    pub fn traded_market(&mut self) -> Result<MarketView, String> {
        let (session, admin) = (&mut self.session, &self.admin);
        let step = |name: &str| {
            let name = name.to_string();
            move |error: String| format!("{name}: {error}")
        };
        let token_a = mint(session, admin, TOKEN).map_err(step("creating the mint"))?;
        let params_a = launch_values(admin.pubkey());
        let a = create(
            session,
            admin,
            token_a,
            TOKEN,
            &params_a,
            Some((1_000_000_000_000, 10 * SOL)),
        )
        .map_err(step("create_market and the seed"))?;
        later(session, 3_600);
        let bought = swap(session, &a, true, SOL).map_err(step("the first buy"))?;
        later(session, 60);
        swap(session, &a, false, spendable(bought)).map_err(step("the first sell"))?;
        // From the next slot, as the keeper runner sends it (`POOL4-50`).
        later(session, 0);
        job(session, &a, Job::PlaceWall).map_err(step("place_wall"))?;
        job(session, &a, Job::Settle).map_err(step("settle"))?;
        later(session, 3_600);
        let bought = swap(session, &a, true, 3 * SOL).map_err(step("the second buy"))?;
        later(session, 60);
        swap(session, &a, false, spendable(bought)).map_err(step("the second sell"))?;
        Ok(a)
    }

    /// Market D: market A's twin whose rewards recipient is its own stake pool from creation,
    /// with two stakers, its stream running and `stream_rewards` due (see the module's
    /// documentation); the market and its positions. An error names the step that failed.
    pub fn staked_market(&mut self) -> Result<(MarketView, Vec<Pubkey>), String> {
        let step = |name: &str| {
            let name = name.to_string();
            move |error: String| format!("{name}: {error}")
        };
        let session = &mut self.session;
        let admin = &self.admin;
        let token = mint(session, admin, TOKEN).map_err(step("creating the mint"))?;
        let mut params = launch_values(admin.pubkey());
        let market_state = Keypair::new();
        let pool = stakes::pool_address(&session.program, &market_state.pubkey());
        params.rewards_recipient = anchor(pool);
        let view = create_at(
            session,
            admin,
            market_state,
            token,
            TOKEN,
            &params,
            Some((1_000_000_000_000, 10 * SOL)),
        )
        .map_err(step("create_market and the seed"))?;
        let payer = session.payer.pubkey();
        let open = stakes::open_staking_ix(&session.program, &view, &payer);
        session.send(&[open], &[]).map_err(step("open_staking"))?;
        let mut positions = vec![];
        positions.push(staker(session, &view, 50_000_000_000).map_err(step("staker 1"))?);
        later(session, 3_600);
        let bought = swap(session, &view, true, SOL).map_err(step("the first buy"))?;
        later(session, 60);
        swap(session, &view, false, spendable(bought)).map_err(step("the first sell"))?;
        later(session, 0);
        job(session, &view, Job::PlaceWall).map_err(step("place_wall"))?;
        job(session, &view, Job::Settle).map_err(step("settle"))?;
        job(session, &view, Job::StreamRewards).map_err(step("stream_rewards"))?;
        positions.push(staker(session, &view, 20_000_000_000).map_err(step("staker 2"))?);
        later(session, 3_600);
        let bought = swap(session, &view, true, 3 * SOL).map_err(step("the second buy"))?;
        later(session, 60);
        swap(session, &view, false, spendable(bought)).map_err(step("the second sell"))?;
        later(session, 0);
        job(session, &view, Job::Settle).map_err(step("the second settle"))?;
        let market_state = view.market_state;
        self.positions
            .extend(positions.iter().map(|p| (*p, market_state)));
        Ok((view, positions))
    }

    /// Market E: a Token-2022 token at the launch values, rewards to a wallet, only seeded,
    /// with staking opened and one staker, so nothing streams; the market and its position.
    /// Its pool is opened while the pool is its rewards recipient, as `open_staking` asks
    /// since 0.2.1, and the wallet is then written back as its rewards recipient: the state
    /// release 0.2.0 could make, which the gate must keep replaying (round 2 finding R2G-02).
    pub fn staking_market(&mut self) -> Result<(MarketView, Vec<Pubkey>), String> {
        let session = &mut self.session;
        let admin = &self.admin;
        let token = mint(session, admin, TOKEN_2022)?;
        let mut params = launch_values(admin.pubkey());
        let wallet = params.rewards_recipient;
        let market_state = Keypair::new();
        let pool = stakes::pool_address(&session.program, &market_state.pubkey());
        params.rewards_recipient = anchor(pool);
        let view = create_at(
            session,
            admin,
            market_state,
            token,
            TOKEN_2022,
            &params,
            Some((1_000_000_000_000, 10 * SOL)),
        )?;
        let payer = session.payer.pubkey();
        let open = stakes::open_staking_ix(&session.program, &view, &payer);
        session
            .send(&[open], &[])
            .map_err(|e| format!("open_staking: {e}"))?;
        // The state 0.2.0 left: the pool open while a wallet holds the rewards role.
        let mut account = session
            .svm
            .get_account(&view.market_state)
            .ok_or("market E's state is missing")?;
        let state = bytemuck::try_from_bytes_mut::<buy_wall_amm::state::MarketState>(
            account
                .data
                .get_mut(8..)
                .ok_or("market E's state is too short")?,
        )
        .map_err(|e| format!("market E's state: {e}"))?;
        state.rewards_recipient = wallet;
        session
            .svm
            .set_account(view.market_state, account)
            .map_err(|e| format!("market E's state: {e:?}"))?;
        let position = staker(session, &view, 30_000_000_000)?;
        self.positions.push((position, view.market_state));
        Ok((view, vec![position]))
    }

    /// Loads the containment hook `elf` at its address, as a cluster that has it deployed.
    pub fn add_containment_hook(&mut self, elf: &[u8]) -> Result<(), String> {
        self.session
            .svm
            .add_program(containment_hook_id(), elf)
            .map_err(|e| format!("the containment hook does not load: {e}"))
    }

    /// Market F: a contained token's market at IMD's launch values but for its rewards
    /// recipient, its own stake pool, the one the containment hook's `bind` accepts for a
    /// reward share (finding C001 of #374), created through the router with both fee accounts
    /// and bound to the containment hook, its supply minted to the seeder and its mint
    /// authority revoked, waiting for its seed. Needs the hook loaded.
    pub fn waiting_contained_market(&mut self) -> Result<MarketView, String> {
        let (session, admin) = (&mut self.session, &self.admin);
        let step = |name: &str| {
            let name = name.to_string();
            move |error: String| format!("{name}: {error}")
        };
        let token = contained_mint(session, admin).map_err(step("the contained mint"))?;
        let mut params = launch_values(admin.pubkey());
        let market_state = Keypair::new();
        let pool = stakes::pool_address(&session.program, &market_state.pubkey());
        params.rewards_recipient = anchor(pool);
        let view = create_at(
            session,
            admin,
            market_state,
            token,
            TOKEN_2022,
            &params,
            None,
        )
        .map_err(step("create_market"))?;
        bind(session, admin, &view).map_err(step("bind"))?;
        fund_seeder(session, admin, token, TOKEN_2022, 1_000_000_000_000, 0)
            .map_err(step("minting the supply"))?;
        Ok(view)
    }

    /// Market G: a contained token's market, market D's twin whose rewards recipient is its
    /// own stake pool, created through the router with both fee accounts, bound to the
    /// containment hook, its supply minted and its mint authority revoked, seeded with the
    /// hook's accounts after the seed's own, staking opened, and traded past its first wall
    /// and settlement, so rewards are owed to its pool. `stream_rewards` and every stake would
    /// be refused by the hook, so the lab sends neither (`HOOK-60`). Needs the hook loaded. An
    /// error names the step that failed.
    pub fn contained_market(&mut self) -> Result<MarketView, String> {
        let step = |name: &str| {
            let name = name.to_string();
            move |error: String| format!("{name}: {error}")
        };
        let session = &mut self.session;
        let admin = &self.admin;
        let token = contained_mint(session, admin).map_err(step("the contained mint"))?;
        let mut params = launch_values(admin.pubkey());
        let market_state = Keypair::new();
        let pool = stakes::pool_address(&session.program, &market_state.pubkey());
        params.rewards_recipient = anchor(pool);
        let view = create_at(
            session,
            admin,
            market_state,
            token,
            TOKEN_2022,
            &params,
            None,
        )
        .map_err(step("create_market"))?;
        bind(session, admin, &view).map_err(step("bind"))?;
        let (tokens, lamports) = (1_000_000_000_000, 10 * SOL);
        fund_seeder(session, admin, token, TOKEN_2022, tokens, lamports)
            .map_err(step("minting the supply"))?;
        let from = pda::associated_token(&admin.pubkey(), &token, &TOKEN_2022);
        let hooks = session
            .hook_accounts(&token, from, view.vaults[0], admin.pubkey())
            .map_err(step("the seed's hook accounts"))?;
        let seed = seed_ix(
            &session.program,
            &view,
            &admin.pubkey(),
            tokens,
            lamports,
            hooks,
        );
        session
            .send(&[seed], &[admin])
            .map_err(step("the seed with the hook's accounts"))?;
        let payer = session.payer.pubkey();
        let open = stakes::open_staking_ix(&session.program, &view, &payer);
        session.send(&[open], &[]).map_err(step("open_staking"))?;
        later(session, 3_600);
        let bought = swap(session, &view, true, SOL).map_err(step("the first buy"))?;
        later(session, 60);
        swap(session, &view, false, spendable(bought)).map_err(step("the first sell"))?;
        later(session, 0);
        job(session, &view, Job::PlaceWall).map_err(step("place_wall"))?;
        job(session, &view, Job::Settle).map_err(step("settle"))?;
        later(session, 3_600);
        let bought = swap(session, &view, true, 3 * SOL).map_err(step("the second buy"))?;
        later(session, 60);
        swap(session, &view, false, spendable(bought)).map_err(step("the second sell"))?;
        Ok(view)
    }

    /// Market H: market A's twin graduated by `pipeline_seed_liquidity`, so its state holds its
    /// vaults (layout version 2), registered and traded on past its first wall and settlement
    /// (see the module's documentation). An error names the step that failed.
    pub fn graduated_market(&mut self) -> Result<MarketView, String> {
        let (session, admin) = (&mut self.session, &self.admin);
        let step = |name: &str| {
            let name = name.to_string();
            move |error: String| format!("{name}: {error}")
        };
        let token = mint(session, admin, TOKEN).map_err(step("creating the mint"))?;
        let params = launch_values(admin.pubkey());
        let h = graduate(
            session,
            admin,
            token,
            TOKEN,
            &params,
            (1_000_000_000_000, 10 * SOL),
        )
        .map_err(step("pipeline_seed_liquidity and registering"))?;
        later(session, 3_600);
        let bought = swap(session, &h, true, SOL).map_err(step("the first buy"))?;
        later(session, 60);
        swap(session, &h, false, spendable(bought)).map_err(step("the first sell"))?;
        later(session, 0);
        job(session, &h, Job::PlaceWall).map_err(step("place_wall"))?;
        job(session, &h, Job::Settle).map_err(step("settle"))?;
        later(session, 3_600);
        let bought = swap(session, &h, true, 3 * SOL).map_err(step("the second buy"))?;
        later(session, 60);
        swap(session, &h, false, spendable(bought)).map_err(step("the second sell"))?;
        Ok(h)
    }

    /// Market I: market D's graduated twin, its stake pool its rewards recipient, with two
    /// stakers and its stream running (see the module's documentation); the market and its
    /// positions. An error names the step that failed.
    pub fn graduated_staked_market(&mut self) -> Result<(MarketView, Vec<Pubkey>), String> {
        let step = |name: &str| {
            let name = name.to_string();
            move |error: String| format!("{name}: {error}")
        };
        let session = &mut self.session;
        let admin = &self.admin;
        let token = mint(session, admin, TOKEN).map_err(step("creating the mint"))?;
        let mut params = launch_values(admin.pubkey());
        let state = seeded_state(&session.program, &admin.pubkey(), &token);
        params.rewards_recipient = anchor(stakes::pool_address(&session.program, &state));
        let view = graduate(
            session,
            admin,
            token,
            TOKEN,
            &params,
            (1_000_000_000_000, 10 * SOL),
        )
        .map_err(step("pipeline_seed_liquidity and registering"))?;
        let payer = session.payer.pubkey();
        let open = stakes::open_staking_ix(&session.program, &view, &payer);
        session.send(&[open], &[]).map_err(step("open_staking"))?;
        let mut positions = vec![];
        positions.push(staker(session, &view, 50_000_000_000).map_err(step("staker 1"))?);
        later(session, 3_600);
        let bought = swap(session, &view, true, SOL).map_err(step("the first buy"))?;
        later(session, 60);
        swap(session, &view, false, spendable(bought)).map_err(step("the first sell"))?;
        later(session, 0);
        job(session, &view, Job::PlaceWall).map_err(step("place_wall"))?;
        job(session, &view, Job::Settle).map_err(step("settle"))?;
        job(session, &view, Job::StreamRewards).map_err(step("stream_rewards"))?;
        positions.push(staker(session, &view, 20_000_000_000).map_err(step("staker 2"))?);
        later(session, 3_600);
        let bought = swap(session, &view, true, 3 * SOL).map_err(step("the second buy"))?;
        later(session, 60);
        swap(session, &view, false, spendable(bought)).map_err(step("the second sell"))?;
        later(session, 0);
        job(session, &view, Job::Settle).map_err(step("the second settle"))?;
        let market_state = view.market_state;
        self.positions
            .extend(positions.iter().map(|p| (*p, market_state)));
        Ok((view, positions))
    }

    /// Market B: a Token-2022 token with other parameters, only seeded, so nothing is due.
    pub fn seeded_market(&mut self) -> Result<MarketView, String> {
        let (session, admin) = (&mut self.session, &self.admin);
        let token_b = mint(session, admin, TOKEN_2022)?;
        let params_b = InitParams {
            fee_bps: 250,
            wall_split_bps: 10_000,
            fee_recipient: anchor(Pubkey::default()),
            reward_share_bps: 0,
            rewards_recipient: anchor(Pubkey::default()),
            cap_floor_bps: 5_000,
            cap_decay_bps: 0,
            seeder: anchor(admin.pubkey()),
        };
        create(
            session,
            admin,
            token_b,
            TOKEN_2022,
            &params_b,
            Some((500_000_000_000_000, 5 * SOL)),
        )
    }

    /// Market C: an SPL Token at the launch values, created and waiting for its seed, its
    /// mint authority still set.
    pub fn waiting_market(&mut self) -> Result<MarketView, String> {
        let (session, admin) = (&mut self.session, &self.admin);
        let token_c = mint(session, admin, TOKEN)?;
        let params_c = launch_values(admin.pubkey());
        create(session, admin, token_c, TOKEN, &params_c, None)
    }

    /// The snapshot of `market_states`, with every stake position made in them, taken
    /// through pipeline-check's cloning from this run exactly as a cluster's is, with the
    /// programs, so its baseline is this run's build.
    pub fn snapshot(self, market_states: &[Pubkey], note: &str) -> Result<Snapshot, String> {
        let program = self.session.program;
        let positions = self
            .positions
            .iter()
            .filter(|(_, market)| market_states.contains(market))
            .map(|(position, _)| *position)
            .collect();
        let stakes = download::Stakes {
            pools: vec![],
            positions,
        };
        let mut source = SvmSource::new(self.session.svm);
        download::snapshot(
            &mut source,
            &program,
            market_states,
            &stakes,
            None,
            true,
            note,
        )
    }
}

/// IMD's launch values, with fresh recipients and `seeder` as the seeder.
pub fn launch_values(seeder: Pubkey) -> InitParams {
    InitParams {
        fee_bps: 100,
        wall_split_bps: 5_000,
        fee_recipient: anchor(Pubkey::new_unique()),
        reward_share_bps: 1_500,
        rewards_recipient: anchor(Pubkey::new_unique()),
        cap_floor_bps: 2_000,
        cap_decay_bps: 2_000,
        seeder: anchor(seeder),
    }
}

pub fn anchor(key: Pubkey) -> anchor_lang::prelude::Pubkey {
    anchor_lang::prelude::Pubkey::new_from_array(key.to_bytes())
}

/// A LiteSVM with the router configured as on devnet (a 0.01 SOL listing fee) and the
/// program deployed and registered, at the starting clock.
fn setup(build: &[u8], router: &[u8], program: Pubkey) -> Result<Session, String> {
    let mut svm = LiteSVM::new();
    svm.warp_to_slot(START_SLOT);
    let mut clock: solana_clock::Clock = svm.get_sysvar();
    clock.epoch = EPOCH;
    clock.leader_schedule_epoch = EPOCH + 1;
    clock.unix_timestamp = START_TIME;
    clock.epoch_start_timestamp = START_TIME;
    svm.set_sysvar(&clock);
    svm.add_program(client::PROGRAM_ID, router)
        .map_err(|e| format!("the router does not load: {e}"))?;
    svm.add_program(program, build)
        .map_err(|e| format!("the build does not load: {e}"))?;
    Ok(Session::new(svm, program))
}

/// Adds what creating a market needs and the world lacks, as devnet has it: the wrapped SOL
/// mint, the router's config (a 0.01 SOL listing fee), and the program's registration with
/// the router, paying the config's listing fee. Making either, the payer becomes the upgrade
/// authority of the program it needs, as if it had deployed it; a world that has both is
/// left as it is.
fn prepare(session: &mut Session) -> Result<(), String> {
    if session.svm.get_account(&WSOL).is_none() {
        let mut data = vec![0u8; 82];
        data[44] = 9;
        data[45] = 1;
        let lamports = session.svm.minimum_balance_for_rent_exemption(82);
        session
            .svm
            .set_account(WSOL, account(lamports, data, TOKEN))
            .map_err(|e| e.to_string())?;
    }
    let admin = session.payer.pubkey();
    let program = session.program;
    if session.svm.get_account(&pda::config()).is_none() {
        set_upgrade_authority(&mut session.svm, &client::PROGRAM_ID, &admin)?;
        let config = client::initialize_config(
            &admin,
            &client::ConfigArgs {
                listing_fee_lamports: 10_000_000,
                listing_fee_recipient: Pubkey::new_unique(),
                treasury_owner: Pubkey::new_unique(),
            },
        );
        session
            .send(&[config], &[])
            .map_err(|e| format!("initialize_config: {e}"))?;
    }
    if session.svm.get_account(&pda::strategy(&program)).is_none() {
        let config = session
            .svm
            .get_account(&pda::config())
            .and_then(|a| client::decode_config(&a.data))
            .ok_or("the router's config does not decode")?;
        set_upgrade_authority(&mut session.svm, &program, &admin)?;
        let register = client::register_strategy(
            &admin,
            &admin,
            &program,
            &config.listing_fee_recipient,
            "https://example.com/metadata.json",
            config.listing_fee_lamports,
        );
        session
            .send(&[register], &[])
            .map_err(|e| format!("register_strategy: {e}"))?;
    }
    Ok(())
}

fn account(lamports: u64, data: Vec<u8>, owner: Pubkey) -> solana_account::Account {
    solana_account::Account {
        lamports,
        data,
        owner,
        executable: false,
        rent_epoch: 0,
    }
}

/// Writes `authority` into a program's ProgramData header, as if it had deployed it.
fn set_upgrade_authority(
    svm: &mut LiteSVM,
    program: &Pubkey,
    authority: &Pubkey,
) -> Result<(), String> {
    let address = pda::program_data(program);
    let mut account = svm
        .get_account(&address)
        .ok_or_else(|| format!("{program} has no ProgramData"))?;
    account.data[12] = 1;
    account.data[13..45].copy_from_slice(authority.as_ref());
    svm.set_account(address, account).map_err(|e| e.to_string())
}

/// A 6-decimal mint of `token_program` with `admin` as its mint authority and no freeze
/// authority.
pub fn mint(
    session: &mut Session,
    admin: &Keypair,
    token_program: Pubkey,
) -> Result<Pubkey, String> {
    use spl_token_2022_interface::instruction::initialize_mint2;
    let mint = Keypair::new();
    let lamports = session.svm.minimum_balance_for_rent_exemption(82);
    let create = system_create_account(
        &admin.pubkey(),
        &mint.pubkey(),
        lamports,
        82,
        &token_program,
    );
    let init = initialize_mint2(&token_program, &mint.pubkey(), &admin.pubkey(), None, 6)
        .map_err(|e| e.to_string())?;
    session.send(&[create, init], &[admin, &mint])?;
    Ok(mint.pubkey())
}

pub fn system_create_account(
    from: &Pubkey,
    to: &Pubkey,
    lamports: u64,
    space: u64,
    owner: &Pubkey,
) -> Instruction {
    let mut data = 0u32.to_le_bytes().to_vec();
    data.extend_from_slice(&lamports.to_le_bytes());
    data.extend_from_slice(&space.to_le_bytes());
    data.extend_from_slice(owner.as_ref());
    Instruction::new_with_bytes(
        client::SYSTEM_PROGRAM_ID,
        &data,
        vec![AccountMeta::new(*from, true), AccountMeta::new(*to, true)],
    )
}

/// Creates a market from the `init` form with both fee accounts, as a creator would, and,
/// given a seed of `(tokens, lamports)`, seeds it through the `seed` action in the same
/// transaction (with the token's transfer-hook accounts if it has a hook), after minting the
/// tokens to `admin`, giving it the wrapped SOL and removing the mint authority. Without a
/// seed the market waits for one, its mint authority kept.
pub fn create(
    session: &mut Session,
    admin: &Keypair,
    token_mint: Pubkey,
    token_program: Pubkey,
    params: &InitParams,
    seed: Option<(u64, u64)>,
) -> Result<MarketView, String> {
    create_at(
        session,
        admin,
        Keypair::new(),
        token_mint,
        token_program,
        params,
        seed,
    )
}

/// [`create`], at the market state `market_state`, for creation parameters that name its
/// addresses (its stake pool as the rewards recipient, say).
pub fn create_at(
    session: &mut Session,
    admin: &Keypair,
    market_state: Keypair,
    token_mint: Pubkey,
    token_program: Pubkey,
    params: &InitParams,
    seed: Option<(u64, u64)>,
) -> Result<MarketView, String> {
    let program = session.program;
    let ms = market_state.pubkey();
    let pdas = |seeds: &[&[u8]]| Pubkey::find_program_address(seeds, &program).0;
    let view = MarketView {
        market: pda::market(&program, &ms),
        market_state: ms,
        mints: vec![token_mint, WSOL],
        vaults: vec![
            pdas(&[b"vault", ms.as_ref(), token_mint.as_ref()]),
            pdas(&[b"vault", ms.as_ref(), WSOL.as_ref()]),
        ],
        token_programs: vec![token_program, TOKEN],
        vault_authority: pdas(&[b"authority", ms.as_ref()]),
    };
    let mut init_data = vec![];
    params
        .serialize(&mut init_data)
        .map_err(|e| e.to_string())?;
    let payer = session.payer.pubkey();
    let mut instructions = vec![client::create_market(&client::CreateMarket {
        creator: payer,
        strategy_program: program,
        market_state: ms,
        market_state_signs: true,
        init_data,
        max_creator_lamports: SOL,
        strategy_accounts: vec![
            AccountMeta::new_readonly(token_mint, false),
            AccountMeta::new_readonly(WSOL, false),
            AccountMeta::new_readonly(view.vault_authority, false),
            AccountMeta::new(view.vaults[0], false),
            AccountMeta::new(view.vaults[1], false),
            AccountMeta::new_readonly(token_program, false),
            AccountMeta::new_readonly(TOKEN, false),
        ],
    })];
    instructions.extend(
        [(token_mint, token_program), (WSOL, TOKEN)]
            .map(|(mint, program)| client::init_fee_account(&payer, &view.market, &mint, &program)),
    );
    // The admin signs only the seed.
    let mut signers = vec![&market_state];
    if let Some((tokens, lamports)) = seed {
        fund_seeder(session, admin, token_mint, token_program, tokens, lamports)?;
        let from = pda::associated_token(&admin.pubkey(), &token_mint, &token_program);
        let hooks = session.hook_accounts(&token_mint, from, view.vaults[0], admin.pubkey())?;
        instructions.push(seed_ix(
            &program,
            &view,
            &admin.pubkey(),
            tokens,
            lamports,
            hooks,
        ));
        signers.push(admin);
    }
    session.send(&instructions, &signers)?;
    session.market(&ms)
}

/// The market state `pipeline_seed_liquidity` creates for `seeder` and `token_mint`:
/// `["seeded", seeder, token_mint, wsol_mint]`.
pub fn seeded_state(program: &Pubkey, seeder: &Pubkey, token_mint: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(
        &[
            b"seeded",
            seeder.as_ref(),
            token_mint.as_ref(),
            WSOL.as_ref(),
        ],
        program,
    )
    .0
}

/// Graduates a market as a launchpad would, with `admin`'s wallet as the seeder and the payer:
/// `pipeline_seed_liquidity` takes `tokens` and `lamports` from the admin's associated token
/// accounts (the tokens minted to it and the mint authority removed first), and the same
/// transaction records the market with the router's `register_existing_market` and creates
/// both fee accounts.
pub fn graduate(
    session: &mut Session,
    admin: &Keypair,
    token_mint: Pubkey,
    token_program: Pubkey,
    params: &InitParams,
    (tokens, lamports): (u64, u64),
) -> Result<MarketView, String> {
    let program = session.program;
    let seeder = admin.pubkey();
    let pdas = |seeds: &[&[u8]]| Pubkey::find_program_address(seeds, &program).0;
    let ms = seeded_state(&program, &seeder, &token_mint);
    let view = MarketView {
        market: pda::market(&program, &ms),
        market_state: ms,
        mints: vec![token_mint, WSOL],
        vaults: vec![
            pdas(&[b"vault", ms.as_ref(), token_mint.as_ref()]),
            pdas(&[b"vault", ms.as_ref(), WSOL.as_ref()]),
        ],
        token_programs: vec![token_program, TOKEN],
        vault_authority: pdas(&[b"authority", ms.as_ref()]),
    };
    fund_seeder(session, admin, token_mint, token_program, tokens, lamports)?;
    let mut data = client::interface::discriminator::SEED_LIQUIDITY.to_vec();
    let mut init_data = vec![];
    params
        .serialize(&mut init_data)
        .map_err(|e| e.to_string())?;
    client::interface::SeedRequest {
        amounts: vec![tokens, lamports],
        data: init_data,
    }
    .serialize(&mut data)
    .map_err(|e| e.to_string())?;
    let seed = Instruction::new_with_bytes(
        program,
        &data,
        vec![
            AccountMeta::new_readonly(seeder, true),
            AccountMeta::new(ms, false),
            AccountMeta::new(seeder, true),
            AccountMeta::new_readonly(client::SYSTEM_PROGRAM_ID, false),
            AccountMeta::new_readonly(seeder, false),
            AccountMeta::new_readonly(token_mint, false),
            AccountMeta::new(
                pda::associated_token(&seeder, &token_mint, &token_program),
                false,
            ),
            AccountMeta::new_readonly(token_program, false),
            AccountMeta::new_readonly(WSOL, false),
            AccountMeta::new(pda::associated_token(&seeder, &WSOL, &TOKEN), false),
            AccountMeta::new_readonly(TOKEN, false),
            AccountMeta::new_readonly(view.vault_authority, false),
            AccountMeta::new(view.vaults[0], false),
            AccountMeta::new(view.vaults[1], false),
        ],
    );
    let payer = session.payer.pubkey();
    let mut instructions = vec![
        seed,
        client::register_existing_market(&payer, &program, &ms, vec![]),
    ];
    instructions.extend(
        [(token_mint, token_program), (WSOL, TOKEN)]
            .map(|(mint, program)| client::init_fee_account(&payer, &view.market, &mint, &program)),
    );
    session.send(&instructions, &[admin])?;
    session.market(&ms)
}

/// The unlock goal and the time to the deadline the gate binds its contained tokens with: far
/// beyond what its trades book and what the replay's clock reaches, so each stays contained.
pub const CONTAINED_GOAL: u64 = 1_000 * SOL;
pub const CONTAINED_DEADLINE_AFTER: i64 = 30 * 24 * 60 * 60;

/// A contained token's mint, as the containment hook's launch creates it: Token-2022, 6
/// decimals, the containment hook as its transfer hook and the mint's unlock PDA as the hook's
/// authority, `admin` as its mint authority (which `bind` needs and the launch revokes before
/// the seed) and no freeze authority.
pub fn contained_mint(session: &mut Session, admin: &Keypair) -> Result<Pubkey, String> {
    use spl_token_2022_interface::extension::{transfer_hook, ExtensionType};
    use spl_token_2022_interface::instruction::initialize_mint2;
    use spl_token_2022_interface::state::Mint;
    let mint = Keypair::new();
    let space = ExtensionType::try_calculate_account_len::<Mint>(&[ExtensionType::TransferHook])
        .map_err(|e| e.to_string())?;
    let lamports = session.svm.minimum_balance_for_rent_exemption(space);
    let create = system_create_account(
        &admin.pubkey(),
        &mint.pubkey(),
        lamports,
        space as u64,
        &TOKEN_2022,
    );
    let hook = transfer_hook::instruction::initialize(
        &TOKEN_2022,
        &mint.pubkey(),
        Some(unlock_pda(&mint.pubkey())),
        Some(containment_hook_id()),
    )
    .map_err(|e| e.to_string())?;
    let init = initialize_mint2(&TOKEN_2022, &mint.pubkey(), &admin.pubkey(), None, 6)
        .map_err(|e| e.to_string())?;
    session.send(&[create, hook, init], &[admin, &mint])?;
    Ok(mint.pubkey())
}

/// The containment hook's `bind` of `view`'s token to `view` as its home market, signed by
/// `admin`, the mint authority, with [`CONTAINED_GOAL`] and a deadline
/// [`CONTAINED_DEADLINE_AFTER`] away, quoted in wrapped SOL.
pub fn bind(session: &mut Session, admin: &Keypair, view: &MarketView) -> Result<(), String> {
    use anchor_lang::InstructionData;
    let hook = containment_hook_id();
    let mint = view.mints[view.token_index()];
    let pda = |seed: &[u8]| Pubkey::find_program_address(&[seed, mint.as_ref()], &hook).0;
    let now = session
        .svm
        .get_sysvar::<solana_clock::Clock>()
        .unix_timestamp;
    let data = containment_hook::instruction::Bind {
        unlock_goal: CONTAINED_GOAL,
        unlock_deadline: now + CONTAINED_DEADLINE_AFTER,
    }
    .data();
    let payer = session.payer.pubkey();
    let ix = Instruction::new_with_bytes(
        hook,
        &data,
        vec![
            AccountMeta::new_readonly(admin.pubkey(), true),
            AccountMeta::new(payer, true),
            AccountMeta::new_readonly(mint, false),
            AccountMeta::new(pda(containment_hook::state::CONFIG_SEED), false),
            AccountMeta::new(
                pda(containment_hook::state::EXTRA_ACCOUNT_METAS_SEED),
                false,
            ),
            AccountMeta::new_readonly(unlock_pda(&mint), false),
            AccountMeta::new_readonly(view.market, false),
            AccountMeta::new_readonly(view.market_state, false),
            AccountMeta::new_readonly(WSOL, false),
            AccountMeta::new_readonly(client::SYSTEM_PROGRAM_ID, false),
        ],
    );
    session.send(&[ix], &[admin]).map(|_| ())
}

/// Mints `tokens` to `admin`, gives it `lamports` of wrapped SOL and removes the mint
/// authority, as a seed requires.
pub fn fund_seeder(
    session: &mut Session,
    admin: &Keypair,
    token_mint: Pubkey,
    token_program: Pubkey,
    tokens: u64,
    lamports: u64,
) -> Result<(), String> {
    use spl_token_2022_interface::instruction::{mint_to, set_authority, AuthorityType};
    let owner = admin.pubkey();
    crate::session::write_token_account(&mut session.svm, &token_mint, &token_program, &owner, 0)?;
    crate::session::write_token_account(&mut session.svm, &WSOL, &TOKEN, &owner, lamports)?;
    let to = pda::associated_token(&owner, &token_mint, &token_program);
    let mint = mint_to(&token_program, &token_mint, &to, &owner, &[], tokens)
        .map_err(|e| e.to_string())?;
    let revoke = set_authority(
        &token_program,
        &token_mint,
        None,
        AuthorityType::MintTokens,
        &owner,
        &[],
    )
    .map_err(|e| e.to_string())?;
    session.send(&[mint, revoke], &[admin]).map(|_| ())
}

/// Moves the clock `seconds` on, with slots to match.
pub fn later(session: &mut Session, seconds: i64) {
    let mut clock: solana_clock::Clock = session.svm.get_sysvar();
    session
        .svm
        .warp_to_slot(clock.slot + seconds as u64 * 5 / 2 + 1);
    clock = session.svm.get_sysvar();
    clock.unix_timestamp += seconds;
    session.svm.set_sysvar(&clock);
}

/// A buy (`buy`) of `amount` lamports, or a sell of `amount` units by the last buyer, at its
/// quote; what the trader received.
pub fn swap(
    session: &mut Session,
    view: &MarketView,
    buy: bool,
    amount: u64,
) -> Result<u64, String> {
    let (token, sol) = view.sides()?;
    let (input, output) = if buy { (sol, token) } else { (token, sol) };
    let resolved = session.resolve(view, input, output, amount)?;
    let trader = if buy {
        session.trader(view, amount * 2)?
    } else {
        session.held_trader().ok_or("nobody bought")?
    };
    let result = session.swap(view, &trader, input, output, amount, 0, &resolved)?;
    session.keep_trader(trader);
    Ok(result.received)
}

/// A new staker holding `amount` of the market's token, given to it in the run, stakes it
/// all; its position.
pub fn staker(session: &mut Session, view: &MarketView, amount: u64) -> Result<Pubkey, String> {
    let owner = Keypair::new();
    session
        .svm
        .airdrop(&owner.pubkey(), SOL)
        .map_err(|e| format!("{e:?}"))?;
    let token = view.token_index();
    let (mint, token_program) = (view.mints[token], view.token_programs[token]);
    stakes::credit(session, &mint, &token_program, &owner.pubkey(), amount)?;
    let from = pda::associated_token(&owner.pubkey(), &mint, &token_program);
    let vault = stakes::vault_address(&session.program, &view.market_state);
    let hooks = session.hook_accounts(&mint, from, vault, owner.pubkey())?;
    let ix = stakes::stake_ix(&session.program, view, &owner.pubkey(), amount, hooks);
    session.send(&[ix], &[&owner])?;
    Ok(stakes::position_address(
        &session.program,
        &view.market_state,
        &owner.pubkey(),
    ))
}

pub fn job(session: &mut Session, view: &MarketView, job: Job) -> Result<(), String> {
    let state = session.state(&view.market_state)?;
    keeper::run(session, view, &state, job).map(|_| ())
}
