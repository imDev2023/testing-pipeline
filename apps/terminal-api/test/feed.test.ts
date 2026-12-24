// The feed's endpoints in the zod contract (docs/spec/pipescope-architecture.md, API): strategies,
// markets newest first and paged, a market, its trades and a trader's swaps, each market and trade
// with `quote_mint` and `base_mint` by the quote mint order in ./config (PIPESCOPE-74). The database
// is filled by the indexer from real devnet transactions, with the vaults as a read would leave them.
import { readFileSync } from "node:fs";
import { eq, inArray } from "drizzle-orm";
import { candles, createDb, marketMints, markets, mints, trades } from "terminal-db";
import { createTestDatabase } from "terminal-db/testing";
import { indexTransactions, pipelineHandler, type RawTransaction } from "terminal-indexer";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Market, MarketsPage, Overview, Strategy, StrategiesList, TraderTradesPage, TradesPage, type ApiError } from "../src/contract";
import { app } from "../src/index";
import { COUNTERFLOW } from "../src/products/counterflow/config";
import { bindings, executionContext } from "./fakes";

const fixture = (name: string) => JSON.parse(readFileSync(`${import.meta.dirname}/../../../packages/terminal-indexer/test/fixtures/${name}.json`, "utf8")) as RawTransaction;
const [registered, created, swap, multi] = ["registered", "marketCreated", "swap", "multiEvent"].map(fixture) as [RawTransaction, RawTransaction, RawTransaction, RawTransaction];

