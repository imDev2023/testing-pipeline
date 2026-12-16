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
/** The database's own tables, every one emptied before each test. */
let tables: string[];

/** A Telegram refusal a chat's next send gets. */
type Refusal = { status: number; description: string; retry_after?: number; migrate_to_chat_id?: number };

/**
 * A queue with Cloudflare Queues' rules: `take` hands a consumer the due messages, which stay out of the
 * queue until acknowledged (gone), retried (back after their delay), or the consumer stops (`stopped`:
 * back at once). `loseAckOf` makes the queue never hear one message's acknowledgement, as when a consumer
 * stops between marking a delivery sent and acknowledging its message. `open` says whether its test still runs.
 */
class FakeQueue {
  private next = 1;
  readonly waiting: { id: number; body: AlertQueueMessage; attempts: number; at: number }[] = [];
  readonly held = new Map<number, { id: number; body: AlertQueueMessage; attempts: number; at: number }>();
  readonly lostAcks = new Set<string>();
  failNextSendBatch = false;

  constructor(private readonly open: () => void) {}

  async send(body: AlertQueueMessage, options?: { delaySeconds?: number }) {
    this.open();
    this.waiting.push({ id: this.next++, body, attempts: 0, at: Date.now() + (options?.delaySeconds ?? 0) * 1000 });
  }

  async sendBatch(messages: Iterable<{ body: AlertQueueMessage; delaySeconds?: number }>) {
    this.open();
    if (this.failNextSendBatch) {
      this.failNextSendBatch = false;
      throw new Error("the queue refused the batch");
    }
    for (const m of messages) await this.send(m.body, { delaySeconds: m.delaySeconds ?? 0 });
  }

  /** Up to `size` messages due now, as one batch. */
  take(size = 10): QueuedAlert[] {
    this.open();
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
          this.open();
          if (this.lostAcks.delete(tag)) return;
          this.held.delete(m.id);
        },
        retry: (options?: { delaySeconds?: number }) => {
          this.open();
          this.held.delete(m.id);
          this.waiting.push({ ...m, at: Date.now() + (options?.delaySeconds ?? 0) * 1000 });
        },
      };
    });
  }

  /** The consumer stopped: whatever it held and did not acknowledge comes back. */
  stopped() {
    this.open();
    for (const m of this.held.values()) this.waiting.push({ ...m, at: Date.now() });
    this.held.clear();
  }

  get size() {
    return this.waiting.length + this.held.size;
  }
}

/**
 * One test's own state (#438): its database connection, queue, Bot API, the chats' refusals, what the consumer
 * told the indexer, and its hold on the clock, which stands at NOW until the test moves it. Vitest moves on from
 * a test past its time limit while the test's own code goes on running, so a world is closed when its test ends:
 * its connection is ended, its Bot API stops answering, and its queue, reads, waits and clock refuse, so a
 * test that ran out of time fails at its next step and never reaches the next test's state.
 */
class World {
  private closed = false;
  private readonly client = createDb(database.url);
  private bot: Awaited<ReturnType<typeof fakeTelegram>> | null = null;
  readonly db: Db = this.client.db;
  readonly queue = new FakeQueue(() => this.open());
  /** Chats whose next send Telegram refuses, with the refusal, once each. */
  readonly refusals = new Map<number, Refusal[]>();
  /** What the consumer told the indexer about unsent deliveries. */
  readonly marks: Date[] = [];

  /**
   * Readies the world: its Bot API, the database emptied and seeded, and the bot's cursor at the outbox's end, as on
   * its first read. A world closed meanwhile (its hook ran out of time) stops at its next step.
   */
  async ready(): Promise<void> {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    const bot = await fakeTelegram((call) => (call.method === "sendMessage" ? (this.refusals.get(call.payload.chat_id as number)?.shift() ?? null) : null));
    if (this.closed) await bot.close();
    this.open();
    this.bot = bot;
    await this.db.execute(sql.raw(`truncate ${tables.map((t) => `"${t}"`).join(", ")} restart identity cascade`));
    await seed(this.db);
    await this.feed();
  }

  /** The fake Bot API, with every call the bot made of it. */
  get telegram(): Awaited<ReturnType<typeof fakeTelegram>> {
    if (!this.bot) throw new Error("the world is not ready");
    return this.bot;
  }

  /** Throws once the world's test has ended. */
  open(): void {
    if (this.closed) throw new Error("this test has ended: its state is closed (#438)");
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    vi.restoreAllMocks();
    vi.useRealTimers();
    await Promise.all([this.client.close(), this.bot?.close()]);
  }

  /** Moves the clock to `at`. */
  setTime(at: Date | number): void {
    this.open();
    vi.setSystemTime(at);
  }

  /** Moves the clock on by `ms`. */
  advance(ms: number): void {
    this.setTime(Date.now() + ms);
  }

  env(overrides: Partial<Bindings> = {}): Bindings {
    return bindings({ databaseUrl: database.url, rpcUrl: "http://127.0.0.1:9/unused", AVIARY_ORIGIN: ORIGIN, TELEGRAM_CHANNEL_ID: String(CHANNEL), ...overrides });
  }

