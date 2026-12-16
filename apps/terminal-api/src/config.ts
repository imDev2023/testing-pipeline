// `terminal-api`'s config module (PIPESCOPE-89): every policy value of the API, the indexer and
// the jobs that is not a per-environment var, as a named constant, so changing one is a change to
// one line (docs/spec/pipescope-architecture.md, "One place for every value"). Per-environment
// values (the rate limits, the integrator fee's settings, the Telegram handles) are vars and
// bindings in `wrangler.jsonc`. The pages and the Telegram bot read what they show from the API
// and never repeat a value written here.

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * How often each job runs, in whole minutes (PIPESCOPE-28, PIPESCOPE-36): the every-minute cron
 * runs a job when the minute it fires on is a multiple of the job's interval (./dispatcher), so no
 * interval is written in `wrangler.jsonc`.
 */
export const JOB_INTERVAL_MINUTES = {
  /** Reconciliation of the router's history from its cursor. */
  reconcileRouter: 1,
  /** Reconciliation of every watched strategy program's history. */
  reconcileStrategies: 5,
  /** `getProgramAccounts` on the router for `Strategy` and `Market` accounts not yet indexed. */
  registrySnapshot: 10,
  /** Each strategy's and the router's last-deploy slot, read in one `getMultipleAccounts` per 100 programs. */
  programDataWatch: 1,
  /** Polling running verified builds. */
  verifiedBuilds: 1,
  /** Re-fetching every strategy's metadata, since the document behind an unchanged URI can change. */
  metadataRefetch: 60,
  /** Reading every mint again, since its authorities, supply and extensions can change after it is made. */
  mintRefresh: 60,
  /**
   * Counting each market's organic trading facts from its trades (CANARY-65; docs/spec/pipescope-canary.md,
   * Organic trading facts): hourly, so it runs in the minute `mintRefresh` already opens Postgres, and once
   * after each deploy's first reconciliation (./indexerCore).
   */
  organicTrading: 60,
  /** Dropping candles past their length's retention (`CANDLES`), once a day, so the database wakes for it rarely (PIPESCOPE-109). */
  pruneCandles: 24 * 60,
  /** Canary's scheduled sweep of every market (CANARY-23; docs/spec/pipescope-canary.md, When Canary runs). */
  canarySweep: 12 * 60,
  /**
   * Making each strategy's explainer key (EXPLAINER-23): a new version, a metadata change, changed
   * Canary outcomes or a new prompt or model each make a key within this interval; no model is called.
   */
  explainerKeys: 5,
} as const;

export type JobName = keyof typeof JOB_INTERVAL_MINUTES;

/**
 * Verified builds (docs/spec/pipescope-architecture.md, Verified builds; PIPESCOPE-35, PIPESCOPE-280 to
 * PIPESCOPE-284): the workflow `terminal-api` dispatches with GH_ACTIONS_TOKEN, in this repository on
 * `ref`, and the artifact its compare job leaves; how many builds run at once; how long a dispatched
 * run may take to appear and to finish before it counts as failed; and otter-verify, the program
 * `solana-verify verify-from-repo` leaves its on-chain records in, the same address on devnet.
 */
export const VERIFIED_BUILDS = {
  repository: "imDev2023/testing-pipeline",
  workflow: "verify-build.yml",
  ref: "main",
  result: "verify-result",
  atOnce: 2,
  findRunWithinMinutes: 15,
  runLimitMinutes: 120,
  /** How many runs in a row look for leads again when a look asks to (records unread, leads waiting for a slot). */
  leadRetries: 10,
  /** How often the leads are looked for even when nothing changed, so a lead whose build failed for a reason a later attempt may get past is tried again. */
  lookEveryMinutes: 360,
  /** How many times one lead is built at most, and how long after a failed attempt the next may start: a build that failed, could not be followed, or found the commit or devnet unavailable. */
  attempts: 3,
  retryAfterMinutes: 360,
  verifyProgram: "verifycLy8mB96wd9wqq3WDXQwM4oU6r42Th37Db9fC",
} as const;

/**
 * How many runs of a deployed version try its first-run work (markets never read, transactions older
 * code could not decode, candles and launches written again, #279, PIPESCOPE-241) when a step of it
 * fails: a step that fails for good is left to the next deploy rather than run every minute.
 */
export const FIRST_RUN_TRIES = 5;

/**
 * The version of the code that works out Canary's kept summaries (./canarySummaries, #279, PIPESCOPE-242): part of
 * each kept summary's stamp, so a change to what a summary says makes every page work them out again
 * once. test/canary-summaries.test.ts pins what the summaries of the fixture records say, and fails,
 * asking for this to be raised, when a change makes them say anything else. 3 since #355: the If an
 * authority acts part never leads (CANARY-72).
 */
