// Curve launches read from their market states (#274; docs/spec/pipescope-launches.md). A curve
// strategy's market state is its curve account, which the indexer already reads after every event that
// touches a market (./accounts), so a launch's progress is read from the same bytes, at the same slot,
// with no read of its own. Each reader is Aviary's reading of the strategy's published source at the
// commit named beside it, checked against the account's discriminator and exact size, so a curve
// written by any other version reads as unreadable rather than as a guess; third-party curves can fall
// out of date when they upgrade, as their strategy cards say.
//
// Two shapes of launch:
// - `ubc`: Pipeline UBC, which raises a threshold in its quote token, may have a deadline, and graduates
//   into a new market on another strategy, or refunds at one rate per token if that never happens.
// - `sells-out`: a curve that sells a fixed number of tokens and, at the buy that takes the last one,
//   becomes a constant-product pool in the same market, with no deadline and no refunds.
import { address as asAddress, getAddressDecoder, getAddressEncoder, getProgramDerivedAddress, getUtf8Encoder } from "@solana/kit";

/** Pipeline's router, under which every market's address is derived. */
export const ROUTER_PROGRAM = "PiPEf4fFBpYXCtgfiWgVWzZNXnq2wZ7bnXidJCTwf34";

/** UBC's window to graduate a complete curve before it refunds: `GRADUATION_WINDOW_SECONDS`, 3 days. */
export const UBC_GRADUATION_WINDOW_SECONDS = 3 * 24 * 60 * 60;

/**
 * A curve's figures for drawing its shape (#305; docs/spec/pipescope-launches.md, The curve's shape):
 * every readable curve is a constant-product curve over virtual reserves, pricing as if it held
 * `virtualQuote + quote` of the quote token and `tokensAtStart - sold` tokens.
 */
export type LaunchCurve = {
  /** The curve's virtual quote reserve. */
  virtualQuote: bigint;
  /** The real quote the curve holds on its line: UBC's raise; a sells-out curve's quote reserve; null once a sells-out curve became a pool, whose reserves are `pool`. */
  quote: bigint | null;
  /** The token side the curve opened with: UBC's virtual tokens; a sells-out curve's virtual tokens and every token it sells. */
  tokensAtStart: bigint;
  /** Tokens sold along the curve. */
  sold: bigint;
  /** Tokens the curve sells before it graduates. */
  forSale: bigint;
  /** Tokens that seed the pool at graduation. */
  seeded: bigint;
  /** A fee the curve keeps in its own reserves at every trade (the gacha curve's), which lifts its invariant. */
  feeInReservesBps: number;
  /** A sells-out curve's pool once it graduated: its quote and token reserves. */
  pool: { quote: bigint; tokens: bigint } | null;
};

/**
 * Where a launch stands, as its curve account records it: UBC sets `refunding` only at the first
 * redemption, and `cancelled` (since 1.4) when the leftover recipient of an existing token's launch
 * cancels it before it opens, for good.
 */
export type LaunchStatus = "awaiting-funds" | "on-curve" | "complete" | "graduated" | "refunding" | "cancelled";

