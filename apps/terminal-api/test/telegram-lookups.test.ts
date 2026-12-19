// The Telegram bot's lookups (docs/spec/pipescope-telegram.md, "Trading from Telegram" and Lookups; #132),
// through the real webhook, grammY and the API's own reads, against a Bot API that answers as Telegram
// does. The Canary records are real: every latest result of six devnet markets from Canary's sweep of
// 2026-11-23 (test/fixtures/canary-records.json), stored as the `CanaryRun` objects store them, on the
// markets, mints and names the hosted deployment read from devnet for them on 2026-12-09.
import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { parseStrategyMetadata } from "@pipeline-sol/sdk";
import { normaliseMetadata } from "terminal-explainer";
import { createDb, marketMints, markets, metadataSnapshots, mints, programFacts, programVersions, readTelegramChat, startCanaryRun, storeCanaryMarket, strategies, trades, watchAddress, watchListOf, type CanaryRecord, type Db } from "terminal-db";
import { createTestDatabase } from "terminal-db/testing";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { TELEGRAM_WEBHOOK_PATH } from "../src/bot/webhook";
import type { Bindings } from "../src/env";
import { app } from "../src/index";
import { fakeTelegram, type TelegramCall } from "./fakeTelegram";
import { bindings, executionContext } from "./fakes";

const RECORDS = JSON.parse(readFileSync(`${import.meta.dirname}/fixtures/canary-records.json`, "utf8")) as Record<string, CanaryRecord[]>;
const market = (label: string) => RECORDS[label]![0]!.market;

const SECRET = "test-webhook-secret_0123456789";
const ORIGIN = "https://terminal-web-devnet.rc-labs.workers.dev";
const BOT_INFO = {
  id: 7000000000,
  is_bot: true as const,
  first_name: "Aviary devnet (working)",
  username: "aviary_test_bot",
  can_join_groups: true,
  can_read_all_group_messages: false,
  supports_inline_queries: false,
  supports_guest_queries: false,
  needs_inline_query_location: false,
  can_connect_to_business: false,
  has_main_web_app: false,
  has_topics_enabled: false,
  allows_users_to_create_topics: false,
  has_topic_sidebar: false,
  can_manage_bots: false,
  supports_join_request_queries: false,
};
const PRIVATE = 5000000001;

const WSOL = "So11111111111111111111111111111111111111112";
const CREATOR = "9rYtQM57An5FRiVMkE5aZVRMtq5i1uwN3iiAEjRoywCt";

/** Each recorded market's mints, names and age as the hosted deployment read them from devnet (2026-12-09). */
type SeedMint = { mint: string; decimals: number; vault: string; symbol?: string; name?: string; tokenProgram: "Token" | "Token-2022"; supply: string; flags: string[] };
const SEED: Record<string, { createdAt: string; mints: SeedMint[] }> = {
  sniper: {
    createdAt: "2026-11-09T20:01:07Z",
    mints: [
      { mint: "FPEhxW7cDfXjmFqFQxuRWSUamGMe7VabgdWCr3vZhh4n", decimals: 6, vault: "638389224225797", tokenProgram: "Token", supply: "1000000000000000", flags: [] },
      { mint: WSOL, decimals: 9, vault: "250630797", tokenProgram: "Token", supply: "0", flags: [] },
    ],
  },
  refusing: {
    createdAt: "2026-11-21T15:34:39Z",
    mints: [
      { mint: "7jFmKerr5wszTemiNqWeBKSviwfoiF6BSoD94NvmMJmL", decimals: 6, vault: "0", symbol: "CDEF", name: "Campaign Default", tokenProgram: "Token-2022", supply: "1000000000000000", flags: ["token-2022"] },
      { mint: WSOL, decimals: 9, vault: "0", tokenProgram: "Token", supply: "0", flags: [] },
    ],
  },
  stranded: {
    createdAt: "2026-11-08T11:34:27Z",
    mints: [
      { mint: "4ykq6ZFrpeUa4vzDGovZojgpfa8R8jzgAAEKsfWfK51U", decimals: 6, vault: "0", symbol: "PSDK", name: "Pipeline SDK", tokenProgram: "Token-2022", supply: "1000000000000000", flags: ["token-2022"] },
      { mint: WSOL, decimals: 9, vault: "1005026", tokenProgram: "Token", supply: "0", flags: [] },
    ],
  },
  tax_demo: {
    createdAt: "2026-11-23T14:57:01Z",
    mints: [
      { mint: "4KA1vmioSNTyGu2fsH1vaUQDMa3cC5jYDdGaRLUcHJdo", decimals: 6, vault: "64870062669", tokenProgram: "Token", supply: "1000000000000", flags: [] },
      { mint: WSOL, decimals: 9, vault: "770771573", tokenProgram: "Token", supply: "0", flags: [] },
    ],
  },
  open_curve: {
    createdAt: "2026-11-21T15:33:34Z",
    mints: [
      { mint: "Cuq9J8KHEEfZtic5Swev7sb1bARTjESb44LTKhdRUZrD", decimals: 6, vault: "1000000000000000", symbol: "CDEF", name: "Campaign Default", tokenProgram: "Token-2022", supply: "1000000000000000", flags: ["token-2022"] },
      { mint: WSOL, decimals: 9, vault: "0", tokenProgram: "Token", supply: "0", flags: [] },
    ],
  },
  outside_builder: {
    createdAt: "2026-11-08T20:09:12Z",
    mints: [
      { mint: WSOL, decimals: 9, vault: "624115677", tokenProgram: "Token", supply: "0", flags: [] },
      { mint: "9cHCWqcMhg8sZetwAF4MJJPQqVjqR72U7EhEQTa6H3VK", decimals: 9, vault: "235840688950091", tokenProgram: "Token", supply: "3369942796461621", flags: ["mint-authority"] },
    ],
  },
};
/**
 * The valid metadata two of the strategies name, which gives their names: the tax AMM's own file, and the
 * sniper tax launch's name alone; the others' metadata was unreachable, as on devnet.
 */
