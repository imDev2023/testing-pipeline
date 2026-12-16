//! `pipeline_check_seed` (docs/spec/pool4-for-solana.md, "The seed"; Pipeline's strategy
//! guide, section 9): a launchpad asks at launch whether `pipeline_seed_liquidity` would
//! accept a `SeedRequest` with these mints, and Pipeline's launch curve refuses to launch
//! into a target whose check refuses. The check runs the seed's own validation, so for
//! every request it answers as graduation would, as far as what exists at launch can tell.
//!
//! Graduations go through the stand-in launchpad (`common/launchpad.rs`) and the real
//! router's bytes from devnet.

mod common;

use buy_wall_amm::errors::StrategyError as E;
use buy_wall_amm::InitParams;
use common::*;
use pipeline_client::interface::SeedRequest;
use pipeline_client::{pda, AccountMeta, Pubkey};
use solana_signer::Signer;

/// The worked example's seed: 1,000,000 tokens of 6 decimals and 10 SOL.
const TOKENS: u64 = 1_000_000_000_000;
const LAMPORTS: u64 = 10 * SOL;

fn request(params: &InitParams, amounts: [u64; 2]) -> SeedRequest {
    SeedRequest {
        amounts: amounts.to_vec(),
        data: borsh::to_vec(params).unwrap(),
    }
}

#[test]
fn the_check_accepts_a_seed_that_graduation_then_takes() {
    let mut env = Env::new();
    let token = env.seedable_token(&TOKEN);
    let mints = [(token, TOKEN), (WSOL, TOKEN)];
    let params = launch_params(Pubkey::new_unique());
    env.check_seed(mints, &request(&params, [TOKENS, LAMPORTS]))
        .unwrap();

    let launch = env.launch(token, TOKEN, TOKENS, LAMPORTS);
    env.graduate(&launch, &params, TOKENS, LAMPORTS).unwrap();
}

/// The instruction error a failed transaction ended with, such as `Custom(6042)`, without
/// the index of the instruction that failed; `None` when it landed.
fn error_of<T>(result: &Result<T, String>) -> Option<String> {
    let failure = result.as_ref().err()?;
    let first = failure.lines().next().unwrap();
    let inner = first
        .strip_prefix("InstructionError(")
        .and_then(|rest| rest.split_once(", "))
        .map(|(_, error)| error.strip_suffix(')').unwrap().to_string());
    Some(inner.unwrap_or_else(|| first.to_string()))
}

/// Whether `mint` is an account its token program owns and reads as a mint, the only kind
/// an escrow can hold.
fn readable(env: &Env, (mint, token_program): (Pubkey, Pubkey)) -> bool {
    env.svm.get_account(&mint).is_some_and(|account| {
        let len = account.data.len();
        account.owner == token_program && (len == 82 || (len > 165 && account.data[165] == 1))
    })
}

/// An escrow of `mint` owned by `seeder` holding `amount`, at the associated token address
/// for `token_program`: written by the token program for a mint it reads, otherwise as bytes,
/// owned by the program that owns the mint when that is a token program, as a launchpad's
/// escrow always is, whatever program a request names.
fn escrow(env: &mut Env, (mint, token_program): (Pubkey, Pubkey), seeder: &Pubkey, amount: u64) {
    if readable(env, (mint, token_program))
        && write_token_account(&mut env.svm, &mint, &token_program, seeder, amount).is_ok()
    {
        return;
    }
    let owner = env
        .svm
        .get_account(&mint)
        .map(|account| account.owner)
        .filter(|owner| [TOKEN, TOKEN_2022].contains(owner))
        .unwrap_or(token_program);
    let mut data = vec![0u8; 165];
    data[..32].copy_from_slice(mint.as_ref());
    data[32..64].copy_from_slice(seeder.as_ref());
    data[64..72].copy_from_slice(&amount.to_le_bytes());
    data[108] = 1;
    let lamports = env.svm.minimum_balance_for_rent_exemption(data.len());
    env.svm
        .set_account(
            pda::associated_token(seeder, &mint, &token_program),
            solana_account(lamports, data, owner),
        )
        .unwrap();
}

