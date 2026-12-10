//! Test setup: the real Pipeline router and this single-use AMM in LiteSVM, from Pipeline's
//! strategy template's harness.
//!
//! Programs are loaded from files, so build first:
//!
//! - this program: `cargo build-sbf --manifest-path programs/__CRATE__/Cargo.toml` writes
//!   `programs/target/deploy/__LIB__.so` (set `SBF_OUT_DIR` to read it from somewhere else);
//! - the router: `scripts/fetch-router.sh` copies the devnet build to
//!   `fixtures/router/pipeline.so`, checked against the hash pinned in `fixtures/pins.env`
//!   (set `PIPELINE_ROUTER_SO` to use another file).
//!
//! Every helper sends real transactions through the router, the same instructions a front end
//! would send on devnet.

#![allow(dead_code)]

pub mod ceilings;

use std::path::PathBuf;

use litesvm::LiteSVM;
use pipeline_client::{self as client, pda, AccountMeta, Instruction, Pubkey, TradeMode};
use sha2::{Digest, Sha256};
use solana_keypair::Keypair;
use solana_signer::Signer;
use solana_transaction::Transaction;

pub use __LIB__::InitParams;
pub use pipeline_client::interface::{QuoteResult, ResolveRequest, ResolveResult, TradeRequest};

pub const SOL: u64 = 1_000_000_000;
pub const TOKEN: Pubkey = client::TOKEN_PROGRAM_ID;
pub const TOKEN_2022: Pubkey = client::TOKEN_2022_PROGRAM_ID;
/// The Unix time every test starts at.
pub const START: i64 = 1_800_000_000;

/// Size of an SPL Token mint account.
const SPL_MINT_LEN: usize = 82;
/// Where an SPL Token or Token-2022 mint keeps its supply, and a token account its amount.
const MINT_SUPPLY: std::ops::Range<usize> = 36..44;
const TOKEN_AMOUNT: std::ops::Range<usize> = 64..72;

/// Writes `owner`'s associated token account of `mint` holding `amount`, as `pipeline-check`'s
/// helper does, and moves the mint's supply by the change, so the supply is always what the
/// token accounts hold: the fixed-price sale's seed must be the token's whole supply.
pub fn write_token_account(
    svm: &mut LiteSVM,
    mint: &Pubkey,
    token_program: &Pubkey,
    owner: &Pubkey,
    amount: u64,
) -> Result<Pubkey, String> {
    let address = pda::associated_token(owner, mint, token_program);
    let before = svm
        .get_account(&address)
        .filter(|account| account.data.len() >= TOKEN_AMOUNT.end)
        .map_or(0, |account| u64::from_le_bytes(account.data[TOKEN_AMOUNT].try_into().unwrap()));
    pipeline_check::write_token_account(svm, mint, token_program, owner, amount)?;
    let mut mint_account = svm.get_account(mint).ok_or_else(|| format!("mint {mint} does not exist"))?;
    let supply = u64::from_le_bytes(mint_account.data[MINT_SUPPLY].try_into().unwrap());
    let supply = (supply as i128 + amount as i128 - before as i128) as u64;
    mint_account.data[MINT_SUPPLY].copy_from_slice(&supply.to_le_bytes());
    svm.set_account(*mint, mint_account).map_err(|e| e.to_string())?;
    Ok(address)
}

/// The program's address, from its `declare_id!`.
pub fn strategy_id() -> Pubkey {
    Pubkey::new_from_array(__LIB__::ID.to_bytes())
}

fn crate_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn read_program(path: PathBuf, hint: &str) -> Vec<u8> {
    std::fs::read(&path).unwrap_or_else(|e| panic!("{}: {e}. {hint}", path.display()))
}

/// The program, as `cargo build-sbf` built it.
pub fn strategy_so() -> Vec<u8> {
    let dir = std::env::var("SBF_OUT_DIR")
        .map(PathBuf::from)
        .or_else(|_| std::env::var("CARGO_TARGET_DIR").map(|dir| PathBuf::from(dir).join("deploy")))
        .unwrap_or_else(|_| crate_dir().join("../target/deploy"));
    read_program(
        dir.join("__LIB__.so"),
        "Build it first: cargo build-sbf --manifest-path programs/__CRATE__/Cargo.toml",
    )
}

