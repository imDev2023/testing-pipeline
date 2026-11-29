import { WRAPPED_SOL } from "terminal-api/config";
import { formatTokenAmount } from "@/format";
import { MintLabel } from "./MintLabel";

const SOL_DECIMALS = 9;

/**
 * An amount of SOL, in SOL with SOL's mark, as every page names the mints Aviary names itself
 * (docs/spec/pipescope-screens.md, "Token names and images"): a review's network fee and rent too,
 * so no figure of SOL is written one way in one row and another way in the next (#243).
 */
export function SolAmount({ lamports }: { lamports: bigint | string }) {
  return (
    <>
      {formatTokenAmount(BigInt(lamports), SOL_DECIMALS)} <MintLabel mint={WRAPPED_SOL} symbol="SOL" token={null} />
    </>
  );
}