/// `pipeline_seed_liquidity`'s accounts after the seeder, the payer and the system program,
/// for `seeder` graduating `mints` in this order: everything derived from the seeder and the
/// mints as the buy wall AMM derives it, whatever mint 1 is.
fn graduation_accounts(seeder: &Pubkey, mints: [(Pubkey, Pubkey); 2]) -> Vec<AccountMeta> {
    let program = strategy_id();
    let pda = |seeds: &[&[u8]]| Pubkey::find_program_address(seeds, &program).0;
    let [(mint_0, program_0), (mint_1, program_1)] = mints;
    let market_state = pda(&[b"seeded", seeder.as_ref(), mint_0.as_ref(), mint_1.as_ref()]);
    vec![
        AccountMeta::new(market_state, false),
        // A buy wall market issues no LP shares, so any account will do.
        AccountMeta::new_readonly(*seeder, false),
        AccountMeta::new_readonly(mint_0, false),
        AccountMeta::new(pda::associated_token(seeder, &mint_0, &program_0), false),
        AccountMeta::new_readonly(program_0, false),
        AccountMeta::new_readonly(mint_1, false),
        AccountMeta::new(pda::associated_token(seeder, &mint_1, &program_1), false),
        AccountMeta::new_readonly(program_1, false),
        AccountMeta::new_readonly(pda(&[b"authority", market_state.as_ref()]), false),
        AccountMeta::new(
            pda(&[b"vault", market_state.as_ref(), mint_0.as_ref()]),
            false,
        ),
        AccountMeta::new(
            pda(&[b"vault", market_state.as_ref(), mint_1.as_ref()]),
            false,
        ),
    ]
}

/// What `pipeline_check_seed` and a graduation through the stand-in launchpad each answer
/// for `request` on `mints`, a fresh launch's escrows holding what the request asks of them.
/// A request without exactly two amounts, which the launchpad refuses before the strategy
/// sees it, is sent straight to `pipeline_seed_liquidity` by a wallet seeder.
fn both_answers(
    env: &mut Env,
    mints: [(Pubkey, Pubkey); 2],
    request: &SeedRequest,
) -> (Option<String>, Option<String>) {
    let check = error_of(&env.check_seed(mints, request));
    let two = request.amounts.len() == 2;
    let escrowed = [0, 1].map(|i| match request.amounts.get(i) {
        Some(&amount) if two && readable(env, mints[i]) => amount,
        _ => 0,
    });
    // The launch's escrows of the token and of wrapped SOL are replaced by `mints`'.
    let launch = if two {
        env.launch(mints[0].0, mints[0].1, 0, 0)
    } else {
        env.wallet_launch(mints[0].0, mints[0].1, 0, 0)
    };
    for i in 0..2 {
        escrow(env, mints[i], &launch.seeder, escrowed[i]);
    }
    let accounts = graduation_accounts(&launch.seeder, mints);
    let seed = if two {
        let graduate = env.graduate_ix(
            &launch,
            request.amounts.clone(),
            request.data.clone(),
            accounts,
        );
        env.send(&[graduate], &[&launch.creator])
    } else {
        let mut metas = vec![
            AccountMeta::new_readonly(launch.seeder, true),
            accounts[0].clone(),
            AccountMeta::new(env.admin.pubkey(), true),
            AccountMeta::new_readonly(pipeline_client::SYSTEM_PROGRAM_ID, false),
        ];
        metas.extend(accounts.into_iter().skip(1));
        let call = strategy_call(
            pipeline_client::interface::discriminator::SEED_LIQUIDITY,
            request,
            metas,
        );
        env.send(&[call], &[&launch.creator])
    };
    (check, error_of(&seed))
}

/// Fails unless the check and a graduation both refuse `request` on `mints` with `error`.
#[track_caller]
fn assert_both_refuse(
    env: &mut Env,
    mints: [(Pubkey, Pubkey); 2],
    request: &SeedRequest,
    error: E,
) {
    let expected = format!(
        "Custom({})",
        anchor_lang::error::ERROR_CODE_OFFSET + error as u32
    );
    let (check, seed) = both_answers(env, mints, request);
    assert_eq!(
        seed.as_deref(),
        Some(expected.as_str()),
        "graduation, expecting {error:?}"
    );
    assert_eq!(
        check.as_deref(),
        Some(expected.as_str()),
        "check, expecting {error:?}"
    );
}