  deps(extra: Partial<AlertDeps> = {}): AlertDeps {
    const e = this.env();
    const { ctx } = executionContext();
    return {
      db: this.db,
      queue: this.queue,
      read: (path) => {
        this.open();
        return Promise.resolve(app.request(path, { headers: { "cf-connecting-ip": "telegram:alerts" } }, e, ctx));
      },
      api: new Api("7000000000:test-token", { apiRoot: this.telegram.url }),
      origin: ORIGIN,
      channelId: channelOf(e),
      now: () => new Date(),
      // Waiting moves the clock on, as the real wait would, at once.
      sleep: async (ms) => this.advance(ms),
      pacer: new SendPacer(),
      pending: async (at) => {
        this.open();
        this.marks.push(at);
      },
      ...extra,
    };
  }

  /** Hands the consumer every due message, a batch at a time, until none is due. */
  async consume(d: AlertDeps = this.deps()): Promise<void> {
    for (let batch = this.queue.take(); batch.length; batch = this.queue.take()) await consumeAlerts(batch, d);
  }

  /** Reads the outbox into alerts, as the indexer's feeder does, at the clock's time. */
  async feed() {
    this.open();
    return feedAlerts(this.db, this.queue, new Date());
  }

  sends() {
    return this.telegram.calls.filter((c) => c.method === "sendMessage");
  }

  sendsTo(chat: number) {
    return this.sends().filter((c) => c.payload.chat_id === chat);
  }

  /** A market created on chain at `createdAt`, with its mints, as the indexer records it, and its outbox event. */
  async newMarket(label: string, options: { createdAt?: Date; solLamports?: string; token?: string } = {}): Promise<string> {
    const address = addressOf(label);
    await this.db.insert(markets).values({ address, strategyProgram: STRATEGY, marketState: address, createdBy: CREATOR, createdAt: options.createdAt ?? new Date() });
    await this.db.insert(marketMints).values([
      { market: address, position: 0, mint: options.token ?? TOKEN, vault: null, vaultAmount: "64870062669" },
      { market: address, position: 1, mint: WSOL, vault: null, vaultAmount: options.solLamports ?? "770771573" },
    ]);
    await appendOutbox(this.db, { kind: "market_created", subject: address, slot: 1n, payload: { strategy: STRATEGY } });
    return address;
  }

  /** Canary's first results for `market`, stored as a `CanaryRun` stores them, which writes their outbox event. */
  async firstResults(market: string): Promise<void> {
    const version = { program: STRATEGY, deploySlot: 525_467_612n };
    const records = RECORDS.tax_demo!.map((r) => ({ ...r, id: `${r.check}:${market}:525467612:1`, market, strategy: STRATEGY }));
    const runId = await startCanaryRun(this.db, { version, trigger: "market_created", delayMs: 0, markets: [market] });
    await storeCanaryMarket(this.db, { runId, version, market, records, notes: [], rounds: 1, rpcRequests: 1, containerMs: 1 });
  }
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
  const client = createDb(database.url);
  try {
    tables = (await client.db.execute<{ tablename: string }>(sql`select tablename from pg_tables where schemaname = 'public' order by tablename`)).map((r) => r.tablename);
  } finally {
    await client.close();
  }
});
afterAll(async () => {
  await database?.drop();
});

/**
 * Each test gets its own world, readied in its own hook (with the hook's time limit, not the test's) and put on the
 * test's context before any wait, so it is closed when the test ends whether it passed, failed or ran out of time,
 * even in the middle of being readied.
 */
type WorldContext = { world: World };
beforeEach<WorldContext>(async (context) => {
  context.world = new World();
  await context.world.ready();
});
afterEach<WorldContext>(async ({ world }) => {
  await world.close();
});

