// `node scripts/organic-check.ts <API URL>`: checks Canary's organic trading facts (#307) against the trades
// they were counted from. For every market the API answers counts for, it works each window's figures out
// again here, in plain TypeScript over the market's indexed trades read from DATABASE_URL (the local run's
// database, which the indexer filled from devnet), as of the moment the API says they were counted, and
// compares them with the API's answer, figure by figure. It shares no code with the `organicTrading` job,
// whose counts Postgres works out in one statement; the quote mint is the API's own market answer's.
// A market whose counts were seeded by the end-to-end tests (src/organic.ts) is left out.
import { readFileSync } from "node:fs";
import { createDb, trades } from "terminal-db";
import { CanaryResults, Market } from "terminal-api/contract";

/** The market src/organic.ts seeds, the outside builder's of fixtures/canary-records.json (read here, since node cannot load src/organic.ts's imports). */
const ORGANIC_MARKET = (JSON.parse(readFileSync(`${import.meta.dirname}/../fixtures/canary-records.json`, "utf8")) as Record<string, { market: string }[]>).outside_builder![0]!.market;

const api = process.argv[2];
const url = process.env.DATABASE_URL;
if (!api || !url) {
  console.error("usage: DATABASE_URL=<the local run's database> node scripts/organic-check.ts <API URL>");
  process.exit(2);
}

type Row = typeof trades.$inferSelect;
const PPM = 1_000_000n;
const share = (part: bigint, whole: bigint) => (whole === 0n ? null : Number((part * PPM) / whole));

/** One window's figures, from the market's trades as of `now`, each wallet's first trade anywhere in `firstSeen`. */
function figures(rows: Row[], quote: string, now: number, seconds: number, roundTrip: number, firstSeen: Map<string, number>) {
  const since = now - seconds;
  const side = (t: Row) => (t.inputMint === quote ? 1 : t.outputMint === quote ? -1 : 0);
  const volume = (t: Row) => (t.inputMint === quote ? BigInt(t.netSent) : t.outputMint === quote ? BigInt(t.received) : 0n);
  const all = rows.filter((t) => Number(t.unixTimestamp) <= now);
  const inWindow = all.filter((t) => Number(t.unixTimestamp) >= since);
  // A round trip: the same wallet the other way within `roundTrip` seconds, before or after, from any trade it made in the market.
  const tripped = (t: Row) =>
    side(t) !== 0 && all.some((o) => o !== t && o.trader === t.trader && side(o) === -side(t) && Math.abs(Number(o.unixTimestamp) - Number(t.unixTimestamp)) <= roundTrip);
  const byWallet = new Map<string, bigint>();
  for (const t of inWindow) byWallet.set(t.trader, (byWallet.get(t.trader) ?? 0n) + volume(t));
  const ranked = [...byWallet.values()].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
  const total = inWindow.reduce((n, t) => n + volume(t), 0n);
  const fresh = inWindow.filter((t) => firstSeen.get(t.trader)! >= since);
  return {
    seconds,
    trades: inWindow.length,
    wallets: byWallet.size,
    volume: String(total),
    top_wallet_ppm: share(ranked[0] ?? 0n, total),
    top_three_ppm: share(ranked.slice(0, 3).reduce((n, v) => n + v, 0n), total),
    round_trip_ppm: share(inWindow.filter(tripped).reduce((n, t) => n + volume(t), 0n), total),
    round_trip_trades: inWindow.filter(tripped).length,
    fresh_wallets: new Set(fresh.map((t) => t.trader)).size,
    fresh_trades: fresh.length,
    fresh_trades_ppm: share(BigInt(fresh.length), BigInt(inWindow.length)),
  };
}

const { db, close } = createDb(url);
try {
  const every = await db.select().from(trades);
  const firstSeen = new Map<string, number>();
  for (const t of every) firstSeen.set(t.trader, Math.min(firstSeen.get(t.trader) ?? Infinity, Number(t.unixTimestamp)));
  const markets = [...new Set(every.map((t) => t.market))].filter((m) => m !== ORGANIC_MARKET);
  let checked = 0;
  let wrong = 0;
  for (const market of markets) {
    const canary = CanaryResults.parse(await (await fetch(`${api}/v1/markets/${market}/canary`)).json());
    const organic = canary.organic_trading;
    if (!organic) continue;
    const quote = Market.parse(await (await fetch(`${api}/v1/markets/${market}`)).json()).quote_mint;
    const now = Date.parse(organic.counted_at) / 1000;
    const rows = every.filter((t) => t.market === market);
    for (const name of ["day", "week"] as const) {
      const expected = figures(rows, quote, now, organic[name].seconds, organic.round_trip_seconds, firstSeen);
      const same = JSON.stringify(expected) === JSON.stringify(organic[name]);
      if (!same) {
        wrong++;
        console.log(`MISMATCH ${market} ${name}\n  worked out: ${JSON.stringify(expected)}\n  API:        ${JSON.stringify(organic[name])}`);
      }
    }
    checked++;
    const w = organic.week;
    console.log(`${market}: week ${w.trades} trades, ${w.wallets} wallets, top ${w.top_wallet_ppm}, top3 ${w.top_three_ppm}, round trips ${w.round_trip_ppm}, fresh ${w.fresh_trades}; day ${organic.day.trades} trades; facts ${organic.facts.map((f) => `${f.fact}=${f.week.outcome}/${f.day.outcome}`).join(" ")}`);
  }
  console.log(`${checked} markets checked, both windows each, against ${every.length} indexed trades: ${wrong} mismatches`);
  if (!checked || wrong) process.exitCode = 1;
} finally {
  await close();
}
