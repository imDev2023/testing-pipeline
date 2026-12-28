// The views the API serves of markets and trades, built in one place, so the feed's endpoints and the
// live rooms (./liveRoom) send exactly the same thing: each market with its pair by the quote mint
// order (PIPESCOPE-74), its mints' own names and images (PIPESCOPE-22), what its vaults hold and its
// last 24 hours, its strategy's name and its trust flags (./facts); each trade with its pair and side.
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { marketLaunches, marketMints, markets, mints, strategies, trades, type Db } from "terminal-db";
import { stageOf, type LaunchStatus } from "terminal-indexer";
import { readCanarySummaries } from "./canarySummaries";
import { AVIARY_MINT_NAMES, VOLUME_WINDOW_SECONDS } from "./config";
import type { LaunchSummary, Market, MintName, Trade } from "./contract";
import { orderedFlags, strategyFacts } from "./facts";
import { marketPair, SHORTING_STRATEGIES, shortOf, tradePair } from "./pairs";
import { priceHistories } from "./priceHistory";
import { keptImages, tokenNameOf } from "./tokenImages";

/**
 * What a market's view reads of its row: never its kept state (`state_data`), which is most of the row
 * and which a page of markets would read for nothing (#279).
 */
export const marketViewColumns = {
  address: markets.address,
  strategyProgram: markets.strategyProgram,
  marketState: markets.marketState,
  createdAt: markets.createdAt,
  createdBy: markets.createdBy,
  createdSignature: markets.createdSignature,
  feeMint: markets.feeMint,
  supportsExactOut: markets.supportsExactOut,
};
type MarketRow = Pick<typeof markets.$inferSelect, keyof typeof marketViewColumns>;

