// S items (docs/spec/pipescope-explainer.md, Inputs; EXPLAINER-07, EXPLAINER-32): excerpts of the
// source of a verified build, present only when Aviary rebuilt that source and got the deployed bytes
// (docs/spec/pipescope-architecture.md, Verified builds). Each excerpt is one whole function with its
// file, picked from the program's instruction handlers outwards (the `#[program]` module's functions,
// or a native program's entrypoint), then what they call, then what those call, breadth first, each
// function once, until the budget (`EVIDENCE_LIMITS.sourceCharacters`) is spent; a function that does
// not fit is left out whole, never cut. Comments are taken out: they are the author's words, which the
// build does not check. Strings and names stay, and the prompt treats them as author text.
import type { Fact } from "./evidence";
import { EVIDENCE_LIMITS } from "./rules";

/** One file of the verified source, by its path in the repository. */
export type SourceFile = { path: string; text: string };

/** A function found in a source file, without its comments. */
export type RustFunction = {
  file: string;
  name: string;
  /** Its first line in the file, from 1. */
  line: number;
  /** The function from its line's first character to its closing brace, comments taken out. */
  code: string;
  /** Inside the Anchor `#[program]` module: one of the program's instruction handlers. */
  inProgram: boolean;
  /** Each call in its body as its path's segments, the function's own name last (`instructions::swap::handler(` is `["instructions", "swap", "handler"]`). */
  calls: string[][];
};

/**
 * The text with every comment, string and character literal blanked to spaces (newlines kept), so
 * braces and names are found only in code; and the text with only the comments blanked.
 */
function mask(text: string): { code: string; uncommented: string } {
  const code = text.split("");
  const uncommented = text.split("");
  const blank = (from: number, to: number, comment: boolean) => {
    for (let i = from; i < to; i++) {
      if (text[i] === "\n") continue;
      code[i] = " ";
      if (comment) uncommented[i] = " ";
    }
  };
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    const next = text[i + 1];
    if (c === "/" && next === "/") {
      const end = text.indexOf("\n", i);
      const stop = end < 0 ? text.length : end;
      blank(i, stop, true);
      i = stop;
    } else if (c === "/" && next === "*") {
      // Rust's block comments nest.
      let depth = 1;
      let j = i + 2;
      while (j < text.length && depth > 0) {
        if (text[j] === "/" && text[j + 1] === "*") {
          depth++;
          j += 2;
        } else if (text[j] === "*" && text[j + 1] === "/") {
          depth--;
          j += 2;
        } else j++;
      }
      blank(i, j, true);
      i = j;
    } else if ((c === "r" || (c === "b" && next === "r")) && /^b?r#*"/.test(text.slice(i, i + 260)) && !/[A-Za-z0-9_]/.test(text[i - 1] ?? "")) {
      // A raw string: r"...", r#"..."#, br"...".
      const open = /^b?r(#*)"/.exec(text.slice(i))!;
      const close = `"${open[1]}`;
      const end = text.indexOf(close, i + open[0].length);
      const stop = end < 0 ? text.length : end + close.length;
      blank(i, stop, false);
      i = stop;
    } else if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      blank(i, j + 1, false);
      i = j + 1;
    } else if (c === "'") {
      // A character literal ('a', '\n', '\u{1F600}', '\'') or a lifetime ('info), which has no closing quote.
      const literal = /^'(?:\\(?:u\{[0-9A-Fa-f]{1,6}\}|x[0-9A-Fa-f]{2}|.)|[^\\'\n])'/u.exec(text.slice(i, i + 12));
      if (literal) {
        blank(i, i + literal[0].length, false);
        i += literal[0].length;
      } else i++;
    } else i++;
  }
  return { code: code.join(""), uncommented: uncommented.join("") };
}

/** The index of the brace closing the one at `open`, in masked code; -1 when it never closes. */
function closing(code: string, open: number): number {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    if (code[i] === "{") depth++;
    else if (code[i] === "}" && --depth === 0) return i;
  }
  return -1;
}

