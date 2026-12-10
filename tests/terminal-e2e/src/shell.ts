// What every page of Aviary wears and keeps to (PIPESCOPE-96), checked on each page by the local
// run's suite (src/pages.spec.ts) and on the hosted deployment (src/deployed.spec.ts): the header
// with its credit (#295) and the footer, nothing scrolling sideways, every request to Aviary's own origins with both
// typefaces from there, the screens' rule about colour and text at WCAG AA contrast (#232), and
// disclosures that say they open and paragraphs with no stretched gap (#290).
import { expect, type Page } from "@playwright/test";
import { BUILT_BY } from "../../../apps/terminal-web/src/brand";
import { brokenWords, clippedText, contrastViolations, markerlessDisclosures, overflowingTips, stretchedText } from "./look";

/** Checks the page, loaded and ready, against the shell; `requested` is every URL it asked for, and `ownOrigins` Aviary's own. */
export async function expectShell(page: Page, requested: string[], ownOrigins: string[]): Promise<void> {
  // The header: the name, linking to the feed, and the devnet tag.
  const header = page.getByRole("banner");
  const brand = header.getByRole("link").filter({ hasNotText: "Skip to the page" }).filter({ hasNotText: "Built by" }).first();
  await expect(brand).toHaveAttribute("href", "/");
  await expect(brand).not.toHaveText("");
  await expect(header.getByText("devnet", { exact: true })).toBeVisible();
  await expect(header.getByRole("searchbox", { name: "Search" })).toBeVisible();
  // The how-to guide, linked from every page (#233).
  await expect(header.getByRole("navigation", { name: "Pages" }).getByRole("link", { name: "Guide" })).toHaveAttribute("href", "/guide");

  // The header's wallet button.
  const wallet = header.getByRole("button", { name: /^(Connect wallet|E69P\.\.\.JnAW)$/ });
  await expect(wallet).toBeVisible();

  // The credit at the top of every page (#295, PIPESCOPE-265): who built Aviary, linking to their X
  // profile in a new tab, in the window before any scrolling and clear of the links and the wallet button.
  const credit = header.getByRole("link", { name: `Built by ${BUILT_BY.handle}` });
  await expect(credit).toHaveAttribute("href", BUILT_BY.url);
  await expect(credit).toHaveAttribute("target", "_blank");
  await expect(credit).toHaveAttribute("rel", /(^|\s)noopener(\s|$)/);
  await expect(credit).toBeVisible();
  const atTop = await credit.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return r.top + window.scrollY >= 0 && r.bottom + window.scrollY <= window.innerHeight && r.left >= 0 && r.right <= document.documentElement.clientWidth;
  });
  expect(atTop).toBe(true);
  const box = (await credit.boundingBox())!;
  const crowded: (string | null)[] = [];
  for (const other of [...(await header.getByRole("navigation", { name: "Pages" }).getByRole("link").all()), wallet]) {
    const o = await other.boundingBox();
    if (!o) continue;
    if (box.x < o.x + o.width && o.x < box.x + box.width && box.y < o.y + o.height && o.y < box.y + box.height) crowded.push(await other.textContent());
  }
  expect(crowded).toEqual([]);

  // No page shows the old "Who is speaking" legend, its heading or its three lines (#295, PIPESCOPE-65 changed).
  // Each matched whole, so a page whose own words merely mention one of them is not taken for the legend.
  for (const gone of [/^Who is speaking$/, /^Plain text was read from the chain or measured by \S+\.$/, /^Text set like this was written by an AI from those facts\.$/, /^Text like this was written by a strategy's or token's author and is not verified\.$/]) {
    await expect(page.getByText(gone)).toHaveCount(0);
  }

  // The footer: the devnet line, Fees, Devnet help, the keeper page, the API page, the single-use AMM offering (#339) and the theme control.
  const footer = page.getByRole("contentinfo");
  await expect(footer.getByText(/^Devnet only\. .+ never holds your keys: every transaction is signed in your own wallet, after a simulation you see first\.$/)).toBeVisible();
  await expect(footer.getByRole("link", { name: "Fees" })).toHaveAttribute("href", "/fees");
  await expect(footer.getByRole("link", { name: "Devnet help" })).toBeVisible();
  await expect(footer.getByRole("link", { name: "Keeper" })).toHaveAttribute("href", "/keeper");
  await expect(footer.getByRole("link", { name: "API" })).toHaveAttribute("href", "/api");
  await expect(footer.getByRole("link", { name: "Single-use AMMs" })).toHaveAttribute("href", "/single-use");
  await expect(footer.getByRole("radio")).toHaveCount(3);

  // Nothing scrolls sideways at any width down to 360 px.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBe(0);

  // Every request went to Aviary's own origins, and the typefaces came from there and loaded.
  const foreign = requested.filter((url) => !url.startsWith("data:") && !ownOrigins.includes(new URL(url).origin));
  expect(foreign).toEqual([]);
  const fonts = requested.filter((url) => url.endsWith(".woff2"));
  expect(fonts.length).toBeGreaterThan(0);
  // A browser fetches a typeface only for text set in it: Archivo on every page, and Literata wherever
  // an AI's words are shown (the footer's legend set a line in it on every page until #295).
  const { loaded, used } = await page.evaluate(async () => {
    await document.fonts.ready;
    const ours = ["Archivo", "Literata"];
    const used = new Set<string>();
    for (const el of document.querySelectorAll("body *")) {
      if (![...el.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim())) continue;
      if (!el.checkVisibility({ visibilityProperty: true })) continue;
      const family = getComputedStyle(el).fontFamily.split(",")[0]!.replaceAll('"', "").trim();
      if (ours.includes(family)) used.add(family);
    }
    return { loaded: [...document.fonts].filter((face) => face.status === "loaded").map((face) => face.family.replaceAll('"', "")), used: [...used] };
  });
  expect(used).toContain("Archivo");
  expect(loaded).toEqual(expect.arrayContaining(used));

  // Canary yellow only on the accent (Canary's mark beside its heading, the trade box's notice, a
  // control it fills, and what is marked as the accent), and green or red only on what is marked as a
  // result or a direction, in any element's computed colours (docs/spec/pipescope-screens.md, Colour
  // and theme; PIPESCOPE-67, changed in #261).
  expect(await colourViolations(page)).toEqual([]);

  // Every piece of text at WCAG AA contrast on what is behind it, in either theme (#232).
  expect(await contrastViolations(page)).toEqual([]);

  // No word in a table's cell breaks across two lines where it would fit on one, at any width (#232, #288).
  expect(await brokenWords(page)).toEqual([]);

  // No text in a table's cell is cut off at its edge, nor, on a phone's cards, cut short with an ellipsis (#288).
  expect(await clippedText(page)).toEqual([]);

  // Nothing a tip's trigger holds runs past its own hover border (#308).
  expect(await overflowingTips(page)).toEqual([]);

  // Every disclosure says it opens, and no paragraph is stretched into a gap below it (#290).
  expect(await markerlessDisclosures(page)).toEqual([]);
  expect(await stretchedText(page)).toEqual([]);

  // The header's name beside its mark, and the devnet tag, each keep to one line at every width (#261).
  const wrapped = await page.evaluate(() =>
    [document.querySelector("header a:has([data-accent])"), document.querySelector("header span[data-accent]:not(:has(svg))")].flatMap((el) => {
      if (!el) return ["missing"];
      const range = document.createRange();
      range.selectNodeContents(el);
      const tops = new Set([...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0).map((r) => Math.round(r.top + r.height / 2)));
      const lines = [...tops].sort((x, y) => x - y).filter((t, i, all) => i === 0 || t - all[i - 1]! > 4);
      return lines.length > 1 ? [`"${(el.textContent ?? "").trim()}" on ${lines.length} lines`] : [];
    }),
  );
  expect(wrapped).toEqual([]);
}

