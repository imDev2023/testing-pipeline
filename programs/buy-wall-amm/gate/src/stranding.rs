//! Test builds that prove the gate catches stranding: copies of the program with the
//! mistakes that strand markets, made by editing a copy of the workspace exactly as a
//! careless change would edit the real one, so the program's own source never carries them.
//!
//! Three layout mistakes must be refused on every fixture, failing on every open market; a
//! payout rule narrowed so one fee slot can no longer be swept, and that slot's wallet
//! refused as unset, must each be refused on every market owed that slot; and a field
//! appended into the reserve, as `docs/spec/pool4-for-solana.md` ("One fixed-size layout")
//! allows, and the designer's wallet set, as the upgrade that sets it will, must each pass on
//! every fixture's markets (the appended field fails only the gate's own contained market,
//! which the containment hook will not bind at layout version 3, `HOOK-59`). Two stake layout mistakes, a stake pool field moved and the stake position
//! resized, must each be refused on every fixture with stakes (`POOL4-68`). Three counting
//! mistakes, Pipeline's fee booked into `fees_collected`, the swap's counters no longer
//! written and a keeper job counting a swap, must each be refused on every fixture, on every
//! market where a swap, or that keeper job, ran (review finding C006 of #374). CI builds them
//! with `buy-wall-gate test-builds` and `tests/stranding.rs` runs the gate on each.
//!
//! The same command builds two broken copies of the containment hook, [`HookTestBuild`], the
//! same way, for the hook's own release gate (`programs/containment-hook/tests/release_gate.rs`,
//! round 2 of #374's hardening): each must be refused on the gate's own fresh markets whatever
//! the cluster holds.

use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TestBuild {
    /// `wall_sol_placed` moved up before `sqrt_price`, shifting the pricing fields.
    MovedField,
    /// The market state type renamed with its discriminator left to Anchor, which derives it
    /// from the new name (what `POOL4-21` rules out).
    RenamedType,
    /// The account made 8 bytes larger, the reserve grown to match.
    Resized,
    /// A field appended into the reserve, zero meaning the old behaviour, as layout version 3
    /// beside versions 1 and 2, written for a market created through the router. It strands no market, but the containment hook refuses to bind a
    /// market state at a layout version it was not reviewed against (`HOOK-59`), so the gate's
    /// own contained market fails: such a build waits for the hook.
    AppendedField,
    /// `Owed::sweep` made to refuse slot 2, the suite's fees: the layout and the trades stay
    /// sound, but that ledger is stranded on every market owed it, and the gate's own tree,
    /// built with the same edit, would no longer call that job due.
    NarrowedSweep,
    /// `FeeSlot::wallet` made to refuse slot 2 as unset, as if `SUITE_TREASURY` were the
    /// default key until a treasury is chosen: the ledger is stranded the same way, and a
    /// gate built from the same tree would take no wallet for that slot from it (review
    /// finding R2G-03), so the gate asks each build for its wallets instead.
    RefusedWallet,
    /// `DESIGNER_RECIPIENT` set to a key nobody holds, as the upgrade that sets it before the
    /// program is frozen will: it must pass, and as the deployed build it pays a slot this
    /// tree has no wallet for, so a candidate that unsets it again must be refused.
    DesignerSet,
    /// The stake pool's `stream_unreleased` moved up before `staked`, swapping the two.
    MovedStakeField,
    /// The stake position made 8 bytes larger, its reserve grown to match.
    ResizedPosition,
    /// The seed's rule on transfer hooks put back as release 0.2.1 had it before #316: every
    /// live hook refused, the containment hook with the mint's unlock PDA too (`POOL4-48` as it
    /// was), so a contained token's market can no longer be seeded.
    RefusesContainedSeed,
    /// `Counters::after` books Pipeline's fee into `fees_collected` beside the market's own,
    /// as a careless reading of "fees" would: the quotes and the trades stay the same, but a
    /// contained token's home market would reach its unlock goal early (review finding C006
    /// of #374).
    CountsPipelinesFee,
    /// The swap no longer writes its counters: `fees_collected` and `swap_count` stand still,
    /// so a contained token's home market could unlock only at its deadline (C006).
    StopsCounting,
    /// `settle` and `stream_rewards` count a swap each time they run: a counter moved by a
    /// step that is not a swap (C006).
    CountsKeeperJobs,
    /// `pipeline_quote` answers one unit less than the swap delivers, so every swap lands but
    /// receives other than its quote: the gate fails the swap steps, and the counter rule must
    /// still judge each as a swap that landed, never as one that moved the counters without
    /// one (code review of #374).
    QuoteShort,
}

