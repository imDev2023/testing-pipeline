// terminal-api on the local run: /health, the public read limit (the web Worker's server reads counted per reader too) and CORS.
import { randomInt } from "node:crypto";
import { expect } from "@playwright/test";
import { test } from "./reader";
import { Health } from "terminal-api/contract";
import { API, WEB } from "./target";

test("/health reports the database reachable, devnet's slot through RPC_URL and the Worker's version", async ({ request }) => {
  const response = await request.get(`${API}/health`);
  expect(response.status()).toBe(200);
  const health = Health.parse(await response.json());
  expect(health).toMatchObject({ ok: true, cluster: "devnet", database: { ok: true, error: null }, rpc: { ok: true, error: null } });
  expect(health.database.migrations).toBeGreaterThanOrEqual(1);
  expect(health.rpc.slot).toBeGreaterThan(500_000_000);
  expect(health.version.id).not.toBe("");
});

test("the 301st read in a minute from one IP gets a 429 that names the wait", async ({ request }) => {
  test.setTimeout(120_000);
  // A client address of its own, so earlier reads from this machine never count against it, and never a project's (198.18.0.N).
  const ip = `198.18.${randomInt(1, 256)}.${randomInt(1, 255)}`;
  // `wrangler dev`'s limiter counts in windows that start on each wall-clock minute, so the 301 reads
  // must fall inside one: start at the top of a minute unless enough of this one is left.
  const intoMinute = Date.now() % 60_000;
  if (intoMinute > 30_000) await new Promise((done) => setTimeout(done, 60_000 - intoMinute + 250));
  for (let i = 1; i <= 300; i++) {
    const response = await request.get(`${API}/no-such-read`, { headers: { "cf-connecting-ip": ip } });
    expect(response.status(), `read ${i}`).toBe(404);
  }
  const refused = await request.get(`${API}/no-such-read`, { headers: { "cf-connecting-ip": ip } });
  expect(refused.status()).toBe(429);
  expect(refused.headers()["retry-after"]).toBe("60");
  expect(await refused.json()).toEqual({ error: "Too many requests from your address. Try again in 60 seconds.", retryAfterSeconds: 60 });
});

test("the suite's API holds none of the owner's secrets from the shell, so it never takes an update as the real Telegram bot (#365)", async ({ request }) => {
  // direnv puts the project's .env in every shell, the bot's token and webhook secret with it, and wrangler takes each declared
  // secret from the environment; scripts/dev.ts passes them on only with TERMINAL_API_TELEGRAM=1, which the suite never sets.
  const response = await request.post(`${API}/telegram/webhook`, { data: { update_id: 1 } });
  expect(response.status()).toBe(404);
  expect(await response.json()).toEqual({ error: "Aviary's Telegram bot is not set up on this deployment." });
});

test("any origin may read", async ({ request }) => {
  const response = await request.get(`${API}/health`, { headers: { origin: "https://someone-elses.app" } });
  expect(response.headers()["access-control-allow-origin"]).toBe("*");
});

test("a page's server reads count against its reader's address, never one the web Worker's reads all share (#269)", async ({ request }) => {
  test.setTimeout(120_000);
  const { markets } = (await (await request.get(`${API}/v1/markets?limit=1`)).json()) as { markets: { address: string }[] };
  const market = markets[0]?.address;
  expect(market, "the indexer has read a market").toBeTruthy();
  // Two readers of their own, apart from each other and from the projects' 198.18.0.N, so no other test's reads count against either.
  const spent = `198.18.${randomInt(1, 128)}.${randomInt(1, 255)}`;
  const fresh = `198.18.${randomInt(128, 256)}.${randomInt(1, 255)}`;
  // The 300 reads and both pages must fall inside one of `wrangler dev`'s wall-clock minutes.
  const intoMinute = Date.now() % 60_000;
  if (intoMinute > 20_000) await new Promise((done) => setTimeout(done, 60_000 - intoMinute + 250));
  for (let i = 1; i <= 300; i++) expect((await request.get(`${API}/no-such-read`, { headers: { "cf-connecting-ip": spent } })).status(), `read ${i}`).toBe(404);
  // The reader who spent their minute is refused on the server-rendered page too...
  const refused = await (await request.get(`${WEB}/markets/${market}`, { headers: { "cf-connecting-ip": spent } })).text();
  expect(refused).toContain("Too many requests from your address.");
  // ...and another reader's page, rendered in the same minute, is not.
  const served = await request.get(`${WEB}/markets/${market}`, { headers: { "cf-connecting-ip": fresh } });
  expect(served.status()).toBe(200);
  expect(await served.text()).not.toContain("Too many requests");
});
