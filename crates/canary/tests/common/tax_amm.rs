//! A market on our real tax AMM (`programs/tax-amm`), built by `scripts/build-programs.sh
//! tax-amm` into `programs/target/deploy` (`tests/fixtures/build.sh` runs it), deployed at its
//! program id and registered with the router, created and seeded through the router from bytes
//! as any client builds them (`docs/spec/tax-amm.md`), for `authority_acts`'s tests with the
//! IDL the program publishes (`programs/tax-amm/idl/tax_amm.json`).

use pipeline_check::write_token_account;
use pipeline_client::{self as client, pda, pubkey, AccountMeta, Instruction, Pubkey};
use sha2::{Digest, Sha256};
use solana_keypair::Keypair;
use solana_signer::Signer;

use super::{read, repo_root, Cluster, Market, SOL, TOKEN};

/// The tax AMM's program id, its `declare_id!`.
pub const TAX_AMM: Pubkey = pubkey!("J4sA9oSJKgJukRid3ZzuYppHtUT8gu1psW57J9xonW9t");

pub fn tax_amm_so() -> Vec<u8> {
    read(
        repo_root().join("programs/target/deploy/tax_amm.so"),
        "Run crates/canary/tests/fixtures/build.sh (it builds programs/tax-amm) first.",
    )
}

/// The IDL the tax AMM publishes.
pub fn tax_amm_idl() -> serde_json::Value {
    serde_json::from_slice(&read(
        repo_root().join("programs/tax-amm/idl/tax_amm.json"),
        "the tax AMM's IDL is committed beside it",
    ))
    .unwrap()
}

/// A tax market's roles.
pub struct TaxMarket {
    pub market: Market,
    pub tax_authority: Pubkey,
    pub seeder: Pubkey,
}

/// The creation parameters in the order `InitParams` declares them, Borsh-encoded: a buy tax
/// of 3% between 1% and 8% and a sell tax of 5% between 0% and 10%, both on the token, two
/// recipients and a burn.
fn init_data(tax_authority: &Pubkey, seeder: &Pubkey, recipients: [Pubkey; 2]) -> Vec<u8> {
    let mut data = vec![1u8]; // tax_side: the token
    for bps in [300u16, 500, 100, 800, 0, 1_000] {
        data.extend_from_slice(&bps.to_le_bytes());
    }
    data.extend_from_slice(tax_authority.as_ref());
    data.extend_from_slice(seeder.as_ref());
    for key in [
        recipients[0],
        recipients[1],
        Pubkey::default(),
        Pubkey::default(),
    ] {
        data.extend_from_slice(key.as_ref());
    }
    for share in [6_000u16, 3_000, 0, 0] {
        data.extend_from_slice(&share.to_le_bytes());
    }
    data.extend_from_slice(&1_000u16.to_le_bytes()); // burn_share_bps
    data.push(0); // virtual_side
    data.extend_from_slice(&0u64.to_le_bytes()); // virtual_reserve
    data
}

impl Cluster {
    /// A wrapped SOL market on the tax AMM, 100 SOL against 1,000,000 tokens, whose tax
    /// authority and seeder are wallets.
    pub fn tax_market(&mut self) -> TaxMarket {
        self.register_bytes(&TAX_AMM, &tax_amm_so());
        let sol = self.wrapped_sol();
        let token = self.create_mint(6);
        let mints = [sol, token];
        let tax_authority = Keypair::new().pubkey();
        let seeder = Keypair::new();
        let recipients = [Keypair::new().pubkey(), Keypair::new().pubkey()];
        let init = init_data(&tax_authority, &seeder.pubkey(), recipients);

        let state = Keypair::new();
        let market_state = state.pubkey();
        let authority =
            Pubkey::find_program_address(&[b"authority", market_state.as_ref()], &TAX_AMM).0;
        let vault = |mint: &Pubkey| {
            Pubkey::find_program_address(
                &[b"vault", market_state.as_ref(), mint.as_ref()],
                &TAX_AMM,
            )
            .0
        };
        let vaults = [vault(&sol), vault(&token)];
        let creator = self.admin_key();
        let create = client::create_market(&client::CreateMarket {
            creator,
            strategy_program: TAX_AMM,
            market_state,
            market_state_signs: true,
            init_data: init.clone(),
            max_creator_lamports: SOL,
            strategy_accounts: vec![
                AccountMeta::new_readonly(sol, false),
                AccountMeta::new_readonly(token, false),
                AccountMeta::new_readonly(authority, false),
                AccountMeta::new(vaults[0], false),
                AccountMeta::new(vaults[1], false),
                AccountMeta::new_readonly(TOKEN, false),
                AccountMeta::new_readonly(TOKEN, false),
            ],
        });
        let market = pda::market(&TAX_AMM, &market_state);
        let fees: Vec<Instruction> = mints
            .iter()
            .map(|mint| client::init_fee_account(&creator, &market, mint, &TOKEN))
            .collect();
        let mut first = vec![create];
        first.extend(fees);
        self.send(&first, &[&state]);

        // The seed, with the hash of the terms the seeder agreed to: the mints, the creation
        // parameters and no pending rate change (docs/spec/tax-amm.md, "The seed").
        let amounts = [100 * SOL, 1_000_000_000_000];
        self.svm.airdrop(&seeder.pubkey(), SOL).unwrap();
        let sources: Vec<Pubkey> = mints
            .iter()
            .zip(amounts)
            .map(|(mint, amount)| {
                write_token_account(&mut self.svm, mint, &TOKEN, &seeder.pubkey(), amount).unwrap()
            })
            .collect();
        let mut terms = vec![];
        terms.extend_from_slice(sol.as_ref());
        terms.extend_from_slice(token.as_ref());
        terms.extend_from_slice(&init);
        terms.extend_from_slice(&[0u8; 2 + 2 + 8]);
        let mut data = Sha256::digest(b"global:seed")[..8].to_vec();
        data.extend_from_slice(&amounts[0].to_le_bytes());
        data.extend_from_slice(&amounts[1].to_le_bytes());
        data.extend_from_slice(&Sha256::digest(&terms));
        let seed = Instruction::new_with_bytes(
            TAX_AMM,
            &data,
            vec![
                AccountMeta::new_readonly(seeder.pubkey(), true),
                AccountMeta::new(market_state, false),
                AccountMeta::new(sources[0], false),
                AccountMeta::new(sources[1], false),
                AccountMeta::new(vaults[0], false),
                AccountMeta::new(vaults[1], false),
                AccountMeta::new_readonly(sol, false),
                AccountMeta::new_readonly(token, false),
                AccountMeta::new_readonly(TOKEN, false),
                AccountMeta::new_readonly(TOKEN, false),
            ],
        );
        // The tax AMM refuses to seed a market whose token still has a mint authority.
        self.set_supply(&token, amounts[1]);
        self.renounce_mint_authority(&token, &TOKEN);
        self.send(&[seed], &[&seeder]);
        TaxMarket {
            market: Market {
                market,
                state: market_state,
                mint_a: sol,
                mint_b: token,
            },
            tax_authority,
            seeder: seeder.pubkey(),
        }
    }
}
