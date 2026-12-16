// The how-to guide's screenshots (#233; PIPESCOPE-191): one of each step's page, in the light and the
// dark theme, taken from the hosted deployment or the local run on the recorded devnet fixtures (see SHOTS) and written into the web app as
// apps/terminal-web/public/guide/<step>-<theme>.webp, with their sizes in
// apps/terminal-web/src/content/guide-shots.ts, so the guide's images never move its page.
//
// Run it whenever a page the guide shows changes its look, after that change is deployed (`pnpm --filter terminal-e2e guide:screenshots`,
// E2E_GUIDE_SCREENSHOTS, never in CI), and it refuses to start while the hosted deployment is built from other code than this
// checkout's (src/guideTarget.ts, #402); it needs `cwebp` (Homebrew's `webp`). Each shot is a crop of the
// part of the page the step talks about, taken at twice the pixels so it stays sharp on a phone.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { CANARY_MARKETS } from "./canary";
import { FIRST_TRADE_MARKET, KEEPER_JOBS_MARKET } from "../../../apps/terminal-web/src/content/guide-markets";
import { DEPLOYED_API, DEPLOYED_WEB } from "./deployedTarget";
import { deployedCommit, pagesChangedSince } from "./guideTarget";
import { connectTestWallet, installTestWallet } from "./wallet";
import { openCosts, openTab } from "./marketTabs";

const WEB_APP = join(import.meta.dirname, "..", "..", "..", "apps", "terminal-web");
const OUT = join(WEB_APP, "public", "guide");
const SIZES = join(WEB_APP, "src", "content", "guide-shots.ts");
const WORK = join(import.meta.dirname, "..", "test-results", "guide-screenshots");
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
type Size = { width: number; height: number };

/** The tallest a crop may be, in CSS pixels, unless its shot says otherwise: a long list is cut, the rest of the page being the reader's to open. */
const MAX_HEIGHT = 560;

