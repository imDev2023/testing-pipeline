// `pnpm --filter terminal-attestations setup-devnet`: sets up Canary's attestations on devnet, once
// (docs/spec/pipescope-canary-attestations.md, "Who writes it"; CANARY-56). The operator wallet,
// `CANARY_OPERATOR` (the project's devnet wallet, whose key stays on this Mac), creates the
// credential with the attester as its one authorized signer, and the schema; a credential that
// exists already gets the attester as its only signer when --authorize is passed. It records what
// it made in deployments/devnet-canary-attestations.json, where the reader finds the operator.
//
//   pnpm --filter terminal-attestations setup-devnet [--authorize] [--rpc <url>]
//     [--operator ~/.config/testing-pipeline/devnet/wallet.json]
//     [--attester ~/.config/testing-pipeline/devnet/canary-attester.json]
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { getCredentialDecoder, getSchemaDecoder } from "@solana/attestation";
import { createKeyPairSignerFromBytes, type Address } from "@solana/kit";
import { ATTESTATIONS, authorizeInstruction, FIELD_NAMES, LAYOUT, rpcAccountReader, sendInstructions, setupInstructions } from "../src/index.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const KEYS = join(homedir(), ".config/testing-pipeline/devnet");
const OUT = join(ROOT, "deployments/devnet-canary-attestations.json");
const { values } = parseArgs({
  options: {
    rpc: { type: "string", default: process.env.RPC_URL ?? "https://api.devnet.solana.com" },
    operator: { type: "string", default: join(KEYS, "wallet.json") },
    attester: { type: "string", default: join(KEYS, "canary-attester.json") },
    authorize: { type: "boolean", default: false },
  },
});
const signer = async (path: string) => createKeyPairSignerFromBytes(Uint8Array.from(JSON.parse(readFileSync(path, "utf8")) as number[]));
const operator = await signer(values.operator);
const attester = await signer(values.attester);
const read = rpcAccountReader(values.rpc);
const { identity, instructions } = await setupInstructions(operator, [attester.address]);

const written: { what: string; signature: string; slot: string }[] = [];
const send = async (what: string, ixs: Parameters<typeof sendInstructions>[0]["instructions"]) => {
  const sent = await sendInstructions({ rpcUrl: values.rpc, signer: operator, instructions: ixs });
  written.push({ what, signature: sent.signature, slot: String(sent.slot) });
  console.log(`${what}: ${sent.signature} (slot ${sent.slot})`);
};

const credential = await read(identity.credential);
if (!credential) await send("created the credential and the schema", instructions);
else {
  const decoded = getCredentialDecoder().decode(credential.data);
  if (decoded.authority !== operator.address) throw new Error(`the credential ${identity.credential} has the authority ${decoded.authority}`);
  if (!(await read(identity.schema))) await send("created the schema", instructions.slice(1));
  const signers = decoded.authorizedSigners;
  if (signers.length !== 1 || signers[0] !== attester.address) {
    if (!values.authorize) throw new Error(`the credential authorizes ${signers.join(", ") || "no signer"}, not only ${attester.address}: pass --authorize to make the attester its one signer`);
    await send("made the attester the credential's one signer", [await authorizeInstruction(operator, [attester.address])]);
  }
}

// What the chain holds now, checked before it is recorded.
const credentialNow = getCredentialDecoder().decode((await read(identity.credential))!.data);
const schemaNow = getSchemaDecoder().decode((await read(identity.schema))!.data);
if (schemaNow.layout.join() !== LAYOUT.join() || schemaNow.fieldNames.join() !== FIELD_NAMES.join()) throw new Error(`the schema ${identity.schema} does not have Canary's fields`);
const before = (() => {
  try {
    return JSON.parse(readFileSync(OUT, "utf8")) as { written?: unknown[] };
  } catch {
    return {};
  }
})();
const record = {
  cluster: "devnet",
  program: ATTESTATIONS.program,
  operator: operator.address,
  credential: { address: identity.credential, name: ATTESTATIONS.credentialName, authorizedSigners: credentialNow.authorizedSigners as Address[] },
  schema: { address: identity.schema, name: ATTESTATIONS.schemaName, version: ATTESTATIONS.schemaVersion, fields: FIELD_NAMES },
  written: [...(before.written ?? []), ...written],
};
writeFileSync(OUT, `${JSON.stringify(record, null, 2)}\n`);
console.log(`recorded in ${OUT}`);
