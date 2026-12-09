// A buy wall market's staking as Aviary reads it (docs/spec/pool4-for-solana.md, Staking and In Aviary;
// POOL4-67; #327): the stake pool and the connected wallet's position read with the market state and
// the Clock at one slot, through the generated client, and the stream brought up to that Clock as the
// program brings it, so what the panel says a wallet can claim is what `claim` would pay.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { getAddressEncoder, type Address } from "@solana/kit";
import { getMarketStateDecoder, getMarketStateEncoder } from "buy-wall-amm-scripts/client/accounts/marketState.ts";
import { getStakePoolEncoder } from "buy-wall-amm-scripts/client/accounts/stakePool.ts";
import { getStakePositionEncoder } from "buy-wall-amm-scripts/client/accounts/stakePosition.ts";
import { buyWallFacts, readBuyWallState, readStaking, stakePoolAddress, stakePositionAddress } from "../src/products/buyWall";

type Account = { address: string; owner: string; data: string };
const DEMO = JSON.parse(readFileSync(`${import.meta.dirname}/fixtures/buy-wall-staking-market.json`, "utf8")) as {
  slot: number;
  market_state: Account;
  token_mint: Account;
  clock: Account;
  stake_pool: Account;
  position_a: { address: string; missing: true };
  position_b: Account;
};
const bytesOf = (base64: string) => new Uint8Array(Buffer.from(base64, "base64"));
const bs58Decode = (text: string) => new Uint8Array(getAddressEncoder().encode(text as Address));
const NOW = Buffer.from(DEMO.clock.data, "base64").readBigInt64LE(32);
const STAKER_B = "ErC9e9NJtAyELhCmPUeduehJP4JeQcPDXv8npWJ2q7kA";
const state = readBuyWallState(bytesOf(DEMO.market_state.data))!;

describe("a buy wall market's staking", () => {
  it("computes the stake pool and a wallet's position from the market state alone", async () => {
    expect(await stakePoolAddress(DEMO.market_state.address)).toBe(DEMO.stake_pool.address);
    expect(await stakePositionAddress(DEMO.market_state.address, STAKER_B)).toBe(DEMO.position_b.address);
    expect(await stakePositionAddress(DEMO.market_state.address, "FzCqktFJ7JR7uHohemEHFNt3Rxb24ofvcTh83Pj8Z4Mh")).toBe(DEMO.position_a.address);
  });

  it("reads devnet's demo pool and brings a staker's reward up to the Clock read with it, as the spec's steps do", () => {
    const staking = readStaking({ state, pool: { address: DEMO.stake_pool.address, data: bytesOf(DEMO.stake_pool.data) }, position: { data: bytesOf(DEMO.position_b.data) }, now: NOW });
    // The pool as the chain holds it (devnet slot 530,725,000).
    const time = 1_796_702_923n;
    const end = 1_797_307_696n;
    const unreleased = 219_955_458n;
    // Step 2: released = floor(unreleased x (min(now, end) - time) / (end - time)), and the accumulator grows by floor(released x 2^64 / staked).
    const released = (unreleased * (NOW - time)) / (end - time);
    const rewardPerToken = 45_277_533_328_919n + (released << 64n) / 3_000_000_000n;
    // The position's pending: floor(staked x (reward_per_token - paid) / 2^64), with its owed of 0.
    const pending = (3_000_000_000n * (rewardPerToken - 43_603_491_304_230n)) >> 64n;
    expect(pending).toBeGreaterThan(0n);
    expect(staking).toMatchObject({
      pool: DEMO.stake_pool.address,
      streams: true,
      open: true,
      staked: 3_000_000_000n,
      leftToStream: unreleased - released,
      streamEnd: end,
      paused: false,
      streamedIn: 219_965_276n,
      claimed: 9_544n,
      wallet: { staked: 3_000_000_000n, claimable: pending },
    });
    // The rate now: what is left, spread evenly until the stream's end.
    expect(staking.perDay).toBe(((unreleased - released) * 86_400n) / (end - NOW));
  });

  it("says a wallet with no position has nothing staked and nothing to claim", () => {
    const staking = readStaking({ state, pool: { address: DEMO.stake_pool.address, data: bytesOf(DEMO.stake_pool.data) }, position: { data: null }, now: NOW });
    expect(staking.wallet).toEqual({ staked: 0n, claimable: 0n, ataTaken: null });
    // No wallet asked about: no wallet's figures.
    expect(readStaking({ state, pool: { address: DEMO.stake_pool.address, data: bytesOf(DEMO.stake_pool.data) }, position: null, now: NOW }).wallet).toBeNull();
  });
});

