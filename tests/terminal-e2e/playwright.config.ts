// Adapted from Top-pad b833a7b, tests/ui/playwright.config.ts; owned here since.
// Aviary end to end (`pnpm --filter terminal-e2e e2e`), on the local run: `terminal-api` in
// `wrangler dev` against the Docker Postgres, and `terminal-web` built through OpenNext and run in
// `wrangler dev`, so the pages are the build that deploys (PIPESCOPE-96).
//
// Where the API's RPC goes, by E2E_RPC:
// - `devnet` (the default outside CI): RPC_URL from the project's .env, live devnet.
// - `fixtures` (the default in CI): recorded devnet answers from fixtures/devnet-rpc.json, and the
//   strategies' metadata documents from fixtures/metadata.json, no network.
// - `record`: live devnet and the web through the fixture server, which records every answer it passes on.
// - `local`: a local validator running devnet's router (E2E_LOCAL_RPC), for the hooked-mints demo run
//   (`pnpm --filter terminal-e2e hooked:local`, #122), whose one project buys and sells hooked mints
//   through the trade box (src/trade-hooked.spec.ts); docs/toolchain.md, "Aviary's hooked-mints demo".
//
// Before the tests, src/global-setup.ts fires the cron and waits for the indexer's first run.
//
// `pnpm --filter terminal-e2e swaps:devnet` adds real swaps through the trade box (E2E_SWAPS), and
// `wallet:devnet` the wallet page's devnet demo (E2E_WALLET_DEVNET), `lending:devnet` the lending
// AMM's devnet run (E2E_LENDING_DEVNET, #88), `tax:devnet` the tax AMM's launch form and tax
// panel on devnet (E2E_TAX_DEVNET, #75), and `containment:devnet` the containment panel and its Unlock
// button on devnet (E2E_CONTAINMENT_DEVNET, #76), and `cost:devnet` a buy whose cost the trade box,
// Trades and the wallet page agree on (E2E_COST_DEVNET, #243), and `staking:devnet` stakes, claims and
// unstakes on the buy wall's staking demo market (E2E_STAKING_DEVNET, #327).
//
// Every page test runs at 1440, 390 and 360 px wide in the light and the dark theme, and at 1280 px
// in the light theme (#232: the width between the market page's two layouts, where a newcomer found
// its tables wrapping), and saves a screenshot of each page to screenshots/<width>-<theme>/; the market
// page's own look (src/market-look.spec.ts, #289) and the text as the fonts arrive (src/font-arrival.spec.ts,
// #424) run at the same widths and themes.
import { defineConfig, devices, type PlaywrightTestOptions, type Project } from "@playwright/test";
import { API, API_PORT, LOCAL_RPC, RPC_MODE, WAIT_SCALE, WEB, WEB_PORT } from "./src/target";
import { TEST_KEEPER_WALLET } from "./src/keeper";
import { METADATA_PATH, RPC_PORT } from "./src/rpc";
import { TEST_TELEGRAM } from "./src/telegram";
import { apiLogPath, apiStateDir } from "./src/apiLog";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { devRegistryPath } from "terminal-api/dev-registry";

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) throw new Error("DATABASE_URL is not set: it names the Docker Postgres (docs/toolchain.md, \"Aviary's local run\").");
// The API's Durable Objects and caches keep their state under a folder of this database's own, so a
// fresh database starts them fresh too: the indexer's live socket counts its hours a UTC day there
// (PIPESCOPE-169), and a day of local runs sharing one folder used up its four (#232).
const API_STATE = apiStateDir(DATABASE_URL);
const rpcUrl = RPC_MODE === "devnet" ? process.env.RPC_URL : RPC_MODE === "local" ? LOCAL_RPC : `http://127.0.0.1:${RPC_PORT}`;
const LOCAL = RPC_MODE === "local";
// The web app's server reads reach the API over a service binding, through the dev registry of the
// API's port (terminal-api's scripts/devRegistry.ts, #269): a Worker already up is reused only when
// it registered there, since one started any other way would leave every page's server reads failing.
const registered = (worker: "terminal-api" | "terminal-web") => existsSync(join(devRegistryPath(API_PORT), worker));
if (!rpcUrl) throw new Error("RPC_URL is not set: run with the project's .env loaded, or set E2E_RPC=fixtures.");
if (RPC_MODE === "record" && !process.env.RPC_URL) throw new Error("E2E_RPC=record needs RPC_URL: run with the project's .env loaded.");

