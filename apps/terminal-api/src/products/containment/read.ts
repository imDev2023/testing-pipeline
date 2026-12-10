// A home market's containment, read from the chain at one slot (docs/spec/containment-hook.md, "In
// Aviary"; #76): each Token-2022 mint of the market, its hook config and the market's state, with the
// Clock the deadline is measured against.
//
// A token is contained when its transfer hook program is ours, its hook authority is its unlock PDA
// and its config exists; anything less is shown as nothing, since a mint can name our hook without
// being bound. A token whose config records its unlock, with both hook fields cleared as `unlock`
// leaves them, is shown as unlocked, when and by which of the two.
import { TOKEN_2022_PROGRAM_ADDRESS } from "@pipeline-sol/sdk";
import { ExtensionType } from "@solana-program/token-2022";
import { address, getBase64Encoder, type Address, type Rpc, type Signature, type SolanaRpcApi } from "@solana/kit";
import { CONFIG_DISCRIMINATOR, CONTAINMENT_HOOK_PROGRAM_ADDRESS, findConfigPda, findUnlockPda, getConfigDecoder, type Config } from "containment-hook-scripts/client/index.ts";
import { getTaxMarketDecoder, getTaxMarketSize, MarketStatus, SUITE_SHARE_BPS, TAX_AMM_PROGRAM_ADDRESS, TAX_MARKET_DISCRIMINATOR, type TaxMarket } from "tax-amm-scripts/client/index.ts";
import { PIPELINE_FEE_BPS } from "@pipeline-sol/sdk";
import { CONTAINMENT } from "../../config";
import { extensionTypes, transferHookFields } from "../../trading/market";
import { BUY_WALL_AMM_PROGRAM_ADDRESS, DESIGNER_SHARE_BPS, readBuyWallState, rewardBudgetLeft, stakePoolAddress, SUITE_SHARE_BPS as BUY_WALL_SUITE_SHARE_BPS, type BuyWallState } from "../buyWall";
import type { ContainedMint, MarketContainment, UnlockBy } from "./contract";

const CLOCK_SYSVAR = address("SysvarC1ock11111111111111111111111111111111");
/** The tax AMM state version the hook reads; any other counts as a goal not reached, as the hook counts it (`HOOK-43`). */
const TAX_MARKET_VERSION = 1;
/** The buy wall AMM layout version the hook reads (`HOOK-59`), and its status once seeded. */
const BUY_WALL_LAYOUT_VERSION = 1;
const BUY_WALL_OPEN = 2;

const base64 = getBase64Encoder();
export const bytesOf = (data: readonly [string, string]) => new Uint8Array(base64.encode(data[0]));
const startsWith = (bytes: Uint8Array, prefix: ArrayLike<number>) => bytes.length >= prefix.length && Array.from(prefix).every((b, i) => bytes[i] === b);

/** A tax market's state as the hook reads it, owner, size, discriminator and version checked; null for anything else. */
function taxMarketOf(account: { owner: string; data: Uint8Array } | null): TaxMarket | null {
  if (!account || account.owner !== TAX_AMM_PROGRAM_ADDRESS) return null;
  const { data } = account;
  if (data.length !== getTaxMarketSize() || !startsWith(data, TAX_MARKET_DISCRIMINATOR) || data[8] !== TAX_MARKET_VERSION) return null;
  return getTaxMarketDecoder().decode(data);
}

/** A buy wall market state as the hook reads it, owner, size, discriminator and layout version checked; null for anything else. */
function buyWallMarketOf(account: { owner: string; data: Uint8Array } | null): BuyWallState | null {
  if (!account || account.owner !== BUY_WALL_AMM_PROGRAM_ADDRESS) return null;
  const state = readBuyWallState(account.data);
  return state && state.layoutVersion === BUY_WALL_LAYOUT_VERSION ? state : null;
}

/** The hook's config from its account, owner and discriminator checked; null for anything else. */
export function configOf(account: { owner: string; data: Uint8Array } | null): Config | null {
  if (!account || account.owner !== CONTAINMENT_HOOK_PROGRAM_ADDRESS || !startsWith(account.data, CONFIG_DISCRIMINATOR)) return null;
  return getConfigDecoder().decode(account.data);
}

/**
 * Whether `mint` is contained or was until its unlock, from its account, its config and its unlock
 * PDA: contained while its transfer hook program is ours, its hook authority is its unlock PDA and its
 * config exists; unlocked once its config records the unlock and both hook fields are cleared; null
 * for anything else, a mint that names our hook without being bound included.
 */
