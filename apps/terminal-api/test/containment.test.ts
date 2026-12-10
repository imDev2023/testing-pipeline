// The containment hook in Aviary (docs/spec/containment-hook.md, "In Aviary"; #76): a home market's
// containment, read at one slot through `GET /v1/markets/{market}/containment`. A contained token is
// one whose transfer hook program is ours, whose hook authority is its unlock PDA and whose config
// exists; once unlocked it is shown with when and by which of the goal and the deadline.
import { createHash } from "node:crypto";
import { TOKEN_2022_PROGRAM_ADDRESS } from "@pipeline-sol/sdk";
import { AccountRole, address, type Address } from "@solana/kit";
import { CONTAINMENT_HOOK_PROGRAM_ADDRESS, findConfigPda, findUnlockPda, getConfigDecoder } from "containment-hook-scripts/client/index.ts";
import { TAX_AMM_PROGRAM_ADDRESS } from "tax-amm-scripts/client/index.ts";
import { eq } from "drizzle-orm";
import { createDb, marketMints, markets, mints, strategies, strategyEvents, trades } from "terminal-db";
import { createTestDatabase } from "terminal-db/testing";
import { fakeRpc, type FakeRpc } from "terminal-indexer/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ContainableMint, MarketContainment } from "../src/products/containment/contract";
import { unlockInstruction } from "../src/products/containment/unlock";
import type { ApiError } from "../src/contract";
import { app } from "../src/index";
import { BUY_WALL_AMM_PROGRAM_ADDRESS } from "buy-wall-amm-scripts/client/programs/buyWallAmm.ts";
import { buyWallMarket, clock, config, token2022Mint, taxMarket, transferHook, ZERO } from "./containmentAccounts";
import { bindings, executionContext } from "./fakes";

const HOOK = CONTAINMENT_HOOK_PROGRAM_ADDRESS;
const TAX = TAX_AMM_PROGRAM_ADDRESS;
const WSOL = address("So11111111111111111111111111111111111111112");
const TOKEN = address("CnTd1QhbTzyCLTVCQXrVBmy1xKkRjqF1Gw5k1y2nEaHw");
const MARKET = address("7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU");
const MARKET_STATE = address("4oPAw2WtnusKZxW8aprTc1Ldk3MyhiQdBeRFmfGhFJ9c");
const OTHER_MARKET = address("9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM");
const LAUNCHER = address("E69PqdUigwXRBdCBR5LfkACb9f342QsRK8oRGGdtJnAW");
const CLOCK = "SysvarC1ock11111111111111111111111111111111";
const BUY_WALL = BUY_WALL_AMM_PROGRAM_ADDRESS;
/** The tax AMM's `Seeded` event discriminator, the first eight bytes of sha256("event:Seeded"). */
const TAX_SEEDED = createHash("sha256").update("event:Seeded").digest("hex").slice(0, 16);
const BW_TOKEN = address("3Kzh9qAqVWQhEsfQgsmFkQWrZsT5WAsNNrsjyqBUj3ZS");
const BW_MARKET = address("6Aao6UYRbRQxQJ6vY8Jz8u1xwgTZ5hQhGnKk3oLqPmnB");
const BW_STATE = address("2xLbHj5PkGg8DmUDiwfLh6BbeYMLMKnREWdySt6eCDLX");
const SLOT = 526_100_000;
const NOW = 1_800_000_000n;

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let rpc: FakeRpc;
let env: ReturnType<typeof bindings>;
let configAddress: Address;
let unlockAddress: Address;
let bwConfigAddress: Address;
let bwUnlockAddress: Address;

async function get(path: string) {
  const { ctx, settle } = executionContext();
  const response = await app.request(path, {}, env, ctx);
  await settle();
  return response;
}

async function containment(market: string = MARKET) {
  const response = await get(`/v1/markets/${market}/containment`);
  expect(response.status).toBe(200);
  return MarketContainment.parse(await response.json());
}

/** The chain as a contained token's home market leaves it, with the overrides given. */
function chain({ hook = transferHook(unlockAddress, HOOK), cfg = {}, state = {} }: { hook?: ReturnType<typeof transferHook>; cfg?: Partial<Parameters<typeof config>[0]> | null; state?: Partial<Parameters<typeof taxMarket>[0]> } = {}) {
  rpc.accounts.clear();
  rpc.accounts.set(TOKEN, { owner: TOKEN_2022_PROGRAM_ADDRESS, data: token2022Mint(1_000_000_000_000_000n, [hook]) });
  rpc.accounts.set(MARKET_STATE, { owner: TAX, data: taxMarket({ mints: [TOKEN, WSOL], taxCollected: 40_000_000n, ...state }) });
  if (cfg !== null) rpc.accounts.set(configAddress, { owner: HOOK, data: config({ mint: TOKEN, market: MARKET, marketState: MARKET_STATE, quoteMint: WSOL, ...cfg }) });
  rpc.accounts.set(CLOCK, { owner: "Sysvar1111111111111111111111111111111111111", data: clock(BigInt(SLOT), NOW) });
}

