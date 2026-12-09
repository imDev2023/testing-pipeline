// The parts several of the bot's lookups share (docs/spec/pipescope-telegram.md, Lookups): how a
// strategy version, the fees and Canary's results are worded, each in the pages' own words.
import { formatBps, formatDayOf, formatInteger } from "../format";
import { message, type Message, type NamedMint } from "../message";
import { MESSAGE_MAX_LENGTH } from "../config";
import type { CanaryData, CanaryRefusal, CanaryResult, CanaryRules, FeesData, Outcome } from "./data";

export type Builder = ReturnType<typeof message>;

/** Aviary's pages, by path on its origin (terminal-web's routes). */
export const PAGES = {
  home: "/",
  fees: "/fees",
  market: (address: string) => `/markets/${address}`,
  strategy: (address: string) => `/strategies/${address}`,
  search: (q: string) => `/search?q=${encodeURIComponent(q)}`,
};

/** "deployed in slot 525,467,612 on 20 Nov 2026", or without the day before its transaction is found. */
export function deployedWords(version: { deploy_slot: number; deployed_at: string | null }): string {
  return `deployed in slot ${formatInteger(version.deploy_slot)}${version.deployed_at ? ` on ${formatDayOf(new Date(version.deployed_at))}` : ""}`;
}

/** The pages' notice while an upgrade has no results (PIPESCOPE-19): "Upgraded on 24 Nov 2026; tests and explanation for this version are pending." */
export function upgradeWords(upgrade: { upgraded_at: string }, explained: boolean): string {
  return `Upgraded on ${formatDayOf(new Date(upgrade.upgraded_at))}; ${explained ? "tests" : "tests and explanation"} for this version are pending.`;
}

/** The pages' line where Canary has no results yet: the same words as the market page's Canary card and the strategy page's. */
export const CANARY_PENDING = "Tests for this version are pending. Canary runs every market of a new version once the version is recorded, and its results will be here.";

/** "SOL or USDC", from the API's fee mints, never written here. */
export const paidIn = (fees: FeesData) => {
  const symbols = fees.fee_mints.map((m) => m.symbol);
  return symbols.length < 2 ? symbols.join("") : `${symbols.slice(0, -1).join(", ")} or ${symbols.at(-1)}`;
};

/** The fees a market card states (docs/spec/pipescope-telegram.md, "What the card says before the link"). */
export function feesLine(b: Builder, fees: FeesData): Builder {
  return b.text(
    `Fees: Pipeline fee ${formatBps(fees.pipeline_fee_bps)} on every swap; Aviary fee ${formatBps(fees.integrator_fee_bps)} on swaps you pay in ${paidIn(fees)}, none otherwise. The strategy's own fees and taxes are included in its quote.`,
  );
}

/** The author text a result's reason can quote: each refusing program's own error name and message. */
export function quotedIn(refusals: readonly CanaryRefusal[]): string[] {
  return refusals.flatMap((r) => [r.name && r.message ? `${r.name}: ${r.message}` : null, r.name, r.message].filter((q): q is string => !!q));
}

/** One result as the bot words it (PIPESCOPE-59): its outcome word, its plain name and check, and the reason code wrote, which states its numbers. */
export function resultLine(b: Builder, r: CanaryResult, mints: readonly NamedMint[]): Builder {
  return b.text(`${r.outcome}: ${r.name} (`).sentence(`\`${r.check}\``).text("). ").sentence(r.reason, { mints, quoted: quotedIn(r.refusals) });
}

const COUNTED: Outcome[] = ["pass", "warn", "fail", "not run", "noted"];

