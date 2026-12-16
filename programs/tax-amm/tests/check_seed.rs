//! `pipeline_check_seed` (docs/spec/tax-amm.md, "The seed"; Pipeline's strategy guide,
//! section 9): a launchpad asks at launch whether `pipeline_seed_liquidity` would accept
//! a `SeedRequest` with these mints, and Pipeline's launch curve refuses to launch into a
//! target whose check refuses. The check runs the seed's own validation, so for every
//! request it answers as graduation would, as far as what exists at launch can tell.

mod common;

use common::*;
use pipeline_client::interface::SeedRequest;
use pipeline_client::Pubkey;
use proptest::prelude::*;
use proptest::test_runner::{Config, TestRunner};

const AMOUNTS: [u64; 2] = [500_000_000_000, 200_000_000_000];

fn spl_token_mints(env: &mut Env) -> [(Pubkey, Pubkey); 2] {
    [
        (env.create_mint(&TOKEN), TOKEN),
        (env.create_mint(&TOKEN), TOKEN),
    ]
}

fn request(params: &tax_amm::InitParams, amounts: [u64; 2]) -> SeedRequest {
    SeedRequest {
        amounts: amounts.to_vec(),
        data: init_data(params),
    }
}

#[test]
fn the_check_accepts_a_seed_that_graduation_then_takes() {
    let mut env = Env::new();
    let mints = spl_token_mints(&mut env);
    let params = valid_params(&Pubkey::new_unique());
    env.check_seed(mints, &request(&params, AMOUNTS)).unwrap();

    let launch = env.launch(mints, AMOUNTS);
    env.graduate(&launch, &params, AMOUNTS).unwrap();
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

/// What `pipeline_check_seed` and a graduation through the stand-in launchpad each answer
/// for `request` on `mints`, a fresh launch's escrows holding what the request asks of
/// them. A request without exactly two amounts, which the launchpad refuses before the
/// strategy sees it, is sent straight to `pipeline_seed_liquidity` by a wallet seeder.
fn both_answers(
    env: &mut Env,
    mints: [(Pubkey, Pubkey); 2],
    request: &SeedRequest,
) -> (Option<String>, Option<String>) {
    let check = error_of(&env.check_seed(mints, request));
    // A launch's escrows can hold only a mint its token program owns and reads.
    let readable = |env: &Env, (mint, token_program): (Pubkey, Pubkey)| {
        env.svm.get_account(&mint).is_some_and(|account| {
            let len = account.data.len();
            account.owner == token_program && (len == 82 || (len > 165 && account.data[165] == 1))
        })
    };
    let escrowed = [0, 1].map(|i| match request.amounts.get(i) {
        Some(&amount) if readable(env, mints[i]) && request.amounts.len() == 2 => amount,
        _ => 0,
    });
    let seed = if request.amounts.len() == 2 {
        let launch = env.launch(mints, escrowed);
        let graduate = env.graduate_instruction(
            &launch,
            [request.amounts[0], request.amounts[1]],
            request.data.clone(),
            env.seed_liquidity_accounts(&launch),
        );
        error_of(&env.send_as_creator(&launch, &[graduate]))
    } else {
        let launch = env.wallet_launch(mints, escrowed);
        let call = env.seed_liquidity_instruction(&launch, true, request);
        error_of(&env.send_meta(&[call], &[&launch.creator]))
    };
    (check, seed)
}

/// Fails unless the check and a graduation both refuse `request` on `mints` with
/// `error`.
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

use anchor_lang::prelude::Pubkey as AnchorKey;
use tax_amm::config::MAX_TAX_BPS;
use tax_amm::{InitParams, StrategyError as E};

#[test]
fn every_refusal_of_a_request_is_the_checks_refusal_too() {
    let mut env = Env::new();
    let mints = spl_token_mints(&mut env);
    let params = valid_params(&Pubkey::new_unique());
    let data = init_data(&params);
    for amounts in [vec![], vec![1_000], vec![1_000, 1_000, 1_000]] {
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
            amounts: AMOUNTS.to_vec(),
            data,
        };
        assert_both_refuse(&mut env, mints, &request, E::BadInitData);
    }
    for amounts in [[0, AMOUNTS[1]], [AMOUNTS[0], 0]] {
        assert_both_refuse(&mut env, mints, &request(&params, amounts), E::ZeroSeed);
    }
}

