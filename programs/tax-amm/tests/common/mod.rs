//! Test setup: the real Pipeline router and this strategy in LiteSVM, a local Solana VM.
//!
//! Programs are loaded from files, so build first:
//!
//! - this strategy: `cargo build-sbf --manifest-path programs/tax-amm/Cargo.toml`
//!   writes `programs/target/deploy/tax_amm.so`, or `$CARGO_TARGET_DIR/deploy` when that is
//!   set (set `SBF_OUT_DIR` to read it from somewhere else);
//! - the router: `scripts/fetch-router.sh` copies the devnet build to
//!   `fixtures/router/pipeline.so`, checked against the hash pinned in
//!   `fixtures/pins.env` (set `PIPELINE_ROUTER_SO` to use another file).
//!
//! Every helper sends real transactions through the router, the same instructions a
//! front end or desk would send on devnet.

#![allow(dead_code)]

pub mod authority;
pub mod ceilings;
pub mod launchpad;
pub mod model;
pub mod wide;

use std::path::PathBuf;

use anchor_lang::{AccountDeserialize, AnchorDeserialize, Discriminator};
use base64::Engine;
use litesvm::types::TransactionMetadata;
use litesvm::LiteSVM;
use pipeline_client::{self as client, pda, AccountMeta, Instruction, Pubkey, TradeMode};
use solana_keypair::Keypair;
use solana_signer::Signer;
use solana_transaction::Transaction;
use tax_amm::config::MAX_RECIPIENTS;
use tax_amm::events::MarketCreated;
use tax_amm::{InitParams, StrategyError, TaxMarket};

pub use pipeline_client::interface::{QuoteResult, ResolveRequest, ResolveResult, TradeRequest};

pub const SOL: u64 = 1_000_000_000;
pub const TOKEN: Pubkey = client::TOKEN_PROGRAM_ID;
pub const TOKEN_2022: Pubkey = client::TOKEN_2022_PROGRAM_ID;

/// Size of an SPL Token mint account, and of a Token-2022 one's base.
const MINT_LEN: usize = 82;
/// Token-2022 pads an extended mint to a token account's length, then writes the account
/// type (1 for a mint), then its type-length-value extension entries.
const ACCOUNT_LEN: usize = 165;

/// The strategy's program address, from its `declare_id!`.
pub fn strategy_id() -> Pubkey {
    Pubkey::new_from_array(tax_amm::ID.to_bytes())
}

/// A key as the program's own (Anchor's) type.
pub fn ak(key: &Pubkey) -> anchor_lang::prelude::Pubkey {
    anchor_lang::prelude::Pubkey::new_from_array(key.to_bytes())
}

/// A key the program reported, as the client's type.
pub fn ck(key: &anchor_lang::prelude::Pubkey) -> Pubkey {
    Pubkey::new_from_array(key.to_bytes())
}

fn crate_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn read_program(path: PathBuf, hint: &str) -> Vec<u8> {
    std::fs::read(&path).unwrap_or_else(|e| panic!("{}: {e}. {hint}", path.display()))
}

/// The strategy's compiled program.
pub fn strategy_so() -> Vec<u8> {
    let dir = std::env::var("SBF_OUT_DIR")
        .map(PathBuf::from)
        .or_else(|_| std::env::var("CARGO_TARGET_DIR").map(|dir| PathBuf::from(dir).join("deploy")))
        .unwrap_or_else(|_| crate_dir().join("../target/deploy"));
    read_program(
        dir.join("tax_amm.so"),
        "Build it first: cargo build-sbf --manifest-path programs/tax-amm/Cargo.toml",
    )
}

/// The containment hook's compiled program, beside the strategy's:
/// `cargo build-sbf --manifest-path programs/containment-hook/Cargo.toml`.
pub fn containment_hook_so() -> Vec<u8> {
    let dir = std::env::var("SBF_OUT_DIR")
        .map(PathBuf::from)
        .or_else(|_| std::env::var("CARGO_TARGET_DIR").map(|dir| PathBuf::from(dir).join("deploy")))
        .unwrap_or_else(|_| crate_dir().join("../target/deploy"));
    read_program(
        dir.join("containment_hook.so"),
        "Build it first: cargo build-sbf --manifest-path programs/containment-hook/Cargo.toml",
    )
}

/// The Pipeline router's compiled program.
pub fn router_so() -> Vec<u8> {
    let path = std::env::var("PIPELINE_ROUTER_SO")
        .map(PathBuf::from)
        .unwrap_or_else(|_| crate_dir().join("../../fixtures/router/pipeline.so"));
    read_program(path, "Run `scripts/fetch-router.sh` first.")
}

/// Rewrites the upgrade authority in an upgradeable program's ProgramData header, as if
/// `authority` had deployed it.
fn set_upgrade_authority(svm: &mut LiteSVM, program: &Pubkey, authority: &Pubkey) {
    let address = pda::program_data(program);
    let mut account = svm.get_account(&address).expect("program data");
    account.data[12] = 1;
    account.data[13..45].copy_from_slice(authority.as_ref());
    svm.set_account(address, account).unwrap();
}

/// The tax AMM's PDAs for a market state: the vault authority `["authority", market_state]`
/// and each vault `["vault", market_state, mint]` (docs/spec/tax-amm.md, "Addresses").
pub fn tax_market_addresses(market_state: &Pubkey, mints: [Pubkey; 2]) -> (Pubkey, [Pubkey; 2]) {
    let program = strategy_id();
    let authority =
        Pubkey::find_program_address(&[b"authority", market_state.as_ref()], &program).0;
    let vault = |mint: &Pubkey| {
        Pubkey::find_program_address(&[b"vault", market_state.as_ref(), mint.as_ref()], &program).0
    };
    (authority, [vault(&mints[0]), vault(&mints[1])])
}

/// `pipeline_init_market`'s own accounts, after the router's four, in the order
/// `metadata.json`'s `init.accounts` lists them.
pub fn init_accounts(
    market_state: &Pubkey,
    mints: [Pubkey; 2],
    token_programs: [Pubkey; 2],
) -> Vec<AccountMeta> {
    let (authority, vaults) = tax_market_addresses(market_state, mints);
    vec![
        AccountMeta::new_readonly(mints[0], false),
        AccountMeta::new_readonly(mints[1], false),
        AccountMeta::new_readonly(authority, false),
        AccountMeta::new(vaults[0], false),
        AccountMeta::new(vaults[1], false),
        AccountMeta::new_readonly(token_programs[0], false),
        AccountMeta::new_readonly(token_programs[1], false),
    ]
}

/// The creation parameters, Borsh-encoded as `create_market`'s `init_data`.
pub fn init_data(params: &InitParams) -> Vec<u8> {
    borsh::to_vec(params).unwrap()
}

/// Valid creation parameters: a buy tax and a sell tax inside their ranges, a tax
/// authority, two tax recipients and a burn. Tests change one field at a time.
pub fn valid_params(seeder: &Pubkey) -> InitParams {
    let none = anchor_lang::prelude::Pubkey::default();
    let mut recipients = [none; MAX_RECIPIENTS];
    recipients[0] = ak(&Pubkey::new_unique());
    recipients[1] = ak(&Pubkey::new_unique());
    let mut shares = [0u16; MAX_RECIPIENTS];
    shares[0] = 6_000;
    shares[1] = 3_000;
    InitParams {
        tax_side: 1,
        buy_tax_bps: 300,
        sell_tax_bps: 500,
        buy_tax_min_bps: 100,
        buy_tax_max_bps: 800,
        sell_tax_min_bps: 0,
        sell_tax_max_bps: 1_000,
        tax_authority: ak(&Pubkey::new_unique()),
        seeder: ak(seeder),
        recipients,
        shares,
        burn_share_bps: 1_000,
        virtual_side: 0,
        virtual_reserve: 0,
    }
}

/// [`valid_params`] for a market whose tax is taken in its quote mint, the mint at
/// `quote_index`: how a containment hook home market is created
/// (docs/spec/containment-hook.md, "Checks on the home market").
pub fn quote_taxed_params(seeder: &Pubkey, quote_index: u8) -> InitParams {
    InitParams {
        tax_side: quote_index,
        ..valid_params(seeder)
    }
}

/// A market recorded by the router.
#[derive(Debug)]
pub struct Market {
    /// The router's Market account, the address integrators and `pipeline-check` use.
    pub market: Pubkey,
    /// The tax AMM's market state, a fresh keypair's address.
    pub market_state: Pubkey,
    pub authority: Pubkey,
    pub mints: [Pubkey; 2],
    pub token_programs: [Pubkey; 2],
    pub vaults: [Pubkey; 2],
    /// The transaction that created it, for its logs and compute.
    pub created: TransactionMetadata,
}

