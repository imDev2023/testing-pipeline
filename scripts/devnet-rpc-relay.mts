// The local devnet RPC relay (#354): public devnet answers 403 to every request carrying `CF-Worker`,
// which workerd adds to each fetch a Worker makes, so `wrangler dev` cannot reach it directly. The relay
// listens on this machine and passes each JSON-RPC request, and each WebSocket, on to the upstream
// (public devnet by default) with every `cf-*` header dropped and nothing else changed, spaced to stay
// under the upstream's per-IP limits. Never deployed; one per machine, shared by every session.
//
//   node scripts/devnet-rpc-relay.mts            # on 127.0.0.1:8799, or DEVNET_RELAY_PORT
//   RPC_URL=http://127.0.0.1:8799 ...            # what the local API, wrangler dev and the e2e suite read
//
// docs/toolchain.md, "The local devnet RPC relay", says when to use it.
import { createServer, request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "node:http";
import { request as httpsRequest } from "node:https";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { fileURLToPath } from "node:url";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { brotliDecompressSync, gunzipSync, inflateSync, zstdDecompressSync } from "node:zlib";

export type RelayLimits = {
  windowMs: number;
  perWindow: number;
  perMethod: number;
  maxInFlight: number;
  maxWebSockets: number;
  retryAfterDefaultMs: number;
};

/**
 * The relay's policy values, in this one place (PIPESCOPE-290 to PIPESCOPE-293 in docs/decisions.md).
 * The limits stay under public devnet's published per-IP limits (100 requests and 40 of one method per
 * 10 s, 40 connections); its answers name lower limits for some methods, which the relay keeps to too.
 */
export const RELAY = {
  /** The fixed port every session shares; DEVNET_RELAY_PORT overrides it. Outside 88xx, 89xx and 3xxx, which the local runs use. */
  port: 8799,
  /** Where requests go; DEVNET_RELAY_UPSTREAM overrides it. Never a URL that carries a key. */
  upstream: "https://api.devnet.solana.com",
  limits: {
    windowMs: 10_000,
    perWindow: 90,
    perMethod: 36,
    /** HTTP requests in flight at once; with the WebSockets, under the upstream's 40 connections. */
    maxInFlight: 24,
    maxWebSockets: 12,
    /** The pause after a 429 that names no Retry-After. */
    retryAfterDefaultMs: 10_000,
  } satisfies RelayLimits,
  /** The largest request body passed on: far past any JSON-RPC request (a transaction is at most 1,232 bytes). */
  maxBodyBytes: 1024 * 1024,
  /**
   * Answers that never change, kept on disk and shared by every session, so a fresh database's backfill
   * reads the router's history from devnet once per machine rather than once per run: public devnet
   * serves getTransaction and getBlock at 10 and 6 a window. DEVNET_RELAY_CACHE names another file, or
   * `off`.
   */
  cache: {
    methods: ["getTransaction", "getBlock"],
    file: join(homedir(), ".cache", "testing-pipeline", "devnet-rpc-relay", "answers.jsonl"),
    /** Past this much, nothing more is kept until the file is moved aside. */
    maxBytes: 512 * 1024 * 1024,
    /** How often answers waiting to be kept are checked against the finalized slot (one getSlot through the relay). */
    finalityCheckMs: 15_000,
  },
};

export type Relay = { url: string; port: number; close(): Promise<void> };

export type RelayOptions = {
  port: number;
  upstream: string;
  limits?: Partial<RelayLimits>;
  /** The file that keeps answers that never change (see AnswerCache), or null for none; RELAY.cache.file when left out. */
  cacheFile?: string | null;
  /** RELAY.cache.finalityCheckMs, unless a test needs it quicker. */
  finalityCheckMs?: number;
  log?: (line: string) => void;
  host?: string;
};

/** The request headers passed on: all but workerd's `cf-*` ones, with the upstream's host. */
export function forwardedHeaders(headers: IncomingHttpHeaders, upstreamHost: string): IncomingHttpHeaders {
  const kept = Object.fromEntries(Object.entries(headers).filter(([name]) => !name.toLowerCase().startsWith("cf-")));
  return { ...kept, host: upstreamHost };
}

/** An answer's headers as written on the wire, one `name: value` line each, from its raw list. */
function rawHeaders(answer: IncomingMessage): string {
  let lines = "";
  for (let i = 0; i < answer.rawHeaders.length; i += 2) lines += `${answer.rawHeaders[i]}: ${answer.rawHeaders[i + 1]}\r\n`;
  return lines;
}

/** What the relay waits to send: its calls, counted against the limits, and how to send it once they allow. */
type Job = { calls: string[]; kind: "http" | "socket"; send: (release: () => void) => void; refuse: (reason: string) => void; gone: boolean };

/**
 * Keeps what is sent under the limits: each call is logged with its time, and a job goes when the last
 * `windowMs` holds room for all its calls, in total and per method, and a connection is free. Jobs go in
 * the order they came, except that one held only by its own method's limit lets later ones pass it.
 */
export class Spacer {
  private readonly log: { at: number; method: string }[] = [];
  private readonly queue: Job[] = [];
  private readonly busy = { http: 0, socket: 0 };
  private pausedUntil = 0;
  /** Methods held by their own limit, until when. */
  private readonly methodPausedUntil = new Map<string, number>();
  /** Each method's limit as the upstream names it, where lower than perMethod. */
  private readonly methodLimits = new Map<string, number>();
  private timer: NodeJS.Timeout | undefined;

  private readonly limits: RelayLimits;
  private readonly now: () => number;

  constructor(limits: RelayLimits, now: () => number = Date.now) {
    this.limits = limits;
    this.now = now;
  }

  /** Why a job of these calls could never go, as the limits stand now, or null. */
  refusal(calls: string[]): string | null {
    if (calls.length > this.limits.perWindow) return `a batch of ${calls.length} calls is more than the ${this.limits.perWindow} a window the relay sends`;
    for (const [method, n] of counts(calls)) {
      if (n > this.limitOf(method)) return `a batch with ${n} calls of ${method} is more than the ${this.limitOf(method)} a window the relay sends; send fewer at once`;
    }
    return null;
  }

  /** Queues a job; `send` runs once it may go, and calls `release` when its connection is free again. */
  add(job: Job, front = false): void {
    if (front) this.queue.unshift(job);
    else this.queue.push(job);
    this.pump();
  }

  /** Holds every job until `ms` from now: the upstream asked for a pause (HTTP 429). */
  pause(ms: number): void {
    this.pausedUntil = Math.max(this.pausedUntil, this.now() + ms);
    this.pump();
  }

  /** Holds one method's jobs until `ms` from now: the upstream refused it for its own limit. */
  pauseMethod(method: string, ms: number): void {
    this.methodPausedUntil.set(method, Math.max(this.methodPausedUntil.get(method) ?? 0, this.now() + ms));
    this.pump();
  }

  /** The upstream named this method's limit a window: kept to from now on, when lower than perMethod. */
  learnLimit(method: string, limit: number): void {
    if (Number.isInteger(limit) && limit > 0 && limit < this.limits.perMethod) this.methodLimits.set(method, limit);
    else this.methodLimits.delete(method);
  }

  private limitOf(method: string): number {
    return this.methodLimits.get(method) ?? this.limits.perMethod;
  }

  get status() {
    const now = this.now();
    const held = Object.fromEntries([...this.methodPausedUntil].filter(([, until]) => until > now).map(([m, until]) => [m, until - now]));
    return {
      queued: this.queue.length,
      inFlight: this.busy.http,
      sockets: this.busy.socket,
      sentInWindow: this.log.length,
      pausedForMs: Math.max(0, this.pausedUntil - now),
      methodsHeldForMs: held,
      methodLimits: Object.fromEntries(this.methodLimits),
    };
  }

  stop(): void {
    clearTimeout(this.timer);
    this.queue.length = 0;
  }

  private pump(): void {
    clearTimeout(this.timer);
    const now = this.now();
    while (this.log.length && this.log[0]!.at <= now - this.limits.windowMs) this.log.shift();
    if (now < this.pausedUntil) {
      this.timer = setTimeout(() => this.pump(), this.pausedUntil - now);
      return;
    }
    for (const [method, until] of this.methodPausedUntil) if (until <= now) this.methodPausedUntil.delete(method);
    const sent = counts(this.log.map((l) => l.method));
    for (let i = 0; i < this.queue.length; ) {
      const job = this.queue[i]!;
      if (job.gone) {
        this.queue.splice(i, 1);
        continue;
      }
      // A method's limit learned while the job waited can leave it too big to ever go.
      const never = this.refusal(job.calls);
      if (never) {
        this.queue.splice(i, 1);
        job.refuse(never);
        continue;
      }
      if (this.log.length + job.calls.length > this.limits.perWindow) break;
      const free = job.kind === "http" ? this.busy.http < this.limits.maxInFlight : this.busy.socket < this.limits.maxWebSockets;
      const roomForMethods = [...counts(job.calls)].every(([method, n]) => !this.methodPausedUntil.has(method) && (sent.get(method) ?? 0) + n <= this.limitOf(method));
      if (!free || !roomForMethods) {
        i++;
        continue;
      }
      this.queue.splice(i, 1);
      for (const method of job.calls) {
        this.log.push({ at: now, method });
        sent.set(method, (sent.get(method) ?? 0) + 1);
      }
      this.busy[job.kind]++;
      let released = false;
      job.send(() => {
        if (released) return;
        released = true;
        this.busy[job.kind]--;
        this.pump();
      });
    }
    // Room comes back only as the oldest call leaves the window or a held method's pause ends; a freed
    // connection pumps on its own.
    if (!this.queue.length) return;
    const wakes = [...this.methodPausedUntil.values()];
    if (this.log.length) wakes.push(this.log[0]!.at + this.limits.windowMs);
    if (wakes.length) this.timer = setTimeout(() => this.pump(), Math.max(0, Math.min(...wakes) - now));
  }
}

function counts(names: string[]): Map<string, number> {
  const found = new Map<string, number>();
  for (const n of names) found.set(n, (found.get(n) ?? 0) + 1);
  return found;
}

/** The methods a JSON-RPC body calls, one entry per call of a batch; a body that is not JSON-RPC counts as one call. */
export function callsOf(body: Buffer): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body.toString("utf8"));
  } catch {
    return ["(not JSON)"];
  }
  const methodOf = (c: unknown) => (c && typeof c === "object" && typeof (c as { method?: unknown }).method === "string" ? (c as { method: string }).method : "(no method)");
  if (Array.isArray(parsed)) return parsed.length ? parsed.map(methodOf) : ["(empty batch)"];
  return [methodOf(parsed)];
}

