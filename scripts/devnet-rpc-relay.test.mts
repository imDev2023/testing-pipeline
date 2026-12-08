// Tests for scripts/devnet-rpc-relay.mts (#354). Run with: node --test scripts/devnet-rpc-relay.test.mts
// Each test starts the relay in front of a stand-in upstream on this machine and talks to it as
// workerd would, over HTTP and the WebSocket.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "node:http";
import { connect, type AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { after, test } from "node:test";
import { RelayPortTaken, spent, startRelay, type Relay, type RelayLimits } from "./devnet-rpc-relay.mts";

type Seen = { method: string; url: string; headers: IncomingHttpHeaders; body: string; at: number };
type Answer = (seen: Seen, res: ServerResponse) => void;

const json = (res: ServerResponse, body: unknown, status = 200, headers: Record<string, string> = {}) => {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
};
const ok: Answer = (seen, res) => json(res, { jsonrpc: "2.0", id: 1, result: JSON.parse(seen.body || "{}").method ?? null });

/** A stand-in upstream on a free port: records every request and answers with `answer`. */
async function upstream(answer: Answer = ok) {
  const seen: Seen[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const one = { method: req.method!, url: req.url!, headers: req.headers, body: Buffer.concat(chunks).toString(), at: Date.now() };
      seen.push(one);
      answer(one, res);
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  /** Upgraded sockets, which the server's close would wait for. */
  const sockets = new Set<Duplex>();
  after(
    () =>
      new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
        sockets.forEach((s) => s.destroy());
      }),
  );
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, server, sockets };
}

/** Limits small enough for a test to cross in well under a second. */
const FAST: RelayLimits = { windowMs: 400, perWindow: 4, perMethod: 2, maxInFlight: 8, maxWebSockets: 4, retryAfterDefaultMs: 200 };

/** How often a test relay asks which slot is finalized, before keeping answers. */
const FINALITY_CHECK_MS = 60;

async function relay(up: string, limits: Partial<RelayLimits> = {}, cacheFile: string | null = null): Promise<Relay> {
  const r = await startRelay({ port: 0, upstream: up, limits: { ...FAST, ...limits }, cacheFile, finalityCheckMs: FINALITY_CHECK_MS, log: () => {} });
  after(() => r.close());
  return r;
}

const rpc = (url: string, method: string, headers: Record<string, string> = {}) =>
  fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method }) });

test("forwards a JSON-RPC request with every cf-* header dropped and every other header kept", async () => {
  const up = await upstream();
  const r = await relay(up.url);
  const response = await rpc(r.url, "getSlot", { "CF-Worker": "example.workers.dev", "cf-connecting-ip": "198.18.0.1", "x-kept": "yes", "user-agent": "workerd-test" });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { jsonrpc: "2.0", id: 1, result: "getSlot" });
  const [seen] = up.seen;
  assert.equal(seen!.method, "POST");
  assert.equal(seen!.body, JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getSlot" }));
  assert.deepEqual(Object.keys(seen!.headers).filter((h) => h.startsWith("cf-")), []);
  assert.equal(seen!.headers["x-kept"], "yes");
  assert.equal(seen!.headers["user-agent"], "workerd-test");
  assert.equal(seen!.headers.host, new URL(up.url).host);
});

/** A text frame as a server sends it: unmasked, short. */
const serverFrame = (text: string) => Buffer.concat([Buffer.from([0x81, Buffer.byteLength(text)]), Buffer.from(text)]);
/** The text of a short masked frame, as a client sends it. */
const clientText = (frame: Buffer) => {
  const length = frame[1]! & 0x7f;
  const mask = frame.subarray(2, 6);
  return Buffer.from(frame.subarray(6, 6 + length).map((b, i) => b ^ mask[i % 4]!)).toString();
};

/** A stand-in upstream that accepts WebSockets, greets each with `greeting` and records what each sent. */
async function socketUpstream(greeting = '{"jsonrpc":"2.0","result":7,"id":1}') {
  const up = await upstream((_seen, res) => json(res, {}, 404));
  const upgrades: { headers: IncomingHttpHeaders; url: string; received: Promise<string> }[] = [];
  up.server.on("upgrade", (req: IncomingMessage, socket: Duplex) => {
    up.sockets.add(socket);
    const accept = createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.write(serverFrame(greeting));
    // A close frame (opcode 8) is answered by closing, as a real server does.
    socket.on("data", (d: Buffer) => {
      if ((d[0]! & 0x0f) === 8) socket.end();
    });
    upgrades.push({ headers: req.headers, url: req.url!, received: new Promise((done) => socket.once("data", (d: Buffer) => done(clientText(d)))) });
  });
  return { ...up, upgrades };
}