export const CANARY_SUMMARY_VERSION = 3;

/**
 * How many runs of the `explainerKeys` job make the keys again while a strategy's product cannot be
 * read (#279, EXPLAINER-30): an hour of them; after that they wait for something that changes a key
 * (a version, a metadata change, Canary's results, which a sweep brings every 12 hours), since each run
 * reads every strategy's evidence and a product that stays unreadable made one every 5 minutes.
 */
export const EXPLAINER_KEY_RETRIES = 12;

/**
 * Neon's data transfer (#279, PIPESCOPE-245): the free plan moves 5 GB a month, and the hosted
 * deployment spent it in 40 hours, the API down until the month turned. A day of the hosted
 * deployment's jobs with no viewer, and a day of the page views below, must together move at most
 * `dayShare` of a month's transfer, which leaves the rest of each day's for deploys' checks, live
 * rooms and visits beyond these; test/transfer-budget.test.ts measures both through terminal-db's
 * counting proxy and fails when they would move more.
 */
export const TRANSFER_BUDGET = {
  /** Neon's free plan: 5 GB of data transfer a month. */
  monthlyBytes: 5_000_000_000,
  /** The share of a month's transfer a day of the jobs and of `viewsPerDay` may move: half a day's. */
  dayShare: 1 / 60,
  /** The page views a day is checked with, by page: about what the hosted deployment served in its first days, the deployed suite's runs included. */
  viewsPerDay: { feed: 150, market: 250, strategy: 50 },
  /**
   * The month's worst case of the shared answers (#283, SHARED_ANSWERS): every shared answer read again every
   * period for `monthDays`, with that many days of the jobs and `deploysPerMonth` deploys, each checked by
   * the deployed suite (12.8 MB from Neon in #279's measure), must move at most `worstCaseShare` of the
   * month, which leaves the rest for the reads no copy serves (a market page's own panels, a sorted or
   * filtered feed, live rooms).
   */
  monthDays: 31,
  deploysPerMonth: 31,
  deployCheckBytes: 13_000_000,
  worstCaseShare: 0.8,
} as const;

/**
 * The daily warning before Neon's month runs out (#283, scripts/neon-transfer-check.mts, run by
 * .github/workflows/neon-transfer.yml): the hosted project's data transfer so far, projected at the same
 * rate (measured over at least `rateHoursAtLeast`) to the end of its consumption period, opens an issue
 * on this repository once it passes `share` of `TRANSFER_BUDGET.monthlyBytes`.
 */
export const TRANSFER_WARNING = {
  share: 0.6,
  /**
   * The shortest time the rate is measured over: early in a period a few hours' ordinary burst (a deploy, a
   * Canary sweep) would otherwise be multiplied by up to a hundred, while a day of a real overrun still warns.
   */
  rateHoursAtLeast: 24,
} as const;

/**
 * Shared answers (#283, ./sharedAnswers): the public answers every page reads, kept by one `SharedAnswer`
 * Durable Object per answer and served to every reader from the kept copy, so Postgres is read at most
 * once per period per answer however many visit. Each period is the longest a kept copy is served as
 * fresh: the home page's numbers within PIPESCOPE-32's minute, and the heavier answers longer, so that
 * every one of them read again every period for a whole month, with the jobs and the deploys, still fits
 * Neon's free 5 GB (test/transfer-budget.test.ts works that worst case out and fails past it).
 */
