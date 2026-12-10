// How a write waits on the RPC (CANARY-58; #318's review): every call gives up after its timeout, the
// wait for a confirmation ends when the blockhash expires (the transaction can no longer land) or at its
// cap (it may still land), and a failed transaction says so. A JSON-RPC server stands in for devnet.
import { address, generateKeyPairSigner } from "@solana/kit";
import { createServer, type Server } from "node:http";
import { afterEach, beforeEach, expect, it } from "vitest";
import { attestationIdentity, writeAttestation, type MarketAttestation } from "../src";

type Answers = { status: () => unknown; height: () => number; hang?: string };
let server: Server;
let url: string;
let answers: Answers;
const asked: string[] = [];

beforeEach(async () => {
  asked.length = 0;
  answers = { status: () => null, height: () => 50 };
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk));
    req.on("end", () => {
      const { id, method } = JSON.parse(body) as { id: number; method: string };
      asked.push(method);
      if (answers.hang === method) return; // never answers
      const result: Record<string, unknown> = {
        getAccountInfo: { context: { slot: 1 }, value: null },
        getLatestBlockhash: { context: { slot: 1 }, value: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 100 } },
        sendTransaction: "1".repeat(64),
        getSignatureStatuses: { context: { slot: 1 }, value: [answers.status()] },
        getBlockHeight: answers.height(),
      };
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ jsonrpc: "2.0", id, result: result[method] }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const at = server.address();
  url = `http://127.0.0.1:${typeof at === "object" && at ? at.port : 0}`;
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

// Generous for a local stand-in server: a call that took longer than its timeout under a loaded
// machine's scheduling (300 ms once, beside a Docker build) read as the RPC stalling, and the
// never-landed case failed for want of its last answers.
const TIMEOUTS = { rpcMs: 2_000, confirmMs: 3_000, pollMs: 10 };
const A = address("9rYtQM57An5FRiVMkE5aZVRMtq5i1uwN3iiAEjRoywCt");

async function write() {
  const now = Date.now();
  const attestation: MarketAttestation = {
    market: A,
    strategy: A,
    strategyDeploySlot: 1n,
    strategySha256: "ab".repeat(32),
    routerDeploySlot: null,
    routerSha256: null,
    slot: 1n,
    runAt: BigInt(Math.floor(now / 1000)),
    harness: "canary/0.5.2",
    results: [{ check: "readable", outcome: "pass" }],
    couldNotSellBack: false,
  };
  return writeAttestation({ rpcUrl: url, identity: await attestationIdentity(A), signer: await generateKeyPairSigner(), attestation, timeouts: TIMEOUTS });
}

it("resolves once the transaction is confirmed, with the slot it was confirmed in", async () => {
  let polls = 0;
  answers.status = () => (++polls < 3 ? null : { slot: 777, confirmations: 1, err: null, confirmationStatus: "confirmed" });
  const written = await write();
  expect(written.slot).toBe(777n);
  expect(asked.slice(0, 3)).toEqual(["getAccountInfo", "getLatestBlockhash", "sendTransaction"]);
});

it("reports a transaction that never landed once its blockhash has expired, after a last look", async () => {
  let height = 98;
  answers.height = () => height++;
  await expect(write()).rejects.toThrow(/never landed: its blockhash expired/);
  // The last look at the status comes after the height passed the blockhash's last valid one.
  expect(asked.slice(-2)).toEqual(["getBlockHeight", "getSignatureStatuses"]);
});

it("gives up on a call the RPC never answers, so a stalled RPC never holds the run", async () => {
  answers.hang = "getSignatureStatuses";
  const started = Date.now();
  await expect(write()).rejects.toThrow();
  expect(Date.now() - started).toBeLessThan(TIMEOUTS.rpcMs + 1_000);
});

it("says a transaction failed with its error", async () => {
  answers.status = () => ({ slot: 5, confirmations: 1, err: { InstructionError: [0, { Custom: 6 }] }, confirmationStatus: "confirmed" });
  await expect(write()).rejects.toThrow(/failed: .*InstructionError/);
});

it("says a transaction not confirmed by the cap may still land while its blockhash is valid", async () => {
  await expect(write()).rejects.toThrow(/was not confirmed within 3 s, and its blockhash had not expired, so it may still land/);
});
