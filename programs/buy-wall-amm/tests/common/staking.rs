//! Staking's instructions (docs/spec/pool4-for-solana.md, "Staking"), built in the account
//! order `metadata.json` lists, as a terminal or our keeper runner would send them.

use pipeline_client::{self as client, pda, AccountMeta, Instruction, Pubkey};

use super::payouts::ATA_PROGRAM;
use super::{strategy_id, Env, Market};

/// A market's staking addresses (docs/spec/pool4-for-solana.md, "What is staked and where").
pub struct Staking {
    pub pool: Pubkey,
    pub vault: Pubkey,
}

impl Staking {
    pub fn of(market: &Market) -> Self {
        let program = strategy_id();
        let pda = |seeds: &[&[u8]]| Pubkey::find_program_address(seeds, &program).0;
        Staking {
            pool: pda(&[b"stake_pool", market.market_state.as_ref()]),
            vault: pda(&[b"stake_vault", market.market_state.as_ref()]),
        }
    }

    /// `owner`'s position in `market`.
    pub fn position(market: &Market, owner: &Pubkey) -> Pubkey {
        Pubkey::find_program_address(
            &[b"stake", market.market_state.as_ref(), owner.as_ref()],
            &strategy_id(),
        )
        .0
    }
}

/// `open_staking`, paid for by `payer`.
pub fn open_staking_ix(market: &Market, payer: &Pubkey) -> Instruction {
    let staking = Staking::of(market);
    Instruction::new_with_bytes(
        strategy_id(),
        &client::instruction_discriminator("open_staking"),
        vec![
            AccountMeta::new(*payer, true),
            AccountMeta::new_readonly(market.market_state, false),
            AccountMeta::new(staking.pool, false),
            AccountMeta::new(staking.vault, false),
            AccountMeta::new_readonly(market.token_mint, false),
            AccountMeta::new_readonly(market.vault_authority, false),
            AccountMeta::new_readonly(market.token_program, false),
            AccountMeta::new_readonly(client::SYSTEM_PROGRAM_ID, false),
        ],
    )
}

/// `stake { amount }` from `staker`'s associated token account.
pub fn stake_ix(market: &Market, staker: &Pubkey, amount: u64) -> Instruction {
    let staking = Staking::of(market);
    let mut data = client::instruction_discriminator("stake").to_vec();
    data.extend_from_slice(&amount.to_le_bytes());
    Instruction::new_with_bytes(
        strategy_id(),
        &data,
        vec![
            AccountMeta::new(*staker, true),
            AccountMeta::new_readonly(market.market_state, false),
            AccountMeta::new(staking.pool, false),
            AccountMeta::new(Staking::position(market, staker), false),
            AccountMeta::new(
                pda::associated_token(staker, &market.token_mint, &market.token_program),
                false,
            ),
            AccountMeta::new(staking.vault, false),
            AccountMeta::new_readonly(market.token_mint, false),
            AccountMeta::new_readonly(market.token_program, false),
            AccountMeta::new_readonly(client::SYSTEM_PROGRAM_ID, false),
        ],
    )
}

/// The accounts `claim` and `unstake` share, for `staker`.
fn withdraw_accounts(market: &Market, staker: &Pubkey) -> Vec<AccountMeta> {
    let staking = Staking::of(market);
    vec![
        AccountMeta::new(*staker, true),
        AccountMeta::new_readonly(market.market_state, false),
        AccountMeta::new(staking.pool, false),
        AccountMeta::new(Staking::position(market, staker), false),
        AccountMeta::new(staking.vault, false),
        AccountMeta::new(
            pda::associated_token(staker, &market.token_mint, &market.token_program),
            false,
        ),
        AccountMeta::new_readonly(market.token_mint, false),
        AccountMeta::new_readonly(market.vault_authority, false),
        AccountMeta::new_readonly(market.token_program, false),
        AccountMeta::new_readonly(ATA_PROGRAM, false),
        AccountMeta::new_readonly(client::SYSTEM_PROGRAM_ID, false),
    ]
}

/// `claim`, by `staker`.
pub fn claim_ix(market: &Market, staker: &Pubkey) -> Instruction {
    Instruction::new_with_bytes(
        strategy_id(),
        &client::instruction_discriminator("claim"),
        withdraw_accounts(market, staker),
    )
}

/// `unstake { amount }`, by `staker`.
pub fn unstake_ix(market: &Market, staker: &Pubkey, amount: u64) -> Instruction {
    let mut data = client::instruction_discriminator("unstake").to_vec();
    data.extend_from_slice(&amount.to_le_bytes());
    Instruction::new_with_bytes(strategy_id(), &data, withdraw_accounts(market, staker))
}

/// `stream_rewards`: anyone may send it, and nobody signs but the fee payer.
pub fn stream_rewards_ix(market: &Market) -> Instruction {
    let staking = Staking::of(market);
    Instruction::new_with_bytes(
        strategy_id(),
        &client::instruction_discriminator("stream_rewards"),
        vec![
            AccountMeta::new(market.market_state, false),
            AccountMeta::new(staking.pool, false),
            AccountMeta::new(market.token_vault, false),
            AccountMeta::new(staking.vault, false),
            AccountMeta::new_readonly(market.token_mint, false),
            AccountMeta::new_readonly(market.vault_authority, false),
            AccountMeta::new_readonly(market.token_program, false),
        ],
    )
}

impl Env {
    /// The market's stake pool, decoded.
    pub fn stake_pool(&self, market: &Market) -> buy_wall_amm::stake_state::StakePool {
        let account = self
            .svm
            .get_account(&Staking::of(market).pool)
            .expect("the stake pool");
        *bytemuck::from_bytes(&account.data[8..])
    }

    /// `owner`'s position in `market`, decoded, or `None` when it does not exist.
    pub fn stake_position(
        &self,
        market: &Market,
        owner: &Pubkey,
    ) -> Option<buy_wall_amm::stake_state::StakePosition> {
        self.svm
            .get_account(&Staking::position(market, owner))
            .filter(|account| !account.data.is_empty())
            .map(|account| *bytemuck::from_bytes(&account.data[8..]))
    }
}
