// The single-use AMM offering page (#339; docs/spec/single-use-amm.md, "The offering" and "In Aviary";
// SINGLE-13): every word of it, and the words of the links the footer and the strategy guide give to
// it, in one content module, so a change to the offering is a change to this file alone.
//
// Every sentence is a default of the offering as specified on 2026-12-08 (SINGLE-01 to SINGLE-22) and
// MetalLegBob may change any of them; it names no price (SINGLE-17), presents no review of ours as an
// audit (SINGLE-04), and names one deployment, the time-gated example's on devnet (#338), by the
// addresses its deploy record holds, which a test holds it to. No figure is written
// into these words: a market's bounds are each program's own constants, and the page does not repeat
// them. The one contact is the builder's X account, from the brand module (SINGLE-06, PIPESCOPE-265).
import { BRAND, BUILT_BY } from "@/brand";
import { DECISION_REGISTER_URL, decisionLinks, REPOSITORY_URL, type Rich } from "@/content/guide";
import { SINGLE_USE_TIME_GATED_PROGRAM_ADDRESS } from "single-use-time-gated-scripts/client/index.ts";

const name = BRAND.name;
/** A folder of the repository on its main branch: where an example's source is read. */
export const inRepository = (path: string) => `${REPOSITORY_URL}/tree/main/${path}`;

/** The decisions the page rests on, each with its heading's anchor in the decision register. */
export const SINGLE_USE_DECISIONS: readonly { id: string; anchor: string }[] = [
  { id: "SINGLE-01", anchor: "single-01-what-a-single-use-amm-is" },
  { id: "SINGLE-02", anchor: "single-02-what-we-build-for-a-client" },
  { id: "SINGLE-03", anchor: "single-03-what-a-client-gets" },
  { id: "SINGLE-04", anchor: "single-04-how-a-single-use-amm-is-reviewed" },
  { id: "SINGLE-05", anchor: "single-05-who-holds-a-clients-upgrade-authority" },
  { id: "SINGLE-06", anchor: "single-06-how-a-client-asks" },
  { id: "SINGLE-07", anchor: "single-07-the-starting-rule-sets" },
  { id: "SINGLE-08", anchor: "single-08-rules-gate-buys-never-exits" },
  { id: "SINGLE-09", anchor: "single-09-seeded-once-by-the-named-seeder" },
  { id: "SINGLE-10", anchor: "single-10-the-generator" },
  { id: "SINGLE-12", anchor: "single-12-the-examples-and-which-one-is-deployed" },
  { id: "SINGLE-13", anchor: "single-13-the-offering-page" },
  { id: "SINGLE-17", anchor: "single-17-no-published-price" },
  { id: "SINGLE-22", anchor: "single-22-the-refundable-sale" },
  { id: "SINGLE-26", anchor: "single-26-every-seed-is-the-tokens-whole-supply" },
  { id: "SINGLE-27", anchor: "single-27-a-market-whose-buys-can-never-open-is-refused" },
  { id: "SINGLE-28", anchor: "single-28-a-fixed-price-trade-is-charged-only-its-outputs-cost" },
  { id: "SINGLE-30", anchor: "single-30-a-sale-settles-each-mint-on-its-own" },
  { id: "SINGLE-32", anchor: "single-32-buys-open-a-second-after-the-seed" },
  { id: "SINGLE-33", anchor: "single-33-one-command-ships-a-single-use-amm-to-devnet" },
  { id: "SINGLE-34", anchor: "single-34-a-demo-markets-canary-warns-are-named-in-its-spec" },
  { id: "PIPESCOPE-265", anchor: "pipescope-265-the-credit-to-aviarys-builder" },
];

/** A rule set the template starts a client's program from (SINGLE-07), with the example the generator made of it (SINGLE-12). */
export type RuleSetWords = {
  /** Its name, as the generator takes it (`--rules`). */
  rules: string;
  pricing: string;
  /** What it refuses, and when. */
  refuses: string;
  /** The token design it fits. */
  fits: string;
  /** The example's folder in the repository. */
  example: string;
  /** The example's strategy program and demo market on devnet, for the one deployed there (SINGLE-12). */
  devnet?: { strategy: string; market: string };
};

export const RULE_SETS_WORDS: readonly RuleSetWords[] = [
  {
    rules: "fixed-price-sale",
    pricing: "A fixed price, both ways.",
    refuses:
      "Buys open at a set time. Until the sale closes, any holder can sell back at the sale price, less only Pipeline's fee, at most one unit of rounding and any fee the front end adds on top, since the seed is the token's whole supply and so every token outside the market was bought from it. From the close it refuses both ways, and anyone may settle it, each mint on its own: the money to the wallet named at creation and the unsold tokens back to the seeder.",
    fits: "A token sale of a token's whole supply, where every buyer can take their money back until the sale closes.",
    example: "programs/single-use-fixed-price-sale",
  },
  {
    rules: "time-gated",
    pricing: "Constant product, with the market's own fee kept in the pool.",
    refuses: "Buys open at a set time, and never straight after the market is seeded, so the seeder can't buy in its own seed's transaction; they may close again at a second time. Sales are never refused, so whoever holds the token can always sell.",
    fits: "A launch that opens to everyone at a set time.",
    example: "programs/single-use-time-gated",
    // deployments/devnet-demo-single-use-time-gated.json, from `ship` on 2026-12-10 (#338).
    devnet: { strategy: SINGLE_USE_TIME_GATED_PROGRAM_ADDRESS, market: "3TNXT3XY8AQhUmqvrV7dDQgWtFFMB7nkmWx89LGa4BW1" },
  },
  {
    rules: "allowlisted",
    pricing: "Constant product, with the market's own fee kept in the pool.",
    refuses: "Until a set time, or for good, only wallets on the market's list may buy. The list's authority adds and removes wallets; removing one stops its buys and never its sales.",
    fits: "A launch for a known list of wallets first, or a market only they may buy in.",
    example: "programs/single-use-allowlisted",
  },
];

