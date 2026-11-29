// The newcomer test's browser (#233): a visible Chromium with one tab open on the URL given, holding
// the Playwright test wallet ("Aviary Test Wallet") already pointed at devnet and able to sign, so a
// fresh session or person can follow the guide and make a real devnet trade without installing a
// wallet extension. A fresh session drives the tab with `agent-browser connect <port>`.
//
//   RPC_URL=<devnet rpc> node demo/newcomer-browser.ts <url> [--port 9333] [--signer sender|project]
//
// The wallet signs with the test sender's key (~/.config/testing-pipeline/devnet/e2e-sender.json) by
// default, or the project's devnet wallet with `--signer project`, and sends to RPC_URL; it signs only
// what the page asks it to, as a real wallet would after its own prompt. It prints each signature it
// sends, with its explorer link, and exits when the window is closed, closing the window itself when it is
// stopped (Ctrl-C or SIGTERM).
//
// Two things a tester meets here that a real newcomer never would (#245's second newcomer test; #250):
// - The test wallet shows no prompt: it signs at once what the page asks, so the guide's "approve it in
//   your wallet" never happens. Tell the tester so before the test, or it reads as the site signing alone.
// - The test sender is shared: it already holds a history of other sessions' trades, and parallel
//   sessions sign with it and top it up mid-test, so its balance can rise after a buy. Check its latest
//   signatures before a test, or run with `--signer project`, and read balances with that in mind.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { getBase58Decoder, getBase64Encoder } from "@solana/kit";
import { installTestWallet, projectWalletSigner, testSenderSigner } from "../src/wallet.ts";

const args = process.argv.slice(2);
const url = args.find((a) => !a.startsWith("--") && !/^\d+$/.test(a) && a !== "sender" && a !== "project");
if (!url) throw new Error("Usage: node demo/newcomer-browser.ts <url> [--port 9333] [--signer sender|project]");
const option = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? undefined : args[i + 1];
};
const port = Number(option("port") ?? 9333);
if (!process.env.RPC_URL) throw new Error("RPC_URL is not set: the wallet sends what it signs to devnet through it.");

const signerName = option("signer") ?? "sender";
if (signerName !== "sender" && signerName !== "project") throw new Error(`--signer is sender or project, not ${signerName}: the test trader only ever reads (PIPESCOPE-209)`);
const signer = signerName === "project" ? await projectWalletSigner() : await testSenderSigner();
// One persistent context, which is the browser's default one, holding the wallet: a page opened in it
// later, by the reader or over CDP, has the wallet too.
const profile = mkdtempSync(join(tmpdir(), "aviary-newcomer-"));
const context = await chromium.launchPersistentContext(profile, { headless: false, viewport: { width: 1280, height: 900 }, args: [`--remote-debugging-port=${port}`] });
const wallet = await installTestWallet(context, signer);
const page = context.pages()[0] ?? (await context.newPage());
await page.goto(url);
console.log(`Chromium is open on ${url} with the Aviary Test Wallet holding ${signer.address}; drive it with: agent-browser connect ${port}`);

// The wallet hands the page each signature in base64; an explorer takes base58.
const base58 = (b64: string) => getBase58Decoder().decode(getBase64Encoder().encode(b64));
let reported = 0;
const report = () => {
  for (const signature of wallet.sent.slice(reported)) console.log(`sent ${base58(signature)}: https://explorer.solana.com/tx/${base58(signature)}?cluster=devnet`);
  reported = wallet.sent.length;
};
const reporting = setInterval(report, 1_000);
// Stopped from outside (Ctrl-C, or a session ending its background task), it closes its browser first, so no Chromium is left behind.
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => void context.close());
await new Promise<void>((resolve) => context.on("close", () => resolve()));
clearInterval(reporting);
report();
process.exit(0);