impl TestBuild {
    pub const ALL: [TestBuild; 14] = [
        TestBuild::MovedField,
        TestBuild::RenamedType,
        TestBuild::Resized,
        TestBuild::AppendedField,
        TestBuild::NarrowedSweep,
        TestBuild::RefusedWallet,
        TestBuild::DesignerSet,
        TestBuild::MovedStakeField,
        TestBuild::ResizedPosition,
        TestBuild::RefusesContainedSeed,
        TestBuild::CountsPipelinesFee,
        TestBuild::StopsCounting,
        TestBuild::CountsKeeperJobs,
        TestBuild::QuoteShort,
    ];

    pub fn name(self) -> &'static str {
        match self {
            TestBuild::MovedField => "moved-field",
            TestBuild::RenamedType => "renamed-type",
            TestBuild::Resized => "resized",
            TestBuild::AppendedField => "appended-field",
            TestBuild::NarrowedSweep => "narrowed-sweep",
            TestBuild::RefusedWallet => "refused-wallet",
            TestBuild::DesignerSet => "designer-set",
            TestBuild::MovedStakeField => "moved-stake-field",
            TestBuild::ResizedPosition => "resized-position",
            TestBuild::RefusesContainedSeed => "refuses-contained-seed",
            TestBuild::CountsPipelinesFee => "counts-pipelines-fee",
            TestBuild::StopsCounting => "stops-counting",
            TestBuild::CountsKeeperJobs => "counts-keeper-jobs",
            TestBuild::QuoteShort => "quote-short",
        }
    }

    /// Whether the gate must pass it on every fixture.
    pub fn must_pass(self) -> bool {
        matches!(self, TestBuild::AppendedField | TestBuild::DesignerSet)
    }

    /// Whether it breaks a stake layout, which strands every stake pool or position but no
    /// market.
    pub fn breaks_stakes(self) -> bool {
        matches!(
            self,
            TestBuild::MovedStakeField | TestBuild::ResizedPosition
        )
    }

    /// Whether it refuses a contained token's seed, which strands every contained market
    /// waiting for its seed and the gate's own contained market, and nothing else.
    pub fn refuses_contained_seed(self) -> bool {
        self == TestBuild::RefusesContainedSeed
    }

    /// Whether it changes what the swap counters count, or who moves them, which the gate's
    /// absolute rule on the counters refuses on every market where a swap or a keeper job
    /// that moves them ran (C006).
    pub fn miscounts(self) -> bool {
        matches!(
            self,
            TestBuild::CountsPipelinesFee | TestBuild::StopsCounting | TestBuild::CountsKeeperJobs
        )
    }

    /// Whether its quotes differ from what its swaps deliver, which the gate refuses on its
    /// swap steps while the counter rule still counts each landed swap as a swap.
    pub fn misquotes(self) -> bool {
        self == TestBuild::QuoteShort
    }

    /// Whether it breaks the market state's layout, which strands every open market.
    pub fn breaks_the_layout(self) -> bool {
        matches!(
            self,
            TestBuild::MovedField | TestBuild::RenamedType | TestBuild::Resized
        )
    }

    /// Edits the program's source, given as `(path under src/, text)` pairs.
    pub fn edit(self, sources: &mut Sources) -> Result<(), String> {
        match self {
            TestBuild::MovedField => {
                let state = sources.get("state.rs")?;
                let state = replace_once(state, "    pub wall_sol_placed: [u8; 8],\n", "")?;
                let state = replace_once(
                    &state,
                    "    pub sqrt_price: [u8; 16],\n",
                    "    pub wall_sol_placed: [u8; 8],\n    pub sqrt_price: [u8; 16],\n",
                )?;
                sources.set("state.rs", state);
            }
            TestBuild::RenamedType => {
                let state = replace_once(
                    sources.get("state.rs")?,
                    "#[account(zero_copy, discriminator = MARKET_STATE_DISCRIMINATOR)]",
                    "#[account(zero_copy)]",
                )?;
                sources.set("state.rs", state);
                for (_, text) in sources.files.iter_mut() {
                    *text = rename_identifier(text, "MarketState", "BuyWallMarket");
                }
            }
            TestBuild::Resized => {
                let config = edit_constant(sources.get("config.rs")?, "MARKET_STATE_SIZE", 8)?;
                sources.set("config.rs", config);
                let state = edit_constant(sources.get("state.rs")?, "RESERVE_LEN", 8)?;
                sources.set("state.rs", state);
            }
            TestBuild::AppendedField => {
                let state = sources.get("state.rs")?;
                let state = replace_once(
                    state,
                    "    pub reserve: [u8; RESERVE_LEN],\n",
                    "    pub appended: [u8; 8],\n    pub reserve: [u8; RESERVE_LEN],\n",
                )?;
                let state = edit_constant(&state, "RESERVE_LEN", -8)?;
                // A router-created market is written at the new version 3, and every
                // version deployed before stays readable.
                let state = replace_once(
                    &state,
                    "pub const ROUTER_MARKET_LAYOUT_VERSION: u8 = 1;",
                    "pub const ROUTER_MARKET_LAYOUT_VERSION: u8 = 3;",
                )?;
                let state = replace_once(
                    &state,
                    "pub const DEPLOYED_LAYOUT_VERSIONS: &[u8] = &[\n    ROUTER_MARKET_LAYOUT_VERSION,",
                    "pub const DEPLOYED_LAYOUT_VERSIONS: &[u8] = &[\n    1,\n    ROUTER_MARKET_LAYOUT_VERSION,",
                )?;
                sources.set("state.rs", state);
            }
            TestBuild::NarrowedSweep => {
                let payouts = replace_once(
                    sources.get("payouts.rs")?,
                    "        let slot = FeeSlot::try_from(slot)?;\n",
                    "        let slot = FeeSlot::try_from(slot)?;\n        if slot == FeeSlot::Suite {\n            return Err(Refusal::BadSlot);\n        }\n",
                )?;
                sources.set("payouts.rs", payouts);
            }
            TestBuild::RefusedWallet => {
                let payouts = replace_once(
                    sources.get("payouts.rs")?,
                    "            FeeSlot::Suite => SUITE_TREASURY,\n",
                    // The treasury stays referenced, so the edited copy builds without an
                    // unused-import warning.
                    "            FeeSlot::Suite => {\n                let _ = SUITE_TREASURY;\n                Pubkey::default()\n            }\n",
                )?;
                sources.set("payouts.rs", payouts);
            }
            TestBuild::DesignerSet => {
                let config = replace_once(
                    sources.get("config.rs")?,
                    "DESIGNER_RECIPIENT: Pubkey = Pubkey::new_from_array([0; 32]);",
                    "DESIGNER_RECIPIENT: Pubkey = Pubkey::new_from_array([7; 32]);",
                )?;
                sources.set("config.rs", config);
            }
            TestBuild::MovedStakeField => {
                let state = replace_once(
                    sources.get("stake_state.rs")?,
                    "    /// 107: u64\n    pub staked: [u8; 8],\n    /// 115: u64\n    pub stream_unreleased: [u8; 8],\n",
                    "    /// 107: u64\n    pub stream_unreleased: [u8; 8],\n    /// 115: u64\n    pub staked: [u8; 8],\n",
                )?;
                sources.set("stake_state.rs", state);
            }
            TestBuild::ResizedPosition => {
                let config = edit_constant(sources.get("config.rs")?, "STAKE_POSITION_SIZE", 8)?;
                sources.set("config.rs", config);
                let state = edit_constant(
                    sources.get("stake_state.rs")?,
                    "STAKE_POSITION_RESERVE_LEN",
                    8,
                )?;
                sources.set("stake_state.rs", state);
            }
            TestBuild::RefusesContainedSeed => {
                let seed = replace_once(
                    sources.get("instructions/seed.rs")?,
                    "    tax_amm::mint_levers::check_transfer_hook(mint, data)\n        .map_err(|_| StrategyError::TransferHookLive)\n",
                    "    let _ = mint;\n    match mint_rules::find_extension(data, mint_rules::extension::TRANSFER_HOOK) {\n        Some(hook) if hook.iter().any(|&byte| byte != 0) => Err(StrategyError::TransferHookLive),\n        _ => Ok(()),\n    }\n",
                )?;
                sources.set("instructions/seed.rs", seed);
            }
            TestBuild::CountsPipelinesFee => {
                let books = replace_once(
                    sources.get("books.rs")?,
                    "            fees_collected: self.fees_collected.checked_add(priced.fee as u128)?,\n",
                    "            fees_collected: self.fees_collected.checked_add(\n                priced.fee as u128\n                    + pipeline_strategy_interface::fees::pipeline_fee(match priced.side {\n                        Side::Buy => priced.amount_in,\n                        Side::Sell => priced.amount_out,\n                    }) as u128,\n            )?,\n",
                )?;
                sources.set("books.rs", books);
            }
            TestBuild::StopsCounting => {
                let swap = replace_once(
                    sources.get("instructions/swap.rs")?,
                    "    state\n        .set_counters(&settled.counters)\n        .ok_or(StrategyError::Overflow)?;\n",
                    "    let _ = (&mut state, &settled.counters);\n",
                )?;
                sources.set("instructions/swap.rs", swap);
            }
            TestBuild::CountsKeeperJobs => {
                for path in ["instructions/settle.rs", "instructions/stream_rewards.rs"] {
                    let job = replace_once(
                        sources.get(path)?,
                        "    accounts.market_state.load_mut()?.set_owed(&owed);\n",
                        "    {\n        let mut state = accounts.market_state.load_mut()?;\n        state.set_owed(&owed);\n        let swaps = state.swap_count();\n        state.set_swap_count(swaps.wrapping_add(1));\n    }\n",
                    )?;
                    sources.set(path, job);
                }
            }
            TestBuild::QuoteShort => {
                let quote = replace_once(
                    sources.get("instructions/read_trade.rs")?,
                    "        amount_out: priced.amount_out,\n    };\n    set_return_data(&crate::borsh_encode(&quote)?);",
                    "        amount_out: priced.amount_out.saturating_sub(1),\n    };\n    set_return_data(&crate::borsh_encode(&quote)?);",
                )?;
                sources.set("instructions/read_trade.rs", quote);
            }
        }
        Ok(())
    }
}

