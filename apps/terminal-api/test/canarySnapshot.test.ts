// The snapshot CanaryRun posts into the container (docs/spec/pipescope-architecture.md, "Canary
// runner", Snapshot; CANARY-25, CANARY-30): read through the RPC, since the container has no
// network, and filled in with what the binary names as missing.
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { address, getAddressEncoder } from "@solana/kit";
import { fakeRpc, type FakeRpc } from "terminal-indexer/testing";
import { addMissing, firstSnapshot, rpcAccountReader, snapshotBody } from "../src/canarySnapshot";
import { CANARY } from "../src/config";
import { putMarket } from "./canaryChain";

let rpc: FakeRpc;
beforeEach(async () => (rpc = await fakeRpc()));
afterEach(async () => rpc.close());

describe("a market's snapshot", () => {
  it("holds, in its first round, the copy's accounts: programs with their ProgramData, the router's config, the market, its state, mints, vaults, fee accounts and transfer hooks", async () => {
    const chain = await putMarket(rpc);
    const reader = rpcAccountReader(rpc.url);
    const { snapshot, strategyExecutableSha256 } = await firstSnapshot(reader, chain.market);

    expect(snapshot.market).toBe(chain.market);
    expect(snapshot.round).toBe(1);
    expect(snapshot.seed).toBeUndefined();
    expect(snapshot.cluster).toEqual({ slot: rpc.slot, epoch: rpc.epoch, unix_timestamp: rpc.blockTime, genesis_hash: rpc.genesisHash });
    expect(new Set(Object.keys(snapshot.accounts))).toEqual(new Set(chain.firstRound.keys()));
    for (const [at, exists] of chain.firstRound) {
      const account = snapshot.accounts[at];
      if (!exists) expect(account, at).toBeNull();
      else {
        const onChain = rpc.accounts.get(at)!;
        expect(account, at).toEqual({ lamports: 1, owner: onChain.owner, executable: onChain.executable ?? false, rent_epoch: 0n, data: Buffer.from(onChain.data).toString("base64") });
      }
    }
    expect(strategyExecutableSha256).toBe(createHash("sha256").update(chain.executable).digest("hex"));
    // The clock's four calls and one read per layer of the copy, however many accounts each holds.
    expect(reader.requests()).toBeLessThanOrEqual(8);
  });

  it("adds what the binary names as missing, null where the cluster has nothing, and keeps the seed it answered with", async () => {
    const chain = await putMarket(rpc);
    const reader = rpcAccountReader(rpc.url);
    const { snapshot } = await firstSnapshot(reader, chain.market);
    const gone = "Gone111111111111111111111111111111111111111";
    const next = await addMissing(reader, snapshot, { round: 1, addresses: [chain.resolved, gone], seed: "ab".repeat(32) });
    expect(next.round).toBe(2);
    expect(next.seed).toBe("ab".repeat(32));
    expect(next.accounts[chain.resolved]?.owner).toBe(chain.strategy);
    expect(next.accounts[gone]).toBeNull();
    expect(Object.keys(next.accounts)).toHaveLength(Object.keys(snapshot.accounts).length + 2);
  });

  it("sizes what the binary names only to size in one sliced read (#421): a small account whole, a large one by its size alone, null where the cluster has nothing, an upgradeable program's ProgramData sized with it", async () => {
    const chain = await putMarket(rpc);
    const reader = rpcAccountReader(rpc.url);
    const { snapshot } = await firstSnapshot(reader, chain.market);
    const owner = "Own1111111111111111111111111111111111111111";
    const small = "Sma1111111111111111111111111111111111111111";
    const large = "Lar1111111111111111111111111111111111111111";
    const gone = "Gone111111111111111111111111111111111111111";
    const program = "Prog111111111111111111111111111111111111111";
    const programData = "ProgData11111111111111111111111111111111111";
    rpc.accounts.set(small, { owner, data: new Uint8Array(CANARY.sizedWholeMaxBytes).fill(7) });
    rpc.accounts.set(large, { owner, data: new Uint8Array(CANARY.sizedWholeMaxBytes + 1) });
    const programAccount = new Uint8Array(36);
    new DataView(programAccount.buffer).setUint32(0, 2, true);
    programAccount.set(Buffer.from(getAddressEncoder().encode(address(programData))), 4);
    rpc.accounts.set(program, { owner: "BPFLoaderUpgradeab1e11111111111111111111111", executable: true, data: programAccount });
    rpc.accounts.set(programData, { owner: "BPFLoaderUpgradeab1e11111111111111111111111", data: new Uint8Array(2 * CANARY.sizedWholeMaxBytes) });
    const before = rpc.requests.length;

    const next = await addMissing(reader, snapshot, { round: 1, addresses: [chain.resolved], sizes: [small, large, gone, program], seed: "ab".repeat(32) });

    expect(next.accounts[chain.resolved]?.owner).toBe(chain.strategy);
    expect(next.accounts[small]?.data).toBe(Buffer.from(new Uint8Array(CANARY.sizedWholeMaxBytes).fill(7)).toString("base64"));
    expect(next.accounts[program]?.executable).toBe(true);
    expect(large in next.accounts).toBe(false);
    expect(gone in next.accounts).toBe(false);
    expect(programData in next.accounts).toBe(false);
    expect(next.sizes).toEqual({ [large]: { len: CANARY.sizedWholeMaxBytes + 1, owner, executable: false }, [gone]: null, [programData]: { len: 2 * CANARY.sizedWholeMaxBytes, owner: "BPFLoaderUpgradeab1e11111111111111111111111", executable: false } });
    // No read of a sized account asks for more than the slice.
    for (const { method, params } of rpc.requests.slice(before)) {
      if (method !== "getMultipleAccounts") continue;
      const [addresses, opts] = params as [string[], { dataSlice?: { offset: number; length: number } }];
      if (addresses.some((a) => [small, large, gone, program, programData].includes(a))) expect(opts.dataSlice).toEqual({ offset: 0, length: CANARY.sizedWholeMaxBytes });
    }
    expect(JSON.parse(snapshotBody(next)).sizes[large].len).toBe(CANARY.sizedWholeMaxBytes + 1);
  });

  it("carries a rent-exempt account's rent epoch, u64's largest value, whole into the body it posts", async () => {
    const chain = await putMarket(rpc);
    rpc.rentEpoch = 18_446_744_073_709_551_615n;
    const { snapshot } = await firstSnapshot(rpcAccountReader(rpc.url), chain.market);
    const held = Object.values(snapshot.accounts).filter((a) => a !== null).length;
    expect(snapshotBody(snapshot).split('"rent_epoch":18446744073709551615,')).toHaveLength(held + 1);
  });

  it("falls back to the local clock when the RPC has no block time for the slot yet, as pipeline-check does", async () => {
    const chain = await putMarket(rpc);
    rpc.blockTime = null;
    const before = Math.floor(Date.now() / 1000);
    const { snapshot } = await firstSnapshot(rpcAccountReader(rpc.url), chain.market);
    expect(snapshot.cluster.unix_timestamp).toBeGreaterThanOrEqual(before);
  });

  it("refuses an address that is no Pipeline market, naming it", async () => {
    await putMarket(rpc);
    await expect(firstSnapshot(rpcAccountReader(rpc.url), "Nope111111111111111111111111111111111111111")).rejects.toThrow(/Nope1111.* is not a Pipeline market/);
  });
});