/// A change to valid creation parameters.
type ParamsChange = Box<dyn Fn(&mut InitParams)>;

#[test]
fn every_creation_rule_refuses_at_the_check_as_at_graduation() {
    let none = AnchorKey::default();
    let changes: Vec<(ParamsChange, E)> = vec![
        (Box::new(|p| p.tax_side = 2), E::BadTaxSide),
        (Box::new(|p| p.virtual_side = 2), E::BadVirtualSide),
        (
            Box::new(|p| p.sell_tax_max_bps = MAX_TAX_BPS + 1),
            E::TaxAboveCap,
        ),
        (Box::new(|p| p.buy_tax_min_bps = 900), E::RangeInverted),
        (Box::new(|p| p.buy_tax_bps = 99), E::RateOutsideRange),
        (
            Box::new(move |p| {
                p.recipients = [none; 4];
                p.shares = [0; 4];
                p.burn_share_bps = 10_000;
            }),
            E::NoRecipient,
        ),
        (
            Box::new(move |p| {
                p.recipients[1] = none;
                p.recipients[2] = AnchorKey::new_unique();
            }),
            E::RecipientsOutOfOrder,
        ),
        (
            Box::new(|p| {
                p.shares[1] = 0;
                p.burn_share_bps = 4_000;
            }),
            E::ZeroShare,
        ),
        (
            Box::new(|p| {
                p.shares[2] = 1;
                p.burn_share_bps = 999;
            }),
            E::ShareWithoutRecipient,
        ),
        (Box::new(|p| p.burn_share_bps = 999), E::SharesNotWhole),
    ];
    let mut env = Env::new();
    let mints = spl_token_mints(&mut env);
    for (change, error) in changes {
        let mut params = valid_params(&Pubkey::new_unique());
        change(&mut params);
        assert_both_refuse(&mut env, mints, &request(&params, AMOUNTS), error);
    }
    // Burning native SOL, which can't be burned.
    let native = env.write_native_mint(&tax_amm::params::NATIVE_MINTS[0], &TOKEN);
    let mints = [(env.create_mint(&TOKEN), TOKEN), (native, TOKEN)];
    let params = valid_params(&Pubkey::new_unique());
    assert_both_refuse(
        &mut env,
        mints,
        &request(&params, AMOUNTS),
        E::BurnOnNativeSol,
    );
}

#[test]
fn a_recipient_known_before_the_market_exists_to_be_its_own_is_refused_by_both() {
    let mut env = Env::new();
    let mints = spl_token_mints(&mut env);
    for own in [
        mints[0].0,
        mints[1].0,
        strategy_id(),
        pipeline_client::PROGRAM_ID,
        TOKEN,
        TOKEN_2022,
        pipeline_client::ASSOCIATED_TOKEN_PROGRAM_ID,
        containment_hook_id(),
    ] {
        let mut params = valid_params(&Pubkey::new_unique());
        params.recipients[1] = ak(&own);
        assert_both_refuse(&mut env, mints, &request(&params, AMOUNTS), E::NotAWallet);
    }
}

#[test]
fn every_mint_rule_refuses_at_the_check_as_at_graduation() {
    use spl_token_2022_interface::extension::ExtensionType;
    let mut env = Env::new();
    let params = valid_params(&Pubkey::new_unique());
    let seed = request(&params, AMOUNTS);
    let plain = env.create_mint(&TOKEN);

    // An extension outside the allowlist.
    let delegate = env.write_mint_with_extensions(&[(ExtensionType::PermanentDelegate as u16, 32)]);
    assert_both_refuse(
        &mut env,
        [(delegate, TOKEN_2022), (plain, TOKEN)],
        &seed,
        E::MintExtensionNotAllowed,
    );
    // A token program that is not the mint's.
    let other = env.create_mint(&TOKEN);
    assert_both_refuse(
        &mut env,
        [(other, TOKEN_2022), (plain, TOKEN)],
        &seed,
        E::WrongTokenProgram,
    );
    // The same mint twice.
    assert_both_refuse(
        &mut env,
        [(plain, TOKEN), (plain, TOKEN)],
        &seed,
        E::EqualMints,
    );
    // An account of a token program that is not a mint.
    let account =
        write_token_account(&mut env.svm, &plain, &TOKEN, &Pubkey::new_unique(), 1).unwrap();
    assert_both_refuse(
        &mut env,
        [(account, TOKEN), (plain, TOKEN)],
        &seed,
        E::NotAMint,
    );
    // A transfer hook other than the containment hook's.
    let hooked = env.create_hooked_mint(
        &Pubkey::new_unique(),
        |_| Pubkey::default(),
        MintOptions::default(),
    );
    assert_both_refuse(
        &mut env,
        [(hooked, TOKEN_2022), (plain, TOKEN)],
        &seed,
        E::TransferHookNotAllowed,
    );
    // A token that keeps its mint authority, or a freeze authority.
    let minted = env.create_mint_with(
        &TOKEN,
        MintOptions {
            mint_authority: true,
            ..MintOptions::default()
        },
    );
    assert_both_refuse(
        &mut env,
        [(minted, TOKEN), (plain, TOKEN)],
        &seed,
        E::MintAuthoritySet,
    );
    let frozen = env.create_mint_with(
        &TOKEN_2022,
        MintOptions {
            freeze_authority: true,
            ..MintOptions::default()
        },
    );
    assert_both_refuse(
        &mut env,
        [(plain, TOKEN), (frozen, TOKEN_2022)],
        &seed,
        E::FreezeAuthoritySet,
    );
}

