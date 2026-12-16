// Canary's organic trading facts (#307; docs/spec/pipescope-canary.md, Organic trading facts; CANARY-60 to
// CANARY-65): the `organicTrading` job counts each market's trades over the last 24 hours and 7 days, and
// `GET /v1/markets/{market}/canary` answers the kept counts with each fact's outcome and sentence. Each
// figure is checked on hand-built trade sets: a wash pattern, an organic market, one with too few trades,
// and one whose trades are all older than the week.
import { createDb, marketMints, markets, organicTrading, strategies, trades } from "terminal-db";
import { createTestDatabase } from "terminal-db/testing";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ORGANIC_TRADING } from "../src/config";
import { CanaryResults } from "../src/contract";
import { app } from "../src/index";
import { countOrganicTrading } from "../src/organicTrading";
import { bindings, executionContext } from "./fakes";

const WSOL = "So11111111111111111111111111111111111111112";
const TOKEN = "7Vh9qtYfzaiu4nYwQGaBBZ4JpB1cXM4MoJakjXcpVLcz";
const OTHER = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const STRATEGY = "J4sA9oSJKgJukRid3ZzuYppHtUT8gu1psW57J9xonW9t";
const CREATOR = "9rYtQM57An5FRiVMkE5aZVRMtq5i1uwN3iiAEjRoywCt";
const [WASH, ORGANIC, FEW, STALE, ELSEWHERE, EDGE, LATE] = [
  "4oPAw2WtnusKZxW8aprTc1Ldk3MyhiQdBeRFmfGhFJ9c",
  "7BctWoaSumdxkMBCXxMum59NV5CZJBvC33SCrcGa5CAK",
  "DdbMrSLvKd4aYnA5WhHoNWkhZvHVfudqTyLFGMgW7jCk",
  "21kzC1K8g5yTNCNBwYEsnoTqKXpQNSw9xg9V4kRqX8w4",
  "7U6qYVGen8juFxjyQt3Nn2gUZHv677sst7dkGFjiwXVV",
  "CA9BfpZJ9reb5EoSvsPE4UzXaifYWrnAwFU7U2fQWLKr",
  "3dpKiLEDnLxCDBybnc5N9iVSLDWpvVBhE4971w59JETL",
];
/** A wallet's address: base58, 44 characters, distinct per name. */
const wallet = (name: string) => `W${name}`.padEnd(44, "z");
const SOL = 1_000_000_000n;
const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 11, 8, 12, 0, 0) / 1000;

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let n = 0;
/** A trade `ago` seconds before NOW: a buy pays `lamports` in for tokens, a sale sends tokens in for `lamports`. */
const trade = (market: string, trader: string, side: "buy" | "sell" | "swap", lamports: bigint, ago: number) => {
  n++;
  const [input, output] = side === "buy" ? [WSOL, TOKEN] : side === "sell" ? [TOKEN, WSOL] : [TOKEN, OTHER];
  return {
    signature: `s${n}`,
    eventIndex: 0,
    slot: BigInt(1_000_000 + NOW - ago),
    blockIndex: n,
    market,
    strategy: STRATEGY,
    trader,
    inputMint: input,
    outputMint: output,
    mode: 0,
    netSent: String(side === "buy" ? lamports : 1_000n),
    received: String(side === "sell" ? lamports : 1_000n),
    pipelineFee: "0",
    feeMint: WSOL,
    integratorFee: "0",
    unixTimestamp: BigInt(NOW - ago),
  };
};

