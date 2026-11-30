// The feed's filters in the page's address (docs/spec/pipescope-screens.md, Feed, "Filters";
// PIPESCOPE-72): each one of the screens' config steps, read back from the address exactly as
// written, so a filtered feed's link reopens the same filters, and turned into the API's query in
// lamports and seconds; the line under them, with its counts.
import { describe, expect, it } from "vitest";
import { FEED_FILTERS } from "../src/config";
import { apiQuery, clearHref, describeFilters, filtersFrom, filtersOn, NO_FILTERS, pageHref, sortedBy, sortHref, sortWords } from "../src/feedFilters";

describe("filters in the address", () => {
  it("start off, so the default feed lists everything", () => {
    expect(filtersFrom({})).toEqual(NO_FILTERS);
    expect(filtersOn(NO_FILTERS)).toBe(false);
    expect(pageHref(NO_FILTERS)).toBe("/");
  });

  it("reopen exactly the filters a link was made with", () => {
    const filters = { liquidity: 1, volume: 0.01, created: 24, hide: ["freeze-authority", "upgradeable"], launch: null, sort: null };
    const href = pageHref(filters);
    expect(href).toBe("/?liquidity=1&volume=0.01&created=24h&hide=freeze-authority%2Cupgradeable");
    expect(filtersFrom(Object.fromEntries(new URL(href, "https://aviary.trade").searchParams))).toEqual(filters);
  });

  it("offer only the screens' config steps, ignoring any other value without a word", () => {
    expect(FEED_FILTERS).toEqual({ liquiditySol: [0.1, 1, 10], volume24hSol: [0.01, 0.1, 1], createdWithinHours: [1, 24, 168] });
    expect(filtersFrom({ liquidity: "2", volume: "abc", created: "5h", hide: "not-a-flag,,upgradeable" })).toEqual({ ...NO_FILTERS, hide: ["upgradeable"] });
    expect(filtersFrom({ created: "7d" }).created).toBe(168);
    expect(filtersFrom({ created: "1h" }).created).toBe(1);
  });

  it("keep the tab beside them", () => {
    expect(pageHref({ ...NO_FILTERS, liquidity: 10 }, "strategies")).toBe("/?tab=strategies&liquidity=10");
  });
});

describe("the sort in the address (#262)", () => {
  it("starts newest first, which the address leaves out", () => {
    expect(sortedBy(NO_FILTERS)).toEqual({ by: "created", order: "desc" });
    expect(filtersFrom({ sort: "created" }).sort).toBeNull();
    expect(filtersFrom({ sort: "created", order: "desc" }).sort).toBeNull();
  });

  it("reopens the sort a link was made with, beside the filters and the tab, and ignores any other value", () => {
    const filters = { ...NO_FILTERS, liquidity: 1, sort: { by: "canary", order: "asc" } } as const;
    const href = pageHref(filters);
    expect(href).toBe("/?liquidity=1&sort=canary&order=asc");
    expect(filtersFrom(Object.fromEntries(new URL(href, "https://aviary.trade").searchParams))).toEqual(filters);
    expect(filtersFrom({ sort: "volume" }).sort).toEqual({ by: "volume", order: "desc" });
    expect(filtersFrom({ sort: "created", order: "asc" }).sort).toEqual({ by: "created", order: "asc" });
    expect(filtersFrom({ sort: "price" }).sort).toBeNull();
    expect(filtersFrom({ sort: "volume", order: "up" }).sort).toEqual({ by: "volume", order: "desc" });
    // A sort is no filter: the line under the filters still says nothing is hidden.
    expect(filtersOn({ ...NO_FILTERS, sort: { by: "volume", order: "desc" } })).toBe(false);
  });

  it("a column's link sorts by it largest or newest first, then flips its order, and keeps the filters", () => {
    expect(sortHref(NO_FILTERS, "liquidity")).toBe("/?sort=liquidity");
    expect(sortHref({ ...NO_FILTERS, sort: { by: "liquidity", order: "desc" } }, "liquidity")).toBe("/?sort=liquidity&order=asc");
    expect(sortHref({ ...NO_FILTERS, sort: { by: "liquidity", order: "asc" } }, "liquidity")).toBe("/?sort=liquidity");
    expect(sortHref(NO_FILTERS, "created")).toBe("/?sort=created&order=asc");
    expect(sortHref({ ...NO_FILTERS, volume: 0.1, sort: { by: "canary", order: "asc" } }, "created")).toBe("/?volume=0.1");
  });

  it("is said in the feed's head, so the line never claims newest first under another order", () => {
    expect(sortWords(NO_FILTERS)).toBe("newest first");
    expect(sortWords({ ...NO_FILTERS, sort: { by: "created", order: "asc" } })).toBe("oldest first");
    expect(sortWords({ ...NO_FILTERS, sort: { by: "liquidity", order: "desc" } })).toBe("by liquidity on the SOL side, largest first");
    expect(sortWords({ ...NO_FILTERS, sort: { by: "volume", order: "asc" } })).toBe("by volume in 24 hours on the SOL side, smallest first");
    expect(sortWords({ ...NO_FILTERS, sort: { by: "canary", order: "desc" } })).toBe("by Canary's return, highest first");
  });

  it("names the markets with no SOL side as last while liquidity or volume sorts and no filter leaves them out", () => {
    const counts = { total: 61, matching: 61, noSolSide: 28 };
    expect(describeFilters({ ...NO_FILTERS, sort: { by: "volume", order: "desc" } }, counts).solNote).toBe("The 28 markets with no SOL side come last in this order.");
    expect(describeFilters({ ...NO_FILTERS, sort: { by: "liquidity", order: "asc" } }, { ...counts, noSolSide: 1 }).solNote).toBe("The 1 market with no SOL side comes last in this order.");
    expect(describeFilters({ ...NO_FILTERS, sort: { by: "canary", order: "desc" } }, counts).solNote).toBeNull();
    expect(describeFilters({ ...NO_FILTERS, liquidity: 1, sort: { by: "volume", order: "desc" } }, counts).solNote).toBe("The 28 markets with no SOL side are left out while a liquidity or volume filter is on.");
  });

  it("is kept when the filters are cleared, since it is no filter", () => {
    expect(clearHref({ ...NO_FILTERS, liquidity: 1, hide: ["upgradeable"], sort: { by: "canary", order: "desc" } })).toBe("/?sort=canary");
    expect(clearHref({ ...NO_FILTERS, volume: 0.1 })).toBe("/");
  });

  it("is asked of the API as its sort and order", () => {
    expect(apiQuery({ ...NO_FILTERS, hide: ["upgradeable"], sort: { by: "volume", order: "asc" } })).toBe("hide=upgradeable&sort=volume&order=asc");
    expect(apiQuery({ ...NO_FILTERS, sort: { by: "canary", order: "desc" } })).toBe("sort=canary&order=desc");
  });
});

