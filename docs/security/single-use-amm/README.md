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
| [`maths-properties.md`](maths-properties.md) | Book of Knowledge's properties of the pricing and the rules, and the proof or test that establishes each, with what the hardening added (P5, P6, N3, G5) and corrected (G3, G4) |

## What changed in the template

Each change is a decision in the register, a default MetalLegBob may change:

- [`SINGLE-26`](../../decisions.md#single-26-every-seed-is-the-tokens-whole-supply) (new): every seed is the token's whole supply, on every rule set, so every token outside a market was bought from it (H001, H002, H030).
  On the time-gated and allowlisted rule sets this is option (a) of question 1 on #337, the default the session chose and recommended, which stands until the owner answers.
- [`SINGLE-27`](../../decisions.md#single-27-a-market-whose-buys-can-never-open-is-refused) (new): a market whose buys can never open is refused, at creation and at the seed (H027, H028).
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
- No Medium finding is open on the branch.
  H002, H003, H008 and H009 are fixed; H030 is fixed by the whole-supply seed on the constant-product rule sets, the default the session chose pending the owner's answer to question 1, so it comes back if the owner chooses another option.
  Round 2's two Mediums, both in the tests, are fixed: R2-O01 (the test harness took a router error for the strategy's when their numbers matched) and R2-O04 (the fuzzer no longer reached token donations).
- The Lows and Infos left open are listed, each with its reason and what would close it, in [`round-1.md`, "Every finding left open"](round-1.md#every-finding-left-open) and in [`round-2.md`](round-2.md#new-findings).
  None of them is accepted yet: the bar accepts a Low only with the owner's written sign-off ([`BAR-18`](../../decisions.md#bar-18-hardening-ticket)), so the hardening ticket is not done until the owner answers.
- The Book of Knowledge pass left four proof and coverage gaps open with no defect behind them (BOK-06, BOK-07, BOK-08, BOK-12; [`maths-properties.md`, "What the hardening changed"](maths-properties.md#what-the-hardening-changed)).

## Owner's sign-off

The questions only the owner can answer were posted on #337 on 2026-12-08 ([the comment](https://github.com/imDev2023/testing-pipeline/issues/337#issuecomment-7518487698)), each with a recommended option, and are awaiting the owner's answers.
No answer has been given, and nothing in these reports is accepted on the owner's behalf.
Each answer will be recorded here and in the decision register with its date, and every answer is a default MetalLegBob may change.

What each answer would decide:

1. **H030 (Medium): supply kept outside a constant-product pool sold into its locked money side** (`SINGLE-09`, `SINGLE-18`, `SINGLE-26`).
   (a), recommended and on the branch now, keeps the whole-supply seed on every rule set, so H030 stays fixed and a client who wants a treasury share outside the market gets a changed program.
   (b) would drop the rule on the time-gated and allowlisted rule sets, state the risk in the spec and have Aviary and Canary show the share held outside in later tickets; H030 would then be reclassified Low and signed off, and `SINGLE-26` would change.
   (c) would make the rule a creation parameter shown to buyers, so `SINGLE-26` would change and a market created without it would carry H030 as a disclosed risk.
2. **H026 (Low): a seed after `opens_at` lets the seeder's own buy go first in the same transaction** (`SINGLE-09`, `SINGLE-15`).
   (a) would make `seed` refuse at or after `opens_at`, ruling out markets open from creation; (b), recommended, would open buys no earlier than one second after the seed, recording `seeded_at` in the market state; (c) would sign it off, the spec saying the seed is the launch.
3. **H036 (Low): one wallet can buy a fixed-price sale's whole supply and hold a free put at the sale price for about 0.5%** (`SINGLE-22`).
   (a), recommended, would disclose it in the spec and sign it off; (b) would add a sell-back fee as a creation parameter, defaulting to 0 and kept for the proceeds owner.
4. **H032 and H033 (Low): the upgrade authority can change or drain a program until it is frozen, and a frozen program is bound to Pipeline's router as it then is** (`SINGLE-05`, `BAR-23`).
   (a), recommended, would sign them off on devnet, where the project key holds the authority as it does for the sister programs, and write into `SINGLE-05` and the mainnet checklist that on mainnet a client's timelocked multisig holds it until Pipeline's router is frozen or timelocked, the program being frozen only after that; (b) would freeze each program as soon as its design settles and disclose the router binding.
5. **The remaining Lows and Infos**, each for the reason round 1 gives: H007's residual, the H008 and H009 residuals, H014, H031, H034, H043, H059, H063, H067, H072, H073, H074's residual, H080 and S001 (Low); H022, H046, H060, H062, H066, H068, H069 and H076 (Info).
   (a), recommended, would accept them all as listed; (b) would name any to fix instead.
   H074's residual has since been closed by round 2's fix of R2-O11, so it no longer needs an answer.

Not asked, and settled on the branch as defaults the owner may change like any other: the per-side `settle` (`SINGLE-30`) and the bound on `public_at` (`SINGLE-31`, H044).
Round 2 found its open items after the questions were posted: R2-01 is the H009 residual question 5 already names, and the rest (R2-04, R2-O05, R2-O06, R2-O08, R2-O10, R2-O13, and the verify phase's note N2 and missing memo test for H008) are listed with their reasons in [`round-2.md`](round-2.md) and need the same sign-off.

## How it was run

- The working files (every hypothesis, finding, model and verification) stay out of the repo, in `templates/single-use-amm/.audit/` and `templates/single-use-amm/.bok/`, which are gitignored; this folder is the committed record.
- Each phase ran as its own agents, reading code only, with exact-integer Python and Z3 models where money was involved and no build or test run during the investigation; the coverage check and the synthesis ran in the orchestrating session.
- Pipeline's router was read from a clone at `b1e6b6b` and treated as a trusted caller; none of it was copied.
- Each regression test was run in the ticket's own session and seen failing on the code before its fix, then passing after it, except the guard tests `sos_h006` and `sos_r2_02`, which pin choices no earlier version made.
