// Setting up Canary's attestations on a cluster, once (CANARY-55): the operator wallet creates the
// credential, with the attester as its one authorized signer, and the schema. Changing the
// attester later is the operator's `ChangeAuthorizedSigners`, which takes effect at once for every
// attestation's verification, since a reader checks the signer against the credential as it is now.
import { getChangeAuthorizedSignersInstruction, getCreateCredentialInstruction, getCreateSchemaInstruction } from "@solana/attestation";
import type { Address, Instruction, TransactionSigner } from "@solana/kit";
import { attestationIdentity, type AttestationIdentity } from "./addresses";
import { ATTESTATIONS } from "./config";
import { FIELD_NAMES, LAYOUT } from "./schema";

const config = { programAddress: ATTESTATIONS.program };

/** The credential, authorizing `signers`, and the schema, both made by `authority`, which pays for them. */
export async function setupInstructions(authority: TransactionSigner, signers: Address[]): Promise<{ identity: AttestationIdentity; instructions: Instruction[] }> {
  const identity = await attestationIdentity(authority.address);
  return {
    identity,
    instructions: [
      getCreateCredentialInstruction({ payer: authority, credential: identity.credential, authority, name: ATTESTATIONS.credentialName, signers }, config),
      getCreateSchemaInstruction(
        { payer: authority, authority, credential: identity.credential, schema: identity.schema, name: ATTESTATIONS.schemaName, description: ATTESTATIONS.schemaDescription, layout: LAYOUT, fieldNames: FIELD_NAMES },
        config,
      ),
    ],
  };
}

/** Replaces the credential's authorized signers: how the operator changes or removes the attester. */
export async function authorizeInstruction(authority: TransactionSigner, signers: Address[]): Promise<Instruction> {
  const identity = await attestationIdentity(authority.address);
  return getChangeAuthorizedSignersInstruction({ payer: authority, authority, credential: identity.credential, signers }, config);
}
