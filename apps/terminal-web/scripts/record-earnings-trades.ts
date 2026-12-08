// Records the real devnet trades the create forms' earnings calculator is checked against (#306): for
// each strategy with a fee model in Aviary (src/earnings/models.ts), a buy and a sale on one of its
// devnet markets quoted in SOL, made as a trader makes them, through Aviary's hosted devnet API (its
// quote and its prepared swap, the integrator fee included), signed by the test sender and sent to
// devnet. Each trade is recorded with its transaction as devnet serves it (its balance changes and its
// logs) and the market's state account, with every other account its fee model needs, read at one
// slot just before the trade and again just after it, so the unit tests (test/earnings-trades.test.ts)
// can hold each part the calculator shows against what the chain did, to the lamport. A trade whose
// market another transaction touched between the two reads is refused, since its state would not be
// this trade's alone.
//
//   node apps/terminal-web/scripts/record-earnings-trades.ts [--only tax-amm,buy-wall,...]
//
// RPC_URL is devnet's, from the project's .env (Aviary's own Helius key); the signer is
// ~/.config/testing-pipeline/devnet/e2e-sender.json. About 0.25 SOL a full run, in fees, taxes and
// price impact. Writes test/fixtures/earnings-trades.json, merging over the trades already there.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { parseArgs } from "node:util";
import { createKeyPairSignerFromBytes, createSolanaRpc, getBase64Decoder, getBase64Encoder, getTransactionDecoder, getTransactionEncoder, partiallySignTransaction, type Address } from "@solana/kit";
import { getLendingAmmMarketDecoder } from "lending-amm-scripts/client/index.ts";

const API = process.env.EARNINGS_API ?? "https://terminal-api-devnet.rc-labs.workers.dev";
const RPC_URL = process.env.RPC_URL;
if (!RPC_URL || RPC_URL.endsWith("api-key=")) throw new Error("RPC_URL is not set: load ~/.config/env/global.env and the project's .env, each in its own set -a block.");
const SENDER_KEY = `${homedir()}/.config/testing-pipeline/devnet/e2e-sender.json`;
const FIXTURE = `${import.meta.dirname}/../test/fixtures/earnings-trades.json`;
const WSOL = "So11111111111111111111111111111111111111112";
/** What each buy pays, fees included, in lamports. */
const BUY_LAMPORTS = 50_000_000n;

/** A market traded for a fee model: its state account, and the other accounts the model's check reads at the same slot. */
type Target = { model: string; market: string; extra?: (state: Uint8Array) => string[] };

const TARGETS: Target[] = [
  // The tax AMM's devnet demo market (deployments/devnet-demo-tax-amm.json), taxed in SOL.
  { model: "tax-amm", market: "4oPAw2WtnusKZxW8aprTc1Ldk3MyhiQdBeRFmfGhFJ9c" },
  // The buy wall AMM's deepest devnet market.
  { model: "buy-wall", market: "7BctWoaSumdxkMBCXxMum59NV5CZJBvC33SCrcGa5CAK" },
  // A lending AMM devnet market lending SOL; its Kamino reserve prices the lent side.
  { model: "lending-amm", market: "DdbMrSLvKd4aYnA5WhHoNWkhZvHVfudqTyLFGMgW7jCk", extra: (state) => [getLendingAmmMarketDecoder().decode(state).reserve] },
  // Counterflow's market quoted in wrapped SOL.
  { model: "counterflow", market: "21kzC1K8g5yTNCNBwYEsnoTqKXpQNSw9xg9V4kRqX8w4" },
  // A Sniper Tax Launch market long past its tax window, whose tax settles at 1%, so a buy pays that end rate.
  { model: "sniper-tax", market: "7U6qYVGen8juFxjyQt3Nn2gUZHv677sst7dkGFjiwXVV" },
];

