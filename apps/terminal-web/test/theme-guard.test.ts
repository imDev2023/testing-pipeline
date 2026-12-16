import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { rawDesignValues, unknownTokens } from "./rawDesignValues";
import { rawStyles } from "./rawStyles";

// Every colour and typeface comes from the theme stylesheet (PIPESCOPE-85,
// docs/spec/pipescope-screens.md, "One place for every value"): no component writes its own. The
// typefaces' files are declared in src/typefaces.ts (#424), whose variables the theme's font tokens name.
const SRC = join(import.meta.dirname, "..", "src");
const THEME = join(SRC, "theme.css");
const TYPEFACES = join(SRC, "typefaces.ts");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(tsx?|css)$/.test(name) && path !== THEME && path !== TYPEFACES ? [path] : [];
  });
}

describe("the theme guard", () => {
  it("finds no colour and no typeface written outside src/theme.css", () => {
    const found = sources(SRC).flatMap((path) => rawStyles(path, readFileSync(path, "utf8")).map((hit) => `${relative(SRC, path)}: ${hit}`));
    expect(found).toEqual([]);
  });

  // The type scale, the radii and the spacing scale are tokens too (PIPESCOPE-177), so a change to the
  // look is a change to src/theme.css alone.
  it("finds no type size, radius or spacing written outside src/theme.css", () => {
    const found = sources(SRC).flatMap((path) => rawDesignValues(path, readFileSync(path, "utf8")).map((hit) => `${relative(SRC, path)}: ${hit}`));
    expect(found).toEqual([]);
  });

  it("finds every token a source names defined in src/theme.css or in the source itself", () => {
    const defined = new Set([...readFileSync(THEME, "utf8").matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]!));
    const found = sources(SRC).flatMap((path) => unknownTokens(readFileSync(path, "utf8"), defined).map((hit) => `${relative(SRC, path)}: ${hit}`));
    expect(found).toEqual([]);
    expect(unknownTokens(".a { gap: var(--space-7); }", defined)).toEqual(["line 1: --space-7"]);
    expect(unknownTokens(".a { --w: 3px; width: var(--w); padding: var(--space-3); }", defined)).toEqual([]);
  });

  it("catches type sizes, radii and spacing written in a stylesheet", () => {
    expect(rawDesignValues("a.module.css", ".a { font-size: 13px; }")).toHaveLength(1);
    expect(rawDesignValues("a.module.css", ".a { font-size: 0.92em; }")).toHaveLength(1);
    expect(rawDesignValues("a.module.css", ".a { border-radius: 6px; }")).toHaveLength(1);
    expect(rawDesignValues("a.module.css", ".a { border-top-left-radius: 4px; }")).toHaveLength(1);
    expect(rawDesignValues("a.module.css", ".a { padding: 0 12px; }")).toHaveLength(1);
    expect(rawDesignValues("a.module.css", ".a { margin-block-start: 1.2em; }")).toHaveLength(1);
    expect(rawDesignValues("a.module.css", ".a { gap: 4px 20px; }")).toHaveLength(1);
    expect(rawDesignValues("a.module.css", ".a { row-gap: calc(var(--space-2) + 3px); }")).toHaveLength(1);
    expect(rawDesignValues("a.module.css", ".a { font: 600 13px/1.4 var(--font-sans); }")).toHaveLength(1);
    expect(rawDesignValues("a.module.css", ".a { font-size: 1px; }")).toHaveLength(1);
  });

  it("lets stylesheets use the scales' tokens and the values that carry no size", () => {
    expect(rawDesignValues("a.module.css", ".a { font-size: var(--type-small); border-radius: var(--radius-panel); padding: var(--space-3) var(--space-5); }")).toEqual([]);
    expect(rawDesignValues("a.module.css", ".a { margin: 0 auto; gap: 0; padding: 0; font-size: inherit; border-radius: 50%; }")).toEqual([]);
    expect(rawDesignValues("a.module.css", ".a { margin-top: -1px; padding: calc(var(--space-2) - 1px); font-size: 1em; font: inherit; }")).toEqual([]);
    expect(rawDesignValues("a.module.css", "/* padding: 12px */ .a { top: -48px; width: 20px; }")).toEqual([]);
    expect(rawDesignValues("A.tsx", `<p style={{ padding: "12px" }} />`)).toEqual([]);
  });

  it("catches colours written in a stylesheet", () => {
    expect(rawStyles("a.module.css", ".a { color: #13222c; }")).toHaveLength(1);
    expect(rawStyles("a.module.css", ".a { background: rgb(0 0 0 / 50%); }")).toHaveLength(1);
    expect(rawStyles("a.module.css", ".a { border: 1px solid green; }")).toHaveLength(1);
    expect(rawStyles("a.module.css", ".a { box-shadow: 0 0 0 2px oklch(70% 0.1 200); }")).toHaveLength(1);
    expect(rawStyles("a.module.css", ".a { outline-color: Red; }")).toHaveLength(1);
  });

  it("finds next/font used only in src/typefaces.ts", () => {
    const found = sources(SRC).filter((path) => /from\s+["']next\/font\//.test(readFileSync(path, "utf8")));
    expect(found.map((path) => relative(SRC, path))).toEqual([]);
  });

  it("catches typefaces written in a stylesheet", () => {
    expect(rawStyles("a.module.css", ".a { font-family: Georgia, serif; }")).toHaveLength(1);
    expect(rawStyles("a.module.css", ".a { font: italic 14px/1.5 Arial; }")).toHaveLength(1);
    expect(rawStyles("a.module.css", "@font-face { font-family: X; src: url(x.woff2); }")).not.toHaveLength(0);
  });

  it("catches colours and typefaces written in a component", () => {
    expect(rawStyles("A.tsx", `<p style={{ color: "white" }} />`)).toHaveLength(1);
    expect(rawStyles("A.tsx", `<p style={{ backgroundColor: "#fff" }} />`)).toHaveLength(1);
    expect(rawStyles("A.tsx", `<svg><path fill="#FFD60A" /></svg>`)).toHaveLength(1);
    expect(rawStyles("A.tsx", `<p style={{ fontFamily: "Literata" }} />`)).toHaveLength(1);
    expect(rawStyles("A.tsx", "const shade = `hsl(200 10% 10%)`;")).toHaveLength(1);
    expect(rawStyles("a.ts", "export const ground = '#0e1920';")).toHaveLength(1);
  });

  it("lets components use the theme's tokens", () => {
    expect(rawStyles("a.module.css", ".a { color: var(--ink2); border: 1px solid var(--rule); font-family: var(--font-serif); }")).toEqual([]);
    expect(rawStyles("a.module.css", ".a { background: transparent; fill: currentColor; color: inherit; font: inherit; }")).toEqual([]);
    expect(rawStyles("A.tsx", `<svg><path fill="currentColor" stroke="none" /></svg>`)).toEqual([]);
    expect(rawStyles("A.tsx", `<a href="#main">Skip</a>`)).toEqual([]);
    expect(rawStyles("A.tsx", "// Until the indexer lands (#116) it shows Aviary's connection.\n<p>It&apos;s here</p>")).toEqual([]);
    expect(rawStyles("A.tsx", `<p style={{ color: "var(--author)" }} />`)).toEqual([]);
  });
});