/// The router's `create_market` for the tax AMM.
pub fn create_market_instruction(
    creator: &Pubkey,
    market_state: &Pubkey,
    market_state_signs: bool,
    init_data: Vec<u8>,
    strategy_accounts: Vec<AccountMeta>,
) -> Instruction {
    client::create_market(&client::CreateMarket {
        creator: *creator,
        strategy_program: strategy_id(),
        market_state: *market_state,
        market_state_signs,
        init_data,
        max_creator_lamports: SOL,
        strategy_accounts,
    })
}

/// A VM with the router configured and this strategy deployed and registered.
pub struct Env {
    pub svm: LiteSVM,
    /// Pays for everything, is the router's admin and the strategy's upgrade authority.
    pub admin: Keypair,
}

impl Env {
    pub fn new() -> Self {
        let mut svm = LiteSVM::new();
        let admin = Keypair::new();
        svm.airdrop(&admin.pubkey(), 1_000 * SOL).unwrap();
        svm.add_program(client::PROGRAM_ID, &router_so()).unwrap();
        set_upgrade_authority(&mut svm, &client::PROGRAM_ID, &admin.pubkey());
        svm.add_program(strategy_id(), &strategy_so()).unwrap();
        set_upgrade_authority(&mut svm, &strategy_id(), &admin.pubkey());
        let mut env = Env { svm, admin };

        // The router's one-time configuration, as on devnet: a 0.01 SOL listing fee.
        let fee_recipient = Pubkey::new_unique();
        let config = client::initialize_config(
            &env.admin.pubkey(),
            &client::ConfigArgs {
                listing_fee_lamports: 10_000_000,
                listing_fee_recipient: fee_recipient,
                treasury_owner: Pubkey::new_unique(),
            },
        );
        env.send(&[config], &[]).unwrap();

        // Register the strategy, signed by its upgrade authority.
        let admin = env.admin.pubkey();
        let register = client::register_strategy(
            &admin,
            &admin,
            &strategy_id(),
            &fee_recipient,
            "https://example.com/metadata.json",
            10_000_000,
        );
        env.send(&[register], &[]).unwrap();
        env
    }

    /// Sends a transaction paid for by the admin. Returns its metadata, or the error and
    /// logs.
    pub fn send_meta(
        &mut self,
        instructions: &[Instruction],
        signers: &[&Keypair],
    ) -> Result<TransactionMetadata, String> {
        self.svm.expire_blockhash();
        let mut all = vec![&self.admin];
        all.extend_from_slice(signers);
        let tx = Transaction::new_signed_with_payer(
            instructions,
            Some(&self.admin.pubkey()),
            &all,
            self.svm.latest_blockhash(),
        );
        self.svm
            .send_transaction(tx)
            .map_err(|failed| format!("{:?}\n{}", failed.err, failed.meta.logs.join("\n")))
    }

    /// [`Env::send_meta`], returning the router's or strategy's return data.
    pub fn send(
        &mut self,
        instructions: &[Instruction],
        signers: &[&Keypair],
    ) -> Result<Vec<u8>, String> {
        self.send_meta(instructions, signers)
            .map(|meta| meta.return_data.data)
    }

    /// Runs a read-only instruction in simulation and returns its metadata.
    pub fn simulate_meta(&self, instruction: Instruction) -> Result<TransactionMetadata, String> {
        let tx = Transaction::new_signed_with_payer(
            &[instruction],
            Some(&self.admin.pubkey()),
            &[&self.admin],
            self.svm.latest_blockhash(),
        );
        self.svm
            .simulate_transaction(tx)
            .map(|info| info.meta)
            .map_err(|failed| format!("{:?}\n{}", failed.err, failed.meta.logs.join("\n")))
    }

    /// Runs a read-only instruction in simulation and returns its return data.
    pub fn simulate(&self, instruction: Instruction) -> Result<Vec<u8>, String> {
        self.simulate_meta(instruction)
            .map(|meta| meta.return_data.data)
    }

    /// A new mint with the admin as its mint authority. For Token-2022, `options` adds
    /// extensions and a freeze authority, each set up by Token-2022 itself.
    pub fn create_mint_with(&mut self, token_program: &Pubkey, options: MintOptions) -> Pubkey {
        self.create_mint_at(&Keypair::new(), token_program, options)
    }

    /// [`Env::create_mint_with`] at a given mint keypair's address.
    pub fn create_mint_at(
        &mut self,
        mint: &Keypair,
        token_program: &Pubkey,
        options: MintOptions,
    ) -> Pubkey {
        use spl_token_2022_interface::extension::{transfer_fee, transfer_hook, ExtensionType};
        use spl_token_2022_interface::{instruction, state};

        let authority = self.admin.pubkey();
        let mut extensions = vec![];
        if options.transfer_fee_bps.is_some() {
            extensions.push(ExtensionType::TransferFeeConfig);
        }
        if options.transfer_hook.is_some() {
            extensions.push(ExtensionType::TransferHook);
        }
        if options.permanent_delegate {
            extensions.push(ExtensionType::PermanentDelegate);
        }
        let space = if *token_program == TOKEN {
            assert!(extensions.is_empty(), "SPL Token mints have no extensions");
            MINT_LEN
        } else {
            ExtensionType::try_calculate_account_len::<state::Mint>(&extensions).unwrap()
        };
        let mut instructions = vec![create_account(
            &authority,
            &mint.pubkey(),
            self.svm.minimum_balance_for_rent_exemption(space),
            space as u64,
            token_program,
        )];
        if let Some(bps) = options.transfer_fee_bps {
            instructions.push(
                transfer_fee::instruction::initialize_transfer_fee_config(
                    token_program,
                    &mint.pubkey(),
                    Some(&authority),
                    Some(&authority),
                    bps,
                    u64::MAX,
                )
                .unwrap(),
            );
        }
        if let Some(hook_program) = options.transfer_hook {
            // The default key stands for none, as Token-2022 stores it.
            let some = |key: Pubkey| (key != Pubkey::default()).then_some(key);
            instructions.push(
                transfer_hook::instruction::initialize(
                    token_program,
                    &mint.pubkey(),
                    some(options.transfer_hook_authority.unwrap_or(authority)),
                    some(hook_program),
                )
                .unwrap(),
            );
        }
        if options.permanent_delegate {
            instructions.push(
                instruction::initialize_permanent_delegate(
                    token_program,
                    &mint.pubkey(),
                    &authority,
                )
                .unwrap(),
            );
        }
        let freeze_authority = options.freeze_authority.then_some(authority);
        instructions.push(
            instruction::initialize_mint2(
                token_program,
                &mint.pubkey(),
                &authority,
                freeze_authority.as_ref(),
                options.decimals,
            )
            .unwrap(),
        );
        if !options.mint_authority {
            instructions.push(
                instruction::set_authority(
                    token_program,
                    &mint.pubkey(),
                    None,
                    instruction::AuthorityType::MintTokens,
                    &authority,
                    &[],
                )
                .unwrap(),
            );
        }
        self.send(&instructions, &[mint]).unwrap();
        mint.pubkey()
    }

    /// A Token-2022 mint whose transfer hook is `hook_program`, with the hook authority
    /// `hook_authority` derives from the mint's address, 6 decimals, no freeze authority and
    /// the admin as mint authority: a containment hook's contained mint when the authority
    /// is the mint's unlock PDA (docs/spec/containment-hook.md, "Lifecycle").
    pub fn create_hooked_mint(
        &mut self,
        hook_program: &Pubkey,
        hook_authority: impl FnOnce(&Pubkey) -> Pubkey,
        options: MintOptions,
    ) -> Pubkey {
        self.create_hooked_mint_at(&Keypair::new(), hook_program, hook_authority, options)
    }

    /// [`Env::create_hooked_mint`] at a given mint keypair's address.
    pub fn create_hooked_mint_at(
        &mut self,
        mint: &Keypair,
        hook_program: &Pubkey,
        hook_authority: impl FnOnce(&Pubkey) -> Pubkey,
        options: MintOptions,
    ) -> Pubkey {
        let authority = hook_authority(&mint.pubkey());
        let options = MintOptions {
            transfer_hook: Some(*hook_program),
            transfer_hook_authority: Some(authority),
            ..options
        };
        self.create_mint_at(mint, &TOKEN_2022, options)
    }