/// The program's `.rs` files under `src/`, by path relative to it.
pub struct Sources {
    pub files: Vec<(String, String)>,
}

impl Sources {
    pub fn read(src: &Path) -> Result<Self, String> {
        let mut files = vec![];
        collect(src, src, &mut files)?;
        files.sort();
        Ok(Sources { files })
    }

    pub fn get(&self, path: &str) -> Result<&str, String> {
        self.files
            .iter()
            .find(|(p, _)| p == path)
            .map(|(_, text)| text.as_str())
            .ok_or_else(|| format!("src/{path} is missing"))
    }

    fn set(&mut self, path: &str, text: String) {
        if let Some(file) = self.files.iter_mut().find(|(p, _)| p == path) {
            file.1 = text;
        }
    }

    pub fn write(&self, src: &Path) -> Result<(), String> {
        for (path, text) in &self.files {
            let file = src.join(path);
            if let Some(dir) = file.parent() {
                std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
            }
            std::fs::write(&file, text).map_err(|e| format!("src/{path}: {e}"))?;
        }
        Ok(())
    }
}

fn collect(root: &Path, dir: &Path, files: &mut Vec<(String, String)>) -> Result<(), String> {
    for entry in std::fs::read_dir(dir).map_err(|e| format!("{}: {e}", dir.display()))? {
        let path = entry.map_err(|e| e.to_string())?.path();
        if path.is_dir() {
            collect(root, &path, files)?;
        } else if path.extension().is_some_and(|e| e == "rs") {
            let text =
                std::fs::read_to_string(&path).map_err(|e| format!("{}: {e}", path.display()))?;
            let relative = path.strip_prefix(root).map_err(|e| e.to_string())?;
            files.push((relative.to_string_lossy().into_owned(), text));
        }
    }
    Ok(())
}

