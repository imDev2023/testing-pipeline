// A fresh devnet token for the buy wall create form's containment (#376), made with the test sender's
// key as the containment hook's launch script makes one (docs/spec/containment-hook.md, "Launch in v1"):
// a Token-2022 mint whose only extension is the transfer hook, naming the containment hook with the
// mint's unlock PDA as its authority, no freeze authority, the whole supply minted to the payer, and the
// mint authority kept, which `bind` needs and the form revokes before the seed.
import { getCreateAccountInstruction } from "@solana-program/system";
import { findAssociatedTokenPda, getCreateAssociatedTokenIdempotentInstruction, getInitializeMint2Instruction, getMintToInstruction, TOKEN_2022_PROGRAM_ADDRESS } from "@solana-program/token-2022";
import { AccountRole, createSolanaRpc, generateKeyPairSigner, getAddressEncoder, type Address, type Instruction, type KeyPairSigner } from "@solana/kit";
import { CONTAINMENT_HOOK_PROGRAM_ADDRESS, findUnlockPda } from "containment-hook-scripts/client/index.ts";
import { sendAndConfirm } from "./taxMints.ts";

/** A mint account with the transfer hook extension alone: 165 bytes, the account type, and the extension's type, length and 64 bytes. */
const HOOKED_MINT_SIZE = 165 + 1 + 4 + 64;
/** Token-2022's `TransferHookExtension` instruction and its `Initialize`. */
const TRANSFER_HOOK_EXTENSION = 36;
const TRANSFER_HOOK_INITIALIZE = 0;

/** Token-2022's `TransferHookExtension::Initialize`, which must come before the mint's own initialization. */
function initializeTransferHook(mint: Address, authority: Address, program: Address): Instruction {
  const encoder = getAddressEncoder();
  const data = new Uint8Array(2 + 32 + 32);
  data.set([TRANSFER_HOOK_EXTENSION, TRANSFER_HOOK_INITIALIZE]);
  data.set(encoder.encode(authority), 2);
  data.set(encoder.encode(program), 34);
  return { programAddress: TOKEN_2022_PROGRAM_ADDRESS, accounts: [{ address: mint, role: AccountRole.WRITABLE }], data };
}

/**
 * A mint hooked to the containment hook, not bound yet, `supply` of it held by the payer, which stays its
 * mint authority; with `authority`, the hook's authority is that key rather than the unlock PDA, a mint
 * the hook would refuse to bind.
 */
export async function hookedToken(rpcUrl: string, payer: KeyPairSigner, { decimals, supply, authority }: { decimals: number; supply: bigint; authority?: Address }): Promise<{ mint: Address; signature: string }> {
  const rpc = createSolanaRpc(rpcUrl);
  const mint = await generateKeyPairSigner();
  const [unlock] = await findUnlockPda({ mint: mint.address });
  const rent = await rpc.getMinimumBalanceForRentExemption(BigInt(HOOKED_MINT_SIZE)).send();
  const [holder] = await findAssociatedTokenPda({ owner: payer.address, mint: mint.address, tokenProgram: TOKEN_2022_PROGRAM_ADDRESS });
  const signature = await sendAndConfirm(rpcUrl, payer, [
    getCreateAccountInstruction({ payer, newAccount: mint, lamports: rent, space: HOOKED_MINT_SIZE, programAddress: TOKEN_2022_PROGRAM_ADDRESS }),
    initializeTransferHook(mint.address, authority ?? unlock, CONTAINMENT_HOOK_PROGRAM_ADDRESS),
    getInitializeMint2Instruction({ mint: mint.address, decimals, mintAuthority: payer.address, freezeAuthority: null }),
    getCreateAssociatedTokenIdempotentInstruction({ payer, ata: holder, owner: payer.address, mint: mint.address, tokenProgram: TOKEN_2022_PROGRAM_ADDRESS }),
    getMintToInstruction({ mint: mint.address, token: holder, mintAuthority: payer, amount: supply }),
  ]);
  return { mint: mint.address, signature };
}
