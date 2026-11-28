// Counterflow's words on its market pages (#235; docs/spec/pipescope-counterflow.md): the risks and the
// trust flags its terminal guide asks a terminal to show, "briefly and without softening", in one place.
// They are a third party's account of its own program, checked against devnet where they could be.

/** The one wallet that can upgrade Counterflow's program on devnet, as its guide names it. */
export const COUNTERFLOW_UPGRADE_AUTHORITY = "GtsiYf3HbWVbxp29jR3e8SNmypndVBbrA862bfwFPxzq";

/** The guide's risks of every Counterflow market. */
export const COUNTERFLOW_RISKS: readonly string[] = [
  "Shorts make X more volatile: 19% more price impact at the default mint cap, up to 1.9 times at the default limit, for pumps and dumps alike.",
  "Shorting capacity is about 3.7% of the pool's QUOTE side at the defaults, and one holder can take all of it.",
  "After a large fall in X, BEAR stops tracking: buying is refused, and later sellers get more per BEAR than earlier ones.",
  "BEAR cannot be liquidated, and without rent pays no funding; X traders bear its cost through reduced depth.",
  "Every direction, buying and selling BEAR included, moves X's price, so every trade can be sandwiched: the trade box always sets a minimum output, or in exact out a maximum input.",
  "Liquidity is locked; nobody can withdraw it, the creator included.",
  "Every trade needs Pipeline's router; if it breaks or is upgraded badly, BEAR holders cannot exit. Pipeline and Counterflow are each upgradeable by one key, devnet-only and unaudited.",
  "A freeze authority on QUOTE or a classic X could freeze the pool's vaults.",
];

/** The guide's further risks of a pool with rent. */
export const COUNTERFLOW_RENT_RISKS: readonly string[] = [
  "BEAR is diluted every second, whichever way X moves: at 2% a day a BEAR stands for about 87% of what it did after a week, 55% after 30 days and 13.5% after 100. A position gains only if X falls by more than the rent takes.",
  "Rent stops only 24·ln 2 / rate after the market's first Short, the same date for every holder.",
  "Unsold rent owed to the fee recipient uses shorting capacity until sold.",
  "A quote is true for its second only: a sale of BEAR landing later pays less, by the rent for the delay.",
];