/// The Pipeline router, as deployed on devnet.
pub fn router_so() -> Vec<u8> {
    let path = std::env::var("PIPELINE_ROUTER_SO")
        .map(PathBuf::from)
        .unwrap_or_else(|_| crate_dir().join("../../fixtures/router/pipeline.so"));
    read_program(path, "Run `scripts/fetch-router.sh` first.")
}

/// Rewrites the upgrade authority in an upgradeable program's ProgramData header.
fn set_upgrade_authority(svm: &mut LiteSVM, program: &Pubkey, authority: &Pubkey) {
    let address = pda::program_data(program);
    let mut account = svm.get_account(&address).expect("program data");
    account.data[12] = 1;
    account.data[13..45].copy_from_slice(authority.as_ref());
    svm.set_account(address, account).unwrap();
}

/// How [`Env::create_mint_with`] sets up a mint.
#[derive(Default)]
pub struct MintSetup {
    /// A Token-2022 transfer fee, in basis points.
    pub transfer_fee_bps: Option<u16>,
    /// Keep the admin as the mint authority instead of revoking it.
    pub keep_mint_authority: bool,
    /// Make the admin the freeze authority.
    pub freeze_authority: bool,
    /// A Token-2022 transfer hook: its authority and its program.
    pub hook: Option<(Option<Pubkey>, Option<Pubkey>)>,
    /// Renounce the hook's authority (the admin) after creating the mint, which is how a hook is
    /// cleared for good: Token-2022 refuses to initialize one with neither field.
    pub renounce_hook_authority: bool,
}

/// A market recorded by the router.
pub struct Market {
    /// The router's Market account, the address integrators and `pipeline-check` use.
    pub market: Pubkey,
    /// The program's market state.
    pub state: Pubkey,
    pub mints: [Pubkey; 2],
    pub token_programs: [Pubkey; 2],
    pub authority: Pubkey,
    pub vaults: [Pubkey; 2],
    pub params: InitParams,
}

impl Market {
    /// The mint the rules gate buying.
    pub fn token(&self) -> usize {
        self.params.token_index as usize
    }

    /// The other mint.
    pub fn money(&self) -> usize {
        1 - self.token()
    }

    /// `wallet`'s associated token account for the market's mint `side`.
    pub fn wallet_account(&self, wallet: &Pubkey, side: usize) -> Pubkey {
        pda::associated_token(wallet, &self.mints[side], &self.token_programs[side])
    }
}

/// A VM with the router configured and this program deployed and registered.
pub struct Env {
    pub svm: LiteSVM,
    /// Pays for everything, is the router's admin and the program's upgrade authority, and
    /// is the mints' authority.
    pub admin: Keypair,
    /// The logs of the last transaction sent or simulated that succeeded.
    logs: std::cell::RefCell<Vec<String>>,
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
        let mut env = Env { svm, admin, logs: Default::default() };
        env.set_time(START);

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

    /// The cluster's Unix time.
    pub fn now(&self) -> i64 {
        self.svm.get_sysvar::<solana_clock::Clock>().unix_timestamp
    }

    /// Moves the clock to the Unix time `unix`, a slot later.
    pub fn set_time(&mut self, unix: i64) {
        let mut clock = self.svm.get_sysvar::<solana_clock::Clock>();
        clock.unix_timestamp = unix;
        clock.slot += 1;
        self.svm.set_sysvar(&clock);
    }

    /// Moves the clock on by the seed's buy delay, to the first second a market seeded now
    /// takes a buy.
    pub fn tick(&mut self) {
        let now = self.now();
        self.set_time(now + SEED_BUY_DELAY);
    }

