//! `pipeline_check_seed` (docs/spec/lending-pool.md, "Seeding"; Pipeline's strategy guide,
//! section 9): a launchpad asks at launch whether `pipeline_seed_liquidity` would accept a
//! `SeedRequest` with these mints, and Pipeline's launch curve refuses to launch into a target
//! whose check refuses. The check runs the seed's own validation, so for every request it
//! answers as graduation would, as far as what exists at launch can tell.
//!
//! Graduations go through the stand-in launchpad (`common/launchpad.rs`) and the real router's
//! and klend's bytes.

mod common;

use common::launchpad::*;
use common::*;
use lending_amm::config::{CONTAINMENT_HOOK_ID, LENT_MINTS, MAX_LP_FEE_BPS};
use lending_amm::{InitParams, StrategyError as E};
use pipeline_client::interface::SeedRequest;
use pipeline_client::{pda, AccountMeta, Pubkey};
use solana_keypair::Keypair;
use solana_signer::Signer;

/// A million tokens of 6 decimals and 10 SOL.
const OTHER: u64 = 1_000_000_000_000;
const LENT: u64 = 10 * SOL;

/// A market lending its second mint at 0.30%.
const PARAMS: InitParams = InitParams {
    lent_index: 1,
    lp_fee_bps: 30,
};

fn request(params: &InitParams, amounts: [u64; 2]) -> SeedRequest {
    SeedRequest {
        amounts: amounts.to_vec(),
        data: init_data(params),
    }
}

/// The lent mint `LENT_MINTS[i]`, with SPL Token.
fn lent_mint(i: usize) -> (Pubkey, Pubkey) {
    (ck(&LENT_MINTS[i].mint), TOKEN)
}

#[test]
fn the_check_accepts_a_seed_that_graduation_then_takes() {
    for lent in 0..LENT_MINTS.len() {
        let mut env = Env::new();
        let plain = env.create_mint(&TOKEN);
        let extended = env.create_mint(&TOKEN_2022);
        let (hooked, _) = env.create_hooked_mint();
        for other in [(plain, TOKEN), (extended, TOKEN_2022), (hooked, TOKEN_2022)] {
            let mints = [other, lent_mint(lent)];
            let amounts = [OTHER, LENT];
            env.check_seed(mints, &request(&PARAMS, amounts)).unwrap();
            let launch = env.launch(mints, amounts);
            let recipient = Keypair::new().pubkey();
            env.graduate(&launch, &PARAMS, amounts, &recipient).unwrap();
        }
        // In the other order, the lent mint first.
        let other = env.create_mint(&TOKEN);
        let mints = [lent_mint(lent), (other, TOKEN)];
        let params = InitParams {
            lent_index: 0,
            ..PARAMS
        };
        env.check_seed(mints, &request(&params, [LENT, OTHER]))
            .unwrap();
        let launch = env.launch(mints, [LENT, OTHER]);
        env.graduate(&launch, &params, [LENT, OTHER], &Keypair::new().pubkey())
            .unwrap();
    }
}

