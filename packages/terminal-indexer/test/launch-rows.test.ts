// A curve launch's progress kept beside its market (#274; docs/spec/pipescope-launches.md): written from
// the market state the indexer reads after each event, at the same slot and with no read of its own, and
// filled in from the states already kept for markets indexed before it existed.
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { createDb, marketLaunches, marketMints, markets, type Db } from "terminal-db";
import { createTestDatabase } from "terminal-db/testing";
import { afterAll, beforeAll, expect, it } from "vitest";
import { fillLaunches, refreshMarkets } from "../src/index";
import { fakeRpc, type FakeRpc } from "./fakeRpc";

type Fixture = { strategy: string; market_state: string; mints: string[]; data: string };
const states = JSON.parse(readFileSync(`${import.meta.dirname}/fixtures/launch-states.json`, "utf8")) as { markets: Record<string, Fixture> };

const GRADUATED = "95nsb8xULDViFvqqJdfj4Ztfpz3GFhBGh1LVkT6dKRJC";
const REFUNDING = "89abfmksRM6SGH58Ffp2CJTQgMgFRyeRY53KHQduXpHS";
const SELLS_OUT = "DAWRtFaUTuRWrH3SVtJetCvYBbvYvkR4tneMqtCwZsEf";
const OLD_LAYOUT = "DsCpSaT1HSSEgyYcH6xQToM623z9vpQ2hoqiQBFpEuVj";
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const VAULT = (market: string, i: number) => `${market.slice(0, 40)}${"ABCD"[i]}`;

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let client: { db: Db; close: () => Promise<void> };
let rpc: FakeRpc;

/** A market of the fixture's, as the router recorded it, with its vaults already read (so its router account is not read again). */
async function insertMarket(db: Db, address: string, { stateData }: { stateData?: string } = {}) {
  const f = states.markets[address]!;
  await db.insert(markets).values({ address, strategyProgram: f.strategy, marketState: f.market_state, createdBy: address, createdAt: new Date(0), stateData: stateData ?? null, readSlot: stateData ? 1n : null });
  await db.insert(marketMints).values(f.mints.map((mint, position) => ({ market: address, position, mint, vault: VAULT(address, position) })));
  rpc.accounts.set(f.market_state, { owner: f.strategy, data: Uint8Array.from(Buffer.from(f.data, "base64")) });
  for (const position of f.mints.keys()) rpc.accounts.set(VAULT(address, position), { owner: TOKEN_PROGRAM, data: new Uint8Array(165) });
}

const rowOf = async (market: string) => (await client.db.select().from(marketLaunches).where(eq(marketLaunches.market, market)))[0];

beforeAll(async () => {
  database = await createTestDatabase();
  client = createDb(database.url);
  rpc = await fakeRpc();
  for (const market of [GRADUATED, REFUNDING, SELLS_OUT, OLD_LAYOUT]) await insertMarket(client.db, market);
});
afterAll(async () => {
  await rpc?.close();
  await client?.close();
  await database?.drop();
});

it("keeps a graduated UBC launch with the market it graduated into, read with its state at the same slot", async () => {
  await refreshMarkets(client.db, rpc.url, [GRADUATED]);
  expect(await rowOf(GRADUATED)).toEqual({
    market: GRADUATED,
    kind: "ubc",
    status: "graduated",
    progressPpm: 1_000_000,
    refundsFrom: null,
    graduatedMarket: "21kzC1K8g5yTNCNBwYEsnoTqKXpQNSw9xg9V4kRqX8w4",
    readSlot: 525_200_000n,
  });
});

it("keeps a refunding launch as refunding from the epoch, and a sells-out curve as becoming a pool in its own market", async () => {
  await refreshMarkets(client.db, rpc.url, [REFUNDING, SELLS_OUT]);
  expect(await rowOf(REFUNDING)).toMatchObject({ status: "refunding", progressPpm: 396_000, refundsFrom: new Date(0), graduatedMarket: null });
  expect(await rowOf(SELLS_OUT)).toMatchObject({ kind: "sells-out", status: "on-curve", progressPpm: 1_003, refundsFrom: null, graduatedMarket: null });
});

it("keeps a cancelled launch as cancelled, with no progress and nothing to refund, once its cancelling is read (#457)", async () => {
  const cancelled = "6PXEuK7hL2FcvAvqsEH9oWRwxomSQwNZCsVFL8hpCPy2";
  const f = states.markets[REFUNDING]!;
  const data = Uint8Array.from(Buffer.from(f.data, "base64"));
  data[8] = 0; // AwaitingFunds: nothing raised, never opened
  const view = new DataView(data.buffer);
  for (const at of [306, 314, 486]) view.setBigUint64(at, 0n, true);
  states.markets[cancelled] = { ...f, market_state: "WFUEY6zYw4G2jd6acv7qHaw6TcGpt8oGngvyRoszrHN", data: Buffer.from(data).toString("base64") };
  await insertMarket(client.db, cancelled);
  await refreshMarkets(client.db, rpc.url, [cancelled]);
  expect(await rowOf(cancelled)).toMatchObject({ status: "awaiting-funds", refundsFrom: null });
  data[8] = 5;
  rpc.accounts.set("WFUEY6zYw4G2jd6acv7qHaw6TcGpt8oGngvyRoszrHN", { owner: f.strategy, data });
  await refreshMarkets(client.db, rpc.url, [cancelled]);
  expect(await rowOf(cancelled)).toMatchObject({ kind: "ubc", status: "cancelled", progressPpm: 0, refundsFrom: null, graduatedMarket: null });
});

it("keeps nothing for a curve it cannot read, and forgets what it kept once a state stops reading", async () => {
  await refreshMarkets(client.db, rpc.url, [OLD_LAYOUT]);
  expect(await rowOf(OLD_LAYOUT)).toBeUndefined();
  const old = states.markets[OLD_LAYOUT]!;
  rpc.accounts.set(states.markets[SELLS_OUT]!.market_state, { owner: old.strategy, data: Uint8Array.from(Buffer.from(old.data, "base64")) });
  await refreshMarkets(client.db, rpc.url, [SELLS_OUT]);
  expect(await rowOf(SELLS_OUT)).toBeUndefined();
});

it("fills in the launches of markets whose states were kept before launches were, from those states and with no read", async () => {
  const kept = "C3iX1FDoRCC94bDYcHf1UADeJ52UigXhnQpANNcQ5QhF";
  await insertMarket(client.db, kept, { stateData: states.markets[kept]!.data });
  rpc.requests.length = 0;
  expect(await fillLaunches(client.db)).toBe(1);
  expect(rpc.requests).toEqual([]);
  expect(await rowOf(kept)).toMatchObject({ status: "graduated", graduatedMarket: "DAVFWEMBuNXSShXGqWj8ACuaApj5ckDxR2pbyP9mus9n", readSlot: 1n });
  expect(await fillLaunches(client.db)).toBe(0);
});
