# Toolchain

What this project builds, tests and runs Pipeline with, and the steps that work.
Verified on 2026-11-09 against Pipeline commit `a2d5bfb`, and on 2026-11-10 against `5ad130d` (its newest), on the owner's Mac (iMac Pro, Intel Xeon W-2150B, x86_64, 10 cores, 32 GB, macOS 15.7.3), from [Run Pipeline on this Mac and on devnet](https://github.com/imDev2023/testing-pipeline/issues/2).
Build tickets start here.

## Versions

| Tool | Version | Where it lives | Why |
| --- | --- | --- | --- |
| Rust (host) | 1.97.1 | rustup toolchain `1.97.1` | Pipeline's `rust-toolchain.toml` selects it |
| cargo-build-sbf | 4.6.0 | `~/.local/share/testing-pipeline/toolchain/cargo-build-sbf-4.6.0/bin` | sBPF v3 output; Pipeline's CI pins it |
| Platform tools | v1.57 on Intel macOS, v1.58 elsewhere (rustc 1.95.0, clang 22.1.2) | `~/.cache/solana/v1.57` | v1.58, 4.6.0's default and Pipeline's pin, ships no Intel macOS build |
| Agave CLI | 4.4.1 | `~/.local/share/testing-pipeline/toolchain/agave-v4.4.1/bin` | `solana-test-validator` for local runs; Pipeline's docs name 4.4 |
| Node | 24.4.1 (nvm) | `~/.nvm/versions/node/v24.4.1` | Node 26 breaks WebSocket confirmations on public devnet (see Known problems) |
| TypeScript SDK | `@solana/kit` 8.6.0, `@solana-program/token` 0.18.0, `@solana-program/system` 0.16.0, TypeScript 7.0.2 | each package's `node_modules` | from Pipeline's lockfiles |
| LiteSVM | 0.18.2 | Cargo | pinned by `pipeline-quoter` |
| Kani | 0.67.0, with its nightly Rust (`nightly-2025-11-21`) | `~/.local/share/testing-pipeline/toolchain/kani-0.67.0/bin`, `~/.kani/kani-0.67.0` | the bar's maths proofs; Pipeline's CI pins it |
| pnpm | 11.0.8 | Node 24's global packages | the repo's TypeScript workspace (`packageManager` in `package.json`) |
| solana-verify | 0.5.2 | `~/.local/share/testing-pipeline/toolchain/solana-verify-0.5.2/bin` | Docker verified builds for devnet deploys; the bar asks 0.5.2 or later, and the machine's own is 0.4.9 |
| Z3 | `z3-solver` 5.4.1.0 (Python) | a virtualenv of your choosing | the maths proofs Kani cannot finish (`programs/*/proofs/*_z3.py`) |

The machine's own defaults stay as they were, because the owner's other projects use them:

- Solana CLI 2.2.20 through agave-install's `active_release`, with its cargo-build-sbf 2.2.20 and platform tools v1.48 linked as the rustup toolchain `solana`.
- Default Node 26.9.0 (`~/.local/bin/node`) and default Rust `stable` 1.88.0.

## Install

```sh
bash scripts/install-toolchain.sh      # once per machine; safe to run again
source scripts/toolchain-env.sh        # in every shell (and every agent Bash call) that needs it
```

The install script takes the parts to install, `solana`, `kani` and `verify`, and installs the first two when given none; CI installs each part in the job that needs it, and never `verify`, solana-verify for devnet deploys ("Deploy to devnet").

