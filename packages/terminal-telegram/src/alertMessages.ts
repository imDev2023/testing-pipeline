// The alerts' own messages (docs/spec/pipescope-telegram.md, "What is sent", The channel; PIPESCOPE-44,
// PIPESCOPE-48, PIPESCOPE-51, PIPESCOPE-56; #133, #134). A new market's alert is its card and a new
// strategy's or an upgrade's the strategy's card, each opened by one of ALERT_HEADINGS; an upgrade's
// results follow as a second message, a reply to the first, naming every outcome that changed from the
// previous version, or saying that none did: all of them for the channel and a chat that watches the
// strategy, and each watched market for a chat that watches only some of its markets (#134). A watched
// market's changed Canary outcome is a message of its own, with the result's reason, version and run.
import { callbackData } from "./callbacks";
import { MESSAGE_MAX_LENGTH } from "./config";
import { formatInteger } from "./format";
import { message, type Message, type NamedMint } from "./message";
import type { CanaryResult, Outcome } from "./lookups/data";
import { deployedWords, inMessages, lines, measure, PAGES, quotedIn, type Builder } from "./lookups/parts";

/** The line that opens each alert, saying what happened, in the bot's own words. */
export const ALERT_HEADINGS = {
  newMarket: "New market on Pipeline, with Canary's first results.",
  /** A new market whose first Canary run had not finished within NEW_MARKET_CANARY_WAIT_MS (PIPESCOPE-48). */
  newMarketPending: "New market on Pipeline. Canary's tests of it are pending.",
  newStrategy: "New strategy registered with Pipeline.",
  upgrade: "Strategy upgraded: a new version is deployed.",
  /** A Canary outcome that changed on a market the chat watches (#134). */
  outcomeChanged: "Canary outcome changed on a market this chat watches.",
} as const;

/** The check whose fail says a market's strategy cannot read it: the market is stranded (GLOSSARY.md, Stranded market). */
const READABLE = "readable";

/**
 * `m` as the channel gets it: only its link buttons. A press of a callback button in a channel would have
 * the bot answer in the channel, for anyone who reads it, so the channel's posts carry none.
 */
export function forChannel(m: Message): Message {
  const rows = (m.reply_markup?.inline_keyboard ?? []).map((row) => row.filter((b) => "url" in b)).filter((row) => row.length > 0);
  const { reply_markup: _, ...rest } = m;
  return rows.length ? { ...rest, reply_markup: { inline_keyboard: rows } } : rest;
}

/** One check whose outcome on a market differs from the previous version's: `from` is null where the previous version had no result. */
export type ChangedCheck = { check: string; name: string; from: Outcome | null; to: Outcome };

export type UpgradeResultsInput = {
  strategy: { program: string; name: string | null };
  version: { deploy_slot: number; deployed_at: string | null };
  previousSlot: number;
  /** How many markets the version's run covered, and how many of them Aviary could not run. */
  markets: number;
  failed: number;
  /** Each market with an outcome that changed, with its mints as the pages name them. */
  changes: { market: string; mints: NamedMint[]; checks: ChangedCheck[] }[];
  /**
   * For a chat that watches only some of the strategy's markets (#134): each of them, with what changed on
   * it, or that nothing did, that the previous version never ran it, or that the new version's run could
   * not; the results then name these alone, and `changes` and `failed` are left unsaid.
   */
  watched?: WatchedMarketResult[];
};

/** A watched market in an upgrade's results: `changed` with its checks, `same`, `first` (the previous version never ran it) or `not run` (the new version's run could not). */
export type WatchedMarketResult = { market: string; mints: NamedMint[]; state: "changed" | "same" | "first" | "not run"; checks: ChangedCheck[] };

const plural = (n: number, one: string) => `${formatInteger(n)} ${one}${n === 1 ? "" : "s"}`;

/** A market as an alert names it: its mints as the pages name them, and its short address. */
function marketWords(b: Builder, market: string, mints: readonly NamedMint[]): Builder {
  if (!mints.length) return b.text("Market ").shortAddress(market);
  mints.forEach((m, i) => (i ? b.text(" / ") : b).mint(m, mints));
  return b.text(", market ").shortAddress(market);
}

/** What a watched market's results say when none of its outcomes is named. */
const WATCHED_STATE: Record<Exclude<WatchedMarketResult["state"], "changed">, string> = {
  same: "No outcome changed.",
  first: "The previous version never ran it, so there is nothing to compare.",
  "not run": "Aviary could not run it on the new version.",
};

/** A market's changed checks: its mints and short address, then each check's outcome before and now, or what its state says. */
function changedMarket(b: Builder, change: { market: string; mints: NamedMint[]; checks: ChangedCheck[]; state?: WatchedMarketResult["state"] }): void {
  const state = change.state ?? "changed";
  lines(b, [
    (b) => void marketWords(b, change.market, change.mints).text(":"),
    ...(state === "changed"
      ? change.checks.map(
          (c) => (b: Builder) =>
            void b
              .text(`${c.name} (`)
              .sentence(`\`${c.check}\``)
              .text(`): ${c.from === null ? "not run before" : c.from}, now ${c.to}.${c.check === READABLE && c.to === "fail" ? " Its strategy's new version cannot read it: the market is stranded." : ""}`),
        )
      : [(b: Builder) => void b.text(WATCHED_STATE[state])]),
  ]);
}