const METADATA: Record<string, unknown> = {
  EZwLuZ8mSiBoeKtbHwQK4kxCqqj4JuureT1kHpTK3i6b: { schema: "pipeline-strategy-metadata/1", name: "Sniper Tax Launch" },
  J4sA9oSJKgJukRid3ZzuYppHtUT8gu1psW57J9xonW9t: JSON.parse(readFileSync(`${import.meta.dirname}/../../../programs/tax-amm/metadata.json`, "utf8")),
};
/** Who can upgrade every strategy here: the wallet that deployed Aviary's programs on devnet. */
const UPGRADE_AUTHORITY = "2yJJsmhvs2SBsKVtiKCG4wBJNoTH67aRNMhSwkupvUHZ";

// A strategy upgraded after Canary ran its first version: the tax demo's records under its first version, none under its second.
const UPGRADED = "Upgraded1111111111111111111111111111111111";
const UPGRADED_MARKET = "UpgradedMarket11111111111111111111111111111";
const UPGRADED_AT = new Date("2026-11-24T10:00:00Z");

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let client: { db: Db; close: () => Promise<void> };
let telegram: Awaited<ReturnType<typeof fakeTelegram>>;

async function seed(db: Db) {
  const at = new Date("2026-11-01T00:00:00Z");
  const all = Object.entries(RECORDS);
  const programs = new Set(all.map(([, r]) => r[0]!.strategy!));
  await db.insert(strategies).values([...programs, UPGRADED].map((program) => ({ program, metadataUri: `https://example.org/${program}.json`, registeredAt: at })));
  await db.insert(metadataSnapshots).values(
    [...programs, UPGRADED].map((program) => {
      const parsed = METADATA[program] ? parseStrategyMetadata(METADATA[program]) : null;
      if (parsed && !parsed.ok) throw new Error(`The metadata seeded for ${program} is not valid.`);
      const { document, removed } = parsed ? normaliseMetadata(parsed.value) : { document: null, removed: null };
      return parsed
        ? { program, uri: `https://example.org/${program}.json`, status: "valid", errors: [], warnings: [], document: parsed.value, normalised: document, removed, fetchedAt: at, checkedAt: at }
        : { program, uri: `https://example.org/${program}.json`, status: "unreachable", reason: "http-status", errors: ["HTTP 404"], warnings: [], fetchedAt: at, checkedAt: at };
    }),
  );
  await db.insert(programFacts).values([...programs, UPGRADED].map((program) => ({ program, upgradeAuthority: UPGRADE_AUTHORITY, flags: ["upgradeable"] })));
  const versions = new Map(all.map(([, r]) => [`${r[0]!.strategy}:${r[0]!.strategy_version.deploy_slot}`, { program: r[0]!.strategy!, deploySlot: BigInt(r[0]!.strategy_version.deploy_slot!) }]));
  await db.insert(programVersions).values([...versions.values()].map((v) => ({ ...v, role: "strategy", executableSha256: "ab".repeat(32), blockTime: new Date("2026-11-20T00:00:00Z") })));
  const seenMints = new Set<string>();
  for (const [label, records] of all) {
    const first = records[0]!;
    const { createdAt, mints: seedMints } = SEED[label]!;
    await db.insert(markets).values({ address: first.market, strategyProgram: first.strategy!, marketState: first.market, createdBy: CREATOR, createdAt: new Date(createdAt) });
    await db.insert(marketMints).values(seedMints.map((m, position) => ({ market: first.market, position, mint: m.mint, vault: null, vaultAmount: m.vault })));
    for (const m of seedMints) {
      if (seenMints.has(m.mint)) continue;
      seenMints.add(m.mint);
      await db.insert(mints).values({ address: m.mint, readable: true, tokenProgram: m.tokenProgram, decimals: m.decimals, supply: m.supply, symbol: m.symbol ?? null, name: m.name ?? null, flags: m.flags, readSlot: 525_600_000n });
    }
    const version = { program: first.strategy!, deploySlot: BigInt(first.strategy_version.deploy_slot!) };
    const runId = await startCanaryRun(db, { version, trigger: "sweep", delayMs: 0, markets: [first.market] });
    await storeCanaryMarket(db, { runId, version, market: first.market, records, notes: [], rounds: 1, rpcRequests: 7, containerMs: 1000 });
  }

  await db.insert(programVersions).values([
    { program: UPGRADED, deploySlot: 100n, role: "strategy", executableSha256: "01".repeat(32), blockTime: new Date("2026-11-02T00:00:00Z") },
    { program: UPGRADED, deploySlot: 200n, role: "strategy", executableSha256: "02".repeat(32), blockTime: UPGRADED_AT },
  ]);
  await db.insert(markets).values({ address: UPGRADED_MARKET, strategyProgram: UPGRADED, marketState: UPGRADED_MARKET, createdBy: CREATOR, createdAt: new Date("2026-11-10T00:00:00Z") });
  await db.insert(marketMints).values(SEED.tax_demo!.mints.map((m, position) => ({ market: UPGRADED_MARKET, position, mint: m.mint, vault: null, vaultAmount: m.vault })));
  const old = { program: UPGRADED, deploySlot: 100n };
  const oldRun = await startCanaryRun(db, { version: old, trigger: "sweep", delayMs: 0, markets: [UPGRADED_MARKET] });
  const oldRecords = RECORDS.tax_demo!.map((r) => ({ ...r, id: `${r.check}:${UPGRADED_MARKET}:100:1`, market: UPGRADED_MARKET, strategy: UPGRADED, strategy_version: { deploy_slot: 100, executable_sha256: "01".repeat(32) } }));
  await storeCanaryMarket(db, { runId: oldRun, version: old, market: UPGRADED_MARKET, records: oldRecords, notes: [], rounds: 1, rpcRequests: 7, containerMs: 1000 });

  // The outside builder's market's latest trade, 0.01 SOL in for its token, older than a day so the 24 hours' volume is none whenever the test runs.
  await db.insert(trades).values({
    signature: "5ignatureOfTheLatestTrade1111111111111111111111111111111111111111111111111111111111",
    eventIndex: 0,
    slot: 525_500_000n,
    blockIndex: 0,
    blockTime: new Date("2026-12-01T09:00:00Z"),
    market: market("outside_builder"),
    strategy: RECORDS.outside_builder![0]!.strategy!,
    trader: CREATOR,
    inputMint: WSOL,
    outputMint: SEED.outside_builder!.mints[1]!.mint,
    mode: 0,
    netSent: "9975000",
    received: "3772000000000",
    pipelineFee: "25000",
    feeMint: WSOL,
    integrator: null,
    integratorFee: "0",
    unixTimestamp: BigInt(Date.parse("2026-12-01T09:00:00Z") / 1000),
  });
}