/// A seedable token of SPL Token, and wrapped SOL: the pair every graduation takes.
fn token_and_wsol(env: &mut Env) -> [(Pubkey, Pubkey); 2] {
    [(env.seedable_token(&TOKEN), TOKEN), (WSOL, TOKEN)]
}

#[test]
fn every_refusal_of_a_request_is_the_checks_refusal_too() {
    let mut env = Env::new();
    let mints = token_and_wsol(&mut env);
    let data = borsh::to_vec(&launch_params(Pubkey::new_unique())).unwrap();
    for amounts in [vec![], vec![TOKENS], vec![TOKENS, LAMPORTS, LAMPORTS]] {
        let request = SeedRequest {
            amounts,
            data: data.clone(),
        };
        assert_both_refuse(&mut env, mints, &request, E::BadSeedAmounts);
    }
    let mut longer = data.clone();
    longer.push(0);
    for data in [longer, data[..data.len() - 1].to_vec(), vec![]] {
        let request = SeedRequest {
            amounts: vec![TOKENS, LAMPORTS],
            data,
        };
        assert_both_refuse(&mut env, mints, &request, E::BadInitData);
    }
}

/// A change to valid creation parameters.
type ParamsChange = Box<dyn Fn(&mut InitParams)>;

#[test]
fn every_creation_rule_refuses_at_the_check_as_at_graduation() {
    let unset = Pubkey::default();
    let changes: Vec<(ParamsChange, E)> = vec![
        (Box::new(|p| p.fee_bps = 24), E::FeeOutOfRange),
        (Box::new(|p| p.fee_bps = 301), E::FeeOutOfRange),
        (
            Box::new(|p| p.wall_split_bps = 10_001),
            E::WallSplitOutOfRange,
        ),
        (
            Box::new(move |p| p.fee_recipient = unset),
            E::FeeRecipientRequired,
        ),
        (
            Box::new(|p| p.reward_share_bps = 3_001),
            E::RewardShareOutOfRange,
        ),
        (
            Box::new(move |p| p.rewards_recipient = unset),
            E::RewardsRecipientMismatch,
        ),
        (Box::new(|p| p.cap_floor_bps = 9), E::CapFloorOutOfRange),
        (
            Box::new(|p| p.cap_decay_bps = 10_001),
            E::CapDecayOutOfRange,
        ),
    ];
    let mut env = Env::new();
    let mints = token_and_wsol(&mut env);
    for (change, error) in changes {
        let mut params = launch_params(Pubkey::new_unique());
        change(&mut params);
        assert_both_refuse(
            &mut env,
            mints,
            &request(&params, [TOKENS, LAMPORTS]),
            error,
        );
    }
    // The seeder in the data is ignored, the default key included.
    let params = launch_params(unset);
    let (check, seed) = both_answers(&mut env, mints, &request(&params, [TOKENS, LAMPORTS]));
    assert_eq!((check, seed), (None, None));
}

#[test]
fn every_mint_rule_refuses_at_the_check_as_at_graduation() {
    use spl_token_2022_interface::extension::ExtensionType;
    let mut env = Env::new();
    let seed = request(&launch_params(Pubkey::new_unique()), [TOKENS, LAMPORTS]);
    let wsol = (WSOL, TOKEN);

    // An extension outside the allowlist, and one the program does not recognise.
    let delegate = env.plant_token_2022_mint(ExtensionType::PermanentDelegate as u16, 32);
    let unknown = env.plant_token_2022_mint(u16::MAX, 8);
    for token in [delegate, unknown] {
        env.revoke_authorities(&token, &TOKEN_2022);
        assert_both_refuse(
            &mut env,
            [(token, TOKEN_2022), wsol],
            &seed,
            E::MintExtensionNotAllowed,
        );
    }
    let fee = env.create_mint_with(
        &TOKEN_2022,
        6,
        &[RealExtension::TransferFee { bps: 100 }],
        false,
    );
    env.revoke_authorities(&fee, &TOKEN_2022);
    assert_both_refuse(
        &mut env,
        [(fee, TOKEN_2022), wsol],
        &seed,
        E::MintExtensionNotAllowed,
    );
    // Another mint in wrapped SOL's place.
    let token = env.seedable_token(&TOKEN);
    let other = env.seedable_token(&TOKEN);
    assert_both_refuse(
        &mut env,
        [(token, TOKEN), (other, TOKEN)],
        &seed,
        E::WrongAccount,
    );
    // Token-2022's wrapped SOL as the token, which would pair SOL with SOL.
    let native_2022 = pipeline_client::pubkey!("9pan9bMn5HatX4EJdBwg9VgCa7Uz5HL8N1m5D3NdXejP");
    let mut data = vec![0u8; 82];
    data[44] = 9;
    data[45] = 1;
    let lamports = env.svm.minimum_balance_for_rent_exemption(82);
    env.svm
        .set_account(native_2022, solana_account(lamports, data, TOKEN_2022))
        .unwrap();
    assert_both_refuse(
        &mut env,
        [(native_2022, TOKEN_2022), wsol],
        &seed,
        E::SameMint,
    );
}

