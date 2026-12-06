// Each market's Canary attestation, as the `CanaryRun` object last wrote it (schema.ts,
// `canary_attestations`; docs/spec/pipescope-canary-attestations.md; #318): kept on each confirmed
// write, read by the market's Canary answer.
import { and, eq } from "drizzle-orm";
import type { CanaryVersion } from "./canary.ts";
import type { Db } from "./index.ts";
import { canaryAttestations } from "./schema.ts";

export type CanaryAttestation = {
  market: string;
  version: CanaryVersion;
  address: string;
  credential: string;
  schema: string;
  runSlot: bigint;
  runAt: Date;
  signature: string;
  writtenSlot: bigint;
  expiresAt: Date;
  writtenAt?: Date;
};

/** Records a confirmed write, replacing the market's earlier one under the same version. */
export async function storeCanaryAttestation(db: Db, a: CanaryAttestation): Promise<void> {
  const row = {
    market: a.market,
    program: a.version.program,
    deploySlot: a.version.deploySlot,
    address: a.address,
    credential: a.credential,
    schema: a.schema,
    runSlot: a.runSlot,
    runAt: a.runAt,
    signature: a.signature,
    writtenSlot: a.writtenSlot,
    expiresAt: a.expiresAt,
    writtenAt: a.writtenAt ?? new Date(),
  };
  await db
    .insert(canaryAttestations)
    .values(row)
    .onConflictDoUpdate({ target: [canaryAttestations.market, canaryAttestations.program, canaryAttestations.deploySlot], set: { ...row, market: undefined, program: undefined, deploySlot: undefined } });
}

/** The market's attestation under one version, or null when none was written. */
export async function readCanaryAttestation(db: Db, { market, version }: { market: string; version: CanaryVersion }): Promise<Required<CanaryAttestation> | null> {
  const [row] = await db
    .select()
    .from(canaryAttestations)
    .where(and(eq(canaryAttestations.market, market), eq(canaryAttestations.program, version.program), eq(canaryAttestations.deploySlot, version.deploySlot)));
  if (!row) return null;
  return {
    market: row.market,
    version: { program: row.program, deploySlot: row.deploySlot },
    address: row.address,
    credential: row.credential,
    schema: row.schema,
    runSlot: row.runSlot,
    runAt: row.runAt,
    signature: row.signature,
    writtenSlot: row.writtenSlot,
    expiresAt: row.expiresAt,
    writtenAt: row.writtenAt,
  };
}
