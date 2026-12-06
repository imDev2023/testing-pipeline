// Canary's attestations, written by the `CanaryRun` object after each market's run
// (docs/spec/pipescope-canary-attestations.md; CANARY-53 to CANARY-58; #318): the market's results
// as the attestation holds them (terminal-attestations' schema), and the attester, the one key this
// Worker holds (PIPESCOPE-37), an authorized signer of the operator wallet's credential.
import { createKeyPairSignerFromBytes, address, type KeyPairSigner } from "@solana/kit";
import type { CanaryRecord, CanaryVersion } from "terminal-db";
import { attestationIdentity, writeAttestation, type AttestationIdentity, type MarketAttestation } from "terminal-attestations";
import { SELL_BACK_CHECKS } from "./canarySentences";
import { inCheckOrder } from "./canaryView";
import type { Bindings } from "./env";

/** One market's results under its version, as its attestation holds them; null when the run recorded none. */
export function marketAttestation(version: CanaryVersion & { executableSha256: string }, market: string, records: readonly CanaryRecord[]): MarketAttestation | null {
  const [first] = records;
  if (!first) return null;
  const router = first.router_version;
  return {
    market: address(market),
    strategy: address(version.program),
    strategyDeploySlot: version.deploySlot,
    strategySha256: version.executableSha256,
    routerDeploySlot: router.deploy_slot === null ? null : BigInt(router.deploy_slot),
    routerSha256: router.executable_sha256,
    slot: BigInt(first.slot),
    runAt: BigInt(first.run_at),
    harness: first.harness,
    results: inCheckOrder(records).map((r) => ({ check: r.check, outcome: r.outcome })),
    couldNotSellBack: records.some((r) => SELL_BACK_CHECKS.includes(r.check) && (r.numbers as { could_not_sell_back?: unknown } | null)?.could_not_sell_back === true),
  };
}

/** What a confirmed write leaves for the API to link. */
export type WrittenAttestation = { address: string; credential: string; schema: string; signature: string; writtenSlot: bigint; expiresAt: Date };

/** Writes a market's attestation; throws when the write failed or was not confirmed. */
export type Attester = (attestation: MarketAttestation) => Promise<WrittenAttestation>;

/**
 * The attester of this deployment, or null when it holds no `CANARY_ATTESTER` (a local run, the
 * tests): its key, the credential of `CANARY_OPERATOR` and the RPC it sends through. A key that
 * cannot be read is an error, so a wrong secret is seen at the first write rather than never.
 */
export function attesterOf(env: Pick<Bindings, "CANARY_ATTESTER" | "CANARY_OPERATOR" | "RPC_URL">): Attester | null {
  const secret = env.CANARY_ATTESTER?.trim();
  if (!secret) return null;
  let signer: Promise<KeyPairSigner> | undefined;
  let identity: Promise<AttestationIdentity> | undefined;
  return async (attestation) => {
    signer ??= createKeyPairSignerFromBytes(Uint8Array.from(JSON.parse(secret) as number[]));
    identity ??= attestationIdentity(address(env.CANARY_OPERATOR));
    const [key, id] = await Promise.all([signer, identity]);
    const written = await writeAttestation({ rpcUrl: env.RPC_URL, identity: id, signer: key, attestation });
    return { address: written.address, credential: id.credential, schema: id.schema, signature: written.signature, writtenSlot: written.slot, expiresAt: new Date(Number(written.expiry) * 1000) };
  };
}