    /// Sends a transaction paid for by the admin. Returns the return data, or the error and
    /// logs.
    pub fn send(&mut self, instructions: &[Instruction], signers: &[&Keypair]) -> Result<Vec<u8>, String> {
        self.svm.expire_blockhash();
        let mut all = vec![&self.admin];
        all.extend_from_slice(signers);
        let tx = Transaction::new_signed_with_payer(
            instructions,
            Some(&self.admin.pubkey()),
            &all,
            self.svm.latest_blockhash(),
        );
        let meta = self
            .svm
            .send_transaction(tx)
            .map_err(|failed| format!("{:?}\n{}", failed.err, failed.meta.logs.join("\n")))?;
        self.logs.replace(meta.logs);
        Ok(meta.return_data.data)
    }

    /// The logs of the last transaction sent or simulated that succeeded.
    pub fn last_logs(&self) -> Vec<String> {
        self.logs.borrow().clone()
    }

    /// Runs a read-only instruction in simulation and returns its return data.
    pub fn simulate(&self, instruction: Instruction) -> Result<Vec<u8>, String> {
        let tx = Transaction::new_signed_with_payer(
            &[instruction],
            Some(&self.admin.pubkey()),
            &[&self.admin],
            self.svm.latest_blockhash(),
        );
        let info = self
            .svm
            .simulate_transaction(tx)
            .map_err(|failed| format!("{:?}\n{}", failed.err, failed.meta.logs.join("\n")))?;
        self.logs.replace(info.meta.logs);
        Ok(info.meta.return_data.data)
    }

    /// A new mint with no mint or freeze authority left, as the seed requires of every mint
    /// outside the quote mints (balances are written straight into token accounts). For
    /// Token-2022, `transfer_fee_bps` adds a transfer fee, an extension the mint rules refuse.
    pub fn create_mint(&mut self, token_program: &Pubkey, decimals: u8, transfer_fee_bps: Option<u16>) -> Pubkey {
        self.create_mint_with(token_program, decimals, MintSetup { transfer_fee_bps, ..MintSetup::default() })
    }

