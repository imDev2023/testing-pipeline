// The create forms' earnings calculator against real devnet trades (#306): for each strategy's fee
// model, a buy and a sale recorded on devnet by scripts/record-earnings-trades.ts, through Aviary's
// hosted API as a trader makes them. Each part the calculator shows for a trade of that size is held
// against what the chain did in that signature, to the lamport: Pipeline's fee and Aviary's in their
// fee accounts' balance changes, what reached the market or left it in its vaults', and each of the
// strategy's own parts in what the market booked to it, read from its state account just before and
// just after the trade.
import { readFileSync } from "node:fs";
import { getAddressDecoder, getBase64Encoder } from "@solana/kit";
import { getTaxMarketDecoder } from "tax-amm-scripts/client/index.ts";
import type { Fees } from "terminal-api/contract";
import { describe, expect, it } from "vitest";
import { buySplit, routerRates, saleSplit } from "@/earnings/split";
import { buyWallModel, counterflowModel, sniperTaxModel, lendingAmmModel, lendingLpFee, taxAmmModel } from "@/earnings/models";
import { readPool, type Pool } from "../../terminal-api/src/products/counterflow/pool";
import { getLendingAmmMarketDecoder } from "lending-amm-scripts/client/index.ts";
import { decodeReserve, lentValue, type ReserveView } from "lending-amm-scripts/kamino.ts";
import { readBuyWallState } from "terminal-api/products/buy-wall";
import type { RecordedTrade } from "../scripts/record-earnings-trades";

/** The trades, each with the rates Aviary's API served when it was made (`GET /v1/fees`), which the calculator reads. */
const { trades } = JSON.parse(readFileSync(`${import.meta.dirname}/fixtures/earnings-trades.json`, "utf8")) as { trades: RecordedTrade[] };
const WSOL = "So11111111111111111111111111111111111111112";
const feesOf = (trade: RecordedTrade) => trade.fees as Fees;
/** Every recorded market is quoted in SOL: Aviary's fee on buys, Pipeline's on a sale out of what it brings back. */
const ratesOf = (trade: RecordedTrade) => routerRates(feesOf(trade), WSOL);

const tradeOf = (model: string, direction: "buy" | "sale") => trades.find((t) => t.model === model && t.direction === direction)!;

type TokenBalance = { accountIndex: number; mint: string; owner?: string; uiTokenAmount: { amount: string } };

/** How the token account `account` changed in the trade's transaction. */
function tokenDelta(trade: RecordedTrade, account: string): bigint {
  const tx = trade.transaction;
  const index = tx.accountKeys.indexOf(account);
  const amount = (list: unknown[]) => BigInt((list as TokenBalance[]).find((b) => b.accountIndex === index)?.uiTokenAmount.amount ?? "0");
  return amount(tx.postTokenBalances) - amount(tx.preTokenBalances);
}

/** The wrapped-SOL accounts the transaction moved, other than the trader's, with how each changed: the vault, Pipeline's fee account and Aviary's. */
function wrappedSolDeltas(trade: RecordedTrade): Map<string, bigint> {
  const tx = trade.transaction;
  const accounts = new Set((([...tx.preTokenBalances, ...tx.postTokenBalances] as TokenBalance[]).filter((b) => b.mint === WSOL)).map((b) => tx.accountKeys[b.accountIndex]!));
  return new Map([...accounts].map((a) => [a, tokenDelta(trade, a)]));
}

const bytes = (b64: string | null) => new Uint8Array(getBase64Encoder().encode(b64!));
const stateBefore = (trade: RecordedTrade) => bytes(trade.before.accounts[trade.market_state]!);
const stateAfter = (trade: RecordedTrade) => bytes(trade.after.accounts[trade.market_state]!);

/** Pipeline's fee account and the vault of a trade, told apart from Aviary's fee account by what is left. */
function routerAccounts(trade: RecordedTrade, vault: string) {
  const deltas = wrappedSolDeltas(trade);
  const aviary = feesOf(trade).fee_mints.find((m) => m.mint === WSOL)!.account;
  const pipeline = [...deltas.keys()].find((a) => a !== vault && a !== aviary);
  return { vault: deltas.get(vault) ?? 0n, aviary: deltas.get(aviary) ?? 0n, pipeline: pipeline ? deltas.get(pipeline)! : 0n };
}