/** Where the relay answers its own status, which tells a relay apart from anything else on its port. */
const STATUS_PATH = "/__relay";
const RELAY_NAME = "devnet-rpc-relay";

/** The relay's port is taken: by a relay already (use it), or by something else (pick another port). */
export class RelayPortTaken extends Error {
  readonly port: number;
  readonly byRelay: boolean;
  constructor(port: number, byRelay: boolean) {
    super(
      byRelay
        ? `a devnet RPC relay already runs on port ${port}: point RPC_URL at http://127.0.0.1:${port}`
        : `port ${port} is taken by something that is not the relay: stop it, or start the relay on another port with DEVNET_RELAY_PORT (and point RPC_URL there)`,
    );
    this.port = port;
    this.byRelay = byRelay;
  }
}

/** Whether a devnet RPC relay answers on `port`. */
async function isRelay(port: number): Promise<boolean> {
  try {
    const status = (await (await fetch(`http://127.0.0.1:${port}${STATUS_PATH}`, { signal: AbortSignal.timeout(2_000) })).json()) as { relay?: unknown };
    return status.relay === RELAY_NAME;
  } catch {
    return false;
  }
}

/**
 * Answers that never change: a transaction or a block, once its slot is finalized, is the same answer
 * every time it is asked for (a null, "not served yet", is never kept). Kept in memory and appended
 * to a file, one `{ key, result }` line each, read again at start.
 */
