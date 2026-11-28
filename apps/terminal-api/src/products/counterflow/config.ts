// Counterflow's values in Aviary, in one place (#235; docs/spec/pipescope-counterflow.md). Counterflow is
// a third party's strategy: these are what its program and its terminal guide fix
// (https://gist.github.com/rkatti90/ae33559f9c3aa5d41e03686c489ce9f6), copied here so Aviary reads its
// pools as the program does, and Aviary's own choices about showing them.

export const COUNTERFLOW = {
  /** Counterflow's program on devnet: the strategy every Counterflow market names. */
  program: "9jd6k8HQkcU2jxe2AcTZVLDGccbo3S8Py6e6E6Aee7QP",
  /** The highest rent a pool may charge, per second as a fraction of 2^64: 5% a day. */
  maxRhoPerSecond: 10_675_196_027_843n,
  /** The least pool fee a pool with rent is created with. */
  rentMinFeeBps: 30n,
  /** BEAR's decimals on a pool with rent; elsewhere BEAR has X's. */
  rentBearDecimals: 3,
  /** The roles by mint index, read from the market, never from a launch page: QUOTE, X, and BEAR, which shorts X. */
  quoteMintIndex: 0,
  xMintIndex: 1,
  bearMintIndex: 2,
} as const;

/** Aviary's own choices for trading Counterflow markets (PIPESCOPE-176, PIPESCOPE-177). */
export const COUNTERFLOW_TRADE = {
  /**
   * The least slippage a swap naming BEAR on a pool with rent is built with, in basis points: its quote is
   * true for its second only, and 1 bps covers about 170 seconds of rent at the highest rate (the guide,
   * "Building a swap"), more than a blockhash lives.
   */
  minSlippageBpsOnClock: 1,
} as const;
