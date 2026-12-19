# Aviary: the Telegram bot

Decided with the owner in [Telegram bot for Pipescope](https://github.com/imDev2023/testing-pipeline/issues/32) on 2026-11-10.
It hangs off Aviary's first devnet version ([`pipescope.md`](pipescope.md)), its architecture ([`pipescope-architecture.md`](pipescope-architecture.md)), its Canary checks ([`pipescope-canary.md`](pipescope-canary.md)) and its explainer ([`pipescope-explainer.md`](pipescope-explainer.md)).
Telegram's and the wallets' documentation was read on 2026-11-10; what it did not settle is listed under [Checked facts and open checks](#checked-facts-and-open-checks).
[Cut Pipescope's build tickets](https://github.com/imDev2023/testing-pipeline/issues/22) reconciled this file with the other Aviary spec files on 2026-11-12 and cut its build tickets, listed in [`pipescope-architecture.md`](pipescope-architecture.md#build-tickets).

Decision: [ADR 0007](../adr/0007-telegram-trades-are-signed-in-aviarys-trade-box.md) (a trade that starts in Telegram is signed in Aviary's own trade box).

## What the bot is

- A second way into Aviary's data and trade box, in Telegram: it answers lookups with the same facts and Canary results the pages show, links to the trade box, and sends alerts.
- It holds no key and signs nothing.
  It never builds, shows or sends a transaction, and it never asks for a private key, a seed phrase or a wallet address.
- Devnet only, like Aviary, and every card and alert says so.
- It shows neutral facts and no verdicts, lists everything and curates nothing, and treats strategy metadata and token metadata as untrusted author text, exactly as the pages do.

## First version

In:

- **Lookups**: a card for any market or strategy, by address or by name, with its facts and Canary results.
- **Trade links**: Buy and Sell buttons under a market card that open Aviary's trade box with the swap filled in.
- **Alerts**: new strategies and new markets, and for what a chat watches, upgrades and changed Canary outcomes.
- **A public channel** that carries every new strategy, new market and strategy upgrade, unfiltered.
- It works in private chats and in groups.

Not in the first version:

- holding keys, signing or sending transactions, in any form: that is out of scope for good, not for now (the map's Out of scope);
- a Mini App, and wallet-direct transaction links ([ADR 0007](../adr/0007-telegram-trades-are-signed-in-aviarys-trade-box.md));
- anything about a trader's wallet: no balances, no past swaps, no saved address;
- custom actions and creating a market from chat, which stay on Aviary's pages behind an Open in Aviary button;
- inline mode;
- alerts on trades, amounts or quotes;
- chart images;
- languages other than English.

## Trading from Telegram

[ADR 0007](../adr/0007-telegram-trades-are-signed-in-aviarys-trade-box.md).

- A trade that starts in Telegram is signed in Aviary's own trade box, in the trader's own wallet.
  The bot's part ends at a **trade link**: a plain link to Aviary's market page with the swap filled in.
- Nothing changes before signing, because it is the same trade box: the 0.5% integrator fee only when the trader pays with a fee mint, the fee breakdown always shown, the simulation before every signature, the 1% default slippage, and the tick box when the exit test saw a buyer who could not sell back ([`pipescope.md`](pipescope.md), Trading, The integrator fee, Facts and Canary results).
- There is one rate for every trade, wherever it started.

### The trade link

- It is the market page's address with three query parameters: `in` (the input mint), `out` (the output mint) and, optionally, `amount` (a decimal amount of the input mint).
- The page checks them: both mints must belong to the market and differ, and the amount must parse.
  A parameter that fails is ignored and the trade box opens as it would without it.
- A filled-in trade box behaves as if the trader had typed it: it shows the quote and the fee breakdown.
  Nothing is prepared for signing until the trader connects a wallet and asks to swap.
- The link carries nothing else: no Telegram account, no chat and no tracking id, so Aviary cannot tell which chat a trade came from.

### Buy, Sell and Trade

- In a two-mint market where exactly one mint is a fee mint (SOL or USDC), the card has a **Buy** button, which pays with the fee mint, and a **Sell** button, which pays with the other mint.
- Any other market (no fee mint, two fee mints, or more than two mints) gets one **Trade** button, which opens the trade box with nothing filled in.
- If [Pipescope screens](https://github.com/imDev2023/testing-pipeline/issues/16) gives the trade box its own rule for which mint a market is quoted in, the bot takes that rule from the same API field, so chat and page never disagree.
- The buttons carry no amount: the trader types it in the trade box, where the quote, the fees and the minimum received update as they type.
- `/buy <market> <amount>` and `/sell <market> <amount>` answer with the same link with the amount filled in, for people who prefer to type it in chat.
- A stranded market has no trade box on its page, so its card has no trade button and says the strategy's current version cannot read it.
- A launch cancelled before it opened has none either, and its card says so ([#457](https://github.com/imDev2023/testing-pipeline/issues/457), `PIPESCOPE-344`).

### On a phone

- Telegram opens a link in its own in-app browser, which has no wallet.
- So Aviary's market page, when it finds no wallet on a phone, offers to reopen the same address, with the trade parameters, inside Phantom, Solflare or Backpack, through each wallet's browse link ([Checked facts and open checks](#checked-facts-and-open-checks)).
  This chooser belongs to the web app and serves every phone visitor, not only those who come from Telegram.
- On a computer, Telegram opens the link in the default browser, where the wallet's extension is.

### What the card says before the link

- Every market card states the fees: the Pipeline fee of 0.25%, the Aviary fee of 0.5% when paying in SOL or USDC and none otherwise, and that the strategy's own fees and taxes are included in the quote.
- When the latest exit test of the market's current strategy version saw a buyer who could not sell back ([`pipescope-canary.md`](pipescope-canary.md), What counts as "a buyer could not sell back"), the card repeats the trade box's notice, word for word, directly above the Buy button.
- The tick box stays in the trade box, and the bot never blocks or hides a trade.

## Lookups

### Commands

| Command | What it does |
| --- | --- |
| `/start` | Says what the bot is and what it never does, and lists the commands; with an address as its start parameter, it also shows that address's card, after those lines |
| `/help` | The commands, and the safety lines of `/start` |
| `/market <address or name>` | A market card, or a list when several match |
| `/strategy <address or name>` | A strategy card, or a list when several match |
| `/search <text>` | Markets and strategies by name, mint, market address or strategy address, as Aviary's search page does |
| `/new` | The newest ten strategies and markets, as the feed lists them with every filter off |
| `/buy <market> <amount>`, `/sell <market> <amount>` | The market's card with the amount filled into its trade link |
| `/watch <address>`, `/unwatch <address>`, `/watching` | The chat's watch list: `/watch` adds a market or a strategy by its address, `/unwatch` takes one off, `/watching` lists it, `/watching 2` its second page (#134) |
| `/alerts` | The chat's alert settings and filters; `/alerts strategies on` or `off`, `/alerts markets on` or `off`, `/alerts on` or `off` for both, `/alerts liquidity <SOL>` or `off`, `/alerts hide <flags>` or `none` change them (#133) |
| `/fees` | The fee rates, as on Aviary's Fees page |
| `/stop` | Deletes everything the bot stores about the chat |

- In a private chat a message that is not a command is treated as `/search`.
- A list holds at most ten entries, each a button that opens its card, and ends with an Open in Aviary button for the rest.
  Button labels are the bot's own words, so each entry's name and short address are in the message beside its number, and its button carries only the number, five to a row (#132).
- `/market` and `/strategy` with a whole address read that market or strategy; with anything else, or an address Aviary does not know, they search as `/search` does and open the card of the one match, or list the matches.
  `/search` lists strategies first, then markets: those whose own address or market state's matches, and the markets of each mint whose name, symbol or address matches, as Aviary's search page finds them (#132).
- `/buy` and `/sell` read the amount as the trade box reads what is typed in it, in the mint the button pays with, and answer an amount the box would not quote with its reason; on a market whose card has no Buy and Sell buttons they say so and send the card with nothing filled in (#132), and on one that cannot be traded at all, stranded or a cancelled launch, they say that instead (#457).
- A reply that asks the chat to send an address shows the address to send: each one it means is written out whole in a `code` entity, which a tap copies, never only in short (#389, `PIPESCOPE-315`).
  So `/buy` and `/sell` whose market matches several list the matches with each market's whole address on the line below its entry; the list is laid out as `/watching` is and, when too long for one message, goes out as several, as `/watching` does; lists that ask for nothing (`/search`, `/new`, a strategy's markets) keep the short form.

### Buttons that send messages

- Canary results, Facts, Explanation and Markets under a card, and a list's numbered entries, are callback buttons: each carries data the bot made itself, a short kind and an address well inside Telegram's 64 bytes, which a press sends back to the webhook (`callback_query`, one of the update types the bot asks for).
  Anyone can send a bot any callback data, so the webhook reads only data of the bot's own shape and answers and ignores the rest.
- A press sends what it asks for as new messages in the chat, then answers the press so Telegram stops its spinner; a press counts as a lookup.
- Every link is still a URL button to Aviary's own origin (#132).

### How a lookup reads

- Each lookup is a request to the API's own route, answered inside the same Worker with no network between, and checked against the same contract schema terminal-web checks it with, so a card and a page cannot disagree.
  The requests count against the API's read limits under the chat's own key, `telegram:<chat id>`, as a page's reads count under its reader's address (#132).
- A card longer than one message keeps its Canary part's first reasons and counts the rest, pointing to Canary results; Canary results and Facts go out as several messages when one would pass Telegram's 4,096 characters, split between whole results.
  A refusing program's own error, quoted in a reason or a notice, is normalised as author text and cut at 160 characters (`AUTHOR_QUOTE_CAP`), so no program can make a card too long; a reply still too long says it is all on Aviary, with the page's button.
- The messages of one reply go out no faster than the sending ceilings for the chat, and once the first is out, a refusal or failure ends the reply where it is, since Telegram delivering the update again would send the first ones twice.
  A read the API refuses for what was asked (a 4xx other than 429) is answered once, as Telegram would only deliver the same request again.
- The If an authority acts part (`authority_acts`, `token_authorities`) comes last in a card's Canary part, its strategy roll-up and its Canary results, apart from the market's other checks and counted with none of them, as the pages show it.

### The market card

In this order:

1. The market's mints: each symbol from the mint's on-chain token metadata, with the mint's short address beside it; only SOL and USDC are named by Aviary itself.
2. The market's full address, the strategy's name from its metadata with the program's short address, and the strategy version (the slot and date it was deployed).
3. The latest trade's amounts, liquidity, volume and the market's age, in the market's own mints; there are no USD figures.
4. The trust flags that are present, in Pipeline's fixed wording.
5. Canary results for the current strategy version: every fail and warn first, each with its code-written reason and its numbers, then how many checks passed, were not run or were noted, and the date of the run.
6. The "could not sell back" notice, when it applies.
7. The fees.
8. "Devnet."

Buttons: Buy and Sell (or Trade), Canary results, Facts, Explanation, Watch, and Open in Aviary.

- **Canary results** sends every result of the current version, one per check, with its outcome word, reason and numbers.
- **Facts** sends the whole facts panel.
- **Watch** adds the market to the chat's watch list, and becomes Unwatch on that message; Unwatch takes it off and becomes Watch again.
  A card is built without reading the chat's watch list (the same card goes to every chat an alert reaches), so a card always comes with Watch, and pressing it on a market already watched says so (#134).
- When the strategy was upgraded and the new version is not yet tested, the card says what the pages say: `Upgraded on <date>; tests and explanation for this version are pending.`

### The strategy card

- The strategy's name from its metadata, the program's full address, who can upgrade it or that it is frozen, the strategy version, verified-build status, metadata status and how many markets it has.
- The Canary roll-up for the current version: for each check, how many markets got each outcome, and how many markets are stranded.
- Buttons: Markets (its markets as a list), Canary results, Facts, Explanation, Watch, and Open in Aviary.

### The explanation

- The Explanation button sends the stored explanation's summary for the current strategy version, under the same code-written label as the pages (it begins `Written by an AI on <date>` and ends "It can be wrong. It is not an audit, a safety rating or advice."), with a button to the full explanation on Aviary, where the evidence chips, the unknowns and the "This is wrong" control are.
- The fixed notice that a strategy's metadata contains text addressed to AI tools is sent whenever the page would show it.
- When the current version has no explanation, the bot says "No explanation for this version yet."
- The bot never asks for an explanation to be made, so it makes no paid call ([`pipescope-explainer.md`](pipescope-explainer.md), Approval queue).

### How results are worded

- Outcome words only (pass, warn, fail, not run, noted), each with its number and its reason.
- No score, no badge, and no coloured or tick-and-cross emoji standing in for an outcome, which would be the green and red the pages rule out.
- A Canary result always carries its strategy version and the date it ran.

## Alerts

### What is sent

| Event | To | When |
| --- | --- | --- |
| A new strategy is registered | The channel; chats with new-strategy alerts on | When the indexer records it |
| A new market is created | The channel; chats with new-market alerts on, after their filters; chats watching its strategy | After the market's first Canary run, or after 5 minutes if that run has not finished, then saying tests are pending |
| A strategy is upgraded (a new strategy version) | The channel; chats watching the strategy or one of its markets | At once, saying tests and the explanation for the new version are pending |
| Canary finishes on that new version | The same chats and the channel, as a reply to the upgrade alert | When the Canary run of the version ends: every outcome that changed from the previous version, or that none did |
| A Canary outcome changes on a watched market | Chats watching that market | When a Canary run stores a result whose outcome differs from the one before it |

- A new-market alert is the market's card.
  It waits for the first Canary run because an alert people act on should arrive with its facts (owner, 2026-11-10).
- An upgrade alert does not wait, because a holder's position is already affected; the results follow as a second message (owner, 2026-11-10).
- A changed outcome is a change of the outcome word of any check except `custom_instructions`, which is only ever noted.
  A number that moves inside the same outcome sends nothing.
- A chat watching several markets of one strategy gets one upgrade alert and one results message, listing its watched markets.
- A stranded market reaches its watchers as the changed outcome of `readable`.
- Alerts are not a tool for trading first.
  The indexer's live socket stays open only while someone is on the site ([`pipescope-architecture.md`](pipescope-architecture.md), Indexer), and Telegram subscribers do not count, so with nobody on the site an alert follows the chain by up to a minute, plus the Canary wait for a new market.

### The channel

- One public channel, posted to by the bot as its admin: every new strategy, every new market and every strategy upgrade with its results, with no filter, because hiding a listing is a judgement.
- The channel's posts carry only the cards' link buttons (Buy and Sell or Trade, Open in Aviary): a callback button pressed in a channel would have the bot answer in the channel, for every reader, so the webhook also ignores any press that comes from one (#133, `PIPESCOPE-310`).
- Following it needs no setup in the bot.
- At mainnet volume an unfiltered channel may be too busy to read; that is for the mainnet effort.

### A chat's own alerts

- New-strategy and new-market alerts are off until the chat turns them on with `/alerts`.
- A chat can filter its new-market alerts with the feed's filters that fit a market minutes old: a minimum liquidity, and hiding markets by Pipeline's trust flags.
  Every filter starts off.
- The filters read a market as the feed's own do: the minimum is of SOL on the market's SOL side, typed in SOL and kept in lamports, so it leaves out a market with no SOL side, and a hidden flag is named by Pipeline's own name for it, any of them (#133, `PIPESCOPE-311`).
- `/alerts` sets each value it names and keeps the rest, never toggling one, so the same update delivered twice changes nothing; it counts against the chat's lookups.
  A chat whose alerts are all off, with no filter set and nothing watched, is deleted, as a chat that only looks things up is not stored.
- A new-market alert opens with a line saying whether Canary's first results are in its card, or that its tests are pending; a new strategy's and an upgrade's alert is the strategy's card, opened by a line saying which it is.
- An upgrade's results reply to the upgrade's alert in each chat, so they wait while that alert is still on its way to the chat; they go alone only where it was refused.
- A basic group upgraded to a supergroup, found by a refused send naming the new id, has what the bot keeps for it moved there, and the delivery goes to the new id.
- An upgrade's results name, market by market, every check whose outcome under the new version differs from its latest under the previous one, with the market's mints and both outcome words, or say that none did; the markets the previous version never ran are left out (#133).
- Something the indexer finds more than an hour after it happened on chain (a strategy registered, a market created, a version deployed), as on a first backfill of a new database or after an outage, is no longer new and is not announced (`ALERT_MAX_AGE_MS`, `PIPESCOPE-309`).
- A **watch list** holds strategies and markets, up to 100 a chat.
  Watching a strategy sends its upgrades, their results and its new markets.
  Watching a market sends its strategy's upgrades, their results for that market, and its changed Canary outcomes.
- A Get alerts in Telegram link on Aviary's market and strategy pages opens the bot with the address as its start parameter, which shows the card with its Watch button.
- How a chat watches (#134, `PIPESCOPE-313`): by a whole address, with `/watch <address>` or the Watch button under any market or strategy card, a list's numbered entry opening the card; Aviary reads the address as a market first, then as a strategy, and one it knows neither as is refused, so nothing is stored for it.
  The reply names what is now watched with its whole address in `code`, what it will send and how many of the 100 the chat watches, with Unwatch and Open in Aviary buttons; a 101st is refused, pointing to `/watching` for each one's address and then `/unwatch` (#389, `PIPESCOPE-315`).
  `/unwatch <address>` and the Unwatch button take one off, with Watch to undo it; `/watching` lists the watch list oldest first, ten to a page (`LIST_ENTRIES`), each entry with its whole address under it in code, so one tap copies what `/unwatch` takes, and its numbered button opening its card, a page whose names would pass one message going out as several, the buttons under the last; an entry Aviary no longer knows is still listed, so it can be unwatched.
  Each sets a value and counts against the chat's lookups, as `/alerts` does; in a group anyone may see the list and only its admins change it, a press by anyone else answered on the presser's screen alone.
- What a watching chat gets (#134, `PIPESCOPE-314`):
  - a new market of a watched strategy, whatever the chat's new-market switch and filters, which are for markets it does not watch;
  - an upgrade as the same strategy card every chat and the channel get, once however many of the strategy's markets the chat watches;
  - the upgrade's results whole, as the channel gets them, when the chat watches the strategy, and otherwise one message naming each market of the strategy the chat watches, in the order the strategy's markets were created: each check whose outcome changed with both outcome words, or that no outcome changed, that the previous version never ran it, or that Aviary could not run it on the new version; each such message is built once per set of watched markets and kept with those chats' deliveries;
  - a changed outcome on a watched market as one alert per market and Canary run, sent only to the market's watchers, never the channel: each check whose outcome word changed from the run before under the same strategy version, with both words, the result's reason and its run line (when, at which slot, on which version), with Canary results, Unwatch and Open in Aviary buttons; a change across versions is the upgrade's results' to name, not this alert's.
    A check whose result has changed again before the alert goes out, or that its strategy's current version no longer holds, is left out, and an alert left with none is not sent; a change on a market nobody watches is not recorded.
  - A `readable` that now fails says the market is stranded, in an upgrade's results and in a changed outcome alike.

## Private chats and groups

- In a private chat anyone can use everything.
- In a group anyone can look things up, and only the group's admins can change its alerts and its watch list.
  The bot reads the group's admin list from Telegram when asked and keeps it for 5 minutes; a command sent by an anonymous admin, which arrives in the group's own name, counts, and an anonymous admin's button press arrives from the admin's own account, so it is checked against the list like anyone's.
  `/stop`, which deletes what the bot keeps for the group, is one of these: anyone else who sends it is told only admins can.
- Telegram's privacy mode stays on, so in a group the bot receives only commands addressed to it and replies to its own messages, never the group's other messages.
  If a group makes the bot an admin, Telegram sends it every message; it ignores and never stores anything that is not a command.
- The bot answers only where it was asked: it never sends a first message to a chat, apart from alerts the chat turned on.
- Lookups are limited to 20 a minute a chat, counted by a Workers rate-limiting binding under the chat's id, which is not stored anywhere else.
  Past the limit a group gets no answer, so a busy group is not answered with refusals, a private chat is told to wait a minute, and a press is answered with a notice on the presser's screen alone (#132).

## Untrusted text in messages

Telegram turns anything that looks like a link, an @name, a /command, a #tag, a $TAG or an email address into something tappable, in any text a bot sends.
So a strategy named after a link would become a link.

- One function builds every message, as text with explicit entities and no parse mode, so no text can add formatting.
- Author text (a strategy's name, a token's symbol, and a program's own error name and message inside a Canary reason) is normalised as the explainer's inputs are (control and text-direction characters stripped, a name cut at 64 characters) and always sits inside a `code` entity, with the address beside it.
  Descriptions, images and links from metadata are never sent.
- Message text never contains a link: every link is a button, and every button's address starts with Aviary's own origin.
- Link previews are off on every message.
- The explanation's summary is model text that Aviary's validator already holds to plain text with no links or domain names; before sending, the bot also checks that Telegram would find nothing tappable in it, and otherwise sends only the button to the explanation on Aviary.
- Button labels are Aviary's own fixed words, never author text.

## Safety against impersonation

Telegram trading bots are widely copied by bots that ask for a seed phrase.

- `/start` and `/help` say that this bot never asks for a private key, a seed phrase or a wallet address, never holds funds, and never messages first.
- The bot has no command or button that accepts a key, connects a wallet in chat, or takes a deposit, so nothing a copy asks for looks familiar.
- Aviary's site names the official bot and channel, and the bot's profile links the site, so each proves the other.
- Every link the bot sends goes to Aviary's own origin, and Telegram asks before opening it.
- The bot token can only send messages as the bot: it is a Worker secret, never in the repo, and if it leaked the damage would be false messages, which is why the bot's links never leave Aviary's origin and why the site names the official handles.

## Where it runs

It adds no service: the bot is part of `terminal-api` ([`pipescope-architecture.md`](pipescope-architecture.md)).

| Part | Runs on | Keeps its data in |
| --- | --- | --- |
| Commands and buttons | A webhook route in `terminal-api`, called by Telegram | Postgres, for a chat's settings and watch list |
| Message building | `packages/terminal-telegram`, pure functions with no network | Nothing |
| Alerts | A Cloudflare Queue with its consumer in `terminal-api`, fed by the `Indexer` and `CanaryRun` Durable Objects | Postgres, for alerts and deliveries |

- **Webhook**: Telegram posts each update to one route, which rejects any request without the secret token Telegram was given (`X-Telegram-Bot-Api-Secret-Token`).
  The route asks Telegram only for the update types it uses.
- **Library**: grammY, through its Cloudflare module adapter, with the bot's own description preset so no request starts with a call to Telegram.
- **Reads**: commands read through the same query functions as the public API's endpoints, so a card and a page cannot disagree.
- **Idempotent handlers**: Telegram sends an update again when it gets no answer in time, so every handler can run twice with no harm: a lookup repeats its reply, and a setting is set to a value, never toggled.
- **`packages/terminal-telegram`** holds the command parser, the renderers (API data in; text, entities and buttons out), and the rule for which chats an alert goes to, so all of it is tested without Telegram.
- **Queue**: the `Indexer` puts a message on the queue when it records a new strategy, a new market or a new strategy version, and `CanaryRun` when a market's first results, a version's run or a changed outcome is stored.
  A changed outcome's outbox event names its run (`runId`, since #134), which keys its market's alert for that run (`outcome_change:<market>:<run>`).
  For a new market the indexer also sends a message delayed by 5 minutes as the deadline; whichever of the two arrives first sends the alert, and the other finds it sent.
  As built (#133, `PIPESCOPE-312`): the indexer reads the outbox from the bot's own cursor (`telegram`, started at the outbox's end so a deployment does not announce its history) after each of its jobs that touched Postgres and when a `CanaryRun` stored results, and records each alert in Postgres with when it is due; the queue's `alert` messages only say when to look, the deadline being one delayed until its alert is due (`apps/terminal-api/src/bot/alertFeed.ts`).
- **Fan-out**: the consumer turns one alert into one queue message per chat that should get it, the channel included, and sends each through Telegram; the chats come from their switches and filters and from their watch lists (`alertRecipients`, `upgradeResultsScope` in `packages/terminal-telegram`, #134).
  The alert's messages are built once, from the API's own routes as a lookup reads them, and kept with it, and a pending delivery is written for each chat in the same transaction, so only the first fan-out counts (`apps/terminal-api/src/bot/alertQueue.ts`).
- **Telegram's limits**: at most 25 messages a second in all, one a second to a chat and 20 a minute to a group, under Telegram's free ceilings; when Telegram answers 429 the message is retried after the wait it names.
  Paid broadcasts are never used.
- **Once per chat**: an alert has a key (the event and its address, version or run), and a delivery is recorded per alert and chat before the queue message is acknowledged, so a retry does not send again.
  A queue delivers at least once, so a send that succeeds just before a crash can repeat; a rare repeat is preferred to a missed alert.
  A delivery is claimed for `DELIVERY_LEASE_MS` before it is sent, so one sender at a time sends it, and a claim left by a consumer that stopped runs out; an alert not fanned out, or a delivery not sent, `RESEND_AFTER_MS` after it was due and put on the queue is put there again by the indexer: it drains after its jobs that touched Postgres, and, while anything is unsent, keeps in its own storage when that work next falls due and drains then even on a quiet chain, so a queue message lost, or dropped after its 100 tries, delays an alert and never drops it, and Postgres is touched for it only while something is unsent.
  The consumer handles one batch at a time and waits in place for a sending ceiling up to `SEND_WAIT_IN_PLACE_MS`; a longer wait puts the message back on the queue for that long (#133).
- **Gone chats**: when Telegram reports that the bot was blocked or removed, by an update (`kicked`, `left`, or `restricted` and no longer a member) or by a 403 on sending, the chat's data is deleted.
  Any other refusal but a 429 (no right to send, a closed topic) would come again on every retry, so it ends the update; a 429 or an error of Aviary's own answers Telegram with a 500, so it delivers the update again.
  A basic group upgraded to a supergroup gets a new chat id, and what the bot keeps for it moves to that id.
- **Secrets** of `terminal-api`: `TELEGRAM_BOT_TOKEN` and `TELEGRAM_WEBHOOK_SECRET`.
- **Vars** of `terminal-api`, per environment: the bot's description (`TELEGRAM_BOT`, as `getMe` gives it), the channel's id (`TELEGRAM_CHANNEL_ID`), and the site's origin for links (`AVIARY_ORIGIN`).
  Until the public handles exist they name the private working bot and channel, which no page names: the handles the pages show are #130's `TELEGRAM_BOT_HANDLE` and `TELEGRAM_CHANNEL_HANDLE`, empty until then.
- **Registration**: `pnpm terminal:deploy --set-telegram` puts the two secrets and points the webhook, `/telegram/webhook` on the API's origin, at the deployment, with the secret token, only the update types the bot uses (`ALLOWED_UPDATES` in the config module), the command menu of the commands it answers and a profile that links the site; it first checks that the token's bot is the one `TELEGRAM_BOT` presets (`apps/terminal-api/scripts/telegramWebhook.ts`).
- **Logs** carry the update's type, the chat's id and the outcome; never message text, a name or a username.

### Cost

- Nothing is bought, and nothing here is a paid call.
- Telegram's Bot API is free.
- Queues come with Workers Paid, which the account already has: 1 million operations a month, and a delivered message costs 3, so about 330,000 messages a month before $0.40 per million operations (the owner's Cloudflare knowledge base, `build/01-compute.md`, from https://developers.cloudflare.com/queues/platform/pricing/).
  Devnet's alerts are a few hundred a month.
- The bot adds no Durable Object, and its webhook requests count against the account's 10 million Workers requests.
- The database is touched only when someone asks or something happens, so it still sleeps when devnet is quiet.

## What the bot stores

- Per chat: Telegram's chat id, whether it is a private chat or a group, its alert settings and filters, its watch list, and when it first turned something on.
- Per alert: its key, when it is due, the messages it sends, built from public data, and which chats it was delivered to, with Telegram's id of each chat's message so an upgrade's results can reply to its alert (#133), and a chat's own messages where they differ, an upgrade's results naming the markets it watches (#134).
- Nothing else: no Telegram user id, username, name, phone number or language, no message text, and no wallet address.
  Who is a group admin is asked of Telegram when needed and not stored.
- `/stop` deletes the chat's data at once, and so does being blocked or removed.
- A chat that only looks things up is not stored at all.

## One place for every value

Every value below is a default that can change, and each lives in one place: the config module of `packages/terminal-telegram`, or a var of `terminal-api` where it differs by environment.

| Value | Default | Where |
| --- | --- | --- |
| Longest wait for a new market's first Canary run | 5 minutes | Config module |
| Watch list size | 100 a chat | Config module |
| Lookups | 20 a minute a chat | Config module; `TELEGRAM_LOOKUPS` in `terminal-api`'s `wrangler.jsonc` counts them and a test keeps it equal |
| Entries in a list | 10 | Config module |
| Sending ceilings | 25 a second in all, 1 a second a chat, 20 a minute a group | Config module |
| How long a group's admin list is kept | 5 minutes | Config module |
| Alerts for a new chat | Off | Config module |
| Bot handle, channel, site origin | Per environment | Vars of `terminal-api`: `TELEGRAM_BOT`, `TELEGRAM_CHANNEL_ID`, `AVIARY_ORIGIN` |
| Update types asked of Telegram | `message`, `callback_query`, `my_chat_member` | Config module (`ALLOWED_UPDATES`) |
| The oldest a strategy, market or version may be on chain when found for its alert to go out | 1 hour | Config module (`ALERT_MAX_AGE_MS`) |
| How long a delivery is claimed by its sender; how long an unsent alert or delivery waits before it is queued again | 60 seconds; 2 minutes | Config module (`DELIVERY_LEASE_MS`, `RESEND_AFTER_MS`) |
| The longest the consumer waits in place for a sending ceiling | 2 seconds | Config module (`SEND_WAIT_IN_PLACE_MS`) |
| Checks whose changed outcome alerts nobody | `custom_instructions` | Config module (`OUTCOME_CHANGES_IGNORE`) |
| Markets of an upgrade's results named by their mints | 50 changed ones for the whole results, and 50 watched ones for the watchers' own (#134) | Config module (`UPGRADE_RESULTS_NAMED_MARKETS`) |
| How long an upgrade's results wait, each time, for the upgrade's own alert to reach a chat | 30 seconds | Config module (`UPGRADE_RESULTS_WAIT_SECONDS`) |
| The alerts' retry wait after a failure that may pass | 5 seconds, doubling, at most 10 minutes | Config module (`ALERT_RETRY_BACKOFF`) |
| The alerts' queue: batch size, tries, one batch at a time | 10, 100, 1 | `terminal-api`'s `wrangler.jsonc` (`queues`) |
| A list's numbered buttons to a row | 5 | Config module |
| Fee rates shown | Read from the API, which reads the fee's own configuration | [`pipescope-architecture.md`](pipescope-architecture.md), The integrator fee's configuration |

## Name and handles

- The bot's public name is Aviary and its handle `@aviarytradebot`; the channel is `@aviarytrade`, matching the site `aviary.trade` and the X handle ([`README.md`](README.md), Names).
- Neither is registered and their availability was not checked (2026-11-10); the owner registers both when the bot goes public, and nothing links to either until it exists.
- Until then the devnet build uses a private working bot under a throwaway handle and a private working channel, neither announced.
  Moving to the public ones changes two vars and a secret.

## When it is built

- Alongside Aviary's web pages (owner, 2026-11-10): its build tickets are cut with Aviary's and start once the API, the facts and the Canary records exist.
- Lookups and alerts need no web page; the trade links go live when the trade box does.

### Owner tasks

1. Before the bot's first build ticket: create the working bot in BotFather, with privacy mode on, inline mode off and groups allowed, and a private working channel with the bot as an admin; the build session sets the token with `wrangler secret put`.
2. When the bot goes public: register `@aviarytradebot` and `@aviarytrade`.

### Suggested build slices

The slices this ticket suggested, kept for the record; [Cut Pipescope's build tickets](https://github.com/imDev2023/testing-pipeline/issues/22) cut them into five build tickets on 2026-11-12, listed in [`pipescope-architecture.md`](pipescope-architecture.md#build-tickets).

1. In the web app, with its pages: the trade link's parameters on the market page, the reopen-in-your-wallet chooser on phones, the Get alerts in Telegram link, and the official handles on the site.
2. The bot's scaffold: the webhook route and its secret check, `/start`, `/help` and `/stop`, the chat's storage, the message builder with its untrusted-text rule, and the working bot wired to the devnet deploy.
3. Lookups: the market and strategy cards, search, `/new`, the Canary results, Facts and Explanation buttons, and the trade buttons.
4. Alerts: the queue, new strategies and new markets with the Canary wait, the channel, and a chat's settings and filters.
5. The watch list: upgrades with their results message, and changed Canary outcomes.

### Tests

- **Renderers**: snapshot tests of every card and alert against recorded devnet results: a stranded market, the outside builder's `cost` fail at 49%, the bonding curve's `exit_sizes` warn with its "could not sell back" notice, and an upgrade whose tests are pending.
- **Hostile text**: the explainer's hostile fixtures, plus names and symbols that are a link, an @name, a /command, a #tag, a $TAG and an email address; every one must come out inside a `code` entity.
- **Against Telegram itself**: with the working bot, send each hostile fixture and check that the message Telegram returns carries no entity the bot did not set.
  The lookups get the same check over real devnet data: every reply built from a deployment's API answers by the webhook's own lookups code, each strategy's and its newest market's, sent to the private working channel (`apps/terminal-api/scripts/telegramLookupsCheck.ts`, #132).
- **Webhook**: a request without the secret token is refused, and the same update delivered twice leaves the same state.
- **Trade links**, in the web app's Playwright tests: a link opens the trade box with the mints and amount filled in, a bad parameter is ignored, and a devnet swap made from a link is signed in the test wallet and indexed.
- **Phones**: a trade link tapped in Telegram on iOS and on Android reaches the trade box inside each of the three wallets.
- **Delivery**: stopping the consumer in the middle of a fan-out and starting it again sends each chat its alert and no chat a second one.
- **A real chat**: each command sent to the working bot from a real Telegram account, with the replies checked against the pages.

## Checked facts and open checks

Read on 2026-11-10 from Telegram's Bot API reference, FAQ and features pages, each wallet's deep-link documentation and grammY's documentation.

- A URL button takes an HTTP or `tg://` address, and Telegram asks before opening it.
- A bot may send about 30 messages a second in all, one a second to a chat and 20 a minute to a group; a 429 answer names the seconds to wait.
- `setWebhook` takes a `secret_token`, which Telegram then sends as `X-Telegram-Bot-Api-Secret-Token` with every update.
- With privacy mode on, a bot in a group receives commands addressed to it, replies to its own messages and service messages; as a group admin it receives everything.
- Telegram's servers add entities for links, @names, hashtags, cashtags, bot commands and email addresses to message text.
- Message text holds up to 4,096 characters, a button's callback data 64 bytes, and a start parameter 64 characters of letters, digits, `_` and `-`, which fits a Solana address.
- No time limit is documented for a bot editing its own messages.
- Browse links, with the page address and a referrer both URL-encoded: `https://phantom.com/ul/browse/<url>?ref=<ref>`, `https://solflare.com/ul/v1/browse/<url>?ref=<ref>` and `https://backpack.app/ul/v1/browse/<url>?ref=<ref>`.
- Phantom's documentation says it has discontinued Blinks with no plan to resume them.
- grammY runs in a Worker through `webhookCallback(bot, "cloudflare-mod")`, checks the secret token through its `secretToken` option, and skips its start-up call to Telegram when `botInfo` is preset.

- grammY accepts every request when its `secretToken` option is left out, so the webhook refuses every request itself on a deployment with no secret or no token.

Checked against Telegram itself on 2026-12-08, with the working bot and a real account, by [the bot's scaffold](https://github.com/imDev2023/testing-pipeline/issues/131):

- Text inside a `code` entity is exempt from Telegram's own entities.
  Each of the explainer's hostile fixtures, and names that are a link, a bare domain, an @name, a /command, a #tag, a $TAG and an email address, came back carrying exactly the entities the bot set; the same text sent plain came back with Telegram's url, mention, bot_command, hashtag, cashtag and email entities (`pnpm --filter terminal-telegram against-telegram`).
  So author text stays in messages, inside `code`.
- An anonymous admin's command arrives from Telegram's GroupAnonymousBot (user id 1087968824) with `sender_chat` the group itself, as the documentation says.
  An anonymous admin's button press does not: it arrives from the admin's own account, so a press is checked against the group's admin list like anyone else's, and the bot learns who pressed, which it never stores.
- A user blocking the bot arrives as `my_chat_member` with the bot's status `kicked`, and a message sent afterwards is refused with `403 Forbidden: bot was blocked by the user`.
  Removed from a supergroup, the bot gets `my_chat_member` with `left` and `403 Forbidden: bot was kicked from the supergroup chat`.
  The bot still treats any 403 on sending as a gone chat.

Not settled by the documentation, so the build checks it first:

- Whether a wallet's browse link opens the wallet when tapped inside Telegram's in-app browser, on iOS and on Android.
  If one does not, the chooser shows that wallet's link as an address to copy.

## For other tickets

- [Pipescope screens](https://github.com/imDev2023/testing-pipeline/issues/16): the market page accepts the trade link's `in`, `out` and `amount`; on a phone with no wallet it offers to reopen the same address inside Phantom, Solflare or Backpack; market and strategy pages carry a Get alerts in Telegram link; and the site names the official bot and channel.
- [Cut Pipescope's build tickets](https://github.com/imDev2023/testing-pipeline/issues/22): this file, [ADR 0007](../adr/0007-telegram-trades-are-signed-in-aviarys-trade-box.md), the build slices above and the first owner task.
  The bot adds to `terminal-api` a webhook route, a queue with its consumer, two secrets and three vars, and to the repo `packages/terminal-telegram`.
- [Decision register open to MetalLegBob's review](https://github.com/imDev2023/testing-pipeline/issues/43): this ticket's decisions are listed in its resolution comment, each with its alternatives and where it lives.