test("passes a WebSocket on with every cf-* header dropped, its messages both ways untouched", async () => {
  const up = await socketUpstream();
  const r = await relay(up.url);
  const socket = new WebSocket(r.url.replace(/^http/, "ws"), { headers: { "CF-Worker": "example.workers.dev", "x-kept": "yes" } } as never);
  const greeting = await new Promise<string>((done, fail) => {
    socket.addEventListener("message", (e) => done(String(e.data)));
    socket.addEventListener("error", () => fail(new Error("the socket failed")));
  });
  assert.equal(greeting, '{"jsonrpc":"2.0","result":7,"id":1}');
  socket.send('{"jsonrpc":"2.0","id":1,"method":"logsSubscribe"}');
  assert.equal(await up.upgrades[0]!.received, '{"jsonrpc":"2.0","id":1,"method":"logsSubscribe"}');
  assert.deepEqual(Object.keys(up.upgrades[0]!.headers).filter((h) => h.startsWith("cf-")), []);
  assert.equal(up.upgrades[0]!.headers["x-kept"], "yes");
  socket.close();
});

/** The most of `times` that fall in any span shorter than `spanMs`. */
const mostWithin = (times: number[], spanMs: number) => {
  const sorted = [...times].sort((a, b) => a - b);
  return Math.max(0, ...sorted.map((t, i) => sorted.filter((u, j) => j >= i && u - t < spanMs).length));
};
// Arrivals are timed at the upstream, a few ms after the relay sends, so the check allows that much.
const SKEW_MS = 50;

test("queues a burst rather than refusing it, never more than perWindow requests a window", async () => {
  const up = await upstream();
  const r = await relay(up.url);
  const started = Date.now();
  const answers = await Promise.all(Array.from({ length: 10 }, (_, i) => rpc(r.url, `method${i}`)));
  assert.deepEqual(answers.map((a) => a.status), Array(10).fill(200));
  assert.equal(up.seen.length, 10);
  assert.ok(mostWithin(up.seen.map((s) => s.at), FAST.windowMs - SKEW_MS) <= FAST.perWindow);
  // Ten at four a window is two full windows of waiting.
  assert.ok(Date.now() - started >= 2 * FAST.windowMs - SKEW_MS);
});

test("never more than perMethod requests of one method a window, while other methods go ahead", async () => {
  const up = await upstream();
  const r = await relay(up.url);
  const answers = await Promise.all([...Array.from({ length: 5 }, () => rpc(r.url, "getTransaction")), rpc(r.url, "getSlot")]);
  assert.deepEqual(answers.map((a) => a.status), Array(6).fill(200));
  const of = (m: string) => up.seen.filter((s) => s.body.includes(`"${m}"`));
  assert.ok(mostWithin(of("getTransaction").map((s) => s.at), FAST.windowMs - SKEW_MS) <= FAST.perMethod);
  // getSlot did not wait behind the getTransactions held for their method's limit.
  assert.ok(of("getSlot")[0]!.at < of("getTransaction")[2]!.at);
});

test("counts each call of a batch against the limits", async () => {
  const up = await upstream((_seen, res) => json(res, []));
  const r = await relay(up.url);
  const batch = (n: number) =>
    fetch(r.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(Array.from({ length: n }, (_, i) => ({ jsonrpc: "2.0", id: i, method: `m${i}` }))) });
  const answers = await Promise.all([batch(3), batch(3)]);
  assert.deepEqual(answers.map((a) => a.status), [200, 200]);
  // Six calls at four a window: the second batch waited for the first's window to pass.
  assert.ok(up.seen[1]!.at - up.seen[0]!.at >= FAST.windowMs - SKEW_MS);
});

