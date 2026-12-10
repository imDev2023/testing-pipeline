// Canary's organic trading facts on the market page (#307; docs/spec/pipescope-canary.md, Where they show;
// PIPESCOPE-279): on Canary's card, each fact's outcome and 7-day figure under the checks' marks, never in
// their tally; in Canary's checks, after Canary's results, a row per fact with both windows and the API's
// sentence. Every word about a fact is the API's.
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CanaryResults, OrganicTrading, type OrganicTradingAbsent } from "terminal-api/contract";
import { CanarySaw } from "@/components/canary/CanarySaw";
import { CanaryCard } from "@/components/market/CanaryCard";

const ANSWERS = JSON.parse(readFileSync(`${import.meta.dirname}/fixtures/canary-answers.json`, "utf8")) as Record<string, unknown>;
const MINTS = [
  { mint: "TokenMint1111111111111111111111111111111111", symbol: null, token: { symbol: "CURVE", name: null, image: null } },
  { mint: "So11111111111111111111111111111111111111112", symbol: "SOL", token: null },
];
const textOf = (html: string) => html.replace(/<[^>]+>/g, " ").replaceAll("&#x27;", "'").replace(/\s+/g, " ").trim();

const reading = (outcome: "pass" | "warn" | "noted", figure: string) => ({ outcome, figure });
/** The wash pattern of terminal-api's own test (test/organic-trading.test.ts), as its API answers it. */
const WASH = OrganicTrading.parse({
  counted_at: "2026-12-08T12:00:00.000Z",
  quote_mint: "So11111111111111111111111111111111111111112",
  round_trip_seconds: 600,
  fewest_trades: 10,
  day: { seconds: 86_400, trades: 10, wallets: 1, volume: "9950000000", top_wallet_ppm: 1_000_000, top_three_ppm: 1_000_000, round_trip_ppm: 1_000_000, round_trip_trades: 10, fresh_wallets: 1, fresh_trades: 10, fresh_trades_ppm: 1_000_000 },
  week: { seconds: 604_800, trades: 11, wallets: 2, volume: "10050000000", top_wallet_ppm: 990_049, top_three_ppm: 1_000_000, round_trip_ppm: 990_049, round_trip_trades: 10, fresh_wallets: 1, fresh_trades: 10, fresh_trades_ppm: 909_090 },
  facts: [
    { fact: "wallets", name: "Wallets that traded", label: "Wallets", reason: "2 wallets traded in the last 7 days and 1 in the last 24 hours.", day: reading("warn", "1"), week: reading("warn", "2") },
    { fact: "top_wallet", name: "The busiest wallet's share", label: "Busiest wallet", reason: "The busiest wallet made 99.0% of the last 7 days' volume and 100.0% of the last 24 hours'.", day: reading("warn", "100.0%"), week: reading("warn", "99.0%") },
    { fact: "top_three", name: "The three busiest wallets' share", label: "Busiest three", reason: "The three busiest wallets made 100.0% of the last 7 days' volume and 100.0% of the last 24 hours'.", day: reading("warn", "100.0%"), week: reading("warn", "100.0%") },
    {
      fact: "round_trips",
      name: "Round trips",
      label: "Round trips",
      reason: "99.0% of the last 7 days' volume and 100.0% of the last 24 hours' was in round trips: a wallet buying and selling back, or selling and buying back, within 10 minutes.",
      day: reading("warn", "100.0%"),
      week: reading("warn", "99.0%"),
    },
    {
      fact: "fresh_wallets",
      name: "Trades from fresh wallets",
      label: "Fresh wallets",
      reason: "10 of the last 7 days' 11 trades came from wallets Aviary first saw in those 7 days, and 10 of the last 24 hours' 10 from wallets first seen in those 24 hours.",
      day: reading("warn", "10 of 10"),
      week: reading("warn", "10 of 11"),
    },
  ],
});
const QUIET: OrganicTradingAbsent = { reason: "no trades", window_seconds: 604_800, every_minutes: 60 };
const LATE: OrganicTradingAbsent = { reason: "not counted yet", window_seconds: 604_800, every_minutes: 60 };
const answer = (organic: OrganicTrading | null, absent: OrganicTradingAbsent | null = organic ? null : QUIET) => ({ ...CanaryResults.parse(ANSWERS.tax_demo), organic_trading: organic, organic_trading_absent: absent });