const WEEK = 604_800n;
const NOBODY = "11111111111111111111111111111111" as Address;
/** A little-endian integer of `size` bytes. */
const le = (value: bigint, size: number) => Uint8Array.from({ length: size }, (_, i) => Number((BigInt.asUintN(size * 8, value) >> BigInt(8 * i)) & 0xffn));
/** A stake pool's bytes, through the generated client's encoder, with the stream fields given and the rest 0. */
function poolBytes(p: { staked?: bigint; unreleased?: bigint; end?: bigint; time?: bigint; rewardPerToken?: bigint; releasedUnsettled?: bigint }): Uint8Array {
  return new Uint8Array(
    getStakePoolEncoder().encode({
      layoutVersion: 1, bump: 255, stakeVaultBump: 255, marketState: NOBODY, tokenMint: NOBODY, stakeVault: NOBODY,
      staked: le(p.staked ?? 0n, 8), streamUnreleased: le(p.unreleased ?? 0n, 8), streamEnd: le(p.end ?? 0n, 8), streamTime: le(p.time ?? 0n, 8),
      rewardPerToken: le(p.rewardPerToken ?? 0n, 16), releasedUnsettled: le(p.releasedUnsettled ?? 0n, 8), owedTotal: le(0n, 8), streamedIn: le(0n, 16), claimed: le(0n, 16),
      positions: le(1n, 8), openTime: le(0n, 8), reserve: new Uint8Array(37),
    }),
  );
}
function positionBytes(p: { staked: bigint; rewardPerTokenPaid?: bigint; owed?: bigint }): Uint8Array {
  return new Uint8Array(
    getStakePositionEncoder().encode({ layoutVersion: 1, bump: 255, marketState: NOBODY, owner: NOBODY, staked: le(p.staked, 8), rewardPerTokenPaid: le(p.rewardPerTokenPaid ?? 0n, 16), owed: le(p.owed ?? 0n, 8), claimed: le(0n, 16), stakeTime: le(0n, 8), reserve: new Uint8Array(30) }),
  );
}
const POOL = "HdNVGSzE7pTmpSWZxhQF3wdudZhbrt3JoMbQ3F9XGvrC";
/** IMD's launch values for a market's budget fields, as the program's own budget test has them: 120,000 units of reward share left. */
const LAUNCH = { rewardsOwed: 0n, retiredRewardable: 0n, capFallUnmatched: 0n, cap: 1_000_000n, capFloor: 200_000n, capDecayPerDay: 200_000n };
const staked = { rewardsRecipient: POOL as Address, rewardShareBps: 1500n, tokenMint: NOBODY, ...LAUNCH };
const at = (pool: Uint8Array, position: Uint8Array | null, now: bigint) => readStaking({ state: staked, pool: { address: POOL, data: pool }, position: { data: position }, now });