export class AnswerCache {
  private readonly answers = new Map<string, unknown>();
  /** Answers waiting for their slot to be finalized before they are kept. */
  private readonly pending = new Map<string, { result: unknown; slot: number }>();
  private readonly file: string | null;
  private readonly origin: string;
  private bytes = 0;

  constructor(file: string | null, origin: string) {
    this.file = file;
    this.origin = origin;
    if (!file || !existsSync(file)) return;
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!line) continue;
      try {
        const { key, result } = JSON.parse(line) as { key: string; result: unknown };
        this.answers.set(key, result);
        this.bytes += line.length + 1;
      } catch {
        // A line cut short (the relay stopped mid-write) is skipped.
      }
    }
  }

  get size(): number {
    return this.answers.size;
  }

  /** The request's key when its answer, once served, never changes; null for every other request. */
  keyOf(body: Buffer): { key: string; id: unknown } | null {
    if (!this.file) return null;
    let request: { method?: unknown; params?: unknown; id?: unknown };
    try {
      request = JSON.parse(body.toString("utf8")) as typeof request;
    } catch {
      return null;
    }
    if (Array.isArray(request) || typeof request.method !== "string" || !(RELAY.cache.methods as readonly string[]).includes(request.method)) return null;
    const params = Array.isArray(request.params) ? request.params : [];
    const config = params.find((p): p is { commitment?: unknown } => typeof p === "object" && p !== null);
    // Left out, the commitment is finalized.
    if (config?.commitment === "processed") return null;
    return { key: `${this.origin} ${request.method} ${JSON.stringify(params)}`, id: request.id ?? null };
  }

  get(key: string): { result: unknown } | null {
    return this.answers.has(key) ? { result: this.answers.get(key) } : null;
  }

  get waiting(): number {
    return this.pending.size;
  }

  /**
   * Offers an answer as the upstream sent it (still encoded): a result that is not null waits until
   * its slot is finalized (`finalizedUpTo`), since a confirmed block can still be dropped with its
   * fork. Says why an answer that should have been kept could not be read, else null.
   */
  offer(key: string, body: Buffer, encoding: string | undefined): string | null {
    if (this.answers.has(key) || this.pending.has(key) || !this.file || this.bytes > RELAY.cache.maxBytes) return null;
    let answer: { result?: unknown; error?: unknown };
    try {
      answer = JSON.parse(decode(body, encoding).toString("utf8")) as typeof answer;
    } catch (e) {
      return `its body (content-encoding ${encoding ?? "none"}) did not read as JSON: ${e instanceof Error ? e.message : String(e)}`;
    }
    if (answer.error !== undefined || answer.result === undefined || answer.result === null) return null;
    const slot = slotOf(key, answer.result);
    if (slot === null) return null;
    this.pending.set(key, { result: answer.result, slot });
    return null;
  }

  /** Keeps every waiting answer whose slot is at or below `finalized`. */
  finalizedUpTo(finalized: number): void {
    for (const [key, { result, slot }] of this.pending) {
      if (slot > finalized) continue;
      this.pending.delete(key);
      if (this.bytes > RELAY.cache.maxBytes) continue;
      const line = `${JSON.stringify({ key, result })}\n`;
      mkdirSync(dirname(this.file!), { recursive: true });
      appendFileSync(this.file!, line);
      this.answers.set(key, result);
      this.bytes += line.length;
    }
  }
}

