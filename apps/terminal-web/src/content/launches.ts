// Every word Aviary shows of a curve launch (#274; docs/spec/pipescope-launches.md): its stage on the
// feed's rows and the market page's head, the market page's Launch tab, and the feed's launch filter.
// Progress describes and never recommends: no urging, no ranking of launches (PIPESCOPE-66,
// PIPESCOPE-71). Where a figure cannot be read, the words say so and no figure is shown.
import type { LaunchFilter } from "terminal-api/config";
import type { LaunchStage, LaunchSummary, MarketLaunch } from "terminal-api/contract";
import { formatPercentPpm } from "@/format";

/** A stage in a word or two, as a row's chip and the head say it. */
export const STAGE_LABEL: Readonly<Record<LaunchStage, string>> = {
  "awaiting-funds": "Not open yet",
  "on-curve": "On its curve",
  "threshold-reached": "Threshold reached",
  graduated: "Graduated",
  refunding: "Refunding",
  cancelled: "Cancelled",
};

/**
 * A launch its program no longer reads, left behind by an upgrade (#471; GLOSSARY.md, Stranded market):
 * the curves Pipeline UBC 1.2 to 1.4 wrote, which 1.5 refuses. Said in place of its stage unless it had
 * graduated, whose new market trades on its own, or was cancelled, which it stays.
 */
export const STRANDED_LABEL = "Stranded";

/** Whether a launch is said as stranded in place of its stage. */
export const saysStranded = (launch: Pick<LaunchSummary, "stranded" | "stage">) => launch.stranded === true && launch.stage !== "graduated" && launch.stage !== "cancelled";

/**
 * What a share on its curve is of, said after it in a row's chip (#401: a bare "0.0%" said nothing
 * until hovered): a UBC launch's raise towards its graduation threshold, a curve that sells out the
 * share of its tokens sold.
 */
export const SHARE_OF: Readonly<Record<LaunchSummary["kind"], string>> = { ubc: "raised", "sells-out": "sold" };

/** What a row's chip says in full, on hover and focus. */
export function stageSentence(launch: LaunchSummary): string {
  const share = formatPercentPpm(launch.progress_ppm);
  if (saysStranded(launch)) return "Stranded: launched by an earlier version of its strategy, which the current one cannot read, so it can no longer be traded, graduated or redeemed.";
  switch (launch.stage) {
    case "awaiting-funds":
      return "A curve of an existing token that opens once its whole supply has been deposited.";
    case "on-curve":
      return launch.kind === "ubc" ? `On its curve: ${share} of its graduation threshold raised.` : `On its curve: ${share} of the curve's tokens sold; once all are sold it becomes a pool in this market.`;
    case "threshold-reached":
      return "Raised its threshold and waits for anyone to graduate it into its new market; if nobody does within 3 days, it refunds.";
    case "graduated":
      return launch.kind === "ubc" ? "Graduated into a new market." : "Sold out and became a pool in this market.";
    case "refunding":
      return "Refunding: holders hand their tokens back to the curve, at one rate per token.";
    case "cancelled":
      return "Cancelled before it opened: it never traded and never will.";
  }
}

/** The feed's launch filter: its menu's name and its options. */
export const LAUNCH_FILTER = {
  label: "Launch",
  any: "Any",
  options: { near: "Near graduation", graduated: "Graduated", refunding: "Refunding" } satisfies Record<LaunchFilter, string>,
};

