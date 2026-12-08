import type { Metadata } from "next";
import { SingleUsePage } from "@/components/singleUse/SingleUsePage";
import { SINGLE_USE_TEXT } from "@/content/singleUse";

export const metadata: Metadata = { title: SINGLE_USE_TEXT.title, description: SINGLE_USE_TEXT.lead };

/**
 * The single-use AMM offering page (#339; docs/spec/single-use-amm.md, "In Aviary"; SINGLE-13), from
 * src/content/singleUse.ts. It reads nothing with the page.
 */
export default function SingleUse() {
  return <SingleUsePage />;
}
