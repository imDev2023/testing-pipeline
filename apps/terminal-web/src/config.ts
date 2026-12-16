// The screens' config module (PIPESCOPE-85, docs/spec/pipescope-screens.md, "One place for every
// value"): every number and list a page uses. Colours, typefaces and the widths at which pages change
// shape are in ./theme.css; the name and fee label in ./brand.ts; fee rates, fee mints, the quote mint
// rule and the Telegram handles are read from the API and never written here.

import { MAX_TAX_BPS } from "tax-amm-scripts/client/index.ts";
import { SHARED_ANSWERS } from "terminal-api/config";

/** Aviary's API. Baked in at build time, so each environment is built against its own (the local run's by default). */
export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8811";

/** The cluster Aviary reads: devnet only until Pipeline's router is on mainnet. */
export const CLUSTER = "devnet";
/** The Wallet Standard chain a wallet signs for: Aviary's cluster. */
export const CHAIN = `solana:${CLUSTER}` as const;

/** The block explorer an address or a transaction links to, on the cluster above, whatever the address holds. */
export const EXPLORER = {
  address: (address: string) => `https://explorer.solana.com/address/${encodeURIComponent(address)}?cluster=${CLUSTER}`,
  transaction: (signature: string) => `https://explorer.solana.com/tx/${encodeURIComponent(signature)}?cluster=${CLUSTER}`,
};

/** Trading (docs/spec/pipescope.md, Trading). */
export const DEFAULT_SLIPPAGE_PERCENT = 1;
export const SLIPPAGE_CHOICES_PERCENT = [0.5, 1, 3];
export const MAX_SLIPPAGE_PERCENT = 50;
export const QUOTE_PAUSE_MS = 350;
/** SOL kept back for network fees and rent when the trader uses their whole balance. */
export const SOL_KEPT_BACK = 0.01;
/**
 * How old a prepared swap or unwrap may be when the trader asks to sign it: its blockhash lasts about
 * a minute, so an older one is built and simulated again before the wallet is asked.
 */
export const PREPARED_TRANSACTION_MAX_AGE_MS = 45_000;
/**
 * After a market is created in the create form (docs/spec/pipescope-screens.md, Create market): how
 * long the page waits for the API to have read the new market before it links its page anyway, and how
 * often it asks.
 */
export const NEW_MARKET_WAIT_MS = 60_000;
export const NEW_MARKET_ASK_EVERY_MS = 1_000;
/** How many of the program's last log lines a failed simulation shows behind its disclosure. */
export const FAILED_SIMULATION_LOG_LINES = 12;

/**
 * The chart (PIPESCOPE-75): the candle lengths offered, by the API's names for them, and the one it
 * opens at. The API also keeps 1 s and 15 s candles ("1s", "15s"), which this list can add.
 */
export const CHART_INTERVALS = ["1m", "5m", "15m", "1h", "4h", "1d"] as const;
export const CHART_OPENS_AT = "15m";
/** The room a chart gives each candle, in pixels, whatever its width, so a lone candle is drawn at a readable size (PIPESCOPE-112). */
export const CHART_CANDLE_SPACING_PX = 16;

/**
 * Live updates (docs/spec/pipescope-architecture.md, Live rooms; PIPESCOPE-111): the first and the
 * longest wait before a dropped live room is joined again (each try waits twice the last), and the
 * shortest gap between two reads of the forming candle while trades land.
 */
export const LIVE_RECONNECT_FIRST_MS = 1_000;
export const LIVE_RECONNECT_MAX_MS = 15_000;
export const LIVE_CANDLE_REFRESH_MS = 1_000;

/**
 * How long a market's day that the page drew on the server is shown again without the browser reading
 * it (#417, PIPESCOPE-332): a page opened now reads nothing more, and one Back restores from Next's
 * router cache longer than this after the browser first showed it is read again behind what it shows.
 * Timed on the browser's own clock from that first showing, so a clock off the server's changes nothing.
 */
export const DRAWN_DAY_KEPT_MS = 30_000;