The install script puts Rust 1.97.1, cargo-build-sbf 4.6.0, the platform tools and the Agave 4.4.1 release side by side under `~/.local/share/testing-pipeline/toolchain` (override with `TESTING_PIPELINE_TOOLCHAIN`).
It checks the Agave tarball against the SHA-256 digest GitHub publishes for the release asset.
The env file puts those first on `PATH` for the current shell only, sets `SBF_TOOLS_VERSION` for this host, and puts Node 24 first when nvm has it.
On Intel macOS it also puts a small `cargo-build-sbf` wrapper first (`~/.local/share/testing-pipeline/toolchain/shims`, written by the install script) that adds `--tools-version v1.57` unless the caller passes one.
cargo-build-sbf takes the platform tools version only from that flag or from `[workspace.metadata.solana] tools-version` in the workspace's `Cargo.toml`, which Pipeline pins to v1.58 since `5ad130d`, and Pipeline's own scripts and strategy template call a bare `cargo build-sbf`; without the wrapper they would ask for v1.58, which cannot be installed on this Mac.
The explicit flag wins over the workspace pin: every build at `5ad130d` went through the wrapper on v1.57.
Kani's own files go to `~/.kani/kani-0.67.0`, and its first-time setup adds the nightly Rust it compiles with as a rustup toolchain of its own; neither changes a default.
Kani 0.67.0 has an Intel macOS build, so the proofs run on the owner's Mac as well as in CI: installed there on 2026-11-10.
That setup failed once on this network (a GitHub download timed out, and rustup's self-update check after it), leaving `~/.kani/kani-0.67.0` without its toolchain link; the install script now checks for a working Kani compiler rather than the folder, and running it again finished the setup.
The setup also let rustup update itself, as rustup does by default; no default toolchain changed.

After the owner ran the script on 2026-11-10, `solana --version` outside the env file still printed 2.2.20, agave-install's `active_release` still pointed at 2.2.20, and rustup still had both the `solana` and `1.95.0-sbpf-solana-v1.57` links.

Two commands from Pipeline's own docs would change every project on the machine, so never run them as written:

- `cargo install cargo-build-sbf --version 4.6.0 --locked` without `--root` puts it in `~/.cargo/bin`, which cargo searches before `PATH`, so every project's `cargo build-sbf` would become 4.6.0.
- `sh -c "$(curl -sSfL https://release.anza.xyz/v4.4.1/install)"` (in Pipeline's `docs/DEVNET.md`) switches agave-install's `active_release`, and with it the `solana` every project uses.

### How the two cargo-build-sbf versions share rustup

On its first run cargo-build-sbf 4.6.0 uninstalls rustup's `solana` toolchain link and links its own, `1.95.0-sbpf-solana-v1.57`.
cargo-build-sbf 2.2.20 only looks at toolchains whose name starts with `solana` and relinks its own when it is missing, and 4.6.0 stops at its own link (which rustup lists first), so after the first run the two leave each other alone.
The install script restores the `solana` link anyway.
Checked by building a small program with 2.2.20, then 4.6.0, then listing the links: both builds passed and both links stayed.

## Our on-chain programs

Set up by [Tax AMM: Pipeline's strategy template in our repo, with CI and a local demo run](https://github.com/imDev2023/testing-pipeline/issues/58) on 2026-11-10; every later on-chain ticket builds inside this layout and uses these fixtures, this CI and this local demo run.

### Layout

- `programs/` is the on-chain workspace, laid out as Pipeline lays out its own and licensed Apache-2.0 (`programs/LICENSE`, [ADR 0002](adr/0002-on-chain-source-public-under-apache-2.md)).
  Its `Cargo.toml` holds every pin the bar asks for, in one place: Anchor `=1.2.2`, Pipeline's crates by `rev = "b1e6b6b"` (Pipeline 0.4.0, since 2026-11-27; `48a6b5f` from 2026-11-22, `3fd85ce` from 2026-11-19 and `5ad130d` before, "Pipeline 0.2", "Pipeline 0.3" and "Pipeline 0.4"), the release profile (`overflow-checks`, fat LTO, one codegen unit), `[workspace.metadata.solana] tools-version = "v1.58"` and `[workspace.metadata.cli] solana = "4.3.0"` for `solana-verify`; `rust-toolchain.toml` selects Rust 1.97.1, and `Cargo.lock` is committed.
- `programs/tax-amm` is the tax AMM (crate `tax-amm`), generated by Pipeline's `scripts/new-strategy.sh` from a scratchpad clone at `5ad130d` and owned here from then on: the program in `src/` (`pricing.rs` is the one pricing function; `config.rs` holds the build-time values, the `security.txt` among them), its LiteSVM tests in `tests/` (the invariant fuzzer in `tests/fuzz.rs`, on the harness in `tests/common/fuzz/`, and the compute ceilings in `tests/common/ceilings.rs`), `metadata.json`, and the demo script in `scripts/`.
  Its Anchor IDL is committed in `idl/` and built by `scripts/build-idl.sh` (`pnpm idl`, with anchor-cli 1.2 from avm; `Anchor.toml` exists only for that), and its TypeScript client in `scripts/client/` is generated from the IDL with Codama (`pnpm client`); since [Tax AMM: create a tax market](https://github.com/imDev2023/testing-pipeline/issues/59) on 2026-11-12, tests fail when the IDL disagrees with the program and `pnpm typecheck` when the client disagrees with the IDL.
  Its program id is `J4sA9oSJKgJukRid3ZzuYppHtUT8gu1psW57J9xonW9t`, deployed on devnet since 2026-11-20 by [its devnet ticket](https://github.com/imDev2023/testing-pipeline/issues/66) from `274038e`, registered with the router, its deploy recorded in `deployments/devnet.json` and its demo market `C5bB3UT6vFGWCqaguWnnhCR9cqn75XYM2PfQqRGR7X3w`, with every signature, in `deployments/devnet-demo-tax-amm.json`; a redeploy repeats all three steps of "Deploy to devnet": `scripts/deploy-devnet.sh tax-amm` from a clean checkout of `main` upgrades it and records the new commit, then the report and the metadata are taken and pinned again and `--register-only` points the router at them.
- `programs/containment-hook` is the containment hook (crate `containment-hook`), a Token-2022 transfer hook started from Pipeline's `test-hook` by [Containment hook: bind a token to its home market](https://github.com/imDev2023/testing-pipeline/issues/68) on 2026-11-12: the program in `src/` (`config.rs` holds its build-time values and its `security.txt`, `terms.rs` the deadline rule and the unlock rule with their Proptest and Kani proofs), its LiteSVM tests in `tests/`, which share the tax AMM's test support (`tax-amm/tests/common`; the invariant fuzzer in `tests/fuzz.rs` on `tests/support/fuzz.rs`, and the compute ceilings in `tests/support/ceilings.rs`), its IDL in `idl/`, and in `scripts/` its Codama client, `launch.ts`, the launch script, and `contained.ts`, which acts on contained tokens already on a cluster (`list` every hook config, `trade` one through its home market, `unlock` one once due; its header says how), both on `chain.ts`, what they share for talking to a cluster.
  It depends on the tax AMM's crate (with `no-entrypoint`) for the tax AMM's program id and market state offsets, so neither is written twice.
  Its program id is `aueUqJKZDZmb2vX3rJEn3ZfYQpx6DTxtfSWMccXdkjv`; nothing of it is deployed on devnet before [its devnet ticket](https://github.com/imDev2023/testing-pipeline/issues/73).
  Its tests that need a second strategy load Pipeline's `test-strategy-cp`, so `scripts/fetch-pipeline.sh programs` comes before `cargo test`.
  Its release gate's tests also load the buy wall release gate's `refuses-contained-seed` test build and two broken hook builds the same command makes (`hook-lets-transfers-through`, `hook-skips-immutable-owner`), so `cargo run -p buy-wall-gate -- test-builds` comes before `cargo test -p containment-hook` too (#374).
- `programs/mint-rules` is a library crate, not a program: the mint extension allowlist and its check, which the programs depend on ([`tax-amm.md`](spec/tax-amm.md), "Where its policy values live").
  The scripts that build, deploy or load programs take only the workspace members that build a `cdylib` (`scripts/workspace-programs.py`).
- `programs/buy-wall-amm` is the buy wall AMM (crate `buy-wall-amm`), generated the same way by `scripts/new-strategy.sh` from a scratchpad clone at `5ad130d` by [Buy wall AMM: a market opens](https://github.com/imDev2023/testing-pipeline/issues/47) and owned here: the program in `src/` (the market state's fixed layout in `state.rs`, the seed's maths in `opening.rs`, the build-time values and the `security.txt` in `config.rs`), its LiteSVM tests and invariant fuzzer in `tests/`, its Z3 proofs in `proofs/`, `metadata.json`, and the demo script in `scripts/`.
  Its IDL (`idl/`) and generated client (`scripts/client/`) are built as the tax AMM's are (`pnpm idl`, `pnpm client`), and `tests/idl.rs` also checks the IDL's market state against the spec's byte offset table.
  Its program id is `BmXEmoN2PubGxDFae8BzxKZv4ZPaXULWYVGGLHsZg4V6`; nothing of it is deployed or registered on devnet before [its devnet ticket](https://github.com/imDev2023/testing-pipeline/issues/56).
- `programs/lending-amm` is the lending AMM (crate `lending-amm`), generated the same way by [Lending AMM: markets that trade from their own vaults](https://github.com/imDev2023/testing-pipeline/issues/78) on 2026-11-12, from a scratchpad clone at `5ad130d`, laid out as the tax AMM is: the program in `src/` (`config.rs` holds every constant and the per-cluster `LENT_MINTS`, `pricing.rs` and `shares.rs` the maths), its LiteSVM tests and invariant fuzzer in `tests/`, its Z3 proofs in `proofs/` (run as the buy wall AMM's are), `metadata.json`, the IDL in `idl/`, and the demo script and generated client in `scripts/`.
  It is built for one cluster by the feature `devnet` (the default) or `mainnet` (`--no-default-features --features mainnet`); its program id is `Ewbh5n8pSFuq1ebQkLajDEFjXbX44m3ngPxznfjH1KtG`, and nothing of it is deployed or registered on devnet before [its devnet ticket](https://github.com/imDev2023/testing-pipeline/issues/87).
  Its release gate is `programs/lending-amm/gate` ("The lending AMM's release gate" below), and its `README.md` is what the metadata's `links.docs` names.
- `programs/single-use-fixed-price-sale`, `programs/single-use-time-gated` and `programs/single-use-allowlisted` are the single-use AMM examples, one per rule set, each made by `node scripts/single-use-amm.mts new <name> --rules <rule set>` from the template in `templates/single-use-amm/` by [#317](https://github.com/imDev2023/testing-pipeline/issues/317) on 2026-12-08 ([`single-use-amm.md`](spec/single-use-amm.md), "The generator").
  While a program's `single-use.json` sits beside it, it is exactly what the template makes: CI runs `node --test scripts/single-use-amm.test.mts` and `node scripts/single-use-amm.mts check`, so change the template and run `node scripts/single-use-amm.mts update`, never the examples by hand.
  Their program keypairs are `~/.config/testing-pipeline/devnet/<name>.json`; nothing of them is deployed or registered on devnet before the time-gated example's devnet ticket.
  Since [#336](https://github.com/imDev2023/testing-pipeline/issues/336) each also has its maths proofs (`proofs/pricing_z3.py` and Kani harnesses), invariant fuzzer, compute ceilings, metadata, IDL, generated client and demo script; `update` builds the IDL with anchor-cli 1.2 and the client with Codama (`--no-build` skips both), and each example's `README.md` gives its demo's local run, which needs every workspace program built for `scripts/local-validator.sh`.
- `programs/test-programs/` holds test-only programs, never deployed to devnet: `stand-in-launchpad` (crate `stand-in-launchpad`, program id `StandinLaunchpad111111111111111111111111111`, whose keypair nobody holds), a launchpad that graduates two escrowed mints into any strategy through `pipeline_seed_liquidity` with its seeder PDA `["seeder", creator]` signing and a payer PDA it funds with a bounded amount of SOL, built by [Tax AMM: seeding from another program](https://github.com/imDev2023/testing-pipeline/issues/63) for every strategy's seeding tests.
  Each is a workspace member marked `[package.metadata.testing-pipeline] test-program = true`, so fmt, clippy and the pins cover it, while `scripts/workspace-programs.py` leaves it out of the deployable programs (`--test-programs` lists only these), `scripts/build-programs.sh` builds it into `fixtures/test-programs`, and no deploy script names it.
  The tax AMM's test support drives it from Rust (`tax-amm/tests/common/launchpad.rs`), and the demo from TypeScript (`tax-amm/scripts/launchpad.ts`).
- `crates/` is Aviary's native Rust, a Cargo workspace of its own apart from `programs/` (Rust 1.97.1 by its own `rust-toolchain.toml`), so nothing in it can change a program's bytes.
  Its one crate, `crates/canary`, is the Canary checks' binary, on Pipeline's crates from crates.io at exact versions; how to build, run and test it is `crates/canary/README.md`.
  Its tests load the same fixtures as the programs' (`fetch-router.sh`, `fetch-pipeline.sh programs`).
- `fixtures/` holds what scripts fetch or build; only `fixtures/pins.env` is committed.
- TypeScript is one pnpm workspace at the repo root (`package.json`, `pnpm-workspace.yaml`): each program's `scripts/`, the shared packages in `packages/` (`strategy-actions`, which validates and builds the custom actions our strategies describe under `aviary_actions`, `BAR-41`), and Aviary's apps when they are built.

### Keys

All under `~/.config/testing-pipeline/devnet/` (directory 700, files 600), never committed; `scripts/check-no-keypairs.sh` refuses any keypair in the repo.

| Key | File | Public key | Role |
| --- | --- | --- | --- |
| Devnet wallet | `wallet.json` | `9rYtQM57An5FRiVMkE5aZVRMtq5i1uwN3iiAEjRoywCt` | Pays for deploys and the demo's transactions |
| Upgrade authority | `upgrade-authority.json` | `Gf8tq5uEsLqAtiWSkxJqUfSMXYKHCct9UeWunLEuWsPe` | Every program's upgrade authority; signs `register_strategy` and pays its listing fee (bar, "Upgrade authority") |
| Suite treasury | `suite-treasury.json` | `CbqE9TtDJf67xFnXybBrzV6Tg4Mw71hX2VhWcm4R9VZF` | Receives the suite share (`SUITE_TREASURY`, [`tax-amm.md`](spec/tax-amm.md), "Constants") |
| Tax AMM program | `tax-amm.json` | `J4sA9oSJKgJukRid3ZzuYppHtUT8gu1psW57J9xonW9t` | The program's address, for its first devnet deploy |
| Buy wall AMM program | `buy-wall-amm.json` | `BmXEmoN2PubGxDFae8BzxKZv4ZPaXULWYVGGLHsZg4V6` | The program's address, for its first devnet deploy |
| Containment hook program | `containment-hook.json` | `aueUqJKZDZmb2vX3rJEn3ZfYQpx6DTxtfSWMccXdkjv` | The hook's address, for its first devnet deploy |
| Lending AMM program | `lending-amm.json` | `Ewbh5n8pSFuq1ebQkLajDEFjXbX44m3ngPxznfjH1KtG` | The program's address, for its first devnet deploy |
| Aviary's fee wallet | `fee-wallet.json` | `9QyvxvMQQcDhRJG8qbrSL7KaXtfoMnfX37ny6XFRL3Eg` | Receives the integrator fee in its wrapped-SOL account `2aCTxP…vThn` and devnet-USDC account `6DEijY…ySwC` (`INTEGRATOR_FEE` in `apps/terminal-api/wrangler.jsonc`), and pays for quotes' simulations without signing (`PIPESCOPE-132`); Aviary never holds its key |
| Aviary's test trader | `e2e-trader.json` | `E69PqdUigwXRBdCBR5LfkACb9f342QsRK8oRGGdtJnAW` | The wallet the Playwright tests that never send read (`PIPESCOPE-94`, `PIPESCOPE-209`): its key signs only `pnpm --filter terminal-e2e wrap-sol`, never a test |
| Aviary's test sender | `e2e-sender.json` | `3xHu4EwoLQQZtFRic8TPyxQarZtQJpEQzFghvR5G8rGL` | Signs everything the Playwright tests and demos send (`PIPESCOPE-209`), so no suite's transaction changes what another suite reads; made with `solana-keygen new` on 2026-11-29 and funded with `devnet-airdrop ~/.config/testing-pipeline/devnet/e2e-sender.json --target <SOL>` |

Each program keypair was passed to `new-strategy.sh`, so nothing went into `~/.config/pipeline/keys/`.
`cargo build-sbf` also writes a `programs/target/deploy/<program>-keypair.json` (`tax_amm-keypair.json`, `buy_wall_amm-keypair.json`), which is not the program's key and is gitignored; deploy with `--program-id ~/.config/testing-pipeline/devnet/<program>.json`.

### Fixtures

- `scripts/fetch-router.sh` copies devnet's router into `fixtures/router/pipeline.so`, with its config account in `fixtures/router/config.json`, and refuses the dump unless its SHA-256 equals `ROUTER_SHA256` in `fixtures/pins.env` (`eee6096f…5ff9`, the router deployed in slot 537,795,909 on 2026-12-27, Pipeline's `c421ee9`, tag v0.8.0; until 2026-12-28 `6853954e…512d`, deployed in slot 536,336,352 on 2026-12-23, Pipeline's `b6a7a96`, tag v0.7.1; until 2026-12-24 `b832ad71…18c8`, deployed in slot 534,729,004 on 2026-12-19, Pipeline's `8f122a8`, Release 0.6.0; until 2026-12-19 `7af26c8e…01ab`, deployed in slot 533,105,071 on 2026-12-14, Pipeline's `e36d40b`, Release 0.5.1; until 2026-12-15 `0c004835…a6d4`, deployed in slot 526,051,785 on 2026-11-25, Pipeline's `b1e6b6b`, Release 0.4.0; until 2026-11-27 `17407a0d…3dca`, deployed in slot 524,761,925 on 2026-11-21, Pipeline's `48a6b5f`, Release 0.3.0; until 2026-11-22 `6a516360…3eec`, deployed in slot 523,772,247 on 2026-11-18, Pipeline's `3fd85ce`; until 2026-11-19 `57a93bba…be6c`, deployed in slot 520,510,501 on 2026-11-09).
  A copy already in place that no longer matches the pin is removed; a refused dump never replaces the pinned copy.
  When the devnet router is upgraded the script fails with exit status 3 (1 when the router could not be downloaded at all), and a PR of its own re-pins it after the tests pass against the new bytes (bar, "Test layers").
  `scripts/test-fetch-router.sh` tests this without the network.
- The daily router pin check, `.github/workflows/router-pin.yml` (`BAR-43`), runs `scripts/fetch-router.sh` at 06:17 UTC every day, on demand (`gh workflow run router-pin.yml`), and on a PR that changes it, the script or the pins.
  It installs only the Agave CLI (`scripts/install-toolchain.sh agave`), writes the dump's outcome to the run's summary, and when the router no longer matches the pin fails and runs `scripts/report-router-pin.sh`, which opens an issue titled "Devnet's Pipeline router no longer matches the pin" or comments on the one already open; a failed download fails the run without an issue, and a PR's run never opens one.
  `scripts/test-report-router-pin.sh` tests the reporting without the network, and the job runs both scripts' tests before the dump.
- `scripts/fetch-pipeline.sh [sdk] [programs]` clones Pipeline into `fixtures/pipeline/` at the `rev` `programs/Cargo.toml` pins (its one source) and builds the TypeScript SDK, which is not on npm and which the demo scripts link to, and Pipeline's test programs (`test-hook`, `test-hook-refill`, `test-strategy-cp`, `test-strategy-evil`) for hostile tests; never the router, whose source is BSL 1.1.
  Nothing of it is copied into the repo.
  The lending AMM's tests load the `test-hook` built here for their hooked-mint cases.
- `programs/lending-amm/scripts/fetch-klend.sh` copies Kamino Lend (klend) from mainnet and devnet into `fixtures/klend/mainnet.so` and `devnet.so`, refused unless each matches `KLEND_MAINNET_SHA256` or `KLEND_DEVNET_SHA256` in `fixtures/pins.env` (both read on 2026-11-12; mainnet's re-pinned on 2026-11-23 after Kamino upgraded klend in slot 472,935,074, again on 2026-12-08 after its upgrade to release 1.28.1 in slot 478,596,751, on 2026-12-28 after its upgrade to release 1.29.0 in slot 487,055,247, and on 2026-12-31 after its upgrade to release 1.30.0 in slot 488,191,752, each time with the mainnet accounts dumped again); its header says how to re-pin after a Kamino upgrade, and `programs/lending-amm/scripts/test-fixture-scripts.sh` tests it without the network.
  The lending AMM's tests load the cluster build's klend and its Kamino accounts, dumped at one slot by `programs/lending-amm/scripts/kamino_accounts.py` and committed in `programs/lending-amm/tests/fixtures/kamino/<cluster>/` ([`lending-pool.md`](spec/lending-pool.md), "Building it").
- `programs/lending-amm/scripts/fetch-accounts.sh` clones the accounts of our Kamino lending market from devnet at one slot (its reserves, mints, token accounts and lending market, from `deployments/kamino-devnet.json`) into `fixtures/accounts/`, with `fixtures/accounts/warp-slot`, and, for the Kamino-side commands the demo calls, the reserves' two Pyth price accounts with their publish time moved 50 years ahead and klend's global config (`kamino_accounts.py local`); `scripts/local-validator.sh` loads every account file there at its address, warps to that slot when the file exists, and runs devnet's klend from `fixtures/klend/devnet.so` when it has been fetched (refused unless it matches its pin).

### Build and test

From a fresh shell at the repo root, after `scripts/install-toolchain.sh`:

```sh
source scripts/toolchain-env.sh
scripts/fetch-router.sh                  # devnet's router, checked against its pinned hash
scripts/fetch-pipeline.sh                # Pipeline's SDK and test programs, at the pinned commit
scripts/build-programs.sh                # each program by its own manifest, into programs/target/deploy
cd programs
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo run -p buy-wall-gate -- test-builds   # the buy wall release gate's stranding test builds, which the tests need
python3 lending-amm/scripts/broken-builds.py   # the lending AMM's broken builds, which its fuzzer and its release gate must catch
cargo test --workspace                   # LiteSVM through devnet's router, with pipeline-check
cargo kani --workspace -j --output-format=terse   # the maths proofs' default tiers; -j needs terse output
cd ..
for p in programs/*/proofs/*_z3.py; do python "$p"; done   # the Z3 proofs, with z3-solver installed
pnpm install && pnpm typecheck           # the TypeScript workspace
scripts/test-fetch-router.sh && scripts/test-check-no-keypairs.sh && scripts/check-no-keypairs.sh
cargo build-sbf --manifest-path programs/lending-amm/Cargo.toml --no-default-features --features mainnet --sbf-out-dir programs/target/deploy-mainnet
```

The lending AMM's tests ([Lending AMM: markets that trade from their own vaults](https://github.com/imDev2023/testing-pipeline/issues/78), 2026-11-12) need `scripts/fetch-pipeline.sh programs` for Pipeline's `test-hook`, and since [Lending AMM: klend fixtures, and valuing the lent side from Kamino's reserve](https://github.com/imDev2023/testing-pipeline/issues/79) `bash programs/lending-amm/scripts/fetch-klend.sh` for klend.
Its `mainnet` build is tested on the cloned mainnet reserves with `SBF_OUT_DIR="$PWD/target/deploy-mainnet" cargo test -p lending-amm --no-default-features --features mainnet`, from `programs/`, after the `mainnet` SBF build above.
On the owner's Mac the workspace's tests then passed in 100 seconds, the lending AMM's stateful invariant fuzzer taking 48 of them for its default 24 sequences (`PROPTEST_CASES` sets more; 200 took 7 minutes); `pipeline-check` reported 13 pass, 0 warn, 0 fail and only `exact_out_refund` skipped on every market they create; all eight Kani harnesses, the tax AMM's and the lending AMM's, took 93 seconds; and the four Z3 proofs took under a second.

Since [Tax AMM: invariant fuzzing across every instruction](https://github.com/imDev2023/testing-pipeline/issues/65) (2026-11-12), test builds optimize every dependency and none of our crates (`[profile.dev.package."*"]` in `programs/Cargo.toml`), because the invariant fuzzers send tens of thousands of LiteSVM transactions: a tax AMM sequence of up to 50 steps took about 7 seconds with unoptimized dependencies and about 0.14 seconds with them, and the lending AMM's fuzzer went from 48 seconds to 2.
Building the dependencies so takes longer once: about 5 minutes from cold on the owner's Mac, after which they stay built; CI's cargo cache is keyed on `programs/Cargo.toml` as well as the lock file, so a change to the profile rebuilds it once.
The tax AMM's fuzzer, `programs/tax-amm/tests/fuzz.rs`, runs 1,000 sequences of up to 50 steps in a plain `cargo test` (about 2.5 minutes on the owner's Mac); `PROPTEST_CASES` and `FUZZ_STEPS` change that, `FUZZ_INVARIANTS=<name>,...` checks only the invariants named, and a failure prints its minimised shape and steps as Rust, to paste into a regression test that replays them.
Its harness, in `programs/tax-amm/tests/common/fuzz/`, says how another product adds its steps and invariants.
The containment hook's fuzzer, `programs/containment-hook/tests/fuzz.rs` on `tests/support/fuzz.rs`, is built on it that way ([Containment hook: invariant fuzzing of contained tokens](https://github.com/imDev2023/testing-pipeline/issues/71), 2026-11-16): every tax market shape made the home market of a contained token, with the hook's own steps and its five invariants beside the tax AMM's.
Its hardening ([#74](https://github.com/imDev2023/testing-pipeline/issues/74)) added routes through the home market, buys into accounts whose owner can change, `SetAuthority(AccountOwner)` on a holder's account, and three invariants after the hook's five: every account the hook owns sits at its PDA (HA-1), a contained balance rests only in an account whose owner can never change (H092), and a sale pays Pipeline's fee on the side the router records (ST-6); each was shown to catch a deliberate fault in the hook, and its default run then took 12 seconds on the owner's Mac on 20 threads, 3,000 sequences 35.
Its sequences cost about three times the tax AMM's, so it runs them with the harness's `fuzz_in_parallel` on every core (`FUZZ_THREADS` sets how many): its default 1,000 sequences of up to 50 steps took 31 seconds on the owner's Mac on 20 threads.
The lending AMM's fuzzer, `programs/lending-amm/tests/fuzz.rs` on `tests/common/fuzz.rs`, runs 24 sequences of up to 32 steps against a moving Kamino in a plain `cargo test` (about 6 seconds); `PROPTEST_CASES`, `FUZZ_STEPS` and `FUZZ_SEED` change that, and every run prints its seed ([Lending AMM: the fuzzer against a moving Kamino, and the proofs completed](https://github.com/imDev2023/testing-pipeline/issues/85), 2026-11-16).
Its `tests/broken_builds.rs` needs `python3 programs/lending-amm/scripts/broken-builds.py` first, which builds the twelve broken builds into `programs/target/lending-broken-builds` (80 seconds on the owner's Mac once their dependencies are built, which takes 40 seconds more the first time); the fuzzer then catches all twelve in about 6 seconds.
With it, `cargo test --workspace` took 3 minutes 16 seconds on the owner's Mac on 2026-11-12, the tax AMM's fuzzer 2 minutes 37 of them, beside the other test binaries.

On 2026-11-10 on the owner's Mac, from warm caches, everything above but Kani took 49 seconds in a fresh shell: the router matched its pin, Pipeline built at `5ad130d69e9e`, formatting and clippy were clean, and the tests passed: 3 unit tests of the pricing, the `security.txt` test and the template's 4 LiteSVM tests through devnet's router, on whose markets `pipeline-check` reported 14 pass, 0 warn and 0 fail.
On 2026-11-12, with seeding and trading, `cargo test --workspace` took 66 seconds from warm caches, 31 of them the property tests.
From cold, the SBF build took 53 seconds, the test build 60 seconds and `fetch-pipeline.sh` 2 minutes 22 seconds.
`cargo kani --workspace -j --output-format=terse` runs every program's default tier; the tax AMM's is 14 harnesses over its pricing, tax, split and rate rules (`programs/tax-amm/src/pricing.rs`, `split.rs`, `params.rs`), 137 seconds wall in parallel on this Mac on 2026-11-20, the build included, and its Z3 proofs (`programs/tax-amm/proofs/pricing_z3.py`) take under 10 seconds.
[Tax AMM: proofs of the pricing, tax and split maths](https://github.com/imDev2023/testing-pipeline/issues/64) built them; `docs/security/tax-amm/maths-properties.md` lists every property with the tool that establishes it, each harness's time, the harnesses that did not finish and the mutation checks, and Proptest checks every property on at least 10,000 cases (`programs/tax-amm/tests/maths.rs`, about 41 seconds in a debug build).
`in_given_out`, the template's exact-out maths, left with [Tax AMM: create a tax market](https://github.com/imDev2023/testing-pipeline/issues/59) on 2026-11-12, because the tax AMM refuses exact-out; its no-panic proof, which passed before it left, took 14.5 minutes.

### Local demo run

The demo script, grown from the template's `deploy-devnet.ts`, takes the cluster and the keys as arguments and refuses any cluster other than devnet or a local validator.
It registers the strategy signed by the upgrade authority, creates two test tokens, computes the router's market and fee accounts and the tax AMM's vaults before sending anything, creates a tax market from the metadata's `init` form with a fee account for each mint and the metadata's `seed` action in one transaction, and stops unless every computed address exists afterwards and the market state, read with the generated client, holds exactly the parameters sent, open and holding the seed.
Then it buys and sells through the router with Pipeline's SDK, each swap with its quote as the minimum, and stops unless each delivered its quote, the quote is the spec's price, and the market state's reserves, owed amounts and counters equal the script's own calculation from the spec's formulas (`spec-model.ts`), to the unit.
It quotes at `confirmed`, the commitment it confirms at, since the SDK's default, `finalized`, trails a fresh local validator by about 32 slots and would quote a market that does not exist yet, or one before the last swap.
On a local validator it airdrops what the payer and the upgrade authority need; on devnet it never does.

`scripts/local-validator.sh` runs `solana-test-validator` from an empty ledger in `fixtures/test-ledger` with devnet's router (the pinned fixture bytes, and its config account as devnet has it, so the 0.01 SOL listing fee and its recipient are devnet's) and every program of the workspace from `programs/target/deploy`, at its `declare_id!` address and upgradeable by the upgrade authority, as on devnet, and the test programs from `fixtures/test-programs`, frozen.
Arguments from the first that starts with `-` go to `solana-test-validator`, after an optional ledger directory; when another project's validator holds the default ports, pass others, such as `scripts/local-validator.sh --rpc-port 8999 --faucet-port 9910 --gossip-port 8100 --dynamic-port-range 8101-8130`, and give the demo `--cluster http://127.0.0.1:8999`.
It switches off SIMD-0268, as above.

```sh
source scripts/toolchain-env.sh
scripts/local-validator.sh               # stays in the foreground; agents start it with run_in_background and stop it with TaskStop
```

Then, in another shell:

```sh
source scripts/toolchain-env.sh
cd programs/tax-amm/scripts
pnpm demo --cluster localnet \
  --payer ~/.config/testing-pipeline/devnet/wallet.json \
  --upgrade-authority ~/.config/testing-pipeline/devnet/upgrade-authority.json
```

Passed on 2026-11-12 with `solana-test-validator` 4.4.1 and Node 24.4.1, in 6 seconds, by [seed a market and trade it](https://github.com/imDev2023/testing-pipeline/issues/60): the strategy registered; the tax market created and seeded with both fee accounts in one version 0 transaction of 1,212 bytes; all fourteen creation parameters read back as sent; a buy of 1,000,000,000 of token B quoted and delivered 482,900,432 of token A, with a buy tax of 30,000,000, and a sell of 300,000 of token A quoted and delivered 575,252 of token B, with a sell tax of 30,277; and the reserves, the six owed amounts, `tax_collected` (30,030,277), both volumes and `swap_count` equal to the spec's formulas.
Since [the tax authority](https://github.com/imDev2023/testing-pipeline/issues/62), the payer then acts as the tax authority through the metadata's actions: `set_taxes` moves the rates from 300 and 500 to 600 and 900 basis points and the same two trades run again, each quote the spec's price at the new rates; `set_recipients` hands the second recipient's slot to a new wallet, which keeps the slot's owed amount; and after `renounce_tax_authority` both changes are refused in simulation with `AlreadyRenounced` (6028), the market state unchanged.
That passed on 2026-11-12 from a fresh validator, the demo in 25 seconds: the slot handed over kept its 24,323,027 owed, and `tax_collected` reached 90,085,286 after four swaps.
Since [the tax AMM's hardening](https://github.com/imDev2023/testing-pipeline/issues/67) the demo's tokens have no mint authority once their supply is minted, its seeds carry the hash of the market's terms (`TAX-59`), step 10 trades once at the old rates, waits until the change's slot `RATE_CHANGE_DELAY_SLOTS` later and then trades at the new ones (`TAX-05`), and step 11 first shows a handover of a slot still owed refused in simulation, then pays the slot out and hands it over in one transaction (`TAX-39`).
That passed on 2026-11-22 from a fresh validator with fast slots (`scripts/local-validator.sh fixtures/test-ledger-67 --rpc-port 8967 --faucet-port 9967 --gossip-port 8968 --dynamic-port-range 8801-8840 --ticks-per-slot 8`), the demo in 3 minutes 40 seconds, most of it the rate change's wait: the change set at slot 40 applied from slot 340, a trade at slot 41 paid the old rates and the trades after slot 340 the new ones; the handover of slot 1 while it was owed 32,423,170 was refused with 6043 (`OwedSlotRedirected`), and the payout and handover then landed in one transaction of 630 bytes; and `pipeline-check --fail-on-warn`, rebuilt from the Pipeline clone at `3fd85ce` (a build from before Pipeline 0.2 fails every swap with the router's 3007), reported 13 pass, 0 warn, 0 fail and `exact_out_refund` skipped on every market the demo made.
The containment hook's launch with `--unlock goal` passed after it on the same validator: the mint authority revoked after `bind`, the seed with the terms hash, the buy, the sell, the hook's refusals, and the unlock by the goal (133,135,805 of 100,000,000 collected); `pipeline-check` on its home market passes given amounts, since its single-sided virtual reserve refuses the largest default quote as the spec says.
On a local validator the demo goes on to a thirteenth step: the stand-in launchpad graduates a token into a tax market through `pipeline_seed_liquidity`, built from the metadata's `seed_liquidity` form with the SDK's `resolveInit`, the same transaction records it with `register_existing_market` and both fee accounts, and the market trades both ways as in steps 8 and 9; on devnet the step is skipped.
Passed on 2026-11-12 by [seeding from another program](https://github.com/imDev2023/testing-pipeline/issues/63), the whole demo with the tax authority's steps in 25 seconds, from a fresh validator started with flags only (`scripts/local-validator.sh --rpc-port 8999 --faucet-port 9910 --gossip-port 8100 --dynamic-port-range 8101-8130`) because another project's validator held port 8000: the graduation transaction was 1,214 of 1,232 bytes; the escrows lost exactly the seed (100,000,000,000 and 200,000,000,000), which `SeedResult.taken` reported, with `lp_amount` 0; `pipeline_seed_liquidity` used 41,357 units; the market state held the parameters sent with the launchpad's PDA as its seeder, open and holding the seed; and both swaps delivered their quotes, the spec's prices, leaving the reserves, owed amounts and counters equal to the spec's formulas.
Since [pay the tax out with distribute](https://github.com/imDev2023/testing-pipeline/issues/61), the demo ends with two more steps.
Step 14 pays out every slot of the token B market through the metadata's `distribute` action, and the burn slot through its `burn` action (the same instruction with the mint writable), giving the actions' `tax_mint` and `recipient` inputs from the market state and the suite treasury and the slot numbers from the generated client.
Step 15 creates, seeds and trades a second market from its own named block, `SOL_MARKET`: a token against wrapped SOL, taxed in SOL and so with no burn, the script wrapping its seed and its buy, with Pipeline's fee, beforehand; then it pays that market out the same way.
Each payout stops the demo unless the wallet's token account grew by exactly what its slot was owed, a fresh recipient got its token account from the payout, the burn lowered the mint's supply by exactly its owed amount, and afterwards every owed amount is 0 and the tax-side vault holds exactly the real reserve.
That passed on 2026-11-12 from a fresh validator, the whole demo in 42 seconds.
In the SOL market, a buy of 50,000,000 lamports delivered 8,846,718,322 of token A, with a buy tax of 1,500,000, and a sell of 1,000,000,000 of token A delivered 5,651,371 lamports, with a sell tax of 297,441.
`distribute` then paid the payer 970,619 and the fresh second recipient 647,078 in wrapped SOL, and the suite treasury 179,744, the last two into accounts the payouts created; the burn slot was owed nothing, the vault kept exactly its real reserve of 542,551,188, and each payout was one transaction of 446 or 478 bytes.
In the token B market, after the tax authority's steps, the payer received 48,646,057, the wallet given slot 1 received its 24,323,027 into an account the payout created, the suite treasury received 9,008,527, and the burn lowered token B's supply by exactly 8,107,675.
Since [the devnet ticket](https://github.com/imDev2023/testing-pipeline/issues/66), step 15 is the demo market, the one market the demo creates on devnet (`TAX-53`): `SOL_MARKET` holds every parameter it is created with, and it trades a fresh demo token, made in the step, with no virtual reserve, so `pipeline-check` checks it at its default amounts.
Steps 4 to 14 run on a local validator only, and `--demo-market-only` skips them there too, to run exactly what devnet runs; `--register-only` stops after step 3, and `--record <file>` writes the run's addresses and signatures to a file.
On 2026-11-16, from a validator started with `SKIP_PROGRAMS=tax-amm` and the tax AMM deployed by `scripts/deploy-devnet.sh` ("Deploy to devnet"), `--demo-market-only` passed in 13 seconds: the creation with both fee accounts and the seed was one transaction of 1,212 bytes; a buy of 50,000,000 lamports delivered its quote, 8,842,297,174 of the demo token, with a buy tax of 1,500,000, and a sell of 1,000,000,000 delivered its quote, 5,654,166 lamports, with a sell tax of 297,588; the payer received 970,698, the fresh second recipient 647,132 and the suite treasury 179,758, exactly what the market state owed each; and `pipeline-check --fail-on-warn` on the market reported 13 pass, 0 warn, 0 fail and `exact_out_refund` skipped, and `--list-markets` listed it.
The whole demo then passed on the same validator in 23 seconds, steps 4 to 14 with the numbers above.
If another validator on the machine holds gossip port 8000, `solana-test-validator` stops at start with `gossip_addr bind_to port 8000: Address already in use`; a wrapper earlier on `PATH` that adds `--gossip-port 8030 --dynamic-port-range 8031-8060` lets `scripts/local-validator.sh` start without disturbing it.
Earlier the same day, before the seed and trading, it passed in 19 seconds.
The template's demo, before the tax AMM replaced its pool, passed on 2026-11-10, twice, the second time from fresh shells following these steps, in 8 seconds each.
The upgrade authority registered the strategy and paid the 0.01 SOL listing fee and the strategy account's rent (its balance went from 1 to 0.987 SOL); the market was created with both fee accounts in one transaction; 100,000,000,000 of token A and 200,000,000,000 of token B went in through `deposit`; and 1,000,000 of token A quoted at 1,993,980 of token B (4,876 compute units), which the router's swap delivered exactly, with Pipeline's fee of 2,500.
In the swap the router invoked the strategy, which used 8,683 of the swap's 39,862 compute units.
The demo confirms at `confirmed`, so a local run takes seconds where Pipeline's smoke script, which waits for `finalized`, takes two minutes.
Until this repo's `main` has the metadata, step 2 warns that the published copy at the default URI is not there yet, which changes nothing locally.

The lending AMM's demo runs the same way, after `bash programs/lending-amm/scripts/fetch-klend.sh devnet` and `bash programs/lending-amm/scripts/fetch-accounts.sh` (before starting the validator), from `programs/lending-amm/scripts`: it registers the strategy, creates a test token and wraps SOL, creates a WSOL-lent market from the metadata's `init` form with both fee accounts and the first deposit from its `add_liquidity` action in one transaction, buys and sells through the router, and adds liquidity again, stopping unless each swap's output equals its quote and the market's reserves and share count equal its own calculation from the spec's formulas after every step.
It passed on 2026-11-12 with `solana-test-validator` 4.4.1 and Node 24.4.1, in 20 seconds from a fresh validator, and simulates quotes at `confirmed`, as it confirms transactions, since the SDK's default `finalized` lags on a fresh local validator.
Since [Lending AMM: klend fixtures, and valuing the lent side from Kamino's reserve](https://github.com/imDev2023/testing-pipeline/issues/79) it also checks that klend is deployed and that the reserve is our devnet WSOL reserve in klend's layout, decodes it itself at the spec's offsets (`scripts/kamino.ts`), checks every quote against `L = B + V` from that decoding and that account resolution lists the reserve read-only, and checks that a swap built without the reserve is refused with `ReserveWrongAddress`; it passed that way on 2026-11-12 in 8 seconds, on a validator warped to devnet's slot 521,461,201.
Since [Lending AMM: lend the surplus with `rebalance`](https://github.com/imDev2023/testing-pipeline/issues/80) it goes on to call `rebalance`, built from the metadata's action, and stops unless klend minted the cTokens and took the liquidity its own deposit maths gives (`klendDeposit` in `scripts/kamino.ts`), the market state records exactly that, the buffer is back at its target and quotes agree within rounding; then a second call must be refused with `WithinBand`, and it trades both ways again; it passed that way on 2026-11-16 in 50 seconds, on a validator warped to devnet's slot 522,878,888.
Since [Lending AMM: redeem a swap's shortfall from Kamino inside the swap](https://github.com/imDev2023/testing-pipeline/issues/81) it goes on to sell for more WSOL than the buffer holds: built from the accounts resolved for a smaller sale it must be refused with `RedeemAccountsMissing`, then with its own accounts (the reserve writable and klend's redeem accounts) the trader must receive exactly the quote, the redeem event carry the shortfall and the market's cTokens fall by the script's own `ceil(s x S_ctoken / S_total)`; a last `rebalance` brings the buffer back to its target.
It passed that way on 2026-11-16 in 9 seconds, on a validator warped to devnet's slot 522,921,712, on its own ports (`scripts/local-validator.sh fixtures/test-ledger-81 --rpc-port 8981 --faucet-port 9981 --gossip-port 8982 --dynamic-port-range 8700-8760`).
Since [Lending AMM: remove liquidity in cash or in kind, and lock LP shares](https://github.com/imDev2023/testing-pipeline/issues/82) a second wallet, funded by the payer, adds liquidity, removes a third of its shares in cash and a third in kind from the metadata's two removal forms, redeems the cTokens it received at klend itself and locks a tenth of its shares; the script stops unless every amount equals its own calculation, the cash removal's transaction ran klend's redeem and klend paid what its own maths gives (`klendRedeem` in `scripts/kamino.ts`), and the in-kind removal holds no account Kamino Lend owns.
It passed that way on 2026-11-16 in 13 seconds, on a validator warped to devnet's slot 522,990,794.
Since [Lending AMM: withdraw mode and Kamino's other states](https://github.com/imDev2023/testing-pipeline/issues/83) the demo market is smaller, its lent side near 0.4 SOL to fit the 5 SOL our devnet wallet keeps free in the WSOL reserve, and the script goes on with the Kamino-side commands of `scripts/kamino-devnet` (run with `npm`, so that package needs `npm ci` first, and the keys in `~/.config/testing-pipeline/devnet/`, whose wallet the script airdrops on a local validator): the test borrower borrows the reserve below 5 times the market's `max(V, T)` and `rebalance` enters withdraw mode and redeems every cToken, a second call is refused with `BelowMinRebalance`, the borrower repays and `rebalance` leaves and lends again; then, with the reserve's emergency mode on, a sale within the buffer trades, one beyond it is refused by the quote and the swap, `rebalance` is refused with `KaminoStopped` and a cash removal with `KaminoCannotPay`, the second wallet removes the rest in kind, and with emergency mode off a sale beyond the buffer redeems again.
It passed that way on 2026-11-16 in 25 seconds from a fresh validator warped to devnet's slot 523,013,748, after `fetch-accounts.sh` had copied the Pyth prices and the global config.
Since [Lending AMM: seeding by a launchpad](https://github.com/imDev2023/testing-pipeline/issues/84), on a local validator only, the demo ends with three more steps: the stand-in launchpad, through `programs/tax-amm/scripts/launchpad.ts`, graduates a new token into a second market from the metadata's `seed_liquidity` form with the market's vault authority as the LP recipient, recorded with `register_existing_market` and both fee accounts in the same transaction; the script stops unless `SeedResult.taken` and the escrows both show the seed, `lp_amount` is the spec's first-deposit shares and they sit in the lock account, and the market state holds the launchpad's PDA as its seeder; then the market trades both ways through the router at the spec's prices and `rebalance` lends its surplus by klend's own deposit maths, the locked shares untouched.
It passed that way on 2026-11-16 in 29 seconds from a fresh validator warped to devnet's slot 523,035,016, `pipeline_seed_liquidity` using 86,976 units.
Since [Lending AMM: hardening](https://github.com/imDev2023/testing-pipeline/issues/86) (2026-11-17) the second wallet's deposit puts klend's `refresh_reserve` first, after checking in simulation that the same deposit without it is refused with `ReserveStale`; the wallet then leaves with the lent side alone for a twentieth of its shares, from the metadata's `remove_lent_side` form; and leaving withdraw mode takes two `rebalance` calls `WITHDRAW_MODE_EXIT_DELAY_SLOTS` (9,000) slots apart, the first starting the wait and the demo waiting for the slot before the second.
So the validator for the whole lending demo is started with fast slots, `scripts/local-validator.sh fixtures/test-ledger-86 --rpc-port 8986 --faucet-port 9986 --gossip-port 8987 --dynamic-port-range 8700-8760 --ticks-per-slot 8` (`LENDING-96`); at 2 ticks a slot the validator dropped blocks and its root stopped advancing, while at 8 it ran 11 slots a second on the owner's Mac.
It passed that way on 2026-11-17 in 12 minutes 57 seconds from a fresh validator warped to devnet's slot 523,151,336, nearly all of it the wait, with the later deposits offering the market's ratio plus 1% slippage as their maximums; on devnet the wait is an hour.
Since [the devnet ticket](https://github.com/imDev2023/testing-pipeline/issues/87) (2026-11-22) the test token has its mint authority removed and is checked to hold neither authority, the first deposit puts 0.5 SOL on the lent side (`LENDING-82`), every state check covers withdraw mode, the lending yield is read twice with the borrower's loan held (`LENDING-97`), step 27 ends with the buffer back at its target and prints the sales at the buffer's edge, and a step 31 on devnet asks Pipeline's hosted API to list and quote the market (`LENDING-98`); `--register-only` and `--record` work as the other demos'.
It passed that way on 2026-11-22 in 18 minutes 11 seconds on a validator warped to devnet's slot 525,226,388, its slots slowed by builds running beside it: the yield rose from 22 to 74 lamports between slots 525,232,102 and 525,232,148, `rebalance` entered withdraw mode redeeming all 284,304,577 cTokens for 284,306,655 lamports and left it lending 321,367,660, and `pipeline-check --fail-on-warn` on the demo market reported 13 pass, 0 warn, 0 fail and `exact_out_refund` skipped, at its default sizes and with `--amounts 131473535805,134801893536`, sales paying out 99% and 101% of the buffer.
Its call-depth test needs the stand-in smart wallet, a test program `scripts/build-programs.sh` builds into `fixtures/test-programs` with the stand-in launchpad (`scripts/build-programs.sh test-programs/stand-in-smart-wallet` builds it alone).
Since [Lending AMM: answer pipeline_check_seed](https://github.com/imDev2023/testing-pipeline/issues/411) (2026-12-16) step 28 first asks `pipeline_check_seed`, which accepts the graduation and, in simulation, refuses the same one at 201 basis points with `LpFeeAboveCap`, and stops unless the seeded market is version 2 with both vaults and its cToken account owned by its market state alone; it passed that way in 14 minutes 39 seconds on a validator warped to devnet's slot 533,781,690, which also cloned Pipeline UBC 1.3 from devnet (`--url https://api.devnet.solana.com --clone-upgradeable-program ETrmUegraeyB7B6fXBfANmV7w9aEwM3wUEUzFHqo5zAb --clone iHv1eQKmzW4nSbGTfanK4bwsjoHiwSWUtq7mf4eNSVR`) for a launch through `tests/terminal-e2e/demo/ubc-launch.ts` with `--target` the lending AMM and seed data `011e00`: accepted at launch, graduated through Aviary's table and one from its `lookup-table` command (1,166 bytes), and traded; `lending-gate run` against that validator then passed its three markets, two of them seeded at version 2, and its own two.

The buy wall AMM's demo (`programs/buy-wall-amm/scripts/demo.ts`) takes the same arguments, on the same validator:

```sh
cd programs/buy-wall-amm/scripts
pnpm demo --cluster localnet \
  --payer ~/.config/testing-pipeline/devnet/wallet.json \
  --upgrade-authority ~/.config/testing-pipeline/devnet/upgrade-authority.json
```

It registers the strategy, creates a test token with its mint authority removed and wraps the SOL for the seed and a buy, then in one transaction creates the market from the metadata's `init` form, adds both fee accounts and seeds it through the metadata's `seed` action; it reads the market back through the router's record and the generated client.
Since [plain trading through the router](https://github.com/imDev2023/testing-pipeline/issues/48), it then buys with 1 SOL and sells what it bought, each quoted and swapped through the router with the SDK, checks each quote against the spec's formulas (recomputed in the script) and the worked example's numbers, and reads the price, ledgers and counters back against the same formulas.
Passed on 2026-11-12 from a fresh validator in 7 seconds: the seed opened at `sqrt_price` 1,844,674,407,370,955,161, `liquidity` 99,999,999,999 and cap 1,000,000,000,000 in a 1,091-byte transaction; the buy paid 90,081,892,629 units and the sell back 980,099,999 lamports, exactly the quotes and the worked example's numbers; and the market state ended at `sqrt_price` 1,844,674,407,372,029,099, with every ledger and counter equal to the spec's formulas and each vault holding exactly its ledgers.
Since [the inventory cap](https://github.com/imDev2023/testing-pipeline/issues/49), it waits until the cluster's clock is 3 seconds past the seed before the buy, so the buy lowers the cap by the decay credit built up and the sell back is trimmed; it recomputes both cap steps from the spec at the time each swap ran (the market state's `decay_time`), reads the `CapLowered` and `Trimmed` events from each swap's logs with the generated client, and checks the cap, the decay credit, the retired tokens and the trimmed totals too, reading `DECAY_CREDIT_WINDOW` and `MIN_LIQUIDITY` from the client.
Passed on 2026-11-12 from a fresh validator in 11 seconds: 4 seconds after the seed the buy lowered the cap by 9,259,259 to 999,990,740,741, and the sell back trimmed 9,259,249 units and 92,591 lamports, leaving `liquidity` 99,999,074,074 and every field equal to the spec's formulas.
Since [the buy wall](https://github.com/imDev2023/testing-pipeline/issues/50), it recomputes the wall's guard from the spec at the slot and time each swap ran, then places the buy wall through the metadata's `place_wall` action: while idle SOL is below `WALL_THRESHOLD` it simulates `place_wall` and stops unless it is refused with `WallBelowThreshold`, buys once more so the fee takes idle SOL past the threshold, places the wall and checks the tip, the wall and the dust against the spec's formulas and the `WallPlaced` event; then it sells into the wall, priced in two steps across its top, and reads the wall, the guard and the tipped total back with everything else, reading `WALL_THRESHOLD`, `KEEPER_TIP_CAP` and the guard's rates from the client (`POOL4-35`).
Passed on 2026-11-16 from a fresh validator in 21 seconds, on its own ports (`scripts/local-validator.sh fixtures/test-ledger-50 --rpc-port 8950 --faucet-port 9950 --gossip-port 8960 --dynamic-port-range 8500-8600`): `place_wall` with 8,029,443 lamports idle was refused; after the second buy it tipped 120,294 lamports, the fee on 12,029,443 lamports of work, and placed 11,909,150 lamports at `sqrt_price` 1,844,674,407,372,029,099, the floor the sell back had left, below the price, sweeping 12 units and 2 lamports of dust; the sell of 110,081,836,276 units crossed the wall's top in two steps, delivered its quote of 1,174,222,147 lamports, and left the wall having spent 233,242 lamports on 23,790,134 units; every field equalled the spec's formulas; and `pipeline-check --url http://127.0.0.1:8950 --market <the demo market>`, built from `fixtures/pipeline` with `cargo build --release -p pipeline-check`, reported 13 pass, 0 warn, 0 fail and `exact_out_refund` skipped on the market with its wall placed.
Since [payouts and recipient handovers](https://github.com/imDev2023/testing-pipeline/issues/51), three more steps follow, each built from its metadata action as Aviary's generic forms would: step 11 settles the retired tokens and stops unless the reward share joined the rewards owed, the rest was burned and the token's supply fell by exactly that; step 12 hands both recipient roles from the payer to fresh wallets, checks each `RecipientChanged` event and what the roles are owed, and simulates a further handover by the old recipient, which must be refused with `NotRecipient`; step 13 pays the rewards and fee slot 0 to the new wallets, each into an account the payout creates and receiving exactly what the role was owed, slot 2 to `SUITE_TREASURY`, simulates slot 1 (refused with `RecipientUnset` while `DESIGNER_RECIPIENT` is unset) and a second `pay_rewards` (refused with `NothingOwed`), and reads the ledgers, the lifetime totals and both vaults back, reading `DESIGNER_RECIPIENT` and `SUITE_TREASURY` from the client (`POOL4-40`).
Passed on 2026-11-16 from a fresh validator in 24 seconds, on its own ports (`scripts/local-validator.sh fixtures/test-ledger-51c --rpc-port 8951 --faucet-port 9951 --gossip-port 8961 --dynamic-port-range 8601-8700`): `settle` split 19,987,738,157 retired units into 2,998,160,723 owed as rewards and 16,989,577,434 burned, the supply falling by exactly that; after both handovers `pay_rewards` paid the new rewards recipient 2,998,160,723 units and slot 0 paid the new fee recipient 16,704,332 lamports, each into an account the payout created; slot 2 paid the suite treasury 4,176,083 lamports; slot 1's 4,176,083 lamports waited, refused; the price, the counters and every other ledger were unchanged, each vault holding exactly its ledgers; and `pipeline-check --url http://127.0.0.1:8951 --market <the demo market>` then reported 13 pass, 0 warn, 0 fail and `exact_out_refund` skipped.
On a local validator it goes on to a fourteenth step (the ninth before the buy wall's steps and the eleventh before the payouts'), which [seeding by another program](https://github.com/imDev2023/testing-pipeline/issues/53) added: the stand-in launchpad graduates a second token through `pipeline_seed_liquidity`, built from the metadata's `seed_liquidity` form with the SDK's `resolveInit` and sent with the tax AMM's `launchpad.ts`, the same transaction records the market with `register_existing_market` and both fee accounts, and the market trades both ways; on devnet the step is skipped.
Passed on 2026-11-12 from a fresh validator in 9 seconds, on other ports because one start collided (`scripts/local-validator.sh --rpc-port 8869 --faucet-port 9940 --gossip-port 8180 --dynamic-port-range 8181-8210`, the demo given `--cluster http://127.0.0.1:8869`): the graduation was one transaction of 1,094 bytes; exactly the seed left the escrows, which `SeedResult.taken` reported with `lp_amount` 0; `pipeline_seed_liquidity` used 60,847 units; the market state held the parameters sent with the launchpad's PDA as its seeder, open at the worked example's price; both trades delivered their quotes, the worked example's numbers; and `pipeline-check --url http://127.0.0.1:8869 --market <the graduated market>` reported 13 pass, 0 warn, 0 fail and `exact_out_refund` skipped.
Since [the release gate](https://github.com/imDev2023/testing-pipeline/issues/54), a fifteenth step runs the gate against the same cluster with `cargo run -p buy-wall-gate -- run`, its pass records in a scratch folder: with the program in `programs/target/deploy` it must pass on every market, and with the moved-field test build, when `cargo run -p buy-wall-gate -- test-builds` has built it, it must refuse.
Passed on 2026-11-16 from a fresh validator in 76 seconds, on its own ports (`scripts/local-validator.sh fixtures/test-ledger-54 --rpc-port 8954 --faucet-port 9954 --gossip-port 8964 --dynamic-port-range 8700-8800`): the gate found both markets the demo made, the demo market and the graduated one, and passed every step on each (resolution both ways, six quotes equal to the deployed build's, `place_wall` due on one and `settle` with fee slots 0 and 2 on the other, a buy and a sell each delivering its quote); with the moved-field build it refused, naming 17 failed steps on the two markets (every quote refused with `Custom(6025)` or `Custom(6029)`, `place_wall`, and each buy).

### The buy wall AMM's release gate

`programs/buy-wall-amm/gate` (crate `buy-wall-gate`) is the buy wall AMM's release gate, a host tool beside the program, never deployed, added by [the release gate and layout fixtures](https://github.com/imDev2023/testing-pipeline/issues/54); [`pool4-for-solana.md`](spec/pool4-for-solana.md#how-to-run-it), "How to run it", has its commands.
`cargo test --workspace` runs its checks on every fixture in `programs/buy-wall-amm/gate/fixtures/` against the current build, and on the fourteen stranding test builds, which `cargo run -p buy-wall-gate -- test-builds` writes to `programs/target/gate-test-builds`, from edited copies of the workspace built in a target directory of their own there.
Every gate run, on a cluster or a fixture, also makes and trades a market of its own with the candidate (`POOL4-53`), so `cargo test -p buy-wall-gate --test empty_cluster` checks that a cluster with no market passes the current build and refuses a broken one.
Kani builds the crate without its dependencies (`cfg(not(kani))` in its `Cargo.toml`), because Kani's nightly Rust refuses LiteSVM's Solana crates and the gate has no proofs.
`scripts/deploy-devnet.sh buy-wall-amm` deploys only a build the gate has passed against the cluster it deploys to: before it sends anything it runs the program's pre-deploy check, `programs/buy-wall-amm/scripts/pre-deploy.sh`, which asks `buy-wall-gate verify-record` (`POOL4-54`; "Deploy to devnet").

### The lending AMM's release gate

`programs/lending-amm/gate` (crate `lending-gate`) is the lending AMM's release gate, a host tool beside the program, never deployed, added by [the lending AMM's devnet ticket](https://github.com/imDev2023/testing-pipeline/issues/87) on 2026-11-22; [`lending-pool.md`](spec/lending-pool.md#a-release-gate), "A release gate", has what it checks and its commands.
It shares the buy wall AMM's gate records, cluster reads, release declaration and error reading through `programs/release-gate` (crate `release-gate`), which `buy-wall-gate` re-exports.
`cargo test -p lending-gate` needs `scripts/fetch-router.sh`, `programs/lending-amm/scripts/fetch-klend.sh`, the program built, and `python3 programs/lending-amm/scripts/broken-builds.py`, which also builds the gate's test builds from `programs/lending-amm/gate/test-builds.json` into the same folder; then its 10 tests take about 2 seconds.
Kani builds both crates without their dependencies, as `buy-wall-gate`'s.
`scripts/deploy-devnet.sh lending-amm` runs `programs/lending-amm/scripts/pre-deploy.sh` on the bytes it built, which refuses unless `lending-gate run` has passed that build on that cluster against the build deployed there now and every market there now (`LENDING_GATE_RECORDS` names another records folder, as for a local rehearsal).
Run against devnet on 2026-11-22, before anything of the lending AMM was deployed there, it found no market, made and traded one of its own with the build in `programs/target/deploy` (a sale beyond the buffer redeeming 6,000,169,061 lamports from Kamino, its quote) and passed, in 4.5 seconds.
Since [Lending AMM: answer pipeline_check_seed](https://github.com/imDev2023/testing-pipeline/issues/411) every run also seeds a second market of its own through `pipeline_seed_liquidity`, whose state holds its vaults, and its test builds include `seeded-signs-as-authority`; and since a build before #411 reads no market state version, once a market `pipeline_seed_liquidity` created at version 2 exists on a cluster, or any Pipeline UBC launch there names the lending AMM as its target, never deploy a build older than #411's there (`LENDING-117`); the gate's own seeded market refuses such a build, since its vaults would not be its state's.

### Containment hook

The launch script, `programs/containment-hook/scripts/launch.ts`, launches a contained token on a cluster where both programs are deployed and the tax AMM is registered with the router; on a local validator, `scripts/local-validator.sh` deploys both and the tax AMM's demo registers it.
It refuses any cluster other than devnet or a local validator, and takes the goal and the deadline as required flags with no default.

```sh
source scripts/toolchain-env.sh
scripts/local-validator.sh               # in the background, as above
cd programs/tax-amm/scripts && pnpm demo --cluster localnet \
  --payer ~/.config/testing-pipeline/devnet/wallet.json \
  --upgrade-authority ~/.config/testing-pipeline/devnet/upgrade-authority.json
cd ../../containment-hook/scripts && pnpm launch --cluster localnet \
  --launcher ~/.config/testing-pipeline/devnet/wallet.json \
  --goal 5000000000 --deadline 2026-12-12T07:58:31Z
```

Passed on 2026-11-12 with `solana-test-validator` 4.4.1 and Node 24.4.1, in 2.6 seconds: the mint created with only the transfer hook extension, the hook as its program and its unlock PDA as its authority, no freeze authority, and its supply minted; the tax market created with its tax on wrapped SOL and both fee accounts; `bind` in the next transaction, because with it the creation would be 1,307 of the 1,232 bytes a transaction may hold; and the config read back with the generated client holding the market, the market state, the vault, the fee account, the quote mint, the goal and the deadline expected.
Without `--goal` or `--deadline`, or with a goal too large for a `u64`, it stops before connecting; with a zero goal, a deadline already past or one beyond `MAX_UNLOCK_DEADLINE_SECS`, which it reads from the generated client (the hook publishes it in its IDL), it stops before sending anything; if `bind` fails anyway, it names the market left unbound.
Since [a contained token moves only through its home market](https://github.com/imDev2023/testing-pipeline/issues/69), it goes on to seed the market through the tax AMM's metadata `seed` action (800,000,000 tokens, single-sided on the 30 SOL virtual quote reserve), buy with 1 wrapped SOL and sell half of what it bought through the router with Pipeline's SDK, each with the hook accounts resolved from the validation account by Token-2022's own client (`resolveExtraAccountMetasForExecute` from `@solana-program/token-2022` 0.20.0, since neither Pipeline client resolves them), and then shows in simulation the hook refusing a wallet-to-wallet `transfer_checked` and a sell with a 50 basis point integrator fee.
The buy is one whole unit of the quote mint; before sending anything the script checks the launcher holds the SOL the whole launch needs, and with a quote mint other than wrapped SOL that its token account already holds the buy.
It stops unless the seed lands in the vault and opens the market, each swap delivers its quote, Pipeline's fee on the sell, in the token, lands in the fee account, and both refusals come from the hook with `TransferRefused`.
That passed on 2026-11-12 from a fresh validator, after the tax AMM's demo, in 12 seconds: the buy of 1,000,000,000 lamports delivered 25,056,506,296,415 of the token, the sell of 12,528,253,148,207 delivered 468,080,284 lamports with Pipeline's fee of 31,320,632,871 in the token, and the hook's `Execute` took 5,578 units on the buy and 5,602 and 5,603 on the sell.
Since [unlock by the goal or the deadline](https://github.com/imDev2023/testing-pipeline/issues/70), it shows `unlock` refused in simulation with `UnlockNotDue` right after the seed, and `--unlock goal` or `--unlock deadline` makes it go on to unlock the token.
By the goal, it buys with one whole unit of the quote mint and sells as much of the token back, round after round, until the home market's `tax_collected` reaches the goal, refusing up front a goal that would take more than 10 rounds.
By the deadline, it waits for the cluster's clock, refusing up front a deadline less than 60 or more than 600 seconds away, or a goal the launch's own buy and sell could reach (80,000,000 with wrapped SOL).
Then a fresh wallet the launcher funds with 0.002 SOL sends `unlock`, and the script stops unless the logs name what it waited for, the mint keeps its transfer hook extension with the program and the authority both unset, the config changed only by its unlock time, and a second `unlock` is refused in simulation with `AlreadyUnlocked`; a wallet-to-wallet `transfer_checked`, a buy and a sell, each without hook accounts, must then succeed without the hook running.

```sh
pnpm launch --cluster localnet --launcher ~/.config/testing-pipeline/devnet/wallet.json \
  --goal 100000000 --deadline <a day away> --unlock goal
pnpm launch --cluster localnet --launcher ~/.config/testing-pipeline/devnet/wallet.json \
  --goal 5000000000 --deadline <75 seconds away> --unlock deadline
```

Both passed on 2026-11-16 from a fresh validator on other ports (`scripts/local-validator.sh fixtures/test-ledger-70b --rpc-port 8979 --faucet-port 9979 --gossip-port 8970 --dynamic-port-range 8401-8440`, the script given `--cluster http://127.0.0.1:8979`), after the tax AMM's demo.
By the goal, in 13 seconds: one round after the launch's own two trades took the tax collected to 133,135,805 of the goal of 100,000,000, and `unlock` took 13,225 units.
By the deadline, in 80 seconds, most of them waiting: with 54,635,805 of the goal of 5,000,000,000 collected, `unlock` took 12,873 units.
The validator's own parser (`getAccountInfo` with `jsonParsed`, at `confirmed`; `finalized` trails a fresh validator by about 30 slots) then showed each mint's `transferHook` with `authority` and `programId` both unset.

Since [Containment hook: invariant fuzzing of contained tokens](https://github.com/imDev2023/testing-pipeline/issues/71), each launch also sweeps Pipeline's fee in the token from the fee account to Pipeline's treasury with the router's `sweep_fees` and the hook accounts (step 9), and giving `--goal` and `--deadline` again launches another token in the same run, `--unlock` then given for every token or for none.
The rehearsal of the devnet launch is one run with two tokens, the one unlocked by a short deadline first, since every deadline is checked against the cluster's time when its own token's launch starts and a token whose deadline the earlier launches outlasted stops before it sends anything:

```sh
NOW=$(date +%s)
pnpm launch --cluster localnet --launcher ~/.config/testing-pipeline/devnet/wallet.json \
  --goal 5000000000 --deadline $((NOW + 90)) --unlock deadline \
  --goal 100000000 --deadline $((NOW + 86400)) --unlock goal
```

That passed on 2026-11-16 in one run of 2 minutes 14 seconds, most of it waiting for the first token's deadline, from a fresh validator on other ports (`scripts/local-validator.sh fixtures/test-ledger-71 --rpc-port 8971 --faucet-port 9971 --gossip-port 8972 --dynamic-port-range 8441-8480`) after the tax AMM's demo.
Both tokens were launched, bought and sold through the router, swept 31,320,632,871 of the token each from their fee accounts to the treasury, and had a wallet-to-wallet transfer and a sell with an integrator fee refused by the hook; the first unlocked by its deadline with 54,635,805 of 5,000,000,000 collected (12,873 units), the second by its goal with 133,135,805 of 100,000,000 collected (13,225 units), and each then sent and traded without hook accounts.
The other order, with the deadline only 70 seconds away, stopped as it should before the second token sent anything, its deadline 37 seconds away by then.

Since [Containment hook: deploy on devnet and launch a contained token](https://github.com/imDev2023/testing-pipeline/issues/73), the script also does these:

- `--record <file>` writes every signature and address of the run as JSON, also when it stops part way.
- The wallet-to-wallet transfer, and for a token unlocked by its goal an `unlock` sent while the tax collected is still below the goal, are sent past the preflight, so each refusal lands on chain with a signature (`HOOK-39`).
- `--pipeline-check <binary>` runs `pipeline-check --fail-on-warn` on each home market while the token is contained (step 10a) and after its unlock (step 14), with the explicit `--amounts` a market on a virtual reserve needs, and stops unless every check passed but `exact_out_refund`, skipped; `--conformance-out <dir>` keeps each report (`HOOK-38`).
- `--quote-mint` may be given once for each token, and `new` quotes a token in a fresh SPL Token mint the script creates once per run and mints the launcher; `--unlock none` leaves a token contained.
  On a home market quoted in wrapped SOL, Pipeline 0.3 takes its fee in SOL, so only a token quoted in another mint pays Pipeline's fee in the token and has it swept through the hook (`HOOK-41`).
- Before it sends anything, it also refuses a `--record` path whose directory does not exist, an `--unlock goal` whose goal the launch's own buy and sell may already collect (80,000,000 with wrapped SOL), and with `--pipeline-check` a quote mint of fewer than 6 decimals, whose real reserve could not pay a sell of the checker's largest trade.

The devnet launch is one run with three tokens (`HOOK-40`):

```sh
NOW=$(date +%s)
WSOL=So11111111111111111111111111111111111111112
pnpm launch --cluster devnet --launcher ~/.config/testing-pipeline/devnet/wallet.json \
  --goal 5000000000 --deadline $((NOW + 240)) --unlock deadline --quote-mint $WSOL \
  --goal 100000000 --deadline $((NOW + 86400)) --unlock goal --quote-mint $WSOL \
  --goal 1000000000 --deadline $((NOW + 2592000)) --unlock none --quote-mint new \
  --pipeline-check ../../../fixtures/pipeline/target/release/pipeline-check \
  --conformance-out ../conformance/devnet \
  --record ../../../deployments/devnet-demo-containment-hook.json
```

The same run with `--cluster http://127.0.0.1:8973` passed on 2026-11-22 in 260 seconds, most of it waiting for the first token's deadline, from a fresh validator running devnet's Pipeline 0.3 router after the tax AMM's demo.

#### On devnet

The hook went to devnet on 2026-11-22.

- **Deploy.** `scripts/deploy-devnet.sh containment-hook`, the first of the three steps of "Deploy to devnet" (the hook is not a strategy, so there is nothing to register and no metadata to pin), deployed `77b6ddc` from `main` over TPU in slot 525,139,692, signature `2Qb6w8uUj6PDSs5v488noLHCc6hnJhd6m81es6Ddya5xuR5Jwe71Eymyv1rrnZkNo1eo6v8S33ws4EfnjvZ8i4iu`.
  - The executable hash is `f6ac2df343a63b7acf351152d2106eb3ee2ea517a8815aed2165ae7aba4cdd98` (211,056 bytes), which `solana-verify get-program-hash -u devnet` matched.
  - Its upgrade authority is `upgrade-authority.json`'s key, `Gf8tq5uEsLqAtiWSkxJqUfSMXYKHCct9UeWunLEuWsPe`.
  - All 121 hook tests passed on those exact bytes first, beside the tax AMM's bytes dumped from devnet.
  - When devnet's router moved to Pipeline 0.3 the same day ([#194](https://github.com/imDev2023/testing-pipeline/issues/194)), they passed again on the same bytes against the 0.3 router, so the deploy stands.
- **Launch.** The three-token run above passed on devnet in 394 seconds, with `pipeline-check` 0.3.0 reporting 13 pass, 0 warn, 0 fail on every home market while contained and after each unlock.
  Every signature and address is in `deployments/devnet-demo-containment-hook.json`, and the reports are in `programs/containment-hook/conformance/devnet/`.
  - The first token unlocked by its deadline, with 54,635,805 of its goal of 5,000,000,000 collected (`unlock` 13,819 units).
  - The second unlocked by its goal: refused on chain at 54,635,805 collected, unlocked once one more round had taken it to 133,135,805 (`unlock` 14,171 units).
  - The third, quoted in a fresh SPL Token mint, paid Pipeline's fee of 32,332,288 of the token on its sell into its fee account through the hook, and `sweep_fees` moved it to Pipeline's treasury with the hook accounts; it stays contained, its deadline 30 days away.
- **A refused transaction the RPC had not served yet.** A first run stopped at the second token's refused `unlock`: the refusal had landed with the hook's error, but devnet's RPC answered `getTransaction` with nothing just after confirming it.
  The script now asks again for up to 30 seconds (`LANDED_TRANSACTION_WAIT_MS`).

Release 0.1.1, the hardening of [#74](https://github.com/imDev2023/testing-pipeline/issues/74), replaced it on 2026-11-23 (`docs/security/containment-hook/README.md`, "Devnet", has the whole record):

- **Deploy.** `scripts/deploy-devnet.sh containment-hook` from a clean checkout of `af01f5b` on `main`, after `--build-only --out` and all 166 hook tests on those bytes, ran the hook's release gate first (`programs/containment-hook/scripts/pre-deploy.sh`: all six configs on devnet served, `deployments/release-gate/containment-hook/devnet.json`), then upgraded the program over TPU in slot 525,494,322, signature `38w9XQ6PTGKEYCDTVMFWeBskFUV21L3kUiXbeCv4QQM2DNJbwarUNsJ9677r3hGohLvhJhRS7aKykbrdPp7Y8aps`, executable hash `53626e3ddea4d6650951e5308aa9cff117e738a4abde67e2ac04145caa6fc584` (216,336 bytes); no deploy buffer was left behind.
- **Tokens contained before it.** With `contained.ts`, `5iEQzUi2...` unlocked by its deadline (13,821 units), `FvsouVQ3...` traded and unlocked by its goal (14,173 units), and demo token 3 traded, its sell paying Pipeline's fee in the token through the hook (`Execute` 5,611 and 5,614 units); demo token 3's mint authority was revoked with `spl-token authorize ... mint --disable`.
- **Launch.** The same three-token run as above, with `--pipeline-check`: its first token went the whole way (`pipeline-check` 11 pass with `quote_matches_swap` and `round_trip` failing as known for the checker's own accounts, `HOOK-47`, then 13 pass after its unlock by the deadline, 13,821 units), and its second was bought and sold before the run stopped on a sell whose wrapped SOL balance another transaction on the shared devnet wallet moved; `contained.ts` then traded that token to its goal and unlocked it (14,173 units).
  Every signature is in `deployments/devnet-demo-containment-hook-0.1.1.json`, and the reports of the first token's market are in `programs/containment-hook/conformance/devnet/`.
- **Two runs before it stopped early**, each leaving its first token contained, which `contained.ts` unlocked by its deadline: one because LuLu kept the freshly rebuilt `pipeline-check` off the network until the owner allowed it, one on a dropped connection, which the scripts now retry like a rate limit (`chain.ts`, `isTransientRpcError`).

Release 0.2.0, buy wall markets as home markets ([#316](https://github.com/imDev2023/testing-pipeline/issues/316), hardened in [#374](https://github.com/imDev2023/testing-pipeline/issues/374)), replaced it on 2026-12-10, by [the redeploy and a contained token homed on a buy wall market](https://github.com/imDev2023/testing-pipeline/issues/375):

- **Deploy.** `scripts/deploy-devnet.sh containment-hook` from a clean checkout of `9918d59`, after `--build-only --out` (executable hash `fe0e8d1e1ebd0ac296923ad8ed62642519569377db24bedffb80f08f0d0276f8`, 220,544 bytes; the upgrade sized the program's data to it, from 221,296 bytes) and all 231 hook tests on those bytes beside the buy wall AMM's verified bytes, ran the hook's release gate: it served all 12 configs on devnet (1 still contained), and bound, seeded and traded a fresh mint on a tax market and on a buy wall market on devnet's buy wall AMM 0.2.2 (`deployments/release-gate/containment-hook/devnet-531481069-fe0e8d1e.json`); then it upgraded the program over TPU in slot 531,481,178, signature `2k3XT2dx8HPTy5hqPm8qPBUvTAgQ66mceP5JKcGiY7S82FHS5NVbgUNK6GUxYBpJTDcCxENumMS5yoLDH228x5oh`, no buffer left.
- **The hook's bytes and the buy wall AMM's version (C049 of #374).** Two more verified builds of the hook from throwaway commits off `9918d59` settled it: with only a buy wall AMM log line changed, the hook's hash stayed `fe0e8d1e…`; with the buy wall AMM's crate version moved to 0.2.3 as well, it became `dd803fe6…`, since the version enters the crate's metadata hash and with it the hook's symbols, as a lock bump does; so every buy wall AMM release changes the hook's verified bytes too, and both are rebuilt and verified together.

#### Buy wall home markets

Since [the redeploy and a contained token homed on a buy wall market](https://github.com/imDev2023/testing-pipeline/issues/375), `--home buy-wall` launches a token on a buy wall home market (`docs/spec/containment-hook.md`, "Launch", `HOOK-72`), and `--home` may be given once for every token or once for each, as `--quote-mint` is; a buy wall home is quoted in wrapped SOL only.
It needs the buy wall AMM registered with the router, which its demo does with `--register-only`:

```sh
scripts/local-validator.sh fixtures/test-ledger-375 --rpc-port 8975 --faucet-port 9975 \
  --gossip-port 8977 --dynamic-port-range 8481-8520     # in the background
(cd programs/buy-wall-amm/scripts && node demo.ts --cluster http://127.0.0.1:8975 --register-only \
  --payer ~/.config/testing-pipeline/devnet/wallet.json \
  --upgrade-authority ~/.config/testing-pipeline/devnet/upgrade-authority.json)
cd programs/containment-hook/scripts
pnpm launch --cluster http://127.0.0.1:8975 --launcher ~/.config/testing-pipeline/devnet/wallet.json \
  --home buy-wall --goal 10000000 --deadline $(( $(date +%s) + 86400 )) --unlock goal \
  --pipeline-check ../../../fixtures/pipeline/target/release/pipeline-check
```

Keep `--gossip-port` off the RPC port plus one, where the validator serves its WebSocket: the keeper runner's socket cannot connect there otherwise.
On a buy wall home `pipeline-check` sizes its trades from the vaults, since one list of sizes cannot serve both directions there (a sell of 1,000,000 token units brings nothing and is refused with `ZeroOutput`), and a `round_trip` that skips because no buy succeeded counts as HOOK-47's known failure, beside `quote_matches_swap` failing for the hook's refusal alone.

`contained.ts trade --until-goal` trades a token already launched to its goal in full rounds of a buy of `--buy` and a sell of all of it, each round's sell trimming what the decay credit let its buy lower the inventory cap by, and the keeper runner's `once` acts on what that leaves:

```sh
node contained.ts trade --cluster http://127.0.0.1:8975 --mint <mint> \
  --wallet ~/.config/testing-pipeline/devnet/wallet.json --buy 100000000 --until-goal
(cd ../../../apps/keeper && env -u DATABASE_URL KEEPER_RPC_URL=http://127.0.0.1:8975 \
  KEEPER_DISCOVERY_RPC_URL=http://127.0.0.1:8975 KEEPER_WS_URL=ws://127.0.0.1:8976 \
  KEEPER_KEYPAIR=<a funded throwaway key> node src/main.ts once)
node contained.ts unlock --cluster http://127.0.0.1:8975 --mint <mint> --payer <another key>
```

Rehearsed on 2026-12-10 from fresh validators running devnet's Pipeline 0.4 router and this tree's builds:

- One run with a tax home token and a buy wall home token, both `--unlock goal` with `--pipeline-check`, passed every step; on the buy wall home `create_market`, both `init_fee_account` and `bind` fitted one transaction of 1,156 of 1,232 bytes, the revocation and the seed went in one, the hook refused a wallet-to-wallet transfer and a stake on chain, `pipeline-check` reported 11 pass with the two known failures while contained and 13 pass after the unlock, five rounds of 0.1 SOL took `fees_collected` to 11,940,000 of the goal of 10,000,000, and `unlock` from a fresh wallet took 13,224 units; the tax home's figures were the earlier runs' (133,135,805 of 100,000,000 collected, `unlock` 13,238 units on the new bytes).
- A token launched with `--unlock none`, given ten minutes of decay credit and traded to its goal with `--until-goal`, retired 305,455,553,479 units; `keeper once` sent `settle`, which left 45,818,333,021 owed to the stake pool, and sent no `stream_rewards` while the token was contained; after `contained.ts unlock` from a fresh wallet the next `keeper once` sent `stream_rewards` with all of it.

On devnet on 2026-12-10, after both deploys, one token went the whole way (`HOOK-73`), every signature and address in `deployments/devnet-demo-containment-hook-buy-wall.json` (the launch), `-trades.json`, `-keeper.json` and `-unlock.json`, and `pipeline-check`'s reports in `programs/containment-hook/conformance/devnet-buy-wall/`:

- **Launch** (`--home buy-wall --goal 10000000 --unlock none`, deadline seven days away), from `wallet.json`: mint `6DZGvha4gUoJAJPWRPwBuFzzsG1M5ES1xkcZQEgSY1Dv`, router market `6Aao6UYRgArNtWAcaiNztpSiytApyLACEJgvp1Gjv8tD`, market state `2NcKYA7NTShxQxJZN7Hswb6YVkpcpWEayifD779DAucc`, config `26aAuEmfXdyRSaJqoqCTPo4BbXvvmesCr9FJrRi4D5nn`, stake pool `9cgrnn1L3NYL8EMtxR3pvFcPiReJShTj9w6EgdJQfR1y`.
  The creation with both fee accounts and `bind` was one transaction of 1,156 of 1,232 bytes; the revocation and the seed of the whole supply against 0.2 SOL another; the buy of 0.1 SOL through the router bought 331,103,678,929,531 of the token and the sell back of all but 100 tokens kept 97,764,954 lamports (`Execute` 5,676 and 5,611 units); the hook refused a wallet-to-wallet transfer (`39ZKzRdb…`) and a stake (`4KDXKgEU…`) on chain; `pipeline-check` 0.4.0 in the solana-verify image reported 11 pass with HOOK-47's two known failures while contained.
- **Trades to the goal**, 35 minutes later, with `contained.ts trade --until-goal --buy 100000000`: five rounds took `fees_collected` to 11,940,000 of the goal of 10,000,000, `Execute` 5,676 units on each buy and 5,611 on each sell, and their sells retired 5,326,288,886,937 units.
- **The keeper runner** (`keeper once` with the keeper wallet on its usual settings, Alchemy's free endpoint), while the token was contained: `settle` (`3XSAzAzb…`), which left 798,943,333,040 owed to the stake pool, and both owed fee slots; no `stream_rewards`, since the token was contained (`HOOK-60`, `SUITE-79`).
  The same pass placed two other markets' walls at the race priority fee (`SUITE-80`), 9,030 lamports each, 4,030 of them priority.
- **Unlock** with `contained.ts unlock` from a fresh wallet the deploy wallet gave 0.01 SOL (`Eikq3kKnwXENmwNBbUU7LXBiVYcjCSqeVxPrQwDFE3ob`): by the goal, 14,170 units (`4nJDU5xw…`); the mint keeps its transfer hook extension with the program and the authority both unset, and the config changed only by its unlock time.
- **After the unlock**: the next `keeper once` sent `stream_rewards` with all 798,943,333,040 (`5Crugh1w…`), and `pipeline-check` on the home market reported 13 pass, 0 warn, 0 fail and `exact_out_refund` skipped.

### CI

`.github/workflows/ci.yml`, on every pull request and every push to `main`:

| Job | Runs | Does |
| --- | --- | --- |
| `changes` | always | Decides whether on-chain code changed: `programs/`, `packages/`, `fixtures/pins.env`, the scripts that install, fetch, build, deploy or run it, the pnpm workspace files or the workflow |
| `no keypairs` | always | `scripts/test-check-no-keypairs.sh`, then `scripts/check-no-keypairs.sh` |
| `stable rust` | always | `scripts/test-check-stable-rust.sh`, then `scripts/check-stable-rust.sh`, which refuses any tracked file that builds with nightly or beta Rust (`BAR-47`) |
| `rust` | on-chain changes | The toolchain from `scripts/install-toolchain.sh solana`, the router fixture's test and fetch, the devnet deploy script's test, Pipeline's test programs from `scripts/fetch-pipeline.sh programs` (its clone cached by the pinned `rev`), `cargo fmt --check`, each program's SBF build by its manifest, the buy wall AMM release gate's fourteen stranding test builds (`cargo run -p buy-wall-gate -- test-builds`, `POOL4-44`), clippy with `-D warnings`, the tests, the lending AMM's `mainnet` build with its clippy and unit tests, and the buy wall AMM built with `test-designer-recipient` (a test key as `DESIGNER_RECIPIENT`, `POOL4-39`) into `programs/target/deploy-designer`, with its clippy, unit tests and payout tests |
| `typescript` | on-chain changes | Pipeline's SDK from `scripts/fetch-pipeline.sh sdk`, `pnpm install --frozen-lockfile`, `pnpm typecheck`, and the shared packages' tests (`pnpm --recursive --if-present test`) |
| `kani` | on-chain changes | Every program's Z3 proofs (`programs/*/proofs/*_z3.py`, with `z3-solver` 5.4.1.0), then Kani from `scripts/install-toolchain.sh kani` and `cargo kani --workspace -j --output-format=terse` |
| `canary` | changes to `crates/`, the containment hook (`programs/containment-hook/`, whose rules Canary's checks meet on contained tokens) or any of its build inputs (`programs/mint-rules/`, `programs/tax-amm/`, `programs/Cargo.toml`, `programs/Cargo.lock`, `programs/rust-toolchain.toml`, `scripts/build-programs.sh`, `scripts/workspace-programs.py`), the fixtures' pins or scripts, or the workflow | `scripts/check-canary-paths.py`, which fails when `CANARY_PATHS` misses a build input of the hook, then the toolchain, the router fixture and Pipeline's test programs as `rust` gets them, and Canary's own fixture programs (`crates/canary/tests/fixtures/build.sh`), then `cargo fmt --check`, clippy with `-D warnings` and the tests in `crates/`, and Canary's container image built and its binary started with no network |
| `image registries` | always | `scripts/test-check-image-registries.sh`, then `scripts/check-image-registries.sh`, which refuses any workflow or Dockerfile that pulls an image from Docker Hub (`BAR-54`, [Where CI's images come from](#where-cis-images-come-from)) |
| `gate` | always | Passes only if `changes`, `no keypairs`, `stable rust` and `image registries` passed and, when on-chain code changed, every heavy job passed too, and `canary` likewise when Canary changed; when none changed, they must have been skipped |

`gate` is the one check `main` requires, so a pull request that touches no on-chain code still gets a passing result in a minute.
`scripts/github-settings.sh` makes it required, through a repository ruleset that admins may bypass (so a history rewrite can still be force-pushed), and switches on private vulnerability reporting, which every program's `security.txt` names as its contact.
Both settings need the repository public on GitHub Free; `scripts/make-repo-public.sh` ran it when the repository went public on 2026-11-20, and both are on.

`.github/workflows/advisories.yml` checks every tracked `Cargo.lock` with `cargo audit` (0.22.0) against the RustSec advisory database, failing on any vulnerability or unsound advisory, and every tracked JavaScript lock file with `scripts/js-advisories.mjs` against the npm advisory database, dev dependencies included (`pnpm audit` on `pnpm-lock.yaml`, `npm audit` on `scripts/kamino-devnet`'s and `site/`'s `package-lock.json`), when a lock file changes, every day at 06:41 UTC and on demand; a failed daily run opens an issue or comments on the open one (`BAR-46`, hardening findings H075 and R2T-14 of [#74](https://github.com/imDev2023/testing-pipeline/issues/74), and [#300](https://github.com/imDev2023/testing-pipeline/issues/300)).
Unmaintained crates are only reported, since they come through Solana's and LiteSVM's own dependencies, and so are yanked releases, but `scripts/cargo-advisories.sh`, the Rust half of the workflow, names each lock file that holds one and the daily run opens an issue for them (or comments on the open one), so a session moves those lock files off them (`BAR-52`); a lock file's own `.cargo/audit.toml` may ignore an advisory, each with the reason it cannot reach that tool's users.
All four ignore RUSTSEC-2026-0620, curve25519-dalek 4.1.3's AVX-512 backend, which 4.x picks only when compiled with nightly Rust, because every build that runs the crate uses stable Rust; `ci.yml`'s `stable rust` job runs `scripts/check-stable-rust.sh` on every pull request, which refuses any tracked file that builds with a nightly or beta toolchain (Kani's own nightly aside, which compiles a model and never runs it) (`BAR-47`, [#281](https://github.com/imDev2023/testing-pipeline/issues/281)).
`pnpm-workspace.yaml`'s `overrides` holds an npm advisory's fix where a dependent's own range or pin keeps the vulnerable version, each override scoped to the vulnerable range with its reason and when to drop it beside it: `ws` (GHSA-37g9-w4hg-h9qr, and since [#479](https://github.com/imDev2023/testing-pipeline/issues/479) GHSA-rx28-c24h-x234, GHSA-w7p6-25gg-jppr, GHSA-8862-65x6-997w and GHSA-25qv-j4h4-x525), which `@solana/kit`'s websocket channel and wrangler's miniflare took, since a newer miniflare would move workerd off the one copy LuLu allows, one override per major that has a patched release (8.x to 8.23.4, 7.x to 7.5.16, 6.x to 6.2.9 and 5.x to 5.2.10), so no dependent is moved across a major and a `ws` below 5.x, which no release fixes, is left to the audit to fail on; `scripts/kamino-devnet`'s `package.json` overrides the same 8.x and 7.x ranges in its npm lock (`BAR-49`, [#297](https://github.com/imDev2023/testing-pipeline/issues/297)).
The same rule cleared the dev-only advisories and the Kamino script's (`BAR-51`, [#300](https://github.com/imDev2023/testing-pipeline/issues/300)): a parent's release where one takes the fix (`@opennextjs/cloudflare` 1.20.19 for `glob` and `minimatch`, `cross-spawn` 7.1.2 within eslint's range), else an override beside the others, `terser@>=5.0.0 <5.51.3` and `esbuild@<0.24.3` in `pnpm-workspace.yaml`, and `jayson` 4 and `toml@<5.0.1` in `scripts/kamino-devnet`'s `package.json`.
An npm advisory that no release fixes goes in `scripts/js-advisories.json`, the one ignore list for every JavaScript lock file, with its reason and the condition that ends it; the audit fails once GitHub's advisory database names a patched release for the locked version, and once nothing matches the entry.
The same file lists the known exceptions no audit can see, a copy of a vulnerable package that another bundles inside itself, each with the version of the bundling package it was checked against, and the audit fails once the lock moves that package (`BAR-50`).
Today it ignores `bigint-buffer` 1.1.5 in `scripts/kamino-devnet` (GHSA-3gc7-fjrx-p6mg, which no release fixes), and its one exception is the `ws` that Next 16.4.6 bundles in `next/dist/compiled/ws`, used only by `next dev`, which lists the five `ws` advisories above, until a Next release bundles 8.23.4 or later (16.5.3, the latest on 2026-12-31, does not).
Its first run found `url` 2.5.8 (RUSTSEC-2026-0592), reached through `pipeline-client` in the tests and in Canary, and both lock files moved to 2.5.9; no program's bytes contain `url`.
Auditing `scripts/quote-devnet` then found two more: one fixed by a lock bump, and RUSTSEC-2026-0387 ignored there with its reason.
The daily runs of 2026-12-05 and 2026-12-06 failed on `minimatch` 11.0.9 in `pnpm-lock.yaml` (GHSA-3924-r96c-gp9w, low), which eslint, typescript-eslint and OpenNext's `glob` bring in as dev tools, and the lock moved to 11.0.10 within all their ranges, with no override ([#313](https://github.com/imDev2023/testing-pipeline/issues/313)).
The same runs reported `pin-project-lite` 0.2.17 as yanked in `crates/`, `programs/` and `scripts/quote-devnet`, without failing on it, and all three moved to 0.2.19; in `programs/` it comes only through `js-sys`, a WebAssembly-only dependency, so no program's bytes change.
The daily run of 2026-12-30 failed on `minimatch` 11.0.10 (GHSA-p9q2-3w37-w9wr, moderate), and the lock moved to 11.0.25, the first fixed release, within the same dependents' ranges and with no lasting override ([#477](https://github.com/imDev2023/testing-pipeline/issues/477)).
`pnpm update minimatch@11.0.25 --recursive --depth Infinity` (pnpm 11.0.8) left `minimatch` where it was and moved two unrelated packages, so the move went through a temporary scoped override in `pnpm-workspace.yaml`, `pnpm install --lockfile-only`, then the override taken out of both files and the lock checked with `pnpm install --frozen-lockfile`.
The daily run of 2026-12-31 failed on four `ws` advisories (high) in 8.23.1, in `pnpm-lock.yaml` and in `scripts/kamino-devnet`'s lock (with 7.5.14 under `jayson`), and on four `glob` advisories (three moderate, one low) in 14.0.7, which only OpenNext's build brings in ([#479](https://github.com/imDev2023/testing-pipeline/issues/479)).
The `ws` overrides moved to each major's first release that fixes all four, and `tests/terminal-e2e` pins 8.23.4; two of the `glob` advisories have no 14.x fix, so one override moves OpenNext's `^14.0.6` across the major to 15.0.20 (`BAR-55`): OpenNext calls only `glob` and `globSync`, which 15.x keeps, and its build bundles the same files on either major.
At run time `ws` is reached by wrangler's miniflare under `wrangler dev`, by the e2e suite's stand-in RPC socket, and by `scripts/kamino-devnet`'s `@solana/web3.js`; `@solana/kit`'s channel loads it, and the keeper runner bundles it into `dist/keeper.mjs`, but takes the global `WebSocket` that Node 24 and workerd both have, and neither hosted Worker's bundle holds `ws` code at all.
`scripts/kamino-devnet`'s lock is written with Node 24's npm (`source scripts/toolchain-env.sh`): npm 11.19 under Node 26 also drops two optional peer entries from it.

The first run, on [the PR that added CI](https://github.com/imDev2023/testing-pipeline/pull/102) on 2026-11-12, took 9 minutes from cold caches: `rust` 9 minutes (2 minutes 13 seconds of it compiling cargo-build-sbf, then the SBF build in 44 seconds, clippy in 64 seconds and the test build in 49 seconds), `kani` 3 minutes with Kani's install, `typescript` 28 seconds, and `changes`, `no keypairs` and `gate` a few seconds each.

### Where CI's images come from

Since about 20:20 UTC on 2026-12-16, Docker Hub refuses every anonymous pull from GitHub's runners ("toomanyrequests: too many failed login attempts for username or IP address"): CI never logs in, but the runners share addresses that others' failed logins got blocked ([#450](https://github.com/imDev2023/testing-pipeline/issues/450)).
So CI pulls nothing from Docker Hub: every Docker Hub image comes through `mirror.gcr.io`, Google's mirror of Docker Hub, which needs no login and serves the same images under the same digests, an official image under `mirror.gcr.io/library/<name>` and any other under its own name (`BAR-54`).

| Image | Named in | Pulled by | Pinned |
| --- | --- | --- | --- |
| `mirror.gcr.io/library/postgres:17-alpine` | `.github/workflows/ci.yml` | the `terminal` job's database service | by tag, as before |
| `mirror.gcr.io/library/rust:1.97.1-slim-bookworm` | `crates/canary/Dockerfile`, its build stage | the `canary` job's image build, and `pnpm terminal:deploy` | by tag, as before |
| `gcr.io/distroless/cc-debian12:nonroot` | `crates/canary/Dockerfile`, its runtime stage | the same | by tag, from Google's own registry as before |
| `mirror.gcr.io/library/bash:5.2.37@sha256:49b88208…` | `scripts/test-verified-build.sh`, its stand-in | the `rust` job | by digest |
| `mirror.gcr.io/library/node:24.4.1-bookworm-slim@sha256:36ae19f5…` | `apps/keeper/Dockerfile` | `pnpm --filter keeper image`, not CI | by digest |
| `mirror.gcr.io/library/ubuntu:24.04@sha256:2198e4c6…` | `scripts/ci-runner/Dockerfile` | `scripts/ci-runner/start.sh`, not CI | by digest |

Canary's Dockerfile names no `# syntax=` frontend: its `RUN --mount` cache mounts are syntax that BuildKit, Docker's default builder, has built in, so the build pulls no `docker/dockerfile` image either.
Docker Desktop pulls from the mirror as it does from Docker Hub, so the local commands that build or run these images are unchanged; an image pulled before under its Docker Hub name is pulled once more under the mirror's, its layers shared.
The mirror keeps only images that are pulled often, so before naming a new one, ask it for the manifest, `curl -sI -H 'Accept: application/vnd.oci.image.index.v1+json' https://mirror.gcr.io/v2/library/<name>/manifests/<tag or digest>`, and compare its `docker-content-digest` with Docker Hub's.
The `image registries` job runs `scripts/check-image-registries.sh`, which refuses any workflow or Dockerfile that names an image Docker would pull from Docker Hub: a bare name (`rust:1`, `owner/tool:2`), `docker.io/...`, a `# syntax=` frontend, a `COPY --from=` or `RUN --mount=...,from=` image, a job container, a service, a `docker://` action, or an image named through a variable, which it cannot read; its header lists what it reads.

Two images keep Docker Hub's name, since only the owner's Mac pulls them: `VERIFY_IMAGE` in `fixtures/pins.env`, solana-verify's build image, which each devnet deploy records under that name in `deployments/devnet.json`, and the local Postgres of `packages/terminal-db/docker-compose.yml`, whose container other sessions share.
`.github/workflows/verify-build.yml`, which Aviary dispatches to check a strategy's verified build, runs on GitHub's runners and pulls the image the on-chain record names, or solana-verify's own, through solana-verify; while Docker Hub refuses the runners, such a check fails at its build step.

### CI on the owner's iMac

Since the repository went public on 2026-11-20, CI runs on GitHub's runners, which cost nothing for a public repository: `CI_RUNS_ON` is deleted and the iMac's runners are stopped and unregistered, so a pull request from a fork can never reach them.
The rest of this section is how CI ran before, kept for a private repository.

While the repository is private, GitHub's included Actions minutes run out, and from 2026-11-12 GitHub refused to start any job; so on 2026-11-13 the owner moved CI to the iMac (`BAR-39`).
Both workflows run where the repository variable `CI_RUNS_ON` says, as a JSON list of runner labels, and on GitHub's runners when it is unset:

```bash
gh variable set CI_RUNS_ON --repo imDev2023/testing-pipeline --body '["self-hosted","testing-pipeline"]'   # the iMac
gh variable delete CI_RUNS_ON --repo imDev2023/testing-pipeline                                          # GitHub's runners again
```

The iMac's runners are two Docker containers from `scripts/ci-runner/` (Ubuntu 24.04 with what the jobs take from GitHub's image, and GitHub's runner at a pinned, checksummed release), so the `rust` and `kani` jobs of one run go side by side.
Each has 8 CPUs and 7 GB of Docker Desktop's VM and its own home volume, which keeps its registration and the toolchains, Kani, Z3 and cargo registry the jobs install, so the cache steps run only on GitHub's runners.
No host folder is mounted: a job sees nothing of the Mac's files, keys or `~/.config`.

- `scripts/ci-runner/start.sh` builds the image, registers each runner the first time (with a one-use token from `gh`) and starts them; they restart with Docker Desktop.
- `docker compose -f scripts/ci-runner/compose.yml logs -f` follows them, and `docker compose -f scripts/ci-runner/compose.yml down` stops them and keeps their volumes.
- A job waits in the queue while Docker Desktop is not running, so the iMac must be awake for CI to finish.
- They are for a private repository only: their home volumes outlive each job, so a pull request from a fork must never run on them; `scripts/make-repo-public.sh` deletes `CI_RUNS_ON`, stops the runners and unregisters them before it makes the repository public.
- To start a runner afresh, remove it under the repository's Settings, Actions, Runners, then its volume (`docker volume rm testing-pipeline-ci_runner-1`), and run `start.sh` again.

### The repository and its archive

Since the move of 2026-11-19 ([#167](https://github.com/imDev2023/testing-pipeline/issues/167), decision `SUITE-46`), `imDev2023/testing-pipeline` is a new repository, and the old one is `imDev2023/testing-pipeline-archive`, private for good.
The move was needed because GitHub's read-only pull request refs of the old repository still pointed at commits holding MetalLegBob's profile and the archive of his X posts, and only GitHub Support could delete them.

- The new repository's history is the old one's rewritten without `research/metallegbob.md` and `research/x/`, with the few lines that quoted him reworded, so every commit id changed; the ids in issue comments were pointed at the new commits, the ids inside committed files were not.
- Every issue kept its number, its comments and their dates, its labels, its sub-issues and its blocked-by links; each number that was a pull request is a closed placeholder issue naming the archived pull request and its squash commit, and the pull requests open at the move go on under new numbers, noted on their tickets.
- The archive holds the original pull request pages, their reviews and the history before the purge; read it, never write to it.
- On the owner's Mac, the purge's hooks in the main checkout's git folder refuse, in every worktree, a commit that adds the purged files or the private outreach lines, and a push of any branch that still carries the old history.
  A branch made before the move is moved onto the new history by `git rebase --onto origin/main <the old commit it started from>`.
- `scripts/move-repo/README.md` describes the move and its check, `bash scripts/move-repo.sh check` proves every issue number against the archive and scans every object, issue, comment and revision of the new repository, and `scripts/make-repo-public.sh`, which ran that check first, made it public on 2026-11-20 with the owner's go-ahead.

### Review skills

Stronghold of Security and Book of Knowledge, from MetalLegBob's MIT-licensed [Solana Vibes Kit](https://github.com/MetalLegBob/solana-vibes-kit), are in `.claude/skills/` (commands `/SOS:*` and `/BOK:*` in `.claude/commands/`) at commit `969c43d`, the newest on 2026-11-10.
`scripts/install-review-skills.sh` copies exactly what each skill's own installer copies, without running the kit's code and without the `svk-meta.json` that would make the skills check for updates; it is also how the pin moves.

## Build and test Pipeline

Clone Pipeline into a scratchpad, never into this repo, and note the commit.

These are the steps of Pipeline's CI at `5ad130d` (at `a2d5bfb`, before `scripts/build-programs.sh` and the strategy template existed, the programs were built with one `(cd programs && cargo build-sbf)`):

```sh
git clone https://github.com/MetalLegBob/pipeline.git && cd pipeline && git log -1 --format=%h
source <this repo>/scripts/toolchain-env.sh
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_INCREMENTAL=0

scripts/build-programs.sh            # each program on its own, as solana-verify builds them
cargo fmt --all -- --check && (cd programs && cargo fmt --all -- --check)
cargo test --workspace               # LiteSVM
cargo clippy --workspace --all-targets -- -D warnings
scripts/test-template.sh             # builds and tests templates/strategy against these sources
scripts/test-new-strategy.sh
(cd sdk/ts && npm ci && npm run build && npm test)
(cd templates/strategy/scripts && npm ci && npm run typecheck)
```

| Step | `a2d5bfb` (2026-11-09) | `5ad130d` (2026-11-10) |
| --- | --- | --- |
| Build the programs | 5 programs, sBPF v3 (ELF `e_flags` 3): `pipeline.so` 401,816 bytes, `test_strategy_cp.so` 250,792, `test_strategy_evil.so` 92,208, `test_hook_refill.so` 28,360, `test_hook.so` 25,488; 37 s from clean | the same 5, one at a time: `pipeline.so` 402,544, `test_strategy_cp.so` 250,312, the rest unchanged; 52 s |
| `cargo fmt --check` | both workspaces clean | both workspaces clean |
| `cargo test --workspace` | 425 passed, 0 failed, 0 ignored, in 82 test binaries; 399 s from clean, mostly compiling | 464 passed, 0 failed, 1 ignored (a doc example in `pipeline-check`), in 94 test binaries; 226 s on top of the earlier build |
| `cargo clippy -D warnings` | clean, 38 s | clean, 17 s |
| Strategy template, generator | did not exist | template built and its 4 tests passed (including one that runs `pipeline-check` on a Token-2022 transfer-fee market), 144 s; generator checks passed |
| TypeScript | SDK: typecheck and Prettier clean, 103 tests in 8 files, 2.4 s | SDK: 248 tests in 14 files, 13 s with `npm ci`; template scripts typecheck clean |

`cargo build-sbf` warns that each program declares both `cdylib` and `lib` crate types, which turns off LTO; that is Pipeline's choice and harmless here.

### Pipeline after `a2d5bfb`

Three commits on 2026-11-09 between 20:18 and 22:21 UTC added pieces that overlap this project's products:

- `crates/pipeline-check`, a conformance checker that quotes and trades a market through the real router in LiteSVM, from a strategy's own tests or against a deployed market (`pipeline-check --url devnet --market <MARKET>`), reporting Pass, Warn, Fail or Skip per check.
- Trust facts and a metadata standard in `pipeline-client` (`facts.rs`, `metadata.rs`).
- A strategy template (`templates/strategy`, `scripts/new-strategy.sh`) and reproducible builds with `solana-verify` (`docs/VERIFICATION.md`); `pipeline-strategy-interface` moved from `crates/` to `programs/`.
- A hosted devnet API, `https://pipeline-devnet.up.railway.app` (`docs/API.md`): strategies and markets with trust flags, quotes, unsigned swap transactions, trades, candles and a live event stream, with no keys and per-IP limits.

Devnet's router was redeployed at 21:00 UTC that day (slot 520,510,501).
Its bytes differ from both local builds, which proves nothing: Pipeline's `docs/VERIFICATION.md` says macOS builds differ from Linux ones and makes the Docker build the reference.
Checking which commit devnet runs needs `solana-verify` 0.5.2 or later (this Mac has 0.4.9 in `~/.avm/bin`) and Docker Desktop running; not done yet.
`scripts/quote-devnet` stays pinned to `a2d5bfb`'s crates, where its timings were measured.

### Pipeline 0.2

Devnet's router was upgraded twice on 2026-11-18: in slot 523,711,920 to Pipeline's Release 0.2.0 (`e9fbf1a`), and in slot 523,772,247 to `3fd85ce` ("a swap can never lower the trader's output balance; 10 SOL fee cap").
Each upgrade made the router fixture refuse the dump, so every on-chain CI run stopped at "Fetch devnet's router" until this workspace moved, on 2026-11-19, in one PR from [Tax AMM: deploy on devnet, register with Pipeline and create a demo market](https://github.com/imDev2023/testing-pipeline/issues/66):

- **The router has no pause.**
  `swap`, `create_market` and `register_existing_market` no longer take the config account, and the router's error numbers shifted down.
  Transactions built with Pipeline's 0.1 clients fail on the new router with nothing moved: against it, 470 of 762 of our tests failed before the move, almost all with `AccountDiscriminatorMismatch` on `strategy` in `create_market`, where the accounts had shifted.
- **A swap can never lower the trader's output balance** (`OutputDecreased`, since `3fd85ce`), whatever its minimum; Canary's direct path refuses it too (`CANARY-45`).
- **Custom actions left Pipeline's metadata and SDK.**
  A document with an `actions` section is still valid but draws a warning, and `buildActionInstruction` is gone; our strategies describe their actions under `aviary_actions` instead, which the `strategy-actions` package validates and builds (`BAR-41`).
- `pipeline-strategy-interface` is unchanged (0.1.0), so our programs' source did not change; the crates and the SDK we build with are 0.2.0.

Since 2026-11-22 the workspace is on Pipeline 0.3 (below); until then `programs/Cargo.toml` pinned `rev = "3fd85ce"`, `fixtures/pins.env` pinned its router, and Canary (`crates/`) took `pipeline-check`, `pipeline-client` and `pipeline-quoter` 0.2.0 from crates.io.
Both commits were checked as the bar asks: `solana-verify build` 0.5.2 in Docker with `--arch v3` gave executable hash `7cbf5998a6c93213148cbaa0c12271766d158a2bb839b9d4cc5f5506540004b1` for `e9fbf1a` and `98d3d0377da8e70f9d4e69add25294bb9aab752d1ca1683b0a5bf74bd512c0f5` for `3fd85ce`, each equal to the executable hash of the router devnet ran at the time (its `solana program dump` with trailing zeros removed).
Moving the `rev` changed the workspace's lock for Pipeline's own crates only; the tax AMM still built on the host in 12 seconds.

### Pipeline 0.3

Devnet's router was upgraded on 2026-11-21, in slot 524,761,925, to Pipeline's Release 0.3.0 (`48a6b5f`, "fee mints, route, lookup tables"), without notice; the router fixture refused it, so every on-chain CI run failed at "Fetch devnet's router" until this workspace moved on 2026-11-22 in [Pipeline 0.3](https://github.com/imDev2023/testing-pipeline/issues/194), which also added the daily router pin check (`BAR-43`, "Fixtures" above).

- **Fee mints.**
  Each market has a fee mint: the one its strategy declares after `MarketInfo` in `pipeline_market_info`, or wrapped SOL if the market trades it, or none.
  A trade into the fee mint pays Pipeline's 0.25% out of what arrived, `ceil(received × 25 / 10,000)`, and the trader's minimum applies to what they keep; every other trade pays it on the input as before.
  `swap` takes the fee account of the side that pays and refuses the other (`WrongFeeAccount`), and the swap event and result carry `fee_mint`.
  Our strategies declare none (`BAR-44`), so on every market of ours that trades wrapped SOL a sell now pays Pipeline in SOL: the demo scripts set the minimum to what the trader keeps (the SDK's `keptAfterOutputFee`), the containment hook runs once on such a sell instead of twice and the token's fee account stays empty (`HOOK-35` changed), and Canary values the sale's fee in the mint the router took it in (`CANARY-34` changed) and its direct path takes it from the output as the router does.
- **Markets recorded before fee mints** could not trade until anyone called `migrate_market` (until Pipeline 0.4 removed it, below), which appended the fee mint index to the `Market` account (373 bytes, from 372); our two devnet demo markets were already migrated, each with wrapped SOL (index 1) as its fee mint.
  The containment hook reads the `Market` account only up to the fee authority's bump, so the longer account changes nothing for it.
- **`route`** (up to four exact-in hops in one instruction) and **`record_lookup_table`** (a frozen address lookup table per market) are new; nothing of ours uses them yet.
- `pipeline-strategy-interface` is 0.1.1, additive (`encode_market_info`, `settle_fee_on_output`, `NATIVE_MINT`), so our programs' source did not change; `pipeline-client`, `pipeline-quoter`, `pipeline-check`, `pipeline-events` and the SDK are 0.3.0.
  `pipeline-quoter`'s `amount_out` is now what the trader keeps, and `simulate_swap` takes the fee side.

Since 2026-11-27 the workspace is on Pipeline 0.4 (below); until then `programs/Cargo.toml` pinned `rev = "48a6b5f"`, `fixtures/pins.env` pinned its router, and Canary (`crates/`) took `pipeline-check`, `pipeline-client` and `pipeline-quoter` 0.3.0 from crates.io.
The commit was checked as the bar asks: `solana-verify build` 0.5.2 in Docker with `--arch v3`, in the image `fixtures/pins.env` pins, gave executable hash `4500c2939465439279caa0555123b44b81c63293a35ff36a1932a7cf51c49803` for `48a6b5f`, equal to `solana-verify get-program-hash -u devnet` of the router and to the executable hash of its `solana program dump`.

### Pipeline 0.4

Devnet's router was upgraded on 2026-11-25, in slot 526,051,785, to the router of Pipeline's Release 0.4.0 (`b1e6b6b`, "the router as frozen for audit, and pipeline-cpi"), again without notice; the daily router pin check opened [#227](https://github.com/imDev2023/testing-pipeline/issues/227) the same day, and every on-chain CI run failed at "Fetch devnet's router" until this workspace moved on 2026-11-27.
Release 0.3.1 (`af2e96c`, 2026-11-23) came between, changing only Pipeline's clients and test programs.

- **`migrate_market` is gone**, with the `NotAMarket` error, so the router's last two errors moved down one number (`BadRoute` 6030, `BadLookupTable` 6031); no market on devnet was still in the layout from before fee mints.
  The buy wall and lending release gates no longer migrate one (`POOL4-47` changed), and the buy wall gate's two fixtures, whose router `Market` accounts were saved before fee mints, were moved to the current layout as `migrate_market` moved devnet's.
- Pipeline's `test-hook` derives its validation account and whitelist on every transfer, refusing a transfer without the first as a real hook does, so every lending AMM compute row measured on a hooked test mint rose by about 4,500 units and four of its ceilings rose one step by the headroom rule (`LENDING-27` changed); the tax AMM's, buy wall AMM's and containment hook's ceilings held.
- **A swap's output is read again after the router's fee transfers**, whose transfer hooks run after the swap is measured, and a swap whose output lost more than a fee charged in it is refused (`OutputDecreased`); Canary's direct path refuses it the same way (`CANARY-45` changed, harness `canary/0.4.0`).
- `RouteResult` gains `input_pipeline_fee`; nothing of ours reads `route`'s return data yet.
- The router sizes its cross-program account lists once, so long routes reach the transaction's account limit before its heap.
- `pipeline-client` 0.3.1 resolves a hooked mint's extra-account-meta list itself (`hooks`) and builds a market's lookup table (`create_market_lookup_table`), and the SDK has `createMarketLookupTable` and `lookupTableAddress`.
- `pipeline-strategy-interface` (0.1.1) and `pipeline-events` (0.3.0) are unchanged, so our programs' source did not change; `pipeline-client`, `pipeline-quoter`, `pipeline-check` and the SDK are 0.4.0, and `pipeline-cpi` 0.1.0 (calling the router from a program) is new and unused here.

From 2026-12-15 the workspace was on Pipeline 0.5.1 (below); until then `programs/Cargo.toml` pinned `rev = "b1e6b6b"`, `fixtures/pins.env` pinned its router, the pnpm catalog pinned `@pipeline-sol/sdk` 0.4.0, and Canary (`crates/`) took `pipeline-check`, `pipeline-client` and `pipeline-quoter` 0.4.0 and `pipeline-strategy-interface` 0.1.1 from crates.io.
The commit was checked as the bar asks: `solana-verify build` 0.5.2 in Docker with `--arch v3`, in the image `fixtures/pins.env` pins, gave executable hash `97e6d7d25815764e6fdc23e8296651d13365e969b1571e84bb95324c2fe51aa9` for `b1e6b6b`, equal to `solana-verify get-program-hash -u devnet` of the router and to the executable hash of its `solana program dump`.

### Pipeline 0.5

Devnet's router was redeployed on 2026-12-14, in slot 533,105,071, as the router of Pipeline's Release 0.5.1 (`e36d40b`, "`pipeline_check_seed` for launch targets"), again without notice; the daily router pin check opened [#407](https://github.com/imDev2023/testing-pipeline/issues/407) the next day, and every on-chain CI run failed at "Fetch devnet's router" until this workspace moved on 2026-12-15.
Release 0.5.0 (`73f1b5c`, 2026-12-08) came between, changing only Pipeline's clients, `pipeline-cpi` and its example programs.

- **The router's code is unchanged** since 0.4.0 (no line of `programs/pipeline` differs between `b1e6b6b` and `e36d40b`); its bytes differ only because `pipeline-strategy-interface`, which it links, is now 0.1.2, whose version is embedded in the build.
  Swaps, fees, events (`pipeline-events` 0.3.0, unchanged), accounts and error numbers are what they were, so our deployed programs and Aviary's reads of the router need nothing.
- **`pipeline_check_seed`** (`pipeline-strategy-interface` 0.1.2, `discriminator::CHECK_SEED`, `check_seed_accounts`): a strategy's read-only answer to whether `pipeline_seed_liquidity` would accept a `SeedRequest` with those mints.
  Pipeline's launch curve (Pipeline UBC, `ETrmUeg…`) since its version 1.3, live on devnet since 2026-12-14 in slot 533,098,932, calls it on the graduation target when a token launches, and a launch into a target without it fails; its `pipeline_init_market` also takes the target program and its router registration as two more accounts.
  Our tax AMM answers it since [#409](https://github.com/imDev2023/testing-pipeline/issues/409), with its seeded markets' vaults held by their market state, as UBC's graduation requires since 1.3, and still in 1.5, live since 2026-12-27 (`TAX-67`); the buy wall AMM and the lending AMM answer it the same way since #410 and #411; nothing of ours calls it.
  Aviary counts it among Pipeline's own instructions, as every reader takes them from the SDK's `STRATEGY_DISCRIMINATORS` (`PIPESCOPE-332`), and Canary's `custom_instructions` leaves it out (harness `canary/0.7.2`), since [#422](https://github.com/imDev2023/testing-pipeline/issues/422).
- **Transfer-hook accounts.** `pipeline-client` 0.5 resolves a hooked mint's list as SPL's own resolver does (checked against it in a differential test), never panicking on a hostile list, and `pipeline-check` 0.5 resolves one list per mint from every transfer a swap makes (the trade, the strategy's refund, Pipeline's fee and the payout), reading at most 64 accounts.
  `pipeline_check::hooks::{resolve, Transfer}` are gone for `resolve_all` over `pipeline_client::hooks::HookTransfer`, and Canary moved to it and to the same list per mint, so a hook keyed on each transfer's destination or amount no longer fails Canary's sales that pay Pipeline's fee in the hooked token (`CANARY-76`, harness `canary/0.7.0`).
- The SDK's trust-flag words for `transfer-hook` and `transfer-hook-authority` now say a hook can block sales; Aviary shows the SDK's words (`PIPESCOPE-16`), so its facts change with the next hosted deploy.
  The hosted API refuses an integrator fee rate without an account, and the reverse, with 400; Aviary charges no integrator fee.
- **Metadata account sources.** `account:<name>` names another account of the same section, and `ata:` takes a third part, its token program; Aviary's forms and `aviary_actions` take both since #422 (`PIPESCOPE-333`).
- `pipeline-client` 0.5.1, `pipeline-check` and `pipeline-quoter` 0.5.0, `pipeline-cpi` 0.2.0 and the SDK 0.5.1 are new; `pipeline-events` (0.3.0) is unchanged.

Since 2026-12-19 the workspace is on Pipeline 0.6.0 (below); until then `programs/Cargo.toml` pinned `rev = "e36d40b"`, `fixtures/pins.env` pinned its router, the pnpm catalog pinned `@pipeline-sol/sdk` 0.5.1, and Canary (`crates/`) took `pipeline-check` and `pipeline-quoter` 0.5.0, `pipeline-client` 0.5.1 and `pipeline-strategy-interface` 0.1.2 from crates.io.
The commit was checked as the bar asks: `solana-verify build` 0.5.2 in Docker with `--arch v3`, in the image `fixtures/pins.env` pins, gave executable hash `153c9f4f541776ddb6c9030ef75a76451600fba3837e00f9dec34754940679dc` for `e36d40b`, equal to the executable hash of devnet's router's `solana program dump` and to the hash Pipeline's release names.

### Pipeline 0.6

Devnet's router was upgraded on 2026-12-19, in slot 534,729,004, to the router of Pipeline's Release 0.6.0 (`8f122a8`, "fixes from the fourth Stronghold of Security audit"), again without notice; the daily router pin check opened [#455](https://github.com/imDev2023/testing-pipeline/issues/455) the same day, and the workspace moved that day.
This time the router's code changed, in two places, and nothing of ours needed adapting or redeploying for it.

- **A vault can't be the market's own fee account.**
  `create_market` and `register_existing_market` refuse a market whose strategy declares, as a mint's vault, the market's Pipeline fee account for that mint, under either token program (`VaultIsFeeAccount`, 6032, a new last error, so no other error number moved).
  The check runs only when a market is recorded; older records are not checked again.
  Our strategies declare only vaults they derive from their own market state, so it can never refuse one of their markets.
- **`initialize_config`** emits `ConfigChanged` and takes the event accounts in place of the router's program account; only our test harnesses and the gates' synthetic clusters call it, through `pipeline-client`, so they needed the 0.6.0 client and no change of their own.
- Swaps, routes, fees, events (`pipeline-events` 0.3.0, unchanged) and account layouts are what they were, and so is `pipeline-strategy-interface` (0.1.2).
- **Guidance for graduation targets** (Pipeline's strategy guide, section 9): accept any seed at least as large as the one `pipeline_check_seed` was asked about, at that price or above and with a small tolerance below it, and never use a market state address twice.
  Our three targets do: each seeds through the one validation its check runs, with no upper bound on the amounts.
  Only the buy wall AMM bounds the opening price, and its upper bound is the one `seed_request.rs` already describes, out of reach of any launch of more than a few tens of thousands of token units; no seed it accepts can open below its lower bound.
- **Pipeline UBC 1.4** (`aa953c9`) went live on devnet the same day, in slot 534,732,388, a separate program with its own upgrade.
  Its `graduate` takes the router's record address of the new market (`["market", target, new market state]`, read-only) as its last fixed account, after the system program and before the target's own seed accounts; without it every graduation is refused with `WrongAccount` (6002).
  `tests/terminal-e2e/demo/ubc-launch.ts` passes it since [#456](https://github.com/imDev2023/testing-pipeline/issues/456), and our programs needed no change.
  On devnet on 2026-12-19, one launch made under 1.4 was bought out, graduated and traded both ways in each of Pipeline's example pool (323,269 compute units of the transaction's 600,000), the tax AMM (277,233), the buy wall AMM (323,231) and the lending AMM (326,770), each new market's state the owner of both its vaults; every signature is in `deployments/devnet-demo-ubc-launch.json`.
  With the price check on, a launch whose least pool holds under 20,000,000 / `price_tolerance_bps` raw units on either side is refused (`PoolTooSmallForPriceCheck`; 200,000 at the script's 1%), and so is a target that is either mint's transfer-hook program (`TargetIsTransferHook`).
  Aviary's reading of 1.4's curves is [#457](https://github.com/imDev2023/testing-pipeline/issues/457).
- `pipeline-client`, `pipeline-check`, `pipeline-quoter` and the SDK are 0.6.0, and `pipeline-cpi` is 0.2.1, unused here.

Since 2026-12-24 the workspace is on Pipeline 0.7.1 (below); until then `programs/Cargo.toml` pinned `rev = "8f122a8"`, `fixtures/pins.env` pinned its router, the pnpm catalog pinned `@pipeline-sol/sdk` 0.6.0, and Canary (`crates/`) took `pipeline-check`, `pipeline-quoter` and `pipeline-client` 0.6.0 and `pipeline-strategy-interface` 0.1.2 from crates.io.
The commit was checked as the bar asks: `solana-verify build` 0.5.2 in Docker with `--arch v3`, in the image `fixtures/pins.env` pins, gave executable hash `1a240ae62a47adeffd89caf0062b6daa89ca0a80ead1c3536de26820b93323f8` for `8f122a8`, equal to the executable hash of devnet's router's `solana program dump`.

### Pipeline 0.7

Devnet's router was upgraded on 2026-12-23, in slot 536,336,352, to the router of Pipeline's tag `v0.7.1` (`b6a7a96`, "read the integrator's mint once"), once more without notice; the daily router pin check opened [#464](https://github.com/imDev2023/testing-pipeline/issues/464) the next morning.
Release 0.7.0 (`4835a21`) lets an integrator be paid in the output mint, and `b6a7a96` fixes a flaw Pipeline's own review found in it before any deployment; tag `v0.7.0` never ran on devnet.
The newest commit, `dd2dcb0`, changes only a test.

- **An integrator is paid in the mint their fee account holds.**
  An account in the input mint is paid `ceil(net_sent × rate)` on top of the input, as before; one in the output mint is paid `ceil(received × rate)` out of what the trader received (`pipeline_strategy_interface::output_integrator`, new in 0.1.3); one in neither mint fails with `BadTokenAccount`.
  In a route the fee is charged once, at the first hop that trades the account's mint, where it used to be the first hop's input.
  The router reads the account's mint once, before any other program runs.
- **The swap event gains `integrator_fee_mint`** at its end, the third layout after the one before `fee_mint`.
  `pipeline-events` 0.4.0 and the SDK 0.7.1 read all three; 0.3.0 and the SDK 0.6.0 read none of the new one, so a test harness or indexer on them sees no swaps at all.
  This was the only thing that failed when the workspace at `8f122a8` ran against the new router: the tax AMM's harness (`swap_events`, through `pipeline-events`) found no swap event, which failed `the_counters_equal_the_swap_events_and_the_sum_of_their_taxes` and the containment hook's invariant fuzzer, and 1,356 tests passed.
  Our programs never decode the router's events, so neither they nor their deployed builds are affected.
- **Strategies see nothing new.**
  A fee taken in the output is charged by the router after the strategy's swap, and `pipeline-strategy-interface` only gains the output-side settlement, so no program's source changed.
  `pipeline-quoter`'s `QuoteRequest` and `pipeline-client`'s `hooks::SwapAmounts` take an `integrator_side`; Canary charges no integrator fee and passes `FeeSide::Input`.
- **Aviary** (`packages/terminal-indexer/src/decode.ts`): decoder version 2 indexes swaps in the new layout, and `reindexUnknown` reads again the swaps an older version kept as unknown.
  A swap whose integrator was paid out of the output stayed an unknown event under version 2, until a trade's row recorded the mint; version 3 indexes it ([#465](https://github.com/imDev2023/testing-pipeline/issues/465), `PIPESCOPE-345`).
  Devnet had 4 of those among its 15 swaps in the upgrade's first day.
  Aviary's own trades are unaffected: it passes its fee account only when the trader pays in a fee mint (`PIPESCOPE-11`), so its fee is always on the input.
- `pipeline-client`, `pipeline-check` and `pipeline-quoter` are 0.7.0 (published from `4835a21`; `b6a7a96` changed only the router), `pipeline-events` 0.4.0, `pipeline-strategy-interface` 0.1.3, `pipeline-cpi` 0.2.2 (unused here) and the SDK 0.7.1.
- Pipeline UBC is unchanged since 1.4 (`aa953c9`, slot 534,732,388).

Since 2026-12-28 the workspace is on Pipeline 0.8.0 (below); until then `programs/Cargo.toml` pinned `rev = "b6a7a96"`, `fixtures/pins.env` pinned its router, the pnpm catalog pinned `@pipeline-sol/sdk` 0.7.1, and Canary (`crates/`) took `pipeline-check`, `pipeline-quoter` and `pipeline-client` 0.7.0 and `pipeline-strategy-interface` 0.1.3 from crates.io.
The commit was checked as the bar asks: `solana-verify build` 0.5.2 in Docker with `--arch v3`, in the image `fixtures/pins.env` pins, gave executable hash `a64eba0501c4426e119570284d950a7f16c00dba63f0f9bc2e6bbd1c318f035c` for `b6a7a96`, equal to the executable hash of devnet's router's `solana program dump` and to the one Pipeline's `docs/VERIFICATION.md` names.

### Pipeline 0.8

Devnet's router was upgraded on 2026-12-27, in slot 537,795,909, to the router of Pipeline's tag `v0.8.0` (`c421ee9`, whose code is `5b9290c`'s, "two-step admin change, wrapped-SOL output fix, security.txt", the fixes of the Stronghold of Security audit before mainnet), without notice; the daily router pin check opened [#470](https://github.com/imDev2023/testing-pipeline/issues/470) the next morning.
Pipeline UBC went to version 1.5 in slot 537,795,951, minutes later.

- **The admin changes in two steps.**
  `update_config` no longer takes an admin; `propose_admin(new_admin)` names one, who becomes the admin by signing `accept_admin` (`NotPendingAdmin`, 6033, a new last error).
- **The listing-fee recipient must be a wallet.**
  `initialize_config` takes the recipient as one more account, after the program data, and `update_config` takes it when it changes it; either refuses an account the system program does not own (`BadFeeRecipient`, 6034).
  Only our test harnesses and the gates' synthetic clusters call `initialize_config`, through `pipeline-client`, so they needed the 0.8.0 client and no change of their own; on the 0.7.0 client every harness failed at it.
- **Wrapped-SOL output counts the smaller of its token and lamport increases**, so lamports already in a trader's wrapped-SOL account can't be synced into output during a swap.
  Every strategy of ours pays wrapped SOL by a token transfer, which moves both, and none calls `SyncNative`, so none is paid less.
  Canary's direct swap, which stands in for the router behind the licence seam, measures wrapped-SOL output the same way since this re-pin (`CANARY-45`, harness `canary/0.9.0`), tested with a mode of Canary's fixture strategy that syncs the trader's output after paying it.
- Swaps, routes, fees, events (`pipeline-events` 0.4.0, unchanged) and account layouts are what they were, and no error number moved.
  `pipeline-strategy-interface` 0.1.4 adds only the pending admin's seed, so no program's source changed and none needs a redeploy.
  The tax AMM's, the containment hook's and the fixed-price sale's Mac builds are byte for byte the same at both revs; the other four moved with the rev, as in earlier re-pins.
  The five deployed programs, dumped from devnet (each matching its `executableHash` in `deployments/devnet.json`) and loaded with `SBF_OUT_DIR`, passed all of their 1,113 tests under the new router.
- **Pipeline UBC 1.5** (`pipeline-ubc` `9182bd2`) starts its curve account with a 9-byte prefix (`sha256("account:CurveV1_5")[..8]`, then a layout version, 1), every field one byte later than in 1.4, 982 bytes, and refuses curves from 1.4 and earlier; no instruction gained or lost an account.
  Since [#471](https://github.com/imDev2023/testing-pipeline/issues/471) Aviary's launch reader and the launch demo's curve reads take the layout from that prefix, and Aviary still reads 1.4's curves, as stranded (`PIPESCOPE-346`).
  On devnet on 2026-12-28, one launch made under 1.5 was bought out, graduated and traded both ways in each of the tax AMM (287,745 compute units of the transaction's 600,000), the buy wall AMM (303,743) and the lending AMM (322,282), each new market's state the owner of both its vaults, our programs unchanged; every signature is in `deployments/devnet-demo-ubc-launch.json`.
  1.5 is a verified build: `solana-verify build` 0.5.2 of `9182bd2` with `--library-name bonding_curve --arch v3`, in the image its `[workspace.metadata.cli]` pins (Solana 4.3.0), gives executable hash `2eca495acba22a4e61b8ce41c4977414e7d5fd486c5f1d47f06d0b1320c7dc98`, devnet's program hash.
- `pipeline-client`, `pipeline-check` and `pipeline-quoter` are 0.8.0 (published from `5b9290c`), `pipeline-events` 0.4.0, `pipeline-strategy-interface` 0.1.4, `pipeline-cpi` 0.2.2 (unused here) and the SDK 0.8.0.

`programs/Cargo.toml` pins `rev = "c421ee9"`, `fixtures/pins.env` pins its router, the pnpm catalog pins `@pipeline-sol/sdk` 0.8.0, and Canary (`crates/`) takes `pipeline-check`, `pipeline-quoter` and `pipeline-client` 0.8.0 and `pipeline-strategy-interface` 0.1.4 from crates.io.
The commit was checked as the bar asks: `solana-verify build` 0.5.2 of Pipeline's `programs/` in Docker with `--arch v3`, in the image `fixtures/pins.env` pins, gave executable hash `7025f6279815d5d077c0fcdcf8beaf0b0a24d08cb3c5b88f540513f5246bd87f` for `c421ee9`, equal to the executable hash of devnet's router's `solana program dump` and to the one Pipeline's `docs/VERIFICATION.md` names.

## Devnet

### Wallet

This project's devnet wallet is `~/.config/testing-pipeline/devnet/wallet.json` (mode 600, directory 700), public key `9rYtQM57An5FRiVMkE5aZVRMtq5i1uwN3iiAEjRoywCt`.
It is never committed, and this project does not use Top-pad's (Heat's) devnet bank.
Pass it explicitly: `-k ~/.config/testing-pipeline/devnet/wallet.json` to the Solana CLI, `KEYPAIR=...` to Pipeline's scripts.

Fund it from the CLI, never through a web faucet (owner, 2026-11-10), with the owner's machine-wide `devnet-airdrop` (in `~/.local/bin`, not in this repo), started in the background:

```sh
devnet-airdrop ~/.config/testing-pipeline/devnet/wallet.json --target 12
```

It pulls 1 SOL per request from Alchemy's devnet RPC (key `ALCHEMY_API_KEY` in the shared env file; free tier, so not a paid call), a few per burst, and repeats every 15 minutes until the target.
That is how this wallet went from 1.94 to 12.94 SOL on 2026-11-10: eleven 1 SOL airdrops from Alchemy between 01:25 and 02:18 UTC, two or three per round.
What did not work, on 2026-11-09 and 2026-11-10:

- `solana airdrop` on public devnet: rate-limited from the first request, and now closed (HTTP 410).
- Helius devnet RPC's airdrop: rate-limited, then HTTP 500.
- `devnet-pow` (installed in `~/.cargo/bin`): every proof-of-work faucet on devnet was empty.

Spend devnet SOL only on real devnet transactions and deployments; local runs use `solana-test-validator` or LiteSVM, where SOL is free.

### RPC

Public devnet (`https://api.devnet.solana.com`) with Node 24 is what works for Pipeline's scripts.
Devnet now finalizes in about a second: each of the smoke script's six transactions, confirmed at `finalized`, landed one second after the last.

### Smoke swap

```sh
(cd sdk/ts && npm ci && npm run build)
cd scripts/devnet && npm ci
RPC_URL=https://api.devnet.solana.com KEYPAIR=$HOME/.config/testing-pipeline/devnet/wallet.json node smoke.ts
```

Passed with Node 24.4.1 in 6 seconds: two fresh mints, a constant-product market and its fee accounts, liquidity, account resolution, a quote by RPC simulation (1,000,000 A to 1,993,980 B, 4,927 CU), the swap, and all five event checks (output equals the quote, `net_sent` equals the input, fee 2,500 is 0.25% rounded up, the market matches).
Swap signature: [`5GC4aG6oEphMyrLng9bRb2NLqr3NNPKg1e3XezPSypi4fbyj6aqctZwRVCR6Ynz5ejWMjCSNVfs5nMTHxkvxNn3n`](https://explorer.solana.com/tx/5GC4aG6oEphMyrLng9bRb2NLqr3NNPKg1e3XezPSypi4fbyj6aqctZwRVCR6Ynz5ejWMjCSNVfs5nMTHxkvxNn3n?cluster=devnet) (35,478 CU).
A run costs about 0.015 devnet SOL.

### Quoting with pipeline-quoter

`pipeline-quoter` never touches the network, so `scripts/quote-devnet` feeds it from RPC: it lists the router's markets, or fetches one market, its strategy's bytecode, the accounts the trade reads and the clock, resolves the strategy's accounts, then times the first quote and 10,000 warm quotes.
It takes Pipeline's crates from Pipeline's repository at `a2d5bfb` and calls only `Quoter::quote`, never `simulate_swap`, which runs the BSL-licensed router.

```sh
cd scripts/quote-devnet
cargo run --release -- https://api.devnet.solana.com list
cargo run --release -- https://api.devnet.solana.com <MARKET> [AMOUNT] [INPUT_INDEX] [OUTPUT_INDEX]
```

On this Mac, quoting 1,000,000 units of mint 0 into mint 1:

| Market | Strategy | Fetch (RPC) | Load program | Resolve | First quote | Warm quote mean, p50, p99 | Strategy CU |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `35H28SveyPAVr64VHYYZBif8cbhiXyALPghRxFZcVDSz` | constant product `yRptCd...` | 391 ms, 3 calls | 2.1 ms | 2.8 ms | 188 us | 139, 124, 343 us | 4,902 |
| `2u5ep2aLFzp2SACkG5ZLUrAkEY7vCzm2vL56Q6YiQxb9` | outside builder `9mAV3p...` | 410 ms, 4 calls | 8.6 ms | 59 ms (one RPC round) | 457 us | 216, 195, 495 us | 39,826 |

Warm quotes take about 100 to 220 microseconds on this 2017 Xeon, against the 10 to 20 microseconds Pipeline's integrator guide quotes; a market's first quote costs a few hundred milliseconds of RPC, then nothing more while its accounts stay cached.
The same quote by RPC simulation through the TypeScript SDK (`quoteStrategy`) took 21 ms on a warm connection and 229 ms on a cold one, plus 36 to 286 ms to resolve accounts, and several seconds or connect timeouts while public devnet was throttling.
Both ways gave the same output to the unit (6,946,345,550,466 and 1,993,940); the SDK reports about 25 more compute units because it counts the whole simulated transaction.

Of the 44 markets on devnet at 08:45 UTC, quoting 1,000,000 units of mint 0 into mint 1:

| Strategy | Markets | Quote | Do not quote |
| --- | --- | --- | --- |
| Constant product (example) `yRptCd...` | 20 | 18 (6 of them quote 0 out: their pools are so lopsided, such as 763 trillion units of A against 210 million of B, that the input is worth less than one unit out) | 2: `AccountDidNotDeserialize` (3003) on the `pool` account during account resolution |
| Outside builder `9mAV3p...` | 4 | 4 | none |
| Bonding curve `ETrmUe...` | 12 | none | 9 `WrongStatus` (6004, "Not allowed in the curve's current status"), 3 `CannotFill` (6006, "The curve cannot fill that trade") |
| Pool4 `4ajWF6...` | 8 | none | 6 `AccountDidNotDeserialize` (3003) on `pool` during account resolution, 2 `CannotFill` (6006, "The pool cannot fill that trade") |

RPC simulation through the SDK fails the same way, so these are the markets' own states, not the quoter.
`AccountDidNotDeserialize` on `pool` suggests markets created by an older version of the strategy program, whose state the upgraded program can no longer read.

### Deploy to devnet

Built by [Tax AMM: deploy on devnet, register with Pipeline and create a demo market](https://github.com/imDev2023/testing-pipeline/issues/66) on 2026-11-16 for every program's devnet ticket (`BAR-42`, `TAX-53`, `TAX-54` in `docs/decisions.md`).
The repo is public since 2026-11-20, so the steps below run as written: every metadata URI resolves, the demo checks it with Pipeline's validator before it registers it, and `publish.ts verify` runs at the end of the third step.
A program may also be deployed while a repo is private (owner, 2026-11-19, `BAR-21`), as the tax AMM was: then `--metadata-not-yet-public` lets the demo register a URI that cannot resolve yet, and `verify` waits until the repo is public; on a URI that resolves the flag changes nothing.

`scripts/deploy-devnet.sh <program>` deploys one program from a verified build, from a clean checkout of a commit on `main`:

- it refuses any cluster but devnet (checked by its genesis hash) or a local validator, and on devnet a worktree with changes or a `HEAD` that is not on `origin/main`;
- it builds that commit, exported with `git archive` so nothing uncommitted reaches the bytes, with `solana-verify build --library-name <lib> --arch v3` in the Docker image `fixtures/pins.env` pins (`VERIFY_IMAGE`, the image solana-verify 0.5.2 picks for `[workspace.metadata.cli] solana` 4.3.0; the script refuses when the workspace pins another version);
- it deploys, or upgrades, paid by `wallet.json`, with `upgrade-authority.json` as the upgrade authority, at the address of `<program>.json`;
- it stops unless `solana-verify get-program-hash` on the cluster equals the build's executable hash and the program's upgrade authority is `upgrade-authority.json`'s key;
- it records the program id, the executable hash, the commit, the image, the upgrade authority, the payer and the deploy slot under the program's name in `deployments/devnet.json` (on a local validator, only where `--record` says), moving the program's earlier deploy into its `history`, newest first, so a metadata still naming that deploy passes `tests/published.rs` until it is pinned again;
- an uncommitted `deployments/devnet.json` alone does not count as a change, so several programs can be deployed before their records go through one PR.
- on devnet it signs its write transactions up to `DEVNET_MAX_SIGN_ATTEMPTS` times in all, resending the unconfirmed ones with a fresh blockhash each round, and pays a priority fee of `DEVNET_COMPUTE_UNIT_PRICE` micro-lamports per compute unit, and sends the writes to the validators over TPU, the CLI's default, rather than through the RPC (`DEVNET_SEND_VIA`, which `--send-via rpc` overrides for a network that blocks QUIC to the validators; all three named at the top of the script): the tax AMM's first devnet deploys, on 2026-11-19 and 2026-11-20, sent them through public devnet's RPC with `--use-rpc` and failed three times with "Data writes to account failed: Max retries exceeded", once with the retries and the fee, after only about a quarter of the program had reached the buffer, while over TPU the whole program wrote in 14 seconds; each round waits about a minute for a blockhash to expire, so a deploy during a devnet outage gives up after about 20 minutes.

A deploy that fails part way leaves its buffer account, which holds rent for the program's full size (the three the tax AMM's failed attempts left on 2026-11-19 and 2026-11-20 held 1.74 SOL each).
The script leaves buffers alone, since another program's deploy under the same upgrade authority may be using one; list them with `solana program show --buffers -u devnet --buffer-authority <upgrade authority>` and close each failed one into the wallet with `solana program close <buffer> -u devnet -k ~/.config/testing-pipeline/devnet/wallet.json --authority ~/.config/testing-pipeline/devnet/upgrade-authority.json --recipient <wallet> --bypass-warning`.

`--build-only` builds and prints the hash and sends nothing, `--out <dir>` keeps the built program, and `scripts/test-deploy-devnet.sh` tests the script without the network or Docker (its build's containers: "Verified builds and their containers" below).
The Docker image builds with the Solana 4.3.0 release's cargo-build-sbf and CI with 4.6.0, both on platform tools v1.58, so before a deploy the program's tests run on the very bytes to be deployed: `scripts/deploy-devnet.sh tax-amm --build-only --out <dir>`, then `SBF_OUT_DIR=<dir> cargo test -p tax-amm` from `programs/`.
On 2026-11-16 every tax AMM test, the fuzzer, the compute ceilings and `pipeline-check` among them, passed on the Docker build of `f691993`.
It needs solana-verify 0.5.2 or later, which `bash scripts/install-toolchain.sh verify` installs beside the machine's older one and `toolchain-env.sh` puts first, and Docker Desktop running.
A Docker build from a fresh export fetches and compiles every dependency, 10 to 12 minutes in all on the owner's Mac (the compile itself under 2 minutes), and the first one also pulls the image, 17 minutes then.
Built from `main` at `f691993` on 2026-11-16, the tax AMM's executable hash was `6b92098a176ee863e2176a687e4bac60569348f077d9ae04b71f73a5643e8be5` (341,336 bytes), and two builds from later commits that left `programs/tax-amm` unchanged gave the same hash.
Rehearsed the same day on a local validator started with `SKIP_PROGRAMS=tax-amm scripts/local-validator.sh ...`, so the tax AMM was first deployed by the script, as on devnet: the first deploy and then an upgrade each passed the hash and authority checks and wrote their record (`--record`), the program left upgradeable by `Gf8tq5uE...` and no deploy buffer left behind.

A program's metadata cannot name the commit that holds it, and a squash merge leaves a branch's commits off `main`, so a strategy goes public in three merges (`TAX-54`); for the tax AMM:

1. **The deploy commit.** Merge the tooling, then from a clean checkout of `origin/main`, fund the keys (`devnet-airdrop ~/.config/testing-pipeline/devnet/wallet.json --target 8`, and `--target 1` for `upgrade-authority.json`), and run:

   ```sh
   source scripts/toolchain-env.sh
   scripts/deploy-devnet.sh tax-amm --build-only --out <scratchpad>/verified
   (cd programs && SBF_OUT_DIR=<scratchpad>/verified cargo test -p tax-amm)
   scripts/deploy-devnet.sh tax-amm
   cd programs/tax-amm/scripts
   pnpm demo --cluster devnet \
     --payer ~/.config/testing-pipeline/devnet/wallet.json \
     --upgrade-authority ~/.config/testing-pipeline/devnet/upgrade-authority.json \
     --metadata-uri https://raw.githubusercontent.com/imDev2023/testing-pipeline/<deploy commit>/programs/tax-amm/metadata.json \
     --record <scratchpad>/devnet-demo.json
   ```

   On devnet the demo stops unless the metadata URI resolves and passes Pipeline's validator with zero warnings.
   In a private repo, the first registration, before the metadata is pinned, takes `--metadata-uri https://raw.githubusercontent.com/imDev2023/testing-pipeline/main/programs/tax-amm/metadata.json --metadata-not-yet-public` instead; the demo fetches `origin/main` and checks the copy that link serves.
   It registers the strategy, signed and paid by the upgrade authority, and creates only the demo market, `SOL_MARKET` (`TAX-53`): created with both fee accounts and its seed in one transaction, bought, sold, and paid out slot by slot.
2. **The record.** Take the conformance report and check the router lists the market, with `pipeline-check` from Pipeline's clone (`cargo build --release -p pipeline-check` in `fixtures/pipeline`):

   ```sh
   fixtures/pipeline/target/release/pipeline-check --url devnet --market <demo market> --fail-on-warn --json \
     > programs/tax-amm/conformance/devnet.json
   fixtures/pipeline/target/release/pipeline-check --url devnet --list-markets | grep <demo market>
   ```

   Merge `deployments/devnet.json`, the report, and the README and docs saying where the program is.
3. **The metadata.** Run `node publish.ts pin --report-commit <the record's merge commit>` in `programs/tax-amm/scripts` and merge `metadata.json`.
   Each program's `publish.ts` is a few lines naming the program; the steps are one shared tool, `packages/strategy-publish`, and the checks each program's `tests/published.rs` runs are one crate, `programs/published-check`, whose own tests hold the rules (`BAR-45`, since [the lending AMM's devnet ticket](https://github.com/imDev2023/testing-pipeline/issues/87) on 2026-11-22).
   `pin` fetches `origin/main`, refuses a report or deployed commit not on it, a report commit without the report, a report that differs from the one committed here or that checks other code than the deploy's, and hashes the report as that commit holds it.
   `tests/published.rs` fails if the metadata names a commit other than the deployed one or a report other than the committed one, or if the committed report is of other code than the deploy record's or has a warning or a failure.
   Then point the router at it and check everything published, as anyone would see it:

   ```sh
   pnpm demo --cluster devnet --register-only --payer ... --upgrade-authority ... \
     --metadata-uri https://raw.githubusercontent.com/imDev2023/testing-pipeline/<metadata commit>/programs/tax-amm/metadata.json
   node publish.ts verify --uri <that URI> --market <demo market>
   ```

   Once the metadata is pinned, the demo refuses `main`'s link on devnet, whose content moves with every later change.
   In a private repo, `--register-only` takes `--metadata-not-yet-public` as well, with the metadata commit's URI, and checks that the commit is on `origin/main` and that its copy pins the deploy with its report; `verify` then waits until the repo is public.

   `verify` checks that the URI resolves with zero warnings, every link resolves, the report hashes to its SHA-256, every commit named is on `origin/main`, the router points at the URI, and Pipeline's hosted devnet API shows the strategy with valid metadata and the deployed code hash, and each of the market's mints with exactly the trust flags `tax-amm.md` ("Mint rules") predicts.

A later deploy repeats the three steps: `deploy-devnet.sh` upgrades the program and records the new commit, and `--register-only` points the router at the new metadata.

The tax AMM went to devnet this way on 2026-11-20, while the repo was private:

- **Deploy.** `scripts/deploy-devnet.sh tax-amm` deployed `274038e` from main over TPU, in slot 524,204,276, signature `3zTGypAFRyKormHbfMW2sZHTwjDsZ9thy3AdP6bXAYsmDH2e6znpmYMZYSUkqKomXjfjTMo6MdUh4FASqjTaGdbN`.
  The executable hash is `a48b5e5962290aafe35ced955d0a8a8d6cb5cb63bd0be435fc87935d6c05db59`, which `solana-verify get-program-hash -u devnet` matched.
  Every tax AMM test, 193 of them, had passed on those exact bytes first.
- **Registration and the demo market.** The demo then ran with `--metadata-not-yet-public`:
  - `register_strategy`;
  - the demo market `C5bB3UT6vFGWCqaguWnnhCR9cqn75XYM2PfQqRGR7X3w`, created with both fee accounts and its seed in one transaction of 1,179 bytes;
  - a buy of 0.05 SOL and a sell of 1,000 tokens, each delivering exactly its quote;
  - `distribute` for every slot, each paying exactly what the market state owed.

  Every signature and address is in `deployments/devnet-demo-tax-amm.json`, the run's `--record`.
- **Conformance.** `pipeline-check` 0.2.0 `--fail-on-warn` reported 13 pass, 0 warn, 0 fail and `exact_out_refund` skipped (`programs/tax-amm/conformance/devnet.json`), and `--list-markets` listed the market.
- **Pipeline's hosted API.** It showed the strategy with the deployed code hash, upgradeable, its metadata unreachable until the repo is public, and the market with its own checks passed and the mint flags `tax-amm.md` predicts (`mint-authority` on the demo token, none on wrapped SOL).
- **The metadata.** Pinned to the deployed commit and the report in `407179c`, and the router pointed at it; once the repo was public, `node publish.ts verify --uri https://raw.githubusercontent.com/imDev2023/testing-pipeline/407179c8381c58edf2d6b8b89018665c350f6dbf/programs/tax-amm/metadata.json --market C5bB3UT6vFGWCqaguWnnhCR9cqn75XYM2PfQqRGR7X3w` passed every check on 2026-11-20: the URI valid with zero warnings, every link resolving at a commit on `main`, the report's SHA-256, the router's URI, and the hosted API showing the strategy with valid metadata, the deployed code hash and the flags `upgradeable` and `conformance-report`.

The first upgrade, the hardened build of [the tax AMM's hardening](https://github.com/imDev2023/testing-pipeline/issues/67), went the same way on 2026-11-23:

- **Build.** The `solana-verify` Docker build of `410f4b3` on `main` has executable hash `7891f0a9e5e63b61571765a8823541d4c7fa9da573f98bed81cf1966225666ad`, and all 234 tax AMM tests passed on those bytes (the release gate, the fuzzer, the compute ceilings and `pipeline-check` among them).
  One Docker build failed part way with `can't find crate` and passed when run again ("Known problems").
- **Release gate.** `deploy-devnet.sh` ran `programs/tax-amm/scripts/pre-deploy.sh` on the bytes it built: it copied the seven tax markets then on devnet, at the cluster's slot, and the new build read and quoted every one exactly as the deployed `a48b5e59…` did, one market's large sale refused by both as `InsufficientLiquidity` (`deployments/release-gate/tax-amm/devnet.json`).
- **Upgrade.** Over TPU in slot 525,467,612, signature `3Z9tuqZGQvqxNxNbZop1farYT9K6KGGDewdcFgcXLaMoESgwKhhhU1hVqL5eUwcX34mED9mvK5LuwHGKu2ouZ14T`; `solana-verify get-program-hash -u devnet` gave the build's hash, and the first deploy moved into the record's `history`.
- **Demo.** The demo on devnet pointed the router at `410f4b3`'s metadata and made a new demo market, `4oPAw2WtnusKZxW8aprTc1Ldk3MyhiQdBeRFmfGhFJ9c`, its demo token with no mint authority (`TAX-16`): created and seeded with the hash of its terms (`TAX-59`) in one transaction of 1,211 bytes, bought and sold, each swap delivering its quote, and paid out slot by slot, each exactly what the market owed (`deployments/devnet-demo-tax-amm.json`).
- **Conformance.** `pipeline-check` 0.3.0, rebuilt from the Pipeline clone at `48a6b5f`, reported 13 pass, 0 warn, 0 fail and `exact_out_refund` skipped on the new demo market (`programs/tax-amm/conformance/devnet.json`) and on the first, `C5bB3UT6…`, now served by the new build, and `--list-markets` lists both.

The second upgrade, [#409](https://github.com/imDev2023/testing-pipeline/issues/409)'s `pipeline_check_seed` and a seeded market's vaults held by its market state (`TAX-64` to `TAX-67`), went the same way on 2026-12-16:

- **Build.** The `solana-verify` Docker build of `62ac92c` on `main` has executable hash `2f5fcde5b676b47a478ba7bf8757c2d078c085eaa838d77be5f23df66b358f40` (368,992 bytes), and every tax AMM test passed on the same bytes built from the branch's identical tree; the first Docker build failed with "can't find crate" and the rerun built it.
- **Release gate.** `pre-deploy.sh` copied devnet's tax markets and the new build read and quoted every one exactly as the deployed `7891f0a9…` did (`deployments/release-gate/tax-amm/devnet.json`). Rehearsed first on a local validator holding a graduated market: the gate refused `7891f0a9…` as a candidate, which refuses a seeded market's version 2 (`NewerStateVersion`), and passed the new build.
- **Upgrade.** Over TPU in slot 533,621,416, signature `56LWD4ntkvw7u9tq7WsPkvkd6SUSCfAHLFnPpv2AZU5UnMYWuVycWXot9UCF5B5UNmPpyLuVz9EpuXqsMNgi6Zt6`; the hash on chain matched, no buffer was left, and the program data shrank to the new rent, so `wallet.json` came out 0.84 SOL richer.
- **Demo.** The demo pointed the router at `62ac92c`'s metadata and made a demo market, `AZP9mv7ZPKP3hjRcDP86S1nP5Uf4NrtjAL74nx3RNDFY`, created, seeded, traded and paid out as before (`deployments/devnet-demo-tax-amm-409.json`); `deployments/devnet-demo-tax-amm.json` keeps the demo market Aviary and the devnet tests use.
- **Pipeline UBC 1.3.** With `tests/terminal-e2e/demo/ubc-launch.ts` through Aviary's lookup table (a launch carrying the tax AMM's 224 bytes of seed data is 1,254 bytes as a legacy transaction): a launch into the tax AMM ran its `pipeline_check_seed` inside it (3,765 CU), completed and graduated into it, its market state version 2 and the owner of both vaults, and traded both ways; a launch whose seed data would burn native SOL failed on chain at launch with the tax AMM's `BurnOnNativeSol` (6018); every signature is in `deployments/devnet-demo-ubc-launch.json`.
- **Conformance.** `pipeline-check` 0.5.0, built and run in the pinned image (`VERIFY_IMAGE`) since a binary at a new path gets no network from the owner's firewall, reported 13 pass, 0 warn, 0 fail and `exact_out_refund` skipped on the demo market (`programs/tax-amm/conformance/devnet.json`) and on the graduated market `EAKN3SLU7xH7wcv1DSVS4cPqHC8JzXiotS2MqYRStr8g`, both of the deployed `2f5fcde5…`, and `--list-markets` lists both.

The buy wall AMM goes the same way, with `programs/buy-wall-amm/scripts/` for `programs/tax-amm/scripts/`, and the release gate in front of every deploy (`POOL4-54`): `deploy-devnet.sh` runs any program's `programs/<program>/scripts/pre-deploy.sh` on the bytes it built, before sending anything, and the buy wall AMM's refuses unless the gate has passed that build on that cluster.
So between the build and the deploy, the gate runs on the same build, and its record, in `deployments/release-gate/buy-wall-amm/devnet.json`, goes into the record PR with `deployments/devnet.json`:

```sh
scripts/deploy-devnet.sh buy-wall-amm --build-only --out <scratchpad>/verified
(cd programs && SBF_OUT_DIR=<scratchpad>/verified cargo test -p buy-wall-amm)
(cd programs && cargo run -p buy-wall-gate -- run --cluster devnet --candidate <scratchpad>/verified/buy_wall_amm.so)
scripts/deploy-devnet.sh buy-wall-amm
cd programs/buy-wall-amm/scripts
pnpm demo --cluster devnet --payer ... --upgrade-authority ... \
  --metadata-uri https://raw.githubusercontent.com/imDev2023/testing-pipeline/main/programs/buy-wall-amm/metadata.json \
  --metadata-not-yet-public --record <scratchpad>/devnet-demo.json
```

On devnet the demo creates one market, the worked example's (`POOL4-55`), and walks its whole life through the router: the two trades of the worked example, the wall placed and sold into, `settle`, both handovers, `pay_rewards` and `sweep_fees` for slots 0 and 2 with slot 1 refused; after every step it reads the whole market state back against the spec's formulas, and at the end it checks Pipeline's hosted API quotes the market both ways at the program's own quotes.
After the deploy, `pnpm demo --cluster devnet ... --market <the demo market's state> --trade-only` buys and sells once more and leaves every keeper job due, and `cargo run -p buy-wall-gate -- snapshot --cluster devnet --out programs/buy-wall-amm/gate/fixtures/layout-1-devnet.json` saves that market, with its jobs due, as layout version 1's fixture from a real market (`POOL4-20`); the gate's stranding test needs each fixture to hold a market whose fee slot 2 the deployed build sweeps.
After an upgrade, `pnpm demo --cluster devnet ... --market <the demo market's state>` trades the market and runs its keeper jobs again from its state as read (`POOL4-56`), and `pipeline-check` runs against it again.

Done on 2026-11-20 from `main` at `a941f9c`.
- The verified build's executable hash was `89093fa7feed9f6400cb8b405e0bfe094c1d04327a231b7d1fed449d3c14dac9` (8 minutes in Docker), and all 226 buy wall AMM tests passed on those exact bytes.
- The gate passed it on devnet, with no market there yet and one of its own.
- `deploy-devnet.sh` ran the pre-deploy check, which found that pass, and deployed over TPU in slot 524,228,154; `solana-verify get-program-hash -u devnet` gave the same hash.
- The devnet demo then passed in 86 seconds:
  - the market was created and seeded in one 1,058-byte transaction;
  - the worked example's buy of 1 SOL delivered 90,081,892,629 units, and its sell back 980,099,999 lamports, trimming 39,351,849 units;
  - `place_wall` was refused below the threshold, then after a second buy tipped 123,535 lamports and placed 12,229,983 lamports;
  - the sell into the wall delivered 1,174,222,146 lamports;
  - `settle` burned 20,030,661,544 units and owed 9,722,222 to the rewards;
  - both handovers went through, `pay_rewards` paid 9,722,222 units, and slots 0 and 2 swept 16,704,332 and 4,176,083 lamports, with slot 1 refused with `RecipientUnset`;
  - Pipeline's hosted API quoted a buy of 96,235,009 lamports at 9,814,543,806 units and a sell of 9,999,596,162 units at 94,215,275 lamports, exactly the program's quotes on the same state.
- `pipeline-check --fail-on-warn` on the demo market reported 13 pass, 0 warn, 0 fail and `exact_out_refund` skipped.
- A `pipeline-check` copied from another worktree failed with `getSlot: error sending request` until it was run from the path LuLu already allowed ("Known problems").

The first upgrade, to release 0.1.1 from `main` at `d83e048`, went through the gate on the same day.
- `deploy-devnet.sh buy-wall-amm` first built it (executable hash `e4bd061ef3a7662ad92deed019368d8a89f46fe07b86dc1e8e277aa708aeb5da`) and stopped before sending anything: `REFUSED: no passing release gate run for build e4bd061e…`.
- All 227 buy wall AMM tests passed on those bytes.
- `cargo run -p buy-wall-gate -- run --cluster devnet` replayed the live demo market and a market of its own with them, and passed.
- `deploy-devnet.sh` then found that pass against the deployed `89093fa7…`, upgraded the program in slot 524,292,769, and checked the hash on chain.
- `demo.ts --market GJaWKKtnFXs8CiVDz3WqFwK6hdAZ2VLwh4vpBbEAb9EU` then passed on the upgraded program:
  - the buy lowered the cap by 331,018,518 units and the sell back trimmed 331,018,523;
  - `place_wall` tipped 1,860,835 lamports and placed 738,810,291;
  - the sell into the wall crossed it, and `settle` burned 19,900,480,826 units;
  - `pay_rewards` paid 49,652,777 units, slots 0 and 2 swept 8,685,860 and 2,171,464 lamports, and slot 1 was refused;
  - the hosted API's quotes equalled the program's.
- `pipeline-check --fail-on-warn` reported 13 pass, 0 warn, 0 fail and `exact_out_refund` skipped, on build `e4bd061e…`.
- Two of the day's Docker builds failed part way with `can't find crate for ...` (`syn`, then `solana-epoch-schedule`), and the same commit built cleanly when run again ("Known problems").

Release 0.2.0, which adds staking ([#315](https://github.com/imDev2023/testing-pipeline/issues/315), `POOL4-61` to `POOL4-67`), went to devnet from `main` at `ad6c108` on 2026-12-08, every devnet call through public devnet (`https://api.devnet.solana.com`):
- The solana-verify build's executable hash is `cdb3192c06276879e24a458bdc288dec2cd9a2b319701ca953d144c6b80e038c` (the same from `1414e72`, #328's merge, and `ad6c108`); all 247 buy wall AMM tests passed on those bytes; one Docker build failed part way with `can't find crate for solana_sdk_ids` and the rerun built cleanly ("Known problems").
- `cargo run -p buy-wall-gate -- run --cluster devnet` replayed devnet's 4 buy wall markets and a market of its own with it and passed, every quote as the deployed `e4bd061e…`; `deploy-devnet.sh` found that pass, upgraded the program in slot 530,679,373 (it grew from 431,312 to 501,104 bytes) and checked the hash on chain.
- `pipeline-check --fail-on-warn` on the demo market `7BctWo…` reported 13 pass, 0 warn, 0 fail and `exact_out_refund` skipped, on build `cdb3192c…`; it ran in the solana-verify image (`docker run ... --entrypoint pipeline-check`), built there from Pipeline's clone at `b1e6b6b`, since LuLu holds a freshly built binary off the network ("Known problems").
- The devnet faucets refused every round from 2026-12-06 20:27 UTC, so the deploy wallet was funded from `launch-demo.json` and `upgrade-authority.json` (owner, 2026-12-08), and the demo ran at `--scale 0.35`: a new market seeded with 3.5 SOL and 350,000 tokens, its trades scaled alike, checked against the spec's formulas but not the worked example's numbers, each trim waiting 30 minutes of decay credit (`SCALED_DECAY_WAIT_SECONDS`). Every signature is in `deployments/devnet-demo-buy-wall-amm-staking.json`:
  - router market `jgfHEdmGCUHbGTcwEQtonKoqictfL4RBnWM3SVXQ6fv` (market state `EHd7DkhDBKFnPHiqTJL6xYi9S6Mf4vtw8EBMUrPkT7hN`): the buy lowered the cap by 1,462,384,259 units and the sell back trimmed 1,462,384,249 units and 14,623,841 lamports, enough idle SOL for `place_wall` with no second buy (tip 174,098 lamports, a wall of 17,235,744); `settle` burned 8,208,580,844 units and owed 219,357,638 to the rewards, `pay_rewards` paid them, slot 1 was refused, and the hosted API's quotes equalled the program's;
  - step 17: the new rewards recipient handed its role to the stake pool `HdNVGSzE7pTmpSWZxhQF3wdudZhbrt3JoMbQ3F9XGvrC`, two fresh wallets staked 1,000,000,000 and 3,000,000,000 units, the next trim and `settle` gave 219,965,276 units that `stream_rewards` streamed (with `pay_rewards` refused, `RewardsAreStaked`), and after 20 seconds staker A claimed 2,181 units and staker B 7,091, each exactly the script's own recomputation of the stream; A then unstaked everything with 272 more and its position closed, and B (`ErC9e9NJtAyELhCmPUeduehJP4JeQcPDXv8npWJ2q7kA`) stays staked, the pool streaming to it until 2026-12-15.

Release 0.2.1, the hardening of staking ([#326](https://github.com/imDev2023/testing-pipeline/issues/326), `POOL4-62` to `POOL4-65`, `POOL4-67`, `POOL4-68`), went to devnet from `main` at `6b53d12` on 2026-12-09, every devnet call through public devnet:
- The solana-verify build's executable hash is `b50537c499b1f36cd5434210c358f001f72a4baf277bc506b63b87d3b1ef593c` (506,832 bytes); all 262 buy wall AMM tests passed on those bytes.
- `cargo run -p buy-wall-gate -- run --cluster devnet` replayed devnet's 5 buy wall markets, the staking demo's stake pool and its position, and a market of its own with it and passed every step against the deployed `cdb3192c…`, its record naming the stake pool; `deploy-devnet.sh` found that pass, upgraded the program in slot 531,197,523 (it grew from 501,104 to 506,832 bytes) and checked the hash on chain, no buffer left.
- The deploy wallet was lent 3.8 SOL by the coordinator from `keeper.json` and `e2e-sender.json` (the faucets refused again) and paid it back once the upgrade's buffer rent had returned.
- `pnpm demo --market` ran again on the staking market `EHd7Dkh…` (`deployments/devnet-demo-buy-wall-amm-staking-0.2.1.json`): its trades, keeper jobs and books against the spec's formulas, and step 17 with the existing pool: `stream_rewards` added 10,507,413,194 units to what was left over the new weighted window (602,820 seconds, not a fresh 604,800), two fresh stakers claimed 65,738 and 200,445 units, each exactly the script's own recomputation, and staker A unstaked with 5,063 more, its position closed.
- `pnpm demo --market` ran again on the demo market `GJaWKK…` (step 17 skipped: its rewards go to a wallet), and `pipeline-check --fail-on-warn` on it, in the solana-verify image, reported 13 pass, 0 warn, 0 fail and `exact_out_refund` skipped, on build `b50537c4…` (`programs/buy-wall-amm/conformance/devnet.json`).

Release 0.2.2, whose seed admits a contained token's home market (`POOL4-48`, [#316](https://github.com/imDev2023/testing-pipeline/issues/316) and its hardening [#374](https://github.com/imDev2023/testing-pipeline/issues/374)), went to devnet from `main` at `9918d59` on 2026-12-10, by [the redeploy and a contained token homed on a buy wall market](https://github.com/imDev2023/testing-pipeline/issues/375), before the hook's release 0.2.0, as the hook's gate requires (C005 of #374):
- The solana-verify build's executable hash is `46273832834c13ab2ca907eeb9197d5d0968d4906573e15bfc56f880fbc79f90` (512,152 bytes), the hash #381 reported for `main`; the first Docker build failed part way with `can't find crate` and the rerun built cleanly ("Known problems"); all 265 buy wall AMM tests passed on those bytes.
- `cargo run -p buy-wall-gate -- run --cluster devnet` replayed devnet's 5 buy wall markets and the staking demo's stake pool, made and traded a market of its own and a contained token's market of its own with this tree's hook build (`ef4e330d…`), and passed every step against the deployed `b50537c4…`; `deploy-devnet.sh` found that pass, upgraded the program in slot 531,479,984 (signature `2yXtUPUAEcQUVSduQkBxrwfhG7M8zHtDQ3vCoLcJHLjfTsLwZAdPqroUThPG2Mb1nyHkCUR1McBc8xiz2q9Sd8ZP`; it grew from 506,832 to 512,152 bytes) and checked the hash on chain, no buffer left.
- The deploy wallet's SOL came from its own wrapped SOL account's spares, 2.5 SOL unwrapped through a temporary account (devnet's rent was about 2,576 lamports a byte, so the buffer held about 1.32 SOL, returned by the upgrade).
- `pnpm demo --market GJaWKKtnFXs8CiVDz3WqFwK6hdAZ2VLwh4vpBbEAb9EU` passed on the upgraded program with the router left on the pinned metadata (`deployments/devnet-demo-buy-wall-amm-0.2.2.json`): its trades, keeper jobs and books against the spec's formulas, and Pipeline's hosted API quoting it as the program does; `pipeline-check --fail-on-warn` on it, built and run in the solana-verify image, reported 13 pass, 0 warn, 0 fail and `exact_out_refund` skipped, on build `46273832…` (`programs/buy-wall-amm/conformance/devnet.json`).

The upgrade of [#410](https://github.com/imDev2023/testing-pipeline/issues/410), `pipeline_check_seed` and a seeded market's vaults held by its market state (`POOL4-74` to `POOL4-78`), went to devnet from `main` at `1e28b80` on 2026-12-16, with the containment hook rebuilt and upgraded beside it (C049), every devnet call through public devnet:

- **Build.** The `solana-verify` build's executable hash is `9f64ec852bb2a8fc6e783e90f0b78fa24b5d6ee0192c3ac7611cbde318e06ada` (532,928 bytes) and the hook's `750b59af6f2131833ea505d77e1ce82606a0c7a659bdeaa7484ca0e913d21c1c`; all 289 buy wall AMM tests and 232 hook tests passed on those bytes; the hook's Docker build failed twice with `can't find crate` and built on the third run, each failed run leaving a container.
- **Release gate.** `cargo run -p buy-wall-gate -- run --cluster devnet` replayed devnet's 8 buy wall markets, their stake pools, a market of its own and a contained market of its own and passed against the deployed `46273832…` (one claim failing as it does under that build). Rehearsed first on a local validator holding a graduated market: the gate refused `46273832…` as a candidate there (`NotAMarket` on every step of the version-2 market) and passed this build.
- **Upgrades.** The buy wall AMM over TPU in slot 533,738,906, signature `4Wb6EhHjK9Nyqj1RUe75TCnsG6bpiR8pWBEKWWjxYcGeicqYg8kcoeyS7zDBptx8MELC2wtMYcrHjkpgokHHtF2Y`, its program data grown from 512,152 to 532,928 bytes; then the hook, after its gate served all 15 configs (2 still contained), in slot 533,740,271, signature `4tX7by1maDAGtUSh4AqHyJJPbQCpLLZCKZPEcfjZrwmnk3bB5HCMcTPFgCLen4CebRwuxgKmx4QHCZQ25F4qscby`; both hashes matched on chain and no buffer was left. The coordinator lent `wallet.json` 3 SOL from `keeper.json` and `e2e-sender.json` (the airdrops refused all day), repaid once both buffers' rent had returned.
- **Pipeline UBC 1.3.** With `tests/terminal-e2e/demo/ubc-launch.ts` and the seed data of `programs/buy-wall-amm/scripts/seed-data.ts` (106 bytes, no lookup table needed): a launch into the buy wall AMM with a 0.15 SOL threshold ran its `pipeline_check_seed` inside it (16,432 CU), was bought out, graduated into it (market `Deq61AzsKqUKMaWYa5rooC5bU1pq2bU319RtKaY5vcBi`, its market state `6J9Sf58H…` at layout version 2 and the owner of both vaults, no delegate, no close authority) and traded both ways; a launch with a 0.03 SOL threshold, less than `MIN_SEED_LAMPORTS`, failed at launch with `SeedTooSmall` (6019) in slot 533,740,516. Every signature is in `deployments/devnet-demo-ubc-launch.json`.
- **Fixture.** `cargo run -p buy-wall-gate -- snapshot --cluster devnet` saved devnet's 9 buy wall markets, the graduated one among them, as `programs/buy-wall-amm/gate/fixtures/layout-2-devnet.json`, layout version 2's real fixture (`POOL4-20`).
- **Conformance.** `pipeline-check` 0.5.0, built and run in the pinned image (`VERIFY_IMAGE`), reported 13 pass, 0 warn, 0 fail and `exact_out_refund` skipped on the demo market `7BctWo…` (`programs/buy-wall-amm/conformance/devnet.json`) and on the graduated market `Deq61Azs…`, both on `9f64ec85…`.

The upgrade of [#411](https://github.com/imDev2023/testing-pipeline/issues/411), release 0.1.2 of the lending AMM, `pipeline_check_seed` and a seeded market's vaults and cToken account held by its market state (`LENDING-113` to `LENDING-119`), went to devnet from `main` at `00752ca` on 2026-12-16:

- **Build.** The `solana-verify` build's executable hash is `a4670261bbc87470dfe19b19190b90a92f1ba8314e15ada64058096341516391` (486,088 bytes), and all 279 lending AMM tests passed on those bytes (`SBF_OUT_DIR=<that build> cargo test -p lending-amm`).
- **Release gate.** `cargo run -p lending-gate -- run --cluster devnet` at slot 533,865,147 replayed devnet's 7 lending AMM markets, then made its own two, the router one and the seeded one, and passed against the deployed `7502dd6f…`, the only failed steps three `rebalance` calls refused with `BelowMinRebalance` (6035) as under that build (`deployments/release-gate/lending-amm/devnet.json`).
- **Upgrade.** Over TPU in slot 533,866,207, signature `2as4o3FJVs1kCf5oQPnFtdy4jpvgjjpn17mXCoxWHzypV2v4zKVsYfLd8hDjQqWrXuN4WSLc3xTaWXUJLCa5TeMN`, the program data grown from 474,664 bytes; one write round failed and the CLI resumed it, and the buffer it named was consumed by the upgrade. `wallet.json` paid; the coordinator's 0.6 SOL loan from `keeper.json` went back after it.
- **Pipeline UBC 1.3.** With `tests/terminal-e2e/demo/ubc-launch.ts`, seed data `011e00` (`{ lent_index: 1, lp_fee_bps: 30 }`) and `RPC_URL` on Alchemy's free devnet RPC, since public devnet answered 429:
  - a launch into the lending AMM with a 0.05 SOL threshold ran its `pipeline_check_seed` inside it (5,684 CU), was bought out with 0.06 SOL and graduated into it through Aviary's table `3s6YeC…` and the lending AMM's own, `3jAKvR8N…`, which `ubc-launch.ts lookup-table --target <the lending AMM>` made and froze (1,166 bytes);
  - the graduated market `8yYHrSUTEgYcXD6WLHNCNvRB6q91zebvX5HdgjB7mKCj`'s state `4qWBAjdN…` is version 2 with both vaults and its cToken account its own, with no delegate and no close authority, its WSOL vault holding exactly the 0.05 SOL seeded; it traded both ways;
  - a launch at 201 basis points (`01c900`), sent with `--skip-preflight`, failed on chain at launch with `LpFeeAboveCap` (6011);
  - every signature is in `deployments/devnet-demo-ubc-launch.json`.
- **Conformance.** `pipeline-check` 0.5.0, built from Pipeline's clone at `e36d40b`, reported 13 pass, 0 warn, 0 fail and `exact_out_refund` skipped on the demo market `AMJ4eVWM…` (`programs/lending-amm/conformance/devnet.json`) and on the graduated market `8yYHrSUT…`, both on `a4670261…`, after `scripts/kamino-devnet`'s `refresh` brought the WSOL reserve up to date: before it, with no keeper running, every quote of the demo market, which holds cTokens, was refused with `ReserveStale` (6051).

The lending AMM goes the same way, with `programs/lending-amm/scripts/` and its release gate in front of every deploy, including the first (`lending-pool.md`, "A release gate"):

```sh
scripts/deploy-devnet.sh lending-amm --build-only --out <scratchpad>/verified
(cd programs && SBF_OUT_DIR=<scratchpad>/verified cargo test -p lending-amm)
(cd programs && cargo run -p lending-gate -- run --cluster devnet --candidate <scratchpad>/verified/lending_amm.so)
scripts/deploy-devnet.sh lending-amm
cd programs/lending-amm/scripts
pnpm demo --cluster devnet --payer ... --upgrade-authority ... --record <scratchpad>/devnet-demo.json
```

Before it, `npm run cli -- setup` and `status` in `scripts/kamino-devnet` must report our Kamino lending market unchanged, with the second depositor's 5 SOL in the WSOL reserve, and both reserves' Pyth price accounts must still exist, since klend's `refresh_reserve` reads them.
On devnet the demo walks the whole product on one market, as on a local validator, and steps 28 to 30 (the launchpad) are skipped; step 25's wait is `WITHDRAW_MODE_EXIT_DELAY_SLOTS` of devnet's slots, about an hour, and step 31 asks Pipeline's hosted API to list and quote the market (`LENDING-98`).
Step 27 ends with the buffer back at its target and prints two sales of the token whose output lands just inside and just beyond the buffer, which `pipeline-check --amounts` takes for the checks on both sides of the buffer's edge.
`--hosted-api <router market>` runs step 31 alone on a market an earlier run made, and `--record` writes what a run did even when it stops part way, by a failed check or a thrown error.

The lending AMM went to devnet this way on 2026-11-22 and 2026-11-23:

- **Kamino.** `setup` reported our lending market in place with nothing to create, `layout` matched every offset, and `status` showed the second depositor's 5.0001 SOL in the WSOL reserve, none borrowed and every stop off.
- **The release gate.** The verified build of `25a209c`, executable hash `34f2e33cc46f64f72e065b81318050d94fd99cc9331f77e8a6348b5fa51bfc4c`, built in 172 seconds, and every lending AMM and gate test, 263, passed on those bytes.
  `lending-gate run --cluster devnet` found no market, made and traded one of its own with them, its sale beyond the buffer redeeming 6,000,169,061 lamports from Kamino, exactly its quote, and recorded the pass (`deployments/release-gate/lending-amm/devnet.json`).
- **Deploy.** `deploy-devnet.sh lending-amm` built the commit again, the first try failing with `can't find crate` and the second building the same hash ("Known problems"); the pre-deploy check found the gate's pass, and the program was deployed over TPU in slot 525,242,911, signature `2rK27mtodhzgDZNKM8tSr8EpJJWBift2faAx8ARnk9CFg5io4ZH4P2CmA8gCwHQpV2MyF17RR4kyHzVN12nHQyKb`, with `solana-verify get-program-hash -u devnet` giving the build's hash.
- **The demo.** Its first run registered the strategy and walked steps 4 to 21, then klend refused the test borrower's borrow with `PriceTooOld`: devnet's sponsored Pyth feeds had stopped updating for over 25 minutes, past our reserves' 600-second price max age, which `setup` then raised to a week (`LENDING-40` changed); the second run's borrow landed, and public devnet dropped a connection right after, which the demo now retries.
  The third run passed every step from 4 to 30, 28 to 30 skipped, in about 90 minutes, an hour of it withdraw mode's wait, and stopped at step 31's sale, whose comparison then took the strategy's quote for what the trader keeps; with the comparison fixed, `--hosted-api` ran step 31 alone on the same market and passed (below):
  - the token held no authorities, and the market was created and funded with 0.5 SOL on its lent side in one transaction;
  - `rebalance` lent 447,949,380 lamports for 447,943,772 cTokens and a second one was refused with `WithinBand`;
  - a sale beyond the buffer built from a smaller sale's accounts was refused with `RedeemAccountsMissing`, and with its own accounts redeemed its shortfall inside the swap, the trader receiving exactly the quote;
  - the second wallet's deposit was refused with `ReserveStale` until klend's `refresh_reserve` went first, which works with devnet's Pyth accounts, and it removed in cash, in kind and the lent side alone, redeemed its cTokens at klend and locked shares;
  - with the loan held the lending yield rose from 83 to 140 lamports between slots 525,425,925 and 525,425,935;
  - `rebalance` entered withdraw mode at 1,556,837,980 lamports free, redeeming all 284,303,018 cTokens for 284,306,864, refused to move again until the wait was over, and left it at 5,574,119,164 free, lending 321,367,826;
  - with emergency mode on a sale within the buffer traded, one beyond it was refused by the quote and the swap with `BeyondBuffer`, `rebalance` with `KaminoStopped` and a cash removal with `KaminoCannotPay`, and the second wallet left in kind; with it off a sale beyond the buffer redeemed again and `rebalance` restored the buffer.
- **Pipeline's hosted API** listed the demo market and quoted it: a buy of 5,886,771 lamports at 10,379,899,096 of the token, and a sale of 5,309,366,395 at 2,898,322 lamports kept, each exactly what the program's own quote leaves the trader on the same state (Pipeline 0.3 takes its fee out of a sale into WSOL, so the strategy's 2,905,586 less 0.25%).
  So the API quotes a market whose swaps read another program's account.
- **Conformance.** `pipeline-check --url devnet --market AMJ4eVWMgqc9hZMmKDipbvwU6EQkmAvhUf4F42dNSDuu --fail-on-warn` reported 13 pass, 0 warn, 0 fail and `exact_out_refund` skipped, at its default sizes (`programs/lending-amm/conformance/devnet.json`) and with `--amounts 131473535384,134801897064`, sales paying out 99% and 101% of the buffer, resolving up to 11 strategy accounts and using up to 99,225 compute units; `--list-markets` listed the market.
- A `pipeline-check` built at a new path waited on LuLu until the owner allowed it ("Known problems").

The first upgrade, to release 0.1.1 from `main` at `e8d0221`, went through the release gate on 2026-11-23:

- `deploy-devnet.sh lending-amm --build-only` built it in 155 seconds, executable hash `7502dd6ff76a870edafc231693f9b6c92d0159ae6b9a80bf986a3fce34b31b29`, and `pre-deploy.sh` on that build refused it: `REFUSED: no passing release gate run for build 7502dd6f…`.
- All 264 lending AMM and gate tests passed on those bytes.
- `lending-gate run --cluster devnet` replayed all three live markets, the demo market and the two the stopped runs left, with the deployed `34f2e33c…` as the baseline and the candidate, and a market of its own: 49 steps passed, every quote on the three live markets equal to the deployed build's (on the demo market a buy of 5,886,771 lamports at 10,379,899,096 and a sale of 5,309,366,395 at 2,905,586), and on each market a buy, a sell and a sale beyond the buffer delivered exactly their quotes.
- `deploy-devnet.sh lending-amm` then found that pass against the deployed `34f2e33c…` covering every market, upgraded the program in slot 525,457,447, signature `3hCee6tGQ6nEkWfcMWCNo9xoqDdEzbjFjh66v9wgzcuuNAvKfaDkB22zRs92LXpH2YcSk4ZnueDEaMYBRVhwfQwy`, and checked the hash on chain, which `solana-verify get-program-hash -u devnet` gave too; no deploy buffer was left.
- `pipeline-check --fail-on-warn` on the demo market first refused every quote with `ReserveStale`: nothing had refreshed our WSOL reserve for about 22,000 slots since the demo, beyond the 9,000 a quote allows (`LENDING-92`), which the keeper runner's `rebalance` job will keep from happening ([#96](https://github.com/imDev2023/testing-pipeline/issues/96)).
  `npm run cli -- refresh` in `scripts/kamino-devnet` refreshed both reserves, and it then reported 13 pass, 0 warn, 0 fail and `exact_out_refund` skipped on build `7502dd6f…`, at its default sizes (`programs/lending-amm/conformance/devnet.json`) and with the edge amounts above.
- Pipeline's hosted API showed the strategy with the new code hash (`/v1/strategies/Ewbh5n8pSFuq1ebQkLajDEFjXbX44m3ngPxznfjH1KtG`), and `demo.ts --hosted-api` passed again, the API quoting the market exactly as before the upgrade.
- The metadata was then pinned with `node publish.ts pin --report-commit 2c2478984daa359551ba5f43a148c018080c64cf`: the source and IDL at the deployed `e8d0221`, the report and the README at `2c24789`, which recorded the upgrade, with the report's SHA-256; once merged, `demo.ts --register-only` points the router at the metadata commit's copy and `node publish.ts verify` checks everything published.

### Verified builds and their containers

solana-verify 0.5.2 builds in a container it starts with `docker run --rm -dit <image> bash`, the build folder mounted at `/build`, runs each step in it with `docker exec`, and stops the container only at its own checkpoints, between steps.
A build that failed, or was interrupted while a step ran (a Ctrl-C, a SIGTERM from a parent, a timeout), left its container running for good: on 2026-12-16 ten of them, up for 4 hours to 8 days, were removed by hand from the Docker VM every session on the owner's Mac shares ([#444](https://github.com/imDev2023/testing-pipeline/issues/444)).

So no script calls `solana-verify build` itself: `scripts/verified-build.sh` does, and removes every container the build started, whether it passes, fails or is interrupted, and only those.

- A run's containers are the ones that mount its build folder, run solana-verify's `bash` in the run's image (its `--base-image`, or solana-verify's own `solanafoundation/solana-verifiable-build` when it names none) and were not there when the run began, read from `docker inspect`: never every container of the image, since another session's build may be running beside it, nor another tool's container on the same folder, as a build by hand of a worktree's `programs/` could have beside it.
- It runs solana-verify in the background, so a signal reaches the calling script's traps at once rather than after the build; on an interrupt it stops solana-verify, removing the container so the step it waits on ends, and removes again until solana-verify has gone, so a container it was still starting is caught too.
- A run killed outright (SIGKILL, which no trap sees) cannot clean up, so each run keeps a record (its script's process and start time, read in one locale and time zone whatever the shell's, its folder, its image and the containers already there) in `~/.local/state/testing-pipeline/verified-builds` while it builds, and every verified build first removes the containers of recorded runs whose script is gone; their temporary build folders stay.
- A second build of a folder that a live run is building is refused, even when both start together: one lock beside the records covers each check and record.

`scripts/deploy-devnet.sh` sources it, and with it every deploy, `--build-only` run, release gate rehearsal and single-use AMM ship (`scripts/single-use-amm.mts`, which deploys through `deploy-devnet.sh`).
A build by hand, such as a check of a new Pipeline release's router, runs it as a command: `scripts/verified-build.sh <folder> --library-name <lib> --arch v3 --base-image <image>`, with the options of `solana-verify build`.
The verify-build workflow (`.github/workflows/verify-build.yml`) calls solana-verify itself, since each of its builds runs on a fresh GitHub-hosted runner whose machine, Docker with it, is gone when the job ends.

`scripts/test-verified-build.sh` tests it with Docker: two `--build-only` runs at once, one stopped mid-build by a Ctrl-C to its process group, then the other by a SIGTERM to the script alone; a run killed with SIGKILL whose container the next build removes, run in another time zone and locale than the live build beside it; a failed and a passed build; and two builds by hand of one folder started together, one refused, then the other stopped by a Ctrl-C beside other tools' containers on that folder.
After each, none of that run's containers is left, and the concurrent run's and the other tools' are untouched.
CI runs it with a stand-in solana-verify that drives Docker as 0.5.2 does, in the small `bash` image; `--real` runs it with the real solana-verify, the image `fixtures/pins.env` pins and the tax AMM, in about a minute once the image is pulled.

### Shipping a single-use AMM

A program made by the single-use generator goes to devnet with one command, from a clean checkout of `origin/main` (as above, a separate worktree keeps a working branch free), built by [#338](https://github.com/imDev2023/testing-pipeline/issues/338) (`SINGLE-33`, `docs/spec/single-use-amm.md`, "The generator"):

```sh
source scripts/toolchain-env.sh
node scripts/single-use-amm.mts ship single-use-time-gated
```

- Before it: `scripts/fetch-router.sh`, `pnpm install`, `cargo build --release -p pipeline-check` in `fixtures/pipeline` (or `--pipeline-check <binary>`), Docker running, and the keys funded: `wallet.json` pays the program's rent (0.63 SOL for the time-gated example's 243,160 bytes at devnet's rent on 2026-12-10) and the demo, and `upgrade-authority.json` the 0.01 SOL listing fee.
- It builds Canary's image from `crates/canary/Dockerfile` first, so a Docker problem stops it before anything is spent; then `deploy-devnet.sh`, whose pre-deploy check is the template's `scripts/pre-deploy.sh`, every test of the program on the bytes about to be deployed; then the demo, `pipeline-check --fail-on-warn` (its report written to `programs/<name>/conformance/devnet.json`) and Canary, whose warns must each be named in the spec's "Canary checks" (`SINGLE-34`).
- `--resume` goes on from the demo after a run that stopped once its deploy was recorded, only while the cluster serves exactly the recorded executable hash, so devnet's rate limits never cost a rebuild and an upgrade to the same bytes: the first devnet run, on 2026-12-10, deployed and registered the time-gated example, then public devnet answered the demo's confirmation poll with HTTP 429, and the demo now retries rate-limited requests as the tax AMM's does.
- It writes `deployments/devnet-demo-<name>.json`, even when Canary stops it, and prints the record and metadata merges that follow, with the commands for `publish.ts pin`, the demo's `--register-only` and `publish.ts verify`.
- `--url http://127.0.0.1:<port>` rehearses everything on a validator started with `SKIP_PROGRAMS=<name> scripts/local-validator.sh --rpc-port <port> ...`, funding both keys there by airdrop and writing every record into `--out <dir>`; Canary's container reaches the validator as `host.docker.internal`.
  The first rehearsal, on 2026-12-10, deployed build `41b9f9a6…` after its tests passed on those bytes, and `pipeline-check` reported 13 pass, 0 warn, 0 fail and `exact_out_refund` skipped; Canary passed 14 checks, did not run 3 and warned on `exit_launch_clock` alone, which stopped it until the spec named that warn.

The time-gated example went to devnet this way on 2026-12-10 ([#338](https://github.com/imDev2023/testing-pipeline/issues/338)), every call through public devnet:

- **Deploy.** `ship` from `main` at `f313479` built `41b9f9a697a3b54dac08ca0881b424758a1b2dff4bef3d1439e30767de1497e2` (243,160 bytes, the rehearsals' hash), and its pre-deploy check passed every test of the program on those bytes; `deploy-devnet.sh` deployed it over TPU in slot 531,372,904, signature `NwaENzeT6JyN3CgfaB2aHXu2AniWHueAeqei2JSzn8MWhcxdng88yu2DPz5UsWpbU9SKBsBBpCta71tynuK85sh`, and `solana-verify get-program-hash -u devnet` gave the build's hash.
- **Registration.** `register_strategy`, signed and paid by the upgrade authority, `2Lkh9QUCSC6NgsZoVF3raGYozT5a6WhBLUCtmYC4jhSpTxNQvRMP96ZMcAA8ZpoVARMy2cxqAUapdjDxhQn24ndd`, pointing at `main`'s metadata until it is pinned.
- **The stop.** Public devnet then answered the demo's confirmation poll with HTTP 429 after its market creation had landed (market `EywnjCjYhfncbqkYDM1tik6Scy8e6TkbG33NgXhzaHt7`, created and seeded, never traded); [#385](https://github.com/imDev2023/testing-pipeline/pull/385) made the demo retry rate limits and added `--resume`, and [#386](https://github.com/imDev2023/testing-pipeline/pull/386) let `ship` read the deploy record it had written.
- **The demo.** `ship --resume` from `main` at `b2958dd` went on from the demo: market `3TNXT3XY8AQhUmqvrV7dDQgWtFFMB7nkmWx89LGa4BW1` (market state `EwcXrVzJh4buGSeyH4DnueGxf2PiRNCqBv4t2DgjkYGZ`) created and seeded in one transaction, a buy refused with `BuysNotOpen` before its opening a minute later, then a buy of 1,000,000,000 money units and a sale of 993,039,757 tokens, each delivering exactly its quote at the spec's price.
- **Conformance.** `pipeline-check` 0.4.0 `--fail-on-warn` reported 13 pass, 0 warn, 0 fail and `exact_out_refund` skipped on the demo market (`programs/single-use-time-gated/conformance/devnet.json`) and on the first run's market, and `--list-markets` lists both.
- **Canary.** 14 pass, 3 not run (`contained_mint`, `custom_instructions`, `authority_acts`) and one warn, `exit_launch_clock`, the opening the spec's "Canary checks" names.
  Every signature and address is in `deployments/devnet-demo-single-use-time-gated.json`.
- **Aviary.** On the local run against devnet the strategy page shows the example's card, the guide its entry, and `/single-use` links its strategy page and demo market.
- **SOL.** The deploy and both demo runs took 0.65 SOL from `wallet.json` (1.564 to 0.918, the second demo 0.008 of it) and 0.01 SOL of listing fee from `upgrade-authority.json`; nothing was borrowed.

## Local validator

Pipeline's `docs/DEVNET.md` gives the command, adapted here to this project's wallet (the programs' upgrade authority, so the script initialises the router's config and registers the example strategy itself) and a ledger outside the clone:

```sh
source <this repo>/scripts/toolchain-env.sh
ME=$(solana-keygen pubkey ~/.config/testing-pipeline/devnet/wallet.json)
solana-test-validator --reset --ledger <scratchpad>/test-ledger \
  --deactivate-feature 6TkHkRmP7JZy1fdM6fg5uXn76wChQBWGokHBJzrLB3mj \
  --upgradeable-program PiPEf4fFBpYXCtgfiWgVWzZNXnq2wZ7bnXidJCTwf34 programs/target/deploy/pipeline.so $ME \
  --upgradeable-program yRptCdde1du1JYR2DcNFtLC1fkp5Asd6rE3XSvZoUFx programs/target/deploy/test_strategy_cp.so $ME
# in another shell (agents: start the validator with run_in_background, stop it with TaskStop)
solana -u localhost airdrop 100 $ME
cd scripts/devnet && RPC_URL=http://127.0.0.1:8899 KEYPAIR=~/.config/testing-pipeline/devnet/wallet.json node smoke.ts
```

`--deactivate-feature` switches off SIMD-0268's deeper call limit, which test validators turn on by default but devnet and mainnet do not have yet.

Passed on 2026-11-10 with `solana-test-validator` 4.4.1 and Node 24.4.1, in 126 seconds: config initialised (listing fee 0.01 SOL), strategy registered, market created and funded, quote 1,000,000 A to 1,993,980 B (4,929 CU), the swap (35,488 CU, fee 2,500) and all five event checks.
It is slower than devnet because the script confirms every transaction at `finalized`, which a fresh local validator reaches only after about 32 slots of 400 ms each.
Two things to know:

- The first airdrop, sent seconds after the validator came up, failed with "airdrop request failed"; the same request a few seconds later, and every one after it, went through.
- With a ledger path longer than macOS's 104-character socket limit (any scratchpad path), the validator logs `Unable to start admin rpc service: path must be shorter than SUN_LEN` and its terminal dashboard repeats `admin.rpc does not exist`; RPC, the faucet and the programs work regardless, so it is noise.

## Aviary's local run

Both Workers in `wrangler dev` against the Docker Postgres and devnet, from the project's `.env`, where every terminal ticket builds and verifies first; once its PR has merged, its pages are checked on the hosted deployment too ("Aviary's hosted devnet deployment" below; `docs/spec/pipescope-architecture.md`, Build tickets; `PIPESCOPE-96`).

Node 24 (`source scripts/toolchain-env.sh`), Docker, and the project's `.env` in the main checkout, which direnv loads after `~/.config/env/global.env` (`.env.example` names its values):

- `RPC_URL=https://devnet.helius-rpc.com/?api-key=${HELIUS_API_KEY_PIPELINE}`: Aviary's own Helius key (the shared `HELIUS_API_KEY` ran out of credits on 2026-11-24); direnv expands it, and nothing prints it.
- `DATABASE_URL=postgres://terminal:terminal@127.0.0.1:5462/terminal`: the Docker Postgres.
- `NEON_DATABASE_URL`: the hosted deployment's Neon database, its direct connection string, read only by `pnpm terminal:deploy` (`PIPESCOPE-170`).
- `GH_ACTIONS_TOKEN`: the verified builds' GitHub token (#128), which `terminal:dev:api` passes to the local API only with `TERMINAL_API_VERIFIED_BUILDS=1`, so a local run, the Playwright suite's included, dispatches no real build unless asked to.
- `TELEGRAM_BOT_TOKEN` and `TELEGRAM_WEBHOOK_SECRET`: the working bot's token and webhook secret (#131), which `terminal:dev:api` passes on only with `TERMINAL_API_TELEGRAM=1`, so a local run, the Playwright suite's included, never takes an update as the real bot; `CANARY_ATTESTER`, set by hand, only with `TERMINAL_API_CANARY_ATTESTER=1`.
  wrangler takes every secret `wrangler.jsonc` declares from the shell, so `apps/terminal-api/scripts/devArgs.ts` empties each one but `RPC_URL` unless its switch is set, and a secret declared later stays out until it is given a switch there (#365); `tests/devnet`'s LocalApi does the same.

Run every `wrangler dev` with `MINIFLARE_WORKERD_PATH=/Users/fisd/.local/share/testing-pipeline/bin/workerd-1.20261119.1`, the one workerd the owner's firewall lets reach devnet.

In a worktree without its own `.envrc`, prefix each command with `direnv exec "<main checkout>"`.

```sh
pnpm --filter terminal-db db:up      # the Postgres container, terminal-postgres on 127.0.0.1:5462, shared by every worktree
pnpm terminal:db:migrate             # apply packages/terminal-db/migrations to DATABASE_URL
pnpm terminal:dev:api                # terminal-api on http://localhost:8811, with --test-scheduled
pnpm terminal:dev:web                # terminal-web built through OpenNext and run on http://localhost:3111
```

- `terminal:dev:api` hands `wrangler dev` the database as `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` and `RPC_URL` through the environment, never on a command line; `wrangler.jsonc` declares `RPC_URL` and the owner's secrets as required, and `scripts/devArgs.ts` passes each owner secret on empty unless its switch is set (above, PIPESCOPE-306).
  `curl localhost:8811/health` shows the database, the slot and the Worker's version; `curl "localhost:8811/__scheduled?cron=*+*+*+*+*"` fires the cron.
- `terminal:dev:web` builds the production bundle first; `pnpm --filter terminal-web dev` is the faster Next.js dev server on the same port.
- The web app's server reads reach the API over a service binding, so they count against their reader's address (#269, `PIPESCOPE-224`); `wrangler dev` connects it through a registry of running Workers, and each local API registers in one of its own, `.wrangler/registry/<API port>` in the worktree, so the web app finds the API it was built against and never another worktree's.
  `scripts/dev.ts` sets it for the API from `TERMINAL_API_PORT`, and the web app's `scripts/with-api-registry.ts` (which `preview` and `dev` run through) from the port of `NEXT_PUBLIC_API_URL`; start a web app any other way and its pages cannot reach the API, since a Worker's plain fetch never hands the reader's address on.
- `TEST_DATABASE_URL=postgres://terminal:terminal@127.0.0.1:5462/postgres` lets the unit tests make and drop their own databases: `pnpm --recursive --filter 'terminal-*' test`.
- `pnpm terminal:lint` runs ESLint over the terminal's packages, whose TypeScript is 6.0 (typescript-eslint and Next.js do not support 7 yet); the rest of the workspace stays on 7.

### The local devnet RPC relay

Public devnet (`api.devnet.solana.com`) answers 403 to any request carrying `CF-Worker`, which workerd adds to every fetch a Worker makes, so `wrangler dev` cannot reach it directly (#354).
`scripts/devnet-rpc-relay.mts` is a relay on this machine that passes every JSON-RPC request and WebSocket on to public devnet with each `cf-*` header dropped and nothing else changed; it is never deployed.
Use it whenever a local run, the e2e suite or a devnet test would otherwise spend a Helius key: Aviary's own key ran out of credits on 2026-12-08, and the shared one carries the hosted API.

```sh
node scripts/devnet-rpc-relay.mts                  # agents: start it with run_in_background; on 127.0.0.1:8799, or DEVNET_RELAY_PORT
curl -s http://127.0.0.1:8799/__relay              # its status: queued, sent this window, held methods, answers kept
RPC_URL=http://127.0.0.1:8799 <the command>        # the local API, wrangler dev, the e2e suite and tests/devnet, in your own shell (never edit .env)
node --test scripts/devnet-rpc-relay.test.mts      # its tests, which a pull request touching it runs
```

- One relay per machine, shared by every session: if one already runs on the port, starting another says so and exits 0, so start it without checking first; a port held by something else is refused with its number.
  Leave a relay you did not start running, and stop your own with TaskStop only when no other session is using it (`/__relay` shows what is queued).
- It spaces requests under public devnet's per-IP limits (`RELAY.limits` in the script, `PIPESCOPE-291`): at most 90 requests and 36 of one method per 10 s, and each method's own lower limit as the upstream names it in `x-ratelimit-method-limit` (on 2026-12-08: getTransaction and getSignaturesForAddress 10, getBlock 6).
  A request over a limit waits in the queue rather than failing; an upstream 429 holds that method (or every request, when the 429 was not for one method's limit) for its `Retry-After`, then sends the same request again, so no 429 reaches the API.
- Public devnet answers a method it serves none of, Helius's `getTransactionsForAddress`, with a 429 and a method limit of 0; the relay answers it `-32601 Method not found`, so the indexer reads history with `getSignaturesForAddress`, `getTransaction` and `getBlock` as it does on any RPC without Helius's methods (`PIPESCOPE-292`).
- At those limits the router's history (1,462 transactions on 2026-12-08) takes about half an hour to read once, so the relay keeps every `getTransaction` and `getBlock` answer that is not null, once devnet has finalized its slot, in `~/.cache/testing-pipeline/devnet-rpc-relay/answers.jsonl` and answers it from there afterwards (`PIPESCOPE-293`): the first backfill on the machine is slow, every later fresh database fills in seconds.
  `DEVNET_RELAY_CACHE` names another file, or `off`; move the file aside to start afresh.
  On a machine whose cache is cold, the e2e suite's first run fills it: its global setup waits for as long as the backfill keeps moving, up to 90 minutes (an hour on 2026-12-08; a fresh database on the warm cache then took 41 s).
- Public devnet holds every address to 5 live sockets at once (`x-ratelimit-pubsub-limit`), and that address is the whole machine: each local API keeps one open while a page watches, so more than five sessions watching at once find theirs refused, and the indexer opens it again later.
- Its 429 lines name the upstream limit that ran out (`spent: method -1`); "no limit named" means one its answers do not report, such as data per 30 s, and every request waits.
- No key passes through it: it refuses an upstream carrying a query, fragment or credentials (`DEVNET_RELAY_UPSTREAM` names another keyless RPC) and any request with a query string.

### Aviary's hosted devnet deployment

Since [#192](https://github.com/imDev2023/testing-pipeline/issues/192) (2026-11-28; `PIPESCOPE-98`), Aviary runs hosted on the owner's Cloudflare account: `terminal-api-devnet` at https://terminal-api-devnet.rc-labs.workers.dev and `terminal-web-devnet` at https://terminal-web-devnet.rc-labs.workers.dev, each the `env.devnet` of its Worker's `wrangler.jsonc`.
Its database is the Neon project `terminal-devnet` behind the Hyperdrive `terminal-devnet` (query cache off), its caches the KV namespace `terminal-cache-devnet`, its secrets `RPC_URL`, Aviary's own Helius devnet key, `CANARY_ATTESTER`, Canary's attester (`docs/spec/pipescope-canary-attestations.md`, #318), and `GH_ACTIONS_TOKEN`, the verified builds' GitHub token (#128).

```sh
pnpm terminal:deploy                 # both Workers, from a clean checkout of origin/main; --set-rpc-url first puts the .env's RPC_URL as the API's secret; --set-canary-attester puts ~/.config/testing-pipeline/devnet/canary-attester.json as CANARY_ATTESTER; --set-gh-actions-token puts the .env's GH_ACTIONS_TOKEN, the verified builds' GitHub token
pnpm --filter terminal-e2e deployed  # every page on the deployment, 1440, 1280, 390 and 360 px in both themes, into screenshots/deployed-*/
curl https://terminal-api-devnet.rc-labs.workers.dev/health
```

- `pnpm terminal:deploy` (`apps/terminal-api/scripts/deploy.ts`, `PIPESCOPE-171`) refuses a checkout with changes and any commit but `origin/main`'s newest, so what runs is `main` (`--from-branch` deploys a pull request's pushed commit on purpose, to check its criteria before it merges, as #192 did; deploy `main` again once it has merged); checks that the API's secrets are `RPC_URL`, `CANARY_ATTESTER`, `GH_ACTIONS_TOKEN` and nothing that may be another wallet's key or an LLM key; applies the migrations to `NEON_DATABASE_URL`; deploys the API tagged with the commit (its `/health` reports the tag as `version.tag`), builds the web app with the URL wrangler gave the API, checks it for the test wallet and deploys it, tagged with the commit too; and waits until `/health` answers from that commit with Neon and the RPC reachable, and the web's own `/health` (`curl https://terminal-web-devnet.rc-labs.workers.dev/health`, its `version.tag`) from that commit too, since the web Worker is deployed after the API and apart from it (#402).
- `--set-telegram` puts the project `.env`'s `TELEGRAM_BOT_TOKEN` and `TELEGRAM_WEBHOOK_SECRET` as the API's secrets and, once the API is deployed, points the Telegram bot's webhook at it (`apps/terminal-api/scripts/telegramWebhook.ts`, #131); a deployment without them takes no update, and the deploy says so.
- The migrations reach Neon before the new API is live, and a deploy can stop between the two, so a migration must work under the Worker already running.
  A column the code stops using is dropped over two deploys: first it leaves `packages/terminal-db/src/schema.ts` (Drizzle names every column listed there in a bare select and in an insert), with a migration making it nullable if it was not; then, once `/health` names that commit, a migration drops it (#422, #429).
  In between, `pnpm --filter terminal-db generate` adds that drop to any new migration, since the latest snapshot still lists the column: take the line out, and add a test refusing it until the drop's own migration, as #429 did.
- A new value of an enum in the API's contract (`apps/terminal-api/src/contract.ts`), such as a launch stage, takes two deploys too ([#457](https://github.com/imDev2023/testing-pipeline/issues/457)): the API goes live before the web app is built, and a web app from before it refuses a whole answer holding a value it does not know.
  The first deploy carries the contract and the pages that show it, and the second the code that sends it.
- Docker must be running: the API's deploy builds Canary's image (`crates/canary/Dockerfile`) and pushes it to Cloudflare's registry.
  On 2026-11-28 one deploy stopped with `Unauthorized` when wrangler asked for the registry's credentials, after the Worker's new version was already live; running `pnpm terminal:deploy` again passed, so rerun it before anything else.
- Wrangler runs on the owner's `wrangler login`, not the shared `CLOUDFLARE_API_TOKEN`, which may not read Hyperdrive; the script leaves the token out of wrangler's environment.
- `env -u CLOUDFLARE_API_TOKEN pnpm --filter terminal-api exec wrangler secret list --env devnet` lists the API's secrets; `wrangler tail terminal-api-devnet` (the same way) streams its logs.
- A Cron Trigger made by a Worker's first deploy can take up to 15 minutes to fire; the indexer's first run then backfills the router's whole history into Neon.
- Never point a local run, the e2e suite or a demo at `NEON_DATABASE_URL`: their global setups seed test records (Canary results, explanations, keeper records) that the hosted pages would show.

### Neon's daily transfer check

`.github/workflows/neon-transfer.yml` (#283, `PIPESCOPE-252`) runs `scripts/neon-transfer-check.mts` at 06:41 UTC every day: it reads the Neon project `terminal-devnet`'s `data_transfer_bytes` with the repository secret `NEON_API_KEY`, projects it to the end of the month at the rate so far, the rate measured over at least `TRANSFER_WARNING.rateHoursAtLeast` (a day) and the projection never below what is already moved (a project made in its period's last day would otherwise project below its use), writes the figures to the run's summary, and opens an issue (or comments on the open one) when the projection passes `TRANSFER_WARNING`'s share of the free 5 GB.
The real check runs even when the job's self-tests fail, and the job then fails on either.

```sh
bash scripts/set-neon-api-key.sh                                        # by the owner: a new key, aviary-transfer-check-<UTC time>-<random>, that reaches only terminal-devnet, named before it is stored as NEON_API_KEY, never printed (if GitHub refuses the secret it prints the neon api-keys revoke line for the new key); revoke the older one in Neon's console
gh workflow run neon-transfer.yml --repo imDev2023/testing-pipeline     # a check now
node --test scripts/neon-transfer-check.test.mts                        # its tests, which a pull request touching it runs
scripts/test-set-neon-api-key.sh                                        # the key script's test, with stand-in neon and gh
neon api /projects/noisy-bar-93968196                                   # the same figures by hand, on the owner's signed-in neon CLI
```

### Measuring what reads Postgres

Neon's free plan moves 5 GB of data transfer a month (#279, `PIPESCOPE-245`), so what each job and page reads is measured on the local run, as Neon bills it: every byte the server sends.

```sh
DATABASE_URL=<this worktree's database> node apps/terminal-api/scripts/measure-transfer.ts --cron http://127.0.0.1:<API port> --log <file>
DATABASE_URL=<this worktree's database> node apps/terminal-api/scripts/seedSweep.ts      # a sweep of real Canary records on every market, as the hosted database holds
node tests/terminal-e2e/scripts/measure-pages.ts http://localhost:<web port> http://127.0.0.1:8879 / /markets/<m> /strategies/<s>
node tests/terminal-e2e/scripts/burst-home.ts http://localhost:<web port> http://127.0.0.1:<API port> http://127.0.0.1:8879 1000 60
```

- On the hosted deployment, `direnv exec <main checkout> node apps/terminal-api/scripts/hosted-reads.ts --hours 24` counts what `terminal-api-devnet` was asked, by request and by the caller's origin, from its Workers Logs (#304: a terminal built on the public API polling the whole list of markets every 30 s); it needs the global env's `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, Cloudflare writes each address in a path as `REDACTED`, and a long window's counts are sampled.
- `measure-transfer.ts` puts `terminal-db`'s counting proxy in front of the database and prints `PROXY_URL=`: start the API with that as `DATABASE_URL`, and the proxy counts each statement's bytes under the consumer `createDb` names (`indexer:<job>`, `api:<method> <route>`), fires the cron at the start of every minute, logs each minute's bytes by consumer, and answers `GET /totals`, `POST /reset` and `POST /mark?label=` on `MEASURE_PORT` (8879).
- `seedSweep.ts` refuses any database not on this machine, so it never writes test records into Neon.
- `measure-pages.ts` opens each page in headless Chromium and prints the bytes its API reads moved, by route.
- The shared answers (#283, `PIPESCOPE-247`) are read by their `SharedAnswer` objects under the consumer `shared:<method> <route>`; a read for each reader stays `api:<method> <route>`, and an answer's `x-aviary-shared` header says whether it was `read` from Postgres, `kept`, or `stale`.
- `burst-home.ts` plays home page views (the page, then the feed's first page, the strategies and the room's resync), each from an address of its own, spread over the seconds given, and prints each answer's status count and the bytes and reads Postgres moved by consumer.
- `wrangler dev` reloads on every source edit, so a long measurement runs from a checkout of its own commit (`git worktree add --detach <scratch dir> HEAD`), with `WRANGLER_REGISTRY_PATH` set to this worktree's `.wrangler/registry/<API port>` so the web preview still finds it.
- `apps/terminal-api/test/transfer-budget.test.ts` is the check that runs in CI: a day of the jobs and of the page views `TRANSFER_BUDGET` names, on devnet's recorded history.

### Aviary's end-to-end tests

`pnpm terminal:e2e` runs Playwright (`tests/terminal-e2e`) on the local run: it starts both Workers unless they are already up, checks every page at 1440, 390 and 360 px in the light and the dark theme, and saves each page's screenshot to `tests/terminal-e2e/screenshots/<width>-<theme>/` for the PR.
`E2E_RPC` says where the API's RPC goes: `devnet` (the default outside CI) uses `RPC_URL`; `fixtures` (CI's) replays `tests/terminal-e2e/fixtures/devnet-rpc.json` with no network; `record` (`pnpm --filter terminal-e2e record`) runs against devnet and records every answer into that file (`PIPESCOPE-102`).
The first run needs `pnpm --filter terminal-e2e exec playwright install chromium`.
A second worktree runs the suite beside a local run already up by naming other ports: `E2E_API_PORT`, `E2E_WEB_PORT` and `E2E_RPC_PORT` (8811, 3111 and 8812 by default), with `DATABASE_URL` on a database of its own on the Docker Postgres, so one worktree's migrations never meet another's; `scripts/dev.ts` takes its port from `TERMINAL_API_PORT` the same way.
The suite is many readers on one machine, so each project reads the API under a client address of its own, and each test of the local suite under one of its own within it (`tests/terminal-e2e/src/reader.ts`), since the pages' server reads count against their reader (#269); a Worker already up on the run's ports is reused only when it registered in the dev registry of the API's port.
`E2E_API_LOGS=1` keeps the API's own log in the run's output, prefixed `[WebServer]`: the indexer's live socket opening, dropping or no longer answering, and the transactions it reported but could not index.
The live test writes where its swap's time went to `test-results/live-latency.json` and its annotations: confirmation, the API serving it, the page showing it, and whether a reconciliation brought it rather than the live socket (#252).
The API's Durable Objects and caches keep their state in `apps/terminal-api/.wrangler/e2e/<database>/`, so a fresh database starts them fresh: the indexer's live socket counts its hours a UTC day there (`PIPESCOPE-169`), and a day of runs sharing one folder once used up its four (#232).
Before the tests, `src/global-setup.ts` fires the cron and waits for the indexer's first run, which backfills the router's whole history into the database and records every strategy's versions, so the pages have devnet's markets and strategies to show; on the recorded fixtures that history is the one recorded, so a run on an empty database draws the same pages.
It waits for as long as the indexer keeps moving, judged by the database's transactions, markets, mints and versions and the indexer's cursor, so a fresh database gets through at devnet's real limits, and fails when nothing has moved for 6 minutes, longer than one reconciliation page takes at those limits, or after 90 minutes in all (5 on the recorded fixtures), naming the indexer's last error; one job's failure alone does not end it, since the cron runs every job again a minute later (`src/setupWait.ts`, #365); every 30 s it prints where the indexer has got to.
On a devnet run every wait is three times as long as on the recorded fixtures (`WAIT_SCALE` in `src/target.ts`, PIPESCOPE-308): through the relay a read can wait out its 10 s pause after a 429 several times when other sessions share devnet's limits, while CI's fixtures keep the plain waits.
`wrangler dev` fires the cron at the real time and ignores a time passed to `/__scheduled`, so the setup waits for a minute on which only the one-minute jobs are due, and every run asks the RPC the same questions.
The run fails on any uncaught Worker error the API logged while it ran, even when every test passed (#255): the config starts the API with `TERMINAL_API_LOG`, so `scripts/dev.ts` copies wrangler's output to `apps/terminal-api/.wrangler/e2e/<database>.log`, the global setup notes the log's length, and `src/global-teardown.ts` names each `Uncaught` line logged since (`src/apiLog.ts`).
A devnet run that reuses an API already up checks its log only when that API writes it, which the teardown tells by the log growing during the run (the setup's own requests are logged); otherwise it says the log was not checked.
`pnpm --filter terminal-e2e guide:screenshots` (#233, never in CI) takes the how-to guide's screenshots again, from the hosted deployment and the local run on the recorded fixtures, into `apps/terminal-web/public/guide/` and their sizes into `apps/terminal-web/src/content/guide-shots.ts`; run it once a change to a page the guide shows is deployed, with Homebrew's `webp` (`cwebp`) installed; it refuses to start while the two Workers' `/health` tags differ, or the checkout differs from them in anything the two Workers are built from: their folders, every workspace package they depend on, `pnpm-lock.yaml`, `pnpm-workspace.yaml` and `crates/` (Canary's image), tests apart (`src/guideTarget.ts`, #402), so deploy `main` first.

### Canary's container

`terminal-api` runs Canary's binary as a Cloudflare Container (`CanaryContainer`, `crates/canary/Dockerfile`, built from `crates/`), driven by one `CanaryRun` Durable Object per strategy version (#124; `docs/spec/pipescope-architecture.md`, "Canary runner").
`pnpm terminal:dev:api` builds the image with Docker and runs it; Docker must be running.
The Playwright suite and the devnet tests that do not run Canary pass `--enable-containers=false`, so they need no Docker, and CI builds no image for them.
With that flag the runtime refuses to construct the container, so `scripts/dev.ts` and `tests/devnet`'s LocalApi also set `CANARY_CONTAINER_OFF` (`apps/terminal-api/scripts/devArgs.ts`), and each `CanaryRun` then holds no runs and logs one line for each request it lets go (#255); a `wrangler dev` started by hand with the flag passes `--var CANARY_CONTAINER_OFF:true` too.

- `docker build --platform linux/amd64 -t terminal-canary:dev -f crates/canary/Dockerfile crates` builds the image alone (59 MB on 2026-11-23, a distroless base with the binary).
- `pnpm canary:rerun --market <m> | --strategy <s> [--api http://localhost:8841]` re-runs Canary on the local run, signed with the project's devnet wallet, `CANARY_OPERATOR` in `wrangler.jsonc`.
- `GET /v1/markets/<m>/canary`, `GET /v1/strategies/<s>/versions/<slot>/canary` and `.../canary/schedule` show a market's results, a version's roll-up and the runs its object still holds.
- `tests/terminal-e2e/demo/canary-runs.ts` is the local demo: a strategy and two markets on a local validator running devnet's router, an upgrade run on both, and the container killed under the run and resumed by the alarm; its header has the steps (its strategy comes from `demo/build-test-strategy.sh fixtures/canary-demo`).
- `tests/terminal-e2e/demo/telegram-watch.ts` (#134) is the Telegram watch list's demo on the same kind of local run, the API started with a made-up token for the working bot's id, `TERMINAL_API_TELEGRAM=1` and `--var TELEGRAM_API_ROOT` pointing at the Bot API the script plays, so nothing reaches Telegram: chats watch through the webhook, an upgrade's alert and its results reply arrive, and two re-runs (`--var CANARY_OPERATOR` naming the demo's key) show a moved number sending nothing and a changed outcome word one alert; its header has the steps.
- `tests/terminal-e2e/demo/canary-pending.ts` (#125) is the upgrade notice's demo on the same kind of local run, with the web app beside the API: the strategy page and its market pages, read in headless Chromium, carry the notice from the moment the watch records an upgrade until the new version's first results arrive; its header has the steps.
- The Playwright suite runs no container, so its global setup stores real Canary records of five devnet markets (`tests/terminal-e2e/fixtures/canary-records.json`, read by `src/canary.ts`) under the versions the recording holds, and refuses to go on when the recording has moved past them.
  When a strategy among them is upgraded, re-run Canary on its markets on the local run (`pnpm canary:rerun --strategy <s>`), take each market's latest records from `canary_results` (`json_agg(record order by "check")` where `latest` and the new `deploy_slot`) into that file, and record the fixtures again; the API's and the web's own tests keep their dated sweep in `apps/terminal-api/test/fixtures/canary-records.json`, since they read no chain.
  The bonding curve's upgrade of 2026-11-25 stranded the only markets whose buyer could not sell back (the sweeps of 2026-11-23 and 2026-11-24 found no other), so no recorded page shows the trade box's exit-test notice (#75): the market page reads Canary on the server, where Playwright cannot stand in for the API, and the web's own tests cover the notice.
- It calls no model either, so its global setup makes every strategy's explainer key and gives two of them an explanation under their real current key (`apps/terminal-api/scripts/seed-test-explanations.ts`, through `tests/terminal-e2e/src/explanation.ts`): one that passes the validator, and one with markup the validator would refuse, to show it renders as text (#127).
- `tests/devnet/src/canary.test.ts` runs the container against devnet: a sweep of every market measured, conformance against Pipeline's hosted checks, the container's lack of network, and a new market's runs.
- `crates/canary/scripts/measure-instances.sh` times the image capped at the `basic`, `lite` and `standard-1` sizes on recorded snapshots, with no network.
- Locally the container's port takes a connection before the binary listens (Docker's port proxy), so `CanaryContainer` waits for the binary's `/health` after each start before it posts a run.

### Aviary's devnet tests

`tests/devnet` holds the indexer's restart test and the parity checks against Pipeline's hosted devnet API (`docs/spec/pipescope-architecture.md`, Indexer).
Each starts its own `terminal-api` under `wrangler dev`, on a throwaway database made on `TEST_DATABASE_URL` and on a port of its own from 8822 up (the candle checks on 8830), so it never meets a local run already up, and refuses to start on a port another process holds; the restart test spends a little devnet SOL in fees from the project's devnet wallet.

```sh
direnv exec "<main checkout>" pnpm --filter terminal-devnet devnet
```

`src/strategy-versions.test.ts` (#117) checks the strategies' instruction lists against the Canary spec's 34 names, each version against the hosted API's slot and hash, and the sniper-tax strategy's callers against its history read through RPC; it waits up to ten minutes for a minute on which every job is due, on port 8826.
They read devnet, so they never run in CI.

### Aviary's strategy-versions demo

`tests/terminal-e2e/demo/strategy-versions.ts` (#117) deploys Pipeline's `test-strategy-cp` on a local validator running devnet's router, registers it, upgrades it, and checks that the next minute's ProgramData watch records the new version with its slot and hash, that the outbox holds its event and that the strategy page shows both versions; then it upgrades the router and checks it is recorded and flagged.
Its header has the steps: `demo/build-test-strategy.sh` builds the two versions from a copy of Pipeline's clone at a fresh local address, `scripts/local-validator.sh` loads the router upgradeable by the demo's own key when `ROUTER_UPGRADE_AUTHORITY` names it, and the demo fires the API's cron each minute as Cloudflare would.
Passed on 2026-11-23: version 2 recorded 55.6 s after its upgrade landed, the router's upgrade 52.4 s after.
`wrangler dev`'s `workerd` reaches devnet only once LuLu allows its path, which differs in every worktree (`node_modules/.pnpm/@cloudflare+workerd-darwin-64@<version>/node_modules/@cloudflare/workerd-darwin-64/bin/workerd`, unsigned, so LuLu cannot allow it by signature).

### Aviary's explainer commands

The explainer's paid model calls run only from the owner's Mac, from `apps/terminal-explainer-cli`, the one package that imports the Anthropic SDK (#126; `docs/spec/pipescope-architecture.md`, "Explainer jobs").
They read `ANTHROPIC_API_KEY` from `~/.config/env/global.env` and `DATABASE_URL` from the project's `.env`, and append one line per batch to `~/.config/spend/ledger.csv` (`SPEND_LEDGER` names another file).
Each paid command asks first, naming the service, how many explanations and their estimated and highest cost; `--yes` answers for the owner, so a session passes it only after the owner said yes.

```sh
pnpm explainer:approve [--only <key start>,...]   # the pending keys, then the model for those approved
pnpm explainer:reports                           # "This is wrong" reports with their keys
pnpm explainer:eval [--report <file>]            # the five samples and the hostile fixture set, measured
pnpm explainer:count                             # exact input tokens from the free token-counting endpoint
```

`terminal-api`'s `explainerKeys` job makes the keys every 5 minutes on the local run; `select key, program, status, estimated_cost_usd from explainer_keys` shows the queue.

### Aviary's token-image check token

No devnet token named an image Aviary could keep on 2026-11-23, so `tests/terminal-e2e/demo/token-image-check.ts` (#120) launched one: a Token-2022 mint whose token metadata names `tests/terminal-e2e/demo/token-image-check/token.json` at a commit of this repository, which names `token.png` beside it, traded in a tax market against wrapped SOL; its addresses and transactions are in `deployments/devnet-demo-token-image.json`.
The end-to-end tests show its image on the market and search pages, and `--update-uri` moves its URI, since the project's devnet wallet keeps the metadata's update authority.

Passed on 2026-11-22 with Node 24.4.1 (#113): 36 tests, in 1.4 minutes against devnet and 1.2 minutes on the recorded fixtures.

The trading path's checks (#121): `tests/devnet/src/trading-parity.test.ts` compares a quote and a prepared swap's router instruction with the hosted API's, and `pnpm --filter terminal-e2e swaps:devnet` (`E2E_SWAPS`, never in CI) buys with 0.1 SOL and sells back through the trade box on Pipeline's example constant-product market with the test sender's key, checking the fast path and the fee wallet; it writes the signatures to `tests/terminal-e2e/test-results/swaps.json`.
The trade box's other tests (`src/trade.spec.ts`) never send, so they run on the recorded fixtures, where the test wallet holds the trader's address and no key.
Record the fixtures on an empty database (`DATABASE_URL` naming a new one), or the recording lacks the history a fresh CI database asks for.
The production build is checked for the test wallet with `pnpm --filter terminal-web check:no-test-wallet` after it is built.

### Aviary's hooked-mints demo

The local demo run of [#122](https://github.com/imDev2023/testing-pipeline/issues/122): markets of Pipeline's `test-strategy-cp` trading wrapped SOL against Token-2022 mints hooked by Pipeline's `test-hook` (an allowlist with one extra account) and `test-hook-refill` (four fixed extra accounts, two writable), bought and sold from the trade box with the Playwright test wallet, each prepared swap checked for the accounts the mint's `ExtraAccountMetaList` names.
From the repo's root, each long-running command in a shell of its own (agents: `run_in_background`, stopped with TaskStop):

```sh
scripts/fetch-router.sh && scripts/fetch-pipeline.sh sdk programs
tests/terminal-e2e/demo/hooked-validator.sh fixtures/hooked-demo/ledger --rpc-port 8977 \
  --faucet-port 9977 --gossip-port 8987 --dynamic-port-range 8400-8450
pnpm --filter terminal-e2e hooked:setup     # the markets, into fixtures/hooked-demo/markets.json
DATABASE_URL=<a fresh migrated database> E2E_API_PORT=8871 E2E_WEB_PORT=3171 pnpm --filter terminal-e2e hooked:local
```

- `hooked-validator.sh` loads devnet's router (refused unless it matches the pin) with its config, `test-strategy-cp` at its own address upgradeable by the demo's throwaway key `fixtures/hooked-demo/authority.json`, and the two hooks; it needs no workspace program built.
- `hooked:setup` registers the strategy, makes both mints, their hooks' lists and markets, seeds them with the strategy's `deposit`, and funds the test sender, Aviary's fee wallet (which pays for quotes' simulations) and its wrapped-SOL account, read from `apps/terminal-api/wrangler.jsonc`.
- `hooked:local` runs Playwright with `E2E_RPC=local` (`E2E_LOCAL_RPC`, default `http://127.0.0.1:8977`): the API reads the validator and the test wallet sends to it; the signatures go to `tests/terminal-e2e/test-results/hooked.json`.
  Pick ports no other session holds: on 2026-11-24 another worktree's API held 8851.

### The wallet page on devnet

`pnpm --filter terminal-e2e wallet:devnet` (`E2E_WALLET_DEVNET`, never in CI) holds the project's devnet wallet in the test wallet, compares every page of its swaps on the wallet page with Pipeline's hosted `/v1/traders/{address}/trades`, and unwraps its wrapped SOL from the page; the signature goes to `tests/terminal-e2e/test-results/unwrap.json`.
The wallet page's tests (`src/wallet.spec.ts`) review an unwrap for the test trader, so it must hold wrapped SOL: give it some with `pnpm --filter terminal-e2e wrap-sol` (0.01 SOL of `e2e-trader.json`'s, by default) when it has none.
No test signs as the test trader (`installTestWallet` refuses its key, `PIPESCOPE-209`), because a swap paying in SOL or selling into it through the trade box closes the wallet's wrapped-SOL account, which until #252 failed every other suite's wallet tests from that moment.
The three-mint market's tests (`src/trade.spec.ts`, #122) review a swap in each direction on devnet's Counterflow market `FNdAWctS...` for the test trader, so it must hold all three mints when recording: it has held them since `swaps:devnet` signed as it, before #252.
`pnpm --filter terminal-e2e tax:devnet` (`E2E_TAX_DEVNET`, never in CI, #75) launches a tax market of a fresh token from the tax AMM's launch form with the test sender's key, buys and sells it through the trade box, pays out each slot from the tax panel, sends `set_taxes`, `set_recipients` and `renounce_tax_authority` from the generic forms, and checks every figure the panel shows against the chain; it locks 0.5 devnet SOL in each market it launches, writes its signatures to `tests/terminal-e2e/test-results/tax-devnet.json`, and `E2E_TAX_MARKET=<market>` resumes on a market it launched before.
Aviary's own address lookup table (`PIPESCOPE-167`), which a launch needs to fit one transaction, is made once per cluster by `node apps/terminal-api/scripts/lookup-table.ts [--url <rpc>]` with the project's devnet wallet, and named to the API by `AVIARY_LOOKUP_TABLE` (in `wrangler.jsonc` for devnet; with `--var AVIARY_LOOKUP_TABLE:<address>` for a local validator).

### What a trade cost, on devnet

`pnpm --filter terminal-e2e cost:devnet` (`E2E_COST_DEVNET`, never in CI, #243) buys 0.01 SOL of the buy wall AMM's demo market through the local run's trade box with the test sender's key, and checks that the same 0.01 SOL leaves the wallet in the trade box, the confirmed review, Trades, the wallet page and on chain, saving each state at 1440, 1280, 390 and 360 px in both themes into `screenshots/cost-devnet/`; `cost:deployed` makes the same buy on the hosted deployment after a deploy, and each writes its signature to `test-results/cost-<project>.json`.

### The containment hook in Aviary on devnet

`pnpm --filter terminal-e2e containment:devnet` (`E2E_CONTAINMENT_DEVNET`, never in CI, #76) is the containment panel's devnet run, `tests/terminal-e2e/src/containment-devnet.spec.ts`: with the Playwright test wallet holding `e2e-sender.json`, it trades two contained tokens through their home market pages and unlocks each from the panel's Unlock button, one by its goal and one by its deadline.
On each page it checks the panel's tax collected, goal and deadline against the chain, that no Unlock button shows before the unlock is due, that a buy shows the one-line rule first and a sell carries no integrator fee, and the mint's two hook flags in the facts; after each unlock, that the panel says when and by which, that both hook fields are unset on chain and that the facts carry neither flag, with screenshots at 1440 and 390 px in both themes.

- The tokens come from the hook's launch script with `--unlock none`, so they stay contained for the run to unlock; a quote mint of our own keeps the goal within reach of a few round trips:

  ```sh
  (programs/containment-hook/scripts) node launch.ts --cluster devnet --launcher ~/.config/testing-pipeline/devnet/wallet.json \
    --goal 1000000000 --deadline <unix time hours away> --unlock none \
    --goal 1200000 --deadline <unix time minutes away> --unlock none \
    --quote-mint new --record ../../../deployments/devnet-demo-containment-hook-aviary.json
  ```

- Give the test sender the quote mint from the launcher, then name the two mints: `E2E_CONTAINED_GOAL=<first mint> E2E_CONTAINED_DEADLINE=<second mint>`; `E2E_CONTAINED_TRADE` is each round trip's size in the quote mint (0.5 by default, the deadline token's a tenth of it).
- `--grep 'goal token'` or `--grep 'deadline token'` runs one token; the goal token's test trades up to four round trips a run and starts from the tax its market has already collected, so a run stopped part way picks up where it was, and a run after its unlock checks the unlocked state.
- Each signature goes to `tests/terminal-e2e/test-results/containment-devnet.json`; the run of 2026-11-27 is `deployments/devnet-demo-containment-aviary-run.json`.

### Buy wall home markets in Aviary on devnet

`pnpm --filter terminal-e2e buy-wall-home:devnet` (`E2E_BUY_WALL_HOME_DEVNET`, never in CI, #376) is the devnet run of `tests/terminal-e2e/src/buy-wall-home-devnet.spec.ts`, with the Playwright test wallet holding `e2e-sender.json`: the buy wall create form refuses a hooked mint whose hook authority is not its unlock PDA, then contains a fresh token hooked to the containment hook in its two simulated steps (the market page between them says the home market is not open yet), shows the containment panel above the buy wall panel with staking closed, trades the token to its goal through the trade box, unlocks and stakes it in one transaction from the panel, and reads #375's token as unlocked by its goal; each state is shot at 1440 and 390 px in both themes.

- Each run makes two mints and locks 0.2 SOL in the market it creates; `E2E_BUY_WALL_HOME_MINT=<mint>` resumes on a token a run already contained, `E2E_BUY_WALL_HOME_GOAL` (0.0008 SOL) and `E2E_BUY_WALL_HOME_TRADE` (0.05 SOL) set the goal and each round trip's buy.
- `pnpm --filter terminal-e2e hooked-mint` (`RPC_URL` naming the cluster) makes one such mint by hand, for the create form on the local run or the hosted deployment.
- Each signature goes to `tests/terminal-e2e/test-results/buy-wall-home-devnet.json`.

### Counterflow markets in Aviary on devnet

`pnpm --filter terminal-e2e counterflow:devnet` (`E2E_COUNTERFLOW_DEVNET`, never in CI, #235) is the devnet run of Counterflow's markets as its terminal guide says, `tests/terminal-e2e/src/counterflow-devnet.spec.ts`, on the local run with the Playwright test wallet holding `e2e-sender.json`.
On the four markets the guide names it compares the Counterflow panel's X price, BEAR outstanding and capacity left with `tests/terminal-e2e/demo/counterflow-reference.py`, a Python implementation of the guide's formulas that shares no code with Aviary (`python3 counterflow-reference.py --rpc <url> <market> [<holder>]`); trades a Short, a Close and a fixed-output Short through the trade box on the wrapped SOL market; checks where a fixed output is offered; causes `MintKappa`, `ZeroOutput` and the router's 6020; and holds a rent pool's BEAR holder read-only (`E2E_RENT_HOLDER`).

- It needs about 0.8 SOL in the test sender's wallet at its peak, since the landed `MintKappa` swap wraps just more than the capacity left before the pool refuses it.
- The 6020 is a Short reviewed at 0.01% slippage, a larger Short landing first, then the review signed and sent without preflight (`TestWallet.skipPreflightNext`), so the failure lands and the trade box shows it from the signature.
- Each signature goes to `tests/terminal-e2e/test-results/counterflow-devnet.json`.

### Curve launches in Aviary on devnet

`pnpm --filter terminal-e2e launch:devnet` (`E2E_LAUNCH_DEVNET`, never in CI, #274) is the launch progress's devnet run, `tests/terminal-e2e/src/launch-devnet.spec.ts`: it launches a new token on Pipeline UBC with `tests/terminal-e2e/demo/ubc-launch.ts`, opens its page once the indexer has read it, then buys the rest of its threshold and graduates it while the page stays open, and checks the page moves to graduated and links the new market without a reload.
The script plays the launcher, a buyer and the keeper with `~/.config/testing-pipeline/devnet/launch-demo.json` (`create`, `buy`, `complete`, `graduate`; about 0.06 SOL a launch with a 0.03 SOL threshold), funded with `devnet-airdrop`; the signatures go to `tests/terminal-e2e/test-results/launch-devnet.json`.
`tests/terminal-e2e/demo/ubc-refunds.ts` (#457) plays the launches that never graduate, since Pipeline UBC 1.4, with the same key: `create-existing` and `cancel` (an existing token's launch cancelled before it opened), `create` with a launch fee and a short deadline, `gift`, `claim-fees` and `redeem`, and `state`, which prints what the curve's account holds of its refund; what it left on devnet is in `deployments/devnet-demo-ubc-refunds.json`, one curve of it under 1.5 past its deadline with nothing redeemed (`unredeemedPastDeadline1_5`, #471), which the deployed suite reads, so do not redeem it.
Both scripts read a curve's account by its layout (`curveFields`), 1.5's or 1.4's; 1.5 refuses 1.4's curves, so the launches made before 27 Dec 2026 are stranded and only read.
`tests/devnet/src/launch-parity.test.ts` compares every UBC launch's figures with the hosted API's `graduation` object and the curve's own account, and needs a launch on its curve on devnet: the 1.5 one in `deployments/devnet-demo-ubc-launch.json` (#471), or a new one from `ubc-launch.ts create` if someone bought that one out; it also checks every curve of 1.4's layout reads as stranded.
`tests/devnet/src/launch-curve.test.ts` (#305) checks the curve's drawn price now against the router's mid price on every curve on its line of each readable kind, which needs a UBC launch on its curve too (`ubc-launch.ts create`, then a `buy`: a curve that has sold fewer tokens than the probe buys cannot price selling them back, so it is left out, #412); with `RECORD_LAUNCH_CURVES=1` it records those accounts and quotes into `apps/terminal-api/test/fixtures/launch-curves.json` for the unit tests.

### The lending AMM in Aviary on devnet

`pnpm --filter terminal-e2e lending:devnet` (`E2E_LENDING_DEVNET`, never in CI) is the lending AMM panel's devnet run (#88): the Playwright test wallet holds `e2e-sender.json` and, through the local run's pages, creates a lending AMM market from the create form, adds, rebalances, removes in cash and in kind and locks; checks the panel's two largest sells against the strategy's own quote; turns the WSOL reserve's emergency mode on and off and has the test borrower borrow and repay with `scripts/kamino-devnet` (run `npm ci` there first); and creates a market of a token our containment hook binds with the project wallet.
It moves our shared devnet Kamino reserve for a few minutes and puts it back after, whatever happens; the signatures go to `tests/terminal-e2e/test-results/lending.json`.
Creating the market spends about 1.6 SOL of the test sender's, so `LENDING_MARKET=<market>` reruns the later steps on a market an earlier run made.

### The buy wall AMM's panel on devnet

The devnet run of [#57](https://github.com/imDev2023/testing-pipeline/issues/57), `tests/terminal-e2e/demo/buy-wall.ts`, never in CI: with the Playwright test wallet holding the test sender's key, it makes a Token-2022 token with a cleared transfer hook, creates and seeds a market of it from the create page's buy wall form, trades it through the trade box, presses each keeper job that falls due from the panel's buttons, hands the fee recipient role to the project wallet, then trades the demo market and presses its due jobs, with screenshots at 1440 and 390 px in both themes.
It spends about 0.7 SOL of the test sender's (the seed's 0.5 SOL stays in the new market for good) and needs about 1.2 SOL at its peak, so fund it first with `devnet-airdrop`, or from the project wallet when the faucets refuse.
Start Aviary's local run on ports of its own (with `MINIFLARE_WORKERD_PATH` set as above), then from the repo's root:

```sh
(apps/terminal-api) TERMINAL_API_PORT=8857 node scripts/dev.ts --enable-containers=false
(apps/terminal-web) NEXT_PUBLIC_API_URL=http://localhost:8857 node scripts/with-api-registry.ts "pnpm exec opennextjs-cloudflare build && pnpm exec opennextjs-cloudflare preview --port 3157"
DEMO_API=http://localhost:8857 DEMO_WEB=http://localhost:3157 node tests/terminal-e2e/demo/buy-wall.ts
```

- Each signature and what each review showed go to `tests/terminal-e2e/test-results/buy-wall-demo.json`, the screenshots to `tests/terminal-e2e/screenshots/demo/buy-wall/`.
- The keeper runner, when it runs, sends `place_wall` about a second after a swap, so stop it first or the run finds that job already done.

## Known problems

- **Node 26 and public devnet WebSockets.**
  Node 26.9.0 opens WebSockets over HTTP/2, which it marks experimental, and against `wss://api.devnet.solana.com` the fifth and every later connection on the same session fails at once (Node 24 opened ten in a row).
  `@solana/kit` opens a connection per `sendAndConfirm`, so Pipeline's smoke script failed with `SolanaError: WebSocket failed to connect` at its sixth transaction, the swap, which had landed anyway.
  Use Node 24 (`scripts/toolchain-env.sh` does) until this is fixed; Helius devnet WebSockets did not show it.
- **Public devnet throttles.**
  Once, Node 24 timed out connecting to `api.devnet.solana.com` mid-run, and sweeping all 44 markets drew HTTP 429s; `quote-devnet` retries 429s with back-off.
- **Helius devnet and the smoke script.**
  With `RPC_URL` and `WS_URL` on Helius devnet, the script sent its first transaction, which landed, and then waited for its confirmation for over ten minutes before it was stopped; not diagnosed, so use public devnet for the script.
- **Platform tools v1.58 has no Intel macOS build**, so on this Mac `cargo build-sbf` must run on v1.57, which has the same Rust (1.95.0) and builds sBPF v3; the wrapper `toolchain-env.sh` puts first does this (see Install).
- **A verified build can fail part way with `can't find crate for ...`.**
  On 2026-11-20 two of about ten `solana-verify` builds failed with `error[E0463]: can't find crate for` a dependency the same build had just compiled, while the iMac's CI runner containers ran in the same Docker VM; the same commit built cleanly, to the same hash, when `deploy-devnet.sh` ran again, so run it again.
  Until [#444](https://github.com/imDev2023/testing-pipeline/issues/444) a build that failed or was stopped left its container (an idle `bash` from the verifiable-build image) running; `scripts/verified-build.sh` now removes it ("Verified builds and their containers").
- **LuLu, the Mac's outbound firewall, allows binaries by path.**
  A binary copied or built at a new path, such as `fixtures/pipeline/target/release/pipeline-check` copied into a new worktree, fails its first RPC call (`getSlot: error sending request`) until the owner allows it; run the copy LuLu already allows, or ask the owner to allow the new one.
- **Downloads from GitHub are flaky on this network**: `gh` calls hit TLS timeouts and connection resets; retry.
- **`cargo-build-sbf --install-only` asks GitHub's REST API without a token.**
  On GitHub's shared runners that call is rate limited, and on 2026-11-20 the first cold install there failed with `Failed to install platform-tools: Failed to parse Github response: error decoding response body`.
  So `install-toolchain.sh` downloads the platform tools itself, from the release's file URL with retries, checks the archive against the SHA-256 it pins for each host, and unpacks it where cargo-build-sbf looks (`SOLANA_PLATFORM_TOOLS_DIR`, or `~/.cache/solana`).
- **`Invalid syscall code 131074`.**
  `cargo build-sbf` 4.6.0 on platform tools v1.57 prints `WARN cargo_build_sbf::post_processing] Invalid syscall code 131074` for every Anchor program built here, Pipeline's own `test-strategy-cp` included (its native `test-hook` does not print it).
  CI's Linux build on platform tools v1.58 does not print it, so it belongs to v1.57, which only the owner's Intel Mac uses.
  The programs load and run in LiteSVM and on the local validator, through devnet's router, so it is noise from the toolchain, not a fault of a program.