export const SHARED_ANSWERS = {
  periodSeconds: {
    /** `/v1/overview`, the home page's live numbers. */
    overview: 60,
    /** `/v1/strategies`, every strategy's row. */
    strategies: 5 * 60,
    /** `/v1/markets`' first page as the feed reads it: newest first, no filter, `pageSizes.feed` rows. */
    feedPage: 5 * 60,
    /**
     * `/v1/markets`' first page newest first with no filter at the most a page holds (`PAGE_LIMITS.markets.max`
     * rows), which serves every first page longer than the feed's (#304): a terminal that polls the whole list
     * costs one read per period, six times the feed's since the copy is three times its size, so the month's
     * worst case still fits; the newest markets stay as fresh as the feed's page in any page of up to its rows.
     */
    fullFeedPage: 30 * 60,
    /** `/v1/markets?strategy=` first page as a strategy's page reads it: `pageSizes.strategy` rows. */
    strategyPage: 30 * 60,
    /** `/v1/markets?strategy=` first page at the most a page holds, which serves every longer first page of the strategy's markets (#304). */
    fullStrategyPage: 2 * 60 * 60,
    /** `/v1/markets/{market}`, a market's summary; the indexer keeps it fresh while its page has a viewer and it trades. */
    market: 60 * 60,
    /** `/v1/strategies/{program}`, a strategy's summary. */
    strategy: 15 * 60,
  },
  /**
   * The rows of the pages' own first pages: the feed's and a strategy page's (terminal-web reads these). A first
   * page of another size is served from the smallest kept copy that holds it: this one, or the copy at the most
   * a page holds (`fullFeedPage`, `fullStrategyPage`).
   */
  pageSizes: { feed: 50, strategy: 10 },
  /** How long a last good copy may be served, marked stale, while Postgres cannot answer: a whole month, as a spent free plan lasts until the month turns. */
  staleLifetimeSeconds: 31 * 24 * 60 * 60,
  /** After a read Postgres could not answer, how long the last good copy is served before Postgres is tried again. */
  retrySeconds: 60,
  /**
   * How long a market's summary is kept while one of its mints is not read yet (#364): the minute its page
   * says to try again in, so it shows the mints soon after the indexer reads them, rather than a copy kept for
   * `periodSeconds.market`, while a market the indexer cannot read for a while still costs Postgres one read a minute.
   */
  unreadMarketSeconds: 60,
  /**
   * How long one Worker isolate serves an answer from its own memory before asking its object again, so a
   * burst reaches each object about once per isolate per this, and a copy the indexer kept (a market a
   * page watches, traded) reaches every reader within it; and the most answers an isolate holds.
   */
  isolateSeconds: 30,
  isolateEntries: 1_000,
} as const;

/**
 * How many transactions of a strategy's history one reconciliation run reads again for its events
 * alone, for a strategy indexed before strategy events were stored (#88), until it reaches the newest.
 */
export const EVENTS_BACKFILL_PER_RUN = 500;

/**
 * How many ProgramData watches look again for a strategy version's deploy transaction the RPC had
 * not served when the version was recorded, before leaving it without one (PIPESCOPE-113).
 */
export const VERSION_TRANSACTION_LOOKS = 30;

/** The indexer's live socket (PIPESCOPE-27, PIPESCOPE-28): reopened by this alarm while open, closed this long after the last viewer leaves. */
export const SOCKET_REOPEN_ALARM_MS = 15 * SECOND;
export const SOCKET_CLOSE_AFTER_LAST_VIEWER_MS = 3 * MINUTE;
/**
 * How often the open socket asks the RPC something (#252): an RPC closes a socket it takes for idle
 * (Helius's devnet one after about five and a half minutes with no message from the client, and its
 * docs ask for one every minute), and that close need not reach the Durable Object, which then holds a
 * dead socket it believes open. No message from it by the next alarm (SOCKET_REOPEN_ALARM_MS), the
 * answer or any other, takes the socket for dead: it is closed and reopened at once, with the
 * reconciliation every opening runs.
 */
export const SOCKET_KEEPALIVE_MS = 1 * MINUTE;
/**
 * The longest wait before the socket is tried again while it keeps failing to open (an RPC that
 * refuses `logsSubscribe`, say): each failed try waits twice the last, from SOCKET_REOPEN_ALARM_MS,
 * so a refusing RPC is not asked, and reconciled with, every 15 seconds while anyone watches (#214).
 * Meanwhile the every-minute reconciliation still brings each trade to the pages.
 */
export const SOCKET_REOPEN_BACKOFF_MAX_MS = 5 * MINUTE;

/**
 * The most hours the live socket is held open in a UTC day, whoever watches (PIPESCOPE-169): an
 * open socket keeps the indexer's Durable Object billed, and the account's monthly duration
 * allowance is shared with the owner's other project. Past them the pages update from the
 * every-minute reconciliation until the next day.
 */
export const SOCKET_HOURS_PER_DAY = 4;

/**
 * How long the indexer waits for what the RPC has not served yet (Top-pad's measured waits): the
 * transactions the live socket reported, each asked for every `everyMs`, `atOnce` of them at a time
 * so a burst never floods the RPC, for up to `waitMs` from when its batch arrived, before each still
 * unserved is left to reconciliation (Helius serves a confirmed one 1.5 to 2 s after its block; a rate
 * limit is waited out, any other refusal is not asked again, #214); and a block,
 * for a transaction's place in it, asked for again after waits doubling from `firstRetryMs` to
 * `maxRetryMs`, for up to `waitMs`.
 */