beforeAll(async () => {
  database = await createTestDatabase();
  rpc = await fakeRpc();
  rpc.slot = SLOT;
  env = bindings({ databaseUrl: database.url, rpcUrl: rpc.url });
  [configAddress] = await findConfigPda({ mint: TOKEN });
  [unlockAddress] = await findUnlockPda({ mint: TOKEN });
  [bwConfigAddress] = await findConfigPda({ mint: BW_TOKEN });
  [bwUnlockAddress] = await findUnlockPda({ mint: BW_TOKEN });
  const at = new Date("2026-11-27T00:00:00Z");
  const { db, close } = createDb(database.url);
  try {
    await db.insert(strategies).values({ program: TAX, metadataUri: "https://example.com/tax.json", registeredAt: at });
    await db.insert(markets).values([
      { address: MARKET, strategyProgram: TAX, marketState: MARKET_STATE, createdBy: LAUNCHER, createdAt: at },
      { address: OTHER_MARKET, strategyProgram: "BmXEmoN2GuQJ4hLDwSxkrh3BuSzTBaCmEdfSbRNw5Yzk", marketState: ZERO, createdBy: LAUNCHER, createdAt: at },
      { address: BW_MARKET, strategyProgram: BUY_WALL, marketState: BW_STATE, createdBy: LAUNCHER, createdAt: at },
    ]);
    await db.insert(marketMints).values([
      { market: MARKET, position: 0, mint: TOKEN },
      { market: MARKET, position: 1, mint: WSOL },
      { market: BW_MARKET, position: 0, mint: BW_TOKEN },
      { market: BW_MARKET, position: 1, mint: WSOL },
    ]);
    await db.insert(mints).values({ address: TOKEN, readable: true, tokenProgram: TOKEN_2022_PROGRAM_ADDRESS, decimals: 9, flags: ["transfer-hook", "transfer-hook-authority"] });
  } finally {
    await close();
  }
});

afterAll(async () => {
  await rpc?.close();
  await database?.drop();
});

beforeEach(() => chain());

