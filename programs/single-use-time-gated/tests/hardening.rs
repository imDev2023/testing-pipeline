//! Regression tests for the template's hardening (docs/security/single-use-amm/), each
//! named `sos_<finding id>` after the finding it closes, through the real router in LiteSVM.
//! Each fails on the template as it was before the hardening, but two guards of choices no
//! earlier version made: `sos_h006`, which holds the whole-supply check to the quantity it
//! compares, and `sos_r2_02`, which pins the mint extension allowlist that check rests on.

mod common;

use common::*;
use pipeline_client::Pubkey;
use single_use_time_gated::StrategyError;
use solana_signer::Signer;

/// A quote mint as the market's token would turn its rules around, gating trades of the money
/// everyone holds rather than of the token launched, and a sale's whole supply of it could
/// never be seeded: creation refuses a market whose `token_index` names a quote mint, on either
/// side, while the same mints with the token on the other side are accepted.
#[test]
fn sos_h007_creation_refuses_a_quote_mint_as_the_token() {
    let mut env = Env::new();
    let seeder = Pubkey::new_unique();
    // Every quote mint (both native SOL mints and USDC, H003), each made a plain mint of its
    // token program at its own address, on either side.
    for quote in single_use_time_gated::config::QUOTE_MINTS {
        let quote = Pubkey::new_from_array(quote.to_bytes());
        let program = if env
            .svm
            .get_account(&quote)
            .is_some_and(|a| a.owner == TOKEN_2022)
        {
            TOKEN_2022
        } else {
            TOKEN
        };
        if env.svm.get_account(&quote).is_none() {
            let template = env.create_mint(&program, 9, None);
            let account = env.svm.get_account(&template).unwrap();
            env.svm.set_account(quote, account).unwrap();
        }
        for quote_side in 0..2u8 {
            let other = env.create_mint(&TOKEN_2022, 9, None);
            let mut mints = [(other, TOKEN_2022), (other, TOKEN_2022)];
            mints[quote_side as usize] = (quote, program);
            let token_on_quote = InitParams {
                token_index: quote_side,
                ..open_params(&seeder)
            };
            assert_refused(
                env.create_market(mints, token_on_quote),
                StrategyError::BadInitData,
            );
            let token_on_other = InitParams {
                token_index: 1 - quote_side,
                ..open_params(&seeder)
            };
            env.create_market(mints, token_on_other).unwrap();
        }
    }
}

/// A seed that landed after the opening let the seeder put its own buy first, in the seed's own
/// transaction, ahead of every buyer, who can see the market only once it is seeded. Buys open
/// `SEED_BUY_DELAY_SECS` (one second) after the seed, on every rule set (`SINGLE-32`): a buy or
/// a quote of one in the seed's transaction or before the delay has passed is refused, and one
/// from then goes through, at the price the seed set.
#[test]
fn sos_h026_buys_open_one_second_after_the_seed() {
    let mut env = Env::new();
    let mints = env.two_mints();
    let seeder = env.funded_wallet(&mints, SEEDER_FUNDS);
    // Buys opened (and the allowlisted market's list gave way) at START, a minute before the
    // market is created and seeded.
    env.set_time(START + 60);
    let market = env
        .create_market(mints, open_params(&seeder.pubkey()))
        .unwrap();
    let (token, money) = (market.token(), market.money());
    let owner = seeder.pubkey();
    let seed = seed_instruction(&market, &owner, seed_amounts(), terms_hash(&market));
    let buy = env
        .swap_instruction(&market, &owner, (money, token), 1_000_000, 0)
        .unwrap();
    assert_refused(
        env.send(&[seed, buy], &[&seeder]),
        StrategyError::JustSeeded,
    );
    assert!(!env.state(&market).seeded);

    env.seed(&market, &seeder, seed_amounts()).unwrap();
    assert_refused(
        env.swap(&market, &seeder, (money, token), 1_000_000, 0),
        StrategyError::JustSeeded,
    );
    assert_refused(
        env.quote(&market, &trade_by(&owner, money, token, 1_000_000)),
        StrategyError::JustSeeded,
    );

    env.set_time(START + 60 + SEED_BUY_DELAY - 1);
    assert_refused(
        env.swap(&market, &seeder, (money, token), 1_000_000, 0),
        StrategyError::JustSeeded,
    );
    env.set_time(START + 60 + SEED_BUY_DELAY);
    let quoted = env
        .quote(&market, &trade_by(&owner, money, token, 1_000_000))
        .unwrap();
    assert!(quoted.amount_out > 0);
    env.swap(&market, &seeder, (money, token), 1_000_000, 0)
        .unwrap();
}