describe("the API's query", () => {
  it("is in lamports and seconds, each SOL step exact", () => {
    expect(apiQuery({ liquidity: 0.1, volume: 0.01, created: 168, hide: ["mint-authority", "metadata-invalid"], launch: null, sort: null })).toBe(
      "min_sol_liquidity=100000000&min_sol_volume_24h=10000000&created_within=604800&hide=mint-authority%2Cmetadata-invalid",
    );
    expect(apiQuery(NO_FILTERS)).toBe("");
  });
});

describe("the line under the filters", () => {
  it("says nothing is curated with none on", () => {
    expect(describeFilters(NO_FILTERS, { total: 61, matching: 61, noSolSide: 28 })).toEqual({ text: "All 61 markets are listed. Nothing is curated or hidden.", clear: false, solNote: null });
  });

  it("says how many it shows, offers to clear them, and names the markets with no SOL side while liquidity or volume is on", () => {
    expect(describeFilters({ ...NO_FILTERS, liquidity: 1 }, { total: 61, matching: 12, noSolSide: 28 })).toEqual({
      text: "Showing 12 of 61 markets.",
      clear: true,
      solNote: "The 28 markets with no SOL side are left out while a liquidity or volume filter is on.",
    });
    expect(describeFilters({ ...NO_FILTERS, hide: ["upgradeable"] }, { total: 1, matching: 1, noSolSide: 1 })).toEqual({ text: "Showing 1 of 1 market.", clear: true, solNote: null });
    expect(describeFilters({ ...NO_FILTERS, volume: 0.1 }, { total: 3, matching: 0, noSolSide: 1 }).solNote).toBe("The 1 market with no SOL side is left out while a liquidity or volume filter is on.");
  });
});

describe("the launch filter in the address (#274)", () => {
  it("keeps launches near graduation, graduated or refunding, as the API takes it, and ignores any other stage", () => {
    const filters = { ...NO_FILTERS, launch: "near" as const };
    const href = pageHref(filters);
    expect(href).toBe("/?launch=near");
    expect(filtersFrom(Object.fromEntries(new URL(href, "https://aviary.trade").searchParams))).toEqual(filters);
    expect(apiQuery(filters)).toBe("launch=near");
    expect(filtersFrom({ launch: "graduated" }).launch).toBe("graduated");
    expect(filtersFrom({ launch: "refunding" }).launch).toBe("refunding");
    expect(filtersFrom({ launch: "soon" }).launch).toBeNull();
  });

  it("counts as a filter: the line offers to clear it, and clearing keeps the sort", () => {
    const filters = { ...NO_FILTERS, launch: "graduated" as const, sort: { by: "volume" as const, order: "desc" as const } };
    expect(filtersOn(filters)).toBe(true);
    expect(describeFilters(filters, { total: 40, matching: 5, noSolSide: 0 })).toEqual({ text: "Showing 5 of 40 markets.", clear: true, solNote: null });
    expect(clearHref(filters)).toBe("/?sort=volume");
  });
});