/** The slot an answer belongs to: a transaction's own, or the block asked for; null when neither is plain. */
function slotOf(key: string, result: unknown): number | null {
  const [, method, params] = key.match(/^\S+ (\S+) (.*)$/) ?? [];
  if (method === "getTransaction") {
    const slot = (result as { slot?: unknown }).slot;
    return typeof slot === "number" ? slot : null;
  }
  const first = (JSON.parse(params ?? "[]") as unknown[])[0];
  return typeof first === "number" ? first : null;
}

function decode(body: Buffer, encoding: string | undefined): Buffer {
  switch (encoding?.trim().toLowerCase()) {
    case "gzip":
      return gunzipSync(body);
    case "br":
      return brotliDecompressSync(body);
    case "deflate":
      return inflateSync(body);
    case "zstd":
      return zstdDecompressSync(body);
    default:
      return body;
  }
}

/** A Retry-After header's wait in ms: seconds, or an HTTP date; null when it names neither. */
export function retryAfterMs(header: string | undefined, now = Date.now()): number | null {
  if (!header) return null;
  if (/^\d+$/.test(header.trim())) return Number(header.trim()) * 1000;
  const at = Date.parse(header);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}

/**
 * Which of the upstream's limits an answer says are spent: each `x-ratelimit-<name>-remaining` at or
 * below 0 whose `x-ratelimit-<name>-limit` is not "unlimited" (public devnet's endpoint count runs
 * negative under an unlimited limit), or "no limit named".
 */