#[test]
fn a_mint_or_token_program_anchor_refuses_is_refused_by_both_alike() {
    // Refusals Anchor makes on the accounts before either instruction runs: the token with
    // the wrong token program, wrapped SOL with Token-2022, a program that is no token
    // program, and an account that is no mint.
    let mut env = Env::new();
    let seed = request(&launch_params(Pubkey::new_unique()), [TOKENS, LAMPORTS]);
    let token = env.seedable_token(&TOKEN);
    let not_a_mint =
        write_token_account(&mut env.svm, &token, &TOKEN, &Pubkey::new_unique(), 1).unwrap();
    for mints in [
        [(token, TOKEN_2022), (WSOL, TOKEN)],
        [(token, TOKEN), (WSOL, TOKEN_2022)],
        [(token, Pubkey::new_unique()), (WSOL, TOKEN)],
        [(not_a_mint, TOKEN), (WSOL, TOKEN)],
    ] {
        let (check, seed) = both_answers(&mut env, mints, &seed);
        assert!(seed.is_some(), "graduation refuses {mints:?}");
        assert_eq!(check, seed, "{mints:?}");
    }
    // Wrapped SOL as the token too: a graduation's two escrows are then one account, which
    // Anchor refuses as a duplicate before any rule runs; the check, which has no escrows,
    // refuses it as the rule does. Both refuse.
    let wsol = [(WSOL, TOKEN), (WSOL, TOKEN)];
    let (check, seed) = both_answers(&mut env, wsol, &seed);
    let code = |error: E| {
        Some(format!(
            "Custom({})",
            anchor_lang::error::ERROR_CODE_OFFSET + error as u32
        ))
    };
    assert_eq!(check, code(E::SameMint));
    assert_eq!(
        seed,
        Some(format!(
            "Custom({})",
            anchor_lang::error::ErrorCode::ConstraintDuplicateMutableAccount as u32
        ))
    );
}

#[test]
fn every_seed_rule_refuses_at_the_check_as_at_graduation() {
    use buy_wall_amm::config::MIN_SEED_LAMPORTS;
    use spl_token_2022_interface::instruction::{set_authority, AuthorityType};
    let mut env = Env::new();
    let params = launch_params(Pubkey::new_unique());
    let wsol = (WSOL, TOKEN);

    // The token's levers: a live mint authority, a live freeze authority, a live hook.
    let minted = env.create_mint(&TOKEN, 6);
    assert_both_refuse(
        &mut env,
        [(minted, TOKEN), wsol],
        &request(&params, [TOKENS, LAMPORTS]),
        E::MintAuthorityLive,
    );
    let frozen = env.create_mint_with(&TOKEN_2022, 6, &[], true);
    let admin = env.admin.pubkey();
    let revoke = set_authority(
        &TOKEN_2022,
        &frozen,
        None,
        AuthorityType::MintTokens,
        &admin,
        &[],
    )
    .unwrap();
    env.send(&[revoke], &[]).unwrap();
    assert_both_refuse(
        &mut env,
        [(frozen, TOKEN_2022), wsol],
        &request(&params, [TOKENS, LAMPORTS]),
        E::FreezeAuthorityLive,
    );
    let hooked = env.hooked_token();
    assert_both_refuse(
        &mut env,
        [(hooked, TOKEN_2022), wsol],
        &request(&params, [TOKENS, LAMPORTS]),
        E::TransferHookLive,
    );

    // The opening rules, on the amounts the request offers (the mint rules allow no transfer
    // fee, so what is sent is what arrives).
    let mints = token_and_wsol(&mut env);
    let floor = |bps: u16| InitParams {
        cap_floor_bps: bps,
        ..params.clone()
    };
    for (params, amounts, refusal) in [
        (params.clone(), [0, LAMPORTS], Some(E::EmptySeed)),
        (
            params.clone(),
            [TOKENS, MIN_SEED_LAMPORTS - 1],
            Some(E::SeedTooSmall),
        ),
        (params.clone(), [TOKENS, MIN_SEED_LAMPORTS], None),
        (params.clone(), [TOKENS, 0], Some(E::SeedTooSmall)),
        // The highest opening price, 2^88, and one lamport above it.
        (floor(10_000), [1 << 10, 1 << 58], None),
        (
            floor(10_000),
            [1 << 10, (1 << 58) + 1],
            Some(E::OpeningPriceOutOfBounds),
        ),
        // The curve at the cap floor holding MIN_LIQUIDITY, and too thin.
        (floor(100), [101_000_000, 101_000_000], None),
        (
            floor(99),
            [101_000_000, 101_000_000],
            Some(E::CapFloorTooThin),
        ),
    ] {
        let seed = request(&params, amounts);
        match refusal {
            Some(error) => assert_both_refuse(&mut env, mints, &seed, error),
            None => assert_eq!(
                both_answers(&mut env, mints, &seed),
                (None, None),
                "{amounts:?}"
            ),
        }
    }
}