export function containmentStatus(mint: Address, account: { owner: string; data: Uint8Array } | null, config: Config | null, unlockPda: Address): "contained" | "unlocked" | null {
  if (!account || account.owner !== TOKEN_2022_PROGRAM_ADDRESS || !config || config.mint !== mint) return null;
  const hook = transferHookFields(account.data);
  if (!hook) return null;
  if (config.unlockedAt.__option === "Some") return hook.program === null && hook.authority === null ? "unlocked" : null;
  return hook.program === CONTAINMENT_HOOK_PROGRAM_ADDRESS && hook.authority === unlockPda ? "contained" : null;
}

/** The Clock sysvar's Unix time. */
const clockTime = (data: Uint8Array) => new DataView(data.buffer, data.byteOffset, data.byteLength).getBigInt64(32, true);

/** Token-2022's group extensions: a mint with any of them needs Meteora's approval for a DAMM v2 pool even after its unlock (`HOOK-11`). */
const GROUP_EXTENSIONS = new Set<number>([ExtensionType.GroupPointer, ExtensionType.TokenGroup, ExtensionType.GroupMemberPointer, ExtensionType.TokenGroupMember]);

const BPS = 10_000n;
/** The part of the whole tax a share of the creator's part is, after the suite share (docs/spec/tax-amm.md, "Where the tax goes"). */
const ofTax = (share: number) => Number((BigInt(share) * (BPS - BigInt(SUITE_SHARE_BPS))) / BPS);
const DEFAULT_ADDRESS = "11111111111111111111111111111111";

/** Who receives the home market's tax, the launcher's part, the tax authority and a change of rates still waiting for its slot (`HOOK-49`). */
function taxOf(state: TaxMarket, launcher: Address, slot: bigint): ContainedMint["tax"] {
  const recipients = state.recipients.flatMap((wallet, i) => (wallet === DEFAULT_ADDRESS ? [] : [{ wallet, of_tax_bps: ofTax(state.shares[i]!), launcher: wallet === launcher }]));
  const waiting = state.pendingFromSlot !== 0n && slot < state.pendingFromSlot;
  return {
    recipients,
    burn_of_tax_bps: ofTax(state.burnShareBps),
    suite_of_tax_bps: SUITE_SHARE_BPS,
    launcher_of_tax_bps: recipients.filter((r) => r.launcher).reduce((sum, r) => sum + r.of_tax_bps, 0),
    authority: state.taxAuthorityRenounced ? { kind: "renounced" } : state.taxAuthority === DEFAULT_ADDRESS ? { kind: "none" } : { kind: "address", address: state.taxAuthority, launcher: state.taxAuthority === launcher },
    pending: waiting ? { buy_bps: state.pendingBuyTaxBps, sell_bps: state.pendingSellTaxBps, from_slot: Number(state.pendingFromSlot) } : null,
  };
}

/** A mint's supply, at the same offset in SPL Token and Token-2022 mints. */
const supplyOfMint = (mintData: Uint8Array) => new DataView(mintData.buffer, mintData.byteOffset, mintData.byteLength).getBigUint64(36, true);

/** The token's supply against what the pool holds of it, and the real quote the pool holds (`HOOK-50`). */
function supplyAgainst(total: bigint, inPool: bigint, quoteInPool: bigint): NonNullable<ContainedMint["supply"]> {
  return { total: String(total), in_pool: String(inPool), outside: String(total > inPool ? total - inPool : 0n), quote_in_pool: String(quoteInPool) };
}

/** A tax market's supply against its pool's real reserve of the token, and its real quote reserve. */
function taxSupplyOf(state: TaxMarket, mint: Address, mintData: Uint8Array): ContainedMint["supply"] {
  const side = state.mints.indexOf(mint);
  if (side < 0) return null;
  return supplyAgainst(supplyOfMint(mintData), state.reserves[side]!, state.reserves[1 - side]!);
}

/**
 * Terms so small the containment means little (H049), by `CONTAINMENT.weakTerms`: the goal against the
 * home market's quote reserve (a tax market's real and virtual, a buy wall market's real SOL, which has
 * no virtual reserve; `HOOK-53`), and the deadline against the later of the binding and the seed, since
 * a home market seeded late opens already near its deadline (C054 of #374). A market not open yet is
 * measured from now, the earliest it could still open.
 */