describe("GET /v1/markets/{market}/containment", () => {
  it("shows a contained token on its home market: the goal against the tax collected, and the deadline", async () => {
    const read = await containment();
    expect(read.slot).toBe(SLOT);
    expect(read.chain_time).toBe(Number(NOW));
    expect(read.contained).toHaveLength(1);
    expect(read.contained[0]).toMatchObject({ mint: TOKEN, status: "contained", quote_mint: WSOL, goal: "100000000", collected: "40000000", deadline: 1_800_086_400, unlocked_at: null, unlocked_by: null, due: null });
  });

  it("does not show as contained a mint whose hook is ours but whose hook authority is not its unlock PDA", async () => {
    chain({ hook: transferHook(LAUNCHER, HOOK) });
    expect((await containment()).contained).toEqual([]);
  });

  it("does not show as contained a mint whose hook is ours but that has no config", async () => {
    chain({ cfg: null });
    expect((await containment()).contained).toEqual([]);
  });

  it("does not show as contained a mint whose hook is another program, though its authority is the PDA and a config exists", async () => {
    chain({ hook: transferHook(unlockAddress, TAX) });
    expect((await containment()).contained).toEqual([]);
  });

  it("shows nothing on a market that is not the token's home market", async () => {
    chain({ cfg: { market: OTHER_MARKET } });
    expect((await containment()).contained).toEqual([]);
  });

  it("shows nothing on a market of a strategy that cannot be a home market, and asks the chain only for the clock", async () => {
    const before = rpc.requests.length;
    expect((await containment(OTHER_MARKET)).contained).toEqual([]);
    const asked = rpc.requests.slice(before).flatMap((r) => (r.method === "getMultipleAccounts" ? (r.params[0] as string[]) : []));
    expect(asked).toEqual([CLOCK]);
  });

  it("is due by the goal once the tax collected reaches it, before the deadline", async () => {
    chain({ state: { taxCollected: 100_000_000n } });
    expect((await containment()).contained[0]).toMatchObject({ status: "contained", due: "goal" });
  });

  it("is due by the deadline once the cluster's clock reaches it, with the goal short", async () => {
    chain({ cfg: { unlockDeadline: NOW } });
    expect((await containment()).contained[0]).toMatchObject({ status: "contained", due: "deadline" });
  });

  it("is due by the goal when both hold, as the hook decides", async () => {
    chain({ cfg: { unlockDeadline: NOW - 1n }, state: { taxCollected: 100_000_000n } });
    expect((await containment()).contained[0]!.due).toBe("goal");
  });

  it("is due by the deadline when the market state can no longer be read as the tax AMM's, its tax collected unknown", async () => {
    chain({ cfg: { unlockDeadline: NOW - 1n } });
    rpc.accounts.set(MARKET_STATE, { owner: TAX, data: taxMarket({ mints: [TOKEN, WSOL], version: 2 }) });
    expect((await containment()).contained[0]).toMatchObject({ collected: null, due: "deadline" });
  });

  describe("what a sole recipient, outside supply and weak terms mean for it", () => {
    const OTHER = address("8qTRTAXmbpVCFmKRNH5nkF2XGb1HpSDhjeqkyaqMvQC2");

    it("says who receives the tax, the launcher's part of it, whether the tax authority is live and any pending change of rates", async () => {
      chain({ state: { recipients: [LAUNCHER, OTHER, ZERO, ZERO], shares: [7_500, 2_500, 0, 0], taxAuthority: LAUNCHER, pendingBuyTaxBps: 100, pendingSellTaxBps: 200, pendingFromSlot: BigInt(SLOT + 50) } });
      expect((await containment()).contained[0]!.tax).toEqual({
        recipients: [
          { wallet: LAUNCHER, of_tax_bps: 6_750, launcher: true },
          { wallet: OTHER, of_tax_bps: 2_250, launcher: false },
        ],
        burn_of_tax_bps: 0,
        suite_of_tax_bps: 1_000,
        launcher_of_tax_bps: 6_750,
        authority: { kind: "address", address: LAUNCHER, launcher: true },
        pending: { buy_bps: 100, sell_bps: 200, from_slot: SLOT + 50 },
      });
    });

    it("says when the tax authority renounced, and leaves out a change of rates already due", async () => {
      chain({ state: { recipients: [OTHER, ZERO, ZERO, ZERO], shares: [10_000, 0, 0, 0], taxAuthority: LAUNCHER, taxAuthorityRenounced: true, pendingBuyTaxBps: 100, pendingSellTaxBps: 200, pendingFromSlot: BigInt(SLOT) } });
      expect((await containment()).contained[0]!.tax).toMatchObject({ launcher_of_tax_bps: 0, authority: { kind: "renounced" }, pending: null });
    });

    it("says how much of the supply is outside the pool, and the real quote it could be sold into", async () => {
      chain({ state: { reserves: [800_000_000_000_000n, 2_500_000_000n] } });
      expect((await containment()).contained[0]!.supply).toEqual({ total: "1000000000000000", in_pool: "800000000000000", outside: "200000000000000", quote_in_pool: "2500000000" });
    });

    it("calls a goal under a tenth of the quote reserve, virtual reserve included, weak, and a deadline under a week after the binding", async () => {
      // 0.1 SOL against 30 SOL virtual and 2.5 SOL real; the deadline 12.6 days after the binding.
      chain({ state: { reserves: [800_000_000_000_000n, 2_500_000_000n] } });
      expect((await containment()).contained[0]!.weak).toEqual({ goal: true, deadline: false });
      chain({ cfg: { unlockGoal: 3_250_000_000n, unlockDeadline: 1_799_000_000n + 604_799n }, state: { reserves: [800_000_000_000_000n, 2_500_000_000n] } });
      expect((await containment()).contained[0]!.weak).toEqual({ goal: false, deadline: true });
    });

    it("names the group extensions a mint carries", async () => {
      chain({ hook: transferHook(unlockAddress, HOOK) });
      rpc.accounts.set(TOKEN, { owner: TOKEN_2022_PROGRAM_ADDRESS, data: token2022Mint(1_000_000_000_000_000n, [transferHook(unlockAddress, HOOK), { type: 20, value: new Uint8Array(64) }, { type: 22, value: new Uint8Array(64) }]) });
      expect((await containment()).contained[0]!.group_extensions).toEqual(["GroupPointer", "GroupMemberPointer"]);
    });
  });

  describe("once unlocked", () => {
    const UNLOCK_SIGNATURE = "5UnLock9qQx2yJXrM7kA3mWfK8sV1eD6hR4tN2cB7gL9pZ3wY5uT8oI1aS4dF6gH8jK2lM4nB6vC8xZ1qW3eR5tY7";
    const cleared = transferHook(null, null);
    // The unlock's block time is the clock the hook wrote into the config's `unlocked_at`.
    const UNLOCKED_AT = 1_799_600_010;
    const unlockedTransaction = (line: string) => ({
      slot: SLOT - 10_000,
      blockTime: UNLOCKED_AT,
      transactionIndex: 3,
      transaction: { signatures: [UNLOCK_SIGNATURE], message: { accountKeys: [LAUNCHER, TOKEN, configAddress, unlockAddress, MARKET_STATE, TOKEN_2022_PROGRAM_ADDRESS, HOOK] } },
      meta: { err: null, logMessages: [`Program ${HOOK} invoke [1]`, "Program log: Instruction: Unlock", `Program log: ${line}`, `Program ${HOOK} success`] },
    });

    beforeEach(() => {
      rpc.history.length = 0;
    });

    it("shows when, and by the goal when it came before the deadline, asking the chain for no transaction", async () => {
      chain({ hook: cleared, cfg: { unlockedAt: 1_799_500_000n }, state: { taxCollected: 120_000_000n } });
      const before = rpc.requests.length;
      expect((await containment()).contained[0]).toMatchObject({ status: "unlocked", unlocked_at: 1_799_500_000, unlocked_by: "goal", due: null });
      expect(rpc.requests.slice(before).map((r) => r.method)).not.toContain("getSignaturesForAddress");
    });

    it("shows by the deadline when it came at the deadline with the goal still short", async () => {
      chain({ hook: cleared, cfg: { unlockDeadline: 1_799_600_000n, unlockedAt: 1_799_600_010n } });
      expect((await containment()).contained[0]).toMatchObject({ status: "unlocked", unlocked_by: "deadline" });
    });

    it("reads the unlock's own log when the deadline had passed and the goal is reached now, since tax collected after the unlock counts too", async () => {
      rpc.history.push(unlockedTransaction("Unlocked by the deadline 1799600000"));
      chain({ hook: cleared, cfg: { unlockDeadline: 1_799_600_000n, unlockedAt: 1_799_600_010n }, state: { taxCollected: 300_000_000n } });
      expect((await containment()).contained[0]!.unlocked_by).toBe("deadline");
      rpc.history[0] = unlockedTransaction("Unlocked by the goal: 100000001 of 100000000 collected");
      expect((await containment()).contained[0]!.unlocked_by).toBe("goal");
    });

    /** A transaction of someone else's that names the unlock PDA, as anyone may send, `n` of them apart. */
    const naming = (n: number, blockTime: number, slot: number) => ({
      slot,
      blockTime,
      transactionIndex: n % 1_000,
      transaction: { signatures: [`${"5".repeat(80)}${String(n + 1).padStart(8, "1").replaceAll("0", "z")}`], message: { accountKeys: [LAUNCHER, unlockAddress] } },
      meta: { err: null, logMessages: [] },
    });

    it("finds the unlock's log by its block time behind any number of later transactions that name the unlock PDA, reading only the unlock", async () => {
      rpc.history.push(naming(0, UNLOCKED_AT - 86_400, SLOT - 20_000), unlockedTransaction("Unlocked by the deadline 1799600000"));
      for (let n = 1; n <= 1_005; n++) rpc.history.push(naming(n, UNLOCKED_AT + 60 + n, SLOT - 9_000 + Math.floor(n / 1_000)));
      chain({ hook: cleared, cfg: { unlockDeadline: 1_799_600_000n, unlockedAt: BigInt(UNLOCKED_AT) }, state: { taxCollected: 300_000_000n } });
      const before = rpc.requests.length;
      expect((await containment()).contained[0]!.unlocked_by).toBe("deadline");
      const asked = rpc.requests.slice(before);
      expect(asked.filter((r) => r.method === "getSignaturesForAddress")).toHaveLength(2);
      expect(asked.filter((r) => r.method === "getTransaction").map((r) => r.params[0])).toEqual([UNLOCK_SIGNATURE]);
    });

    it("stops at the first transaction older than the unlock, reading none, when no transaction in the unlock's second says", async () => {
      rpc.history.push(naming(0, UNLOCKED_AT - 86_400, SLOT - 20_000));
      chain({ hook: cleared, cfg: { unlockDeadline: 1_799_600_000n, unlockedAt: BigInt(UNLOCKED_AT) }, state: { taxCollected: 300_000_000n } });
      const before = rpc.requests.length;
      expect((await containment()).contained[0]!.unlocked_by).toBeNull();
      expect(rpc.requests.slice(before).map((r) => r.method)).not.toContain("getTransaction");
    });

    it("answers the containment read though refreshing the unlocked mint's stored facts fails, and refreshes them on a later read", async () => {
      chain({ hook: cleared, cfg: { unlockedAt: 1_799_500_000n } });
      const stored = async () => {
        const { db, close } = createDb(database.url);
        try {
          return (await db.select({ flags: mints.flags }).from(mints).where(eq(mints.address, TOKEN)))[0]!.flags;
        } finally {
          await close();
        }
      };
      {
        const { db, close } = createDb(database.url);
        try {
          await db.update(mints).set({ flags: ["transfer-hook", "transfer-hook-authority"] }).where(eq(mints.address, TOKEN));
        } finally {
          await close();
        }
      }
      rpc.refuse.add("getEpochInfo");
      try {
        expect((await containment()).contained[0]).toMatchObject({ status: "unlocked", unlocked_by: "goal" });
        expect(await stored()).toContain("transfer-hook");
      } finally {
        rpc.refuse.delete("getEpochInfo");
      }
      await containment();
      expect(await stored()).not.toContain("transfer-hook");
    });

    it("leaves which of the two unknown when the unlock's transaction cannot be found", async () => {
      chain({ hook: cleared, cfg: { unlockDeadline: 1_799_600_000n, unlockedAt: 1_799_600_010n }, state: { taxCollected: 300_000_000n } });
      expect((await containment()).contained[0]).toMatchObject({ status: "unlocked", unlocked_by: null });
    });

    it("reads the mint again for the facts panel when its stored trust flags still name the hook", async () => {
      chain({ hook: cleared, cfg: { unlockedAt: 1_799_500_000n } });
      await containment();
      const { db, close } = createDb(database.url);
      try {
        const [row] = await db.select({ flags: mints.flags }).from(mints).where(eq(mints.address, TOKEN));
        expect(row!.flags).not.toContain("transfer-hook");
        expect(row!.flags).not.toContain("transfer-hook-authority");
      } finally {
        await close();
      }
    });
  });

  describe("on a buy wall home market (HOOK-62)", () => {
    const BW_SEEDED_AT = 1_799_000_600n;
    /** The chain as a contained token's buy wall home market leaves it: bound at 1,799,000,000, seeded ten minutes later. */
    function buyWallChain({ cfg = {}, state = {}, hook = transferHook(bwUnlockAddress, HOOK) }: { cfg?: Partial<Parameters<typeof config>[0]>; state?: Partial<Parameters<typeof buyWallMarket>[0]>; hook?: ReturnType<typeof transferHook> } = {}) {
      rpc.accounts.clear();
      rpc.accounts.set(BW_TOKEN, { owner: TOKEN_2022_PROGRAM_ADDRESS, data: token2022Mint(1_000_000_000_000_000n, [hook]) });
      rpc.accounts.set(BW_STATE, {
        owner: BUY_WALL,
        data: buyWallMarket({ tokenMint: BW_TOKEN, wsolMint: WSOL, seedTime: BW_SEEDED_AT, feesCollected: 4_000_000n, feeRecipient: LAUNCHER, poolTokens: 900_000_000_000_000n, poolSol: 2_000_000_000n, rewardsOwed: 5_000_000n, ...state }),
      });
      rpc.accounts.set(bwConfigAddress, { owner: HOOK, data: config({ mint: BW_TOKEN, market: BW_MARKET, marketState: BW_STATE, quoteMint: WSOL, unlockGoal: 10_000_000n, ...cfg }) });
      rpc.accounts.set(CLOCK, { owner: "Sysvar1111111111111111111111111111111111111", data: clock(BigInt(SLOT), NOW) });
    }

    it("shows a contained token on its buy wall home: the fees collected against the goal in SOL, and the deadline", async () => {
      buyWallChain();
      const [entry] = (await containment(BW_MARKET)).contained;
      expect(entry).toMatchObject({ mint: BW_TOKEN, home: "buy_wall", status: "contained", quote_mint: WSOL, goal: "10000000", collected: "4000000", deadline: 1_800_086_400, due: null, tax: null, open: true, seeded_at: Number(BW_SEEDED_AT) });
    });

    it("names the fee recipient with the market's fee and wall split, and what forcing the unlock costs it and anyone else", async () => {
      buyWallChain();
      const [entry] = (await containment(BW_MARKET)).contained;
      // The spec's table: a 1% fee with half the market's part to the wall costs the fee recipient 84.88% of the goal and anyone else 124.88%.
      expect(entry!.buy_wall).toEqual({
        fee_recipient: { wallet: LAUNCHER, launcher: true },
        fee_bps: 100,
        wall_split_bps: 5_000,
        designer_bps: 1_000,
        suite_bps: 1_000,
        pipeline_fee_bps: 25,
        force_cost: { fee_recipient_bps: 8_488, anyone_bps: 12_488 },
        reward_share_bps: 1_500,
        rewards_owed: "5000000",
        reward_budget_left: "5000000",
        stake_pool: expect.any(String),
      });
      // 3% and no wall split: 28.21% and 108.21%; the lowest fee, 0.25%, with half to the wall: 159.88% and 199.88%.
      buyWallChain({ state: { feeBps: 300n, wallSplitBps: 0n } });
      expect((await containment(BW_MARKET)).contained[0]!.buy_wall!.force_cost).toEqual({ fee_recipient_bps: 2_821, anyone_bps: 10_821 });
      buyWallChain({ state: { feeBps: 25n } });
      expect((await containment(BW_MARKET)).contained[0]!.buy_wall!.force_cost).toEqual({ fee_recipient_bps: 15_988, anyone_bps: 19_988 });
    });

    it("weighs the supply outside the pool, and the goal, against the pool's real SOL", async () => {
      buyWallChain();
      const [entry] = (await containment(BW_MARKET)).contained;
      expect(entry!.supply).toEqual({ total: "1000000000000000", in_pool: "900000000000000", outside: "100000000000000", quote_in_pool: "2000000000" });
      // 0.01 SOL against 2 SOL in the pool is under a tenth; 0.2 SOL is not.
      expect(entry!.weak.goal).toBe(true);
      buyWallChain({ cfg: { unlockGoal: 200_000_000n } });
      expect((await containment(BW_MARKET)).contained[0]!.weak.goal).toBe(false);
    });

    it("measures a weak deadline from the seed when the market was seeded after the binding (C054)", async () => {
      // Bound at 1,799,000,000 with a deadline eight days on, but seeded two days later: six days of containment.
      buyWallChain({ cfg: { unlockDeadline: 1_799_000_000n + 8n * 86_400n }, state: { seedTime: 1_799_000_000n + 2n * 86_400n } });
      expect((await containment(BW_MARKET)).contained[0]!.weak.deadline).toBe(true);
      buyWallChain({ cfg: { unlockDeadline: 1_799_000_000n + 8n * 86_400n } });
      expect((await containment(BW_MARKET)).contained[0]!.weak.deadline).toBe(false);
    });

    it("says when a bound home market is not open yet, and measures its deadline from now (C012)", async () => {
      // Created and bound, not seeded, the clock 1,000,000 s after the binding: a deadline 30 days from now is not weak, one a day from now is.
      buyWallChain({ state: { status: 1, seedTime: 0n }, cfg: { unlockDeadline: NOW + 30n * 86_400n } });
      const [entry] = (await containment(BW_MARKET)).contained;
      expect(entry).toMatchObject({ open: false, seeded_at: null });
      expect(entry!.weak.deadline).toBe(false);
      buyWallChain({ state: { status: 1, seedTime: 0n }, cfg: { unlockDeadline: NOW + 86_400n } });
      expect((await containment(BW_MARKET)).contained[0]!.weak.deadline).toBe(true);
    });

    it("is due by the goal once the fees collected reach it", async () => {
      buyWallChain({ state: { feesCollected: 10_000_000n } });
      expect((await containment(BW_MARKET)).contained[0]).toMatchObject({ status: "contained", due: "goal" });
    });

    it("counts a goal not reached when the market state is at a layout version the hook does not read", async () => {
      buyWallChain({ cfg: { unlockDeadline: NOW - 1n }, state: { layoutVersion: 2, feesCollected: 10_000_000n } });
      expect((await containment(BW_MARKET)).contained[0]).toMatchObject({ collected: null, open: null, buy_wall: null, due: "deadline" });
    });
  });

  describe("C054 and C040 from Aviary's records", () => {
    const SEEDED = new Date(Number(1_799_000_000n + 3n * 86_400n) * 1000);
    async function records(write: (db: ReturnType<typeof createDb>["db"]) => Promise<unknown>) {
      const { db, close } = createDb(database.url);
      try {
        await write(db);
      } finally {
        await close();
      }
    }

    it("measures a tax market's weak deadline from the seed its Seeded event records", async () => {
      // Bound at 1,799,000,000 with a deadline nine days on, seeded three days later.
      chain({ cfg: { unlockDeadline: 1_799_000_000n + 9n * 86_400n } });
      expect((await containment()).contained[0]!.weak.deadline).toBe(false);
      await records((db) => db.insert(strategyEvents).values({ signature: "seed".padEnd(88, "1"), position: 0, program: TAX, discriminator: TAX_SEEDED, subject: MARKET_STATE, data: "", slot: 1n, blockTime: SEEDED }));
      const [entry] = (await containment()).contained;
      expect(entry).toMatchObject({ open: true, seeded_at: Math.floor(SEEDED.getTime() / 1000) });
      expect(entry!.weak.deadline).toBe(true);
    });

    it("says how many swaps and traders booked the goal once unlocked by it (C040), counting none after the unlock", async () => {
      const unlockedAt = 1_799_500_000n;
      chain({ hook: transferHook(null, null), cfg: { unlockedAt }, state: { taxCollected: 120_000_000n } });
      const trade = (n: number, trader: string, at: bigint) => ({
        signature: `t${n}`.padEnd(88, "1"),
        eventIndex: 0,
        slot: BigInt(n),
        market: MARKET,
        strategy: TAX,
        trader,
        inputMint: WSOL,
        outputMint: TOKEN,
        mode: 0,
        netSent: "1",
        received: "1",
        pipelineFee: "0",
        feeMint: WSOL,
        integratorFee: "0",
        unixTimestamp: at,
      });
      await records((db) => db.insert(trades).values([trade(1, LAUNCHER, unlockedAt - 100n), trade(2, LAUNCHER, unlockedAt - 50n), trade(3, OTHER_MARKET, unlockedAt), trade(4, OTHER_MARKET, unlockedAt + 1n), trade(5, ZERO, unlockedAt + 10n)]));
      expect((await containment()).contained[0]).toMatchObject({ unlocked_by: "goal", booked: { swaps: 3, traders: 2 } });
      // A market whose trades Aviary has not indexed says nothing, rather than "0 swaps".
      await records((db) => db.delete(trades).where(eq(trades.market, MARKET)));
      expect((await containment()).contained[0]).toMatchObject({ unlocked_by: "goal", booked: null });
      // While contained, and once unlocked by the deadline, there is nothing to count.
      chain();
      expect((await containment()).contained[0]!.booked).toBeNull();
    });
  });

  it("answers 404 for a market Aviary does not know", async () => {
    const response = await get(`/v1/markets/${address("3uETnqjVKyNXAnRxyZhkNXQXbyjzCRvyhTibmjZtLEJz")}/containment`);
    expect(response.status).toBe(404);
    expect(((await response.json()) as ApiError).error).toMatch(/no market/);
  });
});

