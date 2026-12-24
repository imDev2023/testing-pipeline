# Aviary: architecture

Decided in [Pipescope architecture](https://github.com/imDev2023/testing-pipeline/issues/13) with the owner on 2026-11-10.
It builds on the findings of [Where Pipescope's indexer gets its data](https://github.com/imDev2023/testing-pipeline/issues/6) ([findings](https://github.com/imDev2023/testing-pipeline/blob/research/indexer-data-source/research/indexer-data-source.md)), [Where the quoter runs for Canary checks](https://github.com/imDev2023/testing-pipeline/issues/7) ([findings](https://github.com/imDev2023/testing-pipeline/blob/research/quoter-hosting/research/quoter-hosting.md)), [Prior art for behavioural testing of Solana programs](https://github.com/imDev2023/testing-pipeline/issues/8), [Prior art for AI explanations of contracts, and what an explainer can safely say](https://github.com/imDev2023/testing-pipeline/issues/9) and [How the containment hook works with the router and unlocks](https://github.com/imDev2023/testing-pipeline/issues/10), and on the explainer spec in `pipescope-explainer.md`.
Patterns are copied from Top-pad at commit `b833a7b` (`/Volumes/Farhan/Work Folder/Dev/AI/Top-pad`, read only), whose devnet build runs on the same Cloudflare account.
[Cut Pipescope's build tickets](https://github.com/imDev2023/testing-pipeline/issues/22) reconciled this file with the other Aviary spec files on 2026-11-12 and cut the build tickets listed under [Build tickets](#build-tickets); the files stay separate, one per topic, because the decision register and every product's tickets link into their sections (`PIPESCOPE-86`).

Decisions: [ADR 0003](../adr/0003-pipescope-indexes-pipeline-itself.md) (our own indexer, not Pipeline's hosted API), [ADR 0004](../adr/0004-postgres-on-neon-is-pipescopes-record.md) (Postgres on Neon is the only system of record), [ADR 0005](../adr/0005-canary-checks-run-natively-in-a-container.md) (Canary checks run natively in a Cloudflare Container).

## Where each part runs

| Part | Runs on | Keeps its data in |
| --- | --- | --- |
| Web app | `terminal-web` Worker: Next.js 16 through OpenNext, a pure client of the API | Nothing of its own |
| API | `terminal-api` Worker: Hono with a zod contract | Postgres |
| Indexer | The `Indexer` Durable Object in `terminal-api`, one instance | Postgres; Durable Object storage only for its own socket and alarm state |
| Candle builder | Inside the indexer, folded per trade | Postgres |
| Live rooms | `LiveRoom` Durable Objects in `terminal-api`, one per market and one for the feed | Memory only |
| Metadata fetcher | `terminal-api`, on router events and an hourly cron | Postgres |
| Canary runner | `crates/canary`, a native Rust binary in a Cloudflare Container, driven by one `CanaryRun` Durable Object per strategy version | Postgres |
| Verified builds | A GitHub Actions workflow in this repo, started and read by `terminal-api` | Postgres |
| Explainer | Evidence built by `terminal-api`; generation by `pnpm explainer:approve` on the owner's Mac | Postgres |

- Aviary holds one private key, Canary's attester, whose only power is writing Canary's attestations on-chain under the operator wallet's credential, which can remove it at once ([`pipescope-canary-attestations.md`](pipescope-canary-attestations.md), Who writes it; `PIPESCOPE-37`, `CANARY-56`); otherwise traders sign in their own wallets, the integrator fee goes to a fee wallet Aviary knows only by address, the Canary runner signs with throwaway keys inside its simulated chain, and the LLM key never leaves the owner's Mac.
- Pipeline's hosted devnet API serves none of the pages: the feed, charts and wallet page read our own indexer's data ([ADR 0003](../adr/0003-pipescope-indexes-pipeline-itself.md)).
- Nothing paid runs from Cloudflare: the only paid call, the explainer's, runs on the owner's Mac when the owner approves it.

## Platform and plans

- Everything runs on the owner's existing Cloudflare account, beside Top-pad's devnet build.
- **Workers Paid is already active; nothing is bought.**
  Checked 2026-11-09: the account runs Top-pad's vision service as a Cloudflare Container (`top-pad-api-devnet-vision-devnet`, created 2026-11-02, healthy), and Containers run only on Workers Paid.
  The billing API refused the token (403), so the plan was not read from billing itself.
- Aviary shares the account's monthly allowances with Top-pad, so both stay inside them by design:

| Allowance (Workers Paid, per account per month) | Top-pad's devnet build | Aviary | Overage |
| --- | --- | --- | --- |
| Durable Object duration, 400,000 GB-s | Its always-awake indexer, about 10,300 GB-s a day measured 2026-11-06 to 2026-11-09, so about 310,000 (262,700 from 2026-11-01 to 2026-11-28) | Its indexer's socket only while someone watches and at most 4 hours a day (see Indexer, `PIPESCOPE-169`), Canary runs about 8,300, live rooms hibernate | None expected; an always-awake second indexer would have added about 324,000 and gone over (about $3, or $12.50 if the overage rounds up to a whole million GB-s) |
| Container memory, 25 GiB-hours | Vision, up to about 50 minutes a day (7.2 GiB-hours from 2026-11-01 to 2026-11-28) | Canary, about 10 GiB-hours for two sweeps a day (`CANARY-23`), plus re-runs of new markets | None: about 17 of 25 with both |
| Container vCPU, 375 minutes; disk, 200 GB-hours | Small | About 90 vCPU-minutes and under 100 GB-hours | None |
| Workers requests, 10 million; CPU, 30 million ms | Small | Small at devnet volume | None |

- Prices and allowances: the owner's Cloudflare knowledge base, `build/01-compute.md` (Durable Objects pricing as of 2026-10-05; Containers pricing), from https://developers.cloudflare.com/durable-objects/platform/pricing/ and https://developers.cloudflare.com/containers/platform/pricing/.
- **Database**: a new Neon project on the free plan, `terminal-devnet`, separate from Top-pad's (see Data).
- **RPC**: Aviary's own free Helius key, separate from the owner's shared key, which Top-pad and every agent session use and which is already rate-limited when several sessions run at once.
  It is kept in the project's `.env` as `RPC_URL` (the Helius devnet URL carrying the key) and as the Worker secret `RPC_URL`, as Top-pad does.
  Expected use is about 400,000 credits a month for the indexer, about 53,000 requests for Canary's sweeps and some thousands for re-runs of new markets, trade-box quotes and pre-signature simulations, about 500,000 credits in all, inside the free plan's 1 million.
- **GitHub Actions**: verified builds run on GitHub's free minutes (2,000 a month while the repo is private, unlimited on standard runners once it is public).
- **LLM**: the explainer's model (`EXPLAINER-18`) through the `ANTHROPIC_API_KEY` in the owner's `~/.config/env/global.env`, one approved batch at a time (`pipescope-explainer.md`, Model and cost).
- Nothing else is paid. The paid plans for mainnet are in [`docs/mainnet.md`](../mainnet.md), "Aviary" and "Costs".

## Pipeline's packages

Pipeline published its TypeScript SDK and its Rust crates on 2026-11-10 (commit `5ac3121`, release 0.1.0; 0.1.1 followed on 2026-11-11 with the `checks-*` and `conformance-stale` flags), all under Apache-2.0 (`PIPESCOPE-87`).

- The web app, `terminal-api`, the indexer, the explainer package and the Telegram package use `@pipeline-sol/sdk` from npm, at one exact version in the pnpm catalog of `pnpm-workspace.yaml`, the one place the terminal's TypeScript pins Pipeline.
  Nothing of the terminal links to a clone of Pipeline's repo.
- `crates/canary` uses `pipeline-check`, `pipeline-quoter`, `pipeline-client` and `pipeline-strategy-interface` from crates.io, at exact (`=`) versions in the `[workspace.dependencies]` of `crates/Cargo.toml`, the one place the terminal's Rust pins Pipeline.
  `crates/` is its own Cargo workspace, apart from the on-chain workspace in `programs/`, so a native dependency of Canary's can never change a program's bytes ([`README.md`](README.md), Framework and toolchain).
- The router's program is never a package and never copied: Canary and the tests load the router's deployed bytes.
- A move to a newer Pipeline release is a PR of its own that moves both pins together and re-runs the parity checks.

## The two Workers

### `terminal-api`

- Hono with a zod contract, `nodejs_compat` and `global_fetch_strictly_public`, observability on, and `version_metadata` bound so the indexer can tell when the Worker calling it runs a newer version (Top-pad's lesson below).
- Durable Objects, all SQLite-backed: `Indexer`, `LiveRoom`, `CanaryRun`, and `CanaryContainer` (the Container's class).
- One Container: `crates/canary`'s image, instance type `basic` (a quarter of a vCPU, 1 GiB, 4 GB of disk), `max_instances` 1.
- Hyperdrive in front of Neon, with its query cache off.
- A rate-limiting binding for the public API (see API).
- One cron, every minute, which runs whatever is due by the intervals in the config module ([One place for every value](#one-place-for-every-value)): the indexer's reconciliation, ProgramData watch and registry snapshot, polling running verified builds, the hourly metadata re-fetch and Canary's scheduled sweep ([`pipescope-canary.md`](pipescope-canary.md), When Canary runs).
  So no interval is written in `wrangler.jsonc`, and changing one is a change to one constant.
  A job is due on each minute whose count since the Unix epoch its interval in whole minutes divides, so deciding what to run never wakes the database, and a job that fails is logged without stopping the others (`PIPESCOPE-99`).
- Secrets: `RPC_URL`, and `GH_ACTIONS_TOKEN`, a fine-grained GitHub token limited to this repo with Actions read and write and nothing else, for verified builds.
- A KV namespace, `TERMINAL_CACHE`, for public caches and for the copies of token images ([Data](#data)).
- No LLM key, no wallet key and no Secrets Store binding.

### `terminal-web`

- Next.js 16 on Workers through OpenNext, a pure client of the API, built per environment because `NEXT_PUBLIC_API_URL` is baked in at build time.
- The public name (Aviary), the address (`aviary.trade`) and the fee label ("Aviary fee") live in one module, `apps/terminal-web/src/brand.ts`, the only place in code that carries them ([`README.md`](README.md), Names).
- Wallets through Wallet Standard on `@solana/kit` (Top-pad's `WalletProvider`), charts with TradingView Lightweight Charts v5, live updates over the live rooms' WebSockets.
- Its server reads (the pages' reads made while rendering on the server) carry the reader's address, as `cf-connecting-ip`, so the API counts them against that reader as it counts the browser's own reads (`PIPESCOPE-224`, #269).
  They go over a service binding to `terminal-api` (`API` in `apps/terminal-web/wrangler.jsonc`), since a Worker's plain fetch never hands the header on: hosted, a fetch to another workers.dev Worker reaches it as Cloudflare's address `2a06:98c0:3600::103` whatever it sets, and `wrangler dev` drops it; a binding hands the request on as built, and the public cannot set the header, which Cloudflare refuses on a request that carries its own.
  On the local run the binding finds the API through wrangler's registry of running Workers, one per local API's port in the worktree (`apps/terminal-api/scripts/devRegistry.ts`), so it never reaches another worktree's API.
- The pages live at `/` (the feed), `/devnet` (Devnet help), `/markets/<address>` and `/strategies/<address>`, written once in `apps/terminal-web/src/routes.ts`; an address that is neither gets the "nothing there" page with a 404 (`PIPESCOPE-101`).
- Archivo (upright and italic, with its width and weight axes), Literata and JetBrains Mono (since #261, for identifiers shown as code) are served from Aviary's own origin as WOFF2 files in `apps/terminal-web/src/fonts`, cut by `scripts/subset-fonts.py` from Google Fonts' repository to Latin, general punctuation and the subscript digits prices count their zeros with, and declared only in `apps/terminal-web/src/typefaces.ts` through `next/font/local`, whose variables `theme.css`'s font tokens name (`PIPESCOPE-103`); every page preloads them and none moves its text when they arrive (`PIPESCOPE-336`).
- What the pages are is settled by [Pipescope v1 scope](https://github.com/imDev2023/testing-pipeline/issues/3) and [Pipescope screens](https://github.com/imDev2023/testing-pipeline/issues/16).

## Data

[ADR 0004](../adr/0004-postgres-on-neon-is-pipescopes-record.md).

- Postgres on Neon is the only system of record, through Drizzle, reached by the Workers through Hyperdrive with its query cache off (Hyperdrive never invalidates a cached read when a write lands, and the indexer, the Canary runner and the explainer must read what was just written).
- What it holds, as tables for the build to name: strategies; strategy versions (program id, ProgramData slot, `executable_sha256`, when seen); markets and their mints; indexed transactions; trades (keyed by signature and event index, with slot and in-block position); candles; indexer cursors; metadata snapshots (URI, fetch time, outcome, hash, normalised document); Canary runs and one record per check; verified-build requests and results; explanation keys with their stored evidence, estimated cost and status; explanations; reports from the "This is wrong" control; each strategy version's instruction list; token image records; the keeper runner's `keeper_runs` and `keeper_run_jobs` ([`keeper-runner.md`](keeper-runner.md), What it records); and the Telegram bot's chats, watch lists, alerts and deliveries ([`pipescope-telegram.md`](pipescope-telegram.md), What the bot stores).
- Durable Object storage holds the indexer's memory (what lets a job skip Postgres, `PIPESCOPE-241`, [Indexer](#indexer)), its socket and alarm state, the Canary run's progress, and the last good copy of each shared answer (`PIPESCOPE-247`), a copy of what Postgres answered that a later read replaces, so Postgres stays the only record.
- KV holds the keeper runner's newest heartbeat of each kind of pass (`SUITE-57`, a liveness signal a later heartbeat replaces, so Postgres stays the only record), and the copies of token images, keyed by the SHA-256 of their bytes (`PIPESCOPE-88`): Postgres records, per mint, the image's URI, hash, type, size and fetch outcome, and KV holds only bytes that a re-fetch could replace, so Postgres stays the only record ([ADR 0004](../adr/0004-postgres-on-neon-is-pipescopes-record.md)).
  Serving an image never wakes the database: the page gets the hash with the mint, and `terminal-api` serves `/images/<hash>` from KV.
  KV is already in the architecture and inside the account's allowance (devnet holds a few dozen images of at most 1 MB), so nothing new is bought or added.
- D1 and R2 are not used.
- The free plan gives 100 compute-hours a project a month, so the database must sleep when devnet is quiet: reconciliation asks the chain first and touches the database only when there is something new, as Top-pad's does.
- The free plan also moves 5 GB of data transfer a month, which the hosted deployment spent in its first 40 hours (#279), so every read moves only what it needs:
  - a read endpoint reads only the columns its answer shows: never a market's kept state for a page of markets, never a metadata document for a strategy's facts, a result's sentence only where it warns or fails, and a strategy's explainer key only once an explanation is written for it (`PIPESCOPE-243`);
  - each market's Canary summary (what its row says, and what its strategy's row takes from it) is kept in `canary_summaries`, stamped with its latest results' ids and `CANARY_SUMMARY_VERSION`, kept by Canary's run as it stores the results and worked out by the next read when its stamp does not match; the home page's counts and the strategies' rows are summed in Postgres from the kept summaries (`PIPESCOPE-242`);
  - the public answers every page reads are shared ([#283](https://github.com/imDev2023/testing-pipeline/issues/283), `PIPESCOPE-244`): the overview, the strategies, the feed's first page, a first page of each strategy's markets, and each market's and strategy's summary are each kept by one `SharedAnswer` Durable Object, named by the answer's canonical path, which reads it through the API at most once per period and one read at a time and keeps the copy in its storage, and each Worker isolate holds what the objects answered for up to 30 s, so a burst of visitors reads Postgres once per period per answer (`apps/terminal-api/src/sharedAnswers.ts`, `PIPESCOPE-247`); Hyperdrive's query cache stays off, since the indexer, Canary's runs and the explainer must read what was just written;
  - a first page of markets newest first with no filter, of all markets or of one strategy's, is shared at any size a reader asks for ([#304](https://github.com/imDev2023/testing-pipeline/issues/304), `PIPESCOPE-270`): it is cut from the smallest kept copy that holds it, the page's own size as the feed and a strategy's page read it, or the most a page holds (200 rows), with the same counts and the `next` cursor the route writes, so a terminal that polls the whole list costs Postgres one read per period and each list keeps two copies;
  - each shared answer's period is `SHARED_ANSWERS` in the config module, the home page's numbers within `PIPESCOPE-32`'s minute and the heavier answers longer, chosen so that every one read again every period for a whole month, with the jobs and the deploys, still fits the free plan (`PIPESCOPE-248`, `PIPESCOPE-251`); a market a page watches is kept fresh by the indexer, which keeps the market views it reads for the live rooms as those markets' copies, and the pages that show live figures take them from the rooms, reading a shared answer again only when a room opens (`PIPESCOPE-249`); a market whose mints are not all read yet is kept for a minute, by a read of its own or from the indexer, so its page has the mints about a minute after the indexer reads them rather than a copy kept for the market's hour (`PIPESCOPE-305`);
  - a shared answer Postgres cannot read (a spent quota, an outage) is served from its last good copy, of any deployed version, for up to 31 days, marked `stale` with the time it was read, and Postgres is tried again a minute later; only an answer that was never read answers its failure; the pages show "Aviary cannot read its database right now. These figures are from …, when it last could." under what shows them, and `/health` goes on reporting the database as down (`PIPESCOPE-250`);
  - a day of the hosted deployment's jobs with no viewer, with a day of the page views `TRANSFER_BUDGET` names, moves at most its share of the month, which `apps/terminal-api/test/transfer-budget.test.ts` measures on devnet's recorded history through `terminal-db`'s counting proxy (`packages/terminal-db/src/transfer.ts`) and fails past (`PIPESCOPE-245`), and the same test works out the month's worst case of the shared answers and fails past `TRANSFER_BUDGET.worstCaseShare` of the month (`PIPESCOPE-251`); `apps/terminal-api/scripts/measure-transfer.ts`, `tests/terminal-e2e/scripts/measure-pages.ts` and `tests/terminal-e2e/scripts/burst-home.ts` measure the same on a local run;
  - once a day `.github/workflows/neon-transfer.yml` reads the hosted project's `data_transfer_bytes` from Neon's API, projects it to the end of the month at the rate so far, measured over at least a day and never below what is already moved, and opens an issue on this repository when the projection passes `TRANSFER_WARNING`'s share of the free plan (`PIPESCOPE-252`).
- Local development uses a Docker Postgres, as Top-pad's `docker-compose.yml` does.

## Indexer

[ADR 0003](../adr/0003-pipescope-indexes-pipeline-itself.md).
The design is the recommendation of [Where Pipescope's indexer gets its data](https://github.com/imDev2023/testing-pipeline/issues/6), ported from Top-pad's indexer.

- **What it watches**: the router and every registered strategy program; a strategy joins the watched list when its `StrategyRegistered` event arrives or the registry snapshot finds it.
  Watching the strategy programs is what shows custom actions, bypass swaps and upgrades, none of which the router reports.
- **Live source, only while someone watches**: one standard `logsSubscribe` socket on Helius devnet, holding a subscription per watched program, open only while at least one browser is connected to a live room, and closed a few minutes after the last one leaves.
  An outbound socket cannot hibernate and keeps the object billed, so an always-open socket would push the account past its Durable Object allowance (see Platform and plans).
  It is held at most 4 hours in a UTC day, counted across every opening, whoever watches (`SOCKET_HOURS_PER_DAY`, `PIPESCOPE-169`): past them it stays closed until the next day, when the alarm opens it again for the viewers still there, and the pages update from the every-minute reconciliation meanwhile, so Aviary alone can never push the account past its Durable Object allowance, whose overage is billed by the whole million GB-s.
  While the socket is open, a 15 s alarm reopens it if it drops; when it opens, a reconciliation runs at once, so nothing between the last cron run and the socket is missed.
  Every minute it sends the RPC a keepalive, a `logsUnsubscribe` of an id no subscription has, which changes nothing and which every RPC answers, because Helius's devnet socket closes after about five and a half minutes with no message from the client and that close did not reach the Durable Object, which went on holding a dead socket it took for open; no message from the socket by the next alarm, the keepalive's answer or any other, takes it for dead, and it is closed and reopened at once, with the reconciliation every opening runs, or, before the RPC confirmed its subscription, waited out as a failed try (`PIPESCOPE-210`, #252).
  A try that ends before the RPC confirms the subscription (refused, as an RPC without `logsSubscribe` answers, or not opened at all) makes the next wait twice the last, from 15 s up to 5 minutes (`SOCKET_REOPEN_BACKOFF_MAX_MS`), and a viewer arriving meanwhile does not try ahead of it; a socket that drops once no room has a viewer is not reopened for no one, and the next viewer opens it (`PIPESCOPE-137`).
- **Every reported transaction** is fetched whole (`getTransaction`), because swap events are inner instructions, not log lines, and decoded with Pipeline's TypeScript SDK (`extractEventsFromInnerInstructions`); its position in the block comes from `getBlock`, or from `transactionIndex` when `getTransactionsForAddress` served it.
  Each reported transaction is asked for as soon as it is reported, two at a time at most so a burst never floods the RPC, within one wait from when it arrived (`RPC_WAITS.transaction`), and each is indexed and published as soon as it is served, with no earlier one or slow publish holding it back; "not served yet" and a rate limit are asked again within the wait, and any other refusal or error leaves the transaction to reconciliation at once (`PIPESCOPE-138`).
  A reconciliation asked for while one runs waits for it and then runs again, since that run may have read the chain before what it is for (the socket's open-time call is for what landed before its subscription); what a run indexed is published once, by the call that started it.
- **Reconciliation** from a cursor per watched address, every minute for the router and every five minutes for strategy programs, oldest first, stopping at the first transaction it cannot fetch yet so the cursor never passes an unindexed one (Top-pad's `reconcileAccount`), through `getTransactionsForAddress` while the free key gets it, else `getSignaturesForAddress` plus `getTransaction`, behind one history-source interface.
- **Registry snapshot** every 10 minutes: `getProgramAccounts` on the router for `Strategy` and `Market` accounts; any account not yet indexed is a missed event and is indexed from its account.
- **ProgramData watch** every minute: one `getMultipleAccounts` with a 45-byte `dataSlice` per 100 programs reads each strategy's and the router's last-deploy slot.
  A changed slot on a strategy is a new strategy version: it is recorded, a Canary run of all its markets starts, a verified build is requested if a source lead exists, and the strategy's markets are re-read.
  A changed slot on the router is recorded and flagged, and starts a Canary run of every market, since a router upgrade can change event layouts; events the decoder does not know are kept and indexed again by newer code.
  A version is the code of one deploy or upgrade (the loader's `DeployWithMaxDataLen` or `Upgrade`, at the top level or through a multisig), keyed by that transaction's slot; an `ExtendProgram`, which a deploy tool sends just before an upgrade to make room, moves the ProgramData slot and keeps the code, so it is no new version, and a deploy in the same slot as an extension wins over it; while the RPC has not served the transaction that moved the slot and the code is the version's before, nothing is recorded and the next watch asks again, since an extension and an upgrade to the same bytes look alike until then (`PIPESCOPE-113`).
  The ProgramData slot last seen is kept with the version in force, so a new instance of the indexer does not take an extension for a change; a version recorded before its transaction is served is looked for again on each watch, at most `VERSION_TRANSACTION_LOOKS` times.
  A program seen for the first time has its version in force recorded with its bytes, and its earlier versions backfilled from the deploys in its ProgramData account's history, without bytes, since those are gone; a first sight is no upgrade and starts nothing.
- **New markets**: each `MarketCreated`, and each market the registry snapshot finds, starts that market's Canary runs on the schedule of [`pipescope-canary.md`](pipescope-canary.md), When Canary runs.
- **Strategy-program calls**: every instruction the indexer sees on a strategy program is stored with its caller, which Canary's `custom_instructions` result reads as who has called each instruction.
  An instruction's callers are the transaction's signers among its accounts, and the program that invoked it is kept beside them; a failed transaction changed nothing and stores no call (`PIPESCOPE-114`).
  Calls are counted by discriminator over the strategy program's whole history, so an instruction keeps its count across versions.
  A Canary run asks the indexer to read one strategy program's calls up to now before it counts them, in the same turn as the scheduled reconciliation, so its counts reach the snapshot's slot ([`pipescope-canary.md`](pipescope-canary.md), Custom instructions are listed, not called; `CANARY-50`).
- **Strategy-program events**: every `Program data:` line a strategy program writes itself in a successful transaction is stored whole in `strategy_events`, in log order, with the 32 bytes after its discriminator kept as its subject, which for our strategies' events is the market state; a product's panel decodes its own events from there for a market's history (#88, `PIPESCOPE-163`).
  The live path stores strategy calls and events as reconciliation does, so an action confirmed through Aviary reaches its market's history at once.
- **Instruction lists**: when a strategy version is recorded, `terminal-api` reads its program's bytes once and stores the instructions compiled into it, as [`pipescope-canary.md`](pipescope-canary.md) (Custom instructions are listed, not called) defines them; the facts panel, the forms' instruction check, the explainer's F items and Canary's snapshot all read that one list (`PIPESCOPE-92`).
  A name is every prefix of the letters and digits after "Instruction: ", since the next string in the bytes can begin with any letter (devnet's outside builder compiles in "SetMetadatafactory"), and the longest whose discriminator is in the code is kept; a discriminator counts side by side, or split over two instruction slots as a 64-bit immediate, as `match` arms compile it (`PIPESCOPE-115`).
  Which instructions are Pipeline's own is not stored with the list: each reader asks of an instruction's discriminator whether it is one the strategy interface defines, as the Pipeline SDK the workspace pins lists them (`STRATEGY_DISCRIMINATORS`, seven since Pipeline 0.5.1 added the optional `pipeline_check_seed`), so a Pipeline release that adds one reaches every list already recorded with the SDK's re-pin; Canary's binary keeps the same names, held by a test to `pipeline-strategy-interface`'s discriminators (`PIPESCOPE-332`).
- **Events for what follows**: a new strategy, a new market, a new strategy version and a router upgrade are each written once to one outbox table, `outbox_events`, in the order seen, keyed so the same thing seen twice (by its event and by the snapshot) is one event; Canary's runs and the Telegram bot's queue each read on from a cursor of their own in `outbox_cursors` (`readOutbox`, `ackOutbox` in `packages/terminal-db`), so a reader that fails reads the event again (`PIPESCOPE-116`).
- **Market accounts**: after each event or custom action that touches a market, its market state and vaults are re-read; there are no account subscriptions.
  A read at an earlier slot than the one kept writes nothing of its market, since reads of one market by different jobs can finish out of order.
  A strategy whose vaults hold more than its liquidity has its own reserve of each mint read from the same market state at the same slot, by a reader of its state keyed by its program (`packages/terminal-indexer/src/reserves.ts`), and kept beside what each vault holds; every liquidity Aviary shows and filters on is that reserve where there is one, else what the vault holds (`PIPESCOPE-168`). The tax AMM's reader, since [#75](https://github.com/imDev2023/testing-pipeline/issues/75), reads its real reserves, since its tax-side vault also holds tax not yet paid out ([`tax-amm.md`](tax-amm.md), Payout).
- **Mints**: when a market brings a mint not yet seen, its mint account and on-chain token metadata are read and stored, for the facts (Pipeline's trust flags, worked out with the SDK's `decodeMint` at the epoch read in) and for symbols and images, which `pipescope.md` treats as untrusted; every mint is read again every hour, since its authorities, supply and extensions can change (`PIPESCOPE-117`).
  A market whose accounts or mints were never read, because the instance reading them stopped and its memory of them was lost, is found in Postgres by every reconciliation that opens it and by the hourly read of every mint, and read then with its unread mints; a read that fails is logged and never fails the job (`PIPESCOPE-304`).
- **Who can upgrade a program**: the ProgramData watch reads it from the same 45-byte header as the slot, every minute, and writes it to `program_facts` with the program's flag (`upgradeable`, `frozen` or `program-missing`) when it changes, which giving up an authority does without moving the slot (`PIPESCOPE-117`).
- **Unknown or failed decodes** are kept with the transaction, and re-indexing transactions first indexed by older code is Top-pad's `reindexTransactions`.
  A trade's row records the mint its integrator fee was taken in, which since Pipeline 0.7.1 can be the output mint, out of what the trader received; decoder version 2 kept such a swap as unknown, and version 3 indexes it ([#465](https://github.com/imDev2023/testing-pipeline/issues/465), `PIPESCOPE-345`).
  Rows from before hold the input mint, where every earlier router took the fee; the column is null only on a row the Worker still live during a deploy's migration writes, which is read as the input mint.
- **Deploys**: an object kept awake goes on running the code from before a deploy, so the indexer resets itself whenever the Worker calling it runs another version (Top-pad's `wake`).
- **Memory across evictions**: an idle Durable Object is evicted between the cron's minutes, so what lets a job skip Postgres (the router's and each strategy program's cursor, a digest of the registry as last indexed, the programs watched with their deploy slots and facts, the strategies whose events are stored, whether the explainer's keys are due) is kept in the object's storage, written only when it changes, and each new instance of the same deployed version restores it rather than reading Postgres; a deploy starts from Postgres, so the first-run work (transactions older code could not decode, candles and launches written again, metadata never fetched) runs once for each deployed version, not for each instance, and a step that fails is tried again on at most `FIRST_RUN_TRIES` runs (`PIPESCOPE-241`).
  A database replaced under a running deployment is read again from the next deploy (every `wrangler dev` start is one, with a version of its own); checking Postgres from each new instance instead would wake Neon every minute.
- **Backfill**: the router's whole history (185 transactions on 2026-11-09) is indexed as soon as the indexer first runs, because devnet history may be reset and Postgres must be the record.
- **Trades made through Aviary** reach the indexer at once through the trade fast path (see Trading path); other people's trades show live while anyone is watching, and within a minute otherwise.
- **Parity checks**: Pipeline's hosted devnet API (`https://pipeline-devnet.up.railway.app`, `docs/API.md` in Pipeline's repo) is a test oracle, never a source ([ADR 0003](../adr/0003-pipescope-indexes-pipeline-itself.md)), and the devnet tests lean on it wherever it answers the same question (`PIPESCOPE-93`):
  - trades, per market and per trader, equal its `/v1/markets/{market}/trades` and `/v1/traders/{address}/trades`;
  - candles, for the lengths it serves, equal its `/v1/markets/{market}/candles` for the same base and quote;
  - the trust flags of every strategy, market and mint equal its `flags`, apart from `checks-passed`, `checks-failed` and `checks-pending`, which record its own `pipeline-check` runs (Aviary shows its own Canary `conformance` result instead, and a test checks the two agree for the same code hash), and `conformance-report` and `conformance-stale`, which need the report a strategy's metadata links fetched, a URL found inside a document (`PIPESCOPE-36`, `PIPESCOPE-93`); and each strategy's metadata status equals its `metadata_status`;
  - a quote equals its `/v1/quote` for the same market, mints, amount and integrator fee;
  - a prepared swap of an unhooked mint carries the same router instruction as its `POST /v1/swap-transaction`; for a hooked input mint, which it refuses, our own hook accounts are checked against the mint's `ExtraAccountMetaList` instead.
- **Restart test**: Top-pad's pattern (`tests/devnet/src/indexer-restart.test.ts`): stop the indexer, make swaps with this project's devnet keys (`~/.config/testing-pipeline/devnet/`), restart it, and check the indexed trades equal the swaps decoded from the chain.

### Candles

- Each trade is folded into its candle at every length the config module lists as it is indexed, by trade order (slot, in-block position, event index) rather than arrival, the same fold a rebuild makes (Top-pad's `candles.ts`); any candle can be rebuilt from trades.
- Each new instance of the indexer, on its first run, writes again from the trades the candles of every market and mint pair whose candles do not hold all its priced swaps, compared at the lengths kept forever: the trades a database held before candles were kept, or any candle lost since; it holds the candles table's lock while it rebuilds a pair, so a swap folded meanwhile is never lost or counted twice (`repairCandles`, `PIPESCOPE-139`).
- Candles are kept per market and mint pair, since a market has two to four mints; a trade's price is `received / net_sent` for its pair (Pipeline's integrator guide); which mint of a pair is shown as the quote is for Aviary's v1 scope and screens.
- Lengths and retention as Top-pad's, kept in the config module (`PIPESCOPE-30`): 1 s, 15 s, 1 m, 5 m, 15 m, 1 h, 4 h and 1 d; 1 s candles kept 7 days, 15 s candles 30 days, coarser ones and all trades forever.
  Candles past their retention are dropped once a day, so the database wakes for it rarely (`PIPESCOPE-109`).
- A swap's candle is the one its block's time falls in, which is where Pipeline's hosted API places it and can be a second later than the event's own clock; the event's clock serves only a block whose time is unknown (`PIPESCOPE-108`).
- Prices are kept exactly: each open, high, low and close is the reduced fraction of the two amounts of the swap that set it, the pair's mints kept in address order, so a candle reads exactly either way round and at any decimals (`PIPESCOPE-107`).
- `GET /v1/overview` serves the home page's live numbers (#261, `PIPESCOPE-211`): the markets and strategies counted, the SOL Pipeline's markets moved in the last 24 hours both ways (`VOLUME_WINDOW_SECONDS`, as the feed's volume filter counts it) and in how many trades, and how many markets Canary has results for under their strategy's current version, by the lead result a row would show: nothing flagged, warn, fail, refuses every trade; all from Postgres.
- `GET /v1/markets/{market}/candles?interval=&base=&quote=&limit=&from=` serves a length's newest candles, oldest first, 1,000 unless asked for up to 5,000 (`PAGE_LIMITS`), for the pair named by `base` and `quote` or the market's own, each price written to 36 significant digits (`PRICE_SIGNIFICANT_DIGITS`) and each series with `trade_count`, every swap of the pair it is built from (`PIPESCOPE-107`).
- Every market the API serves carries `price_24h` since [#262](https://github.com/imDev2023/testing-pipeline/issues/262) (`PIPESCOPE-231`): its pair's price at the close of each of the last 24 hour candles, the last the hour under way, the price before carried in and null before the first trade, and the change in percent from the price 24 hours ago, or from the first trade where that came later, to the latest, null when the pair was not traded in those hours; read from the hour candles the chart draws, for a page of markets in one query, each written to 6 significant digits (`PRICE_24H` in the config module).
- `GET /v1/markets?sort=&order=` sorts the markets in the API, so every page of the feed agrees (#262, `PIPESCOPE-232`): `created` (the default, newest first), `liquidity` and `volume` on the SOL side, as the filters measure them, and `canary`, the ordinary trade's return under the strategy's current version; markets with nothing to sort by come last in either order, ties go newest first, and each sort pages by a cursor that names it, so a cursor written for another sort is refused (`MARKET_SORTS` in the config module).
- The API returns `quote_mint` and `base_mint` with every market, candle series and trade, from the quote mint order in the config module ([`pipescope-screens.md`](pipescope-screens.md), Price direction).

### Live rooms

- One `LiveRoom` Durable Object per market and one for the feed, holding hibernatable browser WebSockets, so they cost no duration while idle; the indexer publishes each decoded trade, new market and new strategy version to its room, and rooms batch at the interval in the config module, 100 ms (`PIPESCOPE-31`).
- A browser opens `/v1/live/markets/{market}` or `/v1/live/feed`, and a market's room opens only for a market Aviary has indexed, so an address that is none answers 404 and opens no room, nor the socket, while a database that cannot be read never keeps a viewer from its room (`PIPESCOPE-140`); a market's room is sent each new swap as the API's trade, and the feed's room and the market's own each market new or changed (its vaults, its last 24 hours) as the API's market, so a page puts each in place by its key and shows it once (`PIPESCOPE-110`).
  The indexer publishes what the live path and reconciliation index, and only to rooms with a viewer, so with none it reads and sends nothing; a room due more than 100 new swaps at once (`LIVE_ROOM_TRADES_MAX`, as after a long backlog) is told to resync instead.
- A browser resyncs through the API from its last slot each time it joins a room, the first time included: `GET /v1/markets/{market}/trades?after=` answers only the trades newer than the newest it shows, and when they fill a page, that page replaces the list, though only once the reader's pointer or focus leaves the table, as every new row waits while it is there (`PIPESCOPE-110`, `PIPESCOPE-111`).
- The rooms tell the indexer as each viewer arrives and when the last one leaves, which opens and closes its socket (a room the indexer did not hear of, as during a deploy, is counted at its next viewer); while it is open, its alarm also asks each room with a viewer how many it holds, so a room whose browsers left unseen never keeps the socket open (`PIPESCOPE-110`).
- `GET /v1/indexer` shows the socket's state, the rooms keeping it open and when it closes, from the indexer's storage, which also records when and why it last opened or closed; the indexer logs each.

## API

- **Public** (owner, 2026-11-10): the read endpoints and the prepare endpoints are open to anyone, with no key and any origin, behind a per-IP limit from the Workers rate-limiting binding, and labelled unstable until v1 ships, so other builders can use Aviary's data.
- **Rate limits** (`PIPESCOPE-90`), per IP, in the rate-limiting bindings of `terminal-api`'s `wrangler.jsonc`, their one place: 300 reads a minute, of which at most 240 may be reads Postgres answers for that reader alone, not from a shared answer (`PIPESCOPE-271`); 60 a minute for quotes, prepares and trade signatures together; 10 "This is wrong" reports a minute.
  A page view of the feed or a market makes about ten reads, and a quote is asked at most once per pause in typing, so a reader never meets them; an answer over the limit is a 429 that names the wait, and the page says so in the panel that asked.
  Every `GET` counts as a read, `/health` and unknown paths included, keyed by the reader's IP, the web Worker's server reads included, which carry their reader's (`PIPESCOPE-224`); the 429 carries `Retry-After` and "Too many requests from your address. Try again in 60 seconds.", whose wait is `RATE_LIMIT_PERIOD_SECONDS` in the config module, kept equal to every binding's period by a test (`PIPESCOPE-100`).
  This is also where Canary results get their "page and API" in the map's Canary attestations fog.
- Endpoints, as a sketch for the build to settle in the zod contract:
  - strategies, a strategy's versions, and per version its facts, Canary results, verified-build status and explanation;
  - markets, a market's facts, trades and candles, with the feed's filters (liquidity, volume, age and Pipeline's trust flags);
  - search by name, mint, market address or strategy address, from Postgres: as built, `GET /v1/search?q=&limit=` (`PIPESCOPE-124`), each group counted in full and served up to `PAGE_LIMITS.search`;
  - a token image at `GET /images/<hash>`, from KV alone (Data);
  - a wallet's swaps through Pipeline, from our trades, and its balances in mints that trade in Pipeline markets, read through RPC: as built (`PIPESCOPE-156`), `GET /v1/traders/{trader}/trades` with every mint its swaps trade and every mint of their markets, each with the mint it shorts when it is a Counterflow market's BEAR (#259), and `GET /v1/traders/{trader}/holdings`, with `POST /v1/unwrap/prepare` building and simulating the unwrap, counted with quotes and prepares, and `POST /v1/transactions` waiting on its signature as on a custom action's;
  - a quote while the trader types;
  - `POST` prepare for a swap, a custom action and a new market, each returning the unsigned transaction with its simulation's outcome and balance changes;
  - a market's state with the outside accounts a product's panel names, read in one request at one slot: as built, `GET /v1/markets/{market}/state?accounts=` (`PIPESCOPE-146`), at most 8 accounts besides the market's state, each account's data up to 64 KiB, `MARKET_READ` in the config module;
  - a mint typed into the create form, read for its facts before any market holds it: as built, `GET /v1/mints/{mint}`;
  - the keeper jobs due on a market of one of our strategies, by `packages/keeper-jobs`'s rules, with the keeper runner's last attempt at each: as built in [#57](https://github.com/imDev2023/testing-pipeline/issues/57), `GET /v1/markets/{market}/keeper` (`PIPESCOPE-164`), reading the market's state and any account its product's rules watch at one slot, and the runner's records on the market from `keeper_run_jobs` (the latest `KEEPER_MARKET_RECORDS` in the config module);
  - a contained token's home market, read at one slot, and the hook's `unlock` prepared for a wallet: as built in [#76](https://github.com/imDev2023/testing-pipeline/issues/76), `GET /v1/markets/{market}/containment` and `POST /v1/containment/unlock/prepare`, counted with quotes and prepares ([`containment-hook.md`](containment-hook.md), In Aviary; `HOOK-55`);
  - `POST` a trade's signature (the fast path);
  - `POST` a "This is wrong" report against an explanation key: as built, `POST /v1/explanations/{key}/reports` with an optional note, and the explanation itself at `GET /v1/strategies/{program}/explanation` (`PIPESCOPE-159`, `PIPESCOPE-160`);
  - the keeper page's `GET /keeper`, and `POST /keeper/heartbeat`, which keeps only heartbeats the keeper wallet signed ([`keeper-runner.md`](keeper-runner.md), How Aviary shows it; `SUITE-57`, `PIPESCOPE-104`);
- **Paging** (`PIPESCOPE-105`): markets are listed newest first and trades newest first, each page ending with a `next` cursor that the following page passes as `before`, so a page never repeats or skips a row when new ones arrive; a page holds what the caller asks for up to 200 markets or 1,000 trades (the hosted API's own limit for trades), and the pages ask for what the screens' config says, 50 feed rows and 40 trades.
  Both limits are `PAGE_LIMITS` in the config module.
- Owner-only operations are not in the API: the explainer's approve command and the reports list read and write Postgres directly from the owner's Mac.
  The one exception is Canary's re-run, which must wake a `CanaryRun` object: a `POST` that only the operator wallet's signature makes, like the keeper's heartbeats (`PIPESCOPE-126`).

## Trading path

Top-pad's flow (`apps/web/src/components/coin/QuickTrade.tsx`, `prepareSwap` then `signAndSendTransaction` then `reportTrade`), with what `pipescope.md` asks for.

1. While the trader types, the trade box shows a quote from RPC simulation of the strategy's `pipeline_quote` through the SDK's `quoteStrategy` (50 to 300 ms), asked through the API on Aviary's Helius key; the Container quoter is never on the trading path.
2. When the trader asks to swap, the API prepares the unsigned transaction with Pipeline's Kit-based TypeScript SDK: the router `swap` instruction, our integrator fee at the rate on screen when the input is a fee mint, the transfer-hook extra accounts, wrapping and unwrapping SOL, idempotent creation of the trader's token accounts, and the market's `init_fee_account` when a sell needs it.
3. The API simulates that exact transaction (see Simulation before every signature) and returns it with the simulation's outcome; if the simulation failed, the page shows the error and the sign button stays off.
4. The wallet signs and sends through Wallet Standard's `signAndSendTransaction`.
5. The page sends the signature to the API, which waits for it to confirm (asking every 300 ms), reads it back, answers with the trade and a provisional order key, and hands it to the indexer, which later replaces it in place.

As built in [#121](https://github.com/imDev2023/testing-pipeline/issues/121):

- `GET /v1/quote` takes the amount typed and works the market amount back from it (`pipescope-screens.md`, The amount typed), `POST /v1/swaps/prepare` builds and simulates the swap for the trader named, and `POST /v1/trades` takes the signature; all three count against the 60-a-minute limit (`PIPESCOPE-90`), and a refusal from a strategy or the chain is a 422 carrying the failure decoded, its raw error and the program's log lines.
- A quote's simulation is paid for by the fee wallet, which does not sign, so a quote works before the trader's wallet holds any SOL (`PIPESCOPE-132`).
- The fast path gives up after 60 s, about a blockhash's life, and says the trade joins Trades once the indexer reads it if it lands; its provisional key is the trade's slot and event index with no place in its block, which the indexer's own row, sent to the market's live room, replaces (`PIPESCOPE-133`).
- A prepared swap older than 45 s when the trader asks to sign is built and simulated again before the wallet is asked, since its blockhash would soon expire (`PIPESCOPE-134`).
- The swap carries the strategy's quoted output in its `amount_out` argument, which exact-in does not read, as Pipeline's own builder does, so its router instruction is the hosted API's (`PIPESCOPE-93`).
- `GET /v1/traders/{trader}/balances` reads the wallet's balance in up to four mints through RPC for the trade box, answering wrapped SOL with plain SOL, since a swap paying in it wraps SOL for the trader.
- A Token-2022 mint with a transfer fee, no transfers or a pause switch gets no quote, since the box promises exactly what leaves the wallet and what arrives; a mint with a transfer hook is quoted and traded since [hooked mints](https://github.com/imDev2023/testing-pipeline/issues/122) (`PIPESCOPE-135`, changed on 2026-11-24).
- The swap is a legacy transaction when it fits in 1,232 bytes, as Pipeline's builder makes it, and otherwise a version 0 transaction shortened by the market's recorded address lookup table; one that fits neither way is refused with that reason.

- Transfer-hook extra accounts are resolved by our own code for buys, sells and sweeps, from each mint's `ExtraAccountMetaList`, because neither Pipeline's SDK nor its Rust client does it ([How the containment hook works with the router and unlocks](https://github.com/imDev2023/testing-pipeline/issues/10)).
- Custom actions and market creation are prepared and simulated the same way, from the strategy's validated metadata after the discriminator check: an action with the `strategy-actions` package (`BAR-41`, `PIPESCOPE-141`), a new market with the SDK's `buildCreateMarketFromMetadata`; a custom action is signed directly on the strategy, outside the router's protections.

As built in [#123](https://github.com/imDev2023/testing-pipeline/issues/123):

- `GET /v1/strategies/{program}/forms` serves a strategy's forms from its newest metadata snapshot, each checked by the discriminator it sends against the current version's instruction list: a pass names the instruction the program runs, with the metadata's own name beside it when that differs, and a warn says what the form calls could not be checked (`PIPESCOPE-143`).
- `POST /v1/actions/prepare` and `POST /v1/markets/prepare` build from the metadata Aviary stored, never from what the page sends, and simulate as a swap is simulated; they count with quotes against the 60-a-minute limit, and `POST /v1/transactions` waits for an action's or a new market's signature to confirm, as the fast path does for a swap, and hands it to the indexer.
- When the instruction writes to the wallet's own wrapped-SOL account, the amount arguments the metadata writes in wrapped SOL are wrapped before it, and an account the wallet did not hold is created first and closed back into the wallet after it, in the same transaction, while one it already held is left as it was, so wrapped SOL the wallet keeps is never unwrapped by an action; an instruction that needs a signature from anyone but the wallet, and a new market's state, is refused before it is simulated (`PIPESCOPE-145`).
- A new market's fresh state keypair is made in the page for each review, which signs with it after the API answered, so no key reaches the API; `create_market` carries a cap of 0.1 SOL on what the strategy's setup may take from the creator (`PIPESCOPE-144`).
- Since [#57](https://github.com/imDev2023/testing-pipeline/issues/57), `POST /v1/markets/prepare` takes an optional `seed`, the strategy's own `add_liquidity` action by its metadata name with its values: the router's `create_market`, `init_fee_account` for each of the new market's mints and the seed, built against the market as the router would record it, in one transaction simulated as one; the new market's mints and vaults are learnt by simulating `create_market` alone and reading the router's Market account it leaves, whose failure is the answer when it fails (`PIPESCOPE-165`).
- The balance changes a review shows are the wallet's SOL and each token account it owns that the transaction writes, read before and simulated after, with the token accounts it gains and their rent.
- An action is built on the market as the chain holds it, whatever its mints' extensions, so hooked and fee-bearing mints get their forms; since [#122](https://github.com/imDev2023/testing-pipeline/issues/122) the trade box quotes hooked mints too (`PIPESCOPE-135`), and an action's transfers of a hooked mint carry its hook's accounts (`PIPESCOPE-154`).

As built in [#75](https://github.com/imDev2023/testing-pipeline/issues/75):

- `POST /v1/markets/prepare` can open the new market in the transaction that creates it (`PIPESCOPE-166`): given `then`, the new market's mints and their vaults in order, as the product's own create form works them out, it adds the router's `init_fee_account` for each mint and then up to two actions of the strategy's metadata, by name, each built against the market as it will be once created and with its own wrapped SOL around it; vaults that are not among the create form's accounts, mints the form was not filled with, either out of the order the form's accounts name them, an action whose instruction the deployed program lacks, and a mint with a transfer hook, whose actions would need the hook's accounts of a market that exists, are refused before anything is built.
  `then` and #57's `seed` are two ways to do the same thing, the one from the market's named mints and vaults and the other from a simulation of its creation, so a request with both is refused.
- Every transaction Aviary prepares that is too large as a legacy one is shortened, as a version 0 one, by every lookup table it may use at once: the market's recorded one and Aviary's own (`PIPESCOPE-167`), a table of the accounts transactions pass and do not invoke (the router's event authority and config, wrapped SOL, the cluster's USDC, Token-2022, the rent sysvar and every strategy's record when it was made), frozen once made so nobody can change it; `apps/terminal-api/scripts/lookup-table.ts` makes it and `AVIARY_LOOKUP_TABLE` in `wrangler.jsonc` names it, on devnet `3s6YeCtZRoQ3i9MBTRUE5dQn6uvC7AK6qFr8B6oWZsyz` (made 2026-11-24, 19 addresses, 13 strategies).
  A new market has no recorded table, so it is what lets a tax market's launch, its creation, fee accounts and seed with SOL wrapped for it, fit one transaction: 1,281 bytes as a legacy transaction for an SPL Token token against SOL and 1,313 for a Token-2022 one, both under 1,232 with it (`apps/terminal-api/test/lookup-table.test.ts`).

As built in [#122](https://github.com/imDev2023/testing-pipeline/issues/122) (`PIPESCOPE-154`):

- The one module is `terminal-api`'s `trading/hooks.ts`, for swaps and custom actions alike: `hookAccounts` resolves the transfers a transaction makes in one mint, each on its own from the mint's `ExtraAccountMetaList` by Token-2022's own client (`resolveExtraAccountMetasForExecute` from `@solana-program/token-2022`), each account once with the highest role any transfer gives it, followed by the hook program and the validation account; a mint with no transfer hook program needs nothing and asks the chain nothing.
- A swap covers every transfer the router and the strategy make in a hooked mint: a sell's trader-to-vault transfer, and Pipeline's and the integrator's fees when taken in the input, go in the router's `input_hook_accounts`; a buy's vault-to-trader transfer, signed for by the vault's owner read from the vault, and Pipeline's fee when taken in the output, follow the strategy's own accounts, where the strategy finds them to pay out and the router finds them for that fee.
- A custom action's go after its own accounts, as Pipeline's strategy guide has strategies take them: for each hooked mint whose wallet token account the action writes, the transfers between that account and the market's vault, both ways, resolved for no amount, since the action's amounts are the strategy's to work out.
- A refusal by a mint's transfer hook is named as the hook's (`hook_refused`), and Token-2022's CPI Guard and required memos are named as the holder's own settings ([`containment-hook.md`](containment-hook.md), Hook accounts callers must pass).
- Checked on a local validator running devnet's router (`tests/terminal-e2e/demo/hooked-mints.ts`): markets of Pipeline's `test-strategy-cp` with mints hooked by Pipeline's `test-hook` and `test-hook-refill` were bought and sold from the trade box with the test wallet, each prepared swap carrying exactly the accounts the mint's list names, with their roles.

### Simulation before every signature

- Every transaction Aviary prepares (swap, custom action, create market) is simulated by `terminal-api` in the same request that builds it, with `simulateTransaction` on Aviary's Helius key, the trader's wallet as fee payer, signature checks off and the blockhash replaced.
- The simulation is asked for the post-state of every token account the transaction touches; with their balances read just before, the API returns the wallet's balance changes, which the form shows before signing (`pipescope.md`, Custom-action and create-market forms).
- The transaction returned is exactly the one simulated, so what the trader signs is what was checked, apart from the chain moving in between.

### The integrator fee's configuration

- The rate ([`pipescope.md`](pipescope.md), The integrator fee), the fee mints (wrapped SOL and the cluster's USDC mint) and the fee wallet's two token accounts are vars of `terminal-api` per environment in its `wrangler.jsonc`, so they change by a configuration deploy, with no code change; the fee wallet's key is never on a server ([`pipescope.md`](pipescope.md), The integrator fee).
- The API returns the rate it built each swap with, so the trade box shows exactly that rate.
- Pipeline's own fee is the router's setting, not ours: since Pipeline 0.3 the router keeps it as a constant of its program, not in its config account, so `terminal-api` takes it from Pipeline's SDK at the version pinned with the router (`PIPELINE_FEE_BPS`) and returns it with every quote and on the fees endpoint, so the trade box, the Fees page, the Telegram bot and Canary's cost split never write it as a number (`PIPESCOPE-91`, changed on 2026-11-23); a router release that changes it moves the SDK pin with it.

## Canary runner

[ADR 0005](../adr/0005-canary-checks-run-natively-in-a-container.md).
The hosting is the recommendation of [Where the quoter runs for Canary checks](https://github.com/imDev2023/testing-pipeline/issues/7).
What the checks are, how a run copies a market and when runs happen are in [`pipescope-canary.md`](pipescope-canary.md), from [Canary checks on the four devnet strategies](https://github.com/imDev2023/testing-pipeline/issues/14); this section says where Canary runs and where its results go.

- **Binary**: `crates/canary` in the root Rust workspace, a native Rust program on `litesvm` (0.18.2) and Pipeline's Apache-2.0 crates at a pinned commit through Cargo (`pipeline-check`, `pipeline-quoter`, `pipeline-client` and `pipeline-strategy-interface`), never copied into this repo; Rust per `docs/toolchain.md`.
  It serves one HTTP endpoint that takes one market's snapshot and returns one Canary result per check, or the addresses of accounts the snapshot lacks.
- **Image and instance**: linux/amd64, which keeps the sBPF JIT measured on x86_64; a `basic` instance, one at a time, sleeping 2 minutes after its last run; internet access off (`enableInternet = false`), so the container never holds an RPC key and never reaches the network.
  The build measures a sweep on `basic` before trusting the cost below, and whether a shorter sleep or the `lite` instance (1/16 vCPU, 256 MiB) serves as well.
- **Orchestration**: one `CanaryRun` Durable Object per strategy version, keyed by program id and ProgramData slot, which runs that version on all of its markets or on one of them.
  For each market it builds the snapshot through Helius, posts it to the single `CanaryContainer`, fetches any accounts the binary names as missing and posts again, at most four times, stores the results in Postgres, and retries on its alarm if the container restarts mid-run.
  Its triggers are those of [`pipescope-canary.md`](pipescope-canary.md), When Canary runs, the one place that states them; a manual re-run command is part of the build.
- **As built** ([#124](https://github.com/imDev2023/testing-pipeline/issues/124); `apps/terminal-api/src/canary*.ts`):
  - The triggers reach the runs from the indexer's outbox, read on from Canary's own cursor right after each indexer job that opened Postgres, one drain at a time in the `Indexer` object, which the sweep job also asks to drain first; so the database is never woken only to look for them, and no event is read twice at once (`PIPESCOPE-127`).
  - A run's object keeps only the runs it was asked for in its storage, each with how far it got, and its alarm does one market at a time; the run's row, each market's rounds, RPC requests, container time and notes, and the results are in Postgres (`canary_runs`, `canary_run_markets`, `canary_results`).
  - A market whose snapshot or run fails is tried again on the alarm after waits doubling from 30 seconds to 10 minutes, six attempts in all; then the run records that Aviary could not run it, its earlier results stand, and the run goes on (`PIPESCOPE-128`).
    No round of a market starts once its rounds have taken 6 minutes, so its worst round still ends within an alarm's 15 minutes, and the market is tried again later.
    A failure outside the market (Postgres unreachable) is one more try too: the alarm always saves the runs and sets itself again, and a run's row is stored once, as soon as it is written.
  - Before posting, the run compares the strategy executable in the snapshot with its version's hash; when the chain runs a newer recorded version, every market still to do goes to that version's run, each run still due when it was (`PIPESCOPE-129`).
  - The container takes one run at a time, in the order asked, from every version's run; a run that has waited 3 minutes for its turn is given back to be tried again, and each answer is given 4 minutes (`PIPESCOPE-130`).
  - A request taken twice is one, and a market that a due or started run still holds is left out of a new run due now.
  - The API serves a market's latest results under its strategy's current version (or a version asked for) at `GET /v1/markets/{market}/canary`, each with the binary's reason and the two sentences `terminal-api` writes, what the check does and when and on which version it ran, and the market's "could not sell back" notice; and a version's roll-up, computed from its markets' latest results, at `GET /v1/strategies/{program}/versions/{slot}/canary` (`PIPESCOPE-131`), with its markets counted by the lead result each one's row shows (`leads`, as `GET /v1/overview` counts Pipeline's; `PIPESCOPE-221`).
  - The re-run is `pnpm canary:rerun --market <m> | --strategy <s>`, a request signed with the operator wallet (`CANARY_OPERATOR`, the project's devnet wallet) and posted to `POST /v1/canary/reruns` (`PIPESCOPE-126`).
  - Canary writes to the outbox for the Telegram bot: `canary_first_results` (a market's first results), `canary_outcome_changed` (a check's outcome differing from the version's previous latest record) and `canary_run_finished` (a run's end, with its trigger, its markets and those Aviary could not run).
- **Snapshot**: per market, the router's and the strategy's ProgramData, the router config, the market with its market state, mints, vaults and fee accounts, whatever `pipeline_resolve_accounts` asks for, and the cluster's slot, epoch and time; about 7 RPC requests a market (442 for all 61 devnet markets on 2026-11-10).
  Accounts a transfer hook's list names are sized before they are read: the binary names those it needs only the size of, and the run reads them with a short `dataSlice`, so an account Canary's budgets leave out is never downloaded (`CANARY-81`).
  The router is loaded from its deployed bytes, never a local build, so checks test what is on chain.
- **Results**: one Canary result per check, market, strategy version and slot, kept as `pipescope-canary.md` says (the latest of each check per market and version, and every earlier one whose outcome differed from the next); the facts panel and the explainer read them as C items, and changed outcomes make a new explanation key.
- **Licence seam**: `simulate_swap` executes the router program, which is BSL 1.1 with no Additional Use Grant until 2028-11-08; every trade in Canary's checks goes through one swap function with two implementations, through the router (used on devnet) and calling the strategy directly plus Pipeline's Apache-2.0 settlement code, so Canary can switch without a rewrite unless MetalLegBob grants production use.
  The conformance report is the exception, since `pipeline-check` itself runs the router; without the router it is "not run".
  The question was not put to him as of 2026-11-10.
- **Cost**: two sweeps a day (`CANARY-23`, every 12 hours since 2026-11-28) keep the container awake about ten minutes each, about 10 GiB-hours a month of the 25 included, and re-runs of new markets add their 2-minute sleeps (`pipescope-canary.md`, When Canary runs).
  Top-pad's vision service used 7.2 GiB-hours from 2026-11-01 to 2026-11-28, so the two stay inside the allowance; four sweeps a day would have gone about 2 GiB-hours over, which the owner chose not to pay.
- **Fallback**: a small server elsewhere (Fly.io from $2.19 a month) runs the same binary if Containers misbehave; it is not built unless needed.

## Verified builds

- A strategy version's source counts as evidence (S items) only when Aviary rebuilt it from a named repository and commit and got the deployed bytes; OtterSec's hosted check does not cover devnet (empty hashes for all four devnet strategies on 2026-11-09; Top-pad found it runs on mainnet only), so Aviary runs `solana-verify` itself.
- **Leads** (`PIPESCOPE-280`): for each strategy's current version, the strategy metadata's `source` when the metadata last fetched from the strategy's current link is valid and names a repository and a commit, and the on-chain record left by `solana-verify verify-from-repo` (otter-verify's `BuildParams`, read with one `getProgramAccounts` per strategy) when its signer is the program's upgrade authority, unless it names the same repository and commit; neither is evidence until the hashes match.
  A lead the workflow would refuse (its own input checks, `apps/terminal-api/verify-build/inputs.ts`) is never dispatched.
  A lead whose build found a match, a mismatch, a program upgraded since or one missing, or that the workflow refused, is never built again; one whose build failed, could not be followed, or found the commit or devnet unavailable is built again 6 hours later, at most 3 times in all, and the leads are looked for every 6 hours for it even when nothing changed.
- **Where** (`PIPESCOPE-282`): a GitHub Actions workflow in this repo, `.github/workflows/verify-build.yml`, which `terminal-api` dispatches on `main` with `GH_ACTIONS_TOKEN` for each lead, with a request id the run's name carries; the every-minute `verifiedBuilds` job finds the run by that name (or by the id GitHub returns), follows it and reads its `verify-result` artifact once it is done.
  At most `VERIFIED_BUILDS.atOnce` (2) builds run at once; a run that has not appeared 15 minutes after its dispatch, or not finished or could not be followed after 120 minutes, counts as failed; a dispatch GitHub refused starts nothing, and one whose answer never came is followed, since its run may have started; every value is in `VERIFIED_BUILDS` in `apps/terminal-api/src/config.ts`.
  The job opens Postgres only when the leads may have changed (a new version, a new strategy, a metadata change, a deploy) or a build is running, so a quiet devnet never wakes the database for it.
- **The workflow** (`PIPESCOPE-281`): four jobs, none holding a secret, each with a token with no permissions, every action pinned to a commit and the lead's inputs reaching the scripts only through the environment (`apps/terminal-api/test/verify-build-workflow.test.ts` checks all of it, and each run's "Set up job" log shows the token's permissions):
  1. `lead` checks the inputs.
  2. `tools` builds the solana-verify that `scripts/install-toolchain.sh` pins, before any lead's code is near a runner; it is the only job that keeps a cache.
  3. `build`, untrusted: clones the lead's commit over https with no submodules, reads how to build it (`PIPESCOPE-284`) and runs `solana-verify build` in its Docker image, uploading the program; the lead's code runs only inside that container, which mounts the checkout and nothing else and so reaches no token; the dependencies are fetched by the build itself, since solana-verify 0.5.2 starts its container with no way to take its network away.
  4. `compare`, trusted, on a fresh runner, whatever the build did: trusts nothing of the build but the bytes it uploaded; clones the commit itself, hashes the program as solana-verify does (SHA-256 without trailing zero bytes), reads the deployed executable and its deploy slot from devnet, and uploads `result.json` (the outcome: `match`, `mismatch`, `superseded` when the program was deployed again after the version's slot, `build-failed`, `program-missing`, `refused`, or `unavailable` when the commit could not be cloned or devnet read) with `source.json`, the program's Rust sources under its `src/`, at most 1 MB, following no symbolic link and leaving out any path with other than plain path characters.
  A pull request that changes the workflow or its scripts runs it as a self-test on our tax AMM's current devnet deployment, from `deployments/devnet.json`, and fails unless that is a match.
- **The build plan** (`PIPESCOPE-284`): a metadata lead's `path` is the program's folder; solana-verify mounts the nearest folder above it (or it, or the repository's root) whose `Cargo.toml` is a workspace and builds its library by the name its `Cargo.toml` gives; the sBPF version (`--arch`) is the one the deployed ELF's header names; the Docker image is the one solana-verify picks itself; a record's own build arguments (`--library-name`, `--mount-path`, `--arch`, `--base-image`, `--workspace-path`) win, and any other flag is left out.
- **What is shown** (`PIPESCOPE-283`): only a match is a verified build, and `terminal-api` takes a match only when its build's hash equals the deployed hash at the version's slot and that equals the hash Aviary's own ProgramData watch read of the version; the facts panel names its repository, as the author's plain text, never a link, and its commit, with Aviary's own run beside them, and says "None: source not verified" otherwise; Aviary's verified build is its own fact (`verified_build` on a strategy), never Pipeline's `verified-build` flag, which is OtterSec's mainnet API's.
  A match keeps the program's sources for the explainer's S items ([`pipescope-explainer.md`](pipescope-explainer.md), Inputs) and makes a new explanation key.
- **Known limit**: a hostile build script can still emit the deployed bytes, so a match shows the repository's build produced them, not that the visible source alone did; OtterSec's check has the same limit, and a verified source is evidence, never proof.
- Our own strategies are deployed only from verified builds and verified on chain at deploy, as in Top-pad (its `CLAUDE.md`).
- On 2026-12-09 the hosted deployment, given `GH_ACTIONS_TOKEN`, dispatched verify-build.yml for its three leads within a minute of the deploy, and all three were matches: our tax AMM (`J4sA9oSJ...`, slot 525,467,612) from its metadata's `source` (`410f4b3`, `programs/tax-amm`), executable hash `7891f0a9...`, in [run 48233744010](https://github.com/imDev2023/testing-pipeline/actions/runs/48233744010); the buy wall AMM (`ad6c108`, `cdb3192c...`); and the lending AMM (`e8d0221`, `7502dd6f...`).
  Each match made its strategy a new explanation key, the tax AMM's with 31 S items ([#128](https://github.com/imDev2023/testing-pipeline/issues/128)).

## Metadata fetcher

- Runs in `terminal-api` on `StrategyRegistered`, on `MetadataUpdated`, when the registry snapshot finds a strategy, and every hour, because the document behind an unchanged URI can change with no event.
- Limits, in the config module (`PIPESCOPE-36`): `https:` only, at most 64 KB, the type `application/json`, any `+json` type or `text/plain` (GitHub serves raw files and gists, where most devnet metadata lives, as `text/plain`), a 5 s timeout over the whole fetch, at most 3 redirects, each `https:`, each checked before it is followed; it never fetches a URL found inside the document.
- Its outcome is the status Pipeline's SDK gives (`PIPESCOPE-118`): what could not be fetched is `metadata-unreachable`; a document of another content type, not JSON, or refused by the validator is `metadata-invalid`.
  Each outcome is a row of `metadata_snapshots`, a new row only when the URI, the status or the document's hash changes, with the document as validated (for the forms) and its author text as the normaliser leaves it (for the pages and the explainer).
- The same fetcher, under the same limits apart from the size, fetches the image a mint's on-chain token metadata names, once per URI and again when the URI changes, and keeps it only as [`pipescope-screens.md`](pipescope-screens.md) (Token names and images) allows.
  As built (`PIPESCOPE-123`): the token metadata URI is fetched once, at most 1 MB; what it serves is the image when its first bytes say PNG, JPEG or WebP, and otherwise, when it is a JSON document of at most 64 KB, the `https:` URL in its `image` is fetched once more under the same limits.
  Each URI's outcome is one row of `token_images`, shared by every mint that names it, and a kept image's bytes are in `TERMINAL_CACHE` under their SHA-256; a URI that could not be reached is tried again after each hourly read of every mint; only mints that name themselves have their URIs fetched, and never SOL and USDC, since Aviary names those two itself.
  The indexer fetches after a run that read mints, so a run that read none never opens the database for it.
- The document is validated with Pipeline's `parse_strategy_metadata` (the TypeScript SDK's port), giving the `metadata-missing`, `metadata-unreachable` or `metadata-invalid` fact, then normalised as `pipescope-explainer.md` says, and stored with its hash.
- A changed hash is a metadata change: it makes a new explanation key, pending approval.
- Everything works with no metadata at all, as on devnet today, where all four strategies' metadata links returned 404 on 2026-11-09.

## Explainer jobs

What the explainer is, its key, prompt, validator and presentation are in `pipescope-explainer.md`; this is where its parts run.

- When a new key arises (a new strategy version, a metadata change, changed Canary outcomes, or a new prompt or model version), `terminal-api` builds the evidence input: P items from constant text, F items with Pipeline's trust facts from the TypeScript SDK, C items from the Canary records, S items from the verified source at its commit, and A items from the normalised metadata.
  It stores the input with the key, its estimated cost and the status pending.
- `pnpm explainer:approve`, run by the owner on their Mac, lists the pending keys with their estimated cost; for the keys the owner approves it calls the model named in the explainer's rules module ([`pipescope-explainer.md`](pipescope-explainer.md), One place for every value) with the `ANTHROPIC_API_KEY` from `~/.config/env/global.env`, runs the validator, retries once with the validator's errors, writes the explanation or the failed status to Postgres through the project's database URL, and appends one line per batch to `~/.config/spend/ledger.csv`.
- No LLM key is in Cloudflare, so nothing paid can run from the deployed product, whatever its code does.
- `pnpm explainer:reports` lists the "This is wrong" reports with the keys they refer to.
- The owner's commands are `apps/terminal-explainer-cli`, the one package that imports the Anthropic SDK (`EXPLAINER-27`): `approve` asks before it sends anything, naming the service, how many explanations and their estimated cost, and takes `--only` with the start of a key's id; `eval` sends the five recorded samples and the hostile fixture set through the model, writes nothing to Postgres, reports the pass rate, tokens and cost, and appends its own ledger line; `count` gets each eval input's exact input tokens from the free token-counting endpoint, with no model call.
- Keys and reports live in `explainer_keys` and `explainer_reports`; a key is `pending`, `done`, `failed` or `superseded`, and keeps its evidence, its estimated cost and, once generated, the explanation, the last attempt's checks, the calls made and what they cost.
- Until a key's explanation exists, the strategy page shows the facts panel alone, with "No explanation for this version yet."

## One place for every value

`terminal-api`'s config module, `apps/terminal-api/src/config.ts`, holds every policy value of the API, the indexer and the jobs that is not a per-environment var (`PIPESCOPE-89`).
Each is a named constant; the pages and the Telegram bot read what they show from the API and never repeat it.

| Value | Default | Decision |
| --- | --- | --- |
| Reconciliation: router, strategy programs | every minute, every 5 minutes | `PIPESCOPE-28` |
| Registry snapshot, ProgramData watch | every 10 minutes, every minute | `PIPESCOPE-28` |
| Socket: reopen alarm, close after the last viewer | 15 s, 3 minutes | `PIPESCOPE-27`, `PIPESCOPE-28` |
| Socket keepalive, and the wait for its answer | every minute, until the next alarm | `PIPESCOPE-210` |
| Socket: longest wait between failed tries | 5 minutes | `PIPESCOPE-137` |
| Socket: most hours open in a UTC day | 4 | `PIPESCOPE-169` |
| Candle lengths and retention | as [Candles](#candles) | `PIPESCOPE-30` |
| Candle pruning | once a day | `PIPESCOPE-109` |
| Candle prices written to; candles a request is served, by default and at most | 36 significant digits; 1,000 and 5,000 | `PIPESCOPE-107` |
| Live-room batching | 100 ms | `PIPESCOPE-31` |
| Fast path: confirmation poll, and how long it waits | every 300 ms, 60 s | `PIPESCOPE-33`, `PIPESCOPE-133` |
| Metadata fetcher limits and re-fetch interval | as [Metadata fetcher](#metadata-fetcher), every hour | `PIPESCOPE-36` |
| Every mint read again | every hour | `PIPESCOPE-117` |
| Quote mint order | wrapped SOL, then the cluster's USDC, then the later mint of the pair | `PIPESCOPE-74` |
| Token image types and size | PNG, JPEG or WebP, at most 1 MB | `PIPESCOPE-82` |
| Canary's schedule | as [`pipescope-canary.md`](pipescope-canary.md), When Canary runs | `CANARY-22`, `CANARY-23` |
| Canary's runs: the container's sleep, a run's wait for its turn and its answer; a market's rounds per alarm; retries of a market; waits for a newer version; the rounds guard; a re-run's clock difference | 2 minutes, 3 minutes and 4 minutes; 6 minutes; 6 attempts, waits doubling from 30 s to 10 minutes; 5, a minute apart; 8; 2 minutes | `CANARY-24`, `PIPESCOPE-126`, `PIPESCOPE-128`, `PIPESCOPE-129`, `PIPESCOPE-130` |
| ProgramData watch: looks for a version's transaction the RPC had not served | 30 | `PIPESCOPE-113` |
| Signers listed with each of a strategy's instructions, most calls first | 100 | `PIPESCOPE-114` |
| Shared answers' periods: the overview; the strategies and the feed's first page; the first page of markets at the most a page holds; a strategy's first page of markets; the same at the most a page holds; a market's summary; a strategy's summary | 60 s; 5 minutes; 30 minutes; 30 minutes; 2 hours; 1 hour; 15 minutes | `PIPESCOPE-248` |
| Shared answers: an isolate's hold, a last good copy's longest life, and Postgres tried again after a failed read | 30 s, 31 days, 60 s | `PIPESCOPE-247`, `PIPESCOPE-250` |
| Shared answers: a market's summary while one of its mints is unread | 60 s | `PIPESCOPE-305` |
| The month's worst case: its days, deploys and each deploy's check, as a share of the free plan | 31, 31 of 13 MB, at most 80% | `PIPESCOPE-251` |
| Neon's transfer warning: the daily check, the shortest time its rate is measured over, the projection's share of the free plan that opens an issue | 06:41 UTC, 24 hours, 60% | `PIPESCOPE-252` |
| Keeper page: "looks stopped" after the runner's `SWEEP_INTERVAL` plus, and the latest jobs shown | 5 minutes, 20 | `PIPESCOPE-104` |
| Keeper heartbeats: largest clock difference, fewest seconds between two of one kind | 2 minutes, 30 s | `SUITE-57` |
| Explainer keys made, and the runs that try again while a product cannot be read | every 5 minutes, once something that changes one was written; 12 | `EXPLAINER-23`, `EXPLAINER-30` |
| Canary's kept summaries' code version | 1 | `PIPESCOPE-242` |
| Organic trading facts: the windows, the round-trip window, the fewest trades and the bands; how often they are counted | 24 hours and 7 days, 10 minutes, 10 trades, as [`pipescope-canary.md`](pipescope-canary.md), Organic trading facts; every hour and after each deploy's first reconciliation | `CANARY-61` to `CANARY-65` |
| Runs that try a deployed version's first-run work when a step of it fails | 5 | `PIPESCOPE-241` |
| The transfer budget: a day of the jobs and of the page views named, as a share of Neon's free 5 GB a month | 1/60; 150 feed, 250 market and 50 strategy views | `PIPESCOPE-245` |

- Per-environment values are vars or bindings in `terminal-api`'s `wrangler.jsonc`: the integrator fee's settings (`PIPESCOPE-13`), the rate limits (`PIPESCOPE-90`), the Telegram bot's handles and origin (`PIPESCOPE-62`) and the keeper wallet, `KEEPER_WALLET` (`PIPESCOPE-104`).
- The web app's own values are in its screens' config module, theme stylesheet and brand module ([`pipescope-screens.md`](pipescope-screens.md), One place for every value); Canary's are in `crates/canary/src/config.rs` ([`pipescope-canary.md`](pipescope-canary.md), One place for every value); the explainer's in `packages/terminal-explainer/src/rules.ts`; the bot's in `packages/terminal-telegram`'s config module.

## Copied from Top-pad

Each copied file starts with a header naming Top-pad commit `b833a7b` and its path there; once copied, it is owned here.

| From Top-pad | Becomes |
| --- | --- |
| `packages/indexer/src/index.ts` (`indexTransactions`, `reindexTransactions`, `reconcileAccount`, the history source) | `packages/terminal-indexer`, with Pipeline's decoder in place of Meteora's |
| `packages/indexer/src/live.ts` (`logsSubscribeRequest`, `parseLogsMessage`, `blockPositions`) | `packages/terminal-indexer` |
| `packages/indexer/src/candles.ts` | `packages/terminal-indexer`, per market and mint pair |
| `apps/api/src/indexer.ts` (the Indexer Durable Object: socket, alarm, reconciliation, version reset) | `apps/terminal-api`, without Heat's graduated pools, Bundle Radar and keeper starts, and with the viewer-gated socket |
| The live rooms (Top-pad `docs/spec.md` section 10.2) | `apps/terminal-api` |
| `packages/db` (Drizzle, migrations; `0000_init.sql` and `0002_indexer.sql` as the pattern) and `docker-compose.yml` | `packages/terminal-db` |
| The API Worker's scaffold (`apps/api/wrangler.jsonc`, Hono with a zod contract, environments) | `apps/terminal-api` |
| `apps/api/src/visionContainer.ts` (a Container behind a Durable Object that sleeps when idle) | `apps/terminal-api`'s `CanaryContainer` |
| The web scaffold (`apps/web/open-next.config.ts`, `wrangler.jsonc`, `WalletProvider.tsx`, Lightweight Charts v5 use) | `apps/terminal-web` |
| `tests/ui` (Playwright) | `tests/terminal-e2e` |
| `tests/devnet/src/indexer-restart.test.ts` | `tests/devnet` |

- Not copied: Top-pad's Codama clients (Aviary calls none of our programs, and Pipeline's SDK is already on Kit; Codama comes with our strategies' build tickets), its keeper Workflows, the vision service, Heat's decoders and anything of Heat's devnet bank.

## Repo layout

- `apps/terminal-api`, `apps/terminal-web`
- `packages/terminal-db`, `packages/terminal-indexer`, `packages/terminal-explainer` (the prompt, its rules module, the normaliser and the validator, shared by `terminal-api` and the approve command), `packages/terminal-telegram`
- `crates/canary`, in its own Cargo workspace, `crates/Cargo.toml` ([Pipeline's packages](#pipelines-packages))
- `tests/terminal-e2e` (Playwright), `tests/devnet` (the restart test and the parity checks)
- `.github/workflows/verify-build.yml`
- Each joins the root pnpm workspace or, for Rust, `crates/`; none is built by the on-chain CI jobs, and CI gets a terminal job of its own behind the same `gate` check.

## Environments

- **Local**: `wrangler dev` for both Workers against devnet, with the Docker Postgres and `RPC_URL` from the project's `.env`; [`docs/toolchain.md`, "Aviary's local run"](../toolchain.md#aviarys-local-run) has the commands.
  Tickets build and verify here first, and CI runs the same tests on recorded fixtures; `DATABASE_URL` names the Docker Postgres of `packages/terminal-db/docker-compose.yml`, and `RPC_URL` Aviary's own Helius devnet key.
- **Devnet**: Aviary runs hosted since [Aviary: the hosted devnet deploy](https://github.com/imDev2023/testing-pipeline/issues/192) (owner, 2026-11-28; `PIPESCOPE-98`): `terminal-api-devnet` at https://terminal-api-devnet.rc-labs.workers.dev and `terminal-web-devnet` at https://terminal-web-devnet.rc-labs.workers.dev, the `env.devnet` of each Worker's `wrangler.jsonc`, deployed together from `main` by `pnpm terminal:deploy` (`PIPESCOPE-171`); [`docs/toolchain.md`, "Aviary's hosted devnet deployment"](../toolchain.md#aviarys-hosted-devnet-deployment) has the commands.
  Its database is the Neon project `terminal-devnet` (Postgres 17, `aws-eu-central-1`, database `terminal`) behind the Hyperdrive `terminal-devnet` with its query cache off, made from the project `.env`'s `NEON_DATABASE_URL`, its direct connection string (`PIPESCOPE-170`); its caches are the KV namespace `terminal-cache-devnet`; its one secret is `RPC_URL`, Aviary's own Helius devnet key, set by `pnpm terminal:deploy --set-rpc-url` through wrangler's stdin.
  Neon's free plan suspends the database after 5 idle minutes, so nothing wakes it while devnet is quiet: reconciliation and the ProgramData watch ask the chain first, from the indexer's memory kept across evictions (`PIPESCOPE-241`), the explainer's keys wait for a write that changes one (`EXPLAINER-23`), and the hourly metadata and mint reads and Canary's two sweeps a day are the only scheduled wakes; devnet's router had transactions in 110 five-minute windows in the week to 2026-11-27, so the database is awake about 20 to 60 compute-hours a month of the free 100.
- The deployed suite (`pnpm --filter terminal-e2e deployed`) reads Neon through the deployment, so it reads what each page reads and, of Canary's sentences, two markets of each strategy (`PIPESCOPE-246`).
- The custom domain is `aviary.trade`, from [Product and suite names](https://github.com/imDev2023/testing-pipeline/issues/17); it is attached to `terminal-web` once the owner has registered it, and the Workers' own names do not change with the public name.

## Owner tasks before the build

1. Make Aviary's own free Helius key (a second free Helius project or account; whether one account can hold a second free project was not confirmed, since Helius's docs could not be fetched on 2026-11-09) and put its devnet URL in the project's `.env` as `RPC_URL`.
2. Create the Neon project `terminal-devnet` on the free plan and put its direct connection string in the project's `.env` as `NEON_DATABASE_URL`, beside the local run's `DATABASE_URL` (`PIPESCOPE-170`).
3. Create a fine-grained GitHub token for this repo with Actions read and write only, for the verified-build workflow; the build session sets it as `GH_ACTIONS_TOKEN`.
4. Approve the explainer's first paid run, as `pipescope-explainer.md` says.

Nothing is purchased: Workers Paid is already active.

## Build tickets

Cut by [Cut Pipescope's build tickets](https://github.com/imDev2023/testing-pipeline/issues/22) on 2026-11-12, labelled `build`, one session each, with native blocking edges on GitHub (`PIPESCOPE-95`).
They replace the slices this section first suggested: each ticket is a vertical slice, from the database to the page it shows on, so each is demonstrable on devnet on its own.
Every ticket works as [`docs/agents/build-tickets.md`](../agents/build-tickets.md) says, and in addition:

- **Verified on devnet data** (`PIPESCOPE-96`): its criteria run on Aviary's local run against devnet ([Environments](#environments)), and once its PR has merged the session deploys `main` with `pnpm terminal:deploy` and checks every page on the hosted deployment, `terminal-web-devnet` and `terminal-api-devnet` on `workers.dev`, with `pnpm --filter terminal-e2e deployed`; every page it adds or changes is checked at 1440, 390 and 360 px wide in the light and the dark theme, with Playwright screenshots in its PR (`pnpm terminal:e2e` on the local run and `deployed` on the deployment save them); CI runs the same tests on recorded devnet fixtures with no network.
- **Recorded fixtures** (`PIPESCOPE-102`): in CI the local API reads devnet's RPC answers from `tests/terminal-e2e/fixtures/devnet-rpc.json` through a fixture server the Playwright run starts; a ticket whose API asks devnet something new records it with `pnpm --filter terminal-e2e record` against live devnet, and a request with no recording fails its test.
- **Signing in tests** (`PIPESCOPE-94`): Playwright registers a Wallet Standard test wallet, only in test builds, that signs with a devnet test key from `~/.config/testing-pipeline/devnet/`; each ticket that adds a signing flow also runs it once in a real wallet extension set to devnet, driven in the owner's Chrome.
- **Test wallets** (`PIPESCOPE-209`): the tests that never send read one devnet wallet, the test trader (`e2e-trader.json`), and everything a test sends is signed by another, the test sender (`e2e-sender.json`), so one suite's transaction never changes what another suite running at the same time reads; the test wallet refuses to sign as the test trader.
- **The keeper page** lives at `/keeper`, linked from every page's footer and from each product panel's due keeper jobs (`PIPESCOPE-97`).

Owner tasks first, each a HITL task ticket on the map:

1. [Aviary: owner setup for the first deploy (Aviary's Helius key and the Neon project)](https://github.com/imDev2023/testing-pipeline/issues/110), before the scaffold.
2. [Aviary: owner setup for verified builds and the Telegram bot (GitHub token and working bot)](https://github.com/imDev2023/testing-pipeline/issues/111), before verified builds and the bot.

The terminal, in run order:

1. [Aviary: scaffold both Workers, the database, the page shell with its themes, and the devnet deploy](https://github.com/imDev2023/testing-pipeline/issues/113), built and verified on the local run; its hosted deploy is [#192](https://github.com/imDev2023/testing-pipeline/issues/192), after the owner's setup in #110
2. [Aviary: index the router's history into Postgres, with the feed's two tables](https://github.com/imDev2023/testing-pipeline/issues/116)
3. [Aviary: index strategy programs and their versions, with the strategy page's version history](https://github.com/imDev2023/testing-pipeline/issues/117) and [Aviary: candles, live rooms and the market page's chart and trades](https://github.com/imDev2023/testing-pipeline/issues/118), side by side
4. [Aviary: strategy metadata, trust facts and the facts panel, with the feed's filters](https://github.com/imDev2023/testing-pipeline/issues/119) (after strategy versions) and [Aviary: trade plain mints: quotes, the trade box, review and sign, the fast path and the Fees page](https://github.com/imDev2023/testing-pipeline/issues/121) (after the market page), side by side
5. [Aviary: token names and images, and search](https://github.com/imDev2023/testing-pipeline/issues/120), [Aviary: hooked mints, markets of three or four mints, and the wallet page](https://github.com/imDev2023/testing-pipeline/issues/122) and [Aviary: custom-action forms, the create-market page and a place for product panels](https://github.com/imDev2023/testing-pipeline/issues/123)

Canary, whose binary needs none of the above and starts at once:

1. [Aviary: Canary's binary, with readability, conformance, the exit test over sizes, quote against swap and cost](https://github.com/imDev2023/testing-pipeline/issues/112)
2. [Aviary: Canary over time and across wallets (holding, later, launch clock, insiders, transferred tokens, a queue of buyers)](https://github.com/imDev2023/testing-pipeline/issues/114) and [Aviary: Canary's control checks, token authorities acting, and transfer-hook accounts](https://github.com/imDev2023/testing-pipeline/issues/115), side by side
3. [Aviary: Canary in a Container, run by CanaryRun, with results in Postgres](https://github.com/imDev2023/testing-pipeline/issues/124), after both and the strategy versions
4. [Aviary: Canary's results on the pages and the trade box's exit-test notice](https://github.com/imDev2023/testing-pipeline/issues/125), after the facts panel and the trade box

Then the explainer and the rest:

1. [Aviary: explainer jobs: the evidence, the validator, the approval queue and the approve command](https://github.com/imDev2023/testing-pipeline/issues/126), after Canary in the Container and the facts; its first paid run waits for the owner's approval
2. [Aviary: the explanation on the strategy and market pages](https://github.com/imDev2023/testing-pipeline/issues/127)
3. [Aviary: verified builds of strategy versions](https://github.com/imDev2023/testing-pipeline/issues/128), after the explainer jobs, the GitHub token and [Tax AMM: deploy on devnet, register with Pipeline and create a demo market](https://github.com/imDev2023/testing-pipeline/issues/66), whose program is the first verified match
4. [Aviary: the keeper page and the keeper runner's records](https://github.com/imDev2023/testing-pipeline/issues/129), after the scaffold and [Keeper runner: the runner, its wallet and the tax AMM's `distribute`](https://github.com/imDev2023/testing-pipeline/issues/94)

The Telegram bot, built alongside the pages ([`pipescope-telegram.md`](pipescope-telegram.md), When it is built):

1. [Aviary: arriving from Telegram (trade links, the wallet chooser on phones, alert links and the official handles)](https://github.com/imDev2023/testing-pipeline/issues/130), after the trade box
2. [Aviary: the Telegram bot's scaffold](https://github.com/imDev2023/testing-pipeline/issues/131), after the scaffold and the working bot
3. [Aviary: Telegram lookups (cards, search and the trade buttons)](https://github.com/imDev2023/testing-pipeline/issues/132), after Canary in the Container, the facts and the explainer jobs
4. [Aviary: Telegram alerts and the public channel](https://github.com/imDev2023/testing-pipeline/issues/133)
5. [Aviary: the Telegram watch list (upgrades with their results, changed Canary outcomes)](https://github.com/imDev2023/testing-pipeline/issues/134)

Each product's Aviary ticket waits for the terminal tickets it builds on, wired as native edges:

- [Tax AMM in Aviary: the launch form and the tax panel](https://github.com/imDev2023/testing-pipeline/issues/75) and [Containment hook in Aviary: the containment panel and the Unlock button](https://github.com/imDev2023/testing-pipeline/issues/76): the market page, the facts, hooked mints, the forms and product-panel place, and Canary on the pages; the tax AMM's also the keeper page, for its due `distribute` jobs.
- [Buy wall AMM: Aviary panel and forms](https://github.com/imDev2023/testing-pipeline/issues/57): the market page, the facts, hooked mints, the forms, the explainer jobs and the keeper page.
- [Lending AMM: Aviary panel, forms and explainer facts](https://github.com/imDev2023/testing-pipeline/issues/88): the strategy-program calls, the market page, the trading path, hooked mints, the forms, the explainer jobs and the keeper page.
