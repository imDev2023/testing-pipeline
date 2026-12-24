// The parity checks (docs/spec/pipescope-architecture.md, Indexer, "Parity checks"; PIPESCOPE-93):
// Pipeline's hosted devnet API is a test oracle, never a source. `terminal-api` backfills the
// router's history under `wrangler dev` on a throwaway database; then its markets and strategies
// must be the hosted API's, its trades the router's history, and for every market its trades the
// hosted API's, as the project's devnet wallet's swaps must be; and every market's candles at each
// length the hosted API serves must be its candles for the same base and quote, and a rebuild of every
// candle from the trades must equal the candles folded as they were indexed. The hosted API indexes
// finalized transactions only, so trades are compared up to the slot both have reached, and candles
// once both hold the router's whole history.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CANDLES, RPC_WAITS } from "terminal-api/config";
import type { Candle, Trade } from "terminal-api/contract";
import { createDb, trades as tradesTable } from "terminal-db";
import { decodeEvent } from "@pipeline-sol/sdk";
import { address } from "@solana/kit";
import { decodeRouterEvents, historySource, keptAside, rebuildCandles, writtenCandles, type RawTransaction } from "terminal-indexer";
import { rpcUrl } from "./devnet";
import { LocalApi, oneMinuteJobsOnly } from "./localApi";

const HOSTED = "https://pipeline-devnet.up.railway.app";
const ROUTER = "PiPEf4fFBpYXCtgfiWgVWzZNXnq2wZ7bnXidJCTwf34";
const PROJECT_WALLET = "9rYtQM57An5FRiVMkE5aZVRMtq5i1uwN3iiAEjRoywCt";
const ready = Boolean(process.env.RPC_URL && process.env.TEST_DATABASE_URL);

/**
 * Swaps the hosted API does not hold, each checked here to be in the router's history on chain, so
 * a gap of the oracle's is named rather than hidden. Found 2026-11-23: the market was created at
 * 15:36:09 UTC on 2026-11-21 and swapped three seconds later, as the hosted API was redeployed for
 * Pipeline 0.3 (its ingest stream connected again at 15:52:07), and it never indexed the swap.
 */
const HOSTED_API_GAPS = [{ market: "AHbdnffEQ7pmJHmAc1h2dTBnrX3ST8DiZhwSdBU6ouS7", signature: "5nut72Ntf2pnV5LpzrGAHmXXbFGnMNofwyzQLPbRmBtC9LSiQkBBir5rckmGMB619o745K4VMKbCafvoXk9rYyRL" }];

type HostedTrade = {
  signature: string;
  slot: number;
  market: string;
  trader: string;
  input_mint: string;
  output_mint: string;
  mode: string;
  net_sent: string;
  received: string;
  pipeline_fee: string;
  fee_mint: string;
  integrator: string | null;
  integrator_fee: string;
  /** Since Pipeline 0.7.1; the input mint for earlier swaps. */
  integrator_fee_mint?: string;
  block_time: string | null;
};

/** A hosted trade Aviary keeps aside, as `keptAside` decides from the router's event (#464, PIPESCOPE-345): it paid its integrator out of the output. */
const keptAsideHosted = (t: HostedTrade) =>
  keptAside({ inputMint: address(t.input_mint), integratorFee: BigInt(t.integrator_fee), integratorFeeMint: address(t.integrator_fee_mint ?? t.input_mint) });

/** The time between two requests to the hosted API, which allows an address 20 reads a second. */
const HOSTED_SPACING_MS = 1_000 / 15;
let nextHosted = 0;

/** The hosted API, kept under its read limit however many ask at once: every request waits its turn. */
async function hosted<T>(path: string): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const turn = Math.max(Date.now(), nextHosted);
    nextHosted = turn + HOSTED_SPACING_MS;
    await new Promise((done) => setTimeout(done, Math.max(0, turn - Date.now())));
    const response = await fetch(`${HOSTED}${path}`);
    if (response.status === 429 && attempt < 5) {
      await new Promise((done) => setTimeout(done, 1_000 * (attempt + 1)));
      continue;
    }
    if (!response.ok) throw new Error(`the hosted API answered ${response.status} to ${path}`);
    return (await response.json()) as T;
  }
}

async function hostedTrades(path: string): Promise<HostedTrade[]> {
  const all: HostedTrade[] = [];
  let before: number | null = null;
  for (;;) {
    const { trades }: { trades: HostedTrade[] } = await hosted<{ trades: HostedTrade[] }>(`${path}?limit=1000${before === null ? "" : `&before_slot=${before}`}`);
    all.push(...trades);
    if (trades.length < 1000) return all;
    before = trades.at(-1)!.slot;
  }
}

