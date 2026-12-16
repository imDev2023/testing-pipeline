// The look's rules that a page is checked against element by element (#232, PIPESCOPE-180): every
// piece of text at WCAG AA contrast on what is behind it, and every control with a hover state and a
// focus state a reader can see.
import type { Locator, Page } from "@playwright/test";

/**
 * Every visible piece of text on the page below WCAG AA: 4.5:1, or 3:1 for large text (24 px, or
 * 18.66 px bold). The colour behind it is worked out from its own and its ancestors' backgrounds, and
 * both colours are faded by the opacity they are drawn at. A disabled control's text is exempt, as
 * WCAG exempts inactive components; so is text drawn on a picture, which no colour can describe. An
 * empty field's placeholder is checked too.
 */
export function contrastViolations(page: Page): Promise<string[]> {
  return page.evaluate(lowContrast, null);
}

/**
 * The same check inside one control, as it is drawn now (hovered or focused): a hidden radio is
 * checked through the label that draws it.
 */
export function controlContrast(control: Locator): Promise<string[]> {
  return control.evaluate(lowContrast, { timeout: 5_000 });
}

/** The contrast check itself, run in the page over `root` (the whole body when null). It is serialised into the page, so it names nothing outside itself. */
function lowContrast(root: Element | null): string[] {
  type Rgba = { r: number; g: number; b: number; a: number };
  const parse = (value: string): Rgba | null => {
    const m = /rgba?\(([\d.]+),?\s*([\d.]+),?\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\)/.exec(value);
    if (!m) return null;
    const a = m[4] === undefined ? 1 : m[4].endsWith("%") ? parseFloat(m[4]) / 100 : +m[4];
    return { r: +m[1]!, g: +m[2]!, b: +m[3]!, a };
  };
  const over = (top: Rgba, under: Rgba): Rgba => ({ r: top.r * top.a + under.r * (1 - top.a), g: top.g * top.a + under.g * (1 - top.a), b: top.b * top.a + under.b * (1 - top.a), a: 1 });
  const luminance = ({ r, g, b }: Rgba) => {
    const [R, G, B] = [r, g, b].map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * R! + 0.7152 * G! + 0.0722 * B!;
  };
  const ratio = (a: Rgba, b: Rgba) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi! + 0.05) / (lo! + 0.05);
  };
  const canvas = parse(getComputedStyle(document.documentElement).backgroundColor);
  const ground = canvas && canvas.a > 0 ? canvas : (parse(getComputedStyle(document.body).backgroundColor) ?? { r: 255, g: 255, b: 255, a: 1 });

  /** The colour behind an element, or null when a picture is behind it. */
  const behind = (el: Element): Rgba | null => {
    const layers: Rgba[] = [];
    for (let at: Element | null = el; at; at = at.parentElement) {
      const style = getComputedStyle(at);
      if (style.backgroundImage !== "none" && !/gradient/.test(style.backgroundImage)) return null;
      if (at instanceof HTMLImageElement || at instanceof HTMLCanvasElement) return null;
      const bg = parse(style.backgroundColor);
      if (bg && bg.a > 0) {
        layers.push(bg);
        if (bg.a >= 1) break;
      }
    }
    return layers.reduceRight((under, top) => over(top, under), ground);
  };
  /** The opacity an element is drawn at, its ancestors' included. */
  const opacity = (el: Element) => {
    let o = 1;
    for (let at: Element | null = el; at; at = at.parentElement) o *= +getComputedStyle(at).opacity;
    return o;
  };
  const visible = (el: Element) => {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 1 || rect.height <= 1) return false;
    const style = getComputedStyle(el);
    if (style.visibility === "hidden" || style.display === "none") return false;
    // Visually hidden text, for screen readers only.
    if (style.clipPath === "inset(50%)" || /rect\(0(px)?,? 0(px)?,? 0(px)?,? 0(px)?\)/.test(style.clip)) return false;
    return opacity(el) > 0.05;
  };
  const describe = (el: Element) => `${el.tagName.toLowerCase()}${el.className && typeof el.className === "string" ? `.${el.className.split(/\s+/)[0]}` : ""} "${(el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 40)}"`;
  const check = (el: Element, colour: string, what: string, found: string[]) => {
    const fg = parse(colour);
    const bg = behind(el);
    if (!fg || !bg) return;
    const o = opacity(el);
    const drawn = over({ ...fg, a: fg.a * o }, bg);
    const style = getComputedStyle(el);
    const size = parseFloat(style.fontSize);
    const large = size >= 24 || (size >= 18.66 && +style.fontWeight >= 700);
    const need = large ? 3 : 4.5;
    const got = ratio(drawn, bg);
    if (got < need - 0.005) found.push(`${what} of ${describe(el)} at ${got.toFixed(2)}:1, needs ${need}:1 (rgb(${Math.round(drawn.r)}, ${Math.round(drawn.g)}, ${Math.round(drawn.b)}) on rgb(${Math.round(bg.r)}, ${Math.round(bg.g)}, ${Math.round(bg.b)}))`);
  };

  const found: string[] = [];
  const seen = new Set<Element>();
  const scope = root === null ? document.body : getComputedStyle(root).opacity === "0" ? (root.closest("label") ?? root) : root;
  const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const el = node.parentElement;
    if (!el || seen.has(el) || !(node.textContent ?? "").trim()) continue;
    seen.add(el);
    if (el.closest("script, style, noscript, svg, [disabled], [aria-disabled='true'], option")) continue;
    if (!visible(el)) continue;
    check(el, getComputedStyle(el).color, "text", found);
  }
  const fields = [...(scope.matches("input[placeholder], textarea[placeholder]") ? [scope] : []), ...scope.querySelectorAll("input[placeholder], textarea[placeholder]")] as (HTMLInputElement | HTMLTextAreaElement)[];
  for (const field of fields) {
    if (field.value || field.disabled || !visible(field)) continue;
    check(field, getComputedStyle(field, "::placeholder").color, "placeholder", found);
  }
  return found;
}