describe("a new market's alert", () => {
  it<WorldContext>("reaches the channel and the chats that asked as its card once its first Canary results are stored, and nobody else", async ({ world }) => {
    const { db } = world;
    await saveTelegramChat(db, 501, "private", { newStrategyAlerts: false, newMarketAlerts: true, marketFilters: {} });
    await saveTelegramChat(db, 502, "private", { newStrategyAlerts: false, newMarketAlerts: true, marketFilters: { minSolLiquidity: "10000000000", hideFlags: [] } });
    await saveTelegramChat(db, 503, "private", { newStrategyAlerts: true, newMarketAlerts: false, marketFilters: {} });
    await saveTelegramChat(db, -504, "group", { newStrategyAlerts: false, newMarketAlerts: true, marketFilters: { minSolLiquidity: "500000000", hideFlags: ["mint-authority"] } });

    const market = await world.newMarket("NewMarketWithResults");
    expect(await world.feed()).toMatchObject({ events: 1, alerts: 1 });
    // The deadline waits on the queue for 5 minutes; nothing is sent yet.
    await world.consume();
    expect(world.sends()).toEqual([]);

    // Canary's first results come after 2 minutes: the alert goes out then, with them.
    world.setTime(at(2 * MINUTE));
    await world.firstResults(market);
    await world.feed();
    await world.consume();
    expect(world.sends().map((c) => c.payload.chat_id).sort()).toEqual([CHANNEL, 501, -504].sort());
    const card = world.sendsTo(501)[0]!.payload as unknown as Message;
    expect(card.text.startsWith("New market on Pipeline, with Canary's first results.\n\nTAXD ")).toBe(true);
    expect(card.text).toContain(`Market ${market}`);
    expect(card.text).toContain("Canary, on the strategy version deployed in slot 525,467,612");
    expect(card.text.endsWith("Devnet.")).toBe(true);
    expect(card.link_preview_options).toEqual({ is_disabled: true });
    // The chat gets the card's buttons; the channel only its links, since a press there would post for every reader.
    expect((world.sendsTo(501)[0]!.payload.reply_markup as Message["reply_markup"])!.inline_keyboard.flat().map((b) => b.text)).toEqual(["Buy", "Sell", "Canary results", "Facts", "Explanation", "Watch", "Open in Aviary"]);
    expect((world.sendsTo(CHANNEL)[0]!.payload.reply_markup as Message["reply_markup"])!.inline_keyboard.flat().map((b) => b.text)).toEqual(["Buy", "Sell", "Open in Aviary"]);
    expect(world.sendsTo(CHANNEL)[0]!.payload.text).toBe(card.text);

    // The deadline comes and finds it sent.
    world.setTime(at(6 * MINUTE));
    await world.feed();
    await world.consume();
    expect(world.sends()).toHaveLength(3);
    expect(world.queue.size).toBe(0);
  });

  it<WorldContext>("goes out after 5 minutes saying tests are pending when its first Canary run has not finished", async ({ world }) => {
    const { db } = world;
    await saveTelegramChat(db, 501, "private", { newStrategyAlerts: false, newMarketAlerts: true, marketFilters: {} });
    const market = await world.newMarket("NewMarketPending");
    await world.feed();
    world.setTime(at(4 * MINUTE + 59_000));
    await world.consume();
    expect(world.sends()).toEqual([]);
    world.setTime(at(5 * MINUTE));
    await world.consume();
    expect(world.sends().map((c) => c.payload.chat_id)).toEqual([CHANNEL, 501]);
    const text = world.sends()[0]!.payload.text as string;
    expect(text.startsWith("New market on Pipeline. Canary's tests of it are pending.\n\n")).toBe(true);
    expect(text).toContain(`Market ${market}`);
    expect(text).toContain("Canary has not run on this market yet.");

    // Its results, stored later, send nothing more.
    world.setTime(at(7 * MINUTE));
    await world.firstResults(market);
    await world.feed();
    await world.consume();
    expect(world.sends()).toHaveLength(2);
  });

  it<WorldContext>("is not sent for a market the indexer found more than an hour after it was made, nor for its first results", async ({ world }) => {
    const { db } = world;
    await saveTelegramChat(db, 501, "private", { newStrategyAlerts: false, newMarketAlerts: true, marketFilters: {} });
    const market = await world.newMarket("OldMarketFoundLate", { createdAt: at(-61 * MINUTE) });
    await world.firstResults(market);
    await world.feed();
    world.setTime(at(10 * MINUTE));
    await world.feed();
    await world.consume();
    expect(world.sends()).toEqual([]);
  });

  it<WorldContext>("leaves out a chat whose filter hides one of the market's trust flags", async ({ world }) => {
    const { db } = world;
    await saveTelegramChat(db, 501, "private", { newStrategyAlerts: false, newMarketAlerts: true, marketFilters: { minSolLiquidity: null, hideFlags: ["token-2022"] } });
    await saveTelegramChat(db, 502, "private", { newStrategyAlerts: false, newMarketAlerts: true, marketFilters: {} });
    await world.newMarket("FlaggedMarket", { token: FLAGGED_TOKEN });
    await world.feed();
    world.setTime(at(5 * MINUTE));
    await world.consume();
    expect(world.sends().map((c) => c.payload.chat_id)).toEqual([CHANNEL, 502]);
  });
});

describe("a new strategy's alert", () => {
  it<WorldContext>("reaches the channel and the chats with new-strategy alerts on, at once", async ({ world }) => {
    const { db } = world;
    await saveTelegramChat(db, 503, "private", { newStrategyAlerts: true, newMarketAlerts: false, marketFilters: {} });
    await saveTelegramChat(db, 501, "private", { newStrategyAlerts: false, newMarketAlerts: true, marketFilters: {} });
    await db.update(strategies).set({ registeredAt: at(-MINUTE) }).where(sql`program = ${STRATEGY}`);
    await appendOutbox(db, { kind: "strategy_registered", subject: STRATEGY, slot: 1n, payload: { metadataUri: "https://example.org/tax.json" } });
    await world.feed();
    await world.consume();
    expect(world.sends().map((c) => c.payload.chat_id)).toEqual([CHANNEL, 503]);
    expect((world.sends()[0]!.payload.text as string).startsWith("New strategy registered with Pipeline.\n\nStrategy ")).toBe(true);
  });
});

