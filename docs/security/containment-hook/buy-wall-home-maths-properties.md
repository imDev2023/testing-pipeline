# Buy wall home markets: maths properties

The properties the maths of a buy wall home market satisfies, the cost of forcing its unlock that [`HOOK-61`](../../decisions.md#hook-61-what-forcing-an-unlock-costs-on-a-buy-wall-home-market) publishes, and how each one is established, in the format of the hook's list ([maths-properties.md](maths-properties.md)) and the buy wall AMM's staking list ([staking-maths-properties.md](../buy-wall-amm/staking-maths-properties.md)).
Book of Knowledge chose them in [Containment hook and buy wall AMM: hardening of buy wall home markets](https://github.com/imDev2023/testing-pipeline/issues/374) on 2026-12-09, beside round 1 of the review ([buy-wall-home-round-1.md](buy-wall-home-round-1.md)), at the bar's "Test layers" 2 and 3 ([`docs/spec/README.md`](../../spec/README.md#test-layers)), for the rules of [`docs/spec/containment-hook.md`, Home markets on the buy wall AMM](../../spec/containment-hook.md#home-markets-on-the-buy-wall-amm).
Code locations are at `da6033e`, relative to the repository root; Pipeline's router and interface crate are read from the project's fixture at `b1e6b6b`, never copied.
This is an internal verification, never presented as an audit.

**Result: no counterexample is open.**
`HOOK-61`'s closed form is derived correctly from the program and Pipeline's fees, and the integer model reproduces every cell of the spec's table to the hundredth of a percent.
No formula error, no test that measures something other than it claims, and no overstated proof was found.
The reader's Kani proof is not vacuous, and neither the spec nor `HOOK-58` or `HOOK-59` overstates it.
Four candidate findings came out of the pass, all Info: the split's rounding on dust trips (C-BOK-1), two inexact spec sentences (C-BOK-2, C-BOK-3) and a goal-cost test that never trims or places a wall (C-BOK-4); the two sentences are fixed.
Of the 18 properties BH-1 to BH-18, the five built in this ticket (BH-11 to BH-15, merged in `daf5c50`) pass.

## How the properties were chosen

Book of Knowledge read the code at `da6033e` that the hook's goal counter depends on: the buy wall AMM's swap maths (`programs/buy-wall-amm/src/pricing.rs`, `books.rs`, `cap.rs`, `opening.rs`), the hook's reader (`programs/containment-hook/src/buy_wall_market.rs`), `bind`'s counter checks, `unlock`'s comparison, and Pipeline's fee on each leg.
It wrote three exact-integer models (integers and `fractions` only, kept with the working files, out of the repo):

- a line-by-line port of the buy wall AMM's swap maths (`sell_step`, `buy_step`, `walk`, `sell`, `buy`, `share`, `FeeSplit::of`, `Counters::after`, `accrue`, `ratchet`, `trim`, `Inventory::after_swap`, `open`) and Pipeline's `fees::ceil_bps` and `pipeline_fee`, with the same overflow refusals;
- the goal-cost scenarios below;
- three bounds over 50,280 random markets, fees, splits and sizes, of which 46,083 priced both legs.

It then proposed 18 properties, BH-1 to BH-18, ranked the gaps, and raised four candidate findings, which went to the review.

Out of scope here, because another layer owns them:

- Account, signer and CPI checks, and the gates and tooling, are the review's ([buy-wall-home-round-1.md](buy-wall-home-round-1.md)), not maths properties.
- The buy wall AMM's pricing and cap maths are proven in [its own list](../buy-wall-amm/maths-properties.md), and Pipeline's fees in Pipeline's own verification; the properties below call those functions rather than restating them.
- The income a wash can earn beside its round trip, the reward share of its own trim, is review finding C001, which the cost formula does not price.

## How the properties are checked

| Tool | What it gives | Where |
| --- | --- | --- |
| **Kani** | A proof of the Rust itself, for every input in the stated bound | `programs/containment-hook/src/buy_wall_market.rs` (the reader), `programs/containment-hook/src/terms.rs`, `programs/buy-wall-amm/src/books.rs`, `programs/buy-wall-amm/src/state.rs` |
| **Proptest** | Random cases against the real functions, compared with an exact rational model; the round-trip properties run 40,000 cases and fail unless at least 10,000 priced both legs | `programs/containment-hook/tests/bok_buy_wall_wash.rs` (BH-12 to BH-14), `programs/buy-wall-amm/src/books.rs` (BH-11), `programs/buy-wall-amm/src/cap.rs` (BH-15) |
| **LiteSVM** | The compiled programs through the real router | `programs/containment-hook/tests/buy_wall_goal_cost.rs`, `programs/containment-hook/tests/buy_wall_home.rs`, `programs/buy-wall-amm/tests/layout.rs` |
| **Fuzzers** | Invariants after every step of random action sequences | the hook's `programs/containment-hook/tests/buy_wall_support/fuzz.rs`; the buy wall AMM's ledgers, `programs/buy-wall-amm/tests/common/ledgers.rs` |
| **Exact model** | The derivation's numbers in integers, kept with the working files | its figures are below |

Run them (`docs/toolchain.md` has the setup):

```sh
source scripts/toolchain-env.sh && cd programs
cargo kani -p containment-hook -j --output-format=terse      # the default tier, the reader's proof among them
cargo test -p buy-wall-amm --lib                              # BH-11 and BH-15
cargo test -p containment-hook --test bok_buy_wall_wash       # BH-12, BH-13 and BH-14
cargo test -p containment-hook --test buy_wall_goal_cost      # the spec's nine cells through the router
```

## HOOK-61's cost formula, derived from the code

### What each leg does

| Step | Code | What it does |
| --- | --- | --- |
| Buy, Pipeline's fee | `fixtures/pipeline/programs/pipeline/src/lib.rs:928-937`; `fixtures/pipeline/programs/pipeline-strategy-interface/src/lib.rs:321-323`, `:401-434` | `ceil(net_sent x 25 / 10,000)` moved from the trader's input on top of `amount_in`; `net_sent = amount_in` for wrapped SOL |
| Buy, market fee | `programs/buy-wall-amm/src/pricing.rs:243-247` | `fee = ceil(a x fee_bps / 10,000)` off the credited input first; `a - fee` goes to the curve |
| Buy, curve | `programs/buy-wall-amm/src/pricing.rs:130-159`, `:249-258` | `next = s + floor(remaining x Q / liq)`, `out = floor(liq x Q x (next - s) / (next x s))`; at most two steps, through `L + W` below the wall's top |
| Sell, curve | `programs/buy-wall-amm/src/pricing.rs:88-120`, `:202-215` | `next = ceil(liq x Q x s / (liq x Q + remaining x s))`, `gross = floor(liq x (s - next) / Q)` |
| Sell, market fee | `programs/buy-wall-amm/src/pricing.rs:216-220` | `fee = ceil(gross x fee_bps / 10,000)` out of the output; `out = gross - fee`, refused at 0 |
| Sell, Pipeline's fee | `fixtures/pipeline/programs/pipeline/src/lib.rs:913-927`; `fixtures/pipeline/programs/pipeline-strategy-interface/src/lib.rs:441-452` | `ceil(received x 25 / 10,000)` taken from what arrived, `received = out` |
| Books | `programs/buy-wall-amm/src/books.rs:71-103` | a sell takes `out + fee` from `pool_sol`; a buy adds `a - fee`; the fee is split into four ledgers |
| Counter | `programs/buy-wall-amm/src/books.rs:118-133` (line 130), written only by `programs/buy-wall-amm/src/instructions/swap.rs:200-203` | `fees_collected += fee`, the whole fee, both sides |
| Split | `programs/buy-wall-amm/src/books.rs:28-52` | `designer = floor(fee / 10)`, `suite = floor(fee / 10)`, `wall = floor(rest x w / 10,000)`, `recipient = rest - wall` |
| Recovery | `programs/buy-wall-amm/src/instructions/sweep_fees.rs:46-71`, `programs/buy-wall-amm/src/payouts.rs:168` | slot 0 pays `fees_recipient` whole to the fee recipient's wrapped SOL account |
| After pricing | `programs/buy-wall-amm/src/instructions/swap.rs:158-198`, `programs/buy-wall-amm/src/cap.rs:181-237` | guard, books, price, then the decay credit and the ratchet or trim, then the counters; none changes the trade just priced |

So the spec's premises hold: the market fee is on the input on buys and on the output on sells, and Pipeline's 0.25% is on top of the buy and out of the sell, both in SOL.

### The derivation

Send `V` lamports to the market; the trader spends `V(1 + f)`.
The buy books `rV` and puts `V(1 - r)` on the curve, which moves the price from `s0` to `s1` with `V(1 - r) = L(s1 - s0) / Q` along constant liquidity (or `L + W` below the wall's top, piecewise).
Selling every token bought walks the same liquidity back from `s1` to `s0`, so `gross = V(1 - r)` up to rounding, the sell books `rV(1 - r)` and pays `V(1 - r)^2`, of which the trader keeps `(1 - f)V(1 - r)^2`.
Fees booked: `rV + rV(1 - r) = rV(2 - r)`.
The trader's loss before recovery: `V((1 + f) - (1 - f)(1 - r)^2)`.
The fee recipient's recovery: `a x 0.8 x (1 - w) x rV(2 - r)`, the designer and suite taking a tenth each.
Per unit of fees booked:

```
cost / fees = ((1 + f) - (1 - f)(1 - r)^2) / (r(2 - r)) - 0.8 a (1 - w)
```

which is `HOOK-61`'s formula.
The pool's depth drops out, so a goal costs the same however it is split into trips, up to rounding.

### Nothing between the legs changes the sell's proceeds

- The trim: `after_swap` trims only when `held > cap` (`programs/buy-wall-amm/src/cap.rs:214-232`).
  After a buy the curve holds fewer tokens than before, and before any swap `held <= cap` except where `MIN_LIQUIDITY` stopped a trim, in which case `new_L >= L` and nothing is trimmed (`programs/buy-wall-amm/src/cap.rs:162-165`).
  So a buy never trims; it can only ratchet the cap down (`programs/buy-wall-amm/src/cap.rs:196-213`), which changes no pricing input.
  The trim comes in the sell's own after-pricing step, after the sell was priced (`programs/buy-wall-amm/src/instructions/swap.rs:175-181`), so the spec's sentence is right.
  In the model no buy trimmed in 800 mixed swaps with the clock moving, and with a day between trips the wash trims three times and costs exactly the same per fee (28.2102%, 84.8756% and 199.8752%, unchanged); BH-15 now states the first half as a property.
  Had a trim come between the legs it would only raise the cost (a 20% thinner curve cuts a 50 SOL sell's gross from 49.50 to 45.72 SOL).
- The wall: `place_wall` is refused in a slot a swap ran in and capped by `low_since_placement` (`POOL4-50`), so any wall placed between the legs sits at or below the price the buy started from, and the sell back never reaches more wall than the buy did.
  Round trips that cross a placed wall's top both ways match the formula to 1 to 2 lamports.

### The model's numbers

The spec's table, on the LiteSVM test's market (800M tokens of 6 decimals and 100 SOL, `programs/containment-hook/tests/buy_wall_support/mod.rs:32-33`), 50 SOL trips to a 10 SOL goal, as `programs/containment-hook/tests/buy_wall_goal_cost.rs:68-81` washes:

| Fee (bps) | Wall split (bps) | Who | Trips | Measured | Formula | Deviation (lamports) |
| --- | --- | --- | --- | --- | --- | --- |
| 300 | 0 | fee recipient | 4 | 28.2102% | 28.2102% | +4.00 |
| 300 | 5,000 | fee recipient | 4 | 68.2102% | 68.2102% | +4.00 |
| 300 | 0 | outsider | 4 | 108.2102% | 108.2102% | +4.00 |
| 100 | 0 | fee recipient | 11 | 44.8756% | 44.8756% | +11.00 |
| 100 | 5,000 | fee recipient | 11 | 84.8756% | 84.8756% | +11.00 |
| 100 | 0 | outsider | 11 | 124.8756% | 124.8756% | +11.00 |
| 25 | 0 | fee recipient | 41 | 119.8752% | 119.8752% | +71.75 |
| 25 | 5,000 | fee recipient | 41 | 159.8752% | 159.8752% | +71.75 |
| 25 | 0 | outsider | 41 | 199.8752% | 199.8752% | +71.75 |

Every cell is the spec's to the hundredth of a percent; the deviation is about one lamport a trip (Pipeline's two ceilings), always against the trader and well inside the test's 10 lamports a trip.

Odd fees (25, 26, 37, 99, 101, 150, 299 and 300 bps) and splits (0, 1, 3,333, 5,000, 9,999 and 10,000 bps), one 10 SOL trip each: every fee recipient and outsider cell is within 0.4 to 1.8 lamports of the formula, above it.

Trip size at the create form's defaults (1%, half to the wall; formula 84.88% and 124.88%):

| Trip (lamports) | Fees booked | Fee recipient | Outsider |
| --- | --- | --- | --- |
| 2 and 3 | refused (`ZeroOutput`) | - | - |
| 10 to 100 | 2 | 150.00% | 250.00% |
| 300 | 6 | 83.33% | 150.00% |
| 1,000 | 20 | 95.00% | 135.00% |
| 10,000 | 199 | 84.92% | 125.63% |
| 10^6 | 19,900 | 84.88% | 124.88% |
| 10^9 to 10^17 | - | 84.8756% | 124.8756% |

The fee recipient's cheapest round trip for every size from 2 to 5,000 lamports, before Solana's base fee:

| Fee (bps) | Wall split (bps) | Best trip (lamports) | Fees booked | Recipient gets | Measured | Formula |
| --- | --- | --- | --- | --- | --- | --- |
| 300 | 0 | 277 | 18 | 18 | 16.67% | 28.21% |
| 300 | 5,000 | 277 | 18 | 10 | 61.11% | 68.21% |
| 100 | 0 | 710 | 16 | 16 | 31.25% | 44.88% |
| 100 | 5,000 | 811 | 18 | 10 | 77.78% | 84.88% |
| 25 | 0 | 404 | 4 | 4 | 100.00% | 119.88% |
| 25 | 5,000 | 805 | 6 | 4 | 133.33% | 159.88% |

500 tiny buys then one sell, by the fee recipient: 18.97% at 3% (formula 28.21%), 33.43% at 1% (44.88%) and 106.54% at 0.25% (119.88%).
Solana's base fee of 5,000 lamports a signature undoes all of it: a 300-lamport buy at 3% books 9 lamports, so even 20 swaps in one transaction add 2,778% of the fees booked, while a 50 SOL round trip adds 0.0002% to 0.002%.
Extreme curves: at the lowest reachable opening price (`s = 2^45`) and the deepest curve (`L / Q = 0.0073` lamports) the deviation stays 1 to 1.5 lamports a trip; at a very high price (one token unit worth about 10^9 lamports) the floor on the token output costs the trader up to one unit's value (6.8 x 10^8 lamports on a 5 x 10^14 trip), always against the trader.
The split's rounding: the recipient's part of one fee is `fee - 2 floor(fee / 10) - floor(rest x w / 10,000)`, which lies in `[0.8(1 - w) fee, 0.8(1 - w) fee + 2(1 - w) + 1)`; for fees of 1 to 9 lamports the designer and suite get 0.

Three bounds over the 46,083 random round trips that priced both legs:

- B1: an outsider's cost is always at least the fees booked plus Pipeline's two fees.
- B2: an outsider's cost is never more than 2 lamports below the formula (the lowest found was 0.84 lamports below, at 26 bps on a 388-lamport trip, from the market fee's ceiling raising the fees booked); the lowest outsider cost per fee found is 108.2102%.
- B3: the fee recipient's cost is never below the formula by more than the split rounding it gained plus 2 lamports.

So no size, fee or split lets anyone but the fee recipient book fees for less than they cost beyond a fraction of a lamport a trip; small trips are dearer, since Pipeline's fee rounds up to a whole lamport on every leg.
The fee recipient can, by the split's rounding, before transaction fees, and not once the base fee is counted (C-BOK-1).
The curve's own rounding never favours the trader in a round trip (B1, and the buy wall AMM's Proptests `a_buy_sold_straight_back_never_returns_more` and its wall variant, `programs/buy-wall-amm/src/pricing.rs:1284`, `:1348`).

### What the goal-cost test measures

- `programs/containment-hook/tests/buy_wall_goal_cost.rs` washes a fresh launch through the real router in LiteSVM to a 10 SOL goal in 50 SOL trips for the nine cells (`:109-121`), sweeps slot 0 back to a washer that is the fee recipient (`:76-80`), and compares the wrapped SOL spent with the closed form within 10 lamports a trip (`:82-91`); the integer model reproduces those runs at 1 to 1.75 lamports a trip.
- It measures what the spec says it measures, the formula against the program for the table's cells.
- It does not move the clock (the harness's `send` keeps the Unix time, `programs/buy-wall-amm/tests/common/mod.rs:727-741`), so the decay credit stays 0, the cap never falls and no trim happens; and it places no wall, so the trim and wall sentences rest on the reasoning above, the model and BH-15, not on this test (C-BOK-4).
- Its cost counts the wrapped SOL account only, so transaction fees and rent are outside it, as they are outside the formula.
- Its closed form restates the spec's, so it checks the program against the formula, not the formula's derivation, which is the section above.
- Since review finding C034's fix it also holds each cell to the spec's table as literals, so a share change no longer moves both sides of the comparison.

## The Kani proof's scope

The proof is in `programs/containment-hook/src/buy_wall_market.rs:61-93`.

What it proves, for every byte string of length 0 to 1,025 (`bytes: [u8; 1025] = kani::any()`, `len <= 1025`, lines 72-75):

- `fees_collected(data)` returns `Some` exactly when `len == MARKET_STATE_SIZE`, the first 8 bytes are `MARKET_STATE_DISCRIMINATOR` and byte 8 is `KNOWN_VERSIONS[0]`, both directions (lines 79-91);
- when it returns `Some(counter)`, `counter` is the little-endian u128 of bytes 261 to 276, with 261 written as a literal apart from the struct (line 66);
- `fee_side(data)` is `Some(1)` in exactly the same cases and `None` otherwise;
- neither panics.

What it assumes:

- `#[kani::unwind(17)]`, enough for the 8-byte discriminator comparison, the 16-byte copy and the one-element `KNOWN_VERSIONS.contains`; Kani's unwinding assertions are on by default, so a bound too small fails the proof rather than passing it silently.
- The array length 1,025: every length up to one byte past the market state; longer data takes the same `data.len() != MARKET_STATE_SIZE` branch (line 32) as 1,025, so nothing of interest is excluded.
- `MARKET_STATE_SIZE`, `MARKET_STATE_DISCRIMINATOR` and `KNOWN_VERSIONS` come from the code under proof and the buy wall AMM's crate, not literals; they are pinned elsewhere: `MARKET_STATE_SIZE = 1_024` at `programs/buy-wall-amm/src/config.rs:94`, `b"BWMARKET"` at `programs/buy-wall-amm/src/state.rs:25`, the size and an alignment of 1 by `const` asserts at `programs/buy-wall-amm/src/state.rs:203-204`, and `KNOWN_VERSIONS == DEPLOYED_LAYOUT_VERSIONS == [LAYOUT_VERSION]` by the `const` assert at `programs/containment-hook/src/buy_wall_market.rs:19-23`.
  Only the offset is independent of the struct, as the doc comment says.

Is it vacuous anywhere?
No: the only assumption is the length bound, which keeps the whole state's length and every shorter or one-longer length, and the property is a biconditional, so a reader that refused everything would fail the `None => assert!(!whole)` arm.
CI runs it in the default tier (`.github/workflows/ci.yml:272`, `cargo kani --workspace`).

What it does not cover, and what covers it:

| Not covered by the proof | Covered by |
| --- | --- |
| The writer: only `pipeline_swap` changes `fees_collected`, by exactly the fee | code (`set_counters` is called only at `programs/buy-wall-amm/src/instructions/swap.rs:201-203`; `Counters::after` at `programs/buy-wall-amm/src/books.rs:118-133`); Kani `the_counters_add_exactly_the_trade_to_the_right_mint` (`programs/buy-wall-amm/src/books.rs:362`); the ledger fuzzer (`programs/buy-wall-amm/tests/common/ledgers.rs:230`, `:327-337`) |
| The setter writes at byte 261 of the deployed account | `programs/buy-wall-amm/tests/layout.rs:179-203` against the spec's table; the accessor proofs in `programs/buy-wall-amm/src/state.rs` |
| The deployed buy wall binary is the one the hook was built against | the hook's release gate (`HOOK-64`) and the freeze gate (`HOOK-63`), not maths |
| `counter_side == 1 - contained` and the zero check in `bind` (`programs/containment-hook/src/instructions/bind.rs:223-235`) | LiteSVM `programs/containment-hook/tests/buy_wall_home.rs` and the hook fuzzer's `bind` again steps; no proof |
| `counter_of`'s dispatch by owner (`programs/containment-hook/src/home_market.rs:67-69`) | LiteSVM and the fuzzer's unlock steps; no proof |
| `unlock_due`'s `u128 >= u128::from(u64)` comparison (`programs/containment-hook/src/terms.rs:60-73`) | Kani `the_unlock_is_due_exactly_by_the_goal_or_the_deadline` (`programs/containment-hook/src/terms.rs:327`) and `a_due_unlock_stays_due_for_every_input` (`:356`), over `Option<u128>`, so they hold for either strategy's counter |

Does the spec or a decision overstate it?
No.
The spec ("What the hook reads", `docs/spec/containment-hook.md:207-213`) and [`HOOK-58`](../../decisions.md#hook-58-what-the-goal-counts-on-a-buy-wall-home-market) claim that the value read is the 16 bytes at the frozen offset 261 of a whole market state and that nothing else is read as one, which is exactly the proof's content; the claim that only router swaps change the counter is attributed to ADR 0001, not to the proof.
[`HOOK-59`](../../decisions.md#hook-59-a-buy-wall-home-markets-state-the-hook-cannot-read) rests on the `const` assert, not on Kani, and says so.
One nuance, not a finding: the proof's comment lists the size, the discriminator and the version as if each were checked independently, but they come from the same constants the reader uses, so a change to them in the buy wall crate would pass this proof and be caught by the `const` asserts and the layout test instead.

## The properties

"Proven" means a Kani proof of the Rust for every input in its bound; "Holds" means established by tests, fuzzers or a compile-time assertion; "Passed" means a property built in this ticket that passes.

| ID | Property | Where it holds | Tool | Status |
| --- | --- | --- | --- | --- |
| BH-1 | The hook reads exactly the little-endian u128 at byte 261 of a whole version-1 market state, and nothing else | `programs/containment-hook/src/buy_wall_market.rs:31-52` | Kani, default tier (`buy_wall_market.rs:69-92`) | Proven |
| BH-2 | The buy wall AMM writes `fees_collected` at byte 261 and nothing else there | `programs/buy-wall-amm/src/state.rs:93`, `:227`, `:450-455` | `programs/buy-wall-amm/tests/layout.rs`; the accessor proofs in `state.rs` | Holds |
| BH-3 | Only `pipeline_swap` signed by the market signer changes `fees_collected` | `programs/buy-wall-amm/src/instructions/swap.rs:63-67`, `:200-203` | Code inspection; the ledger fuzzer (`ledgers.rs:230`) | Holds; no static check that no other instruction calls `set_counters` |
| BH-4 | Each swap raises `fees_collected` by exactly its fee, refusing on overflow | `programs/buy-wall-amm/src/books.rs:130` | Kani, default tier (`books.rs:362`); the ledger fuzzer (`ledgers.rs:327-333`) | Proven |
| BH-5 | `fees_collected` never falls | From BH-3 and BH-4 | The ledger fuzzer's lifetime totals (`ledgers.rs:95-125`) | Holds |
| BH-6 | Every accepted swap books a fee of at least 1 lamport, so `fees_collected == 0` exactly when no swap ever ran | `programs/buy-wall-amm/src/pricing.rs:216-220`, `:243-247`; `programs/buy-wall-amm/src/params.rs:45` (`fee_bps >= 25`) | Implied by `a_sells_fee_rounds_up` (`pricing.rs:448-470`) and the Proptest `outputs_round_down_and_fees_round_up` (`:1216`) | Holds; not stated as a property |
| BH-7 | The goal comparison is `u128 >= u64` widened, and a due unlock stays due | `programs/containment-hook/src/terms.rs:60-73` | Kani, default tier (`terms.rs:327`, `:356`) | Proven |
| BH-8 | `bind` takes the counter in the quote mint: `counter_side == 1 - contained`, no underflow, the buy wall's side always 1 | `programs/containment-hook/src/instructions/bind.rs:205-228` | LiteSVM `buy_wall_home.rs`; the hook fuzzer | Holds; no proof |
| BH-9 | `counter_of` reads a counter only for the two strategies' owners, `None` otherwise | `programs/containment-hook/src/home_market.rs:25-33`, `:56-69` | LiteSVM; the hook fuzzer | Holds; no proof |
| BH-10 | The hook reads only layout versions the buy wall AMM deployed, and its build fails on a new one | `programs/containment-hook/src/buy_wall_market.rs:18-23` | `const` assert | Holds |
| BH-11 | The fee recipient's part of a fee lies in `[0.8(1 - w) fee, 0.8(1 - w) fee + 2(1 - w) + 1)` | `programs/buy-wall-amm/src/books.rs:28-52` | Proptest (built in this ticket); beside the existing Kani `split_adds_up` and Z3 `pricing_z3.py` | Passed |
| BH-12 | An outsider's round trip costs `HOOK-61`'s closed form for the fees it booked, to within its rounding | `programs/buy-wall-amm/src/pricing.rs:88-270` | Proptest (built in this ticket); LiteSVM `buy_wall_goal_cost.rs` for the nine cells | Passed |
| BH-13 | An outsider never books fees for less than they cost | As BH-12 | Proptest (built in this ticket) | Passed |
| BH-14 | The fee recipient pays at least its closed form less the split rounding it gained less 2 lamports, and never profits | As BH-12 and BH-11 | Proptest (built in this ticket) | Passed |
| BH-15 | A price rise never trims, so no trim comes between a round trip's legs | `programs/buy-wall-amm/src/cap.rs:181-237`, `programs/buy-wall-amm/src/instructions/swap.rs:175-181` | Proptest (built in this ticket); the ledger invariant "within the cap after a swap" | Passed |
| BH-16 | Pipeline's fee is on top of a buy and out of a sell, rounded up | `fixtures/pipeline/programs/pipeline/src/lib.rs:900-937`; `fixtures/pipeline/programs/pipeline-strategy-interface/src/lib.rs:311-323`, `:441-452` | Pipeline's own verification; the LiteSVM test through the real router | Trusted |
| BH-17 | Self-dealing never profits for any role, the fee recipient included | The buy wall AMM as a whole | The buy wall fuzzer's L10 (`round-trip-fee-recipient`) | Holds |
| BH-18 | The hook's goal counter and the buy wall AMM's own `fees_collected` agree on every unlock step | `programs/containment-hook/src/instructions/unlock.rs:59-64` | The hook fuzzer (`buy_wall_support/fuzz.rs:1220-1229`) | Holds |

Book of Knowledge ranked what was worth building: BH-12 with BH-13 and BH-14 as one Proptest file, the buy wall analogue of the tax AMM's EC-1 and EC-2 ([maths-properties.md](maths-properties.md)), then BH-11's bracket, then BH-6, then BH-15.
The session built BH-11 to BH-15; BH-6 was not built.

### The five properties built

| ID | Property | How | Result |
| --- | --- | --- | --- |
| BH-11 | The fee recipient's part of a fee lies in `[0.8(1 - w) fee, 0.8(1 - w) fee + 2(1 - w) + 1)`, compared exactly: the designer and suite floors leave the market's part under 2 lamports above `0.8 fee`, the wall floor under 1 more (`HOOK-61`'s `a` term, C-BOK-1) | Proptest `the_recipients_part_is_its_share_to_within_three_lamports` (`programs/buy-wall-amm/src/books.rs`), 10,000 cases, fees 0 to 1,000 and any u64, splits 0, 1, 10,000 and any | Passed |
| BH-12 | An outsider's round trip costs `HOOK-61`'s closed form for the fees it booked, in exact rationals, to within 2 lamports below and `2 + 8(1 + g)` above, `g` the trip's rounding granularity (`ceil((L + W) / Q) + ceil(s_top^2 / Q^2)`, 2 on ordinary markets), through `buy_wall_amm::pricing` with and without a wall and Pipeline's `fees::pipeline_fee`, fee 25 to 300 bps, any split and size; measured -0.22 to +4.28 lamports on ordinary markets, lowest cost per fee 108.21% | Proptest `bh_12_a_round_trip_costs_the_closed_form_to_within_its_rounding` (`programs/containment-hook/tests/bok_buy_wall_wash.rs`), 40,000 cases, at least 10,000 priced both legs and 2,500 on ordinary markets | Passed |
| BH-13 | An outsider never books fees for less than they cost: a buy of `x` lamports and a sell of everything bought, Pipeline's fee on top of the buy and out of the sell, leaves the trader at least the fees booked plus Pipeline's two fees poorer, for every pool, liquidity, wall, fee 25 to 300 bps and size | Proptest `bh_13_an_outsider_never_books_fees_for_less_than_they_cost` (`programs/containment-hook/tests/bok_buy_wall_wash.rs`), 40,000 cases, at least 10,000 priced both legs | Passed |
| BH-14 | The fee recipient gains under 6 lamports of split rounding a round trip over `0.8(1 - w)` of the fees (from `FeeSplit::of`), pays at least its closed form less that rounding less 2 lamports (so less 8 at most), and never profits: it pays at least Pipeline's fees and the designer, suite and wall parts | Proptest `bh_14_the_fee_recipient_pays_at_least_its_closed_form` (`programs/containment-hook/tests/bok_buy_wall_wash.rs`), 40,000 cases, at least 10,000 priced both legs | Passed |
| BH-15 | A price rise never trims: from any state step 6 leaves (within the cap, or at `MIN_LIQUIDITY` where it stopped a trim), `after_swap` after any rise on the same liquidity, at any later time, never returns `Trimmed`, so no trim comes between a round trip's legs | Proptest `a_price_rise_never_trims` (`programs/buy-wall-amm/src/cap.rs`), 10,000 cases, at least 1,000 starting above their cap at `MIN_LIQUIDITY` | Passed |

## Candidate findings

### C-BOK-1: `HOOK-61` is not a floor for the fee recipient on trades with fees of a few lamports (Info)

`FeeSplit::of` floors the designer, suite and wall shares and gives the rest to the fee recipient (`programs/buy-wall-amm/src/books.rs:40-52`), so on a fee below 10 lamports the designer and suite get 0, and the recipient's part of any fee lies in `[0.8(1 - w) fee, 0.8(1 - w) fee + 2(1 - w) + 1)` rather than at `0.8(1 - w) fee`.
A fee recipient washing in round trips of a few hundred lamports books fees for 16.67% at 3% (formula 28.21%), 31.25% at 1% (44.88%) and 100% at 0.25% (119.88%), and the designer and suite are paid nothing on those fees.
Solana's base fee makes that path cost at least 2,778% of the fees booked even with 20 swaps in a transaction, so nobody can use it to reach a goal more cheaply, and it concerns only the party `HOOK-49` already treats as able to undo its own protection.

What happened: the review took it as C033, Not vulnerable, Info: the fee recipient would need at least 4,588 swaps in one transaction to beat its cell, and the spec's sentence is a wording point (the formula holds for fees large against a lamport); the bracket is now pinned by BH-11.

### C-BOK-2: fees are not a fixed proportion of SOL volume (Info, spec wording)

`docs/spec/containment-hook.md:212` said the fees and the SOL volume are each a fixed proportion of the other on one market.
`volume[1]` adds a buy's credited input and a sell's output (`programs/buy-wall-amm/src/books.rs:118-127`), so a buy's fee is `r` of its volume and a sell's `r / (1 - r)` of its volume, plus rounding, and the proportion depends on the mix of buys and sells.
No check depends on it; the sentence was a reason given for `HOOK-58`'s choice, which stands on its other reason.

What happened: the spec is fixed (with review finding C035): it now says the fee is `r` of a buy's SOL in and `r / (1 - r)` of a sell's SOL out.

### C-BOK-3: the hook's invariant 4 still named the tax collected (Info, spec wording)

`docs/spec/containment-hook.md:435` said `unlock` succeeds exactly when "the tax collected" reaches the goal; on a buy wall home market it is `fees_collected`, which the hook fuzzer checks (`programs/containment-hook/tests/buy_wall_support/fuzz.rs:1220`).

What happened: the spec is fixed (with review finding C035): invariant 4 now names the home market's goal counter, a tax market's tax collected or a buy wall market's fees collected.

### C-BOK-4: the goal-cost test never trims and never places a wall (Info, test coverage)

`programs/containment-hook/tests/buy_wall_goal_cost.rs` runs on a clock that never moves (`programs/buy-wall-amm/tests/common/mod.rs:727-741`) and calls no `place_wall`, so the decay credit stays 0, the cap never falls and no trim or wall is ever on the path.
The spec's sentence that a trim comes after the sell is priced is correct, and the integer model shows trims and walls leave the cost per fee unchanged, but the LiteSVM measurement exercises neither.

What happened: Info; question 1 on #374 covers it, since review finding C001, the income a wash earns from its own trim, is exactly what a clock that never moves hides, and its proposed regression test moves the clock a day.
BH-15 now states as a property that a price rise never trims, and review finding C034's fix holds each of the test's cells to the spec's literals; a goal-cost case with the clock moving and a wall placed was not built.

## Gaps still open, by value

1. A goal-cost case that moves the clock a day between trips and places a wall from the idle SOL, expecting the same closed form per fee (C-BOK-4); it lands with the answer to question 1 on #374, whose C001 test moves the clock.
2. BH-6 as a stated property: a Kani harness or Proptest that every priced trade at `fee_bps` from 25 to 300 books a fee of at least 1 lamport, which makes `bind`'s zero check mean "never traded".
3. Low: a small Kani harness for BH-9 over an owner of the tax AMM, the buy wall AMM or another program and arbitrary bytes; a unit test pinning BH-3, that no instruction but the swap calls `set_counters`.
