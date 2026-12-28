// The guide to choosing a strategy (#266; docs/spec/pipescope-screens.md, "Choosing a strategy"):
// for each strategy Aviary lists, how to use it step by step and what sets it apart, the questions
// that lead a reader to the strategies that fit a goal, and the page's own words. This module is the
// one place they live. What a strategy is, how its markets work, what to watch for and who can still
// change it are its card's (./strategyCards.ts), which the guide shows rather than repeats; what
// Aviary measured (who can upgrade it, what Canary saw) and the fees Pipeline and Aviary take are read
// with the page; our products' numbers come from each program's published constants and the third-party
// figures from THIRD_PARTY_TERMS, so no figure is written into these words.
//
// Suggestions say which strategy fits a goal, never that one is safe or better overall: Canary detects
// and never scores, and nothing is ranked or badged (PIPESCOPE-66, PIPESCOPE-71).
import { BUY_WALL_AMM_PROGRAM_ADDRESS, DESIGNER_SHARE_BPS, SUITE_SHARE_BPS as BUY_WALL_SUITE_SHARE_BPS } from "buy-wall-amm-scripts/client/index.ts";
import { LENDING_AMM_PROGRAM_ADDRESS, MAX_LP_FEE_BPS } from "lending-amm-scripts/client/index.ts";
import { MAX_FEE_BPS as SINGLE_USE_MAX_FEE_BPS, SINGLE_USE_TIME_GATED_PROGRAM_ADDRESS } from "single-use-time-gated-scripts/client/index.ts";
import { MAX_TAX_BPS, SUITE_SHARE_BPS as TAX_SUITE_SHARE_BPS, TAX_AMM_PROGRAM_ADDRESS } from "tax-amm-scripts/client/index.ts";
import { BUY_WALL_BOUNDS, percent, THIRD_PARTY_TERMS as T } from "./strategyCards";

const COUNTERFLOW = "9jd6k8HQkcU2jxe2AcTZVLDGccbo3S8Py6e6E6Aee7QP";
const PIPEUP_LAUNCHPAD = "4iXya1F7TozDVKnBCCjUL1pHe1xgneC2qqhVjW4rEFNo";
const SNIPER_TAX_LAUNCH = "EZwLuZ8mSiBoeKtbHwQK4kxCqqj4JuureT1kHpTK3i6b";
const PERP_CURVE = "4LHmX6x7xgB2eNeuRsuF3U3huhFoyfYeddRLzsBwzvPc";
const GACHA_CURVE = "2TmcmquxnCB8AHoLmLJFYxZnVQdm9pREMEsmHqByQq7G";
const LAUNCH_CURVE = "4scUVyL9JbLjvkppBk8PYNGRPMCQfp7ppdBFkthDYPLA";
const EXAMPLE_POOL = "yRptCdde1du1JYR2DcNFtLC1fkp5Asd6rE3XSvZoUFx";
const PIPELINE_UBC = "ETrmUegraeyB7B6fXBfANmV7w9aEwM3wUEUzFHqo5zAb";
const GRADUATION_POOL = "4ajWF6Y3wsxXUbvvaEu7ZcA2RosB1YfaXcqot8kguwJD";

/** One of a strategy's own actions beyond trading: its instruction's name and what it does, and whether Aviary's keeper runner calls it. */
export type GuideAction = { name: string; what: string; keeper?: true };

/** How a reader uses a strategy, and what the comparison says of it. */
export type GuideEntry = {
  /** The section's anchor on the page, which the strategy page and Create market link to. */
  slug: string;
  /** Its name, where the listing gives none: its metadata's, or the name its card's sources give it. */
  name: string;
  /** How a market of it is made, step by step, from where it is made. */
  create: readonly string[];
  /** How it is traded in Aviary. */
  trade: readonly string[];
  /** Its own actions beyond trading, each as its program names it; none for a strategy with none Aviary could read. */
  actions: readonly GuideAction[];
  /** What the comparison says of it, each a short phrase. */
  compare: {
    /** The strategy's own fees and taxes, beyond Pipeline's and Aviary's. */
    fees: string;
    /** Whether its liquidity is locked or can be taken back out. */
    liquidity: string;
    /** Who can change what, short of upgrading its program. */
    changes: string;
  };
};

