// Canary's organic trading facts in the end-to-end tests (#307; docs/spec/pipescope-canary.md, Organic
// trading facts). The recorded fixtures' trades are weeks old, so on CI no market has a trade in the last
// 7 days and the job keeps no counts; the outside builder's market is given the wash pattern of
// terminal-api's own test (test/organic-trading.test.ts) as the `organicTrading` job keeps counts, after the
// indexer's first run has counted, so every width and theme draws the facts with a warn on each. On a
// devnet run the other markets keep the counts the job made from their indexed trades, which
// scripts/organic-check.ts checks against those trades.
import { createDb, organicTrading } from "terminal-db";
import { CANARY_MARKETS } from "./canary";

/** The market whose organic trading counts are seeded. */
export const ORGANIC_MARKET = CANARY_MARKETS.outside_builder;

/** The wash pattern: one wallet first seen today trading 1 SOL in and 0.99 SOL back 30 s later, five times; an old wallet's 0.1 SOL buy. */
const WASH = {
  day: { trades: 10, wallets: 1, volume: "9950000000", top_wallet_volume: "9950000000", top_three_volume: "9950000000", round_trip_volume: "9950000000", round_trip_trades: 10, fresh_wallets: 1, fresh_trades: 10 },
  week: { trades: 11, wallets: 2, volume: "10050000000", top_wallet_volume: "9950000000", top_three_volume: "10050000000", round_trip_volume: "9950000000", round_trip_trades: 10, fresh_wallets: 1, fresh_trades: 10 },
};

export async function seedOrganicTrading(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const { db, close } = createDb(url);
  try {
    const row = { market: ORGANIC_MARKET, quoteMint: "So11111111111111111111111111111111111111112", countedAt: new Date(), counts: WASH };
    await db.insert(organicTrading).values(row).onConflictDoUpdate({ target: organicTrading.market, set: { quoteMint: row.quoteMint, countedAt: row.countedAt, counts: row.counts } });
  } finally {
    await close();
  }
}