    /// Loads the containment hook, once: the one transfer hook program a market's mint may
    /// run (docs/spec/tax-amm.md, "Mint rules").
    pub fn add_containment_hook(&mut self) {
        if self.svm.get_account(&containment_hook_id()).is_none() {
            self.svm
                .add_program(containment_hook_id(), &containment_hook_so())
                .unwrap();
        }
    }

    /// A contained mint as a launch creates it: Token-2022, the containment hook as its
    /// transfer hook with its unlock PDA as hook authority, no freeze authority, and the
    /// admin as mint authority until [`Env::contain`] binds it.
    pub fn create_contained_mint(&mut self) -> Pubkey {
        self.create_contained_mint_at(&Keypair::new())
    }

    /// [`Env::create_contained_mint`] at a given mint keypair's address.
    pub fn create_contained_mint_at(&mut self, mint: &Keypair) -> Pubkey {
        self.add_containment_hook();
        let options = MintOptions {
            mint_authority: true,
            ..MintOptions::default()
        };
        self.create_hooked_mint_at(mint, &containment_hook_id(), unlock_pda, options)
    }

    /// Binds a contained `mint` to `market`, its home market, with a goal of 5 SOL of tax and a
    /// deadline 30 days away, then revokes the mint authority, as a launch does between `bind`
    /// and the seed (docs/spec/containment-hook.md, "Launch in v1").
    pub fn contain(&mut self, mint: &Pubkey, market: &Market) {
        let hook = containment_hook_id();
        let pda = |seed: &[u8]| Pubkey::find_program_address(&[seed, mint.as_ref()], &hook).0;
        // Anchor's discriminator of `bind`, `sha256("global:bind")[..8]`.
        let mut data = vec![178, 57, 187, 254, 138, 43, 99, 134];
        data.extend_from_slice(&(5 * SOL).to_le_bytes());
        let now = self.svm.get_sysvar::<solana_clock::Clock>().unix_timestamp;
        data.extend_from_slice(&(now + 30 * 24 * 60 * 60).to_le_bytes());
        let admin = self.admin.pubkey();
        let quote = if market.mints[0] == *mint {
            market.mints[1]
        } else {
            market.mints[0]
        };
        let bind = Instruction::new_with_bytes(
            hook,
            &data,
            vec![
                AccountMeta::new_readonly(admin, true),
                AccountMeta::new(admin, true),
                AccountMeta::new_readonly(*mint, false),
                AccountMeta::new(pda(b"config"), false),
                AccountMeta::new(pda(b"extra-account-metas"), false),
                AccountMeta::new_readonly(unlock_pda(mint), false),
                AccountMeta::new_readonly(market.market, false),
                AccountMeta::new_readonly(market.market_state, false),
                // The market's other mint, whose hook and authorities `bind` checks (HOOK-52).
                AccountMeta::new_readonly(quote, false),
                AccountMeta::new_readonly(client::SYSTEM_PROGRAM_ID, false),
            ],
        );
        let revoke = spl_token_2022_interface::instruction::set_authority(
            &TOKEN_2022,
            mint,
            None,
            spl_token_2022_interface::instruction::AuthorityType::MintTokens,
            &admin,
            &[],
        )
        .unwrap();
        self.send(&[bind, revoke], &[]).unwrap();
    }

    /// A contained mint's home market, seeded: the contained mint at `contained_index`
    /// against a plain SPL Token quote mint taxed at [`quote_taxed_params`], bound and its
    /// mint authority revoked before the seed of `amounts`, by a fresh seeder.
    pub fn contained_market(&mut self, contained_index: usize, amounts: [u64; 2]) -> Market {
        let contained = self.create_contained_mint();
        let quote = (self.create_mint(&TOKEN), TOKEN);
        let mut mints = [quote, quote];
        mints[contained_index] = (contained, TOKEN_2022);
        let seeder = Keypair::new();
        let params = quote_taxed_params(&seeder.pubkey(), 1 - contained_index as u8);
        let market = self.create_tax_market(mints, &params).unwrap();
        self.contain(&contained, &market);
        self.fund(&seeder.pubkey(), &market, amounts);
        self.seed(&market, &seeder, amounts).unwrap();
        market
    }

    /// The VM's current slot.
    pub fn slot(&self) -> u64 {
        self.svm.get_sysvar::<solana_clock::Clock>().slot
    }

    /// Moves the VM's clock `slots` slots on.
    pub fn warp_slots(&mut self, slots: u64) {
        let mut clock: solana_clock::Clock = self.svm.get_sysvar();
        clock.slot += slots;
        self.svm.set_sysvar(&clock);
    }

    /// Clears a Token-2022 mint's transfer hook as the containment hook's `unlock` does: no
    /// program, then no authority, signed by the admin as its hook authority.
    pub fn clear_transfer_hook(&mut self, mint: &Pubkey) {
        use spl_token_2022_interface::extension::transfer_hook;
        use spl_token_2022_interface::instruction::{set_authority, AuthorityType};
        let admin = self.admin.pubkey();
        let update =
            transfer_hook::instruction::update(&TOKEN_2022, mint, &admin, &[], None).unwrap();
        let clear = set_authority(
            &TOKEN_2022,
            mint,
            None,
            AuthorityType::TransferHookProgramId,
            &admin,
            &[],
        )
        .unwrap();
        self.send(&[update, clear], &[]).unwrap();
    }

    /// A Token-2022 mint carrying a transfer hook extension that is cleared, no program and
    /// no authority, as a contained mint's is after its unlock: the one kind of hooked mint
    /// a market accepts besides a contained mint, and one that never runs a hook.
    pub fn create_mint_with_cleared_hook(&mut self) -> Pubkey {
        self.create_mint_with_cleared_hook_at(&Keypair::new())
    }

    /// [`Env::create_mint_with_cleared_hook`] at a given mint keypair's address.
    pub fn create_mint_with_cleared_hook_at(&mut self, mint: &Keypair) -> Pubkey {
        let admin = self.admin.pubkey();
        let mint = self.create_hooked_mint_at(
            mint,
            &Pubkey::new_unique(),
            |_| admin,
            MintOptions::default(),
        );
        self.clear_transfer_hook(&mint);
        mint
    }

    /// A plain mint of `token_program` with 6 decimals and no freeze authority.
    pub fn create_mint(&mut self, token_program: &Pubkey) -> Pubkey {
        self.create_mint_with(token_program, MintOptions::default())
    }

    /// A Token-2022 mint written straight into the VM, carrying one zeroed extension entry
    /// per `(type, value length)`: how the tests give a mint an extension Token-2022 would
    /// need its own setup for, or one it has not defined yet. The bytes are laid out as
    /// Token-2022 lays out a mint (mint-rules' tests check that layout against Token-2022's
    /// own state code).
    pub fn write_mint_with_extensions(&mut self, extensions: &[(u16, usize)]) -> Pubkey {
        let some_authority = [[1u8, 0, 0, 0].as_slice(), self.admin.pubkey().as_ref()].concat();
        let mut data = some_authority;
        data.extend_from_slice(&0u64.to_le_bytes());
        data.push(6);
        data.push(1);
        data.extend_from_slice(&[0u8; 36]);
        assert_eq!(data.len(), MINT_LEN);
        data.resize(ACCOUNT_LEN, 0);
        data.push(1);
        for &(extension_type, len) in extensions {
            data.extend_from_slice(&extension_type.to_le_bytes());
            data.extend_from_slice(&(len as u16).to_le_bytes());
            data.extend(std::iter::repeat_n(0, len));
        }
        let mint = Pubkey::new_unique();
        let account = solana_account::Account {
            lamports: self.svm.minimum_balance_for_rent_exemption(data.len()),
            data,
            owner: TOKEN_2022,
            executable: false,
            rent_epoch: 0,
        };
        self.svm.set_account(mint, account).unwrap();
        mint
    }

    /// The cluster's USDC (`tax_amm::config::QUOTE_MINTS[2]`) as Circle runs it, written into
    /// the VM: an SPL Token mint with 6 decimals and both a mint and a freeze authority, the
    /// admin standing in for Circle.
    pub fn write_usdc_mint(&mut self) -> Pubkey {
        let some = |key: Pubkey| [[1u8, 0, 0, 0].as_slice(), key.as_ref()].concat();
        let mut data = some(self.admin.pubkey());
        data.extend_from_slice(&0u64.to_le_bytes());
        data.push(6);
        data.push(1);
        data.extend(some(self.admin.pubkey()));
        assert_eq!(data.len(), MINT_LEN);
        let mint = ck(&tax_amm::config::QUOTE_MINTS[2]);
        let account = solana_account::Account {
            lamports: self.svm.minimum_balance_for_rent_exemption(data.len()),
            data,
            owner: TOKEN,
            executable: false,
            rent_epoch: 0,
        };
        self.svm.set_account(mint, account).unwrap();
        mint
    }

