// The strategy cards (#234; docs/spec/pipescope-screens.md, Strategy cards): a short, fixed,
// plain-language explanation of each strategy Aviary lists, keyed by program address, shown on the
// strategy page, in each market page's head and above each create form, above the AI explainer and
// never replacing it. This module is the one place they live: adding or changing a card is an edit
// here, and a strategy with no card gets the generic one, which says only what Aviary measured.
//
// Each card answers five questions for a newcomer: what the strategy does, how its price and fees
// work, who it is for, what a trader should watch for, and who can still change it. Ours are written
// from docs/spec/ and GLOSSARY.md, with their numbers read from each program's published constants
// and the decisions that set them named; a third-party card is Aviary's reading, written only from
// what could be checked (its metadata, its source, its behaviour on devnet and Canary's results),
// and names those sources.
import { CONTAINMENT } from "terminal-api/config";
import type { OwnFee } from "@/feeTotal";
import { BUY_WALL_AMM_PROGRAM_ADDRESS, DESIGNER_SHARE_BPS, FLOOR_CRAWL_BPS, SUITE_SHARE_BPS as BUY_WALL_SUITE_SHARE_BPS } from "buy-wall-amm-scripts/client/index.ts";
import { CONTAINMENT_HOOK_PROGRAM_ADDRESS, MAX_UNLOCK_DEADLINE_SECS } from "containment-hook-scripts/client/index.ts";
import { BUFFER_MAX_BPS, BUFFER_MIN_BPS, BUFFER_TARGET_BPS, LENDING_AMM_PROGRAM_ADDRESS, MAX_LP_FEE_BPS, WITHDRAW_MODE_ENTER } from "lending-amm-scripts/client/index.ts";
import { MAX_FEE_BPS as SINGLE_USE_MAX_FEE_BPS, MAX_OPEN_DELAY_SECS, SINGLE_USE_TIME_GATED_PROGRAM_ADDRESS } from "single-use-time-gated-scripts/client/index.ts";
import { MAX_TAX_BPS, RATE_CHANGE_DELAY_SLOTS, SUITE_SHARE_BPS as TAX_SUITE_SHARE_BPS, TAX_AMM_PROGRAM_ADDRESS } from "tax-amm-scripts/client/index.ts";

/** What a newcomer reads on a card, each a few short sentences. */
export type CardText = {
  /** One line: what it is, shown first and on its own in a market page's head. */
  summary: string;
  /** What the strategy does. */
  does: readonly string[];
  /** How its price and fees work. */
  price: readonly string[];
  /** Who it is for: trader, launcher, holder. */
  for: readonly string[];
  /** What a trader should watch for. */
  watch: readonly string[];
  /** What its creator, keeper or upgrade authority can still change. */
  change: readonly string[];
  /**
   * Its own fee, as the strategy page's stat strip adds it to Pipeline's and Aviary's (#264, #398,
   * PIPESCOPE-328): what its "Price and fees" section says, as a part of the total, named as its
   * market's panel names it; the containment hook, which is no strategy, takes none.
   */
  fee: OwnFee | { kind: "none"; note: string };
};

/** Something a third-party card was checked against, as the card names it. */
export type CardSource = { label: string; href: string };

export type Card =
  /** One of our products, written from its spec, its numbers set by the decisions it names. */
  | ({ kind: "ours"; product: string; decisions: readonly string[] } & CardText)
  /** Aviary's reading of a strategy that is not ours, from the sources it names, checked on the day it gives. */
  | ({ kind: "theirs"; title: string; sources: readonly CardSource[]; checked: string } & CardText)
  /** A strategy Aviary has no card for: the card says so and shows only what Aviary measured. */
  | { kind: "generic" };

/**
 * The card's own headings, written once here, since the guide names them too (#245): its heading as
 * a panel, and the toggle in a market page's head that opens the rest of it, which for the generic
 * card and the containment hook's says what it holds instead.
 */
export const CARD_LABELS = {
  title: "What this strategy is",
  more: "How this strategy works",
  moreGeneric: "What Aviary measured of this strategy",
  moreContainment: "How containment works",
} as const;

/** The section headings, in the order a card shows them. */
export const CARD_SECTIONS: readonly { key: Exclude<keyof CardText, "summary" | "fee">; title: string }[] = [
  { key: "does", title: "What it does" },
  { key: "price", title: "Price and fees" },
  { key: "for", title: "Who it is for" },
  { key: "watch", title: "What to watch for" },
  { key: "change", title: "Who can still change it" },
];

/** "10%", "0.25%": a basis-point value as a percentage. */
export const percent = (bps: number | bigint): string => `${Number(bps) / 100}%`;

/**
 * The buy wall AMM's per-market bounds, which its program keeps in `config.rs` and does not publish in
 * its IDL: a test holds these to that file, so the program stays their one place (POOL4-02, POOL4-06).
 */
export const BUY_WALL_BOUNDS = { minFeeBps: 25, maxFeeBps: 300, maxRewardShareBps: 3_000 } as const;

/** Pipeline's router fee on every swap, as Pipeline's integrator guide states it (the explainer's evidence item P1). */
export const PIPELINE_FEE = "0.25%";

const TAX_AMM: Card = {
  kind: "ours",
  product: "Aviary Tax AMM",
  decisions: ["TAX-01", "TAX-03", "TAX-04", "TAX-05", "TAX-06", "TAX-09", "TAX-10", "TAX-11", "TAX-15", "TAX-21", "TAX-28"],
  summary: "A token against SOL or USDC on a constant-product curve, with a buy tax and a sell tax paid out to the recipients its creator chose.",
  does: [
    "Each market trades one token against SOL or USDC on a constant-product curve, like a classic AMM.",
    "Every buy and sell pays a tax on top, collected in one fixed mint and paid out later to up to four recipients its creator chose, or burned.",
    "Its liquidity is seeded once and locked for good: there are no LP shares and nothing can take it out.",
  ],
  price: [
    "The price comes from the curve; the tax is taken outside it, so the quote you see already includes the tax.",
    `Each market's buy and sell taxes stay inside ranges fixed at creation, never above ${percent(MAX_TAX_BPS)}. Aviary's suite share is ${percent(TAX_SUITE_SHARE_BPS)} of each tax, and Pipeline's router adds its own ${PIPELINE_FEE} fee.`,
  ],
  fee: { kind: "range", name: "tax", lowBps: 0, highBps: MAX_TAX_BPS },
  for: [
    "Launchers who want a tax on their token's trading paid to wallets they name, and traders who accept that tax.",
  ],
  watch: [
    "The tax panel on each market shows the rates in force, their ranges, who receives the tax and any rate change waiting to apply.",
    "High taxes make a round trip costly: Canary warns when the buy and sell taxes together pass about 4.5%.",
    "Trades are exact-in only: you choose what you pay, not exactly what you get.",
  ],
  change: [
    `A market's optional tax authority can move its rates, only inside their fixed ranges and only after a ${RATE_CHANGE_DELAY_SLOTS} slot wait, change its recipients, or renounce for good.`,
    "Our devnet key can still upgrade the program; it is frozen before any mainnet deployment.",
  ],
};

