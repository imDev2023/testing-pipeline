# Curve launches in Aviary

How Aviary shows where a curve launch stands, on its market's page and in the feed ([#274](https://github.com/imDev2023/testing-pipeline/issues/274)).
Curve launches are how many tokens reach Pipeline: Pipeline UBC, the launch curve and its relatives, PipeUp Launchpad, Sniper Tax Launch.
Everything here is a default MetalLegBob may change; each decision is one block in [`docs/decisions.md`](../decisions.md), `PIPESCOPE-234` to `PIPESCOPE-240`.

## Where the figures come from

A curve strategy's market state is its curve account, which Aviary's indexer already reads after every event that touches a market, together with the market's vaults at one slot (`docs/spec/pipescope-architecture.md`, Indexer, "Market accounts").
A launch's progress is read from those same bytes, at that slot, with no read of its own, as Aviary reads everything else ([ADR 0003](../adr/0003-pipescope-indexes-pipeline-itself.md); `PIPESCOPE-237`):

- `packages/terminal-indexer/src/launches.ts` reads a curve from its bytes: one reader per strategy program, each Aviary's reading of the strategy's published source at a named commit, checked against the account's discriminator and exact size, so a curve another version wrote reads as unreadable, never as a guess.
- The indexer keeps what the feed filters on in `market_launches` (`packages/terminal-db/src/schema.ts`): the shape, the status the account records, how far the curve has gone in parts per million, from when it refunds if nothing changes on chain first, and the market it graduated into.
  The markets indexed before the table existed are filled in from their kept states once per indexer instance (`fillLaunches`).
- `GET /v1/markets/{market}/launch` answers a launch's figures from the kept state, its quote vault at the same slot, and the first trade Aviary indexed in the market it became (`apps/terminal-api/src/launches.ts`); a market of a strategy that is no curve answers 404.
- A launch's stage is worked out at the API's clock, so a deadline or a closed graduation window shows at once, though the curve's account says so only at the first redemption (`stageOf` in code, `launchAt` in SQL).
- Pipeline's hosted devnet API's `graduation` object is a parity check in tests only (`packages/terminal-indexer/test/launches.test.ts` on recorded accounts, `tests/devnet/src/launch-parity.test.ts` on devnet).

## Which curves Aviary reads

`PIPESCOPE-238`:

- **Pipeline UBC**, version 1.2 (`pipeline-ubc` at `1b566a5`): its raise against its graduation threshold, its optional deadline, its completion and the 3 days to graduate, the market it graduated into, and while it refunds, its rate per token and what has been redeemed.
  Curves written before its upgrade of 25 Nov 2026 have another layout and show no progress.
- **The launch curve** (Pipeline's pull request 2, `f143081`), **the perp-backed curve** (`2ceae74`, the launch curve's fields and then its treasury's) and **the gacha curve** (`da71491`): curves that sell a fixed number of tokens and become a constant-product pool in their own market at the buy that takes the last one.
  Their progress is the share of the curve's tokens sold; they have no deadline and no refunds.
  Markets their first versions wrote show no progress.
- **PipeUp Launchpad**: its source is not published, so Aviary cannot read where a launch stands; its Launch tab says so and repeats what its metadata says of graduation, and its rows show no stage.
- **Sniper Tax Launch** has no curve: its published source shows each market is a pool from its launch, with a falling buy tax and no threshold or graduation, so it has no launch progress and no Launch tab.

## Stages

A launch is at one of five stages, each said in words and never by colour alone (`PIPESCOPE-239`):

| Stage | Pipeline UBC | A curve that sells out |
|---|---|---|
| Not open yet | a curve of an existing token waiting for its supply | never |
| On its curve | raising its threshold, before any deadline | selling its tokens |
| Threshold reached | complete, within its 3 days to graduate | never: it graduates at the same trade |
| Graduated | graduated into a new market | sold out, now a pool in its own market |
| Refunding | past its deadline, or past its 3 days to graduate, or refunding since the first redemption | never |

Progress describes and never recommends: no urging and no ranking of launches (`PIPESCOPE-66`, `PIPESCOPE-71`).

## On the market page

A curve market's page has a Launch tab, the first after Trades, and its head carries the stage beside the strategy's chips, with a link to the tab (`PIPESCOPE-239`):

- The stage and a sentence on what happens next.
- How far the curve has gone, as a hairline bar filled in the page's ink and as figures: raised of the threshold, or sold of the curve's tokens, with the raise.
- The deadline and the time left, counting down on the page's clock; once complete, when graduation closes.
- The stages in order, each with when it was reached or "not yet": on the curve, threshold reached, graduated and trading in its new market for UBC; on the curve, sold out and a pool in this market, and trading as a pool for a curve that sells out; a refunding launch's path ends in its refund.
- A graduated UBC launch links the market it graduated into.
- A refunding UBC launch shows its rate per token, said as fixed by the first redemption or as what a redemption would fix now, what has been redeemed, and how to claim: a holder calls the curve program's `redeem`; Aviary offers no form for it, since Pipeline UBC publishes no metadata to build one from (`PIPESCOPE-240`).
- The slot the indexer read the curve at, and the source Aviary reads it from, which can fall out of date when the program is upgraded.

The page reads the launch again every 10 seconds while it is shown and the launch can still change (`LAUNCH_REFRESH_MS`, `PIPESCOPE-236`), so a launch that graduates or starts refunding moves there, its new market linked, without a reload; the head's chip and the tab share the one read.
It stops once the launch has graduated and its new market has traded, refunds at a fixed rate, or cannot be read from a layout that will not change, since every read counts against the reader's own limit (`PIPESCOPE-90`).
A curve of an existing token not funded yet knows its deadline only as a span from when it opens, and says so.

## In the feed

Each row of a launch Aviary reads carries its stage beside the market's address: on its curve as a short bar and its share, every other stage as its word, with the whole sentence in its tip (`PIPESCOPE-239`).
The feed's filters gain Launch, which keeps launches near graduation, graduated or refunding (`PIPESCOPE-234`): in the address as `launch=near|graduated|refunding`, like the other filters (`PIPESCOPE-119`), and in `GET /v1/markets` as `launch=`, filtered in SQL so every page and every count agrees.
A stage turns with the clock as well as with events, so while the launch filter is on the feed reads its first page again every minute while it is shown (`LAUNCH_FILTER_RESYNC_MS`), and never keeps a launch the filter no longer would.
Near graduation is a curve on its curve at 80% or further of what completes it, or one at its threshold waiting to graduate (`LAUNCHES.nearGraduationPpm` in `apps/terminal-api/src/config.ts`, `PIPESCOPE-235`).

## Rules it keeps

- Devnet only; no keys held: Aviary never sends `graduate` or `redeem`; `tests/terminal-e2e/demo/ubc-launch.ts` plays the launcher, a buyer and a keeper on devnet with a demo key.
- Third-party curves are Aviary's reading of their source and can fall out of date when they upgrade, as the strategy cards say.
