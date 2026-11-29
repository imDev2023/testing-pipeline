// The feed's sort orders (#262): `GET /v1/markets?sort=&order=` sorts by liquidity or volume on the SOL
// side, by Canary's ordinary return or by when a market was created, in the API, so every page of the
// feed agrees; markets with nothing to sort by come last either way, and ties go newest first.
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { createDb, marketMints, markets, mints, programVersions, startCanaryRun, storeCanaryMarket, trades, type CanaryRecord } from "terminal-db";
import { createTestDatabase } from "terminal-db/testing";
import { indexTransactions, pipelineHandler, type RawTransaction } from "terminal-indexer";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MarketsPage, type ApiError } from "../src/contract";
import { app } from "../src/index";
import { bindings, executionContext } from "./fakes";

const fixture = (name: string) => JSON.parse(readFileSync(`${import.meta.dirname}/../../../packages/terminal-indexer/test/fixtures/${name}.json`, "utf8")) as RawTransaction;
const [registered, created, swap] = ["registered", "marketCreated", "swap"].map(fixture) as [RawTransaction, RawTransaction, RawTransaction];

const STRATEGY = "J4sA9oSJKgJukRid3ZzuYppHtUT8gu1psW57J9xonW9t";
/** The fixtures' own market, created on 2026-11-22: the oldest, with no SOL vault read and no Canary run. */
const FIXTURE_MARKET = "7Vh9qtYfzaiu4nYwQGaBBZ4JpB1cXM4MoJakjXcpVLcz";
const TOKEN = "5iEQzUi2ANPiQWKdcbyUU3EXnYviCiNKS6hbXzc3sSVX";
const OTHER_TOKEN = "6DsWfiJk2zcHAgYjsMZYULGrVgzeedtnKbdy76vReMyp";
const WSOL = "So11111111111111111111111111111111111111112";
const DEPLOY_SLOT = 520_000_000;
const SOL = 1_000_000_000;

/**
 * Five markets, oldest first: A to E, each with what its SOL vault holds (null: no SOL side), the SOL
 * its trades of the last day moved, and Canary's ordinary return in parts per million (null: not run).
 */
const MARKETS = [
  { name: "A", address: "AAAAsortMarket11111111111111111111111111111", sol: 5 * SOL, volume: 0.3 * SOL, canary: 900_000 },
  { name: "B", address: "BBBBsortMarket11111111111111111111111111111", sol: 10 * SOL, volume: 0, canary: 980_000 },
  { name: "C", address: "CCCCsortMarket11111111111111111111111111111", sol: null, volume: 0, canary: null },
  { name: "D", address: "DDDDsortMarket11111111111111111111111111111", sol: 1 * SOL, volume: 1 * SOL, canary: 500_000 },
  { name: "E", address: "EEEEsortMarket11111111111111111111111111111", sol: 10 * SOL, volume: 0, canary: null },
] as const;
const NAME = new Map<string, string>([...MARKETS.map((m) => [m.address, m.name] as const), [FIXTURE_MARKET, "F"]]);