const BUY_WALL_AMM: Card = {
  kind: "ours",
  product: "Aviary Buy Wall AMM",
  decisions: ["POOL4-02", "POOL4-03", "POOL4-04", "POOL4-06", "POOL4-10", "POOL4-11", "POOL4-12", "POOL4-14", "POOL4-15", "POOL4-18"],
  summary: "A token against SOL whose fees and trims build a buy wall of SOL under the price, while an inventory cap retires tokens sold back into the curve; a port of IMD's Pool4 design.",
  does: [
    "Each market trades one token against wrapped SOL on a constant-product curve, with a second, SOL-only stretch of liquidity below the price: the buy wall.",
    "After every swap it compares the tokens the curve holds with its inventory cap: a sell that leaves more than the cap is trimmed, the trimmed tokens are burned (except a reward share) and the trimmed SOL joins the buy wall.",
    "Its liquidity is seeded once and locked for good: there are no LP shares and nothing can take it out.",
  ],
  price: [
    `Every swap pays the market's fee, always in SOL, at a rate its creator chose between ${percent(BUY_WALL_BOUNDS.minFeeBps)} and ${percent(BUY_WALL_BOUNDS.maxFeeBps)} and can never change.`,
    `Of that fee, ${percent(DESIGNER_SHARE_BPS)}, the designer share, goes to IMD and Adam, who designed Pool4, and ${percent(BUY_WALL_SUITE_SHARE_BPS)} to Aviary's suite share; the rest goes to the market's fee recipient and its buy wall, as its creator split it. Pipeline's router adds its own ${PIPELINE_FEE} fee.`,
  ],
  fee: { kind: "range", name: "market fee", lowBps: BUY_WALL_BOUNDS.minFeeBps, highBps: BUY_WALL_BOUNDS.maxFeeBps },
  for: [
    "Launchers who want their token's trading to build a standing bid of SOL beneath it, and holders and traders who want sells met by that wall.",
  ],
  watch: [
    "The curve's liquidity thins as the inventory cap falls, so the same trade moves the price more over time.",
    `After a fall in price the buy wall can sit well below the price, because its floor rises only about ${percent(FLOOR_CRAWL_BPS)} a day.`,
    `The rewards recipient can trade the cap down itself and take the reward share of that fall (at most ${percent(BUY_WALL_BOUNDS.maxRewardShareBps)} of the trimmed tokens) at once.`,
    "Trades are exact-in only, and the wall is placed by a keeper job anyone may call, so it is not always up the moment SOL arrives.",
  ],
  change: [
    "After the seed nobody, us included, can change a market's parameters, close it or take anything out; each of its two recipients may hand its own role to another wallet.",
    "Our devnet key can still upgrade the program; it is frozen before any mainnet deployment.",
  ],
};

const LENDING_AMM: Card = {
  kind: "ours",
  product: "Aviary Lending AMM",
  decisions: ["LENDING-01", "LENDING-02", "LENDING-04", "LENDING-05", "LENDING-07", "LENDING-08", "LENDING-09", "LENDING-11", "LENDING-13", "LENDING-15", "LENDING-20", "LENDING-21", "LENDING-26"],
  summary: "A constant-product pool with open LP shares that lends part of its SOL or USDC side to Kamino between swaps, so its LPs earn the swap fee and Kamino's interest.",
  does: [
    "Each market pairs a token with WSOL or USDC on a constant-product curve; anyone can add liquidity for LP shares and remove it later, in cash or in kind.",
    `It keeps a buffer of the lent side in its own vault, ${percent(BUFFER_TARGET_BPS)} of it as the target, and lends the rest to one fixed Kamino Lend reserve; anyone may call rebalance once the buffer leaves ${percent(BUFFER_MIN_BPS)} to ${percent(BUFFER_MAX_BPS)}, and Aviary's keeper does.`,
    "A swap larger than the buffer redeems the shortfall from Kamino inside the same swap.",
  ],
  price: [
    "Prices come from the market's total reserves, counting what it has lent at the rate stored in Kamino's reserve.",
    `Each market's LP fee is set by its creator for good, at most ${percent(MAX_LP_FEE_BPS)}; all of it and Kamino's interest go to the LPs, and the program takes nothing. Pipeline's router adds its own ${PIPELINE_FEE} fee.`,
  ],
  fee: { kind: "range", name: "LP fee", lowBps: 0, highBps: MAX_LP_FEE_BPS },
  for: [
    "Liquidity providers who want swap fees and lending yield together, traders on these pairs, and launchers who seed a market and lock its LP shares.",
  ],
  watch: [
    "Kamino's owners and emergency council can stop redeems from the reserve; while they are stopped, sells larger than the buffer fail and LPs can leave only in kind, taking Kamino's cTokens.",
    "LPs bear any loss Kamino writes off on the reserve, pro rata, with no insurance fund.",
    `A sell that needs more of the lent side than the buffer plus what Kamino can pay right now fails. When Kamino's free liquidity falls below ${WITHDRAW_MODE_ENTER} times what a market lends, the market enters withdraw mode and redeems all it can.`,
  ],
  change: [
    "The program has no admin: nobody, us included, can pause it, change a market or move it to another reserve.",
    "Our devnet key can still upgrade the program; it is frozen before any mainnet deployment.",
  ],
};

/**
 * The time-gated single-use AMM example (#338; docs/spec/single-use-amm.md, "The time-gated market"),
 * written from its rule set, since its single-use.json names it; a client's program made from the same
 * rule set gets a card of its own once it is changed for that client.
 */