const fields = (t: Trade | HostedTrade) => ({
  signature: t.signature,
  slot: t.slot,
  market: t.market,
  trader: t.trader,
  input_mint: t.input_mint,
  output_mint: t.output_mint,
  mode: t.mode,
  net_sent: t.net_sent,
  received: t.received,
  pipeline_fee: t.pipeline_fee,
  fee_mint: t.fee_mint,
  integrator: t.integrator,
  integrator_fee: t.integrator_fee,
});
const key = (t: { signature: string; market: string; net_sent: string; received: string }) => `${t.signature}:${t.market}:${t.net_sent}:${t.received}`;
const sorted = <T extends { signature: string; market: string; net_sent: string; received: string }>(list: T[]) => [...list].sort((a, b) => key(a).localeCompare(key(b)));

describe.skipIf(!ready)("parity with Pipeline's hosted devnet API", () => {
  const api = new LocalApi(8824);
  let cutoff = 0;
  beforeAll(async () => {
    await api.start();
    const { cursor } = await api.reconcile();
    const health = await hosted<{ last_indexed_slot: number }>("/health");
    // Up to the slot both have reached: the hosted API's newest indexed router transaction and our cursor.
    cutoff = Math.min(health.last_indexed_slot, cursor!.slot);
  });
  afterAll(() => api.dispose());

  it("lists every market and strategy registered with the router, as many as the hosted API counts", async () => {
    const [ours, theirs] = await Promise.all([api.markets(), hosted<{ markets: { address: string }[] }>("/v1/markets?limit=500&include_hidden=true")]);
    expect(ours.map((m) => m.address).sort()).toEqual(theirs.markets.map((m) => m.address).sort());
    const [strategies, hostedStrategies] = await Promise.all([api.strategies(), hosted<{ strategies: { program_id: string }[] }>("/v1/strategies?include_hidden=true")]);
    expect(strategies.map((s) => s.program).sort()).toEqual(hostedStrategies.strategies.map((s) => s.program_id).sort());
    for (const s of strategies) expect(s.market_count, s.program).toBe(ours.filter((m) => m.strategy === s.program).length);
    console.log(`${ours.length} markets and ${strategies.length} strategies, as the hosted API lists them`);
  });

  it("holds every swap of the router's history, decoded from the chain", async () => {
    // Read as the indexer reads it: Helius's getTransactionsForAddress where the RPC serves it, the
    // standard methods where it does not (public devnet, through the local relay).
    const source = historySource(rpcUrl(), RPC_WAITS.block);
    // Every swap as Pipeline's SDK reads it, those Aviary keeps aside (PIPESCOPE-345) apart, so a swap Aviary misses for any other reason still fails the comparison.
    const onChain: { signature: string; market: string; net_sent: string; received: string }[] = [];
    const aside: typeof onChain = [];
    let cursor = null;
    for (;;) {
      const { transactions, more } = await source.after(ROUTER, cursor, 100);
      for (const raw of transactions as RawTransaction[]) {
        if (raw.meta?.err !== null || raw.slot > cutoff) continue;
        for (const { event } of decodeRouterEvents(raw, decodeEvent).events) {
          if (event.type !== "Swap") continue;
          const swap = { signature: raw.transaction.signatures[0]!, market: event.data.market, net_sent: String(event.data.netSent), received: String(event.data.received) };
          (keptAside(event.data) ? aside : onChain).push(swap);
        }
      }
      const last = transactions.at(-1);
      if (!more || !last) break;
      cursor = { signature: last.transaction.signatures[0]!, slot: last.slot, blockIndex: last.transactionIndex ?? null };
    }
    // A few markets at a time: each request opens its own database connection under `wrangler dev`, and
    // the Docker Postgres takes 100, fewer than devnet's markets.
    const ours: Trade[] = [];
    const all = await api.markets();
    for (let i = 0; i < all.length; i += 8) ours.push(...(await Promise.all(all.slice(i, i + 8).map((m) => api.trades({ market: m.address })))).flat());
    ours.splice(0, ours.length, ...ours.filter((t) => t.slot <= cutoff));
    expect(onChain.length).toBeGreaterThan(0);
    for (const gap of HOSTED_API_GAPS) expect(onChain.some((s) => s.signature === gap.signature && s.market === gap.market), gap.signature).toBe(true);
    expect(sorted(ours.map(({ signature, market, net_sent, received }) => ({ signature, market, net_sent, received })))).toEqual(sorted(onChain));
    console.log(`${ours.length} swaps up to slot ${cutoff}, equal to the router's history decoded from the chain, less the ${aside.length} kept aside until #465`);
  });

  it("for every market, holds the hosted API's trades, and only the swaps it is known to lack besides", async () => {
    const markets = await api.markets();
    let aside = 0;
    for (const market of markets) {
      const [ours, theirs] = await Promise.all([api.trades({ market: market.address }), hostedTrades(`/v1/markets/${market.address}/trades`)]);
      const gaps = new Set(HOSTED_API_GAPS.filter((g) => g.market === market.address).map((g) => g.signature));
      expect(theirs.filter((t) => gaps.has(t.signature)), `the hosted API now holds a swap listed as a gap on ${market.address}`).toEqual([]);
      expect(sorted(ours.filter((t) => t.slot <= cutoff && !gaps.has(t.signature)).map(fields)), market.address).toEqual(sorted(theirs.filter((t) => t.slot <= cutoff && !keptAsideHosted(t)).map(fields)));
      aside += theirs.filter((t) => t.slot <= cutoff && keptAsideHosted(t)).length;
      expect(ours.filter((t) => gaps.has(t.signature)).map((t) => t.signature).sort(), market.address).toEqual([...gaps].sort());
    }
    console.log(`all ${markets.length} markets' trades equal the hosted API's, but for ${HOSTED_API_GAPS.length} swap it lacks and the ${aside} Aviary keeps aside until #465`);
  });

  it("holds the project's devnet wallet's swaps as the hosted API has them", async () => {
    const [ours, theirs] = await Promise.all([api.trades({ trader: PROJECT_WALLET }), hostedTrades(`/v1/traders/${PROJECT_WALLET}/trades`)]);
    expect(ours.length).toBeGreaterThan(0);
    expect(sorted(ours.filter((t) => t.slot <= cutoff).map(fields))).toEqual(sorted(theirs.filter((t) => t.slot <= cutoff && !keptAsideHosted(t)).map(fields)));
    console.log(`the project's devnet wallet: ${ours.length} swaps, equal to the hosted API's`);
  });
});