describe("POST /v1/containment/unlock/prepare", () => {
  async function prepare(body: unknown) {
    const { ctx, settle } = executionContext();
    const response = await app.request("/v1/containment/unlock/prepare", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, env, ctx);
    await settle();
    return response;
  }

  it("refuses a mint that is not contained, before building anything", async () => {
    chain({ hook: transferHook(LAUNCHER, HOOK) });
    const response = await prepare({ mint: TOKEN, trader: LAUNCHER });
    expect(response.status).toBe(422);
    expect(((await response.json()) as ApiError).error).toBe("This mint is not a contained token, so there is nothing to unlock.");
  });

  it("refuses a token already unlocked, saying when", async () => {
    chain({ hook: transferHook(null, null), cfg: { unlockedAt: 1_799_500_000n } });
    const response = await prepare({ mint: TOKEN, trader: LAUNCHER });
    expect(response.status).toBe(422);
    expect(((await response.json()) as ApiError).error).toBe("This token was already unlocked, on 9 Jan 2027 at 13:06 UTC.");
  });

  describe("with a stake in the same transaction (C002 of #374)", () => {
    it("refuses a stake of nothing, before reading anything", async () => {
      const response = await prepare({ mint: TOKEN, trader: LAUNCHER, stake: "0" });
      expect(response.status).toBe(400);
    });

    it("refuses a stake on a tax home market, which has no stake pool", async () => {
      chain();
      const response = await prepare({ mint: TOKEN, trader: LAUNCHER, stake: "1000" });
      expect(response.status).toBe(422);
      expect(((await response.json()) as ApiError).error).toBe("Only a buy wall home market has a stake pool to join in the unlock's transaction; this token's home market is a tax AMM market.");
    });
  });

  it("builds unlock on the config's own accounts: the mint and its config written, the unlock PDA and the market state read, no signer but the wallet that pays", async () => {
    const decoded = config({ mint: TOKEN, market: MARKET, marketState: MARKET_STATE, quoteMint: WSOL });
    const instruction = await unlockInstruction(TOKEN, getConfigDecoder().decode(decoded));
    expect(instruction.programAddress).toBe(HOOK);
    expect(instruction.accounts).toEqual([
      { address: TOKEN, role: AccountRole.WRITABLE },
      { address: configAddress, role: AccountRole.WRITABLE },
      { address: unlockAddress, role: AccountRole.READONLY },
      { address: MARKET_STATE, role: AccountRole.READONLY },
      { address: TOKEN_2022_PROGRAM_ADDRESS, role: AccountRole.READONLY },
    ]);
  });
});