/// `text` with `from` replaced by `to`, which must occur exactly once, so an edit that no
/// longer fits the source fails loudly rather than building something else.
fn replace_once(text: &str, from: &str, to: &str) -> Result<String, String> {
    match text.matches(from).count() {
        1 => Ok(text.replacen(from, to, 1)),
        n => Err(format!(
            "expected {from:?} once in the source, found it {n} times"
        )),
    }
}

/// `text` with the `usize` constant `name`'s value (written with optional `_` separators)
/// moved by `delta`.
fn edit_constant(text: &str, name: &str, delta: i64) -> Result<String, String> {
    let prefix = &format!("pub const {name}: usize = ");
    let start = match text.matches(prefix).count() {
        1 => text
            .find(prefix)
            .map(|i| i + prefix.len())
            .unwrap_or_default(),
        n => {
            return Err(format!(
                "expected {prefix:?} once in the source, found it {n} times"
            ))
        }
    };
    let digits: String = text[start..]
        .chars()
        .take_while(|c| c.is_ascii_digit() || *c == '_')
        .collect();
    let value: i64 = digits
        .replace('_', "")
        .parse()
        .map_err(|_| format!("no number after {prefix:?}"))?;
    Ok(format!(
        "{}{}{}",
        &text[..start],
        value + delta,
        &text[start + digits.len()..]
    ))
}