    /// SPL Token's or Token-2022's native SOL mint as it exists on every cluster, written into
    /// the VM: initialized, no authorities, 9 decimals.
    pub fn write_native_mint(
        &mut self,
        mint: &anchor_lang::prelude::Pubkey,
        token_program: &Pubkey,
    ) -> Pubkey {
        let mut data = vec![0u8; MINT_LEN];
        data[44] = 9;
        data[45] = 1;
        let mint = ck(mint);
        let account = solana_account::Account {
            lamports: self.svm.minimum_balance_for_rent_exemption(data.len()),
            data,
            owner: *token_program,
            executable: false,
            rent_epoch: 0,
        };
        self.svm.set_account(mint, account).unwrap();
        mint
    }

    /// Creates a tax market through the router's `create_market`, signed by a fresh market
    /// state keypair, and makes both mints sellable with `init_fee_account`, in one
    /// transaction, exactly as `metadata.json`'s `init` describes it.
    pub fn create_tax_market(
        &mut self,
        mints: [(Pubkey, Pubkey); 2],
        params: &InitParams,
    ) -> Result<Market, String> {
        self.create_tax_market_with(&Keypair::new(), mints, init_data(params))
    }

    /// [`Env::create_tax_market`] with a given market state keypair and raw `init_data`.
    pub fn create_tax_market_with(
        &mut self,
        market_state: &Keypair,
        mints: [(Pubkey, Pubkey); 2],
        init_data: Vec<u8>,
    ) -> Result<Market, String> {
        let state = market_state.pubkey();
        let mint_keys = [mints[0].0, mints[1].0];
        let token_programs = [mints[0].1, mints[1].1];
        let (authority, vaults) = tax_market_addresses(&state, mint_keys);
        let creator = self.admin.pubkey();
        let create = create_market_instruction(
            &creator,
            &state,
            true,
            init_data,
            init_accounts(&state, mint_keys, token_programs),
        );
        let market = pda::market(&strategy_id(), &state);
        let fees = (0..2).map(|i| {
            client::init_fee_account(&creator, &market, &mint_keys[i], &token_programs[i])
        });
        let instructions: Vec<Instruction> = std::iter::once(create).chain(fees).collect();
        let created = self.send_meta(&instructions, &[market_state])?;
        Ok(Market {
            market,
            market_state: state,
            authority,
            mints: mint_keys,
            token_programs,
            vaults,
            created,
        })
    }

    /// The tax AMM's market state, decoded with its discriminator checked.
    pub fn tax_market(&self, market_state: &Pubkey) -> TaxMarket {
        let data = self
            .svm
            .get_account(market_state)
            .expect("market state")
            .data;
        TaxMarket::try_deserialize(&mut data.as_slice()).expect("a tax market")
    }

    /// The router's Market account.
    pub fn router_market(&self, market: &Pubkey) -> client::Market {
        let data = self.svm.get_account(market).expect("router market").data;
        client::decode_market(&data).expect("a router market")
    }

    /// The router's ten fixed trade accounts for a read-only call, with placeholders for
    /// the trader, as an integrator's quoter passes them.
    pub fn read_accounts(&self, market: &Market, trade: &TradeRequest) -> Vec<AccountMeta> {
        let input = trade.input_index as usize;
        let output = trade.output_index as usize;
        let placeholder = client::SYSTEM_PROGRAM_ID;
        vec![
            AccountMeta::new_readonly(market.market, false),
            AccountMeta::new_readonly(market.market_state, false),
            AccountMeta::new_readonly(placeholder, false),
            AccountMeta::new_readonly(placeholder, false),
            AccountMeta::new_readonly(placeholder, false),
            AccountMeta::new_readonly(market.vaults[input], false),
            AccountMeta::new_readonly(market.mints[input], false),
            AccountMeta::new_readonly(market.mints[output], false),
            AccountMeta::new_readonly(market.token_programs[input], false),
            AccountMeta::new_readonly(market.token_programs[output], false),
        ]
    }

    /// `pipeline_resolve_accounts`, round 0, run in simulation.
    pub fn resolve_meta(
        &self,
        market: &Market,
        trade: &TradeRequest,
    ) -> Result<TransactionMetadata, String> {
        let request = ResolveRequest {
            trade: trade.clone(),
            round: 0,
        };
        let instruction = strategy_call(
            client::interface::discriminator::RESOLVE_ACCOUNTS,
            &request,
            self.read_accounts(market, trade),
        );
        self.simulate_meta(instruction)
    }

    /// The strategy accounts a swap needs, from `pipeline_resolve_accounts`.
    pub fn resolve_accounts(
        &self,
        market: &Market,
        trade: &TradeRequest,
    ) -> Result<Vec<AccountMeta>, String> {
        let data = self.resolve_meta(market, trade)?.return_data.data;
        let result: ResolveResult = borsh::from_slice(&data).map_err(|e| e.to_string())?;
        assert!(result.complete, "the tax AMM resolves in one round");
        Ok(result
            .accounts
            .iter()
            .map(|a| {
                let address = Pubkey::new_from_array(a.address);
                if a.writable {
                    AccountMeta::new(address, false)
                } else {
                    AccountMeta::new_readonly(address, false)
                }
            })
            .collect())
    }

    /// The strategy's `pipeline_quote`, in vault amounts (before Pipeline's fee).
    pub fn quote(&self, market: &Market, trade: &TradeRequest) -> Result<QuoteResult, String> {
        let strategy_accounts = self.resolve_accounts(market, trade)?;
        let mut accounts = self.read_accounts(market, trade);
        accounts.extend(
            strategy_accounts
                .iter()
                .map(|a| AccountMeta::new_readonly(a.pubkey, false)),
        );
        let instruction = strategy_call(client::interface::discriminator::QUOTE, trade, accounts);
        let data = self.simulate(instruction)?;
        borsh::from_slice(&data).map_err(|e| e.to_string())
    }

    /// `pipeline_market_info`, given only `market_state`, run in simulation.
    pub fn market_info_meta(&self, market_state: &Pubkey) -> Result<TransactionMetadata, String> {
        let instruction = Instruction::new_with_bytes(
            strategy_id(),
            &client::interface::discriminator::MARKET_INFO,
            vec![AccountMeta::new_readonly(*market_state, false)],
        );
        self.simulate_meta(instruction)
    }

    /// A Token-2022 account of `mint` for `owner` at a fresh keypair's address, with the
    /// transfer hook account extension when the mint has a hook and, when `immutable_owner`,
    /// the `ImmutableOwner` extension, created the way a wallet would create a non-associated
    /// account.
    pub fn keypair_token_2022_account(
        &mut self,
        owner: &Pubkey,
        mint: &Pubkey,
        immutable_owner: bool,
    ) -> Pubkey {
        use spl_token_2022_interface::extension::ExtensionType;
        let account = Keypair::new();
        let mut extensions = vec![];
        if self.hook_program(mint).is_some() {
            extensions.push(ExtensionType::TransferHookAccount);
        }
        if immutable_owner {
            extensions.push(ExtensionType::ImmutableOwner);
        }
        let space = ExtensionType::try_calculate_account_len::<
            spl_token_2022_interface::state::Account,
        >(&extensions)
        .unwrap();
        let mut create = 0u32.to_le_bytes().to_vec();
        create.extend_from_slice(
            &self
                .svm
                .minimum_balance_for_rent_exemption(space)
                .to_le_bytes(),
        );
        create.extend_from_slice(&(space as u64).to_le_bytes());
        create.extend_from_slice(TOKEN_2022.as_ref());
        let mut instructions = vec![Instruction::new_with_bytes(
            client::SYSTEM_PROGRAM_ID,
            &create,
            vec![
                AccountMeta::new(self.admin.pubkey(), true),
                AccountMeta::new(account.pubkey(), true),
            ],
        )];
        if immutable_owner {
            instructions.push(
                spl_token_2022_interface::instruction::initialize_immutable_owner(
                    &TOKEN_2022,
                    &account.pubkey(),
                )
                .unwrap(),
            );
        }
        instructions.push(
            spl_token_2022_interface::instruction::initialize_account3(
                &TOKEN_2022,
                &account.pubkey(),
                mint,
                owner,
            )
            .unwrap(),
        );
        self.send(&instructions, &[&account]).unwrap();
        account.pubkey()
    }

