# Aviary Single-use AMM (fixed-price-sale example)

A single-use AMM made by `node scripts/single-use-amm.mts` from the `fixed-price-sale` rule set of the template in `templates/single-use-amm/`, at the program address `3RLgRDe1YEbR751eYwUSNBYzkHAoPcSHtvaRivHa2FCX`.
What a single-use AMM is, its rule sets and the offering are specified in [`docs/spec/single-use-amm.md`](../../docs/spec/single-use-amm.md), with the decisions `SINGLE-01` onwards in [`docs/decisions.md`](../../docs/decisions.md), each a default MetalLegBob may change.

## What it does

- A token sale at a fixed price: `price_money` money units buy `price_tokens` token units, and a buyer can sell back at the same price until the sale closes.
- Buys open at `opens_at`, and no earlier than the seed's buy delay (`SEED_BUY_DELAY_SECS` in `src/config.rs`) after the seed; at `closes_at` the sale closes both ways, and anyone may call `settle` with a mint index, which pays that mint's vault, the money it raised to `proceeds_owner` or the unsold tokens to the seeder; each mint is settled on its own, both in one transaction when nothing refuses either.
- The seed is the token's whole supply, so every token outside the sale was bought from it; nothing else can take anything out.
- Trades go only through Pipeline's router, exact-in only.

## Build and test

From the repo root, after `source scripts/toolchain-env.sh`, `scripts/fetch-router.sh` and `scripts/fetch-pipeline.sh`:

```sh
cargo build-sbf --manifest-path programs/single-use-fixed-price-sale/Cargo.toml
(cd programs && cargo test -p single-use-fixed-price-sale)
```

The tests create markets through the real router in LiteSVM, trade them, check every rule and run `pipeline-check`, which must find no fail and no warn.
They also run the stateful invariant fuzzer (`tests/fuzz.rs`; `PROPTEST_CASES` sets more sequences, `FUZZ_SEED=random` other ones than the default run's fixed seed), hold every instruction to its compute ceiling (`tests/compute.rs`, the spec's table in `tests/common/ceilings.rs`), and check `metadata.json`, the IDL and the built `security.txt` against the program (`tests/metadata.rs`, `tests/idl.rs`, `tests/security_txt.rs`).

The maths proofs (`docs/security/single-use-amm/maths-properties.md` lists the properties):

```sh
(cd programs && cargo kani -p single-use-fixed-price-sale -j --output-format=terse)   # the default tiers; RUSTFLAGS="--cfg kani_full" for every input
python programs/single-use-fixed-price-sale/proofs/pricing_z3.py                     # with z3-solver 5.4.1.0
```

## Metadata, IDL, client and demo

- `metadata.json` describes the market's creation form and its `seed` and `settle` actions for Aviary's forms and Pipeline's SDK.
- `idl/single_use_fixed_price_sale.json` is the Anchor IDL and `scripts/client/` the TypeScript client generated from it; the generator builds both (`scripts/build-idl.sh`, then `scripts/codama.ts`), and `pnpm typecheck` in `scripts/` fails while the client is older than the IDL.
- `scripts/demo.ts` registers the strategy, then creates, seeds and trades a market from the metadata with Pipeline's SDK, showing each rule at work; on a local validator with devnet's router (docs/toolchain.md, "Local demo run"):

```sh
scripts/local-validator.sh            # from the repo root, in the background
cd programs/single-use-fixed-price-sale/scripts && pnpm demo --cluster localnet \
  --payer ~/.config/testing-pipeline/devnet/wallet.json \
  --upgrade-authority ~/.config/testing-pipeline/devnet/upgrade-authority.json
```

## On devnet

From a clean checkout of `main`, with the keys in `~/.config/testing-pipeline/devnet/` funded, one command runs every devnet step (docs/toolchain.md, "Shipping a single-use AMM"):

```sh
node scripts/single-use-amm.mts ship single-use-fixed-price-sale   # from the repo root, after source scripts/toolchain-env.sh
```

It deploys a verified build with `scripts/deploy-devnet.sh`, whose pre-deploy check, `scripts/pre-deploy.sh`, first runs every test of this program on the very bytes it is about to deploy; registers the strategy and walks the demo market with `scripts/demo.ts`; runs `pipeline-check --fail-on-warn` and Canary on the demo market; and records everything in `deployments/`.
It then prints the two merges that follow: the record, with the conformance report in `conformance/devnet.json`, and the metadata pinned to the deploy by `scripts/publish.ts pin`, which `tests/published.rs` holds to `deployments/devnet.json`.
`--url <local validator>` rehearses the same steps on a validator started with `SKIP_PROGRAMS=single-use-fixed-price-sale scripts/local-validator.sh`.

## Changing it

While `single-use.json` sits beside this file, the program is exactly what the template makes, and CI's `node scripts/single-use-amm.mts check` fails on any difference: change `templates/single-use-amm/` and run `node scripts/single-use-amm.mts update`, which also builds the IDL and the client again.
A client's program drops its `single-use.json` in the PR that first changes it, and is then kept like any other program.
