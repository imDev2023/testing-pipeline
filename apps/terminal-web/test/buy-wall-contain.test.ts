// The buy wall create form's containment (docs/spec/containment-hook.md, "In Aviary"; #376): given a
// mint whose transfer hook is the containment hook, not yet bound, whose mint authority is the connected
// wallet, it offers to contain it with an unlock goal in SOL and a deadline of at most 90 days, neither
// pre-filled; a hooked mint it cannot contain is refused beneath its facts, saying why.
import { CONTAINMENT_HOOK_PROGRAM_ADDRESS } from "containment-hook-scripts/client/index.ts";
import type { ContainableMint } from "terminal-api/containment";
import type { MintFacts } from "terminal-api/contract";
import { describe, expect, it } from "vitest";
import { containOffer, deadlineReading, goalReading, rewardsRecipientFor } from "@/products/containment/view";

const MINT = "Fr8shMnt9qQx2yJXrM7kA3mWfK8sV1eD6hR4tN2cB7g";
const WALLET = "E69PqdUigwXRBdCBR5LfkACb9f342QsRK8oRGGdtJnAW";
const OTHER = "8qTRTAXmbpVCFmKRNH5nkF2XGb1HpSDhjeqkyaqMvQC2";
// 10 Dec 2026, 12:00:00 UTC.
const NOW = 1_796_904_000;

const facts = (hook: string | null): MintFacts => ({
  mint: MINT,
  symbol: null,
  token: { symbol: "CTD", name: "Contained", image: null },
  readable: true,
  token_program: "Token-2022",
  decimals: 9,
  supply: "1",
  mint_authority: WALLET,
  freeze_authority: null,
  extensions: hook ? [{ name: "Transfer hook", detail: "every transfer calls this program", address: hook, authority: OTHER }] : [],
  vault_amount: null,
  vault_share_percent: null,
  flags: [],
  read_slot: 1,
});
const found = (over: Partial<ContainableMint> = {}): ContainableMint => ({ mint: MINT, ours: true, bound: null, mint_authority: WALLET, refusal: null, ...over });

describe("whether the create form offers to contain a mint", () => {
  it("offers it for a mint hooked to the containment hook, not yet bound, whose mint authority is the connected wallet", () => {
    expect(containOffer(facts(CONTAINMENT_HOOK_PROGRAM_ADDRESS), found(), WALLET)).toEqual({ kind: "offer" });
  });

  it("leaves a mint with another hook, or none, to the seed's own rules", () => {
    expect(containOffer(facts(OTHER), null, WALLET)).toEqual({ kind: "plain" });
    expect(containOffer(facts(null), null, WALLET)).toEqual({ kind: "plain" });
  });

  it("waits for the mint's containment to be read", () => {
    expect(containOffer(facts(CONTAINMENT_HOOK_PROGRAM_ADDRESS), null, WALLET)).toEqual({ kind: "reading" });
  });

  it("refuses a hooked mint it cannot contain, saying why: bound already, or another wallet's mint authority", () => {
    expect(containOffer(facts(CONTAINMENT_HOOK_PROGRAM_ADDRESS), found({ bound: { market: OTHER }, refusal: "This token is already bound." }), WALLET)).toEqual({ kind: "refused", reason: "This token is already bound." });
    expect(containOffer(facts(CONTAINMENT_HOOK_PROGRAM_ADDRESS), found({ mint_authority: OTHER }), WALLET)).toEqual({
      kind: "refused",
      reason: `CTD's mint authority is ${OTHER}, not your wallet: only the mint authority can bind it to its home market, so connect that wallet to contain it.`,
    });
  });

  it("asks for the mint authority's wallet when none is connected", () => {
    expect(containOffer(facts(CONTAINMENT_HOOK_PROGRAM_ADDRESS), found(), null)).toEqual({ kind: "refused", reason: `CTD is hooked to the containment hook: connect its mint authority's wallet, ${WALLET}, to contain it.` });
  });
});

describe("the unlock goal and deadline, neither pre-filled", () => {
  it("reads the goal in SOL as lamports, more than 0", () => {
    expect(goalReading("")).toEqual({ kind: "missing", reason: "Enter the unlock goal, in SOL." });
    expect(goalReading("0.01")).toEqual({ kind: "ok", lamports: 10_000_000n });
    expect(goalReading("0")).toEqual({ kind: "invalid", reason: "The unlock goal is more than 0 SOL." });
    expect(goalReading("abc").kind).toBe("invalid");
  });

  it("reads the deadline as a time in the future at most 90 days away, as the hook allows", () => {
    expect(deadlineReading("", NOW)).toEqual({ kind: "missing", reason: "Enter the unlock deadline." });
    expect(deadlineReading("2026-12-20T12:00:00Z", NOW)).toEqual({ kind: "ok", seconds: NOW + 10 * 86_400 });
    expect(deadlineReading("2026-12-10T11:00:00Z", NOW)).toEqual({ kind: "invalid", reason: "The unlock deadline must be in the future." });
    expect(deadlineReading("2027-03-11T12:00:01Z", NOW)).toEqual({ kind: "invalid", reason: "The unlock deadline may be at most 90 days away, the longest the containment hook allows." });
    expect(deadlineReading("2027-03-10T12:00:00Z", NOW)).toEqual({ kind: "ok", seconds: NOW + 90 * 86_400 });
  });
});

describe("the rewards recipient as a contained launch starts and ends (HOOK-71)", () => {
  const POOL = "9cgrnn1L3NYL8EMtxR3pvFcPiReJShTj9w6EgdJQfR1y";
  it("is the new market's stake pool while the form contains a token", () => {
    expect(rewardsRecipientFor({ containing: true, pool: POOL, filled: null, current: WALLET, wallet: WALLET })).toBe(POOL);
    expect(rewardsRecipientFor({ containing: true, pool: POOL, filled: POOL, current: POOL, wallet: WALLET })).toBeNull();
    expect(rewardsRecipientFor({ containing: true, pool: null, filled: null, current: WALLET, wallet: WALLET })).toBeNull();
  });

  it("goes back to the wallet once the form no longer contains a token, so a plain market never pays a stake pool whose market will not exist", () => {
    expect(rewardsRecipientFor({ containing: false, pool: POOL, filled: POOL, current: POOL, wallet: WALLET })).toBe(WALLET);
    // A recipient the creator typed since is left alone, as is a form that never contained.
    expect(rewardsRecipientFor({ containing: false, pool: POOL, filled: POOL, current: OTHER, wallet: WALLET })).toBeNull();
    expect(rewardsRecipientFor({ containing: false, pool: null, filled: null, current: WALLET, wallet: WALLET })).toBeNull();
  });
});
