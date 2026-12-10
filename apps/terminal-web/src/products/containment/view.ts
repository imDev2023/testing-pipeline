// What the containment panel, the trade box and the tax AMM's launch form say about a contained token
// (docs/spec/containment-hook.md, "In Aviary"; #76), in words, from the API's reading of the chain
// (`GET /v1/markets/{market}/containment`). The hook is not a strategy, so these words are Aviary's.
import { CONTAINMENT_HOOK_PROGRAM_ADDRESS, MAX_UNLOCK_DEADLINE_SECS } from "containment-hook-scripts/client/index.ts";
import type { ContainableMint, ContainedMint, MarketContainment } from "terminal-api/containment";
import { parseAmount } from "@/trade";
import type { MintFacts } from "terminal-api/contract";

/** Whether `after` shows a mint unlocked that `before` showed contained: the facts and the page then read again. */
export function newlyUnlocked(before: MarketContainment | null, after: MarketContainment): boolean {
  const was = new Set(before?.contained.filter((m) => m.status === "contained").map((m) => m.mint) ?? []);
  return after.contained.some((m) => m.status === "unlocked" && was.has(m.mint));
}

/** Whether `read` shows `mint` unlocked, which the panel waits for after an unlock confirms. */
export const showsUnlocked = (read: MarketContainment | null, mint: string): boolean => read?.contained.some((m) => m.mint === mint && m.status === "unlocked") ?? false;

/** The rule in one line: the panel's, and the trade box's before a buy. */
export const CONTAINED_RULE = "This token can only be bought and sold in this market until it unlocks, and cannot be sent to another wallet.";

/** The tax collected as a share of the goal, in percent to one decimal place, at most 100; null when the tax collected could not be read. */
export function goalShare(entry: ContainedMint): number | null {
  if (entry.collected === null) return null;
  const goal = BigInt(entry.goal);
  if (goal === 0n) return 100;
  const tenths = (BigInt(entry.collected) * 1_000n) / goal;
  return Number(tenths > 1_000n ? 1_000n : tenths) / 10;
}

const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;

/** A span of seconds in its two largest units, the second left out when it is zero: "3 days 5 hours", "2 hours". */
function span(seconds: number): string {
  let left = Math.max(0, Math.floor(seconds));
  const counts = SPAN_UNITS.map(([size, unit]) => {
    const n = Math.floor(left / size);
    left -= n * size;
    return [n, unit] as const;
  });
  const first = counts.findIndex(([n]) => n > 0);
  if (first < 0) return "0 seconds";
  const [n, unit] = counts[first]!;
  const next = counts[first + 1];
  return next && next[0] > 0 ? `${plural(n, unit)} ${plural(next[0], next[1])}` : plural(n, unit);
}

const SPAN_UNITS: readonly (readonly [number, string])[] = [
  [86_400, "day"],
  [3_600, "hour"],
  [60, "minute"],
  [1, "second"],
];

/** The time left until a deadline at `now` (both Unix seconds), or how long ago it passed. */
export function timeLeft(deadline: number, now: number): string {
  return deadline > now ? `in ${span(deadline - now)}` : `passed ${span(now - deadline)} ago`;
}

/** The longest wait a browser timer keeps (2^31 - 1 ms, about 24.8 days); a longer one fires at once. */
const LONGEST_TIMER_MS = 2 ** 31 - 1;

/**
 * How long the panel waits before reading again so the Unlock button appears as the deadline passes: a
 * second past the earliest deadline of a token still contained, measured on the chain's clock at the
 * read. Null when no deadline is ahead, or when one is further than a timer can wait, which the
 * panel's regular reads then bring closer.
 */
export function deadlineWait(read: MarketContainment): number | null {
  const ahead = read.contained.filter((m) => m.status === "contained" && m.deadline > read.chain_time).map((m) => m.deadline);
  if (!ahead.length) return null;
  const wait = (Math.min(...ahead) - read.chain_time + 1) * 1000;
  return wait <= LONGEST_TIMER_MS ? wait : null;
}

/** The trade box's one line before buying `receive` on this market: the rule when it is a contained token, else null. */
export function containedRuleFor(containment: MarketContainment | null, receive: string): string | null {
  return containment?.contained.some((m) => m.mint === receive && m.status === "contained") ? CONTAINED_RULE : null;
}

/**
 * The tax AMM's launch form's refusal of a mint whose transfer hook is ours, before any signature
 * (docs/spec/containment-hook.md, "Launch in v1"): its seed would fail for a token not yet bound, and
 * a token already bound has its home market. Null for any other mint, which the program's own mint
 * rules judge in the simulation.
 */