/** What a control's look is made of, read from it and from what draws it (its label, when the control itself is hidden). */
const LOOK_PROPS = ["color", "background-color", "border-top-color", "border-bottom-color", "border-left-color", "border-right-color", "outline-style", "outline-color", "outline-width", "box-shadow", "text-decoration-line", "text-decoration-color", "text-decoration-thickness", "opacity"];

/**
 * The page's controls, one of each kind (a kind is its tag, role, type and class, and whether it is
 * in the header, the footer or a table), as locators: links, buttons, fields, menus, disclosures and
 * radios that are visible and enabled. Each is marked with `data-look-kind`, so a locator still finds
 * it when hovering or focusing another control has changed the page (the search box opens its
 * examples on focus).
 */
export async function controlKinds(page: Page): Promise<{ kind: string; control: Locator }[]> {
  const kinds = await page.evaluate(() => {
    const SELECTOR = "a[href], button, input:not([type='hidden']), select, textarea, summary, [role='button'], [role='tab'], [tabindex]:not([tabindex='-1'])";
    const out: string[] = [];
    for (const el of document.querySelectorAll(SELECTOR)) {
      if ((el as HTMLButtonElement).disabled || el.closest("[inert], [aria-hidden='true']")) continue;
      // A hidden radio or checkbox is drawn by its label.
      const drawn = getComputedStyle(el).opacity === "0" ? (el.closest("label") ?? el) : el;
      if (!drawn.checkVisibility({ visibilityProperty: true })) continue;
      const rect = drawn.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;
      // Off the page until it has the focus, as the skip link is: there is nothing to hover.
      if (rect.bottom + scrollY <= 0 || rect.right + scrollX <= 0) continue;
      const kind = `${el.tagName.toLowerCase()}${el.getAttribute("role") ? `[role=${el.getAttribute("role")}]` : ""}${el.getAttribute("type") ? `[type=${el.getAttribute("type")}]` : ""}.${[...el.classList].join(".")}${el.closest("header") ? " in the header" : el.closest("footer") ? " in the footer" : el.closest("table") ? " in a table" : ""}`;
      if (out.includes(kind)) continue;
      el.setAttribute("data-look-kind", String(out.length));
      out.push(kind);
    }
    return out;
  });
  return kinds.map((kind, i) => ({ kind, control: page.locator(`[data-look-kind="${i}"]`) }));
}

/** Two frames, so the browser has applied the pointer's and the focus's new state before it is read. */
const frames = (page: Page) => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

/** A control's look and that of everything that draws it, as one string to compare. */
async function lookOf(control: Locator): Promise<string> {
  return control.evaluate((el, props) => {
    const drawn = getComputedStyle(el).opacity === "0" ? (el.closest("label") ?? el) : el;
    const parts = [el, drawn, ...drawn.querySelectorAll("*")].slice(0, 24);
    return parts
      .flatMap((part) => [null, "::before", "::after"].map((pseudo) => {
        const style = getComputedStyle(part, pseudo);
        return props.map((p) => style.getPropertyValue(p)).join("|");
      }))
      .join("\n");
  }, LOOK_PROPS, { timeout: 5_000 });
}

