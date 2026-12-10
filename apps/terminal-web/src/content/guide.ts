// The words of the welcome on the home page, the how-to guide and its words and questions (#233,
// #245; docs/spec/pipescope-screens.md, "Welcome and guide"; PIPESCOPE-189 to PIPESCOPE-193 and
// PIPESCOPE-197 to PIPESCOPE-200), in one content module, so a change to any of them is a change
// to this file alone.
//
// Every sentence is true of the deployed Aviary on the day it was written (2026-11-28, and again
// after #245's newcomer test): it names no feature that is not built and promises nothing for
// mainnet. Check it again when a page it describes changes. The terms are worded from GLOSSARY.md; the wallet steps and the faucets are
// Devnet help's own (src/content/devnet-help.ts), shown here from that file and not written twice.
// Each step's screenshots are taken by `pnpm --filter terminal-e2e guide:screenshots`.
import { BRAND } from "@/brand";
import type { CanaryOutcome } from "terminal-api/contract";
import { SOL_FAUCET } from "@/content/devnet-help";
import { FIRST_TRADE_MARKET, FIRST_TRADE_PAIR, KEEPER_JOBS_MARKET, KEEPER_JOBS_PAIR } from "@/content/guide-markets";
import { shortAddress } from "@/format";
import { ROUTES } from "@/routes";
import { CARD_LABELS } from "@/content/strategyCards";

/** A run of text: plain words, or words that link somewhere. */
export type Inline = string | { text: string; href: string };
/** A paragraph: its runs, in order. */
export type Rich = readonly Inline[];

export const REPOSITORY_URL = "https://github.com/imDev2023/testing-pipeline";
export const DECISION_REGISTER_URL = `${REPOSITORY_URL}/blob/main/docs/decisions.md`;
export const PIPELINE_URL = "https://github.com/MetalLegBob/pipeline";

const name = BRAND.name;

/** A market the guide links, named as its page's heading names it: its pair, a nameless token by its mint's short address. */
const pairName = (pair: { base: string; quote: string }) => `${shortAddress(pair.base)} / ${pair.quote}`;

/** The decisions the welcome and the guide rest on, each with its heading's anchor in the decision register. */
export const GUIDE_DECISIONS: readonly { id: string; anchor: string }[] = [
  { id: "PIPESCOPE-189", anchor: "pipescope-189-where-a-newcomer-is-welcomed" },
  { id: "PIPESCOPE-190", anchor: "pipescope-190-the-how-to-guide" },
  { id: "PIPESCOPE-191", anchor: "pipescope-191-the-guides-screenshots" },
  { id: "PIPESCOPE-192", anchor: "pipescope-192-where-the-welcomes-and-the-guides-words-live" },
  { id: "PIPESCOPE-193", anchor: "pipescope-193-the-welcomes-first-step" },
  { id: "PIPESCOPE-197", anchor: "pipescope-197-how-a-prices-subscript-is-explained" },
  { id: "PIPESCOPE-198", anchor: "pipescope-198-what-the-guides-canary-step-pictures" },
  { id: "PIPESCOPE-199", anchor: "pipescope-199-a-link-straight-to-what-canary-saw" },
  { id: "PIPESCOPE-200", anchor: "pipescope-200-how-the-guide-names-what-a-page-shows" },
];

/**
 * Decisions as links to their headings in the register, joined as a sentence lists them ("A, B and C"),
 * for every page that names the decisions it rests on.
 */
export function decisionLinks(decisions: readonly { id: string; anchor: string }[]): Inline[] {
  const href = new Map(decisions.map(({ id, anchor }) => [id, `${DECISION_REGISTER_URL}#${anchor}`]));
  return new Intl.ListFormat("en-GB", { type: "conjunction" })
    .formatToParts(decisions.map((d) => d.id))
    .map((part): Inline => (part.type === "element" ? { text: part.value, href: href.get(part.value)! } : part.value));
}

