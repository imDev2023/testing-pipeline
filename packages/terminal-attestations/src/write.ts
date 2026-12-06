// Writing a market's attestation (CANARY-53, CANARY-57): created the first time, and after each
// later run closed and created again in the same transaction, so the account always holds the
// newest run's results and no reader ever finds it missing between the two. The attester signs and
// pays; closing returns the account's rent to it, so a rewrite costs only the transaction's fee.
import { getCloseAttestationInstruction, getCreateAttestationInstruction } from "@solana/attestation";
import {
  appendTransactionMessageInstructions,
  createSolanaRpc,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Address,
  type Instruction,
  type Signature,
  type TransactionSigner,
} from "@solana/kit";
import { attestationAddress, type AttestationIdentity } from "./addresses";
import { ATTESTATIONS } from "./config";
import { encodeAttestation, type MarketAttestation } from "./schema";

/** When an attestation of a run at `runAt` stops being meant to be relied on (Unix seconds). */
export const expiryOf = (runAt: bigint) => runAt + BigInt(ATTESTATIONS.validitySeconds);

/**
 * The instructions that write a market's attestation: a create, after a close when the account
 * exists. Refuses a run whose attestation would already have expired at `now` (Unix seconds),
 * which the service refuses too.
 */
export async function attestationInstructions(input: { identity: AttestationIdentity; signer: TransactionSigner; attestation: MarketAttestation; exists: boolean; now: bigint }): Promise<{ address: Address; expiry: bigint; instructions: Instruction[] }> {
  const { identity, signer, attestation, exists } = input;
  const expiry = expiryOf(attestation.runAt);
  if (expiry <= input.now) throw new Error(`the run at ${attestation.runAt} is older than an attestation's ${ATTESTATIONS.validitySeconds} seconds`);
  const { address, nonce } = await attestationAddress(identity, { market: attestation.market, strategy: attestation.strategy, strategySha256: attestation.strategySha256 });
  const config = { programAddress: ATTESTATIONS.program };
  const close = getCloseAttestationInstruction({ payer: signer, authority: signer, credential: identity.credential, attestation: address }, config);
  const create = getCreateAttestationInstruction(
    { payer: signer, authority: signer, credential: identity.credential, schema: identity.schema, attestation: address, nonce, data: encodeAttestation(attestation), expiry },
    config,
  );
  return { address, expiry, instructions: exists ? [close, create] : [create] };
}

/** What a write did: the attestation's address, the transaction and the slot it was confirmed in. */
export type AttestationWrite = { address: Address; signature: Signature; slot: bigint; expiry: bigint };

/**
 * What an RPC's refusal of a transaction says, with its cause and the program's last log lines: kit's
 * "Transaction simulation failed" alone hides an attester out of SOL ("insufficient funds for rent").
 */
export function refusalText(e: unknown): string {
  const parts = [e instanceof Error ? e.message : String(e)];
  if (e instanceof Error && e.cause instanceof Error) parts.push(e.cause.message);
  const logs = (e as { context?: { logs?: unknown } } | null)?.context?.logs;
  if (Array.isArray(logs) && logs.length) parts.push(`logs: ${logs.slice(-2).join(" | ")}`);
  return parts.join("; ");
}

/** A transaction's confirmation: its signature and the slot it was confirmed in. */
export type Sent = { signature: Signature; slot: bigint };

/**
 * Sends `instructions` in one transaction that `signer` pays for and signs, through the RPC, and
 * resolves once it is confirmed; throws when it failed or was not confirmed within
 * ATTESTATIONS.confirmTimeoutMs. Plain HTTP only, so it runs in a Worker.
 */
export async function sendInstructions(input: { rpcUrl: string; signer: TransactionSigner; instructions: Instruction[]; now?: () => number; sleep?: (ms: number) => Promise<void> }): Promise<Sent> {
  const rpc = createSolanaRpc(input.rpcUrl);
  const now = input.now ?? Date.now;
  const sleep = input.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const { value: blockhash } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(input.signer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
    (m) => appendTransactionMessageInstructions(input.instructions, m),
  );
  const signed = await signTransactionMessageWithSigners(message);
  const signature = getSignatureFromTransaction(signed);
  try {
    await rpc.sendTransaction(getBase64EncodedWireTransaction(signed), { encoding: "base64", preflightCommitment: "confirmed" }).send();
  } catch (e) {
    throw new Error(`the transaction ${signature} was refused before it was sent: ${refusalText(e)}`, { cause: e });
  }
  const until = now() + ATTESTATIONS.confirmTimeoutMs;
  while (now() < until) {
    await sleep(1_000);
    const [status] = (await rpc.getSignatureStatuses([signature]).send()).value;
    if (!status) continue;
    if (status.err) throw new Error(`the transaction ${signature} failed: ${JSON.stringify(status.err, (_, v: unknown) => (typeof v === "bigint" ? v.toString() : v))}`);
    if (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized") return { signature, slot: status.slot };
  }
  throw new Error(`the transaction ${signature} was not confirmed within ${ATTESTATIONS.confirmTimeoutMs / 1000} s`);
}

/**
 * Writes a market's attestation through the RPC, signed and paid by `signer`, an authorized signer
 * of the credential, and resolves once it is confirmed (./sendInstructions).
 */
export async function writeAttestation(input: { rpcUrl: string; identity: AttestationIdentity; signer: TransactionSigner; attestation: MarketAttestation; now?: () => number; sleep?: (ms: number) => Promise<void> }): Promise<AttestationWrite> {
  const rpc = createSolanaRpc(input.rpcUrl);
  const now = input.now ?? Date.now;
  const { address } = await attestationAddress(input.identity, { market: input.attestation.market, strategy: input.attestation.strategy, strategySha256: input.attestation.strategySha256 });
  const existing = await rpc.getAccountInfo(address, { encoding: "base64", commitment: "confirmed" }).send();
  if (existing.value && existing.value.owner !== ATTESTATIONS.program) throw new Error(`${address} is held by ${existing.value.owner}, not the Solana Attestation Service`);
  const built = await attestationInstructions({ identity: input.identity, signer: input.signer, attestation: input.attestation, exists: existing.value !== null, now: BigInt(Math.floor(now() / 1000)) });
  const sent = await sendInstructions({ rpcUrl: input.rpcUrl, signer: input.signer, instructions: built.instructions, now, sleep: input.sleep });
  return { address: built.address, signature: sent.signature, slot: sent.slot, expiry: built.expiry };
}