    /// The evidence [`known_failure_is_the_hooks`] needs: a buy of the mint at `contained` in
    /// `market` into a fresh keypair account without the immutable owner extension, written as
    /// `pipeline-check` writes its traders' accounts, whose logs show the containment hook
    /// program itself failing with `DestinationOwnerCanChange`. The error why not otherwise.
    pub fn show_hook_refusal(
        &mut self,
        market: &Market,
        contained: usize,
    ) -> Result<HookRefusalShown, String> {
        const BUY: u64 = 1_000_000;
        let trader = self.funded_wallet(market, 10 * BUY);
        let mint = market.mints[contained];
        let account = self.keypair_token_2022_account(&trader.pubkey(), &mint, false);
        let options = SwapOptions {
            output_to: Some(account),
            ..SwapOptions::default()
        };
        match self.swap_with(market, &trader, (1 - contained, contained), BUY, &options) {
            Ok(_) => Err(format!(
                "a buy of {mint} into {account}, an account without the immutable owner \
                 extension, went through"
            )),
            Err(failure) => {
                let hook_failed = format!(
                    "Program {} failed: custom program error: {:#x}",
                    containment_hook_id(),
                    HOOK_REFUSAL_NUMBER
                );
                let named = format!(
                    "Error Code: {HOOK_REFUSAL_NAME}. Error Number: {HOOK_REFUSAL_NUMBER}."
                );
                if failure.lines().any(|line| line == hook_failed) && failure.contains(&named) {
                    Ok(HookRefusalShown(()))
                } else {
                    Err(format!(
                        "a buy of {mint} into {account}, an account without the immutable owner \
                         extension, failed, but not in the containment hook with \
                         {HOOK_REFUSAL_NAME}:\n{failure}"
                    ))
                }
            }
        }
    }

    /// A new wallet holding `amount` of each of the market's mints, plus some SOL.
    pub fn funded_wallet(&mut self, market: &Market, amount: u64) -> Keypair {
        let wallet = Keypair::new();
        self.fund(&wallet.pubkey(), market, [amount, amount]);
        wallet
    }

    /// Gives `wallet` some SOL and an associated token account for each of the market's
    /// mints holding `amounts` (replacing any it had).
    pub fn fund(&mut self, wallet: &Pubkey, market: &Market, amounts: [u64; 2]) {
        self.svm.airdrop(wallet, SOL).unwrap();
        for ((mint, token_program), amount) in
            market.mints.iter().zip(&market.token_programs).zip(amounts)
        {
            self.write_token_account(mint, token_program, wallet, amount);
        }
    }

    /// `pipeline_check::write_token_account`, which writes the associated token account of
    /// `owner` for `mint` holding `amount`, made right for Token-2022's native SOL mint too:
    /// Pipeline's helper wraps only SPL Token's, so it would write a Token-2022 wrapped SOL
    /// balance with no lamports behind it and not marked native.
    pub fn write_token_account(
        &mut self,
        mint: &Pubkey,
        token_program: &Pubkey,
        owner: &Pubkey,
        amount: u64,
    ) -> Pubkey {
        let address =
            write_token_account(&mut self.svm, mint, token_program, owner, amount).unwrap();
        let native_2022 = ck(&tax_amm::params::NATIVE_MINTS[1]);
        if *mint == native_2022 && *token_program == TOKEN_2022 {
            let mut account = self.svm.get_account(&address).unwrap();
            let rent = self
                .svm
                .minimum_balance_for_rent_exemption(account.data.len());
            // is_native: a COption<u64> holding the rent-exempt reserve.
            account.data[109..113].copy_from_slice(&1u32.to_le_bytes());
            account.data[113..121].copy_from_slice(&rent.to_le_bytes());
            account.lamports = rent + amount;
            self.svm.set_account(address, account).unwrap();
        }
        address
    }

    /// Sends the tax AMM's `seed` action, signed by `seeder` from their associated token
    /// accounts, with `hook_accounts` after its own.
    pub fn seed_with(
        &mut self,
        market: &Market,
        seeder: &Keypair,
        amounts: [u64; 2],
        hook_accounts: Vec<AccountMeta>,
    ) -> Result<TransactionMetadata, String> {
        let terms = terms_of(&self.tax_market(&market.market_state));
        let instruction = seed_instruction(market, &seeder.pubkey(), amounts, terms, hook_accounts);
        self.send_meta(&[instruction], &[seeder])
    }

    /// [`Env::seed_with`] with the transfer-hook accounts both transfers need.
    pub fn seed(
        &mut self,
        market: &Market,
        seeder: &Keypair,
        amounts: [u64; 2],
    ) -> Result<TransactionMetadata, String> {
        let owner = seeder.pubkey();
        let hooks: Vec<AccountMeta> = (0..2)
            .flat_map(|i| {
                let source =
                    pda::associated_token(&owner, &market.mints[i], &market.token_programs[i]);
                self.hook_accounts(&market.mints[i], source, market.vaults[i], owner)
            })
            .collect();
        self.seed_with(market, seeder, amounts, hooks)
    }

    /// A market on `mints` with `params` (whose seeder is replaced by a fresh wallet),
    /// created and seeded with `amounts` by that wallet.
    pub fn seeded_market(
        &mut self,
        mints: [(Pubkey, Pubkey); 2],
        params: &InitParams,
        amounts: [u64; 2],
    ) -> Market {
        let seeder = Keypair::new();
        let params = InitParams {
            seeder: ak(&seeder.pubkey()),
            ..*params
        };
        let market = self.create_tax_market(mints, &params).unwrap();
        self.fund(&seeder.pubkey(), &market, amounts);
        self.seed(&market, &seeder, amounts).unwrap();
        market
    }

    /// An exact-in swap through the router of `amount_in` of mint `input` for mint
    /// `output`, by `trader` from their associated token accounts, as a terminal sends it:
    /// the strategy accounts resolved, then the transfer-hook accounts of the output mint,
    /// and the input mint's hook accounts for the router. Returns the router's result.
    pub fn swap(
        &mut self,
        market: &Market,
        trader: &Keypair,
        direction: (usize, usize),
        amount_in: u64,
    ) -> Result<client::SwapResult, String> {
        let meta = self.swap_with(
            market,
            trader,
            direction,
            amount_in,
            &SwapOptions::default(),
        )?;
        borsh::from_slice(&meta.return_data.data).map_err(|e| e.to_string())
    }

    /// [`Env::swap`] with `options`, returning the transaction's metadata.
    pub fn swap_with(
        &mut self,
        market: &Market,
        trader: &Keypair,
        (input, output): (usize, usize),
        amount_in: u64,
        options: &SwapOptions,
    ) -> Result<TransactionMetadata, String> {
        let instruction = self.swap_instruction(
            market,
            &trader.pubkey(),
            (input, output),
            amount_in,
            options,
        )?;
        self.send_meta(&[instruction], &[trader])
    }

    /// The side a trade into mint `output` pays Pipeline's fee on, from the router's record of
    /// the market: since Pipeline 0.3 the output when it is the market's fee mint (wrapped
    /// SOL, on a market that trades it, as the tax AMM declares none), the input otherwise.
    pub fn fee_side(&self, market: &Market, output: usize) -> client::FeeSide {
        client::FeeSide::of(&self.router_market(&market.market), &market.mints[output])
    }

    /// What a trader keeps of `arriving` in mint `output`: all of it, or less Pipeline's fee
    /// when the trade pays it out of what arrived. The router's minimum applies to this.
    pub fn kept(&self, market: &Market, output: usize, arriving: u64) -> u64 {
        match self.fee_side(market, output) {
            client::FeeSide::Output => {
                arriving - pipeline_client::interface::fees::pipeline_fee(arriving)
            }
            client::FeeSide::Input => arriving,
        }
    }

