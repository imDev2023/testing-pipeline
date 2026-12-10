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

  it("marks every check about the market as it is in the checks' order with its outcome, which a screen reader hears by name", () => {
    const html = card("tax_demo");
    const marks = [...html.matchAll(/data-mark="([^"]+)"/g)].map((m) => m[1]);
    const asItIs = answer("tax_demo").results.filter((r) => r.check !== "authority_acts" && r.check !== "token_authorities");
    expect(marks).toEqual(asItIs.map((r) => r.outcome));
    expect(textOf(html)).toContain(`${answer("tax_demo").results[0]!.name}: pass`);
  });

  it("tallies the outcomes, not run and noted together as other, and links to every check", () => {
    const html = card("tax_demo");
    expect(textOf(html)).toContain("12 pass 2 warn 0 fail 2 other");
    expect(html).toMatch(new RegExp(`<a[^>]*href="#${CANARY_ANCHOR}"[^>]*>All 16 checks</a>`));
  });

  it("counts nothing of the If an authority acts part in its marks, tally or headline (CANARY-72)", () => {
    const html = card("tax_demo");
    // The tax demo's authority_acts warns; the card still counts two warns, both about the market as it is.
    expect(answer("tax_demo").results.find((r) => r.check === "authority_acts")!.outcome).toBe("warn");
    expect(html).not.toContain("The strategy&#x27;s own authorities acting");
    expect(html).not.toContain("Token authorities acting");
    expect(textOf(html)).toMatch(/^Canary: warn five buyers leaving in turn/);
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
    expect(textOf(card("upgraded"))).toContain("Canary runs this version's markets once the version is recorded.");
  });

  it("links the market's attestation on-chain while it holds, and says when it expired (#318)", () => {
    const attestation = {
      address: "AttestAtt3st4tion1111111111111111111111111",
      credential: "Cred3ntia1111111111111111111111111111111111",
      schema: "Schema1111111111111111111111111111111111111",
      slot: 525_585_151,
      run_at: "2026-11-23T22:47:00.000Z",
      signature: "5".repeat(88),
      written_slot: 525_585_190,
      written_at: "2026-11-23T22:47:20.000Z",
      expires_at: "2026-11-25T22:47:00.000Z",
      expired: false,
    };
    const at = (expired: boolean) => renderToStaticMarkup(<CanaryCard canary={{ ok: true, value: { ...answer("tax_demo"), attestation: { ...attestation, expired } } }} mints={MINTS} />);
    const live = at(false);
    expect(live).toMatch(/<a href="https:\/\/explorer\.solana\.com\/address\/AttestAtt3st4tion1111111111111111111111111\?cluster=devnet"[^>]*>Attested on-chain<\/a>/);
    expect(textOf(live)).toContain("Attested on-chain as of slot 525,585,151, verifiable without Aviary.");
    expect(textOf(at(true))).toContain("Attested on-chain as of slot 525,585,151, verifiable without Aviary; it expired on 25 Nov 2026, and no newer run has been attested.");
    expect(textOf(card("tax_demo"))).not.toContain("Attested on-chain");
  });

  it("says when its results could not be read", () => {
    expect(textOf(renderToStaticMarkup(<CanaryCard canary={{ ok: false, message: "The API did not answer." }} mints={MINTS} />))).toContain("Canary's results could not be read. The API did not answer.");
  });
});