describe("an upgrade", () => {
  it<WorldContext>("reaches the channel at once saying its tests are pending, and its results follow as a reply once the version's run ends", async ({ world }) => {
    const { db } = world;
    const market = await world.newMarket("MarketBeforeUpgrade", { createdAt: new Date("2026-11-25T00:00:00Z") });
    await world.firstResults(market);
    world.setTime(at(MINUTE));
    await db.insert(programVersions).values({ program: STRATEGY, deploySlot: 530_000_000n, role: "strategy", executableSha256: "cd".repeat(32), blockTime: new Date() });
    await appendOutbox(db, { kind: "strategy_version", subject: STRATEGY, slot: 530_000_000n, payload: { deploySlot: "530000000", executableSha256: "cd".repeat(32), previousSlot: "525467612" } });
    await world.feed();
    await world.consume();
    expect(world.sends().map((c) => c.payload.chat_id)).toEqual([CHANNEL]);
    const upgrade = world.sends()[0]!;
    expect((upgrade.payload.text as string).startsWith("Strategy upgraded: a new version is deployed.\n\n")).toBe(true);
    expect(upgrade.payload.text).toContain("tests and explanation for this version are pending.");

    // The new version's run: exit_queue goes from warn to pass, custom_instructions (only ever noted) to pass.
    world.setTime(at(4 * MINUTE));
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
    await world.feed();
    await world.consume();
    expect(world.sends()).toHaveLength(2);
    const results = world.sends()[1]!;
    expect(results.payload.reply_parameters).toEqual({ message_id: upgrade.payload.message_id ?? expect.any(Number), allow_sending_without_reply: true });
    expect(results.payload.text).toContain("Changed from the version deployed in slot 525,467,612:");
    expect(results.payload.text).toContain("Five buyers leaving in turn (exit_queue): warn, now pass.");
    expect(results.payload.text).not.toContain("custom_instructions");
  });
});