/// A Token-2022 token contained by the containment hook, as its launch leaves it: the hook
/// with the mint's unlock PDA as its authority, its mint authority revoked, never bound.
fn contained_token(env: &mut Env) -> Pubkey {
    use spl_token_2022_interface::instruction::{set_authority, AuthorityType};
    let hook = Pubkey::new_from_array(tax_amm::config::CONTAINMENT_HOOK_ID.to_bytes());
    let mint = env.create_mint_with(
        &TOKEN_2022,
        6,
        &[RealExtension::TransferHook { program: hook }],
        false,
    );
    let unlock = Pubkey::find_program_address(&[b"unlock", mint.as_ref()], &hook).0;
    let admin = env.admin.pubkey();
    let hand_over = set_authority(
        &TOKEN_2022,
        &mint,
        Some(&unlock),
        AuthorityType::TransferHookProgramId,
        &admin,
        &[],
    )
    .unwrap();
    env.send(&[hand_over], &[]).unwrap();
    env.revoke_authorities(&mint, &TOKEN_2022);
    mint
}

#[test]
fn a_contained_token_is_refused_by_both_since_only_its_home_market_takes_it() {
    // A contained token moves only into or out of its home market, which is created through
    // the router, bound and then seeded with the `seed` action; a graduation's transfer into a
    // market no config records could never land, so both refuse it before anything moves.
    let mut env = Env::new();
    let contained = contained_token(&mut env);
    assert_both_refuse(
        &mut env,
        [(contained, TOKEN_2022), (WSOL, TOKEN)],
        &request(&launch_params(Pubkey::new_unique()), [TOKENS, LAMPORTS]),
        E::ContainedMintNotSeeded,
    );
}

/// The mints the property test pairs: one of each kind the rules tell apart, with the token
/// program that owns it. Wrapped SOL is first, the quote nearly every draw takes.
fn mint_pool(env: &mut Env) -> Vec<(Pubkey, Pubkey)> {
    use spl_token_2022_interface::extension::ExtensionType;
    let plain = env.seedable_token(&TOKEN);
    let fee = env.create_mint_with(
        &TOKEN_2022,
        6,
        &[RealExtension::TransferFee { bps: 100 }],
        false,
    );
    env.revoke_authorities(&fee, &TOKEN_2022);
    let delegate = env.plant_token_2022_mint(ExtensionType::PermanentDelegate as u16, 32);
    env.revoke_authorities(&delegate, &TOKEN_2022);
    let frozen = env.create_mint_with(&TOKEN, 6, &[], true);
    let not_a_mint =
        write_token_account(&mut env.svm, &plain, &TOKEN, &Pubkey::new_unique(), 1).unwrap();
    vec![
        (WSOL, TOKEN),
        (plain, TOKEN),
        (env.seedable_token(&TOKEN_2022), TOKEN_2022),
        (env.seedable_hooked_token(), TOKEN_2022),
        (env.create_mint(&TOKEN, 6), TOKEN),
        (frozen, TOKEN),
        (fee, TOKEN_2022),
        (delegate, TOKEN_2022),
        (env.hooked_token(), TOKEN_2022),
        (contained_token(env), TOKEN_2022),
        (not_a_mint, TOKEN),
    ]
}