export function spent(headers: IncomingHttpHeaders): string {
  const names = Object.entries(headers).flatMap(([name, value]) => {
    const limit = name.match(/^x-ratelimit-(.+)-remaining$/)?.[1];
    return limit && Number(value) <= 0 && headers[`x-ratelimit-${limit}-limit`] !== "unlimited" ? [`${limit} ${value}`] : [];
  });
  return names.length ? `spent: ${names.join(", ")}` : "no limit named";
}

/** The standard JSON-RPC answer to a method the RPC has not got, under the request's id. */
function methodNotFound(res: ServerResponse, body: Buffer) {
  let id: unknown = null;
  try {
    id = (JSON.parse(body.toString("utf8")) as { id?: unknown }).id ?? null;
  } catch {
    // Not JSON: answered without an id.
  }
  res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } }));
}

export async function startRelay(options: RelayOptions): Promise<Relay> {
  const upstream = new URL(options.upstream);
  const send = upstream.protocol === "https:" ? httpsRequest : httpRequest;
  if (upstream.search || upstream.hash || upstream.username || upstream.password) throw new Error("the upstream carries a key (a query, fragment or credentials): the relay passes on no key, so give it a keyless RPC such as public devnet");
  if (upstream.protocol !== "https:" && upstream.protocol !== "http:") throw new Error(`the upstream must be an http(s) URL, not ${upstream.protocol}`);
  const limits: RelayLimits = { ...RELAY.limits, ...options.limits };
  const spacer = new Spacer(limits);
  const log = options.log ?? ((line: string) => console.log(`${new Date().toISOString()} ${line}`));
  /** Methods the upstream serves none of (see `forward`). */
  const unserved = new Set<string>();
  let retried = 0;
  let forwarded = 0;
  let fromCache = 0;
  /** Made once the port is ours: a second start on a taken port never reads the file. */
  let cache: AnswerCache | undefined;

  /** The upstream URL a request goes to: its path under the upstream's own. */
  const target = (req: IncomingMessage) => new URL(`${upstream.pathname.replace(/\/$/, "")}${req.url ?? "/"}`, upstream.origin);

  /** How to end each WebSocket the relay holds, so closing the relay ends them too. */
  const open = new Set<() => void>();
  /** Clients whose WebSocket is asked for and not yet joined to the upstream's. */
  const upgrading = new Set<Duplex>();
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    if (req.method === "GET" && req.url === STATUS_PATH) {
      return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ relay: RELAY_NAME, upstream: upstream.origin, ...spacer.status, forwarded, fromCache, kept: cache!.size, waitingToBeKept: cache!.waiting, retried, unserved: [...unserved] }));
    }
    // A key in the URL would be passed on to the upstream: refused, so none ever passes.
    if (req.url?.includes("?")) return void res.writeHead(400, { "content-type": "text/plain" }).end("the relay passes on no keys: drop the query string");
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size <= RELAY.maxBodyBytes) chunks.push(c);
    });
    req.on("end", () => {
      if (size > RELAY.maxBodyBytes) return void res.writeHead(413, { "content-type": "text/plain" }).end(`a request body over ${RELAY.maxBodyBytes} bytes`);
      const body = Buffer.concat(chunks);
      const calls = callsOf(body);
      if (calls.length === 1 && unserved.has(calls[0]!)) return methodNotFound(res, body);
      const cacheKey = cache!.keyOf(body);
      const kept = cacheKey && cache!.get(cacheKey.key);
      if (kept) {
        fromCache++;
        return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", result: kept.result, id: cacheKey.id }));
      }
      const refused = spacer.refusal(calls);
      if (refused) return void res.writeHead(413, { "content-type": "text/plain" }).end(refused);
      const job: Job = {
        calls,
        kind: "http",
        gone: false,
        send: (release) => forward(job, req, res, body, release, cacheKey?.key ?? null),
        refuse: (reason) => void res.writeHead(413, { "content-type": "text/plain" }).end(reason),
      };
      res.on("close", () => (job.gone = true));
      spacer.add(job);
    });
  });

  /**
   * Sends a request on and its answer back, keeping to the limits the answer names; a 429 holds its
   * method (or every request) for its Retry-After and queues this one again first.
   */
  function forward(job: Job, req: IncomingMessage, res: ServerResponse, body: Buffer, release: () => void, cacheKey: string | null) {
    const out = send(target(req), { method: req.method, headers: forwardedHeaders(req.headers, upstream.host) }, (answer) => {
      const methodLimit = Number(answer.headers["x-ratelimit-method-limit"]);
      if (job.calls.length === 1 && answer.headers["x-ratelimit-method-limit"] !== undefined) spacer.learnLimit(job.calls[0]!, methodLimit);
      // Others on this machine's address spend the same limits, so the upstream's own count is kept to:
      // a method with nothing left this window waits out a window before it is sent again.
      if (answer.statusCode !== 429 && job.calls.length === 1 && methodLimit !== 0 && Number(answer.headers["x-ratelimit-method-remaining"] ?? 1) <= 0) {
        spacer.pauseMethod(job.calls[0]!, limits.windowMs);
      }
      if (answer.statusCode === 429) {
        answer.resume();
        // Public devnet answers a method it serves none of (Helius's getTransactionsForAddress, say)
        // with a 429 and a method limit of 0, which no wait cures: it is answered as the standard
        // "Method not found", so a client falls back as it would on any RPC without that method.
        if (answer.headers["x-ratelimit-method-limit"] === "0" && job.calls.length === 1) {
          unserved.add(job.calls[0]!);
          log(`the upstream serves no ${job.calls[0]}: answering it Method not found from now on`);
          methodNotFound(res, body);
        } else if (answer.headers["x-ratelimit-method-limit"] === "0") {
          // A batch holding such a method: which one is not said, so no wait cures it either.
          res.writeHead(400, { "content-type": "text/plain" }).end("the upstream serves none of a method in this batch: send its calls one at a time");
        } else {
          const wait = retryAfterMs(answer.headers["retry-after"]) ?? limits.retryAfterDefaultMs;
          retried++;
          // Refused for its own method's limit: only that method waits; otherwise every request does.
          const ownLimit = job.calls.length === 1 && Number(answer.headers["x-ratelimit-method-remaining"]) <= 0;
          log(`the upstream answered 429 to ${job.calls.join(", ")} (${spent(answer.headers)}): holding ${ownLimit ? `every ${job.calls[0]}` : "every request"} for ${wait} ms, then sending it again`);
          if (ownLimit) spacer.pauseMethod(job.calls[0]!, wait);
          else spacer.pause(wait);
          spacer.add(job, true);
        }
        res.off("close", abort);
        return release();
      }
      forwarded++;
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
      if (cacheKey && answer.statusCode === 200) {
        const chunks: Buffer[] = [];
        answer.on("data", (c: Buffer) => chunks.push(c));
        answer.on("end", () => {
          const reason = cache!.offer(cacheKey, Buffer.concat(chunks), answer.headers["content-encoding"]);
          if (reason) log(`an answer was not kept: ${reason}`);
        });
      }
      answer.on("close", release);
    });
    out.on("error", () => {
      release();
      if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain" });
      res.end("the upstream did not answer");
    });
    const abort = () => out.destroy();
    res.once("close", abort);
    out.end(body);
  }

  // A WebSocket: the same upgrade asked of the upstream, its 101 written back, then the two sockets
  // piped, so every frame passes as it came.
  server.on("upgrade", (req: IncomingMessage, client: Duplex, head: Buffer) => {
    // Node takes its own error listener off an upgraded socket: without one, a client's reset would end the relay.
    client.on("error", () => client.destroy());
    if (req.url?.includes("?")) return void client.end("HTTP/1.1 400 Bad Request\r\ncontent-length: 0\r\n\r\n");
    upgrading.add(client);
    // The HTTP server keeps half-open sockets: a client that ends its side before it is joined has left.
    const leftEarly = () => client.destroy();
    client.once("end", leftEarly);
    const job: Job = {
      calls: ["(websocket)"],
      kind: "socket",
      gone: false,
      send: (release) => openSocket(req, client, head, release, () => client.off("end", leftEarly)),
      refuse: (reason) => void client.end(`HTTP/1.1 413 Payload Too Large\r\ncontent-type: text/plain\r\ncontent-length: ${Buffer.byteLength(reason)}\r\n\r\n${reason}`),
    };
    client.on("close", () => {
      job.gone = true;
      upgrading.delete(client);
    });
    spacer.add(job);
  });
  /** Opens the upstream's side of a WebSocket and joins the two; `release` frees its place once either side closes. */
  function openSocket(req: IncomingMessage, client: Duplex, head: Buffer, release: () => void, joined: () => void) {
    if (client.destroyed) return release();
    const out = send(target(req), { method: req.method, headers: forwardedHeaders(req.headers, upstream.host) });
    // A client gone before the upstream's answer frees its place at once, and the upstream's side too.
    const early = () => {
      out.destroy();
      release();
    };
    client.once("close", early);
    out.on("upgrade", (answer: IncomingMessage, socket: Duplex, upstreamHead: Buffer) => {
      client.off("close", early);
      if (client.destroyed) {
        socket.destroy();
        return release();
      }
      joined();
      client.write(`HTTP/1.1 101 Switching Protocols\r\n${rawHeaders(answer)}\r\n`);
      if (upstreamHead.length) client.write(upstreamHead);
      if (head.length) socket.write(head);
      socket.pipe(client).pipe(socket);
      const end = () => {
        socket.destroy();
        client.destroy();
        open.delete(end);
        release();
      };
      open.add(end);
      socket.on("error", end).on("close", end);
      client.on("error", end).on("close", end);
    });
    out.on("response", (answer: IncomingMessage) => {
      client.off("close", early);
      // Refused: passed back for the client to open again later; a 429 holds every request too.
      if (answer.statusCode === 429) spacer.pause(retryAfterMs(answer.headers["retry-after"]) ?? limits.retryAfterDefaultMs);
      release();
      client.end(`HTTP/1.1 ${answer.statusCode} ${answer.statusMessage ?? ""}\r\n${rawHeaders(answer)}\r\n`);
      answer.resume();
    });
    out.on("error", () => {
      release();
      if (!client.destroyed) client.end("HTTP/1.1 502 Bad Gateway\r\ncontent-length: 0\r\n\r\n");
    });
    out.end();
  }
  await new Promise<void>((done, fail) => {
    server.once("error", (e: NodeJS.ErrnoException) => {
      if (e.code !== "EADDRINUSE") return fail(e);
      void isRelay(options.port).then((byRelay) => fail(new RelayPortTaken(options.port, byRelay)));
    });
    server.listen(options.port, options.host ?? "127.0.0.1", () => {
      cache = new AnswerCache(options.cacheFile === undefined ? RELAY.cache.file : options.cacheFile, upstream.origin);
      done();
    });
  });
  // Answers waiting to be kept are kept once devnet has finalized their slot, asked through the relay
  // itself so the question is spaced like any other.
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const finality = setInterval(async () => {
    if (!cache!.waiting) return;
    const slot = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getSlot", params: [{ commitment: "finalized" }] }) })
      .then((r) => r.json() as Promise<{ result?: unknown }>)
      .then((a) => (typeof a.result === "number" ? a.result : null))
      .catch(() => null);
    if (slot !== null) cache!.finalizedUpTo(slot);
  }, options.finalityCheckMs ?? RELAY.cache.finalityCheckMs);
  finality.unref();
  const port = (server.address() as AddressInfo).port;
  return {
    url,
    port,
    close: () =>
      new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
        for (const end of open) end();
        for (const client of upgrading) client.destroy();
        clearInterval(finality);
        spacer.stop();
      }),
  };
}