export const RPC_WAITS = {
  transaction: { waitMs: 8 * SECOND, everyMs: 300, atOnce: 2 },
  block: { waitMs: 8 * SECOND, firstRetryMs: 500, maxRetryMs: 2 * SECOND },
} as const;

/**
 * The most new swaps a live room is sent in one publish (PIPESCOPE-110): past it, as after a long
 * backlog, the room is told to resync through the API instead, which pages what it missed.
 */
export const LIVE_ROOM_TRADES_MAX = 100;

/**
 * Candle lengths, each with the name the API's `interval` takes, and how long each is kept, in days;
 * `null` keeps it forever (PIPESCOPE-30). Trades are kept forever.
 */
export const CANDLES: readonly { interval: string; seconds: number; keepDays: number | null }[] = [
  { interval: "1s", seconds: 1, keepDays: 7 },
  { interval: "15s", seconds: 15, keepDays: 30 },
  { interval: "1m", seconds: 60, keepDays: null },
  { interval: "5m", seconds: 5 * 60, keepDays: null },
  { interval: "15m", seconds: 15 * 60, keepDays: null },
  { interval: "1h", seconds: 60 * 60, keepDays: null },
  { interval: "4h", seconds: 4 * 60 * 60, keepDays: null },
  { interval: "1d", seconds: 24 * 60 * 60, keepDays: null },
];

/**
 * How many significant digits the API writes a price to (PIPESCOPE-107): candles keep each price
 * exactly, so this is only how finely it is written out, well past what any page shows and past the
 * precision Pipeline's hosted API writes (about 19 significant digits), so a parity check rounds ours
 * to each of its values and compares them exactly.
 */
export const PRICE_SIGNIFICANT_DIGITS = 36;

/** How long a live room gathers events before it sends them (PIPESCOPE-31). */
export const LIVE_ROOM_BATCH_MS = 100;

/**
 * A live room that could not tell the indexer a viewer arrived (the indexer resetting for a deploy,
 * say) tries again ROOM_ANNOUNCE_RETRIES times, after ROOM_ANNOUNCE_RETRY_MS and then twice the last
 * wait each time, before leaving it to the next viewer.
 */
export const ROOM_ANNOUNCE_RETRY_MS = SECOND;
export const ROOM_ANNOUNCE_RETRIES = 2;

/** How often the trade fast path asks whether a signature has confirmed (PIPESCOPE-33). */
export const FAST_PATH_CONFIRMATION_POLL_MS = 300;
/**
 * How long the fast path waits for a signature to confirm before it answers that it has not yet: a
 * transaction's blockhash lasts about a minute, after which it can no longer land.
 */
export const FAST_PATH_WAIT_MS = 60 * SECOND;

/**
 * The metadata fetcher's limits (PIPESCOPE-36): `https:` only, a body of at most `maxBytes`, an
 * answer within `timeoutMs` (redirects and body included), at most `maxRedirects` redirects, each to
 * `https:`, and a JSON content type: one of `contentTypes`, or any type ending in `+json`. `text/plain`
 * is there because GitHub serves raw files and gists, where most devnet metadata lives, as it.
 */
export const METADATA_FETCH = {
  maxBytes: 64 * 1024,
  timeoutMs: 5 * SECOND,
  maxRedirects: 3,
  contentTypes: ["application/json", "text/plain"],
  /** How many documents are fetched at once, as after a backfill names every strategy. */
  concurrency: 4,
} as const;

/**
 * A strategy version's Anchor IDL, fetched from its metadata's `links.idl` under the metadata
 * fetcher's other limits (CANARY-68, CANARY-74; docs/spec/pipescope-canary-acting.md, Where the calls
 * come from): at most this size, four times our largest (the buy wall AMM's, 86 KB on 2026-12-08), and
 * read as JSON when served as a type METADATA_FETCH takes, which raw.githubusercontent.com's
 * text/plain is.
 */
export const STRATEGY_IDL = { maxBytes: 384 * 1024 } as const;

/** The token images `terminal-api` keeps (PIPESCOPE-82): told by their first bytes, at most this size. */
export const TOKEN_IMAGE = {
  types: ["image/png", "image/jpeg", "image/webp"],
  maxBytes: 1024 * 1024,
} as const;

/** Solana's base fee for each signature a transaction carries, in lamports, which the Fees page states. */
export const LAMPORTS_PER_SIGNATURE = 5_000;

/** Wrapped SOL, and the cluster's USDC: Circle's devnet mint (docs/spec/pipescope.md, The integrator fee). */
export const WRAPPED_SOL = "So11111111111111111111111111111111111111112";
export const CLUSTER_USDC = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";

