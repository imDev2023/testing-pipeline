// The Telegram bot's alerts and channel (docs/spec/pipescope-telegram.md, Alerts, "Where it runs";
// PIPESCOPE-44, PIPESCOPE-48, PIPESCOPE-51, PIPESCOPE-57, PIPESCOPE-62, PIPESCOPE-64; #133): the outbox
// read by the feeder, the queue's messages handled by the consumer, the cards read through the API's
// own routes, and every send made to a Bot API that answers as Telegram does. The queue here keeps
// Cloudflare Queues' rules: a message is out of the queue while a consumer holds it, comes back when
// retried (after its delay) or when the consumer stops without acknowledging it, and is gone once acknowledged.
import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { Api } from "grammy";
import {
  appendOutbox,
  createDb,
  finishCanaryRun,
  marketMints,
  markets,
  mints,
  programFacts,
  programVersions,
  readTelegramChat,
  saveTelegramChat,
  startCanaryRun,
  storeCanaryMarket,
  strategies,
  telegramDeliveries,
  watchAddress,
  type CanaryRecord,
  type Db,
} from "terminal-db";
import { createTestDatabase } from "terminal-db/testing";
import { SendPacer, type Message } from "terminal-telegram";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { feedAlerts, type AlertQueueMessage } from "../src/bot/alertFeed";
import { consumeAlerts, type AlertDeps, type QueuedAlert } from "../src/bot/alertQueue";
import type { Bindings } from "../src/env";
import { app, channelOf } from "../src/index";
import { fakeTelegram } from "./fakeTelegram";
import { bindings, executionContext } from "./fakes";

const RECORDS = JSON.parse(readFileSync(`${import.meta.dirname}/fixtures/canary-records.json`, "utf8")) as Record<string, CanaryRecord[]>;

const ORIGIN = "https://terminal-web-devnet.rc-labs.workers.dev";
const CHANNEL = -1005719878831;
const WSOL = "So11111111111111111111111111111111111111112";
const TOKEN = "4KA1vmioSNTyGu2fsH1vaUQDMa3cC5jYDdGaRLUcHJdo";
const FLAGGED_TOKEN = "Cuq9J8KHEEfZtic5Swev7sb1bARTjESb44LTKhdRUZrD";
const CREATOR = "9rYtQM57An5FRiVMkE5aZVRMtq5i1uwN3iiAEjRoywCt";
const STRATEGY = "J4sA9oSJKgJukRid3ZzuYppHtUT8gu1psW57J9xonW9t";
const NOW = new Date("2026-12-09T12:00:00Z");
const MINUTE = 60_000;

/** A market address of the test's own, base58, distinct per label. */
const addressOf = (label: string) => `${label.padEnd(32, "1").replace(/[^1-9A-HJ-NP-Za-km-z]/g, "1").slice(0, 32)}`;
const at = (ms: number) => new Date(NOW.getTime() + ms);

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let client: { db: Db; close: () => Promise<void> };
let telegram: Awaited<ReturnType<typeof fakeTelegram>>;
/** Chats whose next send Telegram refuses, with the refusal, once each. */
const refusals = new Map<number, { status: number; description: string; retry_after?: number; migrate_to_chat_id?: number }[]>();

/**
 * A queue with Cloudflare Queues' rules: `take` hands a consumer the due messages, which stay out of the
 * queue until acknowledged (gone), retried (back after their delay), or the consumer stops (`stopped`:
 * back at once). `loseAckOf` makes the queue never hear one message's acknowledgement, as when a consumer
 * stops between marking a delivery sent and acknowledging its message.
 */
class FakeQueue {
  private next = 1;
  readonly waiting: { id: number; body: AlertQueueMessage; attempts: number; at: number }[] = [];
  readonly held = new Map<number, { id: number; body: AlertQueueMessage; attempts: number; at: number }>();
  readonly lostAcks = new Set<string>();
  failNextSendBatch = false;

  async send(body: AlertQueueMessage, options?: { delaySeconds?: number }) {
    this.waiting.push({ id: this.next++, body, attempts: 0, at: Date.now() + (options?.delaySeconds ?? 0) * 1000 });
  }

  async sendBatch(messages: Iterable<{ body: AlertQueueMessage; delaySeconds?: number }>) {
    if (this.failNextSendBatch) {
      this.failNextSendBatch = false;
      throw new Error("the queue refused the batch");
    }
    for (const m of messages) await this.send(m.body, { delaySeconds: m.delaySeconds ?? 0 });
  }

  /** Up to `size` messages due now, as one batch. */
  take(size = 10): QueuedAlert[] {
    const due = this.waiting.filter((m) => m.at <= Date.now()).slice(0, size);
    return due.map((m) => {
      this.waiting.splice(this.waiting.indexOf(m), 1);
      m.attempts++;
      this.held.set(m.id, m);
      const tag = JSON.stringify(m.body);
      return {
        body: m.body,
        attempts: m.attempts,
        ack: () => {
          if (this.lostAcks.delete(tag)) return;
          this.held.delete(m.id);
        },
        retry: (options?: { delaySeconds?: number }) => {
          this.held.delete(m.id);
          this.waiting.push({ ...m, at: Date.now() + (options?.delaySeconds ?? 0) * 1000 });
        },
      };
    });
  }

  /** The consumer stopped: whatever it held and did not acknowledge comes back. */
  stopped() {
    for (const m of this.held.values()) this.waiting.push({ ...m, at: Date.now() });
    this.held.clear();
  }

