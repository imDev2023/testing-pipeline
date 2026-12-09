// Shared answers (#283; docs/spec/pipescope-architecture.md, Data): the public answers every page reads
// (the home page's numbers, the first pages of markets and strategies, a market's and a strategy's
// summary) are kept and served to every reader, so Postgres is read at most once per period per answer
// however many visit, and a read Postgres cannot answer (a spent quota, an outage) serves the last good
// copy, marked stale with the time it was read, instead of a 500.
//
// Each answer is kept by its own `SharedAnswer` Durable Object (./sharedAnswerObject), named by the
// answer's canonical path, which reads it through this same app at most once per period, one read at a
// time, and keeps the copy in its storage; each Worker isolate holds what the objects answered in its
// own memory for up to `SHARED_ANSWERS.isolateSeconds`, so a burst reaches an object about once per
// isolate in that time, and a copy the indexer keeps reaches every reader within it.
// Nothing here imports `cloudflare:workers`, so the tests run it in Node.
import type { MiddlewareHandler } from "hono";
import { DEFAULT_MARKET_SORT, PAGE_LIMITS, SHARED_ANSWERS } from "./config";
import type { LiveEvent } from "./contract";
import { Market, type MarketsPage } from "./contract";
import { newestFirstCursor } from "./marketCursor";
import type { Bindings } from "./env";
import type { AppEnv } from "./index";

export type SharedKind = keyof typeof SHARED_ANSWERS.periodSeconds;

/**
 * A shared answer: its kind, which names its period, and its key, the canonical path its object is named by and
 * reads; and for a first page of markets shorter than the copy that serves it, the rows the reader asked for.
 */
export type AnswerKey = { kind: SharedKind; key: string; rows?: number };

/**
 * What a shared answer's object served: the answer's status and body; when the body was read from Postgres (null
 * for an answer that is not kept: a 404, a refusal, or a failure with no copy to fall back on); how it
 * was served (`read` from Postgres now, `kept` from a copy within its period, `stale` from the last good
 * copy because Postgres could not answer); and until when it may be served again without asking.
 */
export type Served = { status: number; body: string; readAt: number | null; served: "read" | "kept" | "stale"; until: number | null };

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** `/v1/markets` parameters that make a page other than a first page as the feed or a strategy's page reads it. */
const NOT_A_FIRST_PAGE = ["before", "min_sol_liquidity", "min_sol_volume_24h", "created_within", "hide", "launch"];

/**
 * The shared answer a GET asks for, or null for one that is read for each reader as before. Only the
 * parameters an answer depends on name it, so a parameter the API ignores never makes a second copy,
 * and the keys are bounded: the overview, the strategies, the feed's first page, a first page of each
 * strategy's markets, and each market and strategy (only an answer Postgres knows is kept).
 *
 * A first page of markets (newest first, no filter) of any size is served from the smallest copy that
 * holds it (#304): the page's own size as Aviary's pages read it, or the most a page holds, so a terminal
 * reading the list at a size of its own shares a copy too, and the keys stay two per list.
 */
export function sharedAnswerOf(url: URL): AnswerKey | null {
  const { pathname: path, searchParams: query } = url;
  if (path === "/v1/overview") return { kind: "overview", key: path };
  if (path === "/v1/strategies") return { kind: "strategies", key: path };
  if (path === "/v1/markets") {
    if (NOT_A_FIRST_PAGE.some((name) => query.has(name))) return null;
    if ((query.get("sort") ?? DEFAULT_MARKET_SORT.sort) !== DEFAULT_MARKET_SORT.sort) return null;
    if ((query.get("order") ?? DEFAULT_MARKET_SORT.order) !== DEFAULT_MARKET_SORT.order) return null;
    const rows = limitAsked(query.get("limit"));
    if (rows === null) return null;
    const strategy = query.get("strategy");
    if (strategy !== null && !ADDRESS.test(strategy)) return null;
    const own = strategy === null ? SHARED_ANSWERS.pageSizes.feed : SHARED_ANSWERS.pageSizes.strategy;
    const size = rows <= own ? own : PAGE_LIMITS.markets.max;
    const kind: SharedKind = strategy === null ? (size === own ? "feedPage" : "fullFeedPage") : size === own ? "strategyPage" : "fullStrategyPage";
    const key = `${path}?limit=${size}${strategy === null ? "" : `&strategy=${strategy}`}`;
    return rows === size ? { kind, key } : { kind, key, rows };
  }
  const market = /^\/v1\/markets\/([^/]+)$/.exec(path)?.[1];
  if (market !== undefined) return ADDRESS.test(market) ? { kind: "market", key: path } : null;
  const strategy = /^\/v1\/strategies\/([^/]+)$/.exec(path)?.[1];
  if (strategy !== undefined) return ADDRESS.test(strategy) ? { kind: "strategy", key: path } : null;
  return null;
}

