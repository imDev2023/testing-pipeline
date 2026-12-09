// A chat's watch list (docs/spec/pipescope-telegram.md, Commands, "A chat's own alerts"; PIPESCOPE-57;
// #134): the replies of /watch, /unwatch and /watching, and of the Watch and Unwatch buttons that send
// the same. A strategy or a market is watched by its address; what each one sends is said in the reply
// that adds it, and the list is shown a page of LIST_ENTRIES at a time, each entry with a numbered
// button that opens its card, as every list does.
import { callbackData } from "./callbacks";
import { LIST_BUTTONS_PER_ROW, LIST_ENTRIES, WATCH_LIST_MAX } from "./config";
import { formatInteger } from "./format";
import { message, type Message } from "./message";
import { entryLine, type ListEntry } from "./lookups/lists";
import { PAGES } from "./lookups/parts";

/** A watched address as /watching lists it: its entry, or one Aviary no longer knows, named by what it was watched as. */
export type WatchedEntry = ListEntry | { kind: "gone"; address: string; watched: "market" | "strategy" };

/** The page of /watching its arguments ask for, from 1; null for anything but a page number. */
export function parseWatchingPage(args: string): number | null {
  const typed = args.trim();
  if (typed === "") return 1;
  if (!/^[1-9]\d{0,5}$/.test(typed)) return null;
  return Number(typed);
}

const addressOf = (entry: ListEntry) => (entry.kind === "market" ? entry.market.address : entry.strategy.program);
const pageOf = (entry: ListEntry) => (entry.kind === "market" ? PAGES.market(entry.market.address) : PAGES.strategy(entry.strategy.program));
const pages = (total: number) => Math.max(1, Math.ceil(total / LIST_ENTRIES));

/** /watch's reply, and the Watch button's: what the chat now watches, or already did, what it sends, and how many the chat watches. */
export function watchReply(origin: string, input: { entry: ListEntry; status: "added" | "already"; count: number }): Message {
  const { entry, status, count } = input;
  const b = message(origin).text(status === "added" ? "This chat now watches:" : "This chat already watches:").line();
  entryLine(b, null, entry)
    .line()
    .line()
    .text(
      entry.kind === "market"
        ? "It gets an alert when the market's strategy is upgraded, with the new version's Canary results for this market, and when one of its Canary outcomes changes."
        : "It gets an alert when the strategy is upgraded, with the new version's Canary results, and for each new market of it.",
    )
    .line()
    .line()
    .text(`Watching ${formatInteger(count)} of ${formatInteger(WATCH_LIST_MAX)}. Send `)
    .command("unwatch")
    .text(" with the address to stop, or ")
    .command("watching")
    .text(" for the list.")
    .line()
    .line()
    .text("Devnet.");
  return b.callback("Unwatch", callbackData("unwatch", addressOf(entry))).link("Open in Aviary", pageOf(entry)).build();
}

/** A watch refused because the chat's watch list is full. */
export function watchFull(origin: string): Message {
  return message(origin)
    .text(`This chat watches ${formatInteger(WATCH_LIST_MAX)} strategies and markets, the most it may. Send `)
    .command("unwatch")
    .text(" with an address to make room, or ")
    .command("watching")
    .text(" for the list.")
    .build();
}

/** /unwatch's reply, and the Unwatch button's: what the chat no longer watches, with Watch to undo it; `kind` null when it did not watch it. */
export function unwatchReply(origin: string, input: { address: string; kind: "market" | "strategy" | null }): Message {
  const { address, kind } = input;
  if (kind === null) return message(origin).text("This chat does not watch ").address(address).text(". Send ").command("watching").text(" for what it watches.").build();
  return message(origin).text(`This chat no longer watches the ${kind} `).address(address).text(".").callback("Watch", callbackData("watch", address)).build();
}

/** /watching: one page of the chat's watch list, oldest first, each entry with a numbered button that opens its card. */
export function watchingReply(origin: string, input: { entries: WatchedEntry[]; page: number; total: number }): Message {
  const { entries, page, total } = input;
  if (total === 0) return message(origin).text("This chat watches nothing. Send ").command("watch").text(" with a market's or a strategy's address, or press Watch under its card.").build();
  const last = pages(total);
  if (!entries.length) return message(origin).text(`This chat's watch list has ${formatInteger(last)} pages. Send `).command("watching").text(` ${last} for the last.`).build();
  const first = (page - 1) * LIST_ENTRIES + 1;
  const b = message(origin).text(`This chat watches ${formatInteger(total)} strategies and markets, of at most ${formatInteger(WATCH_LIST_MAX)}${last > 1 ? `. Page ${page} of ${last}` : ""}:`).line();
  entries.forEach((entry, i) => {
    b.line();
    if (entry.kind === "gone") b.text(`${first + i}. ${entry.watched === "market" ? "Market" : "Strategy"} `).shortAddress(entry.address).text(", which Aviary no longer knows");
    else entryLine(b, first + i, entry);
  });
  b.line().line();
  if (page < last) b.text("Send ").command("watching").text(` ${page + 1} for the next page, or `).command("unwatch").text(" with an address to stop watching it.");
  else b.text("Send ").command("unwatch").text(" with an address to stop watching it.");
  entries.forEach((entry, i) => {
    if (i % LIST_BUTTONS_PER_ROW === 0) b.row();
    const opens = entry.kind === "gone" ? callbackData(entry.watched, entry.address) : entry.kind === "market" ? callbackData("market", entry.market.address) : callbackData("strategy", entry.strategy.program);
    b.callback(String(first + i), opens);
  });
  return b.build();
}
