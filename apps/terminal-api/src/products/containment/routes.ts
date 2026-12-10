// The containment hook's endpoints (docs/spec/containment-hook.md, "In Aviary"; #76): a home market's
// containment read at one slot, for the panel and the trade box, and `unlock` prepared and simulated
// for the wallet that sends it, as every transaction Aviary builds is.
import { createHash } from "node:crypto";
import { AccountRole, address, createSolanaRpc, type Instruction } from "@solana/kit";
import { CONTAINMENT_HOOK_PROGRAM_ADDRESS } from "containment-hook-scripts/client/index.ts";
import { TAX_AMM_PROGRAM_ADDRESS } from "tax-amm-scripts/client/index.ts";
import { and, asc, eq, inArray, lte, sql } from "drizzle-orm";
import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { createDb, marketMints, markets, mints, strategyEvents, trades, type Db } from "terminal-db";
import { rereadMints } from "terminal-indexer";
import type { AppEnv } from "../../index";
import { limitDatabaseReads, limitTrades } from "../../rateLimits";
import { prepareTransaction } from "../../trading/action";
import { Refused } from "../../trading/quote";
import { addressOf, aviaryTableOf, bodyOf, refused } from "../../trading/routes";
import { readFormSource } from "../../forms";
import { BUY_WALL_AMM_PROGRAM_ADDRESS } from "../buyWall";
import { stakeAfterUnlock } from "./unlockStake";
import { containmentLaunchRoutes } from "./launchRoutes";
import { MarketContainment, PreparedUnlock, PrepareUnlockRequest, type ContainedMint } from "./contract";
import { readContainment } from "./read";
import { unlockOf } from "./unlock";

/** An instruction's accounts with their roles in words, as the review lists them. */
const accountsOf = (instruction: Instruction) =>
  (instruction.accounts ?? []).map((a) => ({
    address: a.address,
    writable: a.role === AccountRole.WRITABLE || a.role === AccountRole.WRITABLE_SIGNER,
    signer: a.role === AccountRole.READONLY_SIGNER || a.role === AccountRole.WRITABLE_SIGNER,
  }));

/** The tax AMM's `Seeded` event, by its Anchor discriminator: a tax market's state does not record when it was seeded, which weak terms measure the deadline from (C054 of #374). */
const TAX_SEEDED = createHash("sha256").update("event:Seeded").digest("hex").slice(0, 16);

/** When a tax market was seeded, by the block time of its `Seeded` event as the indexer recorded it; null when it has none. */
async function taxSeededAt(db: Db, marketState: string): Promise<bigint | null> {
  const [seeded] = await db
    .select({ at: strategyEvents.blockTime })
    .from(strategyEvents)
    .where(and(eq(strategyEvents.program, TAX_AMM_PROGRAM_ADDRESS), eq(strategyEvents.subject, marketState), eq(strategyEvents.discriminator, TAX_SEEDED)))
    .orderBy(asc(strategyEvents.slot))
    .limit(1);
  return seeded?.at ? BigInt(Math.floor(seeded.at.getTime() / 1000)) : null;
}

/**
 * How many swaps, and by how many traders, booked a goal that unlocked a token (C040 of #374): the
 * market's trades up to the unlock's second, every one of them after the binding, since the market
 * opens only after it. An insider can buy the signal, so the panel shows who made it.
 */
async function bookedBy(db: Db, market: string, entries: ContainedMint[]) {
  for (const entry of entries) {
    if (entry.status !== "unlocked" || entry.unlocked_by !== "goal" || entry.unlocked_at === null) continue;
    const [row] = await db
      .select({ swaps: sql<number>`count(*)::int`, traders: sql<number>`count(distinct ${trades.trader})::int` })
      .from(trades)
      .where(and(eq(trades.market, market), lte(trades.unixTimestamp, BigInt(entry.unlocked_at))));
    // None found means Aviary has not indexed the market's trades, not that nobody traded: the goal was reached by swaps.
    entry.booked = row && row.swaps > 0 ? { swaps: row.swaps, traders: row.traders } : null;
  }
}

/** A home market's strategy as Aviary recorded it, and that strategy's forms, for the stake after an unlock. */
async function recordedStrategy(env: AppEnv["Bindings"], market: string) {
  const { db, close } = createDb(env.HYPERDRIVE.connectionString, { consumer: "api:containment unlock stake" });
  try {
    const [row] = await db.select({ strategy: markets.strategyProgram }).from(markets).where(eq(markets.address, market));
    return { strategy: row?.strategy ?? null, source: row ? await readFormSource(db, row.strategy) : null };
  } finally {
    await close();
  }
}

/** The hook's two trust flags, which an unlock clears (docs/spec/containment-hook.md, "In Aviary"). */
const HOOK_FLAGS = ["transfer-hook", "transfer-hook-authority"];

/**
 * Reads again, before answering, each unlocked mint whose stored trust flags still name its hook, so
 * the facts panel drops both flags as soon as the panel has seen the unlock rather than at the next
 * hourly read of every mint.
 */