  get size() {
    return this.waiting.length + this.held.size;
  }
}

let queue: FakeQueue;
/** What the consumer told the indexer about unsent deliveries. */
const marks: Date[] = [];

function env(overrides: Partial<Bindings> = {}): Bindings {
  return bindings({ databaseUrl: database.url, rpcUrl: "http://127.0.0.1:9/unused", AVIARY_ORIGIN: ORIGIN, TELEGRAM_CHANNEL_ID: String(CHANNEL), ...overrides });
}

function deps(extra: Partial<AlertDeps> = {}): AlertDeps {
  const e = env();
  const { ctx } = executionContext();
  return {
    db: client.db,
    queue,
    read: (path) => Promise.resolve(app.request(path, { headers: { "cf-connecting-ip": "telegram:alerts" } }, e, ctx)),
    api: new Api("7000000000:test-token", { apiRoot: telegram.url }),
    origin: ORIGIN,
    channelId: channelOf(e),
    now: () => new Date(),
    // Waiting moves the clock on, as the real wait would.
    sleep: async (ms) => void vi.setSystemTime(Date.now() + ms),
    pacer: new SendPacer(),
    pending: async (at) => void marks.push(at),
    ...extra,
  };
}

/** Hands the consumer every due message, a batch at a time, until none is due. */
async function consume(d: AlertDeps = deps()) {
  for (let batch = queue.take(); batch.length; batch = queue.take()) await consumeAlerts(batch, d);
}

const sends = () => telegram.calls.filter((c) => c.method === "sendMessage");
const sendsTo = (chat: number) => sends().filter((c) => c.payload.chat_id === chat);

/** A market created on chain at `createdAt`, with its mints, as the indexer records it, and its outbox event. */
async function newMarket(label: string, options: { createdAt?: Date; solLamports?: string; token?: string } = {}): Promise<string> {
  const address = addressOf(label);
  const { db } = client;
  await db.insert(markets).values({ address, strategyProgram: STRATEGY, marketState: address, createdBy: CREATOR, createdAt: options.createdAt ?? new Date() });
  await db.insert(marketMints).values([
    { market: address, position: 0, mint: options.token ?? TOKEN, vault: null, vaultAmount: "64870062669" },
    { market: address, position: 1, mint: WSOL, vault: null, vaultAmount: options.solLamports ?? "770771573" },
  ]);
  await appendOutbox(db, { kind: "market_created", subject: address, slot: 1n, payload: { strategy: STRATEGY } });
  return address;
}

/** Canary's first results for `market`, stored as a `CanaryRun` stores them, which writes their outbox event. */
async function firstResults(market: string) {
  const version = { program: STRATEGY, deploySlot: 525_467_612n };
  const records = RECORDS.tax_demo!.map((r) => ({ ...r, id: `${r.check}:${market}:525467612:1`, market, strategy: STRATEGY }));
  const runId = await startCanaryRun(client.db, { version, trigger: "market_created", delayMs: 0, markets: [market] });
  await storeCanaryMarket(client.db, { runId, version, market, records, notes: [], rounds: 1, rpcRequests: 1, containerMs: 1 });
}

async function seed(db: Db) {
  const registered = new Date("2026-11-01T00:00:00Z");
  await db.insert(strategies).values({ program: STRATEGY, metadataUri: "https://example.org/tax.json", registeredAt: registered });
  await db.insert(programFacts).values({ program: STRATEGY, upgradeAuthority: CREATOR, flags: ["upgradeable"] });
  await db.insert(programVersions).values({ program: STRATEGY, deploySlot: 525_467_612n, role: "strategy", executableSha256: "ab".repeat(32), blockTime: new Date("2026-11-20T00:00:00Z") });
  await db.insert(mints).values([
    { address: TOKEN, readable: true, tokenProgram: "Token", decimals: 6, supply: "1000000000000", symbol: "TAXD", name: "Tax demo", flags: [], readSlot: 1n },
    { address: FLAGGED_TOKEN, readable: true, tokenProgram: "Token-2022", decimals: 6, supply: "1000000000000", symbol: "CDEF", name: "Campaign Default", flags: ["token-2022"], readSlot: 1n },
    { address: WSOL, readable: true, tokenProgram: "Token", decimals: 9, supply: "0", symbol: null, name: null, flags: [], readSlot: 1n },
  ]);
}

beforeAll(async () => {
  database = await createTestDatabase();
  client = createDb(database.url);
  await seed(client.db);
  telegram = await fakeTelegram((call) => {
    const chat = call.payload.chat_id as number;
    const next = call.method === "sendMessage" ? refusals.get(chat)?.shift() : undefined;
    return next ?? null;
  });
});
afterAll(async () => {
  await client?.close();
  await database?.drop();
  await telegram?.close();
});
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  queue = new FakeQueue();
  marks.length = 0;
  telegram.calls.length = 0;
  refusals.clear();
  const { db } = client;
  await db.execute(sql`truncate telegram_chats, telegram_alerts, telegram_deliveries, outbox_cursors cascade`);
  await db.execute(sql`delete from outbox_events`);
  // The bot's cursor starts at the outbox's end on its first read.
  await feedAlerts(db, queue, new Date());
});
afterEach(() => vi.useRealTimers());

