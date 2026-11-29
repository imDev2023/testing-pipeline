# Counterflow markets in Aviary

How Aviary shows and trades the markets of Counterflow, a strategy on Pipeline that is not ours, as Counterflow's own guide for trading terminals asks ([#235](https://github.com/imDev2023/testing-pipeline/issues/235)).
The guide is a third party's document: its terminal page and its longer "Counterflow for integrators" are published together at https://gist.github.com/rkatti90/ae33559f9c3aa5d41e03686c489ce9f6 (read on 2026-11-28, updated 2026-11-27), and every rule below was checked against Counterflow's program on devnet before it was built on.
Everything here is a default MetalLegBob may change; each decision is one block in [`docs/decisions.md`](../decisions.md), `PIPESCOPE-182` to `PIPESCOPE-188`.

## One module keyed by the program

Counterflow's specifics live in one module keyed by its program address, `9jd6k8HQkcU2jxe2AcTZVLDGccbo3S8Py6e6E6Aee7QP`, on each side of Aviary (`PIPESCOPE-182`):

- `apps/terminal-api/src/products/counterflow/`: the pool account read as the program loads it (`pool.ts`), every figure worked out from it in integers, the market read at one slot and its endpoint (`read.ts`, `routes.ts`), the refusals' sentences (`refusals.ts`), its rules in the trading path (`trading.ts`), and its values in one place (`config.ts`).
- `apps/terminal-web/src/products/counterflow/`: the panel, its part of the facts, the page's one read of the pool shared with the trade box (`live.tsx`), and the guide's risks and trust flags in words (`content.ts`).

Aviary's generic code asks a strategy's module through two registries, and every other strategy keeps Aviary's own behaviour:

- `apps/terminal-api/src/products/trading.ts`: which directions take a fixed output, which quotes are priced at a second of the clock, the least slippage such a quote is built with, and the strategy's own sentence for a refusal.
- `apps/terminal-web/src/products/registry.ts`: a product's panel, its part of the facts after what Canary saw, and a wrapper of the page that hands the trade box its rules (`apps/terminal-web/src/products/tradeRules.tsx`).

A pool whose bytes fail the program's own load rule (the guide's section 3: an unknown status byte, or the rent bit with a tail that does not pass) is answered as unknown: the panel says Aviary neither prices nor trades it, and the trade box offers no fixed output on it.

## Roles and names

The roles come from the market, never from a launch page: QUOTE is mint 0, X mint 1 and BEAR mint 2, which shorts X (`PIPESCOPE-183`).

- A Counterflow market's price is X's in QUOTE, whatever Aviary's quote mint order would pick, and each trade is priced in the earlier of its two mints, so BEAR is priced in QUOTE and in X (`apps/terminal-api/src/pairs.ts`).
- BEAR has no token metadata, so Aviary names it from X: "Short" and X's name, on every label of the market page (Canary's sentences, each pair's caption and each row's label among them), the feed, the trade box's choice of mints and the wallet page's holdings and swaps (`MarketMint.short_of`, and `short_of` on the wallet's and Canary's lists of mints), with BEAR's own short address beside it where X's name is its author's claim, and on hover where Aviary names X or X shows by its address.
- The feed's liquidity column says BEAR is minted when bought instead of showing its always-empty vault as zero, and the facts show what its vault holds with the note that it is no measure of BEAR.
- A pool the program would not load, or one that cannot be read, is refused by the quote and the swap with the panel's sentence.

## The Counterflow panel

`GET /v1/markets/{market}/counterflow?trader=` reads the pool, the cluster's Clock and the trader's BEAR account at one slot, and answers every figure as a fraction or in atoms, kept as integers until the page writes them (`PIPESCOPE-184`).
The panel sits between the trades and the explanation, and is read again after every swap through the trade box and every 30 seconds (`COUNTERFLOW_REFRESH_MS`).

- **Prices**: X's price `k / y²` from the pool's `y0`, `q0` and `y`, never from its vaults, which overstate it while BEAR is outstanding; the seed price `q0 / y0`; and one BEAR's price in the tracking regime, or in the capacity regime the price of the next BEAR sold.
- **Shorts**: BEAR outstanding, the pool's `N`, or on a pool with rent the tail's `C`; the capacity left before the mint cap in the guide's closed form, which is never above the exact figure, as what goes into the pool and with Pipeline's fee and any integrator fee on top as the most the trade box can take; the load against the mint cap and the limit; the regime; the pool fee; and the directions that take a fixed output.
- **Rent**, on a pool with rent: the rent a day from `rho`, never from the BEAR mint's supply; when rent stops, worked out from `H'` accrued to the cluster's clock, or how long after the first Short it will stop while none is outstanding; what one BEAR stands for now against the start; and what the connected wallet's BEAR stands for, its units and their worth at the tracking price, beside the balance, which does not shrink.

`tests/terminal-e2e/demo/counterflow-reference.py` works out the same figures in Python from the guide's formulas alone, sharing no code with Aviary, for checking the page against.

## The trade box

- **Exact out** (`PIPESCOPE-185`): where the market's module says the direction takes a fixed output, the box offers "The amount you type fixes: What you pay / What you receive".
  On Counterflow that is only where the router's market records `supports_exact_out` and the pool's status byte has the exact-out bit, in QUOTE ↔ X and QUOTE ↔ BEAR, never X ↔ BEAR, and on a pool with rent only QUOTE ↔ X.
  The amount typed is then what arrives; the quote's charge with the slippage on top, rounded up, is the swap's maximum, the fees on the input are charged on the charge, and the review shows the most that can leave the wallet beside what is expected to.
  Into the market's fee mint the strategy is asked for the least amount that leaves the trader what they typed once Pipeline's fee is taken.
  The API refuses an exact-out quote or swap in any other direction, and on every other strategy's market.
- **Refusals** (`PIPESCOPE-186`): on a Counterflow market the guide's plain sentence for each of Counterflow's codes and the router's, read from the innermost failing program's line, in the quote, the simulation and a landed swap; `MintKappa` says the most the trader can type now, fees included.
- **Pools with rent** (`PIPESCOPE-187`): a quote naming BEAR is simulated with the Clock returned, and the box says which second it was priced at and that it holds for that second only; such a swap is built with at least 0.01% slippage (`COUNTERFLOW_TRADE.minSlippageBpsOnClock`), and under the wallet's BEAR balance the box says what it stands for.

## Risks and trust flags

Beside what Canary saw in the facts panel, the guide's risks, briefly and without softening, with a pool with rent's own, and its trust flags explained rather than hidden (`PIPESCOPE-188`):

- `mint-authority` on BEAR, on every Counterflow market: the panel checks that the authority is the market's pool, a program-derived address only Counterflow's program can sign for, and says so.
- `upgradeable`: Counterflow's program can be upgraded by one wallet, `GtsiYf3HbWVbxp29jR3e8SNmypndVBbrA862bfwFPxzq`.
- `token-2022` on a Token-2022 X, which Counterflow takes only with token metadata and no freeze authority.