/** Run from the command line: on DEVNET_RELAY_PORT (else RELAY.port), to DEVNET_RELAY_UPSTREAM (else public devnet). */
async function main() {
  const port = process.env.DEVNET_RELAY_PORT ? Number(process.env.DEVNET_RELAY_PORT) : RELAY.port;
  const upstream = process.env.DEVNET_RELAY_UPSTREAM ?? RELAY.upstream;
  const cacheFile = process.env.DEVNET_RELAY_CACHE === "off" ? null : (process.env.DEVNET_RELAY_CACHE ?? RELAY.cache.file);
  let relay: Relay;
  try {
    relay = await startRelay({ port, upstream, cacheFile });
  } catch (e) {
    // A relay already up is what was wanted: the session uses it.
    if (e instanceof RelayPortTaken && e.byRelay) {
      console.log(e.message);
      return;
    }
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
  const limits = RELAY.limits;
  console.log(`devnet RPC relay on ${relay.url} to ${new URL(upstream).origin}: at most ${limits.perWindow} requests and ${limits.perMethod} of one method per ${limits.windowMs / 1000} s; status at ${relay.url}${STATUS_PATH}; ${cacheFile ? `answers that never change kept in ${cacheFile}` : "no answers kept"}`);
  // A line a minute while it is used: what went through, and whether anything waited.
  let last = 0;
  setInterval(async () => {
    const status = (await fetch(`${relay.url}${STATUS_PATH}`)
      .then((r) => r.json())
      .catch(() => null)) as { forwarded: number; fromCache: number; retried: number; queued: number } | null;
    if (status && status.forwarded !== last) console.log(`${new Date().toISOString()} forwarded ${status.forwarded - last} in the last minute (${status.forwarded} in all, ${status.fromCache} answered from the cache), ${status.queued} queued, ${status.retried} upstream 429s in all`);
    if (status) last = status.forwarded;
  }, 60_000).unref();
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => void relay.close().then(() => process.exit(0)));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
