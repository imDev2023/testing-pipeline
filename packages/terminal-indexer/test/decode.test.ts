// The router's swap event in each layout it has emitted (#464). Pipeline 0.7.1, live on devnet
// since slot 536,336,352, adds `integrator_fee_mint`: an integrator can be paid in the output mint,
// out of what the trader received. A trade's row records that mint (#465), so every swap is indexed,
// whichever mint paid its integrator. The fixtures are devnet swaps recorded after the upgrade:
// `swap-0.7.json` pays its integrator on top of the input, and `swap-0.7-output-fee.json` out of a
// sale's SOL.
import { readFileSync } from "node:fs";
import { decodeEvent, PIPELINE_PROGRAM_ADDRESS, type SwapEvent } from "@pipeline-sol/sdk";
import { getBase58Encoder } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { accountKeysOf, decodeRouterEvents, type RawTransaction } from "../src/decode";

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

describe("decodeRouterEvents", () => {
  it("reads a devnet swap in router 0.7.1's layout whose integrator was paid on top of the input", () => {
    const raw = fixture("swap-0.7.json");
    const swap = swapOf(raw);
    expect(swap.integratorFee).toBeGreaterThan(0n);
    expect(swap.integratorFeeMint).toBe(swap.inputMint);
    const { events, unknown } = decodeRouterEvents(raw);
    expect(unknown).toEqual([]);
    expect(events.map(({ event }) => event.data)).toContainEqual(swap);
  });

  it("reads a devnet swap whose integrator was paid out of the output, naming the output mint, at its place among the events", () => {
    const raw = fixture("swap-0.7-output-fee.json");
    const swap = swapOf(raw);
    expect(swap).toMatchObject({ integratorFee: 27_998_840n, integratorFeeMint: swap.outputMint });
    const { events, unknown } = decodeRouterEvents(raw);
    expect(unknown).toEqual([]);
    expect(events.filter(({ event }) => event.type === "Swap")).toEqual([{ eventIndex: 0, event: { type: "Swap", data: swap } }]);
  });

  it("reads a swap from before the integrator's fee mint (router 0.3 to 0.6) as paying its integrator in the input", () => {
    const { events, unknown } = decodeRouterEvents(fixture("swap.json"));
    expect(unknown).toEqual([]);
    const data = events[0]!.event.data as SwapEvent;
    expect(data.integratorFeeMint).toBe(data.inputMint);
  });
});
