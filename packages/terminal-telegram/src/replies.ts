// The bot's fixed replies (docs/spec/pipescope-telegram.md, Commands and "Safety against impersonation";
// PIPESCOPE-58, PIPESCOPE-61): every word here is the bot's own, built by the one message builder.
import type { CommandName } from "./commands";
import { message, type Message } from "./message";

/** The commands the bot answers, every one of the spec's, each with the line Telegram's command menu and /help show. */
export const ANSWERED: { name: CommandName; description: string }[] = [
  { name: "start", description: "What this bot is and what it never does" },
  { name: "help", description: "The commands, and what this bot never does" },
  { name: "market", description: "A market's card, by its address or a token's name" },
  { name: "strategy", description: "A strategy's card, by its address or name" },
  { name: "search", description: "Markets and strategies by name, mint or address" },
  { name: "new", description: "The newest strategies and markets" },
  { name: "buy", description: "A market's card with an amount to buy filled in" },
  { name: "sell", description: "A market's card with an amount to sell filled in" },
  { name: "watch", description: "Alerts on a market's or a strategy's upgrades and changed Canary results" },
  { name: "unwatch", description: "Stop watching a market or a strategy" },
  { name: "watching", description: "The markets and strategies this chat watches" },
  { name: "alerts", description: "This chat's alerts for new strategies and markets" },
  { name: "fees", description: "The fees on a swap" },
  { name: "stop", description: "Delete everything this bot stores about this chat" },
];

/** The safety lines /start and /help both carry (PIPESCOPE-61). */
const SAFETY = [
  "This bot never asks for a private key, a seed phrase or a wallet address.",
  "It never holds funds, and it never messages first.",
  "It holds no key and signs nothing: a trade is signed in your own wallet, on Aviary's own site.",
];

export function replies(origin: string) {
  const intro = (opening: string) => {
    const m = message(origin).text(opening).line().line();
    for (const line of SAFETY) m.text(line).line();
    m.line().text("Commands:").line();
    for (const c of ANSWERED) m.command(c.name).text(` - ${c.description}`).line();
    return m.line().text("Devnet only.").button("Open Aviary", "/");
  };
  const pointer = (words: string) => message(origin).text(words).text(" Send ").command("help").text(" for what it answers.").build();

  return {
    start: (): Message => intro("Aviary on Telegram: facts and Canary results for Pipeline's markets and strategies, on devnet.").build(),
    help: (): Message => intro("What Aviary's bot answers.").build(),
    stopped: (): Message => message(origin).text("Deleted everything this bot stored about this chat. It sends nothing here unless asked.").build(),
    adminsOnly: (): Message => pointer("In a group, only its admins can change what the bot keeps for it."),
    unknown: (): Message => pointer("This bot has no such command."),
    /** A command sent without what it needs, with an example of it. */
    usage: (name: "market" | "strategy" | "search" | "buy" | "sell" | "watch" | "unwatch" | "watching", example: string): Message =>
      message(origin).text("Send ").command(name).text(` ${example}`).text(".").build(),
    notFound: (what: "market" | "strategy" | "match" | "address"): Message =>
      pointer(what === "match" ? "Nothing on Aviary matches that." : what === "address" ? "Aviary knows no market or strategy at that address." : `Aviary knows no ${what} matching that.`),
    /** A press of a button whose market or strategy Aviary no longer knows. */
    gone: (): Message => pointer("Aviary knows nothing at that address now."),
    tooLong: (max: number): Message => pointer(`A search is at most ${max} characters.`),
    badAmount: (reason: string): Message => message(origin).text(reason).build(),
    /** `/buy` or `/sell` on a market that cannot be traded at all: stranded, a cancelled launch (#457), or a stranded launch (#471). */
    cannotTrade: (): Message => message(origin).text("This market cannot be traded, so there is no trade to fill in: its card says why.").build(),
    /** `/buy` or `/sell` on a market whose card has no Buy and Sell buttons, sent above its card. */
    noBuySell: (): Message => message(origin).text("This market's card has no Buy and Sell buttons, so the amount is not filled in: open its trade box from the card.").build(),
    /** A private chat past its lookups a minute (PIPESCOPE-64). */
    limited: (perMinute: number): Message => message(origin).text(`This chat has made ${perMinute} lookups in the last minute, the most it may. Try again in a minute.`).build(),
    /** `/buy` or `/sell` whose market matched several: the list's cards carry no amount. */
    pickOne: (side: "buy" | "sell"): Message =>
      message(origin).text("Several markets match, and a list's cards carry no amount. Send ").command(side).text(" with the address of one market below and the amount to have it filled in.").build(),
    /** A reply too long for Telegram even after it was shortened, with the page that shows it all. */
    cannotShow: (path: string): Message => message(origin).text("This is too long to send in Telegram. It is all on Aviary.").button("Open in Aviary", path).build(),
    /** A page of /watching too long to send even across several messages (#134). */
    watchingTooLong: (): Message => message(origin).text("This page of the watch list is too long to send in Telegram.").build(),
    /** A read Aviary's API refused for what was asked. */
    refusedRead: (): Message => pointer("Aviary could not answer that."),
    /** The API refused the bot's reads for too many from this chat. */
    busy: (): Message => message(origin).text("Aviary is answering too many reads for this chat. Try again in a minute.").build(),
  };
}