export type Launch = {
  kind: "ubc" | "sells-out";
  status: LaunchStatus;
  /**
   * Whether the curve's program no longer reads its account, left behind by an upgrade (a stranded
   * market): what it records stays as it was, but it can no longer be traded, graduated or redeemed.
   * Pipeline UBC 1.5's curves of 1.2 to 1.4's layout (#471).
   */
  stranded: boolean;
  tokenMint: string;
  quoteMint: string;
  /** The quote the curve has raised, in its smallest units: UBC's `raised`, after fees; a sells-out curve's quote reserve. */
  raised: bigint;
  /** How far the curve has gone, in the units of `target`: UBC's raise; a sells-out curve's tokens sold. */
  progress: bigint;
  /** What completes the curve: UBC's threshold in the quote token; a sells-out curve's tokens for sale. */
  target: bigint;
  /** Tokens the curve has sold. */
  sold: bigint;
  /** Unix seconds: when the curve opened, its deadline, when it completed, when it graduated, and when a complete curve can no longer graduate; null where it has none. */
  openedAt: number | null;
  deadlineAt: number | null;
  completedAt: number | null;
  graduatedAt: number | null;
  graduationClosesAt: number | null;
  /** A UBC curve's deadline as a span of seconds from when it opens, null for none: all a curve of an existing token not funded yet can say of it. */
  deadlineSeconds: number | null;
  /** The slot of a sells-out curve's graduating trade, null before it. */
  graduationSlot: bigint | null;
  /** The strategy a UBC curve graduates into, and once graduated, its new market's state. */
  targetProgram: string | null;
  graduatedProgram: string | null;
  graduatedMarketState: string | null;
  /** UBC's creator fees not yet claimed, which a refund leaves out of the pool. */
  creatorFees: bigint;
  /** A refunding UBC curve's rate, fixed by its first redemption, `quote` shared over `tokens`, and the tokens redeemed so far; null before. */
  refund: { quote: bigint; tokens: bigint; redeemed: bigint } | null;
  /** The curve's figures for drawing its shape. */
  curve: LaunchCurve;
};

/** Why a launch could not be read: no state, a layout this reader does not know, or a source that is not published. */
export type LaunchUnreadable = "missing" | "layout" | "unpublished";

export type LaunchRead = { ok: true; launch: Launch } | { ok: false; why: LaunchUnreadable };

type Reader = (state: Uint8Array) => Launch | null;

// ---- Bytes ----

const view = (d: Uint8Array) => new DataView(d.buffer, d.byteOffset, d.byteLength);
const u64 = (d: Uint8Array, at: number) => view(d).getBigUint64(at, true);
const i64 = (d: Uint8Array, at: number) => Number(view(d).getBigInt64(at, true));
const u32 = (d: Uint8Array, at: number) => view(d).getUint32(at, true);
const u16 = (d: Uint8Array, at: number) => view(d).getUint16(at, true);
const hex = (d: Uint8Array) => Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("");

const addresses = getAddressDecoder();
/** The address at `at`. */
const address = (d: Uint8Array, at: number): string => addresses.decode(d.subarray(at, at + 32));
const DEFAULT_ADDRESS = "11111111111111111111111111111111";
const addressOrNull = (d: Uint8Array, at: number) => {
  const a = address(d, at);
  return a === DEFAULT_ADDRESS ? null : a;
};

/** A state of exactly `size` bytes that starts with `discriminator` (hex), as Anchor writes an account. */
const shaped = (state: Uint8Array, discriminator: string, size: number) => state.length === size && hex(state.subarray(0, 8)) === discriminator;

// ---- Pipeline UBC (MetalLegBob/pipeline-ubc, programs/bonding-curve/src/lib.rs, `Curve`) ----
// Two layouts of one account. Version 1.2 (1b566a5) wrote `CurveV1_2`'s, which 1.3 (ec69344, on devnet
// since slot 533,098,932; #412) and 1.4 (aa953c9, since slot 534,732,388; #457) kept, 1.4 adding its
// last status, `Cancelled`. Version 1.5 (9182bd2, since slot 537,795,951; #471) keeps every field and
// status but starts the account with a 9-byte prefix, `sha256("account:CurveV1_5")[..8]` then the
// layout's version, 1, so every field is one byte later; and it refuses every curve of the earlier
// layout, which can then no longer trade, graduate or redeem: such a curve still reads, stranded.

/** Where a layout of UBC's curve account starts its fields, and whether the program devnet runs still reads it. */
type UbcLayout = {
  /** What the account starts with (hex): Anchor's 8-byte discriminator, and from 1.5 the layout's version after it. */
  prefix: string;
  /** The account's size, with `target_seed_data` at its most, 256 bytes. */
  size: number;
  /** Whether the program's current version refuses curves of this layout (PIPESCOPE-346). */
  stranded: boolean;
};