/** The page's own words. */
export const STRATEGY_GUIDE_TEXT = {
  heading: "Choose a strategy",
  lede: "Every strategy Aviary lists: how to use it, when it fits a goal and how they differ, so a launcher or a trader can choose the one that fits.",
  notes: [
    "Suggestions here say which strategy fits a goal, never that one is safe or better overall: Canary detects and never scores, and nothing on this page is ranked.",
    "A strategy that is not Aviary's is described as Aviary's reading of its published source or its metadata, and can fall out of date when it changes; its strategy page lists the sources.",
    "Everything here runs on Solana devnet with test tokens, and Aviary never holds your keys: you sign every transaction in your own wallet.",
  ],
  contentsLabel: "On this page",
  questionsHeading: "When to use which",
  questionsLede: "Answer the question that matches your goal: each leads to the strategies that fit it, and says why.",
  fitsLabel: "Fits",
  compareHeading: "Side by side",
  compareLede: "Each strategy on what a reader chooses by. The upgrade key and Canary's figures are read now; the rest is each strategy's rules, from its card.",
  compareCaption: "Every strategy Aviary lists, side by side",
  columns: {
    strategy: "Strategy",
    fees: "Its own fees and taxes",
    liquidity: "Liquidity",
    changes: "Who can change what",
    upgrade: "Upgradeable or frozen",
    exact: "Exact in or out, in Aviary",
    actions: "Its own actions",
    canary: "What Canary measured",
  },
  strategiesHeading: "Each strategy",
  parts: {
    works: "How a market works",
    create: "Make a market",
    trade: "Trade it",
    actions: "Its own actions",
    costs: "What it costs",
    change: "Who can still change it",
    watch: "What to watch for",
    canary: "What Canary measured",
  },
  noActions: "None beyond trading.",
  keeperRuns: "Aviary's keeper runner calls it when it is due; anyone else may too.",
  strategyPage: "Its strategy page",
  createIt: "Open its create form",
  exactInOnly: "Exact in only: you fix what you pay.",
  exactOut: "Exact in, and exact out where the pool takes it.",
  /** Whose words a section holds, for a strategy that is not ours: its sources are listed on its strategy page, not here. */
  theirs: (title: string, checked: string) => `Not ours. Aviary's reading of ${title}, from the sources its strategy page lists, as checked on ${checked}; it can fall out of date when the strategy changes.`,
  notRead: "Not read.",
  canaryDetects: "Canary detects; it cannot prove a strategy safe.",
  generic: {
    create: [
      "If its metadata describes a create form, Create market opens it; otherwise its markets are made from its author's own tools.",
    ],
    trade: ["Trade its markets from their pages' trade box, after reading its strategy page and what Canary saw on its markets."],
    fees: "Not read: Aviary has no reading of this strategy, so its own fees show only in each quote.",
  },
  costs: {
    pipeline: (rate: string) => `Pipeline's router takes ${rate} of every swap.`,
    aviary: (rate: string, mints: string) => `Aviary takes ${rate} of every swap you pay in ${mints}.`,
    network: "Solana's network fee on every transaction, and every fee shown in the trade box before you sign.",
  },
  failure: "Could not load the strategies.",
  /** The links other pages give to the guide: above Create market's list, beside each strategy there and on its strategy page, and on the how-to guide. */
  links: {
    chooserLead: "Not sure which fits?",
    chooser: "The guide to choosing a strategy",
    chooserTail: "compares them.",
    section: "How it compares",
    strategyPage: "Compare it with the other strategies",
  },
} as const;

/** The step every launch starts with, since Aviary does not create tokens. */
const MINT_FIRST = "Mint your token first: Aviary does not create tokens, so the form takes a mint you already hold.";
const READ_FIRST = "Read its strategy page and what Canary saw on a market before you trade it.";

