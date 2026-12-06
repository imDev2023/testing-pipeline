// The schema of Canary's attestations (CANARY-55): its fields and their types, as the Solana
// Attestation Service stores them, and how one market's results become the attestation's data
// and back. Fixed on-chain once the schema exists: a change here is a new schema version
// (ATTESTATIONS.schemaVersion), whose attestations live at other addresses.
import { deserializeAttestationData, SchemaDataType, serializeAttestationData, type Schema } from "@solana/attestation";
import { getAddressDecoder, getAddressEncoder, type Address } from "@solana/kit";
import { ATTESTATIONS, type CanaryOutcome } from "./config";

/** The fields, in order: an address or a hash is 32 bytes (`Vec<u8>`), since the service has no fixed-size type. */
export const FIELDS = [
  ["market", SchemaDataType.VecU8],
  ["strategy", SchemaDataType.VecU8],
  ["strategy_deploy_slot", SchemaDataType.U64],
  ["strategy_sha256", SchemaDataType.VecU8],
  ["router_deploy_slot", SchemaDataType.U64],
  ["router_sha256", SchemaDataType.VecU8],
  ["slot", SchemaDataType.U64],
  ["run_at", SchemaDataType.I64],
  ["harness", SchemaDataType.String],
  ["checks", SchemaDataType.VecString],
  ["outcomes", SchemaDataType.VecU8],
  ["could_not_sell_back", SchemaDataType.Bool],
] as const;

export const LAYOUT: SchemaDataType[] = FIELDS.map(([, type]) => type);
export const FIELD_NAMES: string[] = FIELDS.map(([name]) => name);

/** What the codec needs of a schema: its layout and field names. */
const SCHEMA = { layout: LAYOUT, fieldNames: FIELD_NAMES } as Schema;

/** One market's Canary results under one strategy version, as one run left them. */
export type MarketAttestation = {
  market: Address;
  strategy: Address;
  /** The strategy version: the slot Aviary records it deployed in, and its executable's SHA-256 in hex. */
  strategyDeploySlot: bigint;
  strategySha256: string;
  /** The router's version the run traded through; null when the run did not record it. */
  routerDeploySlot: bigint | null;
  routerSha256: string | null;
  /** The slot the market was copied at, and when the run took it (Unix seconds). */
  slot: bigint;
  runAt: bigint;
  /** The Canary version that produced the results (`harness`). */
  harness: string;
  /** Each check's outcome, in the order the API lists them. */
  results: { check: string; outcome: CanaryOutcome }[];
  /** Whether any exit result says a buyer could not sell back (CANARY-38). */
  couldNotSellBack: boolean;
};

const OUTCOMES = Object.entries(ATTESTATIONS.outcomeCodes) as [CanaryOutcome, number][];

const HEX = /^[0-9a-f]{64}$/;
function hashBytes(hex: string | null, what: string): number[] {
  if (hex === null) return Array.from({ length: 32 }, () => 0);
  if (!HEX.test(hex)) throw new Error(`${what} is not a SHA-256 in hex: ${hex}`);
  return Array.from(Buffer.from(hex, "hex"));
}
const ZERO_HASH = "0".repeat(64);
const hexOf = (bytes: readonly number[]) => Buffer.from(bytes).toString("hex");

const addressBytes = (a: Address) => Array.from(getAddressEncoder().encode(a));
function addressOf(bytes: readonly number[], what: string): Address {
  if (bytes.length !== 32) throw new Error(`${what} holds ${bytes.length} bytes, not an address's 32`);
  return getAddressDecoder().decode(Uint8Array.from(bytes));
}

/** The attestation's data for one market's results. */
export function encodeAttestation(a: MarketAttestation): Uint8Array {
  if (a.results.some((r) => !(r.outcome in ATTESTATIONS.outcomeCodes))) throw new Error(`an outcome is none of ${OUTCOMES.map(([o]) => o).join(", ")}`);
  return serializeAttestationData(SCHEMA, {
    market: addressBytes(a.market),
    strategy: addressBytes(a.strategy),
    strategy_deploy_slot: a.strategyDeploySlot,
    strategy_sha256: hashBytes(a.strategySha256, "the strategy's hash"),
    router_deploy_slot: a.routerDeploySlot ?? 0n,
    router_sha256: hashBytes(a.routerSha256, "the router's hash"),
    slot: a.slot,
    run_at: a.runAt,
    harness: a.harness,
    checks: a.results.map((r) => r.check),
    outcomes: a.results.map((r) => ATTESTATIONS.outcomeCodes[r.outcome]),
    could_not_sell_back: a.couldNotSellBack,
  });
}

type Raw = {
  market: number[];
  strategy: number[];
  strategy_deploy_slot: bigint;
  strategy_sha256: number[];
  router_deploy_slot: bigint;
  router_sha256: number[];
  slot: bigint;
  run_at: bigint;
  harness: string;
  checks: string[];
  outcomes: number[];
  could_not_sell_back: boolean;
};

/** An attestation's data, read back; throws on data no write of this schema makes. */
export function decodeAttestation(data: Uint8Array): MarketAttestation {
  const raw = deserializeAttestationData<Raw>(SCHEMA, data);
  if (raw.checks.length !== raw.outcomes.length) throw new Error(`the attestation names ${raw.checks.length} checks and ${raw.outcomes.length} outcomes`);
  const routerSha256 = hexOf(raw.router_sha256);
  return {
    market: addressOf(raw.market, "market"),
    strategy: addressOf(raw.strategy, "strategy"),
    strategyDeploySlot: raw.strategy_deploy_slot,
    strategySha256: hexOf(raw.strategy_sha256),
    // Slot 0 and the zero hash each stand for "not recorded", on their own.
    routerDeploySlot: raw.router_deploy_slot === 0n ? null : raw.router_deploy_slot,
    routerSha256: routerSha256 === ZERO_HASH ? null : routerSha256,
    slot: raw.slot,
    runAt: raw.run_at,
    harness: raw.harness,
    results: raw.checks.map((check, i) => {
      const outcome = OUTCOMES.find(([, code]) => code === raw.outcomes[i])?.[0];
      if (!outcome) throw new Error(`the outcome of ${check} has no meaning: ${raw.outcomes[i]}`);
      return { check, outcome };
    }),
    couldNotSellBack: raw.could_not_sell_back,
  };
}