beforeAll(async () => {
  // The pages read the week against the clock, so the clock is NOW: on the wall clock the trades grow older every
  // day, and from 2026-12-15 12:00 UTC LATE's buy fell out of the week and read as no trades (#402). Only Date is
  // faked, so Postgres's own timers run as ever.
  vi.useFakeTimers({ toFake: ["Date"], now: NOW * 1000 });
  database = await createTestDatabase();
  const { db, close } = createDb(database.url);
  try {
    const at = new Date((NOW - 60 * DAY) * 1000);
    await db.insert(strategies).values({ program: STRATEGY, metadataUri: "https://example.com/s.json", registeredAt: at });
    await db.insert(markets).values([WASH, ORGANIC, FEW, STALE, ELSEWHERE, EDGE, LATE].map((address) => ({ address, strategyProgram: STRATEGY, marketState: TOKEN, createdBy: CREATOR, createdAt: at })));
    await db.insert(marketMints).values(
      [WASH, ORGANIC, FEW, STALE, ELSEWHERE, EDGE, LATE].flatMap((market) => [
        { market, position: 0, mint: TOKEN, vault: `${market.slice(0, 40)}v001` },
        { market, position: 1, mint: WSOL, vault: `${market.slice(0, 40)}v002` },
        ...(market === ORGANIC ? [{ market, position: 2, mint: OTHER, vault: `${market.slice(0, 40)}v003` }] : []),
      ]),
    );
    const rows = [
      // WASH: one wallet first seen today buys 1 SOL and sells 0.99 SOL back 30 s later, five times in the last
      // 24 hours; an old wallet bought 0.1 SOL three days ago and never sold.
      ...[1, 2, 3, 4, 5].flatMap((i) => [trade(WASH, wallet("wash"), "buy", SOL, i * HOUR + 30), trade(WASH, wallet("wash"), "sell", (99n * SOL) / 100n, i * HOUR)]),
      trade(WASH, wallet("old"), "buy", SOL / 10n, 3 * DAY),
      trade(ELSEWHERE, wallet("old"), "buy", SOL, 30 * DAY),
      // ORGANIC: twelve wallets, all seen 20 days ago elsewhere, buy over the week, two selling back two days
      // later; one more trade between the token and the third mint has no volume.
      ...Array.from({ length: 12 }, (_, i) => trade(ELSEWHERE, wallet(`o${i}`), "buy", SOL / 100n, 20 * DAY)),
      ...Array.from({ length: 12 }, (_, i) => trade(ORGANIC, wallet(`o${i}`), "buy", BigInt(i + 1) * (SOL / 10n), (6 - i / 2) * DAY)),
      trade(ORGANIC, wallet("o0"), "sell", SOL / 20n, 4 * DAY),
      trade(ORGANIC, wallet("o1"), "sell", SOL / 10n, 3 * DAY),
      trade(ORGANIC, wallet("o2"), "swap", 0n, 2 * DAY),
      // FEW: three trades.
      trade(FEW, wallet("f0"), "buy", SOL, DAY),
      trade(FEW, wallet("f1"), "buy", SOL, 2 * DAY),
      trade(FEW, wallet("f0"), "sell", SOL, DAY - MINUTE),
      // EDGE: a sale early in the week whose buy came 5 minutes before the week began; a buy and sale exactly
      // the round-trip window apart; and one a second further apart.
      trade(EDGE, wallet("e1"), "buy", SOL, 7 * DAY + 2 * MINUTE),
      trade(EDGE, wallet("e1"), "sell", SOL, 7 * DAY - 3 * MINUTE),
      trade(EDGE, wallet("e2"), "buy", SOL, 3 * DAY),
      trade(EDGE, wallet("e2"), "sell", SOL, 3 * DAY - ORGANIC_TRADING.roundTripSeconds),
      trade(EDGE, wallet("e3"), "buy", SOL, 2 * DAY),
      trade(EDGE, wallet("e3"), "sell", SOL, 2 * DAY - ORGANIC_TRADING.roundTripSeconds - 1),
      // STALE: traded eight days ago, and a row kept from then.
      trade(STALE, wallet("s0"), "buy", SOL, 8 * DAY),
    ];
    await db.insert(trades).values(rows);
    await db.insert(organicTrading).values({ market: STALE, quoteMint: WSOL, countedAt: new Date((NOW - 8 * DAY) * 1000), counts: {} });
    await countOrganicTrading(db, NOW);
    // LATE: a market whose first trade came after the job counted, a minute before its page is read.
    await db.insert(trades).values(trade(LATE, wallet("late"), "buy", SOL, MINUTE));
  } finally {
    await close();
  }
});

