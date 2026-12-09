# Aviary: Canary attestations

Decided in [Canary: results published on-chain as attestations](https://github.com/imDev2023/testing-pipeline/issues/318) on 2026-12-06, after the owner released the map's "Not yet specified" items that day.
Every choice below is a session's default, recorded in the decision register as `CANARY-53` to `CANARY-59` with the change to `PIPESCOPE-37`, and MetalLegBob may change any of them.
It builds on [`pipescope-canary.md`](pipescope-canary.md), whose Records section says what one Canary result holds.

## What an attestation is

- An attestation publishes one market's latest Canary results on-chain, so an integrator (another terminal, a wallet, a bot or a program) can read them without asking Aviary's API and without trusting that its answer is what Canary found.
- It says only what the results say: who attested them, the market, the strategy version, the router version, the slot and time of the run, the Canary version, each check's outcome and whether a buyer could not sell back.
- Like every Canary result it is evidence, not a verdict: it detects and cannot prove a market safe, and it says nothing about a later trade or a later strategy version ([`pipescope-canary.md`](pipescope-canary.md), What Canary is).
- An attestation is as honest as the key that signed it.
  It moves the trust from Aviary's API answering now to Aviary's attester having signed then, on a public record anyone can read and anyone can check against Canary's own code, which is public.

## The standard: the Solana Attestation Service

- Attestations live on the **Solana Attestation Service** (SAS), the Solana Foundation's MIT-licensed attestation program, `22zoJMtdu4tQc2PzL74ZUT7FrwgB1Udec8DdW4yw4BdG` on devnet and mainnet (`CANARY-53`).
- SAS is the existing standard on Solana for exactly this shape: an issuer's **credential** that names who may sign, a **schema** that fixes the fields, and **attestations** whose data the program checks against the schema when they are written.
- So we write no program: the bar in [`README.md`](README.md) applies to programs we write, and here the on-chain code is the Foundation's, used as deployed.
- Weighed and not chosen: a small program of our own, which would hold the same fields and need the whole bar and a hardening ticket for no capability SAS lacks; a memo per run, which no program can read and no reader can find by address; and Ethereum's EAS, which has no Solana deployment.
- SAS on devnet is upgradeable by the Foundation (its authority `FC2HWzdiw8U5mLu9trXWPDknuhwaVnaeCQu6pQySVSt3`), and its source's 2.0.0 is not yet deployed.
  The tests run its deployed bytes, fetched from devnet and checked against the executable hash pinned in `fixtures/pins.env` (`SAS_SHA256`), as the router's are; when the Foundation upgrades it the fetch fails, and a PR of its own re-pins it once the tests pass against the new bytes.
  Attestation accounts are the program's own layout, so an upgrade that kept old accounts readable leaves every attestation as it was.

## One account per market and strategy version

- Each market has one attestation per strategy version, and it always holds that version's newest run on the market (`CANARY-54`).
- Its address is the SAS attestation PDA `["attestation", credential, schema, nonce]`, where the nonce is the SHA-256 of `canary-market-result/1`, the market's address, the strategy's address and the 32 bytes of the strategy executable's SHA-256 (`solana-verify`'s executable hash), read as an address.
  Anyone who holds the chain alone can work it out: the market names its strategy, and the strategy's ProgramData holds the executable.
- The version is named by its executable hash, not its deploy slot, because Aviary's deploy slot is the slot of the deploy that put the code there, which a later extension of the ProgramData account (more room, the same code) moves on-chain but not in Aviary's record; the hash is the same for both.
- After each later run the account is closed and created again with the new data **in one transaction**, so no reader ever finds it missing between the two, and the rent comes back to the attester before it is paid again.
- A run whose market could not be run (`canary_run_markets` with status `failed`) writes nothing: the attestation keeps the run before, and its expiry says how old that is.

## On a strategy upgrade