/** The note for MetalLegBob and his peers, on the welcome and, longer, at the end of the guide. */
export const FOR_METALLEGBOB = {
  heading: "For MetalLegBob and his peers",
  short: [
    "Built for MetalLegBob: every choice in it is a default he may change, listed in the ",
    { text: "decision register", href: DECISION_REGISTER_URL },
    " (",
    { text: "how to change one", href: `${ROUTES.guide}#for-metallegbob` },
    "), with the code in the ",
    { text: "repository", href: REPOSITORY_URL },
    ".",
  ] satisfies Rich,
  long: [
    [
      `${name} and the rest of the suite (the Aviary Tax AMM, the Aviary Containment Hook, the Aviary Buy Wall AMM, a port of IMD's Pool4 design, and the Aviary Lending AMM) were built for MetalLegBob on Pipeline, and every choice in it is a default he may change.`,
    ],
    [
      "Every decision, from fees and caps to the layout of these pages, is one entry with its own ID in the ",
      { text: "decision register", href: DECISION_REGISTER_URL },
      ", which says where its value lives and what changing it takes. To change one, name its ID in an issue on the ",
      { text: "repository", href: REPOSITORY_URL },
      ", where all of the code is.",
    ],
    [
      "The welcome and this guide rest on ",
      ...decisionLinks(GUIDE_DECISIONS),
      `, each a default he may change like any other.`,
    ],
  ] satisfies readonly Rich[],
};

export const WELCOME = {
  heading: `${name}: every market on Pipeline, checked before you trade`,
  what: [
    "Trade them from your own wallet, on Solana devnet.",
    ` Before you do, Canary, ${name}'s own safety check, buys and sells back on a private copy of each market, to catch markets that let people in but not out.`,
  ] satisfies Rich,
  pipeline: [
    { text: "Pipeline", href: PIPELINE_URL },
    " is a permissionless router for experimental Solana markets, written by MetalLegBob: anyone can register a strategy, a program that holds its own liquidity and sets its own prices, and every market it creates can be found, quoted and traded through one swap instruction.",
    ` Pipeline vets none of them, which is why ${name} checks them.`,
  ] satisfies Rich,
  explainer: `${name}'s explainer can also add a plain-language account of a strategy to its page, written by an AI from the facts ${name} reads and Canary's results, and set in its own typeface so you can tell it apart; each one is written only once ${name}'s operator has approved it, so a strategy may have none yet.`,
  audiencesHeading: "Who it is for",
  audiences: [
    { who: "Traders", what: "trying experimental markets: see what Canary measured on a buy and a sell back before you sign your own." },
    { who: "Launchers", what: "choosing a strategy: compare how each one's markets behave, then create your token's market from a strategy's create form." },
    { who: "Strategy builders", what: `testing theirs: register yours with Pipeline and ${name} lists its markets, runs Canary on each version, and turns the instructions your strategy's metadata (the file of its name, links and forms it registers with Pipeline) describes, such as creating a market, into forms anyone can fill in and sign.` },
  ],
  safetyHeading: "Why it is safe to try",
  safety: [
    { title: "Devnet only.", text: "Every token is free and worthless; nothing touches mainnet." },
    { title: `${name} never holds your keys.`, text: "You sign every transaction in your own wallet, after a simulation you see first." },
    {
      title: "Canary checks every market.",
      text: "At several sizes, after waits and from fresh wallets, before you do. It detects; it cannot prove a market safe.",
    },
  ],
  /** The disclosure that holds what Pipeline is, the explainer and who it is for, one click from the hero (#261). */
  learnMore: `Learn how ${name} works`,
  /** The live numbers beside the hero (#261): Pipeline's, read from the API with the page. */
  live: {
    heading: "Live on Pipeline devnet",
    /** The heading while the numbers are a last good copy, Postgres not answering (#283): never "live". */
    headingStale: "Pipeline devnet, as last read",
    /** The heading while the numbers could not be read (#401): no "live" and no green dot over the failure. */
    headingFailed: "Pipeline devnet",
    markets: "Markets",
    marketsNote: "all listed below",
    strategies: "Strategies",
    strategiesNote: "registered with Pipeline",
    volume: "Volume, 24 hours",
    coverage: "Canary coverage",
    coverageOf: "of",
    latestRun: "latest run",
    trades: (n: number) => (n === 1 ? "trade" : "trades"),
    leadHeading: "What Canary's latest run found",
    outcomes: { nothing_flagged: "Nothing flagged", warn: "Warn", fail: "Fail", refuses: "Refuses every trade" },
    failed: "Could not load Pipeline's live numbers.",
  },
  firstStep: { label: "Start with the guide", href: ROUTES.guide },
  firstStepNote: "Set up a devnet wallet, get free SOL, make a first trade.",
  orBrowse: "Or browse the feed below.",
};