/**
 * Every computed colour on the page that breaks the screens' rule about colour (PIPESCOPE-67, changed
 * in #261): canary yellow outside the accent, which is Canary's mark and the trade box's notice
 * (`data-canary`), a panel's one filled button (the shared `.primary` class), and what is marked as
 * the accent (`data-accent`: Aviary's mark, the devnet tag, Connect wallet, the welcome's first step,
 * the empty state's first way, the hero's light), and the dark theme's focus ring; a Canary mark
 * or notice anywhere else; and green or red outside what is marked as a result or a direction (a
 * Canary outcome's `data-outcome`, or `data-tone`). Each element and its ::before and ::after are
 * read: text, backgrounds and their gradients, borders, outlines, SVG fills and strokes, and
 * decorations.
 */
export function colourViolations(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const PROPS = ["color", "background-color", "background-image", "border-top-color", "border-right-color", "border-bottom-color", "border-left-color", "outline-color", "fill", "stroke", "text-decoration-color", "column-rule-color", "box-shadow"];
    const found: string[] = [];
    const describe = (el: Element) => `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""}${el.className && typeof el.className === "string" ? `.${el.className.split(/\s+/)[0]}` : ""} "${(el.textContent ?? "").trim().slice(0, 40)}"`;
    /** Each rgb() or rgba() colour in a computed value, as red, green, blue and alpha. */
    const colours = (value: string) => [...value.matchAll(/rgba?\(([\d.]+),?\s*([\d.]+),?\s*([\d.]+)(?:\s*[,/]\s*([\d.]+))?\)/g)].map((m) => ({ r: +m[1]!, g: +m[2]!, b: +m[3]!, a: m[4] === undefined ? 1 : +m[4] }));
    const hsl = ({ r, g, b }: { r: number; g: number; b: number }) => {
      const [R, G, B] = [r / 255, g / 255, b / 255];
      const max = Math.max(R, G, B);
      const min = Math.min(R, G, B);
      const l = (max + min) / 2;
      const d = max - min;
      if (d === 0) return { h: 0, s: 0, l };
      const s = d / (1 - Math.abs(2 * l - 1));
      const h = max === R ? 60 * (((G - B) / d) % 6) : max === G ? 60 * ((B - R) / d + 2) : 60 * ((R - G) / d + 4);
      return { h: (h + 360) % 360, s, l };
    };
    const isCanary = (c: { r: number; g: number; b: number }) => c.r >= 245 && c.g >= 200 && c.g <= 225 && c.b <= 40;
    const isGreenOrRed = (c: { r: number; g: number; b: number }) => {
      const { h, s, l } = hsl(c);
      return s >= 0.25 && l >= 0.12 && l <= 0.88 && (h < 20 || h > 340 || (h > 75 && h < 165));
    };
    for (const el of document.querySelectorAll("body *")) {
      // A panel's one filled button wears the shared .primary class (CSS modules keep its name at the end).
      const inCanary = el.closest('[data-canary], [data-accent], [class*="_primary"]') !== null;
      const inTone = el.closest("[data-outcome], [data-tone]") !== null;
      for (const pseudo of [null, "::before", "::after"]) {
        const style = getComputedStyle(el, pseudo);
        if (pseudo && (style.content === "none" || style.content === "normal")) continue;
        if (style.display === "none" || style.visibility === "hidden") continue;
        for (const prop of PROPS) {
          for (const c of colours(style.getPropertyValue(prop))) {
            if (c.a === 0) continue;
            // The dark theme's focus ring is the accent (--focus), on whatever holds the focus.
            const focusRing = prop === "outline-color" && el.matches(":focus");
            if (isCanary(c) && !inCanary && !focusRing) found.push(`canary yellow in ${prop} of ${describe(el)}${pseudo ?? ""}`);
            else if (!isCanary(c) && isGreenOrRed(c) && !inTone) found.push(`green or red rgb(${c.r}, ${c.g}, ${c.b}) in ${prop} of ${describe(el)}${pseudo ?? ""}`);
          }
        }
      }
    }
    // Canary's marks sit in a heading, and its notice in the trade box, nowhere else.
    for (const el of document.querySelectorAll('[data-canary="mark"]')) if (!el.closest("h1, h2, h3, h4")) found.push(`a Canary mark outside a heading: ${describe(el)}`);
    for (const el of document.querySelectorAll('[data-canary="notice"]')) if (!el.closest('section[aria-labelledby]')?.querySelector("h2")?.textContent?.includes("Swap")) found.push(`a Canary notice outside the trade box: ${describe(el)}`);
    for (const el of document.querySelectorAll("[data-canary]")) if (!["mark", "notice"].includes(el.getAttribute("data-canary") ?? "")) found.push(`an unknown Canary element: ${describe(el)}`);
    return found;
  });
}