/** The rows a page of markets asks for, read as the route reads `limit` (./feed's `limitOf`), or null for a limit it refuses. */
function limitAsked(raw: string | null): number | null {
  const rows = raw === null ? PAGE_LIMITS.markets.default : Number(raw);
  return Number.isInteger(rows) && rows >= 1 && rows <= PAGE_LIMITS.markets.max ? rows : null;
}

/**
 * The first `rows` of a kept first page of markets, as the route answers a page of that size: the same
 * counts, and the cursor of its last market as the route writes it for the newest first (./feed).
 */
export function firstRows(body: string, rows: number): string {
  const page = JSON.parse(body) as MarketsPage;
  if (page.markets.length <= rows) return body;
  const markets = page.markets.slice(0, rows);
  const last = markets.at(-1)!;
  return JSON.stringify({ ...page, markets, next: newestFirstCursor(new Date(last.created_at), last.address) });
}

/** A kept copy: the body as the API answered it, when it was read, and by which deployed version of the code. */
export type SharedCopy = { body: string; readAt: number; version: string };

/** Where an object keeps its copy: its Durable Object storage, or memory in the tests. */
export type CopyStore = { get(): Promise<SharedCopy | undefined>; put(copy: SharedCopy): Promise<void> };

/** The most a copy may hold to be kept in storage: a Durable Object's value and key together are at most 2 MB. */
const STORED_COPY_MAX = 1_900_000;

const SECOND = 1_000;

/**
 * How long a copy is served as fresh: its kind's period, or `unreadMarketSeconds` for a market with a mint
 * not read yet, whose page says to try again in a minute (#364).
 */
function periodOf(kind: SharedKind, body: string): number {
  if (kind === "market" && !mintsRead(JSON.parse(body) as Market)) return SHARED_ANSWERS.unreadMarketSeconds * SECOND;
  return SHARED_ANSWERS.periodSeconds[kind] * SECOND;
}

/** Whether every mint of a market was read: each has its trust flags (an unreadable one has `mint-unreadable`). */
const mintsRead = (market: Pick<Market, "mints">) => market.mints.every((m) => m.flags !== null);
const STALE_LIFETIME = SHARED_ANSWERS.staleLifetimeSeconds * SECOND;
const RETRY = SHARED_ANSWERS.retrySeconds * SECOND;

/**
 * One answer's object, in code the tests run directly: it serves the copy while it is within its period
 * and was read by this version, reads the answer again (once, however many ask meanwhile) when it is
 * not, and when that read fails serves the last good copy, of any version, marked stale, trying Postgres
 * again behind it once `retrySeconds` have passed.
 */
export class SharedAnswerCore {
  private copy: SharedCopy | undefined;
  private loaded = false;
  private reading: Promise<Served> | null = null;
  private failedAt: number | null = null;
  /** The period of the copy held, worked out once per copy (`periodOf`). */
  private period: { copy: SharedCopy; ms: number } | null = null;

  constructor(
    private readonly deps: {
      store: CopyStore;
      /** Reads the answer at `key` through the API, as a reader's request would. */
      read: (key: string) => Promise<{ status: number; body: string }>;
      /** The deployed version of the code: a copy another version read is never served as fresh. */
      version: string;
    },
  ) {}

