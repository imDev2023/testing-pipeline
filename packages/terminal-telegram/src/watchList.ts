// A chat's watch list (docs/spec/pipescope-telegram.md, Commands, "A chat's own alerts"; PIPESCOPE-57;
// #134): the replies of /watch, /unwatch and /watching, and of the Watch and Unwatch buttons that send
// the same. A strategy or a market is watched by its address; what each one sends is said in the reply
// that adds it, and the list is shown a page of LIST_ENTRIES at a time, each entry with a numbered
// button that opens its card, as every list does.
import { callbackData } from "./callbacks";
import { LIST_BUTTONS_PER_ROW, LIST_ENTRIES, MESSAGE_MAX_LENGTH, WATCH_LIST_MAX } from "./config";
import { formatInteger } from "./format";
import { message, type Button, type Message } from "./message";
import { entryAddress, entryLine, type ListEntry } from "./lookups/lists";
import { inMessages, inRuns, measure, PAGES, type Builder } from "./lookups/parts";

/** A watched address as /watching lists it: its entry, or one Aviary no longer knows, named by what it was watched as. */
export type WatchedEntry = ListEntry | { kind: "gone"; address: string; watched: "market" | "strategy" };

/** The page of /watching its arguments ask for, from 1; null for anything but a page number. */
export function parseWatchingPage(args: string): number | null {
  const typed = args.trim();
  if (typed === "") return 1;
  if (!/^[1-9]\d{0,5}$/.test(typed)) return null;
  return Number(typed);
}

const pageOf = (entry: ListEntry) => (entry.kind === "market" ? PAGES.market(entry.market.address) : PAGES.strategy(entry.strategy.program));
const pages = (total: number) => Math.max(1, Math.ceil(total / LIST_ENTRIES));

/** /watch's reply, and the Watch button's: what the chat now watches, or already did, what it sends, and how many the chat watches. */
export function watchReply(origin: string, input: { entry: ListEntry; status: "added" | "already"; count: number }): Message {
  const { entry, status, count } = input;
  const b = message(origin).text(status === "added" ? "This chat now watches:" : "This chat already watches:").line();
  entryLine(b, null, entry)
    .line()
    .address(entryAddress(entry))
    .line()
    .line()
    .text(
      entry.kind === "market"
        ? "It gets an alert when the market's strategy is upgraded, with the new version's Canary results for this market, and when one of its Canary outcomes changes."
        : "It gets an alert when the strategy is upgraded, with the new version's Canary results, and for each new market of it.",
    )
    .line()
    .line()
    .text(`Watching ${formatInteger(count)} of ${formatInteger(WATCH_LIST_MAX)}. Press Unwatch, or send `)
    .command("unwatch")
    .text(" with the address above, to stop; send ")
    .command("watching")
    .text(" for the list.")
    .line()
    .line()
    .text("Devnet.");
  return b.callback("Unwatch", callbackData("unwatch", entryAddress(entry))).link("Open in Aviary", pageOf(entry)).build();
}

/** A watch refused because the chat's watch list is full. */
export function watchFull(origin: string): Message {
  return message(origin)
    .text(`This chat watches ${formatInteger(WATCH_LIST_MAX)} strategies and markets, the most it may. Send `)
    .command("watching")
    .text(" for the list and each one's address, then ")
    .command("unwatch")
    .text(" with one of them to make room.")
    .build();
}

/** /unwatch's reply, and the Unwatch button's: what the chat no longer watches, with Watch to undo it; `kind` null when it did not watch it. */
export function unwatchReply(origin: string, input: { address: string; kind: "market" | "strategy" | null }): Message {
  const { address, kind } = input;
  if (kind === null) return message(origin).text("This chat does not watch ").address(address).text(". Send ").command("watching").text(" for what it watches.").build();
  return message(origin).text(`This chat no longer watches the ${kind} `).address(address).text(".").callback("Watch", callbackData("watch", address)).build();
}

/**
 * /watching: one page of the chat's watch list, oldest first, each entry with its whole address under it and a
 * numbered button that opens its card. A page whose names are long enough to pass Telegram's 4,096 characters
 * goes out as several messages, each opened by the same line, the numbered buttons under the last.
 */
export function watchingReply(origin: string, input: { entries: WatchedEntry[]; page: number; total: number }): Message[] {
  const { entries, page, total } = input;
  if (total === 0) return [message(origin).text("This chat watches nothing. Send ").command("watch").text(" with a market's or a strategy's address, or press Watch under its card.").build()];
  const last = pages(total);
  if (!entries.length) return [message(origin).text(`This chat's watch list has ${formatInteger(last)} page${last === 1 ? "" : "s"}. Send `).command("watching").text(` ${last} for the last.`).build()];
  const first = (page - 1) * LIST_ENTRIES + 1;
  const numbered = entries.map((entry, i) => ({ entry, n: first + i }));
  const head = (b: Builder) => b.text(`This chat watches ${formatInteger(total)} of at most ${formatInteger(WATCH_LIST_MAX)} strategies and markets${last > 1 ? `. Page ${page} of ${last}` : ""}:`);
  const line = (b: Builder, { entry, n }: (typeof numbered)[number]) => {
    if (entry.kind === "gone") b.text(`${n}. ${entry.watched === "market" ? "Market" : "Strategy"} `).shortAddress(entry.address).text(", which Aviary no longer knows");
    else entryLine(b, n, entry);
    // The whole address, in code so a tap copies it: what /unwatch takes, which the entry's own words name only in short.
    b.line().address(entry.kind === "gone" ? entry.address : entryAddress(entry));
  };
  const closing = (b: Builder) => {
    if (page < last) b.text("Send ").command("watching").text(` ${page + 1} for the next page, or `).command("unwatch").text(" with an address to stop watching it.");
    else b.text("Send ").command("unwatch").text(" with an address to stop watching it.");
  };
  // A run of entries fills a message with its heading and the closing line, so two runs never share one.
  const budget = MESSAGE_MAX_LENGTH - measure(origin, head) - measure(origin, closing) - 4;
  const runs = inRuns(origin, numbered, line, budget).map((run) => (b: Builder) => run.forEach((item, i) => (i ? line(b.line(), item) : line(b, item))));
  const buttons = (b: Builder) =>
    numbered.forEach(({ entry, n }, i) => {
      if (i % LIST_BUTTONS_PER_ROW === 0) b.row();
      const opens = entry.kind === "gone" ? callbackData(entry.watched, entry.address) : entry.kind === "market" ? callbackData("market", entry.market.address) : callbackData("strategy", entry.strategy.program);
      b.callback(String(n), opens);
    });
  return inMessages(origin, head, [...runs, closing], buttons);
}

/**
 * The keyboard of a message whose Watch or Unwatch button for `address` was pressed, with that button made
 * the other (Watch becomes Unwatch once the chat watches it, and back), every other button as it was; null
 * when the keyboard has no such button or already shows what it should, so nothing is edited.
 */
export function withWatchButton(markup: { inline_keyboard: Button[][] } | undefined, address: string, watching: boolean): { inline_keyboard: Button[][] } | null {
  if (!markup) return null;
  const from = callbackData(watching ? "watch" : "unwatch", address);
  const to: Button = watching ? { text: "Unwatch", callback_data: callbackData("unwatch", address) } : { text: "Watch", callback_data: callbackData("watch", address) };
  let changed = false;
  const inline_keyboard = markup.inline_keyboard.map((row) =>
    row.map((b) => {
      if (!("callback_data" in b) || b.callback_data !== from) return { ...b };
      changed = true;
      return { ...to };
    }),
  );
  return changed ? { inline_keyboard } : null;
}
