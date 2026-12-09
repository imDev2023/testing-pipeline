// The alerts' own messages (docs/spec/pipescope-telegram.md, "What is sent", The channel; PIPESCOPE-44,
// PIPESCOPE-48, PIPESCOPE-51; #133). A new market's alert is its card and a new strategy's or an
// upgrade's the strategy's card, each opened by one of ALERT_HEADINGS; an upgrade's results follow as a
// second message, a reply to the first, naming every outcome that changed from the previous version, or
// saying that none did.
import { MESSAGE_MAX_LENGTH } from "./config";
import { formatInteger } from "./format";
import { message, type Message, type NamedMint } from "./message";
import type { Outcome } from "./lookups/data";
import { deployedWords, lines, measure, PAGES, type Builder } from "./lookups/parts";

/** The line that opens each alert, saying what happened, in the bot's own words. */
export const ALERT_HEADINGS = {
  newMarket: "New market on Pipeline, with Canary's first results.",
  /** A new market whose first Canary run had not finished within NEW_MARKET_CANARY_WAIT_MS (PIPESCOPE-48). */
  newMarketPending: "New market on Pipeline. Canary's tests of it are pending.",
  newStrategy: "New strategy registered with Pipeline.",
  upgrade: "Strategy upgraded: a new version is deployed.",
} as const;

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
};

const plural = (n: number, one: string) => `${formatInteger(n)} ${one}${n === 1 ? "" : "s"}`;

/** A market's changed checks: its mints and short address, then each check's outcome before and now. */
function changedMarket(b: Builder, change: UpgradeResultsInput["changes"][number]): void {
  lines(b, [
    (b) => {
      if (change.mints.length) {
        change.mints.forEach((m, i) => (i ? b.text(" / ") : b).mint(m, change.mints));
        b.text(", market ").shortAddress(change.market).text(":");
      } else b.text("Market ").shortAddress(change.market).text(":");
    },
    ...change.checks.map((c) => (b: Builder) => void b.text(`${c.name} (`).sentence(`\`${c.check}\``).text(`): ${c.from === null ? "not run before" : c.from}, now ${c.to}.`)),
  ]);
}

/** Canary's results on an upgraded strategy's new version, as the second message of its upgrade alert. */
export function upgradeResults(origin: string, input: UpgradeResultsInput): Message {
  const { strategy, version, previousSlot, markets, failed, changes } = input;
  const opening = (b: Builder) => {
    b.text("Canary finished on the new version of ");
    if (strategy.name) b.author(strategy.name, strategy.program, { short: true });
    else b.shortAddress(strategy.program);
    b.text(`, ${deployedWords(version)}.`);
  };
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
