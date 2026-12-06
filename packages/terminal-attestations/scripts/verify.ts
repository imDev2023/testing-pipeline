// `pnpm --filter terminal-attestations verify --market <address>`: verifies a market's Canary
// attestation from the chain alone, as an integrator would (docs/spec/pipescope-canary-attestations.md,
// "How an integrator verifies one"; CANARY-58). It reads accounts through a plain RPC and nothing of
// Aviary's: the market, its strategy's ProgramData, the credential, the schema and the attestation.
// The one thing it takes on trust is Aviary's operator wallet, the credential's authority, which it
// reads from deployments/devnet-canary-attestations.json unless --authority names another.
//
//   pnpm --filter terminal-attestations verify --market 7BctWoaSumdxkMBCXxMum59NV5CZJBvC33SCrcGa5CAK
//   ... --strategy-sha256 <hex>   an older strategy version's attestation, by its executable hash
//   ... --rpc <url>               any devnet RPC (default: the public one)
//   ... --json                    the verification as JSON
//
// Exits 0 when the attestation verifies (whatever outcomes it holds), 1 when it does not.
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { address } from "@solana/kit";
import { rpcAccountReader, verifyAttestation } from "../src/index.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const { values } = parseArgs({
  options: {
    market: { type: "string" },
    "strategy-sha256": { type: "string" },
    authority: { type: "string" },
    rpc: { type: "string", default: "https://api.devnet.solana.com" },
    json: { type: "boolean", default: false },
  },
});
if (!values.market) {
  console.error("Name the market: --market <address>.");
  process.exit(2);
}
const published = JSON.parse(readFileSync(join(ROOT, "deployments/devnet-canary-attestations.json"), "utf8")) as { operator: string };
const authority = address(values.authority ?? published.operator);
const read = rpcAccountReader(values.rpc);
const now = BigInt(Math.floor(Date.now() / 1000));
const v = await verifyAttestation(read, { authority, market: address(values.market), strategySha256: values["strategy-sha256"], now });

if (values.json) {
  console.log(JSON.stringify(v, (_, x: unknown) => (typeof x === "bigint" ? x.toString() : x), 2));
  process.exit(v.verified ? 0 : 1);
}
const when = (seconds: bigint) => new Date(Number(seconds) * 1000).toISOString().replace(".000Z", " UTC").replace("T", " ");
console.log(`market       ${v.market}`);
console.log(`strategy     ${v.strategy ?? "unknown"}, version ${v.strategySha256 ?? "unknown"} (${v.current ? "the version the chain runs now" : "not the version the chain runs now"})`);
console.log(`credential   ${v.credential} (authority ${authority})`);
console.log(`schema       ${v.schema}`);
console.log(`attestation  ${v.address ?? "none"}`);
if (v.attestation) {
  const a = v.attestation;
  console.log(`signer       ${v.signer}`);
  console.log(`run          slot ${a.slot}, ${when(a.runAt)}, ${a.harness}, strategy deployed in slot ${a.strategyDeploySlot}, router ${a.routerDeploySlot === null ? "not recorded" : `deployed in slot ${a.routerDeploySlot} (${a.routerSha256})`}`);
  console.log(`expiry       ${v.expiry === null || v.expiry === 0n ? "none" : `${when(v.expiry)}${v.expired ? ", passed: a newer run has not been attested" : ""}`}`);
  console.log(`could not sell back: ${a.couldNotSellBack ? "yes" : "no"}`);
  for (const r of a.results) console.log(`  ${r.outcome.padEnd(8)} ${r.check}`);
}
console.log(`read ${read.requests()} accounts through ${values.rpc}`);
if (v.verified) console.log("VERIFIED from the chain alone");
else {
  console.log("NOT VERIFIED:");
  for (const p of v.problems) console.log(`  - ${p}`);
}
process.exit(v.verified ? 0 : 1);