// Each test here stores several Canary runs and reads the cards through the real routes: about 1.5 s alone, past
// vitest's 5 s default under a busy machine's load (a run at load 28 took 5.2 s), so they get room of their own.
describe("a watch list's alerts (#134)", { timeout: 20_000 }, () => {
  const V1 = 525_467_612n;
  const watch = (world: World, chat: number, address: string, kind: "market" | "strategy") => watchAddress(world.db, chat, chat < 0 ? "group" : "private", { address, kind }, 100);
  /** The message_id the fake Bot API gave the send `call`: its place among every call. */
  const messageIdOf = (world: World, call: { method: string; payload: Record<string, unknown> }) => world.telegram.calls.indexOf(call as (typeof world.telegram.calls)[number]) + 1;
  const textOf = (call: { payload: Record<string, unknown> }) => call.payload.text as string;

  /** A run of `program`'s version `deploySlot` on `market`, storing the tax demo's records with `outcomes` changed and every number moved by `nudge` (a tenth of it on a percentage). */
  async function canaryRun(world: World, market: string, deploySlot: bigint, n: number, options: { outcomes?: Record<string, CanaryRecord["outcome"]>; nudge?: number; trigger?: "sweep" | "strategy_version" } = {}) {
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
    const runId = await startCanaryRun(world.db, { version, trigger: options.trigger ?? "sweep", delayMs: 0, markets: [market] });
    await storeCanaryMarket(world.db, { runId, version, market, records, notes: [], rounds: 1, rpcRequests: 1, containerMs: 1 });
    await finishCanaryRun(world.db, runId);
  }

  it<WorldContext>("sends an upgrade at once to the chats watching its strategy or one of its markets, and the results as a reply: whole to a strategy's watcher, one message naming its own markets to a chat watching several", async ({ world }) => {
    const { db } = world;
    const [a, b, c] = [await world.newMarket("AWatched", { createdAt: new Date("2026-11-25T00:00:00Z") }), await world.newMarket("BWatched", { createdAt: new Date("2026-11-25T00:01:00Z") }), await world.newMarket("CWatched", { createdAt: new Date("2026-11-25T00:02:00Z") })];
    for (const m of [a, b, c]) await world.firstResults(m);
    await watch(world, 801, STRATEGY, "strategy");
    await watch(world, -802, a, "market");
    await watch(world, -802, b, "market");
    await watch(world, 803, addressOf("ElsewhereMarket"), "market");
    await saveTelegramChat(db, 804, "private", { newStrategyAlerts: true, newMarketAlerts: true, marketFilters: {} });
    world.setTime(at(MINUTE));
    await db.insert(programVersions).values({ program: STRATEGY, deploySlot: 532_000_000n, role: "strategy", executableSha256: "cd".repeat(32), blockTime: new Date() });
    await appendOutbox(db, { kind: "strategy_version", subject: STRATEGY, slot: 532_000_000n, payload: { deploySlot: "532000000", executableSha256: "cd".repeat(32), previousSlot: String(V1) } });
    await world.feed();
    await world.consume();
    expect(world.sends().map((call) => call.payload.chat_id)).toEqual([CHANNEL, 801, -802]);
    for (const call of world.sends()) expect(textOf(call).startsWith("Strategy upgraded: a new version is deployed.\n\n")).toBe(true);
    // A watching chat's card keeps its buttons, Watch among them; the channel's has only its links.
    expect((world.sendsTo(801)[0]!.payload.reply_markup as Message["reply_markup"])!.inline_keyboard.flat().map((x) => x.text)).toContain("Watch");
    const upgradeIn = new Map(world.sends().map((call) => [call.payload.chat_id as number, messageIdOf(world, call)]));

    // The new version's run: a's exit_queue goes from warn to pass, b changes nothing, c (watched only by the strategy's watcher) becomes stranded.
    world.setTime(at(4 * MINUTE));
    await canaryRun(world, a, 532_000_000n, 2, { outcomes: { exit_queue: "pass" }, trigger: "strategy_version" });
    await canaryRun(world, b, 532_000_000n, 2, { trigger: "strategy_version" });
    await canaryRun(world, c, 532_000_000n, 2, { outcomes: { readable: "fail" }, trigger: "strategy_version" });
    world.telegram.calls.length = 0;
    // One run of the version over the three markets ends.
    const runId = await startCanaryRun(db, { version: { program: STRATEGY, deploySlot: 532_000_000n }, trigger: "strategy_version", delayMs: 0, markets: [a, b, c] });
    await finishCanaryRun(db, runId);
    await world.feed();
    await world.consume();
    const results = world.sends().filter((call) => textOf(call).startsWith("Canary finished"));
    expect(results.map((call) => call.payload.chat_id)).toEqual([CHANNEL, 801, -802]);
    for (const call of results) expect(call.payload.reply_parameters).toEqual({ message_id: upgradeIn.get(call.payload.chat_id as number), allow_sending_without_reply: true });
    // The strategy's watcher gets what the channel gets: every market that changed.
    expect(textOf(world.sendsTo(801)[0]!)).toBe(textOf(world.sendsTo(CHANNEL)[0]!));
    expect(textOf(world.sendsTo(801)[0]!)).toContain("Reading the market (readable): pass, now fail. Its strategy's new version cannot read it: the market is stranded.");
    // The chat watching a and b gets one message naming both, and nothing of c.
    const own = textOf(world.sendsTo(-802)[0]!);
    expect(own).toContain("The markets this chat watches, against the version deployed in slot 525,467,612:");
    expect(own).toContain(`, market ${a.slice(0, 4)}...${a.slice(-4)}:\nFive buyers leaving in turn (exit_queue): warn, now pass.`);
    expect(own).toContain(`, market ${b.slice(0, 4)}...${b.slice(-4)}:\nNo outcome changed.`);
    expect(own).not.toContain(c.slice(0, 4));
    expect(world.sends().map((call) => call.payload.chat_id)).not.toContain(803);
    expect(world.sends().map((call) => call.payload.chat_id)).not.toContain(804);
  });

  it<WorldContext>("sends nothing for a number that moves within the same outcome, and one alert for a run's changed outcome words, to the market's watchers alone", async ({ world }) => {
    const market = await world.newMarket("WatchedOutcomes", { createdAt: new Date("2026-11-25T00:00:00Z") });
    await world.firstResults(market);
    await watch(world, 901, market, "market");
    await watch(world, 902, STRATEGY, "strategy");
    await world.feed();
    await world.consume();
    world.telegram.calls.length = 0;

    // The next run moves every number and keeps every outcome: nothing is sent.
    const costReason = async () => ((await (await world.deps().read(`/v1/markets/${market}/canary`)).json()) as { results: { check: string; reason: string }[] }).results.find((r) => r.check === "cost")!.reason;
    const before = await costReason();
    world.setTime(at(MINUTE));
    await canaryRun(world, market, V1, 2, { nudge: 7 });
    expect(await costReason()).not.toBe(before);
    expect(await world.feed()).toMatchObject({ alerts: 0 });
    await world.consume();
    expect(world.sends()).toEqual([]);

    // Then exit_queue goes from warn to pass and cost from warn to fail in one run: one alert, naming both.
    world.setTime(at(2 * MINUTE));
    await canaryRun(world, market, V1, 3, { outcomes: { exit_queue: "pass", cost: "fail" } });
    await world.feed();
    await world.consume();
    expect(world.sends().map((call) => call.payload.chat_id)).toEqual([901]);
    const text = textOf(world.sends()[0]!);
    expect(text.startsWith("Canary outcome changed on a market this chat watches.\n\nTAXD ")).toBe(true);
    expect(text).toMatch(/What a round trip costs \(cost\): warn, now fail\. .+\nRun on .+ on the strategy version deployed in slot 525,467,612\./);
    expect(text).toContain("Five buyers leaving in turn (exit_queue): warn, now pass.");
    expect((world.sends()[0]!.payload.reply_markup as Message["reply_markup"])!.inline_keyboard.flat().map((x) => x.text)).toEqual(["Canary results", "Unwatch", "Open in Aviary"]);

    // A change of custom_instructions alone, which is only ever noted, sends nothing.
    world.setTime(at(3 * MINUTE));
    await canaryRun(world, market, V1, 4, { outcomes: { exit_queue: "pass", cost: "fail", custom_instructions: "pass" } });
    await world.feed();
    await world.consume();
    expect(world.sends()).toHaveLength(1);
  });

  it<WorldContext>("puts a run's change that comes after the run's alert went out in an alert of its own, so it is not lost", async ({ world }) => {
    const { db } = world;
    const market = await world.newMarket("WatchedLateChange", { createdAt: new Date("2026-11-25T00:00:00Z") });
    await watch(world, 941, market, "market");
    await world.feed();
    const change = (check: string, record: string) => appendOutbox(db, { kind: "canary_outcome_changed", subject: market, slot: 1n, payload: { program: STRATEGY, deploySlot: String(V1), check, from: "warn", to: "pass", reason: "", record, runId: "77" } });
    await change("cost", "late-a");
    await world.feed();
    await world.consume();
    // The run's alert has gone out; a later change of the same run reaches the feed only now.
    await change("exit_queue", "late-b");
    await world.feed();
    const keys = (await db.execute<{ key: string }>(sql`select key from telegram_alerts where subject = ${market} order by key`)).map((r) => r.key);
    expect(keys).toEqual([`outcome_change:${market}:77`, `outcome_change:${market}:record:late-b`]);
  });

  it<WorldContext>("tells a market's watchers it is stranded, as the changed outcome of readable", async ({ world }) => {
    const market = await world.newMarket("WatchedStranded", { createdAt: new Date("2026-11-25T00:00:00Z") });
    await world.firstResults(market);
    await watch(world, 911, market, "market");
    await world.feed();
    world.setTime(at(MINUTE));
    await canaryRun(world, market, V1, 2, { outcomes: { readable: "fail" } });
    await world.feed();
    await world.consume();
    const text = textOf(world.sendsTo(911)[0]!);
    expect(text).toContain("Reading the market (readable): pass, now fail.");
    expect(text).toContain("Its strategy's current version cannot read it: the market is stranded, and cannot be quoted or traded through Pipeline.");
  });

  it<WorldContext>("sends a new market to the chats watching its strategy, with new-market alerts off", async ({ world }) => {
    const { db } = world;
    await watch(world, 921, STRATEGY, "strategy");
    await saveTelegramChat(db, 922, "private", { newStrategyAlerts: false, newMarketAlerts: true, marketFilters: { minSolLiquidity: "900000000000", hideFlags: [] } });
    await world.newMarket("NewForWatcher");
    await world.feed();
    world.setTime(at(5 * MINUTE));
    await world.consume();
    expect(world.sends().map((call) => call.payload.chat_id)).toEqual([CHANNEL, 921]);
  });
});

