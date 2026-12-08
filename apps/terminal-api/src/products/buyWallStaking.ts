// A buy wall market's staking as Aviary reads it (docs/spec/pool4-for-solana.md, Staking and In Aviary;
// POOL4-67; #327): the market's stake pool and a wallet's stake position, read with the market state
// and the Clock at one slot through the program's generated client, and the stream brought up to that
// Clock by the spec's three steps, exactly as every staking instruction first brings it
// (programs/buy-wall-amm/src/staking.rs, `Stream::accrue` and `settle`), so what a wallet is told it
// can claim is what `claim` would pay at that moment. The panel and the explainer's facts both read
// staking through this module.
import { getAddressEncoder, getProgramDerivedAddress, type Address, type ReadonlyUint8Array } from "@solana/kit";
import { getStakePoolDecoder, getStakePoolSize, STAKE_POOL_DISCRIMINATOR } from "buy-wall-amm-scripts/client/accounts/stakePool.ts";
import { getStakePositionDecoder, getStakePositionSize, STAKE_POSITION_DISCRIMINATOR } from "buy-wall-amm-scripts/client/accounts/stakePosition.ts";
import { findStakePoolPda } from "buy-wall-amm-scripts/client/pdas/stakePool.ts";
import { BUY_WALL_AMM_PROGRAM_ADDRESS } from "buy-wall-amm-scripts/client/programs/buyWallAmm.ts";

/** What of a market state staking reads: who its reward share goes to, and how large that share is. */
type MarketStaking = { rewardsRecipient: Address; rewardShareBps: bigint };

/** The market's stake pool, `["stake_pool", market_state]` (POOL4-61). */
export const stakePoolAddress = async (marketState: string): Promise<Address> => (await findStakePoolPda({ marketState: marketState as Address }))[0];

/** A wallet's stake position in a market, `["stake", market_state, owner]` (POOL4-61). */
export async function stakePositionAddress(marketState: string, owner: string): Promise<Address> {
  const key = getAddressEncoder();
  const [position] = await getProgramDerivedAddress({ programAddress: BUY_WALL_AMM_PROGRAM_ADDRESS, seeds: [new TextEncoder().encode("stake"), key.encode(marketState as Address), key.encode(owner as Address)] });
  return position;
}

const unsigned = (bytes: ReadonlyUint8Array): bigint => bytes.reduceRight((value, byte) => (value << 8n) | BigInt(byte), 0n);
const signed = (bytes: ReadonlyUint8Array): bigint => BigInt.asIntN(64, unsigned(bytes));
const isAccount = (data: Uint8Array, size: number, discriminator: ReadonlyUint8Array) => data.length === size && discriminator.every((byte, i) => data[i] === byte);

/** The stream's part of a stake pool, the fields the spec's three steps touch. */
type Stream = { staked: bigint; unreleased: bigint; end: bigint; time: bigint; rewardPerToken: bigint; releasedUnsettled: bigint };
type Pool = Stream & { streamedIn: bigint; claimed: bigint; positions: bigint };
type Position = { staked: bigint; rewardPerTokenPaid: bigint; owed: bigint };

function readPool(data: Uint8Array): Pool | null {
  if (!isAccount(data, getStakePoolSize(), STAKE_POOL_DISCRIMINATOR)) return null;
  const p = getStakePoolDecoder().decode(data);
  return {
    staked: unsigned(p.staked),
    unreleased: unsigned(p.streamUnreleased),
    end: signed(p.streamEnd),
    time: signed(p.streamTime),
    rewardPerToken: unsigned(p.rewardPerToken),
    releasedUnsettled: unsigned(p.releasedUnsettled),
    streamedIn: unsigned(p.streamedIn),
    claimed: unsigned(p.claimed),
    positions: unsigned(p.positions),
  };
}

function readPosition(data: Uint8Array): Position | null {
  if (!isAccount(data, getStakePositionSize(), STAKE_POSITION_DISCRIMINATOR)) return null;
  const p = getStakePositionDecoder().decode(data);
  return { staked: unsigned(p.staked), rewardPerTokenPaid: unsigned(p.rewardPerTokenPaid), owed: unsigned(p.owed) };
}

/** The all-zero key: a recipient left unset at creation. */
const UNSET_KEY = "11111111111111111111111111111111";
const SHIFT = 64n;
const WRAP = (1n << 128n) - 1n;
const DAY = 86_400n;