/**
 * Whether hovering the control and focusing it by keyboard each change how it looks, and any of its
 * text below AA while it is hovered or focused (a filled button whose hover dropped its fill would
 * leave its pale label on a pale ground). The pointer is parked off the control first. A control a live update has redrawn meanwhile (a trade arriving
 * re-renders its row) is no longer the one marked, and is reported as `gone` rather than waited for.
 */
export async function controlStates(page: Page, control: Locator): Promise<{ hover: boolean; focus: boolean; low: string[]; gone?: true }> {
  try {
    return await statesOf(page, control);
  } catch (e) {
    if ((await control.count()) === 0) return { hover: true, focus: true, low: [], gone: true };
    throw e;
  }
}

async function statesOf(page: Page, control: Locator): Promise<{ hover: boolean; focus: boolean; low: string[] }> {
  const timeout = 5_000;
  await control.scrollIntoViewIfNeeded({ timeout });
  await page.mouse.move(0, 0);
  await control.evaluate((el) => (el as HTMLElement).blur(), undefined, { timeout });
  await frames(page);
  const rest = await lookOf(control);
  await control.hover({ force: true, timeout });
  await frames(page);
  const hovered = await lookOf(control);
  const low = (await controlContrast(control)).map((hit) => `hovered: ${hit}`);
  await page.mouse.move(0, 0);
  // A Tab first, so the browser takes the focus that follows as the keyboard's and draws :focus-visible.
  await page.keyboard.press("Tab");
  await control.focus({ timeout });
  await frames(page);
  const focused = await lookOf(control);
  low.push(...(await controlContrast(control)).map((hit) => `focused: ${hit}`));
  await control.evaluate((el) => (el as HTMLElement).blur(), undefined, { timeout });
  // Whatever the focus opened (the search box's examples) closes again.
  await page.keyboard.press("Escape");
  return { hover: hovered !== rest, focus: focused !== rest, low };
}

/**
 * Every word in a table's cell that the browser broke across two lines when it would have fitted on a
 * line of its own (#232: a trade's price drawn as "0.0₅110" over "6" at 1280 px; #288: "named" one
 * letter a line and "0.03015" as "0.030 / 15" on a phone's cards). A figure, an age or a short address
 * is one word; a cell may break only between words, or after a hyphen or a slash. Where tables become
 * blocks (theme.css, --table-display), a word wider than its whole card, a whole address on a phone, has
 * to break, so it is no fault; there only the tables that say they keep their words whole on a card too
 * are read (`data-whole-words`: the feed's markets and strategies), since a label-and-value block can
 * leave an account's name as code less room than its card. A cell's own width never excuses a break: a
 * column squeezed narrower than a figure is the fault itself.
 */
export function brokenWords(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const found: string[] = [];
    const cards = getComputedStyle(document.documentElement).getPropertyValue("--table-display").trim() === "block";
    for (const cell of document.querySelectorAll(cards ? "table[data-whole-words] td, table[data-whole-words] th" : "table td, table th")) {
      if (getComputedStyle(cell).display === "none") continue;
      // On a card, the card's own width less its padding; in rows and columns, no room excuses a break.
      const card = cell.closest("tr")!;
      const cardStyle = getComputedStyle(card);
      const room = cards ? card.getBoundingClientRect().width - parseFloat(cardStyle.paddingLeft) - parseFloat(cardStyle.paddingRight) : 0;
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = node.textContent ?? "";
        // A word ends at a space, or just after a hyphen or a slash, where the browser may break too.
        for (const m of text.matchAll(/[^\s/-]+[/-]?|[/-]/g)) {
          const range = document.createRange();
          range.setStart(node, m.index);
          range.setEnd(node, m.index + m[0].length);
          const pieces = [...range.getClientRects()].filter((r) => r.width > 0);
          const tops = new Set(pieces.map((r) => Math.round(r.top)));
          const width = pieces.reduce((sum, r) => sum + r.width, 0);
          if (tops.size > 1 && (!cards || width <= room)) found.push(`"${m[0]}" in ${cell.tagName.toLowerCase()} "${(cell.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 50)}"`);
        }
      }
    }
    return found;
  });
}

/**
 * Every piece of text in a table's cell drawn past the cell's edge, its row's (a phone's card) or the
 * edge of the frame the table scrolls in, where they cut it off (#288: "refuses trades" cut at a phone
 * card's edge); where tables are cards (theme.css, --table-display), every text cut short with an
 * ellipsis, which a phone has no hover to read in full (#288: "Pipeline's example ..."), and every table
 * that keeps its words whole on a card (`data-whole-words`) whose frame scrolls sideways, a card wider
 * than the window. A cell's tip, in the top layer, is not in it.
 */
