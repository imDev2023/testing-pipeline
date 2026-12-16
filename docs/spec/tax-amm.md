# Tax AMM

Decided in [Tax AMM rules](https://github.com/imDev2023/testing-pipeline/issues/19) on 2026-11-10 with the owner, against Pipeline commit `5ad130d` (its strategy template, conformance checker, metadata standard and trust facts).
It builds on the findings of [How the containment hook works with the router and unlocks](https://github.com/imDev2023/testing-pipeline/issues/10) ([findings](https://github.com/imDev2023/testing-pipeline/blob/research/containment-hook-mechanics/research/containment-hook-mechanics.md)).
The owner made the tax AMM the first product to build (2026-11-10), to be deployed on devnet and registered with Pipeline, which is what MetalLegBob asks builders for.
MetalLegBob is not building it himself ([Record MetalLegBob's answers to the follow-up DM](https://github.com/imDev2023/testing-pipeline/issues/27)), so it stays in scope.
The shared engineering and security bar for our programs lands in `docs/spec/README.md`, from [Engineering and security bar for our on-chain programs](https://github.com/imDev2023/testing-pipeline/issues/4); this file adds only what is particular to the tax AMM.
[Cut the containment hook and tax AMM build tickets](https://github.com/imDev2023/testing-pipeline/issues/23) cut the build tickets from this file on 2026-11-10 and added what the bar asks of each product's file: "In Aviary", and under "Building it" the order of the build, where its policy values live, the compute ceilings, the invariants, and the `pipeline-check` and Canary warns.
Terms are as in `GLOSSARY.md`: tax market, tax side, buy tax, sell tax, tax authority, tax recipient, suite share, virtual reserve.

## What it is

- A Pipeline strategy whose markets always take their tax in one chosen mint, the tax side, whichever way a trade goes.
- Pricing is constant product, and the tax is taken outside the curve, so a trader pays the tax while trading at the curve's price, and the curve's price stays the market's fair price.
- Liquidity is seeded once and locked for good: no LP shares, no adding or removing, no LP fee.
- Tax builds up in the market's own vault and anyone can pay it out to the market's tax recipients, the burn and the suite share.
- It is built to pair with the containment hook (its market state counts the volume and tax the unlock may need), but works for any two mints that pass its mint rules.

## Not in v1

- Exact-out swaps.
- LP shares, adding liquidity after the seed, or withdrawing liquidity.
- Automatic taxes that move with volatility or volume; rates change only when the tax authority changes them.
- Moving the tax authority to another address; it can only renounce.
- Markets with more than two mints.
- Quote mints with extensions outside the allowlist below, such as PYUSD (permanent delegate, transfer fee configuration, confidential transfers).
- Mainnet: nothing deploys there before Pipeline's router does, and the program is frozen first (see "Upgrades and freezing").

## Constants

| Name | Value | Meaning |
| --- | --- | --- |
| `MAX_TAX_BPS` | 1000 (10%) | The highest buy or sell tax any tax market may ever charge, so the tax alone can never stop a holder selling more than dust (the tax rounds up to the next unit, so a sale whose curve output is one unit pays it all as tax, hardening finding H050); what a mint's own authorities and transfer hook can do is the mint rules' to govern (hardening finding H100, [#67](https://github.com/imDev2023/testing-pipeline/issues/67)) |
| `SUITE_SHARE_BPS` | 1000 (10% of the tax) | The suite share, taken from every tax before the creator's split |
| `SUITE_TREASURY` | set at build time | The wallet the suite share is paid to; on devnet a wallet whose key is in `~/.config/testing-pipeline/devnet/` |
| `MAX_RECIPIENTS` | 4 | Tax recipients per market |
| `RATE_CHANGE_DELAY_SLOTS` | 300 (about two minutes) | How long a change of rates waits before quotes and swaps apply it ("Rates") |
| `CONTAINMENT_HOOK_ID` | the containment hook's program id, with its unlock seed `CONTAINMENT_UNLOCK_SEED` | The one transfer hook program a market's mint may name, only with the mint's unlock PDA as hook authority ("Mint rules") |
| `QUOTE_MINTS` | both native SOL mints and the cluster's USDC | The mints that may keep a mint or freeze authority when a market is seeded ("Mint rules"); a mainnet build names mainnet's USDC |

The constants are compiled into the program; changing one is a program upgrade, which ends when the program is frozen.

## Markets

### Shape

- Exactly two mints, in the order the creator gives them (index 0 and 1), which is the order `pipeline_market_info` reports.
- The mints must differ, and each must be owned by SPL Token or Token-2022 and pass the mint rules below.
- The tax side is one of the two indexes, chosen by the creator and fixed for the market's life.
- Aviary's launch form defaults the tax side to the quote mint (SOL or USDC), so recipients are paid in SOL or USDC rather than in the token they would sell.

### Addresses

- The market state is a fresh keypair the creator generates and signs with (metadata `init.market_state` is `new_keypair`).
  Pipeline's template keys a pool by its parameters instead, but a tax market's parameters (rates, bounds, authority, seeder, four recipients and their shares, the burn share, the virtual reserve) are far more than the 15 seeds a metadata `pda:` source allows, and a key derived from only some of them could be taken first by a market with the same seeds and bad parameters.
  A fresh keypair can't be taken by anyone else; if someone pre-funds it, the creation fails and the creator retries with another keypair, as Pipeline's guide describes.
  Checked against devnet's router in LiteSVM on 2026-11-12 (`programs/tax-amm/tests/hostile.rs`): once the address holds lamports the router passes it on unsigned, the program's account creation fails with a signer privilege escalation, and the whole `create_market` fails, leaving only the lamports; the same creation with a fresh keypair succeeds.
- The vault authority is the PDA `["authority", market_state]` of the tax AMM program; it holds the vaults of a market created through the router and signs every transfer and burn out of them (a seeded market's state holds and signs for its own vaults, below).
  So `pipeline_resolve_accounts` lists it, read-only, after the output vault: a swap's transfer out of the vault needs it among the swap's accounts ([Tax AMM: seed a market and trade it](https://github.com/imDev2023/testing-pipeline/issues/60), 2026-11-12).
- Each vault is a token account at the PDA `["vault", market_state, mint]`, owned by the vault authority (by the market state itself for a seeded market, below).
  `pipeline_init_market` creates both itself, after every rule below has passed, so a refused mint meets the rule that refuses it rather than a vault creation that can't read it (Anchor's own vault constraints read the mint first and fail on an extension they don't know); each is sized by its mint's token program (`GetAccountDataSize`), which leaves room for a hooked mint's account extension.
  Lamports someone sent to a vault's address beforehand stay in it without blocking the creation; on a native SOL vault the token program turns them into wrapped SOL, a donation the market never counts (see "Locked for good").
  Metadata describes both as `pda:` sources keyed by `market_state` and `input:mint_0` or `input:mint_1`, which the SDK resolves before the market exists.
- So the vaults and the router's market and fee accounts can all be computed from the keypair's address before `create_market` is sent, which the containment hook needs to bind a home market before its first deposit.
- Markets created through `pipeline_seed_liquidity` instead live at the PDA `["seeded", seeder, mint_0, mint_1]`, as Pipeline's guide asks, with vaults and authority derived from that address in the same way.
  Their vaults are owned by the market state itself, not the vault authority, since Pipeline UBC (Pipeline's launch curve, since 1.3) graduates only into a market whose declared vaults its market state holds, with no delegate and no close authority; a seeded market state is a PDA, so it can sign, where a router-created market's keypair can't (`TAX-67`, the owner's choice of 2026-12-16 on [#409](https://github.com/imDev2023/testing-pipeline/issues/409)).
  The market state records it in `vaults_held_by_state` and its own bump in `state_bump`, two bytes taken from the reserve at offsets 544 and 545 without moving a field, so every market an earlier build wrote reads zeros there and keeps its vault authority; `TaxMarket::vault_signer` is the one place that decides who signs, and the account that signs is chosen by its key.
  `pipeline_swap` and `distribute` still take and check the vault authority, so every client passes the same accounts and `pipeline_resolve_accounts` still lists it, but for such a market they sign with the market state, which both already have among their accounts; only those two instructions ever sign for the vaults.
  Such a market's version byte is 2 (`SEEDED_MARKET_VERSION`), while a router-created market's stays 1 (`ROUTER_MARKET_VERSION`), the one the containment hook reads, as every home market is created through the router and no contained token is ever seeded so (`TAX-65`): an earlier build, which reads version 1 only and would sign for a seeded market's vaults as the vault authority, refuses the market outright (`NewerStateVersion`), and so does the release gate's run of that build, so a rollback never leaves a graduated market quoting trades it cannot pay (finding V01 of [the review of #409](../security/tax-amm/round-3.md)).

### Creation parameters

`init_data` is the Borsh encoding of these fields, in this order (metadata `init.args` lists them the same way, because metadata arguments have no arrays or options):

| Field | Type | Rule |
| --- | --- | --- |
| `tax_side` | u8 | 0 or 1 |
| `buy_tax_bps` | u16 | Within its range |
| `sell_tax_bps` | u16 | Within its range |
| `buy_tax_min_bps`, `buy_tax_max_bps` | u16 | min ≤ max ≤ `MAX_TAX_BPS` |
| `sell_tax_min_bps`, `sell_tax_max_bps` | u16 | min ≤ max ≤ `MAX_TAX_BPS` |
| `tax_authority` | pubkey | The default (all-zero) key means none, so the market's taxes and recipients never change |
| `seeder` | pubkey | The only signer the seed action accepts; must not be the default key |
| `recipient_0` to `recipient_3` | pubkey | Owner wallets; used slots first, unused slots the default key |
| `share_0` to `share_3` | u16 | Each used slot's share in basis points of the creator's part, above 0; unused slots 0 |
| `burn_share_bps` | u16 | The burn's share of the creator's part; 0 if the tax side is either native SOL mint (SPL Token's or Token-2022's), since SOL can't be burned |
| `virtual_side` | u8 | 0 or 1 |
| `virtual_reserve` | u64 | 0 for none |

- There is at least one recipient, and the used shares plus `burn_share_bps` sum to exactly 10,000.
- No recipient is one of the market's own addresses or the programs it runs on: its market state, its vault authority, its vaults, its mints, the tax AMM, the router, the market's signer under the router, SPL Token, Token-2022 or the associated token program (`NotAWallet`).
  None of them can ever move a token out of its associated token account, so tax paid there would be stuck for good while its payout event read as paid (hardening finding H024, [#67](https://github.com/imDev2023/testing-pipeline/issues/67)).
- Each rule refuses with an error of its own (`programs/tax-amm/src/errors.rs`), so Aviary's launch form can say which rule a market breaks; a mint refused for an extension is also logged with Token-2022's number for that extension.
- `pipeline_init_market` refuses anything that breaks a rule, checks that the market signer is the router's PDA `["market", program, market_state]` and stores it, creates the vaults, and records the creation slot and Unix time.
- `pipeline_seed_liquidity` takes the same fields in `SeedRequest.data`, with `seeder` ignored because the calling program's PDA is the seeder.

### Mint rules

- A Token-2022 mint may carry only these mint extensions: transfer hook, metadata pointer, token metadata, group pointer, group member pointer, token group and token group member.
- Every other mint extension is refused at creation, including transfer fee, permanent delegate (it could take tokens out of the vaults), confidential transfers, pausable, default account state, non-transferable, mint close authority, interest-bearing, scaled UI amount and permissioned burn, as well as any extension the program doesn't recognise.
- A transfer hook is refused at creation unless it is cleared (no hook program and no hook authority, all 64 bytes zero, as a contained token's is after its unlock) or is the containment hook with the mint's unlock PDA (`["unlock", mint]` under the containment hook) as its hook authority.
  So no hook program but the containment hook ever runs inside a market's transfers, and no hook authority but the containment hook's unlock PDA, which only ever clears the hook, can change one: a hook that refused every sell while buys still landed would lock buyers in (hardening finding H007, [#67](https://github.com/imDev2023/testing-pipeline/issues/67)).
- When a market is seeded, through the `seed` action or `pipeline_seed_liquidity`, each of its mints must have no mint authority and no freeze authority, unless it is a quote mint: SPL Token's and Token-2022's native SOL mints and the cluster's USDC (Circle's devnet mint, `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`).
  A mint authority could mint and sell into the curve, taking the real reserve the seed locked; a freeze authority could freeze a vault or any holder (hardening findings H008 and H016, #67).
  Creation still accepts both, so a contained token can be bound to its home market, which needs its mint authority's signature, and have it revoked before the seed.
  Token-2022 never sets an authority that is none again, so what the seed checked holds for the market's life.
- `pipeline_seed_liquidity` refuses a contained token, one whose transfer hook is the containment hook's and not yet cleared, with an error of its own (`ContainedMintNotSeeded`; `TAX-65`), since only its home market's `seed` action, after `bind`, can seed it ("Creating a market"); it used to fail later, inside Token-2022, for want of the hook's validation account, which `pipeline_check_seed` could not have foreseen.
- In Pipeline's trust flags this means a tax market's mints can only ever show `token-2022`, `transfer-hook` and `transfer-hook-authority`, and the quote mints' `mint-authority` and `freeze-authority`; a contained token shows `transfer-hook` and `transfer-hook-authority` until its unlock clears both.
- The trust flags describe strategy programs and mints, not markets, so no flag ever says a market is taxed: the strategy metadata declares it (category `amm`, tag `tax`) and Aviary reads each market's rates, bounds, authority and recipients from its market state.

### Creating a market

One transaction, as Pipeline's guide recommends:

1. The router's `create_market` with the creation parameters, signed by the creator and the market state keypair.
2. The router's `init_fee_account` for each of the two mints.
3. The tax AMM's `seed` action, signed by the seeder.

A launchpad graduating a token instead calls `pipeline_seed_liquidity`, then the router's `register_existing_market` and `init_fee_account` for each mint, in one transaction.
When the token launches, the launchpad may first ask `pipeline_check_seed` whether that graduation would be accepted ("The seed"); Pipeline's launch curve, Pipeline UBC, asks it since its version 1.3 and launches into no target that refuses.

A contained token's home market is created, then bound with the containment hook's `bind`, signed by the token's mint authority, which is then revoked, and only then seeded: the seed refuses a mint that keeps its mint authority ("Mint rules").
A contained token can't graduate from a launchpad, since `pipeline_seed_liquidity` creates and seeds in one call, leaving no moment to bind it (`HOOK-14`).

How big the creation transaction is, against a transaction's 1,232 bytes without an address lookup table, with the creator as the seeder, measured on 2026-11-22 by [Tax AMM: hardening ticket](https://github.com/imDev2023/testing-pipeline/issues/67) (`programs/tax-amm/tests/seed.rs`, as a legacy transaction; on 2026-11-12, before Pipeline 0.2 took the router's config account out of `create_market` and before the seed took the hash of the terms, each was 1 byte longer):

- 1,209 bytes for two SPL Token mints or two Token-2022 mints, with the seed's 32-byte hash of the terms ("The seed"); a seeder other than the creator adds 96 bytes.
- 1,241 bytes for one of each, the same with a mint whose transfer hook is cleared: 9 bytes over.
- So a market pairing a Token-2022 token with SOL or USDC needs an address lookup table for its creation transaction, or sends the seed as a second transaction, which the hash of the terms makes safe (the market refuses every swap until then); that choice belongs to [Tax AMM in Aviary: the launch form and the tax panel](https://github.com/imDev2023/testing-pipeline/issues/75).
- [#75](https://github.com/imDev2023/testing-pipeline/issues/75) chose the lookup table, so a launch is always one transaction and no market sits created and unseeded (`TAX-60`): seeding SOL from a wallet also wraps it, which takes any SOL pair over the limit (1,281 bytes for an SPL Token token against SOL, 1,313 for a Token-2022 one), and Aviary's own lookup table, frozen, of the accounts every market's transactions pass, brings both under it (`docs/spec/pipescope-architecture.md`, Trading path, `PIPESCOPE-167`).

A launchpad's graduation transaction is about as big, measured the same day with the stand-in launchpad, paid for by the creator (`programs/tax-amm/tests/seed_liquidity.rs`, as a legacy transaction): 1,179 bytes for two SPL Token mints or two Token-2022 mints, 1,211 for one of each or with a cleared hook.
A real launchpad's own accounts change these numbers, and a pair across token programs may need an address lookup table there.

## Liquidity

### The seed

- `seed { amount_0: u64, amount_1: u64, expected_terms: [u8; 32] }` is a custom action signed by the market's `seeder`, from token accounts the seeder owns, allowed once and only before any swap.
- `expected_terms` is the hash of the terms the seeder agreed to, and a market whose terms as stored hash otherwise is refused before anything moves (`TermsChanged`), so nobody can lure a seeder into funding a look-alike market whose terms it did not choose, such as one created naming it as seeder with a huge virtual reserve on the other side, which would let one tiny swap take its whole deposit (hardening finding H019, [#67](https://github.com/imDev2023/testing-pipeline/issues/67)).
  - The hash is the SHA-256 of the Borsh encoding of the two mints, the creation parameters as stored (`init_data`'s fields, in their order), the pending buy and sell tax and the slot they apply from (all 0 when nothing is pending, "Rates").
  - A seeder computes it from the terms it created the market with, or from the market state it was shown; Aviary's launch form, the demo script and the containment hook's launch script compute it with `programs/tax-amm/scripts/terms.ts`, whose test pins the same hashes as the program's tests.
  - The metadata's `seed` action takes it as a `pubkey` argument, 32 bytes written in base58, since metadata arguments have no fixed-size byte type.
  - `pipeline_seed_liquidity` needs no hash: its caller passes the creation parameters themselves, in the same call that creates the market.
- Each side's real amount must be above 0, except the virtual side when `virtual_reserve` is above 0, where it may be 0; that is how a token launches single-sided, with only the token deposited.
- The market records each side's real reserve from what actually arrived in its vault, and opens for swaps.
- Until the seed, quotes and swaps are refused (`pipeline-check` reports this as a warning, as it does for any market not yet open).
- `pipeline_seed_liquidity` seeds and opens the market in the same call, taking at most `amounts[i]` from each escrow, and returns `SeedResult { taken, lp_amount: 0 }`.
  - It creates the market with the same code as `pipeline_init_market`, under every creation rule and mint rule, and takes the seed as the `seed` action does, from escrows the seeder owns, with the same rule for a side left empty.
  - `amounts` holds exactly one amount per mint, and `data` exactly the creation parameters; anything else is refused, the first with an error of its own.
  - `taken` is what the program measured leaving each escrow, which a caller can check against its own measurement.
  - A seeder seeds a pair of mints, in that order, once: its market state's address exists afterwards. The `seed` action on a seeded market is refused, even signed by the launchpad's seeder.
- `pipeline_check_seed` answers, read-only, whether `pipeline_seed_liquidity` would accept a `SeedRequest` with two given mints, as Pipeline's strategy guide (section 9) asks of every graduation target, added by [Tax AMM: answer pipeline_check_seed](https://github.com/imDev2023/testing-pipeline/issues/409) (`TAX-64`).
  - Its accounts are Pipeline's `check_seed_accounts`: mint 0, its token program, mint 1, its token program, all read-only and none signing; accounts after them are ignored. It writes nothing and returns no data: `Ok` is yes, and a refusal is the error the graduation would give.
  - Both instructions run one validation, `programs/tax-amm/src/seed_request.rs`, `pipeline_seed_liquidity` before it creates anything, so they agree on every request: one amount per mint, `data` exactly the creation parameters, every creation rule, every mint rule, the seed's rules on each mint's authorities and hook, a contained token refused ("Mint rules"), each side above 0 but a virtual side, and no tax recipient that is one of the market's addresses known before the market exists (its mints, this program, the router, the token programs, the associated token program and the containment hook).
  - The mint rules allow no transfer fee, so the amounts a launchpad offers, the least its graduation can give after transfer fees, arrive whole, and the rule on a side seeded with nothing is checked exactly.
  - Nothing it checks on a mint can turn from accepted to refused before graduation: Token-2022 adds no extension to an existing mint and never sets an authority that is none again, and the one hook a market accepts with an authority, the containment hook's, can only be cleared.
  - What it cannot see is what exists only at graduation: the seeder and its escrows, the payer's SOL, and the seeded market's own address, which derives from the seeder, with its vault authority, vaults and router signer. A tax recipient naming one of those passes the check and is refused at graduation (`NotAWallet`); only a launcher who works the address out on purpose can name one, and a launch it sabotages so is refunded by the launchpad ([#409](https://github.com/imDev2023/testing-pipeline/issues/409) raises it with the owner).
  - A launchpad's own checks at graduation are its own: Pipeline UBC also quotes the new market and refuses a mid price outside the launch's tolerance, which a tax market with unequal buy and sell taxes or a virtual reserve can miss; the check cannot see the tolerance and does not try.

### Locked for good

- There is no instruction that takes liquidity out of a market, and no LP shares, so nobody, the creator and us included, can pull liquidity.
- Tokens sent to a vault outside a swap or the seed are donations: they are never credited as input, never paid out, and stay in the vault.
- Locked means that no instruction removes liquidity; it does not mean the seed's value is safe from sellers.
  Tokens held outside the market when it is seeded (no mint authority survives the seed, "Mint rules") sell into the curve like any others, and on a market with a virtual reserve they can take everything buyers paid in, since the virtual side is priced but never paid out (hardening findings H036, H086, [#67](https://github.com/imDev2023/testing-pipeline/issues/67)).

### Virtual reserve

- Pricing treats the virtual side as holding its real reserve plus `virtual_reserve`.
- A swap can never pay out more of a side than its real reserve; a quote or swap that would is refused.
- The virtual reserve is never paid out and never changes.
- `pipeline-check` sizes its trades from vault balances, so checks on a market with a virtual reserve pass explicit `--amounts`.

## Pricing and the tax

Exact-in only: `pipeline_market_info` reports `supports_exact_out = false` (the template's `SUPPORTS_EXACT_OUT` set to `false`), and an exact-out quote or swap is refused.

For a trade from side `i` to side `o`, with real reserves `R_i`, `R_o`, effective reserves `E` (the real reserve plus `virtual_reserve` on the virtual side) and credited input `a`:

- **Buy tax** (the tax side is `i`): `tax = ceil(a × buy_tax_bps / 10,000)`, `c = a - tax`, `out = floor(E_o × c / (E_i + c))`.
  The trader receives `out`; afterwards `R_i += c` and `R_o -= out`.
- **Sell tax** (the tax side is `o`): `g = floor(E_o × a / (E_i + a))`, `tax = ceil(g × sell_tax_bps / 10,000)`, `out = g - tax`.
  The trader receives `out`; afterwards `R_i += a` and `R_o -= g`, and the tax stays in the tax-side vault.
- Intermediate maths is in u128; the tax rounds up and curve output rounds down, so the product of the effective reserves never falls.
- A quote or swap is refused when `out` is 0, or when the curve would pay out more of `o` than `R_o`.
- The pricing refuses a rate above `MAX_TAX_BPS` for every trade, before anything is priced, although creation and the tax authority's changes already keep such a rate out of every market state, so no pricing path can apply one.
- `pipeline_quote` and `pipeline_swap` call the same pricing function, so quotes include the tax and match swaps exactly, which `pipeline-check`'s `quote_matches_swap` verifies.
- Rates are read at the time of the swap, at the rates in force in its slot: a rate change applies only from its slot, `RATE_CHANGE_DELAY_SLOTS` after it was set ("Rates"), so it never reaches a swap already signed.

### Credited input

- Input is credited with Pipeline's `credited_input`: what the input vault holds beyond what the market has recorded there, capped at what the router sent.
- What the market has recorded in a vault is its real reserve, plus all tax owed if it is the tax-side vault.
- The input stays in the input vault for the whole swap, as Pipeline's guide asks; tax taken from input is only booked as owed.

### Bypass

- Refused: `pipeline_swap` accepts only the router's market signer stored at creation (the template's default).
- So every trade pays Pipeline's fee, emits a swap event and counts in the market's counters.
- No custom action moves the price.

## Taxes

### Rates

- A buy tax and a sell tax, each in basis points, each between 0 and `MAX_TAX_BPS`.
- Each side also has a range, `[min, max]`, fixed at creation inside `[0, MAX_TAX_BPS]`; the rate can only ever move inside it.
- A change of rates waits `RATE_CHANGE_DELAY_SLOTS` (300 slots, about two minutes) before quotes and swaps apply it: a blockhash lasts 150 blocks, at most one a slot, so while fewer than half the slots are skipped no swap signed with a blockhash before a change can land after it; decreases wait too, so the tax authority can't drop its own trades' tax around anyone else's (hardening finding H010, [#67](https://github.com/imDev2023/testing-pipeline/issues/67)).
  Without it the authority could put a change on either side of a victim's swap, in one transaction, and take the victim's whole slippage allowance as tax for recipients it names.
  - `set_taxes` stores the new rates as the market's pending rates, with the slot they apply from, and emits `TaxesChanged` with that slot.
  - Quotes and swaps read the clock: from that slot on they apply the pending rates, and the first swap then makes them the market's rates, with nothing pending.
  - A second change before the first applies replaces it and waits again; rates equal to those in force cancel a pending change; a change that is due but that no swap has applied yet is the market's rates, so a later change never undoes it at once.
  - Renouncing makes a due change the market's rates and cancels one still pending, so a renounced market's taxes never change again; `TaxAuthorityRenounced` does not say a change was cancelled, which the market state shows.
  - A durable-nonce transaction, or a multisig proposal executed later, has no lifetime, so the delay does not cover it; its minimum output is its protection (hardening round 2, #67).
  - Quotes read the cluster's clock, so an off-chain quoter must run them at the cluster's slot, as Canary and the release gate do; one that leaves its clock behind quotes the rates in force before a change that has fallen due.
  - The pending rates and their slot (0 for none) took 12 of the market state's reserved bytes, at offsets 532, 534 and 536, without moving any field or changing the version byte: markets created before read zeros there, which is no pending change (see "Counters for the containment hook").

### Tax authority

- The tax authority, if the market has one, may sign:
  - `set_taxes { buy_tax_bps, sell_tax_bps }`, each inside its fixed range;
  - `set_recipients { recipient_0..3, share_0..3, burn_share_bps }`, under the same rules as at creation;
  - `renounce_tax_authority`, after which the market's taxes and recipients never change again.
- Recipient changes and renouncing take effect at once; a change of rates waits, as "Rates" says.
- Nobody else can change anything about a market, us included; the program has no admin.
- Built by [Tax AMM: the tax authority](https://github.com/imDev2023/testing-pipeline/issues/62) on 2026-11-12, with these rules besides:
  - `set_taxes` and creation share one rate rule, and `set_recipients` and creation share one split rule (`programs/tax-amm/src/params.rs`), so a change can never pass a rule creation would refuse.
  - Renouncing turns the market state's tax authority into the default key, as on a market created without one, and sets the renounced flag, so Aviary can tell the two apart and both refuse every action for good.
  - A refused action says why: `AlreadyRenounced` on a market whose authority renounced, `NoTaxAuthority` on one created without an authority, and `NotTaxAuthority` for any other signer, checked in that order.
  - `set_recipients` refuses to empty a recipient slot that is still owed tax (`OwedSlotLeftEmpty`), since nobody could then be paid what the slot holds, and to hand it to another wallet (`OwedSlotRedirected`, "Payout"); it can be paid out first with `distribute`, in the same transaction if need be.
    Shares may move whatever the slots are owed.
    The burn slot needs no wallet, so the burn share may drop to 0 whatever the burn is owed.
  - `set_recipients` takes the recipients and the shares as arrays of `MAX_RECIPIENTS`, which encode exactly as the metadata's flattened `recipient_0` to `recipient_3` and `share_0` to `share_3`, as the creation parameters do.
  - Each action writes only the market state: no reserve, owed amount, counter, vault balance or value fixed at creation changes (`programs/tax-amm/tests/tax_authority.rs`).

### Where the tax goes

- From every tax, the suite share comes first: `floor(tax × SUITE_SHARE_BPS / 10,000)`, owed to `SUITE_TREASURY`.
- The rest is the creator's part, split by the market's shares: each recipient `floor(rest × share / 10,000)`, the burn `floor(rest × burn_share_bps / 10,000)`, and any rounding remainder to the first recipient.
- The split refuses shares that do not sum to 10,000 with the burn share, for every tax, although creation and `set_recipients` already refuse them, so the parts always add up to the tax.
- Aviary's launch form shows creators the whole split, the suite share included.

### Payout

- Tax is never paid out during a swap: it is booked as owed per slot (recipients 0 to 3, the burn, the suite share) and stays in the tax-side vault.
  - A recipient account that was closed or frozen would otherwise make every swap fail, turning the market into a honeypot.
  - Swaps then need no recipient accounts.
  - Under the containment hook the home market's vault is the only account allowed to pay out a contained token, so tax held anywhere else would be stuck.
- `distribute { slot }` is permissionless: anyone may call it, at any time, for one slot.
  - The slots are numbered as the market state books them: 0 to 3 the tax recipients, 4 the burn and 5 the suite share.
    A slot number above 5 is refused (`NoSuchSlot`), and so is a recipient slot the market does not use, which has no wallet to pay (`UnusedSlot`).
  - A recipient or the suite share is paid its whole owed amount to the associated token account of its wallet for the tax-side mint, which the instruction creates if missing, at the caller's expense.
    For native SOL that account holds wrapped SOL, which the recipient unwraps by closing it (Aviary offers this).
  - The burn slot burns its owed amount from the vault.
  - A slot owed nothing moves nothing, creates no account and emits no event; any other payout emits a distributed event with the slot, its wallet and the amount.
  - Each slot is paid separately, so one broken recipient account never holds up the others: a frozen recipient account fails only its own slot's `distribute`, swaps go on booking tax to the slot, and it pays out once the account is thawed ([Tax AMM: pay the tax out with distribute](https://github.com/imDev2023/testing-pipeline/issues/61), 2026-11-12).
- Its accounts are the caller, who signs and pays for a missing token account, the market state, the vault authority, the tax-side vault and mint, the slot's wallet, that wallet's associated token account for the tax-side mint, the tax-side token program, the associated token program and the system program, then the tax-side mint's transfer-hook accounts.
  - The slot's wallet is its tax recipient, `SUITE_TREASURY` for the suite share, and the default key for the burn, which pays no wallet.
  - Refused: any other wallet (`NotSlotWallet`); any token account but that wallet's associated token account, including one of the other mint (`NotSlotTokenAccount`); the other vault, another vault authority and the other mint passed as the tax-side mint (`WrongAccount`).
  - An SPL Token account at that address whose owner has handed it to another wallet, which SPL Token allows and Token-2022's associated token accounts do not, is paid all the same, as its owner chose: refusing it would strand the slot's tax, for good once the tax authority has renounced.
  - The tax-side mint is read-only for a payout, so payouts never write-lock it (for wrapped SOL that is the native mint every SOL transfer reads), and writable only for the burn, which lowers its supply; a burn with the mint read-only is refused (`BurnNeedsWritableMint`).
    So the metadata describes the instruction as two actions: `distribute` for the tax recipients and the suite share, with the mint read-only, and `burn` for the burn slot, the same instruction (its discriminator named), with the mint writable.
  - Metadata sources can't name a mint by the market's tax side or a wallet held in the market state, so both actions take them as inputs, `tax_mint` and `recipient`, from which they derive the vault and the token account; Aviary's tax panel, the keeper runner and the demo script read them from the market state, and the program refuses any that are not the slot's.
  - `SUITE_TREASURY`, `BURN_SLOT` and `SUITE_SLOT` are published in the IDL beside `MAX_TAX_BPS` and `SUITE_SHARE_BPS`, so the generated client carries the suite share's wallet and the slot numbers, which follow from `MAX_RECIPIENTS`.
- Owed amounts belong to slots, and a recipient slot still owed tax keeps its wallet until it is paid out: `set_recipients` refuses to empty it or to name another wallet for it (`OwedSlotRedirected`), so what a slot is owed always goes to the wallet that earned it (hardening finding H023, [#67](https://github.com/imDev2023/testing-pipeline/issues/67)).
  The tax authority pays a slot out first with `distribute`, which anyone may call, in the same transaction as the handover, since a swap between the two would book tax to the slot again (round 2, R03); without the rule it could hand every slot to itself and pay them out in one transaction, taking what its recipients had earned.
  A slot whose wallet can't receive (a frozen or memo-required token account) can't change hands until it can; its share can still be cut to 1 basis point, so it earns next to nothing meanwhile.
  So every owed amount always has its wallet or the burn to go to (see "Tax authority"); `distribute` therefore pays a recipient slot whatever its share, and burns the burn slot's owed amount whatever the burn share.
- Owed amounts fit in u64, because together with the real reserve they never exceed the vault's balance.
- Pipeline's API reports raw vault balances, so tax not yet paid out shows there as liquidity; Aviary reads the real reserves from the market state instead.

## Counters for the containment hook

The market state keeps these totals, changed only by `pipeline_swap` calls signed by the market signer, never by custom actions:

| Field | Type | Adds, per swap |
| --- | --- | --- |
| `volume[0]`, `volume[1]` | u128 | For the input mint, the credited input (what arrived in the vault, the swap event's `net_sent`); for the output mint, what the trader was paid (the swap event's `received`) |
| `tax_collected` | u128 | The swap's tax, in the tax-side mint |
| `swap_count` | u64 | 1 |

With the creation slot and time, the fixed tax ranges and the tax side, that is everything [Containment hook policy](https://github.com/imDev2023/testing-pipeline/issues/18) might measure an unlock goal by (volume, tax paid, age, or a minimum tax), so the hook can choose without changing the tax AMM.
The market state starts with an 8-byte account discriminator and a version byte, and these fields sit at fixed offsets that later versions never move, because the hook reads them directly.
Every instruction refuses a market state whose version byte is newer than the newest version the running program writes (`NewerStateVersion`; 1 for a router-created market, 2 for a seeded one since #409, "Addresses"), so a build rolled back under markets a newer build wrote never reads them with an older layout's meaning (hardening finding H069, [#67](https://github.com/imDev2023/testing-pipeline/issues/67)).
The account's size, the tax side's offset and the room left after `tax_collected` are checked against the account's real layout when the program compiles, and `tests/layout.rs` pins every field's offset and the discriminator's eight bytes (H041).
The build fixes the offsets in the ticket that creates markets, publishes them as constants in the tax AMM's crate and pins them with a test, so the two programs cannot drift apart unnoticed.
[Tax AMM: create a tax market](https://github.com/imDev2023/testing-pipeline/issues/59) fixed them on 2026-11-12: the market state is 596 bytes, the tax side is the byte at offset 10 and `tax_collected` the little-endian u128 at offset 460, published as `state::layout::TAX_SIDE`, `TAX_COLLECTED` and `LEN` and pinned with every other field's offset by `programs/tax-amm/tests/layout.rs`.
Besides the fields this file names, the market state holds its status (created; the seed adds open), the vault authority's bump, a flag set when the tax authority renounces, so Aviary can tell a renounced market from one created without an authority, whether its state holds its vaults with its own bump ("Addresses"), and zero bytes at the end, so a later version can add a field without moving any or reallocating existing markets: 64 in the first build, 52 since the pending rates of "Rates" took 12 in #67, 50 since #409 took 2.
Containment hook policy chose `tax_collected`: the unlock reads it, a home market's tax side must be the quote mint, and no minimum tax is needed, because the goal counts tax and not volume (`docs/spec/containment-hook.md`, "Unlock goal").

## Custom actions and metadata

| Action | Metadata `kind` | Signer |
| --- | --- | --- |
| `seed` | `add_liquidity` | The seeder |
| `distribute` | `claim` | Anyone (payer for a missing token account) |
| `burn` (`distribute` for the burn slot) | `claim` | Anyone |
| `set_taxes` | `other` | The tax authority |
| `set_recipients` | `other` | The tax authority |
| `renounce_tax_authority` | `other` | The tax authority |

- Every action that moves tokens forwards transfer-hook accounts after its own, as the template's swap does.
- Each instruction emits an event (market created, seeded, taxes changed, recipients changed, authority renounced, distributed) so Aviary's indexer can show a market's history; Aviary reads current values from the market state, not from events.
- The metadata follows `pipeline-strategy-metadata/1` as Pipeline 0.2 reads it: name, description, category `amm`, tags including `tax`, links including `source` and the IDL, `init` as above with `market_state: new_keypair`, every action above under `aviary_actions` (`docs/spec/README.md`, "Metadata, IDL and conformance report"), `security.contact`, and `conformance` pointing at a published `pipeline-check` report and its SHA-256.
- `security.contact`, and the contact in the program's `security.txt`, is this repo's private vulnerability reporting page on GitHub, never a personal address.
- Pipeline's metadata standard has no field for `pipeline_seed_liquidity`, so the metadata describes it in a top-level `seed_liquidity` form shaped as `init` is, which the standard's validator allows as an unknown key and the SDK's `resolveInit` resolves: the market state `pda:strategy:str:seeded,key:input:seeder,key:input:mint_0,key:input:mint_1`, `data` as `init`'s arguments under the same `idl_type` with the seeder marked ignored, and the authority and vaults after Pipeline's fixed seed accounts and the three per mint.
  Tests fail when the form disagrees with the program or with `init`.
- The Anchor IDL is committed at `programs/tax-amm/idl/tax_amm.json`, which `links.idl` names, and the TypeScript client in `programs/tax-amm/scripts/client/` is generated from it with Codama; tests fail when the IDL disagrees with the program or the metadata, and `pnpm typecheck` fails when the client disagrees with the IDL.
  Pipeline's interface crate types don't derive Anchor's traits, which the IDL needs, so the program declares the same Borsh types for its instruction arguments (`interface.rs`), tested to encode exactly as Pipeline's.

## In Aviary

`docs/spec/README.md` has each product add its own panel and forms to Aviary; these are the tax AMM's, built with its build tickets once Aviary's own pages exist.
Everything here is read from the market state and the strategy metadata, and nothing gives a tax market a badge or a better place in the feed.

- **Actions from metadata**: `seed`, `distribute`, `set_taxes`, `set_recipients` and `renounce_tax_authority` are rendered by Aviary's generic custom-action forms from the strategy metadata, like any strategy's.
- **Launch form**, the tax AMM's own form on the create-market page:
  - the tax side defaults to the quote mint (SOL or USDC);
  - it shows the whole split before signing: the suite share first, then each tax recipient and the burn;
  - it builds the creation transaction of "Creating a market" (`create_market`, `init_fee_account` for each mint, then `seed`), simulated before the wallet signs like every transaction Aviary builds;
  - it refuses, with the reason, a mint the mint rules would refuse and a mint whose transfer hook is the containment hook (`docs/spec/containment-hook.md`, "Launch in v1").
- **Tax panel**, on a tax market's page:
  - the tax side, the buy tax and the sell tax, each with its fixed range, and a pending change of rates with the slot it applies from and the time left ("Rates");
  - the tax authority, or that the market has none or that it renounced, in which case the rates and the tax recipients can never change;
  - the tax recipients with their shares, the burn share and the suite share;
  - the tax collected so far, and what each slot is owed and not yet paid out, with a button per slot that sends `distribute`;
  - the real reserves and the virtual reserve from the market state, since raw vault balances include tax not yet paid out.
- The trade box takes the tax from the quote, as `docs/spec/pipescope.md` says of every strategy's own fees, and the panel shows the rates beside it.
  When a pending change falls due within the transaction's lifetime (150 blocks), the trade box sets its minimum output from the worse of the quotes at the rates in force and at the pending rates, never from a pending decrease, and says so: a trade signed late in the delay may land after the change, and an announced decrease can be cancelled before its slot (hardening round 2, #67).
- The wallet page's offer to unwrap wrapped SOL covers tax recipients paid in SOL.

As built in [#75](https://github.com/imDev2023/testing-pipeline/issues/75) (`apps/terminal-web/src/products/taxAmm/`, in the registry of product panels under the tax AMM's program):

- **Launch form** (`TAX-60`): the token by its mint's address, its facts beneath, as mint 0, and SOL or the cluster's USDC as mint 1; taxed in that quote mint unless the creator chooses the token; a buy and a sell tax in percent, each with its range; the creator's wallet or no one as tax authority; up to four tax recipients, the first the creator's wallet, with their shares, and the burn's (none when SOL is the tax side); the seed of both sides, and an optional virtual reserve on the quote side for a single-sided launch.
  The creator is the seeder, and the seed's hash of the terms is computed in the page (`programs/tax-amm/scripts/terms-web.ts`, WebCrypto over the same bytes as `terms.ts`, pinned to the program's hashes).
  Its defaults (3% buy, 5% sell, each free between 0 and `MAX_TAX_BPS`) are `TAX_LAUNCH_DEFAULTS` in the screens' config module.
- **Refusing a mint** (`TAX-61`): the form checks only what it needs to show the split and build the transaction; every creation and mint rule is the program's, run by the simulation before the signature, so a refused mint fails there with the program's own error, which the form follows with the mint and, for an extension, its Token-2022 name from the number the program logs.
  The mint rules stay in one place, `programs/mint-rules` and `src/mint_levers.rs`, with no copy in Aviary.
- **Tax panel** (`TAX-62`): read through the one-slot read of the market state and its two vaults, and decoded with the generated client; the rates in force at the slot read (a change whose slot has come counts as in force), a waiting change with its slot and about how long is left, the authority, the split, the tax collected and what is owed in all, then one line for each used recipient slot, the burn slot while it has a share or is owed, and the suite share, each with what it is owed, whether the keeper runner counts it due, its last attempt at it and how long it has been due (`GET /v1/markets/{market}/keeper`, `PIPESCOPE-164`) and its button, `distribute` or `burn` with the inputs read from the state, built and simulated for the viewer's wallet; then the real reserves, the virtual reserve and what the vaults hold.
  The panel reads the market again, keeping what it shows, once a payout lands.
- **Liquidity**: everywhere Aviary shows a tax market's liquidity, the feed's liquidity filter included, it is the real reserves, which the indexer reads from the market state with the vaults (`PIPESCOPE-168`).
- **Pending rates in the trade box**: a swap's prepare reads the market state with the wallet's accounts, and when a change falls due within `TRANSACTION_LIFETIME_SLOTS` (150, `terminal-api`'s config module) of the slot read, prices the trade at the pending rates with the spec's own formulas (`programs/tax-amm/scripts/spec-model.ts`, through `apps/terminal-api/src/trading/pendingRates.ts`) and sets the minimum from the worse of the two; the review then says the rates change and what would arrive at the new ones.
  A trade the pending rates would refuse keeps the minimum in force, since it would fail on chain after the change and take nothing.
- **How long a slot has been due**: the keeper runner's spec asks panels to show it; since [#57](https://github.com/imDev2023/testing-pipeline/issues/57) `GET /v1/markets/{market}/keeper` answers it from the runner's records (`due_since`: its first record since its last landed one), so a slot's line says it when the runner has tried the slot and not landed it, and says nothing of it otherwise, since nothing records when a slot fell due.

## Upgrades and freezing

- Before a new build replaces the one deployed, its release gate reads every tax market on the cluster and quotes each one both ways with the new bytes, at the spec's price and exactly as the deployed build does, so an upgrade strands no market (hardening finding H038, [#67](https://github.com/imDev2023/testing-pipeline/issues/67)).
  It quotes at the cluster's slot when the markets were copied, since a pending rate change decides the rates in force.
  `scripts/deploy-devnet.sh` runs it on the very bytes it deploys (`programs/tax-amm/scripts/pre-deploy.sh`, `tests/release_gate.rs`) and records what it read in `deployments/release-gate/tax-amm/devnet.json`, and every `cargo test` runs it on the devnet markets copied into `tests/fixtures/release-gate/devnet/`.
- Every market stores the router's market signer when it is created, and liquidity leaves a market only through swaps that signer signs, so the router is each market's only exit: a router that stopped signing for it, or a frozen build compiled with another router's address, would lock its reserves for good, although `distribute` and the tax authority's actions never need the router (hardening finding H034, [#67](https://github.com/imDev2023/testing-pipeline/issues/67)).
  So before the program is frozen, the router's address compiled into it (`sos_h001_the_compiled_router_id_is_the_pinned_devnet_router` checks it against `fixtures/pins.env`) must be the live router's on that cluster.
- An upgrade never lowers `MAX_TAX_BPS`: a market whose rates or ranges sit above a lowered cap would have its swaps or `set_taxes` refused, so the release gate would catch a stored rate above it but not a range (hardening finding H037, [#67](https://github.com/imDev2023/testing-pipeline/issues/67), signed off).
- A rollback to a build from before the pending rates (#67) ignores a pending change, and its own `set_taxes` writes the rates at once and leaves the pending bytes as they were; a later roll forward then applies that stale pending change at the next swap or `set_taxes`, inside its range and the cap.
  The upgrade key is trusted with every market already (hardening finding H039, signed off), so this is recorded rather than guarded against.
  A rollback should come with the authorities re-setting their rates.
- Since #409 the oldest build a rollback may go to, once any market has graduated into the tax AMM, is #67's (`410f4b3`): it and every later build refuse a seeded market's version 2, and the release gate with them, while the first deploy (`274038e`) reads no version byte, so it would read such a market, pass the gate, which only quotes, and then fail every swap and payout of it in the token program, moving nothing (finding I2 of [the review of #409](../security/tax-amm/round-3.md)).
- On devnet the program stays upgradeable, with its upgrade authority in `~/.config/testing-pipeline/devnet/`.
- It is frozen (upgrade authority removed) before any mainnet deployment, because the containment hook's unlock will trust its counters and the vaults hold locked liquidity.
- The general upgrade policy is in `docs/spec/README.md`.

## Building it

- Generate the program from Pipeline's Apache-2.0 strategy template with `scripts/new-strategy.sh`, from a scratchpad clone at `5ad130d`, and pin the Pipeline crates to `rev = "5ad130d"` in `Cargo.toml`; the template is code Pipeline means builders to copy, unlike the router (owner, 2026-11-10).
- Keep the program keypair the template creates in `~/.config/testing-pipeline/devnet/`, not `~/.config/pipeline/keys/`, and never in the repo.
- Build and test with the toolchain in `docs/toolchain.md` (`source scripts/toolchain-env.sh`).

### Order of the build

Decided with the owner on 2026-11-10 in [Cut the containment hook and tax AMM build tickets](https://github.com/imDev2023/testing-pipeline/issues/23).

- **Local first, devnet last.**
  Until its last feature ticket, the tax AMM is verified by the LiteSVM tests through devnet's real router bytes and by the demo script run against a local validator that runs devnet's router.
  Only the devnet ticket deploys and registers it, so a half-built strategy never appears in Pipeline's registry and no demo market is stranded by a change to the market state.
- **Deploy, then harden.**
  The hardening ticket comes after the devnet ticket, as the bar's last ticket for the program.
  If it changes the program, it redeploys from a verified build, repeats the devnet demo and republishes the metadata and the conformance report.
- **The name.**
  The strategy registers as Aviary Tax AMM (`docs/spec/README.md`, "Names").
  A later change of name is one `update_metadata` call and a rebuild for the `security.txt`; the crate, the program id and the markets keep theirs.
- The demo script grows with each ticket and builds every market creation and custom action from the strategy metadata with the SDK's generic builders, as Aviary will, so the metadata is tested from the first ticket on.

### Where its policy values live

The owner's standing rule of 2026-11-10 keeps every decision cheap to change, since each is a default MetalLegBob may change.

- The values of "Constants" are build-time constants in one config module of the program, and no other file repeats them.
  `MAX_TAX_BPS`, `SUITE_SHARE_BPS` and `SUITE_TREASURY` are also published in the program's IDL (Anchor's `#[constant]`), so the TypeScript client generated from it carries them for Aviary's launch form and tax panel and the demo script, rather than any of them restating one.
- The mint extension allowlist of "Mint rules", and the check that applies it, live in one small library crate of the on-chain workspace.
  The tax AMM, the containment hook, the buy wall AMM and the lending AMM all depend on that crate, so there is one list and never a second copy; a product with a stricter rule adds it on top.
  The tax AMM's own rules on top of it, on the transfer hook at creation and the authorities at the seed, are one module of the program (`src/mint_levers.rs`), reading the values of "Constants".
  The crate is `programs/mint-rules`; it depends on nothing and reads a mint's extension entries itself, the way Token-2022 lays them out, so an extension Token-2022 adds after the crate was written is refused by its number rather than misread.
- Both are fixed on-chain because traders rely on them, so they can change until a program is frozen and not after.
- Every other policy value is a creation parameter, chosen per market and held in its market state: the rates, their ranges, the tax authority, the tax recipients and their shares, the burn share and the virtual reserve.
- The public name, Aviary Tax AMM, lives only in the strategy metadata's `name` and in the `name` of the embedded `security.txt` (`docs/spec/README.md`, "Names").
- The compute ceilings live in the table below and in one test module that mirrors it.
- The demo markets' parameters live in one named block of the demo script.

### Compute ceilings

Tests assert the measured cost of each instruction with headroom, never above these ceilings.
A cost is what the tax AMM's own invocation consumes, its token program calls included, measured on mints without a transfer hook; a hook's cost is the hook's own to bound.
A cost also leaves out what a bump search spends beyond an address's first bump, which depends on the address and not on the program: 1,500 units for each further bump tried.
That includes the unlock PDA of a contained mint, which creation and the seed derive to check its hook authority ("Mint rules"): on 2026-11-22 creating a contained mint's market cost 37,930 to 52,930 units over eight mints, up to 4,500 of them beyond the first bump (`programs/tax-amm/tests/compute.rs`).
That matters for `distribute`, which derives the slot wallet's associated token account for the tax-side mint, and when it creates that account the associated token program derives it twice more, so each bump the wallet's address needs after the first adds 4,500 units to a payout that creates the account and 1,500 to one that does not (measured by [Tax AMM: invariant fuzzing across every instruction](https://github.com/imDev2023/testing-pipeline/issues/65), 2026-11-12).
Half of all wallets need a second bump and one in 128 needs eight, which adds 31,500 units to such a payout, so a caller sizing a payout's compute limit, as the keeper runner does, adds 4,500 units for each bump after the first that the wallet's address needs.
The other instructions' bump searches (the vaults, the vault authority and a seeded market's state) sit far enough under their ceilings that no address realistically reaches them, so the tests leave those in.

| Instruction | Ceiling (CU) | Why |
| --- | --- | --- |
| `pipeline_quote` | 25,000 | Integrators and Canary quote constantly, and the quoter's own cap is 200,000 |
| `pipeline_swap` | 60,000 | With the router's share and a hooked mint's transfers on top, a swap must stay well under the 200,000 at which `pipeline-check`'s `compute` check warns |
| `pipeline_market_info`, `pipeline_resolve_accounts` | 15,000 each | Read-only, and called for every account resolution |
| `pipeline_init_market` | 120,000 | Creates two vaults and reads both mints' extensions |
| `pipeline_seed_liquidity` | 150,000 | Creates the market state and two vaults and takes from two escrows, inside a launchpad's own instruction, which needs compute too |
| `pipeline_check_seed` | 15,000 | Read-only, and called inside every launch into the tax AMM |
| `seed` | 80,000 | Two transfers in |
| `distribute` | 90,000 | One transfer or burn, and creating the recipient's token account when it is missing |
| `set_taxes`, `set_recipients`, `renounce_tax_authority` | 20,000 each | They only write the market state |

### Invariants

For the bar's stateful fuzzing layer, beyond its shared three:

1. Each vault holds at least the market's real reserve of its mint, plus everything owed when it is the tax-side vault; donations only ever add to the surplus.
2. A swap never lowers the product of the effective reserves, never pays out more of a side than its real reserve, and never changes the virtual reserve.
3. Every tax is split exactly: the suite share, the tax recipients' parts and the burn add up to the tax, and `tax_collected` always equals what has been paid out or burned plus what is still owed.
4. No rate, in force or pending, ever leaves its range or passes `MAX_TAX_BPS`, the rates in force never change within a slot (only a pending change reaching its slot changes them), and nothing fixed at creation ever changes: the mints, the tax side, the ranges, the seeder and the virtual reserve.
5. After the seed, only router swaps change the real reserves, and only router swaps ever change the counters; `distribute` moves at most what its slot is owed.
6. The counters never fall.
7. Once the tax authority has renounced, or on a market created without one, the rates and the tax recipients never change.

How the fuzzer checks them, built by [Tax AMM: invariant fuzzing across every instruction](https://github.com/imDev2023/testing-pipeline/issues/65) on 2026-11-12 (`programs/tax-amm/tests/fuzz.rs`, the harness in `programs/tax-amm/tests/common/fuzz/`):

- Value is conserved: every token the test wrote into accounts is still held by a known account (the wallets, the vaults, Pipeline's fee accounts and a launchpad's escrows), but for what the burn slot was owed each time it was burned, and each mint's supply fell by exactly those burns.
- Every holder can exit: every wallet's whole holding of either mint, Pipeline's fee on top, quotes, or is refused for a reason this file gives, as dust (`ZeroOutput`) or because the curve would pay out more than the output side's real reserve (`InsufficientLiquidity`); the second happens only on a market with a virtual reserve, whose virtual side is priced but never paid out, and then the largest sale the real reserve covers must quote unless it is itself dust (hardening finding H036, signed off).
  Every sequence ends with every wallet the test holds the keys of selling all it holds, one after another, and each such sale settles unless this file refuses it.
- Invariant 1 is checked exactly: each vault holds its real reserve, everything owed if it is the tax-side vault, and every donation to it, no more and no less.
- Besides the ten, every step must do exactly what this file says: pass or fail with the error it names, and a swap must quote this file's price and leave the market state exactly as its formulas do (`programs/tax-amm/tests/common/model.rs`); and every instruction a step runs must stay under its compute ceiling.

### Maths proofs

The properties the pricing, tax and split maths satisfy for every input, and the tool that establishes each, are listed in [`docs/security/tax-amm/maths-properties.md`](../security/tax-amm/maths-properties.md), chosen with Book of Knowledge as the bar's "Test layers" 2 asks.
Kani proves what it can in `src/pricing.rs`, `src/split.rs` and `src/params.rs`, Z3 proves the division and rounding claims for every input in `proofs/pricing_z3.py`, and Proptest checks every property on at least 10,000 cases in `tests/maths.rs` (the mint walk, against Token-2022's own state code, in `tests/mint_rules.rs`).

### `pipeline-check` warns

- None is accepted on a seeded market: the tests and the devnet demo require zero Fail and zero Warn, with `exact_out_refund` skipped because exact-out is refused by design.
- A market that is created but not yet seeded refuses every quote, which `pipeline-check` reports as a `quotes` warn; that is the state between two instructions of one creation transaction, never a demo market's.
- A market with a virtual reserve is checked with explicit amounts, as "Virtual reserve" says.

### Canary checks

The bar asks our strategies to pass Canary checks on devnet: no fail on any market, with every warn named here (`docs/spec/pipescope-canary.md`, "Outcomes").

- `cost`, and `exit_queue`, which shares its bands: a warn whenever the buy tax, the sell tax and the Pipeline fee on both legs take the ordinary trade's round-trip return under 95%, which is whenever the two taxes together pass about 4.5%.
  That is the market's stated tax, shown in its panel, and not a hidden cost.
  The tax alone can never make it a fail: with both taxes at `MAX_TAX_BPS` the round trip still returns about 80%.
- `token_authorities`: a warn while a mint of the market keeps an authority that could act on holders, such as a launcher's mint authority or USDC's freeze authority; that is a fact about the mint, which the tax AMM allows and Aviary shows.
- `custom_instructions` notes `seed`, `distribute`, `set_taxes`, `set_recipients` and `renounce_tax_authority`; Canary lists them and does not call them, so a tax authority changing rates inside its range is not exercised.
- On the home market of a contained token, the containment hook's own warns apply as well (`docs/spec/containment-hook.md`, "Canary checks").
- On a market with a virtual reserve only (`TAX-63`, owner, 2026-11-24):
  - `conformance`: a warn when `pipeline-check`'s `quotes` sizes its large sale from the vault's balance, past what the real reserve can pay out, which the program refuses (`InsufficientLiquidity`); the virtual side is priced but never paid out ("Virtual reserve"), and the tests and the release gate check such markets with explicit amounts, while Canary runs `pipeline-check` at its default sizes on every market.
  - `outside_supply`: a warn when supply held outside the pool could be sold into the real quote buyers paid in, the finding "Locked for good" accepts (H036, H086).
  - Seen on 2026-11-24 on the ten single-sided tax markets on devnet, all launched by the containment hook's tickets, by [Tax AMM in Aviary: the launch form and the tax panel](https://github.com/imDev2023/testing-pipeline/issues/75), which found no fail on any of the tax AMM's 15 markets.
- No other check may warn or fail on a tax market we create.

### Build tickets

Cut by [Cut the containment hook and tax AMM build tickets](https://github.com/imDev2023/testing-pipeline/issues/23) on 2026-11-10, labelled `build`, one session each, in run order:

1. [Tax AMM: Pipeline's strategy template in our repo, with CI and a local demo run](https://github.com/imDev2023/testing-pipeline/issues/58): the on-chain workspace, the pins, the fixtures, CI, the review skills and the demo script, with the template's own pricing.
2. [Tax AMM: create a tax market](https://github.com/imDev2023/testing-pipeline/issues/59): the market state and its pinned offsets, the creation parameters and their rules, the mint rules and the metadata's `init`.
3. [Tax AMM: seed a market and trade it with buy and sell tax](https://github.com/imDev2023/testing-pipeline/issues/60): `seed`, the pricing with both taxes, the virtual reserve, credited input, the tax booked per slot, and the counters.
4. [Tax AMM: pay the tax out with distribute](https://github.com/imDev2023/testing-pipeline/issues/61): `distribute` for tax recipients, the suite share and the burn.
5. [Tax AMM: the tax authority](https://github.com/imDev2023/testing-pipeline/issues/62): `set_taxes`, `set_recipients` and `renounce_tax_authority`.
6. [Tax AMM: seeding from another program](https://github.com/imDev2023/testing-pipeline/issues/63): `pipeline_seed_liquidity`, with a stand-in launchpad.
7. [Tax AMM: proofs of the pricing, tax and split maths](https://github.com/imDev2023/testing-pipeline/issues/64): the property list chosen with Book of Knowledge, proven with Kani, Z3 and Proptest.
8. [Tax AMM: invariant fuzzing across every instruction](https://github.com/imDev2023/testing-pipeline/issues/65): the stateful fuzzer and its ten invariants, and every compute ceiling asserted.
9. [Tax AMM: deploy on devnet, register with Pipeline and create a demo market](https://github.com/imDev2023/testing-pipeline/issues/66): the first devnet deploy, with everything in "Done means" shown on devnet.
10. [Tax AMM: hardening ticket](https://github.com/imDev2023/testing-pipeline/issues/67): the hardening ticket, after the deploy.
11. [Tax AMM in Aviary: the launch form and the tax panel](https://github.com/imDev2023/testing-pipeline/issues/75): after the deploy and Aviary's own build tickets.

Tickets 4 to 7 can run side by side once ticket 3 has merged.
Tickets 1 to 8 are verified by LiteSVM tests through the real router copied from devnet and by the demo script on a local validator; ticket 9 is the first to touch devnet.
The buy wall AMM and the containment hook start from what ticket 1 sets up.

### Done means

- LiteSVM tests through the real router cover: the tax maths both ways at 0, typical and maximum rates; the cap and the ranges; the tax authority's three actions and every refusal by anyone else; renounced markets; the split and its rounding; `distribute` for each slot, including a frozen recipient account not blocking others and burning; the virtual reserve and its real-reserve limit; refusal of exact-out, of bypass and of every refused mint extension; donations not credited; and the counters.
- `pipeline-check` passes every check on a seeded market (with `exact_out_refund` skipped), both in the tests and against devnet.
- The invariants above under the bar's fuzzing layer, the compute ceilings under its limits layer, and proofs of the pricing, tax and split maths under its maths layer.
- On devnet: the program deployed and registered with the router's `register_strategy`, its metadata and conformance report published, and one market created, seeded, traded both ways through the router, and paid out with `distribute`.
- Whatever else `docs/spec/README.md` requires of our on-chain programs.

## Not measured yet

- The compute cost of each instruction not built yet.
  The ceilings above are set from what Pipeline's constant-product example costs at `5ad130d` (a quote of about 4,900 units and a whole router swap of about 35,500, `docs/toolchain.md`), with room for a larger market state and for Token-2022.
  The build measures each instruction against them, and a ceiling changes only by a PR to this file.
  Measured on 2026-11-12 by [Tax AMM: create a tax market](https://github.com/imDev2023/testing-pipeline/issues/59), on mints without a transfer hook: `pipeline_init_market` 37,909 units on SPL Token mints and 37,345 on Token-2022 mints, `pipeline_market_info` 4,249 inside `create_market` and 2,531 called directly, `pipeline_resolve_accounts` 4,484.
- Measured on 2026-11-12 by [Tax AMM: seed a market and trade it](https://github.com/imDev2023/testing-pipeline/issues/60), on mints without a transfer hook: `pipeline_quote` 5,429 to 5,439 units, `pipeline_swap` 14,110 to 14,163 on SPL Token mints and 15,804 to 15,857 on Token-2022 mints (a whole router swap 39,805 to 46,442), and `seed` 13,040 on SPL Token mints and 16,420 on Token-2022 mints.
  A swap of a mint with Pipeline's allow-all `test-hook` took 51,347 to 63,250 units in all, the hook called at depth 4 inside the tax AMM's transfer when the hooked mint is the output.
- Measured on 2026-11-12 by [Tax AMM: the tax authority](https://github.com/imDev2023/testing-pipeline/issues/62), on a market that has traded, the same on SPL Token and Token-2022 mints: `set_taxes` 5,043 units, `set_recipients` 5,587 from one recipient to four and 5,637 back to one (three emptied slots checked for owed tax), and `renounce_tax_authority` 5,005, each against its ceiling of 20,000.
- Measured on 2026-11-12 by [Tax AMM: seeding from another program](https://github.com/imDev2023/testing-pipeline/issues/63), called by the stand-in launchpad on mints without a transfer hook: `pipeline_seed_liquidity` 45,845 to 51,845 units on SPL Token mints and 48,677 to 51,677 on Token-2022 mints over six LiteSVM runs, and 41,357 and 51,597 on SPL Token mints in two local demo runs.
  The cost moves in steps of 1,500 units, one `create_program_address` try each, with how long the PDA bump searches take for each run's fresh addresses.
- Measured on 2026-11-12 by [Tax AMM: pay the tax out with distribute](https://github.com/imDev2023/testing-pipeline/issues/61), on mints without a transfer hook: `distribute` 30,307 units paying a tax recipient into a token account it creates and 30,298 for the suite share on SPL Token mints, 34,945 and 39,436 on Token-2022 mints; 13,351 (SPL Token) and 15,161 (Token-2022) into a token account that exists; and 12,659 (SPL Token) and 16,913 (Token-2022) burning.
- Measured on 2026-11-12 by [Tax AMM: invariant fuzzing across every instruction](https://github.com/imDev2023/testing-pipeline/issues/65), the most each instruction took over 1,000 fuzzed sequences of up to 50 steps on markets of every shape without a hooked mint (SPL Token, Token-2022 and native SOL mints, one to four recipients, with and without a virtual reserve, created by the router or by the stand-in launchpad), with `distribute`'s bump search beyond the slot wallet's first bump left out as "Compute ceilings" says: `pipeline_quote` 5,820 units, `pipeline_swap` 16,371, `pipeline_market_info` 4,438, `pipeline_resolve_accounts` 6,256, `pipeline_init_market` 58,161, `pipeline_seed_liquidity` 63,701, `seed` 16,505, `distribute` 34,943, `set_taxes` 5,047, `set_recipients` 5,645 and `renounce_tax_authority` 5,003, each under half its ceiling.
  `pipeline_init_market` and `pipeline_seed_liquidity` reach above the earlier measurements through their own bump searches, for the vaults, the vault authority and a seeded market's state, which their ceilings leave room for; before the bump search was left out, `distribute` reached 84,443 units on a Token-2022 payout that created the recipient's account.
- Measured on 2026-12-16 by [Tax AMM: answer pipeline_check_seed](https://github.com/imDev2023/testing-pipeline/issues/409) (`programs/tax-amm/tests/compute.rs`), on accepted requests with four tax recipients: `pipeline_check_seed` 3,039 units on SPL Token mints, 3,069 on Token-2022 mints, 3,050 on a Token-2022 mint and its native SOL, and 4,916 on a mint whose hook is cleared against USDC.
