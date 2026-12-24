// A live room (docs/spec/pipescope-architecture.md, Live rooms; PIPESCOPE-31): the indexer's events
// for it are gathered for LIVE_ROOM_BATCH_MS and sent to every browser in one message, and the room
// tells the indexer when its first viewer arrives and its last one leaves.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LIVE_ROOM_BATCH_MS, ROOM_ANNOUNCE_RETRIES, ROOM_ANNOUNCE_RETRY_MS } from "../src/config";
import { LiveMessage, type LiveEvent } from "../src/contract";
import { RoomCore, type RoomSocket } from "../src/roomCore";

const event = (n: number): LiveEvent => ({
  type: "trade",
  trade: {
    signature: `sig-${n}`,
    event_index: 0,
    slot: 100 + n,
    block_index: 0,
    block_time: "2026-11-23T12:00:00.000Z",
    market: "C5bB3UT6vFGWCqaguWnnhCR9cqn75XYM2PfQqRGR7X3w",
    trader: "9rYtQM57An5FRiVMkE5aZVRMtq5i1uwN3iiAEjRoywCt",
    input_mint: "So11111111111111111111111111111111111111112",
    output_mint: "4gqiCkoxxD72nbXGc7XtxQx4UjBHD3KiJyXpMvEZ6u8c",
    mode: "exact_in",
    net_sent: "1000000",
    received: "241072692",
    pipeline_fee: "2500",
    fee_mint: "So11111111111111111111111111111111111111112",
    integrator: null,
    integrator_fee: "0",
    integrator_fee_mint: "So11111111111111111111111111111111111111112",
    quote_mint: "So11111111111111111111111111111111111111112",
    base_mint: "4gqiCkoxxD72nbXGc7XtxQx4UjBHD3KiJyXpMvEZ6u8c",
    side: "buy",
  },
});

function room() {
  const sockets: (RoomSocket & { received: unknown[] })[] = [];
  const told: string[] = [];
  const core = new RoomCore({
    sockets: () => sockets,
    arrived: async () => void told.push("arrived"),
    left: async () => void told.push("left"),
  });
  const connect = async () => {
    const socket = { received: [] as unknown[], send: (data: string) => void socket.received.push(JSON.parse(data)) };
    sockets.push(socket);
    await core.joined();
    return socket;
  };
  const disconnect = async (socket: RoomSocket) => {
    await core.closed(socket);
    sockets.splice(sockets.indexOf(socket as (typeof sockets)[number]), 1);
  };
  return { core, connect, disconnect, told };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("a live room", () => {
  it("sends what arrives within the batching interval to every browser as one message", async () => {
    const { core, connect } = room();
    const [a, b] = [await connect(), await connect()];
    await core.publish([event(1)]);
    await core.publish([event(2), event(3)]);
    expect(a.received).toEqual([]);
    await vi.advanceTimersByTimeAsync(LIVE_ROOM_BATCH_MS);
    for (const socket of [a, b]) expect(socket.received).toEqual([LiveMessage.parse({ events: [event(1), event(2), event(3)] })]);
    await core.publish([event(4)]);
    await vi.advanceTimersByTimeAsync(LIVE_ROOM_BATCH_MS);
    expect(a.received).toHaveLength(2);
  });

  it("tells the indexer of each viewer that joins, and when its last one leaves", async () => {
    const { connect, disconnect, told } = room();
    const a = await connect();
    const b = await connect();
    await disconnect(a);
    expect(told).toEqual(["arrived", "arrived"]);
    await disconnect(b);
    expect(told).toEqual(["arrived", "arrived", "left"]);
  });

  it("tries again ROOM_ANNOUNCE_RETRIES times when the indexer could not be told a viewer arrived, as during a deploy", async () => {
    let refusals = ROOM_ANNOUNCE_RETRIES;
    const told: string[] = [];
    const sockets: RoomSocket[] = [];
    const core = new RoomCore({
      sockets: () => sockets,
      arrived: async () => {
        if (refusals-- > 0) throw new Error("the indexer was reset");
        told.push("arrived");
      },
      left: async () => {},
    });
    sockets.push({ send: () => {} });
    const joined = core.joined();
    await vi.advanceTimersByTimeAsync(ROOM_ANNOUNCE_RETRY_MS * 2 ** ROOM_ANNOUNCE_RETRIES);
    await joined;
    expect(told).toEqual(["arrived"]);
  });

  it("leaves it to the next viewer once ROOM_ANNOUNCE_RETRIES tries more were refused", async () => {
    const sockets: RoomSocket[] = [{ send: () => {} }];
    let tries = 0;
    const core = new RoomCore({
      sockets: () => sockets,
      arrived: async () => {
        tries++;
        throw new Error("the indexer was reset");
      },
      left: async () => {},
    });
    const joined = core.joined().catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(ROOM_ANNOUNCE_RETRY_MS * 2 ** (ROOM_ANNOUNCE_RETRIES + 1));
    expect(await joined).toEqual(new Error("the indexer was reset"));
    expect(tries).toBe(ROOM_ANNOUNCE_RETRIES + 1);
  });

  it("keeps sending to the others when one browser's socket fails as the batch goes out", async () => {
    const { core, connect } = room();
    const broken = await connect();
    broken.send = () => {
      throw new Error("closing");
    };
    const fine = await connect();
    await core.publish([event(1)]);
    await vi.advanceTimersByTimeAsync(LIVE_ROOM_BATCH_MS);
    expect(fine.received).toHaveLength(1);
  });
});