export function clippedText(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const found: string[] = [];
    const cards = getComputedStyle(document.documentElement).getPropertyValue("--table-display").trim() === "block";
    const describe = (cell: Element, text: string) => `"${text.trim().slice(0, 40)}" in ${cell.tagName.toLowerCase()} "${(cell.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 50)}"`;
    /**
     * The box a table's frame draws it in: the nearest box above the table that clips what runs past it, or
     * the window; a frame that scrolls (a market's Trades on a phone) clips nothing a reader cannot scroll to.
     */
    const frameOf = (table: Element): { left: number; right: number } => {
      for (let el = table.parentElement; el; el = el.parentElement) {
        const overflow = getComputedStyle(el).overflowX;
        if (overflow === "auto" || overflow === "scroll") return { left: -Infinity, right: Infinity };
        if (overflow !== "visible") return el.getBoundingClientRect();
      }
      return { left: 0, right: document.documentElement.clientWidth };
    };
    if (cards) {
      for (const table of document.querySelectorAll("table[data-whole-words]")) {
        const frame = table.parentElement!;
        if (frame.scrollWidth > frame.clientWidth + 1) found.push(`a table's frame scrolls sideways by ${frame.scrollWidth - frame.clientWidth} px: "${(table.textContent ?? "").trim().slice(0, 50)}"`);
      }
    }
    for (const cell of document.querySelectorAll("table td, table th")) {
      if (getComputedStyle(cell).display === "none") continue;
      // The cell's box, within its row's and its frame's, each of which cuts off what runs past it.
      const own = cell.getBoundingClientRect();
      const row = cell.closest("tr")!.getBoundingClientRect();
      const frame = frameOf(cell.closest("table")!);
      const edge = { left: Math.max(own.left, row.left, frame.left), right: Math.min(own.right, row.right, frame.right) };
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = node.textContent ?? "";
        if (!text.trim()) continue;
        const holder = node.parentElement!;
        if (holder.closest('[role="tooltip"], [popover]')) continue;
        // Text hidden for the eye and kept for a screen reader, in a box clipped to a pixel, is drawn nowhere.
        let hiddenForEye = false;
        for (let el: Element | null = holder; el && el !== cell.parentElement; el = el.parentElement) if (getComputedStyle(el).clipPath !== "none") hiddenForEye = true;
        if (hiddenForEye) continue;
        const shown = getComputedStyle(holder);
        if (shown.visibility === "hidden" || shown.display === "none") continue;
        // What a box inside the cell clips on purpose (a name's ellipsis) is not drawn, so only what shows counts.
        let left = -Infinity;
        let right = Infinity;
        for (let el: Element | null = holder; el && el !== cell; el = el.parentElement) {
          if (getComputedStyle(el).overflowX === "visible") continue;
          const box = el.getBoundingClientRect();
          left = Math.max(left, box.left);
          right = Math.min(right, box.right);
        }
        const range = document.createRange();
        range.selectNodeContents(node);
        const past = [...range.getClientRects()].some((r) => r.width > 0 && (Math.min(r.right, right) > edge.right + 1 || Math.max(r.left, left) < edge.left - 1));
        if (past) found.push(`${describe(cell, text)} runs past its cell`);
        if (cards) {
          const cut = [holder, ...[...cell.querySelectorAll("*")].filter((el) => el.contains(holder))].find((el) => getComputedStyle(el).textOverflow === "ellipsis" && el.scrollWidth > el.clientWidth + 1);
          if (cut) found.push(`${describe(cell, text)} is cut short with an ellipsis`);
        }
      }
    }
    return [...new Set(found)];
  });
}

/**
 * Every visible disclosure that does not say it opens (#290: "Learn how Aviary works" read as an empty
 * bordered box until clicked, its `display: flex` having dropped the browser's marker). A summary says
 * so with the browser's own marker, a chevron (a drawn ::before or ::after or a background image, on it
 * or on one of its own children, as the feed's filter menu wears a select's, or an SVG of its own
 * marked hidden from readers; a token's picture deeper inside counts for nothing), or by being drawn
 * as a button, with its own border on all four sides.
 */