    /// The router's `swap` for [`Env::swap_with`], paying Pipeline's fee on the side the
    /// router's record of the market names; `options.min_amount_out` is what the trader keeps.
    pub fn swap_instruction(
        &self,
        market: &Market,
        owner: &Pubkey,
        (input, output): (usize, usize),
        amount_in: u64,
        options: &SwapOptions,
    ) -> Result<Instruction, String> {
        let mode = options.mode.unwrap_or(TradeMode::ExactIn);
        let accounts = self.swap_accounts(market, owner, (input, output), amount_in, options)?;
        let (amount_in, amount_out) = match mode {
            TradeMode::ExactIn => (amount_in, 0),
            TradeMode::ExactOut => (u64::MAX / 2, amount_in),
        };
        let args = client::SwapArgs {
            mode,
            amount_in,
            amount_out,
            min_amount_out: options.min_amount_out,
            integrator_fee_bps: 0,
            input_hook_accounts: accounts.input_hook_accounts.len() as u8,
            extra: vec![],
        };
        Ok(client::swap_with_fee_side(
            &accounts,
            &args,
            self.fee_side(market, output),
        ))
    }

    /// The same trade as [`Env::swap_instruction`]'s, exact-in, sent as a one-hop `route`
    /// (Pipeline 0.3), whose one hop has the swap's accounts; `options.min_amount_out` is
    /// what the trader keeps of the hop's output. Its result is [`Env::route_result`].
    pub fn route_instruction(
        &self,
        market: &Market,
        owner: &Pubkey,
        (input, output): (usize, usize),
        amount_in: u64,
        options: &SwapOptions,
    ) -> Result<Instruction, String> {
        let accounts = self.swap_accounts(market, owner, (input, output), amount_in, options)?;
        let hop = client::RouteHopSpec {
            accounts,
            fee_side: self.fee_side(market, output),
            extra: vec![],
        };
        Ok(client::route(
            owner,
            None,
            &[hop],
            amount_in,
            options.min_amount_out,
            0,
        ))
    }

    /// What a one-hop `route` did, as `swap` returns it: the router's event of its one hop
    /// (a route returns only the first hop's spend and the last hop's output).
    pub fn route_result(meta: &TransactionMetadata) -> Result<client::SwapResult, String> {
        match Env::swap_events(meta).as_slice() {
            [hop] => Ok(client::SwapResult {
                net_sent: hop.net_sent,
                received: hop.received,
                pipeline_fee: hop.pipeline_fee,
                integrator_fee: hop.integrator_fee,
                fee_mint: Pubkey::new_from_array(hop.fee_mint.to_bytes()),
            }),
            hops => Err(format!(
                "a one-hop route emitted {} swap events",
                hops.len()
            )),
        }
    }

    /// A swap's accounts as a terminal builds them, from `owner`'s associated token
    /// accounts (or `options.output_to`): the strategy accounts resolved (or `options.strategy_accounts`), then the
    /// output mint's transfer-hook accounts, and the input mint's hook accounts for the
    /// router.
    fn swap_accounts(
        &self,
        market: &Market,
        owner: &Pubkey,
        (input, output): (usize, usize),
        amount_in: u64,
        options: &SwapOptions,
    ) -> Result<client::SwapAccounts, String> {
        let trader_input =
            pda::associated_token(owner, &market.mints[input], &market.token_programs[input]);
        let trader_output = options.output_to.unwrap_or_else(|| {
            pda::associated_token(owner, &market.mints[output], &market.token_programs[output])
        });
        let mut strategy_accounts = match &options.strategy_accounts {
            Some(accounts) => accounts.clone(),
            None => self.resolve_accounts(market, &exact_in(input, output, amount_in))?,
        };
        strategy_accounts.extend(self.hook_accounts(
            &market.mints[output],
            market.vaults[output],
            trader_output,
            market.authority,
        ));
        let input_hook_accounts = self.hook_accounts(
            &market.mints[input],
            trader_input,
            market.vaults[input],
            *owner,
        );
        Ok(client::SwapAccounts {
            trader: *owner,
            strategy_program: strategy_id(),
            market_state: market.market_state,
            trader_input,
            trader_output,
            input_vault: market.vaults[input],
            input_mint: market.mints[input],
            output_mint: market.mints[output],
            input_token_program: market.token_programs[input],
            output_token_program: market.token_programs[output],
            integrator_fee_account: None,
            strategy_accounts,
            input_hook_accounts,
        })
    }

    /// The transfer-hook accounts a transfer of `mint` needs, or none when it has no hook.
    pub fn hook_accounts(
        &self,
        mint: &Pubkey,
        source: Pubkey,
        destination: Pubkey,
        authority: Pubkey,
    ) -> Vec<AccountMeta> {
        let Some(hook_program) = self.hook_program(mint) else {
            return vec![];
        };
        let transfer = pipeline_client::hooks::HookTransfer {
            source,
            mint: *mint,
            destination,
            authority,
            amount: 0,
        };
        pipeline_check::hooks::resolve_all(&hook_program, &[transfer], |key| {
            Ok(self.svm.get_account(key).map(|account| account.data))
        })
        .expect("the hook's accounts")
    }

    /// The transfer-hook program of a Token-2022 mint, if it has one.
    pub fn hook_program(&self, mint: &Pubkey) -> Option<Pubkey> {
        use spl_token_2022_interface::extension::{transfer_hook, StateWithExtensions};
        let account = self.svm.get_account(mint)?;
        if account.owner != TOKEN_2022 {
            return None;
        }
        let state =
            StateWithExtensions::<spl_token_2022_interface::state::Mint>::unpack(&account.data)
                .ok()?;
        transfer_hook::get_program_id(&state).map(|id| Pubkey::new_from_array(id.to_bytes()))
    }

    /// The router's swap events in a transaction.
    pub fn swap_events(meta: &TransactionMetadata) -> Vec<pipeline_events::SwapEvent> {
        meta.inner_instructions
            .iter()
            .flatten()
            .filter_map(
                |inner| match pipeline_events::decode(&inner.instruction.data) {
                    Some(pipeline_events::PipelineEvent::Swap(event)) => Some(event),
                    _ => None,
                },
            )
            .collect()
    }

    /// Sends `amount` of the market's mint `i` from `owner`'s associated token account to
    /// `to` with a plain token transfer, as anyone can send tokens to a vault.
    pub fn transfer(
        &mut self,
        market: &Market,
        owner: &Keypair,
        i: usize,
        to: Pubkey,
        amount: u64,
    ) -> Result<TransactionMetadata, String> {
        let from =
            pda::associated_token(&owner.pubkey(), &market.mints[i], &market.token_programs[i]);
        let decimals = self.svm.get_account(&market.mints[i]).unwrap().data[44];
        let mut data = vec![12u8];
        data.extend_from_slice(&amount.to_le_bytes());
        data.push(decimals);
        let mut accounts = vec![
            AccountMeta::new(from, false),
            AccountMeta::new_readonly(market.mints[i], false),
            AccountMeta::new(to, false),
            AccountMeta::new_readonly(owner.pubkey(), true),
        ];
        accounts.extend(self.hook_accounts(&market.mints[i], from, to, owner.pubkey()));
        let instruction = Instruction::new_with_bytes(market.token_programs[i], &data, accounts);
        self.send_meta(&[instruction], &[owner])
    }

    /// Sends the tax AMM's `distribute` action for `slot`, signed and paid for by `caller`,
    /// with the slot's wallet read from the market state and the transfer-hook accounts the
    /// payout needs after its own.
    pub fn distribute(
        &mut self,
        market: &Market,
        caller: &Keypair,
        slot: u8,
    ) -> Result<TransactionMetadata, String> {
        let state = self.tax_market(&market.market_state);
        let tax_side = state.tax_side as usize;
        let wallet = slot_wallet(&state, slot);
        let token_account = pda::associated_token(
            &wallet,
            &market.mints[tax_side],
            &market.token_programs[tax_side],
        );
        let hooks = self.hook_accounts(
            &market.mints[tax_side],
            market.vaults[tax_side],
            token_account,
            market.authority,
        );
        let instruction =
            distribute_instruction(market, tax_side, &caller.pubkey(), slot, &wallet, hooks);
        self.send_meta(&[instruction], &[caller])
    }

    /// A token account's balance, or 0 when it does not exist.
    pub fn balance_or_zero(&self, account: &Pubkey) -> u64 {
        match self.svm.get_account(account) {
            Some(found) if found.data.len() >= 72 => {
                u64::from_le_bytes(found.data[64..72].try_into().unwrap())
            }
            _ => 0,
        }
    }

    /// Writes a mint's supply. [`Env::fund`] writes balances without minting them, so a test
    /// that measures a burn by the supply first gives the mint one that covers them.
    pub fn set_supply(&mut self, mint: &Pubkey, supply: u64) {
        let mut account = self.svm.get_account(mint).expect("mint");
        account.data[36..44].copy_from_slice(&supply.to_le_bytes());
        self.svm.set_account(*mint, account).unwrap();
    }

