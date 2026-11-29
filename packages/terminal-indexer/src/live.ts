// Adapted from Top-pad b833a7b, packages/indexer/src/live.ts (`logsSubscribeRequest`,
// `parseLogsMessage`, `webSocketUrlOf`) and apps/api/src/indexer.ts (`served`); owned here since.
//
// The live source (docs/spec/pipescope-architecture.md, Indexer, "Live source"): `logsSubscribe` on
// the watched programs says a transaction touched them, and the transaction is fetched whole to be
// decoded, with its place in its block. These are the RPC calls and messages that source is made of;
// the API's `Indexer` Durable Object holds the socket, and only while someone watches.
import type { RawTransaction } from "./decode";
import { RpcError, rpcCall } from "./rpc";

/** The WebSocket endpoint of an HTTP RPC endpoint: the same URL, key and all, over wss. */
export const webSocketUrlOf = (rpcUrl: string) => rpcUrl.replace(/^http/, "ws");

/** A `logsSubscribe` request for transactions that mention `account`, at confirmed commitment. */
export const logsSubscribeRequest = (id: number, account: string) =>
  JSON.stringify({ jsonrpc: "2.0", id, method: "logsSubscribe", params: [{ mentions: [account] }, { commitment: "confirmed" }] });

/**
 * Keepalive requests take ids from here up, far above the subscriptions' (one per watched account,
 * numbered from 1), so their answers are never taken for a subscription's.
 */
const KEEPALIVE_IDS = 1_000_000_000;

/**
 * A keepalive (#252): an RPC closes a logs socket it takes for idle (Helius's devnet one after about
 * five and a half minutes with no message from the client, close code 1001 "Connection closed due to
 * inactivity", measured 2026-11-29), and the close need not reach the socket's holder. Unsubscribing an
 * id no subscription has changes nothing and every RPC answers it (Helius with `false`, others with an
 * error), so an answer also says the socket still carries messages. `n` numbers the keepalives.
 */
export const keepAliveRequest = (n: number) => JSON.stringify({ jsonrpc: "2.0", id: KEEPALIVE_IDS + n, method: "logsUnsubscribe", params: [Number.MAX_SAFE_INTEGER] });

/** What a message on the logs WebSocket says. */
export type LogsMessage =
  | { kind: "answered" }
  | { kind: "subscribed"; id: number; subscription: number }
  | { kind: "refused"; id: number; error: string }
  | { kind: "transaction"; subscription: number; slot: number; signature: string; failed: boolean }
  | { kind: "other" };

export function parseLogsMessage(data: string): LogsMessage {
  let message: {
    id?: number;
    result?: unknown;
    error?: { message?: string };
    method?: string;
    params?: { subscription: number; result: { context: { slot: number }; value: { signature: string; err: unknown } } };
  };
  try {
    message = JSON.parse(data);
  } catch {
    return { kind: "other" };
  }
  if (typeof message.id === "number" && message.id >= KEEPALIVE_IDS) return { kind: "answered" };
  if (typeof message.id === "number" && typeof message.result === "number") return { kind: "subscribed", id: message.id, subscription: message.result };
  if (typeof message.id === "number" && message.error) return { kind: "refused", id: message.id, error: message.error.message ?? "refused" };
  if (message.method === "logsNotification" && message.params) {
    const { subscription, result } = message.params;
    return { kind: "transaction", subscription, slot: result.context.slot, signature: result.value.signature, failed: result.value.err !== null };
  }
  return { kind: "other" };
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/**
 * A reported transaction, asked for every `everyMs` until the RPC serves it, until `until` (a node
 * reports a transaction before it serves it; the API's config module, `RPC_WAITS.transaction`), with
 * its place in its block from `blockIndexOf`. Null when it was not served in time, which leaves it to
 * reconciliation. Only "not served yet" and a rate limit, which a burst of reports can draw, are asked
 * again: an RPC that refuses or fails otherwise (an error, no answer) throws at once (#214), so one RPC
 * in trouble never holds the live path for the whole wait.
 */
export async function servedTransaction(
  rpcUrl: string,
  signature: string,
  { until, everyMs, blockIndexOf }: { until: number; everyMs: number; blockIndexOf: (slot: number, signature: string) => Promise<number> },
): Promise<RawTransaction | null> {
  for (;;) {
    let raw: RawTransaction | null;
    try {
      raw = await rpcCall<RawTransaction | null>(rpcUrl, "getTransaction", [signature, { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 0 }]);
    } catch (e) {
      if (!(e instanceof RpcError && e.rateLimited)) throw e;
      raw = null;
    }
    if (raw) return { ...raw, transactionIndex: await blockIndexOf(raw.slot, signature) };
    if (Date.now() >= until) return null;
    await sleep(everyMs);
  }
}
