// The result `.github/workflows/verify-build.yml`'s trusted compare job uploads (verify-build/core.ts,
// `VerifyResultData`), as `terminal-api` reads it back (./verifiedBuilds): anything else in the
// artifact is refused, and the run counts as failed.
import { z } from "zod";
import type { VerifyResultData } from "../verify-build/core.ts";

const Hash = z.string().regex(/^[0-9a-f]{64}$/);

export const VerifyResult = z.object({
  schema: z.literal("aviary-verify-build/1"),
  request: z.string(),
  program: z.string(),
  deploy_slot: z.number().int(),
  repository: z.string(),
  commit: z.string(),
  plan: z
    .object({ mount_path: z.string(), library_name: z.string(), program_dir: z.string(), arch: z.enum(["v0", "v1", "v2", "v3"]).nullable(), base_image: z.string().nullable() })
    .nullable(),
  built_sha256: Hash.nullable(),
  onchain: z.object({ deploy_slot: z.number().int(), sha256: Hash }).nullable(),
  outcome: z.enum(["match", "mismatch", "superseded", "build-failed", "program-missing", "refused", "unavailable"]),
  detail: z.string().nullable(),
}) satisfies z.ZodType<VerifyResultData>;
export type VerifyResult = z.infer<typeof VerifyResult>;

/** The program's source the compare job keeps beside the result, for the explainer's S items. */
export const VerifySource = z.object({ files: z.array(z.object({ path: z.string(), text: z.string() })), left_out: z.number().int() });
export type VerifySource = z.infer<typeof VerifySource>;