/** Paging: a wallet page's swaps before "Show earlier swaps". */
export const TRADES_SHOWN = 40;
/** A market page's trades before "Show earlier trades": a screenful beside the chart, which carries the history (#308). */
export const MARKET_TRADES_SHOWN = 20;
/** The feed's first page and each "Show more": the API shares its first page at exactly this size (#283). */
export const FEED_ROWS_PER_LOAD = SHARED_ANSWERS.pageSizes.feed;
/** How long after the API's shared first page is due again the feed reads it once more, so no market made before the page opened is missed (#283). */
export const FEED_CATCH_UP_MARGIN_MS = 5_000;
/** A feed row's trust flags drawn as icons before the rest are counted as "+N"; the tip names every one (#262). */
export const FEED_FLAG_ICONS = 4;

/** A strategy page's markets: the newest this many in its card, and as many more at each "Show more" (#264); the API shares the first at this size (#283). */
export const STRATEGY_MARKETS_PER_LOAD = SHARED_ANSWERS.pageSizes.strategy;

/**
 * The feed's filters (PIPESCOPE-72): each offers these steps, liquidity and volume measured on a
 * market's SOL side, in SOL; every filter starts off (PIPESCOPE-05).
 */
export const FEED_FILTERS = {
  liquiditySol: [0.1, 1, 10],
  volume24hSol: [0.01, 0.1, 1],
  createdWithinHours: [1, 24, 7 * 24],
};

/** Search (PIPESCOPE-81): the pause after the last keystroke before a search runs, and the results shown a group. */
export const SEARCH_PAUSE_MS = 220;
export const SEARCH_RESULTS_PER_GROUP = 20;

/**
 * The three examples shown when nothing is typed, each one that finds something on devnet (the
 * end-to-end tests check they still do), with what it shows can be searched for.
 */
export const SEARCH_EXAMPLES = [
  { query: "Sniper", what: "part of a strategy's name" },
  { query: "7BctW", what: "the start of a market's address" },
  { query: "dream", what: "part of a token's name, in any case" },
] as const;

/**
 * The tax AMM's launch form (docs/spec/tax-amm.md, "In Aviary"; PIPESCOPE-162): what its fields hold
 * when it opens, each a default the creator changes. The token is paired with SOL and taxed in it, so
 * recipients are paid in SOL rather than in the token they would sell; a 3% buy tax and a 5% sell
 * tax, each free to move between 0 and the program's cap (`MAX_TAX_BPS`, read from its IDL); the
 * creator's wallet as tax authority and its one recipient; no burn and no virtual reserve.
 */
export const TAX_LAUNCH_DEFAULTS = {
  token: "",
  quote: "sol",
  taxedIn: "quote",
  buyTax: "3",
  sellTax: "5",
  buyMin: "0",
  buyMax: String(MAX_TAX_BPS / 100),
  sellMin: "0",
  sellMax: String(MAX_TAX_BPS / 100),
  authority: "wallet",
  recipients: [{ wallet: "", share: "100" }],
  burnShare: "0",
  virtualReserve: "",
  seedToken: "",
  seedQuote: "",
} as const satisfies Record<string, unknown>;

/** How long a slot lasts, about, for the time a pending change of a tax market's rates has left (devnet's 400 ms). */
export const SLOT_MS_ESTIMATE = 400;

/**
 * The containment panel (#76): how often it reads a contained token's home market again while the page
 * is open, so the tax collected follows the trades and the Unlock button appears once the goal is
 * reached; it also reads again a second after the deadline passes.
 */
export const CONTAINMENT_REFRESH_MS = 30_000;

/**
 * After an unlock confirms, the containment panel reads again every `everyMs`, at most `times` times,
 * until its read shows the token unlocked, since the RPC behind the API can serve a slot or two late.
 */
export const CONTAINMENT_AFTER_UNLOCK = { everyMs: 2_000, times: 10 } as const;

