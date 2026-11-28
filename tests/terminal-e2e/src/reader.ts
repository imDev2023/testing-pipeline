import type { Page, TestInfo } from "@playwright/test";

/**
 * Gives a page test a client address of its own (`cf-connecting-ip`, which the API's per-IP limits
 * key on, PIPESCOPE-90), in the half of the test range (198.18.0.0/15) the projects' own addresses
 * leave free, 198.19.0.0/16. A project's address is shared by every page it opens, and on a fast
 * runner a project's narrow pages read the API more than 300 times a minute, so one page's reads
 * could be refused for another's (CI, 2026-11-28: the search page at 390 px told "Too many requests").
 */
export async function ownReader(page: Page, testInfo: TestInfo): Promise<void> {
  let hash = 0x811c9dc5;
  for (const char of `${testInfo.project.name}/${testInfo.titlePath.join("/")}`) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0;
  await page.setExtraHTTPHeaders({ "cf-connecting-ip": `198.19.${(hash >>> 8) & 0xff}.${hash & 0xff}` });
}
