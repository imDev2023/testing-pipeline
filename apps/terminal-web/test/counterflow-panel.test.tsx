// Counterflow markets in Aviary (#235): the panel's figures from the API's answer for four recorded
// devnet pools (test/fixtures/counterflow-views.json, written by terminal-api's
// scripts/counterflow-view-fixtures.ts), BEAR named from X, and the directions the trade box offers a
// fixed output in.
import { renderToStaticMarkup } from "react-dom/server";
import type { CounterflowMarket } from "terminal-api/counterflow";
import type { Market } from "terminal-api/contract";
import { describe, expect, it } from "vitest";
import { MintLabel, mintLabelOf } from "@/components/MintLabel";
import { CounterflowPanelBody } from "@/products/counterflow/CounterflowPanel";
import { fractionDigits, isRentBear, plainMintName, takesExactOut } from "@/products/counterflow/view";
import recorded from "./fixtures/counterflow-views.json";

const views = recorded as unknown as Record<"three" | "rent" | "exactOut" | "wsol", CounterflowMarket>;

/** The market as the API serves it beside its Counterflow read: QUOTE, X and BEAR, BEAR shorting X. */
const marketOf = (view: CounterflowMarket, quoteSymbol: string | null = null): Market => ({
  address: view.market,
  strategy: "9jd6k8HQkcU2jxe2AcTZVLDGccbo3S8Py6e6E6Aee7QP",
  market_state: view.pool,
  created_at: "2026-11-27T09:00:00.000Z",
  created_by: view.pool,
  created_signature: null,
  fee_mint: null,
  supports_exact_out: view.supports_exact_out,
  mints: [
    { mint: view.roles.quote, symbol: quoteSymbol, token: null, decimals: view.decimals.quote, vault: null, liquidity: null, flags: [] },
    { mint: view.roles.x, symbol: null, token: { symbol: "CTX", name: null, image: null }, decimals: view.decimals.x, vault: null, liquidity: null, flags: [] },
    { mint: view.roles.bear, symbol: null, token: null, decimals: view.decimals.bear, vault: null, liquidity: "0", flags: ["mint-authority"], short_of: view.roles.x },
  ],
  quote_mint: view.roles.quote,
  base_mint: view.roles.x,
  stats_24h: { trades: 0, volume_quote: "0" },
  strategy_name: null,
  strategy_metadata: "valid",
  flags: [],
  canary: null,
  price_24h: { points: [], change_pct: null },
  launch: null,
});
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
const panel = (view: CounterflowMarket, connected = false) => renderToStaticMarkup(<CounterflowPanelBody market={marketOf(view)} view={view} connected={connected} />);

describe("the Counterflow panel", () => {
  it("prices X from the pool and shows BEAR outstanding and the capacity left in place of zero liquidity", () => {
    const html = panel(views.three);
    expect(html).toContain('data-exact="0.099946061"');
    expect(text(html)).toContain("0.09995");
    expect(html).toContain('data-raw="2386942"');
    expect(html).toContain('data-raw="18219780"');
    expect(html).toContain('data-raw="18265330"');
    expect(text(html)).toContain("None: this market was created before Counterflow took fixed outputs");
  });

  it("names BEAR from X, never by its bare address alone", () => {
    expect(text(panel(views.three))).toMatch(/Short CTX/);
  });

  it("lists the directions that take a fixed output on a pool of the current build", () => {
    expect(text(panel(views.exactOut))).toContain("Fixed outputs");
    expect(text(panel(views.exactOut))).toMatch(/to Short /);
  });

  it("shows a pool with rent's rate, when rent stops and what the wallet's BEAR stands for", () => {
    const html = panel(views.rent, true);
    expect(text(html)).toContain("5% of what each BEAR stands for");
    expect(html).toContain('data-unix="1824517292"');
    expect(text(html)).toContain("26 Oct 2027, 02:21 UTC");
    expect(html).toContain('data-units="96790842070"');
    expect(html).toContain('data-value="10097526"');
    expect(text(html)).toMatch(/Stands for 11\.54 Short CTX \S+ at the starting rate/);
  });

  it("says a pool it does not know is neither priced nor traded", () => {
    const html = panel({ ...views.three, unknown: "This pool's status byte is 0x42, which no Counterflow pool has." });
    expect(text(html)).toContain("Aviary neither prices nor trades a pool it does not know");
    expect(html).not.toContain("data-exact");
  });
});

describe("Counterflow's trade rules", () => {
  it("offers a fixed output only in the directions the pool takes it", () => {
    const { quote, x, bear } = views.wsol.roles;
    expect(takesExactOut(views.wsol, quote, bear)).toBe(true);
    expect(takesExactOut(views.wsol, bear, quote)).toBe(true);
    expect(takesExactOut(views.wsol, x, bear)).toBe(false);
    expect(takesExactOut(views.three, views.three.roles.quote, views.three.roles.x)).toBe(false);
    const rent = views.rent.roles;
    expect(takesExactOut(views.rent, rent.quote, rent.x)).toBe(true);
    expect(takesExactOut(views.rent, rent.quote, rent.bear)).toBe(false);
  });

  it("knows the rent pool's BEAR, whose balance is not what it stands for", () => {
    expect(isRentBear(views.rent, views.rent.roles.bear)).toBe(true);
    expect(isRentBear(views.exactOut, views.exactOut.roles.bear)).toBe(false);
  });
});

describe("BEAR's name", () => {
  it("is Short and X's name in labels, with its own address beside an author's name, and in plain text", () => {
    const market = marketOf(views.wsol, "SOL");
    const html = renderToStaticMarkup(<MintLabel {...mintLabelOf(market, views.wsol.roles.bear)} />);
    // X's name is its author's claim, so BEAR's own address stands beside it.
    expect(text(html).trim()).toBe("Short CTX 5wvb...HC9N");
    expect(html).toContain(`title="${views.wsol.roles.bear}"`);
    // Beside a name Aviary gives, the address is on hover only.
    const named: Market = { ...market, mints: market.mints.map((m) => (m.mint === views.wsol.roles.x ? { ...m, symbol: "SOL", token: null } : m)) };
    expect(text(renderToStaticMarkup(<MintLabel {...mintLabelOf(named, views.wsol.roles.bear)} />)).trim()).toBe("Short SOL");
    expect(plainMintName(market, views.wsol.roles.bear)).toBe("Short CYkR...5W7Z");
    expect(plainMintName(market, views.wsol.roles.quote)).toBe("SOL");
  });
});

describe("fractions written at the last moment", () => {
  it("rounds half up to the significant figures asked", () => {
    expect(fractionDigits({ numerator: "2", denominator: "3" }, 4)).toBe("0.6667");
    expect(fractionDigits({ numerator: "123456", denominator: "1" }, 3)).toBe("123000");
    expect(fractionDigits({ numerator: "0", denominator: "7" }, 3)).toBe("0");
  });
});
