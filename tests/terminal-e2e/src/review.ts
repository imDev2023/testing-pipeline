import type { Locator, Page } from "@playwright/test";

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A review panel by its title, "Review this swap" or a form's own, before it is signed, and by what
 * happened once it is (#243, PIPESCOPE-196): its heading, which names the region, then says the swap,
 * the transaction or the unwrap was sent, confirmed or failed.
 */
export const reviewRegion = (scope: Page | Locator, title: string): Locator => {
  const noun = title === "Review this swap" ? "Swap" : title === "Review this unwrap" ? "Unwrap" : "Transaction";
  return scope.getByRole("region", { name: new RegExp(`^(${escaped(title)}|${noun} (sent|confirmed|failed))$`) });
};

/** A passed simulation as every review says it (apps/terminal-web/src/review.ts, simulationPassed; #289), before what signing would change. */
export const SIMULATION_PASSED =
  /^The simulation went through, so the network would take this transaction as it stands\. It used [\d,]+ compute units, the network's measure of the work a transaction does, within what one transaction may use\. This is what signing would change in your wallet:$/;
