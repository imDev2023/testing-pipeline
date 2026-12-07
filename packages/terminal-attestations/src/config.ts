// Every policy value of Canary's attestations, in one place (docs/spec/pipescope-canary-attestations.md,
// "One place for every value"; CANARY-53 to CANARY-58). The schema's fields are in ./schema, since
// they are fixed on-chain once the schema exists: a change to them is a new schema version.
import { address } from "@solana/kit";

export const ATTESTATIONS = {
  /** The Solana Attestation Service, the Solana Foundation's program, the same address on every cluster (CANARY-53). */
  program: address("22zoJMtdu4tQc2PzL74ZUT7FrwgB1Udec8DdW4yw4BdG"),
  /** The credential's name, a seed of its address with the operator wallet, its authority (CANARY-56). */
  credentialName: "canary",
  /** The schema's name and version, seeds of its address with the credential (CANARY-55). */
  schemaName: "canary-market-result",
  schemaVersion: 1,
  schemaDescription:
    "Canary checks' outcomes for one Pipeline market under one strategy version, as Aviary ran them: https://github.com/imDev2023/testing-pipeline/blob/main/docs/spec/pipescope-canary-attestations.md",
  /** What the nonce of a market's attestation hashes first, so no other use of the credential can take its address (CANARY-54). */
  nonceDomain: "canary-market-result/1",
  /** How long after its run an attestation is meant to be relied on: four missed sweeps of 12 hours (CANARY-57). */
  validitySeconds: 2 * 24 * 60 * 60,
  /** How long each RPC call of a write may take (CANARY-58). */
  rpcTimeoutMs: 10_000,
  /**
   * How long a write waits for its transaction to be confirmed at most (CANARY-58): it stops sooner
   * once the blockhash has expired, about a minute after it was taken, so the transaction cannot land.
   */
  confirmTimeoutMs: 90_000,
  /** Each outcome's code in the attestation's `outcomes` (CANARY-55). */
  outcomeCodes: { pass: 0, warn: 1, fail: 2, "not run": 3, noted: 4 },
} as const;

export type CanaryOutcome = keyof typeof ATTESTATIONS.outcomeCodes;