beforeAll(async () => {
  database = await createTestDatabase();
  client = createDb(database.url);
  await seed(client.db);
  telegram = await fakeTelegram(() => null, { admins: { [-1005000000003]: [5000000004] } });
});
afterAll(async () => {
  await client?.close();
  await database?.drop();
  await telegram?.close();
});
/** When the cards are read: every age on them counts from here. */
const NOW = new Date("2026-12-09T12:00:00Z");
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  telegram.calls.length = 0;
  await client.db.execute(sql`truncate telegram_chats cascade`);
});

afterEach(() => {
  vi.useRealTimers();
});

function env(overrides: Partial<Bindings> = {}): Bindings {
  return bindings({
    databaseUrl: database.url,
    rpcUrl: "http://127.0.0.1:9/unused",
    TELEGRAM_BOT_TOKEN: `${BOT_INFO.id}:test-token`,
    TELEGRAM_WEBHOOK_SECRET: SECRET,
    TELEGRAM_BOT: BOT_INFO,
    AVIARY_ORIGIN: ORIGIN,
    TELEGRAM_API_ROOT: telegram.url,
    ...overrides,
  });
}

let updateId = 1;
const user = (id: number) => ({ id, is_bot: false, first_name: "Satoshi", username: "satoshi_n" });
const privateChat = (id: number) => ({ id, type: "private", first_name: "Satoshi", username: "satoshi_n" });
const message = (chat: object, from: object, text: string) => ({ update_id: updateId++, message: { message_id: updateId, date: 1_796_000_000, chat, from, text } });