const TAX_AMM: GuideEntry = {
  slug: "aviary-tax-amm",
  name: "Aviary Tax AMM",
  create: [
    MINT_FIRST,
    "Open Create market, choose the Aviary Tax AMM and fill in its form, Launch a tax market: the mint, SOL or USDC to pair it with, and whether the tax is taken in that quote or in the token.",
    "Set the buy and sell tax, the range each may move in for the market's life, and whether your wallet keeps the tax authority or nobody does.",
    "Name up to four recipients and their shares, or a share to burn, and check the whole split of every tax shown under them.",
    "Enter the seed, simulate, review and sign: the market, its fee accounts and its seed go in one transaction.",
    "To keep the token inside this one market until a goal or a deadline, launch it with the containment hook's launch script in Aviary's repository instead: the form refuses a contained mint.",
  ],
  trade: [
    "Trade it from its market page's trade box: the quote already includes the tax, and the tax panel shows the rates in force, who receives the tax and any change waiting to apply.",
  ],
  actions: [
    { name: "distribute", what: "Pays out a recipient's slot of the collected tax.", keeper: true },
    { name: "burn", what: "Burns the burn slot's tax." },
    { name: "set_taxes", what: "The tax authority moves a rate inside its range; the change waits before it applies." },
    { name: "set_recipients", what: "The tax authority changes who receives the tax." },
    { name: "renounce_tax_authority", what: "The tax authority gives up its powers for good." },
  ],
  compare: {
    fees: `A buy tax and a sell tax, each at most ${percent(MAX_TAX_BPS)} and kept inside ranges fixed at creation; ${percent(TAX_SUITE_SHARE_BPS)} of each tax is Aviary's suite share, and the recipients you name share the rest.`,
    liquidity: "Seeded once and locked for good: no LP shares.",
    changes: "An optional tax authority moves the rates inside their ranges after a wait, changes the recipients, or renounces.",
  },
};

const BUY_WALL_AMM: GuideEntry = {
  slug: "aviary-buy-wall-amm",
  name: "Aviary Buy Wall AMM",
  create: [
    `${MINT_FIRST} Remove its mint and freeze authorities, and clear any transfer hook, or the seed is refused.`,
    "Open Create market, choose the Aviary Buy Wall AMM and fill in its create form, which starts at IMD's own launch values: the fee, how it splits between the fee recipient and the buy wall, the reward share, the inventory cap's floor and decay, and the two recipients.",
    "Enter the seed in the token and wrapped SOL, simulate, review and sign: the market is created and seeded in one transaction, for good.",
  ],
  trade: [
    "Trade it from its market page's trade box; the buy wall panel shows the price, the buy wall and its floor, the inventory cap and what has been retired and burned.",
  ],
  actions: [
    { name: "place_wall", what: "Places SOL waiting in the market as the buy wall, and tips whoever calls it.", keeper: true },
    { name: "settle", what: "Burns retired tokens, keeping the reward share owed.", keeper: true },
    { name: "pay_rewards", what: "Pays the rewards recipient what it is owed.", keeper: true },
    { name: "sweep_fees", what: "Pays a fee share to its wallet.", keeper: true },
    { name: "set_fee_recipient", what: "The fee recipient hands its role to another wallet." },
    { name: "set_rewards_recipient", what: "The rewards recipient hands its role to another wallet, or to the market's stake pool, which streams the reward share to stakers for good." },
    { name: "open_staking", what: "Opens the market's stake pool, so holders can stake its token." },
    { name: "stake", what: "Stakes the market's token to earn a share of its reward share, streamed to stakers over time." },
    { name: "claim", what: "Pays a staker what its stake has earned so far." },
    { name: "unstake", what: "Takes out any part of a stake at any time, with everything it has earned." },
    { name: "stream_rewards", what: "Moves the reward share owed into the stake pool's stream, for a market that streams to stakers.", keeper: true },
  ],
  compare: {
    fees: `One fee in SOL, ${percent(BUY_WALL_BOUNDS.minFeeBps)} to ${percent(BUY_WALL_BOUNDS.maxFeeBps)}, fixed at creation; ${percent(DESIGNER_SHARE_BPS)} of it is the designer share and ${percent(BUY_WALL_SUITE_SHARE_BPS)} Aviary's suite share.`,
    liquidity: "Seeded once and locked for good: no LP shares.",
    changes: "Nobody, after the seed; each recipient may hand its own role on.",
  },
};