/** The ranges of `#[cfg(test)]` modules, whose functions are tests and never excerpts. */
function testModules(code: string): [number, number][] {
  const ranges: [number, number][] = [];
  for (const m of code.matchAll(/#\[cfg\(test\)\]\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+[A-Za-z_]\w*\s*\{/g)) {
    const open = m.index + m[0].length - 1;
    const end = closing(code, open);
    if (end > 0) ranges.push([m.index, end]);
  }
  return ranges;
}

const lineOf = (text: string, index: number) => text.slice(0, index).split("\n").length;
/** Rust's keywords and the names a call never resolves to in a strategy's own source. */
const NOT_CALLS = new Set(["if", "while", "for", "match", "loop", "return", "fn", "Ok", "Err", "Some", "None", "Box", "Vec", "Self", "self", "super", "crate", "as", "in", "let", "move", "unsafe", "where", "impl"]);

/** Every function in a source file, outside its test modules, with what each calls. */
export function rustFunctions(file: SourceFile): RustFunction[] {
  const { code, uncommented } = mask(file.text);
  const tests = testModules(code);
  let program: [number, number] | null = null;
  const programAttr = /#\[program\]\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+[A-Za-z_]\w*\s*\{/.exec(code);
  if (programAttr) {
    const open = programAttr.index + programAttr[0].length - 1;
    program = [open, closing(code, open)];
  }
  const out: RustFunction[] = [];
  for (const m of code.matchAll(/\bfn\s+([A-Za-z_]\w*)/g)) {
    const at = m.index;
    if (tests.some(([from, to]) => at > from && at < to)) continue;
    // The body opens at the first brace after the signature; a semicolon first is a declaration (a
    // trait's), but not one inside brackets or parentheses, as in an argument of type `[u8; 32]`.
    let j = at + m[0].length;
    let nested = 0;
    while (j < code.length && !(nested === 0 && (code[j] === "{" || code[j] === ";"))) {
      if (code[j] === "(" || code[j] === "[") nested++;
      else if (code[j] === ")" || code[j] === "]") nested--;
      j++;
    }
    if (code[j] !== "{") continue;
    const end = closing(code, j);
    if (end < 0) continue;
    const start = code.lastIndexOf("\n", at) + 1;
    const excerpt = uncommented
      .slice(start, end + 1)
      .split("\n")
      .map((l) => l.trimEnd())
      .filter((l, i, all) => l.trim() !== "" || (i > 0 && all[i - 1]!.trim() !== ""))
      .join("\n");
    const body = code.slice(j + 1, end);
    const calls: string[][] = [];
    for (const c of body.matchAll(/((?:[A-Za-z_]\w*\s*::\s*)*)([A-Za-z_]\w*)\s*(?:::\s*<[^>]*>\s*)?\(/g)) {
      const name = c[2]!;
      // A macro's name is followed by `!`, never by `(`; a method call keeps only its own name.
      if (NOT_CALLS.has(name)) continue;
      const path = c[1] ? c[1].split("::").map((s) => s.trim()).filter(Boolean) : [];
      calls.push([...path, name]);
    }
    out.push({ file: file.path, name: m[1]!, line: lineOf(file.text, start), code: excerpt, inProgram: program !== null && at > program[0] && at < program[1], calls });
  }
  return out;
}

/** A path an item may name: plain path characters only, at most 200 of them, never `..`. */
const SAFE_PATH = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9._\-/]{1,200}$/;

/** The function a native program names in `entrypoint!(name)`, or `process_instruction`. */
function nativeEntrypoints(files: readonly SourceFile[], fns: readonly RustFunction[]): RustFunction[] {
  const named = new Set<string>();
  for (const f of files) for (const m of mask(f.text).code.matchAll(/\bentrypoint!\s*\(\s*([A-Za-z_]\w*)\s*\)/g)) named.add(m[1]!);
  if (!named.size) named.add("process_instruction");
  return fns.filter((f) => named.has(f.name));
}

/**
 * The S items of a verified build: whole functions from the program's handlers outwards, within
 * `characters` (the budget), each labelled with its file and function, and sourced to the repository,
 * commit and line it was read at.
 */
export function sourceExcerpts(files: readonly SourceFile[], at: { repository: string; commit: string }, { characters = EVIDENCE_LIMITS.sourceCharacters }: { characters?: number } = {}): Fact[] {
  // A file's path goes into its items' labels, and is the author's words: a path with anything but plain
  // path characters (a space, a newline, a text-direction mark, a sentence) is left out with its file.
  const fns = files.filter((f) => SAFE_PATH.test(f.path)).flatMap((f) => rustFunctions(f));
  const byName = new Map<string, RustFunction[]>();
  for (const f of fns) byName.set(f.name, [...(byName.get(f.name) ?? []), f]);
  const handlers = fns.some((f) => f.inProgram) ? fns.filter((f) => f.inProgram) : nativeEntrypoints(files, fns);

  /**
   * The definitions a call names, by the function's name; among several, those in a file or folder its
   * path names (`instructions::quote` is the one under `instructions/`), else, for a bare name, the one
   * in the caller's own file, else every one of them.
   */
  const resolve = (call: string[], caller: RustFunction): RustFunction[] => {
    const found = (byName.get(call.at(-1)!) ?? []).filter((f) => !f.inProgram);
    if (found.length <= 1) return found;
    const path = call.slice(0, -1).filter((s) => !["crate", "self", "super"].includes(s));
    const named = path.length ? found.filter((f) => path.some((segment) => f.file.split("/").some((part) => part === segment || part === `${segment}.rs`))) : found.filter((f) => f.file === caller.file);
    return named.length ? named : found;
  };

  const chosen: RustFunction[] = [];
  const seen = new Set<RustFunction>();
  let spent = 0;
  let level = handlers;
  while (level.length) {
    const next: RustFunction[] = [];
    for (const f of level) {
      if (seen.has(f)) continue;
      seen.add(f);
      if (spent + f.code.length <= characters) {
        chosen.push(f);
        spent += f.code.length;
      }
      for (const call of f.calls) for (const g of resolve(call, f)) if (!seen.has(g)) next.push(g);
    }
    level = next;
  }
  return chosen.map((f) => ({
    group: "Source",
    label: `Source: ${f.file}, function ${f.name}`,
    value: f.code,
    source: `${at.repository} at commit ${at.commit}, ${f.file} line ${f.line}; a build Aviary made of it gave the deployed program's bytes`,
  }));
}