/** The page a step happens on, linked. */
export type StepPage = { label: string; href: string };
/** A step's screenshot, one per theme, taken by `pnpm --filter terminal-e2e guide:screenshots` under its id. */
export type StepShot = {
  alt: string;
  /** Drawn across the whole step, under its words, since the part it shows is wide. */
  wide?: boolean;
  /** A second, captioned screenshot under the first, of another page, as an example the first does not show; its id names its files. */
  example?: { id: string; caption: string; alt: string };
};
export type GuideStep = {
  /** The step's anchor on the guide page and the name of its screenshots. */
  id: string;
  title: string;
  pages: readonly StepPage[];
  /** Paragraphs before the step's own parts. */
  intro: readonly Rich[];
  /** A part drawn from elsewhere after the intro: Devnet help's steps for each wallet, or Canary's five outcomes. */
  shows?: "wallets" | "outcomes";
  /** Numbered actions, in order, when the step is a sequence. */
  actions?: readonly Rich[];
  /** Paragraphs after them. */
  outro?: readonly Rich[];
  shot: StepShot;
};

export const GUIDE = {
  heading: `How to use ${name}`,
  lede: `Seven steps, from a devnet wallet to your first trade and beyond. Everything here happens on Solana's devnet, where tokens are free and worth nothing, and ${name} never holds your keys.`,
  contentsLabel: "On this page",
  onLabel: "On:",
  wordsHeading: "Words you will meet",
  questionsHeading: "Questions",
};

