import type { Metadata } from "next";
import { Guide } from "@/components/welcome/Guide";
import { GUIDE } from "@/content/guide";

export const metadata: Metadata = { title: "Guide", description: GUIDE.lede };

/** The how-to guide (#233; docs/spec/pipescope-screens.md, "Welcome and guide"), from src/content/guide.ts. */
export default function GuidePage() {
  return <Guide />;
}
