// Each market's Canary attestation in Postgres (docs/spec/pipescope-canary-attestations.md; #318):
// the newest confirmed write per market and strategy version.
import { afterAll, beforeAll, expect, it } from "vitest";
import { createDb, type Db } from "../src/index.ts";
import { readCanaryAttestation, storeCanaryAttestation, type CanaryAttestation } from "../src/canaryAttestations.ts";
import { createTestDatabase } from "../src/testing.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let client: { db: Db; close: () => Promise<void> };
beforeAll(async () => {
  database = await createTestDatabase();
  client = createDb(database.url);
});
afterAll(async () => {
  await client?.close();
  await database?.drop();
});

const MARKET = "7Vh9qtYfzaiu4nYwQGaBBZ4JpB1cXM4MoJakjXcpVLcz";
const V1 = { program: "ETrmUeKxFsH3KxSHPuzCMvNgv7AGGmhsUHGWBaJDKrnb", deploySlot: 500n };
const V2 = { ...V1, deploySlot: 900n };

const write = (over: Partial<CanaryAttestation> = {}): CanaryAttestation => ({
  market: MARKET,
  version: V1,
  address: "AMJ4eVWMgqc9hZMmKDipbvwU6EQkmAvhUf4F42dNSDuu",
  credential: "9rYtQM57An5FRiVMkE5aZVRMtq5i1uwN3iiAEjRoywCt",
  schema: "8qTRTAXmbpVCFmKRNH5nkF2XGb1HpSDhjeqkyaqMvQC2",
  runSlot: 530_000_000n,
  runAt: new Date("2026-12-06T12:00:00Z"),
  signature: "5".repeat(88),
  writtenSlot: 530_000_100n,
  expiresAt: new Date("2026-12-08T12:00:00Z"),
  writtenAt: new Date("2026-12-06T12:01:00Z"),
  ...over,
});

it("keeps the newest write of each market and version, and none for a version never written", async () => {
  const { db } = client;
  expect(await readCanaryAttestation(db, { market: MARKET, version: V1 })).toBeNull();
  await storeCanaryAttestation(db, write());
  const later = write({ runSlot: 530_100_000n, signature: "4".repeat(88), writtenSlot: 530_100_090n, runAt: new Date("2026-12-07T00:00:00Z"), expiresAt: new Date("2026-12-09T00:00:00Z"), writtenAt: new Date("2026-12-07T00:01:00Z") });
  await storeCanaryAttestation(db, later);
  expect(await readCanaryAttestation(db, { market: MARKET, version: V1 })).toEqual(later);
  // A strategy upgrade's attestation is another row; the old version's stays as it was.
  await storeCanaryAttestation(db, write({ version: V2, address: "B".repeat(44) }));
  expect((await readCanaryAttestation(db, { market: MARKET, version: V2 }))?.address).toBe("B".repeat(44));
  expect(await readCanaryAttestation(db, { market: MARKET, version: V1 })).toEqual(later);
});
