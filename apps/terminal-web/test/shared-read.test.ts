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
});