/// `text` with every whole identifier `from` renamed to `to`.
fn rename_identifier(text: &str, from: &str, to: &str) -> String {
    let is_ident = |c: char| c.is_alphanumeric() || c == '_';
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(i) = rest.find(from) {
        let before = rest[..i].chars().next_back();
        let after = rest[i + from.len()..].chars().next();
        out.push_str(&rest[..i]);
        if before.is_some_and(is_ident) || after.is_some_and(is_ident) {
            out.push_str(from);
        } else {
            out.push_str(to);
        }
        rest = &rest[i + from.len()..];
    }
    out.push_str(rest);
    out
}

/// Where the test build `build` is written under `out`.
pub fn path(out: &Path, build: TestBuild) -> PathBuf {
    out.join(build.name()).join("buy_wall_amm.so")
}

/// Broken copies of the containment hook, which its release gate must refuse on its own
/// fresh markets however hostile the configs the cluster holds (review finding R2G-04 of
/// #374).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HookTestBuild {
    /// `Execute` no longer refuses a transfer neither from nor to the home market: a
    /// wallet-to-wallet transfer passes.
    LetsTransfersThrough,
    /// `Execute` no longer checks that a destination outside the home market cannot change
    /// its owner (H001): a buy into a keypair account without `ImmutableOwner` passes.
    SkipsImmutableOwner,
}

impl HookTestBuild {
    pub const ALL: [HookTestBuild; 2] = [
        HookTestBuild::LetsTransfersThrough,
        HookTestBuild::SkipsImmutableOwner,
    ];

    pub fn name(self) -> &'static str {
        match self {
            HookTestBuild::LetsTransfersThrough => "hook-lets-transfers-through",
            HookTestBuild::SkipsImmutableOwner => "hook-skips-immutable-owner",
        }
    }

    /// Edits the hook's source, given as `(path under src/, text)` pairs.
    pub fn edit(self, sources: &mut Sources) -> Result<(), String> {
        let execute = sources.get("instructions/execute.rs")?;
        let execute = match self {
            HookTestBuild::LetsTransfersThrough => replace_once(
                execute,
                "        allowed.contains(accounts.source.key) || into_the_market,\n",
                "        allowed.contains(accounts.source.key) || into_the_market || mint != accounts.source.key,\n",
            )?,
            HookTestBuild::SkipsImmutableOwner => replace_once(
                execute,
                "        into_the_market || token_account::owner_is_immutable(&accounts.destination, mint),\n",
                "        into_the_market\n            || token_account::owner_is_immutable(&accounts.destination, mint)\n            || mint != accounts.destination.key,\n",
            )?,
        };
        sources.set("instructions/execute.rs", execute);
        Ok(())
    }
}