/** The Launch tab's own words. */
export const LAUNCH_PANEL = {
  tab: "Launch",
  title: "Launch",
  what: "this launch",
  read: (slot: string) => `Aviary's reading of the curve's account, as its indexer read it at slot ${slot}, after the last transaction that touched it.`,
  progress: "Progress",
  raisedOf: "Raised of its graduation threshold",
  soldOf: "Sold of the curve's tokens",
  raised: "Raised",
  deadline: "Deadline",
  noDeadline: "None: the curve stays open until it completes",
  deadlineFromOpening: (span: string) => `${span} from when it opens`,
  graduateBy: "Graduation open until",
  timeline: "Stages",
  graduatedInto: "Graduated into",
  becamePool: "Became a pool",
  refundRate: "Refund rate",
  redeemed: "Redeemed so far",
  /** The stages in order, for a UBC launch and a curve that sells out. */
  steps: {
    ubc: ["On the curve", "Threshold reached", "Graduated", "Trading in its new market"],
    sellsOut: ["On the curve", "Sold out, a pool in this market", "Trading as a pool"],
    refunding: "Refunding",
  },
  stepNotReached: "not yet",
  /** A stage reached at a time Aviary has not indexed, such as a trade whose block time the RPC did not give. */
  whenUnknown: "time not indexed",
  ubcGraduated: "This launch graduated: its raise and tokens seeded a new market, where its token now trades.",
  sellsOutGraduated: "This curve sold out: the quote it raised and its held-back tokens became a constant-product pool in this same market, which nobody can take liquidity out of.",
  onCurveUbc: "Once the curve has raised its threshold, anyone may graduate it into the strategy its creator chose, within 3 days, or it refunds.",
  onCurveSellsOut: "The buy that takes the last curve token makes this market a constant-product pool, in the same trade.",
  thresholdReached: "The curve has raised its threshold and stopped trading. Anyone may graduate it now; if nobody has by the time above, it refunds instead.",
  awaitingFunds: "This curve launches an existing token and opens once its whole supply has been deposited with fund_curve.",
  refunding: "Trading has stopped and the curve refunds: each holder hands tokens back for the same amount per token, about the average price paid, whenever they redeem.",
  cancelled: "This launch of an existing token was cancelled before it opened, for good: the wallet its creator named took every token deposited, and nobody ever bought from it.",
  /** A curve its program no longer reads (#471): Pipeline UBC 1.5, on devnet since 27 Dec 2026, refuses the curves 1.4 and earlier wrote. */
  stranded:
    "This curve was launched under Pipeline UBC 1.4 or earlier, and version 1.5, which devnet runs since 27 Dec 2026, cannot read it: it can no longer be bought, sold, graduated or redeemed, and its figures stay as its account last recorded them.",
  strandedRefund: "Nobody can redeem any more: version 1.5 cannot read this curve, so the tokens not handed back stay with their holders and the quote left stays in the curve.",
  strandedGraduated: "Version 1.5 of Pipeline UBC cannot read this curve, which an earlier version launched, but the market it graduated into trades on its own.",
  /** In the trade box's place. */
  strandedNoTrade: "This launch's curve was written by an earlier version of Pipeline UBC, which the version devnet runs cannot read, so its market cannot be traded: it gives no quote and takes no swap.",
  cancelledNoTrade: "This launch was cancelled before it opened, so its market cannot be traded: it never took a swap and never will.",
  refundFixed: "Fixed for good by the first redemption: the quote shared out over the tokens the curve sold.",
  /** Before the first redemption: a curve past its deadline, and one that completed and missed its 3 days to graduate (UBC 1.5, #471). */
  refundAtDeadline: "What the first redemption would fix now: the quote raised, over the tokens the curve sold. Gifts go to the curve's fee recipient, and launch fees stay in the curve for good.",
  refundAtWindow: "What the first redemption would fix now: the quote in the curve's vault, launch fees and gifts included, less the creator's unclaimed fees, over the tokens the curve sold.",
  howToClaim:
    "To claim, a holder calls the curve program's redeem with the tokens to hand back, and it pays this rate for each token that arrives. Aviary has no form for redeem, because Pipeline UBC publishes no metadata to build one from.",
  left: (words: string) => `${words} left`,
  passed: "passed",
  unreadable: {
    layout:
      "This curve's account was written by an earlier version of its program, whose layout Aviary's reading of the current source does not cover, so Aviary shows no progress for it and draws no curve, rather than a guess.",
    unpublished:
      "Its program's source is not published, so Aviary cannot read where a launch stands or the shape of its curve, and shows no progress and draws no curve rather than a guess. Its metadata says a launch becomes a pool in this market once its curve sells out.",
    missing: "Aviary has not read this curve's account yet, so it shows no progress for it and draws no curve.",
  } satisfies Record<NonNullable<MarketLaunch["unreadable"]>, string>,
  source: "Aviary reads this curve from its program's published source, and its reading can fall out of date when the program is upgraded, as its strategy card says:",
};

/**
 * The curve's shape under its progress (#305; docs/spec/pipescope-launches.md, The curve's shape): a
 * picture of the curve from its account, never a quote, said so on the tab.
 */