#[test]
fn a_contained_token_is_refused_by_both_since_only_its_home_market_takes_it() {
    let mut env = Env::new();
    env.add_containment_hook();
    let plain = env.create_mint(&TOKEN);
    let params = valid_params(&Pubkey::new_unique());
    // Its mint authority revoked, as the seed requires, but never bound: graduation could
    // only move it into a market its hook refuses.
    let contained =
        env.create_hooked_mint(&containment_hook_id(), unlock_pda, MintOptions::default());
    assert_both_refuse(
        &mut env,
        [(contained, TOKEN_2022), (plain, TOKEN)],
        &request(&params, AMOUNTS),
        E::ContainedMintNotSeeded,
    );
}

#[test]
fn a_token_program_that_is_not_one_is_refused_by_both_as_anchor_refuses_it() {
    let mut env = Env::new();
    let mints = spl_token_mints(&mut env);
    let not_a_program = [(mints[0].0, Pubkey::new_unique()), mints[1]];
    let params = valid_params(&Pubkey::new_unique());
    let (check, seed) = both_answers(&mut env, not_a_program, &request(&params, AMOUNTS));
    assert!(seed.is_some(), "graduation refuses it");
    assert_eq!(check, seed);
}

#[test]
fn a_recipient_that_is_the_seeded_markets_own_address_is_refused_only_at_graduation() {
    // The one refusal the check can't make: the seeded market's address derives from the
    // seeder, which a launch doesn't have yet, and so do its vault authority, its vaults
    // and its router signer (docs/spec/tax-amm.md, "The seed").
    let mut env = Env::new();
    let mints = spl_token_mints(&mut env);
    let launch = env.launch(mints, AMOUNTS);
    let (authority, _) = tax_market_addresses(&launch.market_state(), launch.mints);
    let mut params = valid_params(&Pubkey::new_unique());
    params.recipients[1] = ak(&authority);
    env.check_seed(mints, &request(&params, AMOUNTS)).unwrap();
    assert_refused(
        env.graduate(&launch, &params, AMOUNTS).map(|_| ()),
        E::NotAWallet,
    );
}

/// The mints the property test pairs: one of each kind the rules tell apart, with the
/// token program that owns it.
fn mint_pool(env: &mut Env) -> Vec<(Pubkey, Pubkey)> {
    use spl_token_2022_interface::extension::ExtensionType;
    env.add_containment_hook();
    let authority = MintOptions {
        mint_authority: true,
        ..MintOptions::default()
    };
    let freeze = MintOptions {
        freeze_authority: true,
        ..MintOptions::default()
    };
    let plain = env.create_mint(&TOKEN);
    vec![
        (plain, TOKEN),
        (env.create_mint(&TOKEN), TOKEN),
        (env.create_mint(&TOKEN_2022), TOKEN_2022),
        (env.create_mint_with_cleared_hook(), TOKEN_2022),
        (env.create_mint_with(&TOKEN, authority), TOKEN),
        (env.create_mint_with(&TOKEN_2022, freeze), TOKEN_2022),
        (
            env.write_mint_with_extensions(&[(ExtensionType::PermanentDelegate as u16, 32)]),
            TOKEN_2022,
        ),
        (
            env.create_hooked_mint(
                &Pubkey::new_unique(),
                |_| Pubkey::default(),
                MintOptions::default(),
            ),
            TOKEN_2022,
        ),
        (
            env.create_hooked_mint(&containment_hook_id(), unlock_pda, MintOptions::default()),
            TOKEN_2022,
        ),
        (
            env.write_native_mint(&tax_amm::params::NATIVE_MINTS[0], &TOKEN),
            TOKEN,
        ),
        (env.write_usdc_mint(), TOKEN),
        (
            write_token_account(&mut env.svm, &plain, &TOKEN, &Pubkey::new_unique(), 1).unwrap(),
            TOKEN,
        ),
    ]
}

