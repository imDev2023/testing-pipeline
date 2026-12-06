// How an integrator verifies a market's Canary attestation from the chain alone (CANARY-59;
// docs/spec/pipescope-canary-attestations.md, "How an integrator verifies one"). The one thing it
// takes on trust is Aviary's operator wallet, the credential's authority; everything else is read:
//
// 1. the market, a Pipeline router account, names its strategy program;
// 2. the strategy's ProgramData holds the executable whose SHA-256 is the version (the current one,
//    unless an older version's hash is asked for);
// 3. the credential, at its address from the operator wallet, has that wallet as its authority and
//    lists its authorized signers;
// 4. the schema, at its address from the credential, has exactly this package's fields;
// 5. the attestation, at its address from the market, the strategy and the hash, is the service's,
//    under that credential and schema, signed by a signer the credential still authorizes, and its
//    data names the same market, strategy and hash.
import { getAttestationDecoder, getCredentialDecoder, getSchemaDecoder } from "@solana/attestation";
import { decodeMarket, PIPELINE_PROGRAM_ADDRESS } from "@pipeline-sol/sdk";
import { getAddressDecoder, type Address } from "@solana/kit";
import { attestationAddress, attestationIdentity } from "./addresses";
import { ATTESTATIONS } from "./config";
import { decodeAttestation, FIELD_NAMES, LAYOUT, type MarketAttestation } from "./schema";

/** Reads one account: its owner and data, or null when it does not exist. */
export type AccountReader = (address: Address) => Promise<{ owner: Address; data: Uint8Array } | null>;

const UPGRADEABLE_LOADER = "BPFLoaderUpgradeab1e11111111111111111111111";
const PROGRAMDATA_HEADER = 45;

/** A strategy's current version as the chain holds it: the ProgramData's slot and the executable's SHA-256. */
export async function strategyVersion(read: AccountReader, strategy: Address): Promise<{ programDataSlot: bigint; sha256: string }> {
  const program = await read(strategy);
  if (!program || program.owner !== UPGRADEABLE_LOADER || program.data.length < 36 || program.data[0] !== 2) throw new Error(`${strategy} is not an upgradeable program`);
  const programData = getAddressDecoder().decode(program.data.subarray(4, 36));
  const data = await read(programData);
  if (!data || data.data.length < PROGRAMDATA_HEADER || data.data[0] !== 3) throw new Error(`${strategy}'s ProgramData ${programData} is missing`);
  let end = data.data.length;
  while (end > PROGRAMDATA_HEADER && data.data[end - 1] === 0) end--;
  const digest = await crypto.subtle.digest("SHA-256", data.data.slice(PROGRAMDATA_HEADER, end));
  return { programDataSlot: new DataView(data.data.buffer, data.data.byteOffset).getBigUint64(4, true), sha256: Buffer.from(digest).toString("hex") };
}

/** What the reader found. `verified` is true only when every step held; `problems` says which did not. */
export type Verification = {
  verified: boolean;
  problems: string[];
  market: Address;
  strategy: Address | null;
  /** The version looked up, and whether it is the one the chain runs now. */
  strategySha256: string | null;
  current: boolean;
  credential: Address;
  schema: Address;
  address: Address | null;
  signer: Address | null;
  /** Unix seconds; `expired` when that time has passed. */
  expiry: bigint | null;
  expired: boolean;
  attestation: MarketAttestation | null;
};

const same = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Verifies the attestation of `market` under the credential of `authority`: for the strategy's
 * current version, or for the version whose executable hash is `strategySha256`.
 */