/// A mint's freeze authority could freeze a vault and then be revoked, passing the seed's check
/// of the mints' authorities while the market could never take that mint in again (on a
/// fixed-price sale, whose empty money vault the seed puts nothing into, never take a buy):
/// the seed refuses a market with a frozen vault.
#[test]
fn sos_h035_the_seed_refuses_a_frozen_vault() {
    use spl_token_2022_interface::instruction::{freeze_account, set_authority, AuthorityType};
    let mut env = Env::new();
    // The token's vault, then the money's, of an SPL Token mint, then of a Token-2022 one.
    for (frozen, program) in [(0, TOKEN), (1, TOKEN), (0, TOKEN_2022), (1, TOKEN_2022)] {
        let freezable = env.create_mint_with(
            &program,
            6,
            MintSetup {
                freeze_authority: true,
                ..MintSetup::default()
            },
        );
        let other_program = if program == TOKEN { TOKEN_2022 } else { TOKEN };
        let other = env.create_mint(&other_program, 9, None);
        let mut mints = [(other, other_program), (other, other_program)];
        mints[frozen] = (freezable, program);
        let seeder = env.funded_wallet(&mints, SEEDER_FUNDS);
        let market = env
            .create_market(mints, open_params(&seeder.pubkey()))
            .unwrap();
        let admin = env.admin.pubkey();
        let freeze =
            freeze_account(&program, &market.vaults[frozen], &freezable, &admin, &[]).unwrap();
        let revoke = set_authority(
            &program,
            &freezable,
            None,
            AuthorityType::FreezeAccount,
            &admin,
            &[],
        )
        .unwrap();
        env.send(&[freeze, revoke], &[]).unwrap();
        assert_refused(
            env.seed(&market, &seeder, seed_amounts()),
            StrategyError::VaultFrozen,
        );
    }
}

/// A trader naming the market's own output vault as its output account would make the payout a
/// transfer from the vault to itself: the vault keeps the tokens while the recorded reserve
/// falls, moving the price for the input alone. The swap refuses it.
#[test]
fn sos_h016_a_swap_cannot_pay_out_into_the_markets_own_vault() {
    let mut env = Env::new();
    let (market, _) = open_market(&mut env);
    let mints = [
        (market.mints[0], market.token_programs[0]),
        (market.mints[1], market.token_programs[1]),
    ];
    let trader = env.funded_wallet(&mints, 0);
    let (token, money) = (market.token(), market.money());
    write_token_account(
        &mut env.svm,
        &market.mints[money],
        &market.token_programs[money],
        &trader.pubkey(),
        1_000_000_000,
    )
    .unwrap();
    let owner = trader.pubkey();
    let trade = trade_by(&owner, money, token, 1_000_000);
    let accounts = pipeline_client::SwapAccounts {
        trader: owner,
        strategy_program: strategy_id(),
        market_state: market.state,
        trader_input: market.wallet_account(&owner, money),
        trader_output: market.vaults[token],
        input_vault: market.vaults[money],
        input_mint: market.mints[money],
        output_mint: market.mints[token],
        input_token_program: market.token_programs[money],
        output_token_program: market.token_programs[token],
        integrator_fee_account: None,
        strategy_accounts: env.resolve_accounts(&market, &trade).unwrap(),
        input_hook_accounts: vec![],
    };
    let args = pipeline_client::SwapArgs {
        mode: pipeline_client::TradeMode::ExactIn,
        amount_in: 1_000_000,
        amount_out: 0,
        min_amount_out: 0,
        integrator_fee_bps: 0,
        input_hook_accounts: 0,
        extra: vec![],
    };
    let reserves = env.state(&market).reserves;
    assert_refused(
        env.send(&[pipeline_client::swap(&accounts, &args)], &[&trader]),
        StrategyError::WrongAccount,
    );
    assert_eq!(env.state(&market).reserves, reserves);
}