async function deliver(update: object, options: { env?: Bindings } = {}) {
  const { ctx, settle } = executionContext();
  const res = await app.request(TELEGRAM_WEBHOOK_PATH, { method: "POST", headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": SECRET }, body: JSON.stringify(update) }, options.env ?? env(), ctx);
  await settle();
  return res;
}

const sent = (): TelegramCall["payload"][] => telegram.calls.filter((c) => c.method === "sendMessage").map((c) => c.payload);
type Keyboard = { inline_keyboard: { text: string; url?: string; callback_data?: string }[][] };
const buttonsOf = (payload: TelegramCall["payload"]) => ((payload.reply_markup as Keyboard | undefined)?.inline_keyboard ?? []).flat();

describe("/market", () => {
  it("answers with the market's card: the outside builder's cost fail at 48.6%, with Buy and Sell", async () => {
    expect((await deliver(message(privateChat(PRIVATE), user(PRIVATE), `/market ${market("outside_builder")}`))).status).toBe(200);
    const [card] = sent();
    expect(card!.text).toContain("The ordinary trade of 0.00001 SOL returns 48.6% of what was put in");
    expect(buttonsOf(card!).map((b) => b.text)).toEqual(expect.arrayContaining(["Buy", "Sell"]));
  });
});

/**
 * A message as a reader sees it, for the snapshots: its text with every entity the bot set marked
 * (code in «», a command in ‹›), then each row of buttons, a link by its address and a callback by its data.
 */
function seen(payload: TelegramCall["payload"]): string {
  const text = payload.text as string;
  const entities = [...((payload.entities as { type: string; offset: number; length: number }[] | undefined) ?? [])].sort((a, b) => b.offset - a.offset);
  let marked = text;
  for (const e of entities) {
    const [open, close] = e.type === "code" ? ["«", "»"] : ["‹", "›"];
    marked = marked.slice(0, e.offset) + open + marked.slice(e.offset, e.offset + e.length) + close + marked.slice(e.offset + e.length);
  }
  const rows = ((payload.reply_markup as Keyboard | undefined)?.inline_keyboard ?? []).map((row) => row.map((b) => `[${b.text}](${b.url ? b.url.replace(ORIGIN, "") : `callback ${b.callback_data}`})`).join(" "));
  expect(payload.link_preview_options).toEqual({ is_disabled: true });
  expect(payload).not.toHaveProperty("parse_mode");
  return [marked, ...(rows.length ? ["", ...rows] : [])].join("\n") + "\n";
}

describe("the market card, against recorded devnet results", () => {
  it.each([
    ["stranded", market("stranded")],
    ["outside-builder-cost-fail", market("outside_builder")],
    ["bonding-curve-notice", market("open_curve")],
    ["upgrade-pending", UPGRADED_MARKET],
  ])("%s", async (name, address) => {
    await deliver(message(privateChat(PRIVATE), user(PRIVATE), `/market ${address}`));
    const [card] = sent();
    await expect(seen(card!)).toMatchFileSnapshot(`__snapshots__/telegram-cards/market-${name}.txt`);
  });
});

const press = (chat: object, from: object, data: string) => ({
  update_id: updateId++,
  callback_query: { id: `q${updateId}`, from, chat_instance: "1", data, message: { message_id: 1, date: 1_796_000_000, chat, from: BOT_INFO, text: "card" } },
});
const answered = () => telegram.calls.filter((c) => c.method === "answerCallbackQuery").map((c) => c.payload);

describe("a card's buttons", () => {
  it("Canary results sends every result of the current version, one per check, with its outcome, reason and when and on which version it ran", async () => {
    await deliver(press(privateChat(PRIVATE), user(PRIVATE), `mc:${market("open_curve")}`));
    expect(answered()).toHaveLength(1);
    const messages = sent();
    const text = messages.map((m) => m.text as string).join("\n");
    for (const r of RECORDS.open_curve!) expect(text).toContain(`(${r.check}).`);
    expect(text).toContain("warn: Buy, then sell straight back (exit_sizes).");
    expect(text).toContain("Run on 23 Nov 2026");
    await expect(messages.map(seen).join("---\n")).toMatchFileSnapshot("__snapshots__/telegram-cards/canary-results-bonding-curve.txt");
  });
});

const GROUP = -1005000000003;
const MEMBER = 5000000005;
const groupChat = { id: GROUP, type: "supergroup", title: "Hostile Group Title" };
const TAX_AMM = RECORDS.tax_demo![0]!.strategy!;
const CURVE_STRATEGY = RECORDS.open_curve![0]!.strategy!;
const ask = (text: string) => deliver(message(privateChat(PRIVATE), user(PRIVATE), text));

describe("more of a card's buttons", () => {
  it("Facts sends the whole facts panel: the market, its strategy and each mint", async () => {
    await deliver(press(privateChat(PRIVATE), user(PRIVATE), `mf:${market("outside_builder")}`));
    const messages = sent();
    await expect(messages.map(seen).join("---\n")).toMatchFileSnapshot("__snapshots__/telegram-cards/facts-outside-builder.txt");
    expect(answered()).toEqual([{ callback_query_id: expect.any(String) }]);
  });

  it("Explanation says there is none for this version yet, under the strategy's button to Aviary", async () => {
    await deliver(press(privateChat(PRIVATE), user(PRIVATE), `e:${TAX_AMM}`));
    const [reply] = sent();
    expect(reply!.text).toBe("No explanation for this version yet.\n\nDevnet.");
    expect(buttonsOf(reply!)).toEqual([{ text: "Open in Aviary", url: `${ORIGIN}/strategies/${TAX_AMM}` }]);
  });

  it("a strategy's Canary results list every check's outcomes and every market that warns or fails", async () => {
    await deliver(press(privateChat(PRIVATE), user(PRIVATE), `sc:${CURVE_STRATEGY}`));
    await expect(sent().map(seen).join("---\n")).toMatchFileSnapshot("__snapshots__/telegram-cards/strategy-canary-results-curve.txt");
  });

  it("a strategy's Markets lists them, each with a numbered button that opens its card", async () => {
    await deliver(press(privateChat(PRIVATE), user(PRIVATE), `sm:${CURVE_STRATEGY}`));
    const [list] = sent();
    await expect(seen(list!)).toMatchFileSnapshot("__snapshots__/telegram-cards/strategy-markets-curve.txt");
    const opened = buttonsOf(list!).find((b) => b.text === "1")!;
    telegram.calls.length = 0;
    await deliver(press(privateChat(PRIVATE), user(PRIVATE), opened.callback_data!));
    expect(sent()[0]!.text).toMatch(/^«?CDEF|^CDEF/);
  });

  it("a press whose market Aviary does not know says so, and data the bot did not make is answered and ignored", async () => {
    await deliver(press(privateChat(PRIVATE), user(PRIVATE), "mc:11111111111111111111111111111111"));
    expect(sent()[0]!.text).toMatch(/^Aviary knows nothing at that address now\./);
    telegram.calls.length = 0;
    for (const data of ["x:evil.example", "mc:", "", "m:So11111111111111111111111111111111111111112;drop", "zz:11111111111111111111111111111111"]) await deliver(press(privateChat(PRIVATE), user(PRIVATE), data));
    expect(sent()).toEqual([]);
    expect(answered()).toHaveLength(5);
  });
});

describe("/strategy", () => {
  it("answers with the strategy's card and its current version's Canary roll-up", async () => {
    await ask(`/strategy ${CURVE_STRATEGY}`);
    await expect(seen(sent()[0]!)).toMatchFileSnapshot("__snapshots__/telegram-cards/strategy-curve.txt");
  });

  it("finds a strategy by the name its metadata gives, in any case", async () => {
    await ask("/strategy aviary tax");
    expect(sent()[0]!.text).toMatch(/^Strategy Aviary Tax AMM J4sA\.\.\.nW9t\nProgram J4sA9oSJKgJukRid3ZzuYppHtUT8gu1psW57J9xonW9t/);
  });

  it("says when nothing matches, and how to ask when nothing is named", async () => {
    await ask("/strategy no such strategy");
    await ask("/strategy");
    expect(sent().map((m) => m.text)).toEqual(["Aviary knows no strategy matching that. Send /help for what it answers.", "Send /strategy with a strategy's address or name."]);
  });
});

describe("/market by name, /search and a private chat's text", () => {
  it("opens the one market a token's symbol matches", async () => {
    await ask("/market psdk");
    expect(sent()[0]!.text).toMatch(/^PSDK 4ykq\.\.\.K51U \/ SOL So11\.\.\.1112\nMarket 3Hutxg8qBKJXyyRTXV1suRk4XiQRtZTbD6p9PSBCMfYC/);
  });

  it("lists the markets a symbol matches when there are several, each with a numbered button and Open in Aviary for the search", async () => {
    await ask("/market CDEF");
    await expect(seen(sent()[0]!)).toMatchFileSnapshot("__snapshots__/telegram-cards/market-list-cdef.txt");
  });

  it("searches strategies and markets alike, and treats a private chat's plain text as /search", async () => {
    await ask("/search sniper");
    await ask("sniper");
    const [command, text] = sent();
    expect(text).toEqual(command);
    await expect(seen(command!)).toMatchFileSnapshot("__snapshots__/telegram-cards/search-sniper.txt");
  });

  it("refuses a search longer than the API takes, and says when nothing matches", async () => {
    await ask(`/search ${"a".repeat(101)}`);
    await ask("/search zzzz-nothing");
    expect(sent().map((m) => m.text)).toEqual(["A search is at most 100 characters. Send /help for what it answers.", "Strategies and markets that match:\n\nNothing on Aviary matches that."]);
  });
});

describe("/new", () => {
  it("lists the newest ten strategies and markets, newest first, as the feed lists them with every filter off", async () => {
    await ask("/new");
    await expect(seen(sent()[0]!)).toMatchFileSnapshot("__snapshots__/telegram-cards/new.txt");
  });
});

describe("/buy and /sell", () => {
  const card = () => sent().find((m) => (m.text as string).includes("\nMarket "))!;
  const link = (label: string) => buttonsOf(card()).find((b) => b.text === label)!.url!;

  it("fill the amount into that button's trade link only, paying with the quote mint to buy and the other to sell", async () => {
    await ask(`/buy ${market("outside_builder")} 0.5`);
    expect(link("Buy")).toBe(`${ORIGIN}/markets/${market("outside_builder")}?in=${WSOL}&out=9cHCWqcMhg8sZetwAF4MJJPQqVjqR72U7EhEQTa6H3VK&amount=0.5`);
    expect(link("Sell")).toBe(`${ORIGIN}/markets/${market("outside_builder")}?in=9cHCWqcMhg8sZetwAF4MJJPQqVjqR72U7EhEQTa6H3VK&out=${WSOL}`);
    telegram.calls.length = 0;
    await ask(`/sell ${market("outside_builder")} 1200`);
    expect(link("Sell")).toBe(`${ORIGIN}/markets/${market("outside_builder")}?in=9cHCWqcMhg8sZetwAF4MJJPQqVjqR72U7EhEQTa6H3VK&out=${WSOL}&amount=1200`);
  });

  it("refuse an amount the trade box would not quote, with its reason", async () => {
    await ask(`/buy ${market("outside_builder")} 0.0000000001`);
    await ask(`/buy ${market("outside_builder")} lots`);
    await ask(`/buy ${market("outside_builder")}`);
    expect(sent().map((m) => m.text)).toEqual([
      "That token has 9 decimal places.",
      "Type the amount as a number, such as 0.5.",
      "Send /buy with a market's address and an amount, such as 0.5.",
    ]);
  });

  it("say a stranded market cannot be traded, and send its card with none", async () => {
    await ask(`/buy ${market("stranded")} 1`);
    const [note, stranded] = sent();
    expect(note!.text).toMatch(/^This market cannot be traded, so there is no trade to fill in/);
    expect(buttonsOf(stranded!).map((b) => b.text)).toEqual(["Canary results", "Facts", "Explanation", "Watch", "Open in Aviary"]);
  });
});

describe("/fees", () => {
  it("states every rate as the Fees page does, read from the API", async () => {
    await ask("/fees");
    await expect(seen(sent()[0]!)).toMatchFileSnapshot("__snapshots__/telegram-cards/fees.txt");
  });
});

describe("/start with an address", () => {
  it("sends /start's lines, what the bot never does, then that market's card or that strategy's, as Get alerts in Telegram on the pages opens the bot", async () => {
    await ask(`/start ${market("tax_demo")}`);
    const [start, marketCard] = sent();
    expect(start!.text).toMatch(/^Aviary on Telegram/);
    expect(start!.text).toContain("never asks for a private key, a seed phrase or a wallet address");
    expect(marketCard!.text).toContain(`\nMarket ${market("tax_demo")}\n`);
    telegram.calls.length = 0;
    await ask(`/start ${TAX_AMM}`);
    expect(sent()[1]!.text).toMatch(/^Strategy Aviary Tax AMM/);
  });

  it("is /start alone with a parameter that is no address, and counts no lookup", async () => {
    const limited = env();
    for (let i = 0; i < 25; i++) await deliver(message(privateChat(PRIVATE), user(PRIVATE), "/start hello"), { env: limited });
    expect(sent()).toHaveLength(25);
    expect(sent().every((m) => (m.text as string).startsWith("Aviary on Telegram"))).toBe(true);
  });
});

describe("in a group", () => {
  it("anyone may look up, by command or by button, with nothing stored about the chat", async () => {
    await deliver(message(groupChat, user(MEMBER), `/market@${BOT_INFO.username} ${market("tax_demo")}`));
    await deliver(press(groupChat, user(MEMBER), `mc:${market("tax_demo")}`));
    expect(sent().map((m) => m.chat_id)).toEqual(expect.arrayContaining([GROUP]));
    expect(sent().length).toBeGreaterThanOrEqual(2);
    const [rows] = await client.db.execute<{ n: string }>(sql`select count(*) as n from telegram_chats`);
    expect(Number(rows!.n)).toBe(0);
  });

  it("never answers a group's text that is not a command", async () => {
    await deliver(message(groupChat, user(MEMBER), "sniper"));
    expect(telegram.calls).toEqual([]);
  });
});

describe("the lookups' limit", () => {
  it("is LOOKUPS_PER_MINUTE a chat, the one value the TELEGRAM_LOOKUPS binding is kept equal to", async () => {
    const { LOOKUPS_PER_MINUTE } = await import("terminal-telegram");
    const { parse } = await import("jsonc-parser");
    type Limits = { ratelimits: { name: string; simple: { limit: number; period: number } }[] };
    const config = parse(readFileSync(`${import.meta.dirname}/../wrangler.jsonc`, "utf8")) as Limits & { env: { devnet: Limits } };
    for (const limits of [config.ratelimits, config.env.devnet.ratelimits]) expect(limits.find((l) => l.name === "TELEGRAM_LOOKUPS")!.simple).toEqual({ limit: LOOKUPS_PER_MINUTE, period: 60 });
  });

  it("past it, a group gets no answer, a private chat is told, and a press is answered on the presser's screen alone", async () => {
    const limited = env();
    for (let i = 0; i < 20; i++) await deliver(message(groupChat, user(MEMBER), "/fees"), { env: limited });
    await deliver(message(groupChat, user(MEMBER), "/fees"), { env: limited });
    expect(sent()).toHaveLength(20);
    // The group's other commands still answer: only lookups are counted.
    await deliver(message(groupChat, user(MEMBER), "/help"), { env: limited });
    expect(sent()).toHaveLength(21);
    await deliver(press(groupChat, user(MEMBER), `mc:${market("tax_demo")}`), { env: limited });
    expect(sent()).toHaveLength(21);
    expect(answered().at(-1)).toEqual({ callback_query_id: expect.any(String), text: "This chat has made 20 lookups in the last minute, the most it may. Try again in a minute." });

    for (let i = 0; i < 20; i++) await deliver(message(privateChat(PRIVATE), user(PRIVATE), "/fees"), { env: limited });
    telegram.calls.length = 0;
    await deliver(message(privateChat(PRIVATE), user(PRIVATE), "/fees"), { env: limited });
    expect(sent().map((m) => m.text)).toEqual(["This chat has made 20 lookups in the last minute, the most it may. Try again in a minute."]);
  });
});

describe("the lookups' logs", () => {
  it("hold the update's type, the chat's id and the outcome, never what was typed or a name", async () => {
    const lines: unknown[][] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args));
    await ask("my seed phrase is abandon abandon");
    await ask("/market my seed phrase");
    await deliver(press(privateChat(PRIVATE), user(PRIVATE), `mf:${market("tax_demo")}`));
    vi.restoreAllMocks();
    const text = JSON.stringify(lines);
    for (const personal of ["seed phrase", "abandon", "Satoshi", "satoshi_n"]) expect(text).not.toContain(personal);
    expect(lines).toEqual([
      ["telegram", { update: "message", chat: PRIVATE, outcome: "search" }],
      ["telegram", { update: "message", chat: PRIVATE, outcome: "market not found" }],
      ["telegram", { update: "callback_query", chat: PRIVATE, outcome: "press marketFacts" }],
    ]);
  });
});

