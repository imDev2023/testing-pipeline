// What a trade cost, said alike everywhere (#243): an amount of SOL wears SOL's mark wherever a page
// writes one, the network fee in a review too; and a review's heading, once the wallet has sent what
// it signed, says what happened rather than asking for a review.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SolAmount } from "@/components/SolAmount";
import { reviewHeading } from "@/review";

const textOf = (html: string) => html.replace(/<[^>]+>/g, "");

describe("an amount of SOL", () => {
  it("is written in SOL with SOL's mark, as every mint Aviary names itself is", () => {
    const html = renderToStaticMarkup(<SolAmount lamports={5000n} />);
    expect(textOf(html)).toBe("0.000005 SOL");
    expect(html).toContain("<svg");
    expect(html).toContain('title="So11111111111111111111111111111111111111112"');
  });

  it("takes lamports as the API's strings too", () => {
    expect(textOf(renderToStaticMarkup(<SolAmount lamports="2039280" />))).toBe("0.002039 SOL");
  });
});

describe("a review's heading", () => {
  const title = "Review this swap";

  it("asks for the review until the wallet has sent it, a failed simulation and a build that failed included", () => {
    for (const status of ["building", "ready", "signing", "failed", "error"]) expect(reviewHeading(title, "Swap", { status })).toBe(title);
  });

  it("then says what happened: sent, confirmed, or failed on chain", () => {
    expect(reviewHeading(title, "Swap", { status: "sent" })).toBe("Swap sent");
    expect(reviewHeading(title, "Swap", { status: "confirmed" })).toBe("Swap confirmed");
    expect(reviewHeading(title, "Swap", { status: "unsettled", failure: { raw: "custom program error: 0x1770" } })).toBe("Swap failed");
  });

  it("stays at sent when the outcome is not known yet: not confirmed in time, or confirmed and not yet served", () => {
    expect(reviewHeading(title, "Swap", { status: "unsettled", failure: null })).toBe("Swap sent");
  });

  it("names what was signed: a transaction of a form, or an unwrap", () => {
    expect(reviewHeading("Review the new market", "Transaction", { status: "confirmed" })).toBe("Transaction confirmed");
    expect(reviewHeading("Review this unwrap", "Unwrap", { status: "sent" })).toBe("Unwrap sent");
  });
});