/// Supply kept outside a constant-product pool could be sold into it and take most of its
/// locked money side, so the seed must leave the token vault holding the token's whole supply,
/// as a fixed-price sale's must: a seed of part of it is refused.
#[test]
fn sos_h030_the_pool_seeds_the_tokens_whole_supply() {
    let mut env = Env::new();
    let mints = env.two_mints();
    let seeder = env.funded_wallet(&mints, 1_000_000);
    let market = env
        .create_market(mints, open_params(&seeder.pubkey()))
        .unwrap();
    // The seeder keeps one token of its own, which it could sell into the pool's money.
    assert_refused(
        env.seed(&market, &seeder, [999_999, 500_000]),
        StrategyError::BadSeed,
    );
    env.seed(&market, &seeder, [1_000_000, 500_000]).unwrap();
}

/// A time-gated market whose buys would close at or before its creation could never open its
/// buys, nor one whose buys close by the seed's buy delay after it, since buys open that long
/// after the seed (`SINGLE-32`): creation refuses them, while a close a second later is
/// accepted.
#[test]
fn sos_h028_creation_refuses_buys_that_have_already_closed() {
    let mut env = Env::new();
    let seeder = Pubkey::new_unique();
    for buys_close_at in [START - 1, START, START + SEED_BUY_DELAY] {
        let mints = env.two_mints();
        let closed = InitParams {
            opens_at: START - 3_600,
            buys_close_at,
            ..open_params(&seeder)
        };
        assert_refused(env.create_market(mints, closed), StrategyError::BadInitData);
    }
    let mints = env.two_mints();
    let open = InitParams {
        opens_at: START - 3_600,
        buys_close_at: START + SEED_BUY_DELAY + 1,
        ..open_params(&seeder)
    };
    env.create_market(mints, open).unwrap();
}

/// A market seeded once its buys can never open again would lock the seed with no buyer ever
/// able to come: since buys open the seed's buy delay after it (`SINGLE-32`), the seed is
/// refused from that long before `buys_close_at` on the time-gated market and before
/// `closes_at` on the sale, and accepted the second before.
#[test]
fn sos_h027_the_seed_is_refused_once_buys_can_never_open() {
    let mut env = Env::new();
    let mints = env.two_mints();
    let seeder = env.funded_wallet(&mints, SEEDER_FUNDS);
    let params = InitParams {
        buys_close_at: START + 3_600,
        ..open_params(&seeder.pubkey())
    };
    let (end, refusal) = (params.buys_close_at, StrategyError::BuysClosed);
    let market = env.create_market(mints, params).unwrap();
    env.set_time(end - SEED_BUY_DELAY);
    assert_refused(env.seed(&market, &seeder, seed_amounts()), refusal);
    env.set_time(end - SEED_BUY_DELAY - 1);
    env.seed(&market, &seeder, seed_amounts()).unwrap();
}

/// The whole-supply seed (H001, H030) holds only while no mint a market accepts can create,
/// hide or take tokens after its mint authority is gone: the shared `mint-rules` allowlist
/// admits none of the extensions that could (confidential balances or mint-and-burn, a
/// permanent delegate, a transfer fee, a mint close authority). This pins the list, so widening
/// it for another product fails here first and makes the change answer for this program too.
#[test]
fn sos_r2_02_the_whole_supply_seed_rests_on_the_mint_extension_allowlist() {
    use mint_rules::extension::*;
    assert_eq!(
        mint_rules::ALLOWED_MINT_EXTENSIONS,
        [
            TRANSFER_HOOK,
            METADATA_POINTER,
            TOKEN_METADATA,
            GROUP_POINTER,
            TOKEN_GROUP,
            GROUP_MEMBER_POINTER,
            TOKEN_GROUP_MEMBER
        ],
    );
}