const SINGLE_USE_TIME_GATED: Card = {
  kind: "ours",
  product: "Aviary Single-use AMM (time-gated example)",
  decisions: ["SINGLE-01", "SINGLE-05", "SINGLE-07", "SINGLE-08", "SINGLE-09", "SINGLE-12", "SINGLE-14", "SINGLE-15", "SINGLE-26", "SINGLE-29", "SINGLE-32"],
  summary: "A token on a constant-product curve whose buys open at a set time for everyone at once, and may close again; sales are never refused. The example of one of the rule sets Aviary's single-use AMMs start from.",
  does: [
    "It is the example of the time-gated rule set, one of three a single-use AMM starts from: a strategy built for one client's token, each its own program with its own address and rules.",
    `Each market trades a token against the money it is priced in. Buys open at a set time, at most ${Number(MAX_OPEN_DELAY_SECS / 86_400n)} days after the market is created and never in the second it is seeded, and may close again at a second time. Sales are never refused, so whoever holds the token can always sell.`,
    "Its seeder puts in the token's whole supply and the money against it once, and that liquidity is locked for good: nobody can take it out.",
  ],
  price: [
    "The price comes from the curve, rounding down, and the quote you see is what the market pays.",
    `Each market's own fee, fixed at creation and at most ${percent(SINGLE_USE_MAX_FEE_BPS)}, is taken from every trade's input and kept in the pool, deepening its locked liquidity. Pipeline's router adds its own ${PIPELINE_FEE} fee.`,
  ],
  fee: { kind: "range", name: "market fee", lowBps: 0, highBps: SINGLE_USE_MAX_FEE_BPS },
  for: [
    "Launchers who want a token to open to everyone at the same moment, and traders who want to know when buying starts and that they can always sell.",
  ],
  watch: [
    "Before the opening, and from the close when a market has one, buys are refused; Canary shows those refusals as coming from the rule.",
    "The opening is a race: whoever lands the first buy in the first block it allows trades at the opening price.",
    "Trades are exact-in only: you choose what you pay, not exactly what you get.",
  ],
  change: [
    "Nobody can change a market's opening, close or fee once it is created, or take its liquidity out: the program has no admin.",
    "Our devnet key can still upgrade the program, and with it every market's rules; on mainnet a client's timelocked multisig would hold that key until the program is frozen.",
  ],
};

/** The containment hook is not a strategy: its card shows on its home markets' pages beside the tax AMM's. */
const CONTAINMENT_HOOK: Card = {
  kind: "ours",
  product: "containment hook",
  decisions: ["HOOK-01", "HOOK-02", "HOOK-03", "HOOK-05", "HOOK-07", "HOOK-08", "HOOK-09", "HOOK-10", "HOOK-11", "HOOK-15", "HOOK-53"],
  summary: "Not a strategy but a transfer hook: it keeps a newly launched token inside its one tax AMM home market until the token unlocks.",
  does: [
    "A contained token moves only into or out of its home market, a tax AMM market: no wallet-to-wallet transfers and no other market until it unlocks.",
    `Its launcher fixes, once, an unlock goal (the tax its home market collects) and a deadline at most ${Number(MAX_UNLOCK_DEADLINE_SECS / 86_400n)} days after binding.`,
    "Once the goal is reached or the deadline passes, anyone can unlock it from Aviary's Unlock button, and it becomes an ordinary Token-2022 token.",
  ],
  price: [
    "The hook takes no fee: trades pay the home market's taxes and Pipeline's fee, and sells may carry no integrator fee while the token is contained.",
  ],
  fee: { kind: "none", note: "The home market's taxes and Pipeline's fee apply" },
  for: [
    "Launchers who want early trading kept in one market that collects their tax, and buyers who accept holding a token they cannot move elsewhere until it unlocks.",
  ],
  watch: [
    "Until it unlocks you cannot send the token to another wallet or sell it anywhere but its home market.",
    `Aviary flags weak terms: a goal under ${percent(CONTAINMENT.weakTerms.goalOfQuoteReserveBps)} of the home market's quote reserve, or a deadline under ${CONTAINMENT.weakTerms.deadlineMinSeconds / 86_400} days after binding.`,
  ],
  change: [
    "Nobody can change a token's home market, goal or deadline once it is bound: not its launcher, not us.",
    "Our devnet key can still upgrade the hook; it is frozen before any mainnet deployment.",
  ],
};

/**
 * The figures Aviary read of the strategies that are not ours, each from the source its card names: the
 * one place they live, so the cards and the guide to choosing a strategy (#266) say the same numbers.
 * A figure its author states and Aviary could not check is marked so in the words that use it.
 */
export const THIRD_PARTY_TERMS = {
  counterflow: { maxPoolFee: "10%" },
  pipeUp: { platformFee: "0.6%", creatorFee: "0.3%" },
  sniperTax: { maxStartRate: "99%", maxEndRate: "5%", windowMinutes: "1 to 30" },
  perpCurve: { maxCreatorFee: "5%", maxTreasuryFee: "5%", upgradeKeyFee: "0.2%" },
  gachaCurve: { maxCreatorFee: "5%", upgradeKeyFee: "0.1%" },
  launchCurve: { maxCreatorFee: "5%", upgradeKeyFee: "0.2%" },
  ubc: { maxFee: "5%", defaultFee: "0.5%", maxLaunchFee: "90%" },
} as const;

const T = THIRD_PARTY_TERMS;

/** A rate of THIRD_PARTY_TERMS ("0.6%") in basis points, for a card's own fee. */
const bpsOf = (rate: string): number => Math.round(Number.parseFloat(rate) * 100);

/** The day the third-party cards below were checked against their sources, as each card says. */
const CHECKED = "28 Nov 2026";

/**
 * The day Counterflow's and PipeUp's cards were re-checked for a published source, which neither has,
 * as MetalLegBob's three were then too (#253).
 */
const RECHECKED = "29 Nov 2026";

/** The day Pipeline UBC's card was checked again, after the curve's upgrade to version 1.5 the evening before (#471). */
const UBC_15_CHECKED = "28 Dec 2026";

/**
 * The day MetalLegBob's three cards were checked again against pipeline-ubc, Pipeline's repository and
 * devnet, after all three programs were upgraded on 14 Dec 2026, the curve to version 1.3 (#414); the two
 * pools' cards stand on that check, since neither program has been upgraded since.
 */
const UBC_13_CHECKED = "16 Dec 2026";

/** A devnet transaction on Solana's explorer, cited as a source. */
const devnetTx = (signature: string, what: string): CardSource => ({ label: `Devnet transaction ${signature.slice(0, 8)}...: ${what}`, href: `https://explorer.solana.com/tx/${signature}?cluster=devnet` });

