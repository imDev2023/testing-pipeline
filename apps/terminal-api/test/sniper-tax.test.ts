// Sniper Tax Launch in Aviary's create form (#306): `GET /v1/sniper-tax/create` reads the program's
// settings account, which sets for each new pool the protocol's share of its tax and the launch fee, so
// the create form's earnings calculator shows the share a pool created now records, and writes none.
// The account is devnet's, read on 2026-12-04: a 30% share and a 0.01 SOL launch fee.
import { createHash } from "node:crypto";
import { fakeRpc, type FakeRpc } from "terminal-indexer/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SniperTaxCreate, type ApiError } from "../src/contract";
import { app } from "../src/index";
import { SNIPER_TAX } from "../src/products/sniperTax/config";
import { bindings, executionContext } from "./fakes";

const CONFIG = "6wCct5q2tQ2WGfbtLcEzaH756aGnkMuSnnexaHmquL93";
const DEVNET_CONFIG = Buffer.from(
  "z1v6HJiz19GqioiP3tCsXySdFCT2lJtTaeBAcpgpRl2FHHN1tLlGLaqKiI/e0KxfJJ0UJPaUm1Np4EBymClGXYUcc3W0uUYtuAuAlpgAAAAAAP8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "base64",
);

let rpc: FakeRpc;
beforeAll(async () => {
  rpc = await fakeRpc();
});
afterAll(async () => {
  await rpc.close();
});

async function get(path: string) {
  const env = bindings({ databaseUrl: "postgres://never-read", rpcUrl: rpc.url });
  const { ctx, settle } = executionContext();
  const response = await app.request(path, {}, env, ctx);
  await settle();
  return { status: response.status, body: (await response.json()) as unknown };
}

describe("GET /v1/sniper-tax/create", () => {
  it("knows the settings account by Anchor's discriminator for its source's ProtocolConfig", () => {
    expect([...createHash("sha256").update("account:ProtocolConfig").digest().subarray(0, 8)]).toEqual(SNIPER_TAX.config.discriminator);
  });

  it("gives the protocol's share of the tax and the launch fee a pool created now records, from the program's settings account", async () => {
    rpc.accounts.set(CONFIG, { owner: SNIPER_TAX.program, data: new Uint8Array(DEVNET_CONFIG) });
    const { status, body } = await get("/v1/sniper-tax/create");
    expect(status).toBe(200);
    expect(SniperTaxCreate.parse(body)).toEqual({ program: SNIPER_TAX.program, config: CONFIG, protocol_tax_share_bps: 3_000, launch_fee_lamports: "10000000" });
  });

  it("says so when the settings account is missing or is not the program's settings", async () => {
    rpc.accounts.delete(CONFIG);
    const missing = await get("/v1/sniper-tax/create");
    expect(missing.status).toBe(502);
    expect((missing.body as ApiError).error).toMatch(/settings/);
    rpc.accounts.set(CONFIG, { owner: SNIPER_TAX.program, data: new Uint8Array(DEVNET_CONFIG.subarray(0, 100)) });
    expect((await get("/v1/sniper-tax/create")).status).toBe(502);
    rpc.accounts.set(CONFIG, { owner: "11111111111111111111111111111111", data: new Uint8Array(DEVNET_CONFIG) });
    expect((await get("/v1/sniper-tax/create")).status).toBe(502);
  });
});