// The program's own cases (programs/buy-wall-amm/src/staking.rs, its unit tests), read as the panel reads them.
describe("the stream brought up to the Clock, as the program brings it", () => {
  it("gives one staker the whole stream by its end", () => {
    // 100 staked at 1,000, 700 arriving at once: by 1,000 + a week all 700 is claimable.
    const reading = at(poolBytes({ staked: 100n, unreleased: 700n, time: 1_000n, end: 1_000n + WEEK }), positionBytes({ staked: 100n }), 1_000n + WEEK);
    expect(reading.wallet!.claimable).toBe(700n);
    expect(reading).toMatchObject({ leftToStream: 0n, perDay: 0n, paused: false });
  });

  it("floors twice half way through, the pool keeping the remainder", () => {
    // 1,000 over a week to 3 staked units: half way, 500 is released and the staker can claim 499.
    const reading = at(poolBytes({ staked: 3n, unreleased: 1_000n, end: WEEK }), positionBytes({ staked: 3n }), WEEK / 2n);
    expect(reading.wallet!.claimable).toBe(499n);
    expect(reading.leftToStream).toBe(500n);
    // 500 left over the half week that remains: 142 a day, floored.
    expect(reading.perDay).toBe((500n * 86_400n) / (WEEK / 2n));
  });

  it("pauses while nothing is staked, the end moving later by the time that passes", () => {
    const reading = at(poolBytes({ unreleased: 1_000n, end: WEEK }), null, 3n * 86_400n);
    expect(reading).toMatchObject({ staked: 0n, leftToStream: 1_000n, streamEnd: WEEK + 3n * 86_400n, paused: true, perDay: 0n });
  });

  it("releases nothing for a Clock behind the stream's last update", () => {
    const pool = poolBytes({ staked: 1n, unreleased: 1_000n, time: 5_000n, end: 5_000n + WEEK, rewardPerToken: 7n << 64n });
    const reading = at(pool, positionBytes({ staked: 1n, rewardPerTokenPaid: 7n << 64n }), 4_000n);
    expect(reading).toMatchObject({ leftToStream: 1_000n, wallet: { staked: 1n, claimable: 0n } });
  });

  it("takes the accumulator's difference modulo 2^128", () => {
    // A position settled just below the wrap, the accumulator past it: 12 is owed, as the program's test has it.
    const reading = at(poolBytes({ staked: 1n, rewardPerToken: 5n << 64n, releasedUnsettled: 12n }), positionBytes({ staked: 1n, rewardPerTokenPaid: (1n << 128n) - 1n - (7n << 64n) + 1n }), 0n);
    expect(reading.wallet!.claimable).toBe(12n);
  });

  it("tells a stream that is paused from rounding dust left after the last staker leaves an ended stream (code review)", () => {
    // Nothing staked, 3 units unreleased and the stream's end already behind its last update: nothing moves the end and nothing releases.
    const leftover = at(poolBytes({ unreleased: 3n, end: 100n, time: 200n }), null, 300n);
    expect(leftover).toMatchObject({ paused: false, leftover: true, leftToStream: 3n, streamEnd: 100n, perDay: 0n });
    expect(at(poolBytes({ unreleased: 1_000n, end: WEEK }), null, 1n)).toMatchObject({ paused: true, leftover: false });
  });

  it("releases all that is left past the end while stakers are present, which only release 0.2.0 could leave (#363)", () => {
    // 2 staked, 90 unreleased and the end already behind the last update: the next accrual releases all 90.
    const reading = at(poolBytes({ staked: 2n, unreleased: 90n, end: 100n, time: 200n }), positionBytes({ staked: 2n }), 300n);
    expect(reading).toMatchObject({ leftToStream: 0n, perDay: 0n, leftover: false, wallet: { staked: 2n, claimable: 90n } });
  });

  it("adds what is already owed to the pending share", () => {
    const reading = at(poolBytes({ staked: 100n, unreleased: 700n, end: WEEK }), positionBytes({ staked: 100n, owed: 33n }), WEEK);
    expect(reading.wallet!.claimable).toBe(733n);
  });

  it("reads a market whose stake pool is not open, or whose reward share goes to a wallet", () => {
    const wallet = { ...staked, rewardsRecipient: "9YFmgs2QU75h3PGDgTqgbeTufTforkmNS1S3hNuG6XWy" as Address };
    expect(readStaking({ state: wallet, pool: { address: POOL, data: null }, position: null, now: 0n })).toMatchObject({ streams: false, open: false, hasShare: true, staked: 0n, wallet: null });
    expect(readStaking({ state: { ...wallet, rewardShareBps: 0n }, pool: { address: POOL, data: null }, position: null, now: 0n }).hasShare).toBe(false);
    // An account at the pool's address that is no stake pool is not read as one.
    expect(readStaking({ state: staked, pool: { address: POOL, data: new Uint8Array(256) }, position: null, now: 0n })).toMatchObject({ streams: true, open: false });
  });
});