export function containedLaunchRefusal(facts: MintFacts): string | null {
  const hook = facts.extensions.find((e) => e.name === "Transfer hook");
  if (hook?.address !== CONTAINMENT_HOOK_PROGRAM_ADDRESS) return null;
  const who = facts.token?.symbol ?? facts.token?.name ?? "This token";
  return `${who}'s transfer hook is Aviary's containment hook, so this form cannot launch it: a contained token is launched on a buy wall market by the buy wall AMM's create form or by the containment hook's launch script, each binding it to its home market before the seed, and a token already bound has its home market.`;
}

/** What the buy wall create form does with a typed mint (#376): nothing of containment, wait for its read, refuse it in words, or offer to contain it. */
export type ContainOffer = { kind: "plain" } | { kind: "reading" } | { kind: "refused"; reason: string } | { kind: "offer" };

/**
 * Whether the buy wall create form offers to contain a mint (docs/spec/containment-hook.md, "In Aviary";
 * #376): a mint whose transfer hook is this program, not yet bound, whose mint authority is the connected
 * wallet; a hooked mint it cannot contain is refused, saying why (`found.refusal`, the API's reading of
 * what the hook would refuse, or another wallet's mint authority).
 */
export function containOffer(facts: MintFacts, found: ContainableMint | null, wallet: string | null): ContainOffer {
  const hook = facts.extensions.find((e) => e.name === "Transfer hook");
  if (hook?.address !== CONTAINMENT_HOOK_PROGRAM_ADDRESS) return { kind: "plain" };
  if (!found) return { kind: "reading" };
  if (found.refusal) return { kind: "refused", reason: found.refusal };
  const who = facts.token?.symbol ?? facts.token?.name ?? "This token";
  if (!wallet) return { kind: "refused", reason: `${who} is hooked to the containment hook: connect its mint authority's wallet, ${found.mint_authority}, to contain it.` };
  if (found.mint_authority !== wallet) return { kind: "refused", reason: `${who}'s mint authority is ${found.mint_authority}, not your wallet: only the mint authority can bind it to its home market, so connect that wallet to contain it.` };
  return { kind: "offer" };
}

/** A typed value of the containment's terms: missing, refused with a reason, or read. */
type Reading<T> = { kind: "missing"; reason: string } | { kind: "invalid"; reason: string } | ({ kind: "ok" } & T);

const SOL_DECIMALS = 9;

/** The unlock goal, typed in SOL, in lamports: more than 0, as `bind` requires. */
export function goalReading(text: string): Reading<{ lamports: bigint }> {
  const parsed = parseAmount(text, SOL_DECIMALS);
  if (parsed.kind === "empty") return text.trim() ? { kind: "invalid", reason: "The unlock goal is more than 0 SOL." } : { kind: "missing", reason: "Enter the unlock goal, in SOL." };
  if (parsed.kind === "invalid") return { kind: "invalid", reason: parsed.reason };
  return parsed.value > 0n ? { kind: "ok", lamports: parsed.value } : { kind: "invalid", reason: "The unlock goal is more than 0 SOL." };
}

/** The longest deadline the hook allows after the binding, in days (`MAX_UNLOCK_DEADLINE_SECS`). */
export const MAX_DEADLINE_DAYS = Number(MAX_UNLOCK_DEADLINE_SECS) / 86_400;

/**
 * The unlock deadline, a time typed in the page's own zone (or with one), in Unix seconds: after `now`
 * and at most `MAX_UNLOCK_DEADLINE_SECS` after it, as `bind` allows it after the binding, which comes later.
 */
export function deadlineReading(text: string, now: number): Reading<{ seconds: number }> {
  if (!text.trim()) return { kind: "missing", reason: "Enter the unlock deadline." };
  const at = new Date(text).getTime();
  if (Number.isNaN(at)) return { kind: "invalid", reason: "This is not a date and time." };
  const seconds = Math.floor(at / 1000);
  if (seconds <= now) return { kind: "invalid", reason: "The unlock deadline must be in the future." };
  if (seconds - now > Number(MAX_UNLOCK_DEADLINE_SECS)) return { kind: "invalid", reason: `The unlock deadline may be at most ${MAX_DEADLINE_DAYS} days away, the longest the containment hook allows.` };
  return { kind: "ok", seconds };
}

/**
 * What the create form's rewards recipient becomes as a contained launch starts or ends (`HOOK-71`):
 * the new market's stake pool while it contains a token; once it no longer does (the mint was changed),
 * the wallet again if the field still holds a stake pool it filled, whose market state will never be
 * created, so the plain market's reward share never goes to an address nobody can sign for (code review).
 * Null leaves the field as it is.
 */
export function rewardsRecipientFor({ containing, pool, filled, current, wallet }: { containing: boolean; pool: string | null; filled: string | null; current: string; wallet: string | null }): string | null {
  if (containing) return pool && current !== pool ? pool : null;
  return filled && current === filled ? (wallet ?? "") : null;
}
