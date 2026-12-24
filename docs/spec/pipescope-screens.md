# Aviary: screens

Decided in [Pipescope screens](https://github.com/imDev2023/testing-pipeline/issues/16) on 2026-11-12, from a clickable prototype on real devnet data that the owner was given on 2026-11-10.
This file says what each page of [`pipescope.md`](pipescope.md) shows and how it behaves.
That file says what the first version is, and [`pipescope-architecture.md`](pipescope-architecture.md) says where the data comes from.
Pipeline was read at commit `5ad130d`.

## How the screens were decided

- The prototype is throwaway code on the branch [`prototype/pipescope-screens`](https://github.com/imDev2023/testing-pipeline/tree/prototype/pipescope-screens/prototype/pipescope-screens), which is never merged; its README says how to run it, what in it is real and what is faked.
  It was built before the names were settled, so it says Pipescope where the product says Aviary.
- It drew every page on a snapshot of devnet taken on 2026-11-10 (8 strategies, 61 markets, 131 swaps), with that day's Canary run on every market, the four approved explainer samples, live quotes from the strategies' own code and a real simulation of each swap.
- It was checked at 1440, 390 and 360 px wide, with no sideways scrolling.
- Three pages were drawn in more than one layout, and the session put six questions to the owner with a recommended answer for each: the feed's layout, the market page's layout, how the strategy page shows Canary results, what the amount typed in the trade box means, the look, and token images.
- The owner told the session to go ahead with its recommended answers, changing none and without reacting to the screens one by one.
- So every answer in this file is a default: the decision register, [`../decisions.md`](../decisions.md), holds them as `PIPESCOPE-65` to `PIPESCOPE-85`, and MetalLegBob or the owner may change any of them.
- The wording quoted below is the prototype's, and it is the starting copy.
  Where it names Aviary, the build takes the name from the web app's brand module ([`README.md`](README.md), Names).

## One place for every value

Every value below is a default that can change, and each lives in exactly one place.

- **The screens' config module**, `apps/terminal-web/src/config.ts`: every number and list that a page uses.
- **The theme stylesheet**, `apps/terminal-web/src/theme.css`, Aviary's design tokens: every colour and typeface, the type scale, the spacing scale, the corner radii and the shadows, as named tokens for the light theme and the dark theme ([The look](#the-look)).
  No component writes a colour, a typeface, a type size, a radius or a space of its own.
- **The brand module**, `apps/terminal-web/src/brand.ts`: the public name, the address, the fee label and the credit to Aviary's builder ([`pipescope-architecture.md`](pipescope-architecture.md), "`terminal-web`").
- **`terminal-api`**: the rule for which mint a pair is quoted in and the limits on token images, in its config module, and the fee rates, the fee mints and the Telegram handles, in its vars.
  The pages read these from the API and never repeat them.

| Value | Default | Where |
| --- | --- | --- |
| Default slippage | 1% | Screens' config module |
| Slippage choices one tap away | 0.5%, 1% and 3% | Screens' config module |
| Highest slippage the trader may type | 50% | Screens' config module |
| Pause after the last keystroke before a quote is asked | 350 ms | Screens' config module |
| SOL kept back when the trader uses their whole balance | 0.01 SOL | Screens' config module |
| Oldest a prepared swap may be when the trader signs, before it is built again | 45 s | Screens' config module |
| Log lines a failed simulation or a refused quote shows behind its disclosure | the last 12 | Screens' config module |
| Candle lengths on the chart | 1 m, 5 m, 15 m, 1 h, 4 h and 1 d | Screens' config module |
| Candle length a chart opens at | 15 m | Screens' config module |
| Room the chart gives each candle | 16 px | Screens' config module |
| Shortest gap between two reads of the forming candle while trades land | 1 s | Screens' config module |
| Longest wait before a dropped live room is joined again | 15 s | Screens' config module |
| Trades a market page shows before "Show earlier trades" | 20 ([#308](https://github.com/imDev2023/testing-pipeline/issues/308); 40 before) | Screens' config module (`MARKET_TRADES_SHOWN`) |
| Swaps a wallet page shows before "Show earlier swaps" | 40 | Screens' config module (`TRADES_SHOWN`) |
| Rows of the feed loaded at a time | 50 | Screens' config module |
| Feed filter, liquidity | at least 0.1, 1 or 10 SOL | Screens' config module |
| Feed filter, volume in 24 hours | at least 0.01, 0.1 or 1 SOL | Screens' config module |
| Feed filter, created | in the last hour, 24 hours or 7 days | Screens' config module |
| Feed sort orders | newest first by default; liquidity and volume on the SOL side, Canary's return and age | `terminal-api`'s config module (`MARKET_SORTS`) |
| A row's 24 hour price line | the closes of the last 24 hour candles, 6 significant digits | `terminal-api`'s config module (`PRICE_24H`) |
| A row's trust flag icons before "+N" | 4 | Screens' config module (`FEED_FLAG_ICONS`) |
| A feed row's token avatars | 28 px, the quote's dot 14 px, on #263's six grounds | Theme stylesheet |
| Pause after the last keystroke before a search runs | 220 ms | Screens' config module |
| Search results shown a group | 20 | Screens' config module |
| Search examples shown when nothing is typed | "Sniper", "7BctW" and "dream", each checked to find something on devnet | Screens' config module |
| Width at which the market page becomes one column | 1080 px | Theme stylesheet |
| Width at which tables become labelled blocks | 720 px | Theme stylesheet |
| Colours and typefaces | the tables under [Colour and theme](#colour-and-theme) | Theme stylesheet |
| Type scale, spacing scale, radii and shadows | the tables under [The look](#the-look) | Theme stylesheet |
| Quote mint order | wrapped SOL, then the cluster's USDC, then the later mint of the pair | `terminal-api`'s config module |
| Token images | PNG, JPEG or WebP, at most 1 MB, drawn 20 px square | `terminal-api`'s config module, and the theme stylesheet for the size |
| Public name, address, fee label | Aviary, `aviary.trade`, "Aviary fee" | Brand module |
| The credit at the top of every page | X handle `@Rare_Conviction`, linking to `https://x.com/Rare_Conviction` (`BUILT_BY`) | Brand module |
| Fee rates and fee mints shown | read from the API | [`pipescope-architecture.md`](pipescope-architecture.md), The integrator fee's configuration |
| Telegram bot and channel handles | read from the API, empty until they exist | [`pipescope-telegram.md`](pipescope-telegram.md), One place for every value |

The default slippage is the 1% of [`pipescope.md`](pipescope.md) (Trading); this table gives it its home in code.

## Who is speaking

A page of Aviary carries three kinds of text, and a reader has to tell them apart at a glance, because Aviary can vouch for only one of them.

- **What Aviary read or measured** is set plainly, in the sans-serif typeface: chain facts, Canary results and every sentence written by code.
- **What an AI wrote**, an explanation, is set in the serif typeface, a size larger, under its code-written label ([`pipescope-explainer.md`](pipescope-explainer.md), Presentation).
- **What an author wrote** is set in purple italic and always as plain text: a strategy's name and description, the labels of its forms, and a token's symbol and name.
  An author's name always has the short address beside it.
- An author's label is never set plainly.
  The identifiers a form carries (the name of an instruction, an argument or an account) are shown as code beside the label.
- Nothing of Aviary's own is ever set in purple italic or in the serif.
- No page carries a legend of the three styles: the footer showed one, a line in each style saying whose words it marks, until the owner removed it in [#295](https://github.com/imDev2023/testing-pipeline/issues/295) (2026-12-01); an explanation keeps its code-written label, and an author's words their short address.

## How much a page says

Added by [Aviary: fewer words on every page](https://github.com/imDev2023/testing-pipeline/issues/308) on 2026-12-10, after the newcomer test of #264 found the site "polished, but text-heavy" (`PIPESCOPE-320`).

- **What a page keeps in view** is what a trader needs at that point: the figure or the action first, then only what the figure does not already say.
  An explanation of how something works moves one click away (a disclosure, a tip) or into the guide's words; a sentence that repeats a figure on the same page, or another sentence on it, is dropped.
- **What never goes**: facts, refusals and Canary's sentences keep their meaning, and the safety statements stay in view where they stood: devnet only, Aviary never holds your keys, every swap simulated before you sign, and Canary detects but cannot prove a market safe.
- **How it is measured**: `node scripts/count-words.ts <web URL>` in `tests/terminal-e2e` counts the words visible on each page at 1440 px in the light theme (a word is a token with a letter in it; closed menus count only their chosen option, and text kept for screen readers only is left out), and the words outside tables, whose rows are data that grows with the market; `--compare` prints a run beside an earlier one.
  The aim was a third fewer words on home, the feed, a market page and a strategy page; the before and after counts are on the ticket.
- **What moved where** in #308:
  - the welcome says what Aviary does in two sentences under its heading, which already names Pipeline, and its safety facts and the note for MetalLegBob in fewer words;
  - the feed's head drops "so every one is listed here", which the line under the filters says;
  - a market page's chart note is one line, and what a trade's price is, against a quote, is a word in the guide ("A trade's price", `PIPESCOPE-323`); the note under Trades, the trade box's closing line and the 7-day trading line in Canary's card are shorter; the page shows 20 trades before "Show earlier trades" (`PIPESCOPE-322`);
  - a strategy page's Canary lines open to what each check does, and its opening sentence leaves the ordinary trade's return and what Canary cannot promise to the side card, which says them on the same page (`PIPESCOPE-321`); the If an authority acts part, the program's facts, the empty explanation, the version history and the card's line on whose words it holds say the same in fewer words;
  - Create market's, Keeper's and Fees' leads are shorter.
- **As #308's newcomer test found it** (on the local run, 2026-12-10): beside the upgrade notice, Canary's card, its checks and a strategy's side card no longer say again that tests are pending, only "Canary has not run this new version's markets yet."; a sentence every 7-day trading fact shares ("too few to read a pattern from") is said once above the facts; the program's facts say "Not verified: no build of its source matched" as the stat strip does (`PIPESCOPE-261`); the keeper page's "No heartbeat" says "Aviary cannot tell whether the runner is running." and no longer why its database sleeps; the welcome names the facts its explainer writes from and heads its bar "What Canary's latest run found"; and a tip's trigger is as wide as what it holds, which ran 4 px past its hover border at desktop widths, the end-to-end shell now checking that none does.

## Colour and theme

Since [Aviary: a premium finance redesign](https://github.com/imDev2023/testing-pipeline/issues/261) (2026-11-29), the palette is Midnight and Canary, chosen by the owner from three mock-ups (`PIPESCOPE-67`).

- The pages are drawn on a navy-black ground in the dark theme and a cool porcelain paper in the light one, with one accent, canary yellow.
- Canary yellow is the brand's colour and Canary's: the mark and the devnet tag in the header, Canary's mark beside the heading of its results, the notice in the trade box when the exit test saw a buyer who could not sell back, the one filled button of a panel or a page (the header's Connect wallet, the welcome's first step and the empty state's first way among them), the faint light behind the home page's hero, and the keyboard's focus ring in the dark theme.
- Gain, loss and warning have colours of their own, green, red and amber, and each is always drawn with a shape or a word beside it, so none is told by colour alone: a Canary outcome is its word and shape on a chip in its colour ([Canary outcomes](#canary-outcomes)), and the market page's price changes, buys and sells and candles take the gain and loss colours as that page is redesigned ([#261](https://github.com/imDev2023/testing-pipeline/issues/261)'s follow-ups).
- Purple appears only on an author's words.
- There is no overall score and no safe or unsafe badge anywhere ([`pipescope.md`](pipescope.md), Facts and Canary results).
- There is a light theme and a dark theme.
  The page follows the device's setting, and a control in the footer lets the reader choose light, dark or the device's.
- The dark theme is the one the redesign was drawn in; the light theme uses the same tokens with its own values, chosen for it and not flipped by rule.

| Token | Light | Dark | Used for |
| --- | --- | --- | --- |
| `--paper` | `#F4F6F9` | `#0A0F1A` | the page |
| `--sheet` | `#FFFFFF` | `#0F1624` | cards and panels, and the inside of a hollow candle |
| `--wash` | `#E9EDF3` | `#18223A` | code, pressed controls and a card's inset fields |
| `--raised` | `#F7F8FB` | `#141D2E` | a field or a row set into a card |
| `--ink` | `#0B1220` | `#EEF2F8` | text, outcome shapes and candles |
| `--ink2` | `#45526A` | `#A8B3C6` | secondary text |
| `--ink3` | `#556179` | `#8A97AD` | notes |
| `--rule` | `#E2E7EE` | `#1D2738` | hairlines |
| `--rule2` | `#CDD5E0` | `#2A3850` | underlines at rest, and dividers inside controls |
| `--control-edge` | `#6F7C92` | `#5F7392` | the border of a field, a menu or a button |
| `--hover` | `#EEF1F6` | `#141D2E` | what a control or a row is filled with under the pointer |
| `--focus` | `#0B1220` | `#FFD60A` | the keyboard's focus ring |
| `--halo` | `#D5DCE6` | `#263553` | the ring round a radio or a box under the pointer |
| `--canary`, `--accent` | `#FFD60A` | `#FFD60A` | the accent: the brand's mark, Canary's mark, the trade-box notice, a panel's one filled button |
| `--on-canary`, `--on-accent` | `#0B1220` | `#0B1220` | text on canary yellow |
| `--accent-text` | `#6B5000` | `#FFD60A` | the accent as words, as the header's devnet tag |
| `--gain` | `#076B44` | `#34D399` | a gain, a pass |
| `--loss` | `#B8282E` | `#FF7A7A` | a loss, a fail |
| `--warn` | `#8F4A00` | `#FFAD5C` | a warning |
| `--author` | `#7A2B8C` | `#DDA9EC` | an author's words |

Each of `--accent`, `--gain`, `--loss` and `--warn` has a translucent `-soft` value, the ground of its chip, on which its words still meet 4.5:1.

| Typeface | Used for |
| --- | --- |
| Archivo, the variable font with its width and weight axes | everything Aviary says: 14 px on a 1.5 line, with tabular figures so columns of numbers line up; set wide for headings and for the figure that leads a stat or a card |
| JetBrains Mono | an identifier shown as code: an address, a hash, an error's name |
| Literata | AI-written text: 16 px on a 1.6 line |

- Headings are Archivo, wider and heavier than the text, in sentence case (`PIPESCOPE-212`).
- Every typeface is served from Aviary's own origin, so a page view calls no font service.
- No text moves when the fonts arrive (`PIPESCOPE-336`, since #424).
  Every page preloads all four font files (Archivo upright and italic, Literata and JetBrains Mono) from its head, and each typeface is declared with `font-display: optional`.
  A page is drawn in Aviary's fonts from its first paint, or, when a font has not arrived within the browser's short block period (on a slow first visit), in that font's fallback for the rest of the page view; the font is in the cache for the next page.
  The browser keeps the font files, with every other built file under `/_next/static`, for a year without asking the server again (`PIPESCOPE-342`, since #440), so the next page takes them from the cache within the block period.
  Archivo's fallback is Arial and Literata's is Times New Roman, each sized to the font's own metrics so a page drawn in them looks close to the real thing; JetBrains Mono falls back to the device's monospace.
  The files are declared in one place, `apps/terminal-web/src/typefaces.ts`, whose variables `theme.css`'s font tokens name (`PIPESCOPE-103`).
  The end-to-end check `tests/terminal-e2e/src/font-arrival.spec.ts` watches the home page, a market page and a strategy page from their first paint, at every width and in both themes, on a first visit, a second, and a first whose fonts arrive late.

## The look

Settled in [Aviary: a presentable look for MetalLegBob's group](https://github.com/imDev2023/testing-pipeline/issues/232) on 2026-11-28 (`PIPESCOPE-177` to `PIPESCOPE-181`), within the rules of [Colour and theme](#colour-and-theme), which it keeps.

- **One mark, quiet pages.** The places the type is set large are a page's title, Archivo at 122% width and weight 720, drawn slightly tight, the home page's hero line, the same face at 44 px (30 px on a phone), and the figure that leads a stat or a card, Archivo at 114%; the name in the header is Archivo at its widest (125%) and weight 780, beside Aviary's mark, a canary on a canary-yellow tile (`PIPESCOPE-213`).
  Everything else stays at the text's size or a step from it, so the pages read as an instrument, not a poster.
- **Type scale.** Every size is a token, in steps of about 1.2 from the text, as The Elements of Typographic Style's scale runs:

| Token | Size | Used for |
| --- | --- | --- |
| `--type-xs` | 12 px | axis labels, flags, a table's small print |
| `--type-s` | 13 px | notes and captions |
| `--type-m` | the text's size: 14 px, 15 px at 720 px and narrower | the text |
| `--type-l` | 16 px | a panel's title |
| `--type-xl` | 18 px | a section's heading on a page |
| `--type-2xl` | 24 px | a stat's figure, the home page's section headings |
| `--type-figure` | 26 px | the figure that leads a panel, as a market's price |
| `--type-3xl` | 28 px | a page's title, a live number beside the hero |
| `--type-hero` | 44 px, 30 px at 720 px and narrower | the home page's hero line |

- **Spacing scale.** Every margin, padding and gap is a token on a 4 px grid (`--space-1` 4 px to `--space-16` 64 px), with a 2 px and a 6 px step for the inside of small things.
  A panel's inside is 20 px at the top and 24 px elsewhere, 16 px on a phone.
- **Corners and depth.** Radii are 6 px for code, chips and flags, 10 px for controls and 14 px for cards and panels, one radius for each role (#261).
  A card lifts off the paper by its hairline and a soft shadow (`--shadow-card`); what floats over the page (the search results, the wallet's menu) casts a deep one (`--shadow-float`).
- **Contrast.** Every piece of text meets WCAG AA in both themes, 4.5:1 or 3:1 for large text, on whatever it is set on; a field's, a menu's or a button's edge and the focus ring are at 3:1 or more on every surface.
  The e2e suite checks every page element by element, and the web app's tests check the tokens themselves.
- **Controls.** Every link, button, field, menu, disclosure and radio shows a hover state and a keyboard focus ring.
  A button is edged, fills under the pointer and presses into the wash; a panel's one filled button (`apps/terminal-web/src/components/Button.module.css`), the welcome's first step and the header's Connect wallet are canary yellow with navy text, a step brighter under the pointer; a menu wears one chevron drawn in the text's colour.
  Every piece of text stays at AA while its control is hovered or focused, and the e2e suite checks that too.
- **Tables.** While a table is rows and columns, a cell breaks only between words, so a figure, an age or a short address is never split across lines; a listing whose columns do not all fit scrolls sideways inside its own frame, never the page; below 1280 px a listing's cells sit closer together, so the feed's columns fit from about 1150 px; and values drawn one a line keep a space between them in the text a screen reader reads.
  The e2e suite fails on any word broken inside a table's cell, at 1440 and 1280 px.
- **The card system** (`PIPESCOPE-222`, #264): every page is a head (its title, a lead at a reading measure, anything at its right) over cards on one grid, each card at least 340 px wide and as many to a row as fit, a wide one across the row, 20 px between them all; a card's head is its title, a count after it and a time, a note or a button at its right, over a hairline from edge to edge, and a table in a card meets its edges; key figures sit in a stat strip, short facts in chips (plain, in the accent, or in a tone beside its word), and a strategy is marked by a tile of two letters from its name, in the accent for Aviary's own.
- **Loading, failure and nothing there.** Each is drawn once (`apps/terminal-web/src/components/State.tsx`) and used by every panel and page: loading is its sentence beside a quiet beat over faint lines holding the place of what will come; a failure is its sentence on the paper with an ink bar down its edge and a "Try again" button; nothing there is its sentence in a dashed frame.

## Canary outcomes

- An outcome is its word (pass, warn, fail, not run or noted, as [`pipescope-canary.md`](pipescope-canary.md) defines them) beside one of five small shapes, both in the outcome's colour on a chip of its soft colour (`PIPESCOPE-66`): a fail in the loss colour, a warn in the warning colour, a pass in the gain colour, and not run and noted in the secondary ink.
- The shapes get heavier the more a trader needs to look:

| Outcome | Shape |
| --- | --- |
| fail | a solid disc |
| warn | a ring with its lower half filled |
| pass | a ring |
| not run | a dashed ring |
| noted | a short dash |

- The shape is never shown without the word, and the colour never without both.
- A market's results are never added up: no count of passes, no score and no badge.
  The strategy page counts markets for one check ("fail, 6 of 8"), which says how widely one finding holds and is not a score of the strategy.
  Pipeline's own conformance report keeps the counts its checker prints, because that line is the checker's report and not ours.
- Every result carries the sentence that code wrote for it, its numbers, and a last line naming the check, the run's date and slot and the strategy version: "Check `exit_sizes`: buys each size and sells everything bought in the same slot. Run on 10 Nov 2026, 04:54 UTC at slot 520,629,097, on the strategy version deployed in slot 520,151,724."
- A result that was refused shows who refused it, the error's name, number and message, and the stage it was raised at.
- A sentence code wrote names each address in it as every page does: a mint of the market by its name and short address, any other address short, with the whole on hover; it writes amounts as every page does; and another tool's own words (`pipeline-check`'s message) are quoted beside it, set as code, never inside it (`CANARY-51`, [#244](https://github.com/imDev2023/testing-pipeline/issues/244)).
  A range of returns whose two ends are written alike reads as one value, never "97.3% to 97.3%".
- A Canary return is written to one decimal place rounded down, on every page as in Canary's own sentences, so the two never disagree and no return reads more than it measured: 949,999 millionths is "94.9%", never the pass band's "95.0%" (`PIPESCOPE-203`).
- The sentences are written once, by code in `terminal-api`, and served with the result, so the page, the trade box and the Telegram bot show the same words.
- As built (`PIPESCOPE-148`): the checks' fixed order on the pages, and each check's plain name, are the prototype's: Reading the market (`readable`), Buy, then sell straight back (`exit_sizes`), What a round trip costs (`cost`), Buy, wait, then sell (`exit_hold`), Fresh wallets and insiders (`exit_wallets`), Selling tokens someone sent you (`exit_transferred`), Five buyers leaving in turn (`exit_queue`), Arriving later (`exit_late`), The clock set back to launch (`exit_launch_clock`), Token authorities acting (`token_authorities`), Supply held outside the pool (`outside_supply`, added after the prototype), Quote against swap (`quote_matches_swap`), Calling the strategy without the router (`direct_call`), Telling a test from a real trade (`transaction_accounts`), Transfer hook (`contained_mint`), Pipeline's own conformance check (`conformance`) and Instructions beyond Pipeline's own (`custom_instructions`).
  They live in one list in `terminal-api` (`canaryView.ts`), which serves each result with its name and in that order.
- As built: a result that runs one round trip a step is served with its steps, each size, wait, wallet or buyer with what came back or "could not sell back", which the page draws as a row with its bar in ink; every refused step a record names is served as who refused it, the program, the error's name, number and message, the stage and where Anchor says it was raised.

## On every page

- **Header**: above the bar, a slim band with the credit "Built by @Rare_Conviction", a link to the X profile of Aviary's builder that opens in a new tab with `rel="noopener"`, at the end of the line where it never crowds the links or the wallet button ([#295](https://github.com/imDev2023/testing-pipeline/issues/295), [`PIPESCOPE-265`](../decisions.md#pipescope-265-the-credit-to-aviarys-builder)); then the name, a "devnet" tag, links to Feed, Create market, Wallet and Guide (Guide added in [#233](https://github.com/imDev2023/testing-pipeline/issues/233), [Welcome and guide](#welcome-and-guide)), the search box, and the wallet button, which reads "Connect wallet" or the connected wallet's short address.
- **Footer**: the line "Devnet only. Aviary never holds your keys: every transaction is signed in your own wallet, after a simulation you see first."; links to Fees, Devnet help, the keeper page and, since [#276](https://github.com/imDev2023/testing-pipeline/issues/276), the public API page ([Public API page](#public-api-page)) and, since [#339](https://github.com/imDev2023/testing-pipeline/issues/339), "Single-use AMMs", the offering page ([`single-use-amm.md`](single-use-amm.md#in-aviary), `SINGLE-13`); the theme control; and the official Telegram bot and channel once they exist ([Arriving from Telegram](#arriving-from-telegram)).
- **Addresses** are shown short, as the first four and the last four characters ("6efY...dnYp"), with the whole address on hover, a Copy control wherever an address is the subject of the page, and a link to a block explorer.
- **Amounts** are in tokens, never dollars, to four significant figures, with "M" and "B" for millions and billions.
- **Prices** below 0.0001 are written with the count of zeros as a subscript, as "0.0₇2307" for 0.00000002307, on the chart's axis and everywhere else, so one page never mixes two notations.
  Every price keeps four significant figures, trailing zeros included, so prices side by side are written to one precision: "0.0₅9110" beside "0.0₅9084", never "0.0₅911" ([#289](https://github.com/imDev2023/testing-pipeline/issues/289), [`PIPESCOPE-258`](../decisions.md#pipescope-258-one-precision-for-every-price)).
  Since [#245](https://github.com/imDev2023/testing-pipeline/issues/245) (`PIPESCOPE-197`), each one shown as text carries its full form on hover, and a market's latest price, where a newcomer first meets the notation, has a line under it while it is written this way: "That is 0.00000002307: the small 7 counts the zeros after the decimal point."
- **Dates** are in UTC, as "10 Nov 2026, 04:54 UTC".
  Lists show an age ("2d ago") with the date on hover.
- **Loading**: each panel loads on its own under its heading, so a slow panel never blanks the page.
- **Failure**: a panel that cannot load says what could not be loaded and offers to try again.
  An error from a strategy or the chain is shown decoded, with the raw error beneath it.
- **Nothing there**: an address that is no market or strategy gets a page saying so, with the address, and links to the feed and to search.
- **Stale figures**: since [#283](https://github.com/imDev2023/testing-pipeline/issues/283) (`PIPESCOPE-250`), when the API answers from its last good copy because its database cannot answer, the home page's numbers and its feed, a market's head and a strategy's head say so under what they show: "Aviary cannot read its database right now. These figures are from 30 Nov 2026, 21:05 UTC, when it last could.", in the failure's frame with a quieter edge, and the live numbers' dot is no longer green.
  When the home page's live numbers cannot be read at all, their heading reads "Pipeline devnet", without "Live", over the failure, and the dot is the same quiet grey ([#401](https://github.com/imDev2023/testing-pipeline/issues/401), `PIPESCOPE-325`): the dot is green, and the heading says "Live", only while the numbers are.
- **Keyboard and motion**: every control is reachable by keyboard with a visible focus ring, and nothing moves for a reader who has asked for reduced motion.

## Feed

The feed is one table of markets, newest first, with strategies on a second tab.

- **Above it**, since [#233](https://github.com/imDev2023/testing-pipeline/issues/233), the welcome ([Welcome and guide](#welcome-and-guide)), which carries the page's heading, so "New on Pipeline" is the feed's own heading beneath it.
- **Head**: "New on Pipeline", how many markets on how many strategies in the order listed, and "Anyone can register a strategy; Pipeline vets none." ([#308](https://github.com/imDev2023/testing-pipeline/issues/308): that every one is listed is said by the line under the filters).
- **Tabs**: Markets and Strategies, each with its count.
- **A market's row**, one line on wide screens since [#262](https://github.com/imDev2023/testing-pipeline/issues/262), in the columns of the mock-up the owner approved for [#261](https://github.com/imDev2023/testing-pipeline/issues/261) ([`PIPESCOPE-230`](../decisions.md#pipescope-230-a-feed-rows-columns)), numbers right-aligned in tabular figures:
  - the pair, base first then quote ([Price direction](#price-direction)), beside its tokens' avatars, with the market's short address beneath it ([Token avatars on the feed](#token-avatars-on-the-feed));
  - its strategy, by name over its short address, a name Aviary gives marked "named by Aviary" beside the address, with "Metadata unavailable: Aviary names it from a published source." in its tip on hover, on focus and on a tap ([#401](https://github.com/imDev2023/testing-pipeline/issues/401), `PIPESCOPE-326`), or by short address over "Metadata unavailable";
  - liquidity on the quote side, what that vault holds with its token named; every vault, in the pair's order with a Counterflow market's BEAR saying "none held: the pool mints it for each buy and burns it on each sale" where it stands, is in the market page's facts ([#250](https://github.com/imDev2023/testing-pipeline/issues/250), [`PIPESCOPE-207`](../decisions.md#pipescope-207-a-rows-liquidity-says-which-token-each-amount-is));
  - volume in the last 24 hours in the quote mint, with the number of trades beneath it; on a market of three or four mints the count takes every trade, and the volume those with the quote mint on one side, since no other trade has an amount of it (`PIPESCOPE-106`);
  - the last 24 hours' price as a line of its hourly prices beside its change, in the gain colour when it rose and the loss colour when it fell, or a dotted line and no change when it was not traded in those hours ([`PIPESCOPE-231`](../decisions.md#pipescope-231-a-markets-24-hour-price-line-and-change));
    since [#401](https://github.com/imDev2023/testing-pipeline/issues/401) (`PIPESCOPE-327`), every line starts at the price its change is measured from, the price carried into the 24 hours or a later first trade's, at the start of the first hour with a close, so a move inside one hour shows as a stroke, never as a level dash; a market first traded inside the 24 hours says under its change how many hours the line covers ("over 8 h"); the cell's tip says what the line shows, as "Down 1.8% over the last 24 hours. The line is each hour's last price, which changed in 1 hour of the 24.", so a step or a flat stretch reads as the hours the price did not move;
  - Canary ([What a row says about Canary](#what-a-row-says-about-canary));
  - Pipeline's trust flags as small outlined icons, one glyph to a family of flags and never coloured, at most four with the rest counted as "+N", each flag named with Pipeline's fixed description in a tip on hover and on focus ([`PIPESCOPE-233`](../decisions.md#pipescope-233-trust-flags-as-icons)), and named in the key above the list ([The key to the flags' icons](#the-key-to-the-flags-icons));
  - and its age, with the date on hover.
- **A strategy's row**, in the same design: its avatar, made from its program address, beside its name and short address, or its short address and "Metadata unavailable", or the name Aviary gives with "Named by Aviary; metadata unavailable"; how many markets it has; its current version's slot and who can upgrade it; the range of Canary's round-trip return over its markets that trade, and how many of its markets its current version cannot read; its trust flags as icons; and when it was registered.
- A strategy's page lists its markets in the market rows, without the strategy column, under the same key to the flags' icons.
- **Sorting** (#262, [`PIPESCOPE-232`](../decisions.md#pipescope-232-the-feeds-sort-orders)): the heads of Liquidity, Volume, Canary and Age sort the markets, by the API, so every page loaded agrees; a head sorts by its column largest or newest first, again in the other order, and marks the sort shown with an arrow in the accent and `aria-sort`.
  The sort lives in the page's address beside the filters, `sort` and `order`, and newest first, the default, is left out; a sort is no filter, so the line under the filters still says nothing is hidden.
  Liquidity and volume sort on the SOL side, as the filters measure them, so a market with no SOL side comes last, as does one Canary has not run when sorting by Canary.
  The feed's head says the order it lists in ("newest first", or "by liquidity on the SOL side, largest first"), and while liquidity or volume sorts with no filter on, the line under the filters says how many markets with no SOL side come last.
  Clearing the filters keeps the sort.
  While a sort other than newest first is on, the live room's news reads the first page again through the API, as with a filter on; the rows the reader loaded past it stay.
  The figures sorted by are live, so a market whose figure changes between two pages can move across the cursor; a market shown twice is shown once.
- **What a compact cell stands for** is said in full in a tip, on hover, on focus and on a tap, opened above the page so no table clips it; its trigger is a button, so the keyboard reaches it and a screen reader reads the tip as its description.
- **At 720 px and narrower** each row is a card: the pair and its address beside the liquidity, the strategy beside Canary, then the volume beside the 24 hour line, and the trust flags beside the age; a strategy's card has its name across the top, its markets beside Canary, its version, then its flags beside when it was registered.
  On a card no word breaks where it would fit on a line of its own, a figure, a chip or a short address; an author's name, a token's or a strategy's, breaks inside a word only when that word is longer than its line, so no name widens a card; and a strategy's name, cut short with an ellipsis on a wide row with the whole name on hover, is written out in full over as many lines as it needs, since a phone has no hover ([#288](https://github.com/imDev2023/testing-pipeline/issues/288), [`PIPESCOPE-264`](../decisions.md#pipescope-264-a-feed-card-keeps-its-words-whole)).
- The whole row opens the market or the strategy.
  Its links do not prefetch the page they open (#262): a one-line row puts some fifteen in view, and each prefetch would render a market or a strategy page on the server, about thirty reads a visit counted against the reader's own limit (`PIPESCOPE-90`, `PIPESCOPE-224`).
- The two layouts that were drawn and not chosen: markets grouped under their strategy with that version's Canary results summed up above them, and one time-ordered log of registrations, new markets, upgrades and swaps.
  The grouping already lives on the strategy page.

### What a row says about Canary

- A market's row shows the round-trip return of Canary's ordinary trade as a number: "98.5% back".
  Since [#262](https://github.com/imDev2023/testing-pipeline/issues/262) the row holds the one result's outcome as its coloured chip beside that number, or beside "cannot read it" or "refuses trades" where no trade returned, and the result's phrase, a refusal's error as code, the ordinary trade and when Canary ran in the cell's tip ([`PIPESCOPE-230`](../decisions.md#pipescope-230-a-feed-rows-columns)); with nothing flagged the row shows the number alone, never a pass, as the home page says "nothing flagged".
  That trade is a 0.01 SOL buy sold straight back, or the reference size Canary uses on a market with no SOL side ([`pipescope-canary.md`](pipescope-canary.md), The money side and sizes).
- Beside it, at most one result, the one a trader most needs, as an outcome and a short phrase.
  It is chosen in this order:
  1. a stranded market: fail, "the strategy's current version cannot read this market";
  2. a market that refuses every trade by its own rules: not run, with the strategy's error in Aviary's plain words, and the error's own name and number set apart beside them as code, for a builder ([`PIPESCOPE-205`](../decisions.md#pipescope-205-a-refusal-in-plain-words));
  3. the first fail, in the checks' fixed order;
  4. the first warn among the exit test's checks;
  5. the first other warn.
- A market with nothing in that list shows the number alone.
- A row never shows a count of outcomes, because a count reads as a score.
- As built (`PIPESCOPE-149`): the phrase is written by `terminal-api` from the result's own numbers, such as "a 0.01 SOL round trip returned 48.6%", "buys of 1 SOL or more could not sell back" or "five buyers leaving in turn got back 49.5% together", or else the check's plain name; on a market of three or four mints the ordinary trade's return is that of the pair that returned least.
  The plain words for a refusal live in one table in `apps/terminal-api/src/refusalWords.ts`, by error name, for the refusals devnet's markets give: `WrongStatus` reads "the market refuses every trade: it is not open for trading in its current state", `ZeroOutput` "any trade would pay out nothing", `ReserveStale` "its lending reserve must be refreshed first, which its keeper does"; a name with no entry reads "the market refuses every trade by its own rules", never the name itself or the author's message; an amount an older record wrote as "1 tokens" reads "1 token" ([#250](https://github.com/imDev2023/testing-pipeline/issues/250)).
  A strategy's row counts its markets that the version cannot read ("6 of 8 markets cannot be read by this version"), a count of markets and never of outcomes.
- A strategy's range of returns carries the outcome its lowest return has, as a market's row carries its own ([#288](https://github.com/imDev2023/testing-pipeline/issues/288), [`PIPESCOPE-262`](../decisions.md#pipescope-262-a-strategys-range-carries-its-outcome)): the fail chip before "48.6% to 49.3% back" when Canary puts that return in its fail band, the warn chip when between its bands, and the number alone in its pass band.
  The band is the one Canary's `cost` record names for the return, served by the API with the range, so Aviary never measures a return against a band of its own.

### The key to the flags' icons

- Above the markets, the strategies and a strategy page's markets, a quiet line names every trust flag any row shown has: its icon, then its name as Pipeline's SDK writes it, each with Pipeline's fixed description in a tip on hover, on focus and on a tap ([#288](https://github.com/imDev2023/testing-pipeline/issues/288), [`PIPESCOPE-263`](../decisions.md#pipescope-263-a-key-to-the-flags-icons)).
  A flag no row shown has, as when a filter hides every market with it, is left out.
- So an icon is never a puzzle until hovered, and each row stays one line; a row's own tip still names and describes each of its flags on hover, focus and a tap.

### Filters

- Four filters sit above the markets table: liquidity, volume in 24 hours, created, and "Hide markets with", which lists Pipeline's trust flags that are present, each with Pipeline's fixed description.
- Every filter starts off ([`pipescope.md`](pipescope.md), Listing).
  With none on, the line under them reads "All 61 markets are listed. Nothing is curated or hidden."
  With any on, it reads "Showing 12 of 61 markets." with a link that clears them.
- The filters live in the page's address, so a filtered feed can be linked: `liquidity` and `volume` hold a step in SOL, `created` holds `1h`, `24h` or `7d`, and `hide` holds flags separated by commas; any other value is ignored (`PIPESCOPE-119`).
- Liquidity and volume are measured on a market's SOL side, since there are no dollar prices to compare other mints by.
  While either is on, a market with no SOL side is left out, and the line under the filters says so.
  On 2026-11-10 that was 28 of devnet's 61 markets.
- A filter that leaves nothing shows "No market matches these filters. Loosen one, or clear them all."

## Market page

Since [#263](https://github.com/imDev2023/testing-pipeline/issues/263), built from the mock-ups the owner approved in [#261](https://github.com/imDev2023/testing-pipeline/issues/261) ([`PIPESCOPE-73`](../decisions.md#pipescope-73-screens-the-market-pages-layout)), the page is, from the top: the head with the price, then the stat strip, the notices and Canary's card, then the chart with the tabs beneath it, and beside all of them under the head a column that holds the trade box and the strategy's card and stays in view while the page scrolls.
Since [#398](https://github.com/imDev2023/testing-pipeline/issues/398) that column starts level with the stat strip, so on a laptop (1280 × 800 and 1440 × 900) the whole trade box, its button included, is in the first view, with the stat strip, any upgrade notice and Canary's card beside it, none of them hidden or moved below the chart ([`PIPESCOPE-329`](../decisions.md#pipescope-329-the-trade-column-beside-the-stat-strip)); until then the column started beside the chart, under the head, the strip, the notices and Canary's card, and #308's newcomer test met the main action below the fold.
Since [#289](https://github.com/imDev2023/testing-pipeline/issues/289) that column never scrolls inside itself: one that fits the window stays 16 px from its top, and one taller than the window moves with the page, scrolling down until its foot is 16 px above the window's foot and up until its top is back, and never jumps when it grows, so nothing in it is ever cut off ([`PIPESCOPE-256`](../decisions.md#pipescope-256-the-trade-column-taller-than-the-window)).
The tabs are Trades, Canary's checks, the containment panel on a contained token's home market, a product's panel, Facts, Explanation and Actions ([`PIPESCOPE-227`](../decisions.md#pipescope-227-the-market-pages-tabs)).

- **Head**: where the reader is (Markets, the strategy, the market's short address); the base token's avatar with the quote token's beside it ([`PIPESCOPE-229`](../decisions.md#pipescope-229-token-avatars)); the pair, base first; the strategy as a chip, linked, with "Aviary's own" beside it for one of ours; the market's short address with Copy and an explorer link; and "Get alerts in Telegram" once the bot exists.
  On the right, the last trade's price before fees with its change over 24 hours ([`PIPESCOPE-225`](../decisions.md#pipescope-225-the-market-heads-price-and-stat-strip)).
  The price is drawn with the page ([#417](https://github.com/imDev2023/testing-pipeline/issues/417), [`PIPESCOPE-337`](../decisions.md#pipescope-337-the-head-price-drawn-with-the-page)): the page reads the market's day (its newest hour candles, in its own pair) and the fee rates on the server, beside its other reads, so the price, the strip's range and the strip's fee rates are in the first paint and nothing moves when they arrive.
  Those reads count against the reader's address as the browser's did ([`PIPESCOPE-224`](../decisions.md#pipescope-224-whose-address-the-web-workers-server-reads-count-against)), and each waits 2 seconds at most (`MARKET_PAGE_READ_MS` in `apps/terminal-web/src/config.ts`), so a slow answer never holds the page; when the day's read fails or is slower, the browser reads it after the paint, behind a placeholder, as before.
  The browser reads the day once more, behind what is shown and keeping it if that read fails, each time the page is put on screen, since the page may be older than it looks (a prefetch, or a page Back brings back from the router's cache), and again after a swap and when the live room opens, as before; a page drawn again on the server (a refresh) shows its newer day.
  Lists of links to market pages (the feed's rows since #262, and since #417 search results, a wallet's markets and a version's Canary history) do not prefetch them, since each prefetch draws a page on the server, its reads counting against the reader.
  Since [#425](https://github.com/imDev2023/testing-pipeline/issues/425) the rest of the page is drawn with it too ([How the page loads](#how-the-page-loads)).
  Until #417 the browser read the day after the first paint, and the price's one-line placeholder grew into its one to three lines (no trade; a price; a price small enough to be spelled out), moving the pair's heading, the stat strip and the trade box down 20.8 px at 1440 px.
- **The stat strip** under it, at the top of the column beside the trade box: liquidity, in the quote mint with the other mints beside it; the volume and trades of the last 24 hours; the day's range, over every hour candle that overlaps those 24 hours; Canary's round trip; what a swap here pays in fees, "1.25% to 1.75%" on a buy wall market with a 1% fee, its parts under it ([What a swap pays](#what-a-swap-pays)); and when and by whom the market was created.
  Three to a row, each column as wide as its figure and the room left shared among them, so no figure wraps at 1280 px and wider; two at 720 px and narrower; a range breaks only before "to", its high end going under its low end whole, and a day at one price shows that price once ([#289](https://github.com/imDev2023/testing-pipeline/issues/289), [`PIPESCOPE-257`](../decisions.md#pipescope-257-the-market-pages-stat-strip-on-one-line)).
  Until #398 the strip ran across the page, six to a row above 1280 px.
  The strip and the price are read again after each swap, so they move together.
- **Canary's card** under the strip and the notices (a stranded market's fail, the upgrade notice, the containment hook's card): the lead result in the rows' words with its outcome, that check's sentence, when Canary ran and that it cannot prove a market safe; a mark per check in the checks' order, each named for a screen reader; how many checks passed, warned, failed and other; and "All 16 checks", which opens Canary's checks ([`PIPESCOPE-226`](../decisions.md#pipescope-226-canarys-card-on-the-market-page)); the marks, the tally and the count are of the checks about the market as it is, never the If an authority acts part's ([`CANARY-75`](../decisions.md#canary-75-how-aviary-draws-the-if-an-authority-acts-part)).
  Since [#307](https://github.com/imDev2023/testing-pipeline/issues/307), under the marks and apart from them, how the last 7 days traded: each organic trading fact's outcome and figure, with when Aviary counted them, never added to the tally ([`pipescope-canary.md`](pipescope-canary.md), Organic trading facts; [`PIPESCOPE-279`](../decisions.md#pipescope-279-organic-trading-facts-on-the-pages)).
- **The strategy's card** under the trade box: its name and whether it is ours, the card's fixed words with the rest behind "How this strategy works" ([Strategy cards](#strategy-cards)), and its markets, Canary's range across them and who can upgrade it.
- The layout first chosen, in 2026-11-12's screens, was the chart with the trades beneath it and the trade box beside them, then the explanation and the forms beside the facts panel; the one drawn and not chosen then put Canary's results and the explanation first, with the chart and the trade box in a side column.

### How the page loads

No part of a market page moves once it is drawn while the page loads ([#425](https://github.com/imDev2023/testing-pipeline/issues/425)): everything above the tabs and in the trade column is in the first paint, at every width and in both themes.
Each part loads as follows.

- **The head's price, the strip's day and its fee rates**: read on the server with the page ([`PIPESCOPE-337`](../decisions.md#pipescope-337-the-head-price-drawn-with-the-page), above).
- **The chart and the Trades tab**: the page reads, on the server beside its other reads, the chart its address asks for (its candle length and whether it is flipped, `?interval` and `?flip=1`) and the first page of trades, and draws both in the first paint ([`PIPESCOPE-338`](../decisions.md#pipescope-338-the-chart-and-trades-drawn-with-the-page)).
  The browser then reads only what is newer, behind what is shown, each time the page is put on screen (the chart from its last candle on, the trades after the newest shown), since the page may be older than it looks, and the live room keeps both current from there.
  Each of those server reads waits 2 seconds at most (`MARKET_PAGE_READ_MS`); one that fails or is slower leaves the browser to read it after the paint, behind the loading state, as before.
  Until #425 the browser read both after the paint, and on a phone, where the trade box comes after the chart, the trade box moved down about 300 px when the chart arrived; at desktop widths the tabs moved.
- **A product's own fee**, in the strip's Fees and the trade box's fees line: the page reads the market's state alone on the server (`GET /v1/markets/{market}/state` naming no other account) and works the fee out of it as the product's panel does (`ownFeeOf` in `apps/terminal-web/src/products/registry.ts`), so both are drawn with the page ([`PIPESCOPE-339`](../decisions.md#pipescope-339-a-products-own-fee-drawn-with-the-page)).
  The panel's own read follows in the browser as before, and its fee is shown from then on, the same one unless it changed in between; while it is under way, or if it fails, the fee the page drew stays.
  That is one more read of the chain each time a product market's page is drawn, one account at one slot.
  Until #425 Fees showed "…" until the panel's read arrived, and its figure with its two-line note grew the strip's row 18 px, moving Canary's card and the chart.
- **The trade box's fees line** before any quote: from the fee rates the page drew (`PIPESCOPE-337`) and the product's own fee above, never a read of its own.
- **The chart's controls**: a new candle length or Flip changes the page's address in place, through the history the router follows, and the browser reads the new candles; the page is not drawn again on the server, which would read everything it draws ([`PIPESCOPE-340`](../decisions.md#pipescope-340-the-charts-controls-without-drawing-the-page-again)).
  Flip stays a link, so it can be opened in a new tab.
- **The page drawn whole**: the chart, the trade column and the tabs wait in no loading boundary of their own, so the page is sent whole; with one that showed nothing, a Worker that had not yet loaded the page's browser code drew the head and the overview first and moved the footer when the rest arrived ([`PIPESCOPE-341`](../decisions.md#pipescope-341-the-market-page-drawn-whole)).
- **What still loads after the paint**: a product's panel, the facts and the explanation in their tabs, the connected wallet's balances in the trade box, and a quote once an amount is typed; each is inside a closed tab or follows the reader's own action, and none moves a part drawn before it.

`tests/terminal-e2e/src/marketLoad.ts` checks it: it opens a market page with every read the browser makes of the API held back 2 seconds, watches where each part is, frame by frame from the first paint, and fails on any part that moves and on any layout shift Chromium reports, on a market of each of our products, Counterflow's and one with no trade, at 1440, 1280, 390 and 360 px in both themes, locally and on hosted.

### Price direction

- A price is always an amount of the **quote mint** for one of the **base mint**.
- For any two mints of a market, the quote mint is wrapped SOL if either is it, else USDC if either is it, else the one that comes later in the market's own order of mints.
- A market's default pair is its quote mint by that rule over all its mints, and its first other mint as the base.
- `terminal-api` works this out, from the quote mint order in its config module, and returns a `quote_mint` and a `base_mint` with every market, candle series and trade.
  The pages and the Telegram bot read those fields and never work it out themselves, so they cannot disagree.
- A "Flip" control beside the chart's heading shows it the other way round, and the choice stays in the page's address; the head's price and day stay in the market's own pair.
- A trade is a **Buy** when the trader paid in the quote mint and a **Sell** when they received it.
  The bot's Buy button pays with the fee mint of a two-mint market that has exactly one ([`pipescope-telegram.md`](pipescope-telegram.md), Buy, Sell and Trade); by the rule above that mint is the quote mint, so chat and page use the words alike.

### Chart

- Candles drawn by TradingView Lightweight Charts from Aviary's own candles, for the pair on show.
- Above it: the heading "Price in SOL for one PE2E, before fees", with the Flip control, and the candle lengths.
  The last price is in the page's head, as "0.0₇2307 SOL", with "for one PE2E, last trade's price before fees" under it, which says which price it is ([`PIPESCOPE-195`](../decisions.md#pipescope-195-which-price-each-figure-is)).
- A chart opens at 15 minutes.
  The lengths offered are 1 m, 5 m, 15 m, 1 h, 4 h and 1 d; the indexer also keeps 1 s and 15 s candles ([`pipescope-architecture.md`](pipescope-architecture.md), Candles), which the list in the config module can add.
- An up candle is in the gain colour and a down candle in the loss colour, and each period's volume in the quote mint is drawn under the candles in the same colours, softer ([`PIPESCOPE-69`](../decisions.md#pipescope-69-screens-candles)); the last price is a dashed line across the chart, labelled on its axis.
  Until #263 an up candle was hollow and a down candle solid, both in ink, so that the page kept one rule about colour; the approved mock-ups chose the convention of other terminals.
- No label of the price axis is drawn under the last price's tag: a label whose middle is within half the tag's height and half its own of the tag's middle is left out, since Lightweight Charts draws the tag over the labels and hides none ([#289](https://github.com/imDev2023/testing-pipeline/issues/289), [`PIPESCOPE-259`](../decisions.md#pipescope-259-no-axis-label-under-the-price-tag)).
- The axes keep one notation each ([#250](https://github.com/imDev2023/testing-pipeline/issues/250), [`PIPESCOPE-206`](../decisions.md#pipescope-206-the-charts-axes)): every price label counts the same zeros, the largest label's, with the same digits after them, "0.0₄110" over "0.0₄095", never "0.0₄11" over "0.0₅95"; from 0.0001 up they are plain decimals with the same places; the time axis is in UTC, as the line under it, and marks a day's first label as "28 Nov", a month's as "Dec 2026" and a year's as "2027", so a day never reads as a bare "28" beside the hours.
- Over the chart, one line gives the candle under the pointer, or the latest: its start, open, high, low and close, and how many trades it holds.
- A note says where the chart comes from: "From 5 swaps through Pipeline on this market so far, priced before fees in the market's own tokens."; what a trade's price is, and that a quote in the trade box is the strategy's own answer for the amount typed, is the guide's word "A trade's price" since [#308](https://github.com/imDev2023/testing-pipeline/issues/308) (`PIPESCOPE-323`).
- A market with no trades shows a short panel and no empty grid: "No swap has gone through Pipeline on this market yet, so there is no price to chart. The trade box gives a live quote from the strategy itself."
- A market with one trade still shows its one candle, at a readable size: the chart gives each candle 16 px whatever its width, the newest at the right, and a reader scrolls back for older ones (`PIPESCOPE-112`).

### Trade box

From top to bottom, in the compact form of the approved mock-ups ([`PIPESCOPE-228`](../decisions.md#pipescope-228-the-compact-trade-box)):

0. **Buy** and **Sell**: the market's base mint for its quote mint, either way; the one pressed is the direction shown, and choosing one clears the amount.
1. **"You pay, fees included"**: a field set into the box, the amount in large figures beside a token pill, the menu of the mint to pay with with that token's avatar.
   Over the amount on the right, the balance in that mint with "Use it all", which for SOL keeps 0.01 SOL back for network fees and rent, or "Balance shows once connected".
2. **"Switch the two sides"**, a round button between the two fields, which swaps the two mints and clears the amount.
3. **"You receive, expected"**: the quote's output beside the token pill of the mint to receive, with "Minimum" and the least that may arrive after the slippage over it on the right.
4. **"Slippage you accept"**, on one line with its chips: 0.5%, 1% and 3%, and a box for another value up to 50%.
5. **"What this swap costs"**, folded under one line that gives the rate this swap pays in all, before and after a quote, built from the same parts as the head's Fees ("1.75% in fees" for a buy paying SOL on a buy wall market with a 1% fee; [What a swap pays](#what-a-swap-pays)), and opened on a click:
   - Goes into the market;
   - Pipeline fee, 0.25%: of what goes into the market, or, on a trade into the market's fee mint (since Pipeline 0.3, wrapped SOL on a market that trades it, `BAR-44`), of what arrives, shown in that mint;
   - Aviary fee, 0.5%, or "Aviary fee, none on this swap: only charged when you pay in SOL or USDC";
   - the strategy's own fee by its name and rate, "Market fee, 1%" or "Buy tax, 3%": included in the quote;
   - Leaves your wallet;
   - Expected output;
   - Minimum received, after 1% slippage.
6. The exit-test notice, when there is one.
7. The button.
8. One line, left-aligned as the box's other lines are: "Your swap trades with this market alone and is simulated before you sign; you pay exactly what you type. Devnet tokens have no value."; where the box offers a fixed output, "...; you choose which amount is exact, what you pay or, here, what you receive. Devnet tokens have no value." (shortened by [#308](https://github.com/imDev2023/testing-pipeline/issues/308)).
   Until [#289](https://github.com/imDev2023/testing-pipeline/issues/289) it read "One market, one hop, exact in", which a newcomer could not read, and it was centred ([`PIPESCOPE-260`](../decisions.md#pipescope-260-the-trade-boxs-words-in-plain-language)).

Until #398 the folded line gave a quote's Pipeline and Aviary fees by the mint each is paid in ("0.00007444 SOL in fees"), or before a quote their rate ("0.75% in fees"), and the breakdown's row was "The strategy's own fees and taxes", so neither counted the strategy's own fee.

Where a market's strategy takes a fixed output in the direction chosen ([`pipescope-counterflow.md`](pipescope-counterflow.md), The trade box), "The amount you type fixes: What you pay / What you receive" sits under the receive side; fixing what arrives makes the receive side the box typed in, the pay side the quote's expected spend, and the costs end with "Leaves your wallet, at most" and "Arrives, exactly".

- The box opens paying the quote mint and receiving the base mint.
- Each side lists every mint of the market, so a market with three or four mints is traded between any two; choosing the mint the other side already has moves the other side to another mint.
- A quote is asked 350 ms after the last keystroke, and an answer to an earlier amount is thrown away.
- The fee rates are the ones the API returns, never numbers written in the page.
- **The button** reads, in turn: "Connect wallet"; "Enter an amount", off; "Getting a quote", off; "Review swap".
  When it is off for a reason the trader can act on, the reason is under it: "Tick the box above to say you have read it." or "There is no quote to build a swap from."
- **A refused quote** shows in the box, decoded, with the raw error beneath: "No quote: the strategy refused. `WrongStatus`: Not allowed in the curve's current status".
  The quote is itself a simulation, so the program's last log lines go behind a disclosure beneath it, as a failed simulation's do; with no quote there is nothing to review.
- **The exit-test notice** ([`pipescope.md`](pipescope.md), A failed exit test in the trade box) sits directly above the button, on canary yellow: "In Canary's test on 10 Nov 2026, a wallet that bought 1 SOL or more could not sell back; buys of 0.1 SOL and less sold back. The strategy refused the sale: WrongStatus, "Not allowed in the curve's current status"."
  Beneath it is one tick box, "I have read this", and the button stays off until it is ticked.
  The tick is asked again on every visit to the page and is stored nowhere.

### What a swap pays

Since [#398](https://github.com/imDev2023/testing-pipeline/issues/398) ([`PIPESCOPE-328`](../decisions.md#pipescope-328-one-fee-total-from-the-same-parts)) every place that says what a swap pays in fees, the market page's stat strip, the trade box's folded line and a strategy page's stat strip, says one total built from the same parts, in `apps/terminal-web/src/feeTotal.ts` alone, with its parts under it so a reader can add them up:

- **The parts**: Pipeline's fee; the strategy's own fee; Aviary's fee on a swap paid in one of its fee mints (SOL or USDC).
  Pipeline's and Aviary's rates are the API's (`GET /v1/fees`), never numbers written in the page; in the trade box, once a quote is on screen, the quote's own rates.
- **The strategy's own fee** is named as the market's panel names it: a buy wall market's "market fee", a tax market's "buy tax" on a swap paying with the tax side and "sell tax" on one paying with the other, a lending market's "LP fee", a Counterflow pool's "pool fee"; each is read from the read its panel already makes (`useOwnFee` in the product registry), so the page reads nothing more.
  For any other strategy, and while a product's read fails, the strategy's card gives it: a range ("market fee 0.25% to 3%", or for Pipeline UBC "curve and launch fees up to 95%", its falling anti-sniper launch fee counted in the ceiling) or, where it cannot be counted, words ("each pool's own fee, set at its creation"), which go after the figure, smaller ("0.25% + pool fee"), never as a zero, any known part of them still counted (the gacha curve's 0.1% to its upgrade key); a strategy with no card says "the strategy's own fee, not read".
  While a product reads its market again, the last figure stays.
- **The total** is the rates added, over the mints a swap may pay with: one rate in the trade box, for the mint paid; a range on a market's head, from the cheapest of its swaps to the dearest, "1.25% to 1.75%" with "Pipeline 0.25% + market fee 1% + Aviary 0.5% when paying in SOL or USDC" under it; and on a strategy's page, for any of its markets, from Pipeline's fee and the lowest own fee to the highest with Aviary's, "0.5% to 3.75%".
  Where none of the mints pays Aviary's fee the parts end "; no Aviary fee here", and in the trade box "; no Aviary fee on this swap: only charged when you pay in SOL or USDC".
- The rates are added as rates, as the head's range always was; the trade box's breakdown gives each part's amount where the quote holds it, and the strategy's own inside the quote.
- Until #398 the head's Fees were Pipeline's and Aviary's alone ("0.25% to 0.75%"), the trade box's folded line the same, and a strategy page's "0.25% + 0.25% to 3%" Pipeline's with the strategy's own and not Aviary's, so #308's newcomer test read the buy wall's "Fee 1% of each swap" beside them as not adding up.

### The amount typed

- The amount the trader types is everything that leaves their wallet for the swap, fees included.
- Pipeline counts an exact-in amount as what goes into the market, with its fee and the integrator fee taken on top.
  So the page works the market amount back: the amount typed, divided by one plus the two fee rates, rounded down to a whole base unit.
  With both fees that is the amount divided by 1.0075, and with Pipeline's alone by 1.0025.
- The breakdown shows both ends: "Goes into the market" and "Leaves your wallet", and the second equals what was typed.
- On a trade into the market's fee mint (since Pipeline 0.3, wrapped SOL on a market that trades it, `BAR-44`) Pipeline takes its fee out of what arrives instead, so the page divides by one plus the integrator rate alone, and the expected output and the minimum received are what the trader keeps after Pipeline's fee (the SDK's `keptAfterOutputFee`); the swap's minimum is the kept amount, as the router checks it.
- Checked on devnet on 2026-11-12: for 0.1 SOL typed, 0.099255583 SOL goes into the market, Pipeline's fee is 0.000248139 SOL and the integrator fee is 0.000496278 SOL, which add up to exactly 0.1 SOL.
- The amount in a trade link and in the bot's `/buy` and `/sell` means the same, since a filled-in trade box behaves as if the trader had typed it ([`pipescope-telegram.md`](pipescope-telegram.md), The trade link).
- The alternative, Pipeline's own meaning with the fees added on top, was not chosen: a trader who types 1 SOL would see 1.0075 SOL leave.

### Review and sign

Asking to swap never opens the wallet straight away; the trader first sees what was checked.

1. "Review swap" replaces the breakdown with a panel headed "Review this swap", which reads "Building the swap and simulating it, exactly as it would be signed."
2. When the simulation passes: "The simulation went through, so the network would take this transaction as it stands. It used 101,315 compute units, the network's measure of the work a transaction does, within what one transaction may use. This is what signing would change in your wallet:" (every review says it so, a form's and an unwrap's too; `PIPESCOPE-260`), then what leaves in the mint paid, what arrives in the mint received as "expected, at least", and the network fee, with the rent for a new token account when one is created.
   Every amount of SOL there, the network fee and the rent too, is written with SOL's mark, as everywhere else.
3. "Sign in wallet" turns on, beside "Back", with the line "Signed in your own wallet. Aviary never holds your keys."
4. When the simulation fails: "The simulation failed, so there is nothing to sign.", the error decoded ("The strategy refused it: WrongStatus"), the last lines of the program's log behind a disclosure, and the line "The sign button stays off while the simulation fails."
   A wallet that holds too little is told so in those words.
5. After the wallet signs and sends, the panel shows the transaction as sent, with its explorer link, then as confirmed once the API has read it back, and the trade appears at the top of Trades ([`pipescope-architecture.md`](pipescope-architecture.md), Trading path).
   From the moment it is sent the heading says what happened: "Swap sent", "Swap confirmed" or, when it failed on chain, "Swap failed"; a confirmed swap shows "Left your wallet" and "Arrived" as the router recorded them, counted as Trades counts them; a custom action, a new market and an unwrap say "Transaction" and "Unwrap" in the same places ([`PIPESCOPE-196`](../decisions.md#pipescope-196-the-reviews-heading-once-sent)).
6. If the trader declines in the wallet, the panel returns to step 3 and nothing has changed.

- Changing the amount, a mint or the slippage leaves the review and asks for a new quote.
- A custom action, creating a market and unwrapping SOL follow the same steps: simulate, show the balance changes, then sign.

### Markets that cannot trade

- **A stranded market** has no trade box.
  In its place: "This market cannot be traded through Pipeline. The current version of its strategy, deployed in slot 520,151,758, cannot read this market's state, so it can give no quote and take no swap. The market was left behind by an upgrade of the strategy.", and what its vaults still hold.
  The page's head carries the same fact as a fail, and the chart and the trades stay.
- **A market that refuses every trade by its own rules** keeps its trade box, under the line "This market refuses every trade by its own rules (WrongStatus: Not allowed in the curve's current status). A quote here returns the strategy's own error."
  Its rules may let it trade again, and the strategy's own answer is the best evidence of whether they do.
- Neither is hidden from any list ([`pipescope.md`](pipescope.md), Listing).
- As built (`PIPESCOPE-151`): "The market was left behind by an upgrade of the strategy." is said only when the market was created before its strategy's current version was deployed, since a market created on a version that cannot read it was never left behind.
  What Canary saw is read with the page, so the head, the trade box and the facts panel agree from the first paint; when it cannot be read, Canary's part says so with Try again, and the trade box says it cannot repeat what Canary saw.

### Trades

- A table of the market's swaps, newest first, the page's first tab, its count beside its name: when, Buy or Sell, paid, received, price, trader and a link to the transaction.
- A buy is in the gain colour with an up arrow and a sale in the loss colour with a down arrow, each with its word.
- It is a table on wide screens; at 720 px and narrower each trade is three short lines that fit the window, in the same columns on every row: its side beside what was paid and, under that after "→", what was received, then when, "price" and the price, and its transaction at the right, with no head drawn and no trader, who is one tap away in the transaction; each cell keeps its column's name for a screen reader ([#289](https://github.com/imDev2023/testing-pipeline/issues/289), [`PIPESCOPE-227`](../decisions.md#pipescope-227-the-market-pages-tabs)).
  From #263 until #289 it stayed a table at every width, scrolling sideways in its own frame on a phone, as the mock-ups drew it, where a block of labelled values a trade had made forty trades a long page.
- Paid, headed "Paid, fees included", is everything that left the trader's wallet for the swap, the trade box's "Leaves your wallet": what went into the market, with each fee taken from the input; Received is what arrived and stayed, less each fee that came out of the output; Pipeline's fee is taken in the market's fee mint when the output is that mint, and since Pipeline 0.7.1 an integrator's in the output mint when its fee account holds that mint, which the trade names ([#465](https://github.com/imDev2023/testing-pipeline/issues/465)); Price is the market's, what went into the market for what came out, as the chart's candles are priced; a note under the table says so ([`PIPESCOPE-194`](../decisions.md#pipescope-194-what-a-trades-paid-and-received-count)).
- The 20 most recent show, with "Show earlier trades" beneath them; the chart carries the market's history, so a screenful is what a trader needs here (40 until [#308](https://github.com/imDev2023/testing-pipeline/issues/308)).
- No trades: "No swap has gone through Pipeline on this market yet."
- On a market of three or four mints, a trade between two mints other than the pair on show is read by its own pair, as the API gives it: Buy or Sell of that pair's base, priced in that pair's quote mint, with the pair named under the price (`PIPESCOPE-155`).

### Explanation, actions and facts

- **Explanation**: presentation A, as [`pipescope-explainer.md`](pipescope-explainer.md) specifies it.
  On a market page one code-written line follows the summary: "It describes the strategy version, not this market: where it says "the sampled market", it means the strategy's busiest one. This market's own facts are in the Facts tab." (the Facts tab since [#400](https://github.com/imDev2023/testing-pipeline/issues/400), which named the facts panel until the facts moved into a tab of their own in #263)
  With none yet: "No explanation for this version yet.", then that one is written once for each strategy version, only after its cost is approved, and that opening a page never makes one.
- **Actions**: one form for each action in the strategy's metadata, closed except the first.
  A form's heading is the author's label with "calls `<instruction>`" beside it.
  Inside, in order:
  - a result line saying which instruction of which program it calls and whether an instruction of that name is in the deployed program: a pass when it is, and a warn, "what this form calls could not be checked", when it is not;
  - the line "You sign this directly on the strategy. The router's swap protections (a minimum received, nothing taken beyond what you signed) do not apply to it.";
  - the fields, each with the author's label and, plainly, the argument's name and type;
  - a table headed "Every account it touches": the account's name, what it is in words ("your wallet", "the market's vault for SOL", "an address derived from the program itself by a rule in the metadata", "a fixed address"), whether the action can change it, and whether it signs;
  - "Simulate this action", which leads to the same review as a swap.
- A form the market says cannot run now is closed ([#250](https://github.com/imDev2023/testing-pipeline/issues/250), [`PIPESCOPE-204`](../decisions.md#pipescope-204-a-form-the-market-closes)): its result line is "closed", a dashed ring, and "Not on this market:" with the reason, in place of the pass; it has no fields, no line about signing and nothing to simulate, keeps its description and the accounts it would touch for a builder, and never opens first.
  A product says which, from its own read of the market's state (`useClosedForms` in `apps/terminal-web/src/products/registry.ts`): the buy wall AMM and the tax AMM close `seed` on a market already seeded, which their programs refuse.
  Actions draws no form until that read has answered, so none shows a pass first; the form opened first stays open while the page is; the panel, the product's forms and Actions share one read of the market (`apps/terminal-web/src/products/sharedRead.ts`), which a confirmed transaction of any of them reads again (`refresh`).
- A strategy whose metadata is unavailable shows, under Actions: "No forms. Aviary builds a strategy's forms from its metadata, and this strategy's metadata is unavailable: the link could not be fetched.", what Pipeline's validator said about the document behind a disclosure, and how many instructions the deployed program has beyond Pipeline's own.
- **Canary's checks**, a tab of its own since #263, opened by the anchor of What Canary saw and by the card's "All 16 checks"; after Canary's results, "How the trading looks", a row per organic trading fact with its outcome and figure over 24 hours and 7 days and its sentence (#307); last, the If an authority acts part, `authority_acts` and `token_authorities` ([`docs/spec/pipescope-canary-acting.md`, How the result is shown](pipescope-canary-acting.md#how-the-result-is-shown)).
- **Facts**, under the line "Read from the chain and measured by Aviary. No score, and no verdict.", in four parts, the first since #263 in its own tab:
  1. **What Canary saw**, with Canary's mark, at the anchor `#what-canary-saw`, which the guide links straight to and which brings the part into view once it is drawn (`PIPESCOPE-199`): "Canary traded a private copy of this market on 10 Nov 2026, 04:54 UTC, as a trader would, and recorded what happened. It detects; it cannot prove a market safe, and a result is no promise about a later trade or a later version."
     Fails come first and open, then warns, then what was not run with like reasons folded into one line, and last a disclosure, "The checks that passed, and what Canary only noted".
     A check over several sizes or waits shows one row a step, as "1 SOL: could not sell back" and "0.1 SOL: 98.6% back", each with a bar in ink.
     On a market of three or four mints, each pair's rows are captioned with the mint they were traded against, and a caption or a row's label names a mint as the page does and any other address short, with the whole on hover, as Canary's sentences are set (#259).
  2. **This market**: its address and market state, who created it and when, what each vault holds, the last 24 hours, and whether the strategy supports exact-out swaps, which Aviary trades only where a strategy's own module offers them.
  3. **Its strategy**: the program, who can upgrade it, the current version's slot, the verified build, its repository as the author's plain text and its commit short with the whole on hover, its program folder and a link to Aviary's own run under them, or "None: source not verified" (`PIPESCOPE-261`, `PIPESCOPE-283`), the metadata's status, and Pipeline's trust flags with their fixed descriptions.
  4. **Its mints**: for each, where its name comes from, its token program, its decimals, its supply (for wrapped SOL, whose mint counts none, "None kept" and why; `PIPESCOPE-202`), its mint and freeze authorities, its extensions, what share of the supply this market's vault holds, and its trust flags.
     SOL and USDC read "Named by Aviary. It names SOL and USDC itself, and no other token."
- Since #263 the facts, the explanation and the forms each have a tab, the facts' parts side by side where the tab is wide enough; until then the forms sat on the left of a lower band and the facts panel on the right ([#123](https://github.com/imDev2023/testing-pipeline/issues/123), `PIPESCOPE-121`).
- **A product's panel**: when the market's strategy is one of our products, its panel has a tab of its own named by the product ("Taxes", "Buy wall AMM", "Lending AMM", "Counterflow"), after Canary's checks and before the facts, and its own forms under Actions after the strategy's, from a registry in `terminal-web` keyed by strategy program (`PIPESCOPE-147`, `apps/terminal-web/src/products/registry.ts`); no other market shows them; a product may name the metadata forms its own fill in, which Actions then leaves out, and give its own create form, which the create-market page shows in place of the metadata's (`PIPESCOPE-162`).
- **After an upgrade** ([`pipescope.md`](pipescope.md), When a strategy is upgraded): the notice "Upgraded on <date>; tests and explanation for this version are pending." sits under the page's head, and Canary's part and the explanation each read as pending until the new version has its own.
  As built (`PIPESCOPE-150`): the notice is shown while the strategy's current version has no Canary result of its own and an older version is recorded: on a market page created before the upgrade until that market has one, since a market made since never saw the version before, and on the strategy page until any of its markets has one; the date is the day the upgrade's transaction landed, or the day Aviary first saw the version when that transaction is not found yet.
  The explanation's own part reads as pending until it exists ([Aviary: the explanation on the pages](https://github.com/imDev2023/testing-pipeline/issues/127)): as built, it says "No explanation for this version yet." until the new version's key has its explanation, and from then on the notice reads "Upgraded on <date>; tests for this version are pending." until Canary's results arrive, so it never contradicts the explanation below it (`PIPESCOPE-159`).

### Arriving from Telegram

What [`pipescope-telegram.md`](pipescope-telegram.md) asks of the pages, and where each sits.
None of it was in the prototype, which was shown before that spec landed.

- **A trade link** fills the trade box from `in`, `out` and `amount` in the page's address, and the box then asks for a quote as if the trader had typed.
  A value that fails its check is ignored without a message.
- **On a phone with no wallet**, the trade box's button and the header's wallet button both open a short list in place of "Connect wallet": "Open in Phantom", "Open in Solflare" and "Open in Backpack", each a link that reopens the same address, parameters kept, in that wallet's browser.
- **"Get alerts in Telegram"** is a link in the head of every market page and strategy page, beside the explorer link.
- **The official bot and channel** are named in the footer of every page.
- The last two appear only when the API returns a handle, so nothing links to a handle that does not exist yet.

As built by [#130](https://github.com/imDev2023/testing-pipeline/issues/130) on 2026-12-04:

- **A trade link that partly passes** (`PIPESCOPE-285`): each mint must be one of the market's and the two must differ, or that mint is ignored; a side the link leaves out, or whose mint failed, is the box's own pair, the other way where the link takes that pair's mint; the amount is of the input mint, so it counts only with an input mint that passed and only when it would be quoted as typed.
  The box reads the link when it opens, and opens afresh when a new link for the same market arrives without a page load; the link stays in the address, so the chooser below reopens it.
- **Which browser is a phone's** (`PIPESCOPE-286`): one whose own word (`navigator.userAgentData.mobile`) says so, or whose user agent names Android, iPhone, iPad, iPod, Mobile or Telegram, or a Mac with a touch screen (an iPad asking for the desktop site); with no Solana wallet there at all, the wallet menu opens the chooser; a phone that finds a wallet (inside a wallet's own browser) gets the ordinary menu, and one whose wallet cannot sign on devnet is told to point it at devnet, as a computer is.
- **The chooser's links** (`PIPESCOPE-287`): under the line "No wallet in this browser. Open this page in your wallet's own browser, where you can connect and sign:", "Open in Phantom", "Open in Solflare" and "Open in Backpack", each its wallet's browse link (`https://phantom.com/ul/browse/`, `https://solflare.com/ul/v1/browse/`, `https://backpack.app/ul/v1/browse/`) with the page's whole current address and the site's origin as the referrer, each URL-encoded whole, from `PHONE_WALLETS` in terminal-web's config module, where a wallet found not to open from Telegram is switched to "Copy this page's address and paste it in its browser" with a Copy button.
- **The handles** (`PIPESCOPE-288`): `GET /v1/telegram` answers `{ bot, channel }` from terminal-api's vars `TELEGRAM_BOT_HANDLE` and `TELEGRAM_CHANNEL_HANDLE`, empty in the local run and the deployment alike; a value that is not a Telegram handle (five to 32 letters, digits and underscores from a letter, a bot's ending in "bot") is answered as none and logged; the route is Aviary's own running, off the public API page; the web Worker keeps the answer for five minutes (`TELEGRAM_HANDLES_KEPT_MS`), gives up on a read after two seconds (`TELEGRAM_HANDLES_READ_MS`), and when the API cannot be read shows no Telegram link and asks again after 30 seconds (`TELEGRAM_HANDLES_RETRY_MS`); the footer's line is streamed, so no page waits for it.
- **Where the links sit** (`PIPESCOPE-289`): "Official on Telegram: the bot @handle and the channel @handle" is a line under the footer's links, naming only those that exist; "Get alerts in Telegram" is a chip after the market's address, Copy and Explorer in a market page's head, and a way on beside "See its markets" in a strategy's summary card; every Telegram link opens `https://t.me/` in a new tab, the alerts link with the page's address as its start parameter.
- The end-to-end suite starts its API with a test environment's handles, so it checks every Telegram link; the deployed suite checks that the deployment, whose vars are empty, links to no Telegram address.

## Strategy page

Laid out in #261's card system by [#264](https://github.com/imDev2023/testing-pipeline/issues/264) on 2026-11-29, as the owner's approved mock-up drew it (`PIPESCOPE-218`): a summary card and a stat strip across the page, then a main column beside a side column, which open into one column at 1080 px and narrower.

1. **Summary card**, under a way back to every strategy ("Strategies / its name"): a tile with two letters from its name; the strategy's name, with its description under it, both in the author's style (`PIPESCOPE-120`), or its short address and "Metadata unavailable, so it is listed under its address" ("Metadata not read yet" before its metadata is first fetched), or, when a published source names it, that name set plainly with "Metadata unavailable, so Aviary lists it under the name its published source gives it" (`PIPESCOPE-208`); its card's one-line summary in Aviary's plain words between the name and the description; chips saying whose card it is ("Aviary's own", "Not ours: Aviary's reading", "No card yet"), who can upgrade it ("Upgradeable", "Frozen"), its metadata's status and its short address with Copy and an explorer link; the upgrade notice while a new version has no results yet; and two ways on, "See its 17 markets" and, when its metadata describes a create form, "Create a market"; "Get alerts in Telegram" joins them once the bot exists.
2. **Stat strip** (`PIPESCOPE-220`): six figures, each with a note: its markets (registered on), Canary's round trip on its markets ("86.7 to 91.6%", back, across its markets), its stranded markets, its fees, what a swap on any of its markets pays, Pipeline's fee, its card's own and Aviary's added up as a market's head adds them ("0.5% to 3.75%", the parts under it; [What a swap pays](#what-a-swap-pays); until #398 Pipeline's 0.25% and the strategy's own alone, "0.25% + 0.25% to 3%"), this version's date (its slot) and its verified build ("Verified", built from commit 410f4b3, or "Not verified", no build of its source matched; `PIPESCOPE-261`, #290: a bare "None" read as an empty value), which the program's facts say the same way; a figure Aviary has not measured is said in words ("Not run", "Not read"), never drawn as a zero.
3. **Main column**:
   - **What this strategy is**, its card's five sections and what Aviary measured as tabs (`PIPESCOPE-219`), with the decisions or sources under them ([Strategy cards](#strategy-cards));
   - **Its markets**: the feed's table without the strategy column, its newest ten, ten more at each "Show 10 more markets" (`PIPESCOPE-223`);
   - **What Canary saw on this version**: one sentence first ("Canary traded a private copy of each of this version's 8 markets on 10 Nov 2026, as a trader would. 6 of 8 cannot be read by this version."; the ordinary trade's return and "Canary detects; it cannot prove a strategy safe." are the side card's since [#308](https://github.com/imDev2023/testing-pipeline/issues/308)), then one line for each check, in the checks' fixed order: its plain name ("Buy, then sell straight back") and how many of the version's markets got each outcome ("fail, 6 of 8", "pass, 2 of 8", "not run, all 8 markets"); every line opens to what its check does, and a line with a fail or a warn to the sentence and to the markets it holds for too, each linked (`PIPESCOPE-321`); the If an authority acts part, last, opens with "What happens if a power over a market is used, not how the markets are now.";
   - **Version history**: one row for each strategy version, newest first, with its date, its slot and a link to the transaction; the newest reads "Current: this page's results and explanation are for it.", and an older one "Replaced by an upgrade." (#308), keeping its own results, labelled as that version's.
4. **Side column**:
   - **What Canary saw** in short (`PIPESCOPE-221`): how many of its markets Canary has results for under the current version ("17 of 17 markets checked"), those markets counted by the lead result each one's row shows, as one bar with the counts beside it in words (nothing flagged, warn, fail, refuses every trade), the ordinary round trip's range in a sentence ending "Canary detects; it cannot prove a strategy safe.", and a link to every check above; a count of markets, never a score of the strategy (`PIPESCOPE-71`);
   - **Its program**: the program; who can upgrade it; the current version's slot and date; its code hash; the verified build; the metadata's status, with the link itself as plain text; when it was registered and the listing fee paid; its markets; its trust flags; and its instructions beyond Pipeline's own, with the line "Found by name in the deployed program. People call these on the strategy directly, outside the router; Canary lists them, never calls them."; under it, "Read from the chain by Aviary. No score, and no verdict." (#308);
   - **Explanation**: presentation A.
5. **One column** at 1080 px and narrower, in this order: the summary card, the stat strip, the card's tabs, its markets, what Canary saw in short, its program, its explanation, every check, its versions.

- As built ([#400](https://github.com/imDev2023/testing-pipeline/issues/400), [`PIPESCOPE-331`](../decisions.md#pipescope-331-a-description-that-repeats-its-cards-summary)): a sentence of the author's description that the card's summary above it already says, whole or as one of its clauses, is left out of the description shown, so our buy wall AMM's "a port of IMD's Pool4 design" is read once, in the summary; a description with nothing left is not shown, and the pinned metadata stays as it is.
- As built (`PIPESCOPE-161`, [#127](https://github.com/imDev2023/testing-pipeline/issues/127), moved by #264): the explanation sits under its program's facts in the side column, and after them in the one column at 1080 px and narrower; in the full explanation a stated point has a solid bullet, an inferred one a hollow bullet and the word "inferred", and an author point a bullet and a sentence in the author's colour, upright since only Literata's upright face is served, with "the author's words" beside it, under a key to the three.
- The layout that was drawn and not chosen was a grid of markets against checks.
  It needs a pointer to read a cell, which a phone does not have, and a strategy with 23 markets does not fit one.

## Strategy cards

Added by [Aviary: plain-language explanations of each strategy](https://github.com/imDev2023/testing-pipeline/issues/234) on 2026-11-28, so a newcomer can tell what each strategy is, how it works and whether it fits them.

- **What a card says**: a one-line summary, then five short sections, "What it does", "Price and fees", "Who it is for", "What to watch for" and "Who can still change it", each a few plain sentences (`PIPESCOPE-172`).
- **Whose words**: a card is Aviary's own writing, so it is set plainly, never in the serif or the author's style, under a line saying whose words it holds (`PIPESCOPE-175`):
  - one of ours: "Our own product, described from its spec.", with the decisions that set its numbers named under it;
  - a strategy that is not ours: "Not ours: Aviary's reading, from the sources below as checked on 28 Nov 2026; it can fall out of date.", with every source it was checked against linked under "Checked against";
  - a strategy with no card: "Aviary has no card for this strategy yet. It is not ours, and Aviary writes nothing it cannot check."
  - (Shortened by [#308](https://github.com/imDev2023/testing-pipeline/issues/308): the strategy's name stands beside each line already, and what the generic card shows is plain from it.)
- **What Aviary measured**, under every strategy's card, read with the page: who can upgrade its program, and what Canary's latest run on its current version saw (the ordinary round trip's range and its stranded markets), ending "Canary detects; it cannot prove a strategy safe." (`PIPESCOPE-174`).
- **Where it shows** (`PIPESCOPE-173`):
  - on the strategy page, as a card titled "What this strategy is" at the head of the main column, its sections and what Aviary measured as tabs, its summary leading the page's summary card instead (#264);
  - in each market page's head, under the strategy's name: the line saying whose words, the summary, and the rest under "How this strategy works", closed;
  - on a contained token's home market, the containment hook's card under the tax AMM's while the containment panel's latest read shows a token contained, so it leaves the head when the token unlocks, without the measured lines, since the hook is not a strategy;
  - on the create-market page, the chosen strategy's card as a panel above its create form, its sections as tabs too.
- **What a third-party card may say** (`PIPESCOPE-176`): never a count Canary's next run can change, which the measured lines carry; only what was checked against the strategy's own metadata, its published source, its behaviour in a devnet transaction or Canary's results; a claim its author makes that could not be checked is attributed to the author and said to be unchecked; a strategy that cannot be read well enough gets the generic card rather than a guess.
- **One module**: every card lives in `apps/terminal-web/src/content/strategyCards.ts`, keyed by program address; a strategy missing there gets the generic card, and our cards take their numbers from each program's published constants (`PIPESCOPE-172`).
- **A name from a published source** (`PIPESCOPE-208`, added by [#253](https://github.com/imDev2023/testing-pipeline/issues/253), widened by [#275](https://github.com/imDev2023/testing-pipeline/issues/275)): a strategy a published source names (its README, repository or PR, its author's metadata document even when Pipeline's validator refuses it, or, with none of those, its registered metadata link and its program's own words, which its card cites) is listed under that name, plainly and marked "Named by Aviary", while its metadata gives none, the names kept in `AVIARY_STRATEGY_NAMES` in `apps/terminal-api/src/config.ts`, which search matches too.
  On 2026-12-01 those are MetalLegBob's "Pipeline UBC", "Pipeline's example constant-product pool" and "Pool4" (Pipeline UBC's graduation pool, named by its metadata link `pool4.json` and its program's own error "Pool4 trades exact-in only") and Heisenburgirs' "Gacha curve", "Launch curve" and "Perp-backed curve" (their metadata gists' names, which Pipeline's PRs 1 to 3 share).
  Every strategy with a card of its own has a name, from its metadata or from that list, which the end-to-end walk of every strategy's card checks; only a strategy with neither, such as `9mAV3p...a1UF`, whose metadata and source are gone, keeps its address.
- **After an upgrade** (`PIPESCOPE-334`, added by [#414](https://github.com/imDev2023/testing-pipeline/issues/414)): when a strategy with a third-party card is upgraded to a new published version, its card is checked again against that version's README and source, at the commit devnet's errors point to, and on devnet, with a devnet transaction for each new rule a trader meets where one can be sent.
  It cites that commit and the upgrade, dates the upgrade that left older markets unreadable rather than calling it "its last upgrade", and says no more words than before, in its sections and with its sources, so new rules replace sentences ([#308](https://github.com/imDev2023/testing-pipeline/issues/308)).
  Pipeline UBC's card states version 1.4 (`aa953c9`), upgraded and checked again on 19 Dec 2026 ([#457](https://github.com/imDev2023/testing-pipeline/issues/457)); its example pool's and graduation pool's cards cite Pipeline 0.5.1 (`e36d40b`) and UBC 1.3 (`ec69344`), since both programs were last upgraded on 14 Dec 2026 and checked again on 16 Dec 2026.
- The AI explanation stays below the card and unchanged; its evidence and a card must not contradict each other, so our cards' warnings repeat the risks our products give the explainer (`EXPLAINER-29`).

## Wallet page

- **Not connected**: one sentence saying what the page shows, and the "Connect wallet" button.
- **Head**: the whole address with Copy, the SOL balance, an explorer link and "Disconnect".
- **Unwrap**: when the wallet holds wrapped SOL, an offer naming the amount, with "Unwrap", which simulates closing the wrapped SOL account, shows the SOL that would come back, and then asks the wallet to sign.
- **"What you hold that trades on Pipeline"**: each token, its balance, and the markets it trades on, linked.
  Beneath: "1 token in this wallet is not listed because no Pipeline market trades it. Balances are in tokens; there are no dollar prices on devnet."
- **"Your swaps through Pipeline"**: when, the market, paid, received, the fees, each in the mint it was taken in, and a link to the transaction, paid and received counted as Trades counts them ([`PIPESCOPE-194`](../decisions.md#pipescope-194-what-a-trades-paid-and-received-count)).
  Beneath: "Every swap this wallet made through Pipeline's router, on Aviary or anywhere else. Trades that bypass the router leave no swap event and are not here."
- As built ([#122](https://github.com/imDev2023/testing-pipeline/issues/122)):
  - wrapped SOL is not listed among the tokens: the offer names it, "Wrapped SOL" its panel, and "Unwrap" closes the wrapped-SOL accounts the wallet owns into it, empty ones too for their rent, as many as one transaction holds, the rest offered again after (`PIPESCOPE-152`);
  - the tokens listed are those the wallet holds a non-zero balance of that a market Aviary has indexed trades, ordered by the name shown, each with its markets as pairs, base first, newest first, each pair the one the token trades in that market (the token against the market's quote mint, so a Counterflow market's BEAR is listed under "Short X / QUOTE", never "X / QUOTE"; `PIPESCOPE-201`), and where two of a token's markets trade one pair, each with ", market" and its short address after the pair; tokens no market trades are counted, empty token accounts not at all (`PIPESCOPE-153`);
  - each pair's link is underlined by its box, one rule running under the token marks inside it, which a text underline skipped, and an amount's short address sits on its figure's baseline ([#401](https://github.com/imDev2023/testing-pipeline/issues/401));
  - each swap's market is its pair, base first, linked; its fees are Pipeline's in the fee mint and, when charged, the integrator's in the input, named "Aviary" when it is Aviary's fee wallet; 40 swaps show, with "Show earlier swaps" beneath.

## Create market

- **Head**: "Create a market", and "Fill in a registered strategy's own create form, with mints that already exist. Aviary creates no tokens and registers no strategies." (shortened by [#308](https://github.com/imDev2023/testing-pipeline/issues/308)).
- **"Choose a strategy"**: every registered strategy, by name and short address, with how many markets it has and who can upgrade it.
  One with a create form opens it.
  One without says why: "No create form: its metadata is unavailable (the link could not be fetched)."
- **Choosing a strategy** brings its create form into view, with the strategy's card just above it, and moves the focus to it, holding it there while the form loads unless the reader scrolls first ([#401](https://github.com/imDev2023/testing-pipeline/issues/401), `PIPESCOPE-324`); the chosen strategy's button then reads "Its create form is below".
- **Above the create form**, the way on for a creator with no token: "Every create form takes tokens that already exist, and Aviary makes none. No token yet? The guide says how to make one on devnet.", linking the guide's create step, which gives the three `spl-token` commands that make a devnet token, give the wallet an account for it and mint into it (`PIPESCOPE-324`).
- **The create form** is built like an action form: the instruction it calls and whether it could be checked, the author's labels marked as the author's, every account it touches, then simulate, review and sign.
- A mint is entered by address, and its facts appear beneath the field as soon as it is read, so a creator sees what they are about to list.
- After the market is created, the page links to its market page.
- When no strategy has valid metadata, as on devnet on 2026-11-10, the page says so above the list: "No strategy on devnet has valid metadata today, so none offers a create form here. Their markets were created from their authors' own tools."
- As built in [#75](https://github.com/imDev2023/testing-pipeline/issues/75): the tax AMM's own create form, in place of its metadata's (`PIPESCOPE-162`), is its launch form ([`tax-amm.md`](tax-amm.md), In Aviary).

### What your settings earn

Added by [Aviary: a fee and earnings calculator on the create forms](https://github.com/imDev2023/testing-pipeline/issues/306) on 2026-12-04, so a creator sees what their settings mean in money before signing.

- **Where** (`PIPESCOPE-272`): a panel, "What your settings earn", under the fee fields of every create form Aviary builds for a strategy whose fees it can work out: the tax AMM's launch form, the buy wall AMM's and the lending AMM's create forms, and the metadata create forms of Counterflow and Sniper Tax Launch, the two strategies not ours whose create forms take fee parameters.
  A strategy without a fee model in Aviary gets no panel, never a guessed one.
- **What it shows** (`PIPESCOPE-272`): a daily volume the creator types, in the market's quote mint; a choice of trade size; and one table, "Who receives what", with a row for each receiver of the strategy's own fee or tax (each tax recipient by its slot and wallet, the suite share, the burn; the buy wall's designer and suite shares, its buy wall and its fee recipient; the lending AMM's LPs; Counterflow's fee recipient; Sniper Tax Launch's creator and protocol), then Pipeline's fee and Aviary's fee, then "In all"; its columns are what a buy of the chosen size pays each, what a sale of that size pays each, and what each would receive a day and a month at the typed volume.
  It says plainly that the figures are an estimate at the volume typed, not a promise.
- **Its sizes** (`PIPESCOPE-274`): 0.1, 1 and 10 SOL, or 10, 100 and 1,000 USDC, opening at the middle one.
  A buy's size is everything that leaves the wallet, fees included, as the trade box counts an amount typed; a sale's is what the tokens sold fetch before any fee or tax is taken.
  The panel works out markets quoted in SOL or USDC, the quotes Aviary names itself; a metadata form whose quote mint is another token says that the estimate covers SOL and USDC quotes only.
- **Its volume** (`PIPESCOPE-273`): it opens at the median day of the strategy's live markets in the same quote mint, said as such ("The median day of this strategy's 3 markets that traded in SOL in the last 7 days"): a market is live when it traded in that mint within the last 7 days, and its day is its volume over those days, as the feed counts volume, divided by 7, read from `GET /v1/strategies/{program}/volume`.
  The feed counts what reached a market on a buy and what it paid out on a sale, after the router's fees and the strategy's own, while the panel sizes a buy with its fees and a sale before them, so on a market with a large fee or tax the volume opens a little low; it is a starting figure to change.
  When none traded, it opens at 10 SOL or 1,000 USDC, said as a round figure to change.
- **A day and a month** (`PIPESCOPE-275`): half the volume is taken as buys and half as sales, every buy paying in the quote mint, so carrying Aviary's fee, and none by a wallet the strategy exempts; a month is 30 days.
- **Every rate from its one place** (`PIPESCOPE-276`): the strategy's rates and shares from the form's own fields, read with the form's own validation, so the panel shows nothing the form would refuse and says the form's reason instead; the shares fixed in a program (the tax AMM's suite share, the buy wall's designer and suite shares) from its published constants; Pipeline's fee and Aviary's from `GET /v1/fees`; Sniper Tax Launch's protocol share from its settings account, read by `GET /v1/sniper-tax/create`, since it is set there for each new pool and not in the form.
  None is written into the panel.
- **The arithmetic** (`PIPESCOPE-276`): each strategy's own fee or tax is worked out as its program works it out, each part rounded as the program rounds it, in `apps/terminal-web/src/earnings/models.ts`, and Pipeline's and Aviary's as the router does, with `terminal-api`'s own fee arithmetic; ours are written from `programs/`, Sniper Tax Launch's from its published source, and Counterflow's, whose source is not published, from what its devnet pool did.
  Pipeline takes its fee on a sale into wrapped SOL out of what the sale brings back, and on any other market in the token sold (`BAR-44`); Aviary's fee is charged only on buys paid in SOL or USDC.
  A part paid in the token (a tax taken in the token, the lending AMM's LP fee on a sale, Pipeline's fee on a sale on a USDC market) is shown in the quote mint at the trade's own price, marked "about", and so is any part worked out from one (Pipeline's fee out of what such a sale brings back).
  Sniper Tax Launch's figures are at its end rate, which every buy after the tax window pays, with a line saying the rate it starts at and how long it falls for.
- **Checked against the chain** (`PIPESCOPE-276`): `apps/terminal-web/test/earnings-trades.test.ts` holds each fee model against a real devnet trade of each strategy, a buy and a sale made through Aviary's hosted API and recorded by `apps/terminal-web/scripts/record-earnings-trades.ts`: every part the panel shows for that size equals, to the lamport, the signature's balance changes and what the market booked in its state account; a part paid in the token equals the program's own figure in the token, and its value in SOL is within a lamport in a thousand.

## Search

- The search box is in the header of every page.
  Results appear as the reader types, 220 ms after the last keystroke, and on Enter, on a page whose address holds the query.
- Results are grouped as Strategies, Markets and Mints, each with its count, and at most 20 a group, with "The first 20 of 34. Type more of the name or the address to narrow it." (as built; the prototype's "Type more of the address" missed groups matched by name).
- **Names** match anywhere and in any case: a strategy's name from valid metadata, and a token's symbol and name.
- **Addresses** match exactly as typed, from their start or their end, the two parts people copy or remember: a strategy's program, a market, a market state or a mint.
  Base58 is case-sensitive, so "AbC" and "abc" are different addresses.
- A mint's result names the markets it trades on, linked.
- Beneath the mints: "Token names are each token's own claim. Aviary names only SOL and USDC itself, and marks no other token as verified, so check the mint address."
- **Nothing typed**: what can be searched for, with three examples that work.
- **No match**: "Nothing registered with Pipeline on devnet matches <query>.", and that a token trading on no Pipeline market does not appear and two tokens can share one name.

## Fees and Devnet help

- **Fees** is one table and three short parts.
  - The table has a row each for the Pipeline fee, the Aviary fee, the strategy's own fees and taxes, and the Solana network fee, with its rate, when it is charged and who gets it.
  - "An example": 1 SOL paid for a token, with what goes into the market and what each fee takes.
  - "What carries no Aviary fee": swaps paid in any token other than SOL or USDC, a strategy's own actions, and creating a market.
  - "What the fee cannot do": the swap is built from exactly the rate on screen, every swap is simulated before signing, and Aviary never holds tokens or keys.
  - Every rate on the page is read from the API, and Pipeline's own from the router's settings; none is written into the page.
- **Devnet help** has four parts: "Point your wallet at devnet", with the steps for Phantom, Solflare and Backpack; "Get devnet SOL", naming Solana's web faucet; "Get devnet USDC", naming Circle's faucet and the devnet USDC mint; and "What is different on devnet", which says there are no dollar prices, that an upgrade can leave older markets unreadable, and that nothing here says anything about a later mainnet version of the same program.
  Aviary has no faucet of its own.
  The faucets named are checked on the day the page ships and kept in one content file, because which of them work changes ([Checked facts and open checks](#checked-facts-and-open-checks)).

## Public API page

Added by [Aviary: a public API page for other terminals](https://github.com/imDev2023/testing-pipeline/issues/276) on 2026-12-01, because other terminals built on Pipeline need the reads Aviary's API already serves and nothing told them it exists or how to use it.

- **One page** at `/api`, "Aviary's API", linked from every page's footer and from the guide's questions ("Can my own terminal read what Aviary reads?") (`PIPESCOPE-255`).
  It reads nothing with the page, so showing it costs the API and its database nothing.
- **What it says first** (`PIPESCOPE-253`): what the API is for, then four plain statements: devnet only; no key and no sign-up, any origin; no uptime promise, unstable until v1; and that it is Aviary's own index of Pipeline, not Pipeline's hosted API, whose router and SDK stay the source of truth.
- **Its parts**: the base URL, the hosted devnet deployment's (`PUBLIC_API.url` in `terminal-api`'s config module), with what every answer is (JSON, amounts as strings of smallest units, times in ISO 8601 UTC, errors as a sentence); the read limits (`PIPESCOPE-90`, as `RATE_LIMITS`, which a test keeps equal to `wrangler.jsonc`'s bindings) and what a 429 means; paging, with each list's `PAGE_LIMITS`; how old a shared answer may be (`SHARED_ANSWERS`, `PIPESCOPE-248`) and how a stale one is marked (`PIPESCOPE-250`); what Canary's fields mean, with the rule that Canary detects and never scores (`PIPESCOPE-66`, `PIPESCOPE-71`); then every read, grouped (Pipeline as a whole, strategies, markets, Canary, traders, token images), each with what it is for, a table of its path values and query parameters (each one the route refuses a request without marked required, which the catalog says and a test checks against the route), its example request with Copy, and the example answer recorded from the hosted deployment in a box that scrolls inside itself; and last, the GET routes left off and why.
- **Which reads it documents** (`PIPESCOPE-253`): Aviary's own index of Pipeline, the reads answered from what the indexer keeps in Postgres, Canary's records and the token images Aviary keeps: the overview, the router's versions, search, the strategies with their versions, instructions, forms and explanation, the markets with their facts, trades, candles and launch progress, Canary's results per market and per strategy version, a trader's trades, and a token image.
  Left off, each named with its reason: a product's panel on the market page; reads of the chain at the moment, made through Aviary's own RPC for its trade box, wallet page and create form, which a terminal makes through its own; Aviary's own running (health, indexer, keeper, its fee, Canary's next runs); the live rooms; and every POST, which builds or sends a transaction or reports a fault.
- **Built from the code** (`PIPESCOPE-254`): the catalog is `terminal-api`'s `src/publicReads.ts`, beside the routes, with each read's zod schema, query parameters and example request; `test/public-reads.test.ts` fails when a GET route the app serves is in neither the catalog nor the list left off, when an entry names a route the app no longer serves, or when an example asks for another route or a parameter the entry does not list.
  The example answers are recorded from the hosted deployment by `pnpm --filter terminal-api examples:record` into `apps/terminal-web/src/content/apiExamples.ts`, every list cut to `PUBLIC_API.exampleItems` (2), and the web app's tests fail when one is missing, extra, untrimmed or no longer accepted by its route's schema; the deployed suite asks each example request as the page shows it of the hosted deployment and checks the answer against its schema and the example's fields.
  The Canary roll-up example names the tax AMM's version that `deployments/devnet.json` records as deployed last, so an upgrade moves it; the recorder refuses, and the deployed suite names, an example whose answer an upgrade has staled: a version no longer current, a market stranded or one whose state can no longer be read (`PIPESCOPE-343`, since #440).
- **The words** live in `apps/terminal-web/src/content/api.ts`, keyed by route, so a read with no words, or a parameter with none, fails the type check; no figure is written into them, each comes from `terminal-api`'s config module, and a test fails on a digit.

## Welcome and guide

Added in [Aviary: the welcome page and the how-to guide](https://github.com/imDev2023/testing-pipeline/issues/233) on 2026-11-28, because Aviary goes to MetalLegBob and his peers to test, and someone who opens it for the first time must understand what it is, whether it fits them and how to use it.

- **The welcome** sits above the feed on the home page and carries the page's heading (`PIPESCOPE-189`).
  Since #261 it is a short hero (`PIPESCOPE-211`): the heading, what Aviary is (a terminal for Pipeline's permissionless markets on Solana devnet, with Canary's checks on every strategy's markets), one first step, and why it is safe to try (devnet only, no keys held, Canary) as three short facts, beside a card of Pipeline's live numbers.
  The card, read from `GET /v1/overview` with the page, shows how many markets and strategies Pipeline has, the SOL its markets moved in the last 24 hours and in how many trades, how many markets Canary has results for, and what the lead result of each market's latest run found, as one bar and the same counts in words: nothing flagged, warn, fail, refuses every trade.
  These are counts of markets across Pipeline, never of one market's results, so no market is scored.
  What Pipeline is, who Aviary is for and what the explainer is (without promising an explanation on every strategy) sit one click away, behind "Learn how Aviary works"; under it comes the one-line note for MetalLegBob and his peers.
  It is always shown; the feed follows it under its own heading.
- **The one first step** is "Start with the guide" (`PIPESCOPE-193`).
- **The guide** is one page at `/guide`, linked from the header of every page and from the welcome (`PIPESCOPE-190`).
  It has its contents first, then seven steps, each naming the page it happens on with a link: set a wallet to devnet and get devnet SOL (with Devnet help's own wallet steps and faucet, from its content file), browse markets and strategies, read what Canary saw (with the five outcomes drawn as the pages draw them), trade through the trade box, launch a token's market or create a market, press a due keeper job, and read the wallet page.
  After the steps come the words a newcomer meets, worded from [`GLOSSARY.md`](../../GLOSSARY.md), the questions they ask first, and the note for MetalLegBob and his peers with links to the decision register and the repository.
- **Each step shows a screenshot** of the part of its page it talks about, in the theme the page is in (`PIPESCOPE-191`).
  The shots are taken by Playwright at twice the pixels, as WebP files in `apps/terminal-web/public/guide/`, with their sizes in a generated module so an image never moves the page.
  Each comes from where it shows the step as a newcomer meets it: the hosted deployment for the feed, Canary's results, the trade box and Create market, since Canary runs there on every market and the local run holds Canary's records for five; the local run on the recorded devnet fixtures for the header, which must show the branch's own links, for due keeper jobs, which the recording holds, and for the test wallet's wallet page.
  A wide part (the feed's table, Create market's list, the wallet page) is drawn under the step's words across the whole step; the others beside the words.
  `pnpm --filter terminal-e2e guide:screenshots` takes them all again whenever a page they show changes its look, once that change is deployed.
- **The words** of the welcome, the guide, its words and its questions live in one content module, `apps/terminal-web/src/content/guide.ts` (`PIPESCOPE-192`).
  Every sentence is true of the deployed Aviary on the day it ships: no feature is named that is not built, nothing is promised for mainnet, and no policy value (a fee, a band, a limit) is written into the copy; the pages that own those values show them.
- **As a newcomer found them** ([#245](https://github.com/imDev2023/testing-pipeline/issues/245), from #233's newcomer test): the welcome explains Canary where it first names it and says in plain words what Aviary does with a strategy's metadata; the guide explains the price subscript among its words (`PIPESCOPE-197`), names each market it links by its pair as the market's page heads it and the strategy card's parts by the card's own headings (`PIPESCOPE-200`), says where a market page keeps What Canary saw and links straight to it (`PIPESCOPE-199`), and pictures Canary first on the market of the first trade, where no check failed, with a fail from another market as a captioned example under it (`PIPESCOPE-198`).
- The plain-language explanation of each strategy is [its own ticket](https://github.com/imDev2023/testing-pipeline/issues/234); the guide points to the strategy pages and does not explain strategies itself, and its create step links to the guide to choosing a strategy ("Choosing a strategy" below).

## Choosing a strategy

Added by [Aviary: a guide to choosing a strategy](https://github.com/imDev2023/testing-pipeline/issues/266) on 2026-11-29, so a launcher or a trader can choose the strategy that fits their goal: how to use each, when each fits and how they differ.

- **One page** at `/guide/strategies`, "Choose a strategy" (`PIPESCOPE-214`): its lede and three notes (suggestions say which strategy fits a goal, never that one is safe or better, since Canary detects and never scores and nothing is ranked; a strategy not ours is Aviary's reading and can fall out of date; devnet only, no keys held), its contents, then "When to use which", "Side by side" and "Each strategy".
- **Where it is linked** (`PIPESCOPE-214`): from the how-to guide's create step, from a line above Create market's list and "How it compares" beside each strategy there, and from each strategy page's head, each to the strategy's own section; its head, under the notes, leads on to the single-use AMM offering for a design no listed strategy fits ([#339](https://github.com/imDev2023/testing-pipeline/issues/339), `SINGLE-13`); on the page the header's Guide is marked as the section it is in (`aria-current="location"`).
- **When to use which** (`PIPESCOPE-216`): questions a reader answers ("Do you want a tax on your token's trading, paid to wallets you name?", "a floor of SOL under the price?", "idle liquidity earning in Kamino?", "a way to short a token?", "a bonding curve that graduates into a pool?" and four more), each leading to the listed strategies that fit, each linked to its section with why it fits; a fit the feed does not list is left out, and a question with none left is not shown.
- **Side by side** (`PIPESCOPE-215`): one row for each strategy the feed lists, in the feed's order, on its own fees and taxes, its liquidity, who can change what, who can upgrade it, exact in or out in Aviary, its own actions with keeper jobs marked, and what Canary's latest run measured across its markets; the table becomes labelled blocks on a phone, as every table does.
- **Each strategy** (`PIPESCOPE-214`): a section at its own anchor with its name, short address and links to its strategy page and create form, whose words it holds (as the cards say, its sources on its strategy page), its card's summary, and its parts: how a market works, make a market, trade it, its own actions, what it costs (Pipeline's and Aviary's fees as `GET /v1/fees` gives them, its own, the network fee), who can still change it (who can upgrade it, then its card's lines), what to watch for, and what Canary measured.
- **One module** (`PIPESCOPE-217`): every word in `apps/terminal-web/src/content/strategyGuide.ts`, keyed by program address; what a strategy is, how it works, what to watch for and who can change it are its card's, shown, not repeated; no figure is written into the words: our products' come from their programs' constants, the third-party figures from `THIRD_PARTY_TERMS` in the cards module, and the upgrade key, Canary's figures and the fees are read with the page.
- **A strategy with no entry** gets a generic section and a row of "Not read." beside what Aviary measured (`PIPESCOPE-217`); `tests/terminal-e2e/src/strategy-guide.spec.ts` fails on the recorded fixtures when a strategy is listed without an entry, and on live devnet checks a new one shows the generic section.
- **As a newcomer found it** (#266's newcomer test, 2026-11-29): each row names its strategy with its short address too, as Create market lists a strategy without a name of its own; the Tax AMM's row and its question say the recipients share what is left after Aviary's suite share; and a strategy a question leads to is underlined as a link whether its name is the author's or Aviary's.

## Token names and images

- A token is shown by the symbol from its mint's own metadata, in the author's style, with the mint's short address beside it ([`pipescope.md`](pipescope.md), Tokens and prices).
  A mint with no metadata is shown by its short address alone.
- SOL and USDC are named by Aviary, plainly, with marks that ship with the app.
  As built (`PIPESCOPE-125`): marks Aviary draws itself in the page's ink at 20 px, three slanted bars for SOL and a ringed dollar sign for USDC, since the brands' own logos would bring colours the page never uses.
- As built (`PIPESCOPE-122`): the name is read from the mint's Token-2022 token metadata extension, or else its Metaplex metadata account, and kept as the author-text normaliser leaves it, the symbol capped at 16 characters and the name at 64; a token that gives no symbol is shown by its name.
- **A token's image is shown**, 20 px square, beside its symbol wherever the symbol appears.
  Its box has a fixed size, so no row's height depends on an author's file.
- An image is an author's claim like the name: it gets no border, tick or mark of ours, and the short address stays beside it.
- **A reader's browser never asks an author's server for anything.**
  `terminal-api` fetches the image named by the token's metadata once, under the metadata fetcher's limits ([`pipescope-architecture.md`](pipescope-architecture.md), Metadata fetcher), and serves its own copy.
- Only PNG, JPEG and WebP are kept, told by the file's first bytes and not by what the server claims, and at most 1 MB.
  SVG is never kept, since it can carry script.
- The copy is served with its type fixed, with `X-Content-Type-Options: nosniff`, and from a path that runs no script.
- A token whose image is missing, too large, of another type or unreachable shows no image and no placeholder.
- The alternatives were leaving images out, and linking to the author's file, which would tell the author who looked at a market and when, and let them change the picture for each viewer.

### Token avatars on the feed

- Since [#262](https://github.com/imDev2023/testing-pipeline/issues/262) a market's row draws its pair as its base token's avatar, 28 px, with its quote token's at its lower right as a 14 px dot too small for its characters, both #263's token avatars ([`PIPESCOPE-229`](../decisions.md#pipescope-229-token-avatars), `components/TokenAvatar.tsx`), so a token wears the same picture and ground on every page.
- A strategy's row on the strategies tab has a square tile with two characters of its name, or of its program address, on a ground chosen from that address the same way.
- Avatars are pictures only, hidden from screen readers: the name beside each says what it is.

## Phones and narrow windows

- Nothing scrolls sideways at any width down to 360 px.
- At 1080 px and narrower the market page is one column, in this order: head, stat strip, the notices, Canary's card, chart, trade box, the strategy's card, tabs (#398 left this order as it was).
  The trade box no longer stays in view; the stat strip has three columns, and two at 720 px and narrower.
- At 720 px and narrower every table becomes a list of small blocks, one a row, with each value under its column's name, except a market's Trades, where each trade is three short lines (#289).
- At that width the header is three rows: the name with the wallet button, the three links, and the search box at full width.
  Text is 15 px, and every field and button is at least 44 px high.
- The alternatives were tables that scroll sideways, and a Trade bar fixed to the bottom of the screen, which covers the page in wallets' in-app browsers.

## What the prototype did not show

Each of these is specified above or in another file, and none was seen running, so the build's first look at it is its first test.

- Live updates: new rows arriving on the feed and on Trades, and a candle that moves as trades land.
  New rows are added at the top, the row under the pointer never moves, and nothing flashes for a reader who has asked for reduced motion.
  As built (`PIPESCOPE-111`): while the pointer or the keyboard focus is on the table, new rows wait behind a "Show 2 new trades" button beside the table's heading and join the top as soon as it leaves, and a resync that brings more than a page waits there too, as "Show 40+ new trades", replacing the list on leaving; a row already shown is updated in place; a new row is washed for a moment only for a reader who allows motion; the forming candle is read again from the API at most once a second; and a dropped room is joined again after a wait that doubles from a second (`LIVE_RECONNECT_FIRST_MS`) up to 15 s (`LIVE_RECONNECT_MAX_MS`).
- A real wallet: connecting, the wallet's own prompt, a declined signature, and a wallet set to another cluster.
- The steps after signing: sent, confirmed, and the trade appearing.
- A form from valid metadata, simulated and signed, and the create form end to end.
- A market with three or four mints.
- Token images.
- Everything under [Arriving from Telegram](#arriving-from-telegram).
- The panels that the tax AMM, the containment hook, the buy wall AMM and the lending AMM add to a market page.
- Paging on the feed, on Trades and on the wallet's swaps.

## Checked facts and open checks

- **Checked on devnet, 2026-11-10 and 2026-11-12**:
  - Pipeline's hosted devnet API answers a quote with the amount into the market, both fees and the total leaving the wallet, and the total equals the amount typed when the market amount is worked back as [The amount typed](#the-amount-typed) says.
  - A swap built for this project's devnet wallet simulated successfully on the public devnet RPC and used 101,315 compute units.
  - A quote on a market that refuses trades returns the strategy's own error (`Custom(6004)`), which decodes to its name and message.
  - No strategy on devnet had valid metadata: five links could not be fetched, and three documents failed Pipeline's validator.
    The forms were drawn from those three documents behind a prototype switch.
  - 18 of the 81 mints in Pipeline markets name themselves, all through Token-2022 metadata, and none has Metaplex metadata.
  - No devnet market has more than two mints, and 28 of 61 have no SOL side.
  - The public devnet RPC answers an airdrop request with 410, "The RPC faucet is closed on this cluster", so `solana airdrop` against it fails and Devnet help names the web faucet.
  - The dark theme was looked at on the feed at desktop and phone width, on a strategy page and on a market page; the wallet, create market, search and static pages were not opened in it.
- **Open, for the build**:
  - Whether any devnet mint's metadata names an image, and what the first real ones look like at 20 px: answered by [Aviary: token names and images, and search](https://github.com/imDev2023/testing-pipeline/issues/120), see its pull request.
  - How Phantom, Solflare and Backpack behave when asked to sign for devnet while set to mainnet; Devnet help's words about a mismatch wait on it.
  - Which faucets work on the day Devnet help ships.

## For other tickets

- [Cut Pipescope's build tickets](https://github.com/imDev2023/testing-pipeline/issues/22):
  - this file, and the prototype branch as its primary source;
  - the three homes for values under [One place for every value](#one-place-for-every-value), of which the screens' config module and the theme stylesheet are new;
  - `quote_mint` and `base_mint` on every market, candle series and trade the API returns, and Canary's sentences served with each result;
  - where `terminal-api` keeps its copies of token images, since the architecture's Data section names no store for files;
  - the default slippage, which [`pipescope.md`](pipescope.md) (Trading) still writes as a number and this file gives a home.
- [Telegram bot for Pipescope](https://github.com/imDev2023/testing-pipeline/issues/32): the trade box has its own rule for which mint a market is quoted in ([Price direction](#price-direction)), so the bot reads `quote_mint` from the API; its Buy button already pays with that mint.
  The amount in a trade link is everything that leaves the wallet, fees included.
- The products' panel tickets ([the tax AMM's](https://github.com/imDev2023/testing-pipeline/issues/75), [the containment hook's](https://github.com/imDev2023/testing-pipeline/issues/76), [the buy wall AMM's](https://github.com/imDev2023/testing-pipeline/issues/57) and [the lending AMM's](https://github.com/imDev2023/testing-pipeline/issues/88)): a panel is Aviary's own reading of the chain, so it is set plainly, takes its colours from the theme stylesheet, and uses no green or red.
  It sits on the market page between the trades and the explanation, and its forms go under Actions with the strategy's others, as built in #123 (`PIPESCOPE-147`); a panel reads the chain through the API's one-slot read (`PIPESCOPE-146`).