- A new strategy version has another executable hash, so its first run writes a **new attestation** at a new address (`CANARY-54`).
- The old version's attestation stays where it was, holding the last run under that version, with that version's deploy slot and executable hash in its data: it says which version it covered.
- Its expiry then passes, since no run under the old version rewrites it, and a reader that asks for the current version never finds it.
- The router's upgrades are named in the data (`router_deploy_slot`, `router_sha256`) but do not move the address: every market's attestation is rewritten by the run every market gets when the router changes ([`pipescope-canary.md`](pipescope-canary.md), When Canary runs).

## What it holds

The schema `canary-market-result`, version 1, under the credential `canary` (`CANARY-55`):

| Field | Type | Holds |
| --- | --- | --- |
| `market` | `Vec<u8>`, 32 bytes | The market's address |
| `strategy` | `Vec<u8>`, 32 bytes | The strategy program |
| `strategy_deploy_slot` | `u64` | The strategy version's deploy slot, as Aviary records it |
| `strategy_sha256` | `Vec<u8>`, 32 bytes | The strategy executable's SHA-256, the version itself |
| `router_deploy_slot` | `u64` | The router version the run traded through, 0 when the run did not record it |
| `router_sha256` | `Vec<u8>`, 32 bytes | Its executable's SHA-256, 32 zero bytes when not recorded |
| `slot` | `u64` | The slot the market was copied at |
| `run_at` | `i64` | When the run took the copy, in Unix seconds |
| `harness` | `String` | The Canary version that produced the results, such as `canary/0.5.2` |
| `checks` | `Vec<String>` | Each check's id, in the checks' fixed order (`PIPESCOPE-148`) |
| `outcomes` | `Vec<u8>` | Each check's outcome, in the same order: 0 pass, 1 warn, 2 fail, 3 not run, 4 noted |
| `could_not_sell_back` | `bool` | Whether any latest exit result says a buyer could not sell back (`CANARY-38`) |

- An address or a hash is a 32-byte `Vec<u8>`, because SAS has no fixed-size type.
- The checks are named in each attestation, not fixed by the schema, so a Canary version that adds a check writes it with no new schema.
- Each check's reason and numbers stay in Aviary's records: the schema holds what a program can act on, and a reader who wants the sentence asks the API for the result with that check, market, version and slot.
- The schema is fixed on-chain once it exists; a change to its fields is a new schema version, whose attestations live at other addresses.
- With Canary's 17 checks an attestation account is 678 bytes, whose rent is 0.0056 SOL.
- The SAS attestation also holds the signer, the expiry and the nonce the address came from, which the program writes itself.

## Who writes it

- The credential's authority is the operator wallet, `CANARY_OPERATOR` (`9rYtQM57An5FRiVMkE5aZVRMtq5i1uwN3iiAEjRoywCt` on devnet, the project's devnet wallet), whose key stays on the owner's Mac (`CANARY-56`).
- The credential's one authorized signer is **Canary's attester**, a key of its own (`GqFcTQVndew68heSgDBHAxyi4UnsmPorwihbemK22y3c` on devnet), which the API Worker holds as its secret `CANARY_ATTESTER`.
- The attester can do one thing: create and close attestations under this credential; it holds devnet SOL only for their rent and fees.
- If the attester's key leaks, the operator removes it with SAS's `ChangeAuthorizedSigners` and authorizes a new one; a reader checks the signer against the credential as it is when it reads, so every attestation the removed key signed stops verifying at once, and the attester's next runs write them again with the new key.
- The operator wallet set the credential and the schema up once on devnet, `pnpm --filter terminal-attestations setup-devnet`, recorded in `deployments/devnet-canary-attestations.json`; that file is where the reader finds the operator wallet, the one thing a reader takes on trust.
- This changes `PIPESCOPE-37`: the hosted API held no private key at all, and now holds this one.
  Writing from anywhere else would not make an attestation more trustworthy, since whatever signs it signs the results the API stored, and a writer on the owner's Mac would stop whenever the Mac sleeps; so the key sits where the results are made, limited to attesting and revocable by a key that never leaves the Mac.
  `pnpm terminal:deploy` still refuses any other secret.