/**
 * The quote mint order (PIPESCOPE-74): wrapped SOL, then the cluster's USDC, then the later mint of
 * the pair in the market's own order (./pairs).
 */
export const QUOTE_MINT_ORDER = [WRAPPED_SOL, CLUSTER_USDC] as const;

/**
 * The names Aviary itself gives mints, set plainly as its own words; every other name is its
 * author's and comes with token names (#120).
 */
export const AVIARY_MINT_NAMES: Readonly<Record<string, string>> = { [WRAPPED_SOL]: "SOL", [CLUSTER_USDC]: "USDC" };

/**
 * The names Aviary lists strategies under while their metadata gives none: each the name a published
 * source gives the strategy (its README, repository or PR, its author's metadata document even when
 * Pipeline's validator refuses it, or failing all of those its registered metadata link and its
 * program's own words), set plainly as Aviary's words with "Named by Aviary", and matched by search; a
 * name the metadata gives always wins, and a strategy no published source names is not here
 * (PIPESCOPE-208, #253, #275). Each strategy's card names the source, and every strategy with a card
 * of its own has a name, from its metadata or from here (tests/terminal-e2e/src/cards.spec.ts).
 */
export const AVIARY_STRATEGY_NAMES: Readonly<Record<string, string>> = {
  // MetalLegBob's universal bonding curve: the title of its README, github.com/MetalLegBob/pipeline-ubc.
  ETrmUegraeyB7B6fXBfANmV7w9aEwM3wUEUzFHqo5zAb: "Pipeline UBC",
  // Pipeline's test-strategy-cp, as pipeline-ubc's README names it.
  yRptCdde1du1JYR2DcNFtLC1fkp5Asd6rE3XSvZoUFx: "Pipeline's example constant-product pool",
  // The graduation pool of Pipeline UBC, which has no repository or PR: its deployed program's own error,
  // "Pool4 trades exact-in only", and its registered metadata link, example.com/pipeline/pool4.json, a
  // placeholder that serves nothing but names it (#275); its card cites the program and the registration.
  "4ajWF6Y3wsxXUbvvaEu7ZcA2RosB1YfaXcqot8kguwJD": "Pool4",
  // Heisenburgirs' three devnet demo curves (#275): each the name its author's metadata gist gives it,
  // which Pipeline's validator refuses, as the titles of github.com/MetalLegBob/pipeline PRs 1 to 3 do.
  // gist.githubusercontent.com/Heisenburgirs/abdd105cb08d2c7e16ea10e30f24ac04/raw/gacha-curve.json; PR 1.
  "2TmcmquxnCB8AHoLmLJFYxZnVQdm9pREMEsmHqByQq7G": "Gacha curve",
  // gist.githubusercontent.com/Heisenburgirs/5c57a87a38e9839d0158b7b5ac40e9cd/raw/launch-curve.json; PR 2.
  "4scUVyL9JbLjvkppBk8PYNGRPMCQfp7ppdBFkthDYPLA": "Launch curve",
  // gist.githubusercontent.com/Heisenburgirs/c64e1f6a438ff0214816837b34fb4916/raw/perp-curve.json; PR 3.
  "4LHmX6x7xgB2eNeuRsuF3U3huhFoyfYeddRLzsBwzvPc": "Perp-backed curve",
};

/** The name Aviary lists a strategy under while its metadata gives none, or null (PIPESCOPE-208). */
export const aviaryStrategyName = (program: string): string | null => (Object.hasOwn(AVIARY_STRATEGY_NAMES, program) ? AVIARY_STRATEGY_NAMES[program]! : null);

/** How far back a market's volume and trade count reach (docs/spec/pipescope-screens.md, Feed). */
export const VOLUME_WINDOW_SECONDS = 24 * 60 * 60;

/**
 * The orders the feed's markets can be sorted in (#262), each by its own figure, in either `order`:
 * when a market was created (the default, newest first), the SOL it holds and the SOL its trades moved
 * in the last 24 hours (both on its SOL side, as the filters measure them), and Canary's ordinary
 * return. Markets with no figure to sort by come last in either order, and ties go newest first.
 */
export const MARKET_SORTS = ["created", "liquidity", "volume", "canary"] as const;
export type MarketSort = (typeof MARKET_SORTS)[number];
export const DEFAULT_MARKET_SORT = { sort: "created", order: "desc" } as const satisfies { sort: MarketSort; order: "asc" | "desc" };

