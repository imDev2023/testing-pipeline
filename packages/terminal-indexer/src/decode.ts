// Pipeline's router events, read out of a transaction with Pipeline's own decoder
// (`@pipeline-sol/sdk`'s `decodeEvent`, the code behind `extractEventsFromInnerInstructions`), in
// place of the Meteora decoders Top-pad's indexer used.
//
// The router emits every event as a self-CPI: an inner instruction to the router whose data starts
// with Anchor's event tag. Only the router's event authority can sign one, so each such
// instruction in a successful transaction is a genuine event, known to this decoder or not. One it
// does not know (from a router upgrade, say) is kept, counted, and indexed again by newer code.
import { decodeEvent, EVENT_IX_TAG, PIPELINE_PROGRAM_ADDRESS, type PipelineEvent, type SwapEvent } from "@pipeline-sol/sdk";
import { getBase58Encoder, type ReadonlyUint8Array } from "@solana/kit";

/**
 * The version of the event decoder below. Raise it whenever the decoder learns an event it did not
 * know (a newer `@pipeline-sol/sdk` with a new event or layout), so `reindexUnknown` reads again
 * every transaction an older version could not fully decode. 2: router 0.7.1's swap layout, with
 * the integrator's fee mint (#464).
 */
export const DECODER_VERSION = 2;

/** Turns an event instruction's data into an event, or null when it does not know it. */
export type EventDecoder = (data: ReadonlyUint8Array) => PipelineEvent | null;

/**
 * Whether Aviary keeps a swap aside: one whose integrator was paid out of the output mint (router
 * 0.7.1 on). A trade's row counts its integrator fee as paid on top of the input, so such a swap
 * stays an unknown event, kept with its transaction, until the row records the mint (#465,
 * PIPESCOPE-345).
 */
export const keptAside = (swap: Pick<SwapEvent, "inputMint" | "integratorFee" | "integratorFeeMint">): boolean =>
  swap.integratorFee > 0n && swap.integratorFeeMint !== swap.inputMint;

/** The router's events as Aviary can index them: Pipeline's SDK decoder, every layout the router has emitted, less the swaps it keeps aside. */
export const routerEvent: EventDecoder = (data) => {
  const event = decodeEvent(data);
  return event?.type === "Swap" && keptAside(event.data) ? null : event;
};

/** An instruction as `json` encoding gives it: its program and accounts as indexes into the transaction's account list, its data in base58. */
export type CompiledInstruction = { programIdIndex: number; accounts?: number[]; data: string };

/** A transaction as `getTransaction` returns it with `json` encoding, with its place in its block when the source knows it. */
export type RawTransaction = {
  slot: number;
  blockTime: number | null;
  /** The transaction's position in its block; `getTransactionsForAddress` gives it, and `rpcSource` adds it from `getBlock`. */
  transactionIndex?: number;
  transaction: {
    signatures: string[];
    message: {
      accountKeys: string[];
      /** How many of the first account keys signed it. */
      header?: { numRequiredSignatures: number; numReadonlySignedAccounts: number; numReadonlyUnsignedAccounts: number };
      /** The top-level instructions; each account and program is an index into the full account list. */
      instructions?: CompiledInstruction[];
    };
  };
  meta: {
    err: unknown;
    innerInstructions?: { index: number; instructions: (CompiledInstruction & { stackHeight?: number | null })[] }[] | null;
    loadedAddresses?: { writable: string[]; readonly: string[] } | null;
    /** The programs' log lines, which hold their `sol_log_data` events (./events). */
    logMessages?: string[] | null;
  } | null;
};

/** One router event of a transaction, at its index among the transaction's event instructions. */
export type DecodedEvent = { eventIndex: number; event: PipelineEvent };

/**
 * An event instruction the decoder did not know, with its data in base58 as the RPC gave it, and the
 * market it names when Pipeline's SDK reads it as a swap: the swap changed that market, which is
 * read again even while its trade waits for newer code (a swap kept aside, or an older decoder's).
 */
export type UnknownEvent = { eventIndex: number; data: string; market?: string };

const base58 = getBase58Encoder();

const startsWith = (data: ReadonlyUint8Array, prefix: ReadonlyUint8Array) => data.length >= prefix.length && prefix.every((b, i) => data[i] === b);

/** The transaction's full account list: its static keys, then the writable and read-only addresses its lookup tables loaded. */
export function accountKeysOf(raw: RawTransaction): string[] {
  const loaded = raw.meta?.loadedAddresses;
  return [...raw.transaction.message.accountKeys, ...(loaded?.writable ?? []), ...(loaded?.readonly ?? [])];
}

/**
 * Every router event instruction of a transaction, in order. Each is numbered by its place among
 * them, known or not, so a trade keeps its event index when a newer decoder learns the event before it.
 */
export function decodeRouterEvents(raw: RawTransaction, decode: EventDecoder = routerEvent): { events: DecodedEvent[]; unknown: UnknownEvent[] } {
  const events: DecodedEvent[] = [];
  const unknown: UnknownEvent[] = [];
  const keys = accountKeysOf(raw);
  let eventIndex = 0;
  for (const group of raw.meta?.innerInstructions ?? []) {
    for (const instruction of group.instructions) {
      if (keys[instruction.programIdIndex] !== PIPELINE_PROGRAM_ADDRESS) continue;
      const data = base58.encode(instruction.data);
      if (!startsWith(data, EVENT_IX_TAG)) continue;
      const event = decode(data);
      if (event) events.push({ eventIndex, event });
      else {
        const swap = decodeEvent(data);
        unknown.push({ eventIndex, data: instruction.data, ...(swap?.type === "Swap" ? { market: swap.data.market } : {}) });
      }
      eventIndex++;
    }
  }
  return { events, unknown };
}
