// The public API page's catalog against the API's own routes (#276): the page is built from
// `PUBLIC_READS`, so a route the API serves with no entry, or an entry for a route it no longer
// serves, fails here before the page could tell another terminal something untrue.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SHARED_ANSWERS } from "../src/config";
import { app } from "../src/index";
import { NOT_ON_THE_PAGE, PUBLIC_READS, routeMatches, staleExample } from "../src/publicReads";
import { bindings, executionContext } from "./fakes";

/** Every route the app serves, as `METHOD path`, without the middleware Hono lists as ALL. */
const served = () => [...new Set(app.routes.filter((r) => r.method !== "ALL").map((r) => `${r.method} ${r.path}`))];

describe("the public API page's catalog (#276)", () => {
  it("gives every GET route the API serves an entry, or a reason it is not on the page", () => {
    const gets = served()
      .filter((route) => route.startsWith("GET "))
      .map((route) => route.slice("GET ".length));
    const unlisted = gets.filter((path) => !PUBLIC_READS.some((read) => read.path === path) && !Object.hasOwn(NOT_ON_THE_PAGE, path));
    expect(unlisted, "GET routes with no entry on the API page and no reason they are left off").toEqual([]);
  });

  it("names no route the API no longer serves", () => {
    const gets = new Set(served().filter((route) => route.startsWith("GET ")).map((route) => route.slice("GET ".length)));
    const gone = [...PUBLIC_READS.map((read) => read.path), ...Object.keys(NOT_ON_THE_PAGE)].filter((path) => !gets.has(path));
    expect(gone, "entries for routes the API does not serve").toEqual([]);
  });

  it("lists each route once, either on the page or off it", () => {
    const paths = PUBLIC_READS.map((read) => read.path);
    expect(new Set(paths).size).toBe(paths.length);
    expect(paths.filter((path) => Object.hasOwn(NOT_ON_THE_PAGE, path))).toEqual([]);
  });

  it("serves nothing but GETs and POSTs, so every write is a POST and none can be on the page", () => {
    const posts = served().filter((route) => route.startsWith("POST "));
    expect(posts.length).toBeGreaterThan(0);
    expect(served().every((route) => route.startsWith("GET ") || route.startsWith("POST "))).toBe(true);
  });

  it("gives every entry an example request that the route itself answers", () => {
    for (const read of PUBLIC_READS) {
      expect(read.example.startsWith("/"), read.path).toBe(true);
      expect(routeMatches(read.path, read.example), `${read.example} is a request for ${read.path}`).toBe(true);
      // Every query parameter the example names is one the entry lists.
      const named = [...new URL(read.example, "https://example.com").searchParams.keys()];
      expect(
        named.filter((name) => !(read.query as readonly string[]).includes(name)),
        read.path,
      ).toEqual([]);
    }
  });

  it("matches a request to its route by each fixed part and one value for each named part", () => {
    expect(routeMatches("/v1/markets/:market/trades", "/v1/markets/4oPAw2WtnusKZxW8aprTc1Ldk3MyhiQdBeRFmfGhFJ9c/trades?limit=2")).toBe(true);
    expect(routeMatches("/v1/markets/:market", "/v1/markets/4oPAw2WtnusKZxW8aprTc1Ldk3MyhiQdBeRFmfGhFJ9c/trades")).toBe(false);
    expect(routeMatches("/v1/markets/:market", "/v1/markets/")).toBe(false);
    expect(routeMatches("/v1/strategies", "/v1/strategies")).toBe(true);
  });

  it("marks a query parameter required only when the route refuses a request without it, before reading anything", async () => {
    // No database and no RPC answer here, so a request is refused for what it lacks, never for what it read.
    const env = bindings({ databaseUrl: "postgres://unused@127.0.0.1:1/unused", rpcUrl: "http://127.0.0.1:1/" });
    for (const read of PUBLIC_READS) {
      const required: readonly string[] = "required" in read ? read.required : [];
      for (const name of required) {
        expect(read.query as readonly string[], read.path).toContain(name);
        const url = new URL(read.example, "https://example.com");
        url.searchParams.delete(name);
        const { ctx } = executionContext();
        const response = await app.request(`${url.pathname}${url.search}`, { headers: { "cf-connecting-ip": "192.0.2.76" } }, env, ctx);
        expect(response.status, `${read.path} without ${name}`).toBe(400);
      }
    }
    expect(PUBLIC_READS.filter((read) => "required" in read).map((read) => read.path).sort()).toEqual(["/v1/markets/:market/candles", "/v1/search"]);
  });

  it("asks for the tax AMM's version that deployments/devnet.json records as deployed last, so an upgrade moves the example with it (#440)", () => {
    const { programId, slot } = JSON.parse(readFileSync(join(import.meta.dirname, "..", "..", "..", "deployments", "devnet.json"), "utf8")).programs["tax-amm"];
    const rollup = PUBLIC_READS.find((read) => read.path === "/v1/strategies/:program/versions/:slot/canary")!;
    expect(rollup.example).toBe(`/v1/strategies/${programId}/versions/${slot}/canary`);
  });

  it("names what an upgrade has staled in an example's answer, and nothing in a fresh one (#440)", () => {
    const refusal = { code: 6018, name: "BurnOnNativeSol", words: "The market's state is from before the upgrade." };
    expect(staleExample({ program: "J4sA", deploy_slot: 525467612, current: false, markets: 19 })).toEqual([
      "it names version 525467612, no longer its strategy's current one",
    ]);
    expect(staleExample({ market: "4oPA", version: { deploy_slot: 525467612, current: false }, results: [] })).toEqual([
      "it names version 525467612, no longer its strategy's current one",
    ]);
    expect(staleExample({ market: "6PXE", unreadable: "layout", launch: null })).toEqual(["its market's state can no longer be read (layout)"]);
    expect(staleExample({ address: "4oPA", canary: { stranded: refusal, refuses: null } })).toEqual(["Canary finds its market stranded by its strategy's current version"]);
    expect(staleExample({ program: "J4sA", deploy_slot: 533621416, current: true, markets: 19 })).toEqual([]);
    expect(staleExample({ market: "4oPA", version: { current: true }, unreadable: null, canary: { stranded: null } })).toEqual([]);
    // A strategy's row counts the markets its version cannot read: a count is no stranded example.
    expect(staleExample({ program: "J4sA", canary: { markets: 19, stranded: 2 } })).toEqual([]);
    expect(staleExample([{ current: false }])).toEqual([]);
    expect(staleExample(null)).toEqual([]);
  });

  it("asks for the feed's first page as the home page does, so the example is the answer every reader shares", () => {
    const markets = PUBLIC_READS.find((read) => read.path === "/v1/markets")!;
    expect(markets.example).toBe(`/v1/markets?limit=${SHARED_ANSWERS.pageSizes.feed}`);
  });
});
