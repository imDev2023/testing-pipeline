// The strategy page's stat strip (#264): the strategy's key facts as figures, each with its label and
// a note saying what it counts, read from the same fields the page showed before. A figure Aviary has
// not measured is said in words, never drawn as a zero.
import type { Strategy } from "terminal-api/contract";
import type { Card } from "@/content/strategyCards";
import { shortCommit, STATS, VERIFIED_BUILD } from "@/content/strategyPage";
import { feeFigure, feeNote, feeTotal, type FeeRates } from "@/feeTotal";
import { formatDayOf, formatInteger, formatPercentRange } from "@/format";

export type Stat = { key: string; label: string; figure: string; unit?: string; note: string };

/** "a 0.01 SOL buy", or on a market with no SOL side "a buy of 100 tokens", as Canary's sentences say it. */
export const buyOf = (amountWords: string) => (amountWords.endsWith(" SOL") ? `a ${amountWords} buy` : `a buy of ${amountWords}`);

/**
 * What a swap on any of its markets pays (#398, PIPESCOPE-324): Pipeline's fee, its card's own and
 * Aviary's added up as a market's head adds them, the parts in the note; a fee its card cannot count
 * goes after the figure, smaller, in words.
 */
function feeStat(card: Card, rates: FeeRates | null): Pick<Stat, "figure" | "unit" | "note"> {
  const own = card.kind === "generic" ? STATS.genericFee : card.fee;
  if (own.kind === "none") return { figure: STATS.noFee, note: own.note };
  if (!rates) return { figure: STATS.notRead, note: STATS.feesNotRead };
  const total = feeTotal(rates, own, null);
  const { low, high, extra } = feeFigure(total);
  return { figure: low === high ? low : `${low} to ${high}`, ...(extra ? { unit: `+ ${extra}` } : {}), note: feeNote(total) };
}

/** A range of returns as a figure: "86.7 to 91.6%", the sign once at its end, as Canary's own percentages round them. */
function compactRange(minPpm: number, maxPpm: number): string {
  const range = formatPercentRange(minPpm, maxPpm);
  return range.replace(/^([\d.]+)% to /, "$1 to ");
}

/** `rates` are the API's fee rates (`GET /v1/fees`), null when they could not be read. */
export function strategyStats(strategy: Strategy, card: Card, rates: FeeRates | null): Stat[] {
  const { canary, current_version: version } = strategy;
  const roundTrip: Stat = !canary
    ? { key: "round-trip", label: STATS.roundTrip, figure: STATS.notRun, note: STATS.notRunNote }
    : canary.ordinary
      ? { key: "round-trip", label: STATS.roundTrip, figure: compactRange(canary.ordinary.min_ppm, canary.ordinary.max_ppm), note: STATS.back(canary.markets) }
      : { key: "round-trip", label: STATS.roundTrip, figure: STATS.noneTrades, note: STATS.onRun };
  const stranded: Stat = !canary
    ? { key: "stranded", label: STATS.stranded, figure: STATS.notRun, note: STATS.notRunNote }
    : { key: "stranded", label: STATS.stranded, figure: formatInteger(canary.stranded), note: canary.stranded ? STATS.strandedOf(formatInteger(canary.markets)) : STATS.noneStranded };
  const thisVersion: Stat = !version
    ? { key: "version", label: STATS.version, figure: STATS.notRead, note: STATS.notReadNote }
    : version.deployed_at
      ? { key: "version", label: STATS.version, figure: formatDayOf(new Date(version.deployed_at)), note: STATS.slot(formatInteger(version.deploy_slot)) }
      : { key: "version", label: STATS.version, figure: STATS.slot(formatInteger(version.deploy_slot)), note: STATS.noDate };
  return [
    { key: "markets", label: STATS.markets, figure: formatInteger(strategy.market_count), note: STATS.registered(formatDayOf(new Date(strategy.registered_at))) },
    roundTrip,
    stranded,
    { key: "fees", label: STATS.fees, ...feeStat(card, rates) },
    thisVersion,
    strategy.verified_build
      ? { key: "build", label: STATS.build, figure: VERIFIED_BUILD.verified, note: VERIFIED_BUILD.verifiedNote(shortCommit(strategy.verified_build.commit)) }
      : { key: "build", label: STATS.build, figure: STATS.noBuild, note: STATS.noBuildNote },
  ];
}

/** Words a tile's letters pass over: Aviary's own name and the small words of a name. */
const PASSED = new Set(["aviary", "a", "an", "the", "of", "for", "on", "and"]);

/**
 * The two letters on a strategy's tile in its summary card: the first letters of the first two words
 * of its name past Aviary's own and the small words, or a one-word name's first two letters; without
 * a name, its address's first two characters.
 */
export function strategyInitials(name: string | null, program: string): string {
  const words = (name ?? "")
    .replace(/\(.*?\)/g, " ")
    .split(/[\s-]+/)
    .map((w) => w.replace(/[^\p{L}\p{N}]/gu, ""))
    .filter((w) => w && !PASSED.has(w.toLowerCase()));
  if (!words.length) return program.slice(0, 2);
  const letters = words.length === 1 ? words[0]!.slice(0, 2) : `${words[0]![0]}${words[1]![0]}`;
  return letters.toUpperCase();
}