## When it is written

- After each market's run, once its results are stored, the `CanaryRun` object writes the market's attestation and waits for the transaction to be confirmed (`CANARY-58`).
- Each RPC call of the write gives up after 10 seconds, and the wait for a confirmation lasts until the transaction's blockhash expires, about a minute after it was taken, so a write reported unconfirmed can no longer land, or 90 seconds at most; a stalled RPC holds a market's alarm about two minutes, well inside its budget.
- A confirmed write is recorded in Postgres (`canary_attestations`), which the API reads to link it, so no page asks the chain.
- A write that fails, or is not confirmed in time, is logged and changes nothing else: the run's results are stored, the attestation and its row keep the run before, and the market's next run writes it again.
  Records that cannot become an attestation, such as a slot that is no whole number, fail only the attestation, never the run.
- A deployment without `CANARY_ATTESTER` writes nothing, and `pnpm terminal:deploy` says so; that is every local run and the tests, unless a run is started with the key and `TERMINAL_API_CANARY_ATTESTER=1` for a check like this ticket's (`PIPESCOPE-306`), and the hosted deployment until the secret is put.

## Expiry

- Each attestation expires two days after its run (`CANARY-57`): four 12-hour sweeps missed.
- SAS keeps an expired attestation readable; the expiry tells a reader that Aviary has not attested a newer run, because Aviary stopped, the attester ran out of SOL, or the market's runs keep failing.
- A run older than two days is never attested: SAS refuses an expiry already past.

## What it costs, and who pays

- The attester pays every write: the transaction fee of 5,000 lamports, one signature, and the rent of an account it creates, which closing returns.
- A rewrite therefore costs the fee alone, plus or minus the rent of any change in size, such as a Canary version adding a check.
- The rent is held, not spent: about 0.0056 SOL an attestation, 0.99 SOL for devnet's 177 markets on 2026-12-06, and the same again for each market under each later strategy version, since old versions' attestations stay.
- The operator wallet funds the attester; on devnet that SOL comes from `devnet-airdrop` or the project wallet.
- The month's cost on devnet, measured: see [Measured](#measured).

## How an integrator verifies one

The one thing a reader takes on trust is the operator wallet; everything else is read from the chain (`CANARY-59`):

1. Read the market, a Pipeline router account, for its strategy program.
2. Read the strategy program for its ProgramData, and hash the executable after the 45-byte header without its trailing zero bytes: that is the version, the current one.
   To read an older version's attestation, use that version's executable hash instead.
3. Work out the credential `["credential", operator, "canary"]` and check that it is SAS's account with the operator as its authority.
4. Work out the schema `["schema", credential, "canary-market-result", 1]` and check that it is SAS's account under that credential with exactly the fields above.
5. Work out the attestation's address from the nonce above and check that it is SAS's account, under that credential and schema, with that nonce, signed by a signer the credential authorizes now, and that its data names the same market, strategy and executable hash.
6. Read its outcomes, and its expiry.

`pnpm --filter terminal-attestations verify --market <address>` does exactly this through any devnet RPC, reading six accounts and nothing of Aviary's (`packages/terminal-attestations/src/verify.ts`, which a program or another terminal can copy); `--strategy-sha256 <hex>` reads an older version's.

## Where Aviary shows it

- `GET /v1/markets/{market}/canary` carries `attestation`: the account, the credential and schema, the run it holds (`slot`, `run_at`), the transaction that wrote it, when, its expiry, and whether that had passed when the API answered (`expired`); null when none was written for the version served.
- The market page's Canary card says "Attested on-chain as of slot …, verifiable without Aviary.", its first words a link to the account on the block explorer; once the API says the attestation expired it adds that it expired on that day and no newer run has been attested.

## What an attestation does not do