  async serve(read: AnswerKey): Promise<Served> {
    const copy = await this.kept();
    const now = Date.now();
    if (copy && copy.version === this.deps.version && now - copy.readAt < this.periodFor(read.kind, copy)) {
      return { status: 200, body: copy.body, readAt: copy.readAt, served: "kept", until: copy.readAt + this.periodFor(read.kind, copy) };
    }
    if (copy && this.failedAt !== null && now - copy.readAt < STALE_LIFETIME) {
      // During an outage the last good copy is served at once, and Postgres is tried again behind it once
      // `retrySeconds` have passed, so no reader waits on a connection that hangs.
      if (now - this.failedAt >= RETRY) void this.refreshing(read);
      return this.stale(copy, this.failedAt);
    }
    return this.refreshing(read);
  }

  /** The read of the answer in flight, or a new one: one read at a time, however many ask. */
  private refreshing(read: AnswerKey): Promise<Served> {
    this.reading ??= this.refresh(read).finally(() => (this.reading = null));
    return this.reading;
  }

  private periodFor(kind: SharedKind, copy: SharedCopy): number {
    if (this.period?.copy !== copy) this.period = { copy, ms: periodOf(kind, copy.body) };
    return this.period.ms;
  }

  private async kept(): Promise<SharedCopy | undefined> {
    if (!this.loaded) {
      this.copy = await this.deps.store.get();
      this.loaded = true;
    }
    return this.copy;
  }

  private stale(copy: SharedCopy, failedAt: number): Served {
    return { status: 200, body: copy.body, readAt: copy.readAt, served: "stale", until: failedAt + RETRY };
  }

  private async refresh(read: AnswerKey): Promise<Served> {
    // A copy is as old as the read's start: a newer one the indexer keeps meanwhile is never overwritten by it.
    const started = Date.now();
    let answer: { status: number; body: string };
    try {
      answer = await this.deps.read(read.key);
    } catch (e) {
      console.error(`reading the shared answer ${read.key} failed`, e);
      answer = { status: 500, body: JSON.stringify({ error: "Something went wrong in Aviary's API. Try again in a moment." }) };
    }
    const now = Date.now();
    // Postgres answered, so the outage is over, whether this answer is kept or not.
    if (answer.status === 200) this.failedAt = null;
    if (answer.status === 200 && keepable(read.kind, answer.body)) {
      await this.keep(answer.body, started);
      const copy = this.copy!;
      return { status: 200, body: copy.body, readAt: copy.readAt, served: copy.readAt === started ? "read" : "kept", until: copy.readAt + this.periodFor(read.kind, copy) };
    }
    if (answer.status >= 500 && this.copy && now - this.copy.readAt < STALE_LIFETIME) {
      // The next try is `retrySeconds` after this one began, however long it took to fail.
      this.failedAt = started;
      return this.stale(this.copy, started);
    }
    return { ...answer, readAt: null, served: "read", until: null };
  }

  /** Keeps `body` as the answer read at `readAt`: a read of its own, or one the indexer made for a live room (./indexer). */
  async keep(body: string, readAt = Date.now()): Promise<void> {
    await this.kept();
    if (this.copy && this.copy.readAt > readAt) return;
    this.copy = { body, readAt, version: this.deps.version };
    if (body.length <= STORED_COPY_MAX) await this.deps.store.put(this.copy);
    else console.warn(`a shared answer of ${body.length} characters is kept in memory only, past what a Durable Object stores`);
  }
}

/**
 * Whether an answer is kept: every answer Postgres knows, but not a strategy's first page with no market
 * (an address that is no strategy answers an empty page), so the copies kept stay bounded.
 */
function keepable(kind: SharedKind, body: string): boolean {
  if (kind !== "strategyPage" && kind !== "fullStrategyPage") return true;
  return (JSON.parse(body) as { total: number }).total > 0;
}

/**
 * Reads the answer at `key` through `app`, as the object does: the env marks the request as the
 * object's own, so it is neither shared again nor counted against a reader's limit, and the database
 * client its handler opened is closed before the answer is returned.
 */
export async function readInside(
  app: { request: (path: string, init: RequestInit, env: Bindings, ctx: ExecutionContext) => Response | Promise<Response> },
  env: Bindings,
  key: string,
): Promise<{ status: number; body: string }> {
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p), passThroughOnException: () => {}, props: {} } as unknown as ExecutionContext;
  const inner: Bindings = Object.assign(Object.create(env) as Bindings, { SHARED_ANSWER_INNER: "1" });
  const response = await app.request(key, {}, inner, ctx);
  const body = await response.text();
  await Promise.allSettled(pending);
  return { status: response.status, body };
}