afterAll(async () => {
  vi.useRealTimers();
  await database?.drop();
});

/**
 * The market's Canary answer, its page read at NOW: the trade sets are built around NOW, and a market
 * with no kept row is told apart by whether it traded in the week before the read, so a read on the real
 * clock would call LATE's trade a week old from 2026-12-15 on. Only Date is held; timers run as ever.
 */
async function canaryOf(market: string) {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW * 1000 });
  try {
    const { ctx, settle } = executionContext();
    const response = await app.request(`/v1/markets/${market}/canary`, {}, bindings({ databaseUrl: database.url, rpcUrl: "http://127.0.0.1:1" }), ctx);
    await settle();
    expect(response.status).toBe(200);
    return CanaryResults.parse(await response.json());
  } finally {
    vi.useRealTimers();
  }
}
const organicOf = async (market: string) => (await canaryOf(market)).organic_trading;

describe("the organic trading counts", () => {
  it("counts a wash pattern: one wallet trading back and forth within seconds", async () => {
    const organic = await organicOf(WASH);
    expect(organic).not.toBeNull();
    expect(organic!.quote_mint).toBe(WSOL);
    expect(organic!.counted_at).toBe(new Date(NOW * 1000).toISOString());
    expect(organic!.round_trip_seconds).toBe(ORGANIC_TRADING.roundTripSeconds);
    // The week: 11 trades by 2 wallets, 9.95 SOL of the wash wallet's and 0.1 SOL of the old one's.
    expect(organic!.week).toEqual({
      seconds: 7 * DAY,
      trades: 11,
      wallets: 2,
      volume: String((1005n * SOL) / 100n),
      top_wallet_ppm: 990_049,
      top_three_ppm: 1_000_000,
      round_trip_ppm: 990_049,
      round_trip_trades: 10,
      fresh_wallets: 1,
      fresh_trades: 10,
      fresh_trades_ppm: 909_090,
    });
    // The day: only the wash wallet's ten trades, every one in a round trip, from a wallet first seen today.
    expect(organic!.day).toEqual({
      seconds: DAY,
      trades: 10,
      wallets: 1,
      volume: String((995n * SOL) / 100n),
      top_wallet_ppm: 1_000_000,
      top_three_ppm: 1_000_000,
      round_trip_ppm: 1_000_000,
      round_trip_trades: 10,
      fresh_wallets: 1,
      fresh_trades: 10,
      fresh_trades_ppm: 1_000_000,
    });
  });
});

describe("the organic trading counts on other trade sets", () => {
  it("counts an organic market: many wallets, none of them fresh, no round trips, a trade with no volume", async () => {
    const organic = await organicOf(ORGANIC);
    // The week: 12 buys of 0.1 to 1.2 SOL, sales of 0.05 and 0.1 SOL two days and more after their buys, and
    // a trade between the token and the third mint, which counts among the trades but has no volume.
    expect(organic!.week).toEqual({
      seconds: 7 * DAY,
      trades: 15,
      wallets: 12,
      volume: String((795n * SOL) / 100n),
      top_wallet_ppm: 150_943,
      top_three_ppm: 415_094,
      round_trip_ppm: 0,
      round_trip_trades: 0,
      fresh_wallets: 0,
      fresh_trades: 0,
      fresh_trades_ppm: 0,
    });
    // The day starts at its first second: the buys of 1.1 SOL exactly 24 hours ago and 1.2 SOL 12 hours ago.
    expect(organic!.day).toMatchObject({ trades: 2, wallets: 2, volume: String((23n * SOL) / 10n), top_wallet_ppm: 521_739, top_three_ppm: 1_000_000, fresh_trades: 0 });
  });

  it("finds a round trip's other half before the week began, and holds the round-trip window to the second", async () => {
    const organic = await organicOf(EDGE);
    expect(organic!.week).toMatchObject({ trades: 5, wallets: 3, volume: String(5n * SOL), round_trip_trades: 3, round_trip_ppm: 600_000 });
  });

  it("drops the row of a market with no trade in the last 7 days, which then reads as no trades", async () => {
    const canary = await canaryOf(STALE);
    expect(canary.organic_trading).toBeNull();
    expect(canary.organic_trading_absent).toEqual({ reason: "no trades", window_seconds: 7 * DAY, every_minutes: 60 });
  });

  it("says a market that traded since the job last counted is not counted yet, rather than that it has no trades", async () => {
    const canary = await canaryOf(LATE);
    expect(canary.organic_trading).toBeNull();
    expect(canary.organic_trading_absent).toEqual({ reason: "not counted yet", window_seconds: 7 * DAY, every_minutes: 60 });
    expect((await canaryOf(WASH)).organic_trading_absent).toBeNull();
  });
});