/**
 * The hosted API's flags that Aviary does not show (PIPESCOPE-93): `checks-*` record its own
 * `pipeline-check` runs, which Canary's `conformance` result stands for, and `conformance-*` would
 * need the report a document links fetched, a URL found inside a document (PIPESCOPE-36).
 */
const NOT_AVIARYS = /^(checks|conformance)-/;
const shown = (flags: string[]) => flags.filter((f) => !NOT_AVIARYS.test(f));

type HostedStrategy = { program_id: string; flags: string[]; metadata_status: string; upgrade_authority: string | null };
type HostedMarket = { address: string; flags: string[]; mints: { mint: string; flags: string[] }[] };

describe.skipIf(!ready)("trust flags and metadata, as the hosted API has them (PIPESCOPE-93)", () => {
  const api = new LocalApi(8838);
  beforeAll(async () => {
    await api.start();
    // The backfill fetches every strategy's metadata as it indexes its registration; the watch reads who can upgrade each program.
    await api.runJobs({ minute: oneMinuteJobsOnly, wait: ["reconciledAt", "watchedAt"] });
  });
  afterAll(() => api.dispose());

  it("gives every strategy the hosted API's metadata status, flags and upgrade authority", async () => {
    const [ours, theirs] = await Promise.all([api.strategies(), hosted<{ strategies: HostedStrategy[] }>("/v1/strategies?include_hidden=true")]);
    expect(ours.map((s) => s.program).sort()).toEqual(theirs.strategies.map((s) => s.program_id).sort());
    for (const s of theirs.strategies) {
      const own = ours.find((o) => o.program === s.program_id)!;
      expect({ status: own.metadata.status, flags: own.flags, upgradeAuthority: own.upgrade_authority }, s.program_id).toEqual({ status: s.metadata_status, flags: shown(s.flags), upgradeAuthority: s.upgrade_authority });
    }
    const count = (status: string) => ours.filter((s) => s.metadata.status === status).length;
    // On 2026-11-12 five links could not be fetched and three documents were invalid; the hosted API says how many today.
    expect(count("invalid")).toBe(theirs.strategies.filter((s) => s.metadata_status === "invalid").length);
    expect(count("unreachable")).toBe(theirs.strategies.filter((s) => s.metadata_status === "unreachable").length);
    console.log(`${ours.length} strategies: metadata valid for ${count("valid")}, invalid for ${count("invalid")}, unreachable for ${count("unreachable")}, missing for ${count("missing")}; every status, flag and upgrade authority the hosted API's`);
  });

  it("gives every market and every mint the hosted API's flags", async () => {
    const [ours, theirs] = await Promise.all([api.markets(), hosted<{ markets: HostedMarket[] }>("/v1/markets?limit=500&include_hidden=true")]);
    expect(ours.map((m) => m.address).sort()).toEqual(theirs.markets.map((m) => m.address).sort());
    let mints = 0;
    for (const m of theirs.markets) {
      const own = ours.find((o) => o.address === m.address)!;
      expect(own.flags, m.address).toEqual(shown(m.flags));
      for (const mint of m.mints) {
        expect(own.mints.find((x) => x.mint === mint.mint)?.flags, `${m.address} ${mint.mint}`).toEqual(mint.flags);
        mints++;
      }
    }
    console.log(`${ours.length} markets and ${mints} market mints: every flag the hosted API's, less its checks-* and conformance-*`);
  });
});

