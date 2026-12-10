// A contained token launched from the buy wall create form (docs/spec/containment-hook.md, "Home markets
// on the buy wall AMM", Launch, and "In Aviary"; #376), in the two transactions the launch script sends:
//
// 1. the router's `create_market` from the strategy's create form, `init_fee_account` for both mints and
//    the hook's `bind`, which needs the market's `Market` account and so cannot go before its creation;
// 2. Token-2022's `SetAuthority(MintTokens, None)` and the strategy's seed with the hook's accounts, which
//    resolve only once `bind` has written the validation account, so the seed is built on a market that
//    exists; together, so a refused seed reverts the revocation and the launcher can still mend the
//    launch (finding C005 of #374).
//
// Each is built and simulated for the wallet before it opens, as every transaction Aviary builds is. What
// the hook refuses at binding is its own to say in the simulation; what the form can know before then
// (a mint already bound, a mint authority revoked or a hook authority that is not the unlock PDA, a
// freeze authority, a reward share that would go to a wallet; `HOOK-71`) is refused first, in words.
import { TOKEN_2022_PROGRAM_ADDRESS } from "@pipeline-sol/sdk";
import { AuthorityType, getSetAuthorityInstruction } from "@solana-program/token-2022";
import { address, createNoopSigner, getAddressDecoder, type Address, type Instruction, type Rpc, type SolanaRpcApi } from "@solana/kit";
import { findSolVaultPda, findStakePoolPda, findTokenVaultPda } from "buy-wall-amm-scripts/client/pdas/index.ts";
import { CONTAINMENT_HOOK_PROGRAM_ADDRESS, findConfigPda, findUnlockPda, getBindInstructionAsync } from "containment-hook-scripts/client/index.ts";
import { HTTPException } from "hono/http-exception";
import { WRAPPED_SOL } from "../../config";
import { transferHookFields } from "../../trading/market";
import { BUY_WALL_AMM_PROGRAM_ADDRESS } from "../buyWall";
import type { ContainableMint } from "./contract";
import { bytesOf, configOf } from "./read";

const unprocessable = (message: string) => new HTTPException(422, { message });
const addresses = getAddressDecoder();

/** A COption<Pubkey> of a mint, its four-byte tag then the key: the mint authority at byte 0, the freeze authority at 46. */
function optionalKey(data: Uint8Array, at: number): Address | null {
  return data.length >= at + 36 && data[at] === 1 ? addresses.decode(data.subarray(at + 4, at + 36)) : null;
}

/**
 * Whether the containment hook would bind `mint`, as far as anyone can tell before a simulation, and who
 * its mint authority is: the one check left to the form, which knows the connected wallet.
 */
export async function containableMint(rpc: Rpc<SolanaRpcApi>, mintAddress: string): Promise<ContainableMint> {
  const mint = address(mintAddress);
  const [[configAddress], [unlock]] = await Promise.all([findConfigPda({ mint }), findUnlockPda({ mint })]);
  const { value } = await rpc.getMultipleAccounts([mint, configAddress], { encoding: "base64", commitment: "confirmed" }).send();
  const [mintAccount, configAccount] = value.map((a) => (a ? { owner: a.owner as string, data: bytesOf(a.data) } : null));
  if (!mintAccount) throw new HTTPException(404, { message: "There is no account at this address, so no mint to contain." });
  const hook = mintAccount.owner === TOKEN_2022_PROGRAM_ADDRESS ? transferHookFields(mintAccount.data) : null;
  const mintAuthority = optionalKey(mintAccount.data, 0);
  const answer = { mint, ours: hook?.program === CONTAINMENT_HOOK_PROGRAM_ADDRESS, bound: null, mint_authority: mintAuthority, refusal: null };
  if (!answer.ours) return answer;
  const config = configOf(configAccount ?? null);
  if (config) return { ...answer, bound: { market: config.market }, refusal: `This token is already bound to its home market, ${config.market}, so it cannot be contained again: trade it there.` };
  if (hook?.authority !== unlock) return { ...answer, refusal: `Its transfer hook's authority is ${hook?.authority ?? "unset"}, not its unlock PDA ${unlock}, which the containment hook requires: only the hook can then clear the hook, at the unlock.` };
  if (!mintAuthority) return { ...answer, refusal: "Its mint authority is revoked, and only the mint authority can bind a token to its home market." };
  if (optionalKey(mintAccount.data, 46)) return { ...answer, refusal: "It has a freeze authority, which the containment hook refuses: freezing the home market's vault would trap every holder with nowhere else to sell." };
  return answer;
}

