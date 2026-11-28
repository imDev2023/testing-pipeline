// Counterflow's market as its terminal guide says a terminal shows it (#235): read from the pool
// account, in integers. Every expected figure comes from tests/terminal-e2e/demo/counterflow-reference.py,
// a second implementation of the guide's formulas in Python, run on the same recorded pools
// (test/fixtures/counterflow-pools.json, read from devnet at one slot each on 2026-11-28).
import { decodeMarket } from "@pipeline-sol/sdk";
import { address, getAddressEncoder } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { decimalOf } from "../src/prices";
import { poolFigures, readPool, takesExactOut } from "../src/products/counterflow/pool";
import { counterflowView } from "../src/products/counterflow/read";
import recorded from "./fixtures/counterflow-pools.json";

type Recorded = { slot: number; market: string; marketData: string; poolData: string; clock: string; mints: { address: string; decimals: number; mintAuthority?: string | null }[] };
const bytes = (b64: string) => new Uint8Array(Buffer.from(b64, "base64"));
const clockOf = (r: Recorded) => Buffer.from(r.clock, "base64").readBigInt64LE(32);
const figuresOf = (r: Recorded, holding: bigint | null = null) => {
  const read = readPool(bytes(r.poolData));
  if (!read.ok) throw new Error(read.reason);
  return poolFigures(read.pool, { quoteDecimals: r.mints[0]!.decimals, xDecimals: r.mints[1]!.decimals, now: clockOf(r), holding });
};
const eight = (p: { numerator: bigint; denominator: bigint }) => decimalOf(p.numerator, p.denominator, 8);

describe("a Counterflow pool's prices", () => {
  it("prices X from the pool's y0, q0 and y, never from its vaults", () => {
    const f = figuresOf(recorded.three);
    expect(eight(f.xPrice)).toBe("0.099946061");
    expect(eight(f.seedPrice)).toBe("0.1");
    expect(eight(f.bearPrice)).toBe("0.10005397");
  });

  it("writes X's price after both mints' decimals, as on the wrapped SOL market whose X has 6 and SOL 9", () => {
    const f = figuresOf(recorded.wsol);
    expect(eight(f.xPrice)).toBe("0.000000096111416");
    expect(eight(f.seedPrice)).toBe("0.000000096665056");
    expect(eight(f.bearPrice)).toBe("0.000000097221884");
  });
});

describe("a pool with rent", () => {
  it("accrues H to the cluster's clock and prices a whole BEAR from what it stands for now", () => {
    const f = figuresOf(recorded.rent);
    expect(f.rent?.accrued).toBe(284_014_616_082_835_483_951_358_385_932_377n);
    expect(eight(f.bearPrice)).toBe("0.81794462");
    expect(eight(f.xPrice)).toBe("0.095855994");
  });

  it("gives the rent a day from rho, never from the mint's supply, and when rent stops", () => {
    const rent = figuresOf(recorded.rent).rent!;
    expect(decimalOf(rent.perDay.numerator * 100n, rent.perDay.denominator, 4)).toBe("5");
    expect(rent.stopped).toBe(false);
    expect(Number(rent.stopsAt! - 1_824_517_292n)).toBeGreaterThanOrEqual(-1);
    expect(Number(rent.stopsAt! - 1_824_517_292n)).toBeLessThanOrEqual(1);
    expect(rent.stopsAfterFirstShort).toBeNull();
  });

  it("shows what a holding stands for, not its balance, by the guide's formula", () => {
    const holding = figuresOf(recorded.rent, 12_345n).rent!.holding!;
    expect(holding).toMatchObject({ atoms: 12_345n, units: 96_790_842_070n, valueQuote: 10_097_526n });
    expect(eight(holding.startingAtoms)).toBe("11538.368");
  });

  it("before the first Short, prices BEAR at the starting rate and says how long after it rent will stop", () => {
    const empty = bytes(recorded.rent.poolData);
    empty.fill(0, 363, 387);
    const read = readPool(empty);
    if (!read.ok) throw new Error(read.reason);
    const f = poolFigures(read.pool, { quoteDecimals: 6, xDecimals: 9, now: clockOf(recorded.rent), holding: null });
    expect(eight(f.bearPrice)).toBe("0.87512608");
    expect(f.bearOutstanding).toBe(0n);
    expect(f.rent?.stopsAt).toBeNull();
    // 332.711 days by the reference, 24·ln 2 / rate.
    expect(Math.round(Number(f.rent!.stopsAfterFirstShort!) / 86.4) / 1000).toBe(332.711);
  });

  it("refuses a pool whose rent fails the program's load rule", () => {
    const broken = bytes(recorded.rent.poolData);
    broken[345] = 2;
    expect(readPool(broken).ok).toBe(false);
    const unknown = bytes(recorded.three.poolData);
    unknown[342] = 0x42;
    expect(readPool(unknown).ok).toBe(false);
  });
});