/** Each market's mints in order, with their vaults and decimals, and its last 24 hours, read for a page of markets at once. */
export async function marketViews(database: Db, rows: MarketRow[]): Promise<Market[]> {
  if (!rows.length) return [];
  const addresses = rows.map((m) => m.address);
  const held = await database
    .select({
      market: marketMints.market,
      position: marketMints.position,
      mint: marketMints.mint,
      vault: marketMints.vault,
      // A strategy's own reserve where Aviary reads one (a tax market's leaves out the tax owed, PIPESCOPE-168), else what the vault holds.
      liquidity: sql<string | null>`coalesce(${marketMints.reserve}, ${marketMints.vaultAmount})::text`,
      decimals: mints.decimals,
      flags: mints.flags,
      symbol: mints.symbol,
      name: mints.name,
      tokenUri: mints.tokenUri,
    })
    .from(marketMints)
    .leftJoin(mints, eq(mints.address, marketMints.mint))
    .where(inArray(marketMints.market, addresses))
    .orderBy(marketMints.market, marketMints.position);
  const nowSeconds = Math.floor(Date.now() / 1000);
  const since = BigInt(nowSeconds - VOLUME_WINDOW_SECONDS);
  const recent = await database
    .select({
      market: trades.market,
      inputMint: trades.inputMint,
      outputMint: trades.outputMint,
      trades: sql<number>`count(*)::int`,
      netSent: sql<string>`sum(${trades.netSent})::text`,
      received: sql<string>`sum(${trades.received})::text`,
    })
    .from(trades)
    .where(and(inArray(trades.market, addresses), gte(trades.unixTimestamp, since)))
    .groupBy(trades.market, trades.inputMint, trades.outputMint);
  const images = await keptImages(database, held.map((h) => h.tokenUri));
  const canary = await readCanarySummaries(database, { markets: addresses });
  const owners = [...new Set(rows.map((m) => m.strategyProgram))];
  const facts = await strategyFacts(database, await database.select({ program: strategies.program, metadataUri: strategies.metadataUri }).from(strategies).where(inArray(strategies.program, owners)));
  const pairs = rows.map((m) => {
    const own = held.filter((h) => h.market === m.address);
    const { quote, base } = marketPair(own.map((h) => h.mint), m.strategyProgram);
    const decimals = (mint: string) => own.find((h) => h.mint === mint)?.decimals ?? null;
    return { market: m.address, base, quote, baseDecimals: decimals(base), quoteDecimals: decimals(quote) };
  });
  const prices = await priceHistories(database, pairs, nowSeconds);
  // Each curve launch as the indexer last read it, at its stage now (#274).
  const launches = new Map(
    (await database.select().from(marketLaunches).where(inArray(marketLaunches.market, addresses))).map((l): [string, LaunchSummary] => [
      l.market,
      {
        kind: l.kind as LaunchSummary["kind"],
        stage: stageOf(l.status as LaunchStatus, l.refundsFrom === null ? null : l.refundsFrom.getTime() / 1000, nowSeconds),
        stranded: l.stranded,
        progress_ppm: l.progressPpm,
        graduated_market: l.graduatedMarket,
      },
    ]),
  );

  return rows.map((m) => {
    const own = held.filter((h) => h.market === m.address);
    const strategy = facts.get(m.strategyProgram);
    const { quote, base } = marketPair(own.map((h) => h.mint), m.strategyProgram);
    let count = 0;
    let volume = 0n;
    for (const r of recent.filter((r) => r.market === m.address)) {
      count += r.trades;
      if (r.inputMint === quote) volume += BigInt(r.netSent);
      else if (r.outputMint === quote) volume += BigInt(r.received);
    }
    return {
      address: m.address,
      strategy: m.strategyProgram,
      market_state: m.marketState,
      created_at: m.createdAt.toISOString(),
      created_by: m.createdBy,
      created_signature: m.createdSignature,
      fee_mint: m.feeMint,
      supports_exact_out: m.supportsExactOut,
      mints: own.map((h, i) => ({
        mint: h.mint,
        symbol: AVIARY_MINT_NAMES[h.mint] ?? null,
        token: tokenNameOf(h.mint, h, images),
        decimals: h.decimals,
        vault: h.vault,
        liquidity: h.liquidity,
        flags: h.flags === null ? null : orderedFlags(h.flags),
        short_of: shortOf(m.strategyProgram, own.map((o) => o.mint), i),
      })),
      quote_mint: quote,
      base_mint: base,
      stats_24h: { trades: count, volume_quote: String(volume) },
      strategy_name: strategy?.name ?? null,
      strategy_metadata: strategy?.metadata.status ?? "not-fetched",
      flags: orderedFlags([...(strategy?.flags ?? []), ...own.flatMap((h) => h.flags ?? [])]),
      canary: canary.get(m.address)?.summary ?? null,
      price_24h: prices.get(m.address)!,
      launch: launches.get(m.address) ?? null,
    };
  });
}

type TradeRow = typeof trades.$inferSelect;

/** Trades as the API serves them, each with its pair by its market's order of mints and whether it bought or sold the base mint. */
export async function tradeViews(database: Db, rows: TradeRow[]): Promise<Trade[]> {
  const marketsOf = [...new Set(rows.map((t) => t.market))];
  const held = marketsOf.length
    ? await database.select({ market: marketMints.market, mint: marketMints.mint }).from(marketMints).where(inArray(marketMints.market, marketsOf)).orderBy(marketMints.market, marketMints.position)
    : [];
  const strategyOf = new Map(
    marketsOf.length ? (await database.select({ market: markets.address, strategy: markets.strategyProgram }).from(markets).where(inArray(markets.address, marketsOf))).map((r) => [r.market, r.strategy]) : [],
  );
  return rows.map((t): Trade => {
    const { quote, base, side } = tradePair(held.filter((h) => h.market === t.market).map((h) => h.mint), t.inputMint, t.outputMint, strategyOf.get(t.market));
    return {
      signature: t.signature,
      event_index: t.eventIndex,
      slot: Number(t.slot),
      block_index: t.blockIndex,
      block_time: t.blockTime?.toISOString() ?? null,
      market: t.market,
      trader: t.trader,
      input_mint: t.inputMint,
      output_mint: t.outputMint,
      mode: t.mode === 1 ? "exact_out" : "exact_in",
      net_sent: t.netSent,
      received: t.received,
      pipeline_fee: t.pipelineFee,
      fee_mint: t.feeMint,
      integrator: t.integrator,
      integrator_fee: t.integratorFee,
      // Null only on a row the Worker live during a deploy's migration wrote, which took it in the input mint (#465).
      integrator_fee_mint: t.integratorFeeMint ?? t.inputMint,
      quote_mint: quote,
      base_mint: base,
      side,
    };
  });
}