/**
 * Curve launches (#274; docs/spec/pipescope-launches.md): the stages the feed's launch filter keeps, in
 * the order its menu lists them (`PIPESCOPE-234`), and how far a curve must have gone towards what
 * completes it, in parts per million, to count as near graduation (`PIPESCOPE-235`): 80%, and every curve
 * that has reached its threshold and waits to graduate.
 */
export const LAUNCH_FILTERS = ["near", "graduated", "refunding"] as const;
export type LaunchFilter = (typeof LAUNCH_FILTERS)[number];
export const LAUNCHES = { nearGraduationPpm: 800_000 } as const;

/**
 * A market's last 24 hours of price, for the feed's sparkline and change (#262): the price at the
 * close of each of `hours` candles of `candleSeconds` (the chart's own candles), the last of them the
 * one under way, each written to `significantDigits`, as is the change in percent.
 */
export const PRICE_24H = { candleSeconds: 60 * 60, hours: 24, significantDigits: 6 } as const;

/**
 * Paging of the read endpoints: how many rows a page holds when the caller names no limit, and the
 * most it may ask for. The pages ask for what the screens' config says (50 feed rows, 20 trades on a market
 * page, 40 swaps on a wallet page).
 */
export const PAGE_LIMITS = {
  markets: { default: 50, max: 200 },
  trades: { default: 40, max: 1000 },
  /** The newest candles of one length a chart is given, and the most asked for at once (PIPESCOPE-107). */
  candles: { default: 1000, max: 5000 },
  /** Search results a group holds, the screens' 20 by default (PIPESCOPE-124). */
  search: { default: 20, max: 100 },
} as const;

/** The longest search the API takes, in characters: past any address or name it keeps (PIPESCOPE-124). */
export const SEARCH_QUERY_MAX = 100;

/** The longest note a "This is wrong" report may carry, in characters (PIPESCOPE-160). */
export const REPORT_NOTE_MAX = 600;

/** The most signers an instruction lists in `GET /v1/strategies/{program}/instructions`, most calls first; the answer counts them all. */
export const INSTRUCTION_SIGNERS_SHOWN = 100;

/** How stale a public cache may be (PIPESCOPE-32). */
export const PUBLIC_CACHE_MAX_AGE_SECONDS = 60;

/**
 * The period of every rate-limiting binding in `wrangler.jsonc`, where the limits themselves live
 * (PIPESCOPE-90): a refused request is told to wait this long. A test checks it equals each
 * binding's `simple.period`, so the two never disagree.
 */
export const RATE_LIMIT_PERIOD_SECONDS = 60;

/**
 * Each rate-limiting binding's limit per period, as the public API page states it (#276): reads,
 * quotes with prepares and trade signatures, "This is wrong" reports, and of the reads those that
 * Postgres answers for one reader alone, not from a shared answer (#304, ./rateLimits). The bindings in
 * `wrangler.jsonc` stay their one place (PIPESCOPE-90); a test keeps these equal to them.
 */
export const RATE_LIMITS = { reads: 300, trades: 60, reports: 10, databaseReads: 240 } as const;

/**
 * The public API page (#276; PIPESCOPE-254): the hosted devnet deployment's address, which the page
 * names as the base URL and its examples were recorded from (`pnpm --filter terminal-api
 * examples:record`), and the most items any list in a recorded example keeps.
 */
export const PUBLIC_API = { url: "https://terminal-api-devnet.rc-labs.workers.dev", exampleItems: 2 } as const;

/**
 * The network fee a review shows (#57): `getFeeForMessage` is asked this many times while it answers
 * null, which a load-balanced RPC does for a blockhash one of its nodes has not seen yet, this long
 * apart; when it never answers, the fee is Solana's base fee for each required signature.
 */
export const NETWORK_FEE_ASKS = 3;
export const NETWORK_FEE_PAUSE_MS = 400;
export const BASE_FEE_LAMPORTS_PER_SIGNATURE = 5_000n;

/** How long `/health` waits for the RPC and for the database before calling them unreachable. */
export const HEALTH_TIMEOUT_MS = 5 * SECOND;

/**
 * The keeper page (PIPESCOPE-104; docs/spec/keeper-runner.md, "How Aviary shows it"): the runner
 * looks stopped once its last heartbeat is older than its own SWEEP_INTERVAL, which the heartbeat
 * carries, and this much more; the page lists this many of the latest recorded jobs.
 */
export const KEEPER_STOPPED_GRACE_MS = 5 * MINUTE;
export const KEEPER_RECENT_JOBS = 20;
/** A product panel's due jobs (`GET /v1/markets/{market}/keeper`, #57) look back over this many of the runner's latest records on the market. */
export const KEEPER_MARKET_RECORDS = 200;

