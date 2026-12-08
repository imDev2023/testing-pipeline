// A strategy version's Anchor IDL (docs/spec/pipescope-canary-acting.md, Where the calls come from;
// CANARY-68; #355): fetched from its metadata's `links.idl` with the metadata, once per strategy
// version, under the size cap in ./config, and kept with the version for the `CanaryRun` to post in
// the snapshot. terminal-api only fetches and keeps it; Canary's binary checks it against the program.
import { asc, eq } from "drizzle-orm";
import { createDb, metadataSnapshots, programVersions, strategies, strategyIdls, type Db } from "terminal-db";
import { createTestDatabase } from "terminal-db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { STRATEGY_IDL } from "../src/config";
import { fetchStrategiesMetadata } from "../src/metadata";
import type { FetchLike } from "../src/metadataFetch";
import { keepStrategyIdl, readStrategyIdl } from "../src/strategyIdl";

const PROGRAM = "J4sA9oSJKgJukRid3ZzuYppHtUT8gu1psW57J9xonW9t";
const URI = "https://example.org/tax-amm.json";
const IDL_URL = "https://example.org/tax_amm.json";
const IDL = JSON.stringify({ address: PROGRAM, metadata: { name: "tax_amm", version: "0.1.0", spec: "0.1.0" }, instructions: [{ name: "set_taxes", discriminator: [1, 2, 3, 4, 5, 6, 7, 8], accounts: [], args: [] }] });
const metadata = (idl?: string) => JSON.stringify({ schema: "pipeline-strategy-metadata/1", name: "Tax AMM", description: "A strategy.", ...(idl ? { links: { idl } } : {}) });

/** A fetch serving `documents` by URL as text/plain, as raw.githubusercontent.com serves JSON, and 404 for any other; every URL asked is kept. */
function serving(documents: Record<string, string>) {
  const asked: string[] = [];
  const fetch: FetchLike = async (url) => {
    asked.push(url);
    const body = documents[url];
    return body === undefined ? new Response("not found", { status: 404 }) : new Response(body, { headers: { "content-type": "text/plain; charset=utf-8" } });
  };
  return { fetch, asked };
}

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let client: { db: Db; close: () => Promise<void> };
beforeAll(async () => {
  database = await createTestDatabase();
  client = createDb(database.url);
});
beforeEach(async () => {
  await client.db.delete(strategyIdls);
  await client.db.delete(metadataSnapshots);
  await client.db.delete(programVersions);
  await client.db.delete(strategies);
  await client.db.insert(strategies).values({ program: PROGRAM, metadataUri: URI, registeredAt: new Date("2026-11-20T00:00:00Z") });
  await client.db.insert(programVersions).values({ program: PROGRAM, deploySlot: 100n, role: "strategy" });
});
afterAll(async () => {
  await client?.close();
  await database?.drop();
});

const v100 = { program: PROGRAM, deploySlot: 100n };
const rows = () => client.db.select().from(strategyIdls).where(eq(strategyIdls.program, PROGRAM)).orderBy(asc(strategyIdls.deploySlot));