/**
 * The stream brought up to `now` (docs/spec/pool4-for-solana.md, The stream, steps 1 to 3): paused while
 * nothing is staked, its end moving later; otherwise what has streamed since `time` released into the
 * accumulator, floored, the accumulator wrapping at 2^128. A `now` no later than `time` changes nothing.
 */
export function accrue(stream: Stream, now: bigint): Stream {
  if (now <= stream.time) return stream;
  const next = { ...stream, time: now };
  if (stream.time < stream.end) {
    if (stream.staked === 0n) next.end = stream.end + (now - stream.time);
    else {
      const until = now < stream.end ? now : stream.end;
      const released = (stream.unreleased * (until - stream.time)) / (stream.end - stream.time);
      next.unreleased = stream.unreleased - released;
      next.releasedUnsettled = stream.releasedUnsettled + released;
      next.rewardPerToken = (stream.rewardPerToken + (released << SHIFT) / stream.staked) & WRAP;
    }
  }
  return next;
}

/** A position's rewards settled against the accumulator: its `owed` and its pending share, floored, the difference taken modulo 2^128. */
export const claimableOf = (stream: Pick<Stream, "rewardPerToken">, position: Position): bigint => position.owed + ((position.staked * ((stream.rewardPerToken - position.rewardPerTokenPaid) & WRAP)) >> SHIFT);

/** A market's staking as the panel and the explainer state it, every amount in token units and every time in Unix seconds. */
export type StakingReading = {
  /** The market's stake pool's address. */
  pool: Address;
  /** Whether the market's reward share streams to its stakers: its rewards recipient is its stake pool (POOL4-62). */
  streams: boolean;
  /** The rewards recipient, the stake pool when `streams`; null for a market created with none. */
  rewardsRecipient: Address | null;
  /** Whether staking can open: the market has a reward share to stream. */
  canOpen: boolean;
  /** Whether the stake pool exists. The figures below are 0 while it does not. */
  open: boolean;
  staked: bigint;
  /** What has arrived and not been released yet, at the Clock read. */
  leftToStream: bigint;
  /** When the stream will have released all of it at the current rate; it moves later while nothing is staked. */
  streamEnd: bigint;
  /** Whether the stream is paused, rewards waiting and nothing staked, its end moving later. */
  paused: boolean;
  /**
   * Whether what is left is rounding dust the last staker's leaving returned to an ended stream: nothing
   * releases it or moves its end until the next rewards arrive, which stream it with them.
   */
  leftover: boolean;
  /** The rate now, tokens a day, floored. */
  perDay: bigint;
  /** Lifetime totals: rewards that have arrived, and rewards paid to stakers. */
  streamedIn: bigint;
  claimed: bigint;
  /** The open positions. */
  positions: bigint;
  /** The connected wallet's stake and what `claim` would pay it at the Clock read; null when no wallet was asked about. */
  wallet: { staked: bigint; claimable: bigint } | null;
};

/**
 * A market's staking from its state, its stake pool's account and a wallet's position's account (null
 * data for an account that does not exist; `position` null when no wallet is asked about), all read at
 * one slot with the Clock's time `now`.
 */
export function readStaking({ state, pool, position, now }: { state: MarketStaking; pool: { address: string; data: Uint8Array | null }; position: { data: Uint8Array | null } | null; now: bigint }): StakingReading {
  const read = pool.data ? readPool(pool.data) : null;
  const stream = read ? accrue(read, now) : null;
  const held = position?.data ? readPosition(position.data) : null;
  const streaming = stream !== null && stream.staked > 0n && now < stream.end;
  return {
    pool: pool.address as Address,
    streams: state.rewardsRecipient === pool.address,
    rewardsRecipient: state.rewardsRecipient === UNSET_KEY ? null : state.rewardsRecipient,
    canOpen: state.rewardShareBps > 0n,
    open: read !== null,
    staked: stream?.staked ?? 0n,
    leftToStream: stream?.unreleased ?? 0n,
    streamEnd: stream?.end ?? 0n,
    paused: stream !== null && stream.staked === 0n && stream.unreleased > 0n && stream.time < stream.end,
    leftover: stream !== null && stream.staked === 0n && stream.unreleased > 0n && stream.time >= stream.end,
    perDay: streaming ? (stream.unreleased * DAY) / (stream.end - now) : 0n,
    streamedIn: read?.streamedIn ?? 0n,
    claimed: read?.claimed ?? 0n,
    positions: read?.positions ?? 0n,
    wallet: position === null ? null : { staked: held?.staked ?? 0n, claimable: held && stream ? claimableOf(stream, held) : 0n },
  };
}
