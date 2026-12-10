// The buy wall create form's containment (docs/spec/containment-hook.md, "In Aviary"; #376): whether a
// typed mint can be contained, and the contained launch's two transactions, each prepared and simulated
// for the wallet before it opens (./launch).
import { initFeeAccount, PIPELINE_PROGRAM_ADDRESS, TOKEN_2022_PROGRAM_ADDRESS, TOKEN_PROGRAM_ADDRESS } from "@pipeline-sol/sdk";
import { AccountRole, address, createSolanaRpc, isAddress, type Instruction } from "@solana/kit";
import { CONTAINMENT_HOOK_PROGRAM_ADDRESS } from "containment-hook-scripts/client/index.ts";
import { eq } from "drizzle-orm";
import type { Context, Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { createDb, markets, type Db } from "terminal-db";
import { CREATE_MARKET_MAX_CREATOR_LAMPORTS, WRAPPED_SOL } from "../../config";
import { actionDiscriminator, checkForm, initDiscriminator, readFormSource } from "../../forms";
import type { AppEnv } from "../../index";
import { limitDatabaseReads, limitTrades } from "../../rateLimits";
import { actionTransaction, createMarketTransaction, prepareTransaction, walletWrappedSol } from "../../trading/action";
import { actionHookAccounts } from "../../trading/hooks";
import { readMarketOnChain } from "../../trading/market";
import { Refused } from "../../trading/quote";
import { addressOf, aviaryTableOf, bodyOf, refused } from "../../trading/routes";
import { BUY_WALL_AMM_PROGRAM_ADDRESS } from "../buyWall";
import { ContainableMint, PreparedContainedMarket, PreparedContainedSeed, PrepareContainedMarket, PrepareContainedSeed } from "./contract";
import { bindInstruction, checkContainedLaunch, containableMint, seedTarget } from "./launch";

const HOOKS = [CONTAINMENT_HOOK_PROGRAM_ADDRESS];

/** An instruction's accounts with their roles in words, as the review lists them. */
const accountsOf = (instruction: Instruction) =>
  (instruction.accounts ?? []).map((a) => ({
    address: a.address,
    writable: a.role === AccountRole.WRITABLE || a.role === AccountRole.WRITABLE_SIGNER,
    signer: a.role === AccountRole.READONLY_SIGNER || a.role === AccountRole.WRITABLE_SIGNER,
  }));

const unprocessable = (message: string) => new HTTPException(422, { message });

/** The database, opened only around its reads and never held while the chain is asked or waited on. */
async function withDb<T>(c: Context<AppEnv>, read: (db: Db) => Promise<T>): Promise<T> {
  const { db, close } = createDb(c.env.HYPERDRIVE.connectionString, { consumer: `api:${c.req.method} ${c.req.routePath}` });
  try {
    return await read(db);
  } finally {
    c.executionCtx.waitUntil(close());
  }
}

/** Every address a form was filled with, checked before the chain is asked anything. */
function checkedInputs(inputs: Record<string, string>) {
  for (const [name, value] of Object.entries(inputs)) if (!isAddress(value)) throw new HTTPException(400, { message: `inputs.${name} is an address.` });
  return inputs as Record<string, ReturnType<typeof address>>;
}

export function containmentLaunchRoutes(app: Hono<AppEnv>) {
  app.get("/v1/containment/mints/:mint", limitDatabaseReads, async (c) => {
    const mint = addressOf(c.req.param("mint"), "mint");
    return c.json(ContainableMint.parse(await containableMint(createSolanaRpc(c.env.RPC_URL), mint)));
  });

  app.post("/v1/containment/bind/prepare", limitTrades, async (c) => {
    const request = await bodyOf(c, PrepareContainedMarket);
    for (const [name, value] of [["strategy", request.strategy], ["trader", request.trader], ["market_state", request.market_state]] as const) addressOf(value, name);
    const inputs = checkedInputs(request.inputs);
    const rpc = createSolanaRpc(c.env.RPC_URL);
    const trader = address(request.trader);
    try {
      const mint = await checkContainedLaunch(rpc, { ...request, trader });
      const source = await withDb(c, (db) => readFormSource(db, request.strategy));
      if (!source?.init) throw unprocessable("The buy wall AMM has no create form: its metadata is unavailable or describes none.");
      const strategy = address(request.strategy);
      const marketState = address(request.market_state);
      const tokenPrograms = { [mint]: TOKEN_2022_PROGRAM_ADDRESS, [WRAPPED_SOL]: TOKEN_PROGRAM_ADDRESS };
      const built = await createMarketTransaction({ init: source.init, strategy, trader, marketState, args: request.args, inputs, tokenPrograms, rpc, walletWrappedSol: await walletWrappedSol(rpc, trader), maxCreatorLamports: CREATE_MARKET_MAX_CREATOR_LAMPORTS });
      const create = built.instructions.find((i) => i.programAddress === PIPELINE_PROGRAM_ADDRESS)!;
      // The router's fee account for both mints, created with the market as the launch script creates them, before bind (H097 of #74).
      const fees = await Promise.all(Object.entries(tokenPrograms).map(([m, program]) => initFeeAccount({ payer: trader, market: built.market, mint: address(m), tokenProgram: program })));
      const bind = await bindInstruction({ mint, market: built.market, marketState: built.marketState, trader, goal: BigInt(request.unlock_goal), deadline: BigInt(request.unlock_deadline) });
      const prepared = await prepareTransaction(rpc, { instructions: [...built.instructions, ...fees, bind], trader, strategy, market: null, what: "Creating this market and binding its token", hooks: HOOKS, aviaryTable: aviaryTableOf(c.env) });
      return c.json(
        PreparedContainedMarket.parse({
          strategy,
          market: built.market,
          market_state: built.marketState,
          market_state_signs: built.marketStateSigns,
          check: checkForm(await initDiscriminator(), source.list),
          accounts: accountsOf(create),
          wrapped_sol: String(built.wrapped),
          max_creator_lamports: String(CREATE_MARKET_MAX_CREATOR_LAMPORTS),
          seed: null,
          bind: { accounts: accountsOf(bind), unlock_goal: request.unlock_goal, unlock_deadline: request.unlock_deadline },
          ...prepared,
        }),
      );
    } catch (e) {
      if (e instanceof Refused) return refused(c, e);
      throw e;
    }
  });

  app.post("/v1/containment/seed/prepare", limitTrades, async (c) => {
    const request = await bodyOf(c, PrepareContainedSeed);
    for (const [name, value] of [["market", request.market], ["trader", request.trader]] as const) addressOf(value, name);
    const inputs = checkedInputs(request.seed.inputs);
    const { strategy, source } = await withDb(c, async (db) => {
      const [row] = await db.select({ strategy: markets.strategyProgram }).from(markets).where(eq(markets.address, request.market));
      if (!row) throw new HTTPException(404, { message: "Aviary knows no market created through Pipeline at this address." });
      return { strategy: row.strategy, source: await readFormSource(db, row.strategy) };
    });
    if (strategy !== BUY_WALL_AMM_PROGRAM_ADDRESS) throw unprocessable("Only a buy wall AMM market is seeded as a contained launch here.");
    const actions = source?.actions?.result.ok ? source.actions.result.actions : null;
    const seed = actions?.find((a) => a.name === request.seed.action);
    if (!seed || seed.kind !== "add_liquidity") throw unprocessable(`The buy wall AMM's metadata describes no seed named ${request.seed.action}.`);
    const rpc = createSolanaRpc(c.env.RPC_URL);
    const trader = address(request.trader);
    try {
      const market = await readMarketOnChain(rpc, request.market);
      if (market.view.strategyProgram !== strategy) throw unprocessable("This market's strategy on chain is not the one Aviary recorded for it.");
      const token = market.view.mints[0]!;
      const { revoke } = await seedTarget(rpc, { market: market.address, token, trader });
      const tokenPrograms = Object.fromEntries(market.mints.map((m) => [m.address, m.tokenProgram]));
      const built = await actionTransaction({ action: seed, market: market.view, trader, args: request.seed.args, inputs, tokenPrograms, rpc, walletWrappedSol: await walletWrappedSol(rpc, trader) });
      // The seed's transfer of the token into its vault calls the hook, whose accounts follow the seed's own (HOOK-60).
      const hooks = await actionHookAccounts(rpc, { market, trader, action: built.action });
      const seeded = { ...built.action, accounts: [...(built.action.accounts ?? []), ...hooks] };
      const instructions = [...(revoke ? [revoke] : []), ...built.instructions.map((i) => (i === built.action ? seeded : i))];
      const prepared = await prepareTransaction(rpc, { instructions, trader, strategy, market: market.address, what: revoke ? "Revoking the mint authority and seeding this market" : "Seeding this market", hooks: HOOKS, aviaryTable: aviaryTableOf(c.env) });
      return c.json(
        PreparedContainedSeed.parse({
          market: market.address,
          mint: token,
          revokes: revoke !== null,
          check: checkForm(await actionDiscriminator(seed), source!.list),
          accounts: accountsOf(seeded),
          wrapped_sol: String(built.wrapped),
          ...prepared,
        }),
      );
    } catch (e) {
      if (e instanceof Refused) return refused(c, e);
      throw e;
    }
  });
}