describe("answers given once (review of #132)", () => {
  it("ignores a private chat's text that is only control characters, rather than ask the API a search it refuses", async () => {
    expect((await ask("\u0001\u0085")).status).toBe(200);
    expect(telegram.calls).toEqual([]);
  });

  it("stops a reply of several messages where Telegram refuses one after the first, and answers the press, so a retry sends nothing twice", async () => {
    let sends = 0;
    const busy = await fakeTelegram((call) => (call.method === "sendMessage" && ++sends === 2 ? { status: 429, description: "Too Many Requests: retry after 3", retry_after: 3 } : null));
    try {
      const res = await deliver(press(privateChat(PRIVATE), user(PRIVATE), `mc:${market("open_curve")}`), { env: env({ TELEGRAM_API_ROOT: busy.url }) });
      expect(res.status).toBe(200);
      expect(busy.calls.filter((c) => c.method === "sendMessage")).toHaveLength(2);
      expect(busy.calls.filter((c) => c.method === "answerCallbackQuery")).toHaveLength(1);
    } finally {
      await busy.close();
    }
  });

  it("sends a reply's messages no faster than one a second to a chat", async () => {
    const at: number[] = [];
    const timed = await fakeTelegram((call) => {
      if (call.method === "sendMessage") at.push(performance.now());
      return null;
    });
    try {
      await deliver(press(privateChat(PRIVATE), user(PRIVATE), `mc:${market("open_curve")}`), { env: env({ TELEGRAM_API_ROOT: timed.url }) });
      expect(at.length).toBeGreaterThan(1);
      for (let i = 1; i < at.length; i++) expect(at[i]! - at[i - 1]!).toBeGreaterThanOrEqual(990);
    } finally {
      await timed.close();
    }
  });

  it("says why /buy's amount is not filled in when its market matches several", async () => {
    await ask("/buy CDEF 5");
    const [note, list] = sent();
    expect(note!.text).toBe("Several markets match, and a list's cards carry no amount. Send /buy with the address of one market below and the amount to have it filled in.");
    expect(list!.text).toMatch(/^Markets that match:\n\n1\. Market /);
    // Each listed market's whole address is on a line of its own in code, so the chat can copy what /buy takes (#389).
    const listed = (list!.reply_markup as { inline_keyboard: { callback_data?: string }[][] }).inline_keyboard.flat().flatMap((b) => (b.callback_data?.startsWith("m:") ? [b.callback_data.slice(2)] : []));
    expect(listed.length).toBeGreaterThan(1);
    const entities = list!.entities as { type: string; offset: number; length: number }[];
    for (const address of listed) expect(entities).toContainEqual({ type: "code", offset: (list!.text as string).indexOf(`\n${address}`) + 1, length: address.length });
  });

  it("lists a search's matches without their whole addresses when no command needs one", async () => {
    await ask("/market CDEF");
    const [list] = sent();
    expect(list!.text).toMatch(/^Markets that match:\n\n1\. Market [^\n]*\n2\. Market /);
    const listed = (list!.reply_markup as { inline_keyboard: { callback_data?: string }[][] }).inline_keyboard.flat().flatMap((b) => (b.callback_data?.startsWith("m:") ? [b.callback_data.slice(2)] : []));
    for (const address of listed) expect(list!.text).not.toContain(address);
  });
});

