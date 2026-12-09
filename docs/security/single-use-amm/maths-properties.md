# Single-use AMMs: maths properties

The properties the single-use AMM template's pricing and rules always satisfy, and how each one is established, in the format of the [tax AMM's list](../tax-amm/maths-properties.md).
Built in [Single-use AMMs: the template's proofs, invariant fuzzer, compute ceilings, metadata, IDL, client and demo script](https://github.com/imDev2023/testing-pipeline/issues/336) on 2026-12-08, at the bar's "Test layers" 2 ([`docs/spec/README.md`](../../spec/README.md#test-layers)), for the pricing and the rules of [`docs/spec/single-use-amm.md`](../../spec/single-use-amm.md) ("Rule sets", "Creation parameters").
The proofs live in the template, `templates/single-use-amm/`, and `node scripts/single-use-amm.mts` makes them into every program it makes, with only the chosen rule set's harnesses and claims, so each example (`programs/single-use-fixed-price-sale`, `programs/single-use-time-gated`, `programs/single-use-allowlisted`) carries and runs its own.
This is an internal verification, never presented as an audit.

**Result: no counterexample is open.**
Every Z3 claim is proven for every input (17 of 17 for each constant-product example, 10 of 10 for the fixed-price sale), every default-tier Kani harness verifies, and every Proptest property passes its 10,000 cases.
No counterexample was found in the template's code.
[The template's hardening](https://github.com/imDev2023/testing-pipeline/issues/337) added P5, P6, N3 and G5 and corrected G3 and G4 on 2026-12-08, and extended G2 to G5 to the second after the seed on 2026-12-09 (below, "What the hardening changed").

## How the properties were chosen

Book of Knowledge (`.claude/skills/book-of-knowledge`) chose them, from its patterns for the kinds of maths and rules the template has:

| Book of Knowledge pattern | What the template has | Properties |
| --- | --- | --- |
| VP-001, VP-003: conservation, the product never falls | constant product with the fee kept in the market (`time-gated`, `allowlisted`) | S1, C1 |
| VP-005, VP-012: the fee never exceeds the principal | the fee taken off the input before the curve | E1, M4 |
| VP-011, VP-085: rounding direction, truncation consistency | every division rounds down, so the market never pays out more than its formula | E1, P1 |
| VP-013: zero fee at zero input | nothing in pays out nothing | C1 |
| VP-015: basis point overflow | `amount × (10,000 - fee)` and the denominator in u128 | N1, M4 |
| VP-016: fees monotone | the output against the amount and the fee | S2 |
| VP-009: route splitting | two trades against one | S3, P4 |
| VP-048: buy and sell consistent | a round trip at the curve or at the sale price | S4, P2 |
| VP-047: monotone price | the sale price against the amount | P3 |
| VP-083, VP-086: scale factor overflow | `amount × price part` in u128, then `u64::try_from` | N2, P1 |
| VP-089: timestamp overflow at large values | `now + MAX_OPEN_DELAY_SECS` and `now + MAX_SALE_SECS`, checked | G3 |
| VP-090: time window boundary precision | `opens_at` inclusive, `buys_close_at` and `closes_at` exclusive, so windows meet with no gap and no overlap | G1, G2, G4, G5 |
| VP-050: solvency of a promised redemption | the fixed-price sale's money against every token it has paid out, at the sale price | P6 |
| VP-011, VP-085 again, the charge side | the cost charged for an output rounds up, so the market is never under-charged and refunds the rest | P5 |

The template's own rules are what `SINGLE-08` (rules gate buys, never exits), `SINGLE-14` to `SINGLE-16` (the creation bounds) and `SINGLE-22` (the refundable sale) state; Book of Knowledge's time-window patterns turned them into G1 to G4, each stated again in the harness, independently of `rules.rs`, from the spec's "Rule sets" and "Creation parameters".

Out of scope here, because the router or another layer owns them:

- The trader's minimum output, Pipeline's fee and the router's `credited_input` are the router's, proven in Pipeline's own `docs/VERIFICATION.md`.
- That a quote equals its swap holds because both call `pricing::quote`; `pipeline-check`'s `quote_matches_swap` verifies it on every test market (`tests/market.rs`).
- The fixed-price sale's refusal of a trade the vault cannot fill (`amount_out <= reserve_out` in `pricing::quote`), the seed, `settle` and the reserves against the vaults are the stateful fuzzing layer's ([`single-use-amm.md`, Invariants](../../spec/single-use-amm.md#invariants)).
- A list entry's address and contents (`read::is_listed`) are checked by the LiteSVM tests (`tests/rules.rs`), since they are PDA derivations and account reads, not arithmetic.

## How the properties are checked

| Tool | What it gives | Where |
| --- | --- | --- |
| **Kani** 0.67.0 | A proof, for every input, of the Rust itself; quotient properties for small inputs only (the bounded tier), with the full-domain versions behind `--cfg kani_full` | each example's `src/pricing.rs` and `src/rules.rs` (their `proofs` modules) |
| **Z3** 5.4.1 | A proof for every input of the arithmetic, modelled step by step from the Rust: `mul_div`'s 256-bit product and long division, `out_given_in`, `fixed_price_out`, whole trades | each example's `proofs/pricing_z3.py` |
| **Proptest** | At least 10,000 random cases a property against the real functions | each example's `tests/maths.rs` |

Kani's SAT back end turns a division into a fresh quotient tied to its operands by a multiplier, and cannot relate that quotient to its inputs over the full 64- and 128-bit range, so every claim about a quotient is proven for every input by Z3.
The composed claims about whole trades (S3, S4) are built in Z3 from small lemmas proven for every non-negative input (L1 to L5): each whole-trade claim adds the lemma instances it needs as assumptions, each guarded by that lemma's preconditions, and Z3 checks that the claim follows.
Kani's bounded tier and Proptest tie the Z3 model to the compiled Rust: they check the same statements on the code itself.
The constant the model needs (`MAX_FEE_BPS`) is read from the program's `src/config.rs`, its one place, so a client's program that changes the cap is proven at its own cap.
The rules have no division, so every rules harness runs over the full domain in the default tier.

Run them (`docs/toolchain.md` has the setup), for any program the generator made:

```sh
source scripts/toolchain-env.sh && cd programs
cargo kani -p single-use-time-gated -j --output-format=terse                     # the default tiers
RUSTFLAGS="--cfg kani_full" cargo kani -p single-use-time-gated --harness <name>  # a full-domain harness
cd .. && python programs/single-use-time-gated/proofs/pricing_z3.py              # with z3-solver 5.4.1.0
cd programs && cargo test -p single-use-time-gated --lib --test maths            # unit tests and Proptest
```

CI runs the Kani default tiers and the Z3 proofs on every pull request that changes on-chain code (the `kani` job, which runs every `programs/*/proofs/*_z3.py`), and Proptest in the `rust` job.

## The properties

IDs are stable; the Kani harnesses and the Z3 claims carry them.

**Constant product (`pricing::out_given_in`, the `time-gated` and `allowlisted` rule sets, every reserve, amount and fee up to `MAX_FEE_BPS`)**

| ID | Property | How |
| --- | --- | --- |
| E1 | The output is exactly `floor(r_out × in × (10,000 - fee) / (r_in × 10,000 + in × (10,000 - fee)))`, 0 when the denominator is | Z3 (with M1 to M4, every input); Kani (`the_output_is_the_formulas_floor_bounded`, reserves and amounts below 8, every fee up to the cap) |
| C1 | A trade never pays out more than the output reserve, never all of it while both sides hold anything, and nothing for nothing in, so no trade can empty a market | Z3 (every input); Kani (below 8, within E1's harness; every input behind `kani_full`); Proptest (`a_trade_never_pays_out_the_whole_side`) |
| S1 | A swap never lowers the product of the reserves: the input reserve grows by the whole input, the fee included, and the output reserve falls by the output | Z3 (every input); Kani (below 8; every input behind `kani_full`, through `mul_div`'s exact 256-bit product); Proptest (`the_product_of_the_reserves_never_falls`) |
| S2 | The output never falls as the input rises, and never rises as the fee rises | Z3 (from L1); Kani (below 8; every input behind `kani_full`); Proptest (`more_in_never_pays_out_less`, `a_higher_fee_never_pays_out_more`) |
| S3 | Two trades in the same direction never pay out more than one of their sum, the first trade's whole input, fee included, staying in the input reserve | Z3 (from C1, L2 and L3); Kani (below 8; every input behind `kani_full`); Proptest (`splitting_a_trade_in_two_never_pays_out_more`) |
| S4 | Trading an amount and all of its output straight back never returns more than the amount, at every fee up to the cap, 0 included | Z3 (from L4 and L5); Kani (below 8; every input behind `kani_full`); Proptest (`a_round_trip_never_returns_more_than_went_in`) |

**The fixed-price sale (`pricing::fixed_price_out`, the `fixed-price-sale` rule set, every amount and price, both ways)**

| ID | Property | How |
| --- | --- | --- |
| P1 | The price is exactly `floor(in × numerator / denominator)`, `price_tokens / price_money` for a buy and `price_money / price_tokens` for a sale, so the market never pays out more than the sale price and by less than one unit; it is `None` exactly when the denominator is 0 or the floor passes `u64::MAX` | Z3 (every input); Kani (below 8; every input behind `kani_full`); Proptest (`the_sale_price_rounds_down`) |
| P2 | Buying at the sale price and selling all of it straight back, or selling and buying straight back, never returns more than went in, so the refundable sale (`SINGLE-22`) can never be drained by round trips | Z3 (every input); Kani (below 8; every input behind `kani_full`); Proptest (`a_round_trip_at_the_sale_price_never_returns_more_than_went_in`, the buy first, and `selling_and_buying_back_at_the_sale_price_never_returns_more_than_went_in`) |
| P3 | More in never pays out less | Z3; Kani (below 8; every input behind `kani_full`); Proptest (`more_in_never_pays_less_and_splitting_never_pays_more`) |
| P4 | Two trades never pay out more than one of their sum, and when the sum's price fits in a u64 so does each part's | Z3; Kani (below 8; every input behind `kani_full`); Proptest (`more_in_never_pays_less_and_splitting_never_pays_more`) |
| P5 | A trade is charged exactly `ceil(out × denominator / numerator)`, what its output costs at the sale price rounded up (`fixed_price_cost`, `SINGLE-28`): at most its amount, so the swap only ever refunds, never less than the output is worth, and a buyer selling back what it bought gets back all it was charged but at most one unit | Z3 (every input); Kani (`a_trade_is_charged_its_outputs_cost_bounded`, below 8; every input behind `kani_full`); Proptest (`a_trade_is_charged_its_outputs_cost_and_never_more_than_its_amount`, `a_buyer_selling_back_what_it_bought_loses_at_most_one_unit`) |
| P6 | The refund is backed: with the token's whole supply seeded (`SINGLE-26`) the tokens outside the sale are at most those it has paid out, and `money × price_tokens >= paid_out × price_money` holds after the seed and after every buy and every sale, so every holder's sale back can be paid | Z3 (three claims: a buy keeps it, a sale keeps it, and under it every sale's payout is at most the money held, every input); the fuzzer checks it after every step of every sequence (`tests/fuzz.rs`) |

**The rules (`rules::check_trade`, `rules::check_params`, `rules::list_holds`, every parameter and every Unix time)**

| ID | Property | How |
| --- | --- | --- |
| G1 | Rules gate buys, never exits (`SINGLE-08`): a sale is refused only once a fixed-price sale has reached `closes_at` or been settled, its stated end, and on the other rule sets never | Kani (`a_sale_is_refused_only_by_the_sales_end`, every input) |
| G2 | A buy is refused exactly when the rule set's rule says so: time-gated from `opens_at` (inclusive) until `buys_close_at` (exclusive) or for good when it is 0; the fixed-price sale from `opens_at` until `closes_at` (exclusive) and never once settled; allowlisted always for a listed wallet and for anyone from `public_at`, the list holding exactly until `public_at`, for good when it is 0; on every rule set never before `SEED_BUY_DELAY_SECS` (one second) after the seed, `now >= seeded_at + SEED_BUY_DELAY_SECS` (`SINGLE-32`) | Kani (`a_buy_is_refused_exactly_when_the_rule_says`, and `the_list_holds_exactly_until_public_at` on the allowlisted market, every input) |
| G3 | A market is created exactly when the spec's creation rules allow it: a seeder that is not the default key, `token_index` 0 or 1, `fee_bps` at most `MAX_FEE_BPS`, `opens_at` at most `MAX_OPEN_DELAY_SECS` after creation, `buys_close_at` 0 or after `opens_at` and more than a second after creation (`SINGLE-27`, `SINGLE-32`), both price parts above 0, `closes_at` after `opens_at`, more than a second after creation and at most `MAX_SALE_SECS` after creation, a proceeds owner and a list authority that are not the default key, `public_at` 0 or at most `MAX_PUBLIC_DELAY_SECS` after creation (`SINGLE-31`); a bound that would pass `i64::MAX` refuses the market instead of wrapping | Kani (`creation_accepts_exactly_what_the_rules_allow`, every input) |
| G4 | Every market creation accepts can be seeded in its own second, and then has buys that do open: from `opens_at` or a second after creation, whichever is later, on the time-gated market and the fixed-price sale, with the sale's sales back open then and from creation, so the refund window is never empty; on the allowlisted market from a second after creation for a listed wallet and, when `public_at` is not 0, for anyone from `public_at` or a second after creation, whichever is later | Kani (`every_market_creation_accepts_opens_its_buys`, every input) |
| G5 | A seed is accepted exactly while the market's buys can still open a second after it (time-gated: that second before `buys_close_at` when it is not 0; the sale: before `closes_at`; allowlisted: always, but at the last second an `i64` holds), and every seed accepted on a market creation accepts leaves buys that open after it: from `opens_at` or the second after the seed, whichever is later, or from that second for a listed wallet (`SINGLE-27`, `SINGLE-32`) | Kani (`a_seed_is_accepted_exactly_while_buys_can_still_open`, every input) |

**No overflow and no panic**

| ID | Property | How |
| --- | --- | --- |
| N1 | `out_given_in` never overflows or panics, for every reserve and amount and every fee up to 100%, far past the cap | Kani (`out_given_in_never_panics`, every input); Z3 (M4) |
| N2 | `fixed_price_out` never overflows or panics, for every amount and price both ways, and is `None` whenever the price part it divides by is 0 | Kani (`fixed_price_out_never_panics`, every input); Z3 (the u128 product never overflows) |
| N3 | `fixed_price_cost` never overflows or panics, for every output and price both ways, and is `None` whenever the price part it divides by is 0 | Kani (`fixed_price_cost_never_panics`, every input) |

The rules harnesses (G1 to G4) run `check_trade` and `check_params` on every `i64` time and every parameter too, so neither ever panics.

**The arithmetic underneath (`pricing::mul_div`)**

| ID | Property | How |
| --- | --- | --- |
| M1 | `mul_div`'s 256-bit product is exact, and the checked additions into its high half never overflow | Z3 (every pair of u128s) |
| M2 | One step of its long division takes the divisor exactly when the doubled remainder plus the next bit reaches it, and keeps `floor(N / 2^k) = quotient × d + remainder` with the remainder below the divisor; with the base case and the last step, the quotient is exactly `floor(a × b / d)` | Z3 (the step, every remainder, bit and divisor) |
| M3 | The quotient fits in a u128 exactly when the high half is below the divisor | Z3 |
| M4 | `amount × (10,000 - fee)` and `reserve_in × 10,000` plus it fit in a u128 for every fee up to 100%, and `out_given_in`'s quotient is at most `reserve_out`, so `mul_div` never saturates and the cast to u64 never truncates | Z3 (every input) |

**Lemmas** (Z3, every non-negative input; the whole-trade claims are built from them)

| ID | Lemma |
| --- | --- |
| L1 | The curve's output, `floor(e_out × x / (e_in + x))`, never falls as its input rises |
| L2 | The curve's output never rises as its input reserve rises |
| L3 | Two legs on the curve never pay out more than their sum at once |
| L4 | The first leg of a round trip pays out no more than the fee-free curve: `out × (r_in + a) <= r_out × a` |
| L5 | The leg back pays out no more than the fee-free curve: `back × r_out <= (r_in + a) × out` |

## Measured

Run on 2026-12-08 on the owner's Mac (20 cores) while other build sessions loaded it (load average 80 to 215), so an idle machine or CI runner is faster; the build is included in each wall time.

| Example | Kani default tier | Slowest harnesses | Z3 |
| --- | --- | --- | --- |
| `single-use-time-gated` | 10 harnesses verified, 0 failed, 473 s wall (141 s of it the cold build) | S2 324 s, S3 322 s, G3 242 s, E1 236 s, N1 69 s | 17 of 17 proven, 4.6 s |
| `single-use-allowlisted` and `single-use-fixed-price-sale`, run together | 19 harnesses verified, 0 failed, 453 s wall | allowlisted: G4 429 s, G3 348 s, S2 344 s, S3 338 s, E1 248 s; the fixed-price sale's pricing harnesses under 11 s each | 17 of 17 and 6 of 6 proven, 4.6 s and 2.0 s |

Run again after [the hardening](https://github.com/imDev2023/testing-pipeline/issues/337) on 2026-12-08, one example at a time with warm builds, at a load average of 5 to 9:

| Example | Kani default tier | Z3 |
| --- | --- | --- |
| `single-use-time-gated` | 11 harnesses verified (G5 added), 0 failed, 129 s wall | 17 of 17 proven, 2.1 s |
| `single-use-fixed-price-sale` | 11 harnesses verified (N3, P5 bounded and G5 added), 0 failed, 212 s wall | 10 of 10 proven (P5 and three P6 claims added), 2.1 s |
| `single-use-allowlisted` | 12 harnesses verified (G5 added), 0 failed, 117 s wall | 17 of 17 proven, 2.0 s |

Run again on 2026-12-09 after the seed's buy delay (`SINGLE-32`), one example at a time, at a load average of 6 to 10:

| Example | Kani default tier | Z3 |
| --- | --- | --- |
| `single-use-time-gated` | 11 harnesses verified, 0 failed, 147 s wall | 17 of 17 proven, 2.1 s |
| `single-use-fixed-price-sale` | 11 harnesses verified, 0 failed, 250 s wall (G3, G4 and G5 140 s to 238 s each) | 10 of 10 proven, 2.3 s |
| `single-use-allowlisted` | 12 harnesses verified, 0 failed, 126 s wall | 17 of 17 proven, 2.2 s |

The first version of the delay built its refusals in more places (`check_seed` gained an `Overflow` beside each rule set's error, and `check_trade` a second `JustSeeded`), and the fixed-price G5 alone then ran for over 16 minutes, so that CI's Kani job did not finish; each rule set now refuses from one place per rule, as before, and the times are back where they were.

The constant-product bounded harnesses dominate: `out_given_in`'s `mul_div` carries a 128-step long division Kani encodes whatever the bounds, as the tax AMM's curve does.
The rules harnesses cover every input; their cost is the Anchor error each refusal builds.
Proptest's 10,000 cases a property (`tests/maths.rs`) take under a second for each example.

## Mutation checks

Each was made in the generated example only, checked, then undone with `node scripts/single-use-amm.mts update`; each proof that should catch it did.

| Mutation | Caught by |
| --- | --- |
| `fixed_price_out` rounds up (`div_ceil`) instead of down | Kani: P1 (`the_sale_price_is_the_floor_bounded`, `out × denominator <= exact` fails) and P2 (`a_round_trip_at_the_sale_price_never_returns_more_bounded`, `back <= amount` fails) |
| The time-gated market's buys open after `opens_at` (`now > opens_at`) instead of at it | Kani: G2 (`a_buy_is_refused_exactly_when_the_rule_says`) and G4 (`every_market_creation_accepts_opens_its_buys`) |
| The Z3 model's floor made a ceiling (`q·d >= n, q·d < n + d`) | Z3: P1 twice, P2 and P4 fail with counterexamples; N2 and P3 still hold, as they should |

## What the hardening changed

[The template's hardening](https://github.com/imDev2023/testing-pipeline/issues/337) ran a Book of Knowledge gap pass over these properties on 2026-12-08 ([`round-1.md`](round-1.md), "Book of Knowledge"), and changed them with the code:

- G4 had passed while a time-gated market could be created with `opens_at` and `buys_close_at` both already past, whose buys never opened, because it asserted the buy at `opens_at`, which can be before creation (BOK-04; hardening finding H028).
  Creation now refuses such a close, and G4 asserts the buy at `opens_at` or creation, whichever is later, on every rule set; G3 states the new rule.
- A seed after the market's buys could never open again locked the seed for good (BOK-05, H027): `seed` now refuses it, and G5 states and proves the rule.
- The sale kept a buy's whole input while it paid out whole token units rounded down (BOK-03, H023): P5 states and proves the charge, and N3 its absence of panics.
- Nothing stated or proved the invariant the refund rests on (BOK-02): P6 does now, in Z3 and in the fuzzer, and with the whole-supply seed (`SINGLE-26`, H001) it covers every token outside the sale.
- G3 states the bound on an allowlisted market's `public_at` (H044, `SINGLE-31`).
- After round 2, the owner's answer 2b on 2026-12-09 opened buys no earlier than a second after the seed (H026, `SINGLE-32`): G2's rule gains `now >= seeded_at + SEED_BUY_DELAY_SECS` on every rule set, the delay a build-time constant in `config.rs`, the harnesses' market standing gains `seeded_at`, G3 states the creation bound it moves (a close more than a second after creation), G4 asserts the first buy a second after a seed in the creation's own second, and G5 the seed's own bound and the first buy after it; the fuzzer's model refuses a buy in the seed's second with `JustSeeded` and must reach that outcome.

What the pass left open, proof and coverage gaps with no defect behind them, signed off by the owner's answer 5a of 2026-12-09 ([`sign-offs.md`](sign-offs.md)) with BOK-10 and BOK-13: E1's exact output is never checked against the Rust where `mul_div` takes its long-division path beyond the bounded tier and Proptest's ranges (BOK-06, a coverage gap with no defect: a Python port matched the exact floor on that path), the `kani_full` harnesses are not run in CI (BOK-07), the reserves-against-vaults invariant is checked only by the fuzzer (BOK-08), and G3's restatement follows `check_params` line by line rather than the spec independently (BOK-12).
