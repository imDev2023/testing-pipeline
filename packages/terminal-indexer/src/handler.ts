// Turns one confirmed router transaction into the feed's rows: strategies, markets and their mints,
// trades, and the transaction itself. Every write is idempotent, because the same transaction can
// arrive from more than one source (reconciliation, the trade fast path, the live socket) and from a
// re-index, and must write its rows once.
import type { SwapEvent } from "@pipeline-sol/sdk";
import { sql } from "drizzle-orm";
import { appendOutbox, indexedTransactions, lockOutbox, marketMints, markets, strategies, trades, type Db } from "terminal-db";
import { foldTrade, tradeTime } from "./candles";
import { emptyResult } from "./result";
import { DECODER_VERSION, decodeRouterEvents, type EventDecoder, type RawTransaction } from "./decode";

/** A trade by its key: its transaction and its place among the transaction's events. */
export type TradeKey = { signature: string; eventIndex: number };

/** A trade as the database keeps it. */
export type TradeRow = typeof trades.$inferSelect;

/**
 * A swap's trade row, from its `Swap` event and its place: as the indexer writes it, and as the trade
 * fast path shows it before then.
 */
export function tradeRow(s: SwapEvent, place: Pick<TradeRow, "signature" | "eventIndex" | "slot" | "blockIndex" | "blockTime">): TradeRow {
  return {
    ...place,
    market: s.market,
    strategy: s.strategy,
    trader: s.trader,
    inputMint: s.inputMint,
    outputMint: s.outputMint,
    mode: s.mode,
    netSent: String(s.netSent),
    received: String(s.received),
    pipelineFee: String(s.pipelineFee),
    feeMint: s.feeMint,
    integrator: s.integrator,
    integratorFee: String(s.integratorFee),
    integratorFeeMint: s.integratorFeeMint,
    unixTimestamp: s.unixTimestamp,
  };
}

/**
 * What indexing wrote, counted by kind; the markets whose accounts are to be read again because an
 * event touched them; the trades written now, for the live rooms; and the strategies whose
 * registration or metadata URI an event wrote, whose metadata is to be fetched.
 */
export type IndexResult = { counts: Record<string, number>; markets: string[]; trades: TradeKey[]; strategies: string[] };

/** Indexes one transaction. Idempotent: a transaction already indexed writes nothing. */
export type TransactionHandler = (db: Db, tx: RawTransaction) => Promise<IndexResult>;

const blockDate = (raw: RawTransaction) => (raw.blockTime === null ? null : new Date(raw.blockTime * 1000));

/**
 * The router's handler. `decode` and `decoderVersion` are the event decoder and its version; the
 * defaults are Pipeline's SDK and `DECODER_VERSION`, and tests pass an older decoder to see an
 * unknown event kept and indexed later. `candleSeconds` are the candle lengths each new swap is
 * folded into (the API's config module, `CANDLES`); it has no default, so a handler never leaves
 * candles out without saying so (#214), and one that keeps none passes `[]`.
 */
export function pipelineHandler({
  decode,
  decoderVersion = DECODER_VERSION,
  candleSeconds,
}: { decode?: EventDecoder; decoderVersion?: number; candleSeconds: readonly number[] }): TransactionHandler {
  return async (db, raw) => {
    const result = emptyResult();
    // A failed transaction changed nothing on chain, so it has no rows.
    if (raw.meta === null || raw.meta.err !== null) return result;
    const signature = raw.transaction.signatures[0]!;
    const slot = BigInt(raw.slot);
    const blockIndex = raw.transactionIndex ?? null;
    const blockTime = blockDate(raw);
    const { events, unknown } = decodeRouterEvents(raw, decode);
    const count = (kind: string) => (result.counts[kind] = (result.counts[kind] ?? 0) + 1);
    const touched = new Set<string>();
    const named = new Set<string>();

    await db.transaction(async (tx) => {
      // It may write a new strategy or market to the outbox, so it holds the outbox's lock from its first write.
      if (events.some(({ event }) => event.type === "StrategyRegistered" || event.type === "MarketCreated")) await lockOutbox(tx as unknown as Db);
      const [fresh] = await tx
        .insert(indexedTransactions)
        .values({ signature, slot, blockIndex, blockTime, decoderVersion, unknownEvents: unknown.length, raw: unknown.length ? raw : null })
        .onConflictDoNothing()
        .returning({ signature: indexedTransactions.signature });
      if (!fresh) return;
      if (unknown.length) result.counts.unknownEvents = unknown.length;

      for (const { eventIndex, event } of events) {
        switch (event.type) {
          case "StrategyRegistered": {
            const { strategy, feePaid, metadataUri } = event.data;
            await tx
              .insert(strategies)
              .values({ program: strategy, metadataUri, feePaid: String(feePaid), registeredAt: blockTime ?? new Date(0), registeredSlot: slot, registeredSignature: signature })
              // Found first by the registry snapshot: the event adds what only it knows.
              .onConflictDoUpdate({ target: strategies.program, set: { feePaid: String(feePaid), registeredSlot: slot, registeredSignature: signature } });
            await appendOutbox(tx as unknown as Db, { kind: "strategy_registered", subject: strategy, slot, payload: { metadataUri } });
            named.add(strategy);
            count("strategies");
            break;
          }
          case "MetadataUpdated": {
            const { strategy, metadataUri } = event.data;
            await tx
              .update(strategies)
              .set({ metadataUri, metadataSlot: slot })
              .where(sql`${strategies.program} = ${strategy} and (${strategies.metadataSlot} is null or ${strategies.metadataSlot} <= ${slot})`);
            named.add(strategy);
            count("metadataUpdates");
            break;
          }
          case "MarketCreated": {
            const { market, strategy, marketState, mints, createdBy } = event.data;
            await tx
              .insert(markets)
              .values({ address: market, strategyProgram: strategy, marketState, createdBy, createdAt: blockTime ?? new Date(0), createdSlot: slot, createdSignature: signature })
              .onConflictDoUpdate({ target: markets.address, set: { createdSlot: slot, createdSignature: signature } });
            await tx
              .insert(marketMints)
              .values(mints.map((mint, position) => ({ market, position, mint })))
              .onConflictDoNothing();
            await appendOutbox(tx as unknown as Db, { kind: "market_created", subject: market, slot, payload: { strategy } });
            touched.add(market);
            count("markets");
            break;
          }
          case "Swap": {
            const s = event.data;
            const [written] = await tx
              .insert(trades)
              .values(tradeRow(s, { signature, eventIndex, slot, blockIndex, blockTime }))
              .onConflictDoNothing()
              .returning({ signature: trades.signature });
            // Only a trade written now is folded, so a swap indexed again never adds to a candle twice.
            if (written) {
              result.trades.push({ signature, eventIndex });
              await foldTrade(
                tx as unknown as Db,
                { market: s.market, inputMint: s.inputMint, outputMint: s.outputMint, netSent: s.netSent, received: s.received, at: tradeTime(blockTime, s.unixTimestamp), slot, blockIndex, eventIndex },
                candleSeconds,
              );
            }
            touched.add(s.market);
            count("trades");
            break;
          }
          default:
            // FeesSwept, ConfigChanged and LookupTableRecorded are known and need no row of the feed's.
            break;
        }
      }
    });
    result.markets = [...touched];
    result.strategies = [...named];
    return result;
  };
}

