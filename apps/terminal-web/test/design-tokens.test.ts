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
    const both = /^light-dark\(\s*(#[0-9a-f]{6})\s*,\s*(#[0-9a-f]{6})\s*\)$/i.exec(value);
    if (both) tokens[m[1]!] = { light: both[1]!, dark: both[2]! };
    else if (/^#[0-9a-f]{6}$/i.test(value)) tokens[m[1]!] = { light: value, dark: value };
  }
  return tokens;
}

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};

export const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

const TOKENS = colourTokens(THEME);
const SURFACES = ["--paper", "--sheet", "--wash", "--hover"];
const TEXT = ["--ink", "--ink2", "--ink3", "--author"];
const EDGES = ["--control-edge", "--focus"];

describe("the theme's colours", () => {
  it("reads every token the checks name", () => {
    for (const name of [...SURFACES, ...TEXT, ...EDGES, "--canary", "--on-canary"]) expect(TOKENS[name], name).toBeDefined();
  });

  for (const theme of ["light", "dark"] as const) {
    it(`sets every text colour at 4.5:1 or more on every surface in the ${theme} theme`, () => {
      const low = TEXT.flatMap((fg) => SURFACES.map((bg) => ({ pair: `${fg} on ${bg}`, ratio: contrast(TOKENS[fg]![theme], TOKENS[bg]![theme]) }))).filter(({ ratio }) => ratio < 4.5);
      expect(low).toEqual([]);
    });

    it(`sets text on canary yellow at 4.5:1 or more in the ${theme} theme`, () => {
      expect(contrast(TOKENS["--on-canary"]![theme], TOKENS["--canary"]![theme])).toBeGreaterThanOrEqual(4.5);
    });

    it(`draws a control's border and the focus ring at 3:1 or more on every surface in the ${theme} theme`, () => {
      const low = EDGES.flatMap((edge) => SURFACES.map((bg) => ({ pair: `${edge} on ${bg}`, ratio: contrast(TOKENS[edge]![theme], TOKENS[bg]![theme]) }))).filter(({ ratio }) => ratio < 3);
      expect(low).toEqual([]);
    });
  }

  it("works out contrast as WCAG does", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrast("#767676", "#ffffff")).toBeCloseTo(4.54, 2);
  });
});