test("an upstream 429 holds every request for its Retry-After, then the same request is sent again and answered", async () => {
  let refused = 0;
  const up = await upstream((seen, res) => {
    if (refused++ === 0) return json(res, { jsonrpc: "2.0", id: 1, error: { code: 429, message: "Too many requests" } }, 429, { "retry-after": "1", "x-ratelimit-method-limit": "40" });
    ok(seen, res);
  });
  const r = await relay(up.url);
  const first = rpc(r.url, "getSlot");
  await new Promise((done) => setTimeout(done, 50));
  const second = rpc(r.url, "getBlockHeight");
  const answers = await Promise.all([first, second]);
  assert.deepEqual(answers.map((a) => a.status), [200, 200]);
  assert.deepEqual(await answers[0]!.json(), { jsonrpc: "2.0", id: 1, result: "getSlot" });
  assert.deepEqual(up.seen.map((s) => JSON.parse(s.body).method), ["getSlot", "getSlot", "getBlockHeight"]);
  // Retry-After: 1 is a second, and nothing was sent during it.
  assert.ok(up.seen[1]!.at - up.seen[0]!.at >= 1000 - SKEW_MS);
});

test("a method the upstream serves none of (a 429 with x-ratelimit-method-limit 0) is answered Method not found, then without asking", async () => {
  const up = await upstream((seen, res) =>
    JSON.parse(seen.body).method === "getTransactionsForAddress"
      ? json(res, { jsonrpc: "2.0", id: 1, error: { code: 429, message: "Too many requests for a specific RPC call" } }, 429, { "retry-after": "10", "x-ratelimit-method-limit": "0" })
      : ok(seen, res),
  );
  const r = await relay(up.url);
  const ask = () =>
    fetch(r.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 42, method: "getTransactionsForAddress", params: [] }) });
  for (const response of [await ask(), await ask()]) {
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { jsonrpc: "2.0", id: 42, error: { code: -32601, message: "Method not found" } });
  }
  assert.equal(up.seen.length, 1);
  // And it held nothing else: the upstream named no pause for the other methods.
  const started = Date.now();
  assert.equal((await rpc(r.url, "getSlot")).status, 200);
  assert.ok(Date.now() - started < 1000);
});

test("no key passes through it: an upstream with a key is refused, and so is a request with a query string", async () => {
  for (const keyed of ["https://devnet.helius-rpc.com/?api-key=secret", "https://user:secret@example.com/", "https://example.com/#secret"]) {
    await assert.rejects(startRelay({ port: 0, upstream: keyed, cacheFile: null, log: () => {} }), /carries a key|no key/);
  }
  const up = await upstream();
  const r = await relay(up.url);
  const response = await fetch(`${r.url}/?api-key=secret`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert.equal(response.status, 400);
  assert.equal(up.seen.length, 0);
});

test("a port held by something else is refused, naming the port and DEVNET_RELAY_PORT", async () => {
  const other = await upstream();
  const port = Number(new URL(other.url).port);
  await assert.rejects(startRelay({ port, upstream: other.url, cacheFile: null, log: () => {} }), (e: Error) => {
    assert.ok(e instanceof RelayPortTaken);
    assert.equal(e.byRelay, false);
    assert.match(e.message, new RegExp(`port ${port} is taken by something that is not the relay.*DEVNET_RELAY_PORT`));
    return true;
  });
});

test("a port held by a relay already is told apart, so a second session uses that one", async () => {
  const up = await upstream();
  const first = await relay(up.url);
  await assert.rejects(startRelay({ port: first.port, upstream: up.url, cacheFile: null, log: () => {} }), (e: Error) => e instanceof RelayPortTaken && e.byRelay);
  const status = (await (await fetch(`${first.url}/__relay`)).json()) as { relay: string; upstream: string; queued: number };
  assert.equal(status.relay, "devnet-rpc-relay");
  assert.equal(status.upstream, new URL(up.url).origin);
  assert.equal(status.queued, 0);
  assert.equal(up.seen.length, 0);
});

test("a request whose client gave up while it waited is never sent", async () => {
  const up = await upstream();
  const r = await relay(up.url, { perWindow: 1 });
  assert.equal((await rpc(r.url, "first")).status, 200);
  const abandoned = new AbortController();
  const waiting = fetch(r.url, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "abandoned" }), signal: abandoned.signal }).catch(() => "aborted");
  await new Promise((done) => setTimeout(done, 50));
  abandoned.abort();
  assert.equal(await waiting, "aborted");
  assert.equal((await rpc(r.url, "after")).status, 200);
  assert.deepEqual(up.seen.map((s) => JSON.parse(s.body).method), ["first", "after"]);
});

