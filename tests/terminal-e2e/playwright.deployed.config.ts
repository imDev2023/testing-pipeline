// Every page built so far on Aviary's hosted devnet deployment (#192): `pnpm --filter terminal-e2e
// deployed`, after `pnpm terminal:deploy`. It starts no server and seeds nothing, since the pages
// read the deployment's own API and database (src/deployed.spec.ts); each page is checked at 1440,
// 1280, 390 and 360 px in the light and the dark theme, and its screenshot saved to
// screenshots/deployed-<width>-<theme>/, and the text of three pages watched as the fonts arrive
// (src/font-arrival.spec.ts, #424). Never in CI: it reads the live deployment.
import { defineConfig, devices } from "@playwright/test";
import { DEPLOYED_WEB } from "./src/deployedTarget";

const WIDTHS = [
  { width: 1440, height: 900 },
  // The width between the market page's two layouts (#232), where #295's credit and its header are checked too.
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
  { width: 360, height: 780 },
];
const THEMES = ["light", "dark"] as const;

// E2E_COST_DEVNET runs, instead of the page checks, #243's real devnet buy through the deployment's
// trade box (src/cost-devnet.spec.ts), with the test trader's key (`pnpm --filter terminal-e2e cost:deployed`).
const COST = Boolean(process.env.E2E_COST_DEVNET);
// E2E_STAKING_DEVNET runs, instead, #327's stake, claim and unstake through the deployment's staking forms
// on devnet's staking demo market (src/staking-devnet.spec.ts), with the test sender's key (`pnpm --filter terminal-e2e staking:deployed`).
const STAKING = Boolean(process.env.E2E_STAKING_DEVNET);

export default defineConfig({
  testDir: "./src",
  timeout: 90_000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  outputDir: "./test-results/deployed",
  use: { baseURL: DEPLOYED_WEB, trace: "retain-on-failure", ...devices["Desktop Chrome"] },
  projects: COST
    ? [{ name: "cost-deployed", testMatch: /cost-devnet\.spec\.ts/, timeout: 420_000, use: { viewport: WIDTHS[0], colorScheme: "light" as const } }]
    : STAKING
      ? [{ name: "staking-deployed", testMatch: /staking-devnet\.spec\.ts/, timeout: 600_000, use: { viewport: WIDTHS[0], colorScheme: "light" as const } }]
      : WIDTHS.flatMap((viewport) => THEMES.map((colorScheme) => ({ name: `deployed-${viewport.width}-${colorScheme}`, testMatch: /(deployed|font-arrival)\.spec\.ts/, use: { viewport, colorScheme, isMobile: false } }))),
});