/** "13 pass, 1 not run and 1 noted", the outcomes `results` hold that `of` names, in the outcomes' order. */
export function tally(results: readonly { outcome: Outcome }[], of: readonly Outcome[] = COUNTED): string {
  const parts = of.flatMap((o) => {
    const n = results.filter((r) => r.outcome === o).length;
    return n ? [`${formatInteger(n)} ${o}`] : [];
  });
  return parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/**
 * A market's Canary results as its card shows them (docs/spec/pipescope-telegram.md, The market card,
 * part 5): the strategy version and the run's date; every fail and then every warn of the market as it
 * is, each with its reason, at most `reasons` of them (the rest counted); how many passed, were not run
 * or were noted; and last the If an authority acts part's warns and fails (CANARY-72), counted nowhere else.
 */
export function canaryPart(b: Builder, canary: CanaryData, mints: readonly NamedMint[], rules: CanaryRules, reasons = Infinity): Builder {
  const version = canary.version!;
  const acting = (r: CanaryResult) => rules.ifAuthorityActs.includes(r.check);
  const asItIs = canary.results.filter((r) => !acting(r));
  const flagged = [...asItIs.filter((r) => r.outcome === "fail"), ...asItIs.filter((r) => r.outcome === "warn")];
  const shown = flagged.slice(0, reasons);
  const authorityAll = canary.results.filter((r) => acting(r) && (r.outcome === "fail" || r.outcome === "warn"));
  const authority = authorityAll.slice(0, Math.max(0, reasons - shown.length));
  const hidden = [...flagged.slice(shown.length), ...authorityAll.slice(authority.length)];
  const rest = tally(asItIs, ["pass", "not run", "noted"]);
  const out: ((b: Builder) => void)[] = [
    (b) => b.text(`Canary, on the strategy version deployed in slot ${formatInteger(version.deploy_slot)}, run on ${formatDayOf(new Date(canary.summary!.run_at))}:`),
    ...shown.map((r) => (b: Builder) => void resultLine(b, r, mints)),
  ];
  if (rest) out.push((b) => b.text(`${flagged.length ? "And " : ""}${rest}.`));
  if (authority.length) out.push((b) => b.text("If an authority acts:"), ...authority.map((r) => (b: Builder) => void resultLine(b, r, mints)));
  if (hidden.length) out.push((b) => b.text(`${tally(hidden, ["fail", "warn"])} more: tap Canary results for every one.`));
  return lines(b, out);
}

/** `fills` one to a line, with no line break after the last. */
export function lines(b: Builder, fills: readonly ((b: Builder) => void)[]): Builder {
  fills.forEach((fill, i) => {
    if (i) b.line();
    fill(b);
  });
  return b;
}

/**
 * Messages holding `blocks` in order, a blank line between them, each under Telegram's 4,096
 * characters: a block that would pass the limit starts the next message, and `head` opens every
 * message. `buttons` go under the last. No block ends with a line break of its own.
 */
/** How long `fill` writes, in UTF-16 code units, as Telegram counts it. */
export function measure(origin: string, fill: (b: Builder) => unknown): number {
  const b = message(origin);
  fill(b);
  return b.length;
}

/**
 * `items` in runs that each fit `budget` characters with a line between them, so one long list goes out
 * as several blocks of `inMessages`, none of which alone passes a message.
 */
export function inRuns<T>(origin: string, items: readonly T[], fill: (b: Builder, item: T) => unknown, budget: number): T[][] {
  const runs: T[][] = [[]];
  let used = 0;
  for (const item of items) {
    const length = measure(origin, (b) => fill(b, item)) + 1;
    if (used + length > budget && runs.at(-1)!.length) {
      runs.push([]);
      used = 0;
    }
    runs.at(-1)!.push(item);
    used += length;
  }
  return runs;
}

export function inMessages(origin: string, head: (b: Builder) => unknown, blocks: ((b: Builder) => void)[], buttons?: (b: Builder) => void): Message[] {
  const headLength = measure(origin, head);
  const groups: ((b: Builder) => void)[][] = [[]];
  let used = headLength;
  for (const block of blocks) {
    const length = measure(origin, block) + 2;
    if (used + length > MESSAGE_MAX_LENGTH && groups.at(-1)!.length) {
      groups.push([]);
      used = headLength;
    }
    groups.at(-1)!.push(block);
    used += length;
  }
  return groups.map((group, i) => {
    const b = message(origin);
    head(b);
    for (const block of group) {
      b.line().line();
      block(b);
    }
    if (i === groups.length - 1 && buttons) buttons(b);
    return b.build();
  });
}
