// Loading, failure and nothing-there, drawn once for every panel and page (#232, PIPESCOPE-181;
// components/State.tsx): each carries its `data-state`, a failure always offers to try again, and no
// page says "Could not load" or "Loading" outside them, the pages read on the server included, whose
// failures the e2e suite cannot bring about from the browser.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Empty, Failure, Loading, Stale } from "@/components/State";

// A failure on a page read on the server tries again by reading the page again where it is.
const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const SRC = join(import.meta.dirname, "..", "src");
const components = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? components(path) : name.endsWith(".tsx") ? [path] : [];
  });

/** Whether the text at `index` sits inside an element `tag` that opens before it and has not closed. */
const inside = (source: string, index: number, tag: string) => source.lastIndexOf(`<${tag}`, index) > source.lastIndexOf(`</${tag}>`, index);

describe("the states", () => {
  it("draws figures from a last good copy with the time they were read (#283), or nothing when they are fresh", () => {
    const html = renderToStaticMarkup(<Stale stale={{ read_at: "2026-11-30T21:05:42.000Z" }} />);
    expect(html).toContain('data-state="stale"');
    expect(html).toContain('role="status"');
    expect(html).toContain('<time dateTime="2026-11-30T21:05:42.000Z">30 Nov 2026, 21:05 UTC</time>');
    expect(html).toMatch(/Aviary cannot read its database right now\. These figures are from <time[^>]*>30 Nov 2026, 21:05 UTC<\/time>, when it last could\./);
    expect(renderToStaticMarkup(<Stale stale={undefined} />)).toBe("");
  });

  it("draws loading with its sentence and the lines that hold its place", () => {
    const html = renderToStaticMarkup(<Loading>Loading the chart…</Loading>);
    expect(html).toContain('data-state="loading"');
    expect(html).not.toContain('role="status"');
    expect(html).toContain("Loading the chart…");
    expect(renderToStaticMarkup(<Loading lines={0}>Loading…</Loading>)).not.toMatch(/aria-hidden="true"><span/);
  });

  it("draws a failure with its sentence and a button to try again", () => {
    const button = renderToStaticMarkup(<Failure retry={() => {}}>Could not load the chart. Aviary&apos;s API did not answer.</Failure>);
    expect(button).toContain('data-state="failed"');
    expect(button).toContain('role="alert"');
    expect(button).toMatch(/<button type="button"[^>]*>Try again<\/button>/);
    const again = renderToStaticMarkup(<Failure retry="refresh">Could not load the fees.</Failure>);
    expect(again).toMatch(/<button type="button"[^>]*>Try again<\/button>/);
    expect(again).not.toContain("<a ");
  });

  it("draws nothing-there as its own state", () => {
    expect(renderToStaticMarkup(<Empty>No swap has gone through Pipeline on this market yet.</Empty>)).toContain('data-state="empty"');
  });

  it("finds every failure and every loading sentence of the pages inside the states", () => {
    const bare = components(SRC).flatMap((path) => {
      const source = readFileSync(path, "utf8");
      const hits: string[] = [];
      for (const m of source.matchAll(/Could not load\b/g)) if (!inside(source, m.index, "Failure")) hits.push(`${relative(SRC, path)}: "${source.slice(m.index, m.index + 50)}"`);
      // A "Show more" button says "Loading …" on itself while it loads; that is the button's own label.
      for (const m of source.matchAll(/>\s*Loading\b|"Loading\b/g)) if (!inside(source, m.index, "Loading") && !inside(source, m.index, "button")) hits.push(`${relative(SRC, path)}: "${source.slice(m.index, m.index + 50)}"`);
      return hits;
    });
    expect(bare).toEqual([]);
  });
});