const LENDING_AMM: GuideEntry = {
  slug: "aviary-lending-amm",
  name: "Aviary Lending AMM",
  create: [
    MINT_FIRST,
    "Open Create market, choose the Aviary Lending AMM and fill in its create form: the token, the mint lent to Kamino and the LP fee, which is fixed for good.",
    "Enter the first deposit of each, which sets the price, simulate, review and sign: the market and its first deposit go in one transaction.",
    "To show your liquidity stays, lock your LP shares from the market page's Actions.",
  ],
  trade: [
    "Trade it from its market page's trade box; the lending panel shows the lent side, the buffer, what a sell can take now and the Kamino reserve.",
  ],
  actions: [
    { name: "add_liquidity", what: "Adds liquidity for LP shares." },
    { name: "remove_liquidity", what: "Takes liquidity back out for LP shares." },
    { name: "remove_liquidity_in_kind", what: "Leaves taking the lent part as Kamino's cTokens, which works while Kamino stops redeems." },
    { name: "remove_lent_side", what: "Leaves with the lent side only." },
    { name: "lock_lp", what: "Locks LP shares for good." },
    { name: "rebalance", what: "Lends to Kamino or redeems from it once the buffer leaves its band.", keeper: true },
    { name: "refresh_reserve", what: "Kamino's own instruction, refreshing its reserve so quotes can price the lent side.", keeper: true },
  ],
  compare: {
    fees: `An LP fee, at most ${percent(MAX_LP_FEE_BPS)} and fixed at creation, all of it and Kamino's interest to the LPs.`,
    liquidity: "Open LP shares: anyone may add liquidity and take it back out, in cash or in kind.",
    changes: "Nobody: the program has no admin.",
  },
};

const SINGLE_USE_TIME_GATED: GuideEntry = {
  slug: "aviary-single-use-time-gated",
  name: "Aviary Single-use AMM (time-gated example)",
  create: [
    MINT_FIRST,
    "Revoke its mint and freeze authorities: the seed puts in the token's whole supply and refuses a token whose issuer could still mint or freeze.",
    "Open Create market, choose the Aviary Single-use AMM (time-gated example) and fill in its create form: the two mints, which one is the token, your wallet as the seeder, the market's fee and when buys open and close, which nobody can change later.",
    "Then, from the new market's page, seed it with its Seed the market action: the token's whole supply, the money against it and the hash of the market's terms, which the seed checks so it funds only the market you agreed to.",
    "For a launch of your own rules, ask for a single-use AMM built for your token: its offering page says how.",
  ],
  trade: [
    "Trade it from its market page's trade box once buys have opened; a sale goes through at any time, and a buy before the opening or after the close is refused with the rule's error.",
  ],
  // Its create form makes the market only, so the seed is an action of its own here, unlike our other products' (whose create forms send it).
  actions: [{ name: "seed", what: "Puts in the token's whole supply and the money against it, once, from the seeder the market names, and locks them for good." }],
  compare: {
    fees: `The market's own fee, at most ${percent(SINGLE_USE_MAX_FEE_BPS)}, fixed at creation and kept in the pool.`,
    liquidity: "The token's whole supply and the money against it, seeded once and locked for good: no LP shares.",
    changes: "Nobody, after creation: the opening, the close and the fee are fixed.",
  },
};

const COUNTERFLOW_ENTRY: GuideEntry = {
  slug: "counterflow",
  name: "Counterflow",
  create: ["Open Create market, choose Counterflow and fill in the create form its metadata describes, in its author's words; then simulate, review and sign."],
  trade: [
    "Buy X with the quote token to go long, or buy Short X, its BEAR token, to short X; sell it back to close.",
    "The Counterflow panel shows X's price, Short X outstanding and the shorting capacity left; the trade box offers a fixed output in the directions the pool takes it.",
  ],
  actions: [],
  compare: {
    fees: `A pool fee on the quote side, 0% to ${T.counterflow.maxPoolFee}, set at creation.`,
    liquidity: "Seeded once: no instruction adds or takes out liquidity.",
    changes: "No admin: its metadata says each market's fee recipient and seed authority are fixed at creation.",
  },
};