export const LAUNCH_CURVE = {
  title: "The curve",
  chart: (rise: string) => `The curve's price against tokens sold, on a log scale, rising ${rise} times from its first token to graduation.`,
  axisPrice: "Price, log scale",
  axisSold: "Tokens sold",
  /** The marks, as the chart's key names them. */
  start: "First token",
  now: "Now",
  stoppedAt: "Where it stopped",
  graduation: "Graduation",
  poolNow: "Its pool now",
  nowIs: "Now is the price of its next token before fees; the market's head shows what the last trade paid on average.",
  poolIs: "It sold out and trades as a pool in this market, no longer on its curve.",
  /** "From its first token to graduation the price rises 12.3 times, from … to …". */
  rise: "From its first token to graduation the price rises",
  times: (rise: string) => `${rise} times`,
  seeded: "are held back to seed its pool at graduation, which opens at about the graduation price.",
  buys: "What a buy would move the price to",
  intoTheCurve: "into the curve",
  wouldMove: "would move it to",
  rest: "buys every token left and graduates it, at the graduation price.",
  amountsAfterFees: "Amounts are quote that reaches the curve, after every fee.",
  notAQuote: "This is a picture of the curve from its account, not a quote: the trade box quotes the router.",
  /** A stranded curve's page has no trade box (#471). */
  notAQuoteStranded: "This is a picture of the curve from its account, not a quote.",
  feeInReserves: "Its curve fee stays in its reserves, so every trade lifts the curve a little: the prices ahead, and the example buys, are drawn as it stands now and leave that lift out, so they will end a little higher.",
  noDecimals: "Aviary has not read the decimals of this market's mints, so it cannot draw the curve's prices.",
  cannotDraw: "This curve's account holds figures that make no curve Aviary's reading of its source knows, so Aviary draws none rather than a guess.",
};

/** How many times a price rises: one decimal place below 100, whole and grouped above. */
export function formatRise(times: number): string {
  return times < 100 ? times.toFixed(1) : Math.round(times).toLocaleString("en-US");
}

/** A price's move as a share: "+4.2%", whole and grouped from 100% up. */
export function formatMove(ratio: number): string {
  const percent = (ratio - 1) * 100;
  return `+${percent < 100 ? percent.toFixed(1) : Math.round(percent).toLocaleString("en-US")}%`;
}

/** The source each curve is read from, as terminal-indexer's readers name it. */
export const LAUNCH_SOURCES: Readonly<Record<string, { label: string; href: string }>> = {
  // Version 1.5, which devnet runs since 27 Dec 2026, reads only the curves it writes (#471).
  ETrmUegraeyB7B6fXBfANmV7w9aEwM3wUEUzFHqo5zAb: { label: "Pipeline UBC at commit 9182bd2, version 1.5 (GitHub)", href: "https://github.com/MetalLegBob/pipeline-ubc/blob/9182bd2ab76298ca2f50d6f26e82dfce0bf84450/programs/bonding-curve/src/lib.rs" },
  "4scUVyL9JbLjvkppBk8PYNGRPMCQfp7ppdBFkthDYPLA": { label: "the launch curve at commit f143081, Pipeline's pull request 2 (GitHub)", href: "https://github.com/Heisenburgirs/pipeline/blob/f14308186411af46be195dd5d4d8116a20ddf5b0/programs/launch-curve/src/lib.rs" },
  "4LHmX6x7xgB2eNeuRsuF3U3huhFoyfYeddRLzsBwzvPc": { label: "the perp-backed curve at commit 2ceae74 (GitHub)", href: "https://github.com/Heisenburgirs/pipeline/blob/2ceae74f8e0ba70016d8bf1b3d538eb18d35413b/programs/perp-curve/src/lib.rs" },
  "2TmcmquxnCB8AHoLmLJFYxZnVQdm9pREMEsmHqByQq7G": { label: "the gacha curve at commit da71491 (GitHub)", href: "https://github.com/Heisenburgirs/pipeline/blob/da71491c660e0d3efbf10161500701896030c166/programs/gacha-curve/src/lib.rs" },
};

/** The source a stranded curve is read from: the last version of its program that read it (#471). */
export const STRANDED_LAUNCH_SOURCES: Readonly<Record<string, { label: string; href: string }>> = {
  ETrmUegraeyB7B6fXBfANmV7w9aEwM3wUEUzFHqo5zAb: { label: "Pipeline UBC at commit aa953c9, version 1.4, the last that read this curve (GitHub)", href: "https://github.com/MetalLegBob/pipeline-ubc/blob/aa953c94e71491d6431263c6dbc7b408f08a749a/programs/bonding-curve/src/lib.rs" },
};

/** A span of time left, in its two largest units: "2 d 4 h", "3 h 12 min", "45 s". */
export function timeLeft(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3_600);
  const m = Math.floor((s % 3_600) / 60);
  if (d > 0) return `${d} d ${h} h`;
  if (h > 0) return `${h} h ${m} min`;
  if (m > 0) return `${m} min ${s % 60} s`;
  return `${s} s`;
}