describe("an upgrade's results", () => {
  it<WorldContext>("wait for the upgrade's own alert to reach a chat, so they reply to it", async ({ world }) => {
    const { db } = world;
    await db.insert(programVersions).values({ program: STRATEGY, deploySlot: 531_000_000n, role: "strategy", executableSha256: "aa".repeat(32), blockTime: new Date() });
    world.refusals.set(CHANNEL, [{ status: 429, description: "Too Many Requests: retry after 30", retry_after: 30 }]);
    await appendOutbox(db, { kind: "strategy_version", subject: STRATEGY, slot: 531_000_000n, payload: { deploySlot: "531000000", executableSha256: "aa".repeat(32), previousSlot: "525467612" } });
    await world.feed();
    await world.consume();
    const runId = await startCanaryRun(db, { version: { program: STRATEGY, deploySlot: 531_000_000n }, trigger: "strategy_version", delayMs: 0, markets: [] });
    await finishCanaryRun(db, runId);
    await world.feed();
    await world.consume();
    // The card is still waiting out Telegram's 30 s, so the results have sent nothing.
    expect(world.sends().filter((c) => (c.payload.text as string).startsWith("Canary finished"))).toEqual([]);
    world.setTime(Date.now() + 31_000);
    await world.consume();
    world.setTime(Date.now() + 31_000);
    await world.consume();
    const card = world.sends().find((c) => (c.payload.text as string).startsWith("Strategy upgraded"))!;
    const results = world.sends().find((c) => (c.payload.text as string).startsWith("Canary finished"))!;
    expect(world.sends().indexOf(results)).toBeGreaterThan(world.sends().indexOf(card));
    expect((results.payload.reply_parameters as { message_id: number }).message_id).toEqual(expect.any(Number));
  });
});

describe("an upgrade found late", () => {
  it<WorldContext>("is not announced when its own version is older than an hour, even with a newer version recorded since", async ({ world }) => {
    const { db } = world;
    await db.insert(programVersions).values([
      { program: STRATEGY, deploySlot: 528_000_000n, role: "strategy", executableSha256: "ee".repeat(32), blockTime: at(-5 * 60 * MINUTE) },
      { program: STRATEGY, deploySlot: 529_000_000n, role: "strategy", executableSha256: "ff".repeat(32), blockTime: at(-MINUTE) },
    ]);
    await appendOutbox(db, { kind: "strategy_version", subject: STRATEGY, slot: 528_000_000n, payload: { deploySlot: "528000000", executableSha256: "ee".repeat(32), previousSlot: "525467612" } });
    await appendOutbox(db, { kind: "strategy_version", subject: STRATEGY, slot: 529_000_000n, payload: { deploySlot: "529000000", executableSha256: "ff".repeat(32), previousSlot: "528000000" } });
    await world.feed();
    expect((await db.execute<{ key: string }>(sql`select key from telegram_alerts order by key`)).map((r) => r.key)).toEqual([`upgrade:${STRATEGY}:529000000`]);
  });
});