function cost(market: string, returnPpm: number): CanaryRecord {
  return {
    id: `cost:${market}:${DEPLOY_SLOT}:${DEPLOY_SLOT + 1}`,
    check: "cost",
    harness: "canary/0.3.1",
    cluster: "devnet",
    slot: DEPLOY_SLOT + 1,
    run_at: Date.UTC(2026, 10, 29, 4) / 1000,
    strategy: STRATEGY,
    strategy_version: { deploy_slot: DEPLOY_SLOT, executable_sha256: "bb".repeat(32) },
    router_version: { deploy_slot: 100, executable_sha256: "cd".repeat(32) },
    market,
    inputs: {},
    outcome: "pass",
    reason: "Every size that round-tripped returns 95.0% or more.",
    numbers: { pairs: [{ reference: { amount: 10_000_000, return_ppm: returnPpm }, returns: [{ amount: 10_000_000, return_ppm: returnPpm, amount_words: "0.01 SOL" }] }] },
  };
}

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let env: ReturnType<typeof bindings>;
beforeAll(async () => {
  database = await createTestDatabase();
  env = bindings({ databaseUrl: database.url, rpcUrl: "http://127.0.0.1:9/never-called" });
  const { db, close } = createDb(database.url);
  try {
    await indexTransactions(db, pipelineHandler({ candleSeconds: [] }), [registered, created, swap]);
    await db.insert(mints).values([
      { address: TOKEN, readable: true, tokenProgram: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", decimals: 6, supply: "1" },
      { address: OTHER_TOKEN, readable: true, tokenProgram: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", decimals: 6, supply: "1" },
      { address: WSOL, readable: true, tokenProgram: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", decimals: 9, supply: "0" },
    ]).onConflictDoNothing();
    // The fixture market's vaults are not read: no SOL held to sort by, though it has a SOL side.
    await db.update(marketMints).set({ vaultAmount: null }).where(eq(marketMints.market, FIXTURE_MARKET));
    await db.insert(programVersions).values({ program: STRATEGY, deploySlot: BigInt(DEPLOY_SLOT), role: "strategy", executableSha256: "bb".repeat(32) });
    const [bought] = await db.select().from(trades).where(eq(trades.signature, swap.transaction.signatures[0]!));
    const now = Math.floor(Date.now() / 1000);
    for (const [i, m] of MARKETS.entries()) {
      await db.insert(markets).values({ address: m.address, strategyProgram: STRATEGY, marketState: m.address, createdBy: bought!.trader, createdAt: new Date(Date.UTC(2026, 10, 25 + i)) });
      const held = m.sol === null ? [TOKEN, OTHER_TOKEN] : [TOKEN, WSOL];
      await db.insert(marketMints).values(held.map((mint, position) => ({ market: m.address, position, mint, vault: null, vaultAmount: mint === WSOL ? String(m.sol) : "1000" })));
      if (m.volume) {
        // A buy of half the volume and a sale of the other half: SOL in, then SOL out.
        await db.insert(trades).values([
          { ...bought!, signature: `${m.name}buy${"1".repeat(84)}`, market: m.address, unixTimestamp: BigInt(now - 600), inputMint: WSOL, outputMint: TOKEN, netSent: String(m.volume / 2), received: "10" },
          { ...bought!, signature: `${m.name}sell${"1".repeat(83)}`, market: m.address, unixTimestamp: BigInt(now - 300), inputMint: TOKEN, outputMint: WSOL, netSent: "10", received: String(m.volume / 2) },
        ]);
      }
    }
    const version = { program: STRATEGY, deploySlot: BigInt(DEPLOY_SLOT) };
    const ran = MARKETS.filter((m) => m.canary !== null);
    const run = await startCanaryRun(db, { version, trigger: "sweep", delayMs: 0, markets: ran.map((m) => m.address) });
    for (const m of ran) await storeCanaryMarket(db, { runId: run, version, market: m.address, records: [cost(m.address, m.canary!)], notes: [], rounds: 1, rpcRequests: 1, containerMs: 1 });
  } finally {
    await close();
  }
});
afterAll(async () => {
  await database?.drop();
});

async function get(path: string): Promise<{ status: number; body: unknown }> {
  const { ctx, settle } = executionContext();
  const response = await app.request(path, {}, env, ctx);
  await settle();
  return { status: response.status, body: await response.json() };
}

/** Every market of a sort, by name, read page by page through the API's cursors, `limit` at a time. */
async function sorted(query: string, limit = 50): Promise<string> {
  const names: string[] = [];
  let next: string | null = null;
  do {
    const { status, body } = await get(`/v1/markets?limit=${limit}${query ? `&${query}` : ""}${next ? `&before=${encodeURIComponent(next)}` : ""}`);
    expect(status, JSON.stringify(body)).toBe(200);
    const page = MarketsPage.parse(body);
    names.push(...page.markets.map((m) => NAME.get(m.address)!));
    next = page.next;
  } while (next);
  return names.join("");
}

describe("GET /v1/markets?sort=", () => {
  it("lists newest first unless asked otherwise, and oldest first by created ascending", async () => {
    expect(await sorted("")).toBe("EDCBAF");
    expect(await sorted("sort=created")).toBe("EDCBAF");
    expect(await sorted("sort=created&order=asc")).toBe("FABCDE");
  });

  it("sorts by the SOL a market holds, ties newest first, and markets with no SOL held to sort by last", async () => {
    expect(await sorted("sort=liquidity")).toBe("EBADCF");
    expect(await sorted("sort=liquidity&order=asc")).toBe("DAEBCF");
  });

  it("sorts by the SOL moved in the last 24 hours, both ways, with markets that have no SOL side last", async () => {
    expect(await sorted("sort=volume")).toBe("DAEBFC");
    expect(await sorted("sort=volume&order=asc")).toBe("EBFADC");
  });

  it("sorts by Canary's ordinary return, with markets Canary has not run last", async () => {
    expect(await sorted("sort=canary")).toBe("BADECF");
    expect(await sorted("sort=canary&order=asc")).toBe("DABECF");
  });

  it("pages every sort with its own cursors, one market at a time, in the same order as one page", async () => {
    for (const query of ["sort=created", "sort=created&order=asc", "sort=liquidity", "sort=liquidity&order=asc", "sort=volume", "sort=volume&order=asc", "sort=canary", "sort=canary&order=asc"]) {
      expect(await sorted(query, 1), query).toBe(await sorted(query));
      expect(await sorted(query, 2), query).toBe(await sorted(query));
    }
    // Some eighty requests, each a page.
  }, 30_000);

  it("sorts what the filters keep, and counts as without a sort", async () => {
    const page = MarketsPage.parse((await get(`/v1/markets?sort=volume&min_sol_liquidity=${5 * SOL}`)).body);
    expect(page.markets.map((m) => NAME.get(m.address)).join("")).toBe("AEB");
    expect([page.total, page.matching]).toEqual([6, 3]);
  });

  it("refuses a sort or an order it does not know, and a cursor written for another sort", async () => {
    const unknown = await get("/v1/markets?sort=price");
    expect(unknown.status).toBe(400);
    expect((unknown.body as ApiError).error).toBe("sort is one of created, liquidity, volume, canary.");
    const order = await get("/v1/markets?sort=volume&order=up");
    expect(order.status).toBe(400);
    expect((order.body as ApiError).error).toBe("order is asc or desc.");
    const first = MarketsPage.parse((await get("/v1/markets?limit=1&sort=liquidity")).body);
    for (const other of ["", "&sort=volume", "&sort=liquidity&order=asc"]) {
      const refused = await get(`/v1/markets?limit=1${other}&before=${encodeURIComponent(first.next!)}`);
      expect(refused.status, other).toBe(400);
      expect((refused.body as ApiError).error).toBe("before is not a cursor this API wrote; pass a page's next as it came.");
    }
  });
});
