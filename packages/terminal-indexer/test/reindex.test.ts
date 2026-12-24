// A router event the decoder does not know (a router upgrade's, say) is kept with its transaction,
// and indexed once newer code knows it (docs/spec/pipescope-architecture.md, Indexer, "Unknown or
// failed decodes"): here a decoder that has not learnt swaps stands for the older code.
import { readFileSync } from "node:fs";
import { decodeEvent } from "@pipeline-sol/sdk";
import { eq } from "drizzle-orm";
import { createDb, indexedTransactions, trades, type Db } from "terminal-db";
import { createTestDatabase } from "terminal-db/testing";
import { afterAll, beforeAll, expect, it } from "vitest";
import { DECODER_VERSION, indexTransactions, pipelineHandler, reindexUnknown, type EventDecoder, type RawTransaction } from "../src/index";

const swap = JSON.parse(readFileSync(`${import.meta.dirname}/fixtures/swap.json`, "utf8")) as RawTransaction;
/** A devnet swap of router 0.7.1 that paid its integrator out of the output, which decoder version 2 kept aside (#464, #465). */
const outputFeeSwap = JSON.parse(readFileSync(`${import.meta.dirname}/fixtures/swap-0.7-output-fee.json`, "utf8")) as RawTransaction;
const signature = swap.transaction.signatures[0]!;

/** The decoder before it learnt swaps. */
const withoutSwaps: EventDecoder = (data) => {
  const event = decodeEvent(data);
  return event?.type === "Swap" ? null : event;
};

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let client: { db: Db; close: () => Promise<void> };
beforeAll(async () => {
  database = await createTestDatabase();
  client = createDb(database.url);
});
afterAll(async () => {
  await client?.close();
  await database?.drop();
});

it("keeps a transaction whose event the decoder does not know, and indexes it with reindexTransactions once the decoder learns it", async () => {
  const older = pipelineHandler({ decode: withoutSwaps, decoderVersion: DECODER_VERSION - 1, candleSeconds: [] });
  expect((await indexTransactions(client.db, older, [swap])).counts).toEqual({ unknownEvents: 1 });
  expect(await client.db.select().from(trades)).toEqual([]);
  const [kept] = await client.db.select().from(indexedTransactions).where(eq(indexedTransactions.signature, signature));
  expect(kept).toMatchObject({ decoderVersion: DECODER_VERSION - 1, unknownEvents: 1 });
  expect(kept!.raw).toEqual(swap);

  // Code that knows swaps reads again what older code could not, and nothing else.
  const result = await reindexUnknown(client.db, pipelineHandler({ candleSeconds: [] }));
  expect(result.counts).toEqual({ trades: 1 });
  expect(await client.db.select({ signature: trades.signature, eventIndex: trades.eventIndex, received: trades.received }).from(trades)).toEqual([
    { signature, eventIndex: 0, received: "25056506296415" },
  ]);
  const [now] = await client.db.select().from(indexedTransactions).where(eq(indexedTransactions.signature, signature));
  expect(now).toMatchObject({ decoderVersion: DECODER_VERSION, unknownEvents: 0, raw: null });

  // Once known, there is nothing left to read again.
  expect((await reindexUnknown(client.db, pipelineHandler({ candleSeconds: [] }))).counts).toEqual({});
});

it("keeps a transaction's record when reading it again fails", async () => {
  const older = pipelineHandler({ decode: withoutSwaps, decoderVersion: DECODER_VERSION - 1, candleSeconds: [] });
  await client.db.delete(trades);
  await client.db.delete(indexedTransactions);
  await indexTransactions(client.db, older, [swap]);
  const failing: typeof older = async () => {
    throw new Error("the handler failed");
  };
  await expect(reindexUnknown(client.db, failing)).rejects.toThrow("the handler failed");
  const [kept] = await client.db.select().from(indexedTransactions).where(eq(indexedTransactions.signature, signature));
  expect(kept).toMatchObject({ decoderVersion: DECODER_VERSION - 1, unknownEvents: 1, raw: swap });
});

it("indexes the swaps decoder version 2 kept aside, whose integrator was paid out of the output, recording the fee's mint (#465)", async () => {
  await client.db.delete(trades);
  await client.db.delete(indexedTransactions);
  // Decoder version 2 (#464, PIPESCOPE-345) kept as unknown a swap whose integrator was paid in another mint than the input.
  const keptAside: EventDecoder = (data) => {
    const event = decodeEvent(data);
    return event?.type === "Swap" && event.data.integratorFee > 0n && event.data.integratorFeeMint !== event.data.inputMint ? null : event;
  };
  const version2 = pipelineHandler({ decode: keptAside, decoderVersion: 2, candleSeconds: [] });
  expect((await indexTransactions(client.db, version2, [outputFeeSwap])).counts).toEqual({ unknownEvents: 1 });
  expect(DECODER_VERSION).toBeGreaterThan(2);

  const result = await reindexUnknown(client.db, pipelineHandler({ candleSeconds: [] }));
  expect(result.counts).toEqual({ trades: 1 });
  const [row] = await client.db.select().from(trades);
  // The recorded devnet sale (slot 536,511,450): the lending AMM's token for SOL, 27,998,840 lamports to the integrator out of what arrived.
  expect(row).toMatchObject({ signature: outputFeeSwap.transaction.signatures[0]!, eventIndex: 0, integratorFee: "27998840" });
  expect(row!.integratorFeeMint).toBe(row!.outputMint);
  expect(row!.integratorFeeMint).not.toBe(row!.inputMint);
  const [now] = await client.db.select().from(indexedTransactions).where(eq(indexedTransactions.signature, outputFeeSwap.transaction.signatures[0]!));
  expect(now).toMatchObject({ decoderVersion: DECODER_VERSION, unknownEvents: 0, raw: null });
});

it("records the input mint as the integrator fee's mint of a swap that paid it on top of the input", async () => {
  await client.db.delete(trades);
  await client.db.delete(indexedTransactions);
  await indexTransactions(client.db, pipelineHandler({ candleSeconds: [] }), [swap]);
  const [row] = await client.db.select().from(trades);
  expect(row!.integratorFeeMint).toBe(row!.inputMint);
});