/**
 * A Counterflow market's page (#235, PIPESCOPE-184): how often it reads the pool again while the page is
 * open, so X's price, BEAR outstanding, the capacity left and on a pool with rent what a BEAR stands for
 * follow the chain; it also reads again after each swap through the trade box.
 */
export const COUNTERFLOW_REFRESH_MS = 30_000;

/**
 * How often a curve market's page reads its launch again while open (#274, `PIPESCOPE-236`), so a launch
 * that graduates or starts refunding moves there without a reload: the API answers from what the indexer
 * last read, which the live socket refreshes within seconds of a transaction while the page is open.
 */
export const LAUNCH_REFRESH_MS = 10_000;

/** How often the feed reads its first page again while its launch filter is on (#274), since a stage turns with the clock. */
export const LAUNCH_FILTER_RESYNC_MS = 60_000;

/**
 * The example buys under a launch curve's chart (#305, `PIPESCOPE-268`): these shares of the curve's
 * whole raise, each rounded down to 1, 2 or 5 of a power of ten, said as quote that reaches the curve
 * after every fee, and only those below what completes it.
 */
export const LAUNCH_CURVE_EXAMPLE_SHARES: readonly number[] = [0.01, 0.1, 0.5];

/**
 * A link straight to a part drawn after its own read, such as a market page's What Canary saw (#245):
 * how long the part is held at the top of the window while the parts above it finish loading, unless
 * the reader scrolls first.
 */
export const TARGETED_PART_SETTLE_MS = 4_000;

/**
 * The create forms' earnings calculator (#306; docs/spec/pipescope-screens.md, "What your settings
 * earn"): the trade sizes it shows, in each quote mint Aviary names itself and in that mint's tokens,
 * opening at `openSize` (PIPESCOPE-274); the daily volume it opens at when none of the strategy's
 * markets traded in that mint lately (PIPESCOPE-273); and how it turns a day's volume into earnings:
 * half of it buys, half sales, and a month of 30 days (PIPESCOPE-275). The rates are never here: they
 * come from the form, the programs' constants and the API.
 */
export const EARNINGS = {
  sizes: { SOL: ["0.1", "1", "10"], USDC: ["10", "100", "1000"] },
  openSize: 1,
  fallbackVolume: { SOL: "10", USDC: "1000" },
  buyShareBps: 5_000,
  daysAMonth: 30,
} as const;

/**
 * On a phone with no wallet (#130, PIPESCOPE-55; docs/spec/pipescope-telegram.md, "On a phone" and
 * "Checked facts and open checks"): the wallets the header's wallet button and the trade box's button
 * offer to reopen the page in, in this order, each by its browse link's start as its documentation
 * gives it (read 2026-12-04: docs.phantom.com, docs.solflare.com and docs.backpack.app, "browse"). The
 * page's address and the site follow it, URL-encoded (src/phoneWallets.ts). `copy` turns a wallet whose
 * link is found not to open from Telegram's in-app browser into the page's address to copy and paste in
 * that wallet's browser, as the owner's check on real phones decides.
 */
export const PHONE_WALLETS = [
  { name: "Phantom", browse: "https://phantom.com/ul/browse/", copy: false },
  { name: "Solflare", browse: "https://solflare.com/ul/v1/browse/", copy: false },
  { name: "Backpack", browse: "https://backpack.app/ul/v1/browse/", copy: false },
] as const satisfies readonly { name: string; browse: string; copy: boolean }[];

/**
 * Telegram's links (#130, PIPESCOPE-84, PIPESCOPE-288): the address a handle opens at; how long the web
 * Worker keeps the handles the API names before reading them again, so every page's footer costs no
 * read of its own; how long it waits for that read; and how long after a read that failed it asks again.
 * The handles themselves are terminal-api's vars, never written here.
 */
export const TELEGRAM_ORIGIN = "https://t.me";
export const TELEGRAM_HANDLES_KEPT_MS = 5 * 60_000;
export const TELEGRAM_HANDLES_READ_MS = 2_000;
export const TELEGRAM_HANDLES_RETRY_MS = 30_000;
