# canary

The Canary checks' binary: it copies one Pipeline market into LiteSVM and trades it the way a trader would, then writes one Canary result per check.
What the checks are and why is [`docs/spec/pipescope-canary.md`](../../docs/spec/pipescope-canary.md); where the binary runs is [`docs/spec/pipescope-architecture.md`](../../docs/spec/pipescope-architecture.md), "Canary runner".

This crate runs `readable`, `conformance`, the exit test (`exit_sizes`, `exit_hold`, `exit_late`, `exit_launch_clock`, `exit_wallets`, `exit_transferred` and `exit_queue`), `quote_matches_swap` and `cost`, the control checks `direct_call`, `token_authorities`, `transaction_accounts`, `contained_mint`, `outside_supply` and `custom_instructions`, and `authority_acts`, which acts through the strategy's own instructions ([`docs/spec/pipescope-canary-acting.md`](../../docs/spec/pipescope-canary-acting.md)): all eighteen of `CANARY-15`.
Every trade of every check passes the transfer-hook accounts its mints need, resolved as `pipeline-check` resolves them.

## Run it

From `crates/`, with Rust 1.97.1 (`rust-toolchain.toml` selects it):

```sh
cargo build --release
target/release/canary run --url devnet --market <MARKET>      # one market
target/release/canary run --url devnet --strategy <PROGRAM>   # every market of a strategy
target/release/canary run --url devnet --all                  # every market on the router
```

`--url` is `devnet`, `mainnet`, `testnet`, `localnet` or any http(s) RPC URL, read only.
`--idl <FILE>`, on `run` and `snapshot`, gives the strategy's Anchor IDL for `authority_acts` (the snapshot then carries it), with `--market` or `--strategy` and never `--all`, since an IDL describes one strategy; so `canary run --url devnet --strategy J4sA9oSJKgJukRid3ZzuYppHtUT8gu1psW57J9xonW9t --idl programs/tax-amm/idl/tax_amm.json` acts through the tax AMM's own instructions on each of its markets.
`run` prints JSON on stdout: the records, the roll-up per strategy version, the notes per market, the market count, the RPC requests made and the wall time; a one-line summary goes to stderr.

The endpoint the container will serve runs locally too:

```sh
target/release/canary snapshot --url devnet --market <MARKET> > snapshot.json
target/release/canary serve --listen 127.0.0.1:8080 &
curl -s -X POST --data-binary @snapshot.json -H 'content-type: application/json' http://127.0.0.1:8080/run
```

`POST /run` takes one market's snapshot (`src/source.rs`, `Snapshot`): the market, the round from 1, the cluster's clock, and every account read by address, `null` where the cluster has none, so an address absent from the snapshot is one it lacks (`CANARY-30`).
It may also carry `sizes`, accounts read only for their size (`{"len", "owner", "executable"}`, `null` where the cluster has none), which a run sizes a transfer hook's accounts from before it reads them (`CANARY-81`).
It answers with `{"status": "results", "records": [...]}`, or with `{"status": "missing", "addresses": [...], "sizes": [...], "seed"}` when a trade named accounts the snapshot lacks: `addresses` to read whole, `sizes` only to size.
The `CanaryRun` Durable Object adds those accounts (`null` for any the cluster does not have) and posts again with the same `seed`, at most `SNAPSHOT_ROUNDS` times; at the last round the checks that needed them are "not run", naming them (`CANARY-31`).
The snapshot may also carry `instructions`, the strategy version's instruction list as `terminal-api` stores it (`PIPESCOPE-92`, `CANARY-46`): `{"anchor": true, "instructions": [{"name": "Deposit", "calls": 12, "signers": ["<address>"]}]}`, with `"anchor": false` for a program not built with Anchor; without it `custom_instructions` is "not run", and `canary run` never has it.
It may also carry `idl`, the strategy version's Anchor IDL as its metadata links it (`CANARY-68`); without it `authority_acts` is "not run".
The seed is chosen at random once per run and every wallet of the run comes from it, so all rounds trade from the same wallets and accounts derived from them can be supplied, while no strategy can know the wallets in advance (`CANARY-36`).
`canary snapshot` writes a complete snapshot with the seed it was recorded with, and refuses when any RPC read failed.

## The container

`Dockerfile` builds the image Aviary runs as a Cloudflare Container (`CanaryContainer` in `apps/terminal-api`; `docs/spec/pipescope-architecture.md`, "Canary runner"), linux/amd64, from this folder's parent as its context:

```sh
docker build --platform linux/amd64 -t terminal-canary:dev -f crates/canary/Dockerfile crates
```

It holds the binary alone on a distroless base and runs `canary serve --listen 0.0.0.0:8080`, which stops on SIGTERM as a container runtime stops it.
The container has internet access off and no variables: `CanaryRun` posts every account a run reads.
`scripts/measure-instances.sh` times the image at Cloudflare's instance sizes on recorded snapshots.

## How it is built

- `src/config.rs`: every policy value, as named constants, and the `harness` version every record carries (`CANARY-28`).
  `tests/policy_values.rs` greps the other sources for those values and pins a fingerprint of them to the version, so neither changes without the other.