describe("a new market's alert", () => {
  it("reaches the channel and the chats that asked as its card once its first Canary results are stored, and nobody else", async () => {
    const { db } = client;
    await saveTelegramChat(db, 501, "private", { newStrategyAlerts: false, newMarketAlerts: true, marketFilters: {} });
    await saveTelegramChat(db, 502, "private", { newStrategyAlerts: false, newMarketAlerts: true, marketFilters: { minSolLiquidity: "10000000000", hideFlags: [] } });
    await saveTelegramChat(db, 503, "private", { newStrategyAlerts: true, newMarketAlerts: false, marketFilters: {} });
    await saveTelegramChat(db, -504, "group", { newStrategyAlerts: false, newMarketAlerts: true, marketFilters: { minSolLiquidity: "500000000", hideFlags: ["mint-authority"] } });

    const market = await newMarket("NewMarketWithResults");
    expect(await feedAlerts(db, queue, new Date())).toMatchObject({ events: 1, alerts: 1 });
    // The deadline waits on the queue for 5 minutes; nothing is sent yet.
    await consume();
    expect(sends()).toEqual([]);

    // Canary's first results come after 2 minutes: the alert goes out then, with them.
    vi.setSystemTime(at(2 * MINUTE));
    await firstResults(market);
    await feedAlerts(db, queue, new Date());
    await consume();
    expect(sends().map((c) => c.payload.chat_id).sort()).toEqual([CHANNEL, 501, -504].sort());
    const card = sendsTo(501)[0]!.payload as unknown as Message;
    expect(card.text.startsWith("New market on Pipeline, with Canary's first results.\n\nTAXD ")).toBe(true);
    expect(card.text).toContain(`Market ${market}`);
    expect(card.text).toContain("Canary, on the strategy version deployed in slot 525,467,612");
    expect(card.text.endsWith("Devnet.")).toBe(true);
    expect(card.link_preview_options).toEqual({ is_disabled: true });
    // The chat gets the card's buttons; the channel only its links, since a press there would post for every reader.
    expect((sendsTo(501)[0]!.payload.reply_markup as Message["reply_markup"])!.inline_keyboard.flat().map((b) => b.text)).toEqual(["Buy", "Sell", "Canary results", "Facts", "Explanation", "Watch", "Open in Aviary"]);
    expect((sendsTo(CHANNEL)[0]!.payload.reply_markup as Message["reply_markup"])!.inline_keyboard.flat().map((b) => b.text)).toEqual(["Buy", "Sell", "Open in Aviary"]);
    expect(sendsTo(CHANNEL)[0]!.payload.text).toBe(card.text);

    // The deadline comes and finds it sent.
    vi.setSystemTime(at(6 * MINUTE));
    await feedAlerts(db, queue, new Date());
    await consume();
    expect(sends()).toHaveLength(3);
    expect(queue.size).toBe(0);
  });

  it("goes out after 5 minutes saying tests are pending when its first Canary run has not finished", async () => {
    const { db } = client;
    await saveTelegramChat(db, 501, "private", { newStrategyAlerts: false, newMarketAlerts: true, marketFilters: {} });
    const market = await newMarket("NewMarketPending");
    await feedAlerts(db, queue, new Date());
    vi.setSystemTime(at(4 * MINUTE + 59_000));
    await consume();
    expect(sends()).toEqual([]);
    vi.setSystemTime(at(5 * MINUTE));
    await consume();
    expect(sends().map((c) => c.payload.chat_id)).toEqual([CHANNEL, 501]);
    const text = sends()[0]!.payload.text as string;
    expect(text.startsWith("New market on Pipeline. Canary's tests of it are pending.\n\n")).toBe(true);
    expect(text).toContain(`Market ${market}`);
    expect(text).toContain("Canary has not run on this market yet.");

    // Its results, stored later, send nothing more.
    vi.setSystemTime(at(7 * MINUTE));
    await firstResults(market);
    await feedAlerts(db, queue, new Date());
    await consume();
    expect(sends()).toHaveLength(2);
  });

  it("is not sent for a market the indexer found more than an hour after it was made, nor for its first results", async () => {
    const { db } = client;
    await saveTelegramChat(db, 501, "private", { newStrategyAlerts: false, newMarketAlerts: true, marketFilters: {} });
    const market = await newMarket("OldMarketFoundLate", { createdAt: at(-61 * MINUTE) });
    await firstResults(market);
    await feedAlerts(db, queue, new Date());
    vi.setSystemTime(at(10 * MINUTE));
    await feedAlerts(db, queue, new Date());
    await consume();
    expect(sends()).toEqual([]);
  });

  it("leaves out a chat whose filter hides one of the market's trust flags", async () => {
    const { db } = client;
    await saveTelegramChat(db, 501, "private", { newStrategyAlerts: false, newMarketAlerts: true, marketFilters: { minSolLiquidity: null, hideFlags: ["token-2022"] } });
    await saveTelegramChat(db, 502, "private", { newStrategyAlerts: false, newMarketAlerts: true, marketFilters: {} });
    await newMarket("FlaggedMarket", { token: FLAGGED_TOKEN });
    await feedAlerts(db, queue, new Date());
    vi.setSystemTime(at(5 * MINUTE));
    await consume();
    expect(sends().map((c) => c.payload.chat_id)).toEqual([CHANNEL, 502]);
  });
});

