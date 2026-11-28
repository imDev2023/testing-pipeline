// The newcomer test's browser (#233): a visible Chromium with one tab open on the URL given, holding
// the Playwright test wallet ("Aviary Test Wallet") already pointed at devnet and able to sign, so a
// fresh session or person can follow the guide and make a real devnet trade without installing a
// wallet extension. A fresh session drives the tab with `agent-browser connect <port>`.
//
//   RPC_URL=<devnet rpc> node demo/newcomer-browser.ts <url> [--port 9333] [--signer trader|project]
//
// The wallet signs with the test trader's key (~/.config/testing-pipeline/devnet/e2e-trader.json) by
// default, or the project's devnet wallet with `--signer project`, and sends to RPC_URL; it signs only
// what the page asks it to, as a real wallet would after its own prompt. Stop it with Ctrl-C; the
// signatures it sent are printed as they go.
import { chromium } from "@playwright/test";
import { installTestWallet, projectWalletSigner, testTraderSigner } from "../src/wallet.ts";

const args = process.argv.slice(2);
const url = args.find((a) => !a.startsWith("--") && !/^\d+$/.test(a) && a !== "trader" && a !== "project");
if (!url) throw new Error("Usage: node demo/newcomer-browser.ts <url> [--port 9333] [--signer trader|project]");
const option = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? undefined : args[i + 1];
};
const port = Number(option("port") ?? 9333);
if (!process.env.RPC_URL) throw new Error("RPC_URL is not set: the wallet sends what it signs to devnet through it.");

const signer = option("signer") === "project" ? await projectWalletSigner() : await testTraderSigner();
const browser = await chromium.launch({ headless: false, args: [`--remote-debugging-port=${port}`] });
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await context.newPage();
const wallet = await installTestWallet(page, signer);
await page.goto(url);
console.log(`Chromium is open on ${url} with the Aviary Test Wallet holding ${signer.address}; drive it with: agent-browser connect ${port}`);

let reported = 0;
setInterval(() => {
  for (const signature of wallet.sent.slice(reported)) console.log(`sent ${signature}`);
  reported = wallet.sent.length;
}, 1_000);
await new Promise<void>((resolve) => browser.on("disconnected", () => resolve()));