function weakTerms(config: Config, quoteReserve: bigint | null, opensAt: bigint): ContainedMint["weak"] {
  const { goalOfQuoteReserveBps, deadlineMinSeconds } = CONTAINMENT.weakTerms;
  const from = opensAt > config.boundAt ? opensAt : config.boundAt;
  return {
    goal: quoteReserve !== null && config.unlockGoal * BPS < quoteReserve * BigInt(goalOfQuoteReserveBps),
    deadline: config.unlockDeadline - from < BigInt(deadlineMinSeconds),
  };
}

/** A tax market's quote reserve, real and virtual, which a goal is weighed against. */
function taxQuoteReserve(state: TaxMarket, quoteMint: Address): bigint | null {
  const side = state.mints.indexOf(quoteMint);
  return side < 0 ? null : state.reserves[side]! + (state.virtualSide === side ? state.virtualReserve : 0n);
}

/**
 * What booking the goal costs by washing it from one's own capital, in basis points of the goal
 * (docs/spec/containment-hook.md, "What forcing the unlock costs"; `HOOK-61`): a round trip of `V`
 * books `rV(2 - r)` of fees and costs `V((1 + f) - (1 - f)(1 - r)^2)`, so booking `G` costs
 * `G(((1 + f) - (1 - f)(1 - r)^2) / (r(2 - r)) - m·a(1 - w))`, with `m` the market's part of the fee
 * (the fee less the designer and suite shares), `w` its wall split and `a` 1 for the fee recipient,
 * who gets its part back by `sweep_fees`, and 0 for anyone else.
 */
export function forceCost({ feeBps, wallSplitBps, designerBps, suiteBps, pipelineFeeBps }: { feeBps: number; wallSplitBps: number; designerBps: number; suiteBps: number; pipelineFeeBps: number }): { fee_recipient_bps: number; anyone_bps: number } {
  const r = feeBps / 10_000;
  const f = pipelineFeeBps / 10_000;
  const anyone = r > 0 ? (1 + f - (1 - f) * (1 - r) ** 2) / (r * (2 - r)) : Infinity;
  const back = (1 - (designerBps + suiteBps) / 10_000) * (1 - wallSplitBps / 10_000);
  return { fee_recipient_bps: Math.round((anyone - back) * 10_000), anyone_bps: Math.round(anyone * 10_000) };
}

/** A buy wall home market's fee, its recipient, what forcing the unlock costs and its reward share (`HOOK-61`, `HOOK-62`). */
async function buyWallOf(state: BuyWallState, launcher: Address, marketState: string): Promise<NonNullable<ContainedMint["buy_wall"]>> {
  const terms = { feeBps: Number(state.feeBps), wallSplitBps: Number(state.wallSplitBps), designerBps: DESIGNER_SHARE_BPS, suiteBps: BUY_WALL_SUITE_SHARE_BPS, pipelineFeeBps: Number(PIPELINE_FEE_BPS) };
  return {
    fee_recipient: state.feeRecipient === DEFAULT_ADDRESS ? null : { wallet: state.feeRecipient, launcher: state.feeRecipient === launcher },
    fee_bps: terms.feeBps,
    wall_split_bps: terms.wallSplitBps,
    designer_bps: terms.designerBps,
    suite_bps: terms.suiteBps,
    pipeline_fee_bps: terms.pipelineFeeBps,
    force_cost: forceCost(terms),
    reward_share_bps: Number(state.rewardShareBps),
    rewards_owed: String(state.rewardsOwed),
    reward_budget_left: String(rewardBudgetLeft(state)),
    stake_pool: await stakePoolAddress(marketState),
  };
}

/**
 * A home market's state as the hook reads it and Aviary shows it: its goal counter, whether it is open
 * and since when, what a goal is weighed against, and the strategy's own part of the panel. Null for a
 * state that cannot be read as its strategy's, whose counter the hook counts as a goal not reached.
 */
type Home = {
  collected: bigint;
  open: boolean;
  seededAt: bigint | null;
  quoteReserve: (quoteMint: Address) => bigint | null;
  supply: (mint: Address, mintData: Uint8Array) => ContainedMint["supply"];
  tax: ContainedMint["tax"];
  buyWall: ContainedMint["buy_wall"];
};