/// A seed request as the property test draws it, with the indices of its two mints in the
/// pool and whether each is passed with the other token program.
#[derive(Clone, Debug)]
struct Drawn {
    mints: [usize; 2],
    wrong_program: [bool; 2],
    amounts: Vec<u64>,
    data: DrawnData,
}

#[derive(Clone, Debug)]
enum DrawnData {
    /// Parameters, with one recipient now and then one of the market's addresses known
    /// before it exists: `(rewards, which)`, `which` 0 the program, 1 the token, 2 wrapped SOL.
    Params(InitParams, Option<(bool, u8)>),
    /// Valid parameters' encoding with `cut` bytes cut off, or `extra` appended.
    Damaged {
        cut: usize,
        extra: Vec<u8>,
    },
    Bytes(Vec<u8>),
}

/// Creation parameters near the rules' edges, most of them valid: every field from a few
/// values either side of its rule.
fn params_near_the_rules() -> impl proptest::strategy::Strategy<Value = InitParams> {
    use buy_wall_amm::config::{
        MAX_CAP_DECAY_BPS, MAX_FEE_BPS, MAX_REWARD_SHARE_BPS, MIN_CAP_FLOOR_BPS, MIN_FEE_BPS,
    };
    use proptest::prelude::*;
    let near = |edges: &[u16], valid: Vec<u16>| {
        let edges: Vec<u16> = edges
            .iter()
            .flat_map(|e| [e.saturating_sub(1), *e, e.saturating_add(1)])
            .collect();
        prop_oneof![8 => proptest::sample::select(valid), 1 => proptest::sample::select(edges)]
    };
    let key = || prop_oneof![9 => Just(true), 1 => Just(false)];
    (
        near(&[MIN_FEE_BPS, MAX_FEE_BPS], vec![25, 100, 300]),
        near(&[10_000], vec![0, 5_000, 10_000]),
        key(),
        near(&[MAX_REWARD_SHARE_BPS], vec![0, 1_500, 3_000]),
        key(),
        near(&[MIN_CAP_FLOOR_BPS, 10_000], vec![10, 100, 2_000, 10_000]),
        near(&[MAX_CAP_DECAY_BPS], vec![0, 2_000, 10_000]),
        any::<bool>(),
    )
        .prop_map(
            |(fee, split, fee_key, share, rewards_key, floor, decay, seeder)| {
                let set = |on: bool| {
                    if on {
                        Pubkey::new_unique()
                    } else {
                        Pubkey::default()
                    }
                };
                InitParams {
                    fee_bps: fee,
                    wall_split_bps: split,
                    // A fee recipient unless the whole share goes to the wall, mostly.
                    fee_recipient: set(fee_key || split != 10_000),
                    reward_share_bps: share,
                    // A rewards recipient exactly with a reward share, mostly.
                    rewards_recipient: set((share > 0) == rewards_key),
                    cap_floor_bps: floor,
                    cap_decay_bps: decay,
                    // Ignored either way: the check has no seeder, graduation its own.
                    seeder: set(seeder),
                }
            },
        )
}