describe("organic trading facts on Canary's card", () => {
  const html = renderToStaticMarkup(<CanaryCard canary={{ ok: true, value: answer(WASH) }} mints={MINTS} />);

  it("lists each fact's outcome and 7-day figure, named for a screen reader, with when Aviary counted them", () => {
    const list = html.match(/<ul[^>]*aria-label="How the last 7 days traded"[^>]*>(.*?)<\/ul>/)?.[1];
    expect(list).toBeDefined();
    expect([...list!.matchAll(/data-fact="([^"]+)"/g)].map((m) => m[1])).toEqual(["wallets", "top_wallet", "top_three", "round_trips", "fresh_wallets"]);
    expect(textOf(list!)).toBe("warn Wallets 2 warn Busiest wallet 99.0% warn Busiest three 100.0% warn Round trips 99.0% warn Fresh wallets 10 of 11");
    expect(textOf(html)).toContain("How the last 7 days traded, as counted 8 Dec 2026, 12:00 UTC:");
  });

  it("never adds the facts to the checks' marks or their tally", () => {
    // The tax demo's 16 checks about the market as it is; its If an authority acts part is counted in neither (CANARY-72).
    expect([...html.matchAll(/data-mark="/g)]).toHaveLength(16);
    expect(textOf(html)).toContain("12 pass 2 warn 0 fail 2 other");
  });

  it("says when the market had no trade in the last 7 days, or traded since Aviary last counted, apart from the marks as the facts are", () => {
    const quiet = renderToStaticMarkup(<CanaryCard canary={{ ok: true, value: answer(null) }} mints={MINTS} />);
    expect(textOf(quiet)).toContain("How the last 7 days traded: no trades Aviary indexed.");
    // The same container as the facts, whose rule and room set it apart from the marks.
    expect(quiet).toMatch(/<div class="[^"]*card[^"]*"><p[^>]*>How the last 7 days traded: no trades Aviary indexed\.<\/p><\/div>/);
    expect(textOf(renderToStaticMarkup(<CanaryCard canary={{ ok: true, value: answer(null, LATE) }} mints={MINTS} />))).toContain(
      "How the last 7 days traded: not counted yet; Aviary counts the trades every hour.",
    );
  });

  it("shows the facts even before Canary has run on the market", () => {
    const none = { ...answer(WASH), summary: null, results: [] };
    const text = textOf(renderToStaticMarkup(<CanaryCard canary={{ ok: true, value: none }} mints={MINTS} />));
    expect(text).toContain("Canary has not run on this market yet.");
    expect(text).toContain("warn Round trips 99.0%");
  });
});

describe("organic trading facts in Canary's checks", () => {
  const html = renderToStaticMarkup(<CanarySaw canary={answer(WASH)} mints={MINTS} />);
  const section = html.slice(html.lastIndexOf("<section", html.indexOf('aria-labelledby="how-the-trading-looks"')));

  it("follows Canary's results under its own heading, saying what it was counted from and in which mint", () => {
    expect(html.indexOf('aria-labelledby="how-the-trading-looks"')).toBeGreaterThan(html.indexOf('data-check="readable"'));
    expect(textOf(section)).toMatch(/^How the trading looks Counted from the trades Aviary indexed on 8 Dec 2026, 12:00 UTC, not run on a copy of the market; volume in SOL ?\./);
  });

  it("gives each fact its name, the API's sentence, and its outcome and figure over 24 hours and 7 days", () => {
    const row = section.match(/<div[^>]*data-fact="round_trips"[^>]*>(.*?)<\/dl><\/div>/)?.[1];
    expect(row).toBeDefined();
    expect(textOf(row!)).toBe(
      "Round trips 99.0% of the last 7 days' volume and 100.0% of the last 24 hours' was in round trips: a wallet buying and selling back, or selling and buying back, within 10 minutes. Last 7 days warn 99.0% Last 24 hours warn 100.0%",
    );
    expect([...section.matchAll(/data-fact="([^"]+)"/g)].map((m) => m[1])).toEqual(["wallets", "top_wallet", "top_three", "round_trips", "fresh_wallets"]);
  });

  it("says a sentence every fact shares once, above the facts, not on each (#308's newcomer test)", () => {
    const few = "The last 7 days' 8 trades and the last 24 hours' 3 are too few to read a pattern from.";
    const thin = OrganicTrading.parse({ ...WASH, facts: WASH.facts.map((f) => ({ ...f, reason: few })) });
    const shown = renderToStaticMarkup(<CanarySaw canary={answer(thin)} mints={MINTS} />);
    const part = textOf(shown.slice(shown.lastIndexOf("<section", shown.indexOf('aria-labelledby="how-the-trading-looks"'))));
    expect(part.split(few)).toHaveLength(2);
    expect(part.indexOf(few)).toBeLessThan(part.indexOf("Wallets that traded"));
    expect([...shown.matchAll(/data-fact="([^"]+)"/g)].map((m) => m[1])).toEqual(["wallets", "top_wallet", "top_three", "round_trips", "fresh_wallets"]);
  });

  it("says when the market had no trade in the last 7 days, or traded since Aviary last counted", () => {
    expect(textOf(renderToStaticMarkup(<CanarySaw canary={answer(null)} mints={MINTS} />))).toContain(
      "How the trading looks No trades Aviary indexed in the last 7 days, so there is nothing to count. Aviary counts them every hour.",
    );
    expect(textOf(renderToStaticMarkup(<CanarySaw canary={answer(null, LATE)} mints={MINTS} />))).toContain(
      "How the trading looks This market traded after Aviary last counted its trades, which it does every hour; its facts are here after the next count.",
    );
  });
});