export const SINGLE_USE_TEXT = {
  title: "Single-use AMMs",
  lead: `A strategy built for one protocol's or game's token design: its own program on Pipeline, made from ${name}'s tested template and changed to that client's rules.`,
  what: {
    heading: "What a single-use AMM is",
    lines: [
      [`A strategy designed for one client's token design, protocol or game, and built for that client by ${name}'s builder.`],
      ["Each one is its own program, with its own address, metadata and registration with Pipeline's router, so one client's rules and upgrades never touch another client's markets."],
      [`It is an ordinary Pipeline strategy: traded only through the router, listed in ${name} like anyone's and checked by Canary like anyone's, with no badge.`],
      ["Its rules gate buys, never exits: a holder can always sell into the market, the one exception being a fixed-price sale's stated close."],
      ["Its liquidity is seeded once, by the seeder named when the market is made, with the token's whole supply, so no supply kept back can be sold into it, and locked: nobody can withdraw it, and only a fixed-price sale's settle pays out, to the wallets named at creation."],
    ] satisfies readonly Rich[],
  },
  generator: {
    heading: "What the generator gives",
    lead: "One command makes a new strategy from the template and the rule set nearest to the client's design, so the first day ends with a working, tested strategy, and the client's own rules are the work after it. An engagement builds:",
    lines: [
      "The strategy program, changed from the template to the client's rules.",
      "Its tests at every layer of the bar our own products meet: through Pipeline's real router in LiteSVM, proofs of its maths, stateful invariant fuzzing, Pipeline's conformance check with no fail or warn, and compute ceilings.",
      "Its strategy metadata, Anchor IDL, TypeScript client and a demo script.",
      "A devnet deployment from a verified build, registered with Pipeline's router, with a demo market that Pipeline's conformance check and Canary have run on.",
      `Its card in ${name}, and its own actions as ${name}'s forms, so it needs no website of its own.`,
    ],
  },
  ruleSets: {
    heading: "Three rule sets to start from",
    lead: "A rule set is a named starting design: the pricing and the rules a single-use AMM begins with. A client's program starts from the nearest one and is changed from there.",
    pricing: "Pricing",
    rules: "Rules",
    fits: "For",
    /** Each rule set's link to its example, named by its rule set so the three links read apart. */
    example: (rules: string) => `The ${rules} example in the repository`,
    /** The deployed example's links on devnet. */
    strategyPage: "Its strategy page on devnet",
    demoMarket: "Its demo market on devnet",
  },
  checked: {
    heading: "What is checked",
    lines: [
      "The same engineering and security bar as our own products, including a hardening review with Stronghold of Security and Book of Knowledge before its first devnet deployment.",
      "Our reviews are internal and are never presented as audits, in its metadata or anywhere else. An external audit before mainnet is recommended, and is the client's choice and cost.",
      "Canary checks the demo market on devnet: a fail blocks the delivery, and every warning is named and explained in the client's spec.",
    ],
  },
  terms: {
    heading: "The terms",
    gets: "What the client gets:",
    lines: [
      ["The program's source in ", { text: `${name}'s repository`, href: REPOSITORY_URL }, " under the Apache-2.0 licence, so anyone can read, build and verify what is deployed."],
      ["The devnet deployment, its registration with Pipeline's router, the demo market and every record of them."],
      ["On mainnet, once Pipeline's router is there: the upgrade authority handed to a timelocked multisig the client chooses, and our help freezing the program once Pipeline's router is frozen or timelocked, never before."],
    ] satisfies readonly Rich[],
    keys: `We never hold a client's private keys, and ${name} never holds a trader's.`,
    price: "No price is published: terms are agreed with each client.",
  },
  ask: {
    heading: "How to ask",
    lead: `Message ${name}'s builder on X. Say what the first day needs:`,
    asks: ["The token or game, and what its design needs.", "The rule set nearest to it.", "What the market should refuse, and when.", "Who should hold the upgrade authority on mainnet."],
    contact: { text: `Message ${BUILT_BY.handle} on X`, href: BUILT_BY.url },
  },
  decisions: {
    heading: "The decisions it rests on",
    lines: [
      ["This offering was written for MetalLegBob on Pipeline, and every term on this page is a default he may change."],
      ["It rests on ", ...decisionLinks(SINGLE_USE_DECISIONS), ", each an entry in the ", { text: "decision register", href: DECISION_REGISTER_URL }, " that says where its value lives and what changing it takes."],
      ["To change one, name its ID in an issue on the ", { text: "repository", href: REPOSITORY_URL }, "."],
    ] satisfies readonly Rich[],
  },
  /** The links other pages give to this one: in every page's footer, and in the strategy guide's head. */
  links: {
    footer: "Single-use AMMs",
    guideLead: "Want a strategy built for your own token's design?",
    guide: "Single-use AMMs",
    guideTail: "are strategies built for one protocol or game, from a tested template.",
  },
} as const;
