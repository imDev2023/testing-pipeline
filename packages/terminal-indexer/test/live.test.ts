// Adapted from Top-pad b833a7b, packages/indexer/src/live.test.ts; owned here since.
// The live source's messages (docs/spec/pipescope-architecture.md, Indexer, "Live source"): a
// `logsSubscribe` per watched program over the RPC's own URL, and what each message says; and a
// reported transaction asked for until the RPC serves it.
import { afterEach, describe, expect, it } from "vitest";
import { blockPositions, keepAliveRequest, logsSubscribeRequest, parseLogsMessage, servedTransaction, webSocketUrlOf } from "../src/index";

const WAITS = { waitMs: 2_000, firstRetryMs: 100, maxRetryMs: 400 };
import { fakeRpc, type FakeRpc } from "./fakeRpc";
import { swapTransaction, WSOL, SWAP_TOKEN } from "./swaps";

let rpc: FakeRpc | null = null;
afterEach(async () => {
  await rpc?.close();
  rpc = null;
});

/** Runs `then` once the fake RPC has been asked `method` at least once. */
function afterFirstAsk(fake: FakeRpc, method: string, then: () => void) {
  const poll = setInterval(() => {
    if (!fake.requests.some((r) => r.method === method)) return;
    clearInterval(poll);
    then();
  }, 10);
}

describe("the logs subscription", () => {
  it("runs over the RPC's own URL as a WebSocket", () => {
    expect(webSocketUrlOf("https://devnet.helius-rpc.com/?api-key=k")).toBe("wss://devnet.helius-rpc.com/?api-key=k");
    expect(JSON.parse(logsSubscribeRequest(3, "Acc"))).toEqual({ jsonrpc: "2.0", id: 3, method: "logsSubscribe", params: [{ mentions: ["Acc"] }, { commitment: "confirmed" }] });
  });

  it("tells a subscription's answer from a transaction it reports", () => {
    expect(parseLogsMessage('{"id":1,"jsonrpc":"2.0","result":7}')).toEqual({ kind: "subscribed", id: 1, subscription: 7 });
    expect(parseLogsMessage('{"id":2,"jsonrpc":"2.0","error":{"code":-32602,"message":"Invalid params"}}')).toEqual({ kind: "refused", id: 2, error: "Invalid params" });
    const notification = {
      jsonrpc: "2.0",
      method: "logsNotification",
      params: { subscription: 7, result: { context: { slot: 516_000_000 }, value: { signature: "Sig", err: null as unknown, logs: [] } } },
    };
    expect(parseLogsMessage(JSON.stringify(notification))).toEqual({ kind: "transaction", subscription: 7, slot: 516_000_000, signature: "Sig", failed: false });
    notification.params.result.value.err = { InstructionError: [0, "Custom"] };
    expect(parseLogsMessage(JSON.stringify(notification))).toMatchObject({ failed: true });
    expect(parseLogsMessage("not json")).toEqual({ kind: "other" });
  });
});

describe("the keepalive (#252)", () => {
  it("asks something every RPC answers and that changes nothing: unsubscribing an id no subscription has", () => {
    const request = JSON.parse(keepAliveRequest(4));
    expect(request).toMatchObject({ jsonrpc: "2.0", method: "logsUnsubscribe", params: [Number.MAX_SAFE_INTEGER] });
    expect(request.id).not.toBe(4);
  });

  it("takes any answer to it, a result or an error, for the RPC answering, never for a refused subscription", () => {
    const id = JSON.parse(keepAliveRequest(9)).id as number;
    expect(parseLogsMessage(`{"id":${id},"jsonrpc":"2.0","result":false}`)).toEqual({ kind: "answered" });
    expect(parseLogsMessage(`{"id":${id},"jsonrpc":"2.0","error":{"code":-32602,"message":"Invalid subscription id."}}`)).toEqual({ kind: "answered" });
    expect(parseLogsMessage('{"id":1,"jsonrpc":"2.0","result":7}')).toEqual({ kind: "subscribed", id: 1, subscription: 7 });
  });
});

describe("a reported transaction", () => {
  const raw = swapTransaction({ id: 1, slot: 300, blockIndex: 2, at: 1_795_366_800, input: WSOL, output: SWAP_TOKEN, netSent: 5n, received: 7n });

  it("is asked for until the RPC serves it, and comes with its place in its block", async () => {
    rpc = await fakeRpc([raw]);
    rpc.unserved.add(raw.transaction.signatures[0]!);
    // Served only once it has been asked for at least once, whatever the machine's load: a timer could fire before the first ask.
    afterFirstAsk(rpc, "getTransaction", () => rpc!.unserved.clear());
    const served = await servedTransaction(rpc.url, raw.transaction.signatures[0]!, { until: Date.now() + 5_000, everyMs: 100, blockIndexOf: blockPositions(rpc.url, WAITS) });
    expect(served).toEqual(raw);
    expect(rpc.requests.filter((r) => r.method === "getTransaction").length).toBeGreaterThan(1);
  });

  it("is left to reconciliation when the RPC has not served it in time", async () => {
    rpc = await fakeRpc([raw]);
    rpc.unserved.add(raw.transaction.signatures[0]!);
    expect(await servedTransaction(rpc.url, raw.transaction.signatures[0]!, { until: Date.now() + 300, everyMs: 100, blockIndexOf: blockPositions(rpc.url, WAITS) })).toBeNull();
  });

  it("is given up at once when the RPC refuses, rather than asked for until the wait runs out (#214)", async () => {
    rpc = await fakeRpc([raw]);
    rpc.refuse.add("getTransaction");
    await expect(servedTransaction(rpc.url, raw.transaction.signatures[0]!, { until: Date.now() + 5_000, everyMs: 100, blockIndexOf: blockPositions(rpc.url, WAITS) })).rejects.toThrow("RPC getTransaction failed: Method not found");
    expect(rpc.requests.filter((r) => r.method === "getTransaction")).toHaveLength(1);
  });

  it("is asked for again through a rate limit, which passes, within the wait (#214)", async () => {
    rpc = await fakeRpc([raw]);
    rpc.limited.add("getTransaction");
    afterFirstAsk(rpc, "getTransaction", () => rpc!.limited.clear());
    expect(await servedTransaction(rpc.url, raw.transaction.signatures[0]!, { until: Date.now() + 5_000, everyMs: 100, blockIndexOf: blockPositions(rpc.url, WAITS) })).toEqual(raw);
  });
});
