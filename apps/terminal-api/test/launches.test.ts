// Curve launches in the API (#274; docs/spec/pipescope-launches.md): each market row carries its
// launch's stage and progress, the feed filters on near graduation, graduated or refunding (in the API,
// so every page agrees and the counts are true), and `GET /v1/markets/{market}/launch` answers a launch's
// figures from its curve account as the indexer last read it, with what cannot be read said so.
import { readFileSync } from "node:fs";
import { createDb, marketMints, markets, mints, trades, type Db } from "terminal-db";
import { createTestDatabase } from "terminal-db/testing";
import { fillLaunches, indexTransactions, pipelineHandler, type RawTransaction } from "terminal-indexer";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MarketLaunch, MarketsPage, type ApiError } from "../src/contract";
import { app } from "../src/index";
import { bindings, executionContext } from "./fakes";

type Fixture = { strategy: string; market_state: string; mints: string[]; data: string };
const fixtures = (name: string) => (JSON.parse(readFileSync(`${import.meta.dirname}/../../../packages/terminal-indexer/test/fixtures/${name}.json`, "utf8")) as { markets: Record<string, Fixture> }).markets;
const states = { markets: { ...fixtures("launch-states"), ...fixtures("launch-states-1.5") } };
const tx = (name: string) => JSON.parse(readFileSync(`${import.meta.dirname}/../../../packages/terminal-indexer/test/fixtures/${name}.json`, "utf8")) as RawTransaction;

const UBC = "ETrmUegraeyB7B6fXBfANmV7w9aEwM3wUEUzFHqo5zAb";
const PIPEUP = "4iXya1F7TozDVKnBCCjUL1pHe1xgneC2qqhVjW4rEFNo";
const GRADUATED = "C3iX1FDoRCC94bDYcHf1UADeJ52UigXhnQpANNcQ5QhF";
const GRADUATED_INTO = "DAVFWEMBuNXSShXGqWj8ACuaApj5ckDxR2pbyP9mus9n";
/** Curves of Pipeline UBC 1.2 to 1.4's layout, which 1.5 refuses: stranded (#471). */
const REFUNDING = "89abfmksRM6SGH58Ffp2CJTQgMgFRyeRY53KHQduXpHS";
/** Pipeline UBC 1.5's, refunding since its first redemption (#471). */
const REFUNDING_1_5 = "3gsnv1uZhdqwn6m9EAPrx7TujdBNaNFQTQVNoLv5kgGb";
const SELLS_OUT = "DAWRtFaUTuRWrH3SVtJetCvYBbvYvkR4tneMqtCwZsEf";
const OLD_LAYOUT = "DsCpSaT1HSSEgyYcH6xQToM623z9vpQ2hoqiQBFpEuVj";
const PIPEUP_MARKET = "EdMom6pkDgCgXZFSmrEadPRnZDEyqbAg9xDVKrnusSQT";
/** Curves made from the refunding one's bytes, rewritten as the program would leave them (see `ubcCurve`). */
const NEAR = "NEARcurve111111111111111111111111111111111";
const EARLY = "EARLYcurve11111111111111111111111111111111";
const LAPSED = "LAPSEDcurve1111111111111111111111111111111";
const COMPLETE = "CoMPLETEcurve11111111111111111111111111111";
const STALE = "STALEcompletecurve111111111111111111111111";
/** Curves of 1.4's layout, made the same way from the stranded refunding one's bytes: near graduation, and past its deadline. */
const STRANDED_NEAR = "STRANDEDnear1111111111111111111111111111111";
const STRANDED_LAPSED = "STRANDEDLapsed11111111111111111111111111111";
/** The launch curve's market, sold out: its account rewritten as graduated at `SOLD_OUT_SLOT` (see `soldOutCurve`). */
const SOLD_OUT = "SoLDoUTcurve1111111111111111111111111111111";
const SOLD_OUT_SLOT = 527_100_000n;

/** The launch curve's account (f143081, `Launch`) graduated at a slot: `graduated` at byte 204, `graduation_slot` at 221. */
function soldOutCurve(): string {
  const data = Uint8Array.from(Buffer.from(states.markets[SELLS_OUT]!.data, "base64"));
  data[204] = 1;
  new DataView(data.buffer).setBigUint64(221, SOLD_OUT_SLOT, true);
  return Buffer.from(data).toString("base64");
}

const now = () => Math.floor(Date.now() / 1000);

