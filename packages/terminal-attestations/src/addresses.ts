// Where Canary's attestations live (CANARY-53, CANARY-55): the credential, from the operator wallet
// that is its authority; the schema, from the credential; and one attestation per market and
// strategy version, whose nonce is a hash of the market, the strategy and the version's executable
// hash, so anyone holding the chain alone can find it.
import { findAttestationPda, findCredentialPda, findSchemaPda } from "@solana/attestation";
import { getAddressDecoder, getAddressEncoder, type Address } from "@solana/kit";
import { ATTESTATIONS } from "./config";

/** The credential and schema an operator wallet's attestations are written under. */
export type AttestationIdentity = { authority: Address; credential: Address; schema: Address };

export async function attestationIdentity(authority: Address): Promise<AttestationIdentity> {
  const [credential] = await findCredentialPda({ authority, name: ATTESTATIONS.credentialName });
  const [schema] = await findSchemaPda({ credential, name: ATTESTATIONS.schemaName, version: ATTESTATIONS.schemaVersion });
  return { authority, credential, schema };
}

/** A market's version: the market, its strategy program and the SHA-256 of the strategy's executable, in hex. */
export type MarketVersion = { market: Address; strategy: Address; strategySha256: string };

/** sha256(nonceDomain ‖ market ‖ strategy ‖ executable hash), read as an address: the service's nonce is any 32 bytes. */
export async function attestationNonce(v: MarketVersion): Promise<Address> {
  if (!/^[0-9a-f]{64}$/.test(v.strategySha256)) throw new Error(`the strategy's hash is not a SHA-256 in hex: ${v.strategySha256}`);
  const encoder = getAddressEncoder();
  const bytes = new Uint8Array([...new TextEncoder().encode(ATTESTATIONS.nonceDomain), ...encoder.encode(v.market), ...encoder.encode(v.strategy), ...Buffer.from(v.strategySha256, "hex")]);
  return getAddressDecoder().decode(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}

/** The address of a market's attestation under one strategy version, and its nonce. */
export async function attestationAddress(identity: AttestationIdentity, v: MarketVersion): Promise<{ address: Address; nonce: Address }> {
  const nonce = await attestationNonce(v);
  const [found] = await findAttestationPda({ credential: identity.credential, schema: identity.schema, nonce });
  return { address: found, nonce };
}
