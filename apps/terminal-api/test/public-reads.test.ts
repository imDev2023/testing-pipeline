// The public API page's catalog against the API's own routes (#276): the page is built from
// `PUBLIC_READS`, so a route the API serves with no entry, or an entry for a route it no longer
// serves, fails here before the page could tell another terminal something untrue.
import { describe, expect, it } from "vitest";
import { app } from "../src/index";
import { NOT_ON_THE_PAGE, PUBLIC_READS, routeMatches } from "../src/publicReads";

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
});
