// The endpoints of the forms and the products' panels (docs/spec/pipescope-architecture.md, API and
// Trading path; #123): a custom action and a new market, each prepared and simulated as a swap is;
// their signatures waited on until they confirm; a mint typed into a create form, read for its facts;
// and a market's state with named outside accounts read at one slot, for a product's panel. Prepares
// and signatures count with quotes against the TRADES limit (PIPESCOPE-90); the reads are reads.
import { PIPELINE_PROGRAM_ADDRESS, TOKEN_2022_PROGRAM_ADDRESS } from "@pipeline-sol/sdk";
import { AccountRole, address, createSolanaRpc, getBase64Encoder, isAddress, type Address, type Instruction, type Rpc, type SolanaRpcApi } from "@solana/kit";
import type { AviaryAction } from "strategy-actions";
import { eq } from "drizzle-orm";
import type { Context, Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { createDb, markets, type Db } from "terminal-db";
import { readMintRows } from "terminal-indexer";
import { CREATE_MARKET_MAX_CREATOR_LAMPORTS, MARKET_READ } from "../config";
import { MarketRead, MintFacts, PrepareActionRequest, PreparedAction, PreparedMarket, PrepareMarketRequest, TransactionReport, TransactionSignature, type MarketOpening } from "../contract";
import { mintFactOf } from "../facts";
import { actionDiscriminator, checkForm, initDiscriminator, readFormSource, type FormSource } from "../forms";
import type { AppEnv } from "../index";
import { indexer } from "../index";
import { limitDatabaseReads, limitTrades } from "../rateLimits";
import { keptImages } from "../tokenImages";
import { actionTransaction, createAndSeedTransaction, createMarketTransaction, newMarketView, prepareTransaction, walletWrappedSol, type Opening } from "./action";
import { awaitTrade, TRANSACTION_WORDS } from "./fastPath";
import { actionHookAccounts } from "./hooks";
import { readMarketOnChain, transferHookProgram } from "./market";
import { COMMITMENT, Refused } from "./quote";
import { addressOf, aviaryTableOf, bodyOf, refused } from "./routes";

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
function checkedInputs(inputs: Record<string, string>): Record<string, Address> {
  for (const [name, value] of Object.entries(inputs)) if (!isAddress(value)) throw new HTTPException(400, { message: `inputs.${name} is an address.` });
  return inputs as Record<string, Address>;
}

/** An instruction's accounts with their roles in words, as the review lists them. */
const accountsOf = (instruction: Instruction) =>
  (instruction.accounts ?? []).map((a) => ({
    address: a.address,
    writable: a.role === AccountRole.WRITABLE || a.role === AccountRole.WRITABLE_SIGNER,
    signer: a.role === AccountRole.READONLY_SIGNER || a.role === AccountRole.WRITABLE_SIGNER,
  }));

export const unprocessable = (message: string) => new HTTPException(422, { message });

/** The strategy's add_liquidity action named to seed a new market, from its validated metadata actions. */
function seedActionOf(source: NonNullable<Awaited<ReturnType<typeof readFormSource>>>, name: string) {
  if (!source.actions?.result.ok) throw unprocessable("This strategy's metadata describes no valid actions, so no seed can be sent with a new market.");
  const action = source.actions.result.actions.find((a) => a.name === name);
  if (!action) throw new HTTPException(404, { message: `This strategy describes no action named ${name} in its metadata.` });
  if (action.kind !== "add_liquidity") throw unprocessable(`${name} is not a seed: only an add_liquidity action can be sent with a new market.`);
  return action;
}

/**
 * A new market's opening with each action found by name in the strategy's validated metadata, or
 * refused as an action form would be; an action whose instruction the deployed program does not hold
 * is refused before anything is built, since it could only fail.
 */
async function openingOf(opening: MarketOpening, source: FormSource): Promise<Opening> {
  const { actions } = source;
  if (!actions) throw unprocessable("This strategy has no action forms: its metadata is unavailable.");
  if (!actions.result.ok) throw unprocessable("This strategy has no action forms: the actions its metadata describes failed their validator.");
  const { actions: described } = actions.result;
  const steps = [];
  for (const step of opening.actions) {
    const action = described.find((a) => a.name === step.action);
    if (!action) throw new HTTPException(404, { message: `This strategy describes no action named ${step.action} in its metadata.` });
    if (checkForm(await actionDiscriminator(action), source.list).reason === "not-in-program") throw unprocessable(`The deployed program has no instruction for the ${step.action} action its metadata describes, so the new market cannot run it as it opens.`);
    steps.push({ action, args: step.args, inputs: checkedInputs(step.inputs) });
  }
  return { mints: opening.mints.map((m) => address(m)), vaults: opening.vaults.map((v) => address(v)), actions: steps };
}

/**
 * Refuses to open a new market in its create transaction when one of its mints has a transfer hook: an
 * opening action's transfers would need the hook's accounts, which are resolved from a market that
 * exists (PIPESCOPE-154), and a hooked token is launched in steps of its own, such as a contained
 * token's bind between its creation and its seed.
 */
async function refuseHookedOpening(rpc: Rpc<SolanaRpcApi>, mints: readonly Address[]) {
  const { value } = await rpc.getMultipleAccounts([...mints], { encoding: "base64", commitment: COMMITMENT }).send();
  value.forEach((account, i) => {
    const hook = account && account.owner === TOKEN_2022_PROGRAM_ADDRESS ? transferHookProgram(new Uint8Array(getBase64Encoder().encode(account.data[0]))) : null;
    if (hook) throw unprocessable(`The new market's mint ${mints[i]} has a transfer hook, ${hook}, so the market cannot be opened in the transaction that creates it: create it, then run its actions in transactions of their own.`);
  });
}

/**
 * What `before` adds ahead of an action in its transaction, given the market read on chain, such as
 * klend's `refresh_reserve` ahead of a lending AMM deposit (#88); none for any other strategy.
 */
export type BeforeAction = (input: { rpc: ReturnType<typeof createSolanaRpc>; market: Awaited<ReturnType<typeof readMarketOnChain>>; action: AviaryAction }) => Promise<Instruction[]>;

/**
 * What a product's own endpoint changes in an action once it is built: the action itself, the
 * instructions that go first, and what it adds to the answer, such as the buy wall AMM paying a claim
 * into another account than the one its metadata names, made first if new (../products/buyWallRoutes).
 */
export type RewriteAction = (input: { rpc: ReturnType<typeof createSolanaRpc>; market: Awaited<ReturnType<typeof readMarketOnChain>>; trader: Address; action: AviaryAction; instruction: Instruction }) => Promise<{
  instruction: Instruction;
  before: Instruction[];
  answer: Record<string, unknown>;
}>;

/**
 * A custom action of a market's strategy, from its metadata, built, simulated and answered as
 * `POST /v1/actions/prepare` answers it; a product's own endpoint passes `before` or `rewrite`, and the
 * schema of its answer when `rewrite` adds to it (./products).
 */
export async function prepareActionResponse(
  c: Context<AppEnv>,
  request: PrepareActionRequest,
  { before, rewrite, answer = PreparedAction, strategyIs }: { before?: BeforeAction; rewrite?: RewriteAction; answer?: { parse(value: unknown): PreparedAction }; strategyIs?: string } = {},
) {
  for (const [name, value] of [["market", request.market], ["trader", request.trader]] as const) addressOf(value, name);
  const inputs = checkedInputs(request.inputs);
  const { strategy, source } = await withDb(c, async (db) => {
    const [row] = await db.select({ strategy: markets.strategyProgram }).from(markets).where(eq(markets.address, request.market));
    if (!row) throw new HTTPException(404, { message: "Aviary knows no market created through Pipeline at this address." });
    if (strategyIs && row.strategy !== strategyIs) throw new HTTPException(404, { message: "This market is not one of this product's markets." });
    return { strategy: row.strategy, source: await readFormSource(db, row.strategy) };
  });
  if (!source?.actions) throw unprocessable("This market's strategy has no forms: its metadata is unavailable.");
  if (!source.actions.result.ok) throw unprocessable("This market's strategy has no action forms: the actions its metadata describes failed their validator.");
  const action = source.actions.result.actions.find((a) => a.name === request.action);
  if (!action) throw new HTTPException(404, { message: `This market's strategy describes no action named ${request.action} in its metadata.` });

  const rpc = createSolanaRpc(c.env.RPC_URL);
  try {
    const market = await readMarketOnChain(rpc, request.market);
    if (market.view.strategyProgram !== strategy) throw unprocessable("This market's strategy on chain is not the one Aviary recorded for it.");
    const trader = address(request.trader);
    const tokenPrograms = Object.fromEntries(market.mints.map((m) => [m.address, m.tokenProgram]));
    const built = await actionTransaction({ action, market: market.view, trader, args: request.args, inputs, tokenPrograms, rpc, walletWrappedSol: await walletWrappedSol(rpc, trader) });
    const rewritten = rewrite ? await rewrite({ rpc, market, trader, action, instruction: built.action }) : null;
    const main = rewritten?.instruction ?? built.action;
    // A hooked mint's transfers carry its hook's accounts, after the action's own (PIPESCOPE-154).
    const hooks = await actionHookAccounts(rpc, { market, trader, action: main, payees: Object.values(inputs) });
    const instruction = hooks.length ? { ...main, accounts: [...(main.accounts ?? []), ...hooks] } : main;
    const instructions = [...(before ? await before({ rpc, market, action }) : []), ...(rewritten?.before ?? []), ...built.instructions.map((i) => (i === built.action ? instruction : i))];
    const hookPrograms = market.mints.flatMap((m) => (m.transferHook ? [m.transferHook] : []));
    const prepared = await prepareTransaction(rpc, { instructions, trader, strategy, market: market.address, what: "This action", hooks: hookPrograms, aviaryTable: aviaryTableOf(c.env) });
    return c.json(
      answer.parse({
        market: request.market,
        action: action.name,
        check: checkForm(await actionDiscriminator(action), source.list),
        accounts: accountsOf(instruction),
        wrapped_sol: String(built.wrapped),
        ...prepared,
        ...rewritten?.answer,
      }),
    );
  } catch (e) {
    if (e instanceof Refused) return refused(c, e);
    throw e;
  }
}

export function actionRoutes(app: Hono<AppEnv>) {
  app.post("/v1/actions/prepare", limitTrades, async (c) => prepareActionResponse(c, await bodyOf(c, PrepareActionRequest)));

  app.post("/v1/markets/prepare", limitTrades, async (c) => {
    const request = await bodyOf(c, PrepareMarketRequest);
    for (const [name, value] of [["strategy", request.strategy], ["trader", request.trader]] as const) addressOf(value, name);
    if (request.market_state !== undefined) addressOf(request.market_state, "market_state");
    const inputs = checkedInputs(request.inputs);
    const source = await withDb(c, (db) => readFormSource(db, request.strategy));
    if (!source) throw new HTTPException(404, { message: "Aviary knows no strategy registered with Pipeline at this address." });
    if (!source.document) throw unprocessable("This strategy has no create form: its metadata is unavailable.");
    if (!source.init) throw unprocessable("This strategy has no create form: its metadata describes none.");
    if (request.then && request.seed) throw unprocessable("A new market either opens with the actions in then or is seeded by seed; send one of them.");
    // The actions a new market runs as it opens, from the strategy's validated metadata like any action form's.
    const then = request.then && (await openingOf(request.then, source));

    // A seed sent with the new market is the strategy's own add_liquidity action, from its validated actions.
    const seedAction = request.seed ? seedActionOf(source, request.seed.action) : null;
    const seedInputs = request.seed ? checkedInputs(request.seed.inputs) : {};

    const rpc = createSolanaRpc(c.env.RPC_URL);
    const aviaryTable = aviaryTableOf(c.env);
    if (then) await refuseHookedOpening(rpc, then.mints);
    try {
      const trader = address(request.trader);
      const strategy = address(request.strategy);
      const built = await createMarketTransaction({
        then,
        init: source.init,
        strategy,
        trader,
        marketState: request.market_state ? address(request.market_state) : undefined,
        args: request.args,
        inputs,
        rpc,
        walletWrappedSol: await walletWrappedSol(rpc, trader),
        maxCreatorLamports: CREATE_MARKET_MAX_CREATOR_LAMPORTS,
      });
      const create = built.instructions.find((i) => i.programAddress === PIPELINE_PROGRAM_ADDRESS)!;
      const check = checkForm(await initDiscriminator(), source.list);
      const marketBase = () => ({
        strategy,
        market: built.market,
        market_state: built.marketState,
        market_state_signs: built.marketStateSigns,
        check,
        accounts: accountsOf(create),
        wrapped_sol: String(built.wrapped),
        max_creator_lamports: String(CREATE_MARKET_MAX_CREATOR_LAMPORTS),
      });
      let instructions = built.instructions;
      let seeded: { wrapped: bigint; seed: PreparedMarket["seed"]; hooks: string[] } | null = null;
      if (seedAction && request.seed) {
        const seedCheck = checkForm(await actionDiscriminator(seedAction), source.list);
        // The market the seed is built on, as create_market leaves it: simulated alone first, its failure the answer when it fails.
        const alone = await newMarketView(rpc, { instructions: built.instructions, trader, market: built.market, strategy, aviaryTable });
        if (!alone.ok) {
          return c.json(PreparedMarket.parse({ ...marketBase(), seed: { action: seedAction.name, check: seedCheck, accounts: [] }, transaction: null, simulation: alone.simulation }));
        }
        const both = await createAndSeedTransaction({ create: built, view: alone.view, seed: seedAction, trader, args: request.seed.args, inputs: seedInputs, rpc, walletWrappedSol: await walletWrappedSol(rpc, trader) });
        // A hooked mint's transfers in the seed carry its hook's accounts, after the seed's own, as every action's do (PIPESCOPE-154).
        const hooks = await actionHookAccounts(rpc, { market: { mints: alone.mints, view: alone.view }, trader, action: both.seed });
        const seed = hooks.length ? { ...both.seed, accounts: [...(both.seed.accounts ?? []), ...hooks] } : both.seed;
        instructions = both.instructions.map((i) => (i === both.seed ? seed : i));
        seeded = { wrapped: both.wrapped, seed: { action: seedAction.name, check: seedCheck, accounts: accountsOf(seed) }, hooks: alone.mints.flatMap((m) => (m.transferHook ? [m.transferHook] : [])) };
      }
      const prepared = await prepareTransaction(rpc, { instructions, trader, strategy, market: null, what: seeded ? "Creating and seeding this market" : "Creating this market", hooks: seeded?.hooks, aviaryTable });
      return c.json(PreparedMarket.parse({ ...marketBase(), ...(seeded ? { wrapped_sol: String(seeded.wrapped) } : {}), seed: seeded?.seed ?? null, ...prepared }));
    } catch (e) {
      if (e instanceof Refused) return refused(c, e);
      throw e;
    }
  });

  app.post("/v1/transactions", limitTrades, async (c) => {
    const { signature, market, strategy } = await bodyOf(c, TransactionSignature);
    try {
      // A failure is decoded against the market's strategy as Aviary recorded it, as the trade fast path does; a new market, which no row names yet, against the strategy the page made it from.
      const [known] = market ? await withDb(c, (db) => db.select({ strategy: markets.strategyProgram }).from(markets).where(eq(markets.address, market))) : [];
      const raw = await awaitTrade(c.env.RPC_URL, signature, { strategy: known?.strategy ?? strategy ?? null, words: TRANSACTION_WORDS });
      // The indexer reads it as the live socket's are, so a new market is listed without waiting for reconciliation.
      c.executionCtx.waitUntil(indexer(c.env).fastPath([signature]).catch((e: unknown) => console.error(`handing ${signature} to the indexer failed; reconciliation will index it`, e)));
      return c.json(TransactionReport.parse({ signature, slot: raw.slot }));
    } catch (e) {
      if (e instanceof Refused) return refused(c, e);
      throw e;
    }
  });

  app.get("/v1/mints/:mint", limitDatabaseReads, async (c) => {
    const mint = addressOf(c.req.param("mint"), "mint");
    const [row] = await readMintRows(c.env.RPC_URL, [mint]);
    const images = await withDb(c, (db) => keptImages(db, [row?.tokenUri ?? null]));
    return c.json(MintFacts.parse(mintFactOf(mint, row ?? null, images, null)));
  });

  app.get("/v1/markets/:market/state", limitDatabaseReads, async (c) => {
    const market = addressOf(c.req.param("market"), "market");
    const named = (c.req.query("accounts") ?? "").split(",").filter(Boolean);
    if (named.length > MARKET_READ.maxAccounts) throw new HTTPException(400, { message: `accounts names at most ${MARKET_READ.maxAccounts} accounts besides the market's state.` });
    named.forEach((a, i) => addressOf(a, `accounts[${i}]`));
    const [row] = await withDb(c, (db) => db.select({ state: markets.marketState }).from(markets).where(eq(markets.address, market)));
    if (!row) throw new HTTPException(404, { message: "Aviary knows no market created through Pipeline at this address." });
    const wanted = [row.state, ...named].map((a) => address(a));
    // No more of an account is downloaded than the read can return: its first bytes past the cap say it is too large, and its size comes from the RPC.
    const { context, value } = await createSolanaRpc(c.env.RPC_URL)
      .getMultipleAccounts(wanted, { encoding: "base64", commitment: "confirmed", dataSlice: { offset: 0, length: MARKET_READ.maxAccountBytes + 1 } })
      .send();
    const accounts = value.map((account, i) => {
      const base = { address: wanted[i]!, role: i === 0 ? ("market_state" as const) : ("named" as const) };
      if (!account) return { ...base, exists: false, owner: null, lamports: null, executable: null, size: null, data: null };
      const size = Number(account.space);
      return { ...base, exists: true, owner: account.owner, lamports: String(account.lamports), executable: account.executable, size, data: size > MARKET_READ.maxAccountBytes ? null : account.data[0] };
    });
    return c.json(MarketRead.parse({ market, slot: Number(context.slot), accounts }));
  });
}