export const GUIDE_STEPS: readonly GuideStep[] = [
  {
    id: "wallet",
    title: "Set a wallet to devnet and get devnet SOL",
    pages: [{ label: "Devnet help", href: ROUTES.devnetHelp }],
    intro: [[`${name} works with Phantom, Solflare, Backpack or any other Solana wallet that can sign on devnet. Point yours at devnet first:`]],
    shows: "wallets",
    outro: [
      ["Then ask ", { text: SOL_FAUCET.label, href: SOL_FAUCET.href }, " for devnet SOL, with your wallet's address. It is free, and a little is plenty for a first trade."],
      [`Back on ${name}, press Connect wallet in the header and choose your wallet. The header then shows your wallet's short address.`],
    ],
    shot: { alt: "The header on a narrow window: the devnet tag, the Connect wallet button, the links to the pages and the search box." },
  },
  {
    id: "browse",
    title: "Browse markets and strategies",
    pages: [{ label: "the feed, the home page", href: ROUTES.feed }],
    intro: [
      ["The feed lists every market on Pipeline, newest first, with every strategy on a second tab. Nothing is curated or hidden."],
      [
        "Each market's row shows its pair, its strategy, its liquidity on the quote side, its volume and price line over the last 24 hours, what Canary (the safety checks of the next step) saw and Pipeline's trust flags as small icons. A figure such as 98.5% back is what Canary got back from a small buy sold straight back. Hover over, tab to or tap Canary's figure or the icons for what they stand for in full.",
      ],
      [
        "Most devnet tokens give no name, so they show by their mint's short address, and a strategy whose metadata cannot be read shows as Metadata unavailable, under the name its published source gives it, marked Named by Aviary, when it has one; both are listed anyway, since nothing is curated.",
      ],
      ["The filters above the table narrow it by liquidity, volume, age or trust flags, the heads of its columns of figures sort it, and the search box in the header finds strategies, markets and tokens by name or address."],
      [
        "Open a strategy from the ",
        { text: "Strategies tab", href: ROUTES.feedStrategies },
        `: its page starts with a summary card, its name, a one-line summary and its key figures, then ${CARD_LABELS.title} as tabs, its markets, what Canary saw on its current version, its program's facts, its explanation and its version history. Each market page shows the card's one-line summary in the strategy's card beside its trade box, with the rest under ${CARD_LABELS.more} (${CARD_LABELS.moreGeneric}, for a strategy ${name} has no card for).`,
      ],
    ],
    shot: { alt: "The feed: the markets table, with each market's pair, strategy, liquidity, volume, Canary column and trust flags.", wide: true },
  },
  {
    id: "canary",
    title: "Read what Canary saw",
    pages: [
      { label: `What Canary saw on ${pairName(FIRST_TRADE_PAIR)}`, href: ROUTES.marketCanary(FIRST_TRADE_MARKET) },
      { label: "any market page", href: ROUTES.feed },
      { label: "any strategy page", href: ROUTES.feedStrategies },
    ],
    intro: [
      [
        "Canary trades a private copy of each market as a trader would: it buys and sells back at several sizes, after waits, from fresh wallets and as a queue of buyers leaving in turn, and checks the strategy's quote against its swap, its fees and who controls it.",
      ],
      [
        "A market page shows the lead result in Canary's card under its head, and every result under What Canary saw, in the Canary's checks tab beneath the chart, which the card's link to every check opens. The first link above opens that tab straight away.",
      ],
      ["Each result is one of five outcomes, a word beside a shape that gets heavier the more you need to look:"],
    ],
    shows: "outcomes",
    outro: [
      [
        "The small yellow square beside What Canary saw is Canary's mark, on every market, and not a warning. The checks that passed sit folded under The checks that passed, and what Canary only noted; open it to see them, as the picture does.",
      ],
      ["Every result carries a sentence and the numbers behind it. Results are never added up into a score, and Canary detects; it cannot prove a market safe."],
      ["When Canary saw a buyer who could not sell back, the trade box says so on yellow and waits until you tick I have read this. A strategy's page counts, for each check, how many of its markets got each outcome."],
    ],
    // First the market of the first trade, where no check failed, then a fail as an example (#245): a fail as the first picture alarmed a newcomer.
    shot: {
      alt: `What Canary saw on ${pairName(FIRST_TRADE_PAIR)}: its opening sentence, a check not run with its reason, and the checks that passed, each with its outcome and its sentence.`,
      example: {
        id: "canary-fail",
        caption: "A fail, from another market: it sits first and open, with its sentence and a bar for each size Canary tried.",
        alt: "A fail on another market's What Canary saw: the check What a round trip costs, its sentence, and a bar for each size with how much came back.",
      },
    },
  },
  {
    id: "trade",
    title: "Trade through the trade box",
    pages: [{ label: "any market page", href: ROUTES.feed }],
    intro: [
      [
        "A good first trade is a small buy on ",
        { text: pairName(FIRST_TRADE_PAIR), href: ROUTES.market(FIRST_TRADE_MARKET) },
        ", a market of the Aviary Buy Wall AMM where a token that gives no name trades against SOL, so its page heads it with the token's short address. Read ",
        { text: "what Canary saw on it", href: ROUTES.marketCanary(FIRST_TRADE_MARKET) },
        " first, as on any market.",
      ],
    ],
    actions: [
      ["Open the market. Its trade box sits beside the chart, or under it on a phone."],
      ["Choose what you pay with and type how much. The amount you type is everything that leaves your wallet, fees included, apart from Solana's own network fee, which the review shows before you sign."],
      ["Choose the slippage you accept, then read What this swap costs: what goes into the market, each fee, what leaves your wallet and what you should receive."],
      [`Press Review swap. ${name} builds the swap and simulates it before your wallet opens, and shows what it would change in your wallet.`],
      ["Press Sign in wallet and approve it in your wallet. The trade then appears in the market's Trades and on your wallet page."],
    ],
    outro: [[`${name}'s fee is charged only on swaps paid in its fee mints; the `, { text: "Fees", href: ROUTES.fees }, " page names them, with every rate and who gets it."]],
    shot: { alt: "The trade box with 0.1 SOL typed: what you receive, the slippage you accept, What this swap costs with each fee, and Review swap." },
  },
  {
    id: "create",
    title: "Launch a token's market or create a market",
    pages: [
      { label: "Create market", href: ROUTES.create },
      { label: "Choose a strategy", href: ROUTES.strategyGuide },
    ],
    intro: [
      [`Create market lists every registered strategy, and one whose metadata carries a create form opens it. ${name} does not create tokens or register strategies.`],
      ["Not sure which strategy fits your goal? ", { text: "Choose a strategy", href: ROUTES.strategyGuide }, " says how to use each one, which goals each fits and how they differ, side by side."],
      [
        "The Aviary Tax AMM's launch form takes a token you have already minted, pairs it with SOL or USDC, sets its buy and sell tax and who receives it, and seeds the market, all in one transaction. The Aviary Buy Wall AMM and the Aviary Lending AMM have create forms of their own, and every form shows the card of the strategy it creates.",
      ],
      [`The token itself is made outside ${name}, for example with Solana's spl-token command-line tool: "spl-token create-token --url devnet" makes one and prints its mint address, "spl-token create-account <mint> --url devnet" gives your wallet an account for it, and "spl-token mint <mint> <amount> --url devnet" puts that many tokens in it. Every form shows the accounts it touches and is simulated before you sign, like a swap.`],
    ],
    shot: { alt: "Create market: every registered strategy, each with its markets, who can upgrade it and its create form.", wide: true },
  },
  {
    id: "keeper",
    title: "Press a due keeper job",
    pages: [
      // Its strategy in brackets, as its page's head names it, since the step's pages are listed with commas.
      { label: `${pairName(KEEPER_JOBS_PAIR)} (Aviary Tax AMM)`, href: ROUTES.market(KEEPER_JOBS_MARKET) },
      { label: "Keeper", href: ROUTES.keeper },
    ],
    intro: [
      [
        "Some markets need a permissionless instruction sent on a schedule, a keeper job: paying out a tax market's tax, placing a buy wall market's wall or rebalancing a lending AMM market. Anyone may send one.",
      ],
      [
        "On those markets' pages the product's panel offers each job: an Aviary Buy Wall AMM market lists its due jobs under Keeper jobs due, an Aviary Tax AMM market offers each payout, an Aviary Lending AMM market offers Rebalance, and a contained token's market offers Unlock once its goal is met or its deadline passes. Pressing one is reviewed and signed like any transaction, and you pay its network fee.",
      ],
      [`${name}'s keeper runner sends the same jobs when they are due; the Keeper page shows whether it is running and what it did.`],
    ],
    shot: { alt: `The panel of ${pairName(KEEPER_JOBS_PAIR)}, a market of the Aviary Tax AMM: the tax collected and owed, and each tax slot with its Pay out button.` },
  },
  {
    id: "wallet-page",
    title: "Read the wallet page",
    pages: [{ label: "Wallet", href: ROUTES.wallet }],
    intro: [
      [
        `With your wallet connected, Wallet shows your address and SOL balance, every token you hold that a Pipeline market trades with the markets it trades on, and every swap your wallet made through Pipeline's router, on ${name} or anywhere else, with what it paid, what it received and the fees.`,
      ],
      ["If you hold wrapped SOL, the page offers to unwrap it back into SOL, simulated first like everything else."],
    ],
    shot: { alt: "The wallet page's swaps through Pipeline: when each was made, its market, what it paid and received, and its fees.", wide: true },
  },
];

