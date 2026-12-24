// The router's swap event in each layout it has emitted (#464). Pipeline 0.7.1, live on devnet
// since slot 536,336,352, adds `integrator_fee_mint`: an integrator can be paid in the output mint.
// Aviary's trade rows count an integrator fee as paid on top of the input, so a swap whose
// integrator was paid out of the output stays an unknown event, kept and read again by newer code,
// rather than a trade whose amounts would be wrong (#465). The fixtures are devnet swaps recorded
// after the upgrade: `swap-0.7.json` pays its integrator on top of the input, and
// `swap-0.7-output-fee.json` out of a sale's SOL.
import { readFileSync } from "node:fs";
import { decodeEvent, encodeEvent, EVENT_IX_TAG, PIPELINE_PROGRAM_ADDRESS, type SwapEvent } from "@pipeline-sol/sdk";
import { getBase58Decoder, getBase58Encoder } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { accountKeysOf, decodeRouterEvents, keptAside, routerEvent, type RawTransaction } from "../src/decode";

const fixture = (name: string) => JSON.parse(readFileSync(`${import.meta.dirname}/fixtures/${name}`, "utf8")) as RawTransaction;

/** The router's swap event instructions of a transaction, with their events as the SDK decodes them. */
function swapInstructions(raw: RawTransaction) {
  const keys = accountKeysOf(raw);
  return raw
    .meta!.innerInstructions!.flatMap((group) => group.instructions)
    .filter((ix) => keys[ix.programIdIndex] === PIPELINE_PROGRAM_ADDRESS)
    .map((ix) => ({ ix, event: decodeEvent(getBase58Encoder().encode(ix.data)) }))
    .filter(({ event }) => event?.type === "Swap");
}

/** The one swap event of a transaction, as the SDK decodes it. */
function swapOf(raw: RawTransaction): SwapEvent {
  const [only, ...more] = swapInstructions(raw);
  if (!only || more.length) throw new Error("expected one swap event");
  return only.event!.data as SwapEvent;
}

/** `raw` with its one swap event replaced by `data`. */
function withSwap(raw: RawTransaction, data: SwapEvent): RawTransaction {
  const copy = structuredClone(raw);
  swapOf(copy);
  for (const { ix } of swapInstructions(copy)) ix.data = getBase58Decoder().decode(encodeEvent({ type: "Swap", data }));
  return copy;
}

describe("routerEvent", () => {
  it("indexes a devnet swap in router 0.7.1's layout whose integrator was paid on top of the input", () => {
    const raw = fixture("swap-0.7.json");
    const swap = swapOf(raw);
    expect(swap.integratorFee).toBeGreaterThan(0n);
    expect(swap.integratorFeeMint).toBe(swap.inputMint);
    const { events, unknown } = decodeRouterEvents(raw, routerEvent);
    expect(unknown).toEqual([]);
    expect(events.map(({ event }) => event.data)).toContainEqual(swap);
  });

  it("keeps as unknown a devnet swap whose integrator was paid out of the output, at its place among the events", () => {
    const raw = fixture("swap-0.7-output-fee.json");
    const swap = swapOf(raw);
    expect(swap).toMatchObject({ integratorFee: 27_998_840n, integratorFeeMint: swap.outputMint });
    const { events, unknown } = decodeRouterEvents(raw, routerEvent);
    expect(events.filter(({ event }) => event.type === "Swap")).toEqual([]);
    expect(unknown).toEqual([{ eventIndex: 0, data: swapInstructions(raw)[0]!.ix.data, market: swap.market }]);
    expect(keptAside(swap)).toBe(true);
  });

  it("indexes a swap that names the output mint for an integrator fee of nothing", () => {
    const raw = fixture("swap-0.7-output-fee.json");
    const free = withSwap(raw, { ...swapOf(raw), integratorFee: 0n });
    expect(decodeRouterEvents(free, routerEvent).unknown).toEqual([]);
    expect(keptAside({ ...swapOf(raw), integratorFee: 0n })).toBe(false);
  });

  it("names no market for an event the SDK cannot read", () => {
    const raw = structuredClone(fixture("swap-0.7.json"));
    for (const { ix } of swapInstructions(raw)) ix.data = getBase58Decoder().decode(new Uint8Array([...EVENT_IX_TAG, 1, 2, 3]));
    const { events, unknown } = decodeRouterEvents(raw, routerEvent);
    expect(events).toEqual([]);
    expect(unknown).toHaveLength(1);
    expect(unknown[0]).not.toHaveProperty("market");
  });

  it("indexes a swap from before the integrator's fee mint (router 0.3 to 0.6) as paying its integrator in the input", () => {
    const { events, unknown } = decodeRouterEvents(fixture("swap.json"), routerEvent);
    expect(unknown).toEqual([]);
    const data = events[0]!.event.data as SwapEvent;
    expect(data.integratorFeeMint).toBe(data.inputMint);
  });

  it("is the decoder the indexer uses", () => {
    expect(decodeRouterEvents(fixture("swap-0.7-output-fee.json")).unknown).toHaveLength(1);
  });
});