describe("the organic trading facts' outcomes and sentences", () => {
  const facts = async (market: string) => Object.fromEntries((await organicOf(market))!.facts.map((f) => [f.fact, f]));

  it("warns on every fact of the wash pattern, saying what the trades show", async () => {
    const f = await facts(WASH);
    expect(Object.keys(f)).toEqual(["wallets", "top_wallet", "top_three", "round_trips", "fresh_wallets"]);
    expect(f.wallets).toMatchObject({ name: "Wallets that traded", label: "Wallets", week: { outcome: "warn", figure: "2" }, day: { outcome: "warn", figure: "1" } });
    expect(f.wallets!.reason).toBe("2 wallets traded in the last 7 days and 1 in the last 24 hours.");
    expect(f.top_wallet).toMatchObject({ week: { outcome: "warn", figure: "99.0%" }, day: { outcome: "warn", figure: "100.0%" } });
    expect(f.top_wallet!.reason).toBe("The busiest wallet made 99.0% of the last 7 days' volume and 100.0% of the last 24 hours'.");
    expect(f.top_three!.reason).toBe("The three busiest wallets made 100.0% of the last 7 days' volume and 100.0% of the last 24 hours'.");
    expect(f.round_trips).toMatchObject({ week: { outcome: "warn", figure: "99.0%" }, day: { outcome: "warn", figure: "100.0%" } });
    expect(f.round_trips!.reason).toBe(
      "99.0% of the last 7 days' volume and 100.0% of the last 24 hours' was in round trips: a wallet buying and selling back, or selling and buying back, within 10 minutes.",
    );
    expect(f.fresh_wallets).toMatchObject({ week: { outcome: "warn", figure: "10 of 11" }, day: { outcome: "warn", figure: "10 of 10" } });
    expect(f.fresh_wallets!.reason).toBe("10 of the last 7 days' 11 trades came from wallets Aviary first saw in those 7 days, and 10 of the last 24 hours' 10 from wallets first seen in those 24 hours.");
  });

  it("passes the organic market's week and notes its day, whose two trades are too few to read a pattern from", async () => {
    const f = await facts(ORGANIC);
    for (const fact of Object.values(f)) {
      expect(fact.week.outcome, fact.fact).toBe("pass");
      expect(fact.day.outcome, fact.fact).toBe("noted");
    }
    expect(f.wallets!.reason).toBe("12 wallets traded in the last 7 days and 2 in the last 24 hours. The last 24 hours' 2 trades are too few to read a pattern from.");
    expect(f.round_trips!.week.figure).toBe("0.0%");
    expect(f.fresh_wallets!.week.figure).toBe("0 of 15");
  });

  it("notes a market with too few trades in either window, still giving its figures", async () => {
    const f = await facts(FEW);
    for (const fact of Object.values(f)) expect([fact.week.outcome, fact.day.outcome], fact.fact).toEqual(["noted", "noted"]);
    // A share is written rounded down, as Canary writes a return: two thirds is 66.6%.
    expect(f.top_wallet!.reason).toBe("The busiest wallet made 66.6% of the last 7 days' volume and 100.0% of the last 24 hours'. The last 7 days' 3 trades and the last 24 hours' 2 are too few to read a pattern from.");
  });
});
