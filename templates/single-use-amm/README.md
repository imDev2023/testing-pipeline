# __PUBLIC_NAME__

A single-use AMM made by `node scripts/single-use-amm.mts` from the `__RULE_SET__` rule set of the template in `templates/single-use-amm/`, at the program address `__PROGRAM_ID__`.
What a single-use AMM is, its rule sets and the offering are specified in [`docs/spec/single-use-amm.md`](../../docs/spec/single-use-amm.md), with the decisions `SINGLE-01` onwards in [`docs/decisions.md`](../../docs/decisions.md), each a default MetalLegBob may change.

## What it does

<!-- @only time-gated -->
- Constant-product markets on two mints, with the market's own fee kept in the market, seeded once by the seeder its creation parameters name and locked for good.
- Buys of the market's token open at `opens_at` and close at `buys_close_at`, or never when it is 0.
- Sales are never refused, so whoever holds the token can always sell.
<!-- @end -->
<!-- @only fixed-price-sale -->
- A token sale at a fixed price: `price_money` money units buy `price_tokens` token units, and a buyer can sell back at the same price until the sale closes.
- Buys open at `opens_at`; at `closes_at` the sale closes both ways, and anyone may call `settle`, which pays the money it raised to `proceeds_owner` and the unsold tokens to the seeder.
- The seed is the tokens for sale only; nothing else can take anything out.
<!-- @end -->
<!-- @only allowlisted -->
- Constant-product markets on two mints, with the market's own fee kept in the market, seeded once by the seeder its creation parameters name and locked for good.
- Until `public_at` only wallets on the market's list may buy; a `public_at` of 0 keeps the list for good.
- The list authority adds wallets with `allow` and removes them with `disallow`; the list only gates buys, so anyone holding the token can always sell.
<!-- @end -->
- Trades go only through Pipeline's router, exact-in only.

## Build and test

From the repo root, after `source scripts/toolchain-env.sh`, `scripts/fetch-router.sh` and `scripts/fetch-pipeline.sh`:

```sh
cargo build-sbf --manifest-path programs/__CRATE__/Cargo.toml
(cd programs && cargo test -p __CRATE__)
```

The tests create markets through the real router in LiteSVM, trade them, check every rule and run `pipeline-check`, which must find no fail and no warn.

## Changing it

While `single-use.json` sits beside this file, the program is exactly what the template makes, and CI's `node scripts/single-use-amm.mts check` fails on any difference: change `templates/single-use-amm/` and run `node scripts/single-use-amm.mts update`.
A client's program drops its `single-use.json` in the PR that first changes it, and is then kept like any other program.