    /// A mint's supply.
    pub fn supply(&self, mint: &Pubkey) -> u64 {
        let data = self.svm.get_account(mint).expect("mint").data;
        u64::from_le_bytes(data[36..44].try_into().unwrap())
    }

    /// A token account's balance.
    pub fn balance(&self, account: &Pubkey) -> u64 {
        let data = self.svm.get_account(account).expect("token account").data;
        u64::from_le_bytes(data[64..72].try_into().unwrap())
    }
}

impl Default for Env {
    fn default() -> Self {
        Self::new()
    }
}

/// How [`Env::swap_with`] departs from a plain exact-in swap with no minimum.
#[derive(Clone, Debug, Default)]
pub struct SwapOptions {
    pub min_amount_out: u64,
    /// Exact-out sends `amount` as the output wanted.
    pub mode: Option<TradeMode>,
    /// The strategy accounts to pass instead of resolving them.
    pub strategy_accounts: Option<Vec<AccountMeta>>,
    /// The output account to pay into instead of the trader's associated token account.
    pub output_to: Option<Pubkey>,
}

/// The buy and sell tax a market's tax authority last set: its pending rates while a change
/// waits (docs/spec/tax-amm.md, "Rates"), the rates in force otherwise.
pub fn set_rates(state: &TaxMarket) -> (u16, u16) {
    let [buy, sell] = state.rates_at(u64::MAX);
    (buy, sell)
}

/// The containment hook's program id, as the tax AMM compiles it in: the one transfer hook
/// program a market's mint may name (docs/spec/tax-amm.md, "Mint rules").
pub fn containment_hook_id() -> Pubkey {
    ck(&tax_amm::config::CONTAINMENT_HOOK_ID)
}

/// A mint's unlock PDA under the containment hook, `["unlock", mint]`: a contained mint's
/// transfer hook authority.
pub fn unlock_pda(mint: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(
        &[tax_amm::config::CONTAINMENT_UNLOCK_SEED, mint.as_ref()],
        &containment_hook_id(),
    )
    .0
}

/// What [`Env::create_mint_with`] sets up besides a plain mint.
#[derive(Clone, Copy, Debug)]
pub struct MintOptions {
    pub decimals: u8,
    /// Keeps the admin as the mint authority; otherwise it is revoked once the mint is set
    /// up, as a market's mint must be at the seed unless it is a quote mint
    /// (docs/spec/tax-amm.md, "Mint rules"). [`Env::fund`] writes balances without minting.
    pub mint_authority: bool,
    pub freeze_authority: bool,
    /// The transfer hook's program; the default key for an extension with no program.
    pub transfer_hook: Option<Pubkey>,
    /// The transfer hook's authority; the admin when `None`, no authority when the default
    /// key.
    pub transfer_hook_authority: Option<Pubkey>,
    pub transfer_fee_bps: Option<u16>,
    pub permanent_delegate: bool,
}

impl Default for MintOptions {
    fn default() -> Self {
        MintOptions {
            decimals: 6,
            mint_authority: false,
            freeze_authority: false,
            transfer_hook: None,
            transfer_hook_authority: None,
            transfer_fee_bps: None,
            permanent_delegate: false,
        }
    }
}

/// An anonymous exact-in trade request.
pub fn exact_in(input: usize, output: usize, amount: u64) -> TradeRequest {
    TradeRequest {
        mode: TradeMode::ExactIn,
        input_index: input as u8,
        output_index: output as u8,
        amount,
        trader: None,
        extra: vec![],
    }
}

/// The tax AMM's `seed` action, in the account order `metadata.json` lists: the seeder,
/// the market state, the seeder's associated token account for each mint, the vaults, the
/// mints and their token programs, then `hook_accounts`.
pub fn seed_instruction(
    market: &Market,
    seeder: &Pubkey,
    amounts: [u64; 2],
    expected_terms: [u8; 32],
    hook_accounts: Vec<AccountMeta>,
) -> Instruction {
    use anchor_lang::InstructionData;
    let data = tax_amm::instruction::Seed {
        amount_0: amounts[0],
        amount_1: amounts[1],
        expected_terms,
    }
    .data();
    let source =
        |i: usize| pda::associated_token(seeder, &market.mints[i], &market.token_programs[i]);
    let mut accounts = vec![
        AccountMeta::new_readonly(*seeder, true),
        AccountMeta::new(market.market_state, false),
        AccountMeta::new(source(0), false),
        AccountMeta::new(source(1), false),
        AccountMeta::new(market.vaults[0], false),
        AccountMeta::new(market.vaults[1], false),
        AccountMeta::new_readonly(market.mints[0], false),
        AccountMeta::new_readonly(market.mints[1], false),
        AccountMeta::new_readonly(market.token_programs[0], false),
        AccountMeta::new_readonly(market.token_programs[1], false),
    ];
    accounts.extend(hook_accounts);
    Instruction::new_with_bytes(strategy_id(), &data, accounts)
}

/// The hash of a market's terms the seed checks (docs/spec/tax-amm.md, "The seed"), written
/// out from the spec rather than taken from the program: the SHA-256 of the Borsh encoding of
/// the two mints, the creation parameters (`init_data`'s fields, in their order), the
/// pending buy and sell tax and the slot they apply from (all 0 when nothing is pending).
pub fn terms_hash(mints: [Pubkey; 2], params: &InitParams, pending: ([u16; 2], u64)) -> [u8; 32] {
    use sha2::Digest;
    let mut bytes = vec![];
    for mint in mints {
        bytes.extend_from_slice(mint.as_ref());
    }
    bytes.extend(init_data(params));
    bytes.extend_from_slice(&pending.0[0].to_le_bytes());
    bytes.extend_from_slice(&pending.0[1].to_le_bytes());
    bytes.extend_from_slice(&pending.1.to_le_bytes());
    sha2::Sha256::digest(&bytes).into()
}

/// [`terms_hash`] of a market state as it stands, as a client that shows the market to its
/// seeder computes it.
pub fn terms_of(state: &TaxMarket) -> [u8; 32] {
    terms_hash(
        state.mints.map(|mint| ck(&mint)),
        &state.params(),
        (
            [state.pending_buy_tax_bps, state.pending_sell_tax_bps],
            state.pending_from_slot,
        ),
    )
}

/// The wallet a tax slot is paid to, as the program's `TaxMarket::slot_wallet` says
/// (docs/spec/tax-amm.md, "Payout"), as the client's key type; the default key for the burn,
/// an unused slot and a slot number out of range.
pub fn slot_wallet(state: &TaxMarket, slot: u8) -> Pubkey {
    state
        .slot_wallet(slot as usize)
        .map(|wallet| ck(&wallet))
        .unwrap_or_default()
}

/// The tax AMM's `distribute` action, in the account order `metadata.json` lists: the
/// caller, who pays for a missing token account, the market state, the vault authority,
/// the tax-side vault and mint, the slot's wallet and its associated token account for the
/// tax-side mint, the tax-side token program, the associated token program and the system
/// program, then `hook_accounts`.
pub fn distribute_instruction(
    market: &Market,
    tax_side: usize,
    caller: &Pubkey,
    slot: u8,
    wallet: &Pubkey,
    hook_accounts: Vec<AccountMeta>,
) -> Instruction {
    use anchor_lang::InstructionData;
    let data = tax_amm::instruction::Distribute { slot }.data();
    let (mint, token_program) = (market.mints[tax_side], market.token_programs[tax_side]);
    let mut accounts = vec![
        AccountMeta::new(*caller, true),
        AccountMeta::new(market.market_state, false),
        AccountMeta::new_readonly(market.authority, false),
        AccountMeta::new(market.vaults[tax_side], false),
        // Writable only for the burn, which changes the supply.
        if slot == tax_amm::state::BURN_SLOT {
            AccountMeta::new(mint, false)
        } else {
            AccountMeta::new_readonly(mint, false)
        },
        AccountMeta::new_readonly(*wallet, false),
        AccountMeta::new(pda::associated_token(wallet, &mint, &token_program), false),
        AccountMeta::new_readonly(token_program, false),
        AccountMeta::new_readonly(client::ASSOCIATED_TOKEN_PROGRAM_ID, false),
        AccountMeta::new_readonly(client::SYSTEM_PROGRAM_ID, false),
    ];
    accounts.extend(hook_accounts);
    Instruction::new_with_bytes(strategy_id(), &data, accounts)
}