const PIPEUP_ENTRY: GuideEntry = {
  slug: "pipeup-launchpad",
  name: "PipeUp Launchpad",
  create: ["Aviary offers no create form for it: its metadata describes none, so tokens are launched from its author's own tools."],
  trade: ["Buy on the curve from a market page's trade box; once the curve sells out the same market trades as a pool.", READ_FIRST],
  actions: [],
  compare: {
    fees: `${T.pipeUp.platformFee} to the platform and ${T.pipeUp.creatorFee} to the creator, as its author states, unchecked.`,
    liquidity: "A curve that becomes a pool nobody can take liquidity out of.",
    changes: "Its upgrade key also holds admin instructions that rewrite curves.",
  },
};

const SNIPER_ENTRY: GuideEntry = {
  slug: "sniper-tax-launch",
  name: "Sniper Tax Launch",
  create: ["Open Create market, choose Sniper Tax Launch and fill in the create form its metadata describes: the start rate, the end rate and the window, with your token and SOL; then simulate, review and sign."],
  trade: ["Buy from a market page's trade box once the buy tax has fallen; sells pay no tax.", READ_FIRST],
  actions: [],
  compare: {
    fees: `A buy tax falling from a start rate (at most ${T.sniperTax.maxStartRate}) to an end rate (at most ${T.sniperTax.maxEndRate}) over ${T.sniperTax.windowMinutes} minutes; sells untaxed.`,
    liquidity: "Launched by its creator; no instruction takes liquidity out.",
    changes: "Its admin changes the treasury, the protocol's share and the launch fee for new markets only.",
  },
};

const demoCurve = (slug: string, name: string, fees: string): GuideEntry => ({
  slug,
  name,
  create: ["Aviary offers no create form for it: its metadata fails Pipeline's validator, and its markets so far are its author's own."],
  trade: ["Its markets trade against its author's test quote tokens; one its current version cannot read cannot be traded, as its strategy page shows.", READ_FIRST],
  actions: [],
  compare: { fees, liquidity: "A curve that becomes a locked pool once it sells out.", changes: "Nobody but its upgrade key, which claims its fee." },
});

const PERP_ENTRY: GuideEntry = {
  ...demoCurve("perp-backed-launch-curve", "a perp-backed launch curve", `A creator fee and a treasury fee, each at most ${T.perpCurve.maxCreatorFee}, and ${T.perpCurve.upgradeKeyFee} to its upgrade key.`),
  actions: [
    { name: "deploy", what: "Opens a leveraged position with the treasury on its author's test perp venue." },
    { name: "burn_to_close", what: "Burns tokens for a share of that position." },
  ],
};

const GACHA_ENTRY: GuideEntry = demoCurve("gacha-launch-curve", "a gacha launch curve", `Pot, curve and creator fees, the creator's at most ${T.gachaCurve.maxCreatorFee}, and ${T.gachaCurve.upgradeKeyFee} to its upgrade key.`);
const LAUNCH_CURVE_ENTRY: GuideEntry = demoCurve("launch-curve", "a launch curve", `A creator fee, at most ${T.launchCurve.maxCreatorFee}, and ${T.launchCurve.upgradeKeyFee} to its upgrade key.`);

const EXAMPLE_POOL_ENTRY: GuideEntry = {
  slug: "pipeline-example-pool",
  name: "Pipeline's example constant-product pool",
  create: [
    "Aviary offers no create form for it: its metadata cannot be fetched. Its markets are made by graduating a Pipeline UBC curve into it, or from Pipeline's own tools.",
  ],
  trade: ["Trade it from a market page's trade box.", READ_FIRST],
  actions: [{ name: "deposit", what: "Adds liquidity to a pool, for good: there is no instruction to take it back." }],
  compare: {
    fees: "A fee chosen for each pool at creation, kept in its reserves.",
    liquidity: "Anyone may deposit; nothing takes liquidity out, and there are no LP shares.",
    changes: "Nobody but its upgrade key, Pipeline's devnet authority.",
  },
};