test("WebSockets past maxWebSockets wait until one closes", async () => {
  const up = await socketUpstream();
  const r = await relay(up.url, { maxWebSockets: 1 });
  const open = () => {
    const socket = new WebSocket(r.url.replace(/^http/, "ws"));
    return { socket, greeted: new Promise<number>((done) => socket.addEventListener("message", () => done(Date.now()))) };
  };
  const first = open();
  await first.greeted;
  const second = open();
  await new Promise((done) => setTimeout(done, 150));
  assert.equal(up.upgrades.length, 1);
  const closedAt = Date.now();
  first.socket.close();
  assert.ok((await second.greeted) >= closedAt);
  assert.equal(up.upgrades.length, 2);
  second.socket.close();
});

test("a method's limit the upstream names (x-ratelimit-method-limit) is kept to when lower than perMethod", async () => {
  const up = await upstream((seen, res) => {
    res.setHeader("x-ratelimit-method-limit", "1");
    ok(seen, res);
  });
  const r = await relay(up.url, { perMethod: 3, perWindow: 10 });
  assert.equal((await rpc(r.url, "getBlock")).status, 200);
  const answers = await Promise.all(Array.from({ length: 3 }, () => rpc(r.url, "getBlock")));
  assert.deepEqual(answers.map((a) => a.status), [200, 200, 200]);
  assert.ok(mostWithin(up.seen.map((s) => s.at), FAST.windowMs - SKEW_MS) <= 1);
});

test("a 429 for one method's limit holds only that method; the others go ahead", async () => {
  let refused = 0;
  const up = await upstream((seen, res) => {
    if (JSON.parse(seen.body).method === "getBlock" && refused++ === 0) {
      return json(res, { jsonrpc: "2.0", id: 1, error: { code: 429, message: "Too many requests for a specific RPC call" } }, 429, { "retry-after": "1", "x-ratelimit-method-limit": "6", "x-ratelimit-method-remaining": "-1", "x-ratelimit-rps-remaining": "200" });
    }
    ok(seen, res);
  });
  const r = await relay(up.url);
  const block = rpc(r.url, "getBlock");
  await new Promise((done) => setTimeout(done, 50));
  const started = Date.now();
  assert.equal((await rpc(r.url, "getSlot")).status, 200);
  assert.ok(Date.now() - started < 500);
  assert.equal((await block).status, 200);
  const blocks = up.seen.filter((s) => s.body.includes("getBlock"));
  assert.ok(blocks[1]!.at - blocks[0]!.at >= 1000 - SKEW_MS);
});

/** A JSON-RPC request with its id and params, as the indexer sends them. */
const call = (url: string, id: number, method: string, params: unknown[]) =>
  fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) }).then((r) => r.json());

/** Every request but the relay's own finality checks (getSlot at finalized). */
const asked = (seen: Seen[]) => seen.filter((s) => !s.body.includes('"finalized"'));

