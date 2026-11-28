// Finds type sizes, corner radii and spacing written outside the theme stylesheet, for the theme guard
// (./theme-guard.test.ts; PIPESCOPE-177). A component's stylesheet names the scale's tokens,
// `var(--…)`, and may write only the values that carry no size of their own: 0, auto, inherit, a
// hairline (1px, to sit a border on its neighbour) and, for a radius, a circle (50%).

/** Properties that set the type scale, corner radii and the spaces between and inside things. */
const SIZE_PROPERTY = /^font-size$/;
const RADIUS_PROPERTY = /^border(?:-(?:top|bottom|start|end)-(?:left|right|start|end))?-radius$/;
const SPACE_PROPERTY = /^(?:margin|padding)(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?$|^(?:row-|column-)?gap$/;

/** What a value is left with once the tokens, calc() around them and the keywords are taken out. */
const residue = (value: string) =>
  value
    .replace(/var\(--[\w-]+(?:\s*,[^)]*)?\)/g, "")
    .replace(/\b(?:calc|max|min|clamp)\(/g, "(")
    .replace(/\b(?:auto|inherit|initial|unset|revert|none)\b/gi, "")
    .replace(/\s-\s/g, " ")
    .replace(/[()*+,/\s]/g, " ")
    .replace(/(?<![\w.-])-?0(?![\w.%])/g, "")
    .replace(/(?<![\w.-])-?1px(?![\w.%])/g, "")
    .replace(/(?<![\w.-])-?\d+(?:\.\d+)?(?![\w.%])/g, "")
    .trim();

/**
 * Each custom property a source names with `var(--…)` that neither the theme stylesheet nor the
 * source itself defines, as `line N: --name`: a misspelt or missing token resolves to nothing, and
 * the space or size it was meant to set silently collapses.
 */
export function unknownTokens(source: string, defined: ReadonlySet<string>): string[] {
  const own = new Set([...source.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]!));
  const code = source.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "));
  const hits: string[] = [];
  for (const m of code.matchAll(/var\(\s*(--[\w-]+)/g)) {
    if (!defined.has(m[1]!) && !own.has(m[1]!)) hits.push(`line ${code.slice(0, m.index).split("\n").length}: ${m[1]}`);
  }
  return hits;
}

/** Each type size, radius or spacing written in a stylesheet, as `line N: what`; empty when there is none. */
export function rawDesignValues(path: string, source: string): string[] {
  if (!path.endsWith(".css")) return [];
  const hits: string[] = [];
  const lineOf = (index: number) => source.slice(0, index).split("\n").length;
  const code = source.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "));
  for (const m of code.matchAll(/(?<![\w-])(-?[a-z][a-z-]*)\s*:\s*([^;{}]+)/gi)) {
    const property = m[1]!.toLowerCase();
    const value = m[2]!.trim();
    if (SIZE_PROPERTY.test(property)) {
      if (residue(value.replace(/^1em$/, "")) !== "" || /(?<![\w.-])1px\b/.test(value)) hits.push(`line ${lineOf(m.index)}: ${property}: ${value}`);
    } else if (property === "font") {
      // The shorthand's size, as `600 13px/1.4 x` writes it; its typeface is the colour guard's.
      if (/(?<![\w.-])\d+(?:\.\d+)?(?:px|rem|em|pt)\b/.test(value.replace(/var\(--[\w-]+\)/g, ""))) hits.push(`line ${lineOf(m.index)}: ${property}: ${value}`);
    } else if (RADIUS_PROPERTY.test(property)) {
      if (residue(value).replace(/(?<![\w.-])50%(?![\w.%])/g, "").trim() !== "") hits.push(`line ${lineOf(m.index)}: ${property}: ${value}`);
    } else if (SPACE_PROPERTY.test(property)) {
      if (residue(value) !== "") hits.push(`line ${lineOf(m.index)}: ${property}: ${value}`);
    }
  }
  return hits;
}