const COUNTERFLOW: Card = {
  kind: "theirs",
  title: "Counterflow",
  checked: RECHECKED,
  summary: "A constant-product pool of a quote token against a token X, plus a third token, BEAR, which the pool mints when you buy it and burns when you sell it: buying BEAR is a short on X.",
  does: [
    "Each market is a constant-product pool of a quote token against a token X, seeded once; the program has no instruction to add or take out liquidity.",
    "Its third token, BEAR, is minted by the pool when you buy it and burned when you sell it; its author describes buying BEAR as a short on X, with no oracle, liquidation or funding.",
  ],
  price: [
    `Each market takes a pool fee on the quote side of every trade, set at creation between 0% and ${T.counterflow.maxPoolFee} and kept for its fee recipient. Pipeline's router adds its own ${PIPELINE_FEE} fee.`,
    "Its author states that BEAR's price times X's price stays at the seed price squared while shorts stay under the pool's limit; Aviary could not check this, because the source is not published.",
  ],
  fee: { kind: "range", name: "pool fee", lowBps: 0, highBps: bpsOf(T.counterflow.maxPoolFee) },
  for: [
    "Traders who want to bet against a token, or with it, without an oracle or liquidations.",
  ],
  watch: [
    "Its author says shorting capacity is small, about 3.7% of the quote side at the default 4% mint cap, that one trader can hold all of it, and that shorts make X's price move up to 1.9 times as far; each market's page shows the capacity left.",
    "On most of its markets, when checked, a mint kept a live mint authority, so Canary warns that whoever holds it could mint tokens and sell them into the pool.",
  ],
  change: [
    "One wallet can upgrade the program, and has replaced it several times since it was registered.",
    "The program has no admin or settings instruction; its metadata says each market's fee recipient and seed authority are fixed at creation.",
    "Its source is not published, so nothing about its code is verified.",
  ],
  sources: [
    { label: "Its metadata (author's gist)", href: "https://gist.githubusercontent.com/rkatti90/d3d6a9ecb7097e94efeed4c0a5096869/raw/counterflow.metadata.json" },
    { label: "Its author's integration notes (gist)", href: "https://gist.github.com/rkatti90/ae33559f9c3aa5d41e03686c489ce9f6" },
    devnetTx("jC58eoDXDd5AkS1bjJdEyDh553pqiyyTQ84eCxt1n2ksYvWKw1Dj8vUAdzWTMgYWR5WBLsEe8BCyDEmB4wqP2zC", `a 0.01 SOL buy paid in BEAR minted by the pool, with Pipeline's ${PIPELINE_FEE} fee`),
  ],
};

const PIPEUP_LAUNCHPAD: Card = {
  kind: "theirs",
  title: "PipeUp Launchpad",
  checked: RECHECKED,
  summary: "A token launchpad: each token is sold from a bonding curve priced in SOL and, once the curve sells out, becomes a locked constant-product pool inside the same trade.",
  does: [
    "It creates each token itself, 1,000,000,000 tokens with no mint or freeze authority, and sells them from a bonding curve priced in SOL.",
    "When the curve sells out the market becomes a constant-product pool in the same trade; the program has no instruction to take its liquidity out.",
  ],
  price: [
    `Its author states fees of ${T.pipeUp.platformFee} to the platform and ${T.pipeUp.creatorFee} to the token's creator, in SOL; Aviary could not check them, because the source is not published.`,
    `Canary measured what a 0.01 SOL buy sold straight back costs beyond Pipeline's fee: about 2% to 2.4%, depending on the market. Pipeline's router adds its own ${PIPELINE_FEE} fee.`,
  ],
  fee: { kind: "rate", name: "its author's stated fees", bps: bpsOf(T.pipeUp.platformFee) + bpsOf(T.pipeUp.creatorFee) },
  for: [
    "Launchers who want a new token and its market in one step, and traders of new tokens.",
  ],
  watch: [
    "Canary found a launch fee its metadata does not mention: on some of its markets a buy right at creation got back only about 9% to 48% when sold, rising over the first minutes after launch.",
    "Large trades cost more: a 10 SOL buy sold straight back returned about 83% to 92%.",
  ],
  change: [
    "One wallet can upgrade the program.",
    "The program also has admin instructions: UpdateConfig, never called, and MigrateCurve, called 16 times by that wallet, which rewrites curve accounts in ways Aviary cannot read.",
    "Its source is not published, so nothing about its code is verified.",
  ],
  sources: [
    { label: "Its metadata (pipeup.fun)", href: "https://pipeup.fun/launchpad/metadata.json" },
    devnetTx("44P5TpdGBacTquP4kbeiQ97KjD3TPDAWs665n5WfQYUuydhySZAFA81oLt8YxJwZ2bZCGNKXFwFzymBZU8BCFWxY", "a 1.772 SOL buy that sold out a curve, after which the market kept trading as a pool"),
    devnetTx("2XA2jC6tLiFb58GEXhj8ApsoPsxgj1o9JdZaoQhcaVrdjKXN8PYcq6BEA3oknc23PZJHVVoWCueFdKzwodTaUSXm", "a token created with its first buy"),
  ],
};

const SNIPER_TAX_REPO = "https://github.com/MajocoReborn/pipeline-sniper-tax-strategy/blob/9d454a00c55b6e469eb78b0b9f1853554b57043e";

const SNIPER_TAX_LAUNCH: Card = {
  kind: "theirs",
  title: "Sniper Tax Launch",
  checked: CHECKED,
  summary: "A launch pool whose buy tax starts high and falls in a straight line over a short window, so bots that buy in the first seconds pay most; sells pay no tax.",
  does: [
    "Each market is a constant-product pool its creator launches with their token and SOL; the program has no instruction to take liquidity out.",
    "Buys pay a tax that falls in a straight line from a start rate to an end rate over the market's tax window; sells, and the creator's own trades, pay none.",
  ],
  price: [
    `Each market sets its start rate (at most ${T.sniperTax.maxStartRate}), end rate (at most ${T.sniperTax.maxEndRate}) and window (${T.sniperTax.windowMinutes} minutes) at creation, and takes no other fee; Pipeline's router adds its own ${PIPELINE_FEE}.`,
    "The tax is split between the creator and the protocol at the share each market recorded: 10% to the protocol on every market so far, while markets created from now on record the current share, 30%.",
  ],
  fee: { kind: "range", name: "falling buy tax", lowBps: 0, highBps: bpsOf(T.sniperTax.maxStartRate) },
  for: [
    "Launchers who want to discourage bots that buy in the first seconds, and buyers willing to wait for the tax to fall.",
  ],
  watch: [
    "Buying early is costly by design: with the clock set back, Canary's 0.01 SOL buy got back about 1% at creation, 12% after 10 seconds and 66% after a minute.",
    "On some markets the tax settles at 1%, not 0%, and the creator, who pays no tax, gets more back than a fresh wallet: Canary's wallets check fails there.",
  ],
  change: [
    "One wallet is its upgrade authority, its settings admin and its treasury.",
    "That admin can change the treasury, the protocol's share (at most 30%) and the launch fee (at most 0.05 SOL) for new markets only; existing markets keep theirs.",
    "Its source is published, and the deployed program's bytes match the hash its repository pins, but it is not a verified build: nobody has rebuilt it from that source.",
  ],
  sources: [
    { label: "Its source at commit 9d454a0 (GitHub)", href: `${SNIPER_TAX_REPO}/programs/sniper-tax-math/src/lib.rs` },
    { label: "Its metadata (GitHub)", href: "https://raw.githubusercontent.com/MajocoReborn/pipeline-sniper-tax-strategy/main/metadata/sniper-tax.devnet.json" },
    devnetTx("UAAX4qXrnjSQmvTAvCBTMBsnXwTSxB6fkKJCxqQFtNzPT1CKNCSsAAAkYJeqz2n9ubvFGLset43vamo9vaCNWco", "a market created and launched, paying the 0.01 SOL launch fee"),
    devnetTx("5kDYYNwt1poZiNZDJtJogPoKL7XcMCPp7E1RFaq1wZ4fHTiMoEf9KMNhZqsvWg9Qp5dKPp5VuCUZLbbfR4qiBiLK", "a 0.01 SOL buy seconds after launch, taxed at about 97%"),
  ],
};

