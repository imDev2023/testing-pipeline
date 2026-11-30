import { test as base, type Page, type TestInfo } from "@playwright/test";

/**
 * A test's own client address (`cf-connecting-ip`, which the API's per-IP limits key on, PIPESCOPE-90),
 * in the half of the test range (198.18.0.0/15) the projects' own addresses leave free, 198.19.0.0/16.
 * A project's address is shared by every page it opens, and on a fast runner a project's narrow pages
 * read the API more than 300 times a minute, so one page's reads could be refused for another's (CI,
 * 2026-11-28: the search page at 390 px told "Too many requests"). The pages' server reads count
 * against the same address since #269 (PIPESCOPE-218), so a test that renders many pages spends it fast.
 */
export function readerAddress(testInfo: TestInfo): string {
  let hash = 0x811c9dc5;
  for (const char of `${testInfo.project.name}/${testInfo.titlePath.join("/")}`) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0;
  return `198.19.${(hash >>> 8) & 0xff}.${hash & 0xff}`;
}

/** Gives a page test its own address, from then on (`readerAddress`). */
export async function ownReader(page: Page, testInfo: TestInfo): Promise<void> {
  await page.setExtraHTTPHeaders({ "cf-connecting-ip": readerAddress(testInfo) });
}

/** Playwright's `test`, each test reading as a reader of its own (`readerAddress`): its pages, and its `request`s. */
export const test = base.extend({
  extraHTTPHeaders: async ({ extraHTTPHeaders }, use, testInfo) => use({ ...extraHTTPHeaders, "cf-connecting-ip": readerAddress(testInfo) }),
});
