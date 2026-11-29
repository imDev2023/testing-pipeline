// Adapted from Top-pad b833a7b, tests/ui/src/wallet.ts (itself from Stoker at 43e196b); owned here since.
// The Playwright test wallet (PIPESCOPE-94): a Wallet Standard wallet registered in the page under test
// before any app code runs, so the page sees an ordinary installed Solana wallet. It exists only in
// this test suite and is injected by Playwright, so no build of the web app ever contains it (the
// production build is checked for it by apps/terminal-web/scripts/check-no-test-wallet.ts). The key stays in Node and signs through an
// exposed function, so a test decides per request whether the "user" approves or declines.
//
// Two devnet wallets, so one suite's transactions never change what another suite reads (#252):
// - the test trader, ~/.config/testing-pipeline/devnet/e2e-trader.json, is the wallet the tests that
//   never send read (the wallet page's holdings, swaps and unwrap offer, the trade box's reviews), on
//   devnet as on the recorded fixtures (CI), where the wallet holds its address and no key, so it
//   connects, quotes and reviews exactly as recorded, and can decline but never sign. No test signs
//   with it: only `pnpm --filter terminal-e2e wrap-sol` gives it wrapped SOL to read.
// - the test sender, ~/.config/testing-pipeline/devnet/e2e-sender.json, signs everything a test sends
//   on devnet or to a local validator (the trade box's real swaps, launches, forms, unlocks), read only
//   on those runs; a swap paying in SOL closes the wallet's wrapped-SOL account, so it must never be
//   the wallet another suite is reading at the time.
import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { expect, type BrowserContext, type Locator, type Page } from "@playwright/test";
import {
  createKeyPairSignerFromBytes,
  createSolanaRpc,
  getAddressEncoder,
  getBase58Encoder,
  getBase64Decoder,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getTransactionDecoder,
  partiallySignTransaction,
  type KeyPairSigner,
  type Transaction,
} from "@solana/kit";
import { SEND_RPC } from "./target.ts";

export const TEST_WALLET_NAME = "Aviary Test Wallet";
/** The test trader's address: ~/.config/testing-pipeline/devnet/e2e-trader.json's public key, the wallet the tests that never send read. */
export const TEST_TRADER = "E69PqdUigwXRBdCBR5LfkACb9f342QsRK8oRGGdtJnAW";
/** The test sender's address: ~/.config/testing-pipeline/devnet/e2e-sender.json's public key, which signs what the tests send. */
export const TEST_SENDER = "3xHu4EwoLQQZtFRic8TPyxQarZtQJpEQzFghvR5G8rGL";
const SENDER_KEY = `${homedir()}/.config/testing-pipeline/devnet/e2e-sender.json`;

/** The header's wallet button for a connected wallet: its address as the pages shorten it ("E69P...JnAW"). */
export const walletButtonName = (address: string) => new RegExp(`^${address.slice(0, 4)}\\.\\.\\.${address.slice(-4)}$`);

/** The test sender's signer, read only for runs that send (to devnet or a local validator). */
export async function testSenderSigner(): Promise<KeyPairSigner> {
  if (!existsSync(SENDER_KEY)) throw new Error(`the test sender's key is not at ${SENDER_KEY}: docs/toolchain.md, "Keys", says how it is made and funded`);
  const signer = await createKeyPairSignerFromBytes(new Uint8Array(JSON.parse(readFileSync(SENDER_KEY, "utf8")) as number[]));
  if (signer.address !== TEST_SENDER) throw new Error(`${SENDER_KEY} is not the test sender ${TEST_SENDER}`);
  return signer;
}