    /// A new mint set up as `setup` says, with the admin as every authority it keeps.
    pub fn create_mint_with(&mut self, token_program: &Pubkey, decimals: u8, setup: MintSetup) -> Pubkey {
        use spl_token_2022_interface::extension::{transfer_fee, transfer_hook, ExtensionType};
        use spl_token_2022_interface::{instruction, state};

        let MintSetup { transfer_fee_bps, keep_mint_authority, freeze_authority, hook, renounce_hook_authority } = setup;
        let mint = Keypair::new();
        let authority = self.admin.pubkey();
        let mut extensions = vec![];
        if transfer_fee_bps.is_some() {
            extensions.push(ExtensionType::TransferFeeConfig);
        }
        if hook.is_some() {
            extensions.push(ExtensionType::TransferHook);
        }
        let space = if *token_program == TOKEN {
            SPL_MINT_LEN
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
        if let Some(bps) = transfer_fee_bps {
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
        if let Some((hook_authority, hook_program)) = hook {
            instructions.push(
                transfer_hook::instruction::initialize(token_program, &mint.pubkey(), hook_authority, hook_program)
                    .unwrap(),
            );
        }
        let freeze = freeze_authority.then_some(&authority);
        instructions.push(
            instruction::initialize_mint2(token_program, &mint.pubkey(), &authority, freeze, decimals).unwrap(),
        );
        if renounce_hook_authority {
            instructions.push(
                instruction::set_authority(
                    token_program,
                    &mint.pubkey(),
                    None,
                    instruction::AuthorityType::TransferHookProgramId,
                    &authority,
                    &[],
                )
                .unwrap(),
            );
        }
        if !keep_mint_authority {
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
        self.send(&instructions, &[&mint]).unwrap();
        mint.pubkey()
    }

    /// Two plain mints, SPL Token and Token-2022, so every test covers both programs.
    pub fn two_mints(&mut self) -> [(Pubkey, Pubkey); 2] {
        [
            (self.create_mint(&TOKEN, 6, None), TOKEN),
            (self.create_mint(&TOKEN_2022, 9, None), TOKEN_2022),
        ]
    }

    /// A new wallet holding `amount` of each of the market's mints, plus some SOL.
    pub fn funded_wallet(&mut self, mints: &[(Pubkey, Pubkey); 2], amount: u64) -> Keypair {
        let wallet = Keypair::new();
        self.svm.airdrop(&wallet.pubkey(), SOL).unwrap();
        for (mint, token_program) in mints {
            write_token_account(&mut self.svm, mint, token_program, &wallet.pubkey(), amount).unwrap();
        }
        wallet
    }

    /// Creates a market through the router's `create_market`, with a fresh market state
    /// keypair, and makes both mints sellable with `init_fee_account`, in one transaction, as
    /// `metadata.json`'s `init` describes it.
    pub fn create_market(&mut self, mints: [(Pubkey, Pubkey); 2], params: InitParams) -> Result<Market, String> {
        self.create_market_at(Keypair::new(), mints, params)
    }

    /// [`Env::create_market`] with `state` as the market state keypair.
    pub fn create_market_at(
        &mut self,
        state: Keypair,
        mints: [(Pubkey, Pubkey); 2],
        params: InitParams,
    ) -> Result<Market, String> {
        let program = strategy_id();
        let [(mint_0, token_program_0), (mint_1, token_program_1)] = mints;
        let strategy_accounts = init_accounts(&state.pubkey(), mints);
        let authority = strategy_accounts[2].pubkey;
        let (vault_0, vault_1) = (strategy_accounts[3].pubkey, strategy_accounts[4].pubkey);
        let creator = self.admin.pubkey();
        let create = client::create_market(&client::CreateMarket {
            creator,
            strategy_program: program,
            market_state: state.pubkey(),
            market_state_signs: true,
            init_data: borsh::to_vec(&params).unwrap(),
            max_creator_lamports: SOL,
            strategy_accounts,
        });
        let market = pda::market(&program, &state.pubkey());
        let fee_0 = client::init_fee_account(&creator, &market, &mint_0, &token_program_0);
        let fee_1 = client::init_fee_account(&creator, &market, &mint_1, &token_program_1);
        self.send(&[create, fee_0, fee_1], &[&state])?;
        Ok(Market {
            market,
            state: state.pubkey(),
            mints: [mint_0, mint_1],
            token_programs: [token_program_0, token_program_1],
            authority,
            vaults: [vault_0, vault_1],
            params,
        })
    }

    /// The program's `seed`, signed by `seeder` from their associated token accounts, naming
    /// `terms` as the hash of the terms they agreed to.
    pub fn seed_with_terms(
        &mut self,
        market: &Market,
        seeder: &Keypair,
        amounts: [u64; 2],
        terms: [u8; 32],
    ) -> Result<(), String> {
        let seed = seed_instruction(market, &seeder.pubkey(), amounts, terms);
        self.send(&[seed], &[seeder]).map(|_| ())
    }

    /// [`Env::seed_with_terms`] with the market's own terms.
    pub fn seed(&mut self, market: &Market, seeder: &Keypair, amounts: [u64; 2]) -> Result<(), String> {
        let terms = terms_hash(market);
        self.seed_with_terms(market, seeder, amounts, terms)
    }

    /// The router's ten fixed trade accounts for a read-only call, with placeholders for the
    /// trader, as an integrator's quoter passes them.
    fn read_accounts(&self, market: &Market, trade: &TradeRequest) -> Vec<AccountMeta> {
        let input = trade.input_index as usize;
        let output = trade.output_index as usize;
        let placeholder = client::SYSTEM_PROGRAM_ID;
        vec![
            AccountMeta::new_readonly(market.market, false),
            AccountMeta::new_readonly(market.state, false),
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

    /// The accounts a swap needs, from `pipeline_resolve_accounts`.
    pub fn resolve_accounts(&self, market: &Market, trade: &TradeRequest) -> Result<Vec<AccountMeta>, String> {
        let request = ResolveRequest {
            trade: trade.clone(),
            round: 0,
        };
        let instruction = strategy_call(
            client::interface::discriminator::RESOLVE_ACCOUNTS,
            &request,
            self.read_accounts(market, trade),
        );
        let data = self.simulate(instruction)?;
        let result: ResolveResult = borsh::from_slice(&data).map_err(|e| e.to_string())?;
        assert!(result.complete, "resolution completes in one round");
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

    /// The program's `pipeline_quote`, in vault amounts (before Pipeline's fee).
    pub fn quote(&self, market: &Market, trade: &TradeRequest) -> Result<QuoteResult, String> {
        let strategy_accounts = self.resolve_accounts(market, trade)?;
        let mut accounts = self.read_accounts(market, trade);
        accounts.extend(strategy_accounts.iter().map(|a| AccountMeta::new_readonly(a.pubkey, false)));
        let instruction = strategy_call(client::interface::discriminator::QUOTE, trade, accounts);
        let data = self.simulate(instruction)?;
        borsh::from_slice(&data).map_err(|e| e.to_string())
    }

    /// An exact-in swap through the router of `amount_in` of mint `input` for mint `output`,
    /// by `trader` from their associated token accounts, resolved with the trader named.
    pub fn swap(
        &mut self,
        market: &Market,
        trader: &Keypair,
        (input, output): (usize, usize),
        amount_in: u64,
        min_amount_out: u64,
    ) -> Result<client::SwapResult, String> {
        let swap = self.swap_instruction(market, &trader.pubkey(), (input, output), amount_in, min_amount_out)?;
        let data = self.send(&[swap], &[trader])?;
        borsh::from_slice(&data).map_err(|e| e.to_string())
    }

    /// [`Env::swap`]'s instruction, for `owner` to sign, resolved now.
    pub fn swap_instruction(
        &self,
        market: &Market,
        owner: &Pubkey,
        (input, output): (usize, usize),
        amount_in: u64,
        min_amount_out: u64,
    ) -> Result<Instruction, String> {
        let owner = *owner;
        let trade = trade_by(&owner, input, output, amount_in);
        let accounts = client::SwapAccounts {
            trader: owner,
            strategy_program: strategy_id(),
            market_state: market.state,
            trader_input: pda::associated_token(&owner, &market.mints[input], &market.token_programs[input]),
            trader_output: pda::associated_token(&owner, &market.mints[output], &market.token_programs[output]),
            input_vault: market.vaults[input],
            input_mint: market.mints[input],
            output_mint: market.mints[output],
            input_token_program: market.token_programs[input],
            output_token_program: market.token_programs[output],
            integrator_fee_account: None,
            strategy_accounts: self.resolve_accounts(market, &trade)?,
            input_hook_accounts: vec![],
        };
        let args = client::SwapArgs {
            mode: TradeMode::ExactIn,
            amount_in,
            amount_out: 0,
            min_amount_out,
            integrator_fee_bps: 0,
            input_hook_accounts: 0,
            extra: vec![],
        };
        Ok(client::swap(&accounts, &args))
    }

    // @only fixed-price-sale
    /// The sale's `settle` of both mints, the token's and the money's, in one transaction, sent
    /// and paid for by the admin, a stranger to the market.
    pub fn settle(&mut self, market: &Market) -> Result<(), String> {
        let payer = self.admin.pubkey();
        let settles = [0, 1].map(|side| settle_instruction(&payer, market, side));
        self.send(&settles, &[]).map(|_| ())
    }

    /// The sale's `settle` of mint `side` alone, sent and paid for by the admin.
    pub fn settle_side(&mut self, market: &Market, side: u8) -> Result<(), String> {
        let settle = settle_instruction(&self.admin.pubkey(), market, side);
        self.send(&[settle], &[]).map(|_| ())
    }
    // @end

    // @only allowlisted
    /// The list authority's `allow` or `disallow` of `wallet`, signed by `signer`.
    fn list_change(&mut self, name: &str, market: &Market, signer: &Keypair, wallet: &Pubkey) -> Result<(), String> {
        let instruction = list_instruction(name, market, &signer.pubkey(), wallet);
        self.send(&[instruction], &[signer]).map(|_| ())
    }

    pub fn allow(&mut self, market: &Market, signer: &Keypair, wallet: &Pubkey) -> Result<(), String> {
        self.list_change("allow", market, signer, wallet)
    }

    pub fn disallow(&mut self, market: &Market, signer: &Keypair, wallet: &Pubkey) -> Result<(), String> {
        self.list_change("disallow", market, signer, wallet)
    }

    /// A swap by `trader` whose accounts were resolved for another wallet, `resolved_for`.
    pub fn swap_resolved_for(
        &mut self,
        market: &Market,
        trader: &Keypair,
        resolved_for: &Pubkey,
        (input, output): (usize, usize),
        amount_in: u64,
    ) -> Result<client::SwapResult, String> {
        let owner = trader.pubkey();
        let resolved = self.resolve_accounts(market, &trade_by(resolved_for, input, output, amount_in))?;
        let accounts = client::SwapAccounts {
            trader: owner,
            strategy_program: strategy_id(),
            market_state: market.state,
            trader_input: pda::associated_token(&owner, &market.mints[input], &market.token_programs[input]),
            trader_output: pda::associated_token(&owner, &market.mints[output], &market.token_programs[output]),
            input_vault: market.vaults[input],
            input_mint: market.mints[input],
            output_mint: market.mints[output],
            input_token_program: market.token_programs[input],
            output_token_program: market.token_programs[output],
            integrator_fee_account: None,
            strategy_accounts: resolved,
            input_hook_accounts: vec![],
        };
        let args = client::SwapArgs {
            mode: TradeMode::ExactIn,
            amount_in,
            amount_out: 0,
            min_amount_out: 0,
            integrator_fee_bps: 0,
            input_hook_accounts: 0,
            extra: vec![],
        };
        let data = self.send(&[client::swap(&accounts, &args)], &[trader])?;
        borsh::from_slice(&data).map_err(|e| e.to_string())
    }
    // @end

    /// A token account's balance.
    pub fn balance(&self, account: &Pubkey) -> u64 {
        let data = self.svm.get_account(account).expect("token account").data;
        u64::from_le_bytes(data[64..72].try_into().unwrap())
    }

    /// A wallet's balance of one of the market's mints, in its associated token account.
    pub fn wallet_balance(&self, market: &Market, wallet: &Pubkey, side: usize) -> u64 {
        self.balance(&pda::associated_token(wallet, &market.mints[side], &market.token_programs[side]))
    }

    /// The market state's account data, after its discriminator.
    pub fn state(&self, market: &Market) -> __LIB__::Market {
        let data = self.svm.get_account(&market.state).expect("market state").data;
        anchor_lang::AccountDeserialize::try_deserialize(&mut &data[..]).unwrap()
    }
}

impl Default for Env {
    fn default() -> Self {
        Self::new()
    }
}

/// Creation parameters for a market whose buys are open from now, with the token at index 0
/// and the money at index 1, as most tests want it.
pub fn open_params(seeder: &Pubkey) -> InitParams {
    InitParams {
        seeder: *seeder,
        token_index: 0,
        // @only time-gated allowlisted
        fee_bps: 30,
        // @end
        // @only time-gated
        opens_at: START,
        buys_close_at: 0,
        // @end
        // @only fixed-price-sale
        // 1 money unit buys 2 token units.
        price_money: 1,
        price_tokens: 2,
        opens_at: START,
        closes_at: START + 7 * 24 * 60 * 60,
        proceeds_owner: Pubkey::new_unique(),
        // @end
        // @only allowlisted
        list_authority: *seeder,
        public_at: START,
        // @end
    }
}

/// How long after its seed a market takes its first buy, the program's own constant.
pub const SEED_BUY_DELAY: i64 = __LIB__::config::SEED_BUY_DELAY_SECS;

/// What a seeder funded by [`Env::funded_wallet`] with [`SEEDER_FUNDS`] holds of each mint.
pub const SEEDER_FUNDS: u64 = 10_000_000_000_000;

/// The amounts [`open_params`]' seeder puts in: the token's whole supply, which every seed
/// must be, so the seeder's whole holding when nobody else holds the token, and some money
/// for constant product, none for a fixed-price sale.
pub fn seed_amounts() -> [u64; 2] {
    // @only time-gated allowlisted
    [SEEDER_FUNDS, 500_000_000_000]
    // @end
    // @only fixed-price-sale
    [SEEDER_FUNDS, 0]
    // @end
}

/// A seeded market on two fresh mints whose buys are open, with its seeder, the clock moved
/// on to the first second buys open after the seed.
pub fn open_market(env: &mut Env) -> (Market, Keypair) {
    let mints = env.two_mints();
    let seeder = env.funded_wallet(&mints, 10_000_000_000_000);
    let market = env.create_market(mints, open_params(&seeder.pubkey())).unwrap();
    env.seed(&market, &seeder, seed_amounts()).unwrap();
    env.tick();
    (market, seeder)
}

/// The program's own accounts in `create_market`, after the router's four: the mints, the
/// vault authority `["authority", state]` and the vaults `["vault", state, mint]`, then the
/// token programs.
pub fn init_accounts(state: &Pubkey, mints: [(Pubkey, Pubkey); 2]) -> Vec<AccountMeta> {
    let program = strategy_id();
    let [(mint_0, token_program_0), (mint_1, token_program_1)] = mints;
    let (authority, _) = Pubkey::find_program_address(&[b"authority", state.as_ref()], &program);
    let vault = |mint: &Pubkey| Pubkey::find_program_address(&[b"vault", state.as_ref(), mint.as_ref()], &program).0;
    vec![
        AccountMeta::new_readonly(mint_0, false),
        AccountMeta::new_readonly(mint_1, false),
        AccountMeta::new_readonly(authority, false),
        AccountMeta::new(vault(&mint_0), false),
        AccountMeta::new(vault(&mint_1), false),
        AccountMeta::new_readonly(token_program_0, false),
        AccountMeta::new_readonly(token_program_1, false),
    ]
}

/// The program's `seed`, signed by `seeder` from their associated token accounts, naming
/// `terms` as the hash of the terms they agreed to.
pub fn seed_instruction(market: &Market, seeder: &Pubkey, amounts: [u64; 2], terms: [u8; 32]) -> Instruction {
    let mut data = discriminator("global:seed").to_vec();
    data.extend_from_slice(&amounts[0].to_le_bytes());
    data.extend_from_slice(&amounts[1].to_le_bytes());
    data.extend_from_slice(&terms);
    let accounts = vec![
        AccountMeta::new_readonly(*seeder, true),
        AccountMeta::new(market.state, false),
        AccountMeta::new(market.wallet_account(seeder, 0), false),
        AccountMeta::new(market.wallet_account(seeder, 1), false),
        AccountMeta::new(market.vaults[0], false),
        AccountMeta::new(market.vaults[1], false),
        AccountMeta::new_readonly(market.mints[0], false),
        AccountMeta::new_readonly(market.mints[1], false),
        AccountMeta::new_readonly(market.token_programs[0], false),
        AccountMeta::new_readonly(market.token_programs[1], false),
    ];
    Instruction::new_with_bytes(strategy_id(), &data, accounts)
}

// @only allowlisted
/// The list authority's `allow` or `disallow` (`name`) of `wallet`, signed by `signer`.
pub fn list_instruction(name: &str, market: &Market, signer: &Pubkey, wallet: &Pubkey) -> Instruction {
    let mut data = discriminator(&format!("global:{name}")).to_vec();
    data.extend_from_slice(wallet.as_ref());
    let entry = Pubkey::find_program_address(&[b"listed", market.state.as_ref(), wallet.as_ref()], &strategy_id()).0;
    let mut accounts = vec![
        AccountMeta::new(*signer, true),
        AccountMeta::new_readonly(market.state, false),
        AccountMeta::new(entry, false),
    ];
    if name == "allow" {
        accounts.push(AccountMeta::new_readonly(client::SYSTEM_PROGRAM_ID, false));
    }
    Instruction::new_with_bytes(strategy_id(), &data, accounts)
}
// @end

/// The SHA-256 of a market's terms, as the program hashes them: the two mints and the
/// creation parameters, Borsh-encoded in order.
pub fn terms_hash(market: &Market) -> [u8; 32] {
    let mut bytes = Vec::new();
    for mint in market.mints {
        bytes.extend_from_slice(mint.as_ref());
    }
    bytes.extend(borsh::to_vec(&market.params).unwrap());
    Sha256::digest(&bytes).into()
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

/// An exact-in trade request naming its trader.
pub fn trade_by(trader: &Pubkey, input: usize, output: usize, amount: u64) -> TradeRequest {
    TradeRequest {
        trader: Some(trader.to_bytes()),
        ..exact_in(input, output, amount)
    }
}

/// What this program's own invocations consumed in a transaction's logs, in order, its token
/// program calls included.
pub fn strategy_compute(logs: &[String]) -> Vec<u64> {
    let prefix = format!("Program {} consumed ", strategy_id());
    logs.iter()
        .filter_map(|line| line.strip_prefix(&prefix))
        .map(|rest| rest.split(' ').next().unwrap().parse().unwrap())
        .collect()
}

/// An Anchor discriminator: the first 8 bytes of the SHA-256 of `preimage`.
pub fn discriminator(preimage: &str) -> [u8; 8] {
    let hash: [u8; 32] = Sha256::digest(preimage.as_bytes()).into();
    hash[..8].try_into().unwrap()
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

/// The custom error code a failed transaction carries when this program failed with it, or
/// `None`.
pub fn error_code(error: &str) -> Option<u32> {
    let at = error.find("Custom(")? + "Custom(".len();
    let code: u32 = error[at..].split(')').next()?.parse().ok()?;
    // Only when this program failed with it: the router numbers its own errors from 6000 too,
    // so a refusal by the router must never pass for one of this program's.
    let failed = format!("Program {} failed: custom program error: {code:#x}", strategy_id());
    error.contains(&failed).then_some(code)
}

/// The code of this program's error `name`, as Anchor numbers them from 6000.
pub fn code_of(error: __LIB__::StrategyError) -> u32 {
    6000 + error as u32
}

/// Asserts a transaction failed with this program's error `expected`.
pub fn assert_refused<T>(result: Result<T, String>, expected: __LIB__::StrategyError) {
    let Err(error) = result else {
        panic!("expected {expected:?}, but it went through");
    };
    assert_eq!(error_code(&error), Some(code_of(expected)), "{error}");
}

// @only fixed-price-sale
/// The sale's `settle` of mint `side`, paid for by `payer`: the accounts are indexed by mint, and
/// each mint's owner is the seeder for the token sold and the proceeds owner for the money.
pub fn settle_instruction(payer: &Pubkey, market: &Market, side: u8) -> Instruction {
    let owner = |side: usize| {
        if side == market.token() {
            market.params.seeder
        } else {
            market.params.proceeds_owner
        }
    };
    let payout = |side: usize| pda::associated_token(&owner(side), &market.mints[side], &market.token_programs[side]);
    let accounts = vec![
        AccountMeta::new(*payer, true),
        AccountMeta::new(market.state, false),
        AccountMeta::new_readonly(market.authority, false),
        AccountMeta::new(market.vaults[0], false),
        AccountMeta::new(market.vaults[1], false),
        AccountMeta::new_readonly(market.mints[0], false),
        AccountMeta::new_readonly(market.mints[1], false),
        AccountMeta::new_readonly(market.token_programs[0], false),
        AccountMeta::new_readonly(market.token_programs[1], false),
        AccountMeta::new_readonly(owner(0), false),
        AccountMeta::new(payout(0), false),
        AccountMeta::new_readonly(owner(1), false),
        AccountMeta::new(payout(1), false),
        AccountMeta::new_readonly(client::ASSOCIATED_TOKEN_PROGRAM_ID, false),
        AccountMeta::new_readonly(client::SYSTEM_PROGRAM_ID, false),
    ];
    let mut data = discriminator("global:settle").to_vec();
    data.push(side);
    Instruction::new_with_bytes(strategy_id(), &data, accounts)
}
// @end

/// System program `CreateAccount`.
fn create_account(from: &Pubkey, to: &Pubkey, lamports: u64, space: u64, owner: &Pubkey) -> Instruction {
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