describe("the tax AMM's fee model, on its devnet demo market taxed in SOL", () => {
  const decode = (data: Uint8Array) => getTaxMarketDecoder().decode(data);
  const modelOf = (trade: RecordedTrade) => {
    const market = decode(stateBefore(trade));
    expect(market.taxSide).toBe(1);
    return taxAmmModel({ taxedIn: "quote", buyTaxBps: market.buyTaxBps, sellTaxBps: market.sellTaxBps, recipients: market.recipients, shares: market.shares, burnShareBps: market.burnShareBps });
  };
  const owedDeltas = (trade: RecordedTrade) => {
    const [before, after] = [decode(stateBefore(trade)).owed, decode(stateAfter(trade)).owed];
    return after.map((owed, slot) => owed - before[slot]!);
  };

  it("splits a buy as the router and the market did: Pipeline's fee, Aviary's, and the tax booked to each slot", () => {
    const trade = tradeOf("tax-amm", "buy");
    const model = modelOf(trade);
    const vault = decode(stateBefore(trade)).vaults[1]!;
    const split = buySplit(BigInt(trade.typed), model, ratesOf(trade));
    const chain = routerAccounts(trade, vault);
    expect(split.parts.get("pipeline")!.amount).toBe(chain.pipeline);
    expect(split.parts.get("aviary")!.amount).toBe(chain.aviary);
    expect(split.intoMarket).toBe(chain.vault);
    const owed = owedDeltas(trade);
    for (const [slot, delta] of owed.entries()) expect(split.parts.get(`slot-${slot}`)?.amount ?? 0n, `slot ${slot}`).toBe(delta);
    expect(owed.some((d) => d > 0n)).toBe(true);
  });

  it("splits a sale as the router and the market did: the sell tax booked to each slot, Pipeline's fee out of what was sent, no Aviary fee", () => {
    const trade = tradeOf("tax-amm", "sale");
    const model = modelOf(trade);
    const vault = decode(stateBefore(trade)).vaults[1]!;
    const chain = routerAccounts(trade, vault);
    const owed = owedDeltas(trade);
    // What the curve paid for the tokens: what left the vault and the tax that stayed in it.
    const gross = -chain.vault + owed.reduce((a, b) => a + b, 0n);
    const split = saleSplit(gross, model, ratesOf(trade));
    expect(split.intoMarket).toBe(-chain.vault);
    expect(split.parts.get("pipeline")!.amount).toBe(chain.pipeline);
    expect(split.parts.get("aviary")!.amount).toBe(0n);
    expect(chain.aviary).toBe(0n);
    for (const [slot, delta] of owed.entries()) expect(split.parts.get(`slot-${slot}`)?.amount ?? 0n, `slot ${slot}`).toBe(delta);
  });
});

describe("the buy wall AMM's fee model, on its deepest devnet market", () => {
  const decode = (data: Uint8Array) => readBuyWallState(data)!;
  const modelOf = (trade: RecordedTrade) => {
    const market = decode(stateBefore(trade));
    return buyWallModel({ feeBps: Number(market.feeBps), wallSplitBps: Number(market.wallSplitBps) });
  };
  /**
   * What the swap booked to each share of its fee: the designer's, the suite's, the fee recipient's and
   * the buy wall's, which joins idle SOL beside any SOL the cap's trim freed in the same swap; the
   * four add up to the fee the market counted.
   */
  const booked = (trade: RecordedTrade) => {
    const [before, after] = [decode(stateBefore(trade)), decode(stateAfter(trade))];
    const shares = {
      designer: after.feesDesigner - before.feesDesigner,
      suite: after.feesSuite - before.feesSuite,
      wall: after.idleSol - before.idleSol - (after.solTrimmed - before.solTrimmed),
      recipient: after.feesRecipient - before.feesRecipient,
    };
    expect(Object.values(shares).reduce((a, b) => a + b, 0n)).toBe(after.feesCollected - before.feesCollected);
    return shares;
  };
  const expectBooked = (split: ReturnType<typeof buySplit>, trade: RecordedTrade) => {
    const chain = booked(trade);
    for (const [part, delta] of Object.entries(chain)) expect(split.parts.get(part)!.amount, part).toBe(delta);
    expect(chain.recipient).toBeGreaterThan(0n);
  };

  it("splits a buy as the router and the market did: Pipeline's fee, Aviary's, and the fee's four shares", () => {
    const trade = tradeOf("buy-wall", "buy");
    const split = buySplit(BigInt(trade.typed), modelOf(trade), ratesOf(trade));
    const chain = routerAccounts(trade, decode(stateBefore(trade)).solVault);
    expect(split.parts.get("pipeline")!.amount).toBe(chain.pipeline);
    expect(split.parts.get("aviary")!.amount).toBe(chain.aviary);
    expect(split.intoMarket).toBe(chain.vault);
    expectBooked(split, trade);
  });

  it("splits a sale as the router and the market did: the fee's four shares out of what the curve freed, Pipeline's fee out of what was sent", () => {
    const trade = tradeOf("buy-wall", "sale");
    const chain = routerAccounts(trade, decode(stateBefore(trade)).solVault);
    const fee = Object.values(booked(trade)).reduce((a, b) => a + b, 0n);
    const split = saleSplit(-chain.vault + fee, modelOf(trade), ratesOf(trade));
    expect(split.intoMarket).toBe(-chain.vault);
    expect(split.parts.get("pipeline")!.amount).toBe(chain.pipeline);
    expect(split.parts.get("aviary")!.amount).toBe(0n);
    expectBooked(split, trade);
  });
});