/**
 * A UBC curve: a refunding fixture's account with its status, raise, threshold, fees, opening, deadline
 * and completion rewritten at their offsets in `Curve`, stated here apart from the reader's own: in 1.5's
 * layout (pipeline-ubc 9182bd2) by default, one byte past where 1.2's (1b566a5, kept to 1.4, aa953c9) has
 * each field, since 1.5's account starts with its layout's version after its discriminator.
 */
function ubcCurve({ status, raised, threshold, openedAt, deadlineSeconds = 0, completedAt = 0, launchFees = 0n, creatorFees = 0n, layout = "1.5" }: { status: number; raised: bigint; threshold: bigint; openedAt: number; deadlineSeconds?: number; completedAt?: number; launchFees?: bigint; creatorFees?: bigint; layout?: "1.5" | "1.4" }): string {
  const data = Uint8Array.from(Buffer.from(states.markets[layout === "1.5" ? REFUNDING_1_5 : REFUNDING]!.data, "base64"));
  const view = new DataView(data.buffer);
  const o = layout === "1.5" ? 1 : 0;
  data[o + 8] = status;
  view.setBigUint64(o + 298, threshold, true);
  view.setBigUint64(o + 314, raised, true);
  view.setBigUint64(o + 330, creatorFees, true);
  view.setBigUint64(o + 338, launchFees, true);
  view.setBigInt64(o + 486, BigInt(openedAt), true);
  view.setBigInt64(o + 494, BigInt(deadlineSeconds), true);
  const after = o + 538 + view.getUint32(o + 534, true);
  view.setBigInt64(after + 82, BigInt(completedAt), true);
  // Before its first redemption, nothing of a refund is recorded.
  for (const at of [after + 162, after + 170, after + 178]) view.setBigUint64(at, 0n, true);
  return Buffer.from(data).toString("base64");
}

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let env: ReturnType<typeof bindings>;

async function insertMarket(db: Db, address: string, { strategy, mints: held, stateData, createdDay, vaultAmounts }: { strategy: string; mints: string[]; stateData: string | null; createdDay: number; vaultAmounts?: string[] }) {
  await db.insert(markets).values({ address, strategyProgram: strategy, marketState: address, createdBy: address, createdAt: new Date(Date.UTC(2026, 10, createdDay)), stateData, readSlot: 527_000_000n });
  await db.insert(marketMints).values(held.map((mint, position) => ({ market: address, position, mint, vault: `${address.slice(0, 40)}V${position}`, vaultAmount: vaultAmounts?.[position] ?? "0" })));
}