- It does not hold the reasons or the numbers behind each outcome.
- It does not make a result truer: Canary detects and cannot prove a market safe.
- It does not cover markets Canary could not run, nor a strategy version before Aviary recorded it.
- It does not say anything about mainnet, where nothing of Aviary's is deployed until Pipeline's router is.

## One place for every value

Every value lives in `packages/terminal-attestations/src/config.ts` (`ATTESTATIONS`), and the schema's fields in its `schema.ts`; nothing else in code writes them.

| Value | Default | Decision |
| --- | --- | --- |
| The attestation program | The Solana Attestation Service, `22zoJMtdu4tQc2PzL74ZUT7FrwgB1Udec8DdW4yw4BdG` | `CANARY-53` |
| The nonce's domain | `canary-market-result/1` | `CANARY-54` |
| The credential's and the schema's names, the schema's version and fields | `canary`; `canary-market-result`, 1, the table above | `CANARY-55` |
| The credential's authority and its signer | `CANARY_OPERATOR` (wrangler.jsonc); `CANARY_ATTESTER` (a secret) | `CANARY-56` |
| How long an attestation is meant to be relied on | Two days after its run | `CANARY-57` |
| How long each RPC call of a write may take, and the longest wait for a confirmation | 10 seconds; until the blockhash expires, 90 seconds at most | `CANARY-58` |

## Measured

On devnet on 2026-12-06, from the local run on this ticket's branch (`wrangler dev` with Canary's container and the attester's key), which ran Canary on every one of devnet's 177 markets:

- The credential and the schema cost the operator wallet one transaction, `2XQWbz2JzJp8phCuYBXphPURTxiKj16ndePHJLzw5rpBvnn3F6M7Ti4TbGZhP5T8vcmuv4CEecLm52Pi4CMfH5yp`.
- The first write of a market's attestation is one transaction of one signature: a fee of 5,000 lamports, and 5,609,760 lamports of rent held in the account for Canary's 17 checks (678 bytes).
- A rewrite, `3arDi8Fdgt17T7wFQQLgzR7GEf4MJv9VcpZtnGhefAcFDZZAUYamSJ1g4BuptVMWWh86DMSicatALLT3ogqJNtpe` on market `2aoXNhjCYpGSdRdMBcE6S4A2wQpTo4GEj9gS3PYH3SPp`, closed and created the account in one transaction: a fee of 5,000 lamports, the attester's balance down by exactly 5,000, and 12,418 compute units.
- 95 attestations were written before the attester's 0.2 SOL ran out; the next 82 writes were refused with "insufficient funds for rent", each logged, with the market's results stored.
- The month on devnet, at two sweeps a day over 177 markets, is about 10,620 rewrites: 0.053 SOL in fees, with about 0.99 SOL held as rent, which closing returns, and 0.0056 SOL more held for each market created or each market of an upgraded strategy.
- On the hosted deployment, which holds the attester since `ad6c108` was deployed on 2026-12-08, Canary's run of market `2aoXNhjCYpGSdRdMBcE6S4A2wQpTo4GEj9gS3PYH3SPp` at 02:25:58 UTC rewrote its attestation `JD7DBmyeiVENqdXtA7Un8UZH8JR2jRT6yA6qQot1ZyJE` five seconds later, in `5pFiNAg986HFUYHPA4PnYQGRWXCJRPXHdtw2NK28C3v61wwNVGkaP88siLP4KHpjEbwCvtfx81TbyU629kojKEUf`: a close and a create, a fee of 5,000 lamports, and the attester exactly 5,000 lamports down, as on the local run; `pnpm --filter terminal-attestations verify` verified it from six accounts read through public devnet RPC.
- So the month's devnet cost stands as stated above: about 0.053 SOL in fees for two sweeps a day over 177 markets, with about 0.99 SOL held as rent. The attester was funded with 1.152 SOL on 2026-12-08, moved from the project's `launch-demo` key while every devnet faucet refused.
