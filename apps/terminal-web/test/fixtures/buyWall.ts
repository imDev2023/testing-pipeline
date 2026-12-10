// The buy wall AMM's devnet demo market (#56) as its panel and forms read it: the market as the API
// lists it, and the one-slot read of its state and its token's mint (fixtures/buy-wall-demo-market.json,
// copied from terminal-api's tests).
import { readFileSync } from "node:fs";
import { getAddressEncoder, type Address } from "@solana/kit";
import type { Market, MarketRead } from "terminal-api/contract";
import { CONTAINMENT_HOOK_PROGRAM_ADDRESS } from "containment-hook-scripts/client/programs/containmentHook.ts";

export const DEMO = JSON.parse(readFileSync(`${import.meta.dirname}/buy-wall-demo-market.json`, "utf8")) as {
  slot: number;
  market: string;
  market_state: { address: string; owner: string; data: string };
  token_mint: { address: string; owner: string; data: string };
};
export const BUY_WALL = "BmXEmoN2PubGxDFae8BzxKZv4ZPaXULWYVGGLHsZg4V6";
const WSOL = "So11111111111111111111111111111111111111112";

export const demoMarket: Market = {
  address: DEMO.market,
  strategy: BUY_WALL,
  market_state: DEMO.market_state.address,
  created_at: "2026-11-20T04:13:55.000Z",
  created_by: "9rYtQM57An5FRiVMkE5aZVRMtq5i1uwN3iiAEjRoywCt",
  created_signature: null,
  fee_mint: WSOL,
  supports_exact_out: false,
  mints: [
    { mint: DEMO.token_mint.address, symbol: null, token: null, decimals: 6, vault: "8xZyjFv9maYh227Y4yyrSbMLiruna8sHKzmuoViv6dZc", liquidity: "864268710755", flags: [] },
    { mint: WSOL, symbol: "SOL", token: null, decimals: 9, vault: "AsXnGex7us8spZKJ75ygGAk5y9Ghg22dCmNAtr4fgRig", liquidity: "11270777495", flags: [] },
  ],
  quote_mint: WSOL,
  base_mint: DEMO.token_mint.address,
  stats_24h: { trades: 0, volume_quote: "0" },
  strategy_name: "Aviary Buy Wall AMM",
  strategy_metadata: "valid",
  flags: [],
  canary: null,
  price_24h: { points: [], change_pct: null },
  launch: null,
};

const account = (a: { address: string; owner: string; data: string }, role: "market_state" | "named") => ({
  address: a.address,
  role,
  exists: true,
  owner: a.owner,
  lamports: "1",
  executable: false,
  size: Buffer.from(a.data, "base64").length,
  data: a.data,
});
/** The Clock sysvar's account as the read gives it, its unix_timestamp at `now`. */
const clockAccount = (now: bigint) => {
  const data = Buffer.alloc(40);
  data.writeBigInt64LE(now, 32);
  return { address: "SysvarC1ock11111111111111111111111111111111", role: "named" as const, exists: true, owner: "Sysvar1111111111111111111111111111111111111", lamports: "1169280", executable: false, size: 40, data: data.toString("base64") };
};
/** An account the read found missing. */
const missing = (address: string) => ({ address, role: "named" as const, exists: false, owner: null, lamports: null, executable: null, size: null, data: null });
/** The demo market's stake pool, `["stake_pool", market_state]`, which was never opened. */
export const DEMO_STAKE_POOL = "2Sj1nUei89A5oqkGt8opAVWYcyHcLuSkzpSF6GGMV2Lx";
/** The demo market's last update, its `decay_time`. */
export const DEMO_TIME = 1_795_228_910n;
/** The one-slot read of the demo market's state, its token's mint, the Clock at `now` and its stake pool, with no wallet's position. */
export const readAt = (now: bigint): MarketRead => ({ market: DEMO.market, slot: DEMO.slot, accounts: [account(DEMO.market_state, "market_state"), account(DEMO.token_mint, "named"), clockAccount(now), missing(DEMO_STAKE_POOL)] });
export const demoRead: MarketRead = readAt(DEMO_TIME);

/**
 * Devnet's staking demo market (#315, deployments/devnet-demo-buy-wall-amm-staking.json), read at one
 * slot (fixtures/buy-wall-staking-market.json, fetched for #327): its rewards recipient is its stake
 * pool, staker A has unstaked everything and staker B holds 3,000 tokens.
 */
