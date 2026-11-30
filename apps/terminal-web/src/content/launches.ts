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
};

/** What a row's chip says in full, on hover and focus. */
export function stageSentence(launch: LaunchSummary): string {
  const share = formatPercentPpm(launch.progress_ppm);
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
  refunding: "Trading has stopped and the curve refunds: each holder hands tokens back for the same amount per token, the average price paid, whenever they redeem.",
  refundFixed: "Fixed for good by the first redemption: the quote shared out over the tokens the curve sold.",
  refundNotFixed: "What the first redemption would fix now: the quote in the curve's vault, less the creator's unclaimed fees, over the tokens the curve sold.",
  howToClaim:
    "To claim, a holder calls the curve program's redeem with the tokens to hand back, and it pays this rate for each token that arrives. Aviary has no form for redeem, because Pipeline UBC publishes no metadata to build one from.",
  left: (words: string) => `${words} left`,
  passed: "passed",
  unreadable: {
    layout:
      "This curve's account was written by an earlier version of its program, whose layout Aviary's reading of the current source does not cover, so Aviary shows no progress for it rather than a guess.",
    unpublished:
      "Its program's source is not published, so Aviary cannot read where a launch stands from its curve, and shows no progress rather than a guess. Its metadata says a launch becomes a pool in this market once its curve sells out.",
    missing: "Aviary has not read this curve's account yet, so it shows no progress for it.",
  } satisfies Record<NonNullable<MarketLaunch["unreadable"]>, string>,
  source: "Aviary reads this curve from its program's published source, and its reading can fall out of date when the program is upgraded, as its strategy card says:",
};

/** The source each curve is read from, as terminal-indexer's readers name it. */
export const LAUNCH_SOURCES: Readonly<Record<string, { label: string; href: string }>> = {
  ETrmUegraeyB7B6fXBfANmV7w9aEwM3wUEUzFHqo5zAb: { label: "Pipeline UBC at commit 1b566a5, version 1.2 (GitHub)", href: "https://github.com/MetalLegBob/pipeline-ubc/blob/1b566a52b58eb4aceacec5eeb3058a336cd5811b/programs/bonding-curve/src/lib.rs" },
  "4scUVyL9JbLjvkppBk8PYNGRPMCQfp7ppdBFkthDYPLA": { label: "the launch curve at commit f143081, Pipeline's pull request 2 (GitHub)", href: "https://github.com/Heisenburgirs/pipeline/blob/f14308186411af46be195dd5d4d8116a20ddf5b0/programs/launch-curve/src/lib.rs" },
  "4LHmX6x7xgB2eNeuRsuF3U3huhFoyfYeddRLzsBwzvPc": { label: "the perp-backed curve at commit 2ceae74 (GitHub)", href: "https://github.com/Heisenburgirs/pipeline/blob/2ceae74f8e0ba70016d8bf1b3d538eb18d35413b/programs/perp-curve/src/lib.rs" },
  "2TmcmquxnCB8AHoLmLJFYxZnVQdm9pREMEsmHqByQq7G": { label: "the gacha curve at commit da71491 (GitHub)", href: "https://github.com/Heisenburgirs/pipeline/blob/da71491c660e0d3efbf10161500701896030c166/programs/gacha-curve/src/lib.rs" },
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
