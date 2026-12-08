// The public API page's words (#276; docs/spec/pipescope-screens.md, "Public API page"; PIPESCOPE-253):
// what Aviary's API is and is not, its read limits, paging and shared answers, what Canary's fields
// mean, a few words for each read in the API's catalog (terminal-api's src/publicReads.ts) and each of
// its parameters, keyed by route so a read with no words, or words for a read that is gone, fails the
// type check; and why the other GET routes are left off. No figure is written here: each comes from
// terminal-api's config module, and test/api-page.test.tsx fails on a digit.
import { CANDLES, LAUNCH_FILTERS, MARKET_SORTS, PAGE_LIMITS, PUBLIC_API, RATE_LIMIT_PERIOD_SECONDS, RATE_LIMITS, SEARCH_QUERY_MAX, SHARED_ANSWERS, STRATEGY_VOLUME } from "terminal-api/config";
import type { OffPageReason, PUBLIC_READS, PublicReadPath, ReadGroup } from "terminal-api/public-reads";
import { BRAND } from "@/brand";
import { DECISION_REGISTER_URL } from "@/content/guide";
import { formatChoices, formatInteger, formatPer, formatPeriod } from "@/format";

const name = BRAND.name;

const period = formatPeriod;
const list = formatChoices;
/** The rate limits' period, as "a minute". */
const per = formatPer(RATE_LIMIT_PERIOD_SECONDS);
const limitWords = (rows: string, { default: fallback, max }: { default: number; max: number }) => `How many ${rows} a page holds: ${formatInteger(fallback)} unless you name one, at most ${formatInteger(max)}.`;