const ICON = `data:image/svg+xml;base64,${Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#13222c"/>` +
    `<path d="M9 12h14v10H9z" fill="none" stroke="#f9fbfb" stroke-width="2.5" stroke-linejoin="round"/><circle cx="19" cy="17" r="1.8" fill="#f9fbfb"/></svg>`,
).toString("base64")}`;

export type TestWallet = {
  /** Every transaction the wallet was asked to sign, in order, as the page handed it over. */
  requests: Transaction[];
  /** Each signature the wallet sent, base64. */
  sent: string[];
  /** The next signature request is declined, as a user pressing "Reject" in their wallet. */
  declineNext: () => void;
  /** The next transaction is sent without the RPC's preflight simulation, as some wallets send, so one that fails lands and is charged its fee (#235). */
  skipPreflightNext: () => void;
};

type InitArgs = { name: string; icon: string; address: string; publicKey: number[] };

/** Runs in the page before any app code: registers the wallet with whichever Wallet Standard app shows up. */
function register({ name, icon, address, publicKey }: InitArgs) {
  const chains = ["solana:devnet"] as const;
  const account = Object.freeze({ address, publicKey: new Uint8Array(publicKey), chains, features: ["solana:signAndSendTransaction"] as const, label: name });
  let accounts: (typeof account)[] = [];
  const listeners = new Set<(p: { accounts: typeof accounts }) => void>();
  const changed = () => listeners.forEach((l) => l({ accounts }));
  const toB64 = (bytes: Uint8Array) => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""));
  const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const signAndSend = (window as unknown as { __testWalletSignAndSend: (tx: string) => Promise<string> }).__testWalletSignAndSend;

  const wallet = {
    version: "1.0.0",
    name,
    icon,
    chains,
    get accounts() {
      return accounts;
    },
    features: {
      "standard:connect": {
        version: "1.0.0",
        connect: async () => {
          accounts = [account];
          changed();
          return { accounts };
        },
      },
      "standard:disconnect": {
        version: "1.0.0",
        disconnect: async () => {
          accounts = [];
          changed();
        },
      },
      "standard:events": {
        version: "1.0.0",
        on: (event: string, listener: (p: { accounts: typeof accounts }) => void) => {
          if (event !== "change") return () => undefined;
          listeners.add(listener);
          return () => void listeners.delete(listener);
        },
      },
      // As a wallet does, it signs the transaction and sends it through its own RPC, answering with the signature.
      "solana:signAndSendTransaction": {
        version: "1.0.0",
        supportedTransactionVersions: ["legacy", 0],
        signAndSendTransaction: async (...inputs: { transaction: Uint8Array }[]) => {
          const signatures: { signature: Uint8Array }[] = [];
          for (const { transaction } of inputs) signatures.push({ signature: fromB64(await signAndSend(toB64(transaction))) });
          return signatures;
        },
      },
    },
  };

  const give = (api: { register: (w: unknown) => unknown }) => api.register(wallet);
  window.addEventListener("wallet-standard:app-ready", (e) => give((e as CustomEvent).detail));
  window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: give }));
}

/**
 * Opens the wallet menu from a "Connect wallet" button and returns the test wallet's entry in it. A
 * click that lands before the page has hydrated does nothing, so it clicks again until the menu is open.
 */
export async function connectTestWallet(page: Page, button: Locator) {
  const item = page.getByRole("menuitem", { name: TEST_WALLET_NAME });
  await expect(async () => {
    if (!(await item.isVisible())) await button.click();
    await expect(item).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 30_000 });
  await item.click();
}

/** The project's devnet wallet, ~/.config/testing-pipeline/devnet/wallet.json, as a signer: the wallet page's devnet test unwraps its wrapped SOL (#122). */
export async function projectWalletSigner(): Promise<KeyPairSigner> {
  const file = `${homedir()}/.config/testing-pipeline/devnet/wallet.json`;
  if (!existsSync(file)) throw new Error(`the project's devnet wallet is not at ${file}`);
  return createKeyPairSignerFromBytes(new Uint8Array(JSON.parse(readFileSync(file, "utf8")) as number[]));
}

/**
 * Installs the wallet into a page, or into every page of a browser context (the newcomer test's
 * browser, demo/newcomer-browser.ts); call before the first navigation. It holds the signer's address,
 * never the test trader's; without a signer it holds the test trader's, or `holds`, and declines
 * every signature, as a wallet watching an address it has no key for. With `answers`, a signature
 * already on chain, it sends nothing and answers that signature, so a test on the recorded fixtures
 * can follow the page past "Sign in wallet" (#243); the API's answer for it is the test's to give.
 */
export async function installTestWallet(page: Page | BrowserContext, signer: KeyPairSigner | null, { holds: watched, answers }: { holds?: string; answers?: string } = {}): Promise<TestWallet> {
  // The test trader is the wallet the tests that never send read, so nothing a test sends may change it (#252).
  if (signer?.address === TEST_TRADER) throw new Error(`the test wallet never signs as the test trader ${TEST_TRADER}, which other suites read: sign with testSenderSigner()`);
  let decline = false;
  let skipPreflight = false;
  const wallet: TestWallet = { requests: [], sent: [], declineNext: () => void (decline = true), skipPreflightNext: () => void (skipPreflight = true) };
  const decodeTx = getTransactionDecoder();
  const rpc = signer ? createSolanaRpc(SEND_RPC) : null;
  await page.exposeFunction("__testWalletSignAndSend", async (b64: string) => {
    const tx = decodeTx.decode(getBase64Encoder().encode(b64));
    wallet.requests.push(tx);
    if (answers && !decline) {
      const signature = getBase64Decoder().decode(getBase58Encoder().encode(answers));
      wallet.sent.push(signature);
      return signature;
    }
    if (decline || !signer || !rpc) {
      decline = false;
      throw new Error("User rejected the request.");
    }
    const signed = await partiallySignTransaction([signer.keyPair], tx);
    const skip = skipPreflight;
    skipPreflight = false;
    await rpc.sendTransaction(getBase64EncodedWireTransaction(signed), { encoding: "base64", preflightCommitment: "confirmed", skipPreflight: skip }).send();
    const signature = getBase64Decoder().decode(signed.signatures[signer.address]!);
    wallet.sent.push(signature);
    return signature;
  });
  const holds = signer?.address ?? watched ?? TEST_TRADER;
  await page.addInitScript(register, { name: TEST_WALLET_NAME, icon: ICON, address: holds, publicKey: Array.from(getAddressEncoder().encode(holds as never)) } satisfies InitArgs);
  return wallet;
}