/** Each step's page and the part of it the step talks about, ready once that part has loaded. */
// Keyed by the step's id in apps/terminal-web/src/content/guide.ts, or its example's, whose unit test fails when either has no shot.
// Each is taken where it shows the step as a newcomer meets it: the hosted deployment (`deployed`) for
// the pages whose data matters, since its Canary runs on every market while the local run holds
// Canary's records for five; the local run (`local`) for the header, which must show this branch's
// links, for the due keeper jobs the recording holds, and for the test wallet's wallet page. `width`
// is the window's, chosen so the part is taken at about the width the guide draws it.
type Shot = {
  from: "deployed" | "local";
  path: string;
  width: number;
  /** The tallest the crop may be, MAX_HEIGHT unless named. */
  maxHeight?: number;
  /**
   * The rows or results the crop may end at, and the most it holds: it ends at the bottom of the last whole one that fits
   * under its tallest, so at an edge rather than through one, however tall live data makes them (#430's review).
   */
  until?: { rows: (part: Locator) => Locator; most: number };
  /** Room kept around a part that has no border of its own, so its words do not touch the picture's edge: wide at the sides, and narrow above and below, where the page's next words sit close. */
  pad?: { x: number; y: number };
  wallet?: boolean;
  part: (page: Page) => Promise<Locator>;
};
const SHOTS: Record<string, Shot> = {
  wallet: {
    from: "local",
    path: "/devnet",
    width: 720,
    part: async (page) => page.getByRole("banner"),
  },
  browse: {
    from: "deployed",
    path: "/",
    // The width the feed's table is designed at, so its Canary column keeps each phrase on a line or two.
    width: 1440,
    part: async (page) => {
      const markets = page.getByRole("region", { name: "Markets" });
      await expect(markets.getByRole("row").nth(6)).toBeVisible();
      await expect(markets.getByText(/% back$/).first()).toBeVisible();
      return markets.getByRole("table");
    },
    until: { rows: (table) => table.getByRole("row"), most: 5 },
  },
  // The market of the guide's first trade, where no check failed, with the checks that passed opened (#245).
  canary: {
    from: "deployed",
    path: `/markets/${FIRST_TRADE_MARKET}`,
    width: 1280,
    part: async (page) => {
      await openTab(page, "Canary's checks");
      const saw = page.getByRole("region", { name: "What Canary saw" });
      await expect(saw.getByText(/^Canary traded a private copy of this market on /)).toBeVisible();
      await expect(saw.locator('[data-outcome="fail"], [data-outcome="warn"]')).toHaveCount(0);
      await saw.getByText("The checks that passed, and what Canary only noted").click();
      await expect(saw.locator('[data-outcome="pass"]').nth(2)).toBeVisible();
      return saw;
    },
    until: { rows: (saw) => saw.locator("[data-check]"), most: 4 },
    pad: { x: 16, y: 6 },
  },
  // The step's example of a fail, from another market: the fail, open, as it sits first in What Canary saw.
  "canary-fail": {
    from: "deployed",
    path: `/markets/${CANARY_MARKETS.outside_builder}`,
    width: 1280,
    part: async (page) => {
      await openTab(page, "Canary's checks");
      const saw = page.getByRole("region", { name: "What Canary saw" });
      const fail = saw.locator("details[open]").first();
      await expect(fail.locator('[data-outcome="fail"]')).toBeVisible();
      return fail;
    },
    pad: { x: 16, y: 6 },
  },
  trade: {
    from: "deployed",
    path: `/markets/${FIRST_TRADE_MARKET}`,
    width: 1280,
    wallet: true,
    part: async (page) => {
      await connectTestWallet(page, page.getByRole("banner").getByRole("button", { name: "Connect wallet" }));
      const box = page.getByRole("region", { name: "Swap", exact: true });
      const typed = box.getByLabel("You pay, fees included");
      await typed.fill("0.1");
      await openCosts(page);
      await expect(page.getByRole("region", { name: "What this swap costs" }).getByText("Leaves your wallet")).toBeVisible();
      await expect(box.getByRole("button", { name: "Review swap" })).toBeEnabled();
      await typed.blur();
      return box;
    },
    maxHeight: 1000,
  },
  create: {
    from: "deployed",
    path: "/create",
    width: 1000,
    part: async (page) => {
      const choose = page.getByRole("region", { name: "Choose a strategy" });
      await expect(choose.getByRole("listitem").nth(4)).toBeVisible();
      return choose;
    },
    until: { rows: (choose) => choose.getByRole("listitem"), most: 5 },
  },
  keeper: {
    from: "local",
    // The Aviary Tax AMM's demo market, which the guide's keeper step links: each tax slot with its Pay out button.
    path: `/markets/${KEEPER_JOBS_MARKET}`,
    width: 1280,
    wallet: true,
    part: async (page) => {
      await connectTestWallet(page, page.getByRole("banner").getByRole("button", { name: "Connect wallet" }));
      await openTab(page, "Taxes");
      const owed = page.getByRole("region", { name: "Taxes" }).getByRole("region", { name: "Collected and owed" });
      await expect(owed.getByRole("button", { name: /^Pay out / }).first()).toBeVisible();
      return owed;
    },
    until: { rows: (owed) => owed.getByRole("list", { name: "Each slot's payout" }).getByRole("listitem"), most: 3 },
    maxHeight: 640,
    pad: { x: 16, y: 6 },
  },
  "wallet-page": {
    from: "local",
    path: "/wallet",
    width: 1000,
    wallet: true,
    part: async (page) => {
      await connectTestWallet(page, page.getByRole("main").getByRole("button", { name: "Connect wallet" }));
      const swaps = page.getByRole("region", { name: "Your swaps through Pipeline" });
      await expect(swaps.getByRole("table")).toBeVisible();
      return swaps;
    },
    until: { rows: (swaps) => swaps.getByRole("row"), most: 6 },
  },
};

test.describe.configure({ mode: "serial" });
// No stand-in client address (playwright.config.ts gives each project one for the local API's limits):
// Cloudflare refuses a request to the hosted deployment that names a reserved one (error 1000).
test.use({ extraHTTPHeaders: {} });

const sizes: Record<string, Partial<Record<Theme, Size>>> = {};
const STEPS = Object.keys(SHOTS);

// The shots from the hosted deployment show its pages, which must be this checkout's, or a retake keeps a line a deployed
// change already replaced, or shows one main does not hold (#402): deploy first, then take the shots.
test("the hosted deployment serves this checkout's pages", async ({ request }) => {
  // Each Worker's own /health: the web Worker is deployed after the API and apart from it.
  const tagOf = async (origin: string) => {
    const health = await request.get(`${origin}/health`);
    expect(health.ok(), `${origin}/health`).toBe(true);
    return ((await health.json()) as { version: { tag: string | null } | null }).version?.tag ?? null;
  };
  const tag = deployedCommit(await tagOf(DEPLOYED_API), await tagOf(DEPLOYED_WEB));
  expect(pagesChangedSince(tag), `what this checkout changes since the deployed ${tag}: deploy main first`).toEqual([]);
});

test("a fresh place for the shots", () => {
  rmSync(WORK, { recursive: true, force: true });
  mkdirSync(WORK, { recursive: true });
  mkdirSync(OUT, { recursive: true });
});

