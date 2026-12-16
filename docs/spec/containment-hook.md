# Containment hook

Decided in [Containment hook policy](https://github.com/imDev2023/testing-pipeline/issues/18) on 2026-11-10 with the owner, building on the findings of [How the containment hook works with the router and unlocks](https://github.com/imDev2023/testing-pipeline/issues/10) ([findings](https://github.com/imDev2023/testing-pipeline/blob/research/containment-hook-mechanics/research/containment-hook-mechanics.md)) and on the tax AMM's rules in `docs/spec/tax-amm.md`.
Pipeline facts are from its repo at commit `5ad130d` (the router's `Market` account and seeds are unchanged since `a2d5bfb`, where the research read them).
[Cut the containment hook and tax AMM build tickets](https://github.com/imDev2023/testing-pipeline/issues/23) cut the build tickets from this file, `docs/spec/tax-amm.md` and `docs/spec/README.md` on 2026-11-10, and added to "Building it" the order of the build, where its policy values live, the framework and the Canary warns, with the owner's decision on how Canary reports a refused transfer.
MetalLegBob is not building this product himself, so it stays in scope ([Record MetalLegBob's answers to the follow-up DM](https://github.com/imDev2023/testing-pipeline/issues/27)).
[Containment hook: buy wall markets as home markets](https://github.com/imDev2023/testing-pipeline/issues/316) added buy wall AMM markets as home markets on 2026-12-09, after the owner released the map's last items on 2026-12-06 ("Home markets on the buy wall AMM", [ADR 0009](../adr/0009-buy-wall-fees-count-toward-the-unlock-goal.md)).

## What it is

- One Token-2022 transfer hook program, deployed once, that serves every contained token.
- While a token is contained, every transfer of it must go into or come out of its one home market; everything else is refused.
- Once its home market has collected the unlock goal in tax, or its unlock deadline passes, anyone can unlock it: the hook removes itself and the token becomes an ordinary Token-2022 token, tradable everywhere.
- It answers MetalLegBob's ask for a hook that keeps a young token in one pool until a goal is reached, so third-party LPs cannot vamp it, and then nulls itself.
- Every home market is a tax AMM market whose tax side is the quote mint, or a buy wall AMM market (see "Home markets on the buy wall AMM"), on devnet only.

## Lifecycle

1. The launcher creates the mint with the transfer hook pointing at this program and the token's unlock PDA as hook authority, and mints the supply (minting never calls the hook).
2. The launcher creates the home market on the tax AMM or the buy wall AMM, binds it and seeds it (see "Launch in v1").
3. While contained, the token trades only in its home market, and its tax builds up there.
4. Once the unlock is due, anyone calls `unlock`.
5. After the unlock, Token-2022 no longer calls any hook for this mint.

Until `bind`, the hook refuses every transfer, so no liquidity can go in before the rules are fixed.
A mint whose hook is this program and is never bound can therefore never move, and has no deadline to free it; the launch script binds at once, and a mint whose mint authority is a multisig cannot bind (`HOOK-44`; hardening finding H050 of [#74](https://github.com/imDev2023/testing-pipeline/issues/74), signed off).

## Accounts

All are PDAs of the containment hook program, one set per contained mint.

| Account | Seeds | Holds |
| --- | --- | --- |
| Config | `["config", mint]` | The mint, the home market (the router's `Market` address), its market state, the token's vault in it, its fee account, the quote mint, the unlock goal, the unlock deadline, when it was bound, when it was unlocked (or never), bumps |
| Validation account | `["extra-account-metas", mint]` (the standard transfer hook interface seed) | One extra account for Token-2022 to pass on every transfer: the config, read-only |
| Unlock PDA | `["unlock", mint]` | No data; it is the mint's transfer hook authority and signs the unlock |

The config is never closed, so it stays as the record of the token's containment after the unlock.

## Binding (`bind`)

- Signed by the mint's mint authority, which is how the hook knows the caller is the launcher; nobody else can bind a mint, so binding cannot be front-run.
  A mint authority that is a Token-2022 multisig is refused (`MintAuthorityIsMultisig`, `HOOK-44`): `bind` checks one signer, and a multisig account's address can sign only through the keypair it was created at, which would bind without the multisig's other signers; a launcher binds first and may move the authority afterwards.
  The check refuses any signer whose account Token-2022 owns, which only a multisig, a mint or a token account created at a keypair can be, none of them a launcher's own key.
- Creates the config and the validation account; it fails if the config already exists, which makes binding write-once.
- No instruction changes the config afterwards: not the launcher, not us.
- Arguments: the unlock goal (greater than zero, in quote-mint base units, a `u64`) and the unlock deadline (a Unix timestamp strictly later than the binding's clock and at most the longest deadline after it, `MAX_UNLOCK_DEADLINE_SECS` in "Where its policy values live"; a deadline exactly that far away is allowed).
- Paid for by a payer that may be the mint authority or any other signer, so a launcher whose mint authority holds no SOL can still bind.

### Checks on the mint

- Owned by Token-2022.
- Its transfer hook program is this program, and its transfer hook authority is its unlock PDA.
- Its only extensions are on an allowlist: transfer hook, metadata pointer, token metadata, group pointer, group member pointer, token group and token group member (the tax AMM's own mint allowlist, none of which gives power over anyone's balance).
  Every other extension is refused, including permanent delegate (it can move or burn anyone's tokens), confidential transfer (the hook would see `u64::MAX` instead of the amount), default account state (accounts that start frozen), transfer fee (Token-2022 withdraws withheld fees without calling the hook, an escape route), pausable, and any extension Token-2022 adds later.
- Its freeze authority is unset, because freezing the home market's vault would trap every holder with nowhere else to sell; this is stricter than the tax AMM, which allows freeze authorities.
- The mint authority must still be set when the mint is bound, since `bind` needs its signature, and must be revoked before the home market's seed: the tax AMM's seed refuses any mint but a quote mint that keeps a mint authority or a freeze authority (`docs/spec/tax-amm.md`, "Mint rules"; hardening finding H008 of the tax AMM, [#67](https://github.com/imDev2023/testing-pipeline/issues/67)), so a launcher can never mint into its home market.

### Checks on the home market

- The `Market` account is owned by Pipeline's router and sits at its PDA `["market", strategy, market_state]`.
- The router records the `Market` as created by one of the two keys that sign `bind`, the mint authority or the payer (`MarketNotCreatedByBinder`, `HOOK-66`): anyone may create a market for any mint, naming the launcher as its seeder and themselves as its recipients, and binding such a decoy would be for good (hardening finding C010 of [#374](https://github.com/imDev2023/testing-pipeline/issues/374)).
- Its strategy is the tax AMM or the buy wall AMM, whose program ids are fixed in the hook at build time (`HOOK-57`).
- One of its two mints is the contained mint; the other is the quote mint.
- The market state passed in is the one the `Market` records, owned by the `Market`'s strategy, at a market state version the hook reads, and its goal counter is counted in the quote mint: a tax market's tax side is the quote mint's index, and a buy wall market counts its fees in wrapped SOL, its second mint, always the quote (see "Home markets on the buy wall AMM" for what the hook reads there).
- Its goal counter, a tax market's tax collected or a buy wall market's fees collected, is zero, so the unlock goal counts only what the market collected under containment, from the binding on; a market that already traded, under another hook or none, is refused with `MarketAlreadyCollected` (hardening finding H020 of [#74](https://github.com/imDev2023/testing-pipeline/issues/74), `HOOK-42`).
  A launch binds before its seed, when nothing can have traded, so this refuses only a market that traded before its token was pointed at this hook.
  It reads the tax counter only, so a market that traded at a 0% tax before `bind` passes it; under the tax AMM's mint rules no market can trade a mint whose hook is not this one or cleared, and a cleared hook can never be set again, so that needs the launcher's own market on an older tax AMM (hardening finding R2-04 of [#74](https://github.com/imDev2023/testing-pipeline/issues/74)).
- Its quote mint, the market's other mint, has no live transfer hook, any program's, this one's included (a hook cleared for good passes), and no mint or freeze authority unless it is on the tax AMM's quote list (`QUOTE_MINTS`, both native SOL mints and the cluster's USDC; the tax AMM's own rule, `mint_levers::check_authorities`, so the list has one place): a quote whose issuer could refuse or freeze the payouts would stop every sell and trap every holder until the deadline (`QuoteMintHooked`, `QuoteMintHasAuthority`, `HOOK-52`; hardening findings H014, H030 and H051 of [#74](https://github.com/imDev2023/testing-pipeline/issues/74), answer 3a).
  This is defence in depth behind the tax AMM's own creation and seed rules (`docs/spec/tax-amm.md`, "Mint rules"), kept in the hook because the hook is frozen and the tax AMM may change; USDC's issuer keeps its freeze authority, a trust disclosed like any USDC market's.
  The hook compiles in the tax AMM's quote list and its rule from the tax AMM's crate, so a change to either changes the hook's bytes and reaches devnet only through the hook's own release gate, and never after the hook is frozen (hardening finding R2-08).
- `bind` reads the token's vault from `Market.vaults` and derives the fee account (the Token-2022 associated token account of the router PDA `["fees", market]` for the contained mint), rather than taking either from the caller.
  The fee account need not exist at binding: anyone may create it with the router's permissionless `init_fee_account`, and until it exists a sell that pays Pipeline's fee in the token fails and is repaired by creating it; the launch script creates both fee accounts with the market, before `bind` (hardening finding H097 of [#74](https://github.com/imDev2023/testing-pipeline/issues/74)).

One home market per token: several would split the liquidity that containment exists to concentrate, and summing tax in different quote mints would need a price on chain.

## The allow rule

The hook's `Execute` fails closed: it refuses the transfer unless all of these hold.

- The validation account and the config are present and at their PDAs for this mint, and the mint is the one Token-2022 is transferring.
  Token-2022 already passes both at their derived addresses; the hook checks them again, behind one helper, so that no identity check it makes rests on the caller (`HOOK-45`).
- The source token account has Token-2022's `transferring` flag set, so a direct call of `Execute` reads as no transfer; nothing relies on what such a call returns, since `Execute` writes nothing, and an account of a multisig's length is never read as a token account (hardening finding H034 of [#74](https://github.com/imDev2023/testing-pipeline/issues/74)).
- The source or the destination is one of the two allowed accounts: the home market's vault for the token, or the market's fee account for the token.
- A destination other than those two is a Token-2022 account of the mint whose owner can never change: it carries the immutable owner extension, as every associated token account of Token-2022 does (`DestinationOwnerCanChange`, `HOOK-47`, hardening finding H001 of [#74](https://github.com/imDev2023/testing-pipeline/issues/74)).
  Token-2022 lets an account's owner hand the whole account to another wallet with `SetAuthority(AccountOwner)`, which moves no tokens and so calls no hook; without this rule a buy could deliver into an account made by hand without the extension, which could then change hands with no tax paid and nothing counted toward the goal.
  Sources are not checked: an owner change moves no tokens, so a rule on sources could not see it, and tokens already in such an account can still be sold into the home market.

It makes no CPI: on a direct buy it runs at the fourth of the five call levels the runtime allows (router, strategy, Token-2022, hook), so a program that wraps the router puts it at the fifth, and a CPI of its own would leave no room for that wrapper (hardening finding H046 of [#74](https://github.com/imDev2023/testing-pipeline/issues/74); the deeper calls of SIMD-0268 are not active on devnet).
The allowed sets are the same for sources and destinations, and neither allowed account is controlled by a wallet: the vault is moved only by the tax AMM and the fee account only by the router's `sweep_fees`.

### What this allows

- Buys and sells through the router (sells pass on the destination, buys on the source).
- The Pipeline fee on sells, paid in the token into the fee account when the home market is quoted in a mint other than wrapped SOL.
  Since Pipeline 0.3 a market quoted in wrapped SOL has wrapped SOL as its fee mint (`BAR-44`), so a sell pays Pipeline's fee in SOL out of what it brought back, the token never moves into its fee account, and the hook runs once on a sell instead of twice.
- `sweep_fees`, which moves the fee account to Pipeline's treasury (it passes on the source, so the treasury needs no entry).
- The tax AMM's one-time `seed` into the vault.
- The tax AMM's `distribute`, which pays tax out of the vault; with the tax side on the quote mint it never moves the contained token anyway.
- On a buy wall home market, its one-time `seed` into the vault; its `stake` and `stream_rewards`, which would move the token into its stake vault, are refused until the unlock, and `pay_rewards` pays no wallet, since a buy wall home market's reward share goes to its own stake pool (see "What moves while contained").
- A transfer from an account to itself, which Token-2022 completes before it calls any hook, moving nothing, with or without the hook accounts (found by [Containment hook: invariant fuzzing of contained tokens](https://github.com/imDev2023/testing-pipeline/issues/71); `spl-token-2022` returns early on a self-transfer).

Bypass needs no rule: the tax AMM refuses it, so every trade in the home market goes through the router, pays Pipeline's fee and counts in the market's counters.

### What this refuses

- Every wallet-to-wallet transfer, including between a holder's own wallets and to a CEX deposit address; a holder who wants to move the token sells it and buys again.
- Funding a second market for the token anywhere, on Pipeline or elsewhere, and paying out of one.
- Any integrator fee on a sell, because the router pays it in the token into the integrator's own account, which is not allowed.
  Integrators must pass a zero integrator fee on sells of a contained token (at zero the router makes no transfer); buys pay their integrator fee in the quote mint as usual.
  An integrator fee account that is the home vault or the fee account itself passes, but paying either is a donation, to the market's reserve or to Pipeline's treasury (hardening finding H045 of [#74](https://github.com/imDev2023/testing-pipeline/issues/74)).
- A buy into an account whose owner can change, such as a keypair account made without the immutable owner extension or another market's vault.

A buy may deliver the token to anyone's account whose owner can never change, since the router does not check who owns the output account; that account can then only sell into the home market, so it is a gift, not an escape.
Another market's vault is refused as a destination, since a strategy creates its vaults without the extension; and that market could neither pay the token out nor take it in from anyone anyway (shown in `tests/second_market.rs`).

### What the hook cannot see

Containment polices token movements, not who controls a key; these remain, disclosed and signed off by the owner on 2026-11-23 (`HOOK-48`, answers 2a and 8a on [#74](https://github.com/imDev2023/testing-pipeline/issues/74); `docs/security/containment-hook/sign-offs.md`).

- **Programs and smart wallets as holders** (H003): the immutable owner extension fixes an account's owner key, not who controls that key, so a Squads vault or a program's account changes hands with no transfer, and a wrapper program can hold the token and issue receipts that trade elsewhere.
  Every unit in such a structure came in by a taxed buy and leaves only by a taxed sell; only claims on it trade elsewhere, behind a trusted wrapper.
  Refusing destinations whose owner is not an ordinary key was weighed and not taken, since it would refuse smart-wallet users, DAO and program treasuries.
- **Balances the owner rule cannot reach** (H002): supply minted into an account made by hand (minting calls no hook) and balances bought into one before the rule existed can still change owner; devnet held none when the rule was deployed.
- **Burning and minting** (H090): neither calls a transfer hook, so a holder may burn its own contained tokens and a live mint authority may mint; neither moves a balance to another holder, and a seeded home market's mint has no mint authority (`docs/spec/tax-amm.md`, "Mint rules").
- **The fee account** (H012): tokens sent into the fee account reach the account of the router's treasury owner by `sweep_fees`; the router admin is trusted, and that account can only sell back into the home market.
- **A market that names the home vault as its own** (H013): the router records whatever vaults a strategy declares, so a market on another strategy can name the home vault or the fee account as its own vault; a sell into it passes the hook, the tokens land in the home vault or the fee account, and that market pays out of its own reserve, an untaxed exit it funds at a loss.

## Unlock (`unlock`)

- Permissionless: it takes no signer of its own, so anyone can send it and pays only the transaction fee.
- Due when either holds:
  - the home market's goal counter, read from the market state recorded at binding (its address checked, and its strategy the program that owns it: the tax AMM's `tax_collected` or the buy wall AMM's `fees_collected`), is at least the unlock goal;
  - the clock's Unix timestamp is at or past the unlock deadline.
- Past the deadline the unlock does not need the market state: one that can no longer be read as its strategy's, after an upgrade changed it or the account was closed, counts as the goal not reached, and the deadline still unlocks, since it exists for a home market that stopped working (see "Unlock deadline").
  A market state of a version other than those the hook reads counts the same way, so a later strategy build that kept the account's size but moved what the hook reads can never be misread as a goal reached; a tax AMM or buy wall AMM build that changes its version fails the hook's own build until the hook is reviewed against it (hardening finding H009 of [#74](https://github.com/imDev2023/testing-pipeline/issues/74), `HOOK-43`, `HOOK-59`).
  Before the deadline such a market state is refused (`NotAHomeMarketState`), and its address is always checked against the one recorded at binding.
- Signed by the unlock PDA, it calls Token-2022's `TransferHookInstruction::Update` with no program id, then `SetAuthority(TransferHookProgramId, None)`, and records the unlock time in the config.
- Both fields must be cleared: Meteora's DAMM v2 and DLMM accept a mint with the transfer hook extension permissionlessly only when the hook program and the hook authority are both unset.
  A mint that also carries any of the group extensions (group pointer, group member pointer, token group, token group member) still needs Meteora's approval for a permissionless DAMM v2 pool after its unlock, so for such a mint "tradable everywhere" is "tradable everywhere that accepts it", and Aviary warns on it (`HOOK-11`, answer 6a on [#74](https://github.com/imDev2023/testing-pipeline/issues/74); hardening finding H062).
- It logs whether the goal or the deadline made it due (the goal when both hold), for Aviary's panel and indexers.
- A second call fails: the config already records the unlock (`AlreadyUnlocked`), and the hook authority that would have to sign is gone.

There is no keeper job for the unlock in v1.
Nothing breaks while an unlock waits, since sells into the home market keep working, and whoever wants out or wants the token trading elsewhere can press Aviary's Unlock button.

### After the unlock

- Token-2022 skips the hook; the mint keeps a transfer hook extension with both fields unset, as graduated Meteora DBC mints do.
- Integrators stop passing hook accounts; stale ones are ignored.
- The deprecated `Transfer` instruction without a mint still fails for this mint, as for any mint with the extension; wallets and routers use `transfer_checked`.

## Unlock goal

- What the home market collected from traders, in quote-mint base units (lamports when the quote mint is wrapped SOL), counted by its strategy and changed only by router swaps, buys and sells alike: on a tax AMM market its tax collected, the `tax_collected` counter; on a buy wall AMM market its fees collected, the `fees_collected` counter (see "Home markets on the buy wall AMM", `HOOK-58`).
- Why the home market's strategy counts it and not the hook: [ADR 0006](../adr/0006-unlock-goal-counted-by-the-home-market.md); why a buy wall market's fees count: [ADR 0009](../adr/0009-buy-wall-fees-count-toward-the-unlock-goal.md).
- The rest of this section is about tax AMM home markets; what forcing the unlock costs on a buy wall home market is in "Home markets on the buy wall AMM".
- Set by the launcher at binding and never changed.
- Why tax collected rather than volume:
  - A tax authority may lower its market's taxes to the bottom of a range fixed at creation, which may be 0, and the tax AMM has no LP fee; at a 0% tax, faking volume would cost only Pipeline's 0.25%, so a vamp could wait for a low-tax window and force a permanent unlock cheaply.
  - Counting tax collected, forcing an early unlock always costs a third party the whole goal in tax, whatever the rate; at 0% the goal stops moving and the deadline unlocks the token.
  - It measures what containment protects: the token's tax income, until it has earned a set amount.
- The only party who can reach the goal cheaply is whoever receives the tax (they pay Pipeline's fee and the suite share and get the rest back), and they would be undoing their own protection.
  The goal therefore binds the launcher only against third parties (`HOOK-49`, answer 4a on [#74](https://github.com/imDev2023/testing-pipeline/issues/74); hardening findings H023 and H024).
  A tax authority that makes itself the sole recipient reaches a goal for `cost / goal = 1 - 0.9a + f(2 - t)/t`, with `a` its share of the creator's part, `t = 1 - (1 - b)(1 - s)` the round trip's tax at buy tax `b` and sell tax `s`, and `f` Pipeline's 0.25%, taken in SOL on a market quoted in wrapped SOL; the pool's depth drops out, since a round trip returns the pool to where it started.

  | Buy and sell tax | Sole recipient | A recipient of half | An outsider |
  | --- | --- | --- | --- |
  | 10% and 10% | 12.38% | 57.38% | 102.38% |
  | 8% and 9% (the launch range's top) | 12.82% | - | 102.82% |
  | 3% and 5% (the launch default) | 16.12% | 61.12% | 106.12% |
  | 1% and 1% | 34.88% | 79.88% | 124.88% |

  On a quote other than wrapped SOL, Pipeline's fee on a sell is taken in the token, which makes it cheaper (11.43% at 10% and 10%).
  It fits one transaction with borrowed capital (one round trip of about 527 SOL for a 100 SOL goal, or 8 to 11 round trips from working capital), so the unlock can come with no warning; Aviary's panel says who receives the tax and whether its authority is live (see "In Aviary").
- No minimum age: the deadline already bounds how long containment lasts, and the goal is the launcher's commitment.

## Unlock deadline

- Required at binding, at most the longest deadline after it (`MAX_UNLOCK_DEADLINE_SECS` in "Where its policy values live"); once it passes, the unlock is due even if the goal was never met.
- A contained token is a honeypot by construction if its home market stops working, for example after a bad tax AMM upgrade or a router upgrade that changes the fee account's derivation; the deadline caps how long holders can be stuck.
- It also frees a token whose home market never opens: only the market's seeder can seed it, and holders of tokens minted before then can move them only into the vault until the deadline, so Aviary's panel says when a bound home market is not open yet (hardening finding C012 of [#374](https://github.com/imDev2023/testing-pipeline/issues/374)).

## Hook accounts callers must pass

- Every transfer of a contained token needs the same tail: the hook program, the validation account and the config, read-only.
- Sells put it in the router's `input_hook_accounts`; buys put it after the strategy's own accounts; `sweep_fees` takes it as remaining accounts; the tax AMM's `seed` takes it after its own accounts.
- A holder whose account has Token-2022's CPI Guard on cannot sell through the router until it turns the guard off, since the router moves the token by a CPI; an account that requires memos is refused as a seller the same way; both are the holder's own settings, which Aviary names when a sell fails for either (hardening finding H069 of [#74](https://github.com/imDev2023/testing-pipeline/issues/74)).
- Neither Pipeline client resolves hook accounts, and Pipeline's hosted API refuses to build swaps whose input mint has a transfer hook (`docs/API.md` at `5ad130d`), so Aviary, our scripts and anyone sweeping fees resolve them from the validation account and build those transactions with the SDK; a call that leaves them out is refused.

## Launch in v1

- A devnet CLI script in this repo launches a contained token.
  - Create the mint with only allowed extensions and no freeze authority, with the hook and its authority set as in "Lifecycle", and mint the supply.
  - Then the tax AMM's market creation (`docs/spec/tax-amm.md`, "Creating a market") with `bind` and the mint authority's revocation inserted before the seed: the router's `create_market` with the tax side on the quote mint, `init_fee_account` for each mint, `bind` with the goal and deadline given as required flags (no defaults), `SetAuthority(MintTokens, None)`, then the tax AMM's `seed` with the hash of the market's terms (`docs/spec/tax-amm.md`, "The seed").
- `bind` belongs in the same transaction as the market's creation, but may go in a later one with the seed if the transaction is too large: nothing can move the token before `bind`, the market is closed to swaps until its seed, and only the seeder can seed.
  Measured by [Containment hook: bind a token to its home market](https://github.com/imDev2023/testing-pipeline/issues/68) on 2026-11-12: it does not fit (see "Measured"), so the script sends `bind` in the next transaction, before the seed, and measures it again on every run.
  It does not create an address lookup table to make it fit, since the table would cost a transaction of its own and a slot's wait before it can be used.
- Revoking the mint authority is required before the seed, and must come after `bind`, which needs the mint authority's signature, or the token can never be bound and never transfer.
- Graduating a contained token from a launchpad through `pipeline_seed_liquidity` is not supported in v1, because the seed would move tokens before the `Market` account that `bind` reads exists.
  It would also leave `bind` at the mercy of whoever registers the graduated market first: the router's `register_existing_market` records its first caller as the market's creator, and `bind` binds only a market the launcher's own keys created (`HOOK-66`; round 2 finding R2-05 of [#374](https://github.com/imDev2023/testing-pipeline/issues/374)).
- Aviary v1 does not make new tokens (`docs/spec/pipescope.md`), so the script is the only way to launch a contained token on a tax AMM home market; since [#376](https://github.com/imDev2023/testing-pipeline/issues/376) Aviary's buy wall create form contains a mint the launcher made, on a buy wall home market (see "In Aviary").
  The tax AMM's launch form in Aviary refuses a mint whose transfer hook is ours, since its seed would fail for a token not yet bound and a bound token already has its home market.

## Home markets on the buy wall AMM

Specified and built by [Containment hook: buy wall markets as home markets](https://github.com/imDev2023/testing-pipeline/issues/316) on 2026-12-09 ([ADR 0009](../adr/0009-buy-wall-fees-count-toward-the-unlock-goal.md)); every choice is a default MetalLegBob may change.
A buy wall AMM market (`docs/spec/pool4-for-solana.md`) can be a contained token's home market: the token is its first mint, wrapped SOL its quote, and "The allow rule" applies to it unchanged.

### What the hook reads

- The buy wall market state recorded at binding, its `fees_collected`: a u128 at byte 261, every fee the market's swaps took, in lamports of wrapped SOL, the designer share, the suite share and the market's part alike (`HOOK-58`).
- Only `pipeline_swap` calls signed by the router's market signer change it, since the buy wall AMM refuses bypass ([ADR 0001](../adr/0001-our-strategies-refuse-bypass.md)), and each adds its swap's whole fee, at a rate fixed at creation and never below 0.25% (`docs/spec/pool4-for-solana.md`, "Counters" and "The fee").
- The hook reads it through the buy wall AMM's own zero-copy `MarketState`, taken from that program's crate, never through a copy of its layout; a Kani proof shows that the value read is the 16 bytes at the spec's frozen offset of a whole market state and that nothing else is ever read as one (`programs/containment-hook/src/buy_wall_market.rs`).
- Fees rather than the market's SOL volume: on one market the fee is a fixed rate of each trade, `r` of a buy's SOL in and `r / (1 - r)` of a sell's SOL out, since the fee never changes, but the fees give the goal one meaning on both strategies, what traders paid the market in its quote mint, and make the cost of forcing the unlock read straight off the fee.

### How it knows the market is a real buy wall market

`bind` refuses the market unless all of these hold (`HOOK-57`):

- The `Market` is owned by Pipeline's router, at its PDA `["market", strategy, market_state]`, and its strategy is the buy wall AMM, whose program id the hook takes from the buy wall AMM's crate (`BUY_WALL_AMM_PROGRAM_ID` in "Where its policy values live").
- The market state is the one the `Market` records, owned by the buy wall AMM, exactly 1,024 bytes long, starting with `BWMARKET` and at a layout version the hook reads: 1, a router-created market's; version 2, a market a launchpad seeded (`POOL4-77`), is never a home market, since the buy wall AMM refuses to seed a contained token so (`POOL4-75`), and reads as unreadable.
- Its two mints are the contained mint and wrapped SOL, so the fees are counted in the quote mint; wrapped SOL passes the quote mint's checks in "Checks on the home market", being on the quote list with no hook.
- The market state's own market signer, token mint, wrapped SOL mint and token vault are the `Market`'s address, its two mints and the vault it records for the contained mint (`WrongMarketState`), so the binding never rests on the router's copy of them alone, as the freeze gate checks too (hardening finding C015 of [#374](https://github.com/imDev2023/testing-pipeline/issues/374)).
- The `Market` was created by the mint authority or the payer of `bind`, as for any home market (`HOOK-66`).
- Its reward share is 0, or its rewards recipient is its own stake pool (`RewardShareNotStaked`, `HOOK-71`; see "What moves while contained").
- Its fees collected are zero.
- The vault and the fee account are the `Market`'s and the router's, read and derived as for any home market.

`unlock` knows a buy wall home market by the program that owns the market state recorded at binding, which only that program can write, so the config, whose layout is frozen (`HOOK-46`), needs no new field.

### The buy wall AMM's side

- Its seed admits a token whose transfer hook is the containment hook with the mint's unlock PDA as its authority, by the tax AMM's own rule (`tax_amm::mint_levers::check_transfer_hook`, so the rule and the hook's address are written once), and still refuses every other live hook ([`POOL4-48`](../decisions.md#pool4-48-a-transfer-hook-at-the-seed)).
- It does not check the binding itself: until `bind` the mint has no validation account and Token-2022 refuses every transfer of it, and once bound the hook refuses the seed's transfer into any vault but its home market's, so a contained token can be seeded only into its own home market.
- A launchpad's graduation through `pipeline_seed_liquidity` fails for a contained token for the reason "Launch in v1" gives: the `Market` is registered only after the seed.
- Nothing else in the buy wall AMM changes: every action that moves the token already forwards the hook accounts after its own.

### What moves while contained

On a buy wall home market, as `programs/containment-hook/tests/buy_wall_home.rs` shows through the real router, the token moves:

- in buys and sells through the router, and in the seed into the vault;
- never into its fee account, since Pipeline's fee on a market quoted in wrapped SOL is taken in SOL both ways, so a sell runs the hook once, into the vault;
- out of existence when `settle` burns retired tokens, which calls no hook.

The reward share waits for the unlock too (`HOOK-71`): `bind` refuses a buy wall market whose reward share is above 0 unless its rewards recipient is the market's own stake pool (`RewardShareNotStaked`), so while the token is contained `pay_rewards` is refused (`RewardsAreStaked`) and the share is kept as `rewards_owed`, and the pool can never hand the role on, since a handover needs the recipient's signature.
Otherwise a wallet holding the rewards role would be paid the reward share of the trim a wash after an idle day creates, and could sell it into the curve and the wall that trim funded, forcing the unlock below the goal: at the create form's defaults the rewards recipient paid 95.88% of the goal, and both roles in one wallet 55.76%, against the 124.88% and 84.88% of "What forcing the unlock costs", and at the extreme creation parameters the rewards recipient profited (hardening finding C001 of [#374](https://github.com/imDev2023/testing-pipeline/issues/374), answer 1a of 2026-12-10).
It also kept the reward share from leaving the vault with no trade by a handover of the role (C013).

Staking waits for the unlock (`HOOK-60`):

- `stake` is refused with `TransferRefused`: the stake vault is neither allowed account, and a stake may come from an account its staker is only a delegate of and go back to the staker's own by `unstake`, a move between two wallets with no trade.
- `stream_rewards` is refused with `DestinationOwnerCanChange`: the stake vault is a token account the buy wall AMM creates without the immutable owner extension, so a market with a reward share keeps it as `rewards_owed` until the unlock, when the stream carries it on.
  Nobody can have staked by then, so the stake pool is empty at the unlock, the whole backlog streams over the stream's week from the first stake after it, and the first stakers share it at `backlog / 604,800` a second until others join: whoever stakes first after the unlock, in the unlock's own transaction say, earns `lead / 604,800` of the backlog for a lead of `lead` seconds (0.099% for 10 minutes, 14.29% for a day), whatever the backlog and the market (C002 of [#374](https://github.com/imDev2023/testing-pipeline/issues/374)); Aviary offers every holder the unlock and a stake in one transaction (see "In Aviary").
- `claim` and `unstake` have nothing to move, since nothing could be staked.

All of this follows from the allow rule, unchanged; adding the stake vault to the allowed accounts was weighed and not taken ([ADR 0009](../adr/0009-buy-wall-fees-count-toward-the-unlock-goal.md)).

### What forcing the unlock costs

A round trip that sends `V` lamports to the market and sells back what it bought pays the market's fee `r` on both legs and Pipeline's `f` (0.25%) on both legs, in SOL: on the buy on top of what it sends, on the sell out of what it brings back.
The curve returns everything else, since the sell trades on the liquidity the buy did; a trim, which thins the curve because the buy lowered the cap, comes after the sell is priced.
So it books `rV(2 - r)` of fees, and booking `G` of fees costs `G × (((1 + f) - (1 - f)(1 - r)^2) / (r(2 - r)) - 0.8a(1 - w))`, with `w` the market's wall split and `a` the trader's share of the fee recipient's part: 1 for the fee recipient, who gets its part back by `sweep_fees`, and 0 for anyone else (`HOOK-61`).
The designer and suite shares, a fifth of every fee, are never returned, and the wall's part stays in the market as bid depth below the price, where a washer spanning slots can take `place_wall`'s keeper tips on it, at most `0.8 × w × r` of the fees (2.4% at the most, C027 of [#374](https://github.com/imDev2023/testing-pipeline/issues/374)).

| Market fee | Fee recipient, no wall split | Fee recipient, half to the wall (the create form's default) | Anyone else |
| --- | --- | --- | --- |
| 3% (the highest) | 28.21% | 68.21% | 108.21% |
| 1% (the create form's default) | 44.88% | 84.88% | 124.88% |
| 0.25% (the lowest) | 119.88% | 159.88% | 199.88% |

- The cost is what a wash from the party's own capital costs; fees booked by sandwiching other traders' trades are paid by those traders and bounded by the slippage they allow (C030 of #374, as for a tax market's H065).
- The formula holds for fees large against a lamport: the split's rounding is worth at most 3 lamports a swap to the fee recipient, which a transaction's 5,000-lamport signature fee outweighs by orders of magnitude, so the table counts no transaction fees and its fee recipient's cells are what it pays counting them (C033 of #374).
- `tests/buy_wall_goal_cost.rs` measures each cell through the router in LiteSVM, washing a launch to its goal and sweeping the fee recipient's fees back, and the measurement matches the formula to the hundredth of a percent.
- Unlike a tax market's, a buy wall market's fee and split can never change after creation; the designer and suite shares are build-time constants of the buy wall AMM (`DESIGNER_SHARE_BPS`, `SUITE_SHARE_BPS`), which the hook's build pins at 10% each, so a buy wall build that changed them, and with them the fee recipient's cost for tokens already bound, fails the hook's build until this table and Aviary's panel are reviewed with it (hardening finding C007 of [#374](https://github.com/imDev2023/testing-pipeline/issues/374)); at the lowest fee even the fee recipient pays more than the goal.
- Whatever the shares and Pipeline's fee, a trader who holds neither recipient role pays at least the goal: a round trip books `rV(2 - r)` of fees and loses at least that much, since `(1 + f) - (1 - f)(1 - r)^2 >= r(2 - r)` for any `f >= 0`.
- As on a tax market, it fits one transaction with borrowed capital, so the unlock can come with no warning; Aviary's panel names the fee recipient and what forcing the unlock costs it and anyone else (see "In Aviary").

### The wall while contained

A contained token's holders have no other venue until the unlock, so two residuals of the buy wall AMM's own review weigh more on a buy wall home market; both are disclosed and accepted as Lows (answers 2a and 3a on [#374](https://github.com/imDev2023/testing-pipeline/issues/374), 2026-12-10):

- **Starving `place_wall`** (C018, the buy wall AMM's R2-03): `place_wall` is refused in a slot a swap ran in (`POOL4-50`), so anyone who swaps in every slot keeps the wall from being placed; in a sell-off into a wall placed only afterwards, sellers lost 1.72% to 25.27% of their proceeds in the review's models, while the griefer paid about 6,250 lamports a slot; no SOL leaves the market.
  The keeper runner sends `place_wall` with a priority fee and does not count landed `SwapThisSlot` refusals towards a market's daily cap ([#375](https://github.com/imDev2023/testing-pipeline/issues/375)).
- **The wall moved after a dip** (C019, the buy wall AMM's R2-02): its sign-off rested on dip-buying bots defending the market, which a contained token, with no second venue, lacks; the loss stays at 0.02% to 1.08% of later sellers' proceeds, about what the attacker loses.

### On an upgrade

- The buy wall AMM keeps every market state's layout for good and its release gate refuses a build that would strand a market (`docs/spec/pool4-for-solana.md`, "Market state"), so an upgrade keeps `fees_collected` where the hook reads it.
- A buy wall AMM build that deploys another layout version, changes a router-created market's or changes the reserve's length fails the hook's build until the hook is reviewed against it, and a market state at a version the hook does not read is refused at binding and left to the deadline at the unlock, as a tax market's is (`HOOK-59`).
  Version 2, a seeded market whose state holds its vaults, was reviewed so in [#410](https://github.com/imDev2023/testing-pipeline/issues/410): it never holds a contained token, and its two appended fields, which a router-created market leaves 0, change nothing the hook reads.
- The buy wall AMM never closes a market state; one that could no longer be read leaves the unlock to the deadline.
- The hook trusts both strategies' counters, so the hook, the tax AMM and the buy wall AMM are frozen together before mainnet (`HOOK-51`).

### Launch

- The launch script launches on a buy wall home market with `--home buy-wall` (since [#375](https://github.com/imDev2023/testing-pipeline/issues/375)): the mint and its supply as in "Launch in v1", then the router's `create_market` on the buy wall AMM with `init_fee_account` for both mints and `bind`, in one transaction when it fits (1,156 of 1,232 bytes measured on a local validator on 2026-12-10, so it does), then `SetAuthority(MintTokens, None)` and the buy wall AMM's `seed` with the hook accounts after its own in one transaction, so a refused seed reverts the revocation and the launcher can still mend the launch (finding C005 of [#374](https://github.com/imDev2023/testing-pipeline/issues/374)), then `open_staking`, which moves no token.
- The market's creation parameters are IMD's launch values, as Aviary's create form pre-fills them (1% fee, half of the market's part to the wall, a 15% reward share, a cap floor and a cap decay of 20%), with the launcher as fee recipient and seeder and the market's own stake pool as rewards recipient (`HOOK-71`); the seed is the whole supply against 0.2 SOL, which stays in the market for good; the launch's buy is 0.1 SOL and its sell all of it back but 100 tokens, which the refused transfer and stake need, since the inventory cap falls only as far as the curve's holdings, so tokens left outside the curve would hold back every trim, and with it `settle` and the reward share, until a day of decay credit had worked them off ([`HOOK-72`](../decisions.md#hook-72-the-launch-scripts-buy-wall-home)).
- It then shows the hook refusing a wallet-to-wallet transfer and a stake on chain, trades until `fees_collected` reaches the goal, and unlocks from a fresh wallet; `contained.ts trade --until-goal` trades a token already launched to its goal in full rounds, each round's sell trimming what the decay credit let its buy lower the cap by.

## In Aviary

`docs/spec/pipescope.md` has each product add its own panel to Aviary; this is the containment hook's, built with its build tickets.
The hook is not a strategy and has no strategy metadata, so its panel and its one action are built into Aviary rather than rendered from metadata.

- **Recognising a contained token**: its transfer hook program is ours, its hook authority is its unlock PDA, and its config exists.
- **Panel**, on the home market's page:
  - "Contained": the token can only be bought and sold in this market until it unlocks, and cannot be sent to another wallet;
  - the tax collected against the unlock goal, in the quote mint, as a number and a bar;
  - the unlock deadline, as a date and the time left;
  - who receives the home market's tax and the launcher's share of it, whether its tax authority is live, and any pending rate change, since a sole recipient can reach the goal for a fraction of it (see "Unlock goal", `HOOK-49`);
  - the supply held outside the pool, which its holder can sell into the real quote buyers paid in (`HOOK-50`);
  - a warning on weak terms, a goal or a deadline so small the containment means little (hardening finding H049);
  - that containment watches token movements, not who controls a key: a program or smart wallet holding the token can change hands without a transfer (`HOOK-48`);
  - for a mint with any of the group extensions, that after the unlock some venues may still not accept it (`HOOK-11`);
  - once unlocked: when, and whether by the goal or the deadline.
- **Unlock button**: shown to anyone once the unlock is due; it sends `unlock` from the connected wallet.
- **Trade box**: before a buy of a contained token, the same one-line rule as the panel.
- **Swaps**: Aviary resolves the hook accounts for every swap of a hooked token, ours included, and builds those swaps with the SDK, since Pipeline's hosted API refuses them.
- **Integrator fee**: nothing to add; Aviary charges its fee only when the trader pays in SOL or USDC, so sells of a contained token already carry none.
- The facts panel shows the mint's `transfer-hook` and `transfer-hook-authority` trust flags until the unlock clears them, so traders who hide hooked tokens by those flags also hide contained ones.

As built in [#76](https://github.com/imDev2023/testing-pipeline/issues/76) (`apps/terminal-api/src/products/containment/`, `apps/terminal-web/src/products/containment/`):

- **The read** (`HOOK-55`): `GET /v1/markets/{market}/containment` reads, at one slot, the Clock, the market's state and, for each mint, the mint and its config `["config", mint]`, and answers the tokens whose home market this is: contained, by the rule above, or unlocked, when the config records the unlock and both hook fields are cleared.
  A market on any strategy but the tax AMM is no home market, so it is answered from the Clock alone, and the market page asks only for tax AMM markets.
  For each token it gives the goal and the tax collected in the quote mint, the deadline and when it was bound, whether `unlock` would pass now and by which (the goal when both hold, as the hook decides), who receives the tax with the launcher's part (the market's creator), the tax authority and a pending change of rates, the supply outside the pool against the pool's real quote reserve, weak terms, and the mint's group extensions.
- **Which of the two unlocked it** (`HOOK-54`): from the chain when it can tell (an unlock before the deadline was by the goal; one past it with the goal still short now was by the deadline, since the tax collected only grows), and otherwise from the line the hook logs in the unlock's own transaction, found among the unlock PDA's transactions whose block time is the config's `unlocked_at`, the unlock block's own clock; anyone may name the PDA in a later transaction, so the search pages back past those and stops at the first older than the unlock (`CONTAINMENT.unlockSearch` in `apps/terminal-api/src/config.ts`).
- **Weak terms** (`HOOK-53`): a goal under a tenth of the home market's quote reserve, real and virtual, or a deadline under a week after the binding; `CONTAINMENT.weakTerms` in `apps/terminal-api/src/config.ts`.
- **The panel**: first on the home market's page, above the tax panel, and on no other page; read with the page and again every 30 seconds while a token is contained (`CONTAINMENT_REFRESH_MS` in the screens' config module), a second after the deadline passes, and after an unlock lands, every 2 seconds until its read shows the token unlocked (`CONTAINMENT_AFTER_UNLOCK`).
  A failed read keeps what the panel shows; a market whose reads failed before any showed it a home market shows no panel, as most tax markets are none.
- **The Unlock button**: shown, under a line saying the unlock is due and by which, only when `unlock` would pass at the slot read; `POST /v1/containment/unlock/prepare` builds `unlock` on the accounts the config records, refuses a mint that is not contained or is already unlocked, and simulates it for the wallet that sends it, a refusal named as the token's transfer hook's.
- **The facts after an unlock** (`HOOK-56`): when the read finds an unlocked token whose stored trust flags still name its hook, it reads the mint again before it answers (a failure of that read never fails the panel's, and the next read tries again), and whichever of the panel's reads first shows the token unlocked has the facts panel read again behind what it shows, so both flags go as soon as the panel has seen the unlock rather than at the hourly read of every mint.
- **The trade box**: before a buy of a contained token, the rule in one line above the button, plain and not on canary yellow, since it is Aviary's own reading and not Canary's notice; it follows the panel's latest read, so a page whose own read failed gains the rule once the panel's succeeds.
- **The launch form**: a mint whose transfer hook extension names this program is refused beneath its facts, saying why, and the launch cannot be simulated or signed.

On a buy wall home market (`HOOK-62`), specified by [#316](https://github.com/imDev2023/testing-pipeline/issues/316) and built by [Aviary: buy wall markets as home markets in the containment panel and the buy wall create form](https://github.com/imDev2023/testing-pipeline/issues/376):

- **The read** answers buy wall AMM markets as well as tax AMM markets, and the market page asks for it on both; for a buy wall home it gives the fees collected against the goal in SOL, the fee recipient with the market's fee and wall split, which nothing can change after creation, in place of the tax recipients, the tax authority and rate changes, and what forcing the unlock costs the fee recipient and anyone else at that fee and split, by the formula in "What forcing the unlock costs" (`HOOK-61`).
- **Weak terms** on a buy wall home market measure the goal against the pool's real SOL (`pool_sol`), since it has no virtual reserve, and the deadline as on a tax market (`HOOK-53`).
- **The supply outside the pool** is weighed against the pool's SOL, as against a tax market's real quote reserve (`HOOK-50`).
- **The panel** sits first on the home market's page, above the buy wall panel, with the Unlock button as on a tax market.
- **From the hardening of [#374](https://github.com/imDev2023/testing-pipeline/issues/374)**, also built by #376: weak terms measure the deadline from the later of the binding and the seed, on both strategies, since a home market seeded late can open already near its deadline (C054); the panel says when a bound home market is not open yet (C012), shows the reward share waiting for stakers as `rewards_owed` beside the reward budget left, shows how many swaps and traders booked the fees when the unlock came by the goal (C040), and offers any holder the unlock and a stake in one transaction where the market has a reward share (C002); the create form, when it contains a mint, sets the rewards recipient to the market's stake pool or the reward share to 0 (`HOOK-71`).
- **Staking**: while the token is contained, the buy wall panel's Staking part says staking opens at the unlock and offers no stake form, and neither its keeper job buttons nor the keeper runner send `stream_rewards`, which the hook refuses until then, while both pass the hook's accounts on `pay_rewards` (`HOOK-60`; the runner's part is built by [#375](https://github.com/imDev2023/testing-pipeline/issues/375), before the first contained token on a buy wall market).
- **The create form**: the buy wall create form, given a mint whose transfer hook is this program and which is not yet bound, whose mint authority is the connected wallet, offers to contain it: an unlock goal in SOL and a deadline of at most `MAX_UNLOCK_DEADLINE_SECS`, neither pre-filled, as the launch script takes them; it builds the market's creation, then `bind`, the mint authority's revocation and the seed with the hook accounts, each simulated before the wallet opens, and refuses beneath the mint's facts, saying why, a hooked mint it cannot contain (bound already, or another wallet's mint authority).
  The tax AMM's launch form keeps refusing a mint hooked to this program.

As built in [#376](https://github.com/imDev2023/testing-pipeline/issues/376) (`apps/terminal-api/src/products/containment/`, `apps/terminal-web/src/products/containment/`; every choice a default MetalLegBob may change):

- **The read** names each token's home (`tax` or `buy_wall`), whether its home market is open and when it was seeded, and on a buy wall home the fee recipient, the fee, the wall split, the designer, suite and Pipeline fee shares, `force_cost` by the formula in "What forcing the unlock costs" (`forceCost` in `read.ts`, checked against that section's table), the reward share, `rewards_owed`, the reward budget left and the stake pool; the supply outside the pool is weighed against `pool_tokens` and `pool_sol`.
- **Weak terms' deadline** is measured from a buy wall market's `seed_time`, from the block time of a tax market's `Seeded` event as Aviary's indexer recorded it (a tax market's state does not record its seed), from the binding when Aviary has not seen the seed, and from now while the market is not open ([`PIPESCOPE-318`](../decisions.md#pipescope-318-where-weak-terms-measure-the-deadline-from)).
- **Who booked a goal** is the count of swaps, and of distinct traders, that Aviary indexed on the home market up to the unlock's second, read only for a token unlocked by its goal and left out when Aviary's records cannot say ([`PIPESCOPE-319`](../decisions.md#pipescope-319-who-booked-a-goal-that-unlocked-a-token)).
- **Staking while contained**: the buy wall panel's Staking part and the closed Stake, Claim and Unstake forms say staking opens at the unlock, told from the token's mint read with the market (its transfer hook naming this program); the keeper job buttons follow the runner's own due rules, which hold `stream_rewards` while the token is contained; a job button's action resolves a hooked mint's accounts for the transfers to every wallet its form names whose token account it writes, such as `pay_rewards`' rewards recipient, as well as for the wallet sending it.
- **The unlock and a stake in one transaction**: once the unlock is due on a buy wall home market with a reward share, the panel offers it beside the Unlock button, the amount starting as the wallet's whole balance of the token; `POST /v1/containment/unlock/prepare` with `stake` builds `unlock`, then the buy wall AMM's `open_staking` when nobody has opened staking, then its `stake`, both from the strategy's metadata, and simulates them as one transaction; the unlock clears the hook first, so the stake's transfer calls none ([`PIPESCOPE-317`](../decisions.md#pipescope-317-the-unlock-and-a-stake-in-one-transaction)).
- **The create form**: `GET /v1/containment/mints/{mint}` says whether a mint names this program and, if so, why `bind` would refuse it (bound already, a hook authority that is not the unlock PDA, a revoked mint authority, a freeze authority); the form adds the connected wallet's check and refuses beneath the mint's facts, saying why, and otherwise asks for the goal and the deadline (a `datetime-local` in the page's own time zone, at most `MAX_UNLOCK_DEADLINE_SECS` away), warns on weak terms against the seed's SOL, makes the new market state's keypair once so the rewards recipient can be filled with its stake pool, and sends the launch in two transactions, each simulated before the wallet opens: `POST /v1/containment/bind/prepare` (the router's `create_market`, `init_fee_account` for both mints and `bind`), then `POST /v1/containment/seed/prepare` (`SetAuthority(MintTokens, None)` and the seed with the hook's accounts), which stays on screen until the market is seeded; it sends no `open_staking`, which the unlock and stake send when a holder first stakes ([`PIPESCOPE-316`](../decisions.md#pipescope-316-a-contained-launch-from-the-buy-wall-create-form)).
  The API refuses a contained launch on any other strategy, a seeder other than the wallet, a reward share going anywhere but the stake pool (`HOOK-71`) and a mint the form would refuse; what only the hook can judge, such as a mint's other extensions, its simulation names.

## Depends on

- The buy wall AMM (`docs/spec/pool4-for-solana.md`), for a buy wall home market: `fees_collected` at a fixed offset that later versions never move, its market state's layout version at 1, a router-created market's (another, a launchpad-seeded market's 2 included, reads as unreadable, `HOOK-59`), vaults at PDAs `["vault", market_state, mint]`, bypass refused, liquidity that never leaves, fees taken in SOL, the seed's rule on transfer hooks (`POOL4-48`), and the program frozen with the hook before mainnet because the unlock trusts its counter.
- The tax AMM (`docs/spec/tax-amm.md`): `tax_collected` and the tax side at fixed offsets that later versions never move, its market state's version at 1 (a newer version reads as unreadable, see "Unlock"), vaults at PDAs `["vault", market_state, mint]`, bypass refused, liquidity locked, tax paid out of the vault only, and the program frozen before mainnet because the unlock trusts its counter.
- `docs/spec/README.md`, the engineering and security bar every program of ours meets; "Building it" below adds what it asks of each product's file.
- Token-2022 itself, which is upgradeable by its own authority: the hook trusts it to call the hook on every transfer, to set the `transferring` flag only for the length of one, and to pass the hook accounts at their derived addresses; devnet and mainnet both ran v11.1.0 when the hook was hardened, whose behaviour the review checked (hardening findings H004 and H073 of [#74](https://github.com/imDev2023/testing-pipeline/issues/74)).
- Pipeline's router: the fee account's derivation belongs to the router, which is upgradeable on devnet; if an upgrade changed it, sells of contained tokens whose home market takes Pipeline's fee in the token (a quote other than wrapped SOL) would fail until their deadline, and so would `sweep_fees` of the token; on a market quoted in wrapped SOL a sell never moves the token into its fee account (hardening finding H070 of [#74](https://github.com/imDev2023/testing-pipeline/issues/74)).

## Ruled out

- Allowing wallet-to-wallet transfers between keypair wallets signed by their owner: it needs an on-curve check, and an RFQ market maker quoting from a hot wallet could still take the home market's trading.
- A launcher-set list of integrator fee accounts allowed as destinations: it makes the allow rule asymmetric and gives launchers a list that could name a bid-only vamp pool, for a fee that only lasts until the unlock.
- Volume as the unlock goal, with or without a minimum-tax floor checked at binding: without a floor it is cheap to fake in a low-tax window, and a floor needs an arbitrary constant while still letting a third party force the unlock for the floor times the goal.
- Counting the goal in the hook, which would also count liquidity moves and donations, or from transfers into the fee account, which donations could fake; or a wrapper program reading the router's return data, which misses direct router swaps.
- A tax side on the contained token for home markets: the goal would be counted in the token itself, whose price the launcher's supply sets.
- Several home markets per token.
- Changing the goal or the deadline after binding, even only lowering them.
- A minimum age as part of the goal.
- A keeper job for the unlock in v1.
- Launchpad graduation into a contained home market in v1.
- Keeping `test-hook`'s fail-open path (see "Starting point").
- An upgradeable hook on mainnet, even under a multisig with a timelock.
- A buy wall home market's SOL volume as its goal: proportional to its fees at its fixed fee, but the fees keep one meaning for the goal on both strategies ([ADR 0009](../adr/0009-buy-wall-fees-count-toward-the-unlock-goal.md)).
- The stake vault among the allowed accounts on a buy wall home market: a stake from an account its staker is only a delegate of, unstaked to the staker's own, would move the token between wallets with no trade (`HOOK-60`).
- The buy wall AMM reading the hook's config at its seed, or a config field naming the home market's strategy: the hook already refuses a seed into any vault but its home market's, and the strategy is known from the market state's owner, with the config's layout frozen (`HOOK-46`).

## Building it

What `docs/spec/README.md` asks each product's spec file to add, and how this program meets the bar.

### Starting point

- The bar starts the hook from Pipeline's Apache-2.0 `test-hook` (`programs/test-hook`), for its licence and its extra-account-meta setup.
- `test-hook` approves every transfer when its whitelist account is left out (still so at `5ad130d`), and Token-2022 calls a hook without its extra accounts whenever a caller leaves them out, so that path is replaced by the fail-closed rule in "The allow rule"; the research's citations of the Factory's transfer hook show the checks to add (the `transferring` flag, the mint's owner, the validation account's seeds), read as a pattern, not copied.
- Pipeline crates are pinned to `rev = "5ad130d"`, as for the tax AMM; build and test with the toolchain in `docs/toolchain.md`.
- `test-hook` is native `solana-program` code, while the bar builds every program in Anchor 1.2.2 unless a build ticket measures that it cannot fit its compute budget.
  So the hook is written in Anchor, keeping `test-hook`'s validation account and `Execute`'s account order, and goes native only if `Execute` cannot stay under its ceiling below in Anchor, with the measurement recorded in that ticket.

### Order of the build

Decided with the owner on 2026-11-10 in [Cut the containment hook and tax AMM build tickets](https://github.com/imDev2023/testing-pipeline/issues/23), as for the tax AMM (`docs/spec/tax-amm.md`, "Order of the build").

- The tax AMM is built first; the hook's tests need a tax AMM home market, so each hook ticket follows the tax AMM ticket it builds on, and the hook's devnet ticket follows the tax AMM's.
- **Local first, devnet last**: until its devnet ticket, the hook is verified by the LiteSVM tests through devnet's real router bytes and by the launch script run against a local validator that runs devnet's router.
- **Deploy, then harden**: the hardening ticket comes after the devnet ticket, and redeploys and repeats the devnet demo if it changes the program.

### Where its policy values live

As for the tax AMM (`docs/spec/tax-amm.md`, "Where its policy values live"), under the owner's standing rule of 2026-11-10.

- The longest unlock deadline and the program ids of the two strategies a home market may run on are build-time constants in one config module of the program, `programs/containment-hook/src/config.rs`, and no other file repeats them; each program id is taken from its strategy's own crate, so each address is written once in the whole workspace.

  | Constant | Value | Meaning |
  | --- | --- | --- |
  | `MAX_UNLOCK_DEADLINE_SECS` | 7,776,000 (90 days) | The latest unlock deadline `bind` accepts, in seconds after the binding |
  | `TAX_AMM_PROGRAM_ID` | the tax AMM's `declare_id!` | A strategy a home market may run on |
  | `BUY_WALL_AMM_PROGRAM_ID` | the buy wall AMM's `declare_id!` | The other strategy a home market may run on (`HOOK-57`) |

- The mint extension allowlist is the tax AMM's own: `bind` calls the shared mint-rules crate (`docs/spec/tax-amm.md`, "Where its policy values live") and adds the hook's stricter rule that the freeze authority is unset.
- These are fixed on-chain because holders rely on them, so they can change until the hook is frozen and not after.
- The unlock goal and the unlock deadline are `bind`'s arguments, chosen per token by its launcher, with no default anywhere, the launch script included.
- The public name, Aviary Containment Hook, lives only in the `name` of the embedded `security.txt`, since the hook has no strategy metadata (`docs/spec/README.md`, "Names").
- The compute ceilings live in the table below and in one test module that mirrors it.

### Upgrade policy

- On devnet the hook stays upgradeable under the project upgrade-authority key, as the bar says.
- It is frozen (upgrade authority removed) before any mainnet use, rather than the bar's default of a multisig with a timelock: the hook's whole promise is that nobody can change the rules, and a key that can upgrade it could block every contained token's transfers at once.
- The cost is that a bug found after freezing cannot be fixed; the mainnet plan, [`docs/mainnet.md`](../mainnet.md), has the hook audited before it is frozen (`SUITE-68`).
- The config's version 1 layout is frozen while any token is bound (`HOOK-46`, hardening finding H011 of [#74](https://github.com/imDev2023/testing-pipeline/issues/74)): `unlock` writes the config back, so an upgrade that grew it by even one byte would keep trading working but make every bound token's `unlock` fail, its deadline included.
  New state goes in a new account; `tests/release_gate.rs` pins the layout byte for byte.
- Before mainnet the hook, the tax AMM and the buy wall AMM are frozen together, in one transaction, since the hook trusts both strategies' counters (`HOOK-51` as changed by [#316](https://github.com/imDev2023/testing-pipeline/issues/316), the freeze gate's third program built by [#373](https://github.com/imDev2023/testing-pipeline/issues/373)), and every contained mint's hook fields are checked before and after (its program the hook and its authority its unlock PDA, or both cleared), so no upgrade slipped in before the freeze can have repointed one; `programs/containment-hook/scripts/freeze-gate.ts` does the check and, given `--freeze`, the freeze of all three in one transaction of three `SetAuthority` instructions, and refuses unless all three programs end with no upgrade authority (`HOOK-51`, answer 7a on [#74](https://github.com/imDev2023/testing-pipeline/issues/74); hardening findings H016 to H018).
  The check also reads what every config says against the chain, as `bind` checked and wrote it (its home market on the tax AMM or the buy wall AMM, market state, vault, fee account, quote mint, terms, canonical bumps and validation account), requires every contained mint ever recorded (the launch record, the release gate's fixture and its reports) to still have its config, requires each program's executable hash to be the one `deployments/devnet.json` records (or the hash given for a local rehearsal), refuses any mix of frozen and upgradeable programs, and reads all three again immediately before signing so the bytes checked are the bytes frozen (Round 2 findings R2T-07 to R2T-09 and R2-B).
  Every contained mint ever recorded means every one a devnet record in `deployments/` names, whatever the record is called (an address named with its config PDA, the mint rows of a record naming the hook, the configs of the hook gate's census reports), and those of the release gate's fixture (hardening finding C044 of [#374](https://github.com/imDev2023/testing-pipeline/issues/374)).
  With `--freeze` it also refuses unless the three builds were tested together and name each other (C023 of #374, R2-02 of its round 2): the hook gate's report for the cluster passed, is of this hook, was made on this cluster (its `genesis_hash` the cluster's), read a config of every contained mint the gate's census reads at the freeze, and ran the three builds being frozen (its `candidate`, `tax_amm` and `buy_wall_amm`); a buy wall gate record of the buy wall AMM build being frozen that names a contained hook must exist, and the newest such record must name this one; steps the hook gate excused do not refuse the freeze, since it excuses a cluster config's step only when the deployed hook fails it identically and its own fresh markets carry the coverage, but a report made with `HOOK_GATE_ALLOW_STALE_BUY_WALL` or `HOOK_GATE_ALLOW_FEWER` does, since its fresh buy wall market ran on another build than the report names, or its census missed recorded configs (#374's code review); and the hook's ELF names the tax AMM's and the buy wall AMM's ids and each strategy's ELF names the hook's, as 32 bytes in a row or as the four `lddw` immediates the compiler emits for an id compared inline; on a local rehearsal the report comes from `--hook-gate-report`, and without `--freeze` the gate prints what `--freeze` would refuse.
  Its list of buy wall layout versions is held by a test to the hook's `KNOWN_VERSIONS` (C047), while the offsets stay written apart from the program.
  A config whose home is a buy wall market is checked as `bind` checked it (`HOOK-57`): the Market runs on the buy wall AMM, its market state is owned by the buy wall AMM, exactly 1,024 bytes, starting with `BWMARKET` at layout version 1 and holding the contained mint, wrapped SOL and the config's vault at the offsets of `docs/spec/pool4-for-solana.md`, "Byte offsets", which the gate writes apart from the program so a moved field is caught, and the Market trades the contained mint first against wrapped SOL (`HOOK-63`, built by [#373](https://github.com/imDev2023/testing-pipeline/issues/373)).
  On devnet it runs as a check only, and reports all three programs still upgradeable, as the bar keeps them there.
- No upgrade replaces the deployed hook until its release gate passes: `programs/containment-hook/scripts/pre-deploy.sh`, which `scripts/deploy-devnet.sh` runs on the very bytes it is about to deploy, copies every config on the cluster with its mint, home market, vaults and fee accounts (`scripts/gate_snapshot.py`), and with the new build, in LiteSVM, decodes each config, and for each token still contained buys into a fresh associated token account, sells, has a wallet-to-wallet transfer refused, and unlocks it at its deadline; each token already unlocked must refuse a second `unlock`.
  It also refuses a build whose compiled tax AMM id or buy wall AMM id is not the one `deployments/devnet.json` records, and on devnet keeps what it read in `deployments/release-gate/containment-hook/devnet.json`.
  The copy starts from a census of every account the hook owns, each a config or the validation account of one, and the gate refuses a copy of another program than the build's own id, a census its files do not match, a deployed hook with no config, and on devnet, known by its genesis hash, a census missing a config of the committed fixture or a mint of the launch record; the last two pass only with an override naming why (`HOOK_GATE_ALLOW_EMPTY`, `HOOK_GATE_ALLOW_FEWER`), which the report records (Round 2 findings R2T-01 and R2T-04).
  An RPC error stops the copy rather than reading as "not deployed", and the copy goes into an empty folder, whose manifest lists everything the gate loads (R2T-05, R2T-06).
  Beyond the steps above, the gate binds a fresh mint with the new build, and for each token still contained refuses a buy into a keypair account without `ImmutableOwner` and a direct `Execute`, pays and sweeps the fee account where a sell pays Pipeline's fee in the token, and unlocks by the goal in a fresh VM, with the market state's counter written through the tax AMM's own `TaxMarket`, after refusing one below it (R2T-02, R2T-03).
  It reports, without refusing, each contained token's balances in accounts whose owner can change, found by a `getProgramAccounts` on Token-2022 or, where the RPC refuses that as public devnet does, through the mint's transaction history, and warns when the accounts found do not add up to the supply (H002).
  Every `cargo test` runs the same gate on the devnet configs copied on 2026-11-23 (`tests/fixtures/release-gate/devnet/`).
- Since [#373](https://github.com/imDev2023/testing-pipeline/issues/373) the gate knows buy wall home markets as well as tax markets (`HOOK-64`):
  - The copy saves each strategy the home markets run on, known by its market states' discriminator, the tax AMM as `tax_amm_deployed.so` and the buy wall AMM as `buy_wall_amm_deployed.so`, and stops on a home market on any other strategy or on two programs of one kind; with configs on a strategy to serve, the gate refuses to run them against the harness's build of it.
  - Its VM registers both strategies with the router, and a contained token on a buy wall home market gets every step a tax market's token gets (the buy, the refused buy into an account whose owner can change, the refused direct `Execute`, the sell, the refused wallet-to-wallet transfer, `unlock` refused before it is due, then below and at the goal and at the deadline); the goal steps write the market's `fees_collected` through the buy wall AMM's own zero-copy `MarketState`, never the hook's reader, and the fee account step does not apply, since a buy wall market is quoted in wrapped SOL and Pipeline takes its fee in SOL.
  - Beside the fresh mint on a tax market, it binds a fresh mint with the new build on a buy wall market of its own, created through the router and seeded by the buy wall AMM's `seed` through the hook, with the buy wall AMM the cluster runs when the copy holds it and the harness's build otherwise.
  - Devnet held no buy wall home market when the gate learned them, so every `cargo test` also runs it on a synthetic fixture, `tests/fixtures/release-gate/synthetic-buy-wall/`: two buy wall home markets a LiteSVM run through the router made (`tests/release_gate/synthetic.rs`), one token still contained with fees below its goal and one unlocked at its deadline, saved in the copy's own format with a genesis hash that is no cluster's.
  - `gate_snapshot.py` itself is tested end to end against a stand-in cluster serving that fixture (`tests/release_gate/stub_rpc.py`), which also showed `pre-deploy.sh` refusing every deploy once a second ignored test existed, so it now runs the live gate by its exact name.
- Since the hardening of [#374](https://github.com/imDev2023/testing-pipeline/issues/374) it refuses a candidate only for what the candidate does, never for state a third party plants, once a hook is deployed beside it, and it is held to more (`HOOK-64` changed, `HOOK-67` to `HOOK-70`):
  - For each contained config it creates in its VM any router fee account of the home market the cluster lacks, with `init_fee_account`, as anyone may (C043).
  - It reads the home market's status through the strategy's own crate (the buy wall AMM's `MarketState`, the tax AMM's `TaxMarket`), which only the strategy's seed changes; on a home waiting for its seed only the direct `Execute` and the wallet-to-wallet transfer run, on one unit credited in the VM, and the buys and the sell are recorded as not run, since `bind` comes before the seed and nobody but its seeder can open such a home (C003).
  - On a home open for trading it first tries a buy into a keypair account without `ImmutableOwner` at a size the strategy quotes at least one unit kept for, on the state the probe priced, so the strategy delivers and only the hook can refuse it (R2G-03 of round 2); then the buy, sized by doubling 0.01 of the quote mint, worked out wide so no number of decimals overflows (R2G-01), at most 64 times and never past a quarter of the largest amount, until the strategy quotes at least two units kept; then the sell of half of it, at least one unit (C025).
    Every step runs whatever the ones before it did: where the buy delivered nothing, the trader's account is credited in the VM (R2G-04).
  - On a buy wall home `fees_collected`, read as the hook reads it, must grow by exactly each swap's fee by the buy wall AMM's own rule, and by nothing on the other steps (C042).
  - Whatever the trade steps did, the four unlock steps run, each in a fresh VM of the copy.
  - On a config copied from the cluster, a failed trade or refusal step (the probe's sizing counts as the buy's) does not count when the deployed hook, run on the same config, gets the identical outcome and the failure did not start in the hook: the same instruction error starting in the same program, which is not the hook, as the buy wall AMM's gate excuses one (`POOL4-46`), or, for a failure no program raised, the same message (C003, R2G-02, R2-H1).
    A refusal the hook let through, a panic of the gate, the decode, the home market's reading and the unlock steps always count; each excuse is recorded in its step and in the report's `excused` list; without a deployed hook, as at a first deploy, every failure counts.
  - The gate's own fresh markets, the tax market and the buy wall market it binds a fresh mint to, run every trade, refusal and unlock step a contained config gets, none ever excused, so every run tries every rule of the hook on the strategies the cluster runs, whatever the cluster holds (R2G-04, as the buy wall AMM's gate's own contained market does, `POOL4-53`).
  - A panic while reading one config is that config's counted failure, named with the panic's message, never an abort of the gate (R2G-01).
  - The gate's fresh buy wall launch runs on the buy wall AMM the cluster runs: `gate_snapshot.py` dumps the tax AMM and the buy wall AMM `deployments/devnet.json` records whenever each is deployed, and on devnet the gate refuses to run without either (C005, R2-03), so the buy wall AMM release that admits contained seeds deploys before the hook release that binds buy wall markets, and a hook deployed first is refused (C005).
    `HOOK_GATE_ALLOW_STALE_BUY_WALL`, set to why, lets the fresh buy wall bind and its market's steps run on this tree's build when the cluster's buy wall AMM cannot run this tree's launch, saying both, and the report records the reason (R2G-05).
  - `pre-deploy.sh` passes only when the live gate wrote its report and the report says it passed, on every cluster (C045); on devnet it keeps each passing report as `deployments/release-gate/containment-hook/devnet-<slot>-<candidate>.json`, never overwriting an earlier one, and refreshes `devnet.json` with it, the newest passing report, which the freeze gate reads (R2-F1), and the census must hold the config of every contained mint any devnet record under `deployments/` names, as the freeze gate reads them (C044).
  - Each new check was shown to catch a deliberate fault: a counter read 16 bytes off fails the goal step, a hook built for another buy wall AMM than devnet's record is refused, a market state of another owner stops the reading, a build that is no hook or a buy wall AMM that cannot make the market fails the fresh bind, and devnet's deployed hook, from before [#316](https://github.com/imDev2023/testing-pipeline/issues/316), is refused on the fixture (its fresh buy wall bind with `NotATaxMarket`, its contained token's unlock with `NotATaxMarketState`), and a hook build that lets a wallet-to-wallet transfer through, and one that skips the `ImmutableOwner` check (made by `buy-wall-gate test-builds`), are each refused on the gate's own fresh markets with every cluster config hostile or waiting for its seed.

### Compute ceilings

Tests assert the measured cost of each instruction with headroom, never above these ceilings.

| Instruction | Ceiling (CU) | Why |
| --- | --- | --- |
| `Execute` | 10,000 | Runs on two transfers in every sell and one in every buy, inside the trader's swap; it uses bumps stored in the config instead of searching for them |
| `bind` | 60,000 | Creates two accounts and reads the mint's extensions, the router's `Market` and the market state |
| `unlock` | 30,000 | Two Token-2022 calls signed by the unlock PDA |

`bind`'s cost leaves out what its bump searches spend beyond each address's first bump, as the tax AMM's ceilings do (`docs/spec/tax-amm.md`, "Compute ceilings").
It searches four times, for the config, the validation account, the unlock PDA and the fee account's associated token address, at 1,500 units for each bump tried after the first, and how many each takes depends on the mint's address.
On a buy wall home market whose reward share is above 0 it searches a fifth time, for the market's stake pool (`HOOK-71`), which costs 1,579 units at the first bump (measured on 2026-12-10 for #374) and 1,500 more for each bump after it, depending on the market state's address.
Less those, it costs the same on every mint (20,916 units measured on 2026-11-16), while with them the invariant fuzzer measured up to 55,416 units, so a ceiling on the whole cost would fail on a rare mint (measured by [Containment hook: invariant fuzzing of contained tokens](https://github.com/imDev2023/testing-pipeline/issues/71)).
`bind` runs once per token with the transaction's compute limit, so the search costs only compute, never a refusal.

### Invariants

For the bar's stateful fuzzing layer, beyond its shared three:

1. While contained, no sequence of actions moves the token between two accounts that are both outside the home vault and the fee account, and every account a contained token is delivered into, outside those two, has an owner that can never change; the residuals no transfer hook can see are in "What the hook cannot see".
2. A transfer that leaves out or substitutes any hook account is refused, but for a transfer from an account to itself, which moves nothing (see "What this allows").
3. The config never changes after binding, except the unlock time, which is set once.
4. `unlock` succeeds exactly when the home market's goal counter (a tax market's tax collected, a buy wall market's fees collected) reaches the goal or the deadline has passed; afterwards both of the mint's hook fields are unset, and nothing else ever changes them.
5. The shared "every holder can still exit" invariant holds for contained tokens, through sells into the home market.

The invariant fuzzer (`tests/fuzz.rs`) checks these on two products since [#373](https://github.com/imDev2023/testing-pipeline/issues/373) (`HOOK-65`):

- Tax market shapes: every shape of the tax AMM's fuzzer made a contained token's home market, with the tax AMM's invariants, these five and the three of the hardening of [#74](https://github.com/imDev2023/testing-pipeline/issues/74).
- Buy wall home market shapes (`tests/buy_wall_support/fuzz.rs`): a contained token bound and seeded on a buy wall market of any fee, wall split and reward share, traded through `swap` and `route` with the hook accounts whole, left out or substituted, sent wallet to wallet, to the vault and to the fee account, with the keeper jobs, `open_staking`, `stake` and `stream_rewards` (refused until the unlock, `HOOK-60`), `unlock` by the goal and at the deadline, `bind` again, a direct `Execute` and clock jumps.
  After every step it checks the buy wall AMM's ledger invariants first (`buy-wall-amm/tests/common/ledgers.rs`, the one copy the buy wall AMM's own fuzzer also runs: value conserved, each quote its swap, the vaults holding their ledgers, lifetime totals never falling, the parameters never changing, the curve and counters standing still outside a swap and a swap moving them by its trades, the market state sound), then these five, the hardening's three, each hook step's outcome against the spec and the compute ceilings.
- Invariant 5 skips a holder only when the buy wall AMM refuses the sale for its own reasons, as its exit rule names them (`POOL4-36`): a sale worth nothing, or one past the price bound, where that rule must then hold; and a contained sale whose quote and swap are both refused for any other reason breaks `each_quote_is_its_swap`; both are shown catching a world served as a build refusing the largest holder's sale (C020 of [#374](https://github.com/imDev2023/testing-pipeline/issues/374)), so a refusal keyed on size, time or a counter, which the release gates' fixed scripts cannot reach (C048), is the fuzzer's to catch.
- A plain `cargo test` runs 1,000 tax sequences and 3,000 buy wall sequences of up to 50 steps; every invariant of the buy wall product is shown to catch a deliberate fault by a test that changes what a step left, as a faulty hook or buy wall AMM would.

### Canary checks

The bar asks our strategies to pass Canary checks on devnet with every warn named in the product's file.
A contained token's home market is a tax market, so these add to the tax AMM's own (`docs/spec/tax-amm.md`, "Canary checks").

- `outside_supply`: a warn when supply held outside the home market's pool could be sold into the real quote buyers paid in, as the launch default's 20% outside the pool on a virtual quote reserve can (`HOOK-50`, answer 5a on [#74](https://github.com/imDev2023/testing-pipeline/issues/74); hardening finding H067).
- `exit_transferred`: a warn on every contained token, because the hook refuses the wallet-to-wallet transfer the check makes.
  - Decided with the owner on 2026-11-10: a refused transfer is a warn for any token, ours or anyone else's, stating that the token could not be sent to another wallet and what the buyer got back by selling it.
  - The check fails only when a token that was transferred cannot then be sold.
  - A refused transfer is not "a buyer could not sell back", so it never raises the trade-box notice.
  - This replaces the fail in the `exit_transferred` row of `docs/spec/pipescope-canary.md`, which was written before this file fixed the allow rule.
    It follows that file's own rule that only what the ordinary trade meets can fail, and it gives our hook no exemption.
- `contained_mint`: a warn while the hook program can still be upgraded, which is always the case on devnet; it passes only once the hook is frozen.
- `token_authorities`: a warn while the launcher keeps the mint authority, which a seeded home market never does, since the launch revokes it before the seed.

### Not applicable

- `pipeline-check` Warns and strategy metadata: the hook is not a strategy; its Aviary panel and action are in "In Aviary".

### Build tickets

Cut by [Cut the containment hook and tax AMM build tickets](https://github.com/imDev2023/testing-pipeline/issues/23) on 2026-11-10, labelled `build`, one session each, in run order after the tax AMM's (`docs/spec/tax-amm.md`, "Build tickets"):

1. [Containment hook: bind a token to its home market](https://github.com/imDev2023/testing-pipeline/issues/68): the program, its accounts and `bind` with every check; it needs the tax AMM's market creation.
2. [Containment hook: a contained token moves only through its home market](https://github.com/imDev2023/testing-pipeline/issues/69): the allow rule and the hook accounts callers pass; it needs the tax AMM's trading and payouts.
3. [Containment hook: unlock by the goal or the deadline](https://github.com/imDev2023/testing-pipeline/issues/70): `unlock`, and transfers free of the hook afterwards.
4. [Containment hook: invariant fuzzing of contained tokens](https://github.com/imDev2023/testing-pipeline/issues/71): the hook's five invariants on the tax AMM's fuzzing harness.
5. [Containment hook: deploy on devnet and launch a contained token](https://github.com/imDev2023/testing-pipeline/issues/73): the first devnet deploy, after the tax AMM's, with everything in "Done means" shown on devnet.
6. [Containment hook: hardening ticket](https://github.com/imDev2023/testing-pipeline/issues/74): the hardening ticket, after the deploy.
7. [Containment hook in Aviary: the containment panel and the Unlock button](https://github.com/imDev2023/testing-pipeline/issues/76): after the deploy, the tax AMM's own Aviary ticket and Aviary's build tickets.

Tickets 1 to 4 are verified by LiteSVM tests through the real router copied from devnet and by the launch script on a local validator; ticket 5 is the first to touch devnet.

Buy wall home markets: [Containment hook: buy wall markets as home markets](https://github.com/imDev2023/testing-pipeline/issues/316) specified them and built them in both programs on 2026-12-09, then cut the rest, labelled `build`, one session each, each blocked by the one before:

1. [The release gates, the fuzzer and the freeze gate cover buy wall home markets](https://github.com/imDev2023/testing-pipeline/issues/373).
2. [Hardening of buy wall home markets](https://github.com/imDev2023/testing-pipeline/issues/374).
3. [Redeploy on devnet and a contained token homed on a buy wall market](https://github.com/imDev2023/testing-pipeline/issues/375).
4. [Aviary: buy wall markets as home markets in the containment panel and the buy wall create form](https://github.com/imDev2023/testing-pipeline/issues/376).

### Done means

- LiteSVM tests through the real router with a tax AMM home market cover: buys, sells, the Pipeline fee and `sweep_fees` with the hook tail; refusal of wallet-to-wallet transfers, of a second market's funding, of a sell with a non-zero integrator fee and of every transfer missing a hook account or calling `Execute` directly; `bind`'s refusal of each refused extension, of a freeze authority, of a wrong signer, of a market on another strategy, of a tax side on the contained token, of a deadline beyond `MAX_UNLOCK_DEADLINE_SECS` and of a second `bind`; `unlock` by the goal, by the deadline, its refusal before either, and a second `unlock`; and transfers skipping the hook afterwards.
- The invariants above under the fuzzing layer, and the compute ceilings and a call-depth test on buys under the limits layer.
- On devnet: the hook deployed; a contained token launched by the script, bought and sold through the router with the SDK, a wallet-to-wallet transfer refused, then unlocked by a short deadline, with the mint showing both hook fields unset.
  A second contained token is unlocked by reaching a small goal, so the unlock's read of the deployed tax AMM's counter is shown on devnet too (added when the build tickets were cut).
  Both trade against wrapped SOL, and since Pipeline 0.3.0 a market that trades wrapped SOL pays Pipeline's fee in it, so their sweeps move SOL and never pass the hook.
  A third contained token, quoted in a devnet SPL Token mint of ours, pays Pipeline's fee on its sells in the token, into its fee account through the hook, and `sweep_fees` moves it to Pipeline's treasury with the hook accounts (added on 2026-11-22 by [Containment hook: deploy on devnet and launch a contained token](https://github.com/imDev2023/testing-pipeline/issues/73), `HOOK-41`).
- Whatever else `docs/spec/README.md` requires of our on-chain programs.

## Measured

By [Containment hook: bind a token to its home market](https://github.com/imDev2023/testing-pipeline/issues/68) on 2026-11-12, against devnet's router bytes:

- `bind` costs 22,366 compute units in LiteSVM (contained mint first in the market; 22,365 when it is second), under its 60,000 ceiling.
- The market's creation transaction (`create_market` and `init_fee_account` for each mint, as a version 0 transaction) is 1,143 bytes; with `bind` it is 1,307 bytes, over the 1,232 a transaction may hold, so `bind` goes in the next transaction.
  With an address lookup table holding every account that does not sign, the same transaction would be 690 bytes.
  The launch script measures both on every run, in step 4.
- `bind`'s cost moves with the bumps its PDAs need, which differ from mint to mint: 25,414 and 34,415 units on two mints measured on 2026-11-12 by [Containment hook: a contained token moves only through its home market](https://github.com/imDev2023/testing-pipeline/issues/69), still under its ceiling.

By [Containment hook: a contained token moves only through its home market](https://github.com/imDev2023/testing-pipeline/issues/69) on 2026-11-12, against devnet's router bytes, with `Execute` written in Anchor:

| Hooked transfer | `Execute` (CU), LiteSVM | `Execute` (CU), local validator |
| --- | --- | --- |
| Out of the vault, on a buy | 5,578 | 5,578 |
| Into the vault, on a sell | 5,602 | 5,602 |
| Into the fee account, on a sell (a quote mint other than wrapped SOL, since Pipeline 0.3) | 5,603 | 5,603 |

- Every one is under the 10,000 ceiling, so `Execute` stays in Anchor (see "Starting point"); `tests/compute.rs` asserts the ceiling on each, and the launch script prints the cost of each from its transactions' logs.
- On a buy the hook runs at the fourth call level (router, tax AMM, Token-2022, hook), the deepest a swap reaches, under devnet's limit, which does not have SIMD-0268's deeper calls; the whole buy costs 64,438 units.

By [Containment hook: unlock by the goal or the deadline](https://github.com/imDev2023/testing-pipeline/issues/70) on 2026-11-16, against devnet's router bytes:

| Unlock | `unlock` (CU), LiteSVM | `unlock` (CU), local validator |
| --- | --- | --- |
| By the goal | 13,212 | 13,225 |
| By the deadline | 12,912 | 12,873 |

- Both are under the 30,000 ceiling; the cost does not move from mint to mint, since `unlock` uses the bumps the config stores, and differs between runs only by the length of the numbers it logs.
  `tests/compute.rs` asserts the ceiling, and the launch script prints the cost from the unlock's logs.

By [Containment hook: invariant fuzzing of contained tokens](https://github.com/imDev2023/testing-pipeline/issues/71) on 2026-11-16, against devnet's router bytes, with the invariant fuzzer (`tests/fuzz.rs`) on every market shape of the tax AMM's fuzzer:

- 20,000 sequences of up to 50 steps passed in 345 seconds on 20 threads of the owner's Mac, 10,589 of them ending unlocked; CI runs 1,000.
- The most each instruction took across them: `Execute` 5,603 units of its 10,000, `unlock` 13,655 of its 30,000, and `bind` 20,916 of its 60,000 once its bump searches beyond the first bumps are left out (see "Compute ceilings"); with them, an earlier run of 20,000 measured `bind` at up to 55,416 units.
- Each of the five invariants caught a deliberate fault in the hook on its own, with only it checked: the allow rule passing every transfer (1), `Execute` approving when Token-2022 calls it without the validation account and the config, as `test-hook` does (2), `unlock` also rewriting the deadline (3), `unlock` clearing the hook program but not the hook authority (4), and the fee account left out of the allowed accounts, which stops every sell (5).
- The fuzzer found three failures, all of its own model and none of the hook's, each fixed with a regression test: a transfer from an account to itself, which Token-2022 completes before it calls any hook (see "What this allows"); the seeder spending part of its seed before the seed, which the tax AMM's model now expects to be refused with `InsufficientFunds`; and that model judging a seed's two sides in the program's order.

By [Containment hook: deploy on devnet and launch a contained token](https://github.com/imDev2023/testing-pipeline/issues/73) on 2026-11-22, on devnet, with the hook deployed from `77b6ddc` and devnet's router running Pipeline 0.3.0 (`48a6b5f`):

- `bind` did not fit in the creation transaction on devnet either: with it, the creation transaction is 1,274 of the 1,232 bytes a transaction may hold (688 with an address lookup table), so the script sent it in the next one, before the seed, for each of the three tokens.
  Without `bind`, the creation transaction landed as one.
- `Execute` cost the same on devnet as in LiteSVM and on a local validator:

  | Hooked transfer | `Execute` (CU), devnet |
  | --- | --- |
  | Out of the vault, on a buy | 5,578 |
  | Into the vault, on a sell | 5,602 |
  | Into the fee account, on a sell (the token quoted in an SPL Token mint) | 5,603 |

- On a home market quoted in wrapped SOL, a sell ran the hook once, into the vault, since Pipeline's fee came out of the SOL it bought back.
- `unlock` cost 13,819 units by the deadline and 14,171 by the goal, about 950 more than on a local validator, still under its 30,000 ceiling.
- Every signature and address of the run is in `deployments/devnet-demo-containment-hook.json`, and `pipeline-check` 0.3.0's reports, 13 pass, 0 warn, 0 fail on each home market while contained and after the unlock, are in `programs/containment-hook/conformance/devnet/`.

By [Containment hook: hardening ticket](https://github.com/imDev2023/testing-pipeline/issues/74) on 2026-11-23, in LiteSVM against devnet's router bytes, with the hardening's fixes (the owner rule, the quote mint check, the zero counter, the version check and the multisig refusal):

| Instruction | Cost (CU) | Ceiling | Before the hardening |
| --- | --- | --- | --- |
| `Execute`, out of the vault on a buy | 5,676 | 10,000 | 5,578 |
| `Execute`, into the vault on a sell | 5,611 | 10,000 | 5,602 |
| `Execute`, into the fee account on a sell | 5,614 | 10,000 | 5,603 |
| `bind`, less its bump searches beyond the first bumps | 21,434 | 60,000 | 20,916 |
| `unlock` by the deadline | 12,914 | 30,000 | 12,912 |
| `unlock` by the goal | 13,214 | 30,000 | 13,212 |

- The owner rule costs a buy about 100 units, one walk of the destination's extension entries; a sell, whose destination is the vault, does not walk it.
- `bind` reads the quote mint too, about 500 units.

On devnet on 2026-11-23, with release 0.1.1 deployed: `Execute` cost 5,676 units on a buy, 5,611 into the vault and 5,614 into the fee account on a sell, as in LiteSVM; `unlock` cost 13,821 units by the deadline and 14,173 by the goal, for tokens bound by the earlier build as for new ones (`deployments/devnet-demo-containment-hook-0.1.1.json`).

By [Containment hook: buy wall markets as home markets](https://github.com/imDev2023/testing-pipeline/issues/316) on 2026-12-09, in LiteSVM against devnet's router bytes, on a buy wall home market at the create form's defaults (`tests/buy_wall_home.rs`), with a mint whose three hook PDAs derive at their first bump:

| Instruction | Cost (CU) | Ceiling | On a tax AMM home market |
| --- | --- | --- | --- |
| `Execute`, out of the vault on a buy | 5,676 | 10,000 | 5,676 |
| `Execute`, into the vault on a sell | 5,611 | 10,000 | 5,611 |
| `bind`, its fee account's bump search included | 21,463 | 60,000 | 21,434 less its bump searches |
| `unlock` by the goal | 13,323 | 30,000 | 13,214 |

- `Execute` costs the same on both, since the allow rule does not depend on the strategy; on a buy it runs at the fourth call level (router, buy wall AMM, Token-2022, hook), and a sell runs it once, into the vault, Pipeline's fee being taken in SOL.
- `unlock` reads the buy wall market state through its zero-copy struct, about 100 units more than the tax AMM's counter.
- The Kani proof of the buy wall counter's reader (`buy_wall_market::proofs`) took 4.4 seconds on the owner's Mac, and fails when the offset it checks against is moved.

By [Containment hook and buy wall AMM: redeploy on devnet and a contained token homed on a buy wall market](https://github.com/imDev2023/testing-pipeline/issues/375) on 2026-12-10, on devnet, with the hook's release 0.2.0 (`fe0e8d1e…`) and the buy wall AMM's 0.2.2 (`46273832…`) deployed from `9918d59`, on the demo token's buy wall home market (`docs/toolchain.md`, "Buy wall home markets"):

| Instruction | Cost (CU), devnet | Ceiling | In LiteSVM (#316) |
| --- | --- | --- | --- |
| `Execute`, out of the vault on a buy | 5,676 | 10,000 | 5,676 |
| `Execute`, into the vault on a sell | 5,611 | 10,000 | 5,611 |
| `unlock` by the goal | 14,170 | 30,000 | 13,323 |

- The market's creation with both fee accounts and `bind` is one version 0 transaction of 1,156 bytes, under the 1,232 a transaction may hold, so on a buy wall home `bind` goes in the creation transaction; the revocation and the seed fit another.
- `unlock` costs about 850 units more on devnet than in LiteSVM (14,170 against 13,323), as a tax home's did in #74's runs (14,173 against 13,214).
- Forcing the unlock from the fee recipient's own capital, in six round trips of 0.1 SOL at the create form's defaults, the launch's own and five more, booked 11,940,000 lamports of fees, 1,990,000 each as `rV(2 - r)` says, for a goal of 10,000,000; the keeper runner's `sweep_fees` then paid the fee recipient, the launcher, its 4,776,000, as "What forcing the unlock costs" counts.