/** 1.2 to 1.4's `CURVE_DISCRIMINATOR` and size. */
const UBC_1_2: UbcLayout = { prefix: "ed3f031d1f694923", size: 981, stranded: true };
/** 1.5's `CURVE_DISCRIMINATOR`, its 8 bytes and the version, 1, and its size. */
const UBC_1_5: UbcLayout = { prefix: "6db86992e2d454bb01", size: 982, stranded: false };
const UBC_MAX_SEED_DATA = 256;
// 1.4's status 5, `cancelled`, is read one deploy after the web app that accepts it (#457): a deploy puts
// the API live before the web app is built, and a web app from before it refuses a whole page of markets
// holding a stage it does not know.
const UBC_STATUS: readonly LaunchStatus[] = ["awaiting-funds", "on-curve", "complete", "graduated", "refunding"];

/** A reader of one layout: `o` is how far its fields sit past 1.2's, the prefix's bytes beyond 8. */
const ubcOf =
  (layout: UbcLayout): Reader =>
  (d) => {
    if (d.length !== layout.size || hex(d.subarray(0, layout.prefix.length / 2)) !== layout.prefix) return null;
    const o = layout.prefix.length / 2 - 8;
    const status = UBC_STATUS[d[8 + o]!];
    const seedLength = u32(d, o + 534);
    if (!status || seedLength > UBC_MAX_SEED_DATA) return null;
    // The fields after `target_seed_data` follow its length.
    const p = o + 538 + seedLength;
    const openedAt = i64(d, o + 486);
    const deadlineSeconds = i64(d, o + 494);
    const completedAt = i64(d, p + 82);
    const graduatedAt = i64(d, p + 90);
    const raised = u64(d, o + 314);
    const fixed = status === "refunding";
    return {
      kind: "ubc",
      status,
      stranded: layout.stranded,
      tokenMint: address(d, o + 42),
      quoteMint: address(d, o + 74),
      raised,
      progress: raised,
      target: u64(d, o + 298),
      sold: u64(d, o + 306),
      // 0 until an existing-mint curve is funded.
      openedAt: openedAt === 0 ? null : openedAt,
      deadlineAt: deadlineSeconds > 0 && openedAt !== 0 ? openedAt + deadlineSeconds : null,
      completedAt: completedAt === 0 ? null : completedAt,
      graduatedAt: graduatedAt === 0 ? null : graduatedAt,
      graduationClosesAt: completedAt === 0 ? null : completedAt + UBC_GRADUATION_WINDOW_SECONDS,
      deadlineSeconds: deadlineSeconds > 0 ? deadlineSeconds : null,
      graduationSlot: null,
      targetProgram: address(d, o + 502),
      graduatedProgram: addressOrNull(d, p + 98),
      graduatedMarketState: addressOrNull(d, p + 130),
      creatorFees: u64(d, o + 330),
      refund: fixed ? { quote: u64(d, p + 162), tokens: u64(d, p + 170), redeemed: u64(d, p + 178) } : null,
      // `virtual_quote`, `virtual_tokens`, `curve_tokens` and `graduation_tokens`; its curve fee goes to the creator's bucket, not its reserves.
      curve: { virtualQuote: u64(d, o + 266), quote: raised, tokensAtStart: u64(d, o + 274), sold: u64(d, o + 306), forSale: u64(d, o + 282), seeded: u64(d, o + 290), feeInReservesBps: 0, pool: null },
    };
  };

const ubc15 = ubcOf(UBC_1_5);
const ubc12 = ubcOf(UBC_1_2);
const ubc: Reader = (d) => ubc15(d) ?? ubc12(d);

// ---- Curves that sell out into a pool in their own market ----

/** Where a sells-out curve keeps the fields its launch is read from, and its mints' order: the quote first. */
type SellsOutLayout = {
  discriminator: string;
  size: number;
  supply: number;
  curveSupply: number;
  virtualQuote: number;
  virtualToken: number;
  graduated: number;
  quoteReserve: number;
  tokenReserve: number;
  graduationSlot: number;
  /** Where a curve fee kept in the reserves is, if the curve has one. */
  feeInReserves?: number;
};

