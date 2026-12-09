// Claim and unstake into another account than the staker's associated token account (docs/spec/pool4-for-solana.md,
// Claim and unstake and In Aviary; POOL4-64, POOL4-67; round 2 finding R2-02 of #326; #363).
//
// The buy wall AMM pays `claim` and `unstake` into any token account of the token the staker owns, but
// the strategy's metadata forms name the staker's associated token account, as every wallet computes
// it. SPL Token lets an owner hand a token account to another wallet with one signature, which a
// phisher may obtain; the program then refuses to pay it (`RecipientAccountNotTheirs`), so such a
// staker leaves through `POST /v1/buy-wall/staking/prepare` (./buyWallRoutes), which builds the metadata's action and
// pays another account the wallet owns instead: the one of the token holding the most, or, when it owns
// none, a new SPL Token account at a fresh address the page makes and signs for, created in the same
// transaction at the wallet's expense. Only SPL Token: a Token-2022 associated token account carries
// ImmutableOwner and can never belong to another wallet, so its metadata forms always work.
import { getCreateAccountInstruction } from "@solana-program/system";
import { getInitializeAccount3Instruction, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { AccountRole, createNoopSigner, type Address, type Instruction } from "@solana/kit";
import type { AviaryAction } from "strategy-actions";

/** An SPL Token account's size, with no extension. */
export const SPL_TOKEN_ACCOUNT_SIZE = 165n;

/** A token account of the token the wallet owns, as the RPC lists it: frozen, or with a delegate another wallet may spend through. */
export type OwnedAccount = { account: Address; amount: bigint; frozen: boolean; delegated: boolean };

/** Where a claim or unstake pays, and what goes before it to make that account when it is new. */
export type PayoutPlan = { account: Address; created: boolean; before: Instruction[] };

/**
 * The account a claim or unstake pays: of the token accounts of the token the wallet owns, the one that
 * holds the most, passing over frozen ones (a transfer into one fails) and ones with a delegate (who may
 * spend what arrives, and whom the phisher who took the associated token account could have set with
 * the same one signature; code review), the first listed on a tie; or,
 * when there is none, `newAccount`, made an SPL Token account of `mint` owned by the wallet, its `rent`
 * paid by the wallet, which `newAccount`'s keypair signs for.
 */
export function payoutPlan({ trader, mint, owned, newAccount, rent }: { trader: Address; mint: Address; owned: readonly OwnedAccount[]; newAccount: Address; rent: bigint }): PayoutPlan {
  const best = owned.filter((o) => !o.frozen && !o.delegated).reduce<OwnedAccount | null>((top, o) => (top === null || o.amount > top.amount ? o : top), null);
  if (best) return { account: best.account, created: false, before: [] };
  const create = getCreateAccountInstruction({ payer: createNoopSigner(trader), newAccount: createNoopSigner(newAccount), lamports: rent, space: SPL_TOKEN_ACCOUNT_SIZE, programAddress: TOKEN_PROGRAM_ADDRESS });
  const init = getInitializeAccount3Instruction({ account: newAccount, mint, owner: trader });
  return { account: newAccount, created: true, before: [create, init] };
}

/** The metadata's `claim` or `unstake` as built, paying `account` in place of the associated token account its `staker_token` names. */
export function payInto(instruction: Instruction, action: AviaryAction, account: Address): Instruction {
  const at = (action.accounts ?? []).findIndex((a) => a.name === "staker_token");
  if (at < 0 || !instruction.accounts?.[at]) throw new Error(`The ${action.name} action names no staker_token account.`);
  return { ...instruction, accounts: instruction.accounts.map((meta, i) => (i === at ? { address: account, role: AccountRole.WRITABLE } : meta)) };
}
