// The containment hook's part of Aviary's API (docs/spec/containment-hook.md, "In Aviary"; #76). The
// hook is not a strategy and has no strategy metadata, so its panel and its one action, `unlock`, are
// Aviary's own: `GET /v1/markets/{market}/containment` reads a home market's contained tokens at one
// slot, and `POST /v1/containment/unlock/prepare` builds and simulates `unlock` for a wallet.
import { z } from "zod";
import { BUY_WALL_AMM_PROGRAM_ADDRESS } from "buy-wall-amm-scripts/client/programs/buyWallAmm.ts";
import { TAX_AMM_PROGRAM_ADDRESS } from "tax-amm-scripts/client/programs/taxAmm.ts";
import { FormCheck, FormValues, PreparedMarket, ResolvedAccount, TransactionSimulation } from "../../contract";

/** The strategies whose markets can be a contained token's home market, whose program ids the hook fixes at build time (`HOOK-57`). */
export const HOME_STRATEGIES: readonly string[] = [TAX_AMM_PROGRAM_ADDRESS, BUY_WALL_AMM_PROGRAM_ADDRESS];

const Address = z.string().min(32).max(44);
const Amount = z.string().regex(/^\d+$/);

/** Which of the two made an unlock due: the goal when both hold, as the hook logs it. */
export const UnlockBy = z.enum(["goal", "deadline"]);
export type UnlockBy = z.infer<typeof UnlockBy>;

/** One tax recipient of the home market, its part of every tax, and whether it is the market's creator, who launched the token. */
export const ContainmentRecipient = z.object({ wallet: Address, of_tax_bps: z.number().int(), launcher: z.boolean() });

/**
 * Who the home market's tax goes to and whether that can change (`HOOK-49`): whoever receives the tax
 * gets most of it back, so can reach the goal for a fraction of it.
 */
export const ContainmentTax = z.object({
  recipients: z.array(ContainmentRecipient),
  /** The burn's and the suite share's parts of every tax, in basis points of the whole tax. */
  burn_of_tax_bps: z.number().int(),
  suite_of_tax_bps: z.number().int(),
  /** The sum of the parts the market's creator receives, in basis points of the whole tax. */
  launcher_of_tax_bps: z.number().int(),
  authority: z.discriminatedUnion("kind", [z.object({ kind: z.literal("address"), address: Address, launcher: z.boolean() }), z.object({ kind: z.literal("none") }), z.object({ kind: z.literal("renounced") })]),
  /** A change of rates waiting for its slot, in basis points. */
  pending: z.object({ buy_bps: z.number().int(), sell_bps: z.number().int(), from_slot: z.number().int() }).nullable(),
});

/**
 * A buy wall home market's fee and who it pays (`HOOK-61`, `HOOK-62`), in place of a tax market's
 * recipients: the fee and the wall split never change after creation, so what forcing the unlock
 * costs is fixed for the market's life, by "What forcing the unlock costs" in the hook's spec.
 */
export const ContainmentBuyWall = z.object({
  /** The fee recipient, which gets its part of every fee back by `sweep_fees`, and whether it is the market's creator; null when unset. */
  fee_recipient: z.object({ wallet: Address, launcher: z.boolean() }).nullable(),
  fee_bps: z.number().int(),
  /** Of the market's part of the fee, the share that stays in the market for the buy wall. */
  wall_split_bps: z.number().int(),
  /** The designer and suite shares, build-time constants of the buy wall AMM, in basis points of the fee. */
  designer_bps: z.number().int(),
  suite_bps: z.number().int(),
  /** Pipeline's fee on each leg, in basis points of what it is taken from. */
  pipeline_fee_bps: z.number().int(),
  /** What booking the goal in fees costs by washing from the party's own capital, in basis points of the goal: the fee recipient's and anyone else's. */
  force_cost: z.object({ fee_recipient_bps: z.number().int(), anyone_bps: z.number().int() }),
  reward_share_bps: z.number().int(),
  /** The reward share kept as `rewards_owed` for the stakers it streams to after the unlock (`HOOK-60`, `HOOK-71`), and all the reward share the market can still earn, in token units. */
  rewards_owed: Amount,
  reward_budget_left: Amount,
  /** The market's stake pool, its rewards recipient when it has a reward share (`HOOK-71`). */
  stake_pool: Address,
});