test("a transaction or block, once served and finalized, is answered from the cache, under each request's own id, across restarts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "relay-cache-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const cacheFile = join(dir, "answers.jsonl");
  const up = await upstream((seen, res) => {
    const { method, params, id } = JSON.parse(seen.body);
    if (method === "getSlot") return json(res, { jsonrpc: "2.0", id, result: 100 });
    // The not-yet-served transaction answers null, which is never kept.
    json(res, { jsonrpc: "2.0", id, result: params[0] === "unserved" ? null : { method, slot: 7, of: params[0] } });
  });
  const tx = ["sig1", { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 0 }];
  const first = await relay(up.url, {}, cacheFile);
  assert.deepEqual(await call(first.url, 1, "getTransaction", tx), { jsonrpc: "2.0", id: 1, result: { method: "getTransaction", slot: 7, of: "sig1" } });
  await call(first.url, 3, "getBlock", [7, { transactionDetails: "signatures", commitment: "confirmed" }]);
  await new Promise((done) => setTimeout(done, 3 * FINALITY_CHECK_MS));
  assert.deepEqual(await call(first.url, 2, "getTransaction", tx), { jsonrpc: "2.0", id: 2, result: { method: "getTransaction", slot: 7, of: "sig1" } });
  await call(first.url, 4, "getTransaction", ["unserved", { commitment: "confirmed" }]);
  await call(first.url, 5, "getTransaction", ["unserved", { commitment: "confirmed" }]);
  // At processed commitment an answer can still change, and other methods' answers always can.
  await call(first.url, 6, "getTransaction", ["sig1", { commitment: "processed" }]);
  await call(first.url, 7, "getTransaction", ["sig1", { commitment: "processed" }]);
  await call(first.url, 8, "getBalance", []);
  await call(first.url, 9, "getBalance", []);
  assert.deepEqual(asked(up.seen).map((s) => JSON.parse(s.body).id), [1, 3, 4, 5, 6, 7, 8, 9]);
  await first.close();

  const second = await relay(up.url, {}, cacheFile);
  assert.deepEqual(await call(second.url, 10, "getTransaction", tx), { jsonrpc: "2.0", id: 10, result: { method: "getTransaction", slot: 7, of: "sig1" } });
  assert.equal((await call(second.url, 11, "getBlock", [7, { transactionDetails: "signatures", commitment: "confirmed" }])).id, 11);
  assert.equal(asked(up.seen).length, 8);
});

test("an answer from a slot not yet finalized is not kept", async () => {
  const dir = mkdtempSync(join(tmpdir(), "relay-cache-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const up = await upstream((seen, res) => {
    const { method, params, id } = JSON.parse(seen.body);
    if (method === "getSlot") return json(res, { jsonrpc: "2.0", id, result: 100 });
    json(res, { jsonrpc: "2.0", id, result: method === "getBlock" ? { signatures: [] } : { slot: 150, of: params[0] } });
  });
  const r = await relay(up.url, {}, join(dir, "answers.jsonl"));
  await call(r.url, 1, "getTransaction", ["recent", { commitment: "confirmed" }]);
  await call(r.url, 2, "getBlock", [150, { commitment: "confirmed" }]);
  await new Promise((done) => setTimeout(done, 3 * FINALITY_CHECK_MS));
  await call(r.url, 3, "getTransaction", ["recent", { commitment: "confirmed" }]);
  await call(r.url, 4, "getBlock", [150, { commitment: "confirmed" }]);
  assert.deepEqual(asked(up.seen).map((s) => JSON.parse(s.body).id), [1, 2, 3, 4]);
});

test("a gzipped answer is kept decoded and passed on as it came", async () => {
  const dir = mkdtempSync(join(tmpdir(), "relay-cache-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const up = await upstream((seen, res) => {
    res.writeHead(200, { "content-type": "application/json", "content-encoding": "gzip" });
    const { id, method } = JSON.parse(seen.body);
    res.end(gzipSync(JSON.stringify({ jsonrpc: "2.0", id, result: method === "getSlot" ? 100 : { slot: 9 } })));
  });
  const r = await relay(up.url, {}, join(dir, "answers.jsonl"));
  const tx = ["sig2", { commitment: "confirmed" }];
  assert.deepEqual(await call(r.url, 1, "getTransaction", tx), { jsonrpc: "2.0", id: 1, result: { slot: 9 } });
  await new Promise((done) => setTimeout(done, 3 * FINALITY_CHECK_MS));
  assert.deepEqual(await call(r.url, 2, "getTransaction", tx), { jsonrpc: "2.0", id: 2, result: { slot: 9 } });
  assert.equal(asked(up.seen).length, 1);
});

test("an answer saying a method has nothing left this window (x-ratelimit-method-remaining 0) holds that method for a window, others not", async () => {
  // Others on this machine's address spend the same limits, so the upstream's count is the one kept to.
  const up = await upstream((seen, res) => {
    if (JSON.parse(seen.body).method === "getBlock") res.setHeader("x-ratelimit-method-remaining", "0");
    ok(seen, res);
  });
  const r = await relay(up.url, { perWindow: 10, perMethod: 4 });
  assert.equal((await rpc(r.url, "getBlock")).status, 200);
  const started = Date.now();
  assert.equal((await rpc(r.url, "getSlot")).status, 200);
  assert.ok(Date.now() - started < 200);
  assert.equal((await rpc(r.url, "getBlock")).status, 200);
  const blocks = up.seen.filter((s) => s.body.includes("getBlock"));
  assert.ok(blocks[1]!.at - blocks[0]!.at >= FAST.windowMs - SKEW_MS);
});

