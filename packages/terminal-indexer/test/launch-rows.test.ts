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
Object.assign(states.markets, (JSON.parse(readFileSync(`${import.meta.dirname}/fixtures/launch-states-1.5.json`, "utf8")) as { markets: Record<string, Fixture> }).markets);

const GRADUATED = "95nsb8xULDViFvqqJdfj4Ztfpz3GFhBGh1LVkT6dKRJC";
const REFUNDING = "89abfmksRM6SGH58Ffp2CJTQgMgFRyeRY53KHQduXpHS";
const SELLS_OUT = "DAWRtFaUTuRWrH3SVtJetCvYBbvYvkR4tneMqtCwZsEf";
const OLD_LAYOUT = "DsCpSaT1HSSEgyYcH6xQToM623z9vpQ2hoqiQBFpEuVj";
/** Pipeline UBC 1.5's (#471): graduated, and one refunding since its first redemption. */
const GRADUATED_1_5 = "BKhpjME9LjvexgwNg3BQj3HRxGrxBCDBrJd3ZYTrtpxR";
const REFUNDING_1_5 = "3gsnv1uZhdqwn6m9EAPrx7TujdBNaNFQTQVNoLv5kgGb";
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
  for (const market of [GRADUATED, REFUNDING, SELLS_OUT, OLD_LAYOUT, GRADUATED_1_5, REFUNDING_1_5]) await insertMarket(client.db, market);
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
    stranded: true,
    progressPpm: 1_000_000,
    refundsFrom: null,
    graduatedMarket: "21kzC1K8g5yTNCNBwYEsnoTqKXpQNSw9xg9V4kRqX8w4",
    readSlot: 525_200_000n,
  });
});

it("keeps a refunding launch as refunding from the epoch, and a sells-out curve as becoming a pool in its own market", async () => {
  await refreshMarkets(client.db, rpc.url, [REFUNDING, SELLS_OUT]);
  expect(await rowOf(REFUNDING)).toMatchObject({ status: "refunding", progressPpm: 396_000, refundsFrom: new Date(0), graduatedMarket: null });
  expect(await rowOf(SELLS_OUT)).toMatchObject({ kind: "sells-out", status: "on-curve", stranded: false, progressPpm: 1_003, refundsFrom: null, graduatedMarket: null });
});

it("keeps Pipeline UBC 1.5's launches as not stranded, and those of 1.4's layout as stranded (#471)", async () => {
  await refreshMarkets(client.db, rpc.url, [GRADUATED_1_5, REFUNDING_1_5]);
  expect(await rowOf(GRADUATED_1_5)).toMatchObject({ kind: "ubc", status: "graduated", stranded: false, graduatedMarket: "7GbcHk6w39tMEXiS4oqBoxwpnHBs2mUj16LUTs3EHA9V" });
  expect(await rowOf(REFUNDING_1_5)).toMatchObject({ kind: "ubc", status: "refunding", stranded: false, refundsFrom: new Date(0) });
  expect(await rowOf(REFUNDING)).toMatchObject({ status: "refunding", stranded: true });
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