/**
 * The keeper runner's heartbeats (SUITE-57): one is kept only if its time is within this much of
 * the Worker's clock, so an old one cannot be replayed, and at most one of each kind of pass is
 * written to KV this often, however often the runner posts.
 */
export const KEEPER_HEARTBEAT_MAX_SKEW_MS = 2 * MINUTE;
export const KEEPER_HEARTBEAT_MIN_GAP_MS = 30 * SECOND;

/**
 * The checks shown apart from the others, in a part headed If an authority acts, below what Canary
 * measured of the market as it is (CANARY-72; docs/spec/pipescope-canary-acting.md, How the result is
 * shown): each acts as an authority before trading again, so it says what happens if a power is used.
 * Neither counts in the Canary card's tally, marks or headline, in the feed's rows, or in the trade
 * box's notice; the pages list them in this order.
 */
export const IF_AUTHORITY_ACTS: readonly string[] = ["authority_acts", "token_authorities"];

/**
 * Canary's runs (docs/spec/pipescope-architecture.md, "Canary runner"; docs/spec/pipescope-canary.md,
 * When Canary runs, the one place the schedule is stated; CANARY-22, CANARY-23). The checks' own
 * policy values are in `crates/canary/src/config.rs` (CANARY-28), the snapshot rounds among them
 * (CANARY-25), which the binary counts.
 */
export const CANARY = {
  /** A market created or registered is run at once, and again this long after it was found (CANARY-22). */
  marketCreatedDelaysMs: [0, 10 * MINUTE, HOUR, DAY],
  /**
   * The one container: asleep this long after its last run, answering on this port; a run waits at
   * most `queueWaitMs` for its turn and is given `answerTimeoutMs`; after a start, the binary is
   * asked for `/health` every `readyEveryMs`, `readyAttempts` times, before a run is posted.
   */
  container: { sleepAfter: "2m", port: 8080, queueWaitMs: 3 * MINUTE, answerTimeoutMs: 4 * MINUTE, readyEveryMs: 250, readyAttempts: 40 },
  /**
   * No snapshot round of a market starts once its rounds have taken this long, so the worst round
   * (a wait for the container's turn and its answer, 7 minutes) still ends within a Durable Object
   * alarm's 15 minutes; the market is tried again on a later alarm.
   */
  marketBudgetMs: 6 * MINUTE,
  /**
   * A market whose snapshot or run failed (the RPC, or the container restarting) is tried again on
   * the run's alarm, after waits doubling from the first to the longest, up to this many attempts in
   * all; then Aviary records that it could not run it and the run goes on.
   */
  retry: { attempts: 6, firstDelayMs: 30 * SECOND, maxDelayMs: 10 * MINUTE },
  /**
   * How many times a run waits for the ProgramData watch to record a newer version, when the chain's
   * strategy executable is no longer the version's, before giving up on the market, 1 minute apart.
   */
  versionWaits: { attempts: 5, delayMs: MINUTE },
  /**
   * The most snapshot rounds a market may take before Aviary calls the binary broken: the binary
   * answers with results by CANARY-25's last round (4), so this only guards against a broken one.
   */
  roundsGuard: 8,
  /**
   * An account the binary asks only to size (CANARY-81; #421) is read with a `dataSlice` of this many
   * bytes, so one no larger comes whole in the same call and a small transfer-hook account costs no
   * extra round, while a larger one is read for its size alone and downloaded only if the binary then
   * asks for it. How a run reads, not what it finds: the binary decides what it loads from the sizes.
   */
  sizedWholeMaxBytes: 10 * 1024,
  /**
   * How long a market's run waits for the indexer to read the strategy program's calls up to the
   * snapshot's slot (#236): past it, or when the read fails, `custom_instructions` names the
   * instructions and says their calls are not counted, and the run goes on (CANARY-50).
   */
  callsReadMs: MINUTE,
  /** How long a new market's runs wait for the watch to record its strategy's version before Canary passes them by. */
  versionWaitMs: 30 * MINUTE,
  /** An operator's re-run (`pnpm canary:rerun`) is taken only if its time is within this much of the Worker's clock, so an old one cannot be replayed. */
  rerunMaxSkewMs: 2 * MINUTE,
} as const;

/**
 * A market's state read with named outside accounts at one slot, for the products' panels in Aviary
 * (PIPESCOPE-146; docs/spec/README.md, Our products live inside Aviary): the most accounts a read may
 * name besides the market's state, and the most bytes of one account's data it returns (a larger
 * account comes back with its size and no data), so the public read is no general RPC on Aviary's key.
 */