export function markerlessDisclosures(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const describe = (el: Element) => `${el.tagName.toLowerCase()}${el.className && typeof el.className === "string" ? `.${el.className.split(/\s+/)[0]}` : ""} "${(el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 40)}"`;
    /** A pseudo-element that draws something: text, or an empty box with a size, a border or an image. */
    const draws = (style: CSSStyleDeclaration) =>
      style.content !== "none" && style.content !== "normal" && (style.content !== '""' || parseFloat(style.width) > 0 || parseFloat(style.borderRightWidth) > 0 || parseFloat(style.borderBottomWidth) > 0 || style.backgroundImage !== "none");
    const found: string[] = [];
    for (const summary of document.querySelectorAll("details > summary")) {
      if (!summary.checkVisibility({ visibilityProperty: true })) continue;
      const style = getComputedStyle(summary);
      const marker = style.display === "list-item" && style.listStyleType !== "none" && getComputedStyle(summary, "::marker").content !== '""';
      const button = (["Top", "Right", "Bottom", "Left"] as const).every((side) => parseFloat(style.getPropertyValue(`border-${side.toLowerCase()}-width`)) > 0 && style.getPropertyValue(`border-${side.toLowerCase()}-style`) !== "none");
      const own = draws(getComputedStyle(summary, "::before")) || draws(getComputedStyle(summary, "::after")) || style.backgroundImage !== "none";
      const child = [...summary.children].some(
        (el) => draws(getComputedStyle(el, "::before")) || draws(getComputedStyle(el, "::after")) || getComputedStyle(el).backgroundImage !== "none" || (el instanceof SVGElement && el.getAttribute("aria-hidden") === "true"),
      );
      const chevron = own || child;
      if (!marker && !button && !chevron) found.push(describe(summary));
    }
    return found;
  });
}

/**
 * Every tip's trigger (components/Tip.tsx) whose contents run past its own box, and so past the border
 * it draws on hover (#308's newcomer test: "metadata-unreachable" in the key to the flags' icons ran 4 px
 * past it at desktop widths, where the trigger's negative margins outdent it).
 */
export function overflowingTips(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLButtonElement>("button[data-tip-trigger]")]
      .filter((trigger) => trigger.getClientRects().length > 0 && trigger.scrollWidth > trigger.clientWidth + 1)
      .map((trigger) => `"${(trigger.textContent ?? "").trim().slice(0, 40)}" runs ${trigger.scrollWidth - trigger.clientWidth} px past its tip's trigger`),
  );
}

/**
 * Every visible paragraph, list item or description in the page's main part that is taller than its
 * lines of text, with what follows it below it, so the extra height shows as a gap (#290: inside "Learn
 * how Aviary works", a grid stretched its first paragraph to the height of the column beside it).
 */
export function stretchedText(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const describe = (el: Element) => `${el.tagName.toLowerCase()}${el.className && typeof el.className === "string" ? `.${el.className.split(/\s+/)[0]}` : ""} "${(el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 40)}"`;
    const found: string[] = [];
    for (const el of document.querySelectorAll("main p, main li, main dd")) {
      if (!el.checkVisibility({ visibilityProperty: true })) continue;
      const next = el.nextElementSibling;
      if (!next || !next.checkVisibility({ visibilityProperty: true })) continue;
      const box = el.getBoundingClientRect();
      // Beside it, as a grid's next column is, any extra height is no gap.
      if (next.getBoundingClientRect().top < box.bottom - 1) continue;
      const range = document.createRange();
      range.selectNodeContents(el);
      const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
      if (!rects.length) continue;
      // Its lines, by their middles: inline boxes on one line differ in height but share a middle.
      const lines = [...new Set(rects.map((r) => Math.round(r.top + r.height / 2)))].sort((a, b) => a - b).filter((t, i, all) => i === 0 || t - all[i - 1]! > 4);
      const style = getComputedStyle(el);
      // A line-height of "normal" is the font's own, which no rule of thumb gives; Aviary's theme sets one everywhere.
      if (style.lineHeight === "normal") continue;
      const lineHeight = parseFloat(style.lineHeight);
      const text = Math.max(lines.length * lineHeight, Math.max(...rects.map((r) => r.bottom)) - Math.min(...rects.map((r) => r.top)));
      const inner = box.height - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom) - parseFloat(style.borderTopWidth) - parseFloat(style.borderBottomWidth);
      if (inner - text > 4) found.push(`${describe(el)}: ${Math.round(inner)} px tall for ${lines.length} lines of ${Math.round(lineHeight)} px`);
    }
    return found;
  });
}

/**
 * Whether `lower` sits lower on the page than `upper`. Both are read in one evaluation: a bounding box is relative to the
 * viewport, so two separate reads would disagree whenever the page scrolled between them (scroll anchoring, a late layout
 * shift), as a 1280-light run did on #433.
 */
export async function isBelow(lower: Locator, upper: Locator): Promise<boolean> {
  const other = await upper.elementHandle();
  return lower.evaluate((el, o) => el.getBoundingClientRect().top > (o as Element).getBoundingClientRect().top, other);
}