fn drawn_requests(pool: usize) -> impl proptest::strategy::Strategy<Value = Drawn> {
    use buy_wall_amm::config::MIN_SEED_LAMPORTS;
    use proptest::prelude::*;
    let tokens = prop_oneof![
        1 => Just(0u64),
        1 => 1u64..=1_000,
        1 => Just(1u64 << 10),
        1 => Just(101_000_000u64),
        8 => 1_000_000_000u64..=10_000_000_000_000,
    ];
    let lamports = prop_oneof![
        1 => Just(0u64),
        1 => Just(MIN_SEED_LAMPORTS - 1),
        1 => Just(MIN_SEED_LAMPORTS),
        1 => Just(101_000_000u64),
        1 => (1u64 << 58)..=(1u64 << 58) + 1,
        8 => MIN_SEED_LAMPORTS..=100 * SOL,
    ];
    let amounts = prop_oneof![
        12 => (tokens.clone(), lamports.clone()).prop_map(|(t, l)| vec![t, l]),
        1 => proptest::collection::vec(prop_oneof![tokens, lamports], 0..=3),
    ];
    let data = prop_oneof![
        12 => (params_near_the_rules(), proptest::option::weighted(0.1, (any::<bool>(), 0u8..3)))
            .prop_map(|(params, own)| DrawnData::Params(params, own)),
        1 => (0usize..4, proptest::collection::vec(any::<u8>(), 0..3))
            .prop_map(|(cut, extra)| DrawnData::Damaged { cut, extra }),
        1 => proptest::collection::vec(any::<u8>(), 0..120).prop_map(DrawnData::Bytes),
    ];
    (
        prop_oneof![1 => 0..pool, 4 => 1usize..4],
        prop_oneof![12 => Just(0usize), 1 => 0..pool],
        proptest::array::uniform2(proptest::bool::weighted(0.05)),
        amounts,
        data,
    )
        .prop_map(|(token, quote, wrong_program, amounts, data)| Drawn {
            mints: [token, quote],
            wrong_program,
            amounts,
            data,
        })
}

#[test]
fn the_check_answers_every_seed_request_as_graduation_does() {
    // Every request the generator draws, on pairs of the pool's mints: the check accepts
    // exactly what a graduation through the launchpad takes, and refuses the rest with the
    // graduation's own error. `PROPTEST_CASES` sets how many (default 256).
    use proptest::test_runner::{Config, TestRunner};
    let mut env = Env::new();
    let pool = mint_pool(&mut env);
    let env = std::cell::RefCell::new(env);
    let cases = std::env::var("PROPTEST_CASES")
        .ok()
        .and_then(|n| n.parse().ok())
        .unwrap_or(256);
    let mut runner = TestRunner::new(Config::with_cases(cases));
    let accepted = std::cell::Cell::new(0u32);
    let refusals = std::cell::RefCell::new(std::collections::BTreeMap::<String, u32>::new());
    runner
        .run(&drawn_requests(pool.len()), |drawn| {
            let mints = [0, 1].map(|i| {
                let (mint, program) = pool[drawn.mints[i]];
                let other = if program == TOKEN { TOKEN_2022 } else { TOKEN };
                (
                    mint,
                    if drawn.wrong_program[i] {
                        other
                    } else {
                        program
                    },
                )
            });
            // Wrapped SOL twice aliases a graduation's escrows, which Anchor refuses first
            // (`a_mint_or_token_program_anchor_refuses_is_refused_by_both_alike`).
            if mints[0].0 == mints[1].0 {
                return Ok(());
            }
            let data = match &drawn.data {
                DrawnData::Params(params, own) => {
                    let mut params = params.clone();
                    if let Some((rewards, which)) = own {
                        let key = [strategy_id(), mints[0].0, mints[1].0][*which as usize];
                        if *rewards {
                            params.rewards_recipient = key;
                        } else {
                            params.fee_recipient = key;
                        }
                    }
                    borsh::to_vec(&params).unwrap()
                }
                DrawnData::Damaged { cut, extra } => {
                    let mut data = borsh::to_vec(&launch_params(Pubkey::new_unique())).unwrap();
                    data.truncate(data.len() - cut);
                    data.extend(extra);
                    data
                }
                DrawnData::Bytes(bytes) => bytes.clone(),
            };
            let request = SeedRequest {
                amounts: drawn.amounts.clone(),
                data,
            };
            let (check, seed) = both_answers(&mut env.borrow_mut(), mints, &request);
            proptest::prop_assert_eq!(&check, &seed, "check against graduation for {:?}", drawn);
            match seed {
                None => accepted.set(accepted.get() + 1),
                Some(error) => *refusals.borrow_mut().entry(error).or_default() += 1,
            }
            Ok(())
        })
        .unwrap();
    // The space was explored on both sides of the rules.
    println!(
        "{} accepted, refusals {:?}",
        accepted.get(),
        refusals.borrow()
    );
    assert!(
        accepted.get() >= cases / 10,
        "too few requests accepted to compare"
    );
    assert!(
        refusals.borrow().len() >= 12,
        "too few kinds of refusal reached"
    );
}