/** How many swaps, and by how many traders, booked the fees or tax that reached the goal (hardening finding C040 of #374). */
export const ContainmentBooked = z.object({ swaps: z.number().int(), traders: z.number().int() });

/**
 * The token's supply against what the home market's pool holds of it (`HOOK-50`): supply held outside
 * the pool can be sold into the real quote buyers paid in, which is `quote_in_pool`: a tax market's
 * real quote reserve, or a buy wall market's `pool_sol`.
 */
export const ContainmentSupply = z.object({ total: Amount, in_pool: Amount, outside: Amount, quote_in_pool: Amount });

/** One contained token of a home market, or one its unlock freed, as the panel shows it. */
export const ContainedMint = z.object({
  mint: Address,
  /** The home market's strategy: the tax AMM or the buy wall AMM (`HOOK-57`). */
  home: z.enum(["tax", "buy_wall"]),
  /** "contained" while Token-2022 calls the hook on its transfers; "unlocked" once its unlock cleared both hook fields. */
  status: z.enum(["contained", "unlocked"]),
  /** The home market's quote mint, which the goal and the tax collected are counted in. */
  quote_mint: Address,
  goal: Amount,
  /** The home market's goal counter, a tax market's tax collected or a buy wall market's fees collected, in the quote mint's base units; null when its state cannot be read as its strategy's. */
  collected: Amount.nullable(),
  /** Whether the home market is open, seeded so its token can trade: until then holders can move it only into the market's vault (hardening finding C012 of #374); null when its state cannot be read. */
  open: z.boolean().nullable(),
  /** When the home market was seeded, Unix seconds; null before its seed, or when Aviary has not seen it. */
  seeded_at: z.number().int().nullable(),
  /** The unlock deadline, when it was bound and when it unlocked, in Unix seconds as the hook records them. */
  deadline: z.number().int(),
  bound_at: z.number().int(),
  unlocked_at: z.number().int().nullable(),
  /** Which of the two unlocked it; null while contained. */
  unlocked_by: UnlockBy.nullable(),
  /** Whether `unlock` would pass at the slot read, and by which; null while it is not due, and once unlocked. */
  due: UnlockBy.nullable(),
  /** A tax home market's recipients and authority; null on a buy wall home. */
  tax: ContainmentTax.nullable(),
  /** A buy wall home market's fee, its recipient and what forcing the unlock costs; null on a tax home. */
  buy_wall: ContainmentBuyWall.nullable(),
  supply: ContainmentSupply.nullable(),
  /** Once unlocked by the goal, how many swaps and traders booked it; null otherwise, and when Aviary's records cannot say. */
  booked: ContainmentBooked.nullable(),
  /**
   * Terms so small the containment means little (hardening finding H049), by `CONTAINMENT.weakTerms`:
   * the deadline measured from the later of the binding and the seed (C054 of #374).
   */
  weak: z.object({ goal: z.boolean(), deadline: z.boolean() }),
  /** The Token-2022 group extensions the mint carries, by name: after its unlock some venues may still not accept it (`HOOK-11`). */
  group_extensions: z.array(z.string()),
});
export type ContainedMint = z.infer<typeof ContainedMint>;

/** `GET /v1/markets/{market}/containment`: the market's contained tokens, those whose home market it is, read at one slot. */
export const MarketContainment = z.object({
  market: Address,
  slot: z.number().int(),
  /** The cluster's clock at that slot, Unix seconds: what the deadline is measured against. */
  chain_time: z.number().int(),
  contained: z.array(ContainedMint),
  /** What counts as weak terms, so the panel can say it in words. */
  weak_terms: z.object({ goal_of_quote_reserve_bps: z.number().int(), deadline_min_seconds: z.number().int() }),
});
export type MarketContainment = z.infer<typeof MarketContainment>;

/**
 * `POST /v1/containment/unlock/prepare`: unlock this contained mint, sent and paid for by `trader`; with
 * `stake`, on a buy wall home market, also stake that much of the token from the trader's wallet in the
 * same transaction, opening staking first when nobody has, so a holder joins the stake pool the moment
 * the reward share backlog starts to stream (C002 of #374).
 */
