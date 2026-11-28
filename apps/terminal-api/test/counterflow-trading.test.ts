// Counterflow's rules in Aviary's trading path (#235): a pool the program would not load is neither
// quoted nor traded, a fixed output only in the directions the pool takes it, and MintKappa names the
// most that can be bought only to a trader paying in QUOTE. The pool and the Clock are the recorded
// devnet bytes (test/fixtures/counterflow-pools.json), served by a stand-in for the RPC's one read.
import { decodeMarket, marketMints, marketViewFromMarket, TOKEN_PROGRAM_ADDRESS } from "@pipeline-sol/sdk";
import { address, type Rpc, type SolanaRpcApi } from "@solana/kit";
import { describe, expect, it } from "vitest";
import type { Failure } from "../src/contract";
import { counterflowTrading } from "../src/products/counterflow/trading";
import type { TradeMarket } from "../src/trading/market";
import recorded from "./fixtures/counterflow-pools.json";

type Recorded = { slot: number; market: string; marketData: string; poolData: string; clock: string; mints: { address: string; decimals: number }[] };
const bytes = (b64: string) => new Uint8Array(Buffer.from(b64, "base64"));

/** The market as a trade reads it, and a stand-in RPC that answers the rules' one read with `pool` and the Clock. */
function setUp(r: Recorded, pool: Uint8Array | null = bytes(r.poolData)) {
  const router = decodeMarket(bytes(r.marketData))!;
  const mints = marketMints(router);
  const market: TradeMarket = {
    address: address(r.market),
    market: router,
    view: marketViewFromMarket(address(r.market), router, mints.map(() => TOKEN_PROGRAM_ADDRESS)),
    mints: mints.map((m, i) => ({ address: m, tokenProgram: TOKEN_PROGRAM_ADDRESS, decimals: r.mints[i]!.decimals, transferHook: null })),
  };
  const account = (data: Uint8Array) => ({ data: [Buffer.from(data).toString("base64"), "base64"] });
  const rpc = { getMultipleAccounts: () => ({ send: async () => ({ context: { slot: BigInt(r.slot) }, value: [pool ? account(pool) : null, account(bytes(r.clock))] }) }) } as unknown as Rpc<SolanaRpcApi>;
  return { market, rpc };
}
const kappa: Failure = { class: "strategy_refused", sentence: "", name: "MintKappa", number: 6004, message: null, program: "9jd6k8HQkcU2jxe2AcTZVLDGccbo3S8Py6e6E6Aee7QP", raw: "" };

describe("Counterflow's trading rules", () => {
  it("refuse a pool the program would not load, saying so", async () => {
    const unknown = bytes(recorded.three.poolData);
    unknown[342] = 0x43;
    const { market, rpc } = setUp(recorded.three, unknown);
    const rules = await counterflowTrading.read(rpc, market, { integratorBps: () => 0 });
    expect(rules.refusal).toMatch(/status byte is 0x43.*Aviary neither prices nor trades a pool it does not know\.$/);
    const missing = setUp(recorded.three, null);
    expect((await counterflowTrading.read(missing.rpc, missing.market, { integratorBps: () => 0 })).refusal).toMatch(/could not be read/);
  });

  it("let a known pool trade, with a fixed output only where the pool takes it", async () => {
    const three = setUp(recorded.three);
    const rules = await counterflowTrading.read(three.rpc, three.market, { integratorBps: () => 0 });
    expect(rules.refusal).toBeNull();
    expect(rules.exactOut(0, 1)).toEqual({ ok: false, sentence: "This market only takes trades with a fixed input amount." });
    const rent = setUp(recorded.rent);
    const rentRules = await counterflowTrading.read(rent.rpc, rent.market, { integratorBps: () => 0 });
    expect(rentRules.exactOut(0, 1)).toEqual({ ok: true });
    expect(rentRules.exactOut(0, 2)).toEqual({ ok: false, sentence: "This pair only takes trades with a fixed input amount." });
    expect([rentRules.clocked(0, 2), rentRules.clocked(0, 1), rentRules.minSlippageBps(2, 0)]).toEqual([true, false, 1]);
  });

  it("name the most that can be bought only to a trader paying in QUOTE", async () => {
    const wsol = setUp(recorded.wsol);
    const rules = await counterflowTrading.read(wsol.rpc, wsol.market, { integratorBps: () => 50 });
    expect(rules.explain(kappa, { input: 0 })).toBe("Shorting capacity is nearly full. The most you can buy now is 0.730856201 SOL, fees included.");
    expect(rules.explain(kappa, { input: 1 })).toBe("Shorting capacity is nearly full. The market's Counterflow panel shows how much is left.");
  });
});
