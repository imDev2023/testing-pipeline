// Counterflow's part of Aviary's API (#235; docs/spec/pipescope-counterflow.md):
// `GET /v1/markets/{market}/counterflow?trader=` reads a Counterflow market's pool and the cluster's
// clock at one slot, and the trader's BEAR with them, and answers every figure its terminal guide has
// a terminal show, worked out in integers (./pool). Large integers travel as decimal strings and
// prices as a numerator and a denominator, so nothing is lost to a JavaScript number before display.
import { z } from "zod";

/** Counterflow's fixed values, for the pages too. */
export { COUNTERFLOW } from "./config";

const Address = z.string().min(32).max(44);
const Amount = z.string().regex(/^\d+$/);
const Unix = z.number().int();

/** A price, or another share, kept as a fraction until it is written. */
export const Fraction = z.object({ numerator: Amount, denominator: Amount });
export type Fraction = z.infer<typeof Fraction>;

/** A direction between two of the market's mints, by address. */
export const Direction = z.object({ input: Address, output: Address });
export type Direction = z.infer<typeof Direction>;

export const CounterflowHolding = z.object({
  /** The BEAR atoms the trader holds: the balance, which does not shrink. */
  atoms: Amount,
  /** The units of short exposure they stand for now, which selling them burns. */
  units: Amount,
  /** What those units are worth at the tracking price, in QUOTE atoms, before the sale's price impact and the pool's fee. */
  value_quote: Amount,
  /** The units as BEAR atoms at the starting rate: how much of a first-day holding of the same balance is left. */
  starting_atoms: Fraction,
});
export type CounterflowHolding = z.infer<typeof CounterflowHolding>;

export const CounterflowRent = z.object({
  /** The rent a day, as a fraction of a whole: `86,400·(x + x²/2)` with `x = rho/2^64`. */
  per_day: Fraction,
  stopped: z.boolean(),
  /** When rent stops, unix seconds; null once stopped, and while no BEAR is outstanding. */
  stops_at: Unix.nullable(),
  /** While no BEAR is outstanding: how many seconds after the next Short rent will stop. */
  stops_after_first_short: z.number().int().nullable(),
  /** What one BEAR atom stands for now, in units, as a fraction; one unit is what one atom stood for at a starting rate of one. */
  units_per_atom: Fraction,
  /** The units one BEAR atom stood for at the start. */
  starting_units_per_atom: Amount,
  /** The trader's BEAR, when a trader was named and holds any. */
  holding: CounterflowHolding.nullable(),
});
export type CounterflowRent = z.infer<typeof CounterflowRent>;

/** A Counterflow market as its terminal guide has a terminal show it. */
export const CounterflowMarket = z.object({
  market: Address,
  pool: Address,
  slot: z.number().int(),
  /** The cluster's clock at that slot: the second a swap landing in the next block runs at. */
  clock: Unix,
  /** Null when the pool passes the program's load rule; otherwise why Aviary neither prices nor trades it. */
  unknown: z.string().nullable(),
  /** The roles, read from the market: QUOTE is mint 0, X mint 1, and BEAR, mint 2, shorts X. */
  roles: z.object({ quote: Address, x: Address, bear: Address }),
  decimals: z.object({ quote: z.number().int(), x: z.number().int(), bear: z.number().int() }),
  /** The pool's kind (0 not seeded, 1 seeded, 2 created and seeded at once) and its two capabilities. */
  kind: z.number().int(),
  rent_pool: z.boolean(),
  supports_exact_out: z.boolean(),
  /** The directions that take a fixed output here; empty where none does. */
  exact_out: z.array(Direction),
  /** X's price from the pool, QUOTE per X; the seed price; and one BEAR's price in the tracking regime, QUOTE per BEAR. */
  x_price: Fraction,
  seed_price: Fraction,
  bear_price: Fraction,
  /** BEAR outstanding, in BEAR atoms (on a pool with rent, the tail's C, never the pool's N). */
  bear_outstanding: Amount,
  /** The short book as a share of the pool, and the mint cap and the limit it is compared with. */
  load: Fraction,
  kappa_bps: z.number().int(),
  r_max_bps: z.number().int(),
  fee_bps: z.number().int(),
  regime: z.enum(["tracking", "capacity"]),
  /** The largest QUOTE amount a QUOTE → BEAR swap's market amount may be now, in QUOTE atoms: what the pool receives. */
  capacity_left: Amount,
  /** The same with Pipeline's fee and any integrator fee on top: the most a trader can type in the trade box. */
  capacity_left_typed: Amount,
  /** BEAR's mint authority, which the program sets to the pool, and whether it is that pool. */
  bear_mint_authority: Address.nullable(),
  bear_authority_is_pool: z.boolean(),
  rent: CounterflowRent.nullable(),
});
export type CounterflowMarket = z.infer<typeof CounterflowMarket>;