describe("a new strategy's alert", () => {
  it("reaches the channel and the chats with new-strategy alerts on, at once", async () => {
    const { db } = client;
    await saveTelegramChat(db, 503, "private", { newStrategyAlerts: true, newMarketAlerts: false, marketFilters: {} });
    await saveTelegramChat(db, 501, "private", { newStrategyAlerts: false, newMarketAlerts: true, marketFilters: {} });
    await db.update(strategies).set({ registeredAt: at(-MINUTE) }).where(sql`program = ${STRATEGY}`);
    try {
      await appendOutbox(db, { kind: "strategy_registered", subject: STRATEGY, slot: 1n, payload: { metadataUri: "https://example.org/tax.json" } });
      await feedAlerts(db, queue, new Date());
      await consume();
      expect(sends().map((c) => c.payload.chat_id)).toEqual([CHANNEL, 503]);
      expect((sends()[0]!.payload.text as string).startsWith("New strategy registered with Pipeline.\n\nStrategy ")).toBe(true);
    } finally {
      await db.update(strategies).set({ registeredAt: new Date("2026-11-01T00:00:00Z") }).where(sql`program = ${STRATEGY}`);
    }
  });
});

describe("an upgrade", () => {
  it("reaches the channel at once saying its tests are pending, and its results follow as a reply once the version's run ends", async () => {
    const { db } = client;
    const market = await newMarket("MarketBeforeUpgrade", { createdAt: new Date("2026-11-25T00:00:00Z") });
    await firstResults(market);
    vi.setSystemTime(at(MINUTE));
    await db.insert(programVersions).values({ program: STRATEGY, deploySlot: 530_000_000n, role: "strategy", executableSha256: "cd".repeat(32), blockTime: new Date() });
    try {
      await appendOutbox(db, { kind: "strategy_version", subject: STRATEGY, slot: 530_000_000n, payload: { deploySlot: "530000000", executableSha256: "cd".repeat(32), previousSlot: "525467612" } });
      await feedAlerts(db, queue, new Date());
      await consume();
      expect(sends().map((c) => c.payload.chat_id)).toEqual([CHANNEL]);
      const upgrade = sends()[0]!;
      expect((upgrade.payload.text as string).startsWith("Strategy upgraded: a new version is deployed.\n\n")).toBe(true);
      expect(upgrade.payload.text).toContain("tests and explanation for this version are pending.");

      // The new version's run: exit_queue goes from warn to pass, custom_instructions (only ever noted) to pass.
      vi.setSystemTime(at(4 * MINUTE));
      const version = { program: STRATEGY, deploySlot: 530_000_000n };
      const records = RECORDS.tax_demo!.map((r) => ({
        ...r,
        id: `${r.check}:${market}:530000000:2`,
        market,
        strategy: STRATEGY,
        strategy_version: { deploy_slot: 530_000_000, executable_sha256: "cd".repeat(32) },
        outcome: r.check === "exit_queue" || r.check === "custom_instructions" ? ("pass" as const) : r.outcome,
      }));
      const runId = await startCanaryRun(db, { version, trigger: "strategy_version", delayMs: 0, markets: [market] });
      await storeCanaryMarket(db, { runId, version, market, records, notes: [], rounds: 1, rpcRequests: 1, containerMs: 1 });
      await finishCanaryRun(db, runId);
      await feedAlerts(db, queue, new Date());
      await consume();
      expect(sends()).toHaveLength(2);
      const results = sends()[1]!;
      expect(results.payload.reply_parameters).toEqual({ message_id: upgrade.payload.message_id ?? expect.any(Number), allow_sending_without_reply: true });
      expect(results.payload.text).toContain("Changed from the version deployed in slot 525,467,612:");
      expect(results.payload.text).toContain("Five buyers leaving in turn (exit_queue): warn, now pass.");
      expect(results.payload.text).not.toContain("custom_instructions");
    } finally {
      await db.execute(sql`delete from canary_results where deploy_slot = 530000000`);
      await db.delete(programVersions).where(sql`deploy_slot = 530000000`);
    }
  });
});