const STRATEGY = "J4sA9oSJKgJukRid3ZzuYppHtUT8gu1psW57J9xonW9t";
const MARKET = "7Vh9qtYfzaiu4nYwQGaBBZ4JpB1cXM4MoJakjXcpVLcz";
const TOKEN = "5iEQzUi2ANPiQWKdcbyUU3EXnYviCiNKS6hbXzc3sSVX";
const WSOL = "So11111111111111111111111111111111111111112";
const TRADER = "9rYtQM57An5FRiVMkE5aZVRMtq5i1uwN3iiAEjRoywCt";
const EARLIER_SELL = "4Eyg9G7jATi6KCjgYVm9u1DdYXwehmLGKrU1QFeYyBdv6QWVWdivPdQDTmG4YpsL61aEunMkFF1yYYyU8joRAwHg";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let env: ReturnType<typeof bindings>;
beforeAll(async () => {
  database = await createTestDatabase();
  env = bindings({ databaseUrl: database.url, rpcUrl: "http://127.0.0.1:9/never-called" });
  const { db, close } = createDb(database.url);
  try {
    await indexTransactions(db, pipelineHandler({ candleSeconds: [] }), [registered, multi, created, swap]);
    // What refreshMarkets leaves after reading the market's account, vaults and mints.
    await db.update(markets).set({ feeMint: WSOL, supportsExactOut: false }).where(eq(markets.address, MARKET));
    await db.update(marketMints).set({ vault: "2yLyoJtMyVYu7G1uMCr8mJKzVZj53fFHrJ8Fzb5iT6st", vaultAmount: "774943493703585" }).where(eq(marketMints.mint, TOKEN));
    await db.update(marketMints).set({ vault: "8qTRTAXmbpVCFmKRNH5nkF2XGb1HpSDhjeqkyaqMvQC2", vaultAmount: "31000000000" }).where(eq(marketMints.mint, WSOL));
    await db.insert(mints).values([
      { address: TOKEN, readable: true, tokenProgram: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", decimals: 6, supply: "1000000000000000" },
      { address: WSOL, readable: true, tokenProgram: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", decimals: 9, supply: "0" },
    ]).onConflictDoNothing();
    // An earlier sell by the same trader on the same market, so a trader's swaps fill more than one page.
    const [bought] = await db.select().from(trades).where(eq(trades.signature, swap.transaction.signatures[0]!));
    await db.insert(trades).values({ ...bought!, signature: EARLIER_SELL, slot: 525139900n, blockIndex: 7, inputMint: TOKEN, outputMint: WSOL, netSent: "1000", received: "39" });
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

/**
 * Runs `check` with these markets, their mints in order and these trades (each a copy of the
 * fixture's swap) and candles in the database, and takes them all out again afterwards, so no other test sees them.
 */
async function withMarkets(
  added: { address: string; strategy: string; mints: string[] }[],
  swaps: { signature: string; market: string; trader: string; inputMint: string; outputMint: string }[],
  check: () => Promise<void>,
  candleRows: (typeof candles.$inferInsert)[] = [],
): Promise<void> {
  const { db, close } = createDb(database.url);
  const [bought] = await db.select().from(trades).where(eq(trades.signature, swap.transaction.signatures[0]!));
  try {
    for (const m of added) {
      await db.insert(markets).values({ address: m.address, strategyProgram: m.strategy, marketState: m.address, createdBy: TRADER, createdAt: new Date("2026-11-28T00:00:00Z") });
      await db.insert(marketMints).values(m.mints.map((mint, position) => ({ market: m.address, position, mint, vault: null, vaultAmount: "0" })));
    }
    if (swaps.length) await db.insert(trades).values(swaps.map((t) => ({ ...bought!, ...t })));
    if (candleRows.length) await db.insert(candles).values(candleRows);
    await check();
  } finally {
    if (swaps.length) await db.delete(trades).where(inArray(trades.signature, swaps.map((t) => t.signature)));
    for (const m of added) {
      await db.delete(candles).where(eq(candles.market, m.address));
      await db.delete(marketMints).where(eq(marketMints.market, m.address));
      await db.delete(markets).where(eq(markets.address, m.address));
    }
    await close();
  }
}

describe("GET /v1/strategies", () => {
  it("lists every strategy with its registration and market count", async () => {
    const { status, body } = await get("/v1/strategies");
    expect(status).toBe(200);
    const { strategies } = StrategiesList.parse(body);
    expect(strategies).toContainEqual(
      expect.objectContaining({
        program: STRATEGY,
        metadata_uri: expect.stringMatching(/^https:\/\//),
        fee_paid: "10000000",
        registered_at: new Date(registered.blockTime! * 1000).toISOString(),
        registered_signature: registered.transaction.signatures[0],
        market_count: 1,
        // Its metadata not fetched yet and its program not watched yet: no name and no flags.
        name: null,
        metadata: expect.objectContaining({ status: "not-fetched" }),
        flags: [],
      }),
    );
  });

  it("answers one strategy, and a 404 that says so for an address that is none", async () => {
    expect(Strategy.parse((await get(`/v1/strategies/${STRATEGY}`)).body).market_count).toBe(1);
    const missing = await get(`/v1/strategies/${TRADER}`);
    expect(missing.status).toBe(404);
    expect((missing.body as ApiError).error).toBe("Aviary knows no strategy registered with Pipeline at this address.");
  });
});

describe("GET /v1/markets", () => {
  it("lists markets newest first, each with its pair base first, what each vault holds, and its last 24 hours in the quote mint", async () => {
    const { status, body } = await get("/v1/markets");
    expect(status).toBe(200);
    const page = MarketsPage.parse(body);
    expect(page.total).toBe(2);
    expect(page.markets.map((m) => m.address)).toEqual([MARKET, expect.any(String)]);
    expect(page.markets[0]).toEqual({
      address: MARKET,
      strategy: STRATEGY,
      market_state: "EE3ifuzvJGAtcY6xTxxr26ezaXG1cethHvA52R3r6x1U",
      created_at: new Date(created.blockTime! * 1000).toISOString(),
      created_by: TRADER,
      created_signature: created.transaction.signatures[0],
      fee_mint: WSOL,
      supports_exact_out: false,
      quote_mint: WSOL,
      base_mint: TOKEN,
      mints: [
        // Read before mints kept their flags: none known yet.
        { mint: TOKEN, symbol: null, token: null, decimals: 6, vault: "2yLyoJtMyVYu7G1uMCr8mJKzVZj53fFHrJ8Fzb5iT6st", liquidity: "774943493703585", flags: null, short_of: null },
        { mint: WSOL, symbol: "SOL", token: null, decimals: 9, vault: "8qTRTAXmbpVCFmKRNH5nkF2XGb1HpSDhjeqkyaqMvQC2", liquidity: "31000000000", flags: null, short_of: null },
      ],
      // The swap fixture is from 2026-11-22, more than a day before CI may run it.
      stats_24h: expect.objectContaining({ volume_quote: expect.stringMatching(/^\d+$/), trades: expect.any(Number) }),
      strategy_name: null,
      strategy_metadata: "not-fetched",
      flags: [],
      // Canary has not run it.
      canary: null,
      // The file's fixtures write no candles.
      price_24h: { points: Array(24).fill(null), change_pct: null },
      launch: null,
    });
  });

  it("pages with the limit asked for and a cursor to the next page", async () => {
    const first = MarketsPage.parse((await get("/v1/markets?limit=1")).body);
    expect(first.markets).toHaveLength(1);
    expect(first.next).not.toBeNull();
    const second = MarketsPage.parse((await get(`/v1/markets?limit=1&before=${encodeURIComponent(first.next!)}`)).body);
    expect(second.markets.map((m) => m.address)).not.toContain(MARKET);
    expect(second.next).toBeNull();
  });

  it("refuses a limit above the most it serves, saying what that is", async () => {
    const { status, body } = await get("/v1/markets?limit=100000");
    expect(status).toBe(400);
    expect((body as ApiError).error).toMatch(/^limit is at most \d+\.$/);
  });

  it("answers one market, and a 404 that says so for an address that is none", async () => {
    expect(Market.parse((await get(`/v1/markets/${MARKET}`)).body).base_mint).toBe(TOKEN);
    const missing = await get(`/v1/markets/${TRADER}`);
    expect(missing.status).toBe(404);
    expect((missing.body as ApiError).error).toBe("Aviary knows no market created through Pipeline at this address.");
  });
});

describe("GET /v1/overview", () => {
  // The home page's live numbers (#261): how many markets and strategies Pipeline has, the SOL its
  // markets moved in the last 24 hours and in how many trades, and what Canary's lead check found.
  const RECENT = "3overviewRecentBuyXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX";
  beforeAll(async () => {
    const { db, close } = createDb(database.url);
    try {
      const [bought] = await db.select().from(trades).where(eq(trades.signature, swap.transaction.signatures[0]!));
      await db.insert(trades).values({ ...bought!, signature: RECENT, slot: 999_000_000n, blockIndex: 0, unixTimestamp: BigInt(Math.floor(Date.now() / 1000) - 60), inputMint: WSOL, outputMint: TOKEN, netSent: "250000000", received: "1000" });
    } finally {
      await close();
    }
  });
  afterAll(async () => {
    const { db, close } = createDb(database.url);
    try {
      await db.delete(trades).where(eq(trades.signature, RECENT));
    } finally {
      await close();
    }
  });

  it("counts the markets and strategies, the last 24 hours' SOL volume and trades, and what Canary found", async () => {
    const { status, body } = await get("/v1/overview");
    expect(status).toBe(200);
    const overview = Overview.parse(body);
    expect(overview.markets).toBe(2);
    expect(overview.strategies).toBe(1);
    // The one recent buy put 0.25 SOL in; the fixtures' own swaps are days old unless CI runs the day they were made.
    expect(BigInt(overview.volume_24h.sol_lamports)).toBeGreaterThanOrEqual(250_000_000n);
    expect(overview.volume_24h.trades).toBeGreaterThanOrEqual(1);
    // Canary has run none of them.
    expect(overview.canary).toEqual({ checked: 0, nothing_flagged: 0, warn: 0, fail: 0, refuses: 0, run_at: null });
  });
});

describe("trades", () => {
  const expected = {
    signature: swap.transaction.signatures[0],
    event_index: 0,
    slot: 525139941,
    block_index: 4,
    block_time: new Date(swap.blockTime! * 1000).toISOString(),
    market: MARKET,
    trader: TRADER,
    input_mint: WSOL,
    output_mint: TOKEN,
    mode: "exact_in",
    net_sent: "1000000000",
    received: "25056506296415",
    pipeline_fee: "2500000",
    fee_mint: WSOL,
    integrator: null,
    integrator_fee: "0",
    integrator_fee_mint: WSOL,
    quote_mint: WSOL,
    base_mint: TOKEN,
    side: "buy",
  };

  it("lists a market's trades newest first, each a buy or a sell of its base mint", async () => {
    const page = TradesPage.parse((await get(`/v1/markets/${MARKET}/trades`)).body);
    expect(page.trades[0]).toEqual(expected);
    expect(page.trades[1]).toMatchObject({ signature: EARLIER_SELL, side: "sell", quote_mint: WSOL, base_mint: TOKEN });
    expect(page.next).toBeNull();
  });

  it("names the mint each trade's integrator fee was taken in: the output mint for a sale whose integrator was paid out of its SOL (#465)", async () => {
    // A devnet sale on the lending AMM after Pipeline 0.7.1 (slot 536,511,450): 27,998,840 lamports to the integrator, out of what arrived.
    const outputFee = fixture("swap-0.7-output-fee");
    const { db, close } = createDb(database.url);
    try {
      await indexTransactions(db, pipelineHandler({ candleSeconds: [] }), [outputFee]);
      const [row] = await db.select().from(trades).where(eq(trades.signature, outputFee.transaction.signatures[0]!));
      const page = TradesPage.parse((await get(`/v1/traders/${row!.trader}/trades`)).body);
      expect(page.trades).toEqual([
        expect.objectContaining({ signature: row!.signature, input_mint: row!.inputMint, output_mint: WSOL, integrator_fee: "27998840", integrator_fee_mint: WSOL }),
      ]);
      expect(row!.inputMint).not.toBe(WSOL);
    } finally {
      await db.delete(trades).where(eq(trades.signature, outputFee.transaction.signatures[0]!));
      await close();
    }
  });

  it("reads a trade row with no integrator fee mint, as the Worker live during a deploy's migration writes it, as paying in the input mint", async () => {
    const { db, close } = createDb(database.url);
    try {
      await db.update(trades).set({ integratorFeeMint: null }).where(eq(trades.signature, EARLIER_SELL));
      const page = TradesPage.parse((await get(`/v1/traders/${TRADER}/trades`)).body);
      expect(page.trades.find((t) => t.signature === EARLIER_SELL)).toMatchObject({ input_mint: TOKEN, integrator_fee_mint: TOKEN });
    } finally {
      await db.update(trades).set({ integratorFeeMint: WSOL }).where(eq(trades.signature, EARLIER_SELL));
      await close();
    }
  });

  it("lists a trader's swaps on every market, newest first, paged by a cursor", async () => {
    const all = TradesPage.parse((await get(`/v1/traders/${TRADER}/trades`)).body);
    expect(all.trades.map((t) => t.signature)).toEqual([swap.transaction.signatures[0], EARLIER_SELL]);
    const first = TradesPage.parse((await get(`/v1/traders/${TRADER}/trades?limit=1`)).body);
    expect(first.trades).toEqual([expected]);
    const rest = TraderTradesPage.parse((await get(`/v1/traders/${TRADER}/trades?limit=100&before=${encodeURIComponent(first.next!)}`)).body);
    expect(rest.trades).toEqual([all.trades[1]]);
    expect(rest.next).toBeNull();
  });

  it("names every mint a trader's page of swaps holds, with its decimals, for the wallet page (#122)", async () => {
    const page = TraderTradesPage.parse((await get(`/v1/traders/${TRADER}/trades`)).body);
    expect(page.mints).toEqual([
      { mint: TOKEN, symbol: null, token: null, decimals: 6, short_of: null },
      { mint: WSOL, symbol: "SOL", token: null, decimals: 9, short_of: null },
    ]);
    const none = TraderTradesPage.parse((await get(`/v1/traders/${MARKET}/trades`)).body);
    expect(none).toEqual({ trades: [], next: null, mints: [] });
  });

  // A Counterflow market's mints by place: QUOTE (wrapped SOL), X, and BEAR, which shorts X; a Short buys BEAR with QUOTE.
  const POOL = "21kzC1K8g5yTNCNBwYEsnoTqKXpQNSw9xg9V4kRqX8w4";
  const X = "CYkRWRkwQdHB8qwF1pjB1i48v9xvBcw61ofkF4Yz5W7Z";
  const BEAR = "5wvbwKUQ4UXezPEZKxZ6QAcd2UrzW9fMrKRj6m9dHC9N";
  // Another strategy's market that trades BEAR against SOL, and a market the registry has not recorded yet.
  const OTHER = "BEARpairMarket1111111111111111111111111111";
  const UNREGISTERED = "UnregisteredMarket11111111111111111111111";

  it("names a Counterflow market's BEAR in a trader's swaps with the mint it shorts, so the wallet page calls it Short X (#259)", async () => {
    const SHORTER = "E69PqdUigwXRBdCBR5LfkACb9f342QsRK8oRGGdtJnAW";
    await withMarkets(
      [{ address: POOL, strategy: COUNTERFLOW.program, mints: [WSOL, X, BEAR] }],
      [{ signature: "3Short1111111111111111111111111111111111111111111111111111111111111111111111111111111111", market: POOL, trader: SHORTER, inputMint: WSOL, outputMint: BEAR }],
      async () => {
        const page = TraderTradesPage.parse((await get(`/v1/traders/${SHORTER}/trades`)).body);
        expect(page.trades.map((t) => [t.quote_mint, t.base_mint])).toEqual([[WSOL, BEAR]]);
        const named = new Map(page.mints.map((m) => [m.mint, m.short_of]));
        expect(named.get(BEAR)).toBe(X);
        expect(named.get(WSOL)).toBeNull();
      },
    );
  });

  it("names BEAR from its own pool on a page without it, and every traded mint even where the market is not registered yet (#259)", async () => {
    const HOLDER = "HoLDerWaLLet1111111111111111111111111111111";
    await withMarkets(
      [
        { address: POOL, strategy: COUNTERFLOW.program, mints: [WSOL, X, BEAR] },
        { address: OTHER, strategy: STRATEGY, mints: [BEAR, WSOL] },
      ],
      [
        { signature: "4Other111111111111111111111111111111111111111111111111111111111111111111111111111111111", market: OTHER, trader: HOLDER, inputMint: BEAR, outputMint: WSOL },
        { signature: "5Unreg111111111111111111111111111111111111111111111111111111111111111111111111111111111", market: UNREGISTERED, trader: HOLDER, inputMint: WSOL, outputMint: TOKEN },
      ],
      async () => {
        const page = TraderTradesPage.parse((await get(`/v1/traders/${HOLDER}/trades`)).body);
        const named = new Map(page.mints.map((m) => [m.mint, m]));
        expect(named.get(BEAR)?.short_of).toBe(X);
        // X itself is named too, though no market on the page holds it, so the wallet page can call BEAR "Short X" (#262).
        expect(named.get(X)).toEqual({ mint: X, symbol: null, token: null, decimals: null, short_of: null });
        expect(named.get(WSOL)).toEqual({ mint: WSOL, symbol: "SOL", token: null, decimals: 9, short_of: null });
        expect(named.get(TOKEN)).toEqual({ mint: TOKEN, symbol: null, token: null, decimals: 6, short_of: null });
      },
    );
  });

  it("leaves no market of another test behind: the feed counts only the file's own two", async () => {
    expect(MarketsPage.parse((await get("/v1/markets")).body).total).toBe(2);
  });

  it("answers a 404 for the trades of a market that is none", async () => {
    expect((await get(`/v1/markets/${TRADER}/trades`)).status).toBe(404);
  });
});

describe("a strategy's own reserves as its liquidity (PIPESCOPE-168)", () => {
  it("shows a tax market's real reserves as its liquidity, not what its vaults hold with the tax owed, and filters on them", async () => {
    const { db, close } = createDb(database.url);
    try {
      // The SOL vault holds 31 SOL, of which 2 SOL is tax booked and not yet paid out.
      await db.update(marketMints).set({ reserve: "770000000000000" }).where(eq(marketMints.mint, TOKEN));
      await db.update(marketMints).set({ reserve: "29000000000" }).where(eq(marketMints.mint, WSOL));
      const market = Market.parse((await get(`/v1/markets/${MARKET}`)).body);
      expect(market.mints.map((m) => [m.mint, m.liquidity])).toEqual([
        [TOKEN, "770000000000000"],
        [WSOL, "29000000000"],
      ]);
      const listed = MarketsPage.parse((await get("/v1/markets")).body).markets.find((m) => m.address === MARKET);
      expect(listed?.mints.map((m) => m.liquidity)).toEqual(["770000000000000", "29000000000"]);
      // At least 30 SOL: the vault holds 31, the market 29, so it is left out.
      expect(MarketsPage.parse((await get("/v1/markets?min_sol_liquidity=30000000000")).body).markets.map((m) => m.address)).not.toContain(MARKET);
      expect(MarketsPage.parse((await get("/v1/markets?min_sol_liquidity=29000000000")).body).markets.map((m) => m.address)).toContain(MARKET);
    } finally {
      await db.update(marketMints).set({ reserve: null }).where(eq(marketMints.market, MARKET));
      await close();
    }
  });
});

describe("a market's last 24 hours of price, for the feed's sparkline (#262)", () => {
  // A market of the same pair as the fixture's, TOKEN priced in SOL. Its candles keep TOKEN as `a` (its
  // address sorts first) and SOL as `b`: 1 TOKEN (1e6 units) for 2,000,000 lamports is 0.002 SOL.
  const PRICED = "PricedMarket111111111111111111111111111111";
  const HOUR = 3600;
  // Half past an hour, so the window is fixed: the 24 hours whose last is the one now under way.
  const NOW = Date.UTC(2026, 10, 29, 12, 30, 0);
  const firstHour = Math.floor(NOW / 1000 / HOUR) * HOUR - 23 * HOUR;
  const candle = (start: number, open: [number, number], close: [number, number]) => ({
    market: PRICED,
    mintA: TOKEN,
    mintB: WSOL,
    seconds: HOUR,
    start: BigInt(start),
    openA: String(open[0]),
    openB: String(open[1]),
    highA: String(open[0]),
    highB: String(open[1]),
    lowA: String(close[0]),
    lowB: String(close[1]),
    closeA: String(close[0]),
    closeB: String(close[1]),
    openKey: `${start}_0_0`,
    closeKey: `${start}_0_1`,
    volumeA: "1",
    volumeB: "1",
    trades: 2,
  });
  const priced = async () => Market.parse((await get(`/v1/markets/${PRICED}`)).body).price_24h;

  beforeAll(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.setSystemTime(NOW));
  afterAll(() => {
    vi.useRealTimers();
  });

  it("gives the price at each of the 24 hours, the last before it carried in, and the change from the price 24 hours ago", async () => {
    await withMarkets(
      [{ address: PRICED, strategy: STRATEGY, mints: [TOKEN, WSOL] }],
      [],
      async () => {
        const price = await priced();
        expect(price.points).toEqual([...Array(20).fill("0.002"), "0.003", "0.003", "0.0025", "0.0025"]);
        // From 0.002 a day ago to 0.0025 now.
        expect(price.change_pct).toBe("25");
      },
      [candle(firstHour - 5 * HOUR, [1_000_000, 1_000_000], [1_000_000, 2_000_000]), candle(firstHour + 20 * HOUR, [1_000_000, 2_500_000], [1_000_000, 3_000_000]), candle(firstHour + 22 * HOUR, [1_000_000, 3_000_000], [2_000_000, 5_000_000])],
    );
  });

  it("starts a market first traded within the 24 hours at its first trade, and its change from that trade's price", async () => {
    await withMarkets(
      [{ address: PRICED, strategy: STRATEGY, mints: [TOKEN, WSOL] }],
      [],
      async () => {
        const price = await priced();
        expect(price.points).toEqual([...Array(21).fill(null), "0.003", "0.003", "0.003"]);
        // From its first trade's 0.0025 to 0.003.
        expect(price.change_pct).toBe("20");
      },
      [candle(firstHour + 21 * HOUR, [1_000_000, 2_500_000], [1_000_000, 3_000_000])],
    );
  });

  it("says a price fell as a negative change, and a market untraded in the 24 hours keeps its last price with no change given", async () => {
    await withMarkets(
      [{ address: PRICED, strategy: STRATEGY, mints: [TOKEN, WSOL] }],
      [],
      async () => {
        expect((await priced()).change_pct).toBe("-50");
        vi.setSystemTime(NOW + 2 * 24 * HOUR * 1000);
        const later = await priced();
        expect(later.points).toEqual(Array(24).fill("0.001"));
        expect(later.change_pct).toBeNull();
      },
      [candle(firstHour - HOUR, [1_000_000, 2_000_000], [1_000_000, 2_000_000]), candle(firstHour + 3 * HOUR, [1_000_000, 2_000_000], [1_000_000, 1_000_000])],
    );
  });

  it("gives no price at all for a market with no candle of its pair, on the feed too", async () => {
    // The file's fixtures are indexed with no candle lengths, so neither market has a candle.
    for (const m of MarketsPage.parse((await get("/v1/markets")).body).markets) expect(m.price_24h).toEqual({ points: Array(24).fill(null), change_pct: null });
  });
});