export const PrepareUnlockRequest = z.object({ mint: Address, trader: Address, stake: Amount.refine((v) => BigInt(v) > 0n, "stake is more than 0").optional() }).strict();
export type PrepareUnlockRequest = z.infer<typeof PrepareUnlockRequest>;

/** A prepared `unlock`: its accounts, and the unsigned transaction only when its simulation passed. */
export const PreparedUnlock = z.object({
  mint: Address,
  market: Address,
  accounts: z.array(ResolvedAccount),
  /** The stake sent after the unlock, when one was asked for: how much, whether `open_staking` goes first, and the stake's accounts. */
  stake: z.object({ amount: Amount, opens_staking: z.boolean(), accounts: z.array(ResolvedAccount) }).nullable(),
  wrapped_sol: Amount,
  transaction: z.string().nullable(),
  simulation: TransactionSimulation,
});
export type PreparedUnlock = z.infer<typeof PreparedUnlock>;

/**
 * `GET /v1/containment/mints/{mint}`: whether the buy wall create form can contain a mint (#376;
 * docs/spec/containment-hook.md, "In Aviary"): `ours` when its transfer hook names the containment hook,
 * and then why it cannot be bound, when it cannot, whatever wallet asks; the form adds the one check
 * that depends on the wallet, that the mint authority is the connected wallet.
 */
export const ContainableMint = z.object({
  mint: Address,
  ours: z.boolean(),
  /** The home market a mint is bound to already. */
  bound: z.object({ market: Address }).nullable(),
  mint_authority: Address.nullable(),
  /** Why the containment hook would refuse to bind it, in a sentence; null when only the wallet is left to check, or when the hook is not ours. */
  refusal: z.string().nullable(),
});
export type ContainableMint = z.infer<typeof ContainableMint>;

const Positive = Amount.refine((v) => BigInt(v) > 0n, "is more than 0");

/**
 * `POST /v1/containment/bind/prepare`: the first of a contained launch's two transactions from the buy
 * wall create form (docs/spec/containment-hook.md, "Home markets on the buy wall AMM", Launch): the
 * router's `create_market` from the form, `init_fee_account` for both mints, then the hook's `bind` with
 * the unlock goal in lamports and the deadline in Unix seconds, for the wallet that is the mint's mint
 * authority, the market's seeder and its payer. `market_state` is the new market state's address, whose
 * keypair the page made and signs with.
 */
export const PrepareContainedMarket = z
  .object({ strategy: Address, ...FormValues, market_state: Address, trader: Address, unlock_goal: Positive, unlock_deadline: z.number().int().positive() })
  .strict();
export type PrepareContainedMarket = z.infer<typeof PrepareContainedMarket>;

/** A prepared creation and binding: the new market as `POST /v1/markets/prepare` answers it, with `bind`'s accounts and terms. */
export const PreparedContainedMarket = PreparedMarket.extend({ bind: z.object({ accounts: z.array(ResolvedAccount), unlock_goal: Amount, unlock_deadline: z.number().int() }) });
export type PreparedContainedMarket = z.infer<typeof PreparedContainedMarket>;

/**
 * `POST /v1/containment/seed/prepare`: the second transaction, once the market is created and its token
 * bound: Token-2022's `SetAuthority(MintTokens, None)` revoking the mint authority, then the strategy's
 * seed action with the hook's accounts, so a refused seed reverts the revocation and the launcher can
 * still mend the launch (finding C005 of #374).
 */
export const PrepareContainedSeed = z.object({ market: Address, trader: Address, seed: z.object({ action: z.string().min(1).max(64), ...FormValues }).strict() }).strict();
export type PrepareContainedSeed = z.infer<typeof PrepareContainedSeed>;

/** A prepared revocation and seed: whether the revocation goes first (it does while the mint authority is set), the seed's check and accounts, and the transaction when its simulation passed. */
export const PreparedContainedSeed = z.object({
  market: Address,
  mint: Address,
  revokes: z.boolean(),
  check: FormCheck,
  accounts: z.array(ResolvedAccount),
  wrapped_sol: Amount,
  transaction: z.string().nullable(),
  simulation: TransactionSimulation,
});
export type PreparedContainedSeed = z.infer<typeof PreparedContainedSeed>;