// Each test here stores several Canary runs and reads the cards through the real routes: about 1.5 s alone, past
// vitest's 5 s default under a busy machine's load (a run at load 28 took 5.2 s), so they get room of their own.
describe("a watch list's alerts (#134)", { timeout: 20_000 }, () => {
  const V1 = 525_467_612n;
  const watch = (chat: number, address: string, kind: "market" | "strategy") => watchAddress(client.db, chat, chat < 0 ? "group" : "private", { address, kind }, 100);
  /** The message_id the fake Bot API gave the send `call`: its place among every call. */
  const messageIdOf = (call: { method: string; payload: Record<string, unknown> }) => telegram.calls.indexOf(call as (typeof telegram.calls)[number]) + 1;
  const textOf = (call: { payload: Record<string, unknown> }) => call.payload.text as string;

  /** A run of `program`'s version `deploySlot` on `market`, storing the tax demo's records with `outcomes` changed and every number moved by `nudge` (a tenth of it on a percentage). */
  async function canaryRun(market: string, deploySlot: bigint, n: number, options: { outcomes?: Record<string, CanaryRecord["outcome"]>; nudge?: number; trigger?: "sweep" | "strategy_version" } = {}) {
    const version = { program: STRATEGY, deploySlot };
    const records = RECORDS.tax_demo!.map((r) => ({
      ...r,
      id: `${r.check}:${market}:${deploySlot}:${n}`,
      market,
      strategy: STRATEGY,
      slot: r.slot + n,
      run_at: Math.floor(Date.now() / 1000),
      strategy_version: { deploy_slot: Number(deploySlot), executable_sha256: "cd".repeat(32) },
      outcome: options.outcomes?.[r.check] ?? r.outcome,
      // Moved numbers, and the reason that states them, as a later run of the same market writes them.
      numbers: options.nudge ? JSON.parse(JSON.stringify(r.numbers ?? {}).replace(/(":)(\d+)/g, (_, p: string, d: string) => `${p}${Number(d) + options.nudge!}`)) : r.numbers,
      reason: options.nudge ? r.reason.replace(/(\d+\.\d)%/g, (_, p: string) => `${(Number(p) + options.nudge! / 10).toFixed(1)}%`) : r.reason,
    }));
    const runId = await startCanaryRun(client.db, { version, trigger: options.trigger ?? "sweep", delayMs: 0, markets: [market] });
    await storeCanaryMarket(client.db, { runId, version, market, records, notes: [], rounds: 1, rpcRequests: 1, containerMs: 1 });
    await finishCanaryRun(client.db, runId);
  }

  it("sends an upgrade at once to the chats watching its strategy or one of its markets, and the results as a reply: whole to a strategy's watcher, one message naming its own markets to a chat watching several", async () => {
    const { db } = client;
    const [a, b, c] = [await newMarket("AWatched", { createdAt: new Date("2026-11-25T00:00:00Z") }), await newMarket("BWatched", { createdAt: new Date("2026-11-25T00:01:00Z") }), await newMarket("CWatched", { createdAt: new Date("2026-11-25T00:02:00Z") })];
    for (const m of [a, b, c]) await firstResults(m);
    await watch(801, STRATEGY, "strategy");
    await watch(-802, a, "market");
    await watch(-802, b, "market");
    await watch(803, addressOf("ElsewhereMarket"), "market");
    await saveTelegramChat(db, 804, "private", { newStrategyAlerts: true, newMarketAlerts: true, marketFilters: {} });
    vi.setSystemTime(at(MINUTE));
    await db.insert(programVersions).values({ program: STRATEGY, deploySlot: 532_000_000n, role: "strategy", executableSha256: "cd".repeat(32), blockTime: new Date() });
    try {
      await appendOutbox(db, { kind: "strategy_version", subject: STRATEGY, slot: 532_000_000n, payload: { deploySlot: "532000000", executableSha256: "cd".repeat(32), previousSlot: String(V1) } });
      await feedAlerts(db, queue, new Date());
      await consume();
      expect(sends().map((call) => call.payload.chat_id)).toEqual([CHANNEL, 801, -802]);
      for (const call of sends()) expect(textOf(call).startsWith("Strategy upgraded: a new version is deployed.\n\n")).toBe(true);
      // A watching chat's card keeps its buttons, Watch among them; the channel's has only its links.
      expect((sendsTo(801)[0]!.payload.reply_markup as Message["reply_markup"])!.inline_keyboard.flat().map((x) => x.text)).toContain("Watch");
      const upgradeIn = new Map(sends().map((call) => [call.payload.chat_id as number, messageIdOf(call)]));

      // The new version's run: a's exit_queue goes from warn to pass, b changes nothing, c (watched only by the strategy's watcher) becomes stranded.
      vi.setSystemTime(at(4 * MINUTE));
      await canaryRun(a, 532_000_000n, 2, { outcomes: { exit_queue: "pass" }, trigger: "strategy_version" });
      await canaryRun(b, 532_000_000n, 2, { trigger: "strategy_version" });
      await canaryRun(c, 532_000_000n, 2, { outcomes: { readable: "fail" }, trigger: "strategy_version" });
      telegram.calls.length = 0;
      // One run of the version over the three markets ends.
      const runId = await startCanaryRun(db, { version: { program: STRATEGY, deploySlot: 532_000_000n }, trigger: "strategy_version", delayMs: 0, markets: [a, b, c] });
      await finishCanaryRun(db, runId);
      await feedAlerts(db, queue, new Date());
      await consume();
      const results = sends().filter((call) => textOf(call).startsWith("Canary finished"));
      expect(results.map((call) => call.payload.chat_id)).toEqual([CHANNEL, 801, -802]);
      for (const call of results) expect(call.payload.reply_parameters).toEqual({ message_id: upgradeIn.get(call.payload.chat_id as number), allow_sending_without_reply: true });
      // The strategy's watcher gets what the channel gets: every market that changed.
      expect(textOf(sendsTo(801)[0]!)).toBe(textOf(sendsTo(CHANNEL)[0]!));
      expect(textOf(sendsTo(801)[0]!)).toContain("Reading the market (readable): pass, now fail. Its strategy's new version cannot read it: the market is stranded.");
      // The chat watching a and b gets one message naming both, and nothing of c.
      const own = textOf(sendsTo(-802)[0]!);
      expect(own).toContain("The markets this chat watches, against the version deployed in slot 525,467,612:");
      expect(own).toContain(`, market ${a.slice(0, 4)}...${a.slice(-4)}:\nFive buyers leaving in turn (exit_queue): warn, now pass.`);
      expect(own).toContain(`, market ${b.slice(0, 4)}...${b.slice(-4)}:\nNo outcome changed.`);
      expect(own).not.toContain(c.slice(0, 4));
      expect(sends().map((call) => call.payload.chat_id)).not.toContain(803);
      expect(sends().map((call) => call.payload.chat_id)).not.toContain(804);
    } finally {
      await db.execute(sql`delete from canary_results where deploy_slot = 532000000`);
      await db.delete(programVersions).where(sql`deploy_slot = 532000000`);
    }
  });

  it("sends nothing for a number that moves within the same outcome, and one alert for a run's changed outcome words, to the market's watchers alone", async () => {
    const { db } = client;
    const market = await newMarket("WatchedOutcomes", { createdAt: new Date("2026-11-25T00:00:00Z") });
    await firstResults(market);
    await watch(901, market, "market");
    await watch(902, STRATEGY, "strategy");
    await feedAlerts(db, queue, new Date());
    await consume();
    telegram.calls.length = 0;

    // The next run moves every number and keeps every outcome: nothing is sent.
    const costReason = async () => ((await (await deps().read(`/v1/markets/${market}/canary`)).json()) as { results: { check: string; reason: string }[] }).results.find((r) => r.check === "cost")!.reason;
    const before = await costReason();
    vi.setSystemTime(at(MINUTE));
    await canaryRun(market, V1, 2, { nudge: 7 });
    expect(await costReason()).not.toBe(before);
    expect(await feedAlerts(db, queue, new Date())).toMatchObject({ alerts: 0 });
    await consume();
    expect(sends()).toEqual([]);

    // Then exit_queue goes from warn to pass and cost from warn to fail in one run: one alert, naming both.
    vi.setSystemTime(at(2 * MINUTE));
    await canaryRun(market, V1, 3, { outcomes: { exit_queue: "pass", cost: "fail" } });
    await feedAlerts(db, queue, new Date());
    await consume();
    expect(sends().map((call) => call.payload.chat_id)).toEqual([901]);
    const text = textOf(sends()[0]!);
    expect(text.startsWith("Canary outcome changed on a market this chat watches.\n\nTAXD ")).toBe(true);
    expect(text).toMatch(/What a round trip costs \(cost\): warn, now fail\. .+\nRun on .+ on the strategy version deployed in slot 525,467,612\./);
    expect(text).toContain("Five buyers leaving in turn (exit_queue): warn, now pass.");
    expect((sends()[0]!.payload.reply_markup as Message["reply_markup"])!.inline_keyboard.flat().map((x) => x.text)).toEqual(["Canary results", "Unwatch", "Open in Aviary"]);

    // A change of custom_instructions alone, which is only ever noted, sends nothing.
    vi.setSystemTime(at(3 * MINUTE));
    await canaryRun(market, V1, 4, { outcomes: { exit_queue: "pass", cost: "fail", custom_instructions: "pass" } });
    await feedAlerts(db, queue, new Date());
    await consume();
    expect(sends()).toHaveLength(1);
  });

  it("puts a run's change that comes after the run's alert went out in an alert of its own, so it is not lost", async () => {
    const { db } = client;
    const market = await newMarket("WatchedLateChange", { createdAt: new Date("2026-11-25T00:00:00Z") });
    await watch(941, market, "market");
    await feedAlerts(db, queue, new Date());
    const change = (check: string, record: string) => appendOutbox(db, { kind: "canary_outcome_changed", subject: market, slot: 1n, payload: { program: STRATEGY, deploySlot: String(V1), check, from: "warn", to: "pass", reason: "", record, runId: "77" } });
    await change("cost", "late-a");
    await feedAlerts(db, queue, new Date());
    await consume();
    // The run's alert has gone out; a later change of the same run reaches the feed only now.
    await change("exit_queue", "late-b");
    await feedAlerts(db, queue, new Date());
    const keys = (await db.execute<{ key: string }>(sql`select key from telegram_alerts where subject = ${market} order by key`)).map((r) => r.key);
    expect(keys).toEqual([`outcome_change:${market}:77`, `outcome_change:${market}:record:late-b`]);
  });

  it("tells a market's watchers it is stranded, as the changed outcome of readable", async () => {
    const { db } = client;
    const market = await newMarket("WatchedStranded", { createdAt: new Date("2026-11-25T00:00:00Z") });
    await firstResults(market);
    await watch(911, market, "market");
    await feedAlerts(db, queue, new Date());
    vi.setSystemTime(at(MINUTE));
    await canaryRun(market, V1, 2, { outcomes: { readable: "fail" } });
    await feedAlerts(db, queue, new Date());
    await consume();
    const text = textOf(sendsTo(911)[0]!);
    expect(text).toContain("Reading the market (readable): pass, now fail.");
    expect(text).toContain("Its strategy's current version cannot read it: the market is stranded, and cannot be quoted or traded through Pipeline.");
  });

  it("sends a new market to the chats watching its strategy, with new-market alerts off", async () => {
    const { db } = client;
    await watch(921, STRATEGY, "strategy");
    await saveTelegramChat(db, 922, "private", { newStrategyAlerts: false, newMarketAlerts: true, marketFilters: { minSolLiquidity: "900000000000", hideFlags: [] } });
    await newMarket("NewForWatcher");
    await feedAlerts(db, queue, new Date());
    vi.setSystemTime(at(5 * MINUTE));
    await consume();
    expect(sends().map((call) => call.payload.chat_id)).toEqual([CHANNEL, 921]);
  });
});

describe("an upgrade's results", () => {
  it("wait for the upgrade's own alert to reach a chat, so they reply to it", async () => {
    const { db } = client;
    await db.insert(programVersions).values({ program: STRATEGY, deploySlot: 531_000_000n, role: "strategy", executableSha256: "aa".repeat(32), blockTime: new Date() });
    try {
      refusals.set(CHANNEL, [{ status: 429, description: "Too Many Requests: retry after 30", retry_after: 30 }]);
      await appendOutbox(db, { kind: "strategy_version", subject: STRATEGY, slot: 531_000_000n, payload: { deploySlot: "531000000", executableSha256: "aa".repeat(32), previousSlot: "525467612" } });
      await feedAlerts(db, queue, new Date());
      await consume();
      const runId = await startCanaryRun(db, { version: { program: STRATEGY, deploySlot: 531_000_000n }, trigger: "strategy_version", delayMs: 0, markets: [] });
      await finishCanaryRun(db, runId);
      await feedAlerts(db, queue, new Date());
      await consume();
      // The card is still waiting out Telegram's 30 s, so the results have sent nothing.
      expect(sends().filter((c) => (c.payload.text as string).startsWith("Canary finished"))).toEqual([]);
      vi.setSystemTime(Date.now() + 31_000);
      await consume();
      vi.setSystemTime(Date.now() + 31_000);
      await consume();
      const card = sends().find((c) => (c.payload.text as string).startsWith("Strategy upgraded"))!;
      const results = sends().find((c) => (c.payload.text as string).startsWith("Canary finished"))!;
      expect(sends().indexOf(results)).toBeGreaterThan(sends().indexOf(card));
      expect((results.payload.reply_parameters as { message_id: number }).message_id).toEqual(expect.any(Number));
    } finally {
      await db.delete(programVersions).where(sql`deploy_slot = 531000000`);
    }
  });
});

describe("an upgrade found late", () => {
  it("is not announced when its own version is older than an hour, even with a newer version recorded since", async () => {
    const { db } = client;
    await db.insert(programVersions).values([
      { program: STRATEGY, deploySlot: 528_000_000n, role: "strategy", executableSha256: "ee".repeat(32), blockTime: at(-5 * 60 * MINUTE) },
      { program: STRATEGY, deploySlot: 529_000_000n, role: "strategy", executableSha256: "ff".repeat(32), blockTime: at(-MINUTE) },
    ]);
    try {
      await appendOutbox(db, { kind: "strategy_version", subject: STRATEGY, slot: 528_000_000n, payload: { deploySlot: "528000000", executableSha256: "ee".repeat(32), previousSlot: "525467612" } });
      await appendOutbox(db, { kind: "strategy_version", subject: STRATEGY, slot: 529_000_000n, payload: { deploySlot: "529000000", executableSha256: "ff".repeat(32), previousSlot: "528000000" } });
      await feedAlerts(db, queue, new Date());
      expect((await db.execute<{ key: string }>(sql`select key from telegram_alerts order by key`)).map((r) => r.key)).toEqual([`upgrade:${STRATEGY}:529000000`]);
    } finally {
      await db.delete(programVersions).where(sql`deploy_slot in (528000000, 529000000)`);
    }
  });
});

describe("delivery, once per chat", () => {
  /** Thirty chats with new-market alerts on, and a market whose alert is due. */
  async function fanOutReady(label: string) {
    const { db } = client;
    for (let i = 0; i < 30; i++) await saveTelegramChat(db, 600 + i, "private", { newStrategyAlerts: false, newMarketAlerts: true, marketFilters: {} });
    await newMarket(label);
    await feedAlerts(db, queue, new Date());
    vi.setSystemTime(at(5 * MINUTE));
  }

  const everyChat = () => [CHANNEL, ...Array.from({ length: 30 }, (_, i) => 600 + i)].sort();
  const perChat = () => {
    const counts = new Map<number, number>();
    for (const c of sends()) counts.set(c.payload.chat_id as number, (counts.get(c.payload.chat_id as number) ?? 0) + 1);
    return counts;
  };

  it("sends each chat its alert and no chat a second one when the consumer stops in the middle of a fan-out and starts again", async () => {
    await fanOutReady("StoppedMidFanOut");
    // The fan-out: one message becomes a delivery per chat.
    const [alert] = queue.take(1);
    await consumeAlerts([alert!], deps());
    expect(queue.size).toBe(31);

    // The first consumer: one delivery is marked sent but its acknowledgement never reaches the queue, and
    // the consumer stops while it waits to send the sixth, holding that delivery's claim.
    const batch = queue.take(10);
    queue.lostAcks.add(JSON.stringify(batch[2]!.body));
    let waits = 0;
    const stopsAtSixth = deps({ sleep: (ms) => (++waits === 5 ? new Promise<void>(() => {}) : Promise.resolve(void vi.setSystemTime(Date.now() + ms))) });
    void consumeAlerts(batch, stopsAtSixth);
    await vi.waitFor(() => expect(sends()).toHaveLength(5), { timeout: 30_000, interval: 20 });
    queue.stopped();

    // A new consumer starts: everything comes back, and the held claim runs out within its lease.
    await consume();
    vi.setSystemTime(Date.now() + 61_000);
    await consume();
    expect([...perChat().keys()].sort()).toEqual(everyChat());
    expect([...perChat().values()].every((n) => n === 1)).toBe(true);
    expect(await client.db.select().from(telegramDeliveries).where(sql`status <> 'sent'`)).toEqual([]);
  });

  it("sends each chat its alert when the consumer stops between the fan-out and queueing the deliveries", async () => {
    await fanOutReady("StoppedAfterFanOut");
    queue.failNextSendBatch = true;
    await consume();
    // Fanned out, but no delivery is on the queue: the alert's retry finds it fanned out.
    expect(sends()).toEqual([]);
    vi.setSystemTime(Date.now() + 10_000);
    await consume();
    expect(sends()).toEqual([]);
    // The fan-out told the indexer its deliveries are unsent until the resend time, which a drain also names.
    expect(marks[0]).toEqual(at(5 * MINUTE + 2 * MINUTE));
    // And again when the alert's retry found it fanned out with its deliveries unsent.
    expect(marks.at(-1)).toEqual(at(5 * MINUTE + 10_000 + 2 * MINUTE));
    expect((await feedAlerts(client.db, queue, new Date())).nextAt).toEqual(at(7 * MINUTE));
    // The feeder puts unsent deliveries back on the queue once they have waited past the resend time.
    vi.setSystemTime(Date.now() + 2 * MINUTE);
    await feedAlerts(client.db, queue, new Date());
    await consume();
    expect([...perChat().keys()].sort()).toEqual(everyChat());
    expect([...perChat().values()].every((n) => n === 1)).toBe(true);
    // All sent, the indexer has nothing to come back for.
    expect((await feedAlerts(client.db, queue, new Date())).nextAt).toBeNull();
  });

  it("honours a 429's wait, and sends that chat once", async () => {
    await fanOutReady("RateLimited");
    refusals.set(605, [{ status: 429, description: "Too Many Requests: retry after 3", retry_after: 3 }]);
    await consume();
    expect(sendsTo(605)).toHaveLength(1);
    expect(queue.waiting.map((m) => m.body)).toEqual([{ type: "deliver", key: expect.stringMatching(/^new_market:/), chat: 605 }]);
    // Put back for Telegram's 3 seconds from the refusal; later sends to other chats have moved the clock on since.
    expect(queue.waiting[0]!.at - Date.now()).toBeGreaterThan(0);
    expect(queue.waiting[0]!.at - Date.now()).toBeLessThan(3_000);
    vi.setSystemTime(Date.now() + 3_000);
    await consume();
    expect(sendsTo(605)).toHaveLength(2);
    expect(perChat().get(605)).toBe(2);
    expect(await client.db.select().from(telegramDeliveries).where(sql`status <> 'sent'`)).toEqual([]);
  });

  it("forgets a chat that blocked the bot, and ends a delivery Telegram refuses for good", async () => {
    await fanOutReady("Refused");
    refusals.set(606, [{ status: 403, description: "Forbidden: bot was blocked by the user" }]);
    refusals.set(607, [{ status: 400, description: "Bad Request: not enough rights to send text messages to the chat" }]);
    await consume();
    expect(await readTelegramChat(client.db, 606)).toBeNull();
    expect(await readTelegramChat(client.db, 607)).not.toBeNull();
    expect(await client.db.select({ chat: telegramDeliveries.chatId, status: telegramDeliveries.status }).from(telegramDeliveries).where(sql`status <> 'sent'`)).toEqual([{ chat: 607, status: "refused" }]);
    expect(queue.size).toBe(0);
  });

  it("follows a basic group upgraded to a supergroup to its new id, and keeps its alerts there", async () => {
    const { db } = client;
    await saveTelegramChat(db, -700, "group", { newStrategyAlerts: false, newMarketAlerts: true, marketFilters: {} });
    refusals.set(-700, [{ status: 400, description: "Bad Request: group chat was upgraded to a supergroup chat", migrate_to_chat_id: -1000000000700 }]);
    await newMarket("MovedGroup");
    await feedAlerts(db, queue, new Date());
    vi.setSystemTime(at(5 * MINUTE));
    await consume();
    expect(sendsTo(-1000000000700)).toHaveLength(1);
    expect(await readTelegramChat(db, -700)).toBeNull();
    expect(await readTelegramChat(db, -1000000000700)).toMatchObject({ newMarketAlerts: true });
    expect(await client.db.select({ chat: telegramDeliveries.chatId, status: telegramDeliveries.status }).from(telegramDeliveries).where(sql`chat_id in (-700, -1000000000700)`)).toEqual([{ chat: -1000000000700, status: "sent" }]);
  });

  it("queues every delivery even when telling the indexer they are pending fails", async () => {
    await fanOutReady("IndexerUnreachable");
    await consume(deps({ pending: () => Promise.reject(new Error("the indexer did not answer")) }));
    expect([...perChat().keys()].sort()).toEqual(everyChat());
  });

  it("keeps Telegram's sending ceilings: one message a second to a chat, at most 25 a second in all", async () => {
    await fanOutReady("Paced");
    const times: number[] = [];
    const d = deps();
    const send = d.api.sendMessage.bind(d.api);
    d.api.sendMessage = ((...args: Parameters<typeof send>) => {
      times.push(Date.now());
      return send(...args);
    }) as typeof send;
    await consume(d);
    expect(times).toHaveLength(31);
    for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(40);
  });
});

describe("the channel's id", () => {
  it("is read from TELEGRAM_CHANNEL_ID, and none for an empty or malformed one", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(channelOf({ TELEGRAM_CHANNEL_ID: "-1005719878831" })).toBe(CHANNEL);
    expect(channelOf({ TELEGRAM_CHANNEL_ID: "" })).toBeNull();
    expect(channelOf({ TELEGRAM_CHANNEL_ID: "@aviarytrade" })).toBeNull();
  });
});

describe("the alerts' logs", () => {
  it("hold the message's type, the alert's key, the chat and the outcome, and never a message's text", async () => {
    const lines: unknown[][] = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => void lines.push(args));
    await saveTelegramChat(client.db, 501, "private", { newStrategyAlerts: false, newMarketAlerts: true, marketFilters: {} });
    await newMarket("Logged");
    await feedAlerts(client.db, queue, new Date());
    vi.setSystemTime(at(5 * MINUTE));
    await consume();
    vi.restoreAllMocks();
    const text = JSON.stringify(lines);
    expect(text).not.toContain("New market on Pipeline");
    expect(text).not.toContain("TAXD");
    expect(lines.map((l) => (l[1] as { outcome: string }).outcome)).toEqual(["fanned out to 2", "sent", "sent"]);
  });
});
