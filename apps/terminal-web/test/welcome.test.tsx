// The welcome above the feed on the home page (#233; docs/spec/pipescope-screens.md, Welcome and
// guide): what Aviary is, what Pipeline is, who it is for, why it is safe to try, one first step,
// and the note for MetalLegBob and his peers, all from the one content module; since #261 a short
// hero with the live numbers beside it, and the longer explanation behind "Learn how Aviary works".
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Welcome } from "@/components/welcome/Welcome";
import { ROUTES } from "@/routes";

import type { Overview } from "terminal-api/contract";

// The failure state's Try again reads the page again through the router.
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));

const OVERVIEW: Overview = {
  markets: 171,
  strategies: 13,
  volume_24h: { sol_lamports: "460770604", trades: 68 },
  canary: { checked: 171, nothing_flagged: 21, warn: 84, fail: 53, refuses: 13, run_at: "2026-11-29T12:15:52.000Z" },
};
const html = (overview: Parameters<typeof Welcome>[0]["overview"] = { ok: true, value: OVERVIEW }) => renderToStaticMarkup(<Welcome overview={overview} />);
const textOf = (markup: string) => markup.replace(/<[^>]+>/g, " ").replaceAll("&#x27;", "'").replace(/\s+/g, " ").replace(/ ([.,;:)])/g, "$1").trim();

describe("the welcome", () => {
  it("is the home page's heading and says what Aviary is, on devnet", () => {
    const markup = html();
    expect(markup.match(/<h1[ >]/g)).toHaveLength(1);
    const text = textOf(markup);
    expect(text).toContain("Aviary: every market on Pipeline, checked before you trade Trade them from your own wallet, on Solana devnet.");
    expect(text).toMatch(/Pipeline is a permissionless router for experimental Solana markets, written by MetalLegBob/);
  });

  it("says who it is for: traders, launchers and strategy builders", () => {
    const text = textOf(html());
    expect(text).toContain("Who it is for");
    for (const who of ["Traders", "Launchers", "Strategy builders"]) expect(text).toContain(who);
  });

  it("says why it is safe to try: devnet only, no keys held, and Canary", () => {
    const text = textOf(html());
    expect(text).toContain("Why it is safe to try");
    expect(text).toContain("Devnet only");
    expect(text).toContain("Aviary never holds your keys");
    expect(text).toContain("Devnet only. Every token is free and worthless; nothing touches mainnet.");
    expect(text).toContain("Aviary never holds your keys. You sign every transaction in your own wallet, after a simulation you see first.");
    expect(text).toContain("Canary checks every market. At several sizes, after waits and from fresh wallets, before you do. It detects; it cannot prove a market safe.");
  });

  it("names the explainer without promising an explanation on every strategy", () => {
    const text = textOf(html());
    expect(text).toMatch(/explainer/);
    expect(text).toMatch(/written only once Aviary's operator has approved it, so a strategy may have none yet/);
  });

  it("explains Canary where it is first named, before anything else uses the word", () => {
    const text = textOf(html());
    const first = text.indexOf("Canary");
    // The newcomer test met "Canary's safety checks" here, explained only further down.
    expect(text.slice(first)).toMatch(/^Canary, Aviary's own safety check, buys and sells back on a private copy of each market/);
  });

  it("says in plain words what Aviary does with a strategy's metadata", () => {
    const text = textOf(html());
    expect(text).not.toContain("renders your metadata's forms");
    // A second newcomer test met "metadata" unexplained here: it is said what it is where it is used.
    expect(text).toContain("turns the instructions your strategy's metadata (the file of its name, links and forms it registers with Pipeline) describes, such as creating a market, into forms anyone can fill in and sign");
  });

  it("tells MetalLegBob and his peers that every choice is a default he may change, linking the decision register and the repository", () => {
    const markup = html();
    expect(textOf(markup)).toContain("every choice in it is a default he may change");
    expect(markup).toContain('href="https://github.com/imDev2023/testing-pipeline/blob/main/docs/decisions.md"');
    expect(markup).toContain('href="https://github.com/imDev2023/testing-pipeline"');
  });

  it("offers one first step, the guide", () => {
    const markup = html();
    const firstStep = markup.match(/<a[^>]*data-first-step[^>]*>/g) ?? [];
    expect(firstStep).toHaveLength(1);
    expect(firstStep[0]).toContain(`href="${ROUTES.guide}"`);
  });

  it("shows the live numbers beside the hero: markets, strategies, the day's SOL volume and trades, and Canary's coverage", () => {
    const text = textOf(html());
    expect(text).toContain("Markets 171");
    expect(text).toContain("Strategies 13");
    expect(text).toContain("Volume, 24 hours 0.4608 SOL 68 trades");
    expect(text).toContain("Canary coverage 171 of 171");
  });

  it("breaks down what the lead result of Canary's latest run found, each part named in words as well as colour", () => {
    const text = textOf(html());
    expect(text).toContain("Nothing flagged 21");
    expect(text).toContain("Warn 84");
    expect(text).toContain("Fail 53");
    expect(text).toContain("Refuses every trade 13");
  });

  it("says the numbers could not be loaded, with Try again, when the read failed", () => {
    const markup = html({ ok: false, message: "The API did not answer." });
    expect(markup).toContain('data-state="failed"');
    expect(textOf(markup)).toContain("Could not load Pipeline's live numbers. The API did not answer.");
  });

  // #401 (#308's newcomer test, finding 7): "Live on Pipeline devnet" and its green dot stood above the failure.
  it("never reads live over a failure: the heading drops 'Live' and its dot is not green", () => {
    const heading = html({ ok: false, message: "The API did not answer." }).match(/<h2 id="welcome-live"[\s\S]*?<\/h2>/)?.[0] ?? "";
    expect(textOf(heading)).toBe("Pipeline devnet");
    expect(heading).not.toContain('data-tone="gain"');
  });

  it("reads live, with its green dot, only while the numbers are live; a last good copy says so", () => {
    const heading = (overview: Parameters<typeof html>[0]) => html(overview).match(/<h2 id="welcome-live"[\s\S]*?<\/h2>/)?.[0] ?? "";
    const live = heading({ ok: true, value: OVERVIEW });
    expect(textOf(live)).toBe("Live on Pipeline devnet");
    expect(live).toContain('data-tone="gain"');
    const stale = heading({ ok: true, value: { ...OVERVIEW, stale: { read_at: "2026-11-30T21:05:00.000Z" } } });
    expect(textOf(stale)).toBe("Pipeline devnet, as last read");
    expect(stale).not.toContain('data-tone="gain"');
  });

  it("keeps the longer explanation one click away, behind Learn how Aviary works", () => {
    const markup = html();
    const details = markup.match(/<details[^>]*>[\s\S]*<\/details>/)?.[0] ?? "";
    expect(textOf(details)).toMatch(/^Learn how Aviary works/);
    expect(textOf(details)).toContain("Who it is for");
    expect(textOf(details)).toMatch(/Pipeline is a permissionless router/);
  });
});