function sellsOut(layout: SellsOutLayout): Reader {
  return (d) => {
    if (!shaped(d, layout.discriminator, layout.size) || d[layout.graduated]! > 1) return null;
    const curveSupply = u64(d, layout.curveSupply);
    const left = u64(d, layout.tokenReserve);
    const graduated = d[layout.graduated] === 1;
    // On the curve, the token reserve is what is left of the curve's tokens; once graduated, it is the pool's.
    const sold = graduated ? curveSupply : left > curveSupply ? 0n : curveSupply - left;
    const slot = u64(d, layout.graduationSlot);
    const virtualToken = u64(d, layout.virtualToken);
    const quoteReserve = u64(d, layout.quoteReserve);
    return {
      kind: "sells-out",
      status: graduated ? "graduated" : "on-curve",
      stranded: false,
      quoteMint: address(d, 8),
      tokenMint: address(d, 40),
      raised: quoteReserve,
      progress: sold,
      target: curveSupply,
      sold,
      openedAt: null,
      deadlineAt: null,
      completedAt: null,
      graduatedAt: null,
      graduationClosesAt: null,
      deadlineSeconds: null,
      graduationSlot: slot === 0n ? null : slot,
      targetProgram: null,
      graduatedProgram: null,
      graduatedMarketState: null,
      creatorFees: 0n,
      refund: null,
      curve: {
        virtualQuote: u64(d, layout.virtualQuote),
        quote: graduated ? null : quoteReserve,
        tokensAtStart: virtualToken + curveSupply,
        sold,
        forSale: curveSupply,
        // Never below nothing, as `sold` above: an account whose supply is below its tokens for sale holds none back.
        seeded: u64(d, layout.supply) > curveSupply ? u64(d, layout.supply) - curveSupply : 0n,
        feeInReservesBps: layout.feeInReserves === undefined ? 0 : u16(d, layout.feeInReserves),
        pool: graduated ? { quote: quoteReserve, tokens: left } : null,
      },
    };
  };
}

/** Anchor's discriminator of an account named `Launch`, and of one named `Curve`. */
const LAUNCH_ACCOUNT = "903333a3ce55d526";
const CURVE_ACCOUNT = "bfb4f942b44733b6";

/** The launch curve (Heisenburgirs/pipeline f143081, Pipeline's PR 2, programs/launch-curve/src/lib.rs, `Launch`). */
const launchCurve = sellsOut({ discriminator: LAUNCH_ACCOUNT, size: 294, supply: 168, curveSupply: 176, virtualQuote: 184, virtualToken: 192, graduated: 204, quoteReserve: 205, tokenReserve: 213, graduationSlot: 221 });
/** The perp-backed curve (Heisenburgirs/pipeline 2ceae74, programs/perp-curve/src/lib.rs, `Launch`): the launch curve's fields, then its treasury's. */
const perpCurve = sellsOut({ discriminator: LAUNCH_ACCOUNT, size: 394, supply: 168, curveSupply: 176, virtualQuote: 184, virtualToken: 192, graduated: 204, quoteReserve: 205, tokenReserve: 213, graduationSlot: 221 });
/** The gacha curve (Heisenburgirs/pipeline da71491, programs/gacha-curve/src/lib.rs, `Curve`). */
const gachaCurve = sellsOut({ discriminator: CURVE_ACCOUNT, size: 364, supply: 323, curveSupply: 304, virtualQuote: 184, virtualToken: 192, graduated: 314, quoteReserve: 168, tokenReserve: 176, graduationSlot: 315, feeInReserves: 218 });

// ---- The strategies ----

/**
 * The curve strategies on devnet, by program: each with its reader, or none where Aviary cannot read
 * its launches because its source is not published. A strategy not here is no curve, Sniper Tax Launch
 * among them: its markets are pools from launch, with no curve to graduate from.
 */
