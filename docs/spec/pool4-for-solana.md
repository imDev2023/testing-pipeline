# Buy wall AMM

Decided in [Pool4 for Solana design](https://github.com/imDev2023/testing-pipeline/issues/20) on 2026-11-10 with the owner, against Pipeline commit `5ad130d` (its strategy guide and template, conformance checker, metadata standard and trust facts).
It builds on [Pool4 maths on a single Pipeline strategy, and what MetalLegBob's pool4.json strategy is](https://github.com/imDev2023/testing-pipeline/issues/11) ([findings](https://github.com/imDev2023/testing-pipeline/blob/research/pool4-on-pipeline/research/pool4-on-pipeline.md)) and on the verified source of IMD's `CappedBurnHook` at `0xc6c965bd164c483e87d0b550671798e9a3602840` on Ethereum, which is MIT-licensed.
The buy wall AMM re-implements IMD's mechanism in Rust and copies none of its code.
It was specified under the working name Pool4 for Solana; [Product and suite names](https://github.com/imDev2023/testing-pipeline/issues/17) named it the buy wall AMM, because Pool4 is IMD's product name, and it credits IMD's Pool4 design wherever it is described.
MetalLegBob is not building it himself ([Record MetalLegBob's answers to the follow-up DM](https://github.com/imDev2023/testing-pipeline/issues/27)), so it stays in scope as our own strategy, to be built, deployed on devnet and registered with Pipeline.
The shared engineering and security bar for our programs is in [`README.md`](README.md); this file adds only what is particular to the buy wall AMM.
[Cut Pool4 for Solana's build tickets](https://github.com/imDev2023/testing-pipeline/issues/24) cuts the build tickets from this file and `README.md`.
It follows the conventions of [`tax-amm.md`](tax-amm.md) wherever the two strategies share a need, so our strategies have one shape.
Terms are as in `GLOSSARY.md`: inventory cap, cap floor, cap decay, trim, retired tokens, reward share, buy wall, designer share, suite share, keeper job.

## What it is

- A Pipeline strategy whose markets own all their liquidity: a token against wrapped SOL, seeded once, with no LP shares and no way to take liquidity out.
- Pricing is a constant-product curve plus the buy wall, a second, SOL-only stretch of liquidity below the price.
- After every swap the market compares the curve's token holdings with its inventory cap.
  A buy that leaves it below the cap lowers the cap, within the cap decay and never below the cap floor.
  A sell that leaves it above the cap is trimmed: the excess tokens and the proportional SOL leave the curve without moving the price.
- Trimmed tokens are retired: burned, except for the market's reward share, which is paid only on as many trimmed tokens as the cap has fallen ([`POOL4-49`](../decisions.md#pool4-49-which-retired-tokens-earn-the-reward-share)).
  Trimmed SOL becomes the buy wall.
- Every swap pays the market's fee, always in SOL, split between IMD and Adam (the designer share), us (the suite share) and the market, whose part goes to a fee recipient, the buy wall, or both.
- Four keeper jobs place the wall, burn, pay rewards and pay out fees; anyone may call them.
- After the seed nobody, us included, has any power over a market, except that each of its two recipients may hand its own role to another wallet.

## Not in v1

- Exact-out swaps.
- Staking with streamed rewards, which came later: see "Staking" (2026-12-06).
- Quote mints other than wrapped SOL.
- Single-sided launches, LP shares, adding liquidity after the seed, closing a market or withdrawing anything from one.
- Any change to a market's parameters after creation.
- IMD's three-way split of the reward share between its own products; a creator who wants a further split names their own splitter as the rewards recipient.
- Mainnet: nothing deploys there before Pipeline's router does, and the program is frozen first (see "Upgrades and freezing").

## Constants

| Name | Value | Meaning |
| --- | --- | --- |
| `MIN_FEE_BPS`, `MAX_FEE_BPS` | 25, 300 | The range a market's fee is chosen from (0.25% to 3%) |
| `DESIGNER_SHARE_BPS` | 1000 (10% of the fee) | The designer share, owed to IMD and Adam |
| `SUITE_SHARE_BPS` | 1000 (10% of the fee) | The suite share |
| `DESIGNER_RECIPIENT` | unset (the all-zero key) on devnet | The wallet the designer share is paid to |
| `SUITE_TREASURY` | set at build time | The same wallet the tax AMM pays its suite share to; on devnet its key is in `~/.config/testing-pipeline/devnet/` |
| `MAX_REWARD_SHARE_BPS` | 3000 | The highest reward share, IMD's own limit |
| `MIN_CAP_FLOOR_BPS` | 10 | The lowest cap floor, as a share of the seeded tokens (0.1%) |
| `MAX_CAP_DECAY_BPS` | 10,000 | The highest cap decay a day, as a share of the seeded tokens |
| `WALL_THRESHOLD` | 10,000,000 lamports (0.01 SOL) | Idle SOL, or SOL the wall has spent, that lets the wall be placed again |
| `KEEPER_TIP_CAP` | 2,000,000 lamports (0.002 SOL) | The most a wall placement tips its caller |
| `FLOOR_CRAWL_BPS` | 400 a day | How fast the wall's floor may rise, in price terms |
| `REF_STEP_BPS`, `REF_STEP_WINDOW` | 200, 12 seconds | How fast the reference may follow the price: 2% of the price per 12 seconds |
| `DECAY_CREDIT_WINDOW` | 86,400 seconds | The most cap decay allowance that builds up while a market is idle: one day's worth |
| `MIN_SQRT_PRICE`, `MAX_SQRT_PRICE` | 2^32, 2^96 | The square-root prices no trade may reach |
| `MIN_SEED_LAMPORTS` | 100,000,000 (0.1 SOL) | The least SOL a seed may bring |
| `MIN_OPENING_SQRT_PRICE`, `MAX_OPENING_SQRT_PRICE` | 2^40, 2^88 | The square-root prices a market may open between |
| `MIN_LIQUIDITY` | 1,000,000 | The least liquidity the curve may ever hold |
| `MARKET_STATE_SIZE` | 1,024 bytes | The size of every market state, for good |
| `STREAM_SECONDS` | 604,800 seconds (7 days) | How long the stake pool takes to release an arrival: each arrival joins what has not been released yet over a window that mixes what was left of the stream's window and 7 days by their amounts (see "Staking") |
| `STAKE_POOL_SIZE`, `STAKE_POSITION_SIZE` | 256 and 160 bytes | The size of every stake pool and stake position, for good |

The constants are compiled into the program; changing one is a program upgrade, which ends when the program is frozen.
`DESIGNER_SHARE_BPS` and `SUITE_SHARE_BPS` are also published in the program's IDL (Anchor's `#[constant]`), where the generated client and the demo script read them ([`POOL4-25`](../decisions.md#pool4-25-the-fee-shares-in-the-idl)), and so are `DECAY_CREDIT_WINDOW` and `MIN_LIQUIDITY`, which the demo's model of the cap reads ([`POOL4-30`](../decisions.md#pool4-30-what-a-swap-that-moves-the-cap-reports)), and `WALL_THRESHOLD`, `KEEPER_TIP_CAP`, `FLOOR_CRAWL_BPS`, `REF_STEP_BPS` and `REF_STEP_WINDOW`, which its models of the wall and its guard read ([`POOL4-35`](../decisions.md#pool4-35-the-walls-constants-in-the-idl)).
There is no admin and no settings account.

Every decision here is a default that MetalLegBob may change (the map's standing rule of 2026-11-10), so each policy value lives in exactly one place:

- the constants above, all in one module of the program (`config.rs`), which nothing else in the code repeats;
- a market's creation parameters, for everything a creator chooses;
- Aviary's create form, for the pre-filled values.

Changing a fee, cap, split, limit or default is then one edit in one of those places before a deployment.

`DESIGNER_RECIPIENT` is unset because IMD and Adam have no known Solana address (2026-11-10).
The designer share builds up in each market from its first swap and waits there; the owner asks Adam for an address, and a program upgrade sets the constant, which must happen before the program is frozen.
`DESIGNER_RECIPIENT` and `SUITE_TREASURY` are published in the IDL as well, where the demo reads the wallets fee slots 1 and 2 are paid to ([`POOL4-40`](../decisions.md#pool4-40-the-fee-slots-wallets-in-the-idl)).
So that slot 1's payout is tested before the constant is set, the program has a `test-designer-recipient` feature that sets it to a test key nobody holds; only CI's extra test build turns it on, and that build has a program id of its own, so deployed at the program's address it would refuse every instruction ([`POOL4-39`](../decisions.md#pool4-39-testing-the-designer-slot-before-its-wallet-is-set)).

## Markets

### Shape

- Exactly two mints: index 0 is the token and index 1 is wrapped SOL (`So11111111111111111111111111111111111111112`), which is the order `pipeline_market_info` reports.
- Prices below are in lamports per token unit, the token's smallest unit.

### Addresses

- A market created through the router has a fresh keypair as its market state (metadata `init.market_state` is `new_keypair`), as in the tax AMM and for the same reason: a key derived from only some parameters could be taken first by a market with bad ones.
- The vault authority is the PDA `["authority", market_state]` of the program; it signs every transfer and burn out of the vaults of a market created through the router.
  A program can sign for a PDA only if its account is passed in, so `pipeline_resolve_accounts` lists it, read-only, after the output vault, and `pipeline_swap` checks it against the stored bump ([`POOL4-24`](../decisions.md#pool4-24-the-vault-authority-in-a-swap), owner, 2026-11-12; the tax AMM does the same).
- Each vault is a token account at the PDA `["vault", market_state, mint]`, owned by the vault authority, or by the market state itself for a market `pipeline_seed_liquidity` created (below).
- So the vaults and the router's market and fee accounts can all be computed before `create_market` is sent, as for the tax AMM.
- A market created through `pipeline_seed_liquidity` lives at the PDA `["seeded", seeder, token_mint, wsol_mint]`, with its vaults and authority derived from that address in the same way.
  Its market state, a PDA that can sign, owns both vaults itself, with no delegate and no close authority, and signs every transfer and burn out of them, as Pipeline UBC requires of every vault a market it graduates into declares ([`POOL4-77`](../decisions.md#pool4-77-who-holds-a-seeded-markets-vaults), as the tax AMM does, `TAX-67`).
  It records that in `vaults_held_by_state` and the bump of its own address in `state_bump`, at layout version 2, which every earlier build refuses ("Market state"); a router-created market's keypair state can't sign, so it keeps its vault authority, at version 1.
  The vault authority is still stored, passed by every client and checked on every instruction, so the accounts are the same for every market, and it holds the stake vault on every market ("What is staked and where").

### Creation parameters

`init_data` is the Borsh encoding of these fields, in this order (metadata `init.args` lists them the same way):

| Field | Type | Rule |
| --- | --- | --- |
| `fee_bps` | u16 | `MIN_FEE_BPS` to `MAX_FEE_BPS` |
| `wall_split_bps` | u16 | 0 to 10,000: the part of the market's share of each fee that goes to the buy wall |
| `fee_recipient` | pubkey | A wallet; the default (all-zero) key only when `wall_split_bps` is 10,000 |
| `reward_share_bps` | u16 | 0 to `MAX_REWARD_SHARE_BPS` |
| `rewards_recipient` | pubkey | A wallet; the default key exactly when `reward_share_bps` is 0 |
| `cap_floor_bps` | u16 | `MIN_CAP_FLOOR_BPS` to 10,000, of the seeded tokens |
| `cap_decay_bps` | u16 | 0 to `MAX_CAP_DECAY_BPS`, of the seeded tokens a day; 0 switches the ratchet off |
| `seeder` | pubkey | The only signer the seed action accepts; must not be the default key |

- None of these can change after creation, except through a recipient's own handover (see "Recipients").
- Neither recipient may be one of the market's own addresses, which a handover refuses too (`POOL4-52`): creation through either path refuses one with `NotAWallet`, since no key signs for a token account any of them owns ([`POOL4-78`](../decisions.md#pool4-78-a-recipient-among-the-markets-own-addresses-at-creation)); the rewards recipient may be the market's stake pool.
- Aviary's create form pre-fills IMD's own launch values: a 1% fee, a 15% reward share, a cap floor of 20% and a cap decay of 20% a day; they are defaults of the form only, kept in one place there.
- `pipeline_init_market` refuses anything that breaks a rule, checks the token mint against the mint rules, checks that the market signer is the router's PDA `["market", program, market_state]` and stores it, creates both vaults idempotently, and records the creation slot and Unix time.
- `pipeline_seed_liquidity` takes the same fields in `SeedRequest.data`, with `seeder` ignored because the calling program's PDA is the seeder.

### Mint rules

- The token is an SPL Token or Token-2022 mint.
- Its mint authority and its freeze authority must both be removed by the time the market is seeded.
  A live mint authority could mint and sell into the curve and the buy wall, and would make the burns meaningless; a live freeze authority could freeze the market's vault.
  The tax AMM allows both because USDC has them; a token on the buy wall AMM has no such need.
- A Token-2022 token with a transfer hook must have its hook cleared by the time the market is seeded, like the mint and freeze authorities: both its hook program and its hook authority unset, the state a contained token reaches after its unlock, unless its hook is the containment hook with the mint's unlock PDA as its hook authority, a contained token being seeded into its home market ([`POOL4-48`](../decisions.md#pool4-48-a-transfer-hook-at-the-seed), as changed by [#316](https://github.com/imDev2023/testing-pipeline/issues/316); see "With the containment hook").
  Whoever could still set any other hook, or upgrade or configure the hook program it names, could make it refuse every sell but their own once holders have bought, and sell into the curve and the buy wall themselves, a freeze that spares one wallet.
  Once both are unset Token-2022 can never set them again, so no hook ever runs on such a market's token; a token without the extension is unaffected.
  The containment hook's authority is a PDA that only the hook signs as and that it uses only to clear the hook for good, and its allow rule passes every trade in the home market; the rule is the tax AMM's own (`tax_amm::mint_levers::check_transfer_hook`), which the seed calls, so it and the hook's address are written once.
  Creation still accepts a live hook, and the seed refuses any other with `TransferHookLive`, since the hook can be cleared between the two and could be changed until the seed.
- A Token-2022 token may carry only the suite's allowlist of mint extensions, the tax AMM's ([`tax-amm.md`](tax-amm.md), "Mint rules"), which lives in the shared `programs/mint-rules` crate; the buy wall AMM calls that crate and keeps no copy of the list.
  Every other extension is refused at creation, including any the program does not recognise.
- `pipeline_seed_liquidity` refuses a contained token, one whose hook is the containment hook and not yet cleared, with `ContainedMintNotSeeded`, before anything moves ([`POOL4-75`](../decisions.md#pool4-75-a-contained-token-at-a-launchpads-graduation)): its home market is created through the router, bound and then seeded with `seed` (see "With the containment hook"), so a graduation's transfer into a market no config records could never land; `pipeline_check_seed` refuses it at the launch the same way.
- In Pipeline's trust flags a seeded market's token can therefore only ever show `token-2022`, and, for a contained token until its unlock, `transfer-hook` and `transfer-hook-authority`, which mark a hook program or a hook authority that is still set.

### Creating a market

One transaction, as Pipeline's guide recommends:

1. The router's `create_market` with the creation parameters, signed by the creator and the market state keypair.
2. The router's `init_fee_account` for each of the two mints.
3. The `seed` action, signed by the seeder.

A launchpad graduating a token instead calls `pipeline_seed_liquidity`, then the router's `register_existing_market` and `init_fee_account` for each mint, in one transaction.

### The seed

- `seed { token_amount: u64, sol_amount: u64 }` is a custom action signed by the market's `seeder`, from token accounts the seeder owns, allowed once.
- It records what actually arrived in each vault, `x` token units and `y` lamports, and opens the market:
  - `sqrt_price = floor(sqrt(y × 2^128 / x))`;
  - `liquidity = min(floor(x × sqrt_price / 2^64), floor(y × 2^64 / sqrt_price))`, the most both amounts can back at that rounded price, so the ledgers cover the curve from the start (the plain `sqrt(x × y)` can exceed them by a unit);
  - `pool_tokens = x`, `pool_sol = y`, `seeded_tokens = x` and the inventory cap is `x`;
  - `cap_floor = max(1, floor(x × cap_floor_bps / 10,000))` and `cap_decay_per_day = floor(x × cap_decay_bps / 10,000)`;
  - the wall's reference, floor and last close all start at `sqrt_price`, and every clock field at the current time.
- It is refused unless the token's mint and freeze authorities are removed, `y` is at least `MIN_SEED_LAMPORTS`, `sqrt_price` is between `MIN_OPENING_SQRT_PRICE` and `MAX_OPENING_SQRT_PRICE`, and `floor(cap_floor × sqrt_price / 2^64)` is at least `MIN_LIQUIDITY`, so the curve stays usable even with its cap at the floor.
- Until the seed, quotes and swaps are refused.
- `pipeline_seed_liquidity` seeds and opens the market in the same call, taking at most `amounts[i]` from each escrow, and returns `SeedResult { taken, lp_amount: 0 }`; the LP recipient is ignored.
  It is created and opened by the same code as a market created through the router and seeded by `seed`, under every creation rule, mint rule and seed rule, and emits the same two events, `MarketCreated` (with the calling program's PDA as its seeder) and `MarketSeeded` ([`POOL4-29`](../decisions.md#pool4-29-how-a-seed-request-is-checked)).
  It refuses a request without exactly two amounts, the token's then wrapped SOL's (`BadSeedAmounts`), `data` that is not exactly the creation parameters, and escrows the seeder does not own, as `seed` requires of the seeder's accounts; `taken` is what it measured leaving each escrow.
  Any signer may call it directly, a wallet included, and becomes its market's seeder; the address keyed by the seeder is what keeps one launchpad from taking another's market first.
- `pipeline_check_seed`, Pipeline's read-only companion of `pipeline_seed_liquidity`, which Pipeline's launch curve calls when a token launches and requires of every graduation target, answers whether that call would accept a `SeedRequest` on these mints ([`POOL4-74`](../decisions.md#pool4-74-answering-pipeline_check_seed)): it takes Pipeline's four accounts (the token, its token program, wrapped SOL and SPL Token), all read-only, none signing, with the same Anchor constraints `pipeline_seed_liquidity` puts on them, and runs the seed's own validation (`seed_request.rs`), which `pipeline_seed_liquidity` runs first, so the two give the same answer and the same error.
  It refuses the amounts and the data as the seed does, every creation rule, the mint rules, the token's live mint authority, freeze authority or transfer hook, a contained token, and the opening rules on the amounts offered (`MIN_SEED_LAMPORTS`, the opening price's bounds, the cap floor's liquidity), which are what a graduation brings since the mint rules allow no transfer fee; it writes nothing and returns nothing when it accepts.
  What exists only at graduation it can't see: the seeder and its escrows, the payer's SOL and the market's own address, so a launch whose recipient is one of the seeded market's own addresses (`POOL4-78`), computable only from the launchpad's seeder, passes the check and is refused at graduation, and Pipeline's launchpad then refunds its buyers once graduation's window closes (its strategy guide, section 9); only the launcher chooses that data.
  Nothing it checks on the token can turn from accepted to refused before graduation (Token-2022 adds no extension to a mint that exists and never sets an authority that is none again), and a launchpad offers at graduation at least the amounts it asked about, so the least SOL and the cap floor's liquidity pass then too.
  Pipeline UBC's price only rises between its check and its graduation, so only the highest opening price could be crossed, by a launch priced just under 2^48 lamports a token unit, which takes a supply of a few tens of thousands of units.
- Tokens or SOL sent to a vault outside a swap or the seed are donations: never credited as input, never paid out.

## Pricing

Exact-in only: `pipeline_market_info` reports `supports_exact_out = false`, and an exact-out quote or swap is refused.

### What is stored

Square-root prices are unsigned Q64.64 numbers held in 128 bits: the square root of the price, times `Q = 2^64`.

| Field | Meaning |
| --- | --- |
| `sqrt_price` | The current square-root price, `s` below |
| `liquidity` | The curve's liquidity `L`; the curve holds `L × Q / s` token units and `L × s / Q` lamports |
| `wall_liquidity` | The buy wall's liquidity `W`; 0 when no wall is placed |
| `wall_top` | The square-root price at and below which the wall trades |

The buy wall is one stretch of liquidity from `wall_top` down to zero, as in IMD's design.
At or above `wall_top` it is all SOL, `W × wall_top / Q` lamports; below it, it has bought tokens and holds `W × s / Q` lamports.
A wall is placed exactly when `W` is above 0; a `wall_top` with no liquidity, which `place_wall` leaves when almost nothing is idle, trades as no wall ([`POOL4-33`](../decisions.md#pool4-33-when-a-wall-counts-as-placed)).
While the price is at or below `wall_top`, a trade moves through `L + W`; above it, through `L` alone.
So a trade crosses at most one boundary and is priced in at most two steps, with no square roots and no extra accounts.

### A sell

For `a` credited token units:

1. Start with `remaining = a`, `gross = 0` and `s = sqrt_price`.
2. Take up to two steps:
   - if a wall is placed and `s > wall_top`, the step uses `liq = L` and `target = wall_top`; otherwise `liq = L + W` and `target = MIN_SQRT_PRICE`;
   - `need = ceil(liq × Q × (s - target) / (s × target))`;
   - if `remaining >= need`, then `next = target` and `used = need`; otherwise `next = ceil(liq × Q × s / (liq × Q + remaining × s))` and `used = remaining`;
   - `gross += floor(liq × (s - next) / Q)`, `remaining -= used`, `s = next`, and stop when `remaining` is 0.
3. `fee = ceil(gross × fee_bps / 10,000)` and `out = gross - fee`.

### A buy

For `a` credited lamports:

1. `fee = ceil(a × fee_bps / 10,000)`; start with `remaining = a - fee`, `out = 0` and `s = sqrt_price`.
2. Take up to two steps:
   - if a wall is placed and `s < wall_top`, the step uses `liq = L + W` and `target = wall_top`; otherwise `liq = L` and `target = MAX_SQRT_PRICE`;
   - `need = ceil(liq × (target - s) / Q)`;
   - if `remaining >= need`, then `next = target` and `used = need`; otherwise `next = s + floor(remaining × Q / liq)` and `used = remaining`;
   - `out += floor(liq × Q × (next - s) / (next × s))`, `remaining -= used`, `s = next`, and stop when `remaining` is 0.

### Rules for both

- A quote or swap is refused when the input is 0, when `out` is 0, when a buy leaves nothing after the fee, or when input is left over because a price bound was reached.
- The trader always gets the worse side of every rounding: prices move no further than the input pays for, outputs round down and the fee rounds up.
- Intermediate maths uses 256-bit integers with checked operations; an overflow refuses the instruction.
  A division by two square-root prices divides once by their product, which always fits in 256 bits and gives the same floor or ceiling as dividing by one price at a time ([`POOL4-26`](../decisions.md#pool4-26-dividing-by-two-square-root-prices)).
- `pipeline_quote` and `pipeline_swap` call this one pricing function, so quotes include the fee and match swaps exactly, which `pipeline-check`'s `quote_matches_swap` verifies to the unit.
- Pricing reads no clock: everything time-based below runs after the output is decided, so a quote never depends on when it is asked.

### Credited input

- Input is credited with Pipeline's `credited_input`: what the input vault holds beyond what the market has recorded there, capped at what the router sent.
- What the market has recorded in a vault is the sum of every ledger kept in it (see "Ledgers"), not the curve's holdings alone.
- The input stays in the input vault for the whole swap, as Pipeline's guide asks.

### Bypass

- Refused, as for every strategy of ours ([ADR 0001](../adr/0001-our-strategies-refuse-bypass.md)): `pipeline_swap` accepts only the router's market signer stored at creation.
- So every trade pays Pipeline's fee, emits a swap event and counts in the market's counters.
- No custom action moves the price.
- The router lets a trader name the account its output goes to; the swap pays exactly that account exactly the quote, and refuses only the output vault itself as that account ([`POOL4-27`](../decisions.md#pool4-27-paying-a-swaps-output-to-another-wallets-account)).

## After pricing

`pipeline_swap` then updates the market in this order.
None of it changes the trade just priced.
`now` is the Clock's Unix time and every time difference saturates at 0.
Every stored time (`ref_time`, `floor_time`, `decay_time`) becomes the later of itself and `now`, so a clock that goes back never counts the same seconds twice ([`POOL4-51`](../decisions.md#pool4-51-the-markets-clocks-never-run-backwards)).

1. **Reference.**
   If the Clock's slot is later than `last_slot`: `dt = min(now - ref_time, REF_STEP_WINDOW)`, `step = floor(ref × REF_STEP_BPS × dt / (2 × 10,000 × REF_STEP_WINDOW))`, and `ref` moves toward `last_close` by at most `step`; then `ref_time = max(ref_time, now)` and `last_slot` is the slot.
   `last_close` is still the price the previous slot's trading ended at, so no trade in this slot can move the reference.
2. **Books.**
   A sell adds `a` to `pool_tokens` and takes `gross` from `pool_sol`; a buy adds `a - fee` to `pool_sol` and takes `out` from `pool_tokens`.
   The fee is split (see "The fee").
3. **Price.**
   `sqrt_price` and `last_close` become the new price.
   `low_since_placement` drops to the new price if that is lower (or takes it while it is 0, a market written before the field); no swap ever raises it, so it is always the lowest close since the last placement, which only `place_wall` resets, and the seed counts as a placement ([`POOL4-50`](../decisions.md#pool4-50-when-the-walls-floor-moves)).
4. **Floor.**
   The floor changes only at the slot's first update, when step 1 found the Clock's slot later than `last_slot`, with the `ref` step 1 left and the `last_close` step 1 read, the previous slot's close from before step 3 replaced it ([`POOL4-50`](../decisions.md#pool4-50-when-the-walls-floor-moves)).
   If `floor < ref`, `dt = min(now - floor_time, 86,400)` and `floor` rises by `floor(floor × FLOOR_CRAWL_BPS × dt / (2 × 10,000 × 86,400))`, but not above `ref`.
   Then `floor` drops to that `last_close` if it is lower, and `floor_time = max(floor_time, now)`, at every slot's first update whether or not the floor crawled ([`POOL4-32`](../decisions.md#pool4-32-when-the-floors-clock-moves)).
   In a slot already brought up to date the floor and `floor_time` stay as they are, so no trade can move the floor in its own slot, and the floor is never above the price the slot opened at.
   The floor reads only the previous slot's close, so a dip bought back within its slot leaves it up; the dip's low still caps the next placement, through `low_since_placement` ("`place_wall`" step 5), whatever trades between the dip and that placement.
5. **Decay credit.**
   `decay_credit = min(decay_credit + cap_decay_per_day × (now - decay_time), cap_decay_per_day × DECAY_CREDIT_WINDOW)` and `decay_time = max(decay_time, now)`, so the decay clock never runs backwards.
   The credit is in token-seconds, so nothing is lost to rounding, and at most one day's allowance ever builds up.
6. **The cap.**
   With `held = floor(L × Q / s)`:
   - **Ratchet**, when `held < cap`: the cap falls to `max(held, cap - floor(decay_credit / 86,400), cap_floor)`, with the subtraction saturating at 0, and `decay_credit` drops by 86,400 for every token unit the cap fell.
     This runs after a sell as well as a buy, whenever the curve ends below the cap ([`POOL4-31`](../decisions.md#pool4-31-the-ratchet-after-a-sell)).
     Every unit the cap fell joins `cap_fall_unmatched`, the cap's fall that no trim has matched yet, which never holds more than one day's allowance, `cap_decay_per_day`, as the decay credit never builds up more (review finding R2-01): what a fall would add beyond it is never rewarded, so no single trim draws on days of others' buying.
   - **Trim**, when `held > cap`: `new_L = max(floor(cap × s / Q), MIN_LIQUIDITY)`, and if that is below `L`, the curve gives up `held - ceil(new_L × Q / s)` token units and `floor(L × s / Q) - ceil(new_L × s / Q)` lamports (0 if negative).
     Both leave the pool ledgers: the tokens join `retired_tokens`, the SOL joins `idle_sol`, and `L` becomes `new_L`.
     Of the tokens, `min(tokens, cap_fall_unmatched)` are matched by the cap's fall: they move from `cap_fall_unmatched` into `retired_rewardable`, the part of `retired_tokens` that earns the reward share ([`POOL4-49`](../decisions.md#pool4-49-which-retired-tokens-earn-the-reward-share)).
     `sqrt_price` is untouched, so a trim never moves the price.
7. **Counters** (see "Counters").

The halving in steps 1 and 4 turns a rate on the price into a rate on its square root.

### What these do

- The ratchet is IMD's at its deployed setting: a buy lowers the cap by all the room it opens, limited by the cap decay and the cap floor.
- IMD's hook lets decay allowance build up without limit while a market is idle; ours stops at one day's worth, so a long-idle market's cap can never drop many days at once.
- The reward share is paid only on trimmed tokens the cap's own fall matched, so over a market's life the rewards never exceed `reward_share_bps` of `seeded_tokens - cap_floor`, the budget its creator published; a trim from a cap that has not fallen (a dip sold into a tight cap), the tokens a closed wall bought and `place_wall`'s dust all burn whole, and a market with no cap decay pays no rewards ([`POOL4-49`](../decisions.md#pool4-49-which-retired-tokens-earn-the-reward-share)).
- The wall's floor follows IMD's guard, slot by slot: at a slot's first update it drops to the price the slot opened at, the previous slot's close, and it rises about 4% a day toward a reference that lags the price, but never above that close.
  The wall can never be placed above the floor, nor above the lowest close since the last placement, nor in a slot a swap has already run in, so pumping the price and placing the wall high earns nothing, a dip bought straight back inside one slot never drags the floor down, and no trade can lift the floor in its own slot, so a quiet spell's crawl never lifts it above the price a buy started from when that buy opens its slot ([`POOL4-50`](../decisions.md#pool4-50-when-the-walls-floor-moves)).
  The placement cap closes a back-run of a fall across one slot boundary: a third party dumps in a slot, which trims the curve and leaves its SOL idle, the back-runner buys the price back to the floor in the same slot, so the floor stays up in the next, and then calls `place_wall` and sells into the wall; the wall now goes no higher than the dump's low, so the back-runner sells into the curve alone and the round trip never pays.
  A swap between the dump and the placement cannot clear that cap, since only a placement resets the low (code review finding 1: when the cap was the last traded slot's low, a tiny swap first in the next slot reset it to about the floor).
  What remains is griefing, which nobody profits from inside the market: a dip bought back in one slot has the next `place_wall` put the wall at the dip once, until idle SOL refills to `WALL_THRESHOLD` and a keeper places it again at the floor, and a dip held across a slot boundary lowers the floor itself (review finding R2-02).
- IMD's rates are per Ethereum block; ours are per second, because Solana's slot times vary.

## The fee

For each swap's `fee`, in lamports:

- `designer = floor(fee × DESIGNER_SHARE_BPS / 10,000)`, added to `fees_designer`;
- `suite = floor(fee × SUITE_SHARE_BPS / 10,000)`, added to `fees_suite`;
- the market's part is the rest: `to_wall = floor(rest × wall_split_bps / 10,000)` joins `idle_sol`, and what is left is added to `fees_recipient`.

Traders pay this fee on top of Pipeline's 0.25%.
Since Pipeline 0.3 the router also takes its 0.25% in SOL both ways (`BAR-44`): on a buy from the SOL sent in, and on a sell out of the SOL the sell brings back, so a seller keeps `out` less Pipeline's fee.
Taking it in SOL in both directions means no recipient is ever paid in the token, so none has tokens to sell, and no fee payout passes through a transfer hook.
Nothing is paid out during a swap, so a swap needs no recipient accounts and a broken recipient account can never block trading.

## Ledgers

The market state keeps one ledger per claim on a vault:

| Vault | Ledgers |
| --- | --- |
| Token | `pool_tokens` (the curve's and the wall's), `retired_tokens` (waiting to be burned and split; `retired_rewardable` of it earns the reward share), `rewards_owed` |
| Wrapped SOL | `pool_sol` (the curve's and the wall's), `idle_sol` (waiting to be placed as the wall), `fees_recipient`, `fees_designer`, `fees_suite` |

These always hold, and the tests check them after every instruction:

- Each vault's balance is at least the sum of its ledgers.
- `pool_tokens` and `pool_sol` cover everything the curve and the wall could ever pay out at the current price.
- The curve never holds more tokens than the inventory cap after a swap, except where `MIN_LIQUIDITY` stopped a trim.
- The inventory cap never rises and never falls below the cap floor.
- `retired_rewardable` never exceeds `retired_tokens`, `cap_fall_unmatched` never exceeds `cap_decay_per_day`, and every unit in `cap_fall_unmatched`, in `retired_rewardable` or settled as rewardable is a unit the cap has fallen since the seed, so the rewards owed and paid never exceed `reward_share_bps` of how far the cap has fallen.
- The wall's floor is never above the reference, and never above the previous slot's close (`last_close` at the slot's first update); it changes only at a slot's first update.
- A placed wall's top is never above the price at placement, the floor, nor the lowest close since the last placement (`low_since_placement`, when not 0).

## Keeper jobs

Four permissionless custom actions; anyone may call them at any time, and our keeper runner does.
None moves the price.

### `place_wall`

It runs only in a slot no swap has run in yet, and is refused with `SwapThisSlot` when `last_slot` is the Clock's slot, that is when a swap, or the seed, ran in it ([`POOL4-50`](../decisions.md#pool4-50-when-the-walls-floor-moves)).
In a later slot it first brings the floor up to date with "After pricing" step 4's rule against the stored `ref` and `last_close`, without step 1's reference step first, and leaves `last_slot`, `ref` and `ref_time` alone, so a swap later in the same slot still runs steps 1 and 4, where the floor's update then changes nothing.
Since only a swap moves the price, `last_close` is the price at placement, so the floor it places under is never above it.
That update reads the stale `ref`, since the slot's reference step waits for a swap, so the floor's crawl is capped there and spends its time; it is not the same as a swap's first update, and can only leave the floor at or below where that update would, never above (review finding R2-04).
Step 5 places no higher than `low_since_placement`, the lowest close since the last placement, and then resets it to the price at placement, so the next placement is capped by the closes after this one.
Then:

1. `converted` is the SOL the placed wall has spent buying tokens: `wall_sol_placed - floor(W × min(s, wall_top) / Q)`, or 0 with no wall.
   The call is refused unless `idle_sol` or `converted` is at least `WALL_THRESHOLD`.
2. The old wall is closed at the current price: its SOL moves from `pool_sol` to `idle_sol` and the tokens it bought, `floor(W × Q × (wall_top - s) / (wall_top × s))` when `s < wall_top`, move from `pool_tokens` to `retired_tokens`, never to `retired_rewardable`, so they burn whole ([`POOL4-49`](../decisions.md#pool4-49-which-retired-tokens-earn-the-reward-share)).
3. Rounding dust follows: whatever `pool_sol` and `pool_tokens` hold beyond the curve's own holdings, rounded up, joins `idle_sol` and `retired_tokens`, and burns whole too.
4. The caller is tipped `min(KEEPER_TIP_CAP, floor(work × fee_bps / 10,000), idle_sol)` lamports from `idle_sol`, where `work` is the larger of `converted` and the idle SOL from step 1 if that reached the threshold.
   This is IMD's rule: the tip never exceeds the fee the market earned on the work, so faking work never pays.
   It is paid in wrapped SOL to a token account the caller names.
5. The wall is placed with everything left: `wall_top = min(s, floor, low_since_placement)`, where a `low_since_placement` of 0 (a market written before the field) caps nothing ([`POOL4-50`](../decisions.md#pool4-50-when-the-walls-floor-moves)), `W = floor(idle_sol × Q / wall_top)`, `wall_sol_placed = floor(W × wall_top / Q)`, and `idle_sol` moves into `pool_sol`; then `low_since_placement` becomes `s`.

The caller signs, and the tip account may be any wrapped SOL account but the market's own SOL vault; the metadata's form names the caller's own.
It emits `WallPlaced` (the caller, the tip account, `converted`, what closing the old wall moved, the dust, the tip and the new wall), and the lifetime total of tokens the wall bought grows by what each closed wall bought ([`POOL4-34`](../decisions.md#pool4-34-what-place_wall-takes-and-reports)).

### `settle`

- Splits `retired_tokens`: `floor(retired_rewardable × reward_share_bps / 10,000)` joins `rewards_owed`, the rest of `retired_tokens` is burned from the token vault, and both `retired_tokens` and `retired_rewardable` become 0 ([`POOL4-49`](../decisions.md#pool4-49-which-retired-tokens-earn-the-reward-share)).
- Refused when there is nothing retired.
- No tip.
- A burn calls no transfer hook, so no hook can refuse it.
- Nobody signs it but whoever pays the transaction fee, since it pays nobody ([`POOL4-38`](../decisions.md#pool4-38-who-signs-the-payouts-and-what-they-report)).
- Like `pay_rewards` and `sweep_fees`, it is refused with `MarketNotOpen` until the market is seeded.
- It emits `Settled` (what was retired, the part of it that earned the reward share, what was burned and added to the rewards owed, the rewards owed after and the lifetime total burned), and the lifetime total of tokens burned grows by what it burns.

### `pay_rewards`

- Sends all of `rewards_owed` to the rewards recipient's associated token account for the token, created if missing at the caller's expense, forwarding transfer-hook accounts.
- Refused when nothing is owed.
- No tip.
- It is separate from `settle` so that burns never wait on a transfer a broken recipient account might refuse.
- It is refused with `RewardsAreStaked` when the rewards recipient is the market's stake pool, whose share `stream_rewards` moves instead (see "Staking").
- It emits `RewardsPaid` (the recipient, its token account, the amount and the lifetime total paid), and the lifetime total of rewards paid grows by what it pays.

### `sweep_fees { slot }`

- Pays one slot's whole ledger in wrapped SOL to the associated token account of that slot's wallet, created if missing at the caller's expense: slot 0 is `fees_recipient` to the fee recipient, slot 1 is `fees_designer` to `DESIGNER_RECIPIENT`, slot 2 is `fees_suite` to `SUITE_TREASURY`.
- Slot 1 is refused while `DESIGNER_RECIPIENT` is unset; the SOL waits in the vault.
- Each slot is paid separately, so one broken account never holds up the others.
- No tip.
- A recipient unwraps by closing the account (Aviary offers this).
- It emits `FeesSwept` (the slot, the wallet, its token account and the amount).

### The recipient's token account

How `pay_rewards` and `sweep_fees` name and check the account they pay ([`POOL4-37`](../decisions.md#pool4-37-how-a-payout-names-and-checks-its-recipients-account)):

- The caller signs and names the recipient's wallet, which must be the one the market (or, for slots 1 and 2, the program) names; metadata forms cannot read a market state, so the forms take it as an input.
- Only the wallet's associated token account for the mint is paid, the address every wallet and Aviary compute.
- One that does not exist, because it was never created, was closed, or only holds lamports someone sent to its address, is created at the caller's expense.
- One that exists but whose owner is no longer the wallet (SPL Token lets an account's owner hand it to another wallet) is refused with `RecipientAccountNotTheirs`, since paying it would pay someone else; only that payout waits, and the recipient can hand its role to another wallet.

### For the keeper runner

The runner is not specified yet (the map's "Not yet specified"); what it needs from here:

| Job | Run it when |
| --- | --- |
| `place_wall` | `idle_sol` or the wall's `converted` reaches `WALL_THRESHOLD`, checked after each swap event on the market, and sent at the start of a slot later than that swap's, since in a slot a swap already ran in it is refused with `SwapThisSlot`; that refusal means "try again in a later slot", so the runner retries it from the next slot and never counts it as a failure (`docs/spec/keeper-runner.md`, review finding R2-03) |
| `settle` | `retired_tokens` is above 0, at most hourly for each market |
| `pay_rewards` | `rewards_owed` is above 0 and the rewards recipient is not the market's stake pool, daily |
| `stream_rewards` | `rewards_owed` is above 0 and the rewards recipient is the market's stake pool, daily (see "Staking") |
| `sweep_fees` | A slot's ledger is above 0, daily; slot 1 only once `DESIGNER_RECIPIENT` is set |

`pay_rewards` needs no transfer-hook accounts except on a contained token's home market, since no other seeded market's token has a live hook ([`POOL4-48`](../decisions.md#pool4-48-a-transfer-hook-at-the-seed)), so the metadata form pays every other market; for a token with a live hook the runner, like Aviary, resolves the hook's accounts from its validation account and passes them after the action's own, and it does not send `stream_rewards` while the token is contained, since the hook refuses it until the unlock (`HOOK-60`): it reads the token's mint beside the market state and counts the token contained while its transfer hook program is the containment hook ([`SUITE-79`](../decisions.md#suite-79-keeper-runner-a-contained-tokens-home-market), built by [#375](https://github.com/imDev2023/testing-pipeline/issues/375)); a payout refused for any other reason makes the job fail like any other, changing nothing.
A contained token's home market never owes a wallet rewards while contained, since `bind` takes only a market whose reward share is 0 or goes to its stake pool (`HOOK-71`), so `pay_rewards` with the hook's accounts is what another caller would need rather than a case the runner meets; what it meets is `stream_rewards` held while `rewards_owed` grows, then sent with the whole backlog in the first daily pass after the unlock.

A payout into a recipient account that does not exist makes the caller pay its rent, and a recipient that closes its account after each payout gets that rent back each time, so the runner should skip a payout whose ledger is worth less than that rent while the account is missing.

## Recipients

- `set_fee_recipient { new }` is signed by the current fee recipient, and `set_rewards_recipient { new }` by the current rewards recipient; `new` must not be the default key.
- `new` must not be the role's current wallet (refused with `SameRecipient`), nor one of the market's own addresses: its market state, its vault authority, either vault, the stake vault, the program, the router's Market account (the market signer PDA, `["market", program, market_state]` under Pipeline) or either mint, nor for the fee recipient the stake pool (refused with `NotAWallet`), since no key signs for a token account any of them owns and the role's income would be stranded there ([`POOL4-52`](../decisions.md#pool4-52-which-wallets-a-role-may-be-handed-to)).
  Any other key is accepted in one step, so a mistyped wallet remains the holder's own risk.
- What the role is owed follows it to the new wallet.
- The rewards recipient may hand its role to the market's stake pool, which streams the reward share to stakers from then on and can never hand it on (see "Staking").
- A market created with no fee recipient or no rewards recipient never gets one.
- Nobody else can change a recipient, and nothing else about a market can change.
- A handover may happen at any time, before the seed as well, and emits `RecipientChanged` (which role, the old wallet and the new) ([`POOL4-38`](../decisions.md#pool4-38-who-signs-the-payouts-and-what-they-report)); since a handover to the current wallet is refused, the old and the new wallet always differ ([`POOL4-52`](../decisions.md#pool4-52-which-wallets-a-role-may-be-handed-to)).

## Staking

Holders of a market's token stake it in the market's stake pool and earn the market's reward share, streamed to them over time.
Specified on 2026-12-06 in [Buy wall AMM: staking with streamed rewards for a market's reward share](https://github.com/imDev2023/testing-pipeline/issues/315), when the owner released the map's "Not yet specified" items; every choice below is a default MetalLegBob may change ([ADR 0008](../adr/0008-staking-lives-in-the-buy-wall-amm.md)).

### What is staked and where

- What is staked is the market's own token, mint index 0, and the rewards are the same token.
- Each market has at most one stake pool, a fixed-size account of the program at the PDA `["stake_pool", market_state]` ([`POOL4-61`](../decisions.md#pool4-61-what-is-staked-and-where-it-is-held)).
- Staked tokens and the rewards streaming to stakers are held in the stake vault, a token account at the PDA `["stake_vault", market_state]` owned by the market's vault authority, which signs every transfer out of it, as it does for the market's own vaults.
- Each staker's stake is a stake position, a fixed-size account of the program at the PDA `["stake", market_state, owner]`, one per wallet and market, which the staker pays the rent of and gets back when the position empties.
- So every staking account can be computed from the market state and the wallet alone, as metadata forms need (`pda:strategy:str:stake_pool,key:market_state` and so on).
- Tokens sent to the stake vault outside `stake` and `stream_rewards` are donations: never credited, never paid out, as for the market's vaults.

### Where the rewards come from

- Nothing changes in the fee split or in how the reward share is earned: `settle` still adds the reward share of the matched trimmed tokens to `rewards_owed`, in the token, from the trims ("After pricing" step 6, [`POOL4-49`](../decisions.md#pool4-49-which-retired-tokens-earn-the-reward-share)).
- A market's reward share goes to its stakers exactly when its rewards recipient is its own stake pool's address ([`POOL4-62`](../decisions.md#pool4-62-how-a-markets-reward-share-reaches-its-stakers)).
- A new market chooses that at creation, by naming the stake pool's address, which is computable before `create_market` as the market state's is, as `rewards_recipient`.
- A market that exists turns it on by its rewards recipient handing the role to the stake pool's address with `set_rewards_recipient`.
- Either way it is for good: no key signs for the stake pool's address, so nobody can hand the role on again, and stakers can count on the share for the market's life.
- For such a market `pay_rewards` is refused (`RewardsAreStaked`), since its payout into the stake pool's own associated token account would strand the share, and the keeper job `stream_rewards` moves the share into the stake vault instead.
- Staking opens only for a market that will feed it ([`POOL4-62`](../decisions.md#pool4-62-how-a-markets-reward-share-reaches-its-stakers), review finding S006 of [#326](https://github.com/imDev2023/testing-pipeline/issues/326)): `open_staking` is refused for a market with a reward share of 0 (`NoRewardShare`), for one whose rewards recipient is not yet its stake pool (`RewardsNotStaked`), and for one that can earn no more reward share, nothing owed or pending and a cap that can fall no further (`NoRewardBudget`).
  A market that turns staking on therefore hands the role to the stake pool first, and anyone then opens the pool, so nobody stakes into a pool its rewards recipient never feeds.
- A market's reward budget left is `rewards_owed + floor(reward_share_bps × (retired_rewardable + cap_fall_unmatched + future_fall) / 10,000)`, where `future_fall` is `cap - cap_floor` if the cap decays and 0 if it never does.
  It bounds every reward share the market can still earn, since each `settle` floors its own split and the matched trims never exceed the cap's fall ([`POOL4-49`](../decisions.md#pool4-49-which-retired-tokens-earn-the-reward-share)), so a market whose cap does not decay, whose floor is the whole seed, or whose cap has reached its floor with nothing pending earns nothing to stream.
- A budget that runs out after the pool opens is the market's natural end: the stream releases what it holds and nothing more arrives, which is why Aviary shows the budget left beside the rate.

### The stream

- Rewards are released linearly over `STREAM_SECONDS`, 7 days ([`POOL4-63`](../decisions.md#pool4-63-the-streaming-curve)).
- Each arrival joins what has not been released yet, and the whole then streams evenly over a window that mixes what was left of the stream's window and `STREAM_SECONDS` by their amounts: `max(1, floor((stream_unreleased × left + amount × STREAM_SECONDS) / (stream_unreleased + amount)))` seconds from the arrival, where `left` is what remained of the window, at most `STREAM_SECONDS` ([`POOL4-63`](../decisions.md#pool4-63-the-streaming-curve), review finding S005 of [#326](https://github.com/imDev2023/testing-pipeline/issues/326)).
- So each part keeps about its own share of the window: an arrival of a few units barely moves the end, the window never shortens and never runs past `STREAM_SECONDS` from the arrival, and a daily `stream_rewards` keeps a steady flow that follows the market's trimming with a lag of about 3.5 days on average.
  Until 0.2.1 each arrival restarted the whole window for everything left, so anyone who made the market owe a unit and called `stream_rewards` could stretch the stream, and a third of a week's arrival was still unreleased a week later.
- A small arrival late in a window shares the time that remains, so it releases faster than 7 days, and a stake made just for it earns at most its stake's part of that small arrival.
- The stream's timing can be nudged by someone who pays a transaction fee per nudge, an accepted Low (answer 2a of the owner on [#326](https://github.com/imDev2023/testing-pipeline/issues/326), 2026-12-09, a default MetalLegBob may change), though never how much it pays out in all, nor anyone's stake:
  - each release rounds down, so a stream smaller than about a million base units, brought up to date at well-chosen moments, releases nothing until its last hours and a staker who arrives late takes most of it, about 0.23 SOL of fees for a 10,000-unit stream, which matters only for tokens with 0 to 2 decimals (review finding S012);
  - the weighted window rounds down too, so an arrival smaller than about the stock over the seconds left moves the end by nothing, and someone who makes the market owe many tiny amounts can shorten the window, bringing the average lag from 3.5 days to about 0.8 days for about 0.43 SOL a day (round 2 finding R2-01).
- While nothing is staked the stream pauses: its end moves later by the time that passes, so no released reward is ever owed to nobody.
- What has been released is shared among stakers in proportion to their stake for the time they held it, through a reward-per-token accumulator.
- Staking just before an arrival earns no more than staking at any other time, since the arrival is released over the next 7 days, not at once, and staking for a moment earns a moment's share.

The pool keeps:

| Field | Meaning |
| --- | --- |
| `staked` | The tokens staked in all positions |
| `stream_unreleased` | Rewards that have arrived and not been released yet |
| `stream_end` | When the stream will have released all of `stream_unreleased`, at the current rate |
| `stream_time` | When the stream was last brought up to date |
| `reward_per_token` | The accumulator: released rewards per staked token unit, Q64.64, wrapping at 2^128 |
| `released_unsettled` | Released rewards not yet settled into any position |
| `owed_total` | Rewards settled into positions and not yet claimed |
| `streamed_in` | Lifetime total of rewards that have arrived |
| `claimed` | Lifetime total of rewards paid to stakers |

Each position keeps its `staked`, its own snapshot of `reward_per_token` (`reward_per_token_paid`), the rewards settled into it and not yet claimed (`owed`), when it first staked, and what it has claimed.

Every staking instruction first brings the stream up to date at `now`, the Clock's Unix time, and does nothing if `now` is not later than `stream_time`, so a clock that goes back never releases anything twice:

1. If `staked` is 0: if `stream_time < stream_end`, `stream_end` moves on by `now - stream_time`; then `stream_time = now`.
2. Otherwise, if `stream_time < stream_end`: `released = floor(stream_unreleased × (min(now, stream_end) - stream_time) / (stream_end - stream_time))`, which is all of `stream_unreleased` once `now` reaches `stream_end`; and if the end has passed with something still unreleased, which only an earlier build could leave with stakers present, `released` is all of it, since it was due by the end (code review of [#326](https://github.com/imDev2023/testing-pipeline/issues/326)); `released` moves from `stream_unreleased` to `released_unsettled`, and `reward_per_token` grows by `floor(released × 2^64 / staked)`, wrapping.
3. `stream_time = now`.

The first stake into a pool that holds something unreleased after its end with nothing staked, which only an earlier build could leave, gives it `STREAM_SECONDS` to stream over, so the next stakers earn it rather than nobody.

A position is settled before its stake changes or it claims: `pending = floor(position.staked × (reward_per_token - reward_per_token_paid) / 2^64)`, the difference taken modulo 2^128, moves from `released_unsettled` to the position's `owed` and to `owed_total`, and `reward_per_token_paid = reward_per_token`.

The wrapping accumulator is exact ([`POOL4-65`](../decisions.md#pool4-65-reward-accounting-and-its-rounding)): `2^64 × released_unsettled` is always at least the sum over the positions of `staked × (reward_per_token - reward_per_token_paid)`, the differences taken without the wrap, an invariant every step keeps.
So, with `released_unsettled` below 2^64, every staked position's true difference is below 2^128 and modular arithmetic gives it exactly, however much has streamed over the pool's life, and a settlement never takes more than `released_unsettled`, so it never refuses an exit.
The bound holds even though rewards claimed, sold and trimmed again can stream more than once, so it needs no bound on lifetime rewards; `proofs/staking_z3.py` proves it by induction over every sequence of steps (review findings S003 and S022 of [#326](https://github.com/imDev2023/testing-pipeline/issues/326)).
`released × 2^64` fits in 128 bits since a release is below 2^64, and `position.staked × difference` is computed in two 128-bit halves.

### Rounding and conservation

Rewards are never created or lost, and every rounding favours the pool ([`POOL4-65`](../decisions.md#pool4-65-reward-accounting-and-its-rounding)):

- `streamed_in = stream_unreleased + released_unsettled + owed_total + claimed`, always, exactly.
- The pending rewards of all positions together never exceed `released_unsettled`: each release adds `released` to it and at most `released` to what stakers are owed, since each staker's share is floored.
- So the stake vault always holds at least `staked + stream_unreleased + released_unsettled + owed_total`, and every staker can always take out their stake and what they are owed.
- What the floors leave in `released_unsettled` is dust that belongs to nobody: for each staker, at most one unit for each of its settlements plus its stake over 2^64 for each time the stream was brought up to date while it staked, which matters only for stakes near 2^64 units (review finding S021 of [#326](https://github.com/imDev2023/testing-pipeline/issues/326)).
- When the last position empties and `staked` returns to 0, the dust moves back into `stream_unreleased` as an arrival would, over the weighted window "The stream" gives, to stream to the next stakers; so no reward is lost for good, and a staker who comes next takes it over a fair window, not the seconds that were left (review finding S004 of #326 and its round 2; until 0.2.1 dust returned after the end waited for an arrival that, once a market's budget was spent, never came).
- A release rounds down and leaves its remainder in `stream_unreleased`, which the stream releases by `stream_end`.

### Claim and unstake

- No lockup and no cooldown: a staker may claim or unstake any amount of their stake at any time ([`POOL4-64`](../decisions.md#pool4-64-claim-and-unstake-rules)).
  The stream already makes a short stake earn only its short share, and a lockup would trap holders' tokens in a market whose promise is that every holder can always leave.
- `claim` pays the position's `owed` after settling it.
- `unstake { amount }` pays `amount` of the stake and all of the position's `owed`, in one transfer, so leaving never leaves rewards behind.
- A position that unstakes everything is closed and its rent returned to the staker; a position exists exactly while its stake is above 0.
- Both pay a token account of the token that the staker owns, which the staker names: its associated token account, created at the staker's expense if missing, or any other account of the token it owns ([`POOL4-64`](../decisions.md#pool4-64-claim-and-unstake-rules), review finding S002 of [#326](https://github.com/imDev2023/testing-pipeline/issues/326)).
  An account someone else owns is refused with `RecipientAccountNotTheirs`, the stake vault among them, and a missing account other than the staker's associated token account with `WrongAccount`.
  So a staker who handed its associated token account to another wallet (SPL Token lets an owner do that, with one signature a phisher may obtain) still leaves, into another account it owns; until 0.2.1 it could never claim or unstake.
  A recipient can hand its role on instead, so payouts to recipients still go only to the recipient's associated token account ("The recipient's token account").
  The metadata's `claim` and `unstake` forms name the staker's associated token account, as every wallet computes it; a staker whose associated token account belongs to another wallet leaves through a client that names another account it owns, which Aviary's staking panel is to offer ("In Aviary", [#327](https://github.com/imDev2023/testing-pipeline/issues/327); round 2 finding R2-02 of #326).
- Neither reads the market's status or the pool's count of open positions, which taking a stake out does not need, so no status a later build adds and no drift of the count can ever trap a stake (review findings S007 and S017 of #326).

### Instructions

| Action | Signer | Does |
| --- | --- | --- |
| `open_staking` | Anyone (pays the rent) | Creates the market's stake pool and stake vault; refused unless the market is seeded, its reward share is above 0, its rewards recipient is the stake pool and it has reward budget left, and if they exist |
| `stake { amount }` | The staker | Brings the stream up to date, creates the staker's position if missing or settles it, moves `amount` from the staker's token account into the stake vault and adds it to the position and to `staked` |
| `claim` | The staker | Brings the stream up to date, settles the position and pays its `owed` into a token account the staker owns; refused when nothing is owed |
| `unstake { amount }` | The staker | Brings the stream up to date, settles the position and pays `amount` of its stake with its `owed`, closing it when empty; refused for 0 or more than its stake |
| `stream_rewards` | Anyone, a keeper job | Moves all of `rewards_owed` from the market's token vault into the stake vault, counts it in the market's lifetime rewards paid, brings the stream up to date and adds it to `stream_unreleased`, with the window "The stream" gives; refused unless the rewards recipient is the stake pool and something is owed |

- Every one of them forwards transfer-hook accounts after its own where it moves the token, as the other actions do; only a contained token's needs any ([`POOL4-48`](../decisions.md#pool4-48-a-transfer-hook-at-the-seed)), and its hook refuses `stake` and `stream_rewards` until the unlock (`HOOK-60`), so staking a contained token's market opens only then.
- None reads or writes anything the price, the curve, the wall, the cap, the guard or the counters depend on: only `stream_rewards` writes the market state, and only `rewards_owed` and `rewards_paid`.
- `stake` takes the stake from a token account the staker owns or is a delegate of, credited to the signer's position either way; the metadata names their associated token account.
- Each emits an event: `StakingOpened`, `Staked`, `Claimed`, `Unstaked` (with whether the position closed) and `RewardsStreamed` (the amount, what remains unreleased and the stream's end).
- The handovers also refuse the stake vault as a wallet, and the fee recipient's handover refuses the stake pool, since no key signs for a token account either owns; the rewards recipient's handover accepts the stake pool, which is how a market turns staking on ([`POOL4-52`](../decisions.md#pool4-52-which-wallets-a-role-may-be-handed-to)).

For the keeper runner, `stream_rewards` is due when `rewards_owed` is above 0 and the rewards recipient is the stake pool, daily, in place of `pay_rewards`.

### Surviving an upgrade

Stakes must survive every upgrade, as markets must ([`POOL4-66`](../decisions.md#pool4-66-how-stakes-survive-an-upgrade)):

- The stake pool and every stake position follow the market state's three rules: a fixed size for good (`STAKE_POOL_SIZE`, `STAKE_POSITION_SIZE`), a fixed 8-byte discriminator written as bytes with a layout version after it, and fields at fixed offsets with a zeroed reserve that a later version may only append into.
- The stake vault is a plain token account, whose layout no upgrade of ours can change; like the market's vaults, what it holds is within reach of the program's upgrade authority until the program is frozen ([`POOL4-18`](../decisions.md#pool4-18-mainnet-upgrade-policy), the accepted H024, review finding S016 of [#326](https://github.com/imDev2023/testing-pipeline/issues/326)).
- The release gate also finds every stake pool and position of the program by its discriminator, refuses one of the wrong size, and on each pool replays `stream_rewards` when due, a stake, a claim and an unstake of everything for every position under the candidate and the deployed build, refusing a candidate that fails a step the deployed build passes or pays a step differently; a position must always be able to unstake everything ([`POOL4-68`](../decisions.md#pool4-68-how-the-release-gate-replays-stakes), "A release gate" below, since [#325](https://github.com/imDev2023/testing-pipeline/issues/325)).
- `tests/stake_layout.rs` checks every field of both layouts against the tables below.

The discriminators are the ASCII bytes `BWSTPOOL` and `BWSTAKER`, and layout version 1 is:

| Stake pool field | Offset | Size | Type |
| --- | --- | --- | --- |
| `discriminator` | 0 | 8 | bytes |
| `layout_version` | 8 | 1 | u8 |
| `bump` | 9 | 1 | u8 |
| `stake_vault_bump` | 10 | 1 | u8 |
| `market_state` | 11 | 32 | pubkey |
| `token_mint` | 43 | 32 | pubkey |
| `stake_vault` | 75 | 32 | pubkey |
| `staked` | 107 | 8 | u64 |
| `stream_unreleased` | 115 | 8 | u64 |
| `stream_end` | 123 | 8 | i64 |
| `stream_time` | 131 | 8 | i64 |
| `reward_per_token` | 139 | 16 | u128 |
| `released_unsettled` | 155 | 8 | u64 |
| `owed_total` | 163 | 8 | u64 |
| `streamed_in` | 171 | 16 | u128 |
| `claimed` | 187 | 16 | u128 |
| `positions` | 203 | 8 | u64 |
| `open_time` | 211 | 8 | i64 |
| `reserve` | 219 | 37 | bytes |

| Stake position field | Offset | Size | Type |
| --- | --- | --- | --- |
| `discriminator` | 0 | 8 | bytes |
| `layout_version` | 8 | 1 | u8 |
| `bump` | 9 | 1 | u8 |
| `market_state` | 10 | 32 | pubkey |
| `owner` | 42 | 32 | pubkey |
| `staked` | 74 | 8 | u64 |
| `reward_per_token_paid` | 82 | 16 | u128 |
| `owed` | 98 | 8 | u64 |
| `claimed` | 106 | 16 | u128 |
| `stake_time` | 122 | 8 | i64 |
| `reserve` | 130 | 30 | bytes |

`positions` counts the open positions, `open_time` is when `open_staking` ran, `stake_time` is when the position first staked, and a position's `claimed` counts what it has claimed while open.

### In Aviary

([`POOL4-67`](../decisions.md#pool4-67-how-aviary-shows-and-signs-staking))

- The buy wall panel shows, for a market whose rewards recipient is its stake pool, the total staked, what is left to stream and until when, the rate now in tokens a day, the lifetime totals streamed in and claimed, and for the connected wallet its stake and what it can claim now, the position's `owed` plus its pending rewards brought up to the Clock read in the same request, as the program would compute them.
- To a connected wallet whose associated token account for the token belongs to another wallet, it offers to claim or unstake into another account of the token the wallet owns, creating one with a fresh address if it has none (round 2 finding R2-02 of [#326](https://github.com/imDev2023/testing-pipeline/issues/326)).
- Beside the rate it shows the market's reward budget left ("Where the rewards come from"), so a week's rate is never read as a lasting yield, and while nothing is staked it says the stream is paused, its end moving later, rather than showing a stale end (review finding S044 of [#326](https://github.com/imDev2023/testing-pipeline/issues/326)).
- A market whose stake pool is not its rewards recipient shows that its reward share goes to a wallet, and offers its rewards recipient a handover to the stake pool, worded as for good.
- The Actions forms `open_staking`, `stake`, `claim` and `unstake` are the strategy's metadata forms, every account resolved from the market and the wallet, so they need no input; `open_staking` is offered while the market has no stake pool, once its rewards recipient is the stake pool and it has reward budget left, `stream_rewards` is a keeper job button like the others, from `GET /v1/markets/{market}/keeper`.

As built in [Aviary: the buy wall panel shows staking and signs it](https://github.com/imDev2023/testing-pipeline/issues/327):

- The panel's one read (`GET /v1/markets/{market}/state`) also names the stake pool and, with a wallet connected, that wallet's stake position, so the market state, the token's mint, the Clock, the pool and the position come from one slot; the read is made again when the wallet changes.
  `apps/terminal-api/src/products/buyWallStaking.ts` decodes both through the generated client and brings the stream up to the Clock by the three steps of "The stream", as `Stream::accrue` and `settle` do, so a wallet's "You can claim now" is what `claim` would pay at that slot; the explainer's facts read the pool in the same request and carry a Staking fact.
- The panel's Staking part says where the reward share goes (stakers through the stake pool, for good, or the rewards recipient's wallet), and once the pool is open the total staked and the open positions, what is left to stream and until when (or that the stream is paused while nothing is staked), the rate now in tokens a day, the lifetime totals streamed in and claimed, and the connected wallet's stake and claimable reward; it points to Actions for the forms.
- Actions closes `open_staking` before the seed, on a market with no reward share and once the pool is open; `stake`, `claim` and `unstake` while the pool is not open; and `claim` and `unstake` for a connected wallet with nothing staked; `stream_rewards` joins the keeper jobs' forms Actions leaves out ([`POOL4-69`](../decisions.md#pool4-69-which-staking-forms-a-market-closes-and-when-the-handover-to-the-stake-pool-is-offered)).
- The rewards recipient's forms add "Stream the reward share to stakers", the handover with the stake pool filled in and nothing to type, saying it is for good, offered whether or not staking is open yet on a market with a reward share whose rewards recipient is still a wallet.

As built for release 0.2.1 in [Aviary: the staking panel follows the staking hardening](https://github.com/imDev2023/testing-pipeline/issues/363):

- The panel shows the market's reward budget left beside the rate, worked out from the market state read in the same request exactly as the program's `reward_budget_left` does, and says that once it has streamed nothing more arrives; while nothing is staked it says the stream is paused, its end moving later.
- Its Stake pool line says why a pool is not open: that it opens once the rewards recipient hands its role to the stake pool, that it cannot open on a market with no reward budget left, or that anyone may open it; and it labels a pool opened while the reward share went to a wallet, which only release 0.2.0 allowed, as open but not fed until the handover, or never fed on a market with no rewards recipient (round 2 finding R2-05 of [#326](https://github.com/imDev2023/testing-pipeline/issues/326)).
- Actions closes `open_staking` also while the rewards recipient is not the stake pool (`RewardsNotStaked`) and on a market with no reward budget left (`NoRewardBudget`) ([`POOL4-69`](../decisions.md#pool4-69-which-staking-forms-a-market-closes-and-when-the-handover-to-the-stake-pool-is-offered)).
- With a wallet connected, the one read also names the wallet's associated token account for the token under SPL Token; when it belongs to another wallet, the panel says so beside the wallet's stake, Actions closes the metadata's `claim` and `unstake` for that wallet, and the buy wall AMM's own forms offer "Claim or unstake into another account": `POST /v1/buy-wall/staking/prepare` builds the metadata's action and pays the wallet's own account of the token holding the most, passing over frozen ones and ones with a delegate, or a new SPL Token account at a fresh address the page makes for each review, created in the same transaction at the wallet's expense, and the review names the account paid ([`POOL4-70`](../decisions.md#pool4-70-which-account-a-claim-or-unstake-into-another-account-pays)).
  A Token-2022 token needs none of this: its associated token accounts carry ImmutableOwner and can never belong to another wallet.
- `buyWallStaking.ts` brings the stream up to the Clock as 0.2.1's `Stream::accrue` does, releasing all that is left past the end while stakers are present, and calls what 0.2.0 left after an ended stream with nothing staked rounding left over that the next stake streams over `STREAM_SECONDS`; the panel does not predict `stream_rewards`' amount-weighted end, which it reads from the pool after each arrival.
- The explainer's Staking fact carries the reward budget left, and says when staking cannot open for want of one.

## Counters

The market state keeps the tax AMM's counters, changed only by `pipeline_swap` calls signed by the market signer:

| Field | Type | Adds, per swap |
| --- | --- | --- |
| `volume[0]`, `volume[1]` | u128 | For the input mint, the credited input; for the output mint, what the trader was paid |
| `fees_collected` | u128 | The swap's fee, in lamports |
| `swap_count` | u64 | 1 |

It also keeps the creation slot and time and lifetime totals for display: tokens trimmed, SOL trimmed, tokens the wall bought, tokens burned, rewards paid and tips paid.

## With the containment hook

- A buy wall market can be a contained token's home market, since [Containment hook: buy wall markets as home markets](https://github.com/imDev2023/testing-pipeline/issues/316) on 2026-12-09 ([ADR 0009](../adr/0009-buy-wall-fees-count-toward-the-unlock-goal.md)): the hook binds it, trusts its `fees_collected` as the counter its unlock goal is measured against, and keeps the token in it until the unlock (`docs/spec/containment-hook.md`, "Home markets on the buy wall AMM", `HOOK-57` to `HOOK-62`).
- The only change in this program is the seed's rule on transfer hooks: it admits the containment hook with the mint's unlock PDA as its authority (see "Mint rules", [`POOL4-48`](../decisions.md#pool4-48-a-transfer-hook-at-the-seed)); every action already forwarded the hook accounts it is given on every transfer of the token.
- What made that change small was kept from the start:
  - bypass is refused, and the counters count router swaps only;
  - `fees_collected` is in SOL and can't be gamed by changing the rate, since a market's fee never changes and is never below 0.25%;
  - the vault and the router's `["fees", market]` account are computable before creation;
  - the token moves only between traders and the market's vault (swaps and the seed), out of the vault to the rewards recipient (`pay_rewards`) or to the stake vault (`stream_rewards`), between stakers and the stake vault (`stake`, `claim`, `unstake`), or is burned;
  - fees and keeper tips are wrapped SOL, which no hook sees;
  - liquidity can never leave: trims only move it, inside the same vaults, to the burn and the buy wall.
- While the token is contained, the hook refuses `stake` and `stream_rewards`, since the stake vault is neither of its allowed accounts, so staking waits for the unlock and a market whose reward share goes to its stakers keeps it as `rewards_owed` until then (`HOOK-60`).
- A market `pipeline_seed_liquidity` created is never a contained token's home market, since it refuses a contained token ([`POOL4-75`](../decisions.md#pool4-75-a-contained-token-at-a-launchpads-graduation)), and its layout version, 2, is one the hook reads as unreadable, so it binds no such market (`HOOK-59`).
- `fees_collected`'s offset and the layout version are part of the hook's contract: a build that deploys another layout version fails the hook's build until the hook is reviewed against it (`HOOK-59`), and this program is frozen with the hook before mainnet (`HOOK-51`).
- Pipeline's hosted API refuses to build swaps whose input mint has a transfer hook, because the client must resolve the hook's accounts; a contained token's sells are built with the SDK, as Aviary does, and so are those of a token whose hook was cleared should the API refuse it for carrying the cleared extension.

## Market state

An upgrade must never strand a market.
On 2026-11-08 an upgrade of another Pool4 port on devnet left 6 of its 8 markets failing every resolve, quote and swap with `AccountDidNotDeserialize`, because the new program could not read market states written by older versions.
Three rules prevent that here.

### One fixed-size layout

- Every market state is `MARKET_STATE_SIZE` bytes from creation and is never resized.
- It starts with the 8-byte account discriminator, which never changes, and a layout version byte.
- Fields are read at fixed offsets (a zero-copy account, not a Borsh-decoded one), with no padding: 128-bit values are stored as little-endian byte arrays.
- Space after the last field is zeroed and reserved.
  A later version may only append fields into the reserve; it never moves, resizes or removes a field, and a zeroed new field must mean the old behaviour.
- So a newer program reads every older market as it is, with no migration step, and every instruction accepts every layout version ever deployed.

Fields, in order:

| Group | Fields |
| --- | --- |
| Identity | discriminator, layout version, status (created or open), bumps, market signer, token mint, wrapped SOL mint, token vault, SOL vault, seeder, creation slot, creation time, seed time |
| Counters | `volume[0]`, `volume[1]`, `fees_collected`, `swap_count` |
| Parameters | `fee_bps`, `wall_split_bps`, `reward_share_bps`, fee recipient, rewards recipient, `cap_floor_bps`, `cap_decay_bps`, `cap_floor`, `cap_decay_per_day`, `seeded_tokens` |
| Pricing | `sqrt_price`, `liquidity`, `wall_liquidity`, `wall_top`, `wall_sol_placed` |
| Ledgers | `pool_tokens`, `pool_sol`, `retired_tokens`, `rewards_owed`, `idle_sol`, `fees_recipient`, `fees_designer`, `fees_suite` |
| Cap | inventory cap, `decay_credit`, `decay_time` |
| Wall guard | `ref`, `ref_time`, `floor`, `floor_time`, `last_slot`, `last_close`, `low_since_placement` ([`POOL4-50`](../decisions.md#pool4-50-when-the-walls-floor-moves)) |
| Totals | tokens trimmed, SOL trimmed, tokens the wall bought, tokens burned, rewards paid, tips paid |
| Reward share | `cap_fall_unmatched`, `retired_rewardable` ([`POOL4-49`](../decisions.md#pool4-49-which-retired-tokens-earn-the-reward-share)) |
| Reserve | zeroed to the end of the account |

The first build ticket ([Buy wall AMM: a market opens](https://github.com/imDev2023/testing-pipeline/issues/47)) fixed the byte offsets below; they are frozen from the first devnet deployment ([Buy wall AMM: deploy on devnet, register with Pipeline and run a demo market](https://github.com/imDev2023/testing-pipeline/issues/56)) and published in the IDL.
The creation parameters `cap_floor_bps` and `cap_decay_bps` are kept as well, because `cap_floor` and `cap_decay_per_day` can only be computed at the seed, from what the seed brings.

### Byte offsets

Layout version 1, frozen since the program's first deployment, on devnet on 2026-11-20 (build `89093fa7feed9f6400cb8b405e0bfe094c1d04327a231b7d1fed449d3c14dac9` in slot 524,228,154, recorded in `deployments/devnet.json`).
From then on no row below moves, changes size or goes, and a later version only appends fields into `reserve`, as "One fixed-size layout" says.
The IDL publishes the same layout, which `tests/idl.rs` checks against this table.
Offsets are from the start of the account, every integer is little-endian, and nothing is padded.
The discriminator is the ASCII bytes `BWMARKET` (`42 57 4d 41 52 4b 45 54`), written in the code as fixed bytes ([`POOL4-21`, `POOL4-22`](../decisions.md#pool4-22-the-market-states-discriminator-and-layout-version)).
`status` is 1 once created and 2 once seeded.
The program's `state.rs` holds the same layout, and `tests/layout.rs` reads this table and checks every row against it.

| Field | Offset | Size | Type |
| --- | --- | --- | --- |
| `discriminator` | 0 | 8 | bytes |
| `layout_version` | 8 | 1 | u8 |
| `status` | 9 | 1 | u8 |
| `authority_bump` | 10 | 1 | u8 |
| `token_vault_bump` | 11 | 1 | u8 |
| `sol_vault_bump` | 12 | 1 | u8 |
| `market_signer` | 13 | 32 | pubkey |
| `token_mint` | 45 | 32 | pubkey |
| `wsol_mint` | 77 | 32 | pubkey |
| `token_vault` | 109 | 32 | pubkey |
| `sol_vault` | 141 | 32 | pubkey |
| `seeder` | 173 | 32 | pubkey |
| `creation_slot` | 205 | 8 | u64 |
| `creation_time` | 213 | 8 | i64 |
| `seed_time` | 221 | 8 | i64 |
| `volume[0]` | 229 | 16 | u128 |
| `volume[1]` | 245 | 16 | u128 |
| `fees_collected` | 261 | 16 | u128 |
| `swap_count` | 277 | 8 | u64 |
| `fee_bps` | 285 | 2 | u16 |
| `wall_split_bps` | 287 | 2 | u16 |
| `reward_share_bps` | 289 | 2 | u16 |
| `fee_recipient` | 291 | 32 | pubkey |
| `rewards_recipient` | 323 | 32 | pubkey |
| `cap_floor_bps` | 355 | 2 | u16 |
| `cap_decay_bps` | 357 | 2 | u16 |
| `cap_floor` | 359 | 8 | u64 |
| `cap_decay_per_day` | 367 | 8 | u64 |
| `seeded_tokens` | 375 | 8 | u64 |
| `sqrt_price` | 383 | 16 | u128 |
| `liquidity` | 399 | 16 | u128 |
| `wall_liquidity` | 415 | 16 | u128 |
| `wall_top` | 431 | 16 | u128 |
| `wall_sol_placed` | 447 | 8 | u64 |
| `pool_tokens` | 455 | 8 | u64 |
| `pool_sol` | 463 | 8 | u64 |
| `retired_tokens` | 471 | 8 | u64 |
| `rewards_owed` | 479 | 8 | u64 |
| `idle_sol` | 487 | 8 | u64 |
| `fees_recipient` | 495 | 8 | u64 |
| `fees_designer` | 503 | 8 | u64 |
| `fees_suite` | 511 | 8 | u64 |
| `cap` | 519 | 8 | u64 |
| `decay_credit` | 527 | 16 | u128 |
| `decay_time` | 543 | 8 | i64 |
| `ref` | 551 | 16 | u128 |
| `ref_time` | 567 | 8 | i64 |
| `floor` | 575 | 16 | u128 |
| `floor_time` | 591 | 8 | i64 |
| `last_slot` | 599 | 8 | u64 |
| `last_close` | 607 | 16 | u128 |
| `tokens_trimmed` | 623 | 16 | u128 |
| `sol_trimmed` | 639 | 16 | u128 |
| `wall_tokens_bought` | 655 | 16 | u128 |
| `tokens_burned` | 671 | 16 | u128 |
| `rewards_paid` | 687 | 16 | u128 |
| `tips_paid` | 703 | 16 | u128 |
| `cap_fall_unmatched` | 719 | 8 | u64 |
| `retired_rewardable` | 727 | 8 | u64 |
| `low_since_placement` | 735 | 16 | u128 |
| `vaults_held_by_state` | 751 | 1 | u8 |
| `state_bump` | 752 | 1 | u8 |
| `reserve` | 753 | 271 | bytes |

Layout version 2, a market `pipeline_seed_liquidity` created, whose state holds its vaults ([Buy wall AMM: answer pipeline_check_seed](https://github.com/imDev2023/testing-pipeline/issues/410), [`POOL4-77`](../decisions.md#pool4-77-who-holds-a-seeded-markets-vaults)), is the same table with two fields appended into the reserve, `vaults_held_by_state` (1 when the market state holds both vaults) and `state_bump` (the bump of its own address), which a version 1 market reads as 0, its vault authority holding its vaults; the reserve shrank from 273 bytes to 271 and no row moved.
`STATE_HELD_LAYOUT_VERSIONS` lists every layout whose state holds its vaults, so a later layout for seeded markets joins it beside 2 and markets written at 2 keep signing for their vaults (review finding V-01 of #410).
A market created through the router is still written at version 1, so a router-created market's bytes are what every build since the first deploy reads, while a seeded market's version 2 makes every earlier build refuse it (`NotAMarket`) rather than sign for its vaults as the vault authority.

Square-root prices (`sqrt_price`, `wall_top`, `ref`, `floor`, `last_close`, `low_since_placement`) are Q64.64; times are Unix seconds; `cap` is the inventory cap and `ref` is the wall's reference; `decay_credit` is in token-seconds; `cap_fall_unmatched` and `retired_rewardable` are token units, appended before the first deployment, so still layout version 1 ([`POOL4-19`](../decisions.md#pool4-19-build-order-and-the-first-deploy), [`POOL4-49`](../decisions.md#pool4-49-which-retired-tokens-earn-the-reward-share)), and so is `low_since_placement` ([`POOL4-50`](../decisions.md#pool4-50-when-the-walls-floor-moves)).

### A release gate

- Before any upgrade, a script downloads every live market state of the program from the cluster, with its mints and vaults, and loads them into LiteSVM with the new build and the real router.
- On every market it runs account resolution, a quote, a buy and a sell through the router, and each keeper job whose condition holds or that the deployed build runs.
- The upgrade is refused if a step fails on any market that passes there under the deployed build, if a layout check fails, or if a quote differs from the deployed build's quote on the same state without the release declaring a pricing change.
- Every run also makes and trades a market of its own with the new build, so a cluster with no market still tests it.
- On every stake pool it stakes, claims and unstakes everything for every position, and refuses the upgrade if one of those steps fails where the deployed build passes or pays another amount than the deployed build's on the same state.
- The deploy script accepts only a build whose hash the gate has passed.

How it does each of these ([`POOL4-41`](../decisions.md#pool4-41-what-the-release-gate-runs-on-each-market) to [`POOL4-45`](../decisions.md#pool4-45-how-the-gate-reads-a-cluster), [`POOL4-46`](../decisions.md#pool4-46-when-a-failed-step-counts-against-a-candidate), [`POOL4-47`](../decisions.md#pool4-47-markets-the-router-has-not-recorded), [`POOL4-53`](../decisions.md#pool4-53-every-gate-run-trades-a-market-of-its-own) and [`POOL4-68`](../decisions.md#pool4-68-how-the-release-gate-replays-stakes)):

- It finds the market states as the accounts the program owns that start with the discriminator, and refuses outright if one of them is not `MARKET_STATE_SIZE` bytes.
- It copies each market as `pipeline-check` does (the router and its config, the Market, the strategy's registration, program and ProgramData, the mints, vaults, fee accounts, transfer hooks and every account `pipeline_resolve_accounts` lists), adds the token accounts the payouts pay into, reads them all again in as few calls as it can so they agree, and saves them in one snapshot file with the cluster's clock read last.
- It finds every stake pool and stake position as the accounts the program owns that start with `BWSTPOOL` or `BWSTAKER`, refuses outright if one of them is not `STAKE_POOL_SIZE` or `STAKE_POSITION_SIZE` bytes, is not one of the program's, or belongs to no market it found, and saves each pool with its stake vault and each position with its owner's token account for the token.
- A market state the router has no Market for, which any wallet can make by calling `pipeline_seed_liquidity` itself, is copied the same way, as if the router had recorded what `pipeline_market_info` gives, and saved marked unregistered.
- When it takes the snapshot it replays it with the deployed build and records what that build did: its quotes, and whether each other step passed, with the program a failure started in and its error, every keeper job tried whether due or not, each slot of `sweep_fees` on its own.
- Each replay asks the build it runs for the wallet of every fee slot it sweeps, never the gate's own tree, which is the candidate's: a sweep simulated with the gate's payer as the recipient, which the build refuses naming the wallet it pays (Anchor's `require_keys_eq!` logs it), or refuses for its own reason (nothing owed, no wallet set), which is then that build's answer; so a tree that refuses a slot's wallet cannot drop that sweep from the deployed build's record and its own test alike (review finding R2G-03).
- The gate's own market still takes its due jobs from this tree, so a tree that refuses a slot's wallet is caught on the cluster's markets the deployed build swept that slot on, and not on a cluster with no such market.
- On every market, with the candidate and the router copied from the cluster, it registers a market the router never recorded, with the router's `register_existing_market` and `init_fee_account` for both mints, and creates any missing router fee account, as anyone may, so such a market is checked like the rest.
- It then resolves the accounts of a buy and a sell, quotes exact-in both ways at a tenth, a hundredth and a thousandth of the input vault and compares each quote with the deployed build's on the same state, and checks that `pipeline_market_info` gives the mints and vaults the router records.
- It runs each keeper job that this tree's rules say is due on the state as downloaded and each job the deployed build ran on the snapshot, so a candidate that narrows a rule cannot drop that job from its own test, then buys with a hundredth of the SOL vault and sells what that bought, each swap with the candidate's quote as its minimum and delivering exactly it.
- `stream_rewards` is a keeper job like the others: due, with rewards owed, in place of `pay_rewards` on a market whose rewards recipient is its own stake pool, where `pay_rewards` is not due, since the program refuses it there with `RewardsAreStaked`.
- On a market with a stake pool, after its keeper jobs and before its trades, it reads the pool and every position with this tree's layout (a layout check), then a staker of the gate's own, a key derived from the program and the market, stakes a tenth of what the pool holds, every position stakes a tenth of what it holds, claims and unstakes everything, and the gate's staker unstakes everything last, so the pool's last stake leaves; the replay acts as each position's owner and writes the tokens a stake needs into its token account, in the replay only.
- Each of those steps records its amount, the position's stake after a stake and what arrived in the staker's token account for a claim or an unstake, which must be the deployed build's on the same snapshot: the clock does not move during the replay, so what a stake, a claim or an unstake pays depends only on the pool and the position as saved, and a build that pays another amount reads or writes them elsewhere than the deployed build does.
- Amounts are compared only while every earlier step on the market that can change its state (a keeper job, a stake step) went as it did under the deployed build: a candidate that fixes a step the deployed build failed leaves the pool otherwise, so what it pays afterwards is not compared, and is not refused for that.
- A release that changes what a stake step pays on purpose (its rounding, say) declares it as a pricing change is declared, under `stake_change` in `release.json`, naming the builds it changes; amounts may then differ from those builds', and a pass that relied on it is recorded and counts for a deploy only as a pricing change's does.
- An unstake of everything must close the position and pay at least its stake.
- On a pool with no position whose stream still runs, the gate's own staker is its only staker, so its last unstake runs an hour on (`STREAM_PROBE_SECONDS`), the clock moved alike in both builds' replays and set back after it: what it is paid is the stream's release, which a build that misreads the pool pays otherwise, where at an unmoved clock every build would pay the stake alone ([`POOL4-79`](../decisions.md#pool4-79-a-streaming-pool-with-no-position-in-the-release-gate); devnet's pool of `2NcKYA7N…`, its stakers gone and its stream running, in `layout-2-devnet.json`).
- A market waiting for its seed is seeded first, as its seeder would seed it (the replay checks no signatures, and removes the mint's authorities and clears its transfer hook as a seed requires), then traded like the rest, so a build that could not seed it is refused.
- A failed step counts against the candidate unless the deployed build failed the same step, matched by kind and not by name, on the same snapshot, with the same error starting in the same program: a market whose token's hook refuses the gate's trader, or whose fee recipient handed its wrapped SOL account to another owner, fails those steps under every build and cannot veto a release, while a candidate that newly fails a step, fails it in its own code where the deployed build failed in the hook, or fails it with another error where the deployed build failed in the same program, is refused.
- The error compared is the instruction error, which carries the failing program's own error code (`InstructionError(0, Custom(6033))`), or the whole message when no program raised it, so a third party who blocks one step of a market inside the buy wall AMM (a reassigned recipient's account, say) excuses only that refusal there, never a different regression of the step on that market (review finding R2G-01).
- Last on every market, the gate judges its swap counters (`POOL4-72`): each swap that passed must have grown `fees_collected` by exactly its fee, as this tree prices it on the state the swap ran on, and `swap_count` by 1, and no other step it sent (registering, a fee account, the seed, a keeper job, the stake steps, a failed swap) may have moved either; the containment hook unlocks a buy wall home market by its `fees_collected` (`HOOK-58`), so a build that counts otherwise would move every such unlock while its quotes and trades stay the same; the rule is absolute, never counting as failing under the deployed build too and needing no baseline, since a relative rule would wave through a counting change the deployed build already had (review findings C006 and C042 of [#374](https://github.com/imDev2023/testing-pipeline/issues/374)).
- The layout checks (reading the market state, finding the market, account resolution, the quotes, `pipeline_market_info` and reading the stake pool and its positions) never count as failing under the deployed build too, and run on every market whatever else fails there, so a build that would strand a market is refused even on a market whose trades are blocked.
- Both replays sign with the same keys, the payer derived from the program and each market's trader and keeper from the market, so a step whose compute depends on a PDA's bump cannot pass in one replay and fail in the other.
- After the cluster's markets, every run (`run` and `check` alike) makes a market of its own with the candidate, so a cluster with no market, as before the first market or the first deploy, still exercises it, and a build that refuses every instruction, such as one declared for another address as the `test-designer-recipient` build is, is refused (review findings H097 and H098).
- It makes that market in a world of its own, holding only the router the replay runs and the candidate at the program's address, at the snapshot's clock: the run makes the router's config as devnet's (a 0.01 SOL listing fee) and registers the program paying the listing fee, and takes nothing else from the cluster, so the market's payouts go to token accounts made fresh, and neither a pause of the router nor a fixed fee wallet's reassigned wrapped SOL account (`SUITE_TREASURY`'s, or `DESIGNER_RECIPIENT`'s once set) can refuse every candidate, an emergency fix included (review finding R2G-02).
- It creates and seeds the market through the router at IMD's launch values with its stake pool as its rewards recipient, opens staking, has two stakers stake, and trades it past its first wall and settlement, streaming its rewards, as the synthetic stake fixture's market D is made, then ten minutes on runs the checks every market gets, with each quote required to serve, each keeper job that has become due and the stake steps on its pool.
- Every step on that market counts against the candidate, none excused as one the deployed build fails too, since the deployed build never ran it.
- Since [#373](https://github.com/imDev2023/testing-pipeline/issues/373) it knows contained tokens, whose home market a buy wall market can be (`POOL4-71`; `docs/spec/containment-hook.md`, "Home markets on the buy wall AMM"):
  - A token is contained while its mint's transfer hook is the containment hook with the mint's unlock PDA as its authority; the copy already holds the hook program, its ProgramData, the validation account and the config, as `pipeline-check` clones every transfer hook, and a fixture, which keeps no program, is replayed with this tree's build of the hook.
  - Every step that moves the token passes the hook's accounts, and every token account the replay writes for a Token-2022 mint carries `ImmutableOwner`, as an associated token account does, since the hook refuses to deliver into an account whose owner can change.
  - On a contained token's market the hook's refusal of the gate's own staker's `stake` with `TransferRefused`, and of `stream_rewards` with `DestinationOwnerCanChange`, is the step passing (`HOOK-60`); either step passing, or failing any other way, counts against the candidate, and the gate's staker's last unstake is not run, since nothing could be staked.
  - A contained market waiting for its seed is seeded with its hook kept and the hook accounts passed, never with the hook cleared, so a build that refuses a contained token's seed, as release 0.2.1's did, is refused; but only when the token's config, owned by the hook at `["config", mint]`, records that very market: a market whose token's config records another market, or which has no config, can be seeded by no build, since the hook refuses every transfer into a vault that is not its home market's, so it is not seeded, a passing step that says why in the deployed build's replay and the candidate's alike, and nothing is traded on it; otherwise anyone could create such a market for a contained token and veto the upgrade, since release 0.2.1 refused its seed in the buy wall AMM and every build since #316 has the hook refuse it (review finding C004 of [#374](https://github.com/imDev2023/testing-pipeline/issues/374)).
  - After its own market, every run makes a contained market of its own in a world of its own: a contained mint, the market created through the router at IMD's launch values with its stake pool as its rewards recipient, both fee accounts, the hook's `bind`, the mint authority revoked, the seed through the hook, staking opened, then traded past its first wall and settlement and checked as every market is ten minutes on; every step counts.
  - That market runs the cluster's hook only when the cluster holds a buy wall home market, one whose token's config, owned by the hook, records that very market, and this tree's build otherwise (a fixture keeps no program, so this tree's build there too): anyone may create a buy wall market for a mint that merely names the hook, since only the seed checks it, and a hook from before #316 refuses a buy wall `bind`, so the cluster's hook on that alone would let anyone make the gate refuse every candidate (review finding of #373).
  - The record names that hook's executable hash, and covers a deploy only while it is the hook a run would use now, read from the cluster when the deploy is checked; a record without it, written by a gate before #373, never covers one, and a hook redeployed since the run, or a buy wall home market made since, means running the gate again.
  - So a candidate whose market states the hook cannot read is refused there: a new layout version waits for the hook to be reviewed against it (`HOOK-59`).
- A release declares a pricing change in `programs/buy-wall-amm/release.json`, committed with it, by naming the executable hash of each build whose quotes it changes, so a declaration left behind after its release stops covering anything once the build it named is no longer deployed.
- A declaration lets amounts differ, never a quote the deployed build served turn into a refusal, and a pass that relied on one is recorded only from the committed `release.json` with no uncommitted change, and counts for a deploy only while the committed file still declares it.
- A passing run against a cluster is recorded in `deployments/release-gate/buy-wall-amm/<cluster>.json` (a local validator's records are kept out of git), with every failed step that did not count and why; the deploy script accepts a build only with a record for that cluster and that executable hash, made against the build deployed there now and covering every market and every stake pool there now, so an upgrade, a new market or a stake pool opened since the run means running the gate again (a pool is opened by anyone, permissionlessly, after a run, and was never replayed by the candidate; review finding S019 of [#326](https://github.com/imDev2023/testing-pipeline/issues/326)).
  New positions do not void a record: anyone stakes at any moment, and the run's own staker already replays a new position on every pool.
- A record says the run traded a market of its own, and a record without that, written by a gate before `POOL4-53`, never covers a deploy.
- It reads a cluster only through read-only JSON-RPC calls, sent with `curl`, and can send nothing; it prints and saves an RPC URL without its path, query or user part, where a provider's key sits.

#### How to run it

The gate stands in front of the one deploy path every program takes, `scripts/deploy-devnet.sh` ([`POOL4-54`](../decisions.md#pool4-54-one-deploy-path-with-the-release-gate-in-front)): that script builds the commit with solana-verify in Docker and, before it sends anything, runs `programs/buy-wall-amm/scripts/pre-deploy.sh` on the very bytes built, which refuses unless a passing gate run covers that build on that cluster now.
From a clean checkout of `main`, with the toolchain on `PATH` (`source scripts/toolchain-env.sh`):

```sh
# The verified build, and nothing sent; prints its executable hash.
scripts/deploy-devnet.sh buy-wall-amm --build-only --out <dir>
# Replay every market on the cluster with that build; records the pass, or exits 1 naming
# each market and step that failed.
(cd programs && cargo run -p buy-wall-gate -- run --cluster devnet --candidate <dir>/buy_wall_amm.so)
# Deploy or upgrade: the same build again, refused unless a passing run covers it on this cluster now.
scripts/deploy-devnet.sh buy-wall-amm
```

- `--cluster` takes `devnet`, `localnet` or an RPC URL; `--snapshot-out <file>` keeps what was downloaded, and `cargo run -p buy-wall-gate -- check --snapshot <file> --candidate <build>` replays it again offline.
- For a release that changes what a stake, a claim or an unstake pays, set `stake_change` the same way (`{ "from": ["<hash>"], "why": "..." }`), and once it has deployed, remove it and re-record each stake fixture's baseline.
- For a release that changes pricing, set `pricing_change` in `release.json` to the builds it changes (`{ "from": ["<hash>"], "why": "..." }`, each hash from `cargo run -p buy-wall-gate -- hash <build>` or the gate's own output), and once it has deployed, set it back to `null` and re-record each fixture's baseline (its quotes and step outcomes) with the deployed build (`cargo run -p buy-wall-gate -- rerecord --fixture <file> --build <deployed build>`).
- `cargo run -p buy-wall-gate -- help` lists every command.

### Fixtures in CI

- The repo keeps a saved market state for every layout version ever deployed, taken from a real market.
- CI runs the release gate's checks on each of them against every build.
- Layout version 1 has two: `layout-1-devnet.json`, the devnet demo market saved on 2026-11-20 with every keeper job due, after its first walk through all of them and one more buy and sell (`demo.ts --market <its state> --trade-only`, then `cargo run -p buy-wall-gate -- snapshot --cluster devnet --out <file>`), and `layout-1-synthetic.json`, three markets made by a LiteSVM run through devnet's router before the first deploy (one with every keeper job due, one with none, one waiting for its seed), marked synthetic; CI keeps both ([`POOL4-20`](../decisions.md#pool4-20-the-first-layout-fixture)).
- Layout version 2 has two: `layout-2-devnet.json`, devnet's 9 buy wall markets saved on 2026-12-16 after the upgrade of [#410](https://github.com/imDev2023/testing-pipeline/issues/410), among them the market a Pipeline UBC 1.3 launch graduated into (market state `6J9Sf58HidhpZRERoCMyimBo2yzJjEPBDSXftHysddWp`, traded both ways), and `layout-2-synthetic.json`, markets H and I graduated by `pipeline_seed_liquidity` with a wallet as their seeder, recorded with `register_existing_market` and both fee accounts and traded past their first wall and settlement as markets A and D are, I streaming its reward share to two stakers (`cargo run -p buy-wall-gate -- synthesize --kind graduated --out <file>`), marked synthetic ([`POOL4-20`](../decisions.md#pool4-20-the-first-layout-fixture)).
- Since Pipeline 0.4.0 removed `migrate_market`, the router `Market` accounts of both fixtures are kept in the layout with a fee mint index: on 2026-11-27 each was moved to it as `migrate_market` moved devnet's (wrapped SOL, index 1, the account topped up to rent exemption), which for the demo market is byte for byte its account on devnet.
- The repo also keeps a fixture with stake pools and positions for every stake layout version ever deployed, one from a real cluster and one synthetic ([`POOL4-68`](../decisions.md#pool4-68-how-the-release-gate-replays-stakes)): stake layout version 1's are `stakes-1-devnet.json`, devnet's markets saved on 2026-12-08 with the staking demo pool and its positions, and `stakes-1-synthetic.json`, two markets made by a LiteSVM run (`cargo run -p buy-wall-gate -- synthesize --kind stakes --out <file>`), one streaming its reward share to two stakers and one with a staker and nothing streamed, marked synthetic.
  The second is a pool whose market still pays its reward share to a wallet, which release 0.2.0 could open and no later build can, since `open_staking` asks for the stake pool as the rewards recipient; the lab opens it as the pool's market and writes the wallet back, and `tests/fixtures.rs` refuses a set of fixtures without such a pool (round 2 finding R2G-02 of [#326](https://github.com/imDev2023/testing-pipeline/issues/326)).
- Fixtures are snapshots in `programs/buy-wall-amm/gate/fixtures/`, without the programs: CI replays each with the pinned router and the build under test, and compares its quotes with the ones the fixture records.
- CI also builds fourteen test builds from edited copies of the workspace, never from the program's own source ([`POOL4-44`](../decisions.md#pool4-44-how-the-gate-is-proved-to-catch-stranding)): one moving a field, one renaming the market state type with its discriminator left to Anchor, one growing the account, each of which the gate must refuse on every fixture, failing on every open market, one whose payout rule can no longer sweep fee slot 2 and one whose fee slot 2 wallet is refused as unset, each of which it must refuse on every market the deployed build swept that slot on and on its own market, one moving a stake pool field and one growing the stake position, each of which it must refuse on every fixture with stakes, failing on every market there with a stake pool but a contained token's, one restoring release 0.2.1's seed rule, which refuses the containment hook, which it must refuse on every contained market waiting for its seed and on its own contained market and nowhere else (#373), one with the designer's wallet set, as the upgrade that sets `DESIGNER_RECIPIENT` will set it, which it must pass, and one appending a field into the reserve as layout version 3 (version 2 since [#410](https://github.com/imDev2023/testing-pipeline/issues/410) is a seeded market's), which it must pass on every market but its own contained market, where the containment hook refuses to bind a layout version it was not reviewed against (`HOOK-59`), and three counting builds (one booking Pipeline's fee into `fees_collected` too, one that stops counting, one whose `settle` and `stream_rewards` move `swap_count`), each of which it must refuse on every fixture, on exactly the markets where a swap, or that keeper job, ran (`POOL4-72`, #374), and one whose quote answers a unit less than its swaps deliver, which it must refuse only on its swap steps, every landed swap still judged a swap by the counter rule (#374's code review).
- Since #373 the repo also keeps `contained-1-synthetic.json`, two markets of contained tokens made by a LiteSVM run (`cargo run -p buy-wall-gate -- synthesize --kind contained --out <file>`), marked synthetic: market F, bound and waiting for its seed, and market G, seeded through the hook, traded, with its stake pool as its rewards recipient and staking opened.
- A fixture records the deployed build's outcome of every step as a cluster snapshot does; `rerecord` records them again, and reads a fixture saved before they were recorded.

## Upgrades and freezing

- On devnet the program stays upgradeable under the project's upgrade-authority key, `~/.config/testing-pipeline/devnet/upgrade-authority.json`, as `README.md` sets for every program, and every upgrade there passes the release gate.
- Intended mainnet upgrade policy: frozen (upgrade authority removed) before any mainnet deployment, after `DESIGNER_RECIPIENT` is set.
  This departs from the shared default of a multisig with a timelock first: a market's promise is that nobody has power over it, and an upgrade key would be exactly that power, over locked liquidity, the cap and the burns.
- Carrying the policy out is planned in [`docs/mainnet.md`](../mainnet.md).

## Custom actions and metadata

| Action | Metadata `kind` | Signer |
| --- | --- | --- |
| `seed` | `add_liquidity` | The seeder |
| `place_wall` | `other` | Anyone |
| `settle` | `other` | Anyone |
| `pay_rewards` | `claim` | Anyone (payer for a missing token account) |
| `sweep_fees` | `claim` | Anyone (payer for a missing token account) |
| `set_fee_recipient` | `other` | The fee recipient |
| `set_rewards_recipient` | `other` | The rewards recipient |
| `open_staking` | `other` | Anyone (pays the rent) |
| `stake` | `add_liquidity` | The staker |
| `claim` | `claim` | The staker |
| `unstake` | `remove_liquidity` | The staker |
| `stream_rewards` | `other` | Anyone |

- Every action that moves the token forwards transfer-hook accounts after its own, as the template's swap does.
  Since the seed refuses every live hook but the containment hook's ([`POOL4-48`](../decisions.md#pool4-48-a-transfer-hook-at-the-seed)), only a contained token's market needs any, whose caller resolves them from the hook's validation account as Aviary does for its swaps; the generic forms work for every other market.
- Each instruction emits an event (market created, seeded, wall placed, settled, rewards paid, fees swept, recipient changed), and a swap emits one when it trims or lowers the cap (`Trimmed` or `CapLowered`, [`POOL4-30`](../decisions.md#pool4-30-what-a-swap-that-moves-the-cap-reports)), so Aviary's indexer can show a market's history; Aviary reads current values from the market state, not from events.
- `pipeline_seed_liquidity` is described in a top-level `seed_liquidity` form shaped as `init` is, which Pipeline's validator allows as an unknown key: the seeded market state as a `pda:` source keyed by `input:seeder`, `input:token_mint` and wrapped SOL, `data` as init's arguments under the same IDL type with the seeder marked ignored, and the vault authority and both vaults after Pipeline's fixed seed accounts, so the SDK's `resolveInit` resolves it ([`POOL4-28`](../decisions.md#pool4-28-how-metadata-describes-seeding-from-another-program)).
- The metadata follows `pipeline-strategy-metadata/1` at `5ad130d`: name, a description that credits IMD's Pool4, category `amm`, tags including `pool4`, links including `source` and the IDL, `init` as above with `market_state: new_keypair`, every action above, `security.contact`, and `conformance` pointing at a published `pipeline-check` report and its SHA-256; where they are published is in `README.md`.
- The trust flags describe programs and mints, not markets, so nothing there says a market trims or burns: the metadata declares it, and Aviary reads each market's parameters, ledgers and cap from its market state.
- Pipeline's API reports raw vault balances, so retired tokens, the buy wall, idle SOL and unpaid fees show there as liquidity; Aviary reads the ledgers instead.

## Worked example

Checked against an integer model of this file's rules, which also held every invariant in "Ledgers" over 3,000 random runs (about 957,000 swaps, 65,000 trims and 33,000 wall placements).
The build must reproduce these numbers exactly.

A market is seeded with 1,000,000 tokens of 6 decimals (1,000,000,000,000 units) and 10 SOL, with `fee_bps` 100, `wall_split_bps` 5,000, `reward_share_bps` 1,500, `cap_floor_bps` 2,000 and `cap_decay_bps` 2,000.

| Step | Result |
| --- | --- |
| Seed | `sqrt_price` 1,844,674,407,370,955,161; `liquidity` 99,999,999,999; cap 1,000,000,000,000 |
| One hour later, a buy of 1 SOL | Fee 10,000,000: designer 1,000,000, suite 1,000,000, fee recipient 4,000,000, wall 4,000,000. Out 90,081,892,629 units; `sqrt_price` 2,027,297,173,702,505,949. The cap falls by one hour's allowance, 8,333,333,333 units, to 991,666,666,667 |
| 60 seconds later, a sell of those 90,081,892,629 units | Gross 989,999,999; fee 9,900,000 (3,960,000 of it to the wall); out 980,099,999. `sqrt_price` 1,844,674,407,372,029,099. The trim retires 8,333,333,329 units, all matched by the cap's fall, and moves 83,333,332 lamports to idle SOL, leaving `liquidity` 99,166,666,666, `pool_tokens` 991,666,666,671, `pool_sol` 9,916,666,669 and `idle_sol` 91,293,332 |
| `place_wall`, in a later slot | Tip 912,933. `wall_top` 1,844,674,407,370,955,161, the opening price: the floor drops to the sell's price, but the lowest close since the seed is the opening price, just below it; `wall_liquidity` 903,804,010; `wall_sol_placed` 90,380,400; `pool_sol` 10,007,047,068; 11 units of dust join the retired tokens (8,333,333,340), leaving `pool_tokens` 991,666,666,660 |
| `settle` | The reward share of the 8,333,333,329 matched units, 1,249,999,999, joins `rewards_owed`; the other 7,083,333,341 units, the dust among them, are burned |
| 60 seconds later, a sell of 20,000,000,000 units | Gross 196,081,138; fee 1,960,812; out 194,120,326, through the curve and the wall together. `sqrt_price` 1,808,529,293,214,755,428. The wall has spent 1,770,941 lamports on 180,633,508 units |

In the same model, on a market seeded the same way with 5 SOL idle, buying with 30 SOL, placing the wall in the next slot (it is refused in the buy's own slot) and selling everything back loses 0.595 SOL, and the wall's top ends no higher than the price before the buy.

## Aviary's panel

Aviary's buy wall AMM panel shows, per market:

- the price now, the curve's at the slot read, named "Price now" with the words "per token at this slot, where the next trade starts; a quote moves along the curve from here for its size", so it is never taken for the market head's last-trade price ([`PIPESCOPE-195`](../decisions.md#pipescope-195-which-price-each-figure-is)); the buy wall's top, the SOL in the wall and what it has bought since it was placed, and the wall's floor;
- the inventory cap against what the curve holds, the cap floor, the cap decay and the allowance built up;
- retired tokens, rewards owed, and the tokens burned so far as a share of the supply;
- the fee and its split, each fee ledger, and whether the designer share has a wallet yet;
- the market's parameters and both recipients;
- each keeper job that is due, as a button, and the recipients' handover forms;
- the create form, pre-filled with IMD's launch values and showing the whole fee split, the designer and suite shares included.

The explainer's fact table carries the same facts, and its risks for every buy wall market are: the curve thins as the cap falls, so the same trade moves the price more over time; after a fall in price the buy wall can sit well below the price, because its floor rises only about 4% a day; and the rewards recipient can trade the cap down itself and take the reward share of that fall at once, though never more than the budget the reward share and the cap floor set.
Once a market streams its reward share to stakers, a staker holding a large enough part of the pool, about `2 × (fee + 0.25%) / reward share` of it (a sixth at IMD's launch values, a lone first staker all of it), can do the same and take its stake's part of that fall, again within the same budget (review finding S001 of [#326](https://github.com/imDev2023/testing-pipeline/issues/326)).
A hook that could stop trading is not among them, since the seed refuses a token whose transfer hook is still live unless it is the containment hook, whose allow rule passes every trade in the home market and which unlocks itself; a contained token's market shows the containment panel above this one (`docs/spec/containment-hook.md`, "In Aviary").

As built in [Buy wall AMM: Aviary panel and forms](https://github.com/imDev2023/testing-pipeline/issues/57):

- The panel reads the market state, the token's mint and the Clock sysvar in one request at one slot (`GET /v1/markets/{market}/state`), decoded at the offsets above through the program's generated client by `apps/terminal-api/src/products/buyWall.ts`, which the explainer's facts read too; it reads again every 30 seconds while the page is in view, after the market's trades arrive in its live room, and after each of its own transactions.
  The wall's SOL is `floor(W × min(s, wall_top) / Q)`, what it bought since placed is `place_wall` step 2's tokens, the curve's holdings are `floor(L × Q / s)`, the allowance is the decay credit brought up to the chain's Clock, read in the same request, as step 5 of "After pricing" would bring it, and the tokens burned are a share of the supply before those burns, the mint's supply plus `tokens_burned` ([`POOL4-58`](../decisions.md#pool4-58-what-the-panel-reads-and-how-it-reads-it)).
- Each due keeper job, from `GET /v1/markets/{market}/keeper`, is a button that prepares the job's metadata action for the viewer's wallet, filled from the market state (the rewards recipient, each fee slot's wallet), with what it would move and the keeper runner's last attempt; a pressed job stays on screen with its confirmation until its review is left; each handover form is offered only to the connected wallet holding that role, and the strategy's metadata forms of the jobs and the handovers are left out of Actions, the seed's kept ([`POOL4-59`](../decisions.md#pool4-59-the-keeper-job-buttons-and-the-handover-forms)).
- The wall's top and its floor say which is which ([#250](https://github.com/imDev2023/testing-pipeline/issues/250), [`POOL4-60`](../decisions.md#pool4-60-what-the-panel-says-of-the-walls-top-and-floor)): since [#399](https://github.com/imDev2023/testing-pipeline/issues/399) the top is "Wall buys at" a price "or less", and the floor "Next wall at most", named with the lowest close since the last placement, which caps that placement too ("`place_wall`" step 5), in the panel's words "the lowest price since the wall was placed", and "this limit rises about 4% a day toward the price", adding "which has taken it above where the wall buys" when it stands above the placed wall's top by more than the figures shown round away; before the first placement it is "First wall at most", with the lowest price since the seed, which counts as a placement; their tips name them "The wall's top" and "The wall's floor", the floor's as "a limit for the next placement of the wall, not for the wall already placed".
  A floor above the top is the market's real state, not a fault: the wall is placed no higher than the floor and the lowest close since the placement before, and the floor then crawls toward the reference until the next placement, as devnet's demo market showed on 2026-11-29 (slot 527,423,409: top and lowest close 0.0₅8903, floor 0.0₅8949, reference 0.0₅9058).
- A market already seeded closes the metadata's `seed` form under Actions, which says when and by whom it was seeded and offers nothing to simulate ([`PIPESCOPE-204`](../decisions.md#pipescope-204-a-form-the-market-closes)).
- The create form, the strategy's own `init` form, starts with the values in `apps/terminal-web/src/products/buyWall/config.ts`, IMD's 1% fee, 15% reward share and 20% cap floor and cap decay, half the market's part of the fee to the wall, and the connected wallet as both recipients and the seeder; it shows the whole fee split beside the fields and takes the seed's amounts, sending `create_market`, both fee accounts and `seed` in one transaction ([`POOL4-57`](../decisions.md#pool4-57-the-create-forms-pre-filled-values)).

As built in [Aviary: the buy wall's panel in plain words](https://github.com/imDev2023/testing-pipeline/issues/399), after #308's newcomer test met the panel as a wall of terms ([`POOL4-73`](../decisions.md#pool4-73-the-panels-words-plain-first-the-terms-in-tips)):

- The panel opens with how a buy wall market works in a trader's words: "When a sell leaves this market holding more tokens than its limit, the extra is cut out without moving the price: the tokens cut are burned, but for a reward share, and the SOL cut with them becomes a buy wall that buys the token below the price."
- It names Pool4's designers once, saying who they are, in the line after: "A port of Pool4, which IMD and Adam designed for Uniswap on Ethereum."; the designer share is then "for Pool4's designers", and the suite share "for Aviary's treasury".
  The create form's whole fee split, the other place they are named, says "Designer share, for IMD and Adam, who designed Pool4", and its earnings table "Pool4's designers".
- "Read at slot" and the slot end those lines; why the panel reads the market's state and not its vaults is in that phrase's tip.
- Each fact is named in plain words, and a fact that stands for one of the AMM's terms carries the term in a tip on its name, on hover, on focus and on a tap, with a dotted underline saying a tip is there; the tip opens with the term and says what it is:

  | Part | Plain name | Tip names |
  | --- | --- | --- |
  | Price and the buy wall | Wall buys at, Next wall at most (First wall at most before any placement), Waiting for the wall | The wall's top, the wall's floor, idle SOL |
  | The token limit (was Inventory cap) | Limit now, Held for sale, Lowest limit, Falls at most, Can fall now | The inventory cap, what the curve holds, the cap floor, the cap decay, the allowance built up |
  | Burns and rewards (was Retired, owed and burned) | Waiting to burn | Retired tokens |
  | Set at creation (was Parameters and recipients) | Reward share, as "of the tokens cut as the limit falls, paid instead of burned" | That only cut tokens the limit's own fall matched earn it, so rewards never pass the share of how far the limit falls |

- A term's name takes one line in the layout, so it lines up with the plain names and its value; its tap area reaches past the text without moving anything: a control's height (`--control-min-height`) where the name sits beside its value, and on a phone, where the name sits above its value, the row's padding above and the gap below, about 32 px, so it never covers the value.
- The Actions tab's keeper jobs use the same words: "Settle the tokens waiting to burn", what `settle` would burn "waiting to burn", and what `place_wall` would place "waiting for the wall or spent by it".
- The suite share's wallet is "Aviary's treasury" in the panel and in the create form's earnings table alike.
- Every figure the panel showed before stays, and the Staking part is as #327 and #363 built it.

## For the shared engineering bar

What `README.md` asks each product's file to add; the mainnet upgrade policy is under "Upgrades and freezing".

### Compute ceilings

Asserted per instruction in test layer 5; the build ticket measures each one and may lower it, and raising one needs a written reason here.
They start from another Pool4 port's swaps on devnet, measured at 13,000 to 29,000 units, with room for 256-bit maths.
No transfer hook runs on a seeded market's token but a contained token's ([`POOL4-48`](../decisions.md#pool4-48-a-transfer-hook-at-the-seed)), so they cover every transfer the strategy makes, including those of a token whose hook was cleared, which the tests measure beside SPL Token and Token-2022; the containment hook's own `Execute`, about 5,700 units on each transfer of a contained token, is the hook's, measured against its own ceiling (`docs/spec/containment-hook.md`, "Measured").

| Instruction | Ceiling (compute units) | Main cost |
| --- | --- | --- |
| `pipeline_quote` | 40,000 | Two pricing steps at most; well under the quoter's 200,000 cap |
| `pipeline_swap`, one step | 45,000 | Pricing, one output transfer, the books and the guard |
| `pipeline_swap`, crossing into the wall and trimming | 60,000 | Two pricing steps and the trim |
| `pipeline_resolve_accounts` | 10,000 | Two accounts, the output vault and the vault authority |
| `pipeline_market_info` | 10,000 | |
| `pipeline_init_market` | 120,000 | Creating two vaults |
| `seed` | 80,000 | Two transfers in and two square roots |
| `pipeline_seed_liquidity` | 180,000 | Creation plus the seed |
| `pipeline_check_seed` | 30,000 | The mint rules and the opening price's square root, inside every launch ([`POOL4-76`](../decisions.md#pool4-76-pipeline_check_seeds-compute-ceiling)) |
| `place_wall` | 50,000 | Closing and placing the wall, one transfer |
| `settle` | 30,000 | One burn |
| `pay_rewards` | 60,000 | One transfer, possibly creating the recipient's token account |
| `sweep_fees` | 60,000 | One transfer, possibly creating the recipient's token account |
| `set_fee_recipient`, `set_rewards_recipient` | 40,000 | Deriving the stake vault's and the stake pool's addresses, at 1,500 for each bump tried, which the market's own address decides |
| `open_staking` | 60,000 | Creating the stake pool and the stake vault |
| `stake` | 40,000 | One transfer in, possibly creating the position |
| `claim`, `unstake` | 60,000 | One transfer, possibly creating the staker's token account |
| `stream_rewards` | 30,000 | One transfer between two vaults |

Measured on 2026-11-12 by [Buy wall AMM: plain trading through the router](https://github.com/imDev2023/testing-pipeline/issues/48), on markets from 10^-7 to 10^9 lamports a unit and trades from dust to a third of a pool: `pipeline_quote` at most 15,682 units, a one-step `pipeline_swap` 14,837 to 27,630 (a hook's own compute left out), and `pipeline_resolve_accounts` 5,181 to 5,372.
The ceilings stay as they are for the wall's second step and the trim.
Measured on 2026-11-12 by [Buy wall AMM: the inventory cap](https://github.com/imDev2023/testing-pipeline/issues/49), on the same five markets: a buy that lowers the cap 22,240 to 35,480 units and a sell that trims 26,649 to 33,223, within their ceilings of 45,000 and 60,000 (a hook's own compute left out); with the cap's steps on every swap, the costliest one-step swap of the earlier measurement is now 36,396.
Measured on 2026-11-16 by [Buy wall AMM: the buy wall](https://github.com/imDev2023/testing-pipeline/issues/50), on the same five markets: `place_wall` 16,858 to 29,143 units (the most when it closes a wall that has bought tokens, on the market of 10^-7 lamports a unit), a sell that crosses into the wall and trims 41,013 to 48,388, and its quote 25,886 to 28,534; the ceilings stay as they are.
Measured on 2026-11-17 by [Buy wall AMM: hardening](https://github.com/imDev2023/testing-pipeline/issues/55), with the floor's slot rule ([`POOL4-50`](../decisions.md#pool4-50-when-the-walls-floor-moves)), on the same five markets: `place_wall` 17,611 to 29,889 units, about 750 more for reading the Clock and bringing the floor up to date; the ceilings stay as they are.
Measured on 2026-11-16 by [Buy wall AMM: payouts and recipient handovers](https://github.com/imDev2023/testing-pipeline/issues/51), on SPL Token, Token-2022 and Token-2022 with a transfer hook, with recipients whose associated token accounts have bump 255 (a payout derives that address twice, once itself and once in the associated token program, at 1,500 units for each bump below 255, a cost of the recipient's address and not of the program): `settle` 6,894 to 8,605 units, `pay_rewards` 10,383 to 19,390 into an account that exists and 27,354 to 40,213 when it creates one (the most for the hooked Token-2022 token, the hook's own compute left out), `sweep_fees` 10,381 into an account that exists and 27,347 when it creates one, and a handover 1,590; the ceilings stay as they are.
Measured on 2026-11-17 by [Buy wall AMM: hardening](https://github.com/imDev2023/testing-pipeline/issues/55), with the payouts sharing one helper and a handover refusing the market's own addresses ([`POOL4-52`](../decisions.md#pool4-52-which-wallets-a-role-may-be-handed-to)), on the same three tokens: `pay_rewards` 10,242 to 19,249 units into an account that exists and 27,204 to 40,063 when it creates one, `sweep_fees` 10,230 and 27,187, and a handover 3,196 (deriving the vault authority from its stored bump costs most of the rise); the ceilings stay as they are.
Measured on 2026-12-06 by [Buy wall AMM: staking with streamed rewards for a market's reward share](https://github.com/imDev2023/testing-pipeline/issues/315), on SPL Token, Token-2022 and Token-2022 with a cleared transfer hook, with a staker whose associated token account and position derive at bump 255 (each address the program derives costs 1,500 units for every bump below it, a cost of the staker's address): `open_staking` 16,166 to 26,664 units (the market's own address decides the bumps of the stake pool and vault it derives), `stake` 11,699 to 14,053 creating the position and 7,809 to 10,163 into it, `stream_rewards` 8,244 to 10,598, `claim` 11,841 to 14,183 and 28,692 to 34,994 when it creates the staker's token account, and `unstake` 11,733 to 14,340, closing the position included; a handover now measures 6,316 to 12,316, with the stake vault's and pool's addresses derived, and `pay_rewards` up to 35,041 creating an account; every ceiling holds.
Measured on 2026-12-16 by [Buy wall AMM: answer pipeline_check_seed](https://github.com/imDev2023/testing-pipeline/issues/410), on SPL Token, Token-2022 and Token-2022 with a cleared transfer hook, each opening at the worked example's price, the highest opening price and the lowest a seed of `MIN_SEED_LAMPORTS` can reach: `pipeline_check_seed` 11,063 to 18,173 units, the most with the hook's extension to walk.
Measured on 2026-11-12 by [Buy wall AMM: seeding by another program](https://github.com/imDev2023/testing-pipeline/issues/53), inside the stand-in launchpad's call in LiteSVM: `pipeline_seed_liquidity` 48,850 units for an SPL Token token, 59,716 for a Token-2022 one and 65,802 for one with a transfer hook (the hook's own compute left out), and 60,847 for an SPL Token token on a local validator; its ceiling stays at 180,000, room for what later tickets add to creation and the seed.

### Invariants for test layer 3

Beyond the shared three (value conserved, every holder can exit, each quote equals its swap), checked after every step of generated sequences of swaps, keeper jobs and clock jumps, including several trades in one slot:

- Every invariant in "Ledgers".
- "Every holder can exit" means, at a price bound ([`POOL4-36`](../decisions.md#pool4-36-every-holder-can-exit-at-a-price-bound)): a holder's whole holding sells, or it pays nothing (worth less than one lamport), or it is more than the curve can take before `MIN_SQRT_PRICE` and is refused whole, as "Rules for both" says, and then the most the curve can take sells or pays nothing, and one token unit more is refused for the bound.
  A trim can leave a curve of `MIN_LIQUIDITY` close to the bound, which takes fewer tokens than some holdings; what such a holding cannot sell could only sell below the bound, for the `(L + W) × MIN_SQRT_PRICE / Q` lamports the curve and the wall keep there, which no sell reaches for anyone, with or without the cap.
  A trim lowers `L`, so it only shrinks that amount, which is less than one lamport whenever `L + W` is below 2^32.
- A trim never changes `sqrt_price`.
- A buy sold straight back never returns more than it cost, whatever keeper jobs run in between: in its own slot `place_wall` is refused, and a buy sold back after `place_wall` in a later slot with no time passed in between never returns more either, whether it opened its slot or followed a fall earlier in that slot (the back-run the placement cap closes, [`POOL4-50`](../decisions.md#pool4-50-when-the-walls-floor-moves)).
- A placed wall's top is never above the lowest close since the last placement, which every swap's close lowers and only `place_wall` resets, to the price at placement.
- For the rewards recipient, settling and paying itself inside the round trip, the rewards it takes never exceed the reward share of the cap's fall and of the cap's fall left unmatched before it.
- The reference and the floor never move on a trade in the slot they were last updated in, and `place_wall` is refused in a slot a swap has run in.
- No instruction other than `pipeline_swap` changes `sqrt_price` or the counters.
- For every stake pool, after every step of sequences of stakes, claims, unstakes, `stream_rewards` and clock jumps with several stakers: `streamed_in` equals `stream_unreleased + released_unsettled + owed_total + claimed`, the stake vault holds at least `staked + stream_unreleased + released_unsettled + owed_total`, `staked` is the sum of the positions' stakes, every staker can unstake everything, and once the stream has ended and every staker has left, everything streamed in has been claimed.

### Accepted `pipeline-check` warnings

None.
Exact-out checks are skipped by design and need no reason.
The checks that shape this design are `quote_matches_swap` (exact to the unit), `determinism` (the same quote twice, and for any trader), `round_trip` (a buy sold straight back never returns more), `dust_and_zero` (a zero input is refused) and `transaction_size` (a swap resolves two accounts, the output vault and the vault authority).
The checker sizes its trades from vault balances, which include the wall and the other ledgers; that needs no special handling.

## Where it differs from IMD's Pool4

| | IMD's hook | The buy wall AMM |
| --- | --- | --- |
| Fee | 1%, on whichever token comes in | Chosen per market, 0.25% to 3%, always in SOL |
| Who gets the fee | The hook's owner | 10% IMD and Adam, 10% us, the rest the market's fee recipient and buy wall |
| Owner powers | Close the market, withdraw the position, the wall's SOL and the fees, change every parameter | None; a recipient may hand over its own role |
| Reward share | To IMD's stakers, bonding reserve and nodes | To one rewards recipient per market, which may be the market's own stake pool |
| Rates for the wall's guard | Per block | Per second |
| Decay allowance while idle | Unlimited | One day |
| Burns | Bridged to Base | Native |
| Trim and payouts inside a swap | Held as claims, settled later | Booked in ledgers, paid by keeper jobs |

## Building it

- Generate the program from Pipeline's Apache-2.0 strategy template with `scripts/new-strategy.sh`, from a scratchpad clone at `5ad130d`, and pin the Pipeline crates to `rev = "5ad130d"`, as for the tax AMM.
- Replace the template's Borsh-decoded pool account with the fixed-size, zero-copy market state above.
- Keep the pricing, the cap and the wall's guard in pure functions that take no accounts, so the proofs and the worked example run against them directly.
- Keep the program keypair in `~/.config/testing-pipeline/devnet/`, never in the repo.
- Build and test with the toolchain in `docs/toolchain.md` (`source scripts/toolchain-env.sh`).

### Build tickets

Cut by [Cut Pool4 for Solana's build tickets](https://github.com/imDev2023/testing-pipeline/issues/24) on 2026-11-10, labelled `build`, one session each, in run order:

1. [Buy wall AMM: a market opens](https://github.com/imDev2023/testing-pipeline/issues/47): the program from the template, the fixed-size market state and its byte offsets, creation, the mint rules and the seed.
2. [Buy wall AMM: plain trading through the router](https://github.com/imDev2023/testing-pipeline/issues/48): curve pricing both ways, the fee and its split, the ledgers and counters, and `pipeline-check` clean.
3. [Buy wall AMM: the inventory cap](https://github.com/imDev2023/testing-pipeline/issues/49): the ratchet, the decay credit and the trim.
4. [Buy wall AMM: the buy wall](https://github.com/imDev2023/testing-pipeline/issues/50): two-step pricing, the guard and `place_wall`.
5. [Buy wall AMM: payouts and recipient handovers](https://github.com/imDev2023/testing-pipeline/issues/51): `settle`, `pay_rewards`, `sweep_fees` and both handovers.
6. [Buy wall AMM: seeding by another program](https://github.com/imDev2023/testing-pipeline/issues/53): `pipeline_seed_liquidity` with a stand-in launchpad; it can run beside tickets 3 to 5.
7. [Buy wall AMM: the release gate and layout fixtures](https://github.com/imDev2023/testing-pipeline/issues/54): the gate, the fixtures and their CI job, and tests that show it refusing a build that would strand a market.
8. [Buy wall AMM: hardening](https://github.com/imDev2023/testing-pipeline/issues/55): the hardening ticket, before the first deploy, so the registered bytes are hardened and the layout freezes once.
9. [Buy wall AMM: deploy on devnet, register with Pipeline and run a demo market](https://github.com/imDev2023/testing-pipeline/issues/56): the end of the program's chain, with the whole lifecycle on devnet and one upgrade through the release gate on a live market.
10. [Buy wall AMM: Aviary panel and forms](https://github.com/imDev2023/testing-pipeline/issues/57): after the deploy and Aviary's own build tickets.

The first waits for the tax AMM's first build ticket, which sets up the on-chain workspace, CI, the router fixture and the review skills.

Staking (see "Staking") was cut on 2026-12-06 from [Buy wall AMM: staking with streamed rewards for a market's reward share](https://github.com/imDev2023/testing-pipeline/issues/315), which built the spec, the program with its proofs, tests, metadata, client, keeper job and demo step, and the devnet redeploy with a demo pool; then, in run order:

1. [Buy wall AMM: the release gate replays stake pools and positions](https://github.com/imDev2023/testing-pipeline/issues/325), before any later upgrade.
2. [Buy wall AMM: hardening of staking](https://github.com/imDev2023/testing-pipeline/issues/326), after the gate.
3. [Aviary: the buy wall panel shows staking and signs it](https://github.com/imDev2023/testing-pipeline/issues/327), after the redeploy; it can run beside the other two.
Tickets 1 to 8 are verified end to end through the real router copied from devnet, in LiteSVM; ticket 9 runs every check in "Done means" on devnet itself.

### Done means

- LiteSVM tests through the real router cover:
  - pricing both ways above, across and inside the wall, and quotes matching swaps in each;
  - the fee and its split at the lowest, a typical and the highest rate, with every wall split from none to all;
  - the trim leaving the price unchanged, and `MIN_LIQUIDITY` stopping one;
  - the ratchet with its decay credit, its one-day limit and the cap floor, and the ratchet switched off;
  - the wall's reference ignoring trades in the same slot, and its floor's crawl;
  - pumping the price, placing the wall and dumping never profiting;
  - each keeper job, its refusals and its rounding, with a frozen or missing recipient account never blocking trading or the other payouts;
  - both recipient handovers and every refusal by anyone else;
  - refusal of exact-out, of bypass, of every refused mint extension and of live mint or freeze authorities;
  - a token with a live transfer hook (Pipeline's `test-hook`, its program or its authority still set) refused at the seed by both seeding paths, and one whose hook was cleared through the seed, swaps and `pay_rewards`;
  - donations never credited, and the counters;
  - seeding by another program at the seeder-scoped address.
- The worked example's numbers are reproduced exactly.
- `pipeline-check` passes every check on a seeded market with no warning (with `exact_out_refund` skipped), both in the tests and against devnet.
- The release gate script exists, runs in CI against the fixtures, and has passed against devnet before every upgrade there.
- On devnet:
  - the program deployed and registered with the router's `register_strategy`, with its metadata and conformance report published;
  - one market created with a fresh test token, seeded, and traded both ways through the router;
  - a sell that trims, the wall placed and then sold into, a settle that burns, rewards paid and fees swept, with slot 1 refused while `DESIGNER_RECIPIENT` is unset.
- Its Aviary panel and forms, as `README.md` asks of every product.
- Whatever else `README.md` requires of our on-chain programs.
