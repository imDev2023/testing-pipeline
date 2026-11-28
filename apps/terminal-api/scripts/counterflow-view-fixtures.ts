// Writes the web's Counterflow panel fixtures (#235): the API's answer for each of the four recorded
// devnet pools (test/fixtures/counterflow-pools.json), the rent pool's with a holding of 12,345 BEAR
// atoms, so the panel's tests draw exactly what the API serves.
//   pnpm exec tsx scripts/counterflow-view-fixtures.ts ../terminal-web/test/fixtures/counterflow-views.json
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { decodeMarket } from "@pipeline-sol/sdk";
import { address, getAddressEncoder } from "@solana/kit";
import { counterflowView } from "../src/products/counterflow/read.ts";

type Recorded = { slot: number; market: string; marketData: string; poolData: string; clock: string; mints: { decimals: number; mintAuthority?: string | null }[] };
const here = fileURLToPath(new URL(".", import.meta.url));
const recorded = JSON.parse(readFileSync(`${here}../test/fixtures/counterflow-pools.json`, "utf8")) as Record<string, Recorded>;
const bytes = (b64: string) => new Uint8Array(Buffer.from(b64, "base64"));
const mint = (decimals: number, authority: string | null | undefined) => {
  const data = new Uint8Array(82);
  if (authority) {
    data[0] = 1;
    data.set(getAddressEncoder().encode(address(authority)), 4);
  }
  data[44] = decimals;
  return data;
};
const views = Object.fromEntries(
  Object.entries(recorded).map(([name, r]) => {
    const holding = name === "rent" ? new Uint8Array(165) : null;
    if (holding) new DataView(holding.buffer).setBigUint64(64, 12_345n, true);
    const view = counterflowView(
      { market: address(r.market), router: decodeMarket(bytes(r.marketData))!, pool: bytes(r.poolData), clock: bytes(r.clock), mints: r.mints.map((m) => mint(m.decimals, m.mintAuthority)), holding, slot: r.slot },
      { integratorBps: name === "wsol" ? 50 : 0 },
    );
    return [name, view];
  }),
);
writeFileSync(process.argv[2]!, `${JSON.stringify(views, null, 2)}\n`);