/** What each of Canary's five outcomes means, in the order of the shapes, heaviest first (docs/spec/pipescope-canary.md, Outcomes). */
export const CANARY_OUTCOMES: readonly { outcome: CanaryOutcome; means: string }[] = [
  { outcome: "fail", means: "what an ordinary trade, a small buy sold straight back, meets right now: it came back with too little, or could not be sold back at all." },
  { outcome: "warn", means: "something to look at that depends on a larger size, a wait, another time or an authority choosing to act." },
  { outcome: "pass", means: "the check found nothing wrong." },
  { outcome: "not run", means: "the check could not run, with the reason beside it, such as a market that refuses every trade." },
  { outcome: "noted", means: "a fact Canary reads and does not judge." },
];

/** The words a newcomer meets on the pages, worded from GLOSSARY.md. */
export const TERMS: readonly { term: string; means: string }[] = [
  {
    term: "Pipeline",
    means: "MetalLegBob's permissionless on-chain router: any program that implements its strategy interface can register once and have every market it creates found, quoted and traded through one swap instruction.",
  },
  { term: "MetalLegBob", means: `Pipeline's author, for whom ${name} and the rest of the suite were built.` },
  {
    term: "Router",
    means: "Pipeline's on-chain program, which keeps the registry of strategies and markets, moves a trader's input into a strategy, calls it, measures the result and charges the Pipeline fee.",
  },
  {
    term: "Strategy",
    means: "A Solana program that implements Pipeline's strategy instructions, holds its own liquidity and decides prices. Its author can upgrade it unless it is frozen, and each upgrade makes a new strategy version.",
  },
  { term: "Market", means: "One tradable instance created from a strategy and recorded by the router, with two to four mints and a vault for each." },
  {
    term: "Mint",
    means: `A token's own account on Solana, which fixes its supply and decimals and who may mint more of it or freeze it. ${name} shows a token by its mint's short address when the token gives no name.`,
  },
  {
    term: "Slot",
    means: "Solana's unit of time: the chain makes a new slot about every 0.4 seconds, and a page says in which slot something happened or was read.",
  },
  {
    term: "Wrapped SOL",
    means: "SOL held as a token, which is how a market trades it. A swap wraps and unwraps it for you, and the wallet page offers to unwrap any left over.",
  },
  {
    term: "Trust flags",
    means: "Pipeline's own warnings about a strategy, a market or a mint, such as upgradeable, mint-authority or metadata-unreachable. The feed's Hide markets with filter lists each flag with what it means.",
  },
  {
    // Its example is pinned to the pages' own formatter (src/format.ts, formatPrice) by the guide's unit test.
    term: "Prices such as 0.0₅9006",
    means: "A price below 0.0001 is written with the zeros after its decimal point counted, so its digits stay readable: 0.0₅9006 is 0.000009006, where the small 5 counts the zeros after the decimal point. A market page writes its latest price out in full just under it, above the chart, and with a mouse, pointing at such a price anywhere but on the chart itself shows it in full.",
  },
  {
    term: "A trade's price",
    means: `What went into the market for what came out, before Pipeline's fee and any integrator's fee, such as ${name}'s. A market's chart and its trades show these; the trade box's quote is the strategy's own answer for the amount you type.`,
  },
  { term: "Slippage", means: "How far below the quote a swap's output may land before the swap fails instead of going through; you choose it in the trade box." },
  {
    term: "Custom action",
    means: "Any strategy instruction that is not a swap, such as adding liquidity, which you call directly on the strategy, outside the router and its fee. A market page lists its strategy's under Actions.",
  },
  {
    term: "Home market",
    means: "The one market a contained token may trade in before its unlock: the containment hook lets the token move only into or out of that market until its unlock goal is met or its unlock deadline passes.",
  },
  {
    term: "Keeper job",
    means: "A permissionless instruction someone must send on a schedule to keep a market working, such as paying out a tax or rebalancing a buy wall or a lending buffer. Anyone may send one.",
  },
  {
    term: "Canary",
    means: `${name}'s automated checks, run on a private copy of each market for the strategy version then deployed: readability, Pipeline's conformance report, the exit test, quote against swap, fee honesty and control. They run again when a strategy or the router is upgraded, when a market is created, and on a schedule.`,
  },
  {
    term: "Exit test",
    means: "Canary's checks that buy and then sell back: at several sizes, after waits, with the clock set back to the market's launch, from fresh wallets and insiders' wallets, with transferred tokens, and as a queue of buyers leaving in turn, to catch markets that let people in but not out.",
  },
  {
    term: "Stranded market",
    means: "A market whose strategy's current version can no longer read its market state, left behind by an upgrade, so it cannot be quoted or traded through Pipeline.",
  },
];