describe("delivery, once per chat", () => {
  /** Thirty chats with new-market alerts on, and a market whose alert is due. */
  async function fanOutReady(world: World, label: string) {
    const { db } = world;
    for (let i = 0; i < 30; i++) await saveTelegramChat(db, 600 + i, "private", { newStrategyAlerts: false, newMarketAlerts: true, marketFilters: {} });
    await world.newMarket(label);
    await world.feed();
    world.setTime(at(5 * MINUTE));
  }

  const everyChat = () => [CHANNEL, ...Array.from({ length: 30 }, (_, i) => 600 + i)].sort();
  const perChat = (world: World) => {
    const counts = new Map<number, number>();
    for (const c of world.sends()) counts.set(c.payload.chat_id as number, (counts.get(c.payload.chat_id as number) ?? 0) + 1);
    return counts;
  };

  it<WorldContext>("sends each chat its alert and no chat a second one when the consumer stops in the middle of a fan-out and starts again", async ({ world }) => {
    await fanOutReady(world, "StoppedMidFanOut");
    // The fan-out: one message becomes a delivery per chat.
    const [alert] = world.queue.take(1);
    await consumeAlerts([alert!], world.deps());
    expect(world.queue.size).toBe(31);

    // The first consumer: one delivery is marked sent but its acknowledgement never reaches the queue, and
    // the consumer stops while it waits to send the sixth, holding that delivery's claim.
    const batch = world.queue.take(10);
    world.queue.lostAcks.add(JSON.stringify(batch[2]!.body));
    // Told by the consumer itself, not polled with vi.waitFor: that moves faked timers, Date among them, on every
    // poll, so real time would move the test's clock and a send could skip its wait (#438).
    let waits = 0;
    let stopped!: () => void;
    const stops = new Promise<void>((resolve) => (stopped = resolve));
    const stopsAtSixth = world.deps({
      sleep: async (ms) => {
        if (++waits < 5) return world.advance(ms);
        stopped();
        await new Promise<void>(() => {});
      },
    });
    void consumeAlerts(batch, stopsAtSixth);
    await stops;
    expect(world.sends()).toHaveLength(5);
    world.queue.stopped();

    // A new consumer starts: everything comes back, and the held claim runs out within its lease.
    await world.consume();
    world.setTime(Date.now() + 61_000);
    await world.consume();
    expect([...perChat(world).keys()].sort()).toEqual(everyChat());
    expect([...perChat(world).values()].every((n) => n === 1)).toBe(true);
    expect(await world.db.select().from(telegramDeliveries).where(sql`status <> 'sent'`)).toEqual([]);
  });

  it<WorldContext>("sends each chat its alert when the consumer stops between the fan-out and queueing the deliveries", async ({ world }) => {
    await fanOutReady(world, "StoppedAfterFanOut");
    world.queue.failNextSendBatch = true;
    await world.consume();
    // Fanned out, but no delivery is on the queue: the alert's retry finds it fanned out.
    expect(world.sends()).toEqual([]);
    world.setTime(Date.now() + 10_000);
    await world.consume();
    expect(world.sends()).toEqual([]);
    // The fan-out told the indexer its deliveries are unsent until the resend time, which a drain also names.
    expect(world.marks[0]).toEqual(at(5 * MINUTE + 2 * MINUTE));
    // And again when the alert's retry found it fanned out with its deliveries unsent.
    expect(world.marks.at(-1)).toEqual(at(5 * MINUTE + 10_000 + 2 * MINUTE));
    expect((await world.feed()).nextAt).toEqual(at(7 * MINUTE));
    // The feeder puts unsent deliveries back on the queue once they have waited past the resend time.
    world.setTime(Date.now() + 2 * MINUTE);
    await world.feed();
    await world.consume();
    expect([...perChat(world).keys()].sort()).toEqual(everyChat());
    expect([...perChat(world).values()].every((n) => n === 1)).toBe(true);
    // All sent, the indexer has nothing to come back for.
    expect((await world.feed()).nextAt).toBeNull();
  });

  it<WorldContext>("honours a 429's wait, and sends that chat once", async ({ world }) => {
    await fanOutReady(world, "RateLimited");
    world.refusals.set(605, [{ status: 429, description: "Too Many Requests: retry after 3", retry_after: 3 }]);
    await world.consume();
    expect(world.sendsTo(605)).toHaveLength(1);
    expect(world.queue.waiting.map((m) => m.body)).toEqual([{ type: "deliver", key: expect.stringMatching(/^new_market:/), chat: 605 }]);
    // Put back for Telegram's 3 seconds from the refusal; later sends to other chats have moved the clock on since.
    expect(world.queue.waiting[0]!.at - Date.now()).toBeGreaterThan(0);
    expect(world.queue.waiting[0]!.at - Date.now()).toBeLessThan(3_000);
    world.setTime(Date.now() + 3_000);
    await world.consume();
    expect(world.sendsTo(605)).toHaveLength(2);
    expect(perChat(world).get(605)).toBe(2);
    expect(await world.db.select().from(telegramDeliveries).where(sql`status <> 'sent'`)).toEqual([]);
  });

  it<WorldContext>("forgets a chat that blocked the bot, and ends a delivery Telegram refuses for good", async ({ world }) => {
    await fanOutReady(world, "Refused");
    world.refusals.set(606, [{ status: 403, description: "Forbidden: bot was blocked by the user" }]);
    world.refusals.set(607, [{ status: 400, description: "Bad Request: not enough rights to send text messages to the chat" }]);
    await world.consume();
    expect(await readTelegramChat(world.db, 606)).toBeNull();
    expect(await readTelegramChat(world.db, 607)).not.toBeNull();
    expect(await world.db.select({ chat: telegramDeliveries.chatId, status: telegramDeliveries.status }).from(telegramDeliveries).where(sql`status <> 'sent'`)).toEqual([{ chat: 607, status: "refused" }]);
    expect(world.queue.size).toBe(0);
  });

  it<WorldContext>("follows a basic group upgraded to a supergroup to its new id, and keeps its alerts there", async ({ world }) => {
    const { db } = world;
    await saveTelegramChat(db, -700, "group", { newStrategyAlerts: false, newMarketAlerts: true, marketFilters: {} });
    world.refusals.set(-700, [{ status: 400, description: "Bad Request: group chat was upgraded to a supergroup chat", migrate_to_chat_id: -1000000000700 }]);
    await world.newMarket("MovedGroup");
    await world.feed();
    world.setTime(at(5 * MINUTE));
    await world.consume();
    expect(world.sendsTo(-1000000000700)).toHaveLength(1);
    expect(await readTelegramChat(db, -700)).toBeNull();
    expect(await readTelegramChat(db, -1000000000700)).toMatchObject({ newMarketAlerts: true });
    expect(await world.db.select({ chat: telegramDeliveries.chatId, status: telegramDeliveries.status }).from(telegramDeliveries).where(sql`chat_id in (-700, -1000000000700)`)).toEqual([{ chat: -1000000000700, status: "sent" }]);
  });

  it<WorldContext>("queues every delivery even when telling the indexer they are pending fails", async ({ world }) => {
    await fanOutReady(world, "IndexerUnreachable");
    await world.consume(world.deps({ pending: () => Promise.reject(new Error("the indexer did not answer")) }));
    expect([...perChat(world).keys()].sort()).toEqual(everyChat());
  });

  it<WorldContext>("keeps Telegram's sending ceilings: one message a second to a chat, at most 25 a second in all", async ({ world }) => {
    await fanOutReady(world, "Paced");
    const times: number[] = [];
    const d = world.deps();
    const send = d.api.sendMessage.bind(d.api);
    d.api.sendMessage = ((...args: Parameters<typeof send>) => {
      times.push(Date.now());
      return send(...args);
    }) as typeof send;
    await world.consume(d);
    expect(times).toHaveLength(31);
    for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(40);
  });
});

