import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The theme's colours meet WCAG AA in both themes (PIPESCOPE-180): every text colour on every surface
// it is set on at 4.5:1, and the edges a reader must find (a control's border, the focus ring) at 3:1
// against the surfaces around them. The pages are checked element by element too, in the e2e suite
// (tests/terminal-e2e/src/shell.ts); this test keeps the tokens themselves honest.
const THEME = readFileSync(join(import.meta.dirname, "..", "src", "theme.css"), "utf8");

type Pair = { light: string; dark: string };

/** Each colour token of :root as its light and dark value: `light-dark(a, b)` or one value for both. */
function colourTokens(css: string): Record<string, Pair> {
  const root = /:root\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? "";
  const tokens: Record<string, Pair> = {};
  for (const m of root.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    const value = m[2]!.trim();
    const both = /^light-dark\(\s*(#[0-9a-f]{6}(?:[0-9a-f]{2})?)\s*,\s*(#[0-9a-f]{6}(?:[0-9a-f]{2})?)\s*\)$/i.exec(value);
    if (both) tokens[m[1]!] = { light: both[1]!, dark: both[2]! };
    else if (/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(value)) tokens[m[1]!] = { light: value, dark: value };
  }
  return tokens;
}

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};

/** A colour with an alpha channel (#rrggbbaa) laid over an opaque one, as the page paints it. */
export function over(top: string, ground: string): string {
  if (top.length === 7) return top;
  const a = parseInt(top.slice(7, 9), 16) / 255;
  const mix = [1, 3, 5].map((i) => Math.round(parseInt(top.slice(i, i + 2), 16) * a + parseInt(ground.slice(i, i + 2), 16) * (1 - a)));
  return `#${mix.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

export const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

const TOKENS = colourTokens(THEME);
const SURFACES = ["--paper", "--sheet", "--wash", "--hover"];
// Text in the semantic colours too (#261): a gain, a loss, a warning and the accent's words are read, so each
// meets 4.5:1 on every surface, and on its own soft fill, the ground of a status chip.
const TEXT = ["--ink", "--ink2", "--ink3", "--author", "--gain", "--loss", "--warn", "--accent-text"];
const SOFT: [string, string][] = [
  ["--gain", "--gain-soft"],
  ["--loss", "--loss-soft"],
  ["--warn", "--warn-soft"],
  ["--accent-text", "--accent-soft"],
];
const EDGES = ["--control-edge", "--focus"];

describe("the theme's colours", () => {
  it("reads every token the checks name", () => {
    for (const name of [...SURFACES, ...TEXT, ...EDGES, ...SOFT.flat(), "--canary", "--on-canary", "--accent", "--on-accent"]) expect(TOKENS[name], name).toBeDefined();
  });

  for (const theme of ["light", "dark"] as const) {
    it(`sets every text colour at 4.5:1 or more on every surface in the ${theme} theme`, () => {
      const low = TEXT.flatMap((fg) => SURFACES.map((bg) => ({ pair: `${fg} on ${bg}`, ratio: contrast(TOKENS[fg]![theme], TOKENS[bg]![theme]) }))).filter(({ ratio }) => ratio < 4.5);
      expect(low).toEqual([]);
    });

    it(`sets text on canary yellow at 4.5:1 or more in the ${theme} theme`, () => {
      expect(contrast(TOKENS["--on-canary"]![theme], TOKENS["--canary"]![theme])).toBeGreaterThanOrEqual(4.5);
    });

    it(`sets a status's words at 4.5:1 or more on its own soft fill, over every surface, in the ${theme} theme`, () => {
      const low = SOFT.flatMap(([fg, soft]) => SURFACES.map((bg) => ({ pair: `${fg} on ${soft} over ${bg}`, ratio: contrast(TOKENS[fg]![theme], over(TOKENS[soft]![theme], TOKENS[bg]![theme])) }))).filter(({ ratio }) => ratio < 4.5);
      expect(low).toEqual([]);
    });

    // A token's generated avatar (#263): its two characters on each of the avatar grounds.
    it(`sets an avatar's characters at 4.5:1 or more on every avatar ground in the ${theme} theme`, () => {
      const grounds = Object.keys(TOKENS).filter((name) => /^--avatar-\d+$/.test(name));
      expect(grounds.length).toBeGreaterThanOrEqual(6);
      const low = grounds.map((g) => ({ pair: `--on-avatar on ${g}`, ratio: contrast(TOKENS["--on-avatar"]![theme], TOKENS[g]![theme]) })).filter(({ ratio }) => ratio < 4.5);
      expect(low).toEqual([]);
    });

    it(`sets text on the accent at 4.5:1 or more in the ${theme} theme`, () => {
      expect(contrast(TOKENS["--on-accent"]![theme], TOKENS["--accent"]![theme])).toBeGreaterThanOrEqual(4.5);
    });

    it(`draws a control's border and the focus ring at 3:1 or more on every surface in the ${theme} theme`, () => {
      const low = EDGES.flatMap((edge) => SURFACES.map((bg) => ({ pair: `${edge} on ${bg}`, ratio: contrast(TOKENS[edge]![theme], TOKENS[bg]![theme]) }))).filter(({ ratio }) => ratio < 3);
      expect(low).toEqual([]);
    });
  }

  it("lays a translucent colour over a ground as the page paints it", () => {
    expect(over("#ffffff80", "#000000")).toBe("#808080");
    expect(over("#123456", "#ffffff")).toBe("#123456");
  });

  it("works out contrast as WCAG does", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrast("#767676", "#ffffff")).toBeCloseTo(4.54, 2);
  });
});
