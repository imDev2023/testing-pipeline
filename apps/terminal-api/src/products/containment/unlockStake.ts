// The unlock with a stake in the same transaction (docs/spec/containment-hook.md, "What moves while
// contained" and "In Aviary"; C002 of #374, #376): on a buy wall home market nothing can be staked while
// the token is contained, so the reward share kept as `rewards_owed` streams over the stream's week from
// the first stake after the unlock, and whoever stakes first earns `lead / 604,800` of the backlog for a
// lead of `lead` seconds. Aviary offers every holder the unlock and a stake in one transaction, so nobody
// needs to race the unlocker: the buy wall AMM's own `open_staking`, when nobody has opened staking yet,
// and `stake`, each from the strategy's metadata, after the hook's `unlock`, which clears the token's
// transfer hook, so the stake's transfer calls no hook.
import type { Address, Instruction, Rpc, SolanaRpcApi } from "@solana/kit";
import { HTTPException } from "hono/http-exception";
import type { readFormSource } from "../../forms";
import { actionTransaction } from "../../trading/action";
import { readMarketOnChain } from "../../trading/market";
import { BUY_WALL_AMM_PROGRAM_ADDRESS, readBuyWallState, stakePoolAddress } from "../buyWall";
import { bytesOf } from "./read";

const unprocessable = (message: string) => new HTTPException(422, { message });

/** What goes after `unlock`: `open_staking` when the pool is not open, then the stake, built for `trader`. */
export type StakeAfterUnlock = { instructions: Instruction[]; stake: Instruction; opensStaking: boolean };

/**
 * The stake to send after the unlock of a token homed on `market`, refused for a home market that is no
 * buy wall market, for one with no reward share, and for a strategy whose metadata describes no stake.
 * Whether the unlock is due, and whether the trader holds the tokens, is left to the simulation.
 */
export async function stakeAfterUnlock(
  rpc: Rpc<SolanaRpcApi>,
  /** The home market's strategy as Aviary recorded it, and that strategy's forms, read from the database. */
  recorded: () => Promise<{ strategy: string | null; source: Awaited<ReturnType<typeof readFormSource>> }>,
  { market, trader, amount }: { market: Address; trader: Address; amount: string },
): Promise<StakeAfterUnlock> {
  const { strategy, source } = await recorded();
  if (strategy !== BUY_WALL_AMM_PROGRAM_ADDRESS) throw unprocessable("Only a buy wall home market has a stake pool to join in the unlock's transaction; this token's home market is a tax AMM market.");
  const onChain = await readMarketOnChain(rpc, market);
  const { value } = await rpc.getMultipleAccounts([onChain.view.marketState], { encoding: "base64", commitment: "confirmed" }).send();
  const state = value[0] ? readBuyWallState(bytesOf(value[0].data)) : null;
  if (!state) throw unprocessable("This token's home market state cannot be read as a buy wall market's, so no stake can be built for it.");
  if (state.rewardShareBps === 0n) throw unprocessable("This token's home market has no reward share, so staking never opens on it and there is nothing to stake for.");
  const actions = source?.actions?.result.ok ? source.actions.result.actions : null;
  const named = (name: string) => actions?.find((a) => a.name === name) ?? null;
  const stakeAction = named("stake");
  const openAction = named("open_staking");
  if (!stakeAction || !openAction) throw unprocessable("The buy wall AMM's metadata describes no stake or open_staking action, so no stake can be built after the unlock.");
  const pool = await stakePoolAddress(onChain.view.marketState);
  const { value: poolAccount } = await rpc.getAccountInfo(pool, { encoding: "base64", commitment: "confirmed", dataSlice: { offset: 0, length: 0 } }).send();
  const tokenPrograms = Object.fromEntries(onChain.mints.map((m) => [m.address, m.tokenProgram]));
  const build = (action: NonNullable<typeof stakeAction>, args: Record<string, string>) => actionTransaction({ action, market: onChain.view, trader, args, inputs: {}, tokenPrograms, rpc });
  const opens = poolAccount === null;
  const open = opens ? await build(openAction, {}) : null;
  const staked = await build(stakeAction, { amount });
  return { instructions: [...(open?.instructions ?? []), ...staked.instructions], stake: staked.action, opensStaking: opens };
}