export async function verifyAttestation(read: AccountReader, input: { authority: Address; market: Address; strategySha256?: string; now: bigint }): Promise<Verification> {
  const identity = await attestationIdentity(input.authority);
  const problems: string[] = [];
  const result: Verification = { verified: false, problems, market: input.market, strategy: null, strategySha256: null, current: false, credential: identity.credential, schema: identity.schema, address: null, signer: null, expiry: null, expired: false, attestation: null };

  const market = await read(input.market);
  const record = market?.owner === PIPELINE_PROGRAM_ADDRESS ? decodeMarket(market.data) : null;
  if (!record) return { ...result, problems: [`${input.market} is not a Pipeline market`] };
  result.strategy = record.strategyProgram;
  const now = await strategyVersion(read, record.strategyProgram);
  result.strategySha256 = input.strategySha256 ?? now.sha256;
  result.current = result.strategySha256 === now.sha256;

  const credentialAccount = await read(identity.credential);
  if (credentialAccount?.owner !== ATTESTATIONS.program) return { ...result, problems: [`the credential ${identity.credential} does not exist`] };
  const credential = getCredentialDecoder().decode(credentialAccount.data);
  if (credential.authority !== input.authority) problems.push(`the credential's authority is ${credential.authority}, not ${input.authority}`);

  const schemaAccount = await read(identity.schema);
  if (schemaAccount?.owner !== ATTESTATIONS.program) return { ...result, problems: [...problems, `the schema ${identity.schema} does not exist`] };
  const schema = getSchemaDecoder().decode(schemaAccount.data);
  if (schema.credential !== identity.credential) problems.push(`the schema belongs to the credential ${schema.credential}`);
  if (!same(schema.layout, LAYOUT) || !same(schema.fieldNames, FIELD_NAMES)) problems.push("the schema's fields are not Canary's");

  const { address, nonce } = await attestationAddress(identity, { market: input.market, strategy: record.strategyProgram, strategySha256: result.strategySha256 });
  result.address = address;
  const account = await read(address);
  if (!account) return { ...result, problems: [...problems, `no attestation exists at ${address} for this market and version`] };
  if (account.owner !== ATTESTATIONS.program) return { ...result, problems: [...problems, `${address} is held by ${account.owner}, not the Solana Attestation Service`] };
  const attestation = getAttestationDecoder().decode(account.data);
  result.signer = attestation.signer;
  result.expiry = attestation.expiry;
  result.expired = attestation.expiry !== 0n && attestation.expiry <= input.now;
  if (attestation.credential !== identity.credential) problems.push(`the attestation is under the credential ${attestation.credential}`);
  if (attestation.schema !== identity.schema) problems.push(`the attestation is under the schema ${attestation.schema}`);
  if (attestation.nonce !== nonce) problems.push(`the attestation's nonce is ${attestation.nonce}, not ${nonce}`);
  if (!credential.authorizedSigners.includes(attestation.signer)) problems.push(`its signer ${attestation.signer} is not an authorized signer of the credential`);
  try {
    const data = decodeAttestation(Uint8Array.from(attestation.data));
    result.attestation = data;
    if (data.market !== input.market) problems.push(`its data names the market ${data.market}`);
    if (data.strategy !== record.strategyProgram) problems.push(`its data names the strategy ${data.strategy}`);
    if (data.strategySha256 !== result.strategySha256) problems.push(`its data names the version ${data.strategySha256}`);
  } catch (e) {
    problems.push(`its data does not follow the schema: ${e instanceof Error ? e.message : String(e)}`);
  }
  return { ...result, verified: problems.length === 0 };
}

/** An account reader over an RPC's `getAccountInfo`, at `confirmed`: how a script reads the chain. */
export function rpcAccountReader(rpcUrl: string): AccountReader & { requests: () => number } {
  let requests = 0;
  const read = async (a: Address) => {
    requests++;
    const response = await fetch(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getAccountInfo", params: [a, { encoding: "base64", commitment: "confirmed" }] }),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await response.text();
    let body: { result?: { value: { owner: Address; data: [string, string] } | null }; error?: { message: string } };
    try {
      body = JSON.parse(text) as typeof body;
    } catch {
      throw new Error(`getAccountInfo ${a} failed (${response.status}): ${text.slice(0, 200)}`);
    }
    if (!response.ok || body.error || !body.result) throw new Error(`getAccountInfo ${a} failed (${response.status}): ${body.error?.message ?? "no result"}`);
    const value = body.result.value;
    return value ? { owner: value.owner, data: new Uint8Array(Buffer.from(value.data[0], "base64")) } : null;
  };
  return Object.assign(read, { requests: () => requests });
}
