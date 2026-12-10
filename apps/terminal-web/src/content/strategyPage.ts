// The strategy page's own words (#264; docs/spec/pipescope-screens.md, Strategy page): the summary
// card's chips and buttons, the stat strip's labels and notes, and the side cards' headings, written
// once here so the page, its tests and the guide name them alike. The card's sections keep their own
// words in strategyCards.ts.
import type { OwnFee } from "@/feeTotal";

/**
 * The verified build (#128, PIPESCOPE-35): the repository and commit Aviary rebuilt with solana-verify
 * and got the deployed bytes from, or, with none, said in words in the stat strip and in the facts,
 * never as a bare "None" (#290). The repository is the author's link, shown as plain text; the build
 * is Aviary's own run.
 */
export const VERIFIED_BUILD = {
  label: "Verified build",
  none: "Not verified",
  noneNote: "no build of its source matched",
  noneFact: "Not verified: no build of its source matched",
  verified: "Verified",
  verifiedNote: (commit: string) => `built from commit ${commit}`,
  at: "at commit",
  run: "Aviary's build",
} as const;

/** A commit as the page writes it: its first seven characters, the whole on hover. */
export const shortCommit = (commit: string) => commit.slice(0, 7);

/** A repository's link as the facts write it, as plain text: without its scheme or a trailing `.git`. */
export const repositoryWords = (repository: string) => repository.replace(/^https?:\/\//, "").replace(/(\.git)?\/*$/, "");

/** The stat strip under the summary card: each stat's label, and the notes it can carry. */
export const STATS = {
  markets: "Markets",
  registered: (day: string) => `registered ${day}`,
  roundTrip: "Canary round trip",
  back: (markets: number) => (markets === 1 ? "back, on its one market" : "back, across its markets"),
  noneTrades: "None trades",
  onRun: "on the markets Canary ran",
  stranded: "Stranded markets",
  noneStranded: "none this version cannot read",
  strandedOf: (markets: string) => `of ${markets} this version cannot read`,
  notRun: "Not run",
  notRunNote: "Canary has not run on this version yet",
  fees: "Fees",
  genericFee: { kind: "unread", name: "the strategy's own fee, not read", short: "its own" } satisfies OwnFee as OwnFee,
  noFee: "No fee",
  feesNotRead: "the fee rates could not be read",
  version: "This version",
  slot: (slot: string) => `slot ${slot}`,
  noDate: "its deploy's date not found yet",
  notRead: "Not read",
  notReadNote: "its program has not been read yet",
  build: VERIFIED_BUILD.label,
  noBuild: VERIFIED_BUILD.none,
  noBuildNote: VERIFIED_BUILD.noneNote,
} as const;

/** The summary card: the strip's own label, the chips and the buttons. */
export const SUMMARY = {
  /** The page's way back to every strategy, before its name (#266 may point it at its guide to choosing one). */
  crumbs: "Strategies",
  strip: "Key facts",
  chips: "About this strategy",
  whose: { ours: "Aviary's own", theirs: "Not ours: Aviary's reading", generic: "No card yet" },
  upgrade: { upgradeable: "Upgradeable", frozen: "Frozen", unknown: "Upgrade not read" },
  metadata: {
    valid: "Metadata valid",
    invalid: "Metadata invalid",
    unreachable: "Metadata unreachable",
    missing: "Metadata missing",
    "not-fetched": "Metadata not read yet",
  },
  seeMarkets: (n: string) => (n === "1" ? "See its market" : `See its ${n} markets`),
  create: "Create a market",
} as const;

/** The side cards' headings and the Canary card's words. */
export const SIDE = {
  canary: "What Canary saw",
  checked: (markets: string) => `of ${markets} ${markets === "1" ? "market" : "markets"} checked`,
  checksLink: (n: string) => `See its ${n} checks`,
  program: "Its program",
} as const;