describe("the lending AMM's fee model, on a devnet market lending SOL", () => {
  const decode = (data: Uint8Array) => getLendingAmmMarketDecoder().decode(data);
  /** The market's effective reserves before the trade, as its pricing reads them: the other side's reserve, and the lent side's buffer plus its cTokens' value at the reserve's stored rate. */
  const effective = (trade: RecordedTrade) => {
    const market = decode(stateBefore(trade));
    const reserve = decodeReserve(bytes(trade.before.accounts[market.reserve]!)) as ReserveView;
    const lent = market.lentIndex;
    const total = market.reserves[lent]! + lentValue(market.ctokens, reserve);
    return { market, lent: total, other: market.reserves[1 - lent]!, lentVault: market.vaults[lent]!, otherVault: market.vaults[1 - lent]! };
  };
  const curve = (into: bigint, out: bigint, amount: bigint) => (out * amount) / (into + amount);

  it("splits a buy as the router and the market did: Pipeline's fee, Aviary's, and the LP fee the curve did not price", () => {
    const trade = tradeOf("lending-amm", "buy");
    const { market, lent, other, lentVault, otherVault } = effective(trade);
    expect(market.lentIndex).toBe(1);
    const split = buySplit(BigInt(trade.typed), lendingAmmModel({ lpFeeBps: market.lpFeeBps }), ratesOf(trade));
    const chain = routerAccounts(trade, lentVault);
    expect(split.parts.get("pipeline")!.amount).toBe(chain.pipeline);
    expect(split.parts.get("aviary")!.amount).toBe(chain.aviary);
    expect(split.intoMarket).toBe(chain.vault);
    // The curve priced what reached the market less the LP fee shown, and paid out exactly that.
    const lp = split.parts.get("lps")!;
    expect(lp.about).toBe(false);
    expect(lp.amount).toBeGreaterThan(0n);
    expect(curve(lent, other, chain.vault - lp.amount)).toBe(-tokenDelta(trade, otherVault));
  });

  it("charges a sale's LP fee in the token it brings, priced as the curve did, and values it in SOL at the sale's price", () => {
    const trade = tradeOf("lending-amm", "sale");
    const { market, lent, other, lentVault } = effective(trade);
    const tokensIn = BigInt(trade.typed);
    const fee = lendingLpFee(tokensIn, market.lpFeeBps);
    const sent = -tokenDelta(trade, lentVault);
    // The token's LP fee, to the unit: the curve priced the rest and paid out exactly that.
    expect(curve(other, lent, tokensIn - fee)).toBe(sent);
    // In SOL, the calculator values the sale at what the tokens fetch before the fee, and the LP fee at its rate of that: an estimate, within a lamport a thousand.
    const gross = curve(other, lent, tokensIn);
    const split = saleSplit(gross, lendingAmmModel({ lpFeeBps: market.lpFeeBps }), ratesOf(trade));
    expect(split.parts.get("lps")!.about).toBe(true);
    expect(split.intoMarket - sent).toBeLessThanOrEqual(gross / 1_000n);
    expect(sent - split.intoMarket).toBeLessThanOrEqual(gross / 1_000n);
    const chain = routerAccounts(trade, lentVault);
    expect(split.parts.get("pipeline")!.amount - chain.pipeline).toBeLessThanOrEqual(gross / 100_000n + 1n);
    expect(chain.pipeline - split.parts.get("pipeline")!.amount).toBeLessThanOrEqual(gross / 100_000n + 1n);
  });
});