const HEIS = (commit: string, path: string) => `https://github.com/Heisenburgirs/pipeline/blob/${commit}/${path}`;
/** Pipeline's repository at 0.5.1, whose example pool answers `pipeline_check_seed`, as devnet's does since its upgrade of 14 Dec 2026 (#414). */
const PIPELINE_COMMIT = "e36d40bfad239faca0c1e82db393b51e7d20564e";
const PIPELINE_CP = `https://github.com/MetalLegBob/pipeline/blob/${PIPELINE_COMMIT}/programs/test-strategy-cp/src/lib.rs`;

const PERP_CURVE: Card = {
  kind: "theirs",
  title: "a perp-backed launch curve (a devnet demo)",
  checked: CHECKED,
  summary: "A devnet demo launch curve whose fees build a treasury that anyone can move into a leveraged position on its author's own test perp venue, which holders can burn tokens to share in.",
  does: [
    "It sells a fixed supply of a token on a bonding curve and, once the curve sells out, becomes a locked constant-product pool.",
    "Part of every trade's fee goes to a treasury: anyone may call deploy to open a leveraged position with it on a perp venue, and holders may burn tokens with burn_to_close for their share of that position.",
  ],
  price: [
    `Each trade pays a creator fee and a treasury fee, each at most ${T.perpCurve.maxCreatorFee} and set per market, and ${T.perpCurve.upgradeKeyFee} to whoever holds the program's upgrade key; Pipeline's router adds its own ${PIPELINE_FEE}.`,
  ],
  fee: { kind: "range", name: "creator, treasury and upgrade key fees", lowBps: bpsOf(T.perpCurve.upgradeKeyFee), highBps: bpsOf(T.perpCurve.maxCreatorFee) + bpsOf(T.perpCurve.maxTreasuryFee) + bpsOf(T.perpCurve.upgradeKeyFee) },
  for: [
    "Nobody yet beyond its author: both of its markets were made by its upgrade key against its own test quote token, not SOL.",
  ],
  watch: [
    "The perp venue is its author's own test venue, whose price is set by an authority and which pays out only what was deposited; the same key can upgrade it.",
    "Its metadata does not pass Pipeline's validator, so Aviary offers no forms for it, and it has had no trades since 10 Nov 2026.",
  ],
  change: [
    "One wallet can upgrade the program and claims the 0.2% fee; the fee follows whoever holds that key.",
    "Its source is published, but nobody has shown the deployed program is built from it.",
  ],
  sources: [
    { label: "Its source at commit 2ceae74 (GitHub)", href: HEIS("2ceae74f8e0ba70016d8bf1b3d538eb18d35413b", "programs/perp-curve/src/lib.rs") },
    { label: "Its author's notes on it (GitHub)", href: HEIS("2ceae74f8e0ba70016d8bf1b3d538eb18d35413b", "docs/PERP-CURVE.md") },
    { label: "Its metadata, which fails Pipeline's validator (author's gist)", href: "https://gist.githubusercontent.com/Heisenburgirs/c64e1f6a438ff0214816837b34fb4916/raw/perp-curve.json" },
    devnetTx("85Hkxp8E9pPqRahR4n37f1sHAnaK9gq4YpeGE8Z1sVoywo8iJwfr91q5vZYeUEPVRC7ZvTVd5qcNne4STSbMFEy", "deploy opening a position on the perp venue"),
    devnetTx("61u2vDoPnpCjMcLKmCPW43TE631eMdngxdKXyE2fUKV4ZTQLigRTRQYF7Prr8EhcZmkMpfGxt4LZNUesCD1qJPWt", "burn_to_close burning tokens for a share of the position"),
  ],
};

const GACHA_CURVE: Card = {
  kind: "theirs",
  title: "a gacha launch curve (a devnet demo)",
  checked: CHECKED,
  summary: "A devnet demo launch curve where a buy that names a pack also enters a free prize draw, paid from a pot its fees fill.",
  does: [
    "It sells a token on a bonding curve that becomes a locked constant-product pool once it sells out.",
    "A buy that names a pack enters a draw, paid from a pot that a fee fills, with randomness from ORAO's VRF.",
  ],
  price: [
    `Each trade pays ${T.gachaCurve.upgradeKeyFee} to whoever holds the program's upgrade key and pot, curve and creator fees set per market, the creator fee at most ${T.gachaCurve.maxCreatorFee}; Pipeline's router adds its own ${PIPELINE_FEE}.`,
  ],
  fee: { kind: "unread", name: `pot, curve and creator fees per market, and ${T.gachaCurve.upgradeKeyFee} to the upgrade key`, short: "its fees", floorBps: bpsOf(T.gachaCurve.upgradeKeyFee) },
  for: [
    "Nobody yet beyond its author: all of its markets were made by its upgrade key against test quote tokens.",
  ],
  watch: [
    "Its markets made by earlier versions cannot be read by the current one, so they cannot be traded.",
    "A draw can pay nothing, as the one below did.",
  ],
  change: [
    "One wallet can upgrade the program; its upgrades are what left those markets unreadable.",
    "Its source is published, but nobody has shown the deployed program is built from it.",
  ],
  sources: [
    { label: "Its source at commit da71491 (GitHub)", href: HEIS("da71491c660e0d3efbf10161500701896030c166", "programs/gacha-curve/src/lib.rs") },
    { label: "Its author's notes on it (GitHub)", href: HEIS("da71491c660e0d3efbf10161500701896030c166", "docs/GACHA-CURVE.md") },
    { label: "Its metadata, which fails Pipeline's validator (author's gist)", href: "https://gist.githubusercontent.com/Heisenburgirs/abdd105cb08d2c7e16ea10e30f24ac04/raw/gacha-curve.json" },
    devnetTx("5bex3ntpkboqpesfSZghD7Zy6tQF4w7EpJ89prJBmFGiEjP1dvf34fL2zcdhDSZ5NJZ8XS8burE4wDyrufMRww3F", "a pack opened with a buy, filling the pot"),
    devnetTx("5PHLcRRFcziSohNS4hheuj3FwRbnKjP8pfTSQpTSdEQePQESDMyTxAx1AFJQUGLZXrUmDGqFVBRbKK5kgR2XCTMe", "a draw that paid nothing"),
  ],
};