/** What a newcomer asks first, answered. */
export const QUESTIONS: readonly { question: string; answer: Rich }[] = [
  {
    question: "Does anything here cost real money?",
    answer: [`No. ${name} runs on Solana's devnet, where SOL and every token are free and worth nothing. A swap still shows its fees, paid in devnet tokens.`],
  },
  {
    question: `Can ${name} move my tokens?`,
    answer: [`No. ${name} never holds your keys: every transaction is built for you to read, simulated, and signed in your own wallet, or not at all.`],
  },
  {
    question: "Connect wallet says no wallet was found. What now?",
    answer: [
      `${name} lists only the wallets in your browser that can sign on devnet. Install Phantom, Solflare or Backpack, set it to devnet as the `,
      { text: "first step", href: `${ROUTES.guide}#wallet` },
      " says, then reload the page.",
    ],
  },
  { question: "Why are there no dollar prices?", answer: ["Devnet tokens have no value, so every amount and price is in the market's own tokens."] },
  {
    question: "Why can I not trade a market?",
    answer: ["Its strategy may have been upgraded and left it stranded, or the market's own rules may refuse every trade for now. The market's page says which."],
  },
  {
    question: `Is ${name} on mainnet?`,
    answer: [`No. ${name} runs on devnet only, and nothing it measured here says anything about a mainnet version of the same program.`],
  },
  {
    question: "What does each strategy do?",
    answer: [
      "Open it from the ",
      { text: "Strategies tab", href: ROUTES.feedStrategies },
      `: under its summary card comes ${CARD_LABELS.title}. For the suite's own strategies, and for others ${name} could check, its tabs say in a few lines what the strategy does, how its price and fees work, who it is for, what to watch for and who can still change it; for one it cannot check, it shows only what ${name} measured, and writes nothing it could not check.`,
    ],
  },
  {
    question: `Can my own terminal read what ${name} reads?`,
    answer: [
      "Yes: ",
      { text: `${name}'s API`, href: ROUTES.api },
      ` serves every strategy and market ${name} lists, their trades and candles, and what Canary saw on each, on devnet, with no key. Its page lists every read with an example.`,
    ],
  },
];
