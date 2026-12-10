# The mainnet plan

What changes on the day Pipeline's router goes to mainnet, so the suite can follow within days.
Written on 2026-12-06 by [The mainnet plan](https://github.com/imDev2023/testing-pipeline/issues/320), at the owner's request, with no mainnet key made, nothing deployed and nothing bought.
Nothing touches mainnet before Pipeline's router does (`SUITE-10`), and no mainnet date is known.

Every decision below is a default that MetalLegBob may change, recorded in [the decision register](decisions.md) under the ID beside it.
Prices were read on 2026-12-06 from the public pages linked in [Costs](#costs); SOL is converted at $61.77, CoinGecko's price at 19:02 UTC that day.
Pipeline's facts come from its repository at `cb59638` (2026-12-06, after release 0.4.0).

## Owner decisions

These are the owner's to make: every cost, every key and every account.
Each stands as this plan's recommendation until the owner answers it, and each cost line in [Costs](#costs) names the decision that approves it.

- `SUITE-63`: whose accounts carry mainnet Aviary; recommended: the owner's existing Cloudflare account beside devnet, with a new Neon project and a new Helius key, each approved as its own line and portable so MetalLegBob can take any of them over.
- `SUITE-64`: the database plan; recommended: Neon's Launch plan, pay as you go, about $20 a month.
- `SUITE-65`: the RPC plan; recommended: Helius Developer at $49 a month, moving to Business ($499) only if the indexer needs LaserStream.
- `SUITE-66`: who holds the programs' mainnet upgrade authority between deploy and freeze; recommended: one new key on the owner's hardware wallet, used only on the day and gone with the freeze.
- `SUITE-67`: who holds the suite treasury and Aviary's fee wallet; recommended: one Squads v4 multisig, 2 of 3, with a vault for each, 0.1 SOL once.
- `SUITE-68`: an external audit and its budget; recommended: one firm audits all four programs before any is frozen, with quotes asked for through Areta's subsidy programme.
- `SUITE-69`: the SOL the programs' day spends; recommended: about 11.1 SOL ($688), most of it rent the frozen programs keep for good.
- `SUITE-70`: the keeper on mainnet; recommended: the same runner on the owner's Mac with a new key, a 1 SOL float refilled by hand and its caps unchanged.
- `SUITE-71`: Canary's operator on mainnet; recommended: a new key that holds no SOL and signs only re-run requests.
- `SUITE-72`: a domain for mainnet Aviary; recommended: `aviary.trade`, registered at cost on Cloudflare, about $5 a year.
- `SUITE-73`: the explainer on mainnet; recommended: unchanged, Claude Haiku 5.5 behind the owner's approval queue, about $0.006 an explanation.

## Our four programs

### What every program needs

- **A `mainnet` build feature.**
  Only the lending AMM has one today (`LENDING-43`); every other program compiles devnet's addresses with nothing to switch them.
  Each program gets `devnet` and `mainnet` features, exactly one of them, devnet the default, and CI builds both, as the lending AMM's do (`SUITE-75`).
  What the feature switches, per program, is under each program below.
- **Program ids.**
  Each program keeps its devnet address on mainnet, deployed from the same program keypair in `~/.config/testing-pipeline/devnet/` (`SUITE-74`).
  The tax AMM compiles the hook's id and the hook the tax AMM's, Canary compiles the hook's, and Aviary reads all four through the generated clients, so one address per program on both clusters changes none of them.
  If an address were taken on mainnet, which only its keypair's holder can do, that program would get a new keypair, and the mainnet feature would carry its id and its neighbours' references to it.
- **The router.**
  Every strategy compiles the router's address from Pipeline's crates (`psi::PIPELINE_PROGRAM_ID`, `PiPEf4fF...` on devnet), and a market's only exit is a swap the router signs, so a frozen build with the wrong router locks its liquidity for good (tax AMM hardening finding H034).
  On the day, `fixtures/pins.env` gains mainnet rows beside devnet's (the router's id, config and hash); if Pipeline deploys mainnet's router at another address, the mainnet feature carries it (`SUITE-78`).
- **Upgrade authority.**
  All four are frozen (upgrade authority removed) before any market but our own demo market exists on mainnet: `TAX-21`, `HOOK-15`, `POOL4-18` and `LENDING-26`.
  So the upgrade authority lives only from the deploy to the freeze, the same day; it signs the deploy, `register_strategy` and its listing fee, `update_metadata`, OtterSec's verification record and the freeze.
  Who holds it is `SUITE-66`: one new key on the owner's hardware wallet, never on a server or in a session, rather than a Squads vault, since the window is hours and every step it signs is checked as it lands.
  Once frozen, a strategy's metadata URI can never change again, because `update_metadata` needs the upgrade authority or a PDA our programs never sign with, so the metadata is pinned to its commit before the freeze.
- **The release gate, made a mainnet one.**
  `scripts/deploy-devnet.sh` refuses any cluster but devnet or a local validator, on purpose.
  A new `scripts/deploy-mainnet.sh` shares its steps (a verified Docker build of a commit on `main`, the program's own pre-deploy check on the very bytes, the hash and authority checks after the deploy) and adds the mainnet ones (`SUITE-76`):
  - it refuses unless the cluster's genesis hash is mainnet's, the program was built with its `mainnet` feature, and every constant that feature sets is filled (no all-zero `DESIGNER_RECIPIENT`, no devnet USDC, no devnet treasury);
  - it refuses unless the build's compiled router id and hash equal the mainnet pins, and the audit report of `SUITE-68` names the commit's source tree for that program;
  - it takes its keys from `~/.config/testing-pipeline/mainnet/` or the hardware wallet, never from `devnet/`;
  - it records in `deployments/mainnet.json`, and each gate keeps its records under mainnet's genesis hash, which `programs/release-gate` already does;
  - it sends with mainnet settings of its own (a priority fee and retry rounds named at its top), never the devnet ones.
  The tax AMM's and the hook's pre-deploy scripts keep a repository record only on devnet today, and `freeze-gate.ts` refuses mainnet outright; both learn mainnet, with the freeze allowed there and refused on devnet as now (`SUITE-76`).
- **Verified builds.**
  The deploy is the same `solana-verify` Docker build devnet uses, with the image pinned in `fixtures/pins.env`.
  OtterSec's verified builds cover mainnet, so after each deploy and before the freeze the upgrade authority uploads the verification record with `solana-verify verify-from-repo --remote`, and Aviary's trust facts and Pipeline's API then show each program as verified.
- **An external audit.**
  No external audit has been done; each program passed the bar's internal review (Stronghold of Security and Book of Knowledge), Kani proofs, Proptest and invariant fuzzing.
  A frozen program can never be fixed, and Pipeline's own audit report recommends auditing strategies separately before mainnet.
  So the recommendation (`SUITE-68`, the owner's call and budget) is one firm, all four programs, before any is frozen, every finding fixed or signed off, and the fixes through the same tests and gates.
- **Router registration.**
  Each strategy registers once with `register_strategy`, signed by its upgrade authority, which pays the listing fee; Pipeline's code describes the mainnet fee as 1 SOL, under a hard cap of 10 SOL.
  The containment hook is not a strategy and does not register.
- **A demo market and its report.**
  Each strategy's metadata points at a `pipeline-check` report of a real market, so each program's day creates one demo market of our own on mainnet, seeded with the least its rules allow (`SUITE-69`), and commits the report before pinning the metadata.

### The tax AMM

- The mainnet feature sets `SUITE_TREASURY` (today the devnet key `CbqE9TtD...`) to the treasury vault of `SUITE-67`, and the third `QUOTE_MINTS` entry from Circle's devnet USDC to mainnet USDC, `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` (hardening finding H071).
- It is frozen together with the containment hook and the buy wall AMM, in one transaction, by `freeze-gate.ts` (`HOOK-51`).
- Its demo market is a tax market whose liquidity is locked once seeded, so its seed is spent for good.

### The containment hook

- The hook has no cluster constants of its own, but it compiles in the tax AMM's id and quote list (`QUOTE_MINTS`, with the cluster's USDC) and the buy wall AMM's id from their crates, so its `mainnet` feature must turn on both strategies' `mainnet` features, or a frozen hook would keep devnet's ids and refuse mainnet USDC home markets for good (hardening finding C024 of [#374](https://github.com/imDev2023/testing-pipeline/issues/374)); the freeze gate checks each frozen program carries the others' ids.
- Frozen with the tax AMM and the buy wall AMM, all three in one transaction, by `freeze-gate.ts` (`HOOK-51`), extended to mainnet as above, after the audit.
- No hook demo is needed on mainnet: it registers nothing and has no report; anyone binds a token through Aviary's form once it is frozen.

### The buy wall AMM

- The mainnet feature sets `SUITE_TREASURY` to the treasury vault, and `DESIGNER_RECIPIENT`, all zeros today, to the wallet IMD and Adam give for the designer share (`POOL4-18`): the program is never deployed on mainnet with it unset, since a frozen build could never set it.
- Its demo market's seed is at least `MIN_SEED_LAMPORTS`, 0.1 SOL, and nobody controls a market after its seed, so that SOL stays in the market.
- Its gate's mainnet record must pass against mainnet's router before the deploy, as on devnet.
- It is frozen together with the tax AMM and the containment hook, in one transaction, by `freeze-gate.ts` (`HOOK-51`), since the hook trusts its fee counter.

### The lending AMM

- Its mainnet feature exists already: `LENT_MINTS` names Kamino's main market, `7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF`, with its SOL reserve `d4A2prbA...` and USDC reserve `D6q6wuQS...`, and CI builds and tests it on cloned mainnet reserves.
- No klend market of our own on mainnet: our devnet lending market exists only because Kamino's main market is not on devnet.
- Before the audit, the two slot windows tuned to our devnet reserves' steep rate curve, `TRADE_MAX_RESERVE_AGE_SLOTS` (9,000) and `WITHDRAW_MODE_EXIT_DELAY_SLOTS`, are reviewed against the main market's reserves, which refresh about every minute.
- The keeper's `packages/keeper-jobs/lending-amm.ts` already holds both clusters' reserves.

### Single-use AMMs

Not one of the four: each single-use AMM is a client's program (`SINGLE-01`), and its mainnet day is planned with that client once Pipeline's router is on mainnet, not on the suite's own day.
Whatever the client's day looks like, these hold (`SINGLE-05`, from the template's hardening on [#337](https://github.com/imDev2023/testing-pipeline/issues/337)):

- **The upgrade authority goes to the client's timelocked multisig at the deploy**, and stays there until Pipeline's router is frozen or timelocked; the program is frozen only after that.
  A frozen program compiles in the router as it then is, and every exit of its markets is a router swap, so freezing it while the router can still change would hand its markets' exits to the router's upgrade authority for good (hardening finding H033), while the timelock gives holders time to leave before any upgrade of the program itself lands (H032).
  This differs from our four programs, which are frozen the same day under one hardware key (`SUITE-66`).
- **Register and pin before the freeze**: `register_strategy`, and `update_metadata` to the final pinned metadata URI, are signed by the upgrade authority before the program is frozen, since neither can be done afterwards (hardening finding H072).
- **Mainnet USDC**: the program's `QUOTE_MINTS` (`src/config.rs`) names Circle's devnet USDC today; the program gets the `mainnet` feature every program gets (`SUITE-75`), which names mainnet USDC, `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`, in its place, and the mainnet release gate refuses a build that still names devnet's (hardening finding H073).
- **An external review** of the client's program before mainnet is recommended, the client's choice and cost (`SINGLE-04`).

## Aviary

### Hosting beside devnet

- Mainnet Aviary is a second pair of Workers beside devnet's, `terminal-api-mainnet` and `terminal-web-mainnet`, each an `env.mainnet` block in its Worker's `wrangler.jsonc`, with a Neon project, a Hyperdrive and a KV namespace of its own (`PIPESCOPE-277`).
  Devnet keeps running as it is, so tickets still build and verify there first.
- `CLUSTER` becomes a real switch: `terminal-web` hardcodes `"devnet"` today, `CLUSTER_USDC` names Circle's devnet mint, explorer links add `?cluster=devnet`, the indexer's launch readers and the strategy names list devnet programs, `PUBLIC_API` and the API examples name the devnet API, and the Devnet help page is devnet's alone; each takes its value from the cluster's config, and the mainnet build has no Devnet help page.
- On mainnet the indexer's socket stays open all the time, rather than only while someone watches and at most 4 hours a day as on devnet (`PIPESCOPE-169`), since a terminal that trades real money must not show a stale market (`PIPESCOPE-277`).
  That adds about 324,000 GB-s a month of Durable Object duration, which with Top-pad's use passes the account's 400,000 allowance by about 234,000, about $3 a month.
- `pnpm terminal:deploy` learns `--env mainnet`, with the same refusals as devnet's (a clean checkout of `main`, no wallet or LLM key among the secrets).
- Whose accounts these are is `SUITE-63`; the domain is `SUITE-72`.
- The Telegram bot follows the cluster it is deployed beside, with its one public channel unfiltered at launch as on devnet; if mainnet's volume makes that channel too busy to read, filtering it is a ticket of its own then, not a launch step.

### The database

- Neon's free plan stops at 100 CU-hours and 5 GB of transfer a month per project, and suspends compute at either; Aviary's cron wakes the database every minute, so a mainnet project would pass 100 CU-hours in about 17 days at the smallest size, before any traffic.
- Recommended (`SUITE-64`): the Launch plan, pay as you go with no monthly minimum: $0.106 a CU-hour, $0.35 a GB-month, 500 GB of transfer included, a 7-day restore window.
  At 0.25 CU all month that is about 182 CU-hours, $19.35, plus a few GB of storage, so about $20 a month; capped at 2 CU, the most a month can cost is about $155 plus storage.
- The alternative is Scale, $0.222 a CU-hour with a 30-day restore window, for when Aviary has trades worth a month of history to restore.
- Neon's daily transfer check (`scripts/neon-transfer-check.mts`) gets a mainnet project id of its own, with the Launch plan's budget in place of the free plan's.

### The RPC

- Devnet runs on Aviary's own free Helius key (1 million credits a month, about half used).
- Recommended (`SUITE-65`): a new Helius key on the Developer plan, $49 a month: 10 million credits, 50 requests a second, 5 `sendTransaction` a second and staked connections, kept as the mainnet API's one secret, `RPC_URL`.
  Standard calls cost 1 credit, `getProgramAccounts` 10, and websocket streams 2 credits per 0.1 MB, so the always-open indexer, the minute's reconciliation, Canary's snapshots and the trade box fit well inside 10 million at launch volume.
- Business, $499 a month, is the step up when the indexer needs LaserStream's gRPC on mainnet (the Developer plan has it on devnet only), which the indexer's research named as the paid mainnet upgrade.
- The keeper keeps its own RPC: Alchemy's free plan, 30 million compute units a month, on mainnet.

### Keys and the SOL they hold

| Key | Where | SOL it holds | Decision |
| --- | --- | --- | --- |
| Deploy wallet | `~/.config/testing-pipeline/mainnet/wallet.json`, for the day only | About 10.6 SOL on the day: the four programs' rent, the largest program's buffer again while it deploys (2.4 SOL, returned), the fees, the demo markets and the lookup table; emptied after | `SUITE-69` |
| Upgrade authority | The owner's hardware wallet | 3.1 SOL: three listing fees and the verification records; none after the freeze | `SUITE-66` |
| Suite treasury | A Squads vault | None needed; it receives the suite share | `SUITE-67` |
| Aviary's fee wallet | A second vault of the same Squads multisig | 0.05 SOL, since it pays for quotes' simulations without signing (`PIPESCOPE-132`), plus its wrapped-SOL and USDC accounts | `SUITE-67` |
| Keeper wallet | `~/.config/testing-pipeline/mainnet/keeper.json` on the owner's Mac | A 1 SOL float, refilled by hand | `SUITE-70` |
| Canary operator | `~/.config/testing-pipeline/mainnet/canary-operator.json` on the owner's Mac | None: it signs re-run requests to the API, never a transaction | `SUITE-71` |

- A Squads vault keeps its address while the multisig's members change, so the treasury, a constant compiled into two frozen programs, survives a lost or replaced key; a plain wallet there would lose the suite share for good with its key.
- The fee wallet is a runtime setting, `INTEGRATOR_FEE` in the mainnet API's vars, so it can move without a deploy of any program; Aviary knows only its address.
- No mainnet key is ever on a server, in the repo or in a Telegram bot, and the mainnet API's secrets stay `RPC_URL` alone.

### Canary on mainnet

- Canary needs no SOL and no key on chain: it runs every check in LiteSVM on snapshots read through the API's RPC.
- Its sizes on a wrapped-SOL market become 0.001, 0.01, 0.1, 1 and 10 SOL plus Jupiter's 500 dollar routing benchmark, held in lamports as a setting of the mainnet API and set again at each deploy from the day's price (about 8.1 SOL at $61.77); the reference size stays 0.01 SOL, so what fails is still what an ordinary small trade meets (`CANARY-52`).
- Results on devnet say nothing about mainnet, so every mainnet strategy version and market is checked afresh.
- Its Container runs at the size and schedule devnet's does; with mainnet's sweeps beside devnet's and Top-pad's, container memory passes the account's 25 GiB-hours by about 2, a few cents a month.

### The keeper on mainnet

- Recommended (`SUITE-70`): a second launchd agent on the owner's Mac running the same runner with mainnet settings, a new key and the caps unchanged (0.003 SOL a transaction, 0.01 SOL a market a day, 0.1 SOL a day), so at most about 3 SOL a month, much of it returned as `place_wall` tips.
- Mainnet has no airdrop, so the float is the owner's SOL: the runner already warns in Aviary below `LOW_BALANCE`, and on mainnet that warning asks the owner to send SOL rather than to run `devnet-airdrop`.
- Its priority fee, 0 on devnet, becomes a mainnet setting inside `MAX_TX_COST`.
- Every job is permissionless, so the Mac being off only delays payouts and rebalances; the Docker image stays the way to host it anywhere else, for the owner or MetalLegBob.

### What the deployed suite checks on mainnet without trading

`pnpm --filter terminal-e2e deployed` runs against the mainnet Workers too, and on mainnet it only reads (`PIPESCOPE-278`):

- every page at 1440, 1280, 390 and 360 pixels in both themes, from markets the indexer has listed rather than devnet's pinned demo markets;
- `/health` answering from the deployed commit's tag, Neon and the RPC reachable, and the indexer's slot within a minute of the cluster's;
- a quote in the trade box simulated through the fee wallet on a listed market, with Aviary's fee and Pipeline's shown before signing, and no transaction sent;
- Canary results present for every listed market;
- once our programs are on mainnet (step 13 of their track), the same quote on a market of each of our strategies, and once the keeper runs, its last heartbeat recent; before then the suite checks neither, so Aviary's track never waits for our programs;
- no test wallet: the devnet suites that sign (`cost:deployed` and the other `*:devnet` projects, signed by `e2e-sender.json`) never run against mainnet, and the deployed suite refuses a mainnet target if any signing project is selected.

## The order of the day

Two tracks start at the router's announcement: Aviary's needs no program of ours and can list Pipeline's first mainnet markets within days, while our programs wait for their audit and IMD's and Adam's wallet.
"Session" means an agent session working a ticket, which never holds a mainnet key; it prepares every command and the owner signs.

### Aviary's track

| Step | Who | How it is checked |
| --- | --- | --- |
| 1. Pipeline announces the router on mainnet: its program id, its executable hash and its listing fee | Owner tells the coordinator | `solana program show <router> -u mainnet-beta` and `solana-verify get-program-hash` equal Pipeline's published Docker build; OtterSec shows it verified |
| 2. Pin the mainnet router beside devnet's in `fixtures/pins.env`; the daily router check covers both clusters | Session, one PR | CI green with the mainnet router's bytes in LiteSVM |
| 3. Answer the owner decisions this track rests on: `SUITE-63` to `SUITE-65`, `SUITE-67`, `SUITE-70` (the keeper's key, which `KEEPER_WALLET` names) and `SUITE-71` to `SUITE-73` | Owner | The register's blocks updated in a PR |
| 4. Create the Neon project, the Helius key and the Squads multisig with its two vaults; create the fee wallet's wrapped-SOL and USDC accounts and send it 0.05 SOL | Owner | The addresses in the PR of step 5; `solana balance` on the fee vault |
| 5. `env.mainnet` for both Workers with the mainnet values: `CLUSTER`, `INTEGRATOR_FEE`, `KEEPER_WALLET`, `CANARY_OPERATOR`, the Hyperdrive and KV ids | Session, one PR | `test/wrangler-devnet.test.ts`'s mainnet twin; CI green |
| 6. `pnpm terminal:deploy --env mainnet` on the owner's `wrangler login`, then `wrangler secret put RPC_URL --env mainnet` | Owner | `/health` reports the commit's tag, Neon and the RPC |
| 7. Make Aviary's mainnet lookup table (`scripts/lookup-table.ts`), freeze it, and set `AVIARY_LOOKUP_TABLE` | Owner signs, session prepares | The table frozen on mainnet; a deploy with it set |
| 8. The indexer backfills the router's history and Canary checks every market | Automatic | `GET /v1/markets` lists the first mainnet market with its Canary results |
| 9. The deployed suite on mainnet | Session | It passes, reading only |
| 10. Aviary lists its first mainnet market | Done | The market page open on mainnet with its quote and Canary results |

### Our programs' track

| Step | Who | How it is checked |
| --- | --- | --- |
| 1. The audit of `SUITE-68` reports; every finding fixed or signed off on `main` | Owner commissions, sessions fix | The report committed beside the programs, naming the audited commit |
| 2. IMD and Adam give the designer share's wallet | Owner asks | The address in the buy wall AMM's mainnet constants |
| 3. The `mainnet` features filled: treasury vault, mainnet USDC, designer wallet, the mainnet router if it moved | Session, one PR | CI builds and tests every program's mainnet build |
| 4. Rehearse the whole day on a local validator loaded with mainnet's router, klend, USDC mint and Kamino reserves: deploy, register, demo markets, reports, metadata, both freezes | Session | The rehearsal's records; every program left frozen and every market trading |
| 5. Fund the day's keys: about 10.6 SOL to the deploy wallet, 3.1 SOL to the upgrade authority | Owner | `solana balance` on each |
| 6. `scripts/deploy-mainnet.sh <program>` for each of the four | Owner signs, session prepares | The cluster's hash equals the build's; `deployments/mainnet.json` merged |
| 7. Upload each program's OtterSec verification record | Owner signs | OtterSec's API reports each verified |
| 8. Register the three strategies (the tax AMM, the buy wall AMM and the lending AMM; the hook is not one) with the router, each paying its listing fee | Owner signs | Each strategy's registry account on mainnet exists with its metadata URI and the listing fee paid |
| 9. One demo market per strategy, seeded with the least its rules allow; `pipeline-check --fail-on-warn` reports committed | Owner signs, session prepares | Each report with no Fail or Warn |
| 10. Pin each metadata to its commit and point the router at it with `update_metadata` | Owner signs, session prepares | `publish.ts verify`, taught mainnet as `packages/strategy-publish` is devnet's today |
| 11. Freeze: the tax AMM, the buy wall AMM and the hook together with `freeze-gate.ts --freeze` (`HOOK-51`), then the lending AMM | Owner signs | `solana program show` says each has no upgrade authority; the freeze gate's report |
| 12. Start the mainnet keeper on the owner's Mac | Owner | Its first heartbeat on Aviary's mainnet keeper page |
| 13. Our products' panels and forms show on mainnet Aviary | Session | The deployed suite reads every panel, quotes a market of each strategy and finds the keeper's heartbeat |
| 14. A message to MetalLegBob saying what went live, listing the decisions it rests on by ID | Session drafts in the private outreach file, owner sends | The owner's note that it was sent |

## Costs

Every recurring and one-off cost, for the owner to approve line by line by the decision each names.
SOL amounts are converted at $61.77; one-off SOL lines are spent on the day, and the programs' rent stays locked in the frozen programs for good.

| Line | When | Cost | Decision | Source | Read |
| --- | --- | --- | --- | --- | --- |
| Programs' rent, four programs | Once | 7.53 SOL, $465, at devnet's current sizes (353,536, 431,312, 221,296 and 474,664 bytes) and 5,080 lamports a byte, read from mainnet's `getMinimumBalanceForRentExemption` | `SUITE-69` | [Solana docs, Rent](https://github.com/solana-foundation/solana-com/blob/main/apps/docs/content/docs/en/core/rent.mdx) | 2026-12-06 |
| Deploy, verification and freeze transactions | Once | About 0.1 SOL, $6: some 1,500 write transactions at 5,000 lamports a signature, with a priority fee | `SUITE-69` | [Solana docs, Fee structure](https://github.com/solana-foundation/solana-com/blob/main/apps/docs/content/docs/en/core/fees/fee-structure.mdx) | 2026-12-06 |
| Router listing fees | Once | 3 SOL, $185: 1 SOL for each of the three strategies, as Pipeline's code describes the mainnet fee (capped at 10 SOL) | `SUITE-69` | [Pipeline, `programs/pipeline/src/lib.rs` at `cb59638`](https://github.com/MetalLegBob/pipeline/blob/cb59638/programs/pipeline/src/lib.rs) | 2026-12-06 |
| Demo markets' seeds and accounts | Once | About 0.5 SOL, $31, the least each product's rules allow (the buy wall AMM's `MIN_SEED_LAMPORTS` is 0.1 SOL), mostly locked in the markets for good | `SUITE-69` | [`pool4-for-solana.md`, Constants](https://github.com/imDev2023/testing-pipeline/blob/main/docs/spec/pool4-for-solana.md#constants) | 2026-12-06 |
| Aviary's lookup table | Once | About 0.01 SOL, $0.62, kept by the frozen table | `SUITE-69` | [Solana docs, Rent](https://github.com/solana-foundation/solana-com/blob/main/apps/docs/content/docs/en/core/rent.mdx) | 2026-12-06 |
| Squads multisig | Once | 0.1 SOL, $6, the Basic plan's deployment fee; no fee on transactions | `SUITE-67` | [Squads, Pricing](https://docs.squads.so/main/getting-started/pricing.md) | 2026-12-06 |
| Fee wallet's float and token accounts | Once | About 0.053 SOL, $3.27: 0.05 SOL for simulations and two token accounts at 1,488,440 lamports each | `SUITE-67` | [Solana docs, Rent](https://github.com/solana-foundation/solana-com/blob/main/apps/docs/content/docs/en/core/rent.mdx) | 2026-12-06 |
| Keeper's float | Once, then refills | 1 SOL, $62, then at most about 3 SOL ($185) a month under its caps, less the tips it earns | `SUITE-70` | [Solana docs, Fee structure](https://github.com/solana-foundation/solana-com/blob/main/apps/docs/content/docs/en/core/fees/fee-structure.mdx) | 2026-12-06 |
| Keeper's RPC | Monthly | $0, Alchemy's free plan (30 million compute units) | `SUITE-70` | [Alchemy, Pricing](https://www.alchemy.com/pricing) | 2026-12-06 |
| Helius Developer | Monthly | $49 (10 million credits; extra credits $5 a million) | `SUITE-65` | [Helius, Pricing](https://www.helius.dev/pricing) | 2026-12-06 |
| Neon Launch | Monthly | About $20: 182 CU-hours at $0.106 and a few GB at $0.35 a GB-month; at most about $155 plus storage with autoscaling capped at 2 CU | `SUITE-64` | [Neon, Pricing](https://neon.com/pricing) | 2026-12-06 |
| Cloudflare Workers Paid | Monthly | $0 new: the account's $5 plan is already paid; about $3 of Durable Object duration over the allowance ($12.50 a million GB-s) for the always-open indexer, and cents of Container memory | `SUITE-63` | [Cloudflare, Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/), [Containers pricing](https://developers.cloudflare.com/containers/pricing/) | 2026-12-06 |
| `aviary.trade` | Yearly | About $4.18 the first year and $5.18 to renew at cost on Cloudflare, by a third-party tracker of Cloudflare's prices; Porkbun $4.61 on sale, $21.09 regular | `SUITE-72` | [cfdomainpricing.com](https://cfdomainpricing.com/), [Porkbun, .trade](https://porkbun.com/tld/trade) | 2026-12-06 |
| Explainer | Per approved batch | About $0.006 an explanation: Haiku 5.5 at $0.10 a million input tokens and $0.50 a million output, some 18,000 in and 7,500 out | `SUITE-73` | [Claude, Pricing](https://platform.claude.com/docs/en/about-claude/pricing) | 2026-12-06 |
| External audit of the four programs | Once | No firm publishes a price; a market reference puts most DeFi audits at $25,000 to $100,000, Rust and Solana 25% to 40% more, a re-audit $5,000 to $20,000; Areta's Solana subsidy offers up to 30% off | `SUITE-68` | [Sherlock, Audit pricing reference for 2026](https://www.sherlock.xyz/post/smart-contract-audit-pricing-a-market-reference-for-2026), [Areta subsidy](https://solanafloor.com/news/certora-and-other-top-security-firms-to-subsidize-audits-for-solana-builders-through-areta-s-1-million-audit-subsidy-program) | 2026-12-06 |

In all, about 12.3 SOL ($759) once on the day, about $72 a month for the services, plus the keeper's SOL as it is spent (at most about $185 a month under its caps, so at most about $257 a month in all), about $5 a year for the domain, and the audit's quote.
Before approving, two figures are worth reading again on the day: mainnet's rent, which SIMD-0437 is lowering in steps (5,080 lamports a byte on 2026-12-06), and Pipeline's mainnet listing fee, which its admin sets.

## Work that can be built before the day

None of this touches mainnet, and each is a build ticket of its own once the owner has answered the owner decisions it rests on:

- the `mainnet` features of the tax AMM, the containment hook and the buy wall AMM (`SUITE-75`), with placeholders that `deploy-mainnet.sh` refuses;
- `scripts/deploy-mainnet.sh`, the pre-deploy scripts' mainnet records and `freeze-gate.ts` on mainnet (`SUITE-76`), rehearsed on a local validator loaded with mainnet's accounts;
- Aviary's cluster switch and `env.mainnet`, with the mainnet deployed suite's refusal to sign (`PIPESCOPE-277`, `PIPESCOPE-278`);
- Canary's mainnet sizes (`CANARY-52`) and the keeper's mainnet settings (`SUITE-70`).
