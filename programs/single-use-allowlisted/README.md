# Aviary Single-use AMM (allowlisted example)

A single-use AMM made by `node scripts/single-use-amm.mts` from the `allowlisted` rule set of the template in `templates/single-use-amm/`, at the program address `DNXDGWFmQ1UYRPz3Uoh82T1m4t1Y8mcW8NDHJwHpQ42n`.
What a single-use AMM is, its rule sets and the offering are specified in [`docs/spec/single-use-amm.md`](../../docs/spec/single-use-amm.md), with the decisions `SINGLE-01` onwards in [`docs/decisions.md`](../../docs/decisions.md), each a default MetalLegBob may change.

## What it does

- Constant-product markets on two mints, with the market's own fee kept in the market, seeded once by the seeder its creation parameters name and locked for good.
- Until `public_at` only wallets on the market's list may buy; a `public_at` of 0 keeps the list for good.
- The list authority adds wallets with `allow` and removes them with `disallow`; the list only gates buys, so anyone holding the token can always sell.
- Trades go only through Pipeline's router, exact-in only.

## Build and test

From the repo root, after `source scripts/toolchain-env.sh`, `scripts/fetch-router.sh` and `scripts/fetch-pipeline.sh`:

```sh
cargo build-sbf --manifest-path programs/single-use-allowlisted/Cargo.toml
(cd programs && cargo test -p single-use-allowlisted)
```

The tests create markets through the real router in LiteSVM, trade them, check every rule and run `pipeline-check`, which must find no fail and no warn.

## Changing it

While `single-use.json` sits beside this file, the program is exactly what the template makes, and CI's `node scripts/single-use-amm.mts check` fails on any difference: change `templates/single-use-amm/` and run `node scripts/single-use-amm.mts update`.
A client's program drops its `single-use.json` in the PR that first changes it, and is then kept like any other program.
