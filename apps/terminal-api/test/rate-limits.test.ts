import { readFileSync } from "node:fs";
import { parse } from "jsonc-parser";
import { LOOKUPS_PER_MINUTE } from "terminal-telegram";
import { describe, expect, it } from "vitest";
import { ApiError } from "../src/contract";
import { RATE_LIMIT_PERIOD_SECONDS, RATE_LIMITS } from "../src/config";
import { app } from "../src/index";
import { bindings, executionContext, rateLimiter } from "./fakes";

const env = () => bindings({ databaseUrl: "postgres://unused@127.0.0.1:1/unused", rpcUrl: "http://127.0.0.1:1/" });

async function read(e: ReturnType<typeof env>, ip: string) {
  const { ctx } = executionContext();
  return app.request("/an-unknown-read", { headers: { "cf-connecting-ip": ip } }, e, ctx);
}

describe("the public API's rate limits (PIPESCOPE-90)", () => {
  it("refuses the 301st read in a minute from one IP with a 429 that names the wait", async () => {
    const e = env();
    for (let i = 1; i <= 300; i++) expect((await read(e, "203.0.113.7")).status).not.toBe(429);
    const refused = await read(e, "203.0.113.7");
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("60");
    const body = ApiError.parse(await refused.json());
    expect(body).toEqual({ error: "Too many requests from your address. Try again in 60 seconds.", retryAfterSeconds: 60 });
  });

  it("counts each IP on its own", async () => {
    const e = env();
    for (let i = 1; i <= 301; i++) await read(e, "203.0.113.7");
    expect((await read(e, "198.51.100.2")).status).not.toBe(429);
  });

  it("tells a refused browser the wait across origins too", async () => {
    const e = env();
    for (let i = 1; i <= 300; i++) await read(e, "203.0.113.7");
    const { ctx } = executionContext();
    const refused = await app.request("/health", { headers: { "cf-connecting-ip": "203.0.113.7", origin: "https://example.com" } }, e, ctx);
    expect(refused.status).toBe(429);
    expect(refused.headers.get("access-control-allow-origin")).toBe("*");
    expect(refused.headers.get("access-control-expose-headers")).toContain("Retry-After");
  });

  it("waits exactly the period of every rate-limiting binding in wrangler.jsonc, where the limits live", () => {
    const config = parse(readFileSync(`${import.meta.dirname}/../wrangler.jsonc`, "utf8")) as {
      ratelimits: { name: string; simple: { limit: number; period: number } }[];
    };
    expect(Object.fromEntries(config.ratelimits.map((r) => [r.name, r.simple]))).toEqual({
      READS: { limit: 300, period: RATE_LIMIT_PERIOD_SECONDS },
      TRADES: { limit: 60, period: RATE_LIMIT_PERIOD_SECONDS },
      REPORTS: { limit: 10, period: RATE_LIMIT_PERIOD_SECONDS },
      DATABASE_READS: { limit: 240, period: RATE_LIMIT_PERIOD_SECONDS },
      // The Telegram bot's lookups a chat, "a minute" in its words (PIPESCOPE-300), not a limit of the public API.
      TELEGRAM_LOOKUPS: { limit: LOOKUPS_PER_MINUTE, period: 60 },
    });
  });

  it("states each binding's limit in the config module, as the public API page shows it (#276)", () => {
    const config = parse(readFileSync(`${import.meta.dirname}/../wrangler.jsonc`, "utf8")) as { ratelimits: { name: string; simple: { limit: number } }[] };
    const limit = (name: string) => config.ratelimits.find((r) => r.name === name)?.simple.limit;
    expect(RATE_LIMITS).toEqual({ reads: limit("READS"), trades: limit("TRADES"), reports: limit("REPORTS"), databaseReads: limit("DATABASE_READS") });
  });
});

describe("the tighter limit on reads Postgres answers for one reader alone (#304)", () => {
  const MARKET = "7Vh9qtYfzaiu4nYwQGaBBZ4JpB1cXM4MoJakjXcpVLcz";
  async function get(e: ReturnType<typeof env>, path: string, ip = "203.0.113.7") {
    const { ctx, settle } = executionContext();
    const response = await app.request(path, { headers: { "cf-connecting-ip": ip } }, e, ctx);
    await settle();
    return response;
  }

  it(`refuses the ${RATE_LIMITS.databaseReads + 1}th such read in a minute from one IP with the same 429, and counts no other read`, async () => {
    const e = env();
    for (let i = 1; i <= RATE_LIMITS.databaseReads; i++) expect((await get(e, `/v1/markets/${MARKET}/facts`)).status).not.toBe(429);
    const refused = await get(e, `/v1/markets/${MARKET}/trades`);
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe(String(RATE_LIMIT_PERIOD_SECONDS));
    expect(ApiError.parse(await refused.json()).retryAfterSeconds).toBe(RATE_LIMIT_PERIOD_SECONDS);
    // A read that asks nothing of Postgres is counted only against the reads' own limit, and another IP has its own count.
    expect((await get(e, "/v1/fees")).status).toBe(200);
    expect((await get(e, `/v1/markets/${MARKET}/facts`, "198.51.100.2")).status).not.toBe(429);
  });

  // Every GET route either opens Postgres behind this limit or is named here with why it is not, so a new
  // route that reads Postgres cannot be left out of it unnoticed.
  const NOT_LIMITED: Readonly<Record<string, string>> = {
    "/v1/fees": "answered from the Worker's own settings",
    "/v1/telegram": "answered from the Worker's own settings",
    "/v1/quote": "counted with the trades instead",
    "/v1/traders/:trader/balances": "a read of the chain",
    "/v1/markets/:market/counterflow": "a read of the chain",
    "/v1/lending-amm/create": "a read of the chain",
    "/v1/sniper-tax/create": "a read of the chain",
    "/v1/live/feed": "a live room, which needs no database",
    "/v1/indexer": "the indexer's own memory",
    "/images/:hash": "the image store",
    "/v1/strategies/:program/versions/:slot/canary/schedule": "Canary's runner's own memory",
    "/health": "Aviary's own running, which checks Postgres with one row",
  };

  it("puts every GET route that reads Postgres behind it", { timeout: 60_000 }, async () => {
    const e = { ...env(), DATABASE_READS: rateLimiter(0) };
    const routes = [...new Set(app.routes.filter((r) => r.method === "GET").map((r) => r.path))];
    const behind: string[] = [];
    for (const route of routes) {
      const path = route.replace(/:slot/g, "525467612").replace(/:hash/g, "a".repeat(64)).replace(/:[a-z]+/g, MARKET);
      if ((await get(e, path)).status === 429) behind.push(route);
    }
    expect(routes.filter((r) => !behind.includes(r)).sort()).toEqual(Object.keys(NOT_LIMITED).sort());
  });
});

describe("CORS (PIPESCOPE-32)", () => {
  it("lets any origin read, with no credentials", async () => {
    const { ctx } = executionContext();
    const response = await app.request("/an-unknown-read", { headers: { origin: "https://someone-elses.app", "cf-connecting-ip": "192.0.2.1" } }, env(), ctx);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("access-control-allow-credentials")).toBeNull();
  });
});