const LAUNCH_CURVE: Card = {
  kind: "theirs",
  title: "a launch curve (a devnet demo)",
  checked: CHECKED,
  summary: "A devnet demo launch curve: a fixed supply sold on a bonding curve that becomes a locked constant-product pool once it sells out.",
  does: [
    "It sells a fixed supply of a token on a bonding curve with virtual reserves, in the shape pump.fun made familiar.",
    "Once the curve sells out it becomes a constant-product pool nobody can take liquidity out of.",
  ],
  price: [
    `Each trade pays a creator fee, at most ${T.launchCurve.maxCreatorFee} and set per market, and ${T.launchCurve.upgradeKeyFee} to whoever holds the program's upgrade key; Pipeline's router adds its own ${PIPELINE_FEE}.`,
  ],
  fee: { kind: "range", name: "creator and upgrade key fees", lowBps: bpsOf(T.launchCurve.upgradeKeyFee), highBps: bpsOf(T.launchCurve.maxCreatorFee) + bpsOf(T.launchCurve.upgradeKeyFee) },
  for: [
    "Nobody yet beyond its author: its markets were made against a test quote token.",
  ],
  watch: [
    "Its markets made by its first version cannot be read by the current one, so they cannot be traded.",
    "The curve has no deadline, so a curve that never sells out never becomes a pool.",
  ],
  change: [
    "One wallet can upgrade the program and claims the 0.2% fee.",
    "Its source is published, but nobody has shown the deployed program is built from it.",
  ],
  sources: [
    { label: "Its source at commit f143081 (GitHub)", href: HEIS("f14308186411af46be195dd5d4d8116a20ddf5b0", "programs/launch-curve/src/lib.rs") },
    { label: "Its author's notes on it (GitHub)", href: HEIS("f14308186411af46be195dd5d4d8116a20ddf5b0", "docs/LAUNCH-CURVE.md") },
    { label: "Its metadata, which fails Pipeline's validator (author's gist)", href: "https://gist.githubusercontent.com/Heisenburgirs/5c57a87a38e9839d0158b7b5ac40e9cd/raw/launch-curve.json" },
    devnetTx("3Ttwgeuo1cHDH1MENxsxHw4YFGTL9gZmirxtPENGW9FvExMNVY8TYzQ7n93LgEiGdX6RVoMkTy1T3HzPwj6sfATs", "a buy on the curve"),
  ],
};

/**
 * Pipeline UBC, MetalLegBob's universal bonding curve, at version 1.5, the commit devnet's upgrade of
 * 27 Dec 2026 is a verified build of: solana-verify 0.5.2 of it with --arch v3, in the image its Cargo.toml
 * pins, gives executable hash 2eca495a..., devnet's program hash (#471).
 */
const UBC_COMMIT = "9182bd2ab76298ca2f50d6f26e82dfce0bf84450";
/** Version 1.3, the commit the two pools' cards were checked against on 16 Dec 2026 (#414). */
const UBC_13_COMMIT = "ec693445a06dc924f9835a67b8a9d9493df97a2b";
const UBC = (path: string, commit = UBC_COMMIT) => `https://github.com/MetalLegBob/pipeline-ubc/blob/${commit}/${path}`;
const UBC_README: CardSource = { label: "Pipeline UBC's README at commit 9182bd2, version 1.5 (GitHub)", href: UBC("README.md") };

const PIPELINE_CONSTANT_PRODUCT: Card = {
  kind: "theirs",
  title: "MetalLegBob's example constant-product pool for Pipeline",
  checked: UBC_13_CHECKED,
  summary: "MetalLegBob's example strategy for Pipeline: a plain constant-product pool, one per pair of mints and fee, with no owner, and the default graduation target of his bonding curve, Pipeline UBC.",
  does: [
    "Each market is a constant-product pool for a pair of mints and a fee, with no owner.",
    "Anyone can add liquidity with deposit, but there are no LP shares and no instruction to take it back out.",
    "It is Pipeline UBC's default graduation target: a curve that graduates into it seeds a new market of it at the curve's final price.",
  ],
  price: [
    `The price comes from the constant-product formula, and a fee chosen for each pool at creation stays in its reserves; Pipeline's router adds its own ${PIPELINE_FEE}.`,
  ],
  fee: { kind: "unread", name: "each pool's own fee, set at its creation", short: "pool fee" },
  for: [
    "Developers testing Pipeline and building on its strategy template, launchers graduating a Pipeline UBC curve, and traders on its markets.",
  ],
  watch: [
    "Liquidity added with deposit can never be taken back.",
    "On most of its markets a mint still has a live mint authority, so Canary warns that whoever holds it could mint tokens and drain the other side.",
    "Its markets made on 7 Nov 2026 cannot be read by the current version, so they cannot be traded.",
  ],
  change: [
    "Pipeline's devnet authority can upgrade the program; the same key upgrades and administers Pipeline's router.",
    "Its source is in Pipeline's repository, but nobody has shown the deployed program is built from it.",
  ],
  sources: [
    { label: "Its source in Pipeline's repository at commit e36d40b, 0.5.1, with pipeline_check_seed (GitHub)", href: PIPELINE_CP },
    { label: "Pipeline UBC's README at commit ec69344, naming it the default graduation target (GitHub)", href: UBC("README.md", UBC_13_COMMIT) },
    devnetTx("4fPA8NQAAn5RweWS77kX4sSYHFoqy7DxKMJ7KR9Yq8LkmxZEosgM6b5oaK5YAyDR7Pgoi4abfa4nkUJHBHGmuUuq", "a 0.005 SOL buy"),
    devnetTx("5Lht4S4vp4Wnb6eoKPnksYas9BRpCYxMC5nYmFDCxpvBBkWhxFEGvPwfykZZXrJoceqxHi9ZRKMqouhwDbyuXL9N", "a Pipeline UBC graduation seeding one of its markets"),
  ],
};

