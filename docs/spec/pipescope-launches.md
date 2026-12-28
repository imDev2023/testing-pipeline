# Curve launches in Aviary

How Aviary shows where a curve launch stands, on its market's page and in the feed ([#274](https://github.com/imDev2023/testing-pipeline/issues/274)).
Curve launches are how many tokens reach Pipeline: Pipeline UBC, the launch curve and its relatives, PipeUp Launchpad, Sniper Tax Launch.
Everything here is a default MetalLegBob may change; each decision is one block in [`docs/decisions.md`](../decisions.md), `PIPESCOPE-234` to `PIPESCOPE-240`, and for the curve's shape `PIPESCOPE-266` to `PIPESCOPE-269`, for a cancelled launch `PIPESCOPE-344`, and for a stranded launch `PIPESCOPE-346`.

## Where the figures come from

A curve strategy's market state is its curve account, which Aviary's indexer already reads after every event that touches a market, together with the market's vaults at one slot (`docs/spec/pipescope-architecture.md`, Indexer, "Market accounts").
A launch's progress is read from those same bytes, at that slot, with no read of its own, as Aviary reads everything else ([ADR 0003](../adr/0003-pipescope-indexes-pipeline-itself.md); `PIPESCOPE-237`):

- `packages/terminal-indexer/src/launches.ts` reads a curve from its bytes: one reader per strategy program, each Aviary's reading of the strategy's published source at a named commit, checked against the account's discriminator and exact size, so a curve another version wrote reads as unreadable, never as a guess; where a program has had two layouts, each is checked against its own, and a curve of the one its current version refuses reads as stranded.
- The indexer keeps what the feed filters on in `market_launches` (`packages/terminal-db/src/schema.ts`): the shape, the status the account records, whether it is stranded, how far the curve has gone in parts per million, from when it refunds if nothing changes on chain first, and the market it graduated into.
  The markets indexed before the table existed are filled in from their kept states once per indexer instance (`fillLaunches`).
- `GET /v1/markets/{market}/launch` answers a launch's figures from the kept state, its quote vault at the same slot, and the first trade Aviary indexed in the market it became (`apps/terminal-api/src/launches.ts`); a market of a strategy that is no curve answers 404.
- A launch's stage is worked out at the API's clock, so a deadline or a closed graduation window shows at once, though the curve's account says so only at the first redemption (`stageOf` in code, `launchAt` in SQL).
- Pipeline's hosted devnet API's `graduation` object is a parity check in tests only (`packages/terminal-indexer/test/launches.test.ts` on recorded accounts, `tests/devnet/src/launch-parity.test.ts` on devnet).

## Which curves Aviary reads

`PIPESCOPE-238`:

- **Pipeline UBC**, version 1.5 (`pipeline-ubc` at `9182bd2`, on devnet since 27 Dec 2026 in slot 537,795,951): its raise against its graduation threshold, its optional deadline, its completion and the 3 days to graduate, the market it graduated into, while it refunds, its rate per token and what has been redeemed, and whether it was cancelled before it opened.
  Its curve account starts with a 9-byte prefix, `sha256("account:CurveV1_5")[..8]` then the layout's version, 1, and holds every field of 1.4's one byte later ([#471](https://github.com/imDev2023/testing-pipeline/issues/471)).
  1.5 refuses the curves of the layout version 1.2 (`1b566a5`) wrote and 1.3 (`ec69344`) and 1.4 (`aa953c9`) kept, 1.4 adding one status, cancelled: Aviary still reads them, from that layout, and says they are stranded (`PIPESCOPE-346`).
  Curves written before its upgrade of 25 Nov 2026 have another layout and show no progress.
- **The launch curve** (Pipeline's pull request 2, `f143081`), **the perp-backed curve** (`2ceae74`, the launch curve's fields and then its treasury's) and **the gacha curve** (`da71491`): curves that sell a fixed number of tokens and become a constant-product pool in their own market at the buy that takes the last one.
  Their progress is the share of the curve's tokens sold; they have no deadline and no refunds.
  Markets their first versions wrote show no progress.
- **PipeUp Launchpad**: its source is not published, so Aviary cannot read where a launch stands; its Launch tab says so and repeats what its metadata says of graduation, and its rows show no stage.
- **Sniper Tax Launch** has no curve: its published source shows each market is a pool from its launch, with a falling buy tax and no threshold or graduation, so it has no launch progress and no Launch tab.

## Stages

A launch is at one of six stages, each said in words and never by colour alone (`PIPESCOPE-239`):

| Stage | Pipeline UBC | A curve that sells out |
|---|---|---|
| Not open yet | a curve of an existing token waiting for its supply | never |
| On its curve | raising its threshold, before any deadline | selling its tokens |
| Threshold reached | complete, within its 3 days to graduate | never: it graduates at the same trade |
| Graduated | graduated into a new market | sold out, now a pool in its own market |
| Refunding | past its deadline, or past its 3 days to graduate, or refunding since the first redemption | never |
| Cancelled | an existing token's launch that its leftover recipient, the wallet its creator named, cancelled before it opened (since UBC 1.4) | never |

A cancelled launch is closed for good ([#457](https://github.com/imDev2023/testing-pipeline/issues/457); `PIPESCOPE-344`): it raised nothing, sold nothing and refunds nothing, so Aviary shows it as cancelled and offers nothing on it.
Its Launch tab says so with no progress, curve, deadline, stages or refund; its market page has a panel saying it cannot be traded in the trade box's place; the feed's launch filter keeps it under none of its options; and its Telegram card has no trade button and says why.

A stranded launch is one whose program no longer reads its curve, left behind by an upgrade ([#471](https://github.com/imDev2023/testing-pipeline/issues/471); `PIPESCOPE-346`; GLOSSARY.md, Stranded market): since Pipeline UBC 1.5, every curve of 1.4's layout.
It can no longer be bought, sold, graduated or redeemed, so it stays at the stage its account last recorded and never comes to refund, though one already refunding keeps what its account records of the refund.
Its row's chip and its Launch tab say "Stranded" in place of the stage, with why, unless it graduated, whose new market trades on its own and which says so beside its stage, or was cancelled, which it stays.
Its Launch tab keeps its figures as last recorded, with no deadline, stages, example buys or rate a redemption would fix, and says nobody can redeem any more; its market page has a panel saying it cannot be traded in the trade box's place, whatever Canary has seen yet; the feed's near graduation and refunding filters leave it out, and its graduated filter keeps it; and its Telegram card has no trade button and says why.

Progress describes and never recommends: no urging and no ranking of launches (`PIPESCOPE-66`, `PIPESCOPE-71`).

## On the market page

A curve market's page has a Launch tab, the first after Trades, and its head carries the stage beside the strategy's chips, with a link to the tab (`PIPESCOPE-239`):

- The stage and a sentence on what happens next.
- How far the curve has gone, as a hairline bar filled in the page's ink and as figures: raised of the threshold, or sold of the curve's tokens, with the raise.
- The deadline and the time left, counting down on the page's clock; once complete, when graduation closes.
- The stages in order, each with when it was reached or "not yet": on the curve, threshold reached, graduated and trading in its new market for UBC; on the curve, sold out and a pool in this market, and trading as a pool for a curve that sells out; a refunding launch's path ends in its refund.
- A graduated UBC launch links the market it graduated into.
- A refunding UBC launch shows its rate per token, said as fixed by the first redemption or as what a redemption would fix now, what has been redeemed, and how to claim: a holder calls the curve program's `redeem`; Aviary offers no form for it, since Pipeline UBC publishes no metadata to build one from (`PIPESCOPE-240`).
  Before the first redemption, what it would fix depends on how the refund opened, as UBC's `redeem` has worked it out since 1.4: past a deadline, the quote raised, since any gift in the vault goes to the curve's fee recipient and, since 1.5, its launch fees stay in the curve for good; past the 3 days to graduate, the whole quote vault less the creator's unclaimed fees, launch fees and gifts in it.
  A stranded curve has no such rate, since nothing can redeem it.
  A gift to the vault is counted from the next transaction that touches the curve, since a plain token transfer does not make the indexer read it again.
- The slot the indexer read the curve at, and the source Aviary reads it from, which can fall out of date when the program is upgraded.
  For Pipeline UBC that source is the version devnet runs, 1.5 (`9182bd2`), and for a stranded curve 1.4 (`aa953c9`), the last version that read it (`PIPESCOPE-335`).

The page reads the launch again every 10 seconds while it is shown and the launch can still change (`LAUNCH_REFRESH_MS`, `PIPESCOPE-236`), so a launch that graduates or starts refunding moves there, its new market linked, without a reload; the head's chip and the tab share the one read.
It stops once the launch has graduated and its new market has traded, refunds at a fixed rate, was cancelled, is stranded, or cannot be read from a layout that will not change, since every read counts against the reader's own limit (`PIPESCOPE-90`).
A curve of an existing token not funded yet knows its deadline only as a span from when it opens, and says so.

## The curve's shape

The Launch tab draws the curve of every launch Aviary reads, under its progress, so a trader sees where the curve stands before buying ([#305](https://github.com/imDev2023/testing-pipeline/issues/305); `PIPESCOPE-266`):

- Price against tokens sold, the price on a log scale since a launch curve rises ten thousand times, from the curve account's own figures at the slot the indexer read it, with no read of its own: its virtual reserves, the quote it holds, its tokens for sale and the tokens it seeds its pool with at graduation (`curve` in `GET /v1/markets/{market}/launch`, read by `packages/terminal-indexer/src/launches.ts`).
- Every readable curve is a constant-product curve over virtual reserves: it prices as if it held its virtual quote and the quote it raised, and its tokens left to sell plus a virtual token reserve, and its price at each point is quote over tokens on that invariant.
  Pipeline UBC's virtual reserves are `virtual_quote` and `virtual_tokens`; a curve that sells out keeps `virtual_quote` and `virtual_token` beside `curve_supply`.
- The line is drawn on the invariant the curve holds now, so the current point lies on it (`PIPESCOPE-267`).
  The gacha curve keeps its curve fee in its reserves, so every trade lifts its invariant a little: the tab says the prices ahead are drawn as the curve stands now and will end a little higher.
- Marked on the line, each with its price: where it opened (its first token's price, from the account's own starting reserves), where it stands now (the price of its next token before fees), and graduation (the price of its last curve token, at which its pool opens).
  A curve not open yet stands at its start; one at its threshold, graduated or refunding stands where it stopped; a curve that sold out shows its pool's price now beside the line, since it no longer trades on it.
- The marks are told apart by shape as well as fill, and a key under the chart names each with its price.
- Under the chart, in plain words: how many times the price rises from the first token to graduation, the tokens held back to seed the pool at graduation (the quote that joins them depends on each strategy's rewards and fees, so it is not said), and what a buy of a few example sizes would move the price to, with the quote that buys every token left.
  The example sizes are 1%, 10% and 50% of the curve's whole raise, each rounded down to 1, 2 or 5 of a power of ten, said as quote that reaches the curve after every fee, and each below what completes the curve (`LAUNCH_CURVE_EXAMPLE_SHARES` in `apps/terminal-web/src/config.ts`, `PIPESCOPE-268`).
  A curve that no longer trades on its line (at its threshold, graduated, refunding) shows no example buys.
- It is a picture, never a quote: the trade box's quote stays the router's, and the tab says so.
- The math is one module, `apps/terminal-api/src/launchCurve.ts` (`terminal-api/launch-curve`), whose unit tests run on curves read on devnet with the router's quotes recorded beside them.
- The chart is the market page's: its ink, hairlines and type in both themes, and it fits a 360 px phone without scrolling sideways.
- A curve whose figures Aviary cannot read (PipeUp, or an account an earlier version wrote) says so, with no chart.

The price now is the curve's next token before fees, which the market's head does not show: the head's price is what its last trade paid on average.
The drawn price now is checked on devnet against the router's own price for the market, the geometric mean of the prices of a small buy and of selling those tokens back, as Aviary's `GET /v1/quote` gives them, which cancels the strategy's own fees on the way in and out; the two agree to four significant figures, the precision every price is written to, within one in the fourth (`PIPESCOPE-269`; `tests/devnet/src/launch-curve.test.ts`).

## In the feed

Each row of a launch Aviary reads carries its stage beside the market's address: on its curve as a short bar and its share, saying what it is a share of ("0.0% raised" for a UBC launch, "23.8% sold" for a curve that sells out; [#401](https://github.com/imDev2023/testing-pipeline/issues/401), `PIPESCOPE-326`), every other stage as its word, with the whole sentence in its tip (`PIPESCOPE-239`).
The feed's filters gain Launch, which keeps launches near graduation, graduated or refunding (`PIPESCOPE-234`): in the address as `launch=near|graduated|refunding`, like the other filters (`PIPESCOPE-119`), and in `GET /v1/markets` as `launch=`, filtered in SQL so every page and every count agrees.
A stage turns with the clock as well as with events, so while the launch filter is on the feed reads its first page again every minute while it is shown (`LAUNCH_FILTER_RESYNC_MS`), and never keeps a launch the filter no longer would.
Near graduation is a curve on its curve at 80% or further of what completes it, or one at its threshold waiting to graduate (`LAUNCHES.nearGraduationPpm` in `apps/terminal-api/src/config.ts`, `PIPESCOPE-235`); a stranded launch is never near graduation or refunding.

## Rules it keeps

- Devnet only; no keys held: Aviary never sends `graduate` or `redeem`; `tests/terminal-e2e/demo/ubc-launch.ts` plays the launcher, a buyer and a keeper on devnet with a demo key.
- Third-party curves are Aviary's reading of their source and can fall out of date when they upgrade, as the strategy cards say.
