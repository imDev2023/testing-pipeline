# Single-use AMMs: internal adversarial review

The record of the hardening of the single-use AMM template (`templates/single-use-amm`), done in [Single-use AMMs: hardening of the template](https://github.com/imDev2023/testing-pipeline/issues/337) on 2026-12-08, as the engineering and security bar requires ([`docs/spec/README.md`, Internal adversarial review](../../spec/README.md#internal-adversarial-review), [`SINGLE-04`](../../decisions.md#single-04-how-a-single-use-amm-is-reviewed)).

**This is not an audit.**
It is an internal adversarial review, run by agents inside the project's own hardening ticket with two skills from MetalLegBob's MIT-licensed Solana Vibes Kit: Stronghold of Security, which looks for attacks, and Book of Knowledge, which checks the maths properties.
It is not independent, it guarantees nothing, and it must never be presented as an audit, in metadata or anywhere else ([`BAR-19`](../../decisions.md#bar-19-code-review-and-what-reviews-are-called)).
No external review of the template or of any program made from it has been done.
An external review before mainnet is recommended for every client's program, and is the client's choice and cost (`SINGLE-04`).

## What was reviewed

- The template, with all three of its rule sets (`fixed-price-sale`, `time-gated` and `allowlisted`, [`SINGLE-07`](../../decisions.md#single-07-the-starting-rule-sets)), reviewed through the three examples the generator makes from it: `programs/single-use-fixed-price-sale`, `programs/single-use-time-gated` and `programs/single-use-allowlisted`.
  The generator's `check` holds each example to what the template makes, byte for byte ([`SINGLE-11`](../../decisions.md#single-11-examples-held-to-the-template)), so a finding in an example is a finding in the template, and its fix reaches every program made from it.
- With them, the shared `programs/mint-rules` library every market's creation calls, and the generator itself, `scripts/single-use-amm.mts`.
- No single-use program was on devnet when the review ran; round 1 read commit `b41f1906`, the template as [#336](https://github.com/imDev2023/testing-pipeline/issues/336) left it.

| Report | What it holds |
| --- | --- |
| [`round-1.md`](round-1.md) | Round 1: Stronghold of Security's full review of `b41f1906` (82 hypotheses and 3 supplemental items; 22 confirmed and 17 potential findings, two of them High), the Book of Knowledge gap pass (BOK-01 to BOK-14), the remediation made on the hardening branch, and the table of every finding left open |
| [`round-2.md`](round-2.md) | Round 2: Stronghold's verify phase at `cb492f05` and two re-reviews of the code the fixes changed, one of the programs and one of the generator, tests, fuzzer, demo and metadata, with what came of each new finding |
| [`sign-offs.md`](sign-offs.md) | The owner's answers of 2026-12-09 and every Low and Info they accept, each with its reason |
| [`maths-properties.md`](maths-properties.md) | Book of Knowledge's properties of the pricing and the rules, and the proof or test that establishes each, with what the hardening added (P5, P6, N3, G5) and corrected (G3, G4) |

## What changed in the template

Each change is a decision in the register, a default MetalLegBob may change:

- [`SINGLE-26`](../../decisions.md#single-26-every-seed-is-the-tokens-whole-supply) (new): every seed is the token's whole supply, on every rule set, so every token outside a market was bought from it (H001, H002, H030).
  On the time-gated and allowlisted rule sets this is the owner's answer 1a on #337, of 2026-12-09.
- [`SINGLE-27`](../../decisions.md#single-27-a-market-whose-buys-can-never-open-is-refused) (new): a market whose buys can never open is refused, at creation and at the seed (H027, H028).
- [`SINGLE-32`](../../decisions.md#single-32-buys-open-a-second-after-the-seed) (new): buys open no earlier than a second after the seed, on every rule set, `seed` recording `seeded_at` in the market state and a buy in its second refused with a new error, `JustSeeded`, appended last (H026, the owner's answer 2b).
- [`SINGLE-05`](../../decisions.md#single-05-who-holds-a-clients-upgrade-authority) (changed): on mainnet a client's timelocked multisig holds the upgrade authority until Pipeline's router is frozen or timelocked, and the program is frozen only after that (H032, H033, the owner's answer 4a); the mainnet plan has a section for single-use AMMs.
- [`SINGLE-28`](../../decisions.md#single-28-a-fixed-price-trade-is-charged-only-its-outputs-cost) (new): a fixed-price trade is charged only what its output costs, rounding up, and refunded the rest (H023).
- [`SINGLE-29`](../../decisions.md#single-29-a-markets-token-is-never-a-quote-mint) (new): a market's token is never a quote mint (H007, H003).
- [`SINGLE-30`](../../decisions.md#single-30-a-sale-settles-each-mint-on-its-own) (new): a fixed-price sale settles each mint on its own, so neither payee can hold back the other (H008, H009, H014, H015).
- [`SINGLE-31`](../../decisions.md#single-31-longest-wait-for-an-allowlisted-markets-public-buys) (new): an allowlisted market's `public_at` is at most 90 days after creation (H044).
- [`SINGLE-18`](../../decisions.md#single-18-mint-rules-of-single-use-markets) (changed): the seed refuses a frozen vault (H035).
- [`SINGLE-22`](../../decisions.md#single-22-the-refundable-sale) (changed): the refund now holds for every holder, less Pipeline's fee and at most one unit of rounding, because of `SINGLE-26` and `SINGLE-28`.
- Without a decision of their own: `pipeline_swap` checks both token programs and refuses the market's own output vault as the trader's output account (H016, H051), and the generator never renders or checks files git ignores, checks every public name whenever it makes a program and needs an example of every rule set (H029, H074, H075, R2-O09, R2-O11).

Every confirmed finding the branch fixed in the programs has a LiteSVM regression test named `sos_<finding id>` in `tests/hardening.rs`, in the template and in each example it applies to, run through Pipeline's real router.
Each fails on the template as it was at `b41f1906` except two guards: `sos_h006`, which holds the whole-supply check to the quantity it compares (the cleared hypothesis H006) and says so in the file's header, and `sos_r2_02`, which pins the mint extension allowlist the whole-supply rule rests on.

## Where it stands

- No Critical or High finding is open.
  Both Highs of round 1, H001 (outside supply drained the fixed-price refund) and H007 (a quote mint as the token turned every gate around), are fixed.
- No Medium finding is open.
  H002, H003, H008 and H009 are fixed; H030 is fixed by the whole-supply seed on the constant-product rule sets, which the owner's answer 1a keeps.
  Round 2's two Mediums, both in the tests, are fixed: R2-O01 (the test harness took a router error for the strategy's when their numbers matched) and R2-O04 (the fuzzer no longer reached token donations).
- H026 is fixed by the owner's answer 2b: buys open a second after the seed (`SINGLE-32`), with `sos_h026_buys_open_one_second_after_the_seed` in every example, seen failing before the fix; G2, G4 and G5 and the fuzzer's model cover the new rule.
  A fresh agent re-reviewed the change adversarially, read-only, before the merge ([`round-2.md`, "After round 2"](round-2.md#after-round-2)): no Critical or High; its overstated claim is corrected, the delay moved into `config.rs` as `SEED_BUY_DELAY_SECS`, the offering page brought up to date, and what remains, a next-slot race the seeder is well placed in, recorded as an Info in H066's class.
- Every Low and Info left open is signed off by the owner (answers 3a, 4a and 5a of 2026-12-09), each for its reason, in [`sign-offs.md`](sign-offs.md), as the bar requires ([`BAR-18`](../../decisions.md#bar-18-hardening-ticket)).
  The spec now states what the sign-off reasons rely on: hoarding of a fixed-price sale (H036), the upgrade authority until the freeze (H032), the list binding the signer only (H031), roles that never rotate (H043), the opening slot as the whole contest (H066) and integrator fees outside the refund (H080).
- The Book of Knowledge proof and coverage gaps left open have no defect behind them and are signed off with the rest (BOK-06, BOK-07, BOK-08, BOK-10, BOK-12, BOK-13; [`maths-properties.md`, "What the hardening changed"](maths-properties.md#what-the-hardening-changed)).

## Owner's sign-off

The questions only the owner can answer were posted on #337 on 2026-12-08 ([the comment](https://github.com/imDev2023/testing-pipeline/issues/337#issuecomment-7518487698)), each with a recommended option, with round 2's additions to question 5 in a second comment.
The owner answered on 2026-12-09, in the ticket's session: **1a, 2b, 3a, 4a and 5a**, the recommended option of each, with the second comment's additions to question 5.
Every answer is a default MetalLegBob may change.

1. **1a**, H030 (Medium): every seed is the token's whole supply on every rule set (`SINGLE-26`), so H030 stays fixed.
2. **2b**, H026 (Low): buys open no earlier than a second after the seed (`SINGLE-32`), built on this branch before the merge.
3. **3a**, H036 (Low): one wallet hoarding a fixed-price sale is disclosed in the spec and signed off.
4. **4a**, H032 and H033 (Low): signed off on devnet; on mainnet a client's timelocked multisig holds the upgrade authority until Pipeline's router is frozen or timelocked, and the program is frozen only after that (`SINGLE-05` changed, [`docs/mainnet.md`, Single-use AMMs](../../mainnet.md#single-use-amms)).
5. **5a**: every other Low and Info left open is accepted for the reason the reports give, with round 2's R2-04, R2-O05, R2-O06, R2-O08, R2-O10, R2-O13, the verify phase's N2 and H008's missing memo test, and the Book of Knowledge gaps BOK-06, BOK-07, BOK-08, BOK-10, BOK-12 and BOK-13; H074's residual, which round 2 closed, needed no answer.

[`sign-offs.md`](sign-offs.md) records every accepted finding with its reason and what would change it.
Not asked, and settled on the branch as defaults the owner may change like any other: the per-side `settle` (`SINGLE-30`) and the bound on `public_at` (`SINGLE-31`, H044).

## How it was run

- The working files (every hypothesis, finding, model and verification) stay out of the repo, in `templates/single-use-amm/.audit/` and `templates/single-use-amm/.bok/`, which are gitignored; this folder is the committed record.
- Each phase ran as its own agents, reading code only, with exact-integer Python and Z3 models where money was involved and no build or test run during the investigation; the coverage check and the synthesis ran in the orchestrating session.
- Pipeline's router was read from a clone at `b1e6b6b` and treated as a trusted caller; none of it was copied.
- Each regression test was run in the ticket's own session and seen failing on the code before its fix, then passing after it, except the guard tests `sos_h006` and `sos_r2_02`, which pin choices no earlier version made.
