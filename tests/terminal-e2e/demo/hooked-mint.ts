// Makes a token for the buy wall create form's containment (#376) on devnet or a local validator: a
// Token-2022 mint hooked to the containment hook with its unlock PDA as the hook's authority, the whole
// supply held by the key given, which stays its mint authority, as the hook's launch script makes one
// (src/containedMints.ts). Prints the mint and the signature as JSON.
//
//   RPC_URL=http://127.0.0.1:8799 node demo/hooked-mint.ts [--key ~/.config/testing-pipeline/devnet/e2e-sender.json] [--supply 1000000] [--decimals 6]
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { parseArgs } from "node:util";
import { createKeyPairSignerFromBytes } from "@solana/kit";
import { hookedToken } from "../src/containedMints.ts";

const { values } = parseArgs({ options: { key: { type: "string" }, supply: { type: "string", default: "1000000" }, decimals: { type: "string", default: "6" } } });
const rpcUrl = process.env.RPC_URL;
if (!rpcUrl) throw new Error("RPC_URL names the cluster: the local relay to devnet, http://127.0.0.1:8799, or a local validator.");
const keyPath = values.key ?? `${homedir()}/.config/testing-pipeline/devnet/e2e-sender.json`;
const payer = await createKeyPairSignerFromBytes(new Uint8Array(JSON.parse(readFileSync(keyPath, "utf8")) as number[]));
const decimals = Number(values.decimals);
const made = await hookedToken(rpcUrl, payer, { decimals, supply: BigInt(values.supply!) * 10n ** BigInt(decimals) });
console.log(JSON.stringify({ ...made, mint_authority: payer.address, decimals }, null, 2));