/** The candle lengths the hosted API serves, by its names, which are the API's too. */
const HOSTED_INTERVALS = { "1m": 60, "5m": 300, "15m": 900, "1h": 3_600, "4h": 14_400, "1d": 86_400 } as const;
/** The most intervals one hosted candles request may span. */
const HOSTED_RANGE = 5_000;

type HostedCandle = { start: string; open: string; high: string; low: string; close: string; volume: string; trades: number };

/**
 * A positive decimal string rounded half up to `places` decimal places, without trailing zeros. The
 * hosted API writes each price to a precision of its own, as Postgres's numeric division chooses it
 * (24 decimal places for one price, 27 for another, seen on devnet on 2026-11-23); ours are written
 * to PRICE_SIGNIFICANT_DIGITS, so ours rounded to the places of its value must equal it exactly.
 */
function roundTo(value: string, places: number): string {
  const [whole = "0", fraction = ""] = value.split(".");
  if (fraction.length <= places) return trimmed(value);
  const digits = BigInt(whole + fraction.slice(0, places)) + (Number(fraction[places]) >= 5 ? 1n : 0n);
  if (places === 0) return digits.toString();
  const text = digits.toString().padStart(places + 1, "0");
  return trimmed(`${text.slice(0, -places)}.${text.slice(-places)}`);
}
const placesOf = (value: string) => value.split(".")[1]?.length ?? 0;
const trimmed = (value: string) => (value.includes(".") ? value.replace(/0+$/, "").replace(/\.$/, "") : value);
/** An integer amount in a mint's smallest units, written in tokens. */
const tokens = (raw: string, decimals: number) => trimmed(decimals ? `${raw.padStart(decimals + 1, "0").slice(0, -decimals)}.${raw.padStart(decimals + 1, "0").slice(-decimals)}` : raw);