type Read = { slot: number; accounts: Record<string, string | null> };
export type RecordedTrade = {
  model: string;
  market: string;
  market_state: string;
  direction: "buy" | "sale";
  input_mint: string;
  output_mint: string;
  /** The amount asked of the API: in a buy everything that leaves the wallet, in a sale the tokens sold. */
  typed: string;
  signature: string;
  slot: number;
  before: Read;
  after: Read;
  /** The rates Aviary's API served when the trade was made (`GET /v1/fees`), where the calculator reads Pipeline's fee and Aviary's. */
  fees: unknown;
  /** The transaction as devnet served it: its account keys, balances, token balances and logs. */
  transaction: { accountKeys: string[]; preBalances: number[]; postBalances: number[]; preTokenBalances: unknown[]; postTokenBalances: unknown[]; logMessages: string[] };
};

const rpc = createSolanaRpc(RPC_URL);
const b64 = (data: readonly [string, string] | null | undefined) => (data ? data[0] : null);
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function readAt(addresses: string[]): Promise<Read> {
  const { context, value } = await rpc.getMultipleAccounts(addresses as Address[], { encoding: "base64", commitment: "confirmed" }).send();
  return { slot: Number(context.slot), accounts: Object.fromEntries(addresses.map((a, i) => [a, b64(value[i]?.data as [string, string] | undefined)])) };
}

async function api<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${API}${path}`, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {});
  const text = await response.text();
  if (!response.ok) throw new Error(`${path} answered ${response.status}: ${text}`);
  return JSON.parse(text) as T;
}

async function confirmed(signature: string): Promise<void> {
  for (let attempt = 0; attempt < 90; attempt++) {
    const { value } = await rpc.getSignatureStatuses([signature as never]).send();
    if (value[0]?.err) throw new Error(`${signature} failed: ${JSON.stringify(value[0].err, (_, v: unknown) => (typeof v === "bigint" ? Number(v) : v))}`);
    if (value[0]?.confirmationStatus === "confirmed" || value[0]?.confirmationStatus === "finalized") return;
    await sleep(1_000);
  }
  throw new Error(`${signature} did not confirm`);
}

/** The transaction as devnet serves it, asked again until it does (devnet can serve a confirmed transaction late). */
async function transactionOf(signature: string): Promise<RecordedTrade["transaction"] & { slot: number }> {
  for (let attempt = 0; attempt < 30; attempt++) {
    const tx = await rpc.getTransaction(signature as never, { encoding: "json", maxSupportedTransactionVersion: 0, commitment: "confirmed" }).send();
    if (tx?.meta) {
      const loaded = tx.meta.loadedAddresses ?? { writable: [], readonly: [] };
      return {
        slot: Number(tx.slot),
        accountKeys: [...tx.transaction.message.accountKeys, ...loaded.writable, ...loaded.readonly].map(String),
        preBalances: tx.meta.preBalances.map(Number),
        postBalances: tx.meta.postBalances.map(Number),
        preTokenBalances: JSON.parse(JSON.stringify(tx.meta.preTokenBalances ?? [], (_, v: unknown) => (typeof v === "bigint" ? Number(v) : v))) as unknown[],
        postTokenBalances: JSON.parse(JSON.stringify(tx.meta.postTokenBalances ?? [], (_, v: unknown) => (typeof v === "bigint" ? Number(v) : v))) as unknown[],
        logMessages: [...(tx.meta.logMessages ?? [])],
      };
    }
    await sleep(2_000);
  }
  throw new Error(`devnet did not serve ${signature}`);
}

/** The signatures that wrote `account` after `slot`, newest first. */
async function writesAfter(account: string, slot: number): Promise<string[]> {
  const list = await rpc.getSignaturesForAddress(account as Address, { limit: 10, commitment: "confirmed" }).send();
  return list.filter((s) => Number(s.slot) > slot).map((s) => String(s.signature));
}

type MarketView = { address: string; market_state: string; quote_mint: string; base_mint: string };
type Balances = { balances: { mint: string; amount: string }[] };

async function trade(target: Target, market: MarketView, direction: "buy" | "sale", typed: bigint): Promise<RecordedTrade> {
  const signer = await createKeyPairSignerFromBytes(new Uint8Array(JSON.parse(readFileSync(SENDER_KEY, "utf8")) as number[]));
  const [input_mint, output_mint] = direction === "buy" ? [market.quote_mint, market.base_mint] : [market.base_mint, market.quote_mint];
  const stateNow = await readAt([market.market_state]);
  const watched = [market.market_state, ...(target.extra ? target.extra(new Uint8Array(getBase64Encoder().encode(stateNow.accounts[market.market_state]!))) : [])];
  const prepared = await api<{ transaction: string | null; simulation: { ok: boolean; failure: unknown } }>("/v1/swaps/prepare", { market: market.address, input_mint, output_mint, amount: String(typed), slippage_bps: 300, trader: signer.address });
  if (!prepared.transaction) throw new Error(`${target.model} ${direction}: the API's simulation failed: ${JSON.stringify(prepared.simulation.failure)}`);
  const unsigned = getTransactionDecoder().decode(getBase64Encoder().encode(prepared.transaction));
  const signed = await partiallySignTransaction([signer.keyPair], unsigned);
  const wire = getBase64Decoder().decode(getTransactionEncoder().encode(signed));
  const fees = await api<unknown>("/v1/fees");
  const before = await readAt(watched);
  const signature = await rpc.sendTransaction(wire as never, { encoding: "base64", preflightCommitment: "confirmed" }).send();
  await confirmed(signature);
  const after = await readAt(watched);
  const tx = await transactionOf(signature);
  for (const account of watched) {
    const others = (await writesAfter(account, before.slot)).filter((s) => s !== signature);
    if (others.length) throw new Error(`${target.model} ${direction}: ${account} was also written by ${others.join(", ")} between the reads; run it again.`);
  }
  if (tx.slot <= before.slot || tx.slot > after.slot) throw new Error(`${target.model} ${direction}: ${signature} landed in slot ${tx.slot}, outside the reads at ${before.slot} and ${after.slot}; run it again.`);
  const { slot, ...transaction } = tx;
  console.log(`${target.model} ${direction}: ${signature} in slot ${slot}`);
  return { model: target.model, market: market.address, market_state: market.market_state, direction, input_mint, output_mint, typed: String(typed), signature, slot, before, after, fees, transaction };
}