// E2E_SWAPS adds the project that sends real swaps on devnet, with the test sender's key.
const SWAPS = Boolean(process.env.E2E_SWAPS);
if (SWAPS && RPC_MODE !== "devnet") throw new Error("E2E_SWAPS sends real devnet swaps: run it with E2E_RPC=devnet.");
// E2E_WALLET_DEVNET adds the wallet page's devnet project (#122), which unwraps the project wallet's wrapped SOL.
const WALLET_DEVNET = Boolean(process.env.E2E_WALLET_DEVNET);
if (WALLET_DEVNET && RPC_MODE !== "devnet") throw new Error("E2E_WALLET_DEVNET sends a real devnet transaction: run it with E2E_RPC=devnet.");
// E2E_LENDING_DEVNET adds the lending AMM's devnet project (#88), which creates and works a market and moves our devnet Kamino reserve.
const LENDING_DEVNET = Boolean(process.env.E2E_LENDING_DEVNET);
if (LENDING_DEVNET && RPC_MODE !== "devnet") throw new Error("E2E_LENDING_DEVNET sends real devnet transactions: run it with E2E_RPC=devnet.");
// E2E_TAX_DEVNET adds the tax AMM's devnet demo (#75): a tax market launched, traded, paid out and changed from Aviary's pages.
const TAX_DEVNET = Boolean(process.env.E2E_TAX_DEVNET);
if (TAX_DEVNET && RPC_MODE !== "devnet") throw new Error("E2E_TAX_DEVNET sends real devnet transactions: run it with E2E_RPC=devnet.");
// E2E_COUNTERFLOW_DEVNET adds Counterflow's devnet run (#235): its four guide markets' figures against an independent reading, a Short, a Close and a fixed-output Short through the trade box, and its refusals.
const COUNTERFLOW_DEVNET = Boolean(process.env.E2E_COUNTERFLOW_DEVNET);
if (COUNTERFLOW_DEVNET && RPC_MODE !== "devnet") throw new Error("E2E_COUNTERFLOW_DEVNET sends real devnet transactions: run it with E2E_RPC=devnet.");
// E2E_CONTAINMENT_DEVNET adds the containment hook's devnet demo (#76): two contained tokens traded and unlocked from Aviary's pages.
const CONTAINMENT_DEVNET = Boolean(process.env.E2E_CONTAINMENT_DEVNET);
// E2E_BUY_WALL_HOME_DEVNET adds the buy wall home markets' devnet demo (#376): a token contained from the buy wall create form, traded to its goal, unlocked and staked from Aviary's pages.
const BUY_WALL_HOME_DEVNET = Boolean(process.env.E2E_BUY_WALL_HOME_DEVNET);
if (BUY_WALL_HOME_DEVNET && RPC_MODE !== "devnet") throw new Error("E2E_BUY_WALL_HOME_DEVNET sends real devnet transactions: run it with E2E_RPC=devnet.");
// E2E_COST_DEVNET adds the devnet check that the trade box, Trades and the wallet page agree on what a buy cost (#243).
const COST_DEVNET = Boolean(process.env.E2E_COST_DEVNET);
if (COST_DEVNET && RPC_MODE !== "devnet") throw new Error("E2E_COST_DEVNET sends a real devnet swap: run it with E2E_RPC=devnet.");
// E2E_STAKING_DEVNET adds the buy wall's staking devnet run (#327): stake, claim and unstake on devnet's staking demo market through Actions.
const STAKING_DEVNET = Boolean(process.env.E2E_STAKING_DEVNET);
if (STAKING_DEVNET && RPC_MODE !== "devnet") throw new Error("E2E_STAKING_DEVNET sends real devnet transactions: run it with E2E_RPC=devnet.");
// E2E_GUIDE_SCREENSHOTS adds the project that takes the how-to guide's screenshots into the web app (#233), on the recorded fixtures.
const GUIDE_SCREENSHOTS = Boolean(process.env.E2E_GUIDE_SCREENSHOTS);
if (GUIDE_SCREENSHOTS && RPC_MODE !== "fixtures") throw new Error("E2E_GUIDE_SCREENSHOTS takes the guide's screenshots from the recorded fixtures: run it with E2E_RPC=fixtures.");
// E2E_LAUNCH_DEVNET adds the launch progress devnet run (#274): a Pipeline UBC launch that graduates while its page is open.
const LAUNCH_DEVNET = Boolean(process.env.E2E_LAUNCH_DEVNET);
if (LAUNCH_DEVNET && RPC_MODE !== "devnet") throw new Error("E2E_LAUNCH_DEVNET sends real devnet transactions: run it with E2E_RPC=devnet.");
if (CONTAINMENT_DEVNET && RPC_MODE !== "devnet") throw new Error("E2E_CONTAINMENT_DEVNET sends real devnet transactions: run it with E2E_RPC=devnet.");