describe.skipIf(!ready)("candles", () => {
  const api = new LocalApi(8830);
  beforeAll(async () => {
    await api.start();
    // Both sides hold the router's whole history: ours reconciled until a run finds nothing newer, and
    // the hosted API's finalized index past our newest transaction.
    let cursor = (await api.reconcile()).cursor!;
    for (;;) {
      const deadline = Date.now() + 120_000;
      while ((await hosted<{ last_indexed_slot: number }>("/health")).last_indexed_slot < cursor.slot) {
        if (Date.now() > deadline) throw new Error(`the hosted API had not indexed slot ${cursor.slot} after two minutes`);
        await new Promise((done) => setTimeout(done, 2_000));
      }
      const again = (await api.reconcile()).cursor!;
      if (again.slot === cursor.slot) break;
      cursor = again;
    }
  });
  afterAll(() => api.dispose());

  it("for every market with trades, equal the hosted API's at 1 m, 5 m, 15 m, 1 h, 4 h and 1 d for the same base and quote (PIPESCOPE-93)", async () => {
    const markets = (await api.markets()).filter((m) => m.mints.length === 2);
    let comparedMarkets = 0;
    let comparedCandles = 0;
    let heldAside = 0;
    const compare = async (market: (typeof markets)[number]) => {
      const marketTrades = await api.trades({ market: market.address });
      if (!marketTrades.length) return;
      comparedMarkets++;
      // The hosted API never indexed a gap's swap, and Aviary keeps aside a swap that paid its integrator
      // out of the output (PIPESCOPE-345), so the candles holding either are left out, and only those.
      const gapTimes = HOSTED_API_GAPS.filter((g) => g.market === market.address).map((g) => Date.parse(marketTrades.find((t) => t.signature === g.signature)!.block_time!) / 1000);
      const asideTimes = (await hostedTrades(`/v1/markets/${market.address}/trades`)).filter(keptAsideHosted).map((t) => Date.parse(t.block_time!) / 1000);
      heldAside += asideTimes.length;
      gapTimes.push(...asideTimes);
      const decimals = (mint: string) => market.mints.find((m) => m.mint === mint)!.decimals!;
      for (const [interval, seconds] of Object.entries(HOSTED_INTERVALS)) {
        const ours = await api.candles(market.address, interval);
        const pair = `base=${ours.base_mint}&quote=${ours.quote_mint}`;
        const theirs = new Map<number, HostedCandle>();
        const first = Date.parse(ours.candles[0]!.start) / 1000;
        const now = Math.floor(Date.now() / 1000);
        for (let from = first; from <= now; from += HOSTED_RANGE * seconds) {
          const to = Math.min(from + (HOSTED_RANGE - 1) * seconds, now);
          const page = await hosted<{ base: string; candles: HostedCandle[] }>(`/v1/markets/${market.address}/candles?interval=${interval}&${pair}&from=${from}&to=${to}`);
          expect(page.base).toBe(ours.base_mint);
          for (const c of page.candles) theirs.set(Date.parse(c.start) / 1000, c);
        }
        const held = (start: number) => gapTimes.some((t) => t >= start && t < start + seconds);
        const view = (c: Candle) => {
          const start = Date.parse(c.start) / 1000;
          // Each price to the places the hosted API wrote the same candle's with.
          const places = (key: "open" | "high" | "low" | "close") => placesOf(theirs.get(start)?.[key] ?? c[key]);
          return {
            start,
            open: roundTo(c.open, places("open")),
            high: roundTo(c.high, places("high")),
            low: roundTo(c.low, places("low")),
            close: roundTo(c.close, places("close")),
            volume: tokens(c.volume_quote, decimals(ours.quote_mint)),
            trades: c.trades,
          };
        };
        const hostedView = ([start, c]: [number, HostedCandle]) => ({ start, open: trimmed(c.open), high: trimmed(c.high), low: trimmed(c.low), close: trimmed(c.close), volume: trimmed(c.volume), trades: c.trades });
        expect(ours.candles.map(view).filter((c) => !held(c.start)), `${market.address} ${interval}`).toEqual([...theirs].sort(([a], [b]) => a - b).map(hostedView).filter((c) => !held(c.start)));
        comparedCandles += ours.candles.length;
      }
    };
    // A few markets at a time, as above: one by one, devnet's markets outgrew the test's ten minutes (#455).
    for (let i = 0; i < markets.length; i += 8) await Promise.all(markets.slice(i, i + 8).map(compare));
    expect(comparedMarkets).toBeGreaterThan(0);
    console.log(`${comparedMarkets} markets with trades: ${comparedCandles} candles at six lengths, equal to the hosted API's, but for those holding the ${heldAside} swaps kept aside until #465`);
  });

  it("rebuilt from the trades alone equal the candles folded as each swap was indexed, for every market, pair and length", async () => {
    const { db, close } = createDb(api.databaseUrl);
    try {
      const pairs = await db.selectDistinct({ market: tradesTable.market, input: tradesTable.inputMint, output: tradesTable.outputMint }).from(tradesTable);
      const seen = new Set<string>();
      let compared = 0;
      for (const { market, input, output } of pairs) {
        const key = [market, ...[input, output].sort()].join(":");
        if (seen.has(key)) continue;
        seen.add(key);
        for (const { seconds, keepDays } of CANDLES) {
          // 1 s and 15 s candles past their retention may already be pruned by the daily job; the rest are kept forever.
          const kept = (c: { start: number }) => keepDays === null || c.start >= Date.now() / 1000 - keepDays * 86_400 + 3_600;
          const written = (await writtenCandles(db, market, [input, output], seconds)).filter(kept);
          expect((await rebuildCandles(db, market, [input, output], seconds)).filter(kept), `${key} ${seconds}s`).toEqual(written);
          compared += written.length;
        }
      }
      console.log(`${seen.size} market pairs: ${compared} candles rebuilt from trades, equal to those folded live`);
    } finally {
      await close();
    }
  });
});
