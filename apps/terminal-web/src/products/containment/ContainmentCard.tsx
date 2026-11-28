"use client";

// The containment hook's card in a market page's head (#234; docs/spec/pipescope-screens.md, Strategy
// cards): shown while the containment the page shows now has a token contained, so it leaves the
// head as soon as the panel sees the token unlocked, as the trade box's rule does (#76).
import { CONTAINMENT_HOOK_PROGRAM_ADDRESS } from "containment-hook-scripts/client/index.ts";
import { StrategyCard } from "@/components/strategy/StrategyCard";
import { useLiveContainment } from "./live";

export function ContainmentCard() {
  const live = useLiveContainment();
  if (!live?.shown?.contained.some((m) => m.status === "contained")) return null;
  return <StrategyCard program={CONTAINMENT_HOOK_PROGRAM_ADDRESS} facts="not-a-strategy" place="head" />;
}
