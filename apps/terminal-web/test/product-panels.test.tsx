// The place each of our products hangs its panel (docs/spec/README.md, Our products live inside Aviary;
// SUITE-15, PIPESCOPE-147): a registry keyed by strategy program puts a product's panel in a tab of the
// market page's own (#263), after Canary's checks and before the facts, the explanation and the forms,
// and its own forms under Actions with the strategy's others, on that program's markets and nowhere else.
import { refreshTax, useTaxClosedForms, useTaxOwnFee } from "@/products/taxAmm/taxRead";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import type { Market } from "terminal-api/contract";
import { COUNTERFLOW } from "terminal-api/counterflow";
import { describe, expect, it } from "vitest";
import { marketTabs } from "@/components/market/MarketPageTabs";
import { PRODUCT_PANELS, type ProductRegistry } from "@/products/registry";
import { TaxLaunch } from "@/products/taxAmm/TaxLaunch";
import { TaxPanel } from "@/products/taxAmm/TaxPanel";
import { taxOwnFee } from "@/products/taxAmm/panel";

const TEST_PROGRAM = "TestPane1111111111111111111111111111111111";
/** The tax AMM's program: one of ours, with its own panel, but not the test registry's. */
const OTHER_PROGRAM = "J4sA9oSJKgJukRid3ZzuYppHtUT8gu1psW57J9xonW9t";

const market = (strategy: string, address: string): Market => ({
  address,
  strategy,
  market_state: "7Vh9qtYfzaiu4nYwQGaBBZ4JpB1cXM4MoJakjXcpVLcz",
  created_at: "2026-11-24T00:00:00.000Z",
  created_by: "E69PqdUigwXRBdCBR5LfkACb9f342QsRK8oRGGdtJnAW",
  created_signature: null,
  fee_mint: null,
  supports_exact_out: false,
  mints: [],
  quote_mint: "So11111111111111111111111111111111111111112",
  base_mint: "AVimgQ4wqmdAk1C2ZSxbF3CnYv1o7b8mT1dWb2mR7eYx",
  stats_24h: { trades: 0, volume_quote: "0" },
  strategy_name: null,
  strategy_metadata: "valid",
  flags: [],
  canary: null,
  price_24h: { points: [], change_pct: null },
  launch: null,
});

const registry: ProductRegistry = {
  [TEST_PROGRAM]: {
    Panel: ({ market }) => <p>Test product panel for {market.address}</p>,
    Forms: () => <p>Test product form</p>,
  },
};
const facts = <section aria-label="Facts">The facts panel</section>;

describe("the product panels' registry", () => {
  it("holds our own products' programs, as deployments/devnet.json records them, and Counterflow's, the one strategy not ours it shows as that strategy's own guide asks (#235)", () => {
    const deployed = JSON.parse(readFileSync(`${import.meta.dirname}/../../../deployments/devnet.json`, "utf8")) as { programs: Record<string, { programId: string }> };
    const shown = [...Object.values(deployed.programs).map((p) => p.programId), COUNTERFLOW.program];
    expect(Object.keys(PRODUCT_PANELS).length).toBeGreaterThan(0);
    for (const program of Object.keys(PRODUCT_PANELS)) expect(shown).toContain(program);
  });

  it("hangs the tax AMM's tax panel and launch form on its program (#75), its reading of which forms an open market closes, the read Actions refreshes (#250), and its taxes for the head's fees (#398), from its state alone too for the page to draw them (#425)", () => {
    expect(PRODUCT_PANELS[OTHER_PROGRAM]).toEqual({ tab: "Taxes", Panel: TaxPanel, Create: TaxLaunch, useClosedForms: useTaxClosedForms, refresh: refreshTax, useOwnFee: useTaxOwnFee, ownFeeOf: taxOwnFee });
    expect(PRODUCT_PANELS[TEST_PROGRAM]).toBeUndefined();
  });

  it("puts a registered product's panel in its own tab after Canary's checks and before the facts, the explanation and the forms, and its forms under Actions, on its program's markets", () => {
    const tabs = marketTabs({ market: market(TEST_PROGRAM, "4oPAw2WtnusKZxW8aprTc1Ldk3MyhiQdBeRFmfGhFJ9c"), canary: { ok: false, message: "not read" }, registry: { [TEST_PROGRAM]: { ...registry[TEST_PROGRAM], tab: "Tests" } }, facts });
    expect(tabs.map((t) => t.label)).toEqual(["Canary's checks", "Tests", "Facts", "Explanation", "Actions"]);
    expect(renderToStaticMarkup(<>{tabs[1]!.panel}</>)).toContain("Test product panel for 4oPAw2WtnusKZxW8aprTc1Ldk3MyhiQdBeRFmfGhFJ9c");
    const actions = renderToStaticMarkup(<>{tabs[4]!.panel}</>);
    expect(actions).toContain(">Actions<");
    expect(actions).toContain("Test product form");
  });

  it("shows nothing of it on another program's markets", () => {
    const tabs = marketTabs({ market: market(OTHER_PROGRAM, "7BctWoaSumdxkMBCXxMum59NV5CZJBvC33SCrcGa5CAK"), canary: { ok: false, message: "not read" }, registry, facts });
    expect(tabs.map((t) => t.label)).toEqual(["Canary's checks", "Facts", "Explanation", "Actions"]);
    // Canary's tab, here its failure, offers to load the page again, which needs the app router.
    const html = renderToStaticMarkup(<>{tabs.slice(1).map((t) => <div key={t.id}>{t.panel}</div>)}</>);
    expect(html).not.toContain("Test product");
    expect(html).toContain(">Actions<");
    expect(html).toContain("The facts panel");
  });
});