test("a queued WebSocket whose client resets its connection leaves the relay running", async () => {
  const up = await socketUpstream();
  const r = await relay(up.url, { perWindow: 1 });
  assert.equal((await rpc(r.url, "fillsTheWindow")).status, 404);
  const raw = connect(r.port, "127.0.0.1");
  await new Promise((done) => raw.once("connect", done));
  raw.write("GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n");
  await new Promise((done) => setTimeout(done, 50));
  raw.resetAndDestroy();
  await new Promise((done) => setTimeout(done, 50));
  // Still answering: its status, and a request passed on (this upstream answers every POST 404).
  assert.equal((await fetch(`${r.url}/__relay`)).status, 200);
  assert.equal((await rpc(r.url, "after")).status, 404);
  assert.equal(up.upgrades.length, 0);
});

test("a WebSocket whose client closes before the upstream's 101 frees its place at once", async () => {
  const up = await upstream((_seen, res) => json(res, {}, 404));
  // An upstream that never finishes the handshake.
  up.server.on("upgrade", (_req: IncomingMessage, socket: Duplex) => up.sockets.add(socket));
  const r = await relay(up.url, { maxWebSockets: 1 });
  const raw = connect(r.port, "127.0.0.1");
  await new Promise((done) => raw.once("connect", done));
  raw.write("GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n");
  await new Promise((done) => setTimeout(done, 100));
  const status = async () => (await (await fetch(`${r.url}/__relay`)).json()) as { sockets: number };
  assert.equal((await status()).sockets, 1);
  raw.end();
  await new Promise((done) => setTimeout(done, 100));
  assert.equal((await status()).sockets, 0);
});

test("a batch with more calls of one method than the upstream allows a window is refused, not held forever", async () => {
  const up = await upstream((seen, res) => {
    res.setHeader("x-ratelimit-method-limit", "2");
    json(res, Array.isArray(JSON.parse(seen.body)) ? [] : { jsonrpc: "2.0", id: 1, result: null });
  });
  const r = await relay(up.url, { perMethod: 3, perWindow: 10 });
  await rpc(r.url, "getBlock");
  const batch = await fetch(r.url, { method: "POST", body: JSON.stringify([1, 2, 3].map((id) => ({ jsonrpc: "2.0", id, method: "getBlock" }))), signal: AbortSignal.timeout(3_000) });
  assert.equal(batch.status, 413);
  assert.equal(up.seen.length, 1);
});

test("a batch holding a method the upstream serves none of is refused once, never sent again", async () => {
  const up = await upstream((_seen, res) =>
    json(res, { jsonrpc: "2.0", id: 1, error: { code: 429, message: "Too many requests for a specific RPC call" } }, 429, { "retry-after": "10", "x-ratelimit-method-limit": "0" }),
  );
  const r = await relay(up.url);
  const batch = await fetch(r.url, { method: "POST", body: JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "getTransactionsForAddress" }, { jsonrpc: "2.0", id: 2, method: "getSlot" }]), signal: AbortSignal.timeout(3_000) });
  assert.equal(batch.status, 400);
  assert.equal(up.seen.length, 1);
  // And it held nothing else.
  const started = Date.now();
  await rpc(r.url, "getSlot");
  assert.ok(Date.now() - started < 1000);
});

test("a 429's log line names the limits spent, leaving out any the upstream calls unlimited", () => {
  const headers = {
    "x-ratelimit-method-limit": "6",
    "x-ratelimit-method-remaining": "-1",
    "x-ratelimit-rps-limit": "250",
    "x-ratelimit-rps-remaining": "12",
    "x-ratelimit-endpoint-limit": "unlimited",
    "x-ratelimit-endpoint-remaining": "-7416",
  };
  assert.equal(spent(headers), "spent: method -1");
  assert.equal(spent({ "x-ratelimit-endpoint-limit": "unlimited", "x-ratelimit-endpoint-remaining": "-5" }), "no limit named");
});