async function homeOf(market: HomeMarket, account: { owner: string; data: Uint8Array } | null, slot: bigint): Promise<Home | null> {
  if (market.strategy === TAX_AMM_PROGRAM_ADDRESS) {
    const state = taxMarketOf(account);
    if (!state) return null;
    return {
      collected: state.taxCollected,
      open: state.status === MarketStatus.Open,
      seededAt: state.status === MarketStatus.Open ? (market.taxSeededAt ?? null) : null,
      quoteReserve: (quote) => taxQuoteReserve(state, quote),
      supply: (mint, data) => taxSupplyOf(state, mint, data),
      tax: taxOf(state, address(market.createdBy), slot),
      buyWall: null,
    };
  }
  const state = buyWallMarketOf(account);
  if (!state) return null;
  const open = state.status === BUY_WALL_OPEN;
  return {
    collected: state.feesCollected,
    open,
    seededAt: open ? state.seedTime : null,
    quoteReserve: () => state.poolSol,
    supply: (mint, data) => (mint === state.tokenMint ? supplyAgainst(supplyOfMint(data), state.poolTokens, state.poolSol) : null),
    tax: null,
    buyWall: await buyWallOf(state, address(market.createdBy), market.marketState),
  };
}

/** Which of the two makes `unlock` pass now, as the hook's `unlock_due` decides: the goal when both hold; null when neither does. */
function dueBy({ now, deadline, goal, collected }: { now: bigint; deadline: bigint; goal: bigint; collected: bigint | null }): UnlockBy | null {
  if (collected !== null && collected >= goal) return "goal";
  return now >= deadline ? "deadline" : null;
}

/**
 * Which of the two unlocked a token, when the chain alone can tell: before its deadline only the goal
 * could, and past it with the goal still short now only the deadline could, since the tax collected
 * only grows. Null when the deadline had passed and the goal is reached now (or cannot be read), since
 * the goal may have been reached only after the unlock.
 */
function unlockedByFromChain({ unlockedAt, deadline, goal, collected }: { unlockedAt: bigint; deadline: bigint; goal: bigint; collected: bigint | null }): UnlockBy | null {
  if (unlockedAt < deadline) return "goal";
  return collected !== null && collected < goal ? "deadline" : null;
}

/** The line the hook logs on an unlock, naming which of the two made it due (programs/containment-hook/src/instructions/unlock.rs). */
const UNLOCKED_LINE = /^Program log: Unlocked by the (goal|deadline)\b/;

/** Which of the two a transaction's logs say unlocked the token, from a line the hook program itself logged; null when none does. */
export function unlockedByIn(logs: readonly string[]): UnlockBy | null {
  const running: string[] = [];
  for (const line of logs) {
    const invoked = /^Program (\S+) invoke \[\d+\]$/.exec(line);
    if (invoked) running.push(invoked[1]!);
    else if (/^Program \S+ (success|failed)/.test(line)) running.pop();
    else if (running.at(-1) === CONTAINMENT_HOOK_PROGRAM_ADDRESS) {
      const by = UNLOCKED_LINE.exec(line);
      if (by) return by[1] as UnlockBy;
    }
  }
  return null;
}

/**
 * Which of the two the unlock's own log names, from the unlock PDA's transactions in the second of
 * the unlock: `unlocked_at` is the clock of the unlock's block, which is that block's time. Anyone
 * may name the PDA in a later transaction, so the search pages back past them, newest first, and
 * stops at the first transaction older than the unlock. Null when none of them says.
 */
async function unlockedByLog(rpc: Rpc<SolanaRpcApi>, unlockPda: Address, unlockedAt: bigint): Promise<UnlockBy | null> {
  const { pageSize, pages, windowSeconds } = CONTAINMENT.unlockSearch;
  const earliest = Number(unlockedAt) - windowSeconds;
  const latest = Number(unlockedAt) + windowSeconds;
  let before: Signature | undefined;
  for (let page = 0; page < pages; page++) {
    const signatures = await rpc.getSignaturesForAddress(unlockPda, { limit: pageSize, commitment: "confirmed", ...(before ? { before } : {}) }).send();
    for (const { signature, err, blockTime } of signatures) {
      const at = blockTime === null ? null : Number(blockTime);
      if (at !== null && at < earliest) return null;
      if (err !== null || (at !== null && at > latest)) continue;
      const transaction = await rpc.getTransaction(signature, { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 0 }).send();
      const by = unlockedByIn(transaction?.meta?.logMessages ?? []);
      if (by) return by;
    }
    if (signatures.length < pageSize) return null;
    before = signatures.at(-1)!.signature;
  }
  return null;
}

/** The market whose containment is read: its address, its state and its mints in order, as Aviary recorded them. */
export type HomeMarket = {
  address: string;
  strategy: string;
  marketState: string;
  mints: readonly string[];
  createdBy: string;
  /** When a tax market's `Seeded` event says it was seeded, Unix seconds, which its state does not record; null when Aviary has not seen it. */
  taxSeededAt?: bigint | null;
};

