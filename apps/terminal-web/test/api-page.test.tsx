// The public API page (#276; docs/spec/pipescope-screens.md, "Public API page"): built from the API's
// own catalog (terminal-api's src/publicReads.ts), so each read it lists is a route the API serves, with
// its parameters, its example request on the hosted deployment and the example answer recorded there;
// what the API is and is not, its read limits and paging from the config modules, and what Canary's
// fields mean, with the rule that Canary detects and never scores. Every word is src/content/api.ts's.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { NOT_ON_THE_PAGE, PUBLIC_READS } from "terminal-api/public-reads";
import { PAGE_LIMITS, PUBLIC_API, RATE_LIMIT_PERIOD_SECONDS, RATE_LIMITS, SHARED_ANSWERS } from "terminal-api/config";
import { beforeAll, describe, expect, it } from "vitest";
import { ApiPage, documentedPath } from "@/components/apiPage/ApiPage";
import { SiteFooter } from "@/components/SiteFooter";
import { Guide } from "@/components/welcome/Guide";
import { API_PAGE_TEXT, READ_WORDS } from "@/content/api";
import { formatInteger, formatPer, formatPeriod } from "@/format";
import { ROUTES } from "@/routes";

// The page holds no state, so it is rendered once, before the tests: a render per read made each test
// that walks the catalog take over 5 s on a loaded machine (#333).
let rendered: string;
beforeAll(() => {
  rendered = renderToStaticMarkup(<ApiPage />);
}, 60_000);
const html = () => rendered;
const textOf = (markup: string) => markup.replaceAll("<wbr/>", "").replace(/<[^>]+>/g, " ").replaceAll("&#x27;", "'").replaceAll("&quot;", '"').replaceAll("&amp;", "&").replace(/\s+/g, " ").replace(/ ([.,;:)])/g, "$1").trim();

/** Words as the page shows them: what is set as code loses its backticks. */
const plain = (words: string) => words.replaceAll("`", "");

/** The markup of one read's section, by its route. */
const sectionOf = (path: string) => {
  const markup = html();
  const start = markup.indexOf(`data-route="${path}"`);
  expect(start, path).toBeGreaterThan(-1);
  const end = markup.indexOf("data-route=", start + 1);
  return markup.slice(start, end === -1 ? undefined : end);
};

