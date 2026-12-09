# Single-use AMMs: review round 1

Round 1 of the internal adversarial review of the single-use AMM template, run with Stronghold of Security and a Book of Knowledge gap pass on 2026-12-08, inside [Single-use AMMs: hardening of the template](https://github.com/imDev2023/testing-pipeline/issues/337), at commit `b41f1906`, the template as [#336](https://github.com/imDev2023/testing-pipeline/issues/336) left it, before any single-use program was deployed.
It is not an audit: it was run by agents inside the project's own hardening ticket, it is not independent and it guarantees nothing ([`BAR-19`](../../decisions.md#bar-19-code-review-and-what-reviews-are-called)).
No external review of the template or of any program made from it has been done.
[README.md](README.md) says what was reviewed and how; round 2, which verified every fix, is [round-2.md](round-2.md).

The review read the template (`templates/single-use-amm`) through the three examples the generator makes from it, with all three rule sets, and the shared `programs/mint-rules` and the generator (`scripts/single-use-amm.mts`) beside them.
Code locations are at `b41f1906`.
A path starting `src/` or `tests/` is relative to the example named after it, "sale" for `programs/single-use-fixed-price-sale/`, "time-gated" for `programs/single-use-time-gated/` and "allowlisted" for `programs/single-use-allowlisted/`; with no example named, the file and lines are the same in all three, as they are in `templates/single-use-amm/`, which renders to them.
Every other path is from the repository root.
"Tax Hnnn", "buy wall Hnnn" and "lending Hnnn" are findings of the sister reviews in `docs/security/`.

The questions only the owner can answer were posted on #337 on 2026-12-08 ([the comment](https://github.com/imDev2023/testing-pipeline/issues/337#issuecomment-7518487698)) and the owner answered them on 2026-12-09 (1a, 2b, 3a, 4a and 5a); the dispositions below record each answer, and [sign-offs.md](sign-offs.md) every finding they accept.

## Summary

The account, signer and CPI surface held up under 82 hypotheses.
Only Pipeline's router can reach `pipeline_init_market` and `pipeline_swap` (H039, H040), every vault, mint, PDA and remaining account is checked against the market's stored state (H047 to H050), credited input is capped by the vault's measured surplus (H017, H034), the hand-built `transfer_checked` matches both token programs (H052), `mint-rules` refuses every extension it does not list and cannot be fooled by a malformed extension list (H010, H021, H077), and the arithmetic rounds against the trader with no overflow at any accepted input (H024, H025, H058, H061).

The material risk sat in what the code did not tie down.
Two High findings were confirmed, the first in any of the suite's reviews:

- The fixed-price sale's refund, its defining promise ([`SINGLE-22`](../../decisions.md#single-22-the-refundable-sale)), was backed by one money pool that any holder of tokens from outside the sale could drain at the sale price, with no malice needed when the token traded lower elsewhere (H001, with H002 and H003).
- Nothing tied `token_index` to the asset users treat as the token, so a creator could point it at WSOL or USDC and turn every gate around: selling the real token became the gated "buy", making a time-gated or allowlisted market a honeypot that every rule, Kani proof and Aviary's display read as sound (H007).

Five Medium findings followed: H002 and H003 share H001's root cause; H008 and H009 let one payee of a fixed-price sale hold the other's `settle` hostage, because one instruction paid both; and H030 let supply kept outside a constant-product pool be sold into its locked money side.

Every High and Medium is fixed on the hardening branch, each with a regression test named `sos_<finding id>` that fails on `b41f1906`.
H030's fix, the whole-supply seed on the constant-product rule sets, is option (a) of question 1 on #337, which the owner chose on 2026-12-09.

| Result | Count |
| --- | --- |
| Hypotheses investigated | 82 (10 in tier 1, 30 in tier 2, 42 in tier 3) |
| Supplemental items, assessed in the coverage check | 3 (S001 to S003) |
| Confirmed | 22 |
| Potential | 17 (16 hypotheses and S001) |
| Not vulnerable | 44 |
| Needing manual review | 2 (S002 and S003, taken up by round 2) |

| Calibrated severity | Confirmed | Potential |
| --- | --- | --- |
| Critical | 0 | 0 |
| High | 2 (H001, H007) | 0 |
| Medium | 4 (H002, H003, H008, H009) | 1 (H030) |
| Low | 10 (H016, H023, H027, H031, H032, H035, H067, H072, H073, H074) | 13 (H014, H015, H026, H033, H034, H036, H043, H044, H059, H063, H075, H080, S001) |
| Info | 6 (H057, H060, H062, H066, H068, H069) | 3 (H022, H046, H076) |

| Root-cause class | Count | Findings |
| --- | --- | --- |
| Spec-level design | 23 | H001, H002, H008, H009, H014, H022, H026, H030, H031, H033, H034, H036, H043, H044, H046, H059, H060, H062, H063, H066, H067, H069, H080 |
| Code defect | 10 | H003, H007, H015, H016, H023, H027, H035, H068, H074, H075 |
| Operational | 4 | H032, H072, H073, S001 |
| Test or proof gap | 2 | H057, H076 |

H001 and H002 are classed as spec-level design because the refund was specified as a property of one shared pool; they were realised in code as a missing seed check, and hidden by a fuzzer that never held supply outside the sale (BOK-02).

## Findings

Dispositions as of 2026-12-09: "fixed" means fixed on the hardening branch with the regression test named, which fails on `b41f1906`; round 2 ([round-2.md](round-2.md)) verified each.
"Signed off" means accepted by the owner on 2026-12-09, by the answer on #337 named, for the reason under [Every finding left open](#every-finding-left-open) and in [sign-offs.md](sign-offs.md).
Each regression test is in `tests/hardening.rs` of the template and of every example it applies to.

| ID | Title | Verdict | Severity | Root-cause class | Disposition |
| --- | --- | --- | --- | --- | --- |
| H001 | Outside supply drains the fixed-price refund pool | Confirmed | High | Spec-level design | Fixed: whole-supply seed (`SINGLE-26`), `sos_h001` |
| H007 | `token_index` on a quote mint turns the gate around (a honeypot) | Confirmed | High | Code defect | Fixed: quote mint refused as the token (`SINGLE-29`), `sos_h007`; residual Low signed off (5a) |
| H002 | The seeder takes the proceeds owner's buyers' money; a last-slot refund race | Confirmed | Medium | Spec-level design | Fixed with H001 (`SINGLE-26`), `sos_h001` |
| H003 | A quote mint as the sale's token makes outside supply unbounded | Confirmed | Medium | Code defect | Fixed: quote mint refused as the token (`SINGLE-29`), `sos_h007` on every quote mint |
| H008 | Settle hostage through a payout account that requires memos | Confirmed | Medium | Spec-level design | Fixed: per-side settle (`SINGLE-30`), `sos_h009`; residual Low signed off (5a) |
| H009 | Settle hostage through a payout account frozen before the authority was revoked | Confirmed | Medium | Spec-level design | Fixed: per-side settle (`SINGLE-30`), `sos_h009`; residual Low signed off (5a) |
| H030 | Constant-product "locked liquidity" drained by supply kept outside the pool | Potential | Medium | Spec-level design | Fixed: whole-supply seed on every rule set (`SINGLE-26`), `sos_h030`; kept by the owner's answer 1a |
| H016 | `trader_output` naming the output vault desynchronises the reserves | Confirmed | Low | Code defect | Fixed: `sos_h016` |
| H023 | A fixed-price buy keeps its whole input, up to `pm/pt - 1` units more than its output costs | Confirmed | Low | Code defect | Fixed: ceil charge, rest refunded (`SINGLE-28`), `sos_h023` |
| H027 | A late seed gives a market whose buys never open | Confirmed | Low | Code defect | Fixed: seed refused (`SINGLE-27`), `sos_h027` |
| H031 | The allowlist binds the signing wallet only | Confirmed | Low | Spec-level design | Signed off (5a) |
| H032 | The upgrade authority can drain every vault before the freeze | Confirmed | Low | Operational | Signed off on devnet (4a); the mainnet rule in `SINGLE-05` and the mainnet checklist |
| H035 | A vault frozen before the freeze authority was revoked | Confirmed | Low | Code defect | Fixed: seed refuses a frozen vault (`SINGLE-18`), `sos_h035` |
| H067 | Unseeded and terminal states: stranded balances, rent, dead markets | Confirmed | Low | Spec-level design | Partly fixed (`SINGLE-29`); remainder signed off (5a) |
| H072 | A program frozen before registration or its final metadata URI | Confirmed | Low | Operational | Signed off (5a); on the mainnet checklist |
| H073 | `QUOTE_MINTS` compiles devnet USDC, with no mainnet check | Confirmed | Low | Operational | Signed off (5a); on the mainnet checklist |
| H074 | The generator's `check` trusts each manifest; an empty set passed | Confirmed | Low | Code defect | Fixed in the generator (generator tests) |
| H014 | A quote issuer's freeze halts trading and, through the coupled settle, the other side | Potential | Low | Spec-level design | Coupling fixed by per-side settle (`SINGLE-30`); the issuer's power signed off (5a) |
| H015 | A donation forces a zero-balance side's payout to run | Potential | Low | Code defect | Fixed: per-side settle (`SINGLE-30`), `sos_h009` and the fuzzer |
| H026 | A seed after `opens_at` gives the seeder an atomic first buy | Potential | Low | Spec-level design | Fixed: buys open a second after the seed (`SINGLE-32`, answer 2b), `sos_h026` |
| H033 | A frozen program is bound to today's router interface | Potential | Low | Spec-level design | Signed off on devnet (4a); the mainnet rule in `SINGLE-05` and the mainnet checklist |
| H034 | What the router's upgrade authority can do to markets | Potential | Low | Spec-level design | Signed off (5a) |
| H036 | One wallet can hoard a whole fixed-price sale with a free put | Potential | Low | Spec-level design | Disclosed in the spec and signed off (3a) |
| H043 | The list authority's powers, and roles that never rotate | Potential | Low | Spec-level design | Signed off (5a) |
| H044 | `public_at` unbounded | Potential | Low | Spec-level design | Fixed: bounded (`SINGLE-31`), `sos_h044` |
| H059 | Constant-product dust exits after a large dump | Potential | Low | Spec-level design | Signed off (5a) |
| H063 | `check_params` intent gaps beyond buys that close before creation | Potential | Low | Spec-level design | Partly fixed (`SINGLE-27`, `SINGLE-29`); remainder signed off (5a) |
| H075 | Generator: a public name with a newline renders as code | Potential | Low | Code defect | Fixed in the generator (generator tests) |
| H080 | A front end's integrator fee erodes the refund promise | Potential | Low | Spec-level design | Signed off (5a) |
| S001 | Token metadata grown after the seed raises every call's compute | Potential | Low | Operational | Signed off (5a) |
| H057 | The refund path is dead | Confirmed | Info | Test or proof gap | Fixed: live since H023's fix, `sos_h023` |
| H060 | The router's input fee and sub-unit sale dust can never be sold | Confirmed | Info | Spec-level design | Signed off (5a) |
| H062 | One-second windows | Confirmed | Info | Spec-level design | Signed off (5a) |
| H066 | The opening slot is the whole contest | Confirmed | Info | Spec-level design | Signed off (5a) |
| H068 | Quote and swap report some refusals with different errors | Confirmed | Info | Code defect | Signed off (5a) |
| H069 | Donations to a constant-product vault are stranded | Confirmed | Info | Spec-level design | Signed off (5a) |
| H022 | No bound on the sale's price ratio | Potential | Info | Spec-level design | Partly fixed (`SINGLE-28`); remainder signed off (5a) |
| H046 | The terms hash does not name the market address | Potential | Info | Spec-level design | Signed off (5a) |
| H076 | The generator exempts the client and the IDL from its drift check | Potential | Info | Test or proof gap | Signed off (5a) |

## High findings

Neither High rests on a lever flagged before anyone buys, which is what calibrated the sister reviews' honeypots to Medium (tax H007, H008; buy wall H001).

### H001: Outside supply drains the fixed-price refund pool

What: a sale back was refused only when the money reserve could not fill it (`src/pricing.rs:28-38`, sale), and the money reserve is one pool shared by every seller.
The seed checked only that the token side was above 0 and the money side was 0 (`src/instructions/seed.rs:57-64`, `:103-109`, sale) and never read the mint's supply, and a sale added whatever came in to the token reserve whoever sold it (`src/instructions/swap.rs:144-150`, sale).

Why it matters: any token outside the vault (the seeder's kept supply, a team allocation, an airdrop, tokens bought on another venue) sold in at the sale price took buyers' money, after which a buyer's sale back was refused `InsufficientLiquidity`.
An outsider holding `t` tokens takes `min(floor(t * pm / pt), money reserve)`, up to everything buyers paid.
H070 shows the form with no malice at all: whenever the token trades below the sale price elsewhere, honest arbitrage drains the pool.
The spec at `b41f1906` already scoped the refund to whole-supply seeds, but the program accepted any seed, so no buyer could rely on it.

Attack path: the creator mints 101 tokens, seeds 100 and revokes both authorities; a buyer pays 9 for 9 at 1:1; the seeder sells its kept token for 1; the buyer's sale of 9 is refused, with 8 left in the money reserve.
At 1,000 money for 3,000 tokens, ten buyers paying 1,000,000 are wiped out by a team selling its 3,000,000 outside tokens, and the first buyer's refund is refused.

Evidence: an exact-integer replay of the Rust reproduced both sequences, and Book of Knowledge's Z3 model found the general case (BOK-01).
High against the sister reviews' Mediums because the refund at a fixed price is the product's defining promise, supply outside the sale is the normal case rather than an attack, nothing in Pipeline's trust flags or Aviary showed it, and the drain is a riskless transfer from buyers rather than a price move they bear.
Tax H036, the nearest relative, was Medium because a tax market promises a quote, not a value.

Disposition: fixed in `bd374199` for the sale and in `cb492f05` for every rule set: after the transfer and after the mint authority has been required gone, `seed` requires the token vault's balance to equal the mint's supply (`BadSeed`, [`SINGLE-26`](../../decisions.md#single-26-every-seed-is-the-tokens-whole-supply)), so every token outside the vault was bought from it.
The refund's backing is property P6 in [maths-properties.md](maths-properties.md), proven in Z3 and checked by the fuzzer after every step.
Regression test: `sos_h001_the_sale_seeds_the_tokens_whole_supply` (sale).
Fix-break hypotheses H004 to H006 and H018 to H020 found no way around it: no minting after the seed, no extension that moves supply, donations counted by balance, burns only shrinking outside supply, confidential extensions refused, and no leak across markets.
What remains is a cost, not a hole: a token that already has outside holders cannot be launched until they give their units up (H067).

### H007: `token_index` on a quote mint turns the gate around

What: every rule set gates only trades whose output is the `token_index` mint (`is_buy`, `src/state.rs:67-68` time-gated, `:69-70` allowlisted, `:72-75` sale) and never the other direction (`src/rules.rs:37-47` time-gated, `:35-47` allowlisted, `:47-57` sale), which is how [`SINGLE-08`](../../decisions.md#single-08-rules-gate-buys-never-exits) ("rules gate buys, never exits") is proved; creation checked only `token_index <= 1`.

Why it matters: with `token_index` on WSOL or USDC, selling the real token became the gated "buy" and buying it the never-gated "sale".
On an allowlisted market with `public_at = 0`, only listed wallets, the creator's, could ever sell the real token; on a time-gated market nobody could sell it before `opens_at` or ever again after `buys_close_at`.
The creator drains the SOL side while buyers are trapped for good, buyers' principal lost permanently.

Evidence: the rules are pure functions of `token_index`, traced both ways in all three rule sets.
Nothing flagged it before purchase: Pipeline's trust flags read mint authorities, not `token_index`; Aviary's pair rule shows such a market as an ordinary token/SOL market; Canary catches the allowlisted form but not a time-gated one tested inside its window; and every on-chain rule and Kani property (G1, G2) reads as satisfied, so the suite's own safety claims would have told buyers the exit was open.

Disposition: fixed in `716dcb75`: `pipeline_init_market` refuses a `token_index` naming any of the `QUOTE_MINTS`, both native SOL mints and USDC (`BadInitData`, [`SINGLE-29`](../../decisions.md#single-29-a-markets-token-is-never-a-quote-mint)), in all three rule sets.
Regression test: `sos_h007_creation_refuses_a_quote_mint_as_the_token` (every example), which since round 2 tries every quote mint on either side and accepts the same mints with the token on the other side.
Residual, Low, signed off by the owner's answer 5a: for two mints neither of which is a quote mint, which one is "the token" is still the creator's word, and Aviary's pair rule can disagree with `token_index`; Aviary should read `token_index` when it labels a single-use market.

## Medium findings

### H002: The seeder takes the proceeds owner's buyers' money; a last-slot refund race

What: H001's root cause seen from the two payees: with a seeder distinct from the proceeds owner, nothing refused sales near the close (`src/rules.rs:47-57`, sale), and the terms hash the seeder signs covers the mints and parameters, not the seed amount or the supply.

Why it matters: a seeder that kept `k` tokens outside the seed sells them into the money vault just before `closes_at`, then `settle` pays the token vault, now holding those same `k` tokens again, to the seeder, and the depleted money vault to the proceeds owner.
The seeder ends with every token it would have had anyway plus `min(floor(k * pm / pt), money reserve)` of the proceeds owner's money, and the last slots become a race in which buyers who waited to refund lose.

Evidence: balances traced exactly through a buy, a last-second outside sale and `settle`, with the Rust's arithmetic.
Medium on its own because its victim and precondition differ from H001's (a seeder and proceeds owner who are distinct, adversarial parties); its chain carries H001's High.

Disposition: fixed with H001 in `bd374199` ([`SINGLE-26`](../../decisions.md#single-26-every-seed-is-the-tokens-whole-supply)): the seeder holds no tokens outside the vault, and every token outside is a bought one whose refund P6 backs; covered by `sos_h001_the_sale_seeds_the_tokens_whole_supply`.

### H003: A quote mint as the sale's token makes outside supply unbounded

What: creation accepted a quote mint as the sale's token (`src/rules.rs:17-19`, `src/instructions/init_market.rs:48-76`, sale), and the seed skipped the authority check for `QUOTE_MINTS`.

Why it matters: with WSOL or USDC as the token, outside supply is unbounded (anyone wraps SOL; Circle mints USDC), so the refund pool drains whenever SOL's price falls below the sale price, and no supply check could close it.
The finding also showed that both native mints keep a supply of 0 for good, so a whole-supply check written as `vault >= supply` would have failed open for them.

Evidence: native mint supply read from devnet; the code path traced through creation, seed, swap and settle.
Medium, below H001, because it needs a deliberate, odd configuration and a price move.

Disposition: fixed in `bd374199` (refused at the seed) and `716dcb75` (refused at creation in all three rule sets, [`SINGLE-29`](../../decisions.md#single-29-a-markets-token-is-never-a-quote-mint)); the landed `==` check refuses every quote mint again on its own.
Regression test: `sos_h007_creation_refuses_a_quote_mint_as_the_token`, which covered only USDC until round 2 and now covers all three quote mints.

### H008: Settle hostage through a payout account that requires memos

What: `settle` paid both vaults in one instruction and set `settled` only after both transfers (`src/instructions/settle.rs:101-136`, sale), each transfer a bare `TransferChecked` with no memo (`src/token.rs:87-122`, sale).

Why it matters: Token-2022 refuses a transfer into an account that requires memos unless a memo instruction comes just before it, and under a program's call only a memo the program itself sends counts.
A payee who turns on required memos on its Token-2022 payout account made every `settle` fail with `NoMemo`, so the seeder of a Token-2022 token could hold the proceeds owner's money, the buyers' payments, hostage with no deadline and release it at will.

Evidence: Token-2022's memo-transfer processor and the runtime's sibling-instruction syscall read from source; no LiteSVM run was made during the investigation.
Medium, as lending H006 (an issuer's freeze blocking every removal) was: severe, but the actor is a party the creation parameters name, the victim accepted that party, and the lock can be released.

Disposition: fixed in `17e41431` by the per-side `settle(mint_index)` ([`SINGLE-30`](../../decisions.md#single-30-a-sale-settles-each-mint-on-its-own)): each mint is settled on its own, as often as anyone likes after the close, so a refusing payout account holds back only its own side.
The mechanism is tested by `sos_h009_a_payout_that_refuses_one_side_never_holds_back_the_other` (sale); there is no dedicated memo test.
Residual, Low, signed off by the owner's answer 5a: a payee's own memo requirement still blocks its own side, which it can lift at any time, the tax AMM's H025 class; a memo sent before each payout would remove even that.

### H009: Settle hostage through a payout account frozen before the authority was revoked

What: the seed requires a non-quote mint to have no freeze authority (`src/token.rs:40-55`, `src/instructions/seed.rs:87`, sale), but whatever that authority froze before it was revoked stays frozen for good, and the coupled `settle` (`src/instructions/settle.rs:101-136`, sale) needed both payouts to land.

Why it matters: the token's issuer, normally the seeder, freezes its own associated token account, revokes both authorities, seeds from another account, and from `closes_at` every `settle` reverts on the token side, locking the proceeds owner's money with it; plain SPL Token suffices.
With the whole supply in the vault the frozen account is empty, so the attacker made the lock irrevocable by pointing its close authority at a key nobody holds before freezing.

Evidence: both token programs' freeze, thaw and close paths read from source.
Medium for the same reason as H008.

Disposition: fixed in `17e41431` by the per-side `settle` ([`SINGLE-30`](../../decisions.md#single-30-a-sale-settles-each-mint-on-its-own)): the token side now locks only the seeder's own unsold tokens.
Regression test: `sos_h009_a_payout_that_refuses_one_side_never_holds_back_the_other` (sale), which since round 2 asserts the token program's `AccountFrozen` on the refused side.
Residual, Low, signed off by the owner's answer 5a (round 2's R2-01): with a money mint that is not a quote mint, its issuer can freeze the proceeds owner's account before revoking its authority, and that side is locked for good; a seed-time refusal of an existing, frozen payout account, or a fallback payout signed by the named owner, would close it.

### H030: Constant-product "locked liquidity" drained by supply kept outside the pool

What: the time-gated and allowlisted markets lock seeded liquidity from withdrawal, but sales are never gated (`SINGLE-08`, `src/rules.rs:36-38`, time-gated) and the seed bound only that both sides were above 0 (`src/instructions/seed.rs:57-59`, time-gated, the allowlisted one identical), so nothing tied it to the token's supply.
[`SINGLE-18`](../../decisions.md#single-18-mint-rules-of-single-use-markets)'s reason for removing mint authorities, that nobody can mint and sell the locked liquidity away, covered future minting only.

Why it matters: a seeder holding `k` times the seed outside the pool sells it in and takes most of the money side, buyers' deposits included.
In the exact-integer model at a 1% fee, with the seed alone, 1x the seed held outside takes 49.7% of the money side and 10x takes 90.8%; with a 1:1 seed and buyers doubling the money side, 1x takes 74.7% and 10x 96.7%, and buyers' tokens are then worth 12.5% and 0.3% of what they paid.
After a large dump on a market whose buys have closed, the money reserve can sit at 1 or 2 units and every other holder's sale pays 0 (H059).

Evidence: the model used the program's own `out_given_in` (`src/pricing.rs:35-55`, time-gated).
Medium, as tax H036 was: inherent to a plain constant-product pool, price risk is the buyers' on any such market, and the share outside is countable on chain once authorities are gone, though no client showed it.
Not High as H001 is, because a constant-product market never promised a refund at a fixed price.

Disposition: fixed in `cb492f05` by the whole-supply seed on the time-gated and allowlisted rule sets too ([`SINGLE-26`](../../decisions.md#single-26-every-seed-is-the-tokens-whole-supply)), so no retained supply exists to sell into the pool.
Regression test: `sos_h030_the_pool_seeds_the_tokens_whole_supply` (time-gated, allowlisted).
This is option (a) of question 1 on #337, which the owner chose on 2026-12-09 (answer 1a); the review's own report had proposed (b), partial seeds with the share outside recorded and shown, because constant-product launches commonly keep a treasury share.
Options (b), partial seeds with H030 reclassified Low and signed off, and (c), a creation parameter, were not chosen.

## Low and Info findings

### Fixed

- **H016** (`src/instructions/swap.rs:30-32`, `:129-140`): a trader naming the market's own output vault as `trader_output` made the payout a transfer from the vault to itself, so the vault kept the tokens while the recorded reserve fell; a self-funded price push or a fake sell-out, with no third party's loss.
  Fixed in `32c45a56`: `pipeline_swap` refuses it before any transfer (`WrongAccount`).
  Regression test: `sos_h016_a_swap_cannot_pay_out_into_the_markets_own_vault` (every example).
- **H023** (`src/pricing.rs:35-44`, sale): a buy kept its whole input while its output floored to whole token units, up to `pm/pt - 1` money units it delivered nothing for, which no sale back could return; half the input on a 0-decimal token priced at 1 SOL.
  Low because the overcharge is below one output unit's price, visible in the quote and material only for coarse tokens; fixed anyway.
  Fixed in `fd72d276`: a trade is charged `ceil(out * price_money / price_tokens)` for a buy, the reverse for a sale, and refunded the rest ([`SINGLE-28`](../../decisions.md#single-28-a-fixed-price-trade-is-charged-only-its-outputs-cost)); properties P5 and N3.
  Regression test: `sos_h023_the_sale_charges_only_what_its_output_costs` (sale).
- **H027** (`src/instructions/seed.rs`, time-gated and sale): a seed after a time-gated market's `buys_close_at`, or after a sale's `closes_at`, still locked the seed in a market no buyer could ever reach (BOK-05).
  Fixed in `d968421c`: `seed` refuses it ([`SINGLE-27`](../../decisions.md#single-27-a-market-whose-buys-can-never-open-is-refused)); property G5.
  Regression test: `sos_h027_the_seed_is_refused_once_buys_can_never_open` (time-gated, sale).
  Its sibling, a time-gated market created with buys that had already closed (BOK-04), was fixed in `d8451f9d` before the investigation, verified as hypothesis H028 and pinned by `sos_h028_creation_refuses_buys_that_have_already_closed` (time-gated).
- **H035** (`src/instructions/seed.rs:60-90`): a freeze authority could freeze a vault, then be revoked, passing the seed's authority check while the market could never take that mint in; on a sale, whose empty money vault the seed puts nothing into, no buy could ever land.
  Fixed in `b81f9998`: the seed refuses a frozen vault on either side, in every rule set (`VaultFrozen`, [`SINGLE-18`](../../decisions.md#single-18-mint-rules-of-single-use-markets) changed).
  Regression test: `sos_h035_the_seed_refuses_a_frozen_vault` (every example), which since round 2 freezes each vault of an SPL Token mint and of a Token-2022 one.
- **H044** (`src/rules.rs:30`, allowlisted): `public_at` had no upper bound, so a `public_at` years away kept a list in all but name.
  Fixed in `cb492f05`: `public_at` is 0 or at most `MAX_PUBLIC_DELAY_SECS` (90 days) after creation ([`SINGLE-31`](../../decisions.md#single-31-longest-wait-for-an-allowlisted-markets-public-buys)), as an opening is bounded by `SINGLE-15`; a past `public_at` only makes the market public at once, so the proposed lower bound was not added; property G3.
  Regression test: `sos_h044_the_list_may_hold_no_longer_than_the_longest_delay` (allowlisted).
- **H015** (`src/instructions/settle.rs:103-106`, sale): `settle` skipped a side only when its vault was empty, so a one-unit donation turned a side that would be skipped into one whose refusing payout had to run, arming H008, H009 and H014.
  Fixed by the per-side `settle` in `17e41431` ([`SINGLE-30`](../../decisions.md#single-30-a-sale-settles-each-mint-on-its-own)): a donation can no longer arm a block of the other side; exercised by `sos_h009` and by the fuzzer's donations before settling.
- **H075** (`scripts/single-use-amm.mts:259-262`): the generator checked a public name only for length, quotes and backslashes, so a name with a newline rendered its second line as code in `src/lib.rs` and `scripts/demo.ts`; only the operator's own flag or a hand-edited `single-use.json` reaches it.
  Fixed in `32c45a56`, which allows printable ASCII only, without quotes, backslashes, `$` or backticks, and completed in round 2 (R2-O09), which also refuses a double underscore and checks the name whenever a program is made, by `update` and `check` too.
  Generator tests: "a public name is one line of plain text that is safe in every file it is written into" and "a manifest's public name is checked whenever a program is made, not only by new" (`scripts/single-use-amm.test.mts`).
- **H074** (`scripts/single-use-amm.mts`, `check`): `check` decided what to check entirely from each program's own `single-use.json`, so deleting one dropped that program, and an empty set passed.
  Fixed in `32c45a56` (no programs fails) and completed in round 2 (R2-O11): `check` fails unless every rule set has an example.
  Generator test: "check needs an example of every rule set".
- **H057** (Info; `src/instructions/swap.rs:111-128`): the refund path was dead, every quote charging the whole input (BOK-09).
  Live since H023's fix, and exercised by `sos_h023` and the fuzzer, with no defect found.

### Partly fixed

- **H014** (`src/token.rs:41-43`, `src/instructions/settle.rs`, sale): a quote mint's issuer keeps its freeze authority by design, so Circle freezing a market's USDC vault halts trading both ways, and freezing the proceeds owner's account blocked the coupled `settle`, locking the seeder's unsold tokens too.
  The coupling is fixed by the per-side `settle` (`SINGLE-30`); what remains is the issuer's power over its own mint's side, which `SINGLE-18` accepts.
  Signed off by the owner's answer 5a.
- **H063** (`src/rules.rs`): beyond buys that close before creation, accepted parameter sets could give a market that contradicts its rule set's promise.
  The never-open and turned-around routes are closed (`SINGLE-27`, `SINGLE-29`); a list authority no one can use and extreme prices remain, each signed into the terms by the seeder.
  Signed off by the owner's answer 5a.
- **H067** (`src/instructions/init_market.rs`, `src/instructions/seed.rs`): tokens sent to a never-seeded market, after a settle, or to a constant-product vault are locked for good, no rent is ever recovered, and dead markets can be created.
  A quote-mint token is refused at creation (`SINGLE-29`); the rest is self-inflicted, paid for by whoever created or donated, and the whole-supply rule adds that a token with any outside holder cannot be launched until they give their units up.
  Signed off by the owner's answer 5a.
- **H022** (Info; sale): no bound on the price ratio, so a mis-scaled price makes a valid but pointless market; the overcharge half went with H023's fix, and the rest is the creator's choice, committed in the terms hash and visible in the quote.
  Signed off by the owner's answer 5a.

### Decided by the owner's questions

- **H026** (`src/instructions/seed.rs:39-106`, time-gated): `seed` read no clock, so a seed landing after `opens_at` let the seeder put its own buy in the same transaction, and "opens at a set time for everyone at once" held only for a seed before `opens_at`.
  The extra power is small, since the seeder already chooses the price and amounts; the harm is to the fairness claim.
  Fixed by the owner's answer 2b: buys open no earlier than a second after the seed, `seed` recording `seeded_at` in the market state (`SINGLE-32`).
  Regression test: `sos_h026_buys_open_one_second_after_the_seed` (every example), seen failing before the fix.
  Residual, Info, in H066's class: the clock is a slot's time in whole seconds, so after a seed in the last slot of its second the first buyable second is one slot away, and the seeder, who knows when its seed lands, can have its own buy ready for that slot; it is a race the seeder is well placed in, no longer a guaranteed first buy, and the spec says so ("Buys open a second after the seed"). A longer `SEED_BUY_DELAY_SECS` would narrow it (found by the adversarial re-review of the fix).
- **H036** (`src/pricing.rs:35-38`, `src/rules.rs:47-57`, sale): nothing stops one wallet buying a sale's whole token reserve on the first slot and selling it back in the last, holding a free put at the sale price; genuine buyers are refused for the whole sale, and the hoarder's only certain cost is Pipeline's fee both ways, 0.498% of the sale's value in the model.
  Disclosed in the spec ("The fixed-price sale") and signed off by the owner's answer 3a.
- **H032** (the vault authority PDA under the program's own id): whoever holds a program's upgrade authority can deploy code that signs for every vault, so locked liquidity is locked only once the program is frozen; the spec's "No admin" is true of the instruction set only, and neither `SINGLE-05` nor `docs/mainnet.md` sets a timelock or a freeze procedure for single-use programs.
  Low, as tax H039 and buy wall H024 were: one privileged actor, no single-use program on devnet when reviewed, and the freeze and multisig are mainnet preconditions.
  Signed off on devnet by the owner's answer 4a; on mainnet a client's timelocked multisig holds the upgrade authority until Pipeline's router is frozen or timelocked, and the program is frozen only after that (`SINGLE-05`, the mainnet plan).
- **H033** (`src/lib.rs:99-109`, `src/interface.rs`): a frozen program compiles in the router's address, seeds, discriminators, layouts and account order, and every exit of a time-gated or allowlisted market is a router swap, so a router change after the freeze closes them all and gives the router's upgrade authority a permanent veto; it fails closed.
  Low, as tax H034 and buy wall H096 were.
  Signed off on devnet by the owner's answer 4a; on mainnet a client's timelocked multisig holds the upgrade authority until Pipeline's router is frozen or timelocked, and the program is frozen only after that (`SINGLE-05`, the mainnet plan).

### Signed off by the owner (answer 5a)

- **H031** (`src/instructions/swap.rs:97-102`, allowlisted): the list gates the signing wallet the router passes as the trader, not the recipient or the funds, so a listed wallet can buy for anyone; `SINGLE-19` states this accurately, the spec's marketing lines read stronger, and a binding of the recipient would add little since the token transfers freely.
- **H034** (`src/instructions/swap.rs:96-108`): a malicious router upgrade could name any listed wallet as the trader, turn tokens donated to a vault into trade input and skip Pipeline's own fee; it cannot take reserves beyond what pricing allows, because credit is capped by the vault's surplus.
- **H043** (`src/instructions/allowlist.rs`, allowlisted): the list authority can list and unlist wallets before `public_at`, which only gates buys, and the seeder, proceeds owner and list authority never rotate; with `public_at = 0` and a lost list authority, the list is frozen for good.
- **H059** (`src/pricing.rs`, constant product): after one very large sale the money reserve can sit at 1 or 2 units, and on a market whose buys have closed, or whose list still holds, no buy can restore a price, so every holder's sale pays 0; inherent to a constant-product curve at a dust reserve.
- **H072** (Pipeline's router, `register_strategy` and `update_metadata`): a program frozen before it is registered, or before its final metadata URI, can never be listed or corrected, since only the upgrade authority can sign for it; no funds are at risk.
- **H073** (`src/config.rs:26-30`): `QUOTE_MINTS` compiles devnet USDC with no mainnet build check; it fails closed, since mainnet USDC would then be refused by the authority rule.
- **H080** (`docs/spec/single-use-amm.md:106`): a front end's integrator fee, which the router allows and the trader signs, is charged outside the market and is not named in `SINGLE-22`'s refund sentence; Aviary's own fee is 50 bp on SOL and USDC inputs.
- **S001** (Token-2022's `UpdateField`): the token's metadata update authority survives the seed and can grow the mint after it, about 7.3 SOL of rent per MiB, raising the compute of every call that carries the mint; nobody loses funds and any caller can raise its compute limit, but Aviary's trade box and the keeper set none.
- **H060** (Info; sale): a sale of fewer than `ceil(pt/pm)` units pays 0 and is refused, and the router's input fee leaves dust, so such units can never be sold.
- **H062** (Info): the sale and the time-gated market accept one-second windows; no arithmetic hazard at `i64` extremes (with BOK-14).
- **H066** (Info): the first slot at `opens_at` or `public_at` is the whole contest; the spec promises only a common opening time.
- **H068** (Info): quote and swap agree on amounts and on accepting or refusing, but report some refusals with different errors (for example `SaleClosed` against `NotSeeded`).
- **H069** (Info): donations to a constant-product vault are never priced or paid out; on the sale `settle` sweeps them.
- **H046** (Info): the terms hash binds the mints and parameters, not the market's address, so byte-identical markets naming the same seeder can exist; they are economically identical, and a client must pin the address it created.
- **H076** (Info; `scripts/single-use-amm.mts`): the generator's drift check leaves out `scripts/client/` and the IDL, which `codama.ts --check` and `tests/idl.rs` cover, and a wrong client fails closed at the terms hash.

## Book of Knowledge

Book of Knowledge ran a gap pass over the property list of #336 ([maths-properties.md](maths-properties.md)) on 2026-12-08, against the examples at `d8451f9d`, checking each claim with exact-integer Python and Z3 models rather than builds.
It found 14 gaps, each reached by at least one Stronghold hypothesis; its two strongest were the same defect Stronghold confirmed as H001, seen from the proofs.

| ID | Gap | Severity | What answered it |
| --- | --- | --- | --- |
| BOK-01 | Tokens not bought from the sale can be sold into its money vault, breaking buyers' refunds | High | H001's fix, the whole-supply seed (`SINGLE-26`), with `sos_h001` |
| BOK-02 | No stateful refund-solvency property; the fuzzer's shape hid BOK-01 | Medium | Property P6, three Z3 claims, checked by the fuzzer after every step |
| BOK-03 | The sale kept a buyer's whole input; no lower bound on a refund | Medium | H023's fix (`SINGLE-28`); properties P5 and N3; a buyer selling back what it bought loses at most one unit (round 2's R2-06) |
| BOK-04 | A time-gated market could be created with buys already closed; G4 checked at a time before creation | Low | H028's fix, `d8451f9d` (`SINGLE-27`); G3 and G4 corrected, G4 now at `opens_at` or creation, whichever is later; `sos_h028` |
| BOK-05 | A seed after buys can never open still locked the seed | Low | H027's fix (`SINGLE-27`); property G5; `sos_h027` |
| BOK-06 | E1's exact output is never checked against the Rust on `mul_div`'s long-division path | Low | Signed off (5a): a coverage gap with no defect, since a Python port matched the exact floor on 3,257 trades that take that path |
| BOK-07 | The `kani_full` harnesses cited as evidence are never run | Low | Signed off (5a): Z3 carries every full-domain claim |
| BOK-08 | "Recorded reserves never exceed the vaults" has no proof | Low | Signed off (5a): the fuzzer checks it after every step, and a model proved the step lemma |
| BOK-09 | The refund path is dead and untested | Low | H057, live since H023's fix and exercised by `sos_h023` and the fuzzer |
| BOK-10 | The fuzzer's ranges never reach large values, price extremes or the creation bounds | Info | Signed off (5a): Kani, Z3 and Proptest cover those ranges per trade |
| BOK-11 | The allowlisted G4 harness checks at `public_at`, not `public_at` or creation | Info | G4 corrected on every rule set |
| BOK-12 | G3 transliterates `check_params`, so a spec-level mistake passes it by construction | Info | Signed off (5a); the consequence properties G4 and G5 now stand beside it |
| BOK-13 | `mul_div == floor` is composed from M1 to M3 by hand | Info | Signed off (5a): argued in the proofs' comments and checked by BOK-06's Python port |
| BOK-14 | No minimum sale window | Info | Signed off as H062 (5a) |

What the pass found sound: both pricings round every payout down, the constant-product fee is taken inside the curve so splitting cannot dodge it, every u128 product fits under `overflow-checks`, `credited_input` never credits a donation beyond the amount sent, and a two-sided constant-product market stays two-sided for good.

## Supplemental items

- **S001** (Low): the compute effect of token metadata grown after the seed, a lead from H005 assessed in the coverage check; listed above.
- **S002**: the per-side `settle`, new code no investigator had read; round 2 reviewed it in full and found no defect ([round-2.md](round-2.md)).
- **S003**: fixes that landed after their investigation (`32c45a56`, the swap's token-program and output-vault checks and the generator's name check; `b81f9998`, the frozen-vault check); round 2 verified each.

## Not vulnerable

The 44 hypotheses investigated and cleared, with what protects each.

| ID | Hypothesis | Why it holds |
| --- | --- | --- |
| H004 | Fix-break: tokens created after the seed | Supply is final at the seed for every token, and a quote mint is refused as the token |
| H005 | Fix-break: an allowed extension or a change to the mint after creation | Only metadata and group extensions can be added after initialisation; they move nothing and their initialisation needs the revoked mint authority (S001 is the compute side) |
| H006 | Fix-break: donations before the seed | The check compares the vault's balance, so a donation is counted, not a bypass; pinned by `sos_h006` |
| H010 | The extension walker hides a refused extension | `check_mint` finds every extension Token-2022 can find |
| H011 | The scope of the router's market signature | The router signs the market PDA only for creation and swaps |
| H012 | The interface mirror's layouts and discriminators | They match the interface crate field for field; drift fails closed in the end-to-end tests |
| H013 | A template marker drops a guard | No shared guard sits inside a rule-set block; renders equal the committed programs |
| H017 | Reserves exceed vault balances | Only `swap` and `settle` sign for a vault, each after the quote's bound |
| H018 | Fix-break: burns | Burns only shrink outside supply |
| H019 | Fix-break: confidential balances | Confidential extensions are refused by the allowlist |
| H020 | Fix-break: a second market on the same mint | The invariant is per market; at `b41f1906` an instance of H001, closed by the whole-supply seed |
| H021 | Extension numbers and the cleared-hook check | The constants equal Token-2022's, pinned by a test |
| H024 | `mul_div`'s long division and saturation | Ported and compared with exact big-integer floors |
| H025 | The refund-solvency invariant | Inductive at `b41f1906` and on the branch; only outside supply (H001) broke its corollary |
| H028 | The fix of buys closing before creation (`d8451f9d`) | Verified in the template and all three renders; pinned by `sos_h028` |
| H029 | The generator's gitignore fix (`73b0f1f1`) | Verified; generator test "files git ignores are neither rendered from the template nor checked in a program" |
| H037 | Bypassing the seed's gate | The named seeder only, once, with the terms hash, every account checked |
| H038 | Bypassing the settle's gate | Seeded, after the close; payees fixed by the parameters |
| H039 | Bypassing the swap's gate | The stored router PDA must sign; every vault and mint checked first |
| H040 | Bypassing the creation gate | Only the router's market PDA, for that exact, fresh state |
| H041 | Spoofing a list entry | Only the wallet's own `Listed` PDA counts |
| H042 | Reviving a list entry after `disallow` | Anchor's `close` reassigns and zeroes it; revived lamports leave it unlisted |
| H045 | The allowlisted quote's identity against the swap's | The router passes its signer as the trader to both |
| H047 | Duplicate or aliased accounts | Every alias is refused |
| H048 | Account type cosplay | Owner and discriminator checks; three distinct program ids |
| H049 | Spoofing a remaining account | Each is checked by key or content and bound to the trader |
| H050 | The vault authority's bump and ownership | Canonical bumps, stored once |
| H051 | The token program not checked in `swap` | The token program refuses a mismatch; the check was added anyway in `32c45a56`, as defence in depth |
| H052 | The hand-built `transfer_checked` and call errors | The layout matches both token programs; errors propagate |
| H053 | Settle's associated token account edge cases | Losses only from the creator's or a payee's own choices, fixed in the terms |
| H054 | Settle's compute and bump grinding | The caller chooses the compute limit; grinding costs the grinder |
| H055 | Pre-funded vaults and `GetAccountDataSize` | Pre-funded PDAs are topped up; return data comes from the pinned token program |
| H056 | Creation leaves a field unset | Zero-filled initialisation; strict Borsh decoding |
| H058 | Constant-product rounding, fee floor and splitting | One floor in exact u128; splitting never gains |
| H061 | Dependence on `overflow-checks`, and the cast | Every unchecked operation is bounded; the cast is checked |
| H064 | The boundary between the close and settle, and the clock | The trade and settle conditions are complementary |
| H065 | Constant-product sandwich bounds | The standard exposure, bounded by the trader's minimum output (an Info note at a 0 fee) |
| H070 | Arbitrage against another venue after the fix | On the branch every holder still exits; at `b41f1906` it is H001's form with no malice, closed by the whole-supply seed |
| H071 | The same market twice in one route | Both legs round against the trader |
| H077 | Mint shape checks | `check_mint` refuses token accounts, multisigs and malformed data |
| H078 | Reserves read as a price on chain | No on-chain consumer exists |
| H079 | The seed's measurement of what arrived | What arrived equals the amount for every admitted mint |
| H081 | Clients compute the terms hash from chain state | Every shipped client hashes its own intended parameters |
| H082 | The template client's and demo's defaults | No zero minimum output; the trader's output is its own account |

Notes from cleared hypotheses, with no finding of their own: re-check the mint at the seed against a future Token-2022 (H005); the encode-equality test does not cover discriminators (H012); a stale module doc comment in two renders (H013); settle clients should set a compute limit, 160,000 being a test figure (H054); `created_at` is never read (H056); and a "Writing a client" paragraph for the template's README (H082).

## Combination analysis

Every pair among the 39 confirmed and potential findings was checked for whether one enables or amplifies the other, or they share a code path, a fix or state.
Each chain names the critical node whose fix breaks it.

1. **Draining the refund pool** (High; fixed): a quote mint as the sale's token (H003) makes outside supply unbounded for H001's drain; H002 is the same drain paid by the proceeds owner's buyers, H070 and H020 its no-malice and cross-market forms, and H016 a fake sell-out beside it.
   Critical node: the whole-supply seed, with the quote-mint refusal keeping the H003 branch closed on its own.
2. **The turned-around gate** (High; fixed): H007, amplified on an allowlisted market by H043 (with `public_at = 0` only listed wallets can ever sell the real token) and listed among H063's intent gaps.
   Critical node: the quote-mint refusal at creation.
3. **The constant-product launch rug** (Medium): a seed after `opens_at` gives the seeder the first buy (H026), retained supply is sold into buyers' depth (H030), and after the dump on a closed market no buy can restore a price (H059).
   Not High: it needs a seeder with retained supply, countable on chain, and buyers bear price risk on any such market, as tax chain 4 was calibrated.
   Critical node: question 1, now the whole-supply seed, which removes H030's lever and leaves H026's first buy worthless against the pool; question 2 closes the seed-transaction step, which answer 2b did (`SINGLE-32`).
4. **Settle hostage** (Medium; fixed): a one-unit donation (H015) arms a refusing payout, through required memos (H008), an account frozen before the authority was revoked (H009) or a quote issuer's freeze (H014), and the coupled `settle` then locked the other side; H035 shares the freeze-before-revoke mechanism for vaults, and S001 raised the coupled `settle`'s compute most.
   Critical node: the per-side `settle`, which breaks every cross-party path at once.
5. **Denying a sale without taking funds** (Low): a bot winning the opening slot hoards the whole sale and sells it back at the end (H036 with H066, or the seeder inside its seed transaction, H026); H016 and H035, both fixed, were other routes, and S001 can make Aviary's trades fail on a grown mint.
   Critical node: question 3, answered 3a: disclosed in the spec and signed off.
6. **Release and freeze** (Low): the upgrade authority can drain every vault until the freeze (H032); after it, a router change closes every exit (H033) and the router's own authority can void the list's identity and spend donations (H034); a freeze before registration and the final URI, or with devnet USDC compiled in, is permanent (H072, H073).
   Critical node: a checked mainnet freeze procedure for single-use programs (question 4, H072, H073), answered 4a and now in the mainnet plan.
7. **Generator integrity** (Low): H074, H075 and H076 share the generator's render and check paths; H074 and H075 are fixed and H076 is covered by other gates.

Findings that enable others: H003 enables H001; H015 enables H008, H009 and H014; H026 enables H030 and H036; H030 enables H059; H043 enables H007's allowlisted form; H066 enables H036; H032 enables H073's permanence; H034 enables H031's widest form.

## Severity calibration

Method: the knowledge base's impact-times-likelihood matrix, then consistency within each family and with the sister reviews the owner signed off.

| Finding | Investigator's rating | Calibrated | Reason |
| --- | --- | --- | --- |
| H001 | High | High | Kept: the refund is the product's defining promise, outside supply is the normal case, honest arbitrage drains it, and nothing showed the share outside before purchase |
| H002 | Medium (High under H001) | Medium | Counted on its own because its victim and precondition differ; its chain carries High |
| H007 | High | High | Kept: buyers' principal, permanent, extracted by the creator, and no trust flag or display shows it |
| H003 | Medium | Medium | Kept below H001: a deliberate, odd configuration and a price move |
| H023 | Medium for coarse tokens, or Low | Low | Below one output unit's price per trade, visible in the quote, consistent with the suite's rounding Lows |
| H030 | Medium | Medium | Kept, as tax H036 |
| H032 | Medium | Low | Tax H039 and buy wall H024 were Low, lending H075 Info: one privileged actor, no deployment, mainnet preconditions (`BAR-23`, `BAR-25`, `SINGLE-05`) |
| H033 | Medium | Low | Tax H034 and buy wall H096 were Low: the router is trusted, the failure closed, and it bites only after a freeze |
| H015 | Medium (amplifier) | Low | Harmless alone; its Medium is H008's and H009's, as tax H035's was H010's |
| H026 | Low (Medium in combination) | Low | Chain 3 carries the combined Medium |
| H036 | Low (Medium for a flagship sale) | Low | Nobody loses funds but the hoarder's 0.5% |
| H046 | Info (Low for the list split) | Info | Look-alike markets are economically identical; tax H019 was Medium only because its seed bound nothing |
| H066 | Info (Low as a fairness caveat) | Info | The spec promises only a common opening time |
| S001 | Info | Low | The cost falls on other parties, Aviary's users, one step above tax H076's Info |

## Coverage

| Area | Hypotheses | Confirmed or potential |
| --- | --- | --- |
| Token and economic: the refund pool and its fix | 10 | 3 (H001, H002, H003) |
| Token and economic: other | 11 | 10 (H007, H014, H022, H023, H030, H036, H059, H060, H069, H080) |
| State machine and settle | 13 | 7 (H008, H009, H015, H027, H057, H067, H068) |
| Access control and account validation | 14 | 3 (H031, H043, H046) |
| CPI and external calls | 7 | 1 (H016) |
| Arithmetic | 5 | 0 |
| Mint rules | 3 | 0 |
| Timing and ordering | 7 | 6 (H026, H035, H044, H062, H063, H066) |
| Upgrade, admin and generator | 12 | 8 (H032, H033, H034, H072, H073, H074, H075, H076) |

- Scope: the template's `src/` and its three renders, `programs/mint-rules/src/lib.rs` and `scripts/single-use-amm.mts`; the tests, proofs, spec, decision register and Pipeline's router at `b1e6b6b` were read as context, the router as a trusted caller and never copied.
- Method: a scan and static pre-scan, nine context analyses, 82 hypotheses each taken to a verdict with exact-integer models where money was involved and a devil's-advocate challenge of each conclusion, then a coverage check and a synthesis.
  No build or test was run during the investigation; the regression tests were written afterwards, with the fixes, in the ticket's own session.
- Instructions: 10 of 10 (nine on-chain instructions and the generator), each reached by at least four hypotheses, except `pipeline_resolve_accounts`, reached by one directly and two by analogy.
- Exploit patterns: 43 of 43 matched patterns addressed.
- AMM playbook red flags: 19 of 19, 11 directly and 8 by analogy or as not applicable, since the template has no LP shares, ticks, admin instruction, withdrawal or oracle consumer.
- Book of Knowledge gaps: 14 of 14 reached.
- Lower-confidence verdicts (confidence 7): H014, H052 and H063; every other verdict is 8 or above.

## Every finding left open

Every confirmed or potential finding of round 1 that the branch does not fix in full, for the owner's sign-off.
The owner accepted them on 2026-12-09, by answers 3a, 4a and 5a, each for the reason below, except H026, which answer 2b fixed; [sign-offs.md](sign-offs.md) is the record.
Round 2's open findings are in [round-2.md](round-2.md#new-findings).

| ID | Severity | What remains | Reason for accepting it | What would close it |
| --- | --- | --- | --- | --- |
| H007 residual | Low | For two mints neither of which is a quote mint, which one is the token is the creator's word, and Aviary's pair rule can disagree with `token_index` | The program cannot know which mint users treat as the token; every quote mint is refused as the token | Aviary reading `token_index` when it labels a single-use market |
| H008 residual | Low | A payee whose own account requires memos cannot receive its own side | Only its own side waits, and it can lift the requirement itself | A memo sent before each payout |
| H009 residual (R2-01) | Low | A non-quote mint's issuer can freeze a named owner's account before revoking its authority, and that side can never be settled | Since `SINGLE-30` it locks only that side, and only through the issuer the creator chose | A seed-time refusal of an existing, frozen payout account, or a fallback payout the named owner signs |
| H014 remainder | Low | A quote issuer's freeze halts trading and that mint's settle while it lasts | The issuer's power over a quote mint is accepted in `SINGLE-18`; since `SINGLE-30` it never touches the other side | None in the program |
| H026 | Low | Fixed by answer 2b, buys opening a second after the seed (`SINGLE-32`); left, as Info, a next-slot race the seeder is well placed in | H066's class: the opening is a common time, and the seeder already sets the price and amounts | A longer `SEED_BUY_DELAY_SECS` |
| H031 | Low | The list gates the signing wallet, not the recipient or the funds | `SINGLE-19` already says so; the token transfers freely, so binding the recipient would add little | A sentence in the spec and on the offering page |
| H032 | Low | The upgrade authority can change or drain a program until it is frozen | Answer 4a: the project key on devnet, a client's timelocked multisig on mainnet until the freeze (`SINGLE-05`) | Question 4's answer written into `SINGLE-05` and the mainnet checklist; the spec's "No admin" made "no admin instruction" |
| H033 | Low | A frozen program is bound to the router as it then is | Answer 4a: frozen only once Pipeline's router is frozen or timelocked (`SINGLE-05`) | Question 4's (a): freeze only after Pipeline's router is frozen or timelocked |
| H034 | Low | The router's authority can void the list's identity, spend donations and skip its own fee | The trusted router's own power, bounded to donated surplus and the list's identity | A statement of the router trust in the spec, and a proof that reserves never exceed balances (BOK-08) |
| H036 | Low | One wallet can hoard a whole sale with a free put | Answer 3a: disclosed in the spec | A sell-back fee, option (b) of question 3 |
| H043 | Low | The three roles never rotate, and a lost list authority with `public_at = 0` freezes the list | The list authority's powers only gate buys, and the seeder signs all three roles in the terms | A sentence in the spec, and a warning in Aviary on `public_at = 0` |
| H059 | Low | A dump on a closed market can leave a dust reserve no buy can restore | Inherent to a constant-product curve at a dust reserve; the whole-supply seed leaves only bought tokens to dump | None; the exit property stated as "quoted, and accepted whenever the quote is above 0" |
| H063 remainder | Low | A list authority no one can use, and extreme prices | Each is signed into the terms by the seeder | Bounds on prices, or a check of the list authority, at creation |
| H067 remainder | Low | Stranded donations and rent, dead markets, and no launch of a token with outside holders | Self-inflicted, paid for by whoever created or donated | Text on the offering page |
| H072 | Low | A program frozen before registration or its final URI can never be listed or corrected | No funds at risk; nothing is frozen on devnet (`BAR-23`) | A mainnet checklist line: register and set the final URI, then freeze |
| H073 | Low | `QUOTE_MINTS` compiles devnet USDC | Fails closed: mainnet USDC would be refused by the authority rule | A build-time mainnet check and a mainnet checklist line |
| H080 | Low | A front end's integrator fee is outside the refund promise | Trader-signed and charged outside the market | `SINGLE-22`'s sentence and the sale's metadata description naming it |
| S001 | Low | The token's metadata update authority can grow the mint and raise every call's compute | No funds or exits at risk; the attacker pays about 7.3 SOL per MiB; any caller can raise its limit | Aviary and the keeper sizing compute from simulation; a measurement test; a spec note |
| H022 remainder | Info | No bound on the price ratio | The creator's choice, committed in the terms hash and visible in the quote | A bound at creation |
| H046 | Info | The terms hash does not name the market address | Look-alike markets are economically identical; the client pins the address it created | The market address added to the hash |
| H060 | Info | Sub-unit sale dust and the router's input fee dust cannot be sold | Below one unit of price | None |
| H062 | Info | One-second windows | Harmless arithmetic, the creator's choice | A minimum window (`MIN_SALE_SECS`, BOK-14) |
| H066 | Info | The opening slot is the whole contest | The stated design: a common opening time | Text on the offering page |
| H068 | Info | Quote and swap name some refusals differently | Amounts and accepting or refusing agree | Aligned error classes |
| H069 | Info | Constant-product donations are stranded | By design, never priced | None |
| H076 | Info | The generator's drift check leaves out the client and the IDL | `codama.ts --check` and `tests/idl.rs` cover them, and a wrong client fails closed | Rebuilding the IDL in CI |

H074's residual, which question 5 also lists, was closed by round 2's fix of R2-O11 and needs no answer.
The Book of Knowledge gaps left open (BOK-06, BOK-07, BOK-08, BOK-10, BOK-12, BOK-13) are proof and coverage gaps with no defect behind them, added to question 5 by the second comment and signed off with it; [Book of Knowledge](#book-of-knowledge) gives each one's reason.

## Recommendations carried beyond round 1

- Round 2: verify every fix and the per-side `settle` (S002, S003), and add native-mint cases to H003's regression test; done in [round-2.md](round-2.md).
- Spec and offering page, whatever the answers: "No admin" becomes "no admin instruction" (H032); the list gates the signing wallet (H031); the roles never rotate (H043); `SINGLE-22`'s sentence names integrator fees and rounding dust (H080, H060); locked liquidity means "cannot be withdrawn" (H030); the router is trusted for the trader's identity and the amount sent, and a frozen program is bound to it (H033, H034); the first slot is the whole contest (H066); and the metadata update authority survives the seed (S001).
- Before any mainnet deployment (written into [`docs/mainnet.md`, Single-use AMMs](../../mainnet.md#single-use-amms) after the owner's answer 4a): a section for single-use programs in `docs/mainnet.md`, with a build-time check replacing devnet USDC (H073), registration and the final URI before the freeze (H072) and the upgrade window and router precondition of question 4 (H032, H033); and an independent external security review, which this internal review does not replace.
- Aviary, Canary and the keeper: size every transaction's compute limit from simulation (S001, H054); read `token_index` when labelling a single-use market (H007); show the three roles (H043) and whether the program is frozen (H032); pin the market address the creator made when seeding (H046).