async function refreshUnlockedMints(env: AppEnv["Bindings"], unlocked: string[]) {
  if (!unlocked.length) return;
  const { db, close } = createDb(env.HYPERDRIVE.connectionString, { consumer: "api:containment unlocked mints" });
  try {
    const stale = (await db.select({ address: mints.address, flags: mints.flags }).from(mints).where(inArray(mints.address, unlocked))).filter((m) => m.flags?.some((f) => HOOK_FLAGS.includes(f)));
    if (stale.length) await rereadMints(db, env.RPC_URL, stale.map((m) => m.address));
  } finally {
    await close();
  }
}

export function containmentRoutes(app: Hono<AppEnv>) {
  // The buy wall create form's containment (#376).
  containmentLaunchRoutes(app);

  app.post("/v1/containment/unlock/prepare", limitTrades, async (c) => {
    const request = await bodyOf(c, PrepareUnlockRequest);
    const mint = addressOf(request.mint, "mint");
    const trader = address(addressOf(request.trader, "trader"));
    const rpc = createSolanaRpc(c.env.RPC_URL);
    try {
      const { instruction, market } = await unlockOf(rpc, mint);
      // With a stake, the buy wall AMM's open_staking when needed and its stake follow the unlock (C002 of #374).
      const staking = request.stake
        ? await stakeAfterUnlock(rpc, () => recordedStrategy(c.env, market), { market, trader, amount: request.stake })
        : null;
      // A refusal is the hook's, which the failure names as the token's transfer hook (CONTAINMENT_HOOK_PROGRAM_ADDRESS), or the stake's strategy's.
      const prepared = await prepareTransaction(rpc, {
        instructions: [instruction, ...(staking?.instructions ?? [])],
        trader,
        strategy: staking ? BUY_WALL_AMM_PROGRAM_ADDRESS : TAX_AMM_PROGRAM_ADDRESS,
        market: staking ? market : null,
        what: staking ? "This unlock and stake" : "This unlock",
        hooks: [CONTAINMENT_HOOK_PROGRAM_ADDRESS],
        aviaryTable: aviaryTableOf(c.env),
      });
      const stake = staking && request.stake ? { amount: request.stake, opens_staking: staking.opensStaking, accounts: accountsOf(staking.stake) } : null;
      return c.json(PreparedUnlock.parse({ mint, market, accounts: accountsOf(instruction), stake, wrapped_sol: "0", ...prepared }));
    } catch (e) {
      if (e instanceof Refused) return refused(c, e);
      throw e;
    }
  });

  app.get("/v1/markets/:market/containment", limitDatabaseReads, async (c) => {
    const market = addressOf(c.req.param("market"), "market");
    const { db, close } = createDb(c.env.HYPERDRIVE.connectionString, { consumer: `api:${c.req.method} ${c.req.routePath}` });
    const home = await (async () => {
      try {
        const [row] = await db.select({ strategy: markets.strategyProgram, marketState: markets.marketState, createdBy: markets.createdBy }).from(markets).where(eq(markets.address, market));
        if (!row) return null;
        const held = await db.select({ mint: marketMints.mint }).from(marketMints).where(eq(marketMints.market, market)).orderBy(asc(marketMints.position));
        const seededAt = row.strategy === TAX_AMM_PROGRAM_ADDRESS ? await taxSeededAt(db, row.marketState) : null;
        return { address: market, ...row, mints: held.map((m) => m.mint), taxSeededAt: seededAt };
      } finally {
        c.executionCtx.waitUntil(close());
      }
    })();
    if (!home) throw new HTTPException(404, { message: "Aviary knows no market created through Pipeline at this address." });
    const read = await readContainment(createSolanaRpc(c.env.RPC_URL), home);
    // Opened again only when a token was unlocked by its goal, never held while the chain was read.
    if (read.contained.some((m) => m.unlocked_by === "goal")) {
      const records = createDb(c.env.HYPERDRIVE.connectionString, { consumer: `api:${c.req.method} ${c.req.routePath}` });
      try {
        await bookedBy(records.db, market, read.contained);
      } catch (e) {
        // Aviary's records are what can say it; the panel leaves it out when they cannot.
        console.error("containment: counting the swaps that booked the goal failed", e instanceof Error ? e.name : typeof e);
      } finally {
        c.executionCtx.waitUntil(records.close());
      }
    }
    // Awaited, so the facts panel reads the refreshed flags once this answers (HOOK-56), but never the
    // panel's failure: the containment was read, and the next read tries the refresh again.
    await refreshUnlockedMints(c.env, read.contained.filter((m) => m.status === "unlocked").map((m) => m.mint)).catch((e: unknown) =>
      console.error("containment: refreshing an unlocked mint's stored facts failed; the next read tries again", e instanceof Error ? e.name : typeof e),
    );
    return c.json(MarketContainment.parse(read));
  });
}