const UBC_ENTRY: GuideEntry = {
  slug: "pipeline-ubc",
  name: "Pipeline UBC",
  create: [
    "Aviary offers no create form for it: its metadata cannot be fetched, so curves are launched from its author's own tools, choosing the AMM a curve graduates into.",
  ],
  trade: [
    "Buy on a curve from its market page's trade box while it trades; once it graduates, trade the new market it seeded; if it refunds, holders redeem with its author's tools.",
    "Version 1.5 (commit 9182bd2), on devnet since 27 Dec 2026, cannot read curves launched before it: they can no longer be traded, graduated or redeemed, and their pages say they are stranded.",
    READ_FIRST,
  ],
  actions: [
    { name: "graduate", what: "Anyone may move a curve that raised its target into a new market on the AMM its creator chose." },
    { name: "cancel_launch", what: "Before an existing token's launch opens, or past its deadline if it sold nothing, the wallet its creator named takes every token in the curve and closes it for good." },
    { name: "redeem", what: "Once it refunds, a holder hands tokens back for about the average price paid." },
    { name: "claim_allocation", what: "After graduation, the creator claims its allocation, at once or as it vests." },
  ],
  compare: {
    fees: `A curve fee to its creator, at most ${T.ubc.maxFee} (${T.ubc.defaultFee} by default), and an optional launch fee, at most ${T.ubc.maxLaunchFee}, falling to 0.`,
    liquidity: "The raise graduates into a new pool on the chosen AMM, or holders are refunded.",
    changes: "A curve's terms are fixed at launch; its fee recipient may hand the role on.",
  },
};

const GRADUATION_POOL_ENTRY: GuideEntry = {
  slug: "graduation-pool",
  name: "the graduation pool of Pipeline UBC",
  create: ["Its markets are made only by Pipeline UBC graduating a curve into it; Aviary offers no create form."],
  trade: ["Trade it from a market page's trade box, exact in only.", READ_FIRST],
  actions: [
    { name: "settle_retired", what: "Burns tokens from the pool's vault and tips whoever calls it." },
    { name: "rebalance_wall", what: "A permissionless job that tips whoever calls it." },
    { name: "sweep_fees", what: "Pays the creator of the original launch." },
  ],
  compare: {
    fees: "Not read: its source is not published.",
    liquidity: "Seeded by a graduation; how it holds it could not be read.",
    changes: "Not read: its source is not published.",
  },
};

/** Every guide entry, by strategy program address; a listed strategy missing here gets the generic section. */
export const STRATEGY_GUIDE: Readonly<Record<string, GuideEntry>> = {
  [TAX_AMM_PROGRAM_ADDRESS]: TAX_AMM,
  [BUY_WALL_AMM_PROGRAM_ADDRESS]: BUY_WALL_AMM,
  [LENDING_AMM_PROGRAM_ADDRESS]: LENDING_AMM,
  [SINGLE_USE_TIME_GATED_PROGRAM_ADDRESS]: SINGLE_USE_TIME_GATED,
  [COUNTERFLOW]: COUNTERFLOW_ENTRY,
  [PIPEUP_LAUNCHPAD]: PIPEUP_ENTRY,
  [SNIPER_TAX_LAUNCH]: SNIPER_ENTRY,
  [PERP_CURVE]: PERP_ENTRY,
  [GACHA_CURVE]: GACHA_ENTRY,
  [LAUNCH_CURVE]: LAUNCH_CURVE_ENTRY,
  [EXAMPLE_POOL]: EXAMPLE_POOL_ENTRY,
  [PIPELINE_UBC]: UBC_ENTRY,
  [GRADUATION_POOL]: GRADUATION_POOL_ENTRY,
};

/** A strategy's guide entry, or null for the generic section. */
export function guideEntryFor(program: string): GuideEntry | null {
  return Object.hasOwn(STRATEGY_GUIDE, program) ? STRATEGY_GUIDE[program]! : null;
}