/** The containable mint for `trader`, refused in words when the hook would refuse it or the wallet is not its mint authority. */
async function mintFor(rpc: Rpc<SolanaRpcApi>, mint: string, trader: Address): Promise<Address> {
  const found = await containableMint(rpc, mint);
  if (!found.ours) throw unprocessable("This mint's transfer hook is not the containment hook, so there is nothing to contain: create the market without containment.");
  if (found.refusal) throw unprocessable(found.refusal);
  if (found.mint_authority !== trader) throw unprocessable(`Its mint authority is ${found.mint_authority}, not your wallet: only the mint authority can bind a token to its home market.`);
  return address(mint);
}

/**
 * The create form's arguments checked for a contained launch: the seeder is the wallet, which seeds the
 * market in the next transaction, and a reward share goes to the market's own stake pool (`HOOK-71`),
 * which `bind` refuses otherwise.
 */
async function checkTerms(args: Record<string, string | number | boolean>, marketState: Address, trader: Address) {
  if (String(args.seeder ?? "") !== trader) throw unprocessable("The seeder must be your wallet, which revokes the mint authority and seeds the market right after it is bound.");
  const [pool] = await findStakePoolPda({ marketState });
  if (BigInt(String(args.reward_share_bps ?? "0")) > 0n && String(args.rewards_recipient ?? "") !== pool) {
    throw unprocessable(`A contained token's buy wall home market sends its reward share to its own stake pool, ${pool}, or has none (HOOK-71): set the rewards recipient to the stake pool or the reward share to 0.`);
  }
}

/** The buy wall market's two mints and vaults in the market's order, the token first and wrapped SOL second (docs/spec/pool4-for-solana.md, Shape). */
export async function buyWallOpening(marketState: Address, mint: Address) {
  const wsol = address(WRAPPED_SOL);
  const [[tokenVault], [solVault]] = await Promise.all([findTokenVaultPda({ marketState, tokenMint: mint }), findSolVaultPda({ marketState, wsolMint: wsol })]);
  return { mints: [mint, wsol], vaults: [tokenVault, solVault], actions: [] };
}

/** Refuses a contained launch on any strategy but the buy wall AMM, and returns the contained mint, checked for `trader`. */
export async function checkContainedLaunch(rpc: Rpc<SolanaRpcApi>, request: { strategy: string; args: Record<string, string | number | boolean>; inputs: Record<string, string>; market_state: string; trader: Address }): Promise<Address> {
  if (request.strategy !== BUY_WALL_AMM_PROGRAM_ADDRESS) throw unprocessable("Only the buy wall AMM's create form contains a token; the tax AMM's launch form refuses a mint hooked to the containment hook.");
  await checkTerms(request.args, address(request.market_state), request.trader);
  const mint = request.inputs.token_mint;
  if (!mint) throw unprocessable("The create form names no token mint to contain.");
  return mintFor(rpc, mint, request.trader);
}

/** The hook's `bind` of `mint` to `market`, signed by the wallet as its mint authority and payer. */
export async function bindInstruction({ mint, market, marketState, trader, goal, deadline }: { mint: Address; market: Address; marketState: Address; trader: Address; goal: bigint; deadline: bigint }): Promise<Instruction> {
  const signer = createNoopSigner(trader);
  return getBindInstructionAsync({ mintAuthority: signer, payer: signer, mint, market, marketState, quoteMint: address(WRAPPED_SOL), unlockGoal: goal, unlockDeadline: deadline });
}

/**
 * The contained token of a buy wall market about to be seeded, and whether its mint authority still has
 * to be revoked: refused when the market's token is not bound to it, and when the mint authority is
 * someone else's, who alone could revoke it.
 */
export async function seedTarget(rpc: Rpc<SolanaRpcApi>, { market, token, trader }: { market: Address; token: Address; trader: Address }): Promise<{ revoke: Instruction | null }> {
  const [configAddress] = await findConfigPda({ mint: token });
  const { value } = await rpc.getMultipleAccounts([token, configAddress], { encoding: "base64", commitment: "confirmed" }).send();
  const [mintAccount, configAccount] = value.map((a) => (a ? { owner: a.owner as string, data: bytesOf(a.data) } : null));
  const config = configOf(configAccount ?? null);
  if (!config || config.market !== market) throw unprocessable("This market's token is not bound to it by the containment hook, so it is seeded with the strategy's own seed form, not as a contained launch.");
  const authority = mintAccount ? optionalKey(mintAccount.data, 0) : null;
  if (authority && authority !== trader) throw unprocessable(`The token's mint authority is ${authority}, not your wallet: only it can revoke the mint authority, which the seed requires.`);
  if (!authority) return { revoke: null };
  return { revoke: getSetAuthorityInstruction({ owned: token, owner: createNoopSigner(trader), authorityType: AuthorityType.MintTokens, newAuthority: null }, { programAddress: TOKEN_2022_PROGRAM_ADDRESS }) };
}
