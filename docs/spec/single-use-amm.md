# Single-use AMMs

Specified by [Single-use AMMs: a generator and the offering page](https://github.com/imDev2023/testing-pipeline/issues/317) on 2026-12-08, after the owner released the map's "Not yet specified" items on 2026-12-06 ("Build all four now"), against Pipeline commit `b1e6b6b` (Release 0.4.0).
No client has appeared, so this file specifies what lets the first one start in a day: an offering with stated terms, a template and a generator that make a new strategy from a named rule set, and one example made by the generator, on devnet.
Every answer here is a default chosen by the session from the principles of the other spec files, recorded in [`docs/decisions.md`](../decisions.md) as `SINGLE-01` onwards, and MetalLegBob may change any of them.
The shared engineering and security bar is in [`README.md`](README.md); this file adds only what is particular to single-use AMMs.
Terms are as in `GLOSSARY.md`: single-use AMM, rule set, generator.

## What a single-use AMM is

- A strategy designed for one client protocol's or game's token design, built by us for that client (`SINGLE-01`).
- Each one is its own program, with its own address, metadata and Pipeline registration, so one client's rules and upgrades never touch another client's markets.
- Each starts from our single-use template with a named rule set, made by the generator, and is then changed by us for what the client asked; the generator gives a working, tested, registered strategy on the first day, and the client's own rules are the work after it.
- It is an ordinary Pipeline strategy: traded only through the router, listed in Aviary like anyone's, checked by Canary like anyone's, with no badge.

## The offering

What a client is offered, stated as defaults (`SINGLE-02` to `SINGLE-06`).
No price is published: a price is the owner's to set, and until then the offering page says terms are agreed per client (`SINGLE-17`).

### What we build

- A strategy program for the client's token design, from the template and the rule set nearest to it, changed to the client's rules.
- Its tests at the bar's layers: LiteSVM through the real router, maths proofs, stateful invariant fuzzing, `pipeline-check` with no fail or warn, compute ceilings.
- Its `pipeline-strategy-metadata/1` metadata, Anchor IDL and TypeScript client, and a demo script.
- A devnet deployment from a verified build, its registration with Pipeline's router and a demo market, with `pipeline-check` and Canary run on it.
- Its card in Aviary, and its forms through Aviary's custom-action forms, so it needs no website of its own ([`README.md`](README.md), "Our products live inside Aviary").

### What the client gets

- The program's source in this repository under Apache-2.0 ([ADR 0002](../adr/0002-on-chain-source-public-under-apache-2.md)), so the client can read, build and verify everything that is deployed.
- The devnet deployment, its registration, the demo market and every record of them in `deployments/`.
- On mainnet, once Pipeline's router is there: the upgrade authority handed to a timelocked multisig the client chooses, and our help freezing the program once Pipeline's router is frozen or timelocked (`SINGLE-05`).
  We never hold a client's private keys, and Aviary never holds a trader's.

### How it is reviewed

- The full engineering and security bar applies, as it does to our own products, including a hardening ticket with Stronghold of Security and Book of Knowledge before its first devnet deploy (`SINGLE-04`).
- Our reviews are internal and are never presented as audits, in metadata or anywhere else; an external audit before mainnet is recommended, and is the client's choice and cost.
- Canary checks the demo market on devnet; a fail blocks the delivery, and every warn is named and explained in the client's spec file.

### How to ask

- The offering page names one contact: the builder's X account, from the same brand module as Aviary's "Built by" band (`BUILT_BY`, `PIPESCOPE-265`), so it changes in one place (`SINGLE-06`).
- The page asks a client for what the first day needs: the token or game, the rule set nearest to it, what the market should refuse and when, and who should hold the upgrade authority on mainnet.

## Rule sets

A rule set is a named starting design: the pricing and the rules a single-use AMM begins with (`SINGLE-07`).
The template holds three; a client's program starts from one and is changed from there.

| Rule set | Pricing | Rules | For |
| --- | --- | --- | --- |
| `fixed-price-sale` | Fixed price, both ways | Buys open at `opens_at`; the sale closes at `closes_at`, after which anyone may settle | A token sale where every buyer can take their money back at the sale price until the sale closes |
| `time-gated` | Constant product | Buys open at `opens_at`; buys close at `buys_close_at`, or never when it is 0 | A launch that opens at a set time for everyone at once |
| `allowlisted` | Constant product | Until `public_at` only wallets on the market's list may buy; a `public_at` of 0 keeps the list for good | A launch for a known list of wallets first, or a market only they may buy in |

### What every rule set shares

- **Rules gate buys, never exits** (`SINGLE-08`).
  A buy is a trade whose output is the market's token, the mint at `token_index`; a sale is the other way.
  No rule refuses a sale, so a holder can always sell into the market.
  The one exception is the fixed-price sale's close, which is its stated end: from `closes_at` the sale refuses both ways and anyone may settle it.
- **Two mints, a market state from a fresh keypair** (`SINGLE-21`).
  A market trades two mints; its state is a fresh keypair the creator signs with, as the tax AMM's is, so nobody can occupy a market's address first.
  Its vaults are token accounts at the program's PDAs `["vault", market_state, mint]`, owned by the market's vault authority, the PDA `["authority", market_state]`, as the tax AMM's are.
  They are not associated token accounts of the vault authority, which Pipeline's metadata standard cannot describe (an `ata:` source cannot nest a `pda:` one), so no front end could create such a market from the metadata alone (changed 2026-12-08 by [#336](https://github.com/imDev2023/testing-pipeline/issues/336)).
- **Seeded once by its seeder, then locked** (`SINGLE-09`).
  `InitParams` names the seeder, and only the seeder can call `seed`, once, with the SHA-256 of the market's terms (its two mints and its creation parameters, Borsh-encoded in order), which `seed` checks against the market as stored, as the tax AMM's seed does (hardening finding H019), so nobody can lure a seeder into funding a look-alike market.
  Nobody can withdraw liquidity afterwards; only the fixed-price sale's `settle` moves anything out, and only to the addresses its creation parameters named.
  The seed is the token's whole supply on every rule set (`SINGLE-26`): after it the token vault must hold every unit of the mint, whose mint authority the seed has just required to be gone, so every token outside the market was bought from it, and no supply kept back can be sold into the locked liquidity, which on a constant-product market could otherwise take a large share of its money side (49.7% of it for supply outside equal to the seed, 90.8% for ten times the seed, at a 1% fee; hardening finding H030).
  A vault's balance is what is compared, so tokens donated to the vault before the seed neither block it nor enter the market; a client who wants a treasury share outside the market gets a program changed for it.
  A seed is refused once the market's buys can never open again, which would lock the seed with no buyer ever able to come: since buys open a second after the seed, from the second before a time-gated market's `buys_close_at` and before a fixed-price sale's `closes_at` (`SINGLE-27`, hardening finding H027).
- **Buys open a second after the seed** (`SINGLE-32`).
  `seed` records the cluster's Unix time in the market state as `seeded_at`, and on every rule set a buy, or a quote of one, is refused with `JustSeeded` until `SEED_BUY_DELAY_SECS` (one second, in `config.rs`) has passed since it; sales are never held back.
  Without it a seed landing after `opens_at` or `public_at`, or a listed seeder's, let the seeder put its own buy in the seed's own transaction, ahead of every buyer, who can see the market only once it is seeded (hardening finding H026).
  What remains is a race, not a guarantee: the clock is a slot's Unix time in whole seconds, so a seed landing in the last slot of its second leaves the first buyable second one slot away, about 400 ms, and the seeder, who knows when its seed lands, can have its own buy signed and sent for that slot while others are still reacting to the seed.
  That is the opening-slot contest every market has (the time-gated market's last bullet, hardening finding H066), with the seeder well placed in it; a longer `SEED_BUY_DELAY_SECS` narrows its head start.
- **The market records its reserves.**
  Tokens sent straight to a vault are a donation that never moves the price, as in Pipeline's template.
- **Mint rules** (`SINGLE-18`). Both mints pass the shared mint extension allowlist (`programs/mint-rules`), as the tax AMM's do, and neither may carry a transfer hook that is not cleared for good (no program and no authority), since a hook could refuse sales while buys still land.
  At the seed, every mint outside the quote mints (`QUOTE_MINTS` in `config.rs`: both native SOL mints and the cluster's USDC, as the tax AMM's) must have no mint authority and no freeze authority, so its issuer can neither mint into the market and sell its locked liquidity away nor freeze a vault; a creator may revoke both between creating a market and seeding it.
  The seed also refuses a frozen vault, which a freeze authority could have frozen before it was revoked and nobody could ever thaw (hardening finding H035).
- **The token is never a quote mint** (`SINGLE-29`).
  Creation refuses a market whose `token_index` names one of the `QUOTE_MINTS`: the rules would then gate trades of the money everyone holds rather than of the token launched, so that selling the real token became the gated "buy" (hardening finding H007), and a fixed-price sale of SOL or USDC could never be seeded whole.
- **Exact-in only.** Exact-out is refused (`supports_exact_out` is false), as in our other strategies, and so is a trade that would pay out nothing, which would otherwise keep the trader's whole input.
- **No fee mint declared** (`BAR-44`), so Pipeline's router takes its fee by its own rule.
- **Bypass refused** ([ADR 0001](../adr/0001-our-strategies-refuse-bypass.md)): `pipeline_swap` accepts only the market's router signer.
- **No admin instruction.** Nobody can change a market's parameters after creation through the program; the allowlisted market's list authority can only add and remove wallets, which only gates buys.
  The seeder, the proceeds owner and the list authority are fixed at creation, in the terms the seeder signs, and can never be handed to another key (hardening finding H043).
  The program's upgrade authority is the exception: until the program is frozen it can deploy code that signs for every vault, so a market's terms bind only as long as the program does ([Upgrades and freezing](#upgrades-and-freezing), `SINGLE-05`, hardening finding H032).

### Creation parameters

Every market's `InitParams`, Borsh-encoded in this order; bounds are build-time constants in the program's `config.rs` (`SINGLE-14` to `SINGLE-16`).

| Rule set | Parameter | Type | Rule |
| --- | --- | --- | --- |
| all | `seeder` | Pubkey | The only signer `seed` accepts |
| all | `token_index` | u8 | 0 or 1: the mint the rules gate buying, never one of the quote mints (`SINGLE-29`) |
| `time-gated`, `allowlisted` | `fee_bps` | u16 | The market's own fee on every trade's input, kept in the market (it deepens the locked liquidity); at most `MAX_FEE_BPS`, 100 (1%) |
| `time-gated` | `opens_at` | i64 | Unix time buys open; at most `MAX_OPEN_DELAY_SECS` (90 days) after creation |
| `time-gated` | `buys_close_at` | i64 | 0 for never, else after `opens_at` and more than a second after creation, so buys do open after a seed in the creation's own second (`SINGLE-27`, `SINGLE-32`) |
| `fixed-price-sale` | `price_money` | u64 | With `price_tokens`, the price: `price_money` money units buy `price_tokens` token units; both above 0 |
| `fixed-price-sale` | `price_tokens` | u64 | See above |
| `fixed-price-sale` | `opens_at` | i64 | Unix time buys open; at most `MAX_OPEN_DELAY_SECS` after creation |
| `fixed-price-sale` | `closes_at` | i64 | After `opens_at`, more than a second after creation, and at most `MAX_SALE_SECS` (90 days) after creation |
| `fixed-price-sale` | `proceeds_owner` | Pubkey | The wallet `settle` pays the money vault to, into its associated token account |
| `allowlisted` | `list_authority` | Pubkey | The key that adds wallets to the list and removes them |
| `allowlisted` | `public_at` | i64 | 0 for listed wallets only, for good; else the Unix time anyone may buy from, at most `MAX_PUBLIC_DELAY_SECS` (90 days) after creation (`SINGLE-31`) |

### The fixed-price sale

A refundable sale (`SINGLE-22`).

- Pricing: a buy of `m` money units pays out `floor(m * price_tokens / price_money)` token units; a sale of `t` token units pays out `floor(t * price_money / price_tokens)` money units; a trade the vault cannot fill in full is refused.
  Rounding is always down, so a round trip never returns more than went in.
- A trade is charged only what its output costs at the sale price, rounding up: a buy `ceil(out * price_money / price_tokens)` money units and a sale `ceil(out * price_tokens / price_money)` token units, and the swap refunds the rest of its input (`SINGLE-28`).
  Without that, a buy kept the part of its input that bought no whole token unit, up to half of it on a token of 0 decimals priced at 1 SOL, and no sale back could return it (hardening finding H023).
- The seed is the token's whole supply, as every rule set's is (`SINGLE-26`), and the tokens for sale only: the money side starts at 0, and the money a buyer pays stays in the market until a sale takes it back or `settle` pays it out.
- A sale seeded late can leave short windows: one seeded two seconds before `closes_at`, the latest the seed is accepted, has one second to buy in and the same second to sell back; the windows are never empty (properties G4 and G5), and the seeder chooses how short they are.
- So until `closes_at` every holder of the token can sell back at the sale price, less only Pipeline's fee on both legs and at most one unit of rounding: a refundable sale.
  Every token outside the market was bought from it, so the money the sale holds always covers them all at the sale price, `money * price_tokens >= paid_out * price_money` (property P6 in [`docs/security/single-use-amm/maths-properties.md`](../security/single-use-amm/maths-properties.md)).
  Before the hardening the seed could be part of the supply, and a holder of tokens from anywhere else (the seeder's own supply beyond the seed, an airdrop, a second sale of the same token) could sell them into the money vault and leave a buyer's sale back refused: found by the invariant fuzzer in [#336](https://github.com/imDev2023/testing-pipeline/issues/336) on 2026-12-08 and closed by [the template's hardening](https://github.com/imDev2023/testing-pipeline/issues/337) (finding H001).
- The refund is the market's alone: a front end's integrator fee, which the router lets a front end add to a swap and the trader signs, is charged outside the market, on top of Pipeline's fee, and no sale back returns it (hardening finding H080); Aviary's own fee is one such fee.
- Nothing limits how much one wallet buys.
  A wallet can buy the sale's whole supply as soon as buys open, so every later buyer is refused for the rest of the sale, and hold a free put at the sale price: it can sell everything back before `closes_at`, and its only certain cost is Pipeline's fee both ways, about 0.5% of what it bought (hardening finding H036).
  The program cannot tell one buyer from many wallets, so a cap per wallet would not hold; a client who wants a sell-back fee or another limit gets a program changed for it.
- From `closes_at` the sale refuses both ways, and anyone may call `settle(mint_index)`, which pays that mint's vault, its whole balance, to its owner's associated token account, the money vault to `proceeds_owner` and the token vault to the seeder, and marks the market settled for good; `settled` says a first settle ran, not that both vaults were paid, which their balances say.
  Each mint is settled on its own and as often as anyone likes, so a payout account that refuses one mint (frozen by the mint's issuer, or one whose owner requires memos on incoming transfers) holds back only that mint, never the other (`SINGLE-30`, hardening findings H008 and H009); settling both is two instructions, which a front end sends in one transaction.
  It creates the owner's account when it is missing, at the caller's expense, so nothing has to be prepared first (`SINGLE-23`); its accounts are indexed by mint, as the vaults are, each mint's owner beside its payout account, and every one is checked whichever mint is paid.

### The time-gated market

- Pricing: constant product with the market's fee kept in the pool, as Pipeline's template prices it (`out_given_in`), rounding down.
- Before `opens_at` buys are refused; sales are not, so whoever already holds the token can always sell.
- From `buys_close_at`, when it is not 0, buys are refused again and sales stay open.
- Creation refuses a `buys_close_at` at or before a second after the creation time, whose buys would never open after a seed in the creation's own second (`SINGLE-27`, `SINGLE-32`, hardening finding H028).
- The opening is a common time, not a share for each buyer: the first block at or after `opens_at`, or at the first second the seed's buy delay allows, is the whole contest, and whoever lands the first buy there trades at the opening price.
  That is the design, the same for the fixed-price sale's `opens_at` and the allowlisted market's `public_at`, and the program does nothing to spread the first buys out (hardening finding H066).

### The allowlisted market

How the list is read is `SINGLE-19`.

- Pricing as the time-gated market's.
- `allow(wallet)` and `disallow(wallet)`, signed by the list authority, create and close the wallet's list entry, the PDA `["listed", market_state, wallet]`, whose rent the authority pays and gets back.
- Until `public_at` (for good when it is 0) a buy needs the trader's entry: `pipeline_resolve_accounts` lists it after the output vault and the vault authority when the request names a trader, and `pipeline_quote` and `pipeline_swap` refuse a buy without it.
  An anonymous quote of a buy (no trader) is refused while the list holds, which is what that market does; Pipeline's documentation lets a quote read `trade.trader`, and the swap checks the wallet the router passes as the trader.
- Removing a wallet stops its buys and never its sales.
- The list binds the wallet that signs the swap, which the router passes as the trader, not where the tokens go or whose money pays: a listed wallet can buy for anyone, and the token moves freely once bought, so the list says who may buy from the market, never who may hold the token (`SINGLE-19`, hardening finding H031).
- The list authority can never be handed to another key; with a `public_at` of 0 and the authority's key lost, the list stays as it is for good (hardening finding H043).

## The generator

`node scripts/single-use-amm.mts` makes and checks single-use AMMs from the template in `templates/single-use-amm/` (`SINGLE-10`, `SINGLE-11`).

- `new <name> --rules <rule set>` makes `programs/<name>/`: it creates the program's keypair in `~/.config/testing-pipeline/devnet/<name>.json` (never in the repo, as Pipeline's `new-strategy.sh` keeps keys out of a project), copies the template with only the chosen rule set's code, sets the crate name and program id, writes `single-use.json` (the rule set, the address and the public name), adds the program to the workspace's members, formats it, links its scripts into the pnpm workspace, builds its Anchor IDL (`scripts/build-idl.sh`, anchor-cli 1.2) and generates its TypeScript client from the IDL (`scripts/codama.ts`), and builds and tests it.
- `check` makes every program that has a `single-use.json` again from the template, in a scratch folder, and fails on any difference, so an example never drifts from the template that makes it, and fails when no program has one; CI runs it beside the generator's own tests (`scripts/single-use-amm.test.mts`).
  Only files git does not ignore are rendered and compared, so a review's working files beside the template (`.audit/`, `.bok/`) never reach a program (hardening finding H029).
  A public name must be 1 to 64 printable ASCII characters without quotes, backslashes, dollar signs or backticks, so it can never end a string or start a line of code in a file it is written into (hardening finding H075).
  The IDL and the client are the only files it leaves out, since they are built from the program rather than rendered: it checks they exist, and the program's own checks hold them to it, its `tests/idl.rs` and the `codama.ts --check` in its `pnpm typecheck`.
- `update` makes every such program again in place, after a change to the template, and builds each one's IDL and client again (`--no-build` leaves them, for a change that cannot touch them).
- `ship <name>`, from a clean checkout of `main`, runs every devnet step for a program the generator made (`SINGLE-33`):
  `scripts/deploy-devnet.sh <name>`, whose pre-deploy check, the template's `scripts/pre-deploy.sh`, runs every test of the program on the very bytes the verified build made before anything is sent, then deploys them and checks the hash and the upgrade authority into `deployments/devnet.json`;
  the program's demo, which registers the strategy signed by the upgrade authority and walks its demo market, a buy and a sale through the router among the steps;
  `pipeline-check --url devnet --market <demo market> --fail-on-warn`, its report kept as `conformance/devnet.json` beside the program;
  and Canary on the demo market, from Canary's own container image, which may show no fail and only the warns this file's [Canary checks](#canary-checks) names (`SINGLE-34`).
  It records the run in `deployments/devnet-demo-<name>.json` and prints the two merges that follow, as for every program of ours (`docs/toolchain.md`, "Deploy to devnet"): the record, then the metadata pinned to the deploy and its report by the template's `scripts/publish.ts pin`, after which the demo's `--register-only` points the router at it and `publish.ts verify` checks everything published.
  `check` leaves the conformance report out, as a record of a deploy, and holds a pinned `metadata.json` to the template in every field the pin leaves alone.
  `--url <local validator>` rehearses every step on a local validator, its records in a folder of its own.
  `--resume` goes on from the demo after a run that stopped once its deploy was recorded, while the cluster serves exactly the recorded bytes.
- A client's program, once changed from the template, drops its `single-use.json` in the same PR, and from then on is ours to keep like any other program.
- The template is copied from Pipeline's Apache-2.0 strategy template (`templates/strategy` at `b1e6b6b`), the only Pipeline code it carries, and owned here.

### The examples

- One example of each rule set is made by the generator and committed (`SINGLE-12`), each named "Aviary Single-use AMM" with its rule set in brackets (`SINGLE-20`): `programs/single-use-fixed-price-sale`, `programs/single-use-time-gated` and `programs/single-use-allowlisted`.
  Each is an ordinary workspace member, so CI builds, lints and tests all three on every change to the template, and `check` holds each to the template.
- The time-gated example is the one deployed on devnet and registered with the router, with a demo market whose buys open a minute after it is created and never close.
  It went to devnet on 2026-12-10 by `ship` ([#338](https://github.com/imDev2023/testing-pipeline/issues/338)), with demo market `3TNXT3XY8AQhUmqvrV7dDQgWtFFMB7nkmWx89LGa4BW1`, recorded in `deployments/devnet.json` and `deployments/devnet-demo-single-use-time-gated.json`.
  It is the rule set whose markets every Canary check can trade once open; the other two are tested here and not deployed until a client asks for one.

## In Aviary

- **The offering page**, `/single-use`, says what a single-use AMM is, what the generator gives, what is checked, the terms above and how to ask, with the decisions it rests on by ID and an invitation to change any (`SINGLE-13`).
  It is linked from every page's footer and from the strategy guide, and its words live in one content module.
- **The card**: each single-use AMM gets a card in Aviary's strategy cards (`strategyCards.ts`) and an entry in its strategy guide when it is registered, since Aviary lists every registered strategy, written from its rule set, which its `single-use.json` names.
- Its forms are Aviary's custom-action forms from its metadata: `seed`, and the rule set's own actions (`settle`, or `allow` and `disallow`).

## Upgrades and freezing

- On devnet every single-use AMM is upgradeable under the project's upgrade authority, like our other programs (bar, "Upgrade authority").
- On mainnet the upgrade authority goes to a timelocked multisig the client names, which holds it until Pipeline's router is frozen or timelocked; only then is the program frozen (`SINGLE-05`).
  Until the freeze, whoever holds the authority can deploy code that signs for every vault, so the timelock is what gives a market's holders time to leave before a change lands (hardening finding H032).
  A frozen program compiles in the router's address and interface as they are at the freeze, and every exit of a time-gated or allowlisted market is a router swap, so a program frozen while the router can still change would leave its markets' exits to the router's upgrade authority for good (hardening finding H033).
- Before the freeze the program is registered with the router and its metadata pointed at its final URI, since neither can change once it is frozen (hardening finding H072), and its `QUOTE_MINTS` name mainnet USDC in place of devnet's (hardening finding H073); [`docs/mainnet.md`](../mainnet.md) lists both.

## Building it

### Where its policy values live

- Each program's bounds (`MAX_FEE_BPS`, `MAX_OPEN_DELAY_SECS`, `MAX_SALE_SECS`, `MAX_PUBLIC_DELAY_SECS`), its seed's buy delay (`SEED_BUY_DELAY_SECS`) and its `security.txt` live in its own `src/config.rs`, build-time constants, and the template's `config.rs` holds the defaults every new program starts with.
- Each market's rules are its creation parameters, above.
- The offering's words live in Aviary's content module for the page.

### Compute ceilings

Asserted per instruction by each example's `tests/compute.rs`, on markets of SPL Token mints, of Token-2022 mints and of one of each, with the token at either index; `tests/common/ceilings.rs` holds the table once, and the test fails while the two disagree.
A cost is what the program's own invocation consumes, its token program calls included.
`settle` includes creating a payout account, whose address search costs 1,500 units for each bump tried after the first, three times over (the program derives the address once and the associated token program twice); its ceiling leaves room for that.

| Instruction | Ceiling (CU) | Why |
| --- | --- | --- |
| `pipeline_quote` | 20,000 | Integrators and Canary quote constantly |
| `pipeline_swap` | 40,000 | With the router's share on top, a swap stays far under the 200,000 at which `pipeline-check`'s `compute` check warns |
| `pipeline_market_info` | 10,000 | Read-only |
| `pipeline_resolve_accounts` | 15,000 | Read-only, and on an allowlisted market derives the trader's list entry |
| `pipeline_init_market` | 100,000 | Creates two vaults and reads both mints' extensions |
| `seed` | 40,000 | Two transfers in and a hash of the terms |
| `settle` | 160,000 | A transfer out, and creating a missing payout account |
| `allow` | 25,000 | Creates a list entry |
| `disallow` | 25,000 | Closes a list entry |

Measured on 2026-12-08 by [#336](https://github.com/imDev2023/testing-pipeline/issues/336), again after [the hardening](https://github.com/imDev2023/testing-pipeline/issues/337) the same day and once more on 2026-12-09 after buys were made to wait a second after the seed, the most each instruction took over those six market shapes in any of those runs: `pipeline_init_market` 45,951 units (time-gated), `pipeline_market_info` 4,015, `pipeline_resolve_accounts` 5,960, `pipeline_quote` 5,404, `pipeline_swap` 13,088, `seed` 15,249, `settle` 46,346 for one mint (creating the proceeds owner's account), `allow` 14,587 and `disallow` 11,783, each under its ceiling; `allow` and `disallow` vary by about 1,500 units for each bump the list entry's address search tries, which is why `allow` measured 10,087 before.

### Invariants

Beyond the bar's three (value conserved, every holder can exit, every quote equals its swap):

- A buy is refused exactly when its rule set's rule says so at the market's clock, and a sale never is, before a fixed-price sale closes.
- A market's recorded reserves never exceed its vaults' balances.
- A fixed-price sale's round trip never returns more than went in, its money always covers at the sale price every token it has paid out, and settle pays exactly the settled vault's balance to its named owner and leaves the other vault as it was.

### `pipeline-check` warns

None accepted.
The conformance tests run on markets whose buys are open; an allowlisted market is checked after its `public_at`, because `pipeline-check`'s own traders are on no list.

### Canary checks

- A market whose buys have not opened, or whose list still holds, refuses Canary's buys; Canary passes the market as readable and records its trading checks as not run, with the strategy's error.
- On a `time-gated` market `exit_launch_clock` warns, and is the one warn ship accepts on the demo market (`SINGLE-34`): its round trips at the market's creation time and 10 seconds after are refused by the rule, `BuysNotOpen`, since the demo market's buys open a minute after creation, while a round trip at the time of the run returns what every other exit check measures.
- On a `fixed-price-sale` market the waits past `closes_at`, in `exit_hold` and `exit_late`, are refusals, from the rule, and warn at most.
- A bullet here explains a warn only on the markets of the rule set it names in backticks, and only when it says the check warns: ship accepts a warn on a demo market only from such a bullet (`SINGLE-34`).
- `authority_acts` is not run on a time-gated market: the one instruction a wallet the market names can call, `seed`, takes the 32-byte hash of the market's terms, which Canary cannot choose, so it records the check as not run with that reason.
- Every other check passes on the time-gated demo market, or is not run because the market has nothing for it (`contained_mint` with no hooked mint, `custom_instructions` when the run is given no instruction list), as the rehearsal on a local validator showed on 2026-12-10.

### Build tickets

The first slice, in [#317](https://github.com/imDev2023/testing-pipeline/issues/317): this spec and its decisions, the template, the generator and the three examples with their LiteSVM tests and `pipeline-check`.
The rest is cut as `build` tickets, the first three in run order, each blocked by the one before:

1. [The template's proofs, invariant fuzzer, compute ceilings, metadata, IDL, client and demo script](https://github.com/imDev2023/testing-pipeline/issues/336), with a local demo run.
2. [Hardening of the template](https://github.com/imDev2023/testing-pipeline/issues/337): Stronghold of Security and Book of Knowledge, with the fixes made into the examples.
3. [The time-gated example on devnet from one command, with Canary passing](https://github.com/imDev2023/testing-pipeline/issues/338): deploy, register, demo market, `pipeline-check` and Canary, recorded in `deployments/`, with the example's card and guide entry in Aviary.
4. [Aviary: the single-use AMM offering page](https://github.com/imDev2023/testing-pipeline/issues/339), live on the hosted devnet deployment; it needs none of the others.