const PIPELINE_UBC: Card = {
  kind: "theirs",
  title: "Pipeline UBC, MetalLegBob's universal bonding curve",
  checked: UBC_15_CHECKED,
  summary: "MetalLegBob's universal bonding curve for Pipeline: it launches a token on a curve and graduates the raise into a new market on any AMM that accepts graduations, or refunds holders.",
  does: [
    "It launches a new or existing token on a constant-product curve, priced in SOL or another token; once it has raised its target, anyone may graduate it into the AMM its creator chose, a registered strategy that implements pipeline_seed_liquidity and pipeline_check_seed, by default Pipeline's example constant-product pool.",
    "Every launch asks that AMM's pipeline_check_seed whether it would accept the seed, and fails if it would not, if the pool would be too small for the price check, or if the AMM is a mint's transfer-hook program.",
    "The new pool opens at the curve's final price, or above it by any launch fees: graduation reverts unless the AMM took the whole seed into vaults the new market holds and its quotes agree with the price of what reached them, within a tolerance its creator sets, 1% by default.",
    "If a completed curve is not graduated within 3 days, or one with an optional deadline misses it, it refunds: holders hand tokens back for one rate per token, about the average price paid.",
    "An existing token's launch can be cancelled for good until it opens, or past its deadline if it sold nothing, by the wallet its creator named, which takes every token in the curve.",
    "The creator allocation, the supply neither sold nor seeded, is locked until graduation and forfeited if the curve refunds; after graduation it unlocks at once or vests.",
  ],
  price: [
    `The curve's own fee goes to its creator in the quote token: at most ${T.ubc.maxFee}, ${T.ubc.defaultFee} by default. Pipeline's router adds its own ${PIPELINE_FEE}.`,
    `An optional anti-sniper launch fee, at most ${T.ubc.maxLaunchFee}, falls in a straight line to 0 over slots its creator chose. It goes into the graduated pool, or the refunds after a missed graduation; at a missed deadline it stays in the curve for good.`,
    "The default launch sells 793.1 million of 1 billion tokens and seeds 206.9 million into the pool once it has raised 85 SOL; each launch may set its own.",
  ],
  // Its anti-sniper launch fee is paid on top of the curve fee while it falls to 0 after trading opens, so the ceiling holds both.
  fee: { kind: "range", name: "curve and launch fees", lowBps: 0, highBps: bpsOf(T.ubc.maxFee) + bpsOf(T.ubc.maxLaunchFee) },
  for: [
    "Launchers who want a raise that graduates into an AMM they choose, and buyers who accept a refund at the average price if it never does.",
  ],
  watch: [
    "A refund pays the average price, not what you paid: a wallet that paid 0.03 SOL got back 0.0431 SOL, and one that paid 0.05 SOL got back 0.0361 SOL.",
    "Anyone who makes graduation fail for 3 days forces a refund; an AMM upgraded after launch may refuse what it accepted.",
    "A creator may turn the price check off, so the pool can open at any price.",
    "An existing token launches only if nobody can mint, seize or freeze it and the curve holds its whole supply, but a transfer hook is allowed, and can refuse any transfer, even after graduation, when refunds are closed.",
    "Curves launched before version 1.5, on 27 Dec 2026, can no longer be traded, graduated or redeemed.",
  ],
  change: [
    "Pipeline's devnet authority, which upgrades its router, can upgrade the program, as it did to version 1.5 on 27 Dec 2026.",
    "A launched curve's terms are fixed, but its fee recipient can hand that role on.",
    "Its source is published, at version 1.5 (commit 9182bd2), and it is a verified build: building that commit as its README says gives the bytes devnet runs.",
  ],
  sources: [
    UBC_README,
    { label: "Its source at commit 9182bd2 (GitHub)", href: UBC("programs/bonding-curve/src/lib.rs") },
    devnetTx("3yo9qeBfM7RKoe1FqVqJTivaLwJ8vCh8kaL9eKQMipnaeKhudwCq1PSAeNX6u5CbdJRBkerTaPym4ZfDddwiWPqr", "the upgrade to version 1.5, on 27 Dec 2026"),
    devnetTx("11DpyGCbuA59o3aQJMqmYd7KgycqYWD9kidY4tj36E9nYaQQJBuz5JT8D1mhMF1wWRfdtngsYG9fBU8wfqtMnXH", "a launch into an AMM without the check, refused"),
    devnetTx("5A4W3QFLmV47TPYfAgkZE6LNFhsQk4JfjstbMNjAvSQ8fJrZMnYqLrJbxt219uVvfH7KEdVPS7hNVWjwLvCjPFFx", "an existing token's launch refused with UnsafeExistingMint"),
    devnetTx("576fb1ZWV3G8dMgJE6UsCdiNtWUmRw3MCrSpEBVUHqY33cLV5VUBqmdZptGQoJs5o1hPJsRJV5BJ4XTkPovMSQJj", "refused with PoolTooSmallForPriceCheck"),
    devnetTx("5oPU7P3QiNXmpegJxzb8cwqV87Xz5igytUAZZFc5t8jiETrsfu59FiWMYfz7wRUgiAnZFWA1qjHpaFk9VR5DbYEf", "refused with TargetIsTransferHook"),
    devnetTx("46ykja37E34VnK1NCBykYsfbst7yvw2iPN4SFaJ3JQ2CfgNZHrEkWLyVzHXEV5e1u1yVfoKUvZyTFSBhynddfQDd", "a version 1.5 graduation"),
    devnetTx("2PCKXqTyYXNTPwsToWMtqgzQ6WftyzWW2XMRzVm4muXANW8rgVAL4JxYRkAtvMrNcdfD1GzpVoQjWaQzuPqu62VA", "a claim past a deadline"),
    devnetTx("4p5i8KTe8hFvct8xm26nyZ8tCfwT8LaUnQQNDGsQ8LXnfRLng64ZVGNHwTjGP8KPmAU8N7CLnCzbCU5MdDPeRdKH", "an existing token's launch cancelled"),
    devnetTx("58QKrPLnMwSyjpjBsSCokx7JkYb6zRF47p8b3HUA4zE3vnPHWkyfEhqeKozCF9fmMh1ySHnhoetoqmBw542a6CKo", "a redemption at the quote raised"),
    devnetTx("22G1XLjeUoPYirHhqu75HNxeYF1C8L1h3ibfrSvVVnyczaimXdykJbUNXVE1TSQ6fke7NC9y3imZ79grNzZM51GA", "a 0.03 SOL buy"),
    devnetTx("2YLGmp9cXagnNeeNW6G7CgGsBBCEsSgUWy8Xv8WqX3h6EQaPDfshuVuSLs3ypg2MRc8wQPZFRJM9nebKhjkm9nnT", "a later 0.05 SOL buy"),
    devnetTx("5dY2413v16jwmqbTFE5LvZrhmzcHh5MAHXw1WfsJ2z6V47SKy2YF66s3ZPESxd12Buce5oBY1mMAv7FgHG6iH9Xq", "a buy past its deadline, refused"),
    devnetTx("2AC4i8ZJ7nLHvsjdkbN1z8qeGWdp7bEMofGZ9RwubsLuZ7qmxua1LjDKDvP7BCabPDCueGMdcLx4Df6knP3pFpca", "0.0431 SOL back for 0.03 SOL"),
    devnetTx("31YemxmFb4AxUykBiYwi6ve7PvACosaKP6rZGDhwC5BMm8hXBK1UNLYcXhEJqHPAiGMA9hmpuQ9mLPyTWG2PdfSj", "0.0361 SOL back for 0.05 SOL"),
  ],
};