describe("Counterflow's fee model, on its devnet market quoted in wrapped SOL", () => {
  const decode = (data: Uint8Array) => (readPool(data) as { ok: true; pool: Pool }).pool;
  const owed = (trade: RecordedTrade) => decode(stateAfter(trade)).feesOwed - decode(stateBefore(trade)).feesOwed;
  const modelOf = (trade: RecordedTrade) => {
    const pool = decode(stateBefore(trade));
    // A pool with rent books its rent to the same counter, so only a pool without one shows the fee alone.
    expect(pool.rent).toBeNull();
    return counterflowModel({ feeBps: Number(pool.feeBps) });
  };

  it("splits a buy as the router and the pool did: Pipeline's fee, Aviary's, and the pool fee owed to its fee recipient", () => {
    const trade = tradeOf("counterflow", "buy");
    const split = buySplit(BigInt(trade.typed), modelOf(trade), ratesOf(trade));
    const chain = routerAccounts(trade, decode(stateBefore(trade)).vaults[0]);
    expect(split.parts.get("pipeline")!.amount).toBe(chain.pipeline);
    expect(split.parts.get("aviary")!.amount).toBe(chain.aviary);
    expect(split.intoMarket).toBe(chain.vault);
    expect(split.parts.get("recipient")!.amount).toBe(owed(trade));
  });

  it("splits a sale as the router and the pool did: the pool fee out of what the curve freed, Pipeline's fee out of what was sent", () => {
    const trade = tradeOf("counterflow", "sale");
    const chain = routerAccounts(trade, decode(stateBefore(trade)).vaults[0]);
    const split = saleSplit(-chain.vault + owed(trade), modelOf(trade), ratesOf(trade));
    expect(split.intoMarket).toBe(-chain.vault);
    expect(split.parts.get("pipeline")!.amount).toBe(chain.pipeline);
    expect(split.parts.get("recipient")!.amount).toBe(owed(trade));
  });
});

/**
 * A Sniper Tax Launch pool, read at the offsets of its published source's `LaunchPool` (Anchor's
 * 8-byte discriminator first; MajocoReborn/pipeline-sniper-tax-strategy at 9d454a0,
 * programs/sniper-tax/src/state.rs): its quote vault, what it has accrued to the creator and to the
 * protocol, its tax schedule and the protocol's share it recorded at creation.
 */
function sniperPool(data: Uint8Array) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const key = (at: number) => getAddressDecoder().decode(data.subarray(at, at + 32));
  return {
    quoteMint: key(75),
    quoteVault: key(139),
    accruedCreator: view.getBigUint64(219, true),
    accruedProtocol: view.getBigUint64(227, true),
    startBps: view.getUint16(235, true),
    endBps: view.getUint16(237, true),
    durationSecs: view.getUint32(239, true),
    protocolShareBps: view.getUint16(243, true),
    launchTs: view.getBigInt64(253, true),
  };
}

describe("Sniper Tax Launch's fee model, on a devnet pool long past its tax window", () => {
  const before = (trade: RecordedTrade) => sniperPool(stateBefore(trade));
  const after = (trade: RecordedTrade) => sniperPool(stateAfter(trade));
  const modelOf = (trade: RecordedTrade) => {
    const pool = before(trade);
    expect(pool.quoteMint).toBe(WSOL);
    return sniperTaxModel({ startBps: pool.startBps, endBps: pool.endBps, durationSecs: pool.durationSecs, protocolShareBps: pool.protocolShareBps });
  };

  it("splits a buy as the router and the pool did: Pipeline's fee, Aviary's, and the end rate's tax accrued to the creator and the protocol", () => {
    const trade = tradeOf("sniper-tax", "buy");
    const split = buySplit(BigInt(trade.typed), modelOf(trade), ratesOf(trade));
    const chain = routerAccounts(trade, before(trade).quoteVault);
    expect(split.parts.get("pipeline")!.amount).toBe(chain.pipeline);
    expect(split.parts.get("aviary")!.amount).toBe(chain.aviary);
    expect(split.intoMarket).toBe(chain.vault);
    expect(split.parts.get("creator")!.amount).toBe(after(trade).accruedCreator - before(trade).accruedCreator);
    expect(split.parts.get("protocol")!.amount).toBe(after(trade).accruedProtocol - before(trade).accruedProtocol);
    expect(split.parts.get("creator")!.amount).toBeGreaterThan(0n);
  });

  it("takes no tax on a sale: Pipeline's fee out of what the pool sent, and nothing accrued", () => {
    const trade = tradeOf("sniper-tax", "sale");
    const chain = routerAccounts(trade, before(trade).quoteVault);
    const split = saleSplit(-chain.vault, modelOf(trade), ratesOf(trade));
    expect(split.intoMarket).toBe(-chain.vault);
    expect(split.parts.get("pipeline")!.amount).toBe(chain.pipeline);
    expect(split.parts.get("creator")!.amount).toBe(0n);
    expect(split.parts.get("protocol")!.amount).toBe(0n);
    expect(after(trade).accruedCreator).toBe(before(trade).accruedCreator);
    expect(after(trade).accruedProtocol).toBe(before(trade).accruedProtocol);
  });
});