/// A tax recipient as the property test picks one.
#[derive(Clone, Copy, Debug)]
enum Recipient {
    None,
    Wallet,
    FirstMint,
    TaxAmm,
}

/// Creation parameters near the rules' edges, most of them valid, as the property test
/// draws them: every field from a few values either side of its rule.
fn params_near_the_rules() -> impl Strategy<Value = (InitParams, [Recipient; 4])> {
    let rate = || {
        prop_oneof![
            19 => proptest::sample::select(vec![0u16, 100, 300, 500, 800, 1_000, MAX_TAX_BPS]),
            1 => Just(MAX_TAX_BPS + 1),
        ]
    };
    let recipient = prop_oneof![
        3 => Just(Recipient::Wallet),
        3 => Just(Recipient::None),
        1 => Just(Recipient::FirstMint),
        1 => Just(Recipient::TaxAmm),
    ];
    let split = (
        prop_oneof![1 => Just(0usize), 8 => 1usize..=4],
        proptest::collection::vec(1u16..10_000, 4),
        any::<bool>(),
        proptest::option::weighted(0.1, (0usize..5, any::<u16>())),
    );
    (
        prop_oneof![18 => 0u8..=1, 1 => Just(2u8)],
        (
            rate(),
            rate(),
            rate(),
            rate(),
            rate(),
            rate(),
            proptest::bool::weighted(0.9),
        ),
        any::<bool>(),
        proptest::option::weighted(
            0.2,
            [
                recipient.clone(),
                recipient.clone(),
                recipient.clone(),
                recipient,
            ],
        ),
        split,
        prop_oneof![18 => 0u8..=1, 1 => Just(2u8)],
        prop_oneof![Just(0u64), Just(50_000_000_000u64)],
    )
        .prop_map(
            |(
                tax_side,
                (buy, sell, buy_min, buy_max, sell_min, sell_max, ranged),
                authority,
                recipients,
                (used, cuts, burn, broken),
                virtual_side,
                virtual_reserve,
            )| {
                // The used recipients' shares and the burn share, summing to 10,000 unless
                // `broken` changes one of them.
                let mut shares = [0u16; 4];
                let mut left = 10_000u16;
                for (i, cut) in cuts.iter().take(used).enumerate() {
                    let share = if i + 1 == used && !burn {
                        left
                    } else {
                        (cut % left.max(1)).max(1).min(left)
                    };
                    shares[i] = share;
                    left -= share;
                }
                let mut burn_share_bps = left;
                if let Some((i, value)) = broken {
                    match i {
                        4 => burn_share_bps = value,
                        i => shares[i] = value,
                    }
                }
                let mut params = valid_params(&Pubkey::new_unique());
                params.tax_side = tax_side;
                params.buy_tax_bps = buy;
                params.sell_tax_bps = sell;
                // Mostly ranges that hold their rates; now and then any four ends.
                let (buy_min, buy_max, sell_min, sell_max) = if ranged {
                    (
                        buy_min.min(buy),
                        buy_max.max(buy),
                        sell_min.min(sell),
                        sell_max.max(sell),
                    )
                } else {
                    (buy_min, buy_max, sell_min, sell_max)
                };
                params.buy_tax_min_bps = buy_min;
                params.buy_tax_max_bps = buy_max;
                params.sell_tax_min_bps = sell_min;
                params.sell_tax_max_bps = sell_max;
                params.tax_authority = if authority {
                    AnchorKey::new_unique()
                } else {
                    AnchorKey::default()
                };
                params.shares = shares;
                params.burn_share_bps = burn_share_bps;
                params.virtual_side = virtual_side;
                params.virtual_reserve = virtual_reserve;
                // A wallet in each used slot, unless the draw named every slot itself.
                let used_recipients = recipients.unwrap_or_else(|| {
                    std::array::from_fn(|i| {
                        if i < used {
                            Recipient::Wallet
                        } else {
                            Recipient::None
                        }
                    })
                });
                (params, used_recipients)
            },
        )
}

