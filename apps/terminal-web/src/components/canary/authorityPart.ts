// The If an authority acts part of Canary's results (CANARY-72; docs/spec/pipescope-canary-acting.md,
// How the result is shown; #355): the checks that act as an authority before trading again, which say
// what happens if a power is used, never what the market is. Which checks they are is decided once, in
// terminal-api's config (IF_AUTHORITY_ACTS); the market page's card and Canary's checks tab split
// their results here, so neither counts the part among the market's own.
import type { CanaryResult } from "terminal-api/contract";
import { IF_AUTHORITY_ACTS } from "terminal-api/config";

/** Whether a check is in the If an authority acts part. */
export const ifAnAuthorityActs = (check: string): boolean => IF_AUTHORITY_ACTS.includes(check);

/** The results about the market as it is: every one but the If an authority acts part's, in their order. */
export const asItIs = <T extends { check: string }>(results: readonly T[]): T[] => results.filter((r) => !ifAnAuthorityActs(r.check));

/**
 * Whether an `authority_acts` result says Canary had no IDL of the strategy it could use: none in the
 * snapshot, or one it refused (its record's `idl.used` is false; Canary 0.6.1 writes it for both).
 */
export function publishesNoUsableIdl(r: CanaryResult): boolean {
  if (r.check !== "authority_acts" || r.outcome !== "not run") return false;
  const idl = (r.numbers as { idl?: { used?: unknown } } | null)?.idl;
  return idl?.used === false;
}