#[test]
fn graduation_takes_more_than_the_check_was_asked_about() {
    // A launchpad asks with the least it can offer; graduation offers at least as much at the
    // same price (Pipeline's strategy guide, section 9). The first deposit's rules only grow
    // easier with the amounts, so every request the check accepts at its least, the smallest
    // the locked minimum allows among them, graduates with more.
    for least in [[1_002, 1_002], [1_000_000, 1_001], [OTHER, LENT]] {
        for scale in [1, 3, 1_000] {
            let mut env = Env::new();
            let mints = token_and_wsol(&mut env);
            env.check_seed(mints, &request(&PARAMS, least)).unwrap();
            let offered = least.map(|amount| amount * scale);
            let launch = env.launch(mints, offered);
            env.graduate(&launch, &PARAMS, offered, &Keypair::new().pubkey())
                .unwrap_or_else(|e| panic!("{least:?} x {scale}: {e}"));
        }
    }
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

/// An escrow of `mint` owned by `seeder` holding `amount`, at the associated token address for
/// `token_program`: written by the token program for a mint it reads, otherwise as bytes,
/// owned by the program that owns the mint when that is a token program, as a launchpad's
/// escrow always is, whatever program a request names.
fn escrow(
    env: &mut Env,
    (mint, token_program): (Pubkey, Pubkey),
    seeder: &Pubkey,
    amount: u64,
) -> Pubkey {
    if readable(env, (mint, token_program)) {
        if let Ok(escrow) = write_token_account(&mut env.svm, &mint, &token_program, seeder, amount)
        {
            return escrow;
        }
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
    let address = pda::associated_token(seeder, &mint, &token_program);
    env.svm
        .set_account(
            address,
            solana_account::Account {
                lamports: env.svm.minimum_balance_for_rent_exemption(data.len()),
                data,
                owner,
                executable: false,
                rent_epoch: 0,
            },
        )
        .unwrap();
    address
}

/// What `pipeline_check_seed` and a graduation through the stand-in launchpad each answer for
/// `request` on `mints`, a fresh launch's escrows holding what the request asks of them. A
/// request without exactly two amounts, which the launchpad's own call can't carry, is sent
/// straight to `pipeline_seed_liquidity` by a wallet seeder. The graduation's accounts are
/// derived from the request's parameters when they decode, else from [`PARAMS`].
fn both_answers(
    env: &mut Env,
    mints: [(Pubkey, Pubkey); 2],
    request: &SeedRequest,
) -> (Option<String>, Option<String>) {
    use anchor_lang::AnchorDeserialize;
    let check = error_of(&env.check_seed(mints, request));
    let two = request.amounts.len() == 2;
    let creator = Keypair::new();
    env.svm.airdrop(&creator.pubkey(), 10 * SOL).unwrap();
    env.add_launchpad();
    let seeder = if two {
        ck(&stand_in_launchpad::seeder_address(&ak(&creator.pubkey())))
    } else {
        creator.pubkey()
    };
    let escrows = [0, 1].map(|i| {
        let amount = match request.amounts.get(i) {
            Some(&amount) if two && readable(env, mints[i]) => amount,
            _ => 0,
        };
        escrow(env, mints[i], &seeder, amount)
    });
    let launch = Launch {
        creator,
        seeder,
        mints: mints.map(|(mint, _)| mint),
        token_programs: mints.map(|(_, program)| program),
        escrows,
    };
    let params = InitParams::try_from_slice(&request.data).unwrap_or(PARAMS);
    let accounts = env.seed_liquidity_accounts(&launch, &params, &Keypair::new().pubkey());
    let seed = if two {
        let amounts = [request.amounts[0], request.amounts[1]];
        let graduate = env.graduate_instruction(&launch, amounts, request.data.clone(), accounts);
        env.send_as_creator(&launch, &[graduate])
    } else {
        let call = env.seed_liquidity_instruction(&launch, true, request, accounts);
        env.send_meta(&[call], &[&launch.creator])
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

/// A new token of SPL Token, and wrapped SOL, lent: the pair a graduation against SOL takes.
fn token_and_wsol(env: &mut Env) -> [(Pubkey, Pubkey); 2] {
    [(env.create_mint(&TOKEN), TOKEN), lent_mint(0)]
}

#[test]
fn every_refusal_of_a_request_is_the_checks_refusal_too() {
    let mut env = Env::new();
    let mints = token_and_wsol(&mut env);
    for amounts in [vec![], vec![OTHER], vec![OTHER, LENT, LENT]] {
        let request = SeedRequest {
            amounts,
            data: init_data(&PARAMS),
        };
        assert_both_refuse(&mut env, mints, &request, E::BadSeedAmounts);
    }
    let data = init_data(&PARAMS);
    let mut longer = data.clone();
    longer.push(0);
    for data in [longer, data[..data.len() - 1].to_vec(), vec![]] {
        let request = SeedRequest {
            amounts: vec![OTHER, LENT],
            data,
        };
        assert_both_refuse(&mut env, mints, &request, E::BadInitData);
    }
    // The first deposit's own refusals, on the amounts offered.
    for amounts in [[0, LENT], [OTHER, 0], [0, 0]] {
        assert_both_refuse(&mut env, mints, &request(&PARAMS, amounts), E::ZeroDeposit);
    }
    assert_both_refuse(
        &mut env,
        mints,
        &request(&PARAMS, [1_000, 1_000]),
        E::FirstDepositTooSmall,
    );
}

#[test]
fn every_creation_rule_refuses_at_the_check_as_at_graduation() {
    let mut env = Env::new();
    let mints = token_and_wsol(&mut env);
    let amounts = [OTHER, LENT];
    for (params, error) in [
        (
            InitParams {
                lp_fee_bps: MAX_LP_FEE_BPS + 1,
                ..PARAMS
            },
            E::LpFeeAboveCap,
        ),
        (
            InitParams {
                lent_index: 2,
                ..PARAMS
            },
            E::BadLentIndex,
        ),
        // Index 0 names the token, which is not a lent mint.
        (
            InitParams {
                lent_index: 0,
                ..PARAMS
            },
            E::LentMintNotListed,
        ),
    ] {
        assert_both_refuse(&mut env, mints, &request(&params, amounts), error);
    }
    // The highest fee is accepted by both.
    let highest = InitParams {
        lp_fee_bps: MAX_LP_FEE_BPS,
        ..PARAMS
    };
    assert_eq!(
        both_answers(&mut env, mints, &request(&highest, amounts)),
        (None, None)
    );
}

#[test]
fn every_mint_rule_refuses_at_the_check_as_at_graduation() {
    let mut env = Env::new();
    let seed = request(&PARAMS, [OTHER, LENT]);
    let wsol = lent_mint(0);
    // Two equal mints, the other side being a lent mint too: a graduation's two escrows are
    // then one account, which Anchor refuses as a duplicate before any rule runs; the check,
    // which has no escrows, refuses it as the rule does. Both refuse.
    let (check, graduation) = both_answers(&mut env, [wsol, wsol], &seed);
    assert_eq!(
        check,
        Some(format!(
            "Custom({})",
            anchor_lang::error::ERROR_CODE_OFFSET + E::EqualMints as u32
        ))
    );
    assert!(graduation.is_some());

    // A listed lent mint's address written as a Token-2022 mint.
    let mut usdc_2022 = Env::new();
    let usdc = lent_mint(1).0;
    usdc_2022.write_mint(&usdc, &TOKEN_2022, 6, None);
    let token = usdc_2022.create_mint(&TOKEN);
    assert_both_refuse(
        &mut usdc_2022,
        [(token, TOKEN), (usdc, TOKEN_2022)],
        &seed,
        E::LentMintNotSplToken,
    );

    // A token whose mint carries a refused extension: a transfer fee, a permanent delegate.
    for options in [
        MintOptions {
            transfer_fee_bps: Some(100),
            ..MintOptions::default()
        },
        MintOptions {
            permanent_delegate: true,
            ..MintOptions::default()
        },
    ] {
        let token = env.create_mint_with(&TOKEN_2022, options);
        assert_both_refuse(
            &mut env,
            [(token, TOKEN_2022), wsol],
            &seed,
            E::MintExtensionNotAllowed,
        );
    }
    // A token its program doesn't own, named with the other token program.
    let token = env.create_mint(&TOKEN);
    assert_both_refuse(
        &mut env,
        [(token, TOKEN_2022), wsol],
        &seed,
        E::WrongTokenProgram,
    );
    // An account that is no mint.
    let not_a_mint =
        write_token_account(&mut env.svm, &token, &TOKEN, &Pubkey::new_unique(), 1).unwrap();
    assert_both_refuse(&mut env, [(not_a_mint, TOKEN), wsol], &seed, E::NotAMint);
}

#[test]
fn a_token_program_anchor_refuses_is_refused_by_both_alike() {
    // A program that is no token program, which Anchor refuses before either instruction
    // runs, the same way.
    let mut env = Env::new();
    let seed = request(&PARAMS, [OTHER, LENT]);
    let token = env.create_mint(&TOKEN);
    let not_a_token_program = Pubkey::new_unique();
    for mints in [
        [(token, not_a_token_program), lent_mint(0)],
        [(token, TOKEN), (lent_mint(0).0, not_a_token_program)],
    ] {
        let (check, graduation) = both_answers(&mut env, mints, &seed);
        assert!(graduation.is_some(), "graduation refuses {mints:?}");
        assert_eq!(check, graduation, "{mints:?}");
    }
}

/// A token whose transfer hook is the containment hook's: a contained token, bound or not.
fn contained_token(env: &mut Env) -> Pubkey {
    env.create_mint_with(
        &TOKEN_2022,
        MintOptions {
            transfer_hook: Some(ck(&CONTAINMENT_HOOK_ID)),
            ..MintOptions::default()
        },
    )
}

#[test]
fn a_contained_token_is_refused_by_both_since_only_its_home_market_takes_it() {
    // A contained token moves only into or out of its tax AMM home market, so a graduation's
    // transfer into a lending AMM market could never land: both refuse it before anything
    // moves, as the tax AMM's and the buy wall AMM's do (`TAX-65`, `POOL4-75`).
    let mut env = Env::new();
    let contained = contained_token(&mut env);
    assert_both_refuse(
        &mut env,
        [(contained, TOKEN_2022), lent_mint(0)],
        &request(&PARAMS, [OTHER, LENT]),
        E::ContainedMintNotSeeded,
    );
    // A token the containment hook has let go of (its hook program cleared) is no longer
    // contained, and both take it.
    let unlocked = contained_token(&mut env);
    let admin = env.admin.pubkey();
    let clear = spl_token_2022_interface::extension::transfer_hook::instruction::update(
        &TOKEN_2022,
        &unlocked,
        &admin,
        &[],
        None,
    )
    .unwrap();
    env.send_meta(&[clear], &[]).unwrap();
    assert_eq!(
        both_answers(
            &mut env,
            [(unlocked, TOKEN_2022), lent_mint(0)],
            &request(&PARAMS, [OTHER, LENT])
        ),
        (None, None)
    );
}

/// The mints the property test pairs: one of each kind the rules tell apart, with the token
/// program that owns it. The two lent mints come first, the quote nearly every draw takes.
fn mint_pool(env: &mut Env) -> Vec<(Pubkey, Pubkey)> {
    let plain = env.create_mint(&TOKEN);
    let fee = env.create_mint_with(
        &TOKEN_2022,
        MintOptions {
            transfer_fee_bps: Some(100),
            ..MintOptions::default()
        },
    );
    let delegate = env.create_mint_with(
        &TOKEN_2022,
        MintOptions {
            permanent_delegate: true,
            ..MintOptions::default()
        },
    );
    let frozen = env.create_mint_with(
        &TOKEN,
        MintOptions {
            freeze_authority: true,
            ..MintOptions::default()
        },
    );
    let (hooked, _) = env.create_hooked_mint();
    let not_a_mint =
        write_token_account(&mut env.svm, &plain, &TOKEN, &Pubkey::new_unique(), 1).unwrap();
    vec![
        lent_mint(0),
        lent_mint(1),
        (plain, TOKEN),
        (env.create_mint(&TOKEN_2022), TOKEN_2022),
        (hooked, TOKEN_2022),
        (frozen, TOKEN),
        (fee, TOKEN_2022),
        (delegate, TOKEN_2022),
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
    Params(InitParams),
    /// Valid parameters' encoding with `cut` bytes cut off, or `extra` appended.
    Damaged {
        cut: usize,
        extra: Vec<u8>,
    },
    Bytes(Vec<u8>),
}

fn drawn_requests(pool: usize) -> impl proptest::strategy::Strategy<Value = Drawn> {
    use proptest::prelude::*;
    // Around the locked minimum: a first deposit needs isqrt(other x lent) above it.
    let amount = prop_oneof![
        1 => Just(0u64),
        1 => 1u64..=1_100,
        1 => 900_000u64..=1_100_000,
        1 => Just(u64::MAX),
        8 => 1_000_000u64..=100_000_000_000_000,
    ];
    let amounts = prop_oneof![
        12 => (amount.clone(), amount.clone()).prop_map(|(a, b)| vec![a, b]),
        1 => proptest::collection::vec(amount, 0..=3),
    ];
    let params = (
        prop_oneof![8 => 0u8..=1, 1 => 2u8..=255],
        prop_oneof![
            8 => 0u16..=MAX_LP_FEE_BPS,
            1 => MAX_LP_FEE_BPS - 1..=MAX_LP_FEE_BPS + 1,
            1 => any::<u16>(),
        ],
    )
        .prop_map(|(lent_index, lp_fee_bps)| InitParams {
            lent_index,
            lp_fee_bps,
        });
    let data = prop_oneof![
        12 => params.prop_map(DrawnData::Params),
        1 => (0usize..=3, proptest::collection::vec(any::<u8>(), 0..3))
            .prop_map(|(cut, extra)| DrawnData::Damaged { cut, extra }),
        1 => proptest::collection::vec(any::<u8>(), 0..8).prop_map(DrawnData::Bytes),
    ];
    // Mostly a pool mint against a lent mint, now and then any pair; mostly with the lent index
    // naming where the lent mint was put.
    (
        prop_oneof![4 => 2..pool, 1 => 0..pool],
        prop_oneof![8 => 0usize..2, 1 => 0..pool],
        proptest::array::uniform2(proptest::bool::weighted(0.05)),
        any::<bool>(),
        proptest::bool::weighted(0.85),
        amounts,
        data,
    )
        .prop_map(
            |(other, lent, wrong_program, swap, aim, amounts, data)| Drawn {
                mints: if swap { [lent, other] } else { [other, lent] },
                wrong_program,
                amounts,
                data: match data {
                    DrawnData::Params(params) if aim && params.lent_index <= 1 => {
                        DrawnData::Params(InitParams {
                            lent_index: if swap { 0 } else { 1 },
                            ..params
                        })
                    }
                    data => data,
                },
            },
        )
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
            // The same mint twice aliases a graduation's escrows, which Anchor refuses first
            // (`every_mint_rule_refuses_at_the_check_as_at_graduation`).
            if mints[0].0 == mints[1].0 {
                return Ok(());
            }
            let data = match &drawn.data {
                DrawnData::Params(params) => init_data(params),
                DrawnData::Damaged { cut, extra } => {
                    let mut data = init_data(&PARAMS);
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
        refusals.borrow().len() >= 10,
        "too few kinds of refusal reached"
    );
}

#[test]
fn the_check_writes_nothing_and_reads_only_its_four_accounts() {
    let mut env = Env::new();
    let (hooked, _) = env.create_hooked_mint();
    let mints = [(hooked, TOKEN_2022), lent_mint(0)];
    let seed = request(&PARAMS, [OTHER, LENT]);
    // A launcher may pass extra accounts after the four, which the check ignores, and a launch
    // transaction may mark any of them writable: nothing is written either way.
    let extra = [
        AccountMeta::new(Pubkey::new_unique(), false),
        AccountMeta::new_readonly(strategy_id(), false),
        AccountMeta::new(ck(&LENT_MINTS[0].reserve), false),
    ];
    let mut check = Env::check_seed_instruction(mints, &seed, &extra);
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
    let meta = env.send_meta(&[check], &[]).unwrap();
    assert_eq!(before, state(&env));
    assert!(
        meta.return_data.data.is_empty(),
        "the answer is the outcome alone"
    );

    // Read-only, as Pipeline's launch curve passes them, it answers the same; with no extra
    // account at all too.
    env.send_meta(&[Env::check_seed_instruction(mints, &seed, &extra)], &[])
        .unwrap();
    env.check_seed(mints, &seed).unwrap();
    // Fewer than its four accounts is refused (Anchor's AccountNotEnoughKeys, 3005).
    let mut short = Env::check_seed_instruction(mints, &seed, &[]);
    short.accounts.pop();
    assert_anchor_error(env.send_meta(&[short], &[]), 3005);
}

#[cfg(feature = "devnet")]
#[test]
fn the_containment_hook_the_check_knows_is_the_one_on_devnet() {
    let path =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../deployments/devnet.json");
    let deployment: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    assert_eq!(
        deployment["programs"]["containment-hook"]["programId"],
        CONTAINMENT_HOOK_ID.to_string()
    );
}