describe("the public API page", () => {
  it("is one page with one heading", () => {
    expect(html().match(/<h1[ >]/g)).toHaveLength(1);
  });

  it("lists every read in the API's catalog, each once, as GET and its path with each value named in braces", () => {
    const markup = html();
    expect(markup.match(/data-route="/g)).toHaveLength(PUBLIC_READS.length);
    expect(documentedPath("/v1/strategies/:program/versions/:slot/canary")).toBe("/v1/strategies/{program}/versions/{slot}/canary");
    for (const read of PUBLIC_READS) expect(textOf(sectionOf(read.path)), read.path).toContain(`GET ${documentedPath(read.path)}`);
  });

  it("gives each read what it is for, each value in its path and each query parameter it takes, in words", () => {
    for (const read of PUBLIC_READS) {
      const text = textOf(sectionOf(read.path));
      const words = READ_WORDS[read.path];
      expect(text, read.path).toContain(plain(words.what));
      const values = read.path.split("/").filter((part) => part.startsWith(":")).map((part) => part.slice(1));
      for (const name of [...values, ...read.query]) {
        expect(text, `${read.path} ${name}`).toContain(name);
        expect(text, `${read.path} ${name}`).toContain(plain((words.params as Record<string, string>)[name]!));
      }
    }
  });

  it("marks each query parameter a read refuses a request without as required, and no other", () => {
    for (const read of PUBLIC_READS) {
      const required: readonly string[] = "required" in read ? read.required : [];
      const text = textOf(sectionOf(read.path));
      expect(text.split(API_PAGE_TEXT.reads.queryRequired).length - 1, read.path).toBe(required.length);
      for (const name of required) expect(text, `${read.path} ${name}`).toContain(`${name} ${API_PAGE_TEXT.reads.queryRequired}`);
    }
  });

  it("shows each read's example request on the hosted deployment, ready to copy, and its recorded answer", () => {
    for (const read of PUBLIC_READS) {
      const section = sectionOf(read.path);
      expect(textOf(section), read.path).toContain(`${PUBLIC_API.url}${read.example}`);
      expect(section, read.path).toContain("data-example-answer");
    }
    // A token image's answer is an image, described rather than printed.
    expect(textOf(sectionOf("/images/:hash"))).toMatch(/image\/png/);
  });

  it("says plainly that it is devnet only, needs no key, promises no uptime and is Aviary's own index, not Pipeline's hosted API", () => {
    const text = textOf(html());
    for (const note of API_PAGE_TEXT.notes) expect(text).toContain(note);
    expect(text).toMatch(/devnet/i);
    expect(text).toMatch(/no key/i);
    expect(text).toMatch(/no uptime/i);
    expect(text).toContain("not Pipeline's hosted API");
    expect(text).toContain(PUBLIC_API.url);
  });

  it("states the read limits and what a 429 means, from the config module", () => {
    const text = textOf(html());
    expect(text).toContain(`${formatInteger(RATE_LIMITS.reads)} reads ${formatPer(RATE_LIMIT_PERIOD_SECONDS)}`);
    expect(text).toContain(`${formatInteger(RATE_LIMITS.trades)} ${formatPer(RATE_LIMIT_PERIOD_SECONDS)}`);
    // The tighter limit on reads the database answers for one reader alone (#304), and what to do instead of repeating them.
    expect(text).toContain(`at most ${formatInteger(RATE_LIMITS.databaseReads)} ${formatPer(RATE_LIMIT_PERIOD_SECONDS)} may be reads`);
    expect(text).toContain("shared answers count only once");
    expect(text).toContain("429");
    expect(text).toContain(`Retry-After: ${RATE_LIMIT_PERIOD_SECONDS}`);
  });

  it("states paging and each list's limits, from the config module", () => {
    const text = textOf(html());
    for (const { default: fallback, max } of Object.values(PAGE_LIMITS)) {
      expect(text).toContain(formatInteger(fallback));
      expect(text).toContain(formatInteger(max));
    }
    expect(text).toContain("next");
    expect(text).toContain("before");
  });

  it("says how old a shared answer may be, from the config module, and how a stale one is marked", () => {
    const text = textOf(html());
    expect(text).toContain("stale");
    expect(text).toContain(`a market for up to ${formatPeriod(SHARED_ANSWERS.periodSeconds.market)}`);
    expect(text).toContain(`the first page of markets, newest first, for up to ${formatPeriod(SHARED_ANSWERS.periodSeconds.feedPage)}`);
    // At any size (#304): a page longer than the pages' own is cut from the copy at the most a page holds, kept longer.
    expect(text).toContain("shared at any size");
    expect(text).toContain(`when it holds up to ${formatInteger(SHARED_ANSWERS.pageSizes.feed)} rows and up to ${formatPeriod(SHARED_ANSWERS.periodSeconds.fullFeedPage)} when longer`);
    expect(text).toContain(`when it holds up to ${formatInteger(SHARED_ANSWERS.pageSizes.strategy)} rows and up to ${formatPeriod(SHARED_ANSWERS.periodSeconds.fullStrategyPage)} when longer`);
    expect(text).toContain(`the overview for up to ${formatPeriod(SHARED_ANSWERS.periodSeconds.overview)}`);
  });

  it("says what Canary's fields mean, and that Canary detects and never scores", () => {
    const text = textOf(html());
    expect(text).toContain("Canary detects; it never scores.");
    for (const outcome of ["pass", "warn", "fail", "not run", "noted"]) expect(text).toContain(outcome);
    for (const field of ["outcome", "lead", "return_ppm", "stranded", "refuses", "upgrade"]) expect(text).toContain(field);
  });

  it("names every other GET route the API answers and why it is left off", () => {
    const text = textOf(html());
    for (const [path, reason] of Object.entries(NOT_ON_THE_PAGE)) {
      expect(text, path).toContain(documentedPath(path));
      expect(text).toContain(API_PAGE_TEXT.offPage.reasons[reason]);
    }
  });

  it("writes no figure into its words: every number comes from a config module or the catalog", () => {
    const source = readFileSync(join(import.meta.dirname, "..", "src", "content", "api.ts"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|\s)\/\/.*$/gm, "")
      .replace(/^import .*$/gm, "");
    // A status code, the API's version, ISO 8601, SHA-256 and a parameter's name are names, not figures.
    expect(source.replace(/\b(400|404|429|500|503)\b|\bv1\b|ISO 8601|SHA-256|base58|\w+_24h\b|PIPESCOPE-\d+|pipescope-\d+/g, "").match(/\d/g)).toBeNull();
  });

  it("names the decisions it rests on, each linked to the decision register", () => {
    const markup = html();
    for (const { id, href } of API_PAGE_TEXT.decisions.ids) {
      expect(markup).toContain(`href="${href}"`);
      expect(textOf(markup)).toContain(id);
    }
  });

  it("is linked from every page's footer and from the guide", () => {
    expect(ROUTES.api).toBe("/api");
    expect(renderToStaticMarkup(<SiteFooter theme="device" telegram={null} />)).toContain(`href="${ROUTES.api}"`);
    expect(renderToStaticMarkup(<Guide />)).toContain(`href="${ROUTES.api}"`);
  });
});