describe("a test's own state (#438)", () => {
  it<WorldContext>("is out of reach of a test that ran out of time and goes on running: its next step fails, and nothing of it reaches the next test", async ({ world: overdue }) => {
    // A fan-out to thirty chats, its consumer waiting to send the third, as a slow test was when vitest gave up on it.
    for (let i = 0; i < 30; i++) await saveTelegramChat(overdue.db, 600 + i, "private", { newStrategyAlerts: false, newMarketAlerts: true, marketFilters: {} });
    await overdue.newMarket("RanOutOfTime");
    await overdue.feed();
    overdue.setTime(at(5 * MINUTE));
    let waits = 0;
    let waiting!: () => void;
    const reached = new Promise<void>((resolve) => (waiting = resolve));
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const running = overdue.consume(
      overdue.deps({
        sleep: async (ms) => {
          if (++waits === 2) {
            waiting();
            await released;
          }
          overdue.advance(ms);
        },
      }),
    );
    await reached;
    const sentBefore = overdue.sends().length;

    // Vitest moves on: the overdue test's world is closed and the next test's opens, while the overdue code still runs.
    await overdue.close();
    const next = new World();
    await next.ready();
    try {
      release();
      await expect(running).rejects.toThrow("this test has ended");
      expect(overdue.sends()).toHaveLength(sentBefore);
      expect(Date.now()).toBe(NOW.getTime());
      expect(next.sends()).toEqual([]);
      expect(next.queue.size).toBe(0);
      expect(next.marks).toEqual([]);
      expect(await next.db.select().from(telegramDeliveries)).toEqual([]);
      // The overdue test's own steps fail too.
      expect(() => overdue.setTime(at(MINUTE))).toThrow("this test has ended");
      await expect(overdue.feed()).rejects.toThrow("this test has ended");
      await expect(overdue.db.select().from(telegramDeliveries)).rejects.toThrow();
    } finally {
      await next.close();
    }
  });
});

describe("the channel's id", () => {
  it("is read from TELEGRAM_CHANNEL_ID, and none for an empty or malformed one", () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(channelOf({ TELEGRAM_CHANNEL_ID: "-1005719878831" })).toBe(CHANNEL);
    expect(channelOf({ TELEGRAM_CHANNEL_ID: "" })).toBeNull();
    expect(channelOf({ TELEGRAM_CHANNEL_ID: "@aviarytrade" })).toBeNull();
    errors.mockRestore();
  });
});

describe("the alerts' logs", () => {
  it<WorldContext>("hold the message's type, the alert's key, the chat and the outcome, and never a message's text", async ({ world }) => {
    const lines: unknown[][] = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => void lines.push(args));
    await saveTelegramChat(world.db, 501, "private", { newStrategyAlerts: false, newMarketAlerts: true, marketFilters: {} });
    const market = await world.newMarket("Logged");
    await world.feed();
    world.setTime(at(5 * MINUTE));
    await world.consume();
    vi.restoreAllMocks();
    const text = JSON.stringify(lines);
    expect(text).not.toContain("New market on Pipeline");
    expect(text).not.toContain("TAXD");
    // Its own alert's lines: an earlier test still running past its time limit can log too, until its next step fails.
    const own = lines.filter((l) => (l[1] as { key?: string }).key === `new_market:${market}`);
    expect(own.map((l) => (l[1] as { outcome: string }).outcome)).toEqual(["fanned out to 2", "sent", "sent"]);
  });
});
