/**
 * A review's heading (docs/spec/pipescope-screens.md, Review and sign; #243, PIPESCOPE-196): its title,
 * "Review this swap" or a form's own, while there is something to review, and once the wallet has sent
 * what it signed, what happened to it: sent, confirmed, or failed on chain. An outcome not known yet
 * (not confirmed in time, or confirmed and not yet served) stays at sent, and the panel says why.
 */
export function reviewHeading(title: string, noun: "Swap" | "Transaction" | "Unwrap", review: { status: string; failure?: unknown }): string {
  if (review.status === "sent") return `${noun} sent`;
  if (review.status === "confirmed") return `${noun} confirmed`;
  if (review.status === "unsettled") return review.failure ? `${noun} failed` : `${noun} sent`;
  return title;
}