/** Canary's results on an upgraded strategy's new version, as the second message of its upgrade alert. */
export function upgradeResults(origin: string, input: UpgradeResultsInput): Message {
  if (input.watched) return watchedResults(origin, input, input.watched);
  const { strategy, previousSlot, markets, failed, changes } = input;
  const opening = (b: Builder) => resultsOpening(b, input);
  const previous = `the version deployed in slot ${formatInteger(previousSlot)}`;
  const closing = (b: Builder) => {
    if (failed) b.text(`Aviary could not run ${formatInteger(failed)} of its ${plural(markets, "market")}.`).line().line();
    b.text("Devnet.");
  };
  // Markets in order until the next would pass a message; the rest are counted, and every result is on Aviary.
  const fixed = measure(origin, (b) => {
    opening(b);
    b.line().line().text(`Changed from ${previous}:`).line().line();
    closing(b);
  });
  const more = (n: number) => `And ${plural(n, "more market")} changed: every result is on Aviary.`;
  const room = MESSAGE_MAX_LENGTH - fixed - measure(origin, (b) => b.text(more(changes.length))) - 2;
  const shown: UpgradeResultsInput["changes"] = [];
  let used = 0;
  for (const change of changes) {
    const length = measure(origin, (b) => changedMarket(b, change)) + 1;
    if (used + length > room) break;
    shown.push(change);
    used += length;
  }
  const b = message(origin);
  opening(b);
  b.line().line();
  if (!changes.length) b.text(`No outcome changed from ${previous}, on its ${plural(markets, "market")}.`);
  else {
    b.text(`Changed from ${previous}:`);
    for (const change of shown) {
      b.line();
      changedMarket(b, change);
    }
    if (shown.length < changes.length) b.line().text(more(changes.length - shown.length));
  }
  b.line().line();
  closing(b);
  return b.button("Open in Aviary", PAGES.strategy(strategy.program)).build();
}

/** The opening of an upgrade's results: which strategy's new version Canary finished on. */
function resultsOpening(b: Builder, input: UpgradeResultsInput): void {
  b.text("Canary finished on the new version of ");
  if (input.strategy.name) b.author(input.strategy.name, input.strategy.program, { short: true });
  else b.shortAddress(input.strategy.program);
  b.text(`, ${deployedWords(input.version)}.`);
}

/** An upgrade's results for a chat watching only some of the strategy's markets: each of those, in order, as far as one message holds. */
function watchedResults(origin: string, input: UpgradeResultsInput, watched: WatchedMarketResult[]): Message {
  const head = `The markets this chat watches, against the version deployed in slot ${formatInteger(input.previousSlot)}:`;
  const fixed = measure(origin, (b) => {
    resultsOpening(b, input);
    b.line().line().text(head).line().line().text("Devnet.");
  });
  const more = (n: number) => `And ${plural(n, "more watched market")}: every result is on Aviary.`;
  const room = MESSAGE_MAX_LENGTH - fixed - measure(origin, (b) => b.text(more(watched.length))) - 2;
  const shown: WatchedMarketResult[] = [];
  let used = 0;
  for (const w of watched) {
    const length = measure(origin, (b) => changedMarket(b, w)) + 1;
    if (used + length > room) break;
    shown.push(w);
    used += length;
  }
  const b = message(origin);
  resultsOpening(b, input);
  b.line().line().text(head);
  for (const w of shown) {
    b.line();
    changedMarket(b, w);
  }
  if (shown.length < watched.length) b.line().text(more(watched.length - shown.length));
  return b.line().line().text("Devnet.").button("Open in Aviary", PAGES.strategy(input.strategy.program)).build();
}

export type OutcomeChangeInput = {
  market: { address: string; mints: NamedMint[]; strategy: string; strategy_name: string | null };
  /** Each check whose outcome changed, with the outcome before and the market's result now, as its Canary results show it. */
  changes: { from: Outcome; result: CanaryResult }[];
};

/**
 * A watched market's changed Canary outcomes, from one run (#134): each check's outcome before and now,
 * with the reason code wrote, then the run's time, slot and strategy version; a `readable` that now fails
 * says the market is stranded. Several messages when one would pass Telegram's limit, the buttons under the last.
 */
export function outcomeChanged(origin: string, input: OutcomeChangeInput): Message[] {
  const { market, changes } = input;
  const head = (b: Builder) => {
    b.text(ALERT_HEADINGS.outcomeChanged).line().line();
    marketWords(b, market.address, market.mints).text(", of strategy ");
    if (market.strategy_name) b.author(market.strategy_name, market.strategy, { short: true });
    else b.shortAddress(market.strategy);
    b.text(":");
  };
  const stranded = changes.some((c) => c.result.check === READABLE && c.result.outcome === "fail");
  const blocks: ((b: Builder) => void)[] = changes.map(
    ({ from, result: r }) =>
      (b: Builder) =>
        void lines(b, [
          (b) => b.text(`${r.name} (`).sentence(`\`${r.check}\``).text(`): ${from}, now ${r.outcome}. `).sentence(r.reason, { mints: market.mints, quoted: quotedIn(r.refusals) }),
          (b) => b.text(r.ran),
        ]),
  );
  if (stranded) blocks.push((b) => void b.text("Its strategy's current version cannot read it: the market is stranded, and cannot be quoted or traded through Pipeline."));
  blocks.push((b) => void b.text("Devnet."));
  return inMessages(origin, head, blocks, (b) =>
    b.callback("Canary results", callbackData("marketCanary", market.address)).callback("Unwatch", callbackData("unwatch", market.address)).button("Open in Aviary", PAGES.market(market.address)),
  );
}
