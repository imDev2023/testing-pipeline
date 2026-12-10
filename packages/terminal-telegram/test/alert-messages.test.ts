import { describe, expect, it } from "vitest";
import {
  ALERT_HEADINGS,
  findTappable,
  forChannel,
  marketCard,
  MESSAGE_MAX_LENGTH,
  strategyCard,
  upgradeResults,
  type MarketCardInput,
  type Message,
  type StrategyCardInput,
  type UpgradeResultsInput,
} from "../src/index";
import { HOSTILE_NAMES } from "./hostile";

// The alerts' messages (docs/spec/pipescope-telegram.md, "What is sent", The channel; PIPESCOPE-44,
// PIPESCOPE-48, PIPESCOPE-51; #133): a new market's alert is its card and a new strategy's or an upgrade's
// the strategy's card, each opened by a line that says what happened; an upgrade's results follow as a
// second message naming every outcome that changed from the previous version, or that none did.
const ORIGIN = "https://terminal-web-devnet.rc-labs.workers.dev";
const WSOL = "So11111111111111111111111111111111111111112";
const TOKEN = "9cHCWqcMhg8sZetwAF4MJJPQqVjqR72U7EhEQTa6H3VK";
const MARKET = "2u5ep2aLFzp2SACkG5ZLUrAkEY7vCzm2vL56Q6YiQxb9";
const MARKET_2 = "FPEhxW7cDfXjmFqFQxuRWSUamGMe7VabgdWCr3vZhh4n";
const STRATEGY = "9mAV3pMKXx67poy98jHizWM6TEeKJ5g48ZeD83xFa1UF";
const RULES = { ifAuthorityActs: ["authority_acts", "token_authorities"] };
const STRATEGY_DATA = {
  program: STRATEGY,
  name: "Outside builder",
  market_count: 2,
  registered_at: "2026-11-01T00:00:00Z",
  metadata: { status: "valid", uri: "", errors: [] },
  flags: [],
  upgrade_authority: null,
  current_version: { deploy_slot: 520_136_342, deployed_at: "2026-11-20T00:00:00Z" },
  verified_build: null,
};
const marketInput = (extra: Partial<MarketCardInput> = {}): MarketCardInput => ({
  market: {
    address: MARKET,
    strategy: STRATEGY,
    created_at: "2026-12-09T11:58:00Z",
    created_by: TOKEN,
    fee_mint: null,
    supports_exact_out: true,
    mints: [
      { mint: TOKEN, symbol: null, token: { symbol: "TEST", name: "Test" }, decimals: 9, liquidity: "1000000000" },
      { mint: WSOL, symbol: "SOL", token: null, decimals: 9, liquidity: "2000000000" },
    ],
    quote_mint: WSOL,
    base_mint: TOKEN,
    stats_24h: { trades: 0, volume_quote: "0" },
    strategy_name: "Outside builder",
    strategy_metadata: "valid",
    flags: [],
  },
  strategy: STRATEGY_DATA,
  flagFacts: [],
  canary: { version: { deploy_slot: 520_136_342, deployed_at: "2026-11-20T00:00:00Z", current: true }, results: [], could_not_sell_back: [], summary: null, upgrade: null },
  latestTrade: null,
  fees: { pipeline_fee_bps: 25, integrator_fee_bps: 50, fee_mints: [{ mint: WSOL, symbol: "SOL" }], network_fee_per_signature: 5000 },
  explained: false,
  rules: RULES,
  now: new Date("2026-12-09T12:03:00Z"),
  ...extra,
});
const strategyInput = (extra: Partial<StrategyCardInput> = {}): StrategyCardInput => ({ strategy: STRATEGY_DATA, rollup: null, explained: false, rules: RULES, ...extra });
const outsideEntities = (m: Message) => m.entities.reduceRight((t, e) => t.slice(0, e.offset) + " ".repeat(e.length) + t.slice(e.offset + e.length), m.text);

describe("an alert's opening line", () => {
  it("opens a new market's card, with every entity still on its own text", () => {
    const plain = marketCard(ORIGIN, marketInput());
    const alert = marketCard(ORIGIN, marketInput({ heading: ALERT_HEADINGS.newMarket }));
    expect(alert.text).toBe(`New market on Pipeline, with Canary's first results.\n\n${plain.text}`);
    expect(alert.entities.map((e) => alert.text.slice(e.offset, e.offset + e.length))).toEqual(plain.entities.map((e) => plain.text.slice(e.offset, e.offset + e.length)));
  });

  it("says a new market's tests are pending when its first run had not finished in time (PIPESCOPE-48)", () => {
    const alert = marketCard(ORIGIN, marketInput({ heading: ALERT_HEADINGS.newMarketPending }));
    expect(alert.text.startsWith("New market on Pipeline. Canary's tests of it are pending.\n\n")).toBe(true);
    expect(alert.text).toContain("Canary has not run on this market yet.");
  });

  it("opens a new strategy's card and an upgrade's", () => {
    expect(strategyCard(ORIGIN, strategyInput({ heading: ALERT_HEADINGS.newStrategy })).text.startsWith("New strategy registered with Pipeline.\n\nStrategy ")).toBe(true);
    const upgraded = strategyCard(ORIGIN, strategyInput({ heading: ALERT_HEADINGS.upgrade, rollup: { deploy_slot: 530_000_000, markets: 0, checks: {}, mints: [], summary: null, upgrade: { deploy_slot: 530_000_000, upgraded_at: "2026-12-09T12:00:00Z" } } }));
    expect(upgraded.text.startsWith("Strategy upgraded: a new version is deployed.\n\n")).toBe(true);
    expect(upgraded.text).toContain("Upgraded on 9 Dec 2026; tests and explanation for this version are pending.");
  });

  it("keeps a card with its opening line inside one message, cutting reasons as a card does", () => {
    const reason = "A wallet could not sell back the reference size because the strategy refused it, with a long reason. ".repeat(4);
    const results = Array.from({ length: 60 }, (_, i) => ({ check: `check_${i}`, outcome: "fail" as const, reason, name: `Check ${i}`, ran: "", run_at: "2026-12-09T12:00:00Z", refusals: [] }));
    const canary = { version: { deploy_slot: 520_136_342, deployed_at: null, current: true }, results, could_not_sell_back: [], summary: { run_at: "2026-12-09T12:00:00Z", stranded: null }, upgrade: null };
    const alert = marketCard(ORIGIN, marketInput({ canary, heading: ALERT_HEADINGS.newMarket }));
    expect(alert.text.length).toBeLessThanOrEqual(MESSAGE_MAX_LENGTH);
    expect(alert.text).toContain("more: tap Canary results for every one.");
  });
});