export const MARKET_READ = { maxAccounts: 8, maxAccountBytes: 64 * 1024 } as const;

/**
 * The most SOL, in lamports, a strategy's setup may take from the creator of a new market made in
 * Aviary's create form, which `create_market` carries as its `max_creator_lamports` (PIPESCOPE-144):
 * 0.1 SOL, the cap our own demos create markets with; what the setup takes is shown by the simulation.
 */
export const CREATE_MARKET_MAX_CREATOR_LAMPORTS = 100_000_000n;

/**
 * How many slots a transaction can still land in after it is built: a blockhash lasts 150 blocks, at most
 * one a slot. A tax market's change of rates due within it sets the trade box's minimum output from the
 * worse of the two quotes (docs/spec/tax-amm.md, "In Aviary"; ./trading/pendingRates).
 */
export const TRANSACTION_LIFETIME_SLOTS = 150;

/**
 * The lending AMM in Aviary (#88; docs/spec/lending-pool.md, "Aviary's panel" and "Creation
 * parameters"): the create form's defaults, the one place they are written (LENDING-104), an LP fee
 * of 30 bps (0.30%) and `lent_index` 1, since the form takes the other mint first and the lent mint
 * second, as the strategy's metadata `init` orders the market state's seeds; and how many of a
 * market's events one page of its history holds.
 */
export const LENDING_AMM = { create: { lpFeeBps: 30, lentIndex: 1 }, historyPage: 25 } as const;

/**
 * The containment hook in Aviary (#76; docs/spec/containment-hook.md, "In Aviary"): what the panel
 * calls weak terms, a goal or a deadline so small the containment means little (hardening finding
 * H049, which the hook leaves to Aviary rather than set a floor on chain). A goal under a tenth of
 * the home market's quote reserve (real and virtual), the value containment guards, costs an outsider
 * about that much tax to force the unlock; a deadline under a week after the binding frees the token
 * within days whatever happens. Both are defaults the owner and MetalLegBob may change. And how the
 * unlock's log is found, when only its log can say whether the goal or the deadline unlocked a token:
 * among the unlock PDA's transactions whose block time is within `windowSeconds` of the config's
 * `unlocked_at` (the block's own clock), paging back `pageSize` signatures at a time past any later
 * transaction that names the PDA, which anyone may send, for at most `pages` pages.
 */
export const CONTAINMENT = {
  weakTerms: { goalOfQuoteReserveBps: 1_000, deadlineMinSeconds: 7 * 24 * 60 * 60 },
  unlockSearch: { pageSize: 1_000, pages: 5, windowSeconds: 2 },
} as const;

/**
 * A strategy's daily volume for the create forms' earnings calculator (#306;
 * docs/spec/pipescope-screens.md, "What your settings earn"; PIPESCOPE-273): a market is live when it
 * traded in the quote mint asked for within the last `windowDays` days, and its day is its volume over
 * that window divided by the window's days; the calculator starts from the median day of the
 * strategy's live markets.
 */
export const STRATEGY_VOLUME = { windowDays: 7 } as const;

/**
 * Canary's organic trading facts (#307; docs/spec/pipescope-canary.md, Organic trading facts): counted by
 * the `organicTrading` job from the trades Aviary indexed, not run on a copy of the market, so their
 * values live here rather than in `crates/canary` (CANARY-60). Each share is in parts per million of the
 * window's volume, or of its trades for `freshWallets`.
 */
export const ORGANIC_TRADING = {
  /** The windows each fact is counted over (CANARY-61): the last 24 hours and the last 7 days. */
  windowSeconds: { day: 24 * 60 * 60, week: 7 * 24 * 60 * 60 },
  /** A trade with one of the same wallet's trades the other way in the same market this close, before or after, is in a round trip (CANARY-62). */
  roundTripSeconds: 10 * 60,
  /** A window with fewer trades than this is noted with its numbers, too few to read a pattern from (CANARY-64). */
  fewestTrades: 10,
  /** Each fact's warn (CANARY-64); anything else is a pass, and none is ever a fail. */
  warn: {
    /** Fewer distinct wallets than this. */
    walletsBelow: 5,
    /** The busiest wallet's share of the volume at or above this. */
    topWalletPpm: 500_000,
    /** The three busiest wallets' share of the volume at or above this. */
    topThreePpm: 800_000,
    /** The share of the volume in round trips at or above this. */
    roundTripPpm: 500_000,
    /** The share of the trades from fresh wallets at or above this. */
    freshTradesPpm: 800_000,
  },
} as const;
