// The trusted compare job (.github/workflows/verify-build.yml), on a fresh runner: trusts nothing the
// build job did but the bytes it uploaded. It checks the inputs again, clones the lead's commit itself
// and reads the plan from its own clone, hashes the uploaded program (the one `.so` in BUILT_DIR,
// absent when the build made none) as solana-verify does, reads the deployed executable and its deploy slot from
// devnet, and writes OUT_DIR/result.json, with the program's source in OUT_DIR/source.json for the
// explainer's S items (./core.ts). Every failure is written as an outcome, never left as a crash, so
// `terminal-api` always reads why.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { archOfElf, buildPlan, checkInputs, cloneAt, executableSha256, outcomeOf, programDataOf, readProgramData, sourceBundle, type Arch, type Inputs, type VerifyResultData } from "./core.ts";

const out = process.env.OUT_DIR;
if (!out) throw new Error("OUT_DIR is not set");
mkdirSync(out, { recursive: true });
const write = (result: VerifyResultData) => {
  writeFileSync(join(out, "result.json"), `${JSON.stringify(result, null, 2)}\n`);
  console.log(`Outcome: ${result.outcome}${result.detail ? ` (${result.detail})` : ""}; built ${result.built_sha256 ?? "nothing"}, deployed ${result.onchain?.sha256 ?? "nothing"}.`);
};
const why = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500);

let inputs: Inputs;
try {
  inputs = checkInputs(process.env);
} catch (e) {
  write({
    schema: "aviary-verify-build/1",
    request: String(process.env.REQUEST ?? "").slice(0, 64),
    program: String(process.env.PROGRAM ?? "").slice(0, 64),
    deploy_slot: Number(process.env.DEPLOY_SLOT) || 0,
    repository: String(process.env.REPOSITORY ?? "").slice(0, 300),
    commit: String(process.env.COMMIT ?? "").slice(0, 64),
    plan: null,
    built_sha256: null,
    onchain: null,
    outcome: "refused",
    detail: why(e),
  });
  process.exit(0);
}

const base = { schema: "aviary-verify-build/1" as const, request: inputs.request, program: inputs.program, deploy_slot: inputs.deploySlot, repository: inputs.repository };
/** The program the build job uploaded: the one `.so` in BUILT_DIR, or none. */
function builtProgram(dir: string | undefined): string | null {
  if (!dir || !existsSync(dir)) return null;
  const programs = readdirSync(dir).filter((name) => name.endsWith(".so"));
  return programs.length === 1 ? join(dir, programs[0]!) : null;
}
const builtPath = builtProgram(process.env.BUILT_DIR);
const built = builtPath ? executableSha256(readFileSync(builtPath)) : null;
let data: Uint8Array | null;
try {
  data = await readProgramData(inputs.program);
} catch (e) {
  write({ ...base, commit: inputs.commit, plan: null, built_sha256: built, onchain: null, outcome: "unavailable", detail: `devnet could not be read: ${why(e)}` });
  process.exit(0);
}
const deployed = data ? programDataOf(data) : null;
const onchain = deployed ? { deploy_slot: deployed.deploySlot, sha256: executableSha256(deployed.executable) } : null;
let arch: Arch | null = inputs.args.arch ?? null;
if (!arch && deployed) {
  try {
    arch = archOfElf(deployed.executable.subarray(0, 64));
  } catch {
    arch = null;
  }
}

const dir = mkdtempSync(join(tmpdir(), "verify-source-"));
let commit = inputs.commit;
try {
  commit = cloneAt(inputs.repository, inputs.commit, dir);
} catch (e) {
  write({ ...base, commit, plan: null, built_sha256: built, onchain, outcome: "unavailable", detail: `the commit could not be checked out: ${why(e)}` });
  process.exit(0);
}
let plan: VerifyResultData["plan"] = null;
try {
  const read = buildPlan(dir, inputs);
  plan = { mount_path: read.mountPath, library_name: read.libraryName, program_dir: read.programDir, arch, base_image: inputs.args.base_image ?? null };
  writeFileSync(join(out, "source.json"), JSON.stringify(sourceBundle(dir, read.programDir)));
} catch (e) {
  write({ ...base, commit, plan: null, built_sha256: built, onchain, outcome: built === null ? "build-failed" : "refused", detail: `no build plan: ${why(e)}` });
  process.exit(0);
}
const outcome = outcomeOf({ built, onchain: onchain && { deploySlot: onchain.deploy_slot, sha256: onchain.sha256 }, deploySlot: inputs.deploySlot });
const detail =
  outcome === "superseded"
    ? `the program was deployed again in slot ${onchain!.deploy_slot}, after the version's slot ${inputs.deploySlot}`
    : outcome === "build-failed"
      ? "the build job made no program"
      : outcome === "program-missing"
        ? "the program has no ProgramData account on devnet"
        : null;
write({ ...base, commit, plan, built_sha256: built, onchain, outcome, detail });