/// Where the hook test build `build` is written under `out`.
pub fn hook_path(out: &Path, build: HookTestBuild) -> PathBuf {
    out.join(build.name()).join("containment_hook.so")
}

/// Builds every test build into `out/<name>/buy_wall_amm.so`, then every hook test build
/// into `out/<name>/containment_hook.so`, each from a copy of the workspace at `workspace`
/// (`programs/`) with the edit applied, by its own manifest as the real program is built.
///
/// Every build uses one copy, at `out/workspace`, and a target directory of its own,
/// `out/target`, never the workspace's: cargo fingerprints a workspace member by its path
/// within the workspace, so a copy built in the workspace's target directory would pass for
/// the real program there, and the next real build could find it fresh and ship a test
/// build. Each build rewrites every source file of the copy, so cargo rebuilds the program,
/// and the builds are checked to differ from one another and from the real build.
pub fn build_all(workspace: &Path, out: &Path) -> Result<(), String> {
    std::fs::create_dir_all(out).map_err(|e| format!("{}: {e}", out.display()))?;
    let out = out
        .canonicalize()
        .map_err(|e| format!("{}: {e}", out.display()))?;
    let out = out.as_path();
    let copy = out.join("workspace");
    // A fresh copy each run, so nothing deleted from the workspace lives on in it.
    if copy.exists() {
        std::fs::remove_dir_all(&copy).map_err(|e| format!("{}: {e}", copy.display()))?;
    }
    copy_tree(workspace, &copy, out)?;
    let real = Sources::read(&workspace.join("buy-wall-amm/src"))?;
    let src = copy.join("buy-wall-amm/src");
    let mut hashes: Vec<(String, String)> = vec![];
    if let Ok(elf) = std::fs::read(crate::programs::current_build_path()) {
        hashes.push((
            "the real build".into(),
            pipeline_check::executable_sha256(&elf).0,
        ));
    }
    for build in TestBuild::ALL {
        let mut sources = Sources {
            files: real.files.clone(),
        };
        build
            .edit(&mut sources)
            .map_err(|e| format!("{}: {e}", build.name()))?;
        if src.exists() {
            std::fs::remove_dir_all(&src).map_err(|e| format!("{}: {e}", src.display()))?;
        }
        sources.write(&src)?;
        let target = out.join(build.name());
        std::fs::create_dir_all(&target).map_err(|e| e.to_string())?;
        eprintln!("== the {} test build", build.name());
        let status = Command::new("cargo")
            .arg("build-sbf")
            .arg("--manifest-path")
            .arg(copy.join("buy-wall-amm/Cargo.toml"))
            .arg("--sbf-out-dir")
            .arg(&target)
            .env("CARGO_TARGET_DIR", out.join("target"))
            .status()
            .map_err(|e| format!("cannot run cargo build-sbf: {e}"))?;
        if !status.success() {
            return Err(format!("the {} test build did not build", build.name()));
        }
        let elf = std::fs::read(path(out, build)).map_err(|e| format!("{}: {e}", build.name()))?;
        let hash = pipeline_check::executable_sha256(&elf).0;
        if let Some((same, _)) = hashes.iter().find(|(_, h)| *h == hash) {
            return Err(format!(
                "the {} test build came out identical to {same}",
                build.name()
            ));
        }
        hashes.push((format!("the {} test build", build.name()), hash));
    }

    // The hook's test builds, beside the buy wall AMM's real source again.
    if src.exists() {
        std::fs::remove_dir_all(&src).map_err(|e| format!("{}: {e}", src.display()))?;
    }
    real.write(&src)?;
    let real_hook = Sources::read(&workspace.join("containment-hook/src"))?;
    let hook_src = copy.join("containment-hook/src");
    let mut hook_hashes: Vec<(String, String)> = vec![];
    if let Ok(elf) = std::fs::read(crate::programs::containment_hook_build_path()) {
        hook_hashes.push((
            "the real build of the hook".into(),
            pipeline_check::executable_sha256(&elf).0,
        ));
    }
    for build in HookTestBuild::ALL {
        let mut sources = Sources {
            files: real_hook.files.clone(),
        };
        build
            .edit(&mut sources)
            .map_err(|e| format!("{}: {e}", build.name()))?;
        if hook_src.exists() {
            std::fs::remove_dir_all(&hook_src)
                .map_err(|e| format!("{}: {e}", hook_src.display()))?;
        }
        sources.write(&hook_src)?;
        let target = out.join(build.name());
        std::fs::create_dir_all(&target).map_err(|e| e.to_string())?;
        eprintln!("== the {} test build", build.name());
        let status = Command::new("cargo")
            .arg("build-sbf")
            .arg("--manifest-path")
            .arg(copy.join("containment-hook/Cargo.toml"))
            .arg("--sbf-out-dir")
            .arg(&target)
            .env("CARGO_TARGET_DIR", out.join("target"))
            .status()
            .map_err(|e| format!("cannot run cargo build-sbf: {e}"))?;
        if !status.success() {
            return Err(format!("the {} test build did not build", build.name()));
        }
        let elf =
            std::fs::read(hook_path(out, build)).map_err(|e| format!("{}: {e}", build.name()))?;
        let hash = pipeline_check::executable_sha256(&elf).0;
        if let Some((same, _)) = hook_hashes.iter().find(|(_, h)| *h == hash) {
            return Err(format!(
                "the {} test build came out identical to {same}",
                build.name()
            ));
        }
        hook_hashes.push((format!("the {} test build", build.name()), hash));
    }
    Ok(())
}