- `src/source.rs`: the account sources, read-only RPC (`RpcAccounts`) and the snapshot (`SnapshotSource`), both `pipeline-check` `AccountSource`s, and `record_snapshot`.
- `src/market.rs`: the copy, built by `pipeline-check`'s own cloner from the cluster's own program bytes, and the session that trades in fresh clones of it with signature checks off.
- `src/swap.rs`: the one swap function behind the licence seam (`CANARY-26`) and its two implementations: `ThroughRouter`, the router's own bytes, and `DirectToStrategy`, the input's transfer, the strategy's `pipeline_swap` signed by the market PDA, Pipeline's Apache-2.0 settlement code and the fee, taken from the output on a trade into the market's fee mint and from the input otherwise (Pipeline 0.3), in the router's order, with the output read again after the fee transfer as the router reads it (Pipeline 0.4) (`CANARY-45`); `config::SWAP_PATH` is the one place a run's path is chosen, and `tests/swap_paths.rs` shows every check gives the same result on both.
- `src/hooks.rs`: the transfer-hook accounts of every trade, with `pipeline-check`'s resolver: the input mint's as the router's `input_hook_accounts`, the output mint's after the strategy's own accounts.
  What they load beyond the copy is sized first and held to `config::HOOK_ACCOUNT_MAX_BYTES` for the run (`Session::load_hook_accounts` in `src/market.rs`), and the run's notes name what it leaves out (`CANARY-77`).
- `src/trader.rs`: a trade prepared without being sent (accounts resolved, quoted, hook accounts found), which every leg sends and the control checks use around their own calls.
- `src/token_account.rs`: the token accounts the run writes for its wallets, `pipeline-check`'s with, for a Token-2022 mint, the immutable owner extension every associated token account carries, which the containment hook requires of a contained token's destination (`HOOK-47`).
- `src/trade.rs`: a trader's legs: resolve the strategy's accounts in the current state, quote with `pipeline-quoter` holding only what an integrator holds, swap, compare.
- `src/sizes.rs`: the money side, never a mint the market issues while another is not (`CANARY-78`), and the sizes; `src/bands.rs`: the pass and fail bands.
- `src/clock.rs`: the clock positions, waits forward and the launch clock back, moving slot, epoch and Unix time together at the rates in `config.rs`.
- `src/checks/`: each check as a measurement in the copy and a judgement that is a pure function of it.
  `conformance.rs` counts `pipeline-check`'s `quote_matches_swap`, `exact_out_refund` and `round_trip` as known on a contained token's home market when they fail only with error 6023, because `pipeline-check`'s own traders lack that extension; known until Pipeline's checker writes it.
  Since `pipeline-check`'s failure text does not name the program, its `probe_hook` first shows, in a fresh copy, that the mint's hook config names this market and that a buy into an account like `pipeline-check`'s is refused with 6023 by the containment hook itself.
  `exits.rs` holds what the checks over time and across wallets share: the reference amount they trade (the reference size, or its stand-in from `exit_sizes`), the swaps they commit for `quote_matches_swap`, and `could_not_sell_back`, which every exit record carries in its numbers (`CANARY-21`, `CANARY-38`); `timed.rs` judges the three checks over time against the present.
- `src/idl.rs`: a strategy's Anchor IDL in format `0.1.0`: its instructions, accounts and types, checked against the program's bytes (its address, and every discriminator found as `terminal-api` finds an instruction's), Borsh and `bytemuck` decoding of accounts, and Borsh encoding of arguments.
- `src/checks/authority_acts.rs`: the candidates (wallets in the market's state and the strategy's other accounts a call reads, the creator, the upgrade authority), each instruction's class (an authority's when a candidate can call it and a fresh wallet cannot), its accounts from the IDL, the search of its arguments from their anchors to the highest and lowest values the program accepts, and the round trip at each wait after each scenario against the same round trip without it.
- `src/failure.rs`: how a failure is named; `src/record.rs`: the records and the roll-up.
- `src/http.rs`: the endpoint; `src/main.rs`: the command.

Pipeline's crates come from crates.io at exact versions in `../Cargo.toml` (`PIPESCOPE-87`); none of Pipeline's source is in this repo, and the router is always loaded from the cluster's deployed bytes.

## Test it

The tests build a small cluster in LiteSVM from devnet's router, checked against the hash in `fixtures/pins.env`, Pipeline's Apache-2.0 `test-strategy-cp`, `test-strategy-evil`, `test-hook` and `test-hook-refill` (on Token-2022 mints; the hook also stands in for our containment hook, deployed at its program id), our real containment hook from `programs/` (`tests/contained_home_market.rs`, a contained token's home market), our real tax AMM from `programs/` with the IDL it publishes (`tests/authority_acts.rs`), and Canary's own fixture strategy (`tests/fixtures/strategy`: a constant-product market that can pay one insider more or less, tax buys by the time since its creation, close two days after it, price its quote side with a 30 SOL virtual reserve, give a wallet an authority's instructions, refuse every trade under a minimum input, or price its token at the second of the clock so that a holding loses value, as a Counterflow pool with rent prices BEAR, described by the hand-written Anchor IDL `tests/fixtures/strategy/idl.json`), then copy markets out of it exactly as Canary copies them from devnet.
From the repo root:

```sh
source scripts/toolchain-env.sh
scripts/fetch-router.sh              # fixtures/router/pipeline.so
scripts/fetch-pipeline.sh programs   # fixtures/pipeline/programs/target/deploy/*.so
crates/canary/tests/fixtures/build.sh   # Canary's own fixture programs and the containment hook
cd crates
cargo fmt --all -- --check
cargo clippy --all-targets -- -D warnings
cargo test
```