export const LAUNCH_READERS: Readonly<Record<string, Reader | null>> = {
  ETrmUegraeyB7B6fXBfANmV7w9aEwM3wUEUzFHqo5zAb: ubc,
  "4scUVyL9JbLjvkppBk8PYNGRPMCQfp7ppdBFkthDYPLA": launchCurve,
  "4LHmX6x7xgB2eNeuRsuF3U3huhFoyfYeddRLzsBwzvPc": perpCurve,
  "2TmcmquxnCB8AHoLmLJFYxZnVQdm9pREMEsmHqByQq7G": gachaCurve,
  // PipeUp Launchpad: its metadata says each launch sells out into a pool in its own market, but its
  // source is not published, so where a launch stands cannot be read from its curve.
  "4iXya1F7TozDVKnBCCjUL1pHe1xgneC2qqhVjW4rEFNo": null,
};

/** Whether a strategy is a curve Aviary knows, whether or not it can read its launches. */
export const isLaunchStrategy = (program: string) => Object.hasOwn(LAUNCH_READERS, program);

/** A market's launch from its strategy and its market state's bytes; null when its strategy is no curve Aviary knows. */
export function launchOf(strategy: string, state: Uint8Array | null): LaunchRead | null {
  if (!isLaunchStrategy(strategy)) return null;
  const read = LAUNCH_READERS[strategy];
  if (!read) return { ok: false, why: "unpublished" };
  if (!state) return { ok: false, why: "missing" };
  const launch = read(state);
  return launch ? { ok: true, launch } : { ok: false, why: "layout" };
}

/**
 * The market a UBC curve graduated into: the router's address for a market of the strategy it graduated
 * into with the new market state, `["market", program, market_state]`; null before it graduates.
 */
export async function graduatedMarketOf(launch: Launch): Promise<string | null> {
  if (launch.status !== "graduated" || !launch.graduatedProgram || !launch.graduatedMarketState) return null;
  const encode = getAddressEncoder();
  const [market] = await getProgramDerivedAddress({
    programAddress: asAddress(ROUTER_PROGRAM),
    seeds: [getUtf8Encoder().encode("market"), encode.encode(asAddress(launch.graduatedProgram)), encode.encode(asAddress(launch.graduatedMarketState))],
  });
  return market;
}

/**
 * Where a launch stands at `now` (Unix seconds): waiting for its tokens, on its curve, at its threshold
 * and waiting to graduate, graduated, refunding, or cancelled before it opened. A UBC curve refunds from
 * its deadline, or once a complete curve's 3 days to graduate are over, though its account keeps its
 * earlier status until the first redemption (`refundsFrom`).
 */
export type LaunchStage = "awaiting-funds" | "on-curve" | "threshold-reached" | "graduated" | "refunding" | "cancelled";

/**
 * From when a launch refunds, if nothing changes on chain first: 0 when it already does, null when it
 * never will as it stands. A stranded curve never comes to refund, since its program can no longer
 * redeem it; one refunding already stays so, with what its account records of its refund.
 */
export function refundsFrom(launch: Launch): number | null {
  if (launch.stranded && launch.status !== "refunding") return null;
  switch (launch.status) {
    case "refunding":
      return 0;
    case "complete":
      return launch.graduationClosesAt;
    case "on-curve":
      return launch.deadlineAt;
    case "awaiting-funds":
    case "graduated":
    case "cancelled":
      return null;
  }
}

export function launchStage(launch: Launch, now: number): LaunchStage {
  return stageOf(launch.status, refundsFrom(launch), now);
}

/** A launch's stage at `now` from what is kept of it: its account's status and from when it refunds (`refundsFrom`). The feed's filter states the same in SQL. */
export function stageOf(status: LaunchStatus, refundsFromSeconds: number | null, now: number): LaunchStage {
  if (status === "graduated" || status === "awaiting-funds" || status === "cancelled") return status;
  if (refundsFromSeconds !== null && now >= refundsFromSeconds) return "refunding";
  return status === "complete" ? "threshold-reached" : "on-curve";
}

/** How far the curve has gone towards what completes it, in parts per million, at most a million. */
export function progressPpm(launch: Launch): number {
  if (launch.target <= 0n) return 0;
  const ppm = (launch.progress * 1_000_000n) / launch.target;
  return Number(ppm > 1_000_000n ? 1_000_000n : ppm);
}