export const STAKING = JSON.parse(readFileSync(`${import.meta.dirname}/buy-wall-staking-market.json`, "utf8")) as {
  slot: number;
  market: string;
  market_state: { address: string; owner: string; data: string };
  token_mint: { address: string; owner: string; data: string };
  clock: { address: string; owner: string; data: string };
  stake_pool: { address: string; owner: string; data: string };
  position_a: { address: string };
  position_b: { address: string; owner: string; data: string };
};
export const STAKER_A = "FzCqktFJ7JR7uHohemEHFNt3Rxb24ofvcTh83Pj8Z4Mh";
export const STAKER_B = "ErC9e9NJtAyELhCmPUeduehJP4JeQcPDXv8npWJ2q7kA";
export const stakingMarket: Market = {
  ...demoMarket,
  address: STAKING.market,
  market_state: STAKING.market_state.address,
  base_mint: STAKING.token_mint.address,
  mints: [
    { ...demoMarket.mints[0]!, mint: STAKING.token_mint.address, vault: "11111111111111111111111111111111" },
    { ...demoMarket.mints[1]!, vault: "11111111111111111111111111111111" },
  ],
};
/** Staker B's associated token account for the staking demo market's token, under SPL Token. */
export const STAKER_B_ATA = "9j2PfS6qqLq4uAPuh9Qrp3uLEzdUAvSWYbFUx2qSGMRp";
/** A wallet staker B handed its associated token account to (SPL Token's `SetAuthority`), in some tests. */
export const ATA_TAKER = "9YFmgs2QU75h3PGDgTqgbeTufTforkmNS1S3hNuG6XWy";
/** An SPL Token account of the staking demo market's token as the read gives it, owned by `owner`. */
function tokenAccount(address: string, owner: string) {
  const data = Buffer.alloc(165);
  data.set(Buffer.from(getAddressEncoder().encode(STAKING.token_mint.address as Address)), 0);
  data.set(Buffer.from(getAddressEncoder().encode(owner as Address)), 32);
  data[108] = 1;
  return account({ address, owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", data: data.toString("base64") }, "named");
}
/**
 * The staking demo market's read for `viewer`: B's position, A's (closed), or none with no wallet; for B
 * also its associated token account for the token, its own unless `ataOwner` names another wallet.
 */
export function stakingRead(viewer: "a" | "b" | null, { ataOwner = STAKER_B }: { ataOwner?: string } = {}): MarketRead & { viewer: string | null } {
  const accounts: MarketRead["accounts"] = [account(STAKING.market_state, "market_state"), account(STAKING.token_mint, "named"), account(STAKING.clock, "named"), account(STAKING.stake_pool, "named")];
  if (viewer === "b") accounts.push(account(STAKING.position_b, "named"), tokenAccount(STAKER_B_ATA, ataOwner));
  if (viewer === "a") accounts.push(missing(STAKING.position_a.address), missing("DSux7NqRQE7tS3NbJh9uruKjqCa5UMc5EKxX8K6ikkuV"));
  return { market: STAKING.market, slot: STAKING.slot, accounts, viewer: viewer === "a" ? STAKER_A : viewer === "b" ? STAKER_B : null };
}

/** Byte offsets of the Q64.64 prices in the market state (docs/spec/pool4-for-solana.md, the state's layout). */
const PRICE_OFFSETS = { wallTop: 431, floor: 575, lowSincePlacement: 735 } as const;
/** A Q64.64 price in the market state of `read`, read straight from its bytes. */
export function statePrice(read: MarketRead, field: keyof typeof PRICE_OFFSETS): bigint {
  const data = Buffer.from(read.accounts[0]!.data!, "base64");
  return data.readBigUInt64LE(PRICE_OFFSETS[field]) | (data.readBigUInt64LE(PRICE_OFFSETS[field] + 8) << 64n);
}
/** `read` with some of its market state's Q64.64 prices replaced. */
export function withStatePrices(read: MarketRead, prices: Partial<Record<keyof typeof PRICE_OFFSETS, bigint>>): MarketRead {
  const data = Buffer.from(read.accounts[0]!.data!, "base64");
  for (const [field, value] of Object.entries(prices) as [keyof typeof PRICE_OFFSETS, bigint][]) {
    data.writeBigUInt64LE(value & ((1n << 64n) - 1n), PRICE_OFFSETS[field]);
    data.writeBigUInt64LE(value >> 64n, PRICE_OFFSETS[field] + 8);
  }
  return { ...read, accounts: [{ ...read.accounts[0]!, data: data.toString("base64") }, ...read.accounts.slice(1)] };
}

const CONTAINMENT_HOOK = CONTAINMENT_HOOK_PROGRAM_ADDRESS;
/**
 * `read` with its token's mint a contained token's (#376): a Token-2022 mint of the same supply and
 * decimals whose transfer hook names the containment hook, as it does until the unlock; or, with
 * `cleared`, the hook both fields of which the unlock cleared.
 */
export function withContainedMint<R extends MarketRead>(read: R, { cleared = false, hook = CONTAINMENT_HOOK }: { cleared?: boolean; hook?: string } = {}): R {
  const old = Buffer.from(read.accounts[1]!.data!, "base64");
  const data = Buffer.alloc(166 + 4 + 64);
  old.copy(data, 0, 0, 82);
  data[165] = 1;
  data.writeUInt16LE(14, 166);
  data.writeUInt16LE(64, 168);
  if (!cleared) {
    data.set(Buffer.alloc(32, 7), 170);
    data.set(Buffer.from(getAddressEncoder().encode(hook as Address)), 202);
  }
  const mint = { ...read.accounts[1]!, owner: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", size: data.length, data: data.toString("base64") };
  return { ...read, accounts: [read.accounts[0]!, mint, ...read.accounts.slice(2)] };
}