describe("GET /v1/containment/mints/{mint}: whether the buy wall create form can contain a mint (#376)", () => {
  const FRESH = address("Fr8shMnt9qQx2yJXrM7kA3mWfK8sV1eD6hR4tN2cB7g");
  let freshUnlock: Address;
  let freshConfig: Address;
  beforeAll(async () => {
    [freshUnlock] = await findUnlockPda({ mint: FRESH });
    [freshConfig] = await findConfigPda({ mint: FRESH });
  });

  async function containable(over: { hook?: ReturnType<typeof transferHook>; mintAuthority?: Address | null; freezeAuthority?: Address | null; bound?: boolean } = {}) {
    rpc.accounts.clear();
    rpc.accounts.set(FRESH, { owner: TOKEN_2022_PROGRAM_ADDRESS, data: token2022Mint(1_000_000n, [over.hook ?? transferHook(freshUnlock, HOOK)], { mintAuthority: over.mintAuthority === undefined ? LAUNCHER : over.mintAuthority, freezeAuthority: over.freezeAuthority ?? null }) });
    if (over.bound) rpc.accounts.set(freshConfig, { owner: HOOK, data: config({ mint: FRESH, market: BW_MARKET, marketState: BW_STATE, quoteMint: WSOL }) });
    const response = await get(`/v1/containment/mints/${FRESH}`);
    expect(response.status).toBe(200);
    return ContainableMint.parse(await response.json());
  }

  it("can contain a mint whose transfer hook is ours, its authority the unlock PDA, not yet bound, naming its mint authority", async () => {
    expect(await containable()).toEqual({ mint: FRESH, ours: true, bound: null, mint_authority: LAUNCHER, refusal: null });
  });

  it("refuses a mint already bound, naming its home market", async () => {
    expect(await containable({ bound: true })).toMatchObject({ ours: true, bound: { market: BW_MARKET }, refusal: `This token is already bound to its home market, ${BW_MARKET}, so it cannot be contained again: trade it there.` });
  });

  it("refuses a mint whose mint authority is revoked, since only the mint authority can bind it", async () => {
    expect((await containable({ mintAuthority: null })).refusal).toBe("Its mint authority is revoked, and only the mint authority can bind a token to its home market.");
  });

  it("refuses a mint whose hook authority is not its unlock PDA, which bind requires", async () => {
    expect((await containable({ hook: transferHook(LAUNCHER, HOOK) })).refusal).toBe(`Its transfer hook's authority is ${LAUNCHER}, not its unlock PDA ${freshUnlock}, which the containment hook requires: only the hook can then clear the hook, at the unlock.`);
  });

  it("refuses a mint with a freeze authority, which bind refuses", async () => {
    expect((await containable({ freezeAuthority: LAUNCHER })).refusal).toBe("It has a freeze authority, which the containment hook refuses: freezing the home market's vault would trap every holder with nowhere else to sell.");
  });

  it("says nothing of a mint whose hook is another program's", async () => {
    expect(await containable({ hook: transferHook(freshUnlock, TAX) })).toEqual({ mint: FRESH, ours: false, bound: null, mint_authority: LAUNCHER, refusal: null });
  });
});