async function main() {
  const { values } = parseArgs({ options: { only: { type: "string" } } });
  const only = values.only ? new Set(values.only.split(",")) : null;
  const kept: RecordedTrade[] = existsSync(FIXTURE) ? (JSON.parse(readFileSync(FIXTURE, "utf8")) as { trades: RecordedTrade[] }).trades : [];
  const recorded: RecordedTrade[] = [];
  for (const target of TARGETS.filter((t) => !only || only.has(t.model))) {
    const market = await api<MarketView>(`/v1/markets/${target.market}`);
    if (market.quote_mint !== WSOL) throw new Error(`${target.market} is not quoted in SOL`);
    recorded.push(await trade(target, market, "buy", BUY_LAMPORTS));
    // A sale of half the tokens the wallet now holds of the market's token.
    const sender = (await createKeyPairSignerFromBytes(new Uint8Array(JSON.parse(readFileSync(SENDER_KEY, "utf8")) as number[]))).address;
    const held = await api<Balances>(`/v1/traders/${sender}/balances?mints=${market.base_mint}`);
    const tokens = BigInt(held.balances.find((b) => b.mint === market.base_mint)?.amount ?? "0") / 2n;
    if (tokens === 0n) throw new Error(`${target.model}: the wallet holds none of ${market.base_mint} to sell`);
    recorded.push(await trade(target, market, "sale", tokens));
  }
  const models = new Set(recorded.map((t) => t.model));
  const trades = [...kept.filter((t) => !models.has(t.model)), ...recorded];
  writeFileSync(FIXTURE, `${JSON.stringify({ recorded_by: "apps/terminal-web/scripts/record-earnings-trades.ts", api: API, trades }, null, 1)}\n`);
  console.log(`wrote ${trades.length} trades to ${FIXTURE}`);
}

await main();