beforeAll(async () => {
  database = await createTestDatabase();
  env = bindings({ databaseUrl: database.url, rpcUrl: "http://127.0.0.1:9/never-called" });
  const { db, close } = createDb(database.url);
  try {
    await indexTransactions(db, pipelineHandler({ candleSeconds: [] }), [tx("registered"), tx("marketCreated"), tx("swap")]);
    const kept = [GRADUATED, REFUNDING, SELLS_OUT, OLD_LAYOUT, PIPEUP_MARKET, REFUNDING_1_5];
    for (const [i, address] of kept.entries()) {
      const f = states.markets[address]!;
      await insertMarket(db, address, { strategy: f.strategy, mints: f.mints, stateData: f.data, createdDay: 1 + i });
    }
    const refunding = states.markets[REFUNDING_1_5]!;
    const t = now();
    const made: [string, string, string[]?][] = [
      [NEAR, ubcCurve({ status: 1, raised: 170n, threshold: 200n, openedAt: t - 600 })],
      [EARLY, ubcCurve({ status: 1, raised: 20n, threshold: 200n, openedAt: t - 60, deadlineSeconds: 3_600 })],
      // Past its deadline with no redemption yet: its account still says it trades; the quote vault holds its
      // raise of 0.049 SOL, 0.02 SOL of launch fees, 0.001 SOL of creator fees and a gift of 0.005 SOL.
      [LAPSED, ubcCurve({ status: 1, raised: 49_000_000n, threshold: 200_000_000n, openedAt: t - 7_200, deadlineSeconds: 3_600, launchFees: 20_000_000n, creatorFees: 1_000_000n }), ["0", "75000000"]],
      [COMPLETE, ubcCurve({ status: 2, raised: 200n, threshold: 200n, openedAt: t - 600, completedAt: t - 300 })],
      // Completed and past its 3 days to graduate, with the same fees and gift in its vault.
      [STALE, ubcCurve({ status: 2, raised: 200_000_000n, threshold: 200_000_000n, openedAt: t - 400_000, completedAt: t - 300_000, launchFees: 20_000_000n, creatorFees: 1_000_000n }), ["0", "226000000"]],
      [STRANDED_NEAR, ubcCurve({ layout: "1.4", status: 1, raised: 170n, threshold: 200n, openedAt: t - 600 })],
      [STRANDED_LAPSED, ubcCurve({ layout: "1.4", status: 1, raised: 49_000_000n, threshold: 200_000_000n, openedAt: t - 7_200, deadlineSeconds: 3_600, launchFees: 20_000_000n, creatorFees: 1_000_000n }), ["0", "75000000"]],
    ];
    for (const [i, [address, stateData, vaultAmounts]] of made.entries()) await insertMarket(db, address, { strategy: UBC, mints: address.startsWith("STRANDED") ? states.markets[REFUNDING]!.mints : refunding.mints, stateData, createdDay: 10 + i, vaultAmounts });
    await db.insert(mints).values([...states.markets[REFUNDING]!.mints, ...refunding.mints].map((address, i) => ({ address, readable: true, tokenProgram: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", decimals: i === 0 ? 6 : 9, supply: "1" }))).onConflictDoNothing();
    const sellsOut = states.markets[SELLS_OUT]!;
    await insertMarket(db, SOLD_OUT, { strategy: sellsOut.strategy, mints: sellsOut.mints, stateData: soldOutCurve(), createdDay: 19 });
    await fillLaunches(db);
    // Its graduating buy, kept with no block time (the RPC gave none), and the pool's first trade after it in the same slot; and a buy on the curve before.
    const [first] = await db.select().from(trades);
    const at = (slot: bigint, blockIndex: number, seconds: number, blockTime: boolean) => ({ ...first!, market: SOLD_OUT, slot, blockIndex, eventIndex: 0, unixTimestamp: BigInt(seconds), blockTime: blockTime ? new Date(seconds * 1000) : null });
    await db.insert(trades).values([
      { ...at(SOLD_OUT_SLOT - 10n, 0, Date.UTC(2026, 10, 26, 9) / 1000, true), signature: `curveBuyBeforeTheSellOut${"1".repeat(64)}` },
      { ...at(SOLD_OUT_SLOT, 2, Date.UTC(2026, 10, 26, 10) / 1000, false), signature: `theBuyThatSoldTheCurveOut${"1".repeat(63)}` },
      { ...at(SOLD_OUT_SLOT, 5, Date.UTC(2026, 10, 26, 10) / 1000, true), signature: `thePoolsFirstTradeSameSlot${"1".repeat(62)}` },
    ]);
    // The graduated launch's new market, with its first trade after the graduation.
    const [bought] = await db.select().from(trades);
    await insertMarket(db, GRADUATED_INTO, { strategy: "yRptCdde1du1JYR2DcNFtLC1fkp5Asd6rE3XSvZoUFx", mints: states.markets[GRADUATED]!.mints, stateData: null, createdDay: 20 });
    await db.insert(trades).values({ ...bought!, signature: `firstTradeInGraduatedMarket${"1".repeat(61)}`, market: GRADUATED_INTO, blockTime: new Date(Date.UTC(2026, 10, 25, 1)), unixTimestamp: BigInt(Date.UTC(2026, 10, 25, 1) / 1000) });
  } finally {
    await close();
  }
});
afterAll(() => database?.drop());

async function get(path: string) {
  const { ctx } = executionContext();
  return app.fetch(new Request(`http://api.test${path}`), env, ctx);
}
async function page(query = "") {
  const res = await get(`/v1/markets?limit=200${query}`);
  expect(res.status).toBe(200);
  return MarketsPage.parse(await res.json());
}
const launchOf = (p: MarketsPage, market: string) => p.markets.find((m) => m.address === market)?.launch;

describe("a market row's launch", () => {
  it("carries its stage and progress, the market it graduated into, or nothing where no launch is read", async () => {
    const p = await page();
    expect(launchOf(p, GRADUATED)).toEqual({ kind: "ubc", stage: "graduated", stranded: true, progress_ppm: 1_000_000, graduated_market: GRADUATED_INTO });
    expect(launchOf(p, REFUNDING_1_5)).toEqual({ kind: "ubc", stage: "refunding", stranded: false, progress_ppm: 396_000, graduated_market: null });
    expect(launchOf(p, NEAR)).toEqual({ kind: "ubc", stage: "on-curve", stranded: false, progress_ppm: 850_000, graduated_market: null });
    expect(launchOf(p, COMPLETE)).toMatchObject({ stage: "threshold-reached" });
    expect(launchOf(p, SELLS_OUT)).toMatchObject({ kind: "sells-out", stage: "on-curve" });
    for (const market of [OLD_LAYOUT, PIPEUP_MARKET, "7Vh9qtYfzaiu4nYwQGaBBZ4JpB1cXM4MoJakjXcpVLcz"]) expect(launchOf(p, market)).toBeNull();
  });

  it("refunds once its deadline has passed, or its 3 days to graduate are over, though no event has touched it since", async () => {
    const p = await page();
    expect(launchOf(p, LAPSED)).toMatchObject({ stage: "refunding" });
    expect(launchOf(p, STALE)).toMatchObject({ stage: "refunding" });
  });

  it("says a launch whose program no longer reads its curve is stranded, at the stage its account last recorded: it never comes to refund (#471)", async () => {
    const p = await page();
    expect(launchOf(p, STRANDED_LAPSED)).toEqual({ kind: "ubc", stage: "on-curve", stranded: true, progress_ppm: 245_000, graduated_market: null });
    expect(launchOf(p, STRANDED_NEAR)).toMatchObject({ stage: "on-curve", stranded: true });
    expect(launchOf(p, REFUNDING)).toEqual({ kind: "ubc", stage: "refunding", stranded: true, progress_ppm: 396_000, graduated_market: null });
  });
});

describe("the feed's launch filter", () => {
  const listed = async (filter: string) => {
    const p = await page(`&launch=${filter}`);
    expect(p.matching).toBe(p.markets.length);
    return p.markets.map((m) => m.address).sort();
  };

  it("keeps the launches near graduation: 80% of the way or more, and those at their threshold waiting to graduate", async () => {
    expect(await listed("near")).toEqual([COMPLETE, NEAR].sort());
  });

  it("keeps the graduated launches, a curve that sold out into a pool among them, and one stranded since it graduated", async () => {
    expect(await listed("graduated")).toEqual([GRADUATED, SOLD_OUT].sort());
  });

  it("keeps the refunding launches, those whose refunds opened with no event among them", async () => {
    expect(await listed("refunding")).toEqual([LAPSED, REFUNDING_1_5, STALE].sort());
  });

  it("keeps no stranded launch near graduation or refunding, since it can no longer move through either (#471)", async () => {
    for (const filter of ["near", "refunding"]) expect(await listed(filter)).not.toEqual(expect.arrayContaining([STRANDED_NEAR]));
    expect(await listed("refunding")).not.toContain(REFUNDING);
    expect(await listed("refunding")).not.toContain(STRANDED_LAPSED);
  });

  it("counts every market in the total, with the filter on", async () => {
    const [all, filtered] = await Promise.all([page(), page("&launch=graduated")]);
    expect(filtered.total).toBe(all.total);
  });

  it("refuses a stage it does not know, saying which it takes", async () => {
    const res = await get("/v1/markets?launch=soon");
    expect(res.status).toBe(400);
    expect(((await res.json()) as ApiError).error).toBe("launch is one of near, graduated, refunding.");
  });
});

describe("a launch's figures", () => {
  const read = async (market: string) => {
    const res = await get(`/v1/markets/${market}/launch`);
    expect(res.status).toBe(200);
    return MarketLaunch.parse(await res.json());
  };

  it("says a graduated launch's raise, threshold, times and the market it graduated into, with that market's first trade", async () => {
    const r = await read(GRADUATED);
    expect(r).toMatchObject({ market: GRADUATED, strategy: UBC, read_slot: 527_000_000, unreadable: null });
    expect(r.launch).toMatchObject({
      kind: "ubc",
      stage: "graduated",
      raised: "200000000",
      target: "200000000",
      progress_ppm: 1_000_000,
      opened_at: "2026-11-25T00:31:45.000Z",
      deadline_at: null,
      completed_at: "2026-11-25T00:31:53.000Z",
      graduated_at: "2026-11-25T00:31:58.000Z",
      graduation_closes_at: "2026-11-28T00:31:53.000Z",
      graduated_program: "yRptCdde1du1JYR2DcNFtLC1fkp5Asd6rE3XSvZoUFx",
      graduated_market: GRADUATED_INTO,
      trading_since: "2026-11-25T01:00:00.000Z",
      refund: null,
    });
  });

  it("says a refunding launch's rate, fixed by its first redemption, and what has been redeemed", async () => {
    const r = await read(REFUNDING_1_5);
    expect(r.launch).toMatchObject({ stage: "refunding", stranded: false, deadline_at: "2026-12-27T21:10:33.000Z", refund: { quote: "79200000", tokens: "487537688442210", redeemed: "487537688442210", fixed: true } });
  });

  it("says a stranded launch is stranded, keeping what its account records of a refund under way, but offers no rate a redemption would fix, since none can (#471)", async () => {
    expect((await read(REFUNDING)).launch).toMatchObject({ stage: "refunding", stranded: true, refund: { quote: "79200000", fixed: true } });
    expect((await read(STRANDED_LAPSED)).launch).toMatchObject({ stage: "on-curve", status: "on-curve", stranded: true, refund: null });
    expect((await read(NEAR)).launch).toMatchObject({ stranded: false });
  });

  it("says the rate a refund after a deadline would pay before the first redemption fixes it: the quote raised only, its launch fees and gifts left out (UBC 1.5, #471)", async () => {
    const r = await read(LAPSED);
    expect(r.launch).toMatchObject({ stage: "refunding", status: "on-curve", refund: { quote: "49000000", fixed: false, redeemed: "0" } });
    expect(r.launch!.refund!.tokens).toBe(r.launch!.sold);
  });

  it("says the rate a refund after a missed graduation would pay: the quote vault less the creator's fees, its launch fees and gifts in it", async () => {
    const r = await read(STALE);
    expect(r.launch).toMatchObject({ stage: "refunding", status: "complete", refund: { quote: "225000000", fixed: false, redeemed: "0" } });
    expect(r.launch!.refund!.tokens).toBe(r.launch!.sold);
  });

  it("says a launch on its curve has no refund to speak of, and when its deadline falls", async () => {
    const r = await read(EARLY);
    expect(r.launch).toMatchObject({ stage: "on-curve", progress_ppm: 100_000, refund: null, graduated_market: null, trading_since: null });
    expect(Date.parse(r.launch!.deadline_at!) - Date.parse(r.launch!.opened_at!)).toBe(3_600_000);
  });

  it("says when a curve that sells out became a pool, from its graduating trade's own clock when the block's time is unknown, and when trading as a pool began, that same slot", async () => {
    const r = await read(SOLD_OUT);
    expect(r.launch).toMatchObject({ kind: "sells-out", stage: "graduated", graduation_slot: Number(SOLD_OUT_SLOT), graduated_market: SOLD_OUT, graduated_at: "2026-11-26T10:00:00.000Z", trading_since: "2026-11-26T10:00:00.000Z" });
  });

  it("says the curve's figures its shape is drawn from (#305): virtual reserves, quote held, tokens for sale and those held back for its pool", async () => {
    const r = await read(SELLS_OUT);
    expect(r.launch!.curve).toEqual({
      virtual_quote: "100010001000",
      quote: "99500000",
      tokens_at_start: String(10_001_000_100_010n + 990_099_009_900_990n),
      sold: String(990_099_009_900_990n - 989_104_998_843_088n),
      for_sale: "990099009900990",
      seeded: String(1_000_000_000_000_000n - 990_099_009_900_990n),
      fee_in_reserves_bps: 0,
      pool: null,
    });
    // A curve that sold out keeps its line's figures, and its pool's reserves beside them.
    expect((await read(SOLD_OUT)).launch!.curve).toMatchObject({ quote: null, sold: "990099009900990", pool: { quote: "99500000", tokens: "989104998843088" } });
  });

  it("says why a launch cannot be read: an earlier layout, or a source not published", async () => {
    expect(await read(OLD_LAYOUT)).toMatchObject({ launch: null, unreadable: "layout", strategy: UBC });
    expect(await read(PIPEUP_MARKET)).toMatchObject({ launch: null, unreadable: "unpublished", strategy: PIPEUP });
  });

  it("knows no launch on a market of a strategy that is no curve", async () => {
    const res = await get("/v1/markets/7Vh9qtYfzaiu4nYwQGaBBZ4JpB1cXM4MoJakjXcpVLcz/launch");
    expect(res.status).toBe(404);
  });
});