for (const id of STEPS) {
  const step = { id };
  for (const theme of THEMES) {
    test(`${step.id} in the ${theme} theme`, async ({ page }) => {
      const shot = SHOTS[step.id]!;
      await page.setViewportSize({ width: shot.width, height: 900 });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
      if (shot.wallet) await installTestWallet(page, null);
      await page.goto(shot.from === "deployed" ? `${DEPLOYED_WEB}${shot.path}` : shot.path);
      const part = await shot.part(page);
      await page.waitForLoadState("networkidle");
      await page.evaluate(() => document.fonts.ready);
      // No hover or focus left by the part's own clicks (the costs line's underline, #402): the pointer parked off the
      // page's controls, the focus dropped.
      await page.mouse.move(0, 0);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      // Measured at the top of the page, where a full-page capture draws it: a sticky part (the trade box) sits elsewhere once scrolled.
      await page.evaluate(() => window.scrollTo(0, 0));
      const pad = shot.pad ?? { x: 0, y: 0 };
      const tallest = shot.maxHeight ?? MAX_HEIGHT;
      /** The crop, from the part and its rows measured in one layout; rounded outwards, so a part on a fractional pixel keeps its whole border. */
      const measure = async () => {
        const at = await part.elementHandle();
        if (!at) throw new Error(`${step.id}: the part to take is not on the page`);
        const rows = shot.until ? await shot.until.rows(part).elementHandles() : [];
        const { box, bottoms } = await page.evaluate(
          ([el, rows, most]) => {
            const r = (el as Element).getBoundingClientRect();
            const drawn = rows.slice(0, most).map((row) => (row as Element).getBoundingClientRect()).filter((b) => b.height > 0);
            return { box: { x: r.x, y: r.y, width: r.width, height: r.height }, bottoms: drawn.map((b) => b.bottom) };
          },
          [at, rows, shot.until?.most ?? 0] as const,
        );
        const endOf = (bottom: number) => Math.ceil(bottom + pad.y);
        const [left, top] = [Math.floor(box.x - pad.x), Math.floor(box.y - pad.y)];
        let end = endOf(box.y + box.height);
        if (shot.until) {
          if (bottoms.length === 0) throw new Error(`${step.id}: none of the rows it ends at is on the page (until.rows)`);
          const fits = bottoms.map(endOf).filter((bottom) => bottom - top <= tallest);
          if (fits.length === 0) throw new Error(`${step.id}: not even its first row fits in ${tallest} px`);
          end = Math.max(...fits);
        }
        const right = Math.ceil(box.x + box.width + pad.x);
        return { x: left, y: top, width: right - left, height: Math.min(end - top, tallest) };
      };
      // A live page can move between measuring and the capture (a market arriving on the feed, a notice above the part):
      // the crop is measured again after the capture, and the shot taken again until both agree (#430's review).
      const png = join(WORK, `${step.id}-${theme}.png`);
      let clip = await measure();
      for (let tries = 1; ; tries++) {
        await page.screenshot({ path: png, clip, fullPage: true, animations: "disabled" });
        const after = await measure();
        if (JSON.stringify(after) === JSON.stringify(clip)) break;
        if (tries === 3) throw new Error(`${step.id}: the page kept moving while it was taken (${JSON.stringify(clip)}, then ${JSON.stringify(after)})`);
        clip = after;
      }
      // Into the work folder: the web app gets the shots only with their sizes, once every one is taken.
      execFileSync("cwebp", ["-quiet", "-q", "90", "-m", "6", png, "-o", join(WORK, `${step.id}-${theme}.webp`)]);
      (sizes[step.id] ??= {})[theme] = { width: clip.width, height: clip.height };
    });
  }
}

test("the shots and their sizes are written for the guide, together", () => {
  const lines = STEPS.map((id) => {
    const step = { id };
    const each = sizes[step.id] ?? {};
    const both = THEMES.map((theme) => {
      const size = each[theme];
      if (!size) throw new Error(`${step.id} has no ${theme} shot`);
      return `${theme}: { width: ${size.width}, height: ${size.height} }`;
    });
    return `  ${JSON.stringify(step.id)}: { ${both.join(", ")} },`;
  });
  for (const id of STEPS) for (const theme of THEMES) copyFileSync(join(WORK, `${id}-${theme}.webp`), join(OUT, `${id}-${theme}.webp`));
  writeFileSync(
    SIZES,
    [
      "// Written by tests/terminal-e2e/src/guide-screenshots.spec.ts (`pnpm --filter terminal-e2e guide:screenshots`); do not edit.",
      "// The size, in CSS pixels, of each step's screenshot in public/guide/, whose files hold twice the pixels.",
      "export const GUIDE_SHOTS: Readonly<Record<string, Readonly<Record<\"light\" | \"dark\", { width: number; height: number }>>>> = {",
      ...lines,
      "};",
      "",
    ].join("\n"),
  );
});
