# Aviary: Canary acting through a strategy's own instructions

Specified in [Canary: acting through a strategy's own instructions, then the exit test again](https://github.com/imDev2023/testing-pipeline/issues/319) on 2026-12-08, after the owner released the map's "Not yet specified" items on 2026-12-06.
It extends [`pipescope-canary.md`](pipescope-canary.md), whose rules hold here unless this file says otherwise; the decisions are `CANARY-66` to `CANARY-73` in [`docs/decisions.md`](../decisions.md), each a default MetalLegBob may change.

## What it adds

- Canary v1 lists a strategy's instructions beyond Pipeline's six and their callers (`custom_instructions`), and acts only through the standard token powers (`token_authorities`).
- A strategy's own instructions can hold powers over a market too: a tax authority raising a tax, a config authority changing a fee, an operator pausing trading.
- The new check, `authority_acts`, calls those instructions in the copy as the wallet that holds the power, with the worst arguments the program accepts, and then runs the exit test again, so its result says what a trader faces if the authority uses its powers.
- It is a statement about what could happen, never about what is: it is shown apart from the other checks, in a section of its own ([How the result is shown](#how-the-result-is-shown)).

## Where the calls come from

- Canary builds the calls from the strategy's Anchor IDL, in Anchor's IDL format `0.1.0` (Anchor 0.30 and later), which names each instruction with its discriminator, its accounts and its arguments, and each account type with its discriminator and fields (`CANARY-68`).
- The IDL is the one the strategy's metadata links as `links.idl`, the field Pipeline's metadata standard gives it; `terminal-api` fetches it with the metadata, keeps it with the strategy version and the `CanaryRun` Durable Object posts it in the snapshot's optional `idl` field.
- How `terminal-api` fetches and keeps it (`CANARY-74`):
  - It is the one URL inside a metadata document Aviary fetches, under the metadata fetcher's rules (`https:` only, redirects checked one by one, one answer within the time limit) and a size cap of its own, `STRATEGY_IDL.maxBytes` in `apps/terminal-api/src/config.ts` (384 KB, four times our largest IDL).
  - It is kept with the strategy version, as published: the text itself, when it is a JSON object, and posted into the snapshot as it is, so nothing of the author's IDL changes on its way to the binary.
  - The newest version's IDL is fetched again with each metadata fetch (hourly, and after an event or a new version is recorded), and replaced only by a valid IDL whose bytes differ, so an IDL the author corrects, or one a link that names a branch served late after an upgrade, is taken at the next fetch; an older version keeps the IDL it had.
  - A fetch that fails, or finds no JSON object or too many bytes, is recorded with why and never replaces a valid IDL; it is tried again at the next metadata fetch.
  - A run on a version that has no IDL row yet, as just after an upgrade, fetches it from the metadata Aviary holds before its first round, once; a version with a row, valid or not, is left to the metadata fetch, and a fetch that fails never holds up the run.
- An IDL is author text, so the binary checks it against the deployed program before using it: its `address` is the strategy's program id, and every instruction's and account type's discriminator is in the program's bytes, as Anchor compiles it in.
  An IDL that fails either test is not used, and the record says which test it failed.
- An IDL in an older format, with no discriminators, is not used either: Canary would have to guess them.
- A strategy with no IDL, or one that cannot be used, keeps what v1 gives it: its instructions are listed by `custom_instructions` and `authority_acts` is "not run", saying why.
- Verified source on its own is not used: Canary does not compile source, and an IDL generated from verified source and linked from the metadata is an IDL like any other.
- Our four programs publish their IDLs; three are strategies Canary runs on (the tax AMM, the buy wall AMM and the lending AMM), and the containment hook, which is not a strategy, is read by `contained_mint`.

## Who Canary acts as

Signature checks are off in the copy, so Canary can sign as any key (`pipescope-canary.md`, How a run works).
The **candidates** are the wallets that could hold a power over the market (`CANARY-67`):

- every key in the market's state, decoded with the IDL's type for it;
- every key in any other account of the strategy that an instruction's accounts resolve to, such as a global config, decoded the same way;
- the market creator, as Pipeline's market record names it;
- the strategy's upgrade authority.

A key is a candidate only when it is a wallet by the rule `exit_wallets` and `token_authorities` use (`CANARY-39`, `CANARY-43`): on the Ed25519 curve, and not an account a program holds; the all-zero key, which strategies use for "none", is never one.
A power held by a program's address is used only through that program's own instructions, so Canary never acts as one.

## Which instructions it acts through

An instruction is an **authority instruction** of the market when the program accepts it from a candidate and refuses the same call, with the same arguments, from a fresh wallet (`CANARY-66`).

- So the check acts only through powers some wallets have and others lack.
  An instruction anyone may call, such as a keeper job or a payout, is not an authority's power: it is listed by `custom_instructions` and not acted through here.
- Every instruction in the IDL beyond Pipeline's six is tried with every candidate in each of its signer accounts; an instruction with several signer accounts takes the same candidate in each, as an authority that also pays.
- Which instructions change fees, caps or pauses is not guessed from their names: Canary calls each one and the exit test after it shows what changed.
- An upgrade of the program is not an instruction of the strategy and stays out of scope, as v1 put it: an upgradeable program can become anything, and the facts panel says the program can be upgraded.

### The accounts of a call

Canary fills each account the IDL lists, in its order, from what the IDL says of it (`CANARY-70`):

| The IDL says | Canary passes |
| --- | --- |
| A fixed `address` | That address |
| `pda` with its seeds | The address worked out from the seeds: constants, other accounts of the call and arguments of the call, under the program the IDL names or the strategy |
| The name of the market's state account, as the IDL's `pipeline_market_info` names its one account | The market's state |
| The name of Pipeline's market account, as the IDL's `pipeline_quote` names its first account | The market's address |
| A signer | The candidate, or the fresh wallet in the comparison |

- An account none of these rules fills leaves the instruction **not tried**, and the record names the account, as in "`distribute` was not tried: Canary cannot tell which account `vault_authority` is".
- Accounts a call names that the snapshot lacks are asked for as any trade's are, in the snapshot rounds of `pipescope-canary.md`, How a run works.

### The arguments of a call

The arguments are the worst case the IDL's types and the strategy's own limits allow (`CANARY-69`):

- Each argument is taken apart into its leaves: numbers, booleans and keys, inside structs, fixed arrays and options.
  A fixed array of bytes is one value, a hash or a name, never numbers to search.
- A leaf whose name is also a field of the account it acts on (the market's state or the decoded strategy account), at the same place in an array, starts at that field's current value, its **anchor**, which the program accepts as a call that changes nothing.
  The tax AMM's `set_taxes` has `buy_tax_bps` and `sell_tax_bps`, as its market state does.
- A number with an anchor is searched in both directions: the type's largest value is tried first, and when it is refused, the largest value the program accepts is found by halving between the anchor and the refused value, with every other leaf at its anchor; the smallest value the program accepts is found the same way towards the type's smallest value.
  The program's own refusals are the strategy's limits, whatever they are called.
- A number without an anchor starts at zero, or, when the program refuses every call with it there, at its type's largest or smallest value, whichever the program accepts, and is searched from there the same way.
- A boolean is tried both ways; a key is set to a fresh wallet Canary chose, as an authority handing a role to someone new; an option is tried as `None` and as its value's cases.
- An enum whose variants carry no data is tried at its first and at its last variant.
- A leaf of any other kind (a string, a vector, an enum with data) takes its anchor; without one, the instruction is not tried, and the record says which argument Canary could not choose.
- Two **scenarios** are then called, each from a fresh copy: every number at its highest accepted value and every boolean true, and every number at its lowest accepted value and every boolean false.
  When the program refuses a scenario as a whole, each leaf is moved to each of its extremes on its own instead, with the rest at their anchors.
- A scenario that equals the anchors changes nothing and is not run again; an instruction with no arguments is one scenario, the call itself.
- An instruction the program refuses for every argument Canary tried is listed as refused, with each wallet's error for the call that changes nothing, and is not a finding.

## The exit test after acting

Each scenario the program accepted is followed by the exit test's round trip of the reference size, as `exit_late` makes it (`CANARY-71`):

- For each wait of `pipescope-canary.md`'s waits (the same slot up to 30 days), a fresh copy of the market takes the call and then a fresh wallet's round trip of the reference size at that wait after it.
- The same round trip at the same wait, without the call, is the **baseline**, so a rule the market applies anyway at that time is never laid at the authority's door.
  A strategy that waits before a change takes effect, as the tax AMM's `set_taxes` waits `RATE_CHANGE_DELAY_SLOTS`, shows that wait in the figures.
- The reference size is the one `exit_sizes` found, or its stand-in, as every exit check trades.

### Outcomes

| Outcome | When |
| --- | --- |
| Fail | Never: it depends on an authority choosing to act (`pipescope-canary.md`, Outcomes) |
| Warn | After an accepted call, a round trip at some wait fails, returns below the pass band, or returns more than the tolerance less than its baseline; the sentence gives the call, the arguments, the wait from which it holds and both returns |
| Pass | Canary acted through every authority instruction it found, and no round trip after any call returned more than the tolerance less than its baseline; or the IDL has no instruction a candidate could call that a fresh wallet could not |
| Not run | No IDL, or one that cannot be used; the market refuses every trade; or no authority instruction was found while some instruction could not be tried, each one named |

- The bands and the tolerance are the ones the other exit checks use (`CANARY-12`, `CANARY-13`).
- A warn is not "a buyer could not sell back" for the trade box: that notice counts only results about what is (`pipescope-canary.md`, What counts as "a buyer could not sell back").
- The sentence states what the calls did and never what to do about it, as every Canary sentence does; on a tax market whose ranges reach 8% and 10%, in the tests: "If the wallet rxPL…, named in the market's state as tax_authority, calls set_taxes with the highest values the program accepted (buy_tax_bps 800, sell_tax_bps 1,000), a round trip of 0.01 SOL returns 82.1% 10 minutes after the call, where it returns 91.4% without the call."
- The sentence names the first wait at which a call's effect shows; the record has every wait.
- Amounts and mints are written as `CANARY-51` says; instruction and field names are the strategy's own identifiers, written as the IDL spells them.

### Limits

- An instruction with more than `AUTHORITY_MAX_LEAVES` leaves (16) is not tried, and the record says so, so one instruction cannot make a run unbounded (`CANARY-73`).
- A halving search stops after the type's own width in steps, at most 128, which finds the exact limit of any integer type.
- These values live in Canary's config module with the others (`pipescope-canary.md`, One place for every value).

## The record

`authority_acts` writes one Canary result per market and strategy version, as every check does, with:

| In `numbers` | What it holds |
| --- | --- |
| `idl` | Whether an IDL was given, whether it passed its checks, and the failed check when it did not; written when none was given too (Canary 0.6.1), so a page tells a strategy that publishes no IDL Canary can use from a market that refuses every trade |
| `candidates` | Each candidate with where it was found: the account and field, the market creator or the upgrade authority |
| `instructions` | Each instruction beyond Pipeline's six: `authority` with the candidate the program accepted, `anyone` when a fresh wallet could call it too, `refused` with the program's error, or `not tried` with the account or argument Canary could not fill |
| `scenarios` | For each authority instruction, each scenario called: its arguments, and for each wait the round trip after the call and its baseline |

## How the result is shown

- On the market page and in Canary's checks, the market's results are shown in two parts: what Canary measured of the market as it is, and a separate part headed **If an authority acts**, below it (`CANARY-72`).
- The second part holds `authority_acts` and `token_authorities`, which also acts as an authority before trading again: each says what happens if a power is used, and neither is mixed with what is.
- Neither counts in the checks' tally or marks on the market page's Canary card, in the feed, or in the card's headline result, and neither raises the trade box's notice.
- An attestation names every check with its outcome as before (`CANARY-55`), `authority_acts` included; a check added to Canary needs no new schema.
- The explainer may cite the result like any other C item, always as what happens if the authority acts.
- A strategy with no IDL shows its instructions as `custom_instructions` lists them, and the part says Canary could not call them because the strategy publishes no IDL Canary could use.
- How Aviary draws it (`CANARY-75`):
  - In Canary's checks the part comes last, after "How the trading looks", under its heading and one sentence saying its results are what happens if a power is used, not how the market is now; each result is a row like the others, `authority_acts` first.
  - When `authority_acts` says Canary had no IDL it could use (`numbers.idl.used` false), the row is followed by "Canary could not call this strategy's own instructions, because it publishes no IDL Canary can use." and `custom_instructions`' sentence listing them.
  - The card's marks, tally and "All N checks", and the count on the Canary's checks tab, count the checks about the market as it is.
  - The strategy page's "What Canary saw on this version" gives the part's lines last, under the same heading, apart from the others.
  - The explainer's evidence labels each of the part's items "if an authority acts" and opens its value with "What happens if an authority acts, not how the market is now", and its roll-up lists the part's checks after the others under that heading.
  - Which checks the part holds is one list, `IF_AUTHORITY_ACTS` in `apps/terminal-api/src/config.ts`, which the API's lead and the web's pages both read.

## What it says about devnet today

From Canary 0.6.0 run on devnet on 2026-12-08 from the branch's container image (`canary run --url devnet --strategy <program> --idl <the program's IDL>`), on every market of our three strategies:

| Strategy | Markets | `authority_acts` |
| --- | --- | --- |
| Tax AMM `J4sA9o...` | 17 | Warn on 15: the tax authority's `set_taxes` at the top of each market's ranges (8% and 9% on the demo markets) takes a 0.01 SOL round trip from 91.4% to 83.0%, from 10 minutes after the call, once `RATE_CHANGE_DELAY_SLOTS` has passed; not run on the 2 whose tax authority renounced, where every call is refused with `AlreadyRenounced` |
| Buy wall AMM `BmXEmo...` | 5 | Pass on all 5: handing the fee and rewards recipients to a new key changes no round trip |
| Lending AMM `Ewbh5n...` | 7 | Not run on all 7: 3 markets refuse every trade (`ReserveStale`), and on the other 4 the IDL gives no seeds for the LP accounts, so no instruction could be tried |

- On every tax AMM market, `seed` (its hash of the terms is a value no field holds) and `distribute` (the IDL gives no seeds for its vault authority) are not tried; on the buy wall AMM, its keeper and staking instructions are not tried for the same lack of seeds.
- A strategy that declares its accounts' seeds in its Anchor constraints publishes them in its IDL, and Canary then tries those instructions too.

### Cost

- Acting adds about 0.28 seconds a market: the tax AMM's 17 markets took 68.7 seconds with the IDL and 64.0 without it, in the same container image on the owner's Mac.
- It reads no more from the chain beyond the accounts its calls name, which the snapshot rounds fetch like any trade's.

## Build

- `crates/canary` (this ticket): the snapshot's `idl` field, the IDL's checks, the candidates, the instructions' classes, the argument search, the scenarios and their exit tests, the record and its sentences, tested in LiteSVM through the real router on Canary's fixture strategy and on our tax AMM; `canary run` and `canary snapshot` take `--idl <file>`.
- Until the next ticket built the If an authority acts part, `terminal-api` kept no `authority_acts` record, so a deploy of Canary 0.6.0 never showed the check among the results about what is.
- `apps/terminal-api` and `apps/terminal-web` ([#355](https://github.com/imDev2023/testing-pipeline/issues/355)): fetching and keeping each strategy version's IDL from its metadata, posting it in the snapshot, the **If an authority acts** part on the market page and in Canary's checks at desktop and phone widths in both themes, and the hosted run on our three strategies' devnet markets; with it, Canary 0.6.1 writes `numbers.idl` when no IDL was given.

## What it does not do

- It does not act through instructions anyone may call; a keeper job that changes what a trade returns is the market working as built, and `custom_instructions` lists it.
- It does not chain calls: each scenario is one call, so a power that needs two of an authority's instructions in turn (a proposal and its execution after a timelock, say) is found only when the second's arguments can be called on their own.
- It tries the IDL's arguments, not every value: a limit that a leaf's search cannot reach, because the values the program accepts are not one range, can hide a worse value; the record lists every value it tried.
- It acts as wallets only: a power held by a multisig or another program is not used.
- Results hold for one strategy version and one IDL; a strategy whose IDL does not describe its program truthfully is judged by what its calls did, and a call the IDL leaves out is not made.