const GRADUATION_POOL: Card = {
  kind: "theirs",
  title: "the graduation pool of Pipeline UBC",
  checked: UBC_13_CHECKED,
  summary: "A pool whose source is not published, holding tokens that graduated from Pipeline UBC, with permissionless jobs that burn tokens from its vault and tip their caller.",
  does: [
    "Every one of its markets was created by a graduation from Pipeline UBC; none through the router's own market creation.",
    "Anyone may call settle_retired, which burns tokens from the pool's vault and tips the caller, and rebalance_wall, which also tips; sweep_fees pays the creator of the original launch.",
  ],
  price: [
    `How it prices trades could not be read, because its source is not published; trades are exact-in only, and Pipeline's router adds its own ${PIPELINE_FEE}.`,
  ],
  fee: { kind: "unread", name: "its own fee, which could not be read", short: "unknown" },
  for: [
    "Holders and traders of tokens that graduated from Pipeline UBC into it.",
  ],
  watch: [
    "Its markets made before its upgrade on the evening of 8 Nov 2026 cannot be read by the current version, so they cannot be traded.",
    "On some markets a mint kept a live mint authority, so Canary warns that whoever holds it could drain the pool.",
  ],
  change: [
    "Pipeline's devnet authority, the key that upgrades Pipeline's router and Pipeline UBC, registered it and can upgrade it.",
    "Its deployed bytes and its metadata link both call it pool4, but its source is in neither pipeline-ubc nor Pipeline's repository, so nothing about its code is verified.",
  ],
  sources: [
    { label: "Pipeline UBC's repository at commit ec69344, which holds only the curve (GitHub)", href: `https://github.com/MetalLegBob/pipeline-ubc/tree/${UBC_13_COMMIT}` },
    { label: "Pipeline's repository at commit e36d40b, which holds no source for it (GitHub)", href: `https://github.com/MetalLegBob/pipeline/tree/${PIPELINE_COMMIT}` },
    devnetTx("58MmzfapKPBenZ9v8Kwxt9CLsa9JrCeY4i9K3Fnw8EvJtbzHZ3zzmtgA7H3V6vJAamqsxzjo4ixJnRKgbsV49Xe5", "its registration by Pipeline's devnet authority, with its metadata link"),
    // Where its name, Pool4 (PIPESCOPE-208, #275), comes from: its metadata link is a placeholder that serves nothing.
    { label: "Its program on devnet, whose own error message reads \"Pool4 trades exact-in only\" (Solana Explorer)", href: "https://explorer.solana.com/address/4ajWF6Y3wsxXUbvvaEu7ZcA2RosB1YfaXcqot8kguwJD?cluster=devnet" },
    devnetTx("5PzD8x2Zg2QpexNs3fJ88916PmKNxCFoKjxJXq3gmau427dfGztWjysR6Ajn98DJ1HxFKbd9FJdNfwkXEbjvtKXf", "a graduation from Pipeline UBC creating one of its markets"),
    devnetTx("3m4pTLbguwDNZzFRAGwJb1Txiwdp5dJRj7kccLptj73b6SfTsmbBFjQSjSzBYcgchWkU16jJG4FyqTRo4V7D2Aew", "settle_retired burning tokens from a pool's vault"),
  ],
};

/** Every card, by strategy program address; a program missing here gets the generic card. */
export const STRATEGY_CARDS: Readonly<Record<string, Card>> = {
  [TAX_AMM_PROGRAM_ADDRESS]: TAX_AMM,
  [BUY_WALL_AMM_PROGRAM_ADDRESS]: BUY_WALL_AMM,
  [LENDING_AMM_PROGRAM_ADDRESS]: LENDING_AMM,
  [CONTAINMENT_HOOK_PROGRAM_ADDRESS]: CONTAINMENT_HOOK,
  [SINGLE_USE_TIME_GATED_PROGRAM_ADDRESS]: SINGLE_USE_TIME_GATED,
  "9jd6k8HQkcU2jxe2AcTZVLDGccbo3S8Py6e6E6Aee7QP": COUNTERFLOW,
  "4iXya1F7TozDVKnBCCjUL1pHe1xgneC2qqhVjW4rEFNo": PIPEUP_LAUNCHPAD,
  "EZwLuZ8mSiBoeKtbHwQK4kxCqqj4JuureT1kHpTK3i6b": SNIPER_TAX_LAUNCH,
  "4LHmX6x7xgB2eNeuRsuF3U3huhFoyfYeddRLzsBwzvPc": PERP_CURVE,
  "2TmcmquxnCB8AHoLmLJFYxZnVQdm9pREMEsmHqByQq7G": GACHA_CURVE,
  "4scUVyL9JbLjvkppBk8PYNGRPMCQfp7ppdBFkthDYPLA": LAUNCH_CURVE,
  yRptCdde1du1JYR2DcNFtLC1fkp5Asd6rE3XSvZoUFx: PIPELINE_CONSTANT_PRODUCT,
  ETrmUegraeyB7B6fXBfANmV7w9aEwM3wUEUzFHqo5zAb: PIPELINE_UBC,
  "4ajWF6Y3wsxXUbvvaEu7ZcA2RosB1YfaXcqot8kguwJD": GRADUATION_POOL,
  // 9mAV3pMKXx67poy98jHizWM6TEeKJ5g48ZeD83xFa1UF, an outside builder's, keeps the generic card: its
  // metadata and source are gone, so how it prices trades cannot be checked (#234).
};

/** The card of a strategy program: its own, or the generic one. */
export function cardFor(program: string): Card {
  return Object.hasOwn(STRATEGY_CARDS, program) ? STRATEGY_CARDS[program]! : { kind: "generic" };
}
