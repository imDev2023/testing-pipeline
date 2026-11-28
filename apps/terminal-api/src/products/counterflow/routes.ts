// Counterflow's endpoint (#235; docs/spec/pipescope-counterflow.md): a Counterflow market's pool, the
// cluster's clock and, when a trader is named, their BEAR, read at one slot and answered as the figures
// its terminal guide has a terminal show.
import { address, createSolanaRpc } from "@solana/kit";
import type { Hono } from "hono";
import type { AppEnv } from "../../index";
import { integratorFee } from "../../trading/fees";
import { addressOf } from "../../trading/routes";
import { CounterflowMarket } from "./contract";
import { counterflowView, readCounterflowAccounts } from "./read";

export function counterflowRoutes(app: Hono<AppEnv>) {
  app.get("/v1/markets/:market/counterflow", async (c) => {
    const market = addressOf(c.req.param("market"), "market");
    const traderQuery = c.req.query("trader");
    const trader = traderQuery ? address(addressOf(traderQuery, "trader")) : null;
    const read = await readCounterflowAccounts(createSolanaRpc(c.env.RPC_URL), market, trader);
    // A Short pays the integrator fee only when QUOTE is one of Aviary's fee mints (PIPESCOPE-11).
    const fee = integratorFee(c.env.INTEGRATOR_FEE);
    const quote = read.router.mints[0]!;
    return c.json(CounterflowMarket.parse(counterflowView(read, { integratorBps: fee.accounts[quote] ? fee.bps : 0 })));
  });
}