// The watch list (docs/spec/pipescope-telegram.md, Commands, "A chat's own alerts", "Private chats and
// groups"; PIPESCOPE-57; #134): /watch, /unwatch and /watching, and the Watch and Unwatch buttons.
describe("the watch list (#134)", () => {
  const ADMIN = 5000000004;
  const ANONYMOUS_ADMIN_BOT = 1087968824;
  const tax = market("tax_demo");
  const texts = () => sent().map((m) => m.text as string);
  const watched = async (chat: number) => (await watchListOf(client.db, chat, { offset: 0, limit: 100 })).entries;

  it("/watch adds a market, says what it sends, and a second /watch finds it watched", async () => {
    await ask(`/watch ${tax}`);
    await ask(`/watch ${tax}`);
    const [added, again] = sent();
    expect((added!.text as string).startsWith("This chat now watches:\nMarket 4KA1...HJdo / SOL So11...1112 of ")).toBe(true);
    expect(added!.text).toContain("It gets an alert when the market's strategy is upgraded, with the new version's Canary results for this market, and when one of its Canary outcomes changes.");
    expect(added!.text).toContain("Watching 1 of 100.");
    expect((again!.text as string).startsWith("This chat already watches:\n")).toBe(true);
    expect(buttonsOf(added!)).toEqual([{ text: "Unwatch", callback_data: `u:${tax}` }, { text: "Open in Aviary", url: `${ORIGIN}/markets/${tax}` }]);
    expect(await watched(PRIVATE)).toEqual([{ address: tax, kind: "market" }]);
    await expect(seen(added!)).toMatchFileSnapshot("__snapshots__/telegram-cards/watch-market.txt");
  });

  it("/watch adds a strategy, and refuses an address Aviary does not know, or none, storing nothing", async () => {
    await ask(`/watch ${TAX_AMM}`);
    expect(texts()[0]).toContain("It gets an alert when the strategy is upgraded, with the new version's Canary results, and for each new market of it.");
    expect(await watched(PRIVATE)).toEqual([{ address: TAX_AMM, kind: "strategy" }]);
    await ask("/unwatch " + TAX_AMM);
    telegram.calls.length = 0;
    await ask("/watch 8nYk3Wf3Ekf2s5u1nB9ypuS3wTo7hdyJW8vLbQNgT5bA");
    await ask("/watch");
    await ask("/watch sniper");
    expect(texts()).toEqual([
      "Aviary knows no market or strategy at that address. Send /help for what it answers.",
      "Send /watch with a market's or a strategy's address.",
      "Send /watch with a market's or a strategy's address.",
    ]);
    expect(await readTelegramChat(client.db, PRIVATE)).toBeNull();
  });

  it("the Watch button under a market's card and a strategy's adds it, and answers the press", async () => {
    await ask(`/market ${tax}`);
    const card = sent()[0]!;
    const watch = buttonsOf(card).find((b) => b.text === "Watch")!;
    expect(watch.callback_data).toBe(`w:${tax}`);
    telegram.calls.length = 0;
    await deliver(press(privateChat(PRIVATE), user(PRIVATE), watch.callback_data!));
    await deliver(press(privateChat(PRIVATE), user(PRIVATE), `w:${CURVE_STRATEGY}`));
    expect(texts().map((t) => t.split("\n")[0])).toEqual(["This chat now watches:", "This chat now watches:"]);
    expect(answered()).toHaveLength(2);
    expect(await watched(PRIVATE)).toEqual([
      { address: tax, kind: "market" },
      { address: CURVE_STRATEGY, kind: "strategy" },
    ]);
  });

  it("turns the pressed Watch button into Unwatch on its message, and back", async () => {
    await ask(`/market ${tax}`);
    const card = sent()[0]!;
    const onCard = (markup: unknown, data: string) => ({
      update_id: updateId++,
      callback_query: { id: `q${updateId}`, from: user(PRIVATE), chat_instance: "1", data, message: { message_id: 77, date: 1_796_000_000, chat: privateChat(PRIVATE), from: BOT_INFO, text: "card", reply_markup: markup } },
    });
    telegram.calls.length = 0;
    await deliver(onCard(card.reply_markup, `w:${tax}`));
    const edits = () => telegram.calls.filter((c) => c.method === "editMessageReplyMarkup").map((c) => c.payload);
    expect(edits()).toHaveLength(1);
    expect(edits()[0]).toMatchObject({ chat_id: PRIVATE, message_id: 77 });
    const toggled = edits()[0]!.reply_markup as Keyboard;
    expect(toggled.inline_keyboard.at(-1)).toEqual([{ text: "Unwatch", callback_data: `u:${tax}` }, { text: "Open in Aviary", url: `${ORIGIN}/markets/${tax}` }]);
    await deliver(onCard(toggled, `u:${tax}`));
    expect((edits()[1]!.reply_markup as Keyboard).inline_keyboard).toEqual((card.reply_markup as Keyboard).inline_keyboard);
    expect(await readTelegramChat(client.db, PRIVATE)).toBeNull();
  });

  it("the page's Get alerts link, /start with the address, opens the card with its Watch button, which watches it", async () => {
    await ask(`/start ${tax}`);
    const card = sent().find((m) => buttonsOf(m).some((b) => b.text === "Watch"))!;
    expect(card.text).toContain(`Market ${tax}`);
    telegram.calls.length = 0;
    await deliver(press(privateChat(PRIVATE), user(PRIVATE), buttonsOf(card).find((b) => b.text === "Watch")!.callback_data!));
    expect(texts()[0]!.startsWith("This chat now watches:")).toBe(true);
    expect(await watched(PRIVATE)).toEqual([{ address: tax, kind: "market" }]);
  });

  it("/unwatch and the Unwatch button take it off, the last forgetting the chat, and say when it was not watched", async () => {
    await ask(`/watch ${tax}`);
    await ask(`/watch ${TAX_AMM}`);
    telegram.calls.length = 0;
    await ask(`/unwatch ${tax}`);
    await deliver(press(privateChat(PRIVATE), user(PRIVATE), `u:${TAX_AMM}`));
    await ask(`/unwatch ${tax}`);
    await ask("/unwatch");
    expect(texts()).toEqual([
      `This chat no longer watches the market ${tax}.`,
      `This chat no longer watches the strategy ${TAX_AMM}.`,
      `This chat does not watch ${tax}. Send /watching for what it watches.`,
      "Send /unwatch with the address of a market or a strategy this chat watches.",
    ]);
    expect(buttonsOf(sent()[0]!)).toEqual([{ text: "Watch", callback_data: `w:${tax}` }]);
    expect(await readTelegramChat(client.db, PRIVATE)).toBeNull();
  });

  it("/watching lists the chat's watch list a page at a time, each entry's number opening its card", async () => {
    await ask("/watching");
    expect(texts()[0]).toBe("This chat watches nothing. Send /watch with a market's or a strategy's address, or press Watch under its card.");
    for (const label of Object.keys(RECORDS)) await watchAddress(client.db, PRIVATE, "private", { address: market(label), kind: "market" }, 100);
    for (const label of Object.keys(RECORDS)) await watchAddress(client.db, PRIVATE, "private", { address: RECORDS[label]![0]!.strategy!, kind: "strategy" }, 100);
    await watchAddress(client.db, PRIVATE, "private", { address: UPGRADED_MARKET, kind: "market" }, 100);
    await watchAddress(client.db, PRIVATE, "private", { address: "Gone1111111111111111111111111111111", kind: "strategy" }, 100);
    const total = (await watchListOf(client.db, PRIVATE, { offset: 0, limit: 100 })).total;
    telegram.calls.length = 0;
    await ask("/watching");
    await ask("/watching 2");
    await ask("/watching two");
    const [first, second, bad] = sent();
    expect((first!.text as string).startsWith(`This chat watches ${total} of at most 100 strategies and markets. Page 1 of 2:\n\n1. Market `)).toBe(true);
    expect(first!.text).toContain("Send /watching 2 for the next page");
    expect(buttonsOf(first!)[0]).toEqual({ text: "1", callback_data: `m:${market(Object.keys(RECORDS)[0]!)}` });
    expect(total).toBe(12);
    expect(second!.text).toContain(`Page 2 of 2:\n\n11. Market 4KA1...HJdo / SOL So11...1112 of Upgr...1111, created 10 Nov 2026\n${UPGRADED_MARKET}\n12. Strategy Gone...1111, which Aviary no longer knows\nGone1111111111111111111111111111111\n\n`);
    // The listed address, as a tap on its code entity copies it, is what /unwatch takes (#389).
    expect(second!.entities).toContainEqual({ type: "code", offset: (second!.text as string).indexOf("\nGone1111111111111111111111111111111\n") + 1, length: 35 });
    telegram.calls.length = 0;
    await ask("/unwatch Gone1111111111111111111111111111111");
    expect(texts()[0]).toBe("This chat no longer watches the strategy Gone1111111111111111111111111111111.");
    expect((await watchListOf(client.db, PRIVATE, { offset: 0, limit: 100 })).total).toBe(11);
    expect(bad!.text).toBe("Send /watching alone, or with a page number such as 2.");
    await expect(seen(first!)).toMatchFileSnapshot("__snapshots__/telegram-cards/watching.txt");
  });

  it("refuses a 101st, saying how to make room", async () => {
    for (let i = 0; i < 100; i++) await watchAddress(client.db, PRIVATE, "private", { address: `Watched${"ABCDEFGHJKLMNPQRSTUVWXYZ"[i % 24]}${"ABCDEFGHJKLMNPQRSTUVWXYZ"[Math.floor(i / 24)]}`.padEnd(32, "1"), kind: "market" }, 100);
    await ask(`/watch ${tax}`);
    expect(texts()[0]).toBe("This chat watches 100 strategies and markets, the most it may. Send /watching for the list and each one's address, then /unwatch with one of them to make room.");
    expect((await watchListOf(client.db, PRIVATE, { offset: 0, limit: 200 })).total).toBe(100);
  });

  it("in a group, lets only its admins change the watch list, anonymous or by button, and anyone see it", async () => {
    await deliver(message(groupChat, user(MEMBER), `/watch@${BOT_INFO.username} ${tax}`));
    await deliver(press(groupChat, user(MEMBER), `w:${tax}`));
    expect(texts()).toEqual(["In a group, only its admins can change what the bot keeps for it. Send /help for what it answers."]);
    // The press is answered on the presser's screen alone.
    expect(answered().at(-1)).toMatchObject({ text: "In a group, only its admins can change what the bot keeps for it. Send /help for what it answers." });
    expect(await readTelegramChat(client.db, GROUP)).toBeNull();

    telegram.calls.length = 0;
    await deliver(press(groupChat, user(ADMIN), `w:${tax}`));
    await deliver({ update_id: updateId++, message: { message_id: updateId, date: 1_796_000_000, chat: groupChat, from: { id: ANONYMOUS_ADMIN_BOT, is_bot: true, first_name: "Group" }, sender_chat: groupChat, text: `/watch ${TAX_AMM}` } });
    await deliver(message(groupChat, user(MEMBER), "/watching"));
    await deliver(message(groupChat, user(MEMBER), `/unwatch ${tax}`));
    expect(texts().map((t) => t.split("\n")[0])).toEqual([
      "This chat now watches:",
      "This chat now watches:",
      "This chat watches 2 of at most 100 strategies and markets:",
      "In a group, only its admins can change what the bot keeps for it. Send /help for what it answers.",
    ]);
    expect(await watched(GROUP)).toEqual([
      { address: tax, kind: "market" },
      { address: TAX_AMM, kind: "strategy" },
    ]);
  });

  it("answers a Watch press once with why when the API refuses its read, and answers the press", async () => {
    const request = app.request.bind(app);
    vi.spyOn(app, "request").mockImplementation(((input: string, ...rest: unknown[]) =>
      String(input).startsWith("/v1/markets/") ? Promise.resolve(new Response(JSON.stringify({ error: "refused" }), { status: 400 })) : (request as (...a: unknown[]) => Promise<Response>)(input, ...rest)) as typeof app.request);
    const res = await deliver(press(privateChat(PRIVATE), user(PRIVATE), `w:${tax}`));
    vi.restoreAllMocks();
    expect(res.status).toBe(200);
    expect(texts()).toEqual(["Aviary could not answer that. Send /help for what it answers."]);
    expect(answered()).toHaveLength(1);
    expect(await readTelegramChat(client.db, PRIVATE)).toBeNull();
  });

  it("counts /watch, /unwatch, /watching and the buttons against the chat's lookups", async () => {
    const { LOOKUPS_PER_MINUTE } = await import("terminal-telegram");
    const limited = env({ TELEGRAM_LOOKUPS: { limit: async () => ({ success: false }) } as unknown as Bindings["TELEGRAM_LOOKUPS"] });
    for (const text of [`/watch ${tax}`, `/unwatch ${tax}`, "/watching"]) await deliver(message(privateChat(PRIVATE), user(PRIVATE), text), { env: limited });
    await deliver(press(privateChat(PRIVATE), user(PRIVATE), `w:${tax}`), { env: limited });
    expect(texts()).toEqual(Array.from({ length: 3 }, () => `This chat has made ${LOOKUPS_PER_MINUTE} lookups in the last minute, the most it may. Try again in a minute.`));
    expect(answered()).toHaveLength(1);
    expect(await readTelegramChat(client.db, PRIVATE)).toBeNull();
  });
});
