// A Counterflow market read for its page and its trade box (#235): the router's market account and the
// mints once, then the pool, the cluster's clock and the trader's BEAR account at one slot, so every
// figure is of one moment of the chain. The figures themselves are ./pool's.
import { decodeMarket, marketMints, TOKEN_PROGRAM_ADDRESS, type Market } from "@pipeline-sol/sdk";
import { findAssociatedTokenPda } from "@solana-program/token";
import { address, getAddressDecoder, getBase64Encoder, type Address, type Rpc, type SolanaRpcApi } from "@solana/kit";
import { HTTPException } from "hono/http-exception";
import { feeOf } from "../../trading/amounts";
import { PIPELINE_RATE_BPS } from "../../trading/fees";
import { COUNTERFLOW } from "./config";
import type { CounterflowMarket, Fraction } from "./contract";
import { poolFigures, readPool, takesExactOut, type Pool, type Price } from "./pool";

export const CLOCK_SYSVAR = "SysvarC1ock11111111111111111111111111111111" as Address;
const base64 = getBase64Encoder();
const bytesOf = (data: readonly [string, string]) => new Uint8Array(base64.encode(data[0]));
/** A mint's decimals sit at byte 44; its mint authority is an option of 4 bytes and an address at the start. */
const DECIMALS_OFFSET = 44;
/** A token account's amount follows its mint and owner. */
const TOKEN_AMOUNT_OFFSET = 64;

const fraction = (p: Price): Fraction => ({ numerator: String(p.numerator), denominator: String(p.denominator) });
export const clockTime = (data: Uint8Array): bigint => new DataView(data.buffer, data.byteOffset, data.byteLength).getBigInt64(32, true);
const mintAuthority = (data: Uint8Array): Address | null => (new DataView(data.buffer, data.byteOffset).getUint32(0, true) === 0 ? null : getAddressDecoder().decode(data.subarray(4, 36)));
const tokenAmount = (data: Uint8Array | null): bigint | null => (data && data.length >= TOKEN_AMOUNT_OFFSET + 8 ? new DataView(data.buffer, data.byteOffset).getBigUint64(TOKEN_AMOUNT_OFFSET, true) : null);

export type CounterflowAccounts = {
  market: Address;
  router: Market;
  pool: Uint8Array;
  clock: Uint8Array;
  /** The three mints' accounts, in the market's order. */
  mints: readonly Uint8Array[];
  /** The trader's BEAR token account, or null when no trader was named or they hold none. */
  holding: Uint8Array | null;
  slot: number;
};

/** The market's figures from its accounts, with `integratorBps` the integrator fee a QUOTE → BEAR swap pays (0 unless QUOTE is a fee mint). */
export function counterflowView(read: CounterflowAccounts, { integratorBps }: { integratorBps: number }): CounterflowMarket {
  const [quote, x, bear] = marketMints(read.router) as [Address, Address, Address];
  const decimals = { quote: read.mints[0]![DECIMALS_OFFSET]!, x: read.mints[1]![DECIMALS_OFFSET]!, bear: read.mints[2]![DECIMALS_OFFSET]! };
  const now = clockTime(read.clock);
  const authority = mintAuthority(read.mints[2]!);
  const supports = read.router.supportsExactOut;
  const parsed = readPool(read.pool);
  const base = {
    market: read.market,
    pool: read.router.marketState,
    slot: read.slot,
    clock: Number(now),
    roles: { quote, x, bear },
    decimals,
    supports_exact_out: supports,
    bear_mint_authority: authority,
    bear_authority_is_pool: authority === read.router.marketState,
  };
  if (!parsed.ok) {
    const zero = { numerator: "0", denominator: "1" };
    return {
      ...base,
      unknown: parsed.reason,
      kind: -1,
      rent_pool: false,
      exact_out: [],
      x_price: zero,
      seed_price: zero,
      bear_price: zero,
      bear_outstanding: "0",
      load: zero,
      kappa_bps: 0,
      r_max_bps: 0,
      fee_bps: 0,
      regime: "tracking",
      capacity_left: "0",
      capacity_left_typed: "0",
      rent: null,
    };
  }
  const pool = parsed.pool;
  const held = tokenAmount(read.holding);
  const f = poolFigures(pool, { quoteDecimals: decimals.quote, xDecimals: decimals.x, now, holding: held && held > 0n ? held : null });
  const mints = [quote, x, bear];
  const exactOut = mints.flatMap((input, i) => mints.flatMap((output, o) => (takesExactOut(pool, supports, i, o) ? [{ input, output }] : [])));
  return {
    ...base,
    unknown: null,
    kind: pool.kind,
    rent_pool: pool.rent !== null,
    exact_out: exactOut,
    x_price: fraction(f.xPrice),
    seed_price: fraction(f.seedPrice),
    bear_price: fraction(f.bearPrice),
    bear_outstanding: String(f.bearOutstanding),
    load: fraction(f.load),
    kappa_bps: Number(pool.kappaBps),
    r_max_bps: Number(pool.rMaxBps),
    fee_bps: Number(pool.feeBps),
    regime: f.regime,
    capacity_left: String(f.capacityLeft),
    capacity_left_typed: String(capacityTyped(f.capacityLeft, integratorBps)),
    rent: pool.rent && f.rent ? rentView(pool, f.rent) : null,
  };
}

