// Claim and unstake into another account than the staker's associated token account (docs/spec/pool4-for-solana.md,
// Claim and unstake and In Aviary; POOL4-64, POOL4-67; round 2 finding R2-02 of #326; #363): the program
// pays any account of the token the staker owns, so a staker whose associated token account belongs to
// another wallet is paid into another account it owns, or a new one made at a fresh address in the same
// transaction. Building and simulating it for real is the devnet run's (tests/terminal-e2e/src/staking-devnet.spec.ts).
import { readFileSync } from "node:fs";
import { AccountRole, type Address, type Instruction } from "@solana/kit";
import { describe, expect, it } from "vitest";
import type { AviaryAction } from "strategy-actions";
import { payInto, payoutPlan } from "../src/products/buyWallPayout";

const TRADER = "ErC9e9NJtAyELhCmPUeduehJP4JeQcPDXv8npWJ2q7kA" as Address;
const MINT = "zBXvjfXmq8H6ABJ2wAvi7NpVSQdR7eehu1xTEjb59TG" as Address;
const FRESH = "8jvN3j4G6hcvgpoHnwP9UPNqPDLtwFhjMRjWZDnBkP3U" as Address;
const SMALL = "4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T" as Address;
const LARGE = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU" as Address;
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const SYSTEM = "11111111111111111111111111111111";
const RENT = 2_039_280n;

const METADATA = JSON.parse(readFileSync(`${import.meta.dirname}/../../../programs/buy-wall-amm/metadata.json`, "utf8")) as { aviary_actions: AviaryAction[] };
const claim = METADATA.aviary_actions.find((a) => a.name === "claim")!;

describe("which account a claim or unstake pays", () => {
  it("pays the account of the token the wallet owns that holds the most, passing over frozen ones, and creates nothing", () => {
    const plan = payoutPlan({ trader: TRADER, mint: MINT, newAccount: FRESH, rent: RENT, owned: [
      { account: SMALL, amount: 5n, frozen: false, delegated: false },
      { account: LARGE, amount: 9n, frozen: true, delegated: false },
      { account: LARGE, amount: 7n, frozen: false, delegated: false },
    ] });
    expect(plan).toEqual({ account: LARGE, created: false, before: [] });
  });

  it("passes over an account another wallet may spend from as its delegate, which a phisher's one signature can set (code review)", () => {
    const plan = payoutPlan({ trader: TRADER, mint: MINT, newAccount: FRESH, rent: RENT, owned: [
      { account: LARGE, amount: 9n, frozen: false, delegated: true },
      { account: SMALL, amount: 1n, frozen: false, delegated: false },
    ] });
    expect(plan.account).toBe(SMALL);
    expect(payoutPlan({ trader: TRADER, mint: MINT, newAccount: FRESH, rent: RENT, owned: [{ account: LARGE, amount: 9n, frozen: false, delegated: true }] })).toMatchObject({ account: FRESH, created: true });
  });

  it("makes a new SPL Token account at the fresh address when the wallet owns none, its rent paid by the wallet, owned by the wallet", () => {
    const plan = payoutPlan({ trader: TRADER, mint: MINT, newAccount: FRESH, rent: RENT, owned: [{ account: SMALL, amount: 0n, frozen: true, delegated: false }] });
    expect(plan.account).toBe(FRESH);
    expect(plan.created).toBe(true);
    const [create, init] = plan.before as [Instruction, Instruction];
    expect(create.programAddress).toBe(SYSTEM);
    expect(create.accounts).toEqual([
      expect.objectContaining({ address: TRADER, role: AccountRole.WRITABLE_SIGNER }),
      expect.objectContaining({ address: FRESH, role: AccountRole.WRITABLE_SIGNER }),
    ]);
    // CreateAccount (index 0): lamports, then 165 bytes of space, owned by SPL Token.
    const data = Buffer.from(create.data!);
    expect(data.readUInt32LE(0)).toBe(0);
    expect(data.readBigUInt64LE(4)).toBe(RENT);
    expect(data.readBigUInt64LE(12)).toBe(165n);
    expect(init.programAddress).toBe(TOKEN);
    expect(init.accounts?.map((a) => a.address)).toEqual([FRESH, MINT]);
    // InitializeAccount3 (18) names the owner in its data: the wallet.
    expect(init.data![0]).toBe(18);
  });
});

describe("the metadata's claim and unstake, paying another account", () => {
  it("replaces only the account named staker_token, the associated token account the form computes", () => {
    const accounts = claim.accounts!.map((a, i) => ({ address: `${i}`.padStart(32, "1") as Address, role: a.writable ? AccountRole.WRITABLE : AccountRole.READONLY }));
    const built: Instruction = { programAddress: "BmXEmoN2PubGxDFae8BzxKZv4ZPaXULWYVGGLHsZg4V6" as Address, accounts, data: new Uint8Array([1, 2]) };
    const paid = payInto(built, claim, LARGE);
    const at = claim.accounts!.findIndex((a) => a.name === "staker_token");
    expect(paid.accounts![at]).toEqual({ address: LARGE, role: AccountRole.WRITABLE });
    expect(paid.accounts!.filter((_, i) => i !== at)).toEqual(accounts.filter((_, i) => i !== at));
    expect(paid.data).toEqual(built.data);
    expect(() => payInto(built, { ...claim, accounts: claim.accounts!.filter((a) => a.name !== "staker_token") }, LARGE)).toThrow(/staker_token/);
  });
});
