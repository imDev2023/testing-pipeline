// A Pipeline UBC launch that graduates while its page is open (#274; docs/spec/pipescope-launches.md),
// on devnet: demo/ubc-launch.ts launches a new token on UBC with a small threshold and buys a share of it;
// once Aviary's indexer has read the curve, its page shows it on its curve, in the head and the Launch
// tab, as the curve's account holds it. Then, with the page left open and never reloaded, the script buys
// the rest of the threshold and graduates the curve into Pipeline's example pool; the page moves to
// "Graduated" and links the market it graduated into, which the curve's account names. Each state is shot
// at 1440 and 390 px in both themes.
//
// It sends real devnet transactions, so its project exists only when asked for (`pnpm --filter
// terminal-e2e launch:devnet`, E2E_LAUNCH_DEVNET), never in CI. Every signature is written to
// test-results/launch-devnet.json for the pull request.
import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { marketPda } from "@pipeline-sol/sdk";
import { address, createSolanaRpc, getAddressDecoder, getBase64Encoder } from "@solana/kit";
import { MarketLaunch } from "terminal-api/contract";
import { buy, complete, createLaunch, demoKey, EXAMPLE_POOL, graduate } from "../demo/ubc-launch.ts";
import { screenshot } from "./screenshot";
import { API } from "./target";
import { openTab } from "./marketTabs";

const rpc = () => createSolanaRpc(process.env.RPC_URL ?? "");
const SHOTS = [
  { width: 1440, height: 900, theme: "light" },
  { width: 1440, height: 900, theme: "dark" },
  { width: 390, height: 844, theme: "light" },
  { width: 390, height: 844, theme: "dark" },
] as const;

const record: Record<string, unknown> = {};
const save = () => {
  mkdirSync(`${import.meta.dirname}/../test-results`, { recursive: true });
  writeFileSync(`${import.meta.dirname}/../test-results/launch-devnet.json`, `${JSON.stringify(record, null, 2)}\n`);
};

const panel = (page: Page) => page.getByRole("region", { name: "Launch", exact: true });

/** The curve's own status, raise and threshold, at their offsets in UBC 1.2's `Curve` (pipeline-ubc 1b566a5), unchanged in 1.3 and 1.4. */
async function curveOnChain(curve: string) {
  const account = (await rpc().getAccountInfo(address(curve), { encoding: "base64", commitment: "confirmed" }).send()).value!;
  const data = new Uint8Array(getBase64Encoder().encode(account.data[0]));
  const view = new DataView(data.buffer);
  const after = 538 + view.getUint32(534, true);
  return { status: data[8]!, threshold: view.getBigUint64(298, true), raised: view.getBigUint64(314, true), graduatedState: getAddressDecoder().decode(data.subarray(after + 130, after + 162)) };
}

/** Aviary's launch read, once the indexer has read the curve at least as far as `until` says. */
async function launchWhen(market: string, until: (read: MarketLaunch) => boolean, ms: number): Promise<MarketLaunch> {
  const deadline = Date.now() + ms;
  for (;;) {
    const answer = await fetch(`${API}/v1/markets/${market}/launch`);
    if (answer.ok) {
      const read = MarketLaunch.parse(await answer.json());
      if (until(read)) return read;
    }
    if (Date.now() > deadline) throw new Error(`Aviary did not read ${market}'s launch in time`);
    // The minute's reconciliation, as the cron would fire it, so a new market is indexed without waiting for the minute.
    await fetch(`${API}/__scheduled?cron=${encodeURIComponent("* * * * *")}`).catch(() => undefined);
    await new Promise((done) => setTimeout(done, 3_000));
  }
}

async function shots(page: Page, name: string) {
  for (const shot of SHOTS) {
    await page.setViewportSize({ width: shot.width, height: shot.height });
    await page.emulateMedia({ colorScheme: shot.theme });
    await panel(page).scrollIntoViewIfNeeded();
    await screenshot(page, test.info(), `${name}-${shot.width}-${shot.theme}`);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: "light" });
}

test("a UBC launch that graduates while its page is open moves to graduated and links its new market, with no reload", async ({ page }) => {
  test.setTimeout(10 * 60_000);
  const signer = await demoKey();
  const made = await createLaunch(rpc(), signer, { thresholdLamports: 30_000_000n, deadlineSeconds: 0n, symbol: "AVLIVE" });
  record.launch = made;
  record.firstBuy = await buy(rpc(), signer, made.market, 10_000_000n);
  save();

  // On its curve, as its account holds it.
  const onCurve = await launchWhen(made.market, (r) => r.launch !== null && BigInt(r.launch.raised) > 0n, 5 * 60_000);
  const chain = await curveOnChain(made.curve);
  expect(onCurve.launch).toMatchObject({ stage: "on-curve", status: "on-curve", raised: String(chain.raised), target: String(chain.threshold) });
  await page.goto(`/markets/${made.market}#launch`);
  await openTab(page, "Launch");
  await expect(panel(page).getByText(/^On its curve Once the curve has raised its threshold/)).toBeVisible();
  const share = Math.floor(Number((chain.raised * 1000n) / chain.threshold)) / 10;
  await expect(page.getByRole("button", { name: `${share.toFixed(1)}%` })).toBeVisible();
  await expect(panel(page).getByRole("progressbar")).toHaveAttribute("aria-valuenow", String(Math.floor(share)));
  await shots(page, "launch-on-curve");

  // The page stays open: a mark on its window shows it was never reloaded.
  await page.evaluate(() => ((window as unknown as { launchMark: string }).launchMark = "still the same page"));
  record.completingBuy = await complete(rpc(), signer, made.market);
  const graduated = await graduate(rpc(), signer, made.market);
  record.graduation = graduated;
  save();
  // Graduated, into the market the curve's account names: the router's address for the example pool's new market state.
  const after = await curveOnChain(made.curve);
  expect(after.status).toBe(3);
  expect(await marketPda(EXAMPLE_POOL, after.graduatedState)).toBe(graduated.graduatedMarket);

  await expect(panel(page).getByText(/^Graduated This launch graduated/)).toBeVisible({ timeout: 3 * 60_000 });
  const link = panel(page).getByRole("link", { name: `market ${graduated.graduatedMarket.slice(0, 4)}...${graduated.graduatedMarket.slice(-4)}` });
  await expect(link).toHaveAttribute("href", `/markets/${graduated.graduatedMarket}`);
  await expect(page.getByRole("button", { name: "Graduated", exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { launchMark?: string }).launchMark)).toBe("still the same page");
  await shots(page, "launch-graduated");

  // The link leads to the market it graduated into.
  await link.click();
  await expect(page).toHaveURL(new RegExp(`/markets/${graduated.graduatedMarket}$`));
  await expect(page.getByRole("link", { name: "Explorer" }).first()).toBeVisible({ timeout: 60_000 });
});