describe("the IDL fetched with the metadata", () => {
  it("keeps the IDL its metadata links with the strategy's newest version, as the document was published", async () => {
    const { fetch, asked } = serving({ [URI]: metadata(IDL_URL), [IDL_URL]: IDL });
    await fetchStrategiesMetadata(client.db, [PROGRAM], { fetch, now: new Date("2026-12-08T10:00:00Z") });
    expect(asked).toEqual([URI, IDL_URL]);
    expect(await readStrategyIdl(client.db, v100)).toBe(IDL);
    expect(await rows()).toMatchObject([{ deploySlot: 100n, uri: IDL_URL, url: IDL_URL, status: "valid", reason: null, errors: [], fetchedAt: new Date("2026-12-08T10:00:00Z") }]);
  });

  it("fetches it once per strategy version: an hourly refetch keeps it, an upgrade fetches it again for the new version", async () => {
    const { fetch, asked } = serving({ [URI]: metadata(IDL_URL), [IDL_URL]: IDL });
    await fetchStrategiesMetadata(client.db, [PROGRAM], { fetch });
    await fetchStrategiesMetadata(client.db, [PROGRAM], { fetch });
    expect(asked.filter((u) => u === IDL_URL)).toHaveLength(1);
    await client.db.insert(programVersions).values({ program: PROGRAM, deploySlot: 200n, role: "strategy" });
    await fetchStrategiesMetadata(client.db, [PROGRAM], { fetch });
    expect(asked.filter((u) => u === IDL_URL)).toHaveLength(2);
    expect((await rows()).map((r) => [r.deploySlot, r.status])).toEqual([
      [100n, "valid"],
      [200n, "valid"],
    ]);
  });

  it("fetches a version's IDL again when the metadata links another", async () => {
    const other = "https://example.org/tax_amm_v2.json";
    await fetchStrategiesMetadata(client.db, [PROGRAM], serving({ [URI]: metadata(IDL_URL), [IDL_URL]: IDL }));
    await fetchStrategiesMetadata(client.db, [PROGRAM], serving({ [URI]: metadata(other), [other]: IDL.replace("set_taxes", "set_fees") }));
    expect(await readStrategyIdl(client.db, v100)).toContain("set_fees");
  });

  it("fetches nothing more for metadata that links no IDL, so the version has none", async () => {
    const { fetch, asked } = serving({ [URI]: metadata() });
    await fetchStrategiesMetadata(client.db, [PROGRAM], { fetch });
    expect(asked).toEqual([URI]);
    expect(await readStrategyIdl(client.db, v100)).toBeNull();
  });

  it("records an IDL that cannot be fetched, is not JSON or passes the size cap, keeps no IDL for it, and tries again at the next fetch", async () => {
    const tooLarge = JSON.stringify({ address: PROGRAM, padding: "x".repeat(STRATEGY_IDL.maxBytes) });
    const cases: [string | undefined, string, string][] = [
      [undefined, "unreachable", "http-status"],
      ["{ not json", "invalid", "not-json"],
      ["[1, 2]", "invalid", "not-an-object"],
      [tooLarge, "unreachable", "too-large"],
    ];
    for (const [body, status, reason] of cases) {
      await client.db.delete(strategyIdls);
      const { fetch, asked } = serving({ [URI]: metadata(IDL_URL), ...(body === undefined ? {} : { [IDL_URL]: body }) });
      await fetchStrategiesMetadata(client.db, [PROGRAM], { fetch });
      expect(await rows()).toMatchObject([{ status, reason, idl: null }]);
      expect(await readStrategyIdl(client.db, v100)).toBeNull();
      await fetchStrategiesMetadata(client.db, [PROGRAM], { fetch });
      expect(asked.filter((u) => u === IDL_URL)).toHaveLength(2);
    }
  });

  it("records a link that is not https:, as the metadata fetcher does for its own URI, fetching nothing", async () => {
    const { fetch, asked } = serving({ [URI]: metadata("ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi/tax_amm.json") });
    await fetchStrategiesMetadata(client.db, [PROGRAM], { fetch });
    expect(asked).toEqual([URI]);
    expect(await rows()).toMatchObject([{ status: "unreachable", reason: "unsupported-uri", idl: null }]);
  });
});

describe("keepStrategyIdl", () => {
  it("fetches the IDL of a version recorded after the metadata was fetched, from the metadata Aviary holds, so a run on a new version need not wait for the hourly fetch", async () => {
    await fetchStrategiesMetadata(client.db, [PROGRAM], serving({ [URI]: metadata(IDL_URL), [IDL_URL]: IDL }));
    await client.db.insert(programVersions).values({ program: PROGRAM, deploySlot: 200n, role: "strategy" });
    const { fetch, asked } = serving({ [IDL_URL]: IDL });
    expect(await keepStrategyIdl(client.db, { program: PROGRAM, deploySlot: 200n }, { fetch })).toBe(IDL);
    expect(asked).toEqual([IDL_URL]);
    expect(await keepStrategyIdl(client.db, { program: PROGRAM, deploySlot: 200n }, { fetch })).toBe(IDL);
    expect(asked).toEqual([IDL_URL]);
  });
});