/// A seed request as the property test draws it, with the indices of its two mints in the
/// pool and whether each is passed with the wrong token program.
#[derive(Clone, Debug)]
struct Drawn {
    mints: [usize; 2],
    wrong_program: [bool; 2],
    amounts: Vec<u64>,
    data: DrawnData,
}

#[derive(Clone, Debug)]
enum DrawnData {
    Params(InitParams, [Recipient; 4]),
    /// Valid parameters' encoding with `cut` bytes cut off, or `extra` appended.
    Damaged {
        cut: usize,
        extra: Vec<u8>,
    },
    Bytes(Vec<u8>),
}

fn drawn_requests(pool: usize) -> impl Strategy<Value = Drawn> {
    let amount =
        prop_oneof![1 => Just(0u64), 2 => 1u64..=1_000, 12 => 1_000_000_000u64..=1_000_000_000_000];
    let amounts = prop_oneof![
        12 => proptest::collection::vec(amount.clone(), 2),
        1 => proptest::collection::vec(amount, 0..=3),
    ];
    let data = prop_oneof![
        12 => params_near_the_rules().prop_map(|(params, recipients)| DrawnData::Params(params, recipients)),
        1 => (0usize..4, proptest::collection::vec(any::<u8>(), 0..3)).prop_map(|(cut, extra)| DrawnData::Damaged { cut, extra }),
        1 => proptest::collection::vec(any::<u8>(), 0..300).prop_map(DrawnData::Bytes),
    ];
    let index = prop_oneof![3 => 0usize..4, 2 => 0..pool];
    (
        [index.clone(), index],
        proptest::bool::weighted(0.9),
        proptest::array::uniform2(proptest::bool::weighted(0.05)),
        amounts,
        data,
    )
        .prop_map(move |(mut mints, distinct, wrong_program, amounts, data)| {
            // Mostly two different mints; the same one twice now and then.
            if distinct && mints[0] == mints[1] {
                mints[1] = (mints[1] + 1) % pool;
            }
            Drawn {
                mints,
                wrong_program,
                amounts,
                data,
            }
        })
}

#[test]
fn the_check_answers_every_seed_request_as_graduation_does() {
    // Every request the generator draws, on every pair of the pool's mints: the check
    // accepts exactly what a graduation through the launchpad takes, and refuses the rest
    // with the graduation's own error. `PROPTEST_CASES` sets how many (default 256).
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
                let flipped = if program == TOKEN { TOKEN_2022 } else { TOKEN };
                (
                    mint,
                    if drawn.wrong_program[i] {
                        flipped
                    } else {
                        program
                    },
                )
            });
            let data = match &drawn.data {
                DrawnData::Params(params, recipients) => {
                    let mut params = *params;
                    for (slot, recipient) in recipients.iter().enumerate() {
                        params.recipients[slot] = match recipient {
                            Recipient::None => AnchorKey::default(),
                            Recipient::Wallet => AnchorKey::new_unique(),
                            Recipient::FirstMint => ak(&mints[0].0),
                            Recipient::TaxAmm => ak(&strategy_id()),
                        };
                    }
                    init_data(&params)
                }
                DrawnData::Damaged { cut, extra } => {
                    let mut data = init_data(&valid_params(&Pubkey::new_unique()));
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
            prop_assert_eq!(&check, &seed, "check against graduation for {:?}", drawn);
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
    let mints = [
        (env.create_mint_with_cleared_hook(), TOKEN_2022),
        (env.create_mint(&TOKEN), TOKEN),
    ];
    let params = valid_params(&Pubkey::new_unique());
    let seed = request(&params, AMOUNTS);
    // A launcher may pass extra accounts after the four, which the check ignores, and a
    // launch transaction may mark any of them writable: nothing is written either way.
    let extra = [
        pipeline_client::AccountMeta::new(Pubkey::new_unique(), false),
        pipeline_client::AccountMeta::new_readonly(strategy_id(), false),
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

    // Read-only, as Pipeline's launch curve passes them, it answers the same.
    env.send_meta(&[Env::check_seed_instruction(mints, &seed, &extra)], &[])
        .unwrap();
}
