// Lists (docs/spec/pipescope-telegram.md, Commands): a search's matches, the newest strategies and markets,
// and a strategy's markets, at most LIST_ENTRIES of them, each with a numbered button that opens its
// card, then an Open in Aviary button for the rest. Button labels are the bot's own words, so an entry's
// name is in the message, beside its number, and the button carries only the number.
import { callbackData } from "../callbacks";
import { LIST_BUTTONS_PER_ROW, LIST_ENTRIES } from "../config";
import { formatDayOf, formatInteger } from "../format";
import { message, MessageRefused, type Message } from "../message";
import type { MarketData, StrategyData } from "./data";
import type { Builder } from "./parts";

export type ListEntry = { kind: "market"; market: Pick<MarketData, "address" | "strategy" | "strategy_name" | "mints" | "base_mint" | "quote_mint" | "created_at"> } | { kind: "strategy"; strategy: Pick<StrategyData, "program" | "name" | "market_count" | "registered_at"> };

export type ListInput = {
  /** The list's first line, the bot's own words; `head` may add to it. */
  title: string;
  head?: (b: Builder) => void;
  entries: ListEntry[];
  /** Whether more match than the list holds. */
  more: boolean;
  /** Where Open in Aviary goes: the page that lists every one. */
  page: string;
  /** What the list says when it is empty. */
  none: string;
  /** Whether each entry's whole address follows it on a line of its own, in code: for a list sent beside words asking the chat to send one (#389, PIPESCOPE-315). */
  addresses?: boolean;
};

/** The address a list entry is watched, unwatched and looked up by: a market's own, or a strategy's program. */
export const entryAddress = (entry: ListEntry): string => (entry.kind === "market" ? entry.market.address : entry.strategy.program);

/** One entry as a list words it, after its number when it has one: a strategy's name and markets, or a market's mints and strategy. */
export function entryLine(b: Builder, n: number | null, entry: ListEntry): Builder {
  if (n !== null) b.text(`${n}. `);
  if (entry.kind === "strategy") {
    const s = entry.strategy;
    b.text("Strategy ");
    if (s.name) b.author(s.name, s.program, { short: true });
    else b.shortAddress(s.program);
    return b.text(`, ${formatInteger(s.market_count)} market${s.market_count === 1 ? "" : "s"}, registered ${formatDayOf(new Date(s.registered_at))}`);
  }
  const m = entry.market;
  const base = m.mints.find((x) => x.mint === m.base_mint);
  const quote = m.mints.find((x) => x.mint === m.quote_mint);
  b.text("Market ");
  [base, quote, ...m.mints.filter((x) => x !== base && x !== quote)].filter((x) => !!x).forEach((x, i) => (i ? b.text(" / ") : b).mint(x!, m.mints));
  b.text(" of ");
  if (m.strategy_name) b.author(m.strategy_name, m.strategy, { short: true });
  else b.shortAddress(m.strategy);
  return b.text(`, created ${formatDayOf(new Date(m.created_at))}`);
}

/** An entry of a list that shows whole addresses: its number, its whole line, the few words that stand for it when the list is too long for whole lines, and its address. */
export type AddressedEntry = { n: number; line: (b: Builder) => void; short: string; address: string };

/** A list entry as an AddressedEntry: its entryLine, or "Market" or "Strategy" alone when shortened. */
export const addressed = (n: number, entry: ListEntry): AddressedEntry => ({ n, line: (b) => void entryLine(b, null, entry), short: entry.kind === "market" ? "Market" : "Strategy", address: entryAddress(entry) });

/**
 * Entries each followed by its whole address in code on a line of its own, which a tap copies, with a
 * blank line before each (#389, PIPESCOPE-315); `short` writes each as its number, its short words and
 * its address alone, for a list whose whole lines would not fit one message.
 */
export function addressedLines(b: Builder, entries: readonly AddressedEntry[], short: boolean): Builder {
  for (const entry of entries) {
    b.line().line().text(`${entry.n}. `);
    if (short) b.text(entry.short);
    else entry.line(b);
    b.line().address(entry.address);
  }
  return b;
}

/**
 * A message built with whole entry lines, or, when that is too long for Telegram, built again with each
 * entry shortened to its number, kind and address, so the addresses a chat is asked to send are always
 * in it; the shortened message says that a number opens the card, which has the rest.
 */
export function fitting(build: (short: boolean) => Message): Message {
  try {
    return build(false);
  } catch (e) {
    if (!(e instanceof MessageRefused)) throw e;
    return build(true);
  }
}

/** What a shortened list adds to its last line: where the words it left out are. */
export const SHORTENED = "Press an entry's number for its card.";

export function entryList(origin: string, input: ListInput): Message {
  const entries = input.entries.slice(0, LIST_ENTRIES);
  const more = input.more || input.entries.length > entries.length;
  const build = (short: boolean) => {
    const b = message(origin).text(input.title);
    input.head?.(b);
    if (!entries.length) return b.line().line().text(input.none).button("Open in Aviary", input.page).build();
    if (input.addresses) {
      addressedLines(b, entries.map((entry, i) => addressed(i + 1, entry)), short);
      const tail = [more ? "More on Aviary." : "", short ? SHORTENED : ""].filter(Boolean).join(" ");
      if (tail) b.line().line().text(tail);
    } else {
      b.line();
      entries.forEach((entry, i) => entryLine(b.line(), i + 1, entry));
      if (more) b.line().line().text("More on Aviary.");
    }
    entries.forEach((entry, i) => {
      if (i % LIST_BUTTONS_PER_ROW === 0) b.row();
      b.callback(String(i + 1), entry.kind === "market" ? callbackData("market", entry.market.address) : callbackData("strategy", entry.strategy.program));
    });
    return b.button("Open in Aviary", input.page).build();
  };
  return input.addresses ? fitting(build) : build(false);
}

/** Entries newest first: markets by when they were created, strategies by when they were registered. */
export const newestFirst = (entries: ListEntry[]): ListEntry[] =>
  [...entries].sort((a, b) => Date.parse(b.kind === "market" ? b.market.created_at : b.strategy.registered_at) - Date.parse(a.kind === "market" ? a.market.created_at : a.strategy.registered_at));

