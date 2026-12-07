// Fetches the Solana Attestation Service program from devnet into fixtures/sas/, checked against
// the executable hash pinned in fixtures/pins.env (SAS_SHA256), as scripts/fetch-router.sh does for
// Pipeline's router: this package's tests run the program's deployed bytes, never a build of our own.
// A copy already there with the pinned hash is kept, so a test run reads the network only once.
// When the Solana Foundation upgrades the program on devnet the check fails, and a PR of its own
// re-pins it once the tests pass against the new bytes (docs/spec/pipescope-canary-attestations.md).
//
//   node scripts/fetch-sas.ts            # devnet's public RPC
//   SAS_FETCH_RPC=<url> node scripts/fetch-sas.ts
//
// Exits 0 with the pinned bytes in place, 3 when devnet's program no longer matches the pin, and 1
// when it could not be read after three tries; .github/workflows/sas-pin.yml runs it once a day.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const pins = Object.fromEntries(
  readFileSync(join(ROOT, "fixtures/pins.env"), "utf8")
    .split("\n")
    .filter((line) => /^[A-Z0-9_]+=/.test(line))
    .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1).trim()]),
);
const program = pins.SAS_PROGRAM;
const pinned = pins.SAS_SHA256;
if (!program || !pinned) throw new Error("fixtures/pins.env names no SAS_PROGRAM and SAS_SHA256");
export const SAS_FIXTURE = join(ROOT, "fixtures/sas/sas.so");

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/**
 * The SHA-256 of a program's code without its trailing zero bytes, as `solana-verify get-program-hash`
 * hashes it. The file keeps them: an ELF can end in zero bytes of its own.
 */
function executableSha256(code: Uint8Array): string {
  let end = code.length;
  while (end > 0 && code[end - 1] === 0) end--;
  return sha256(code.subarray(0, end));
}

/** One RPC call, tried three times with a wait between, since a public RPC refuses a burst now and then. */
async function rpc<T>(url: string, method: string, params: unknown[]): Promise<T> {
  let last: unknown;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(60_000) });
      const text = await response.text();
      const body = JSON.parse(text) as { result?: T; error?: { message: string } };
      if (!response.ok || body.error || body.result === undefined) throw new Error(`${method} failed (${response.status}): ${body.error?.message ?? text.slice(0, 200)}`);
      return body.result;
    } catch (e) {
      last = e;
      if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 5_000 * attempt));
    }
  }
  console.error(`The Solana Attestation Service could not be read from ${url} after three tries: ${last instanceof Error ? last.message : String(last)}`);
  process.exit(1);
}

if (existsSync(SAS_FIXTURE) && executableSha256(readFileSync(SAS_FIXTURE)) === pinned) process.exit(0);

const url = process.env.SAS_FETCH_RPC ?? "https://api.devnet.solana.com";
type Info = { value: { data: [string, string]; owner: string } | null };
const account = await rpc<Info>(url, "getAccountInfo", [program, { encoding: "jsonParsed" }]);
const parsed = account.value?.data as unknown as { parsed?: { info?: { programData?: string } } } | undefined;
const programData = parsed?.parsed?.info?.programData;
if (!programData) throw new Error(`${program} is no upgradeable program on devnet`);
const data = await rpc<Info>(url, "getAccountInfo", [programData, { encoding: "base64" }]);
if (!data.value) throw new Error(`devnet has no ProgramData account ${programData}`);
// The code after ProgramData's 45-byte header, as `solana program dump` writes it.
const code = Buffer.from(data.value.data[0], "base64").subarray(45);
const hash = executableSha256(code);
if (hash !== pinned) {
  console.error(`The Solana Attestation Service on devnet (${program}) has executable hash ${hash}, not the pinned ${pinned}.`);
  console.error("It was upgraded: re-pin SAS_SHA256 in fixtures/pins.env in a PR of its own, once this package's tests pass against the new bytes.");
  process.exit(3);
}
mkdirSync(dirname(SAS_FIXTURE), { recursive: true });
writeFileSync(`${SAS_FIXTURE}.part`, code);
renameSync(`${SAS_FIXTURE}.part`, SAS_FIXTURE);
console.log(`fixtures/sas/sas.so: the Solana Attestation Service from devnet, ${code.length} bytes, executable hash ${hash}`);