const WIDTHS = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
  { width: 360, height: 780 },
];
const THEMES = ["light", "dark"] as const;
/** Telegram's in-app browsers as their user agents name them, for the phone's chooser (#130). */
const PHONE_AGENTS = {
  ios: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Telegram-iOS/11.4",
  android: "Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 Telegram-Android/11.4.2",
};

/**
 * The suite's projects. Each reads the API as a reader of its own, under a client address of its own
 * (`cf-connecting-ip`, which the API's per-IP limits key on, PIPESCOPE-90), so one project's reads
 * never spend another's 300 a minute: the suite is many readers on one machine, and how fast a
 * runner gets through the pages must not decide whether a later project is refused. Within a project,
 * the local suite's tests each read under an address of their own too (src/reader.ts), since the pages'
 * server reads count against their reader (#269). The API spec's own limit tests name an address of
 * their own on each request.
 */
const PROJECTS: Project<PlaywrightTestOptions>[] = [
  ...WIDTHS.flatMap((viewport) =>
    THEMES.map((colorScheme) => ({
      name: `${viewport.width}-${colorScheme}`,
      testMatch: /(pages|cards|market-look|font-arrival)\.spec\.ts/,
      use: { viewport, colorScheme, isMobile: false },
    })),
  ),
  { name: "1280-light", testMatch: /(pages|cards|market-look|font-arrival)\.spec\.ts/, use: { viewport: { width: 1280, height: 800 }, colorScheme: "light" as const, isMobile: false } },
  { name: "1280-dark", testMatch: /(pages|cards|market-look|font-arrival)\.spec\.ts/, use: { viewport: { width: 1280, height: 800 }, colorScheme: "dark" as const, isMobile: false } },
  // Every page's loading and failure states (#232), at desktop and phone width in both themes.
  ...WIDTHS.slice(0, 2).flatMap((viewport) =>
    THEMES.map((colorScheme) => ({
      name: `states-${viewport.width}-${colorScheme}`,
      // Anchored, so the market page's own look (src/market-look.spec.ts) runs only in the width projects.
      testMatch: /(^|\/)look\.spec\.ts$/,
      use: { viewport, colorScheme, isMobile: false },
    })),
  ),
  { name: "behaviour", testMatch: /behaviour\.spec\.ts/, use: { viewport: WIDTHS[0], colorScheme: "light" as const } },
  // The welcome on the home page and the how-to guide (#233).
  { name: "guide", testMatch: /guide\.spec\.ts/, use: { viewport: WIDTHS[0], colorScheme: "light" as const } },
  // Search and token names and images (#120).
  { name: "search", testMatch: /search\.spec\.ts/, use: { viewport: WIDTHS[0], colorScheme: "light" as const } },
  // Live updates: swaps landed on devnet, or announced on the fixture socket (src/live.ts).
  { name: "live", testMatch: /live\.spec\.ts/, use: { viewport: WIDTHS[0], colorScheme: "light" as const } },
  { name: "api", testMatch: /api\.spec\.ts/ },
  // Arriving from Telegram on a computer (#130): trade links, and the Telegram links the test handles turn on (src/arriving.spec.ts).
  { name: "arriving", testMatch: /arriving\.spec\.ts/, use: { viewport: WIDTHS[0], colorScheme: "light" as const } },
  // On a phone with no wallet (#130): the chooser of the wallets' browse links, in phone emulation as
  // iOS's Telegram browser at 390 px and Android's at 360 px, in both themes (src/phone.spec.ts).
  ...THEMES.flatMap((colorScheme) => [
    { name: `phone-390-${colorScheme}`, testMatch: /phone\.spec\.ts/, use: { viewport: WIDTHS[1], colorScheme, isMobile: true, hasTouch: true, userAgent: PHONE_AGENTS.ios } },
    { name: `phone-360-${colorScheme}`, testMatch: /phone\.spec\.ts/, use: { viewport: WIDTHS[2], colorScheme, isMobile: true, hasTouch: true, userAgent: PHONE_AGENTS.android } },
  ]),
  // The trade box with the Playwright test wallet: quotes, reviews and refusals, never sending (src/trade.spec.ts).
  { name: "trade", testMatch: /trade\.spec\.ts/, use: { viewport: WIDTHS[0], colorScheme: "light" as const } },
  // Canary's devnet criterion (src/canary-devnet.spec.ts), on a devnet run after Canary's sweep: never on CI's fixtures.
  ...(RPC_MODE === "devnet" ? [{ name: "canary-devnet", testMatch: /canary-devnet\.spec\.ts/, use: { viewport: WIDTHS[0], colorScheme: "light" as const } }] : []),
  // Real swaps on devnet through the trade box (src/trade-devnet.spec.ts): only when asked for, never in CI.
  // The wallet page with the Playwright test wallet: holdings, swaps and the unwrap reviewed, never sending (src/wallet.spec.ts, #122).
  { name: "wallet", testMatch: /wallet\.spec\.ts/, use: { viewport: WIDTHS[0], colorScheme: "light" as const } },
  ...(SWAPS ? [{ name: "swaps", testMatch: /trade-devnet\.spec\.ts/, use: { viewport: WIDTHS[0], colorScheme: "light" as const } }] : []),
  // The project wallet's swaps against the hosted API and its wrapped SOL unwrapped on devnet (src/wallet-devnet.spec.ts): only when asked for, never in CI.
  ...(WALLET_DEVNET ? [{ name: "wallet-devnet", testMatch: /wallet-devnet\.spec\.ts/, use: { viewport: WIDTHS[0], colorScheme: "light" as const } }] : []),
  ...(LENDING_DEVNET ? [{ name: "lending-devnet", testMatch: /lending-devnet\.spec\.ts/, use: { viewport: WIDTHS[0], colorScheme: "light" as const } }] : []),
  // The tax AMM launched, traded, paid out and changed through Aviary's pages on devnet (src/tax-devnet.spec.ts): only when asked for, never in CI.
  ...(TAX_DEVNET ? [{ name: "tax-devnet", testMatch: /tax-devnet\.spec\.ts/, use: { viewport: WIDTHS[0], colorScheme: "light" as const } }] : []),
  // Counterflow's markets shown and traded on devnet (src/counterflow-devnet.spec.ts): only when asked for, never in CI.
  ...(COUNTERFLOW_DEVNET ? [{ name: "counterflow-devnet", testMatch: /counterflow-devnet\.spec\.ts/, use: { viewport: WIDTHS[0], colorScheme: "light" as const } }] : []),
  // The how-to guide's screenshots, written into apps/terminal-web (src/guide-screenshots.spec.ts): only when asked for, never in CI.
  ...(GUIDE_SCREENSHOTS ? [{ name: "guide-screenshots", testMatch: /guide-screenshots\.spec\.ts/, use: { deviceScaleFactor: 2 } }] : []),
  // A buy of 0.01 SOL through the trade box, the same amount in the review, Trades and the wallet page (src/cost-devnet.spec.ts, #243): only when asked for, never in CI.
  ...(COST_DEVNET ? [{ name: "cost-devnet", testMatch: /cost-devnet\.spec\.ts/, use: { viewport: WIDTHS[0], colorScheme: "light" as const } }] : []),
  // Stake, claim and unstake through the buy wall's staking forms on devnet's staking demo market (src/staking-devnet.spec.ts, #327): only when asked for, never in CI.
  ...(STAKING_DEVNET ? [{ name: "staking-devnet", testMatch: /staking-devnet\.spec\.ts/, use: { viewport: WIDTHS[0], colorScheme: "light" as const } }] : []),
  // Two contained tokens traded and unlocked, by the goal and by the deadline, through Aviary's pages on devnet (src/containment-devnet.spec.ts): only when asked for, never in CI.
  ...(CONTAINMENT_DEVNET ? [{ name: "containment-devnet", testMatch: /containment-devnet\.spec\.ts/, use: { viewport: WIDTHS[0], colorScheme: "light" as const } }] : []),
  // A token contained from the buy wall create form, traded to its goal, unlocked and staked through Aviary's pages on devnet (src/buy-wall-home-devnet.spec.ts, #376): only when asked for, never in CI.
  ...(BUY_WALL_HOME_DEVNET ? [{ name: "buy-wall-home-devnet", testMatch: /buy-wall-home-devnet\.spec\.ts/, use: { viewport: WIDTHS[0], colorScheme: "light" as const } }] : []),
  // A Pipeline UBC launch graduating while its page is open (src/launch-devnet.spec.ts, #274): only when asked for, never in CI.
  ...(LAUNCH_DEVNET ? [{ name: "launch-devnet", testMatch: /launch-devnet\.spec\.ts/, use: { viewport: WIDTHS[0], colorScheme: "light" as const } }] : []),
];

