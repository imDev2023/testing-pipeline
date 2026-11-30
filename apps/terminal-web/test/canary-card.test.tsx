// Canary's card near the top of a market page (#263, the approved mock-up): the lead result, its
// outcome and its sentence, when Canary ran, a mark per check, the tally of outcomes and a link to
// every check. Every word about a result is the API's.
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CanaryResults } from "terminal-api/contract";
import { CanaryCard } from "@/components/market/CanaryCard";
import { CANARY_ANCHOR } from "@/routes";

const ANSWERS = JSON.parse(readFileSync(`${import.meta.dirname}/fixtures/canary-answers.json`, "utf8")) as Record<string, unknown>;
const answer = (label: string) => CanaryResults.parse(ANSWERS[label]);
const MINTS = [
  { mint: "TokenMint1111111111111111111111111111111111", symbol: null, token: { symbol: "CURVE", name: null, image: null } },
  { mint: "So11111111111111111111111111111111111111112", symbol: "SOL", token: null },
];
const textOf = (html: string) => html.replace(/<[^>]+>/g, " ").replaceAll("&#x27;", "'").replace(/\s+/g, " ").trim();
const card = (label: string) => renderToStaticMarkup(<CanaryCard canary={{ ok: true, value: answer(label) }} mints={MINTS} />);

describe("Canary's card", () => {
  it("leads with the result the rows lead with, its outcome beside it, then that check's own sentence and when Canary ran", () => {
    const tax = answer("tax_demo");
    const lead = tax.results.find((r) => r.check === tax.summary!.lead!.check)!;
    const text = textOf(card("tax_demo"));
    expect(text).toMatch(/^Canary: warn five buyers leaving in turn got back 91\.5% together/);
    expect(text).toContain(lead.reason.slice(0, 40));
    expect(text).toMatch(/Checked \d{1,2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2} UTC on a private copy of this market; Canary detects, it cannot prove a market safe\./);
  });

  it("marks every check in the checks' order with its outcome, which a screen reader hears by name", () => {
    const html = card("tax_demo");
    const marks = [...html.matchAll(/data-mark="([^"]+)"/g)].map((m) => m[1]);
    expect(marks).toEqual(answer("tax_demo").results.map((r) => r.outcome));
    expect(textOf(html)).toContain(`${answer("tax_demo").results[0]!.name}: pass`);
  });

  it("tallies the outcomes, not run and noted together as other, and links to every check", () => {
    const html = card("tax_demo");
    expect(textOf(html)).toContain("13 pass 2 warn 0 fail 2 other");
    expect(html).toMatch(new RegExp(`<a[^>]*href="#${CANARY_ANCHOR}"[^>]*>All 17 checks</a>`));
  });

  it("says nothing was flagged when no check warns or fails", () => {
    const quiet = answer("tax_demo");
    quiet.summary = { ...quiet.summary!, lead: null };
    quiet.results = quiet.results.map((r) => (r.outcome === "warn" ? { ...r, outcome: "pass" as const } : r));
    expect(textOf(renderToStaticMarkup(<CanaryCard canary={{ ok: true, value: quiet }} mints={MINTS} />))).toMatch(/^Canary: nothing flagged/);
  });

  it("before any run, says so, or that a new version's tests are pending, with no tally", () => {
    const none = { ...answer("tax_demo"), summary: null, results: [], upgrade: null };
    const text = textOf(renderToStaticMarkup(<CanaryCard canary={{ ok: true, value: none }} mints={MINTS} />));
    expect(text).toContain("Canary has not run on this market yet.");
    expect(text).not.toContain("pass");
    expect(textOf(card("upgraded"))).toContain("Tests for this version are pending.");
  });

  it("says when its results could not be read", () => {
    expect(textOf(renderToStaticMarkup(<CanaryCard canary={{ ok: false, message: "The API did not answer." }} mints={MINTS} />))).toContain("Canary's results could not be read. The API did not answer.");
  });
});
