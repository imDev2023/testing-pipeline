// What a Sniper Tax Launch pool created now records (`GET /v1/sniper-tax/create`, #306): the protocol's
// share of its tax and its launch fee, read from the program's settings account, which its admin may
// change for new pools only. The create form's earnings calculator shows the share from here, so the
// page writes none (docs/spec/pipescope-screens.md, "What your settings earn").
import { address, createSolanaRpc, getProgramDerivedAddress, getUtf8Encoder } from "@solana/kit";
import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { SniperTaxCreate } from "../../contract";
import type { AppEnv } from "../../index";
import { SNIPER_TAX } from "./config";

/** The settings a pool created now records, from the settings account's bytes, or null when they are not the program's settings. */
export function readSniperConfig(owner: string, data: Uint8Array): { protocolTaxShareBps: number; launchFeeLamports: bigint } | null {
  const { discriminator, size, protocolTaxShareBps, launchFeeLamports } = SNIPER_TAX.config;
  if (owner !== SNIPER_TAX.program || data.length !== size || !discriminator.every((b, i) => data[i] === b)) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return { protocolTaxShareBps: view.getUint16(protocolTaxShareBps, true), launchFeeLamports: view.getBigUint64(launchFeeLamports, true) };
}

export function sniperTaxRoutes(app: Hono<AppEnv>) {
  app.get("/v1/sniper-tax/create", async (c) => {
    const [config] = await getProgramDerivedAddress({ programAddress: address(SNIPER_TAX.program), seeds: [getUtf8Encoder().encode(SNIPER_TAX.configSeed)] });
    const { value } = await createSolanaRpc(c.env.RPC_URL).getAccountInfo(config, { encoding: "base64", commitment: "confirmed" }).send();
    const read = value ? readSniperConfig(value.owner, new Uint8Array(Buffer.from(value.data[0], "base64"))) : null;
    if (!read) throw new HTTPException(502, { message: "Sniper Tax Launch's settings account could not be read, so what a new pool records is not known." });
    return c.json(SniperTaxCreate.parse({ program: SNIPER_TAX.program, config, protocol_tax_share_bps: read.protocolTaxShareBps, launch_fee_lamports: String(read.launchFeeLamports) }));
  });
}
