// The devnet markets the how-to guide links to and shows (#233), in a file that imports nothing, so
// the guide's screenshot run (tests/terminal-e2e/src/guide-screenshots.spec.ts) shoots the very
// markets the guide links.

/**
 * The Aviary Buy Wall AMM's demo market (deployments/devnet.json), the guide's first trade: a strategy of
 * the suite's own with valid metadata, and on 2026-11-28 neither a warn nor a fail from Canary, which got
 * 97.3% back from a small buy sold straight back. Pipeline's own example market was the first choice,
 * until a newcomer test (#233) met its metadata link answering 404 and a warn about its mint authority.
 */
export const FIRST_TRADE_MARKET = "7BctWoaSumdxkMBCXxMum59NV5CZJBvC33SCrcGa5CAK";
/** Its pair, as its page's heading names it: a token that gives no name, so shown by its mint's short address, against SOL. */
export const FIRST_TRADE_PAIR = { base: "9qTA6qhsFwpvDvqMmiQifnQK53ijsoFXYLpH2fJembd7", quote: "SOL" } as const;

/** The Aviary Tax AMM's demo market on devnet, whose panel offers each tax slot's payout (deployments/devnet-demo-tax-amm.json). */
export const KEEPER_JOBS_MARKET = "4oPAw2WtnusKZxW8aprTc1Ldk3MyhiQdBeRFmfGhFJ9c";
/** Its pair, as its page's heading names it. */
export const KEEPER_JOBS_PAIR = { base: "4KA1vmioSNTyGu2fsH1vaUQDMa3cC5jYDdGaRLUcHJdo", quote: "SOL" } as const;
