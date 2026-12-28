// A launch curve's shape on devnet (#305; docs/spec/pipescope-launches.md, The curve's shape;
// PIPESCOPE-269): for every curve on its line of each readable kind (Pipeline UBC 1.5, the
// launch, perp and gacha curves), the price now Aviary draws from `GET /v1/markets/{market}/launch`'s `curve` agrees
// with the router's own price for the market to four significant figures, within one in the fourth. The
// router's price is the geometric mean of the prices of a small buy and of selling its tokens back, each
// as the strategy prices it through Aviary's `GET /v1/quote` (its `pipeline_quote`, simulated): the
// strategy's own fees, taken on the way in and on the way out, cancel in the mean, and so does the
// buy's own move to first order. Devnet must hold a curve of each kind on its line that has sold at
// least what the probe buys, since selling back needs it: UBC's from `tests/terminal-e2e/demo/ubc-launch.ts
// create` and a buy, the others MetalLegBob's and Heisenburgirs's own. A curve that has sold less is left out,
// and so is a stranded one, which its program no longer quotes (UBC 1.5 refuses 1.4's curves; #471).
//
// RECORD_LAUNCH_CURVES=1 also writes each curve's account, read at `confirmed` right after its quotes,
// with the quotes, to apps/terminal-api/test/fixtures/launch-curves.json, where the launch-curve module's
// unit tests check the same agreement in CI.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { address, createSolanaRpc } from "@solana/kit";
import { Quote, type Market, type MarketLaunch } from "terminal-api/contract";
import { curveFigures, shapeOf, ticksApart } from "terminal-api/launch-curve";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LocalApi } from "./localApi";

const ready = Boolean(process.env.RPC_URL && process.env.TEST_DATABASE_URL);

const KINDS: Record<string, string> = {
  ETrmUegraeyB7B6fXBfANmV7w9aEwM3wUEUzFHqo5zAb: "Pipeline UBC",
  "4scUVyL9JbLjvkppBk8PYNGRPMCQfp7ppdBFkthDYPLA": "the launch curve",
  "4LHmX6x7xgB2eNeuRsuF3U3huhFoyfYeddRLzsBwzvPc": "the perp-backed curve",
  "2TmcmquxnCB8AHoLmLJFYxZnVQdm9pREMEsmHqByQq7G": "the gacha curve",
};
/** The share of the curve's quote reserve a probe buy spends: small enough that its move cancels in the mean, large enough that its tokens price to more figures than four. */
const PROBE_SHARE = 1_000n;

describe.skipIf(!ready)("a launch curve's price now, as the router prices the market (#305)", () => {
  const api = new LocalApi(8868);
  const live: { market: Market; launch: NonNullable<MarketLaunch["launch"]> }[] = [];
  beforeAll(async () => {
    await api.start();
    await api.reconcile();
    for (const market of (await api.markets()).filter((m) => KINDS[m.strategy])) {
      const read = await api.launch(market.address);
      if (read.launch?.stage === "on-curve" && read.launch.curve.quote !== null && !read.launch.stranded) live.push({ market, launch: read.launch });
    }
  }, 900_000);
  afterAll(() => api.dispose());

  async function quote(market: string, inputMint: string, outputMint: string, amount: bigint): Promise<Quote> {
    const response = await fetch(`${api.url}/v1/quote?market=${market}&input_mint=${inputMint}&output_mint=${outputMint}&amount=${amount}`);
    if (!response.ok) throw new Error(`a quote on ${market} answered ${response.status}: ${await response.text()}`);
    return Quote.parse(await response.json());
  }

  it("has a curve of each readable kind on its line on devnet", () => {
    console.log(live.map((l) => `${KINDS[l.market.strategy]}: ${l.market.address}`).join("\n"));
    expect(new Set(live.map((l) => KINDS[l.market.strategy]))).toEqual(new Set(Object.values(KINDS)));
  });

  it("draws each one's price now within one in the fourth figure of the router's price", async () => {
    const rows = [];
    const leftOut: string[] = [];
    const recorded: Record<string, unknown> = {};
    for (const { market, launch } of live) {
      const decimals = (mint: string) => market.mints.find((m) => m.mint === mint)!.decimals!;
      const scale = { tokenDecimals: decimals(launch.token_mint), quoteDecimals: decimals(launch.quote_mint) };
      const shape = shapeOf(launch.curve);
      const drawn = curveFigures(shape, scale)!.now.price;
      const probe = (shape.virtualQuote + shape.quote!) / PROBE_SHARE;
      const buy = await quote(market.address, launch.quote_mint, launch.token_mint, probe);
      // Selling the probe's tokens back needs the curve to have sold at least that many (UBC refuses
      // more with CannotFill), so a launch bought from too little to price, or never, is left out.
      if (BigInt(buy.strategy_amount_out) > shape.sold) {
        leftOut.push(`${KINDS[market.strategy]} ${market.address}: ${shape.sold} sold, the probe buys ${buy.strategy_amount_out}`);
        continue;
      }
      const sell = await quote(market.address, launch.token_mint, launch.quote_mint, BigInt(buy.strategy_amount_out));
      // Each in the strategy's own amounts: what went into the market, and what the strategy sent.
      const buyPrice = Number(buy.net_sent) / Number(buy.strategy_amount_out);
      const sellPrice = Number(sell.strategy_amount_out) / Number(sell.net_sent);
      const router = Math.sqrt(buyPrice * sellPrice) * 10 ** (scale.tokenDecimals - scale.quoteDecimals);
      rows.push({ kind: KINDS[market.strategy], market: market.address, drawn: drawn.toPrecision(6), router: router.toPrecision(6), ticks: ticksApart(drawn, router) });
      if (process.env.RECORD_LAUNCH_CURVES) {
        const { value } = await createSolanaRpc(process.env.RPC_URL!).getAccountInfo(address(market.market_state), { encoding: "base64", commitment: "confirmed" }).send();
        recorded[market.address] = {
          strategy: market.strategy,
          market_state: market.market_state,
          ...scale,
          data: value!.data[0],
          buy: { net_sent: buy.net_sent, strategy_amount_out: buy.strategy_amount_out },
          sell: { net_sent: sell.net_sent, strategy_amount_out: sell.strategy_amount_out },
        };
      }
    }
    console.table(rows);
    if (leftOut.length > 0) console.log(`left out, sold too little to sell the probe back:\n${leftOut.join("\n")}`);
    if (process.env.RECORD_LAUNCH_CURVES) {
      const out = join(import.meta.dirname, "../../../apps/terminal-api/test/fixtures/launch-curves.json");
      writeFileSync(out, `${JSON.stringify({ read: `${new Date().toISOString()}, devnet through Aviary's RPC: each curve's account at confirmed and the router's quotes of a buy of a thousandth of its quote reserve and of selling those tokens back, from GET /v1/quote (tests/devnet/src/launch-curve.test.ts)`, markets: recorded }, null, 2)}\n`);
    }
    expect(new Set(rows.map((r) => r.kind)), "a curve of each readable kind priced").toEqual(new Set(Object.values(KINDS)));
    for (const row of rows) expect(row.ticks, `${row.kind} ${row.market}: drawn ${row.drawn}, the router's ${row.router}`).toBeLessThanOrEqual(1);
  }, 300_000);
});