export const API_PAGE_TEXT = {
  title: `${name}'s API`,
  lead: `The reads ${name}'s own pages are built from, open to any terminal or tool built on Pipeline: every strategy and market Pipeline has, their trades and candles, and what Canary saw on each.`,
  /** The plain statements under the lead. */
  notes: [
    `Devnet only: every answer is about Pipeline on Solana's devnet, as ${name} is.`,
    "No key and no sign-up: any origin may read, from a browser or a server.",
    `No uptime promise: ${name} runs on free plans and may be slow, down or changed without notice, and the API is unstable until v1.`,
    `It is ${name}'s own index of Pipeline, read from devnet by ${name}'s indexer, and not Pipeline's hosted API: Pipeline's router and SDK are the source of truth, and an answer here can trail them.`,
  ],
  contentsLabel: "On this page",
  base: {
    heading: "Base URL",
    before: "Every path below is read from the hosted devnet deployment at",
    after: `Every answer is JSON, but a token image's: token amounts are strings of whole numbers in the mint's smallest units, so no amount loses digits, and times are ISO 8601 in UTC. An error is JSON too, with a sentence in \`error\`: a 400 says what a parameter takes, a 404 that ${name} knows no market or strategy at that address.`,
  },
  limits: {
    heading: "Read limits",
    lines: [
      `Each address may make ${formatInteger(RATE_LIMITS.reads)} reads ${per}. Every GET counts, an unknown path's too.`,
      `Of those, at most ${formatInteger(RATE_LIMITS.databaseReads)} ${per} may be reads ${name}'s database answers for you alone: every read on this page but token images and the shared answers below, which are served from a kept copy and so count only against the reads' own limit. To follow a list, ask for a shared answer again rather than a sorted, filtered or later page: shared answers count only once against the database however often anyone asks.`,
      `Quotes, transaction builds and trade signatures, which ${name}'s trade box makes and this page leaves off, have ${formatInteger(RATE_LIMITS.trades)} ${per} of their own.`,
      `Past a limit the answer is a 429 with \`Retry-After: ${RATE_LIMIT_PERIOD_SECONDS}\` and an \`error\` saying how long to wait: wait that long, then ask again.`,
      `These limits keep ${name} inside the free allowances of the plans it runs on, which every reader shares, so they are not raised for one reader.`,
    ],
  },
  paging: {
    heading: "Paging",
    lines: [
      "Markets and trades come in pages, newest first unless you sort markets otherwise. A page ends with `next`: pass it as `before` to read the page after it; on the last page `next` is null. Newest first, a page never repeats or skips a row when new ones arrive; sorted by another figure, a market whose figure moves past the page's last between two reads can appear twice or not at all.",
      "`limit` names how many rows a page holds, up to the most each list serves:",
    ],
    columns: { list: "List", fallback: "Rows unless named", max: "At most" },
    rows: [
      { list: "Markets", ...PAGE_LIMITS.markets },
      { list: "Trades", ...PAGE_LIMITS.trades },
      { list: "Candles", ...PAGE_LIMITS.candles },
      { list: "Search results, in each group", ...PAGE_LIMITS.search },
    ].map(({ list: what, default: fallback, max }) => ({ list: what, fallback: formatInteger(fallback), max: formatInteger(max) })),
  },
  fresh: {
    heading: "Shared and stale answers",
    lines: [
      `The busiest answers are kept as one copy that every reader is served, so a crowd costs ${name}'s database one read: the overview for up to ${period(SHARED_ANSWERS.periodSeconds.overview)}, the list of strategies for up to ${period(SHARED_ANSWERS.periodSeconds.strategies)}, a strategy for up to ${period(SHARED_ANSWERS.periodSeconds.strategy)}, and a market for up to ${period(SHARED_ANSWERS.periodSeconds.market)}, though a market that trades while someone watches it is kept fresh.`,
      `First pages of markets with no filter are shared at any size: the first page of markets, newest first, for up to ${period(SHARED_ANSWERS.periodSeconds.feedPage)} when it holds up to ${formatInteger(SHARED_ANSWERS.pageSizes.feed)} rows and up to ${period(SHARED_ANSWERS.periodSeconds.fullFeedPage)} when longer; a strategy's first page of markets, newest first, for up to ${period(SHARED_ANSWERS.periodSeconds.strategyPage)} when it holds up to ${formatInteger(SHARED_ANSWERS.pageSizes.strategy)} rows and up to ${period(SHARED_ANSWERS.periodSeconds.fullStrategyPage)} when longer. A later page, or one sorted or filtered, is read for each reader.`,
      `When ${name} cannot read its database, those answers are served from the last good copy, marked \`stale\` with \`read_at\`, when it was read; any other read fails until the database answers again.`,
    ],
  },
  canary: {
    heading: "What Canary's fields mean",
    lines: [
      `Canary is ${name}'s own safety check: it trades a private copy of each market, as a trader would, and records what each of its checks saw, on the strategy version that was current. Canary detects; it never scores. No field adds its results up into a grade, and nothing it records proves a strategy safe.`,
    ],
    fields: [
      { field: "outcome", means: "One check's result on one market: pass, warn, fail, not run or noted. A fail is kept for what an ordinary trade meets right now; anything that needs another time, a larger size or an authority choosing to act is at most a warn; not run carries its reason; noted is a fact Canary reads and does not judge." },
      { field: "reason, about, name", means: "The sentence the check wrote for its outcome, what the check does, and its plain name, as the pages show them." },
      { field: "lead", means: "The one result a list row shows for a market, chosen in the checks' fixed order: a single result, never a count." },
      { field: "ordinary.return_ppm", means: "What came back when Canary bought its reference amount, in `amount_words`, and sold it straight back, in millionths of what it paid." },
      { field: "stranded", means: "Set when the strategy's current version cannot read the market, as after an upgrade that left it behind, with the refusal Canary met." },
      { field: "refuses", means: "Set when the market refuses every trade by its own rules, with the refusal." },
      { field: "refusals", means: "Each step Canary saw refused: who refused it, the program, the error's name, number and message, and the raw error." },
      { field: "version, upgrade", means: "The strategy version the results are for, by the slot it was deployed in; `upgrade` is set when the strategy was upgraded and Canary has no result on its new version yet." },
      { field: "checks[].outcomes, warn, fail", means: "On a version's roll-up, how many of its markets got each outcome of one check, and which markets warn or fail: a count for one check, never a score of the strategy." },
    ],
  },
  reads: {
    heading: "The reads",
    groups: {
      pipeline: "Pipeline as a whole",
      strategies: "Strategies",
      markets: "Markets",
      canary: "Canary",
      traders: "Traders",
      images: "Token images",
    } satisfies Record<ReadGroup, string>,
    pathValue: "In the path",
    queryValue: "Query",
    queryRequired: "Query, required",
    columns: { name: "Parameter", where: "Where", what: "What it takes" },
    example: "Example request",
    answer: "Example answer",
    trimmed: (items: number) => `Recorded from the hosted deployment, every list cut to its first ${items}.`,
    image: (contentType: string, bytes: number) => `The image itself, as ${name} keeps it: ${contentType}, ${formatInteger(bytes)} bytes.`,
    copy: "Copy",
    copied: "Copied",
    copyFailed: "Could not copy",
    scrollLabel: (path: string) => `Example answer of ${path}`,
  },
  offPage: {
    heading: "Not on this page",
    lead: `The API answers a few more GET routes, each made for one of ${name}'s own pages and changed with it, so they are left off this page. Every POST, which builds or sends a transaction or reports a fault, is left off too: nothing here signs, sends or holds a key.`,
    reasons: {
      panel: `One product's panel on ${name}'s market page, shaped for that panel; most read the chain at the moment through ${name}'s RPC.`,
      chain: `A read of the chain at the moment, made through ${name}'s own RPC for its trade box, wallet page and create form; a terminal reads the chain through its own.`,
      running: `${name}'s own running: its health, its indexer, its keeper, its fee and Canary's next runs.`,
      live: `A live room, the WebSocket that pushes new trades to ${name}'s open pages.`,
    } satisfies Record<OffPageReason, string>,
  },
  /** The decisions the page rests on, each a default MetalLegBob may change, with its heading's anchor in the decision register. */
  decisions: {
    before: "This page rests on ",
    after: ", each a default MetalLegBob may change like any other.",
    ids: [
      { id: "PIPESCOPE-253", anchor: "pipescope-253-which-reads-the-public-api-page-documents" },
      { id: "PIPESCOPE-254", anchor: "pipescope-254-how-the-public-api-page-cannot-drift-from-the-code" },
      { id: "PIPESCOPE-255", anchor: "pipescope-255-where-the-public-api-page-lives" },
      { id: "PIPESCOPE-32", anchor: "pipescope-32-public-api" },
      { id: "PIPESCOPE-90", anchor: "pipescope-90-public-api-rate-limits" },
      { id: "PIPESCOPE-105", anchor: "pipescope-105-how-the-api-pages-its-lists" },
      { id: "PIPESCOPE-248", anchor: "pipescope-248-which-answers-are-shared-and-for-how-long" },
      { id: "PIPESCOPE-270", anchor: "pipescope-270-a-first-page-of-markets-at-any-size" },
      { id: "PIPESCOPE-271", anchor: "pipescope-271-a-tighter-limit-on-reads-no-shared-answer-serves" },
      { id: "PIPESCOPE-250", anchor: "pipescope-250-pages-from-the-last-good-copy-when-postgres-cannot-answer" },
      { id: "PIPESCOPE-66", anchor: "pipescope-66-screens-canary-outcomes-without-colour" },
      { id: "PIPESCOPE-71", anchor: "pipescope-71-screens-what-a-row-says-about-canary" },
    ].map(({ id, anchor }) => ({ id, href: `${DECISION_REGISTER_URL}#${anchor}` })),
  },
  publicApiUrl: PUBLIC_API.url,
};

