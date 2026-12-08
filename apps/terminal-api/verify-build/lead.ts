// The lead job (.github/workflows/verify-build.yml): on a dispatch, checks terminal-api's inputs and
// passes them on as the job's outputs; on a pull request that changes the workflow, the self-test's
// lead instead, our tax AMM's current devnet deployment from deployments/devnet.json, which must match.
import { readFileSync } from "node:fs";
import { checkInputs, setOutputs, type Inputs } from "./core.ts";

/** The self-test's lead: the tax AMM as deployments/devnet.json records its current deploy. */
export function selfTestLead(devnet: { programs: Record<string, { programId: string; slot: number; commit: string }> }, repository: string, request: string): Record<string, string> {
  const tax = devnet.programs["tax-amm"];
  if (!tax) throw new Error("deployments/devnet.json records no tax-amm");
  return { REQUEST: request, PROGRAM: tax.programId, DEPLOY_SLOT: String(tax.slot), REPOSITORY: repository, COMMIT: tax.commit, PATH_IN_REPO: "programs/tax-amm", BUILD_ARGS: "" };
}

/** The job's outputs for checked inputs. */
export const outputsOf = (inputs: Inputs): Record<string, string> => ({
  request: inputs.request,
  program: inputs.program,
  deploy_slot: String(inputs.deploySlot),
  repository: inputs.repository,
  commit: inputs.commit,
  path: inputs.path ?? "",
  build_args: Object.keys(inputs.args).length ? JSON.stringify(inputs.args) : "",
});

if (import.meta.main) {
  const env =
    process.env.EVENT === "pull_request"
      ? selfTestLead(JSON.parse(readFileSync("deployments/devnet.json", "utf8")), process.env.SELF_TEST_REPOSITORY ?? "", process.env.SELF_TEST_REQUEST ?? "")
      : process.env;
  const inputs = checkInputs(env);
  console.log(`Lead: ${inputs.repository} at ${inputs.commit}${inputs.path ? `, ${inputs.path}` : ""}, for ${inputs.program} deployed in slot ${inputs.deploySlot}.`);
  setOutputs(outputsOf(inputs));
}
