// One read of a market's state per page, shared by a product's panel, its forms and Actions (#250): a
// page asking at once reads once, a refresh after a transaction reads again, and a read that fails
// after one that worked keeps what is shown.
import type { Market } from "terminal-api/contract";
import { describe, expect, it } from "vitest";
import { sharedRead } from "@/products/sharedRead";

const market = (address: string) => ({ address }) as Market;

describe("a shared read of a market", () => {
  it("reads once for everyone asking at the same moment, and again on a refresh", async () => {
    let calls = 0;
    const shared = sharedRead(async (m) => ({ market: m.address, n: ++calls }));
    await Promise.all([shared.read(market("A")), shared.read(market("A")), shared.read(market("A"))]);
    expect(calls).toBe(1);
    expect(shared.current("A")).toEqual({ status: "loaded", data: { market: "A", n: 1 } });
    shared.refresh("A");
    await shared.read(market("A"));
    expect(calls).toBe(2);
    expect(shared.current("A")).toEqual({ status: "loaded", data: { market: "A", n: 2 } });
  });

  it("keeps what is shown when a later read fails, and says why when the first one does", async () => {
    let fail = false;
    const shared = sharedRead(async (m) => {
      if (fail) throw new Error("429");
      return m.address;
    });
    await shared.read(market("B"));
    fail = true;
    await shared.read(market("B"));
    expect(shared.current("B")).toEqual({ status: "loaded", data: "B" });
    await shared.read(market("C"));
    expect(shared.current("C")).toEqual({ status: "failed", message: "429" });
  });

  it("refreshes nothing for a market it has never read", () => {
    const shared = sharedRead(async () => 1);
    expect(() => shared.refresh("never")).not.toThrow();
    expect(shared.current("never")).toEqual({ status: "loading" });
  });

  it("reads again for a target that differs, such as another wallet, when it is asked while a read is under way (#327)", async () => {
    const asked: (string | null)[] = [];
    type Target = { address: string; viewer: string | null };
    const shared = sharedRead(async (t: Target) => (asked.push(t.viewer), t.viewer), (a, b) => a.viewer === b.viewer);
    // The panel reads for no wallet; a wallet connects before the answer: the latest answer is the wallet's.
    await Promise.all([shared.read({ address: "C", viewer: null }), shared.read({ address: "C", viewer: "W" }), shared.read({ address: "C", viewer: "W" })]);
    expect(asked).toEqual([null, "W"]);
    expect(shared.current("C")).toEqual({ status: "loaded", data: "W" });
  });

  it("ends on the latest target when the target goes away and comes back during a read (code review)", async () => {
    const asked: (string | null)[] = [];
    type Target = { address: string; viewer: string | null };
    let release!: () => void;
    const gate = new Promise<void>((done) => (release = done));
    const shared = sharedRead(
      async (t: Target) => {
        asked.push(t.viewer);
        if (asked.length === 1) await gate;
        return t.viewer;
      },
      (a, b) => a.viewer === b.viewer,
    );
    const first = shared.read({ address: "D", viewer: "A" });
    const away = shared.read({ address: "D", viewer: "B" });
    const back = shared.read({ address: "D", viewer: "A" });
    release();
    await Promise.all([first, away, back]);
    // B's read is never made: A, the latest, was read already.
    expect(asked).toEqual(["A"]);
    expect(shared.current("D")).toEqual({ status: "loaded", data: "A" });
  });

  it("says a read for another target failed, rather than keep showing the earlier target's (code review)", async () => {
    type Target = { address: string; viewer: string | null };
    const shared = sharedRead(
      async (t: Target) => {
        if (t.viewer === "W") throw new Error("429");
        return t.viewer;
      },
      (a, b) => a.viewer === b.viewer,
    );
    await shared.read({ address: "E", viewer: null });
    await shared.read({ address: "E", viewer: "W" });
    expect(shared.current("E")).toEqual({ status: "failed", message: "429" });
  });
});