/** What each isolate keeps of the objects' answers, per namespace (each test's bindings have their own), until each is due again. */
const isolate = new WeakMap<object, Map<string, Served>>();

async function serveShared(namespace: NonNullable<Bindings["SHARED_ANSWERS"]>, read: AnswerKey): Promise<Served> {
  let kept = isolate.get(namespace);
  if (!kept) isolate.set(namespace, (kept = new Map()));
  const now = Date.now();
  const held = kept.get(read.key);
  if (held && held.until !== null && now < held.until) return held.served === "read" ? { ...held, served: "kept" } : held;
  const answer = await namespace.get(namespace.idFromName(read.key)).serve(read);
  kept.delete(read.key);
  // Every reader is served within an isolate's hold of the object's copy, so a copy the indexer keeps reaches them all in it.
  if (answer.until !== null) answer.until = Math.min(answer.until, now + SHARED_ANSWERS.isolateSeconds * SECOND);
  if (answer.until !== null && answer.until > now) {
    kept.set(read.key, answer);
    if (kept.size > SHARED_ANSWERS.isolateEntries) kept.delete(kept.keys().next().value!);
  }
  return answer;
}

/**
 * Keeps each market view the indexer read for a live room (./indexer's publish) as that market's shared
 * copy, as `GET /v1/markets/{market}` answers it: a market a page watches is read again as it trades
 * anyway, so its copy stays fresh for nothing more from Postgres.
 */
export async function keepMarketViews(namespace: NonNullable<Bindings["SHARED_ANSWERS"]>, events: Map<string, LiveEvent[]>): Promise<void> {
  const views = new Map<string, string>();
  for (const batch of events.values()) for (const e of batch) if (e.type === "market") views.set(e.market.address, JSON.stringify(Market.parse(e.market)));
  const readAt = Date.now();
  await Promise.all(
    [...views].map(([address, body]) => {
      const key = `/v1/markets/${address}`;
      return namespace.get(namespace.idFromName(key)).keep(body, readAt);
    }),
  );
}

/** The body as served: a stale copy says so, with the time it was read, as `stale.read_at` (every shared answer is a JSON object). */
export function servedBody(answer: Served): string {
  if (answer.served !== "stale" || answer.readAt === null) return answer.body;
  const stale = JSON.stringify({ stale: { read_at: new Date(answer.readAt).toISOString() } });
  return answer.body === "{}" ? stale : `${stale.slice(0, -1)},${answer.body.slice(1)}`;
}

/**
 * Serves each shared answer from its kept copy (x-aviary-shared says how it was served); any other
 * request, and the objects' own reads, go on to their routes. Only the unit tests' bindings leave
 * `SHARED_ANSWERS` out; wrangler.jsonc declares it in every environment (test/wrangler-devnet.test.ts).
 */
export const shareAnswers: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.env.SHARED_ANSWER_INNER || !c.env.SHARED_ANSWERS || (c.req.method !== "GET" && c.req.method !== "HEAD")) return next();
  const read = sharedAnswerOf(new URL(c.req.url));
  if (!read) return next();
  let answer: Served;
  try {
    answer = await serveShared(c.env.SHARED_ANSWERS, read);
  } catch (e) {
    // An object that cannot be reached (reset by a deploy, overloaded) never takes a page down: the route reads Postgres itself.
    console.error(`the shared answer ${read.key} could not be reached; read for this request`, e);
    return next();
  }
  const fresh = answer.until !== null && answer.served !== "stale" ? Math.max(0, Math.floor((answer.until - Date.now()) / SECOND)) : 0;
  const served = read.rows !== undefined && answer.status === 200 ? { ...answer, body: firstRows(answer.body, read.rows) } : answer;
  return c.body(servedBody(served), answer.status as 200, {
    "content-type": "application/json",
    "x-aviary-shared": answer.served,
    "cache-control": fresh > 0 ? `public, max-age=${fresh}` : "no-store",
  });
};