/** The anchor of a strategy's section on the guide: its entry's slug, or one made from its address. */
export function guideAnchor(program: string): string {
  return guideEntryFor(program)?.slug ?? `strategy-${program}`;
}

/** A strategy a question leads to, and why it fits. */
export type Fit = { program: string; why: string };

/** A question a reader answers, and the strategies that fit a yes. */
export type GuideQuestion = { id: string; question: string; fits: readonly Fit[] };

export const GUIDE_QUESTIONS: readonly GuideQuestion[] = [
  {
    id: "tax-to-wallets",
    question: "Do you want a tax on your token's trading, paid to wallets you name?",
    fits: [
      { program: TAX_AMM_PROGRAM_ADDRESS, why: `Every buy and sell pays a tax, inside ranges you fix at creation, paid out, after Aviary's suite share of ${percent(TAX_SUITE_SHARE_BPS)}, to up to four recipients you name or burned, for the market's life.` },
      { program: SNIPER_TAX_LAUNCH, why: "Only if the tax is meant for the launch: it falls on buys alone and drops to its end rate within minutes, split between you and the protocol." },
    ],
  },
  {
    id: "contained",
    question: "Do you want your new token kept in one market until it reaches a goal or a deadline?",
    fits: [{ program: TAX_AMM_PROGRAM_ADDRESS, why: "With the containment hook, a token launched on it moves only through its tax market until its tax reaches the goal or the deadline passes." }],
  },
  {
    id: "floor",
    question: "Do you want a floor of SOL under the price?",
    fits: [{ program: BUY_WALL_AMM_PROGRAM_ADDRESS, why: "Its fees and trims build a buy wall of SOL beneath the price that meets sells, while an inventory cap retires tokens sold back." }],
  },
  {
    id: "earn-in-kamino",
    question: "Do you want idle liquidity earning in Kamino?",
    fits: [{ program: LENDING_AMM_PROGRAM_ADDRESS, why: "It lends part of its SOL or USDC side to a Kamino reserve between swaps, so LPs earn the swap fee and Kamino's interest." }],
  },
  {
    id: "withdraw",
    question: "Do you want to take your liquidity back out later?",
    fits: [{ program: LENDING_AMM_PROGRAM_ADDRESS, why: "Its LP shares are open: anyone may add liquidity and remove it, while the other strategies here lock what they are seeded with." }],
  },
  {
    id: "opening-time",
    question: "Do you want your token's buys to open at a set time, for everyone at once?",
    fits: [{ program: SINGLE_USE_TIME_GATED_PROGRAM_ADDRESS, why: "Its buys open at the time fixed at creation, and may close again, while sales are never refused; it is the example of a single-use AMM, a strategy built for one client's token." }],
  },
  {
    id: "short",
    question: "Do you want a way to short a token?",
    fits: [{ program: COUNTERFLOW, why: "Buying Short X, its BEAR token, is a short on X, with no oracle, liquidation or funding; selling it back closes the short." }],
  },
  {
    id: "graduating-curve",
    question: "Do you want a bonding curve that graduates into a pool?",
    fits: [
      { program: PIPELINE_UBC, why: "A curve that graduates into a new market on the AMM you choose once it raises its target, and refunds holders at the average price if it never does." },
      { program: PIPEUP_LAUNCHPAD, why: "It creates the token itself and its curve becomes a locked pool in the same trade that sells it out." },
    ],
  },
  {
    id: "bots",
    question: "Do you want to make buying in a launch's first seconds costly for bots?",
    fits: [
      { program: SNIPER_TAX_LAUNCH, why: "Its buy tax starts high and falls in a straight line over a window you set, so the earliest buys pay most." },
      { program: PIPELINE_UBC, why: "Its optional launch fee falls to 0 over the slots you choose, and goes into the graduated pool, or stays in the curve for good if it misses its deadline." },
    ],
  },
  {
    id: "plain-pool",
    question: "Do you want a plain constant-product pool with no owner, to test Pipeline with?",
    fits: [{ program: EXAMPLE_POOL, why: "MetalLegBob's example strategy: one pool per pair of mints and fee, with no owner and nothing else." }],
  },
];