describe("a message for the channel", () => {
  it("keeps only its link buttons, since a press in a channel would post in it", () => {
    const card = marketCard(ORIGIN, marketInput({ heading: ALERT_HEADINGS.newMarket }));
    const posted = forChannel(card);
    expect(posted.text).toBe(card.text);
    expect(posted.reply_markup!.inline_keyboard.flat().map((b) => b.text)).toEqual(["Buy", "Sell", "Open in Aviary"]);
    expect(posted.reply_markup!.inline_keyboard.every((row) => row.length > 0)).toBe(true);
    expect(forChannel({ ...card, reply_markup: { inline_keyboard: [[{ text: "Facts", callback_data: `mf:${MARKET}` }]] } }).reply_markup).toBeUndefined();
  });
});

describe("an upgrade's results", () => {
  const results = (extra: Partial<UpgradeResultsInput> = {}): UpgradeResultsInput => ({
    strategy: { program: STRATEGY, name: "Outside builder" },
    version: { deploy_slot: 530_000_000, deployed_at: "2026-12-09T12:00:00Z" },
    previousSlot: 520_136_342,
    markets: 2,
    failed: 0,
    changes: [],
    ...extra,
  });

  it("says when no outcome changed", () => {
    expect(upgradeResults(ORIGIN, results()).text).toMatchInlineSnapshot(`
      "Canary finished on the new version of Outside builder 9mAV...a1UF, deployed in slot 530,000,000 on 9 Dec 2026.

      No outcome changed from the version deployed in slot 520,136,342, on its 2 markets.

      Devnet."
    `);
  });

  it("names every outcome that changed, market by market, with the market's mints", () => {
    const m = upgradeResults(
      ORIGIN,
      results({
        failed: 1,
        changes: [
          { market: MARKET, mints: [{ mint: TOKEN, symbol: null, token: { symbol: "TEST", name: null } }, { mint: WSOL, symbol: "SOL", token: null }], checks: [{ check: "exit_sizes", name: "Selling back each size", from: "pass", to: "warn" }, { check: "readable", name: "Readable", from: "pass", to: "fail" }] },
          { market: MARKET_2, mints: [], checks: [{ check: "cost", name: "The cost of an ordinary trade", from: null, to: "fail" }] },
        ],
      }),
    );
    expect(m.text).toMatchInlineSnapshot(`
      "Canary finished on the new version of Outside builder 9mAV...a1UF, deployed in slot 530,000,000 on 9 Dec 2026.

      Changed from the version deployed in slot 520,136,342:
      TEST 9cHC...H3VK / SOL So11...1112, market 2u5e...Qxb9:
      Selling back each size (exit_sizes): pass, now warn.
      Readable (readable): pass, now fail. Its strategy's new version cannot read it: the market is stranded.
      Market FPEh...hh4n:
      The cost of an ordinary trade (cost): not run before, now fail.

      Aviary could not run 1 of its 2 markets.

      Devnet."
    `);
    expect(m.reply_markup!.inline_keyboard.flat()).toEqual([{ text: "Open in Aviary", url: `${ORIGIN}/strategies/${STRATEGY}` }]);
  });

  it("keeps author text in code and fits one message however many changed", () => {
    for (const name of Object.values(HOSTILE_NAMES)) {
      const m = upgradeResults(ORIGIN, results({ strategy: { program: STRATEGY, name }, changes: [{ market: MARKET, mints: [{ mint: TOKEN, symbol: null, token: { symbol: name, name } }], checks: [{ check: "cost", name: "Cost", from: "pass", to: "fail" }] }] }));
      expect(findTappable(outsideEntities(m))).toEqual([]);
    }
    const many = Array.from({ length: 400 }, () => ({ market: MARKET, mints: [], checks: [{ check: "exit_sizes", name: "Selling back each size", from: "pass" as const, to: "warn" as const }] }));
    const m = upgradeResults(ORIGIN, results({ markets: 400, changes: many }));
    expect(m.text.length).toBeLessThanOrEqual(MESSAGE_MAX_LENGTH);
    expect(m.text).toMatch(/And \d+ more markets changed: every result is on Aviary\./);
  });
});