type Read = (typeof PUBLIC_READS)[number];
/** The names of the values in a route's path, `:market` and the like. */
type PathValues<P extends string> = P extends `${string}:${infer N}/${infer Rest}` ? N | PathValues<`/${Rest}`> : P extends `${string}:${infer N}` ? N : never;
/** Every parameter a read takes: the values in its path and its query parameters. */
type ParamsOf<P extends PublicReadPath> = PathValues<P> | Extract<Read, { path: P }>["query"][number];
export type ReadWords = { [P in PublicReadPath]: { what: string; params: Record<ParamsOf<P>, string> } };

const ADDRESS = (what: string) => `The ${what}'s address, in base58.`;
const MARKET = ADDRESS("market");
const PROGRAM = ADDRESS("strategy's program");
const TRADES = {
  limit: limitWords("trades", PAGE_LIMITS.trades),
  before: "A page's `next`, as it came, for the page after it.",
  after: "A trade's slot, place in its block and event index, as `slot_block_event`, for only the trades newer than it: what a reader who lost its connection missed.",
};

export const READ_WORDS: ReadWords = {
  "/v1/overview": { what: `Pipeline's live numbers, as ${name}'s home page shows them: how many markets and strategies it has, the SOL its markets moved in the last day and in how many trades, and how many markets Canary has results for, counted by what each one's lead result found.`, params: {} },
  "/v1/router": { what: "Every version of Pipeline's router program that the indexer has seen, newest first, each with the slot it was deployed in, its code's SHA-256 and whether it was flagged.", params: {} },
  "/v1/search": {
    what: "Strategies, markets and mints whose name, symbol or address matches, each group counted in full.",
    params: { q: `What to search for: a name, a symbol, or the start or end of an address, up to ${SEARCH_QUERY_MAX} characters.`, limit: limitWords("results of each group", PAGE_LIMITS.search) },
  },
  "/v1/strategies": { what: "Every strategy registered with Pipeline, newest first, with its metadata, its program's trust flags and who can upgrade it, how many markets it has, and what Canary saw on its current version.", params: {} },
  "/v1/strategies/:program": { what: "One strategy, as the list gives it, with what each of its trust flags means.", params: { program: PROGRAM } },
  "/v1/strategies/:program/versions": { what: "Every version of the strategy's program the indexer has seen, newest first: the slot it was deployed in, its code's SHA-256, the deploy transaction and whether it is current.", params: { program: PROGRAM } },
  "/v1/strategies/:program/instructions": { what: "The instructions of the strategy's current version, as its program names them, with who has called each and how often.", params: { program: PROGRAM } },
  "/v1/strategies/:program/forms": { what: `The forms ${name} reads from the strategy's metadata: creating a market, and each of its own actions, with every argument and account they take.`, params: { program: PROGRAM } },
  "/v1/strategies/:program/explanation": { what: `The plain explanation of the strategy that an AI wrote from its facts and the owner approved, with the evidence for each sentence; null until one is approved.`, params: { program: PROGRAM } },
  "/v1/strategies/:program/volume": {
    what: `The strategy's usual day of trading in one quote mint, where ${name}'s create forms start their earnings estimate: how many of its markets traded in that mint in the last ${STRATEGY_VOLUME.windowDays} days, and the median of their days, each market's volume over that window divided by its days, counted as the feed counts volume (what reached a market on buys and what it paid out on sales, after fees and taxes), in the mint's smallest units; null when none traded.`,
    params: { program: PROGRAM, quote: "The mint the volume is counted in, by address: wrapped SOL unless named." },
  },
  "/v1/markets": {
    what: "Every market created through Pipeline, a page at a time, with its mints, what it holds, its last day of price and volume, and what Canary saw on it; with the total, how many match the filters and which trust flags the markets carry.",
    params: {
      limit: limitWords("markets", PAGE_LIMITS.markets),
      before: "A page's `next`, as it came, for the page after it.",
      strategy: "A strategy's program address: only that strategy's markets.",
      sort: `What the markets are in order of: ${list(MARKET_SORTS)}, when it was created unless named.`,
      order: "desc or asc: newest or largest first unless named.",
      min_sol_liquidity: "The least SOL a market must hold, in lamports.",
      min_sol_volume_24h: "The least SOL a market's trades must have moved in the last day, in lamports.",
      created_within: "Only markets created at most this many seconds ago.",
      hide: "Pipeline's trust flags to leave out, separated by commas: a market that carries any of them is left out.",
      launch: `Only curve launches at one stage: ${list(LAUNCH_FILTERS)}.`,
    },
  },
  "/v1/markets/:market": { what: "One market, as the list gives it.", params: { market: MARKET } },
  "/v1/markets/:market/facts": { what: "Everything the indexer read about a market: the market, its strategy with its trust flags, and each of its mints with its authorities, extensions and supply.", params: { market: MARKET } },
  "/v1/markets/:market/trades": { what: "The market's trades through Pipeline, newest first, each with who traded, what went in and came out, every fee and the price.", params: { market: MARKET, ...TRADES } },
  "/v1/markets/:market/candles": {
    what: "The market's price candles of one length, oldest first, priced in the quote mint, with each candle's volume and trade count.",
    params: {
      market: MARKET,
      interval: `The candles' length: ${list(CANDLES.map((c) => c.interval))}.`,
      limit: limitWords("candles, the newest,", PAGE_LIMITS.candles),
      from: "Only candles that start at or after this time, in Unix seconds.",
      base: "With `quote`, two of the market's mints to price one in the other; the market's own pair unless named.",
      quote: "With `base`, the mint the price is written in.",
    },
  },
  "/v1/markets/:market/launch": { what: "A curve launch's progress, read from its market's state: its stage, what it has raised towards what completes it, and its refund when it failed.", params: { market: MARKET } },
  "/v1/markets/:market/canary": {
    what: "The market's latest result of each Canary check on its strategy's current version, in the checks' fixed order, with what its list row says and the sentences of any trade Canary could not sell back.",
    params: { market: MARKET, version: "A version's deploy slot, from the strategy's versions: that version's results instead of the current one's." },
  },
  "/v1/strategies/:program/versions/:slot/canary": {
    what: "One strategy version's roll-up of its markets' latest results: for each check, how many markets got each outcome and which warn or fail, and Canary's newest run on it.",
    params: { program: PROGRAM, slot: "The version's deploy slot, from the strategy's versions." },
  },
  "/v1/traders/:trader/trades": { what: "A wallet's trades through Pipeline, newest first, with every mint they trade named.", params: { trader: ADDRESS("wallet"), ...TRADES } },
  "/images/:hash": { what: `A token's image as ${name} keeps it, by the hash an answer names in a token's \`image\`.`, params: { hash: "The image's SHA-256, in hex, from a token's `image`." } },
};