describe("BEAR's outstanding and the shorting capacity left", () => {
  it("shows BEAR outstanding from the pool and the capacity left before the mint cap, in QUOTE atoms", () => {
    const cases = [
      [recorded.three, 2_386_942n, 18_219_780n],
      [recorded.exactOut, 16_675_522_935_101n, 1_972_383_700n],
      // The guide's own figures for the wrapped SOL market after its Short of 0.01 SOL: 113,795.930379 BEAR and 0.725415584 SOL.
      [recorded.wsol, 113_795_930_379n, 725_415_584n],
      // On a pool with rent BEAR outstanding is the tail's C, 3 decimals, never the pool's N, which counts units.
      [recorded.rent, 1_963_712n, 1_987_161_963n],
    ] as const;
    for (const [pool, outstanding, capacity] of cases) {
      const f = figuresOf(pool);
      expect(f.bearOutstanding).toBe(outstanding);
      expect(f.capacityLeft).toBe(capacity);
      expect(f.regime).toBe("tracking");
    }
  });

  it("has no capacity left in the capacity regime or once the load reaches the mint cap", () => {
    const read = readPool(bytes(recorded.three.poolData));
    if (!read.ok) throw new Error(read.reason);
    const pool = read.pool;
    const at = (n: bigint) => poolFigures({ ...pool, n }, { quoteDecimals: 6, xDecimals: 6, now: 0n, holding: null });
    // N·y³ at the mint cap, κ·y0⁴: the cap.
    const capN = (pool.kappaBps * pool.y0 ** 4n) / 10_000n / pool.y ** 3n + 1n;
    expect(at(capN).capacityLeft).toBe(0n);
    expect(at(capN).regime).toBe("tracking");
    const beyondLimit = (pool.rMaxBps * pool.y0 ** 4n) / 10_000n / pool.y ** 3n + 1n;
    expect(at(beyondLimit).regime).toBe("capacity");
    expect(at(beyondLimit).capacityLeft).toBe(0n);
  });
});

describe("exact-out", () => {
  const pairs = (r: Recorded, supportsExactOut: boolean) => {
    const read = readPool(bytes(r.poolData));
    if (!read.ok) throw new Error(read.reason);
    const all = [0, 1, 2].flatMap((i) => [0, 1, 2].filter((o) => o !== i).map((o) => [i, o] as const));
    return all.filter(([i, o]) => takesExactOut(read.pool, supportsExactOut, i, o)).map(([i, o]) => `${i}>${o}`);
  };

  it("is offered on a pool of the current build for QUOTE ↔ X and QUOTE ↔ BEAR, never X ↔ BEAR", () => {
    expect(pairs(recorded.exactOut, true)).toEqual(["0>1", "0>2", "1>0", "2>0"]);
    expect(pairs(recorded.wsol, true)).toEqual(["0>1", "0>2", "1>0", "2>0"]);
  });

  it("is offered on a pool with rent only between QUOTE and X", () => {
    expect(pairs(recorded.rent, true)).toEqual(["0>1", "1>0"]);
  });

  it("is never offered where the router recorded the market without it, or on a pool of the exact-in build", () => {
    expect(pairs(recorded.three, true)).toEqual([]);
    expect(pairs(recorded.exactOut, false)).toEqual([]);
  });
});

describe("the market read Aviary serves", () => {
  /** A classic mint account: its authority option, the authority, supply, then decimals at byte 44. */
  const mintAccount = (decimals: number, authority: string | null) => {
    const data = new Uint8Array(82);
    if (authority) {
      data[0] = 1;
      data.set(getAddressEncoder().encode(address(authority)), 4);
    }
    data[44] = decimals;
    return data;
  };
  const accountsOf = (r: Recorded, holding: bigint | null = null) => {
    const token = new Uint8Array(165);
    if (holding !== null) new DataView(token.buffer).setBigUint64(64, holding, true);
    return {
      market: address(r.market),
      router: decodeMarket(bytes(r.marketData))!,
      pool: bytes(r.poolData),
      clock: bytes(r.clock),
      mints: r.mints.map((m) => mintAccount(m.decimals, m.mintAuthority ?? null)),
      holding: holding === null ? null : token,
      slot: r.slot,
    };
  };

  it("takes the roles from the market, QUOTE mint 0, X mint 1 and BEAR mint 2, and says BEAR's authority is the pool", () => {
    const view = counterflowView(accountsOf(recorded.three), { integratorBps: 0 });
    expect(view.roles).toEqual({ quote: recorded.three.mints[0]!.address, x: recorded.three.mints[1]!.address, bear: recorded.three.mints[2]!.address });
    expect(view.bear_authority_is_pool).toBe(true);
    expect(view.unknown).toBeNull();
    expect(view.exact_out).toEqual([]);
    expect(view.capacity_left).toBe("18219780");
  });

  it("gives the capacity left as typed in the trade box, Pipeline's fee and any integrator fee on top", () => {
    const view = counterflowView(accountsOf(recorded.wsol), { integratorBps: 50 });
    // 725,415,584 lamports into the pool, ceil(0.25%) = 1,813,539 and ceil(0.5%) = 3,627,078 on top.
    expect(view.capacity_left_typed).toBe(String(725_415_584n + 1_813_539n + 3_627_078n));
    expect(view.exact_out.map((d) => `${d.input.slice(0, 4)}>${d.output.slice(0, 4)}`)).toEqual(["So11>CYkR", "So11>5wvb", "CYkR>So11", "5wvb>So11"]);
  });

  it("on a pool with rent, shows the trader's BEAR as what it stands for", () => {
    const view = counterflowView(accountsOf(recorded.rent, 12_345n), { integratorBps: 0 });
    expect(view.bear_outstanding).toBe("1963712");
    expect(view.decimals.bear).toBe(3);
    expect(view.rent?.holding).toMatchObject({ atoms: "12345", units: "96790842070", value_quote: "10097526" });
  });

  it("answers a pool the program would refuse as unknown, with no figures to trade on", () => {
    const accounts = accountsOf(recorded.three);
    accounts.pool[342] = 0x42;
    const view = counterflowView(accounts, { integratorBps: 0 });
    expect(view.unknown).toMatch(/status byte is 0x42/);
    expect(view.capacity_left).toBe("0");
  });
});
