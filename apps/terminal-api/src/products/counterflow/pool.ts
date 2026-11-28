// A Counterflow pool as its terminal guide reads it (#235; "Counterflow for integrators", section 3,
// https://gist.github.com/rkatti90/ae33559f9c3aa5d41e03686c489ce9f6): the router's `market_state`,
// an Anchor account owned by Counterflow's program, 345 bytes, or 441 on a pool with rent. Every
// figure is worked out here in integers from the pool's own fields, never from its vaults: with BEAR
// outstanding the vaults overstate X's price. Pure functions of the bytes and the clock, shared by
// the API's market read and its refusals.
import { getAddressDecoder, type Address } from "@solana/kit";
import { COUNTERFLOW } from "./config";

const TWO64 = 1n << 64n;
const B = 10_000n;

/** Anchor's discriminator of the pool account. */
const DISCRIMINATOR = [241, 154, 109, 4, 17, 177, 109, 188];
const PLAIN_SIZE = 345;
const RENT_SIZE = 441;
/** The status byte: the kind in the low six bits, exact-out in the high bit, rent in the one below. */
const EXACT_OUT_BIT = 0x80;
const RENT_BIT = 0x40;
/** Every status a pool the program loads can have; any other is a pool of no known kind. */
const KNOWN_STATUS = new Set([0, 1, 2, 0x80, 0x81, 0x82, 0xc2]);

export type RentTail = {
  /** The rent per second, as a fraction of 2^64. */
  rho: bigint;
  /** The units one BEAR atom stands for at the starting rate. */
  s: bigint;
  /** The floor: rent stops when a BEAR atom stands for `s·2^-k` units. */
  k: number;
  /** BEAR atoms minted and not burned through the pool. */
  c: bigint;
  /** The units those atoms stand for, times 2^64. */
  h: bigint;
  /** The last accrual, unix seconds. */
  t: bigint;
  /** The last time less than one whole unit was owed to the fee recipient. */
  tRs: bigint;
};

export type Pool = {
  mints: [Address, Address, Address];
  vaults: [Address, Address, Address];
  feeRecipient: Address;
  y0: bigint;
  q0: bigint;
  y: bigint;
  /** BEAR outstanding as the pool records it; on a pool with rent, `M`, units of short exposure. */
  n: bigint;
  feesOwed: bigint;
  rMaxBps: bigint;
  kappaBps: bigint;
  feeBps: bigint;
  status: number;
  /** The kind: 0 not seeded, 1 seeded by `create_market`, 2 created and seeded by `pipeline_seed_liquidity`. */
  kind: number;
  exactOut: boolean;
  rent: RentTail | null;
};

export type PoolRead = { ok: true; pool: Pool } | { ok: false; reason: string };

const address = (data: Uint8Array, at: number) => getAddressDecoder().decode(data.subarray(at, at + 32));

/**
 * The pool, read as the program loads it (the guide's load rule, section 3); anything else is a pool
 * Aviary does not know and neither prices nor offers to trade.
 */
export function readPool(data: Uint8Array): PoolRead {
  if (data.length < PLAIN_SIZE || !DISCRIMINATOR.every((b, i) => data[i] === b)) return { ok: false, reason: "This account is not a Counterflow pool." };
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const u64 = (at: number) => view.getBigUint64(at, true);
  const u16 = (at: number) => BigInt(view.getUint16(at, true));
  const status = data[342]!;
  if (!KNOWN_STATUS.has(status)) return { ok: false, reason: `This pool's status byte is 0x${status.toString(16)}, which no Counterflow pool has.` };
  const pool: Pool = {
    mints: [address(data, 8), address(data, 40), address(data, 72)],
    vaults: [address(data, 104), address(data, 136), address(data, 168)],
    feeRecipient: address(data, 232),
    y0: u64(296),
    q0: u64(304),
    y: u64(312),
    n: u64(320),
    feesOwed: u64(328),
    rMaxBps: u16(336),
    kappaBps: u16(338),
    feeBps: u16(340),
    status,
    kind: status & 0x3f,
    exactOut: (status & EXACT_OUT_BIT) !== 0,
    rent: null,
  };
  if (!(status & RENT_BIT)) return { ok: true, pool };
  const unknown = { ok: false, reason: "This pool's rent does not pass the program's own load rule, so the program refuses it." } as const;
  if (data.length !== RENT_SIZE || data[345] !== 1 || data.subarray(403, RENT_SIZE).some((b) => b !== 0)) return unknown;
  const rent: RentTail = { rho: u64(346), s: u64(354), k: data[362]!, c: u64(363), h: u64(371) + (u64(379) << 64n), t: view.getBigInt64(387, true), tRs: view.getBigInt64(395, true) };
  const floor = rent.k <= 64 ? rent.s * (1n << BigInt(64 - rent.k)) : 0n;
  const passes =
    rent.rho >= 1n &&
    rent.rho <= COUNTERFLOW.maxRhoPerSecond &&
    pool.feeBps >= COUNTERFLOW.rentMinFeeBps &&
    rent.s >= 1n &&
    rent.s < 1n << 63n &&
    rent.k <= 64 &&
    rent.h <= pool.n * TWO64 &&
    (rent.c !== 0n || rent.h === 0n) &&
    (rent.c * rent.s >= TWO64 || rent.h <= rent.c * rent.s * TWO64) &&
    rent.h >= rent.c * floor;
  return passes ? { ok: true, pool: { ...pool, rent } } : unknown;
}

