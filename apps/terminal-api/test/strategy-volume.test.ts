// A strategy's daily volume, for the create forms' earnings calculator (#306; docs/spec/pipescope-screens.md,
// "What your settings earn"): `GET /v1/strategies/{program}/volume?quote=` gives the median day of the
// strategy's live markets in one quote mint, each market's volume over the window, as the feed counts
// volume (what went in on trades paying in that mint, what came out on trades into it), divided by
// the window's days; a market with no trade in that mint in the window is not live and not counted.
import { createDb, markets, strategies, trades } from "terminal-db";
import { createTestDatabase } from "terminal-db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STRATEGY_VOLUME } from "../src/config";
import { StrategyVolume, type ApiError } from "../src/contract";
import { app } from "../src/index";
import { medianOf } from "../src/strategyVolume";
import { bindings, executionContext } from "./fakes";

const WSOL = "So11111111111111111111111111111111111111112";
const USDC = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const TOKEN = "7Vh9qtYfzaiu4nYwQGaBBZ4JpB1cXM4MoJakjXcpVLcz";
const BUSY = "J4sA9oSJKgJukRid3ZzuYppHtUT8gu1psW57J9xonW9t";
const QUIET = "BmXEmoN2PubGxDFae8BzxKZv4ZPaXULWYVGGLHsZg4V6";
const UNKNOWN = "6efYq3Jt7k2bQxW9pLm4nR8sV1uZcA5dHgE2oTiwdnYp";
const TRADER = "9rYtQM57An5FRiVMkE5aZVRMtq5i1uwN3iiAEjRoywCt";
const [M1, M2, M3, M4, M5, M6] = [
  "4oPAw2WtnusKZxW8aprTc1Ldk3MyhiQdBeRFmfGhFJ9c",
  "7BctWoaSumdxkMBCXxMum59NV5CZJBvC33SCrcGa5CAK",
  "DdbMrSLvKd4aYnA5WhHoNWkhZvHVfudqTyLFGMgW7jCk",
  "21kzC1K8g5yTNCNBwYEsnoTqKXpQNSw9xg9V4kRqX8w4",
  "7U6qYVGen8juFxjyQt3Nn2gUZHv677sst7dkGFjiwXVV",
  "CA9BfpZJ9reb5EoSvsPE4UzXaifYWrnAwFU7U2fQWLKr",
];
const SOL = 1_000_000_000n;
const DAY = 86_400;
const now = Math.floor(Date.now() / 1000);

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
  const { db, close } = createDb(database.url);
  try {
    const at = new Date((now - 30 * DAY) * 1000);
    await db.insert(strategies).values([
      { program: BUSY, metadataUri: "https://example.com/busy.json", registeredAt: at },
      { program: QUIET, metadataUri: "https://example.com/quiet.json", registeredAt: at },
    ]);
    await db.insert(markets).values([M1, M2, M3, M4, M5].map((address) => ({ address, strategyProgram: BUSY, marketState: TOKEN, createdBy: TRADER, createdAt: at })));
    await db.insert(markets).values({ address: M6, strategyProgram: QUIET, marketState: TOKEN, createdBy: TRADER, createdAt: at });
    let n = 0;
    const trade = (market: string, input: string, output: string, netSent: bigint, received: bigint, ago: number, strategy = BUSY) => ({
      signature: `t${n++}`, eventIndex: 0, slot: BigInt(n), market, strategy, trader: TRADER, inputMint: input, outputMint: output, mode: 0,
      netSent: String(netSent), received: String(received), pipelineFee: "0", feeMint: WSOL, integratorFee: "0", unixTimestamp: BigInt(now - ago),
    });
    await db.insert(trades).values([
      // M1: 4 SOL in on a buy and 3 SOL out on a sale over the week, 7 SOL; the tokens are not counted.
      trade(M1, WSOL, TOKEN, 4n * SOL, 999n, 2 * DAY),
      trade(M1, TOKEN, WSOL, 999n, 3n * SOL, DAY),
      // M2: 3.5 SOL.
      trade(M2, WSOL, TOKEN, (7n * SOL) / 2n, 1n, 3 * DAY),
      // M3: 14 SOL.
      trade(M3, WSOL, TOKEN, 14n * SOL, 1n, DAY / 2),
      // M4 last traded before the window: not live.
      trade(M4, WSOL, TOKEN, 100n * SOL, 1n, STRATEGY_VOLUME.windowDays * DAY + DAY),
      // M5 trades in USDC only: live in USDC, not in SOL.
      trade(M5, USDC, TOKEN, 70_000_000n, 1n, DAY),
      // Another strategy's market, traded heavily, never counted for BUSY.
      trade(M6, WSOL, TOKEN, 700n * SOL, 1n, DAY, QUIET),
      trade(M6, WSOL, TOKEN, 70n * SOL, 1n, DAY, QUIET),
    ]);
  } finally {
    await close();
  }
});
afterAll(async () => {
  await database?.drop();
});

async function get(path: string) {
  const env = bindings({ databaseUrl: database.url, rpcUrl: "http://127.0.0.1:9/never-called" });
  const { ctx, settle } = executionContext();
  const response = await app.request(path, {}, env, ctx);
  await settle();
  return { status: response.status, body: (await response.json()) as unknown };
}

describe("GET /v1/strategies/{program}/volume", () => {
  it("gives the median day of the strategy's markets that traded in SOL within the window", async () => {
    const { status, body } = await get(`/v1/strategies/${BUSY}/volume`);
    expect(status).toBe(200);
    // The weekly volumes 3.5, 7 and 14 SOL: the median week is 7 SOL, a day of it 1 SOL.
    expect(StrategyVolume.parse(body)).toEqual({ program: BUSY, quote_mint: WSOL, window_days: STRATEGY_VOLUME.windowDays, markets: 3, median_daily: String((7n * SOL) / BigInt(STRATEGY_VOLUME.windowDays)) });
  });

  it("counts only the markets live in the quote mint asked for", async () => {
    const { body } = await get(`/v1/strategies/${BUSY}/volume?quote=${USDC}`);
    expect(StrategyVolume.parse(body)).toMatchObject({ quote_mint: USDC, markets: 1, median_daily: String(70_000_000n / BigInt(STRATEGY_VOLUME.windowDays)) });
  });

  it("counts each market once, however many of its trades fall in the window", async () => {
    const { body } = await get(`/v1/strategies/${QUIET}/volume`);
    // 70 and 700 SOL in one market: one market, 770 SOL.
    expect(StrategyVolume.parse(body)).toMatchObject({ markets: 1, median_daily: String((770n * SOL) / BigInt(STRATEGY_VOLUME.windowDays)) });
  });

  it("takes the mean of the two middle markets, rounded down, when an even number are live", () => {
    expect(medianOf([10n, 1n, 3n, 2n])).toBe(2n);
    expect(medianOf([5n])).toBe(5n);
    expect(medianOf([])).toBeNull();
  });

  it("says none when no market of the strategy traded in that mint within the window", async () => {
    const { body } = await get(`/v1/strategies/${QUIET}/volume?quote=${USDC}`);
    expect(StrategyVolume.parse(body)).toMatchObject({ markets: 0, median_daily: null });
  });

  it("refuses a strategy Aviary does not know, and a quote that is not an address", async () => {
    expect((await get(`/v1/strategies/${UNKNOWN}/volume`)).status).toBe(404);
    const { status, body } = await get(`/v1/strategies/${BUSY}/volume?quote=nope`);
    expect(status).toBe(400);
    expect((body as ApiError).error).toMatch(/quote/);
  });
});