describe("the buy wall create form's containment (#376)", () => {
  async function post(path: string, body: unknown) {
    const { ctx, settle } = executionContext();
    const response = await app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, env, ctx);
    await settle();
    return { status: response.status, error: response.status === 200 ? null : ((await response.json()) as ApiError).error };
  }
  const STATE = address("CReAteMkt9qQx2yJXrM7kA3mWfK8sV1eD6hR4tN2cB7");
  const create = (over: Record<string, unknown> = {}) => ({
    strategy: BUY_WALL,
    args: { fee_bps: "100", wall_split_bps: "5000", fee_recipient: LAUNCHER, reward_share_bps: "1500", rewards_recipient: LAUNCHER, cap_floor_bps: "2000", cap_decay_bps: "2000", seeder: LAUNCHER },
    inputs: { token_mint: BW_TOKEN },
    market_state: STATE,
    trader: LAUNCHER,
    unlock_goal: "10000000",
    unlock_deadline: Number(NOW) + 30 * 86_400,
    ...over,
  });

  it("refuses to contain a token on a market of any strategy but the buy wall AMM", async () => {
    expect(await post("/v1/containment/bind/prepare", create({ strategy: TAX }))).toEqual({ status: 422, error: "Only the buy wall AMM's create form contains a token; the tax AMM's launch form refuses a mint hooked to the containment hook." });
  });

  it("refuses a seeder other than the wallet, which seeds the market in the next step", async () => {
    const body = create();
    (body.args as Record<string, string>).seeder = OTHER_MARKET;
    expect(await post("/v1/containment/bind/prepare", body)).toMatchObject({ status: 422, error: "The seeder must be your wallet, which revokes the mint authority and seeds the market right after it is bound." });
  });

  it("refuses a reward share that would go to a wallet rather than the market's stake pool (HOOK-71)", async () => {
    const { error } = await post("/v1/containment/bind/prepare", create());
    expect(error).toMatch(/^A contained token's buy wall home market sends its reward share to its own stake pool, \S+, or has none \(HOOK-71\): set the rewards recipient to the stake pool or the reward share to 0\.$/);
  });

  it("refuses a goal of nothing", async () => {
    expect((await post("/v1/containment/bind/prepare", create({ unlock_goal: "0" }))).status).toBe(400);
  });

  it("refuses to seed a market whose token is not bound to it", async () => {
    rpc.accounts.clear();
    expect((await post("/v1/containment/seed/prepare", { market: MARKET, trader: LAUNCHER, seed: { action: "seed", args: {}, inputs: {} } })).status).toBe(422);
  });
});