/** A price kept as a fraction until it is written: QUOTE per one whole token. */
export type Price = { numerator: bigint; denominator: bigint };

export type Figures = {
  /** X's price now, `k/y²`, in QUOTE per X. */
  xPrice: Price;
  /** X's price at seeding, `q0/y0`. */
  seedPrice: Price;
  /** One whole BEAR's price in the tracking regime (in the capacity regime, the next BEAR sold). */
  bearPrice: Price;
  /** BEAR outstanding, in BEAR atoms: the pool's `N`, or on a pool with rent its `C`. */
  bearOutstanding: bigint;
  /** The short book as a share of the pool, `N·y³/y0⁴`, as a price-like fraction. */
  load: Price;
  regime: "tracking" | "capacity";
  /** The largest QUOTE amount a QUOTE → BEAR swap's `amount_in` may be now, in atoms; 0 when shorts are closed or full. */
  capacityLeft: bigint;
  rent: RentFigures | null;
};

export type RentFigures = {
  /** `H` accrued to `now`, as the program accrues it at the start of every operation. */
  accrued: bigint;
  /** The rent a day, `86,400·(x + x²/2)` with `x = rho/2^64`, as a fraction. */
  perDay: Price;
  /** Rent has fallen to the floor and stays stopped while any BEAR is outstanding. */
  stopped: boolean;
  /** When rent stops, unix seconds; null once stopped, and while no BEAR is outstanding. */
  stopsAt: bigint | null;
  /** While no BEAR is outstanding: how many seconds after the next Short rent will stop. */
  stopsAfterFirstShort: bigint | null;
  /** What a holding of BEAR atoms stands for now, when one was asked about. */
  holding: Holding | null;
};

export type Holding = {
  atoms: bigint;
  /** The units the holding stands for, which is what selling it burns. */
  units: bigint;
  /** What those units are worth at the tracking price, in QUOTE atoms, before the sale moves the price and the pool's fee. */
  valueQuote: bigint;
  /** The units as BEAR atoms at the starting rate, `units / S`: how much of a first-day holding is left. */
  startingAtoms: Price;
};

const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;
const pow10 = (n: number) => 10n ** BigInt(n);

/** `(2^64 − rho)^e` in 64-bit fixed point, every product rounded down, as the program works it out. */
export function decay(rho: bigint, e: bigint): bigint {
  let d = TWO64;
  let b = TWO64 - rho;
  while (e > 0n && d > 0n) {
    if (e & 1n) d = (d * b) / TWO64;
    e /= 2n;
    if (e > 0n) b = (b * b) / TWO64;
  }
  return d;
}

/** `H` accrued to `now` (the guide, section 3, "Prices", step 1). */
export function accrue(rent: RentTail, now: bigint): bigint {
  const floor = rent.s * (1n << BigInt(64 - rent.k));
  if (now <= rent.t || rent.c === 0n || rent.h <= rent.c * floor) return rent.h;
  const accrued = (rent.h * decay(rent.rho, now - rent.t)) / TWO64;
  return accrued > rent.c * floor ? accrued : rent.c * floor;
}

/** Every figure the guide has a terminal show, from the pool, its two decimals and the cluster's clock. */
export function poolFigures(pool: Pool, { quoteDecimals, xDecimals, now, holding }: { quoteDecimals: number; xDecimals: number; now: bigint; holding: bigint | null }): Figures {
  const { y0, q0, y, n } = pool;
  const k = y0 * q0;
  const y04 = y0 ** 4n;
  const xPrice = { numerator: k * pow10(xDecimals), denominator: y * y * pow10(quoteDecimals) };
  const seedPrice = { numerator: q0 * pow10(xDecimals), denominator: y0 * pow10(quoteDecimals) };
  const tracking = n === 0n || n * y ** 3n <= (pool.rMaxBps * y04) / B;
  // In the capacity regime the next BEAR sold is priced at the y where the limit was reached.
  const yPriced = tracking ? y : cbrt((pool.rMaxBps * y04) / B / n);
  const rent = pool.rent ? rentFigures(pool, pool.rent, now, holding, yPriced) : null;
  // One BEAR atom stands for one unit without rent; with it, H'/(C·2^64) units, or S while none is outstanding.
  const perAtom: Price = !pool.rent ? { numerator: 1n, denominator: 1n } : pool.rent.c === 0n ? { numerator: pool.rent.s, denominator: 1n } : { numerator: rent!.accrued, denominator: pool.rent.c * TWO64 };
  const bearDecimals = pool.rent ? COUNTERFLOW.rentBearDecimals : xDecimals;
  return {
    xPrice,
    seedPrice,
    bearPrice: { numerator: q0 * yPriced * yPriced * perAtom.numerator * pow10(bearDecimals), denominator: y0 ** 3n * perAtom.denominator * pow10(quoteDecimals) },
    bearOutstanding: pool.rent ? pool.rent.c : n,
    load: { numerator: n * y ** 3n, denominator: y04 },
    regime: tracking ? "tracking" : "capacity",
    capacityLeft: tracking ? capacityLeft(pool) : 0n,
    rent,
  };
}