/** A project with a client address of its own, in the range set aside for tests (198.18.0.0/15). */
const ownReader = (project: Project<PlaywrightTestOptions>, i: number): Project<PlaywrightTestOptions> => ({ ...project, use: { ...project.use, extraHTTPHeaders: { ...project.use?.extraHTTPHeaders, "cf-connecting-ip": `198.18.0.${i + 1}` } } });

export default defineConfig({
  testDir: "./src",
  // The indexer runs once the Workers are up, so the pages have devnet's markets to show; after the
  // tests, the run fails on any uncaught error in the API's log (src/apiLog.ts).
  globalSetup: "./src/global-setup.ts",
  globalTeardown: "./src/global-teardown.ts",
  // Longer on live devnet, where reads wait out the relay's pauses (src/target.ts, WAIT_SCALE).
  timeout: 60_000 * WAIT_SCALE,
  expect: { timeout: 15_000 * WAIT_SCALE },
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  reporter: [["list"]],
  outputDir: "./test-results",
  use: { baseURL: WEB, trace: "retain-on-failure", ...devices["Desktop Chrome"] },
  projects: LOCAL
    ? // A local demo run: the hooked mints, bought and sold through the trade box, and nothing else, since the pages' other tests read devnet's markets.
      [{ name: "hooked", testMatch: /trade-hooked\.spec\.ts/, use: { viewport: WIDTHS[0], colorScheme: "light" as const } }]
    : PROJECTS.map(ownReader),
  webServer: [
    // The fixture RPC, first, so the API can read it from its first request.
    ...(RPC_MODE === "devnet" || LOCAL
      ? []
      : [
          {
            command: RPC_MODE === "record" ? "node src/serve-rpc.ts --record" : "node src/serve-rpc.ts",
            url: `http://127.0.0.1:${RPC_PORT}/`,
            reuseExistingServer: false,
            timeout: 30_000,
          },
        ]),
    {
      // The keeper page's wallet is the tests' own, whose heartbeats they can sign (src/keeper.ts), and the
      // Telegram handles a test environment's (src/telegram.ts, #130), so the pages carry every Telegram link.
      // Off devnet, strategies' metadata documents are read through the fixture server too. Canary's
      // container is not built: the pages show real results the global setup stores for six markets
      // (src/canary.ts), and Canary's runs are checked by its own demos and devnet tests.
      command: `node scripts/dev.ts --var KEEPER_WALLET:${TEST_KEEPER_WALLET} --var TELEGRAM_BOT_HANDLE:${TEST_TELEGRAM.bot} --var TELEGRAM_CHANNEL_HANDLE:${TEST_TELEGRAM.channel}${RPC_MODE === "devnet" || LOCAL ? "" : ` --var TEST_METADATA_FIXTURES:http://127.0.0.1:${RPC_PORT}${METADATA_PATH}`} --enable-containers=false --persist-to ${API_STATE}`,
      cwd: "../../apps/terminal-api",
      env: { RPC_URL: rpcUrl, DATABASE_URL, TERMINAL_API_PORT: String(API_PORT), TERMINAL_API_LOG: apiLogPath(DATABASE_URL) },
      url: `${API}/health`,
      // A running local API reads whatever RPC it was started with, so only a devnet run may reuse one.
      reuseExistingServer: !process.env.CI && RPC_MODE === "devnet" && registered("terminal-api"),
      timeout: 120_000,
      // E2E_API_LOGS=1 keeps the API's own log in the run's output (the indexer's live socket opening, dropping and what it missed, #252).
      stdout: process.env.E2E_API_LOGS ? "pipe" : "ignore",
    },
    {
      // In the dev registry of its API's port, where the server reads' service binding finds this run's API (#269).
      command: `node scripts/with-api-registry.ts "pnpm exec opennextjs-cloudflare build && pnpm exec opennextjs-cloudflare preview --port ${WEB_PORT}"`,
      cwd: "../../apps/terminal-web",
      env: { NEXT_PUBLIC_API_URL: API },
      url: WEB,
      reuseExistingServer: !process.env.CI && registered("terminal-web"),
      timeout: 600_000,
      stdout: "ignore",
    },
  ],
});