/** The strategies whose markets can be a contained token's home market, whose program ids the hook fixes at build time (`HOOK-57`). */
export const HOME_STRATEGIES: readonly string[] = [TAX_AMM_PROGRAM_ADDRESS, BUY_WALL_AMM_PROGRAM_ADDRESS];

/**
 * Reads the containment of `market`: every mint of it contained or once contained with this market as
 * its home. A market on any strategy but the tax AMM and the buy wall AMM is no home market
 * (`HOME_STRATEGIES`), so it is answered from the clock alone.
 */
export async function readContainment(rpc: Rpc<SolanaRpcApi>, market: HomeMarket): Promise<MarketContainment> {
  const home = HOME_STRATEGIES.includes(market.strategy);
  const tokens = home ? market.mints.map((m) => address(m)) : [];
  const configs = await Promise.all(tokens.map(async (mint) => (await findConfigPda({ mint }))[0]));
  const unlocks = await Promise.all(tokens.map(async (mint) => (await findUnlockPda({ mint }))[0]));
  const wanted = [CLOCK_SYSVAR, ...(home ? [address(market.marketState)] : []), ...tokens, ...configs];
  const { context, value } = await rpc.getMultipleAccounts(wanted, { encoding: "base64", commitment: "confirmed" }).send();
  const accounts = value.map((a) => (a ? { owner: a.owner as string, data: bytesOf(a.data) } : null));
  const clock = accounts[0];
  if (!clock) throw new Error("the Clock sysvar was not served");
  const now = clockTime(clock.data);
  const slot = BigInt(context.slot);
  const state = home ? await homeOf(market, accounts[1] ?? null, slot) : null;

  const contained: ContainedMint[] = [];
  const reasons: Promise<void>[] = [];
  tokens.forEach((mint, i) => {
    const mintAccount = accounts[2 + i] ?? null;
    const config = configOf(accounts[2 + tokens.length + i] ?? null);
    const status = containmentStatus(mint, mintAccount, config, unlocks[i]!);
    if (!status || !mintAccount || !config || config.market !== market.address) return;
    const isContained = status === "contained";
    const collected = state ? state.collected : null;
    const unlockedAt = config.unlockedAt.__option === "Some" ? config.unlockedAt.value : null;
    const entry: ContainedMint = {
      mint,
      home: market.strategy === TAX_AMM_PROGRAM_ADDRESS ? "tax" : "buy_wall",
      status: isContained ? "contained" : "unlocked",
      quote_mint: config.quoteMint,
      goal: String(config.unlockGoal),
      collected: collected === null ? null : String(collected),
      open: state ? state.open : null,
      seeded_at: state?.seededAt == null ? null : Number(state.seededAt),
      deadline: Number(config.unlockDeadline),
      bound_at: Number(config.boundAt),
      unlocked_at: unlockedAt === null ? null : Number(unlockedAt),
      unlocked_by: unlockedAt === null ? null : unlockedByFromChain({ unlockedAt, deadline: config.unlockDeadline, goal: config.unlockGoal, collected }),
      due: isContained ? dueBy({ now, deadline: config.unlockDeadline, goal: config.unlockGoal, collected }) : null,
      tax: state?.tax ?? null,
      buy_wall: state?.buyWall ?? null,
      supply: state ? state.supply(mint, mintAccount.data) : null,
      booked: null,
      weak: weakTerms(config, state ? state.quoteReserve(config.quoteMint) : null, state?.open ? (state.seededAt ?? config.boundAt) : now),
      group_extensions: extensionTypes(mintAccount.data).flatMap((type) => (GROUP_EXTENSIONS.has(type) ? [ExtensionType[type]!] : [])),
    };
    contained.push(entry);
    // Only the unlock's own log can tell when the deadline had passed and the goal is reached now.
    if (unlockedAt !== null && entry.unlocked_by === null) reasons.push(unlockedByLog(rpc, unlocks[i]!, unlockedAt).then((by) => void (entry.unlocked_by = by)));
  });
  await Promise.all(reasons);

  return {
    market: market.address,
    slot: Number(context.slot),
    chain_time: Number(now),
    contained,
    weak_terms: { goal_of_quote_reserve_bps: CONTAINMENT.weakTerms.goalOfQuoteReserveBps, deadline_min_seconds: CONTAINMENT.weakTerms.deadlineMinSeconds },
  };
}