/** The integer cube root, rounded down. */
function cbrt(v: bigint): bigint {
  if (v < 2n) return v;
  let x = 1n << BigInt(Math.ceil(v.toString(2).length / 3));
  for (;;) {
    const next = (2n * x + v / (x * x)) / 3n;
    if (next >= x) break;
    x = next;
  }
  while (x ** 3n > v) x--;
  while ((x + 1n) ** 3n <= v) x++;
  return x;
}

/** `ln(numerator/denominator)` for a ratio of two big integers, kept accurate by scaling both to doubles first. */
function lnRatio(numerator: bigint, denominator: bigint): number {
  const shift = Math.max(numerator.toString(2).length, denominator.toString(2).length) - 60;
  const scale = (v: bigint) => Number(shift > 0 ? v >> BigInt(shift) : v);
  return Math.log(scale(numerator) / scale(denominator));
}

function rentFigures(pool: Pool, rent: RentTail, now: bigint, holding: bigint | null, yPriced: bigint): RentFigures {
  const accrued = accrue(rent, now);
  const floor = rent.c * rent.s * (1n << BigInt(64 - rent.k));
  // The rent per second as a rate, −ln(1 − rho/2^64), which is exact enough in a double for a date.
  const perSecond = -Math.log1p(-Number(rent.rho) / 2 ** 64);
  const stopped = rent.c > 0n && accrued <= floor;
  const stopsAt = rent.c === 0n || stopped ? null : now + BigInt(Math.ceil(lnRatio(accrued, floor) / perSecond));
  const units = holding !== null && rent.c > 0n ? (holding * accrued) / (rent.c * TWO64) : null;
  return {
    accrued,
    perDay: { numerator: 86_400n * (2n * rent.rho * TWO64 + rent.rho * rent.rho), denominator: 2n * TWO64 * TWO64 },
    stopped,
    stopsAt,
    stopsAfterFirstShort: rent.c === 0n ? BigInt(Math.round((rent.k * Math.LN2) / perSecond)) : null,
    holding:
      holding === null
        ? null
        : { atoms: holding, units: units ?? 0n, valueQuote: ((units ?? 0n) * pool.q0 * yPriced * yPriced) / pool.y0 ** 3n, startingAtoms: { numerator: units ?? 0n, denominator: rent.s } },
  };
}

/**
 * The capacity left before the mint cap in closed form (the guide, section 3, "Liquidity"): never above
 * the exact figure, below it by at most two units. It is what the pool receives, Pipeline's fee on top.
 */
function capacityLeft({ y0, q0, y, n, kappaBps, feeBps }: Pool): bigint {
  const y04 = y0 ** 4n;
  if (n * y ** 3n >= (kappaBps * y04) / B) return 0n;
  const xReal = y - (n * y ** 4n) / y04;
  if (xReal <= 0n) return 0n;
  const qRequired = ceilDiv(q0 * (y04 + 2n * n * y ** 3n), y * y0 ** 3n);
  const qCap = (y0 * q0 * (B + 2n * kappaBps) * (B - kappaBps)) / (B * B * xReal);
  const net = qCap - qRequired;
  if (net <= 0n) return 0n;
  return ceilDiv((net + 1n) * B, B - feeBps) - 1n;
}

/**
 * Whether a swap from mint `input` to mint `output` may fix its output (the guide, section 2): only on a
 * pool created with exact-out whose router market recorded `supports_exact_out`, never X ↔ BEAR, and on
 * a pool with rent never a direction that names BEAR. The router's flag alone says nothing per direction.
 */
export function takesExactOut(pool: Pool, supportsExactOut: boolean, input: number, output: number): boolean {
  if (!supportsExactOut || !pool.exactOut || input === output) return false;
  const names = (index: number) => input === index || output === index;
  if (!names(COUNTERFLOW.quoteMintIndex)) return false;
  return !(pool.rent && names(COUNTERFLOW.bearMintIndex));
}