#[test]
fn the_check_writes_nothing_and_reads_only_its_four_accounts() {
    let mut env = Env::new();
    let mints = [(env.seedable_hooked_token(), TOKEN_2022), (WSOL, TOKEN)];
    let seed = request(&launch_params(Pubkey::new_unique()), [TOKENS, LAMPORTS]);
    // A launcher may pass extra accounts after the four, which the check ignores, and a
    // launch transaction may mark any of them writable: nothing is written either way.
    let extra = [
        AccountMeta::new(Pubkey::new_unique(), false),
        AccountMeta::new_readonly(strategy_id(), false),
    ];
    let mut check = Env::check_seed_ix(mints, &seed, &extra);
    for meta in &mut check.accounts {
        meta.is_writable = true;
    }
    let addresses: Vec<Pubkey> = check.accounts.iter().map(|meta| meta.pubkey).collect();
    // What a program could change: lamports, data and owner (the runtime itself stamps
    // `rent_epoch` on an account a transaction marks writable).
    let state = |env: &Env| -> Vec<_> {
        addresses
            .iter()
            .map(|a| {
                env.svm
                    .get_account(a)
                    .map(|account| (account.lamports, account.data, account.owner))
            })
            .collect()
    };
    let before = state(&env);
    let data = env.send(&[check], &[]).unwrap();
    assert_eq!(before, state(&env));
    assert!(data.is_empty(), "the answer is the outcome alone");

    // Read-only, as Pipeline's launch curve passes them, it answers the same.
    env.send(&[Env::check_seed_ix(mints, &seed, &extra)], &[])
        .unwrap();
}

#[test]
fn a_recipient_known_before_the_market_exists_to_be_its_own_is_refused_by_both() {
    // The market's addresses that exist whatever its own address: the program and both mints.
    // No key signs for a token account any of them owns, so a payout there would be stranded
    // (`POOL4-52`, `POOL4-78`).
    let mut env = Env::new();
    let mints = token_and_wsol(&mut env);
    for own in [strategy_id(), mints[0].0, WSOL] {
        for rewards in [false, true] {
            let mut params = launch_params(Pubkey::new_unique());
            if rewards {
                params.rewards_recipient = own;
            } else {
                params.fee_recipient = own;
            }
            assert_both_refuse(
                &mut env,
                mints,
                &request(&params, [TOKENS, LAMPORTS]),
                E::NotAWallet,
            );
        }
    }
}

#[test]
fn a_recipient_that_is_the_seeded_markets_own_address_is_refused_only_at_graduation() {
    // The one refusal the check can't make: the seeded market's address derives from the
    // seeder, which a launch doesn't have yet, and so do its vault authority, its vaults, its
    // router signer, its stake vault and its stake pool (docs/spec/pool4-for-solana.md, "The
    // seed"); the rewards recipient may be its stake pool, which streams to stakers.
    let mut env = Env::new();
    let token = env.seedable_token(&TOKEN);
    let mints = [(token, TOKEN), (WSOL, TOKEN)];
    let launch = env.launch(token, TOKEN, 3 * TOKENS, 3 * LAMPORTS);
    let market = launch.market();
    let staking = common::staking::Staking::of(&market);
    let own = [
        market.market_state,
        market.vault_authority,
        market.token_vault,
        market.sol_vault,
        market.market,
        staking.vault,
    ];
    for (fee, rewards) in own
        .iter()
        .flat_map(|&key| [(Some(key), None), (None, Some(key))])
        .chain([(Some(staking.pool), None)])
    {
        let mut params = launch_params(Pubkey::new_unique());
        params.fee_recipient = fee.unwrap_or(params.fee_recipient);
        params.rewards_recipient = rewards.unwrap_or(params.rewards_recipient);
        let seed = request(&params, [TOKENS, LAMPORTS]);
        env.check_seed(mints, &seed).unwrap();
        assert_refused(
            env.graduate(&launch, &params, TOKENS, LAMPORTS).map(|_| ()),
            E::NotAWallet,
        );
    }
    // Its stake pool as the rewards recipient graduates.
    let params = InitParams {
        rewards_recipient: staking.pool,
        ..launch_params(Pubkey::new_unique())
    };
    env.graduate(&launch, &params, TOKENS, LAMPORTS).unwrap();
}