pub fn strategy_call<T: borsh::BorshSerialize>(
    discriminator: [u8; 8],
    argument: &T,
    accounts: Vec<AccountMeta>,
) -> Instruction {
    let mut data = discriminator.to_vec();
    data.extend(borsh::to_vec(argument).unwrap());
    Instruction::new_with_bytes(strategy_id(), &data, accounts)
}

/// Fails unless `result` is the strategy refusing with `error`: Anchor's error number for it
/// in the transaction error, and its name in the logs.
pub fn assert_refused<T>(result: Result<T, String>, error: StrategyError) {
    let name = format!("{error:?}");
    let number = anchor_lang::error::ERROR_CODE_OFFSET + error as u32;
    match result {
        Ok(_) => panic!("expected the strategy to refuse with {name}, but it passed"),
        Err(failure) => assert!(
            failure.contains(&format!("Custom({number})"))
                && failure.contains(&format!("Error Code: {name}.")),
            "expected the strategy to refuse with {name} ({number}), got:\n{failure}"
        ),
    }
}

/// The compute units each invocation of the strategy consumed, in order, from a
/// transaction's logs. A cost includes the strategy's own calls to other programs.
pub fn strategy_compute(logs: &[String]) -> Vec<u64> {
    let prefix = format!("Program {} consumed ", strategy_id());
    logs.iter()
        .filter_map(|line| line.strip_prefix(&prefix))
        .map(|rest| rest.split(' ').next().unwrap().parse().unwrap())
        .collect()
}

/// The `MarketCreated` events the strategy logged.
pub fn market_created_events(logs: &[String]) -> Vec<MarketCreated> {
    strategy_events(logs)
}

/// The strategy's events of type `E` in a transaction's logs.
pub fn strategy_events<E: Discriminator + AnchorDeserialize>(logs: &[String]) -> Vec<E> {
    logs.iter()
        .filter_map(|line| line.strip_prefix("Program data: "))
        .filter_map(|data| base64::engine::general_purpose::STANDARD.decode(data).ok())
        .filter_map(|bytes| {
            let body = bytes.strip_prefix(E::DISCRIMINATOR)?;
            E::try_from_slice(body).ok()
        })
        .collect()
}

/// System program `CreateAccount`.
fn create_account(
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

/// The associated token program's `CreateIdempotent`: `owner`'s token account for `mint`,
/// paid for by `payer`, created unless it exists.
pub fn create_token_account_idempotent(
    payer: &Pubkey,
    owner: &Pubkey,
    mint: &Pubkey,
    token_program: &Pubkey,
) -> Instruction {
    Instruction::new_with_bytes(
        client::ASSOCIATED_TOKEN_PROGRAM_ID,
        &[1],
        vec![
            AccountMeta::new(*payer, true),
            AccountMeta::new(pda::associated_token(owner, mint, token_program), false),
            AccountMeta::new_readonly(*owner, false),
            AccountMeta::new_readonly(*mint, false),
            AccountMeta::new_readonly(client::SYSTEM_PROGRAM_ID, false),
            AccountMeta::new_readonly(*token_program, false),
        ],
    )
}

/// Writes `owner`'s associated token account for `mint` holding `amount` straight into the VM,
/// as `pipeline_check::write_token_account` does, but for a Token-2022 mint with the immutable
/// owner extension too, as every real Token-2022 associated token account has it (the
/// associated token program initialises it before `InitializeAccount3`). The containment hook
/// refuses to deliver a contained token into an account without it (`HOOK-47`), so an account
/// written without it would make the tests see a refusal no real holder meets. Canary's own
/// writer (`crates/canary/src/token_account.rs`) does the same in its own workspace.
pub fn write_token_account(
    svm: &mut LiteSVM,
    mint: &Pubkey,
    token_program: &Pubkey,
    owner: &Pubkey,
    amount: u64,
) -> Result<Pubkey, String> {
    use spl_token_2022_interface::extension::account_len::{
        try_calculate_account_len_from_mint_data, try_for_each_required_init_account_extension,
    };
    use spl_token_2022_interface::extension::{
        BaseStateWithExtensions, BaseStateWithExtensionsMut, ExtensionType, PodStateWithExtensions,
        StateWithExtensions, StateWithExtensionsMut,
    };
    use spl_token_2022_interface::pod::PodMint;
    use spl_token_2022_interface::state::Account as TokenAccount;

    let address = pipeline_check::write_token_account(svm, mint, token_program, owner, amount)?;
    if *token_program != TOKEN_2022 {
        return Ok(address);
    }
    fn text(e: impl std::fmt::Display) -> String {
        e.to_string()
    }
    let written = svm
        .get_account(&address)
        .ok_or("token account not written")?;
    let mint_data = svm.get_account(mint).ok_or("mint does not exist")?.data;
    let len =
        try_calculate_account_len_from_mint_data(&mint_data, &[ExtensionType::ImmutableOwner])
            .map_err(text)?;
    let mut required = vec![];
    let pod = PodStateWithExtensions::<PodMint>::unpack(&mint_data).map_err(text)?;
    try_for_each_required_init_account_extension(pod.get_tlv_data(), |extension| {
        required.push(extension);
        Ok(())
    })
    .map_err(text)?;
    let base = StateWithExtensions::<TokenAccount>::unpack(&written.data)
        .map_err(text)?
        .base;
    let mut data = vec![0u8; len];
    let mut state =
        StateWithExtensionsMut::<TokenAccount>::unpack_uninitialized(&mut data).map_err(text)?;
    state
        .init_account_extension_from_type(ExtensionType::ImmutableOwner)
        .map_err(text)?;
    for extension in required {
        state
            .init_account_extension_from_type(extension)
            .map_err(text)?;
    }
    state.base = base;
    state.pack_base();
    state.init_account_type().map_err(text)?;
    let lamports = written.lamports - svm.minimum_balance_for_rent_exemption(written.data.len())
        + svm.minimum_balance_for_rent_exemption(len);
    svm.set_account(
        address,
        solana_account::Account {
            lamports,
            data,
            owner: *token_program,
            executable: false,
            rent_epoch: 0,
        },
    )
    .map_err(|e| e.to_string())?;
    Ok(address)
}

/// The containment hook's refusal of a destination whose owner can change: its error
/// `DestinationOwnerCanChange`, number 6023, and how a failed swap's text shows it. The number
/// alone does not say the hook raised it, since 6023 is also the router's `SetupPayerMisused`
/// and the buy wall AMM's `ExactOutNotSupported`: [`Env::show_hook_refusal`] gives that
/// evidence.
pub const HOOK_REFUSAL_NUMBER: u32 = 6023;
pub const HOOK_REFUSAL_NAME: &str = "DestinationOwnerCanChange";
pub const HOOK_REFUSAL: &str = "Custom(6023)";

/// Evidence, made only by [`Env::show_hook_refusal`], that on a market the containment hook
/// itself refuses a buy into an account written as `pipeline-check` writes its traders'.
#[derive(Debug)]
pub struct HookRefusalShown(());

/// Whether a `pipeline-check` check known to fail on a market with a contained mint, because
/// its buys go into the checker's own trader accounts, which lack the immutable owner extension
/// every real associated token account has (`HOOK-47`), failed only for that: every swap of
/// `quote_matches_swap` that did not match, and every trip of `round_trip` that errored, failed
/// with error 6023, so no real mismatch hides behind the first one its message names, and the
/// hook was shown raising 6023 on the market (`_shown`), since the checker's text names the
/// number but not the program.
pub fn known_failure_is_the_hooks(
    check: &pipeline_check::CheckResult,
    _shown: &HookRefusalShown,
) -> Result<(), String> {
    let (rows, failed): (&str, fn(&serde_json::Value) -> bool) = match check.id.as_str() {
        "quote_matches_swap" => ("swaps", |row| {
            row["matched"] == serde_json::Value::Bool(false)
        }),
        "round_trip" => ("trips", |row| !row["error"].is_null()),
        other => return Err(format!("{other} is not a known failure")),
    };
    let rows = check.details[rows]
        .as_array()
        .ok_or_else(|| format!("{}: no {rows} in its details", check.id))?;
    let failures: Vec<&serde_json::Value> = rows.iter().filter(|row| failed(row)).collect();
    if failures.is_empty() {
        return Err(format!("{}: no failed swap in its details", check.id));
    }
    for row in failures {
        let error = row["error"].as_str().unwrap_or_default();
        if !error.contains(HOOK_REFUSAL) {
            return Err(format!(
                "{}: a swap failed for another reason than the hook's refusal: {row}",
                check.id
            ));
        }
    }
    Ok(())
}