/** Each mint named as a list shows it, Aviary's own name or the token's with its kept image, and its decimals; in address order. */
export async function mintNames(database: Db, addresses: readonly string[]): Promise<MintName[]> {
  const wanted = [...new Set(addresses)].sort();
  if (!wanted.length) return [];
  const rows = await database.select({ address: mints.address, decimals: mints.decimals, symbol: mints.symbol, name: mints.name, tokenUri: mints.tokenUri }).from(mints).where(inArray(mints.address, wanted));
  const images = await keptImages(database, rows.map((r) => r.tokenUri));
  return wanted.map((mint) => {
    const read = rows.find((r) => r.address === mint);
    return { mint, symbol: AVIARY_MINT_NAMES[mint] ?? null, token: tokenNameOf(mint, read, images), decimals: read?.decimals ?? null };
  });
}

/**
 * Every mint of `held` markets and every mint in `traded`, named, with the mint each shorts: a
 * Counterflow market's BEAR, which the pages name "Short X" (#244, #259). A BEAR shorts the X of the
 * one pool that mints it, so it is read from that pool wherever the BEAR is named, whether or not
 * the pool is among `held`; and a traded mint is named even when its market is not registered yet.
 */
export async function marketMintNames(db: Db, held: readonly string[], traded: readonly string[] = []): Promise<(MintName & { short_of: string | null })[]> {
  const wanted = [...new Set(held)];
  const rows = wanted.length ? await db.select({ mint: marketMints.mint }).from(marketMints).where(inArray(marketMints.market, wanted)) : [];
  const named = [...new Set([...rows.map((r) => r.mint), ...traded])];
  if (!named.length) return [];
  const shorts = await shortsOf(db, named);
  // Each mint a BEAR shorts is named too, even where no market given holds it (a BEAR traded on another
  // strategy's market), so a page can call the BEAR "Short X" rather than by its address (#262).
  return (await mintNames(db, [...named, ...shorts.values()])).map((n) => ({ ...n, short_of: shorts.get(n.mint) ?? null }));
}

/** The mint each of `mints` shorts, by the roles of the pool that holds it among the strategies whose mints short others. */
async function shortsOf(db: Db, mints: readonly string[]): Promise<Map<string, string>> {
  const pools = await db
    .selectDistinct({ market: marketMints.market })
    .from(marketMints)
    .innerJoin(markets, eq(markets.address, marketMints.market))
    .where(and(inArray(marketMints.mint, [...mints]), inArray(markets.strategyProgram, [...SHORTING_STRATEGIES])));
  const shorts = new Map<string, string>();
  if (!pools.length) return shorts;
  const rows = await db
    .select({ market: marketMints.market, mint: marketMints.mint, strategy: markets.strategyProgram })
    .from(marketMints)
    .innerJoin(markets, eq(markets.address, marketMints.market))
    .where(inArray(marketMints.market, pools.map((p) => p.market)))
    .orderBy(marketMints.market, marketMints.position);
  for (const { market } of pools) {
    const own = rows.filter((r) => r.market === market);
    own.forEach((r, i) => {
      const shorted = shortOf(r.strategy, own.map((o) => o.mint), i);
      if (shorted && mints.includes(r.mint)) shorts.set(r.mint, shorted);
    });
  }
  return shorts;
}