/// Copies the workspace's sources, leaving out build outputs, installed packages and `skip`
/// (the test builds' own folder, wherever it is), each file written anew so its time is
/// now and cargo never takes it for an older build's.
fn copy_tree(from: &Path, to: &Path, skip: &Path) -> Result<(), String> {
    std::fs::create_dir_all(to).map_err(|e| format!("{}: {e}", to.display()))?;
    for entry in std::fs::read_dir(from).map_err(|e| format!("{}: {e}", from.display()))? {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name();
        let path = entry.path();
        if name == "target"
            || name == "node_modules"
            || name.to_string_lossy().starts_with('.')
            || path.canonicalize().is_ok_and(|p| p == skip)
        {
            continue;
        }
        if path.is_dir() {
            copy_tree(&path, &to.join(&name), skip)?;
        } else {
            let bytes = std::fs::read(&path).map_err(|e| format!("{}: {e}", path.display()))?;
            std::fs::write(to.join(&name), bytes)
                .map_err(|e| format!("{}: {e}", path.display()))?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sources() -> Sources {
        Sources::read(&crate::programs::crate_dir().join("../src")).unwrap()
    }

    #[test]
    fn every_hook_edit_fits_the_hooks_source_as_it_is() {
        let hook = || {
            Sources::read(&crate::programs::crate_dir().join("../../containment-hook/src")).unwrap()
        };
        for build in HookTestBuild::ALL {
            let mut edited = hook();
            build
                .edit(&mut edited)
                .unwrap_or_else(|e| panic!("{}: {e}", build.name()));
            assert_ne!(
                edited.files,
                hook().files,
                "{} changed nothing",
                build.name()
            );
        }
    }

    #[test]
    fn every_edit_fits_the_programs_source_as_it_is() {
        for build in TestBuild::ALL {
            let mut edited = sources();
            build
                .edit(&mut edited)
                .unwrap_or_else(|e| panic!("{}: {e}", build.name()));
            assert_ne!(
                edited.files,
                sources().files,
                "{} changed nothing",
                build.name()
            );
        }
    }

    #[test]
    fn the_rename_renames_whole_identifiers_only() {
        assert_eq!(
            rename_identifier(
                "MarketState, MarketStateX, &MarketState>",
                "MarketState",
                "B"
            ),
            "B, MarketStateX, &B>"
        );
    }

    #[test]
    fn numbers_move_with_their_separators_dropped() {
        assert_eq!(
            edit_constant("pub const A: usize = 1_024;", "A", 8).unwrap(),
            "pub const A: usize = 1032;"
        );
        assert!(edit_constant("pub const B: usize = 3;", "A", 8).is_err());
    }
}
