// The market page's tabs (#263, the approved mock-up): Trades first, then Canary's checks, a
// product's panel, the facts, the explanation and the actions, each a tab whose panel stays on the
// page while another is open, and the address's anchor opens the tab that holds it.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MarketTabs, tabForHash, type MarketTab } from "@/components/market/MarketTabs";
import { CANARY_ANCHOR } from "@/routes";

const TABS: MarketTab[] = [
  { id: "trades", label: "Trades", count: 132, panel: <p>the trades</p> },
  { id: "checks", label: "Canary's checks", count: 17, anchors: [CANARY_ANCHOR], panel: <p>the checks</p> },
  { id: "facts", label: "Facts", panel: <p>the facts</p> },
];

describe("the market page's tabs", () => {
  it("open on the first, with every panel on the page and the others hidden", () => {
    const html = renderToStaticMarkup(<MarketTabs label="This market" tabs={TABS} />);
    expect(html).toContain('role="tablist"');
    expect(html.match(/role="tab"/g)).toHaveLength(3);
    expect(html).toMatch(/<button[^>]*role="tab"[^>]*aria-selected="true"[^>]*>Trades/);
    expect(html).toMatch(/<div id="trades" role="tabpanel" aria-labelledby="[^"]+" class=/);
    for (const text of ["the trades", "the checks", "the facts"]) expect(html).toContain(text);
    expect(html.match(/role="tabpanel"[^>]* hidden=""/g)).toHaveLength(2);
  });

  it("show a tab's count beside its name, as part of its name", () => {
    const html = renderToStaticMarkup(<MarketTabs label="This market" tabs={TABS} />);
    expect(html.replace(/<[^>]+>/g, " ")).toMatch(/Trades\s+132/);
  });

  it("are opened by the address's anchor: a tab's own, or one a tab holds, as the guide's link to What Canary saw", () => {
    expect(tabForHash(TABS, "#facts")).toBe("facts");
    expect(tabForHash(TABS, `#${CANARY_ANCHOR}`)).toBe("checks");
    expect(tabForHash(TABS, "#nothing")).toBeNull();
    expect(tabForHash(TABS, "")).toBeNull();
  });
});
