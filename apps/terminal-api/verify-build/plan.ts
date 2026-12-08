// The untrusted build job's plan (.github/workflows/verify-build.yml): checks the inputs, clones the
// lead's commit into SOURCE_DIR, reads how to build it (./core.ts, `buildPlan`) and which sBPF version
// the deployed program is (its ELF header, from devnet), and writes them as the step's outputs for the
// `solana-verify build` step after it. It runs none of the repository's code.
import { join } from "node:path";
import { archOfElf, buildPlan, checkInputs, cloneAt, readProgramData, setOutputs } from "./core.ts";

const inputs = checkInputs(process.env);
const dir = process.env.SOURCE_DIR;
if (!dir) throw new Error("SOURCE_DIR is not set");
const commit = cloneAt(inputs.repository, inputs.commit, dir);
const plan = buildPlan(dir, inputs);
let arch = inputs.args.arch;
if (!arch) {
  const head = await readProgramData(inputs.program, { offset: 45, length: 64 });
  if (!head) throw new Error(`${inputs.program} is not a deployed upgradeable program on devnet, so its sBPF version cannot be read`);
  arch = archOfElf(head);
}
const mount = plan.mountPath ? join(dir, plan.mountPath) : dir;
console.log(`Building ${plan.libraryName} from ${inputs.repository} at ${commit}, mounting ${plan.mountPath || "the repository's root"}, for sBPF ${arch}.`);
setOutputs({
  commit,
  mount,
  library: plan.libraryName,
  arch,
  base_image: inputs.args.base_image ?? "",
  workspace: inputs.args.workspace_path ? join(dir, inputs.args.workspace_path) : "",
  program: join(mount, "target", "deploy", `${plan.libraryName}.so`),
});
