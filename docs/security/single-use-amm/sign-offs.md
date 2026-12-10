# Single-use AMMs: the owner's sign-offs

The engineering and security bar accepts a Low finding only with the owner's written sign-off, recorded in the report ([`docs/spec/README.md`, Internal adversarial review](../../spec/README.md#internal-adversarial-review), [`BAR-18`](../../decisions.md#bar-18-hardening-ticket)).
These are the findings of the internal adversarial review of the single-use AMM template ([README.md](README.md)) left open, each accepted for the reason given.
This is not an audit; the findings are described in [round-1.md](round-1.md) and [round-2.md](round-2.md).

The owner answered the questions on [#337](https://github.com/imDev2023/testing-pipeline/issues/337) on 2026-12-09: **1a, 2b, 3a, 4a and 5a**, the recommended option of each, with the second comment's additions to question 5.
Each answer, and each finding accepted under it, is a default MetalLegBob may change.

## What the answers decided

| Answer | Findings | What it decided |
| --- | --- | --- |
| 1a | H030 (Medium) | Every seed is the token's whole supply on every rule set ([`SINGLE-26`](../../decisions.md#single-26-every-seed-is-the-tokens-whole-supply)), so H030 stays fixed as round 1 fixed it, with `sos_h030` |
| 2b | H026 (Low) | Buys open no earlier than a second after the seed, `SEED_BUY_DELAY_SECS`, on every rule set ([`SINGLE-32`](../../decisions.md#single-32-buys-open-a-second-after-the-seed)): fixed, with `sos_h026_buys_open_one_second_after_the_seed`; its residual, a next-slot race, is an Info below |
| 3a | H036 (Low) | One wallet hoarding a fixed-price sale is disclosed in the spec ("The fixed-price sale") and signed off, below |
| 4a | H032, H033 (Low) | Signed off on devnet, below; on mainnet a client's timelocked multisig holds the upgrade authority until Pipeline's router is frozen or timelocked, and the program is frozen only after that ([`SINGLE-05`](../../decisions.md#single-05-who-holds-a-clients-upgrade-authority) changed, [`docs/mainnet.md`, Single-use AMMs](../../mainnet.md#single-use-amms)) |
| 5a | Every other Low and Info left open | Accepted as listed, below, with round 2's additions and without H074's residual, which round 2 closed |

## Accepted Lows

Signed off by the owner on 2026-12-09, answers 3a, 4a and 5a on #337.

| ID | What remains open | Why it is accepted | What would change it |
| --- | --- | --- | --- |
| H007 residual | For two mints neither of which is a quote mint, which one is the token is the creator's word, and Aviary's pair rule can disagree with `token_index` | The program cannot know which mint users treat as the token, and every quote mint is refused as the token (`SINGLE-29`) | Aviary reading `token_index` when it labels a single-use market |
| H008 residual | A payee whose own account requires memos cannot receive its own side of a settle | Only its own side waits (`SINGLE-30`), and it can lift the requirement itself | A memo sent before each payout |
| H009 residual (R2-01) | A non-quote mint's issuer can freeze a named owner's account before revoking its authority, and that side can then never be settled | It locks only that side, and only through the issuer the creator chose; buyers lose nothing | A seed-time refusal of an existing frozen payout account, or a fallback payout the named owner signs |
| H014 remainder | A quote mint's issuer can freeze its vault, halting trading and that mint's settle while the freeze lasts | The issuer's power over a quote mint is accepted in `SINGLE-18`, and it never touches the other side's settle | None in the program |
| H031 | The list gates the wallet that signs the swap, not the recipient or the funds | The token moves freely once bought, so binding the recipient would add little; the spec says so ("The allowlisted market") | A binding of the recipient, which the token's transfers would undo |
| H032 | The upgrade authority can change or drain a program until it is frozen | Answer 4a: on devnet the project key holds it as for the sister programs; on mainnet a client's timelocked multisig holds it until the freeze (`SINGLE-05`), and the spec's "No admin instruction" names it | Freezing the program |
| H033 | A frozen program is bound to Pipeline's router as it is at the freeze | Answer 4a: no single-use program is frozen until Pipeline's router is frozen or timelocked (`SINGLE-05`, the mainnet plan) | Pipeline's router frozen or timelocked, after which a freeze binds nothing that can change |
| H034 | A malicious router upgrade could name any listed wallet as the trader, spend donated surplus and skip Pipeline's own fee | The trusted router's own power, bounded by the vault's measured surplus, so it cannot take reserves beyond what pricing allows | A statement of the router trust in the spec, and a proof that reserves never exceed balances (BOK-08) |
| H036 | One wallet can buy a fixed-price sale's whole supply and hold a free put at the sale price, for about 0.5% (Pipeline's fee both ways) | Answer 3a: disclosed in the spec ("The fixed-price sale"); the program cannot tell one buyer from many wallets | A sell-back fee as a creation parameter, kept for the proceeds owner |
| H043 | The seeder, proceeds owner and list authority never rotate, and a lost list authority with `public_at` 0 freezes the list | The list authority's powers only gate buys, the seeder signs all three roles into the terms, and the spec says so ("No admin instruction", "The allowlisted market") | A two-step rotation of the list authority; a warning in Aviary on `public_at` 0 |
| H059 | A dump on a market whose buys have closed can leave a dust money reserve that no buy can restore | Inherent to a constant-product curve at a dust reserve; the whole-supply seed leaves only bought tokens to dump | None in the program |
| H063 remainder | A list authority no one can use, and extreme prices | Each is the seeder's choice, signed into the terms hash | Bounds on prices, or a check of the list authority, at creation |
| H067 remainder | Stranded donations and rent, dead markets, and no launch of a token with outside holders | Self-inflicted, paid for by whoever created or donated; the whole-supply rule is `SINGLE-26` | Text on the offering page |
| H072 | A program frozen before its registration or its final metadata URI can never be listed or corrected | No funds at risk; nothing is frozen on devnet (`BAR-23`), and the mainnet plan registers and pins before the freeze | None needed while the checklist is followed |
| H073 | `QUOTE_MINTS` compiles devnet USDC | It fails closed, since mainnet USDC would be refused by the authority rule, and the mainnet plan swaps it through the `mainnet` feature with a release-gate check | The `mainnet` feature, built before any mainnet deploy |
| H080 | A front end's integrator fee is outside the refund promise | Trader-signed and charged outside the market; the spec says so ("The fixed-price sale") | The sale's metadata description naming it too |
| S001 | The token's metadata update authority can grow the mint after the seed, raising every call's compute | No funds or exits at risk, the grower pays about 7.3 SOL of rent per MiB, and any caller can raise its compute limit | Aviary and the keeper sizing compute from simulation |
| R2-O05 | The fuzzer's settle tally does not separate a first settle from a repeat, or one side from both | The per-side paths are pinned by named tests (`sos_h009` and the rules tests' settle cases) | Separate outcome labels in the fuzzer |
| R2-O06 | A raw vault write in `tests/market.rs` bypasses the harness's supply bookkeeping | No seed follows the write, so nothing it tests is wrong | A donation helper through the bookkeeping, and a checked conversion |
| R2-O08 | The demo shows a sale before the opening by its quote, not by a swap | The rule is proven by G1 and exercised by swaps in the rules tests | A swap back after the demo's first buy |
| R2-O10 | The generator drops a template file git ignores silently, and its edge cases are untested | Each case touches only a contributor's own files and shows in review or fails loudly; the case that mattered is tested | Failing on ignored template files, and tests of the edge cases |
| H008 memo test (N3) | No dedicated test of a payout account that requires memos | A memo refusal is a refused transfer on one side, the path `sos_h009` exercises | A memo-required payout account in `tests/hardening.rs` |
| BOK-06 | E1's exact output is never checked against the Rust on `mul_div`'s long-division path beyond the bounded tier | A coverage gap with no defect: a Python port matched the exact floor on 3,257 trades that take that path | A Rust test of that path against exact arithmetic |
| BOK-07 | The `kani_full` harnesses are not run in CI | Z3 carries every full-domain claim | Running them in a scheduled job |
| BOK-08 | "Recorded reserves never exceed the vaults" has no proof | The fuzzer checks it after every step, and a model proved the step lemma | A Kani or Z3 proof of the step |

## Info, signed off with the rest

None needs a sign-off under the bar; answer 5a accepts them with the Lows, each for the reason the reports give.

- Round 1 ([round-1.md, "Every finding left open"](round-1.md#every-finding-left-open)): H022 remainder (no bound on the price ratio, the creator's choice in the terms hash), H046 (the terms hash does not name the market address; look-alike markets are economically identical), H060 (sub-unit sale dust cannot be sold), H062 (one-second buy windows, harmless arithmetic), H066 (the opening slot is the whole contest, the stated design, now in the spec's "The time-gated market"), H068 (quote and swap name some refusals differently, while agreeing on amounts and on accepting or refusing), H069 (constant-product donations are never priced) and H076 (the generator's drift check leaves out the client and the IDL, which `codama.ts --check` and `tests/idl.rs` cover).
- After round 2 ([round-2.md, "After round 2"](round-2.md#after-round-2)): H026's residual (after a seed in the last slot of its second, the first buyable second is one slot away, and the seeder can have its buy ready for it; H066's class, stated in the spec, and narrowed by a longer `SEED_BUY_DELAY_SECS`).
- Round 2 ([round-2.md](round-2.md#open-findings)): R2-04 (a seeder can send most of the supply straight into the token vault and seed one unit; nobody loses anything, and readers must use `reserves[token]`), R2-O13 (a duplicated line in the generator) and the verify phase's note N2 (a trader whose own input account requires memos cannot be refunded, so only that trader's fixed-price swaps fail).
- Book of Knowledge ([round-1.md, "Book of Knowledge"](round-1.md#book-of-knowledge)): BOK-10 (the fuzzer's ranges stay small; Kani, Z3 and Proptest cover the rest per trade), BOK-12 (G3 follows `check_params` line by line; G4 and G5 stand beside it) and BOK-13 (`mul_div == floor` assembled from M1 to M3 by argument, checked by BOK-06's Python port).