// A staker whose associated token account for the token belongs to another wallet (docs/spec/pool4-for-solana.md,
// Claim and unstake; POOL4-64, POOL4-67, round 2 finding R2-02 of #326): the program refuses to pay it
// (`RecipientAccountNotTheirs`), so Aviary offers another account the wallet owns.
describe("a wallet's associated token account", () => {
  const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
  const MINT = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
  const STAKER = "FzCqktFJ7JR7uHohemEHFNt3Rxb24ofvcTh83Pj8Z4Mh";
  const THIEF = "9YFmgs2QU75h3PGDgTqgbeTufTforkmNS1S3hNuG6XWy";
  const ATA = "4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T";
  /** An SPL Token account's 165 bytes: its mint, then its owner. */
  const tokenAccount = (mint: string, owner: string) => {
    const data = new Uint8Array(165);
    data.set(bs58Decode(mint), 0);
    data.set(bs58Decode(owner), 32);
    data[108] = 1; // initialized
    return data;
  };
  const read = (ata: { owner: string; data: Uint8Array | null } | null) =>
    at2({ wallet: STAKER, data: positionBytes({ staked: 5n }), ata: ata && { address: ATA, ...ata } });
  const at2 = (position: Parameters<typeof readStaking>[0]["position"]) => readStaking({ state: { ...staked, tokenMint: MINT as Address }, pool: { address: POOL, data: poolBytes({ staked: 5n }) }, position, now: 0n });

  it("names the wallet it belongs to when that is another wallet, which the program refuses to pay", () => {
    expect(read({ owner: TOKEN, data: tokenAccount(MINT, THIEF) }).wallet).toMatchObject({ staked: 5n, ataTaken: { ata: ATA, by: THIEF } });
  });

  it("says nothing when it is the wallet's own, missing (claim creates it) or not an SPL Token account of the token", () => {
    expect(read({ owner: TOKEN, data: tokenAccount(MINT, STAKER) }).wallet!.ataTaken).toBeNull();
    expect(read({ owner: TOKEN, data: null }).wallet!.ataTaken).toBeNull();
    expect(read(null).wallet!.ataTaken).toBeNull();
    // A Token-2022 associated token account can never change owner (ImmutableOwner), and an account of another mint is not the token's.
    expect(read({ owner: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", data: tokenAccount(MINT, THIEF) }).wallet!.ataTaken).toBeNull();
    expect(read({ owner: TOKEN, data: tokenAccount(STAKER, THIEF) }).wallet!.ataTaken).toBeNull();
  });
});

// The market's reward budget left (docs/spec/pool4-for-solana.md, Where the rewards come from; POOL4-62,
// POOL4-67): every reward share it can still earn, as `reward_budget_left` bounds it, so a week's rate
// is never read as a lasting yield and Open staking closes when it is 0 (`NoRewardBudget`). The program's
// own cases (programs/buy-wall-amm/src/payouts.rs).
describe("the reward budget left", () => {
  const budget = (fields: Partial<typeof staked>) => readStaking({ state: { ...staked, ...fields }, pool: { address: POOL, data: null }, position: null, now: 0n }).budgetLeft;

  it("is the reward share of what the cap can still fall, with what is owed and pending", () => {
    expect(budget({})).toBe(120_000n);
    expect(budget({ rewardsOwed: 5n, retiredRewardable: 1_000n, capFallUnmatched: 2_000n })).toBe(5n + (1_500n * (1_000n + 2_000n + 800_000n)) / 10_000n);
  });

  it("is 0 exactly when nothing can arrive", () => {
    expect(budget({ capDecayPerDay: 0n })).toBe(0n);
    expect(budget({ cap: 200_000n })).toBe(0n);
    expect(budget({ rewardShareBps: 0n })).toBe(0n);
    for (const pending of [{ cap: 200_000n, rewardsOwed: 1n }, { cap: 200_000n, retiredRewardable: 7n }, { capDecayPerDay: 0n, capFallUnmatched: 7n }]) expect(budget(pending)).toBeGreaterThan(0n);
  });
});

// The explainer's facts carry the staking facts the panel shows (#327), from the same one-slot read.
describe("the explainer's staking facts", () => {
  const facts = (pool: Uint8Array | null, stateData = bytesOf(DEMO.market_state.data)) =>
    buyWallFacts({ state: stateData, mint: bytesOf(DEMO.token_mint.data), slot: DEMO.slot, now: NOW, stakePool: { address: DEMO.stake_pool.address, data: pool } });

  it("states the stake pool's figures for a market that streams to stakers, brought up to the Clock", () => {
    const fact = facts(bytesOf(DEMO.stake_pool.data)).find((f) => f.label === "Staking")!;
    expect(fact.source).toBe(`the sampled market's state, read at slot ${DEMO.slot}`);
    const reading = readStaking({ state, pool: { address: DEMO.stake_pool.address, data: bytesOf(DEMO.stake_pool.data) }, position: null, now: NOW });
    expect(fact.value).toBe(
      `The reward share streams to stakers through the market's stake pool, ${DEMO.stake_pool.address}, for good: the rewards recipient handed its role to it, and no key signs for it. ` +
        `3000 tokens staked in 1 position; ${Number(reading.leftToStream) / 1e6} tokens left to stream, until 2026-12-15 04:08 UTC, ${Number(reading.perDay) / 1e6} tokens a day now; ` +
        `219.965276 tokens streamed in and 0.009544 tokens claimed by stakers so far; the market's reward budget left, all the reward share it can still stream, is ${Number(reading.budgetLeft) / 1e6} tokens. Each arrival streams over 7 days with what has not streamed yet; there is no lockup, and a staker may claim or unstake any amount at any time.`,
    );
  });

  it("says a market that can earn no more reward share cannot open staking, and names 0.2.0's leftover as the next stake's (#363)", () => {
    // The demo market with its cap decay cleared and nothing owed or pending: no budget left.
    const decoded = getMarketStateDecoder().decode(bytesOf(DEMO.market_state.data));
    const zero = le(0n, 8);
    const spent = new Uint8Array(getMarketStateEncoder().encode({ ...decoded, capDecayPerDay: zero, rewardsOwed: zero, retiredRewardable: zero, capFallUnmatched: zero }));
    expect(readStaking({ state: readBuyWallState(spent)!, pool: { address: DEMO.stake_pool.address, data: null }, position: null, now: NOW }).budgetLeft).toBe(0n);
    expect(facts(null, spent).find((f) => f.label === "Staking")!.value).toBe(
      `The reward share goes to the market's stake pool, ${DEMO.stake_pool.address}, for good, but staking cannot open: the market can earn no more reward share, its cap no longer falling and nothing owed or pending.`,
    );
    // Rounding dust release 0.2.0 left after its stream ended, with nothing staked: 0.2.1's next stake streams it over a week.
    expect(facts(poolBytes({ unreleased: 3n, end: 100n, time: 200n })).find((f) => f.label === "Staking")!.value).toContain(
      "0 tokens staked in 1 position; 0.000003 tokens left over from rounding by release 0.2.0 after its stream ended, which the next stake streams over 7 days;",
    );
  });

  it("says when staking is not open, and when the reward share goes to a wallet", () => {
    expect(facts(null).find((f) => f.label === "Staking")!.value).toBe(
      `The reward share goes to the market's stake pool, ${DEMO.stake_pool.address}, for good, but staking is not open yet: the rewards wait in the market until anyone opens it.`,
    );
    // The same market with its rewards recipient a wallet.
    const walletState = bytesOf(DEMO.market_state.data);
    const recipient = Buffer.from(walletState).indexOf(Buffer.from(bs58Decode(DEMO.stake_pool.address)));
    walletState.set(bs58Decode("9YFmgs2QU75h3PGDgTqgbeTufTforkmNS1S3hNuG6XWy"), recipient);
    expect(facts(null, walletState).find((f) => f.label === "Staking")!.value).toBe(
      `The reward share goes to the rewards recipient, a wallet, not to stakers. Staking is not open; the rewards recipient may hand its role to the market's stake pool, ${DEMO.stake_pool.address}, which streams the reward share to stakers for good.`,
    );
    // A market with no rewards recipient can never stream its reward share (code review).
    const unset = bytesOf(DEMO.market_state.data);
    unset.fill(0, recipient, recipient + 32);
    expect(facts(null, unset).find((f) => f.label === "Staking")!.value).toBe("None: the market has no rewards recipient, so its reward share can never stream to stakers.");
    expect(facts(bytesOf(DEMO.stake_pool.data), walletState).find((f) => f.label === "Staking")!.value).toMatch(
      /^The reward share goes to the rewards recipient, a wallet, not to stakers\. The stake pool is open, 3000 tokens staked, and earns nothing until the rewards recipient hands its role to it, for good\.$/,
    );
  });
});