/** The capacity left as the trade box's amount, which is everything that leaves the wallet: Pipeline's fee and any integrator fee on top. */
export const capacityTyped = (capacity: bigint, integratorBps: number): bigint => (capacity === 0n ? 0n : capacity + feeOf(capacity, PIPELINE_RATE_BPS) + feeOf(capacity, integratorBps));

function rentView(pool: Pool, rent: NonNullable<ReturnType<typeof poolFigures>["rent"]>): CounterflowMarket["rent"] {
  const tail = pool.rent!;
  return {
    per_day: fraction(rent.perDay),
    stopped: rent.stopped,
    stops_at: rent.stopsAt === null ? null : Number(rent.stopsAt),
    stops_after_first_short: rent.stopsAfterFirstShort === null ? null : Number(rent.stopsAfterFirstShort),
    units_per_atom: tail.c === 0n ? { numerator: String(tail.s), denominator: "1" } : { numerator: String(rent.accrued), denominator: String(tail.c * (1n << 64n)) },
    starting_units_per_atom: String(tail.s),
    holding: rent.holding
      ? { atoms: String(rent.holding.atoms), units: String(rent.holding.units), value_quote: String(rent.holding.valueQuote), starting_atoms: fraction(rent.holding.startingAtoms) }
      : null,
  };
}

/** Reads a Counterflow market's accounts on `rpc`: its router account and mints, then its pool, the clock and the trader's BEAR at one slot. */
export async function readCounterflowAccounts(rpc: Rpc<SolanaRpcApi>, marketAddress: string, trader: Address | null): Promise<CounterflowAccounts> {
  const market = address(marketAddress);
  const [account] = (await rpc.getMultipleAccounts([market], { encoding: "base64", commitment: "confirmed" }).send()).value;
  const router = account ? decodeMarket(bytesOf(account.data)) : null;
  if (!router) throw new HTTPException(404, { message: "Aviary knows no market created through Pipeline at this address." });
  const mints = marketMints(router);
  if (router.strategyProgram !== COUNTERFLOW.program || mints.length !== 3) throw new HTTPException(404, { message: "This market is not a Counterflow market." });
  const bear = mints[COUNTERFLOW.bearMintIndex]!;
  const holdingAccount = trader ? (await findAssociatedTokenPda({ owner: trader, mint: bear, tokenProgram: TOKEN_PROGRAM_ADDRESS }))[0] : null;
  const wanted = [router.marketState, CLOCK_SYSVAR, ...mints, ...(holdingAccount ? [holdingAccount] : [])];
  const read = await rpc.getMultipleAccounts(wanted, { encoding: "base64", commitment: "confirmed" }).send();
  const [pool, clock, ...rest] = read.value;
  if (!pool || !clock || rest.slice(0, 3).some((m) => !m)) throw new HTTPException(503, { message: "This market's pool or mints could not be read. Try again in a moment." });
  return {
    market,
    router,
    pool: bytesOf(pool.data),
    clock: bytesOf(clock.data),
    mints: rest.slice(0, 3).map((m) => bytesOf(m!.data)),
    holding: holdingAccount && rest[3] ? bytesOf(rest[3].data) : null,
    slot: Number(read.context.slot),
  };
}
