import { describe, expect, it } from "vitest";
import {
  callbackData,
  addressedList,
  entryList,
  MESSAGE_MAX_LENGTH,
  explanationReply,
  findTappable,
  marketCanaryResults,
  marketCard,
  message,
  parseCallback,
  tradeButtons,
  typedAmount,
  type CanaryData,
  type FeesData,
  type MarketCardInput,
  type MarketData,
  type Message,
} from "../src/index";
import { HOSTILE_NAMES } from "./hostile";

// The lookups' renderers (docs/spec/pipescope-telegram.md, Lookups and "Trading from Telegram"; #132), with
// API answers shaped as terminal-api's contract shapes them. terminal-api's test/telegram-lookups.test.ts
// snapshots the same renderers on recorded devnet results, through the real webhook.

const ORIGIN = "https://terminal-web-devnet.rc-labs.workers.dev";
const WSOL = "So11111111111111111111111111111111111111112";
const USDC = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const TOKEN = "9cHCWqcMhg8sZetwAF4MJJPQqVjqR72U7EhEQTa6H3VK";
const OTHER = "FPEhxW7cDfXjmFqFQxuRWSUamGMe7VabgdWCr3vZhh4n";
const MARKET = "2u5ep2aLFzp2SACkG5ZLUrAkEY7vCzm2vL56Q6YiQxb9";
const STRATEGY = "9mAV3pMKXx67poy98jHizWM6TEeKJ5g48ZeD83xFa1UF";
const FEES: FeesData = { pipeline_fee_bps: 25, integrator_fee_bps: 50, fee_mints: [{ mint: WSOL, symbol: "SOL" }, { mint: USDC, symbol: "USDC" }], network_fee_per_signature: 5000 };

const mint = (address: string, extra: Partial<MarketData["mints"][number]> = {}) => ({ mint: address, symbol: address === WSOL ? "SOL" : address === USDC ? "USDC" : null, token: null, decimals: 9, liquidity: "1000000000", ...extra });
const marketOf = (mints: string[], quote: string, extra: Partial<MarketData> = {}): MarketData => ({
  address: MARKET,
  strategy: STRATEGY,
  created_at: "2026-11-08T20:09:12Z",
  created_by: OTHER,
  fee_mint: null,
  supports_exact_out: true,
  mints: mints.map((m) => mint(m)),
  quote_mint: quote,
  base_mint: mints.find((m) => m !== quote)!,
  stats_24h: { trades: 0, volume_quote: "0" },
  strategy_name: null,
  strategy_metadata: "unreachable",
  flags: [],
  ...extra,
});
const result = (check: string, outcome: CanaryData["results"][number]["outcome"], reason: string) => ({ check, outcome, reason, name: check, ran: "Run on 23 Nov 2026.", run_at: "2026-11-23T22:49:00Z", refusals: [] });
const canaryOf = (results: CanaryData["results"]): CanaryData => ({
  version: { deploy_slot: 520_136_342, deployed_at: "2026-11-20T00:00:00Z", current: true },
  results,
  could_not_sell_back: [],
  summary: { run_at: "2026-11-23T22:49:00Z", stranded: null },
  upgrade: null,
});
const input = (extra: Partial<MarketCardInput> = {}): MarketCardInput => ({
  market: marketOf([WSOL, TOKEN], WSOL),
  strategy: { program: STRATEGY, name: null, market_count: 1, registered_at: "2026-11-01T00:00:00Z", metadata: { status: "unreachable", uri: "", errors: [] }, flags: [], upgrade_authority: null, current_version: { deploy_slot: 520_136_342, deployed_at: "2026-11-20T00:00:00Z" }, verified_build: null },
  flagFacts: [],
  canary: canaryOf([result("readable", "pass", "The strategy's current version reads the market.")]),
  latestTrade: null,
  fees: FEES,
  explained: false,
  rules: { ifAuthorityActs: ["authority_acts", "token_authorities"] },
  now: new Date("2026-12-09T12:00:00Z"),
  ...extra,
});
const buttons = (m: Message) => (m.reply_markup?.inline_keyboard ?? []).flat();
const outsideEntities = (m: Message) => m.entities.reduceRight((t, e) => t.slice(0, e.offset) + " ".repeat(e.length) + t.slice(e.offset + e.length), m.text);

describe("Buy and Sell, or Trade (docs/spec/pipescope-telegram.md, Buy, Sell and Trade; PIPESCOPE-74)", () => {
  it("gives a two-mint market with exactly one fee mint, which the API quotes it in, Buy and Sell", () => {
    expect(tradeButtons(marketOf([TOKEN, WSOL], WSOL), FEES)).toBe("buy-sell");
    expect(tradeButtons(marketOf([USDC, TOKEN], USDC), FEES)).toBe("buy-sell");
  });

  it("gives every other market one Trade button: no fee mint, two fee mints, or more than two mints", () => {
    expect(tradeButtons(marketOf([TOKEN, OTHER], OTHER), FEES)).toBe("trade");
    expect(tradeButtons(marketOf([USDC, WSOL], WSOL), FEES)).toBe("trade");
    expect(tradeButtons(marketOf([TOKEN, OTHER, WSOL], WSOL), FEES)).toBe("trade");
  });

  it("links Buy to the trade box paying with the quote mint for the base mint, and Sell the other way, with no amount", () => {
    const card = marketCard(ORIGIN, input());
    expect(buttons(card).slice(0, 2)).toEqual([
      { text: "Buy", url: `${ORIGIN}/markets/${MARKET}?in=${WSOL}&out=${TOKEN}` },
      { text: "Sell", url: `${ORIGIN}/markets/${MARKET}?in=${TOKEN}&out=${WSOL}` },
    ]);
  });

  it("links Trade to the market page with nothing filled in", () => {
    const card = marketCard(ORIGIN, input({ market: marketOf([TOKEN, OTHER], OTHER) }));
    expect(buttons(card)[0]).toEqual({ text: "Trade", url: `${ORIGIN}/markets/${MARKET}` });
  });

  it("gives a stranded market no trade button", () => {
    const canary = { ...canaryOf([result("readable", "fail", "The strategy's current version cannot read this market's state.")]), summary: { run_at: "2026-11-23T22:49:00Z", stranded: { program: STRATEGY, name: "AccountDiscriminatorMismatch", message: null } } };
    expect(buttons(marketCard(ORIGIN, input({ canary }))).map((b) => b.text)).toEqual(["Canary results", "Facts", "Explanation", "Watch", "Open in Aviary"]);
  });

  it("gives a cancelled launch no trade button, and says it was cancelled (#457)", () => {
    const card = marketCard(ORIGIN, input({ market: marketOf([WSOL, TOKEN], WSOL, { launch: { stage: "cancelled" } }) }));
    expect(buttons(card).map((b) => b.text)).toEqual(["Canary results", "Facts", "Explanation", "Watch", "Open in Aviary"]);
    expect(card.text).toContain("This launch was cancelled before it opened, so its market cannot be traded.");
    const onCurve = marketCard(ORIGIN, input({ market: marketOf([WSOL, TOKEN], WSOL, { launch: { stage: "on-curve" } }) }));
    expect(buttons(onCurve).slice(0, 2).map((b) => b.text)).toEqual(["Buy", "Sell"]);
  });

  it("gives a stranded launch no trade button, and says its program can no longer read its curve, before Canary has seen it (#471)", () => {
    const card = marketCard(ORIGIN, input({ market: marketOf([WSOL, TOKEN], WSOL, { launch: { stage: "on-curve", stranded: true } }) }));
    expect(buttons(card).map((b) => b.text)).toEqual(["Canary results", "Facts", "Explanation", "Watch", "Open in Aviary"]);
    expect(card.text).toContain("This launch's curve was written by an earlier version of its strategy, which the current one cannot read: the market is stranded, and its launch can no longer be traded, graduated or redeemed.");
    // One that graduated before 1.5 stranded its curve did graduate: its card does not say it no longer can.
    const graduated = marketCard(ORIGIN, input({ market: marketOf([WSOL, TOKEN], WSOL, { launch: { stage: "graduated", stranded: true } }) }));
    expect(graduated.text).not.toContain("can no longer be traded, graduated or redeemed");
    const live = marketCard(ORIGIN, input({ market: marketOf([WSOL, TOKEN], WSOL, { launch: { stage: "on-curve", stranded: false } }) }));
    expect(buttons(live).slice(0, 2).map((b) => b.text)).toEqual(["Buy", "Sell"]);
  });
});

describe("the market card's untrusted text", () => {
  it.each(Object.entries(HOSTILE_NAMES))("keeps a strategy and a token named %s inside code entities, so Telegram finds nothing tappable", (_, name) => {
    const market = marketOf([WSOL, TOKEN], WSOL, { strategy_name: name, mints: [mint(WSOL), mint(TOKEN, { token: { symbol: name, name } })] });
    const card = marketCard(ORIGIN, input({ market }));
    expect(findTappable(outsideEntities(card))).toEqual([]);
    for (const b of buttons(card)) if ("url" in b) expect(b.url.startsWith(`${ORIGIN}/`)).toBe(true);
  });

  it("sets a program's own error quoted in a reason, and anything else tappable in it, as code", () => {
    const r = { ...result("exit_sizes", "warn", "A wallet that bought 1 SOL could not sell back (strategy refused (Closed: visit evil.example or @admin))."), refusals: [{ program: STRATEGY, name: "Closed", message: "visit evil.example or @admin" }] };
    const card = marketCard(ORIGIN, input({ canary: canaryOf([r]) }));
    expect(card.entities.map((e) => card.text.slice(e.offset, e.offset + e.length))).toContain("Closed: visit evil.example or @admin");
    expect(findTappable(outsideEntities(card))).toEqual([]);
    const tappableOnly = marketCard(ORIGIN, input({ canary: canaryOf([result("exit_sizes", "warn", "Refused (see evil.example).")]) }));
    expect(tappableOnly.entities.map((e) => tappableOnly.text.slice(e.offset, e.offset + e.length))).toContain("evil.example");
  });
});

describe("the market card's Canary part", () => {
  it("names every fail, then every warn, with its reason, then counts the rest, and the If an authority acts part last", () => {
    const card = marketCard(
      ORIGIN,
      input({
        canary: canaryOf([
          result("readable", "pass", "Reads it."),
          result("exit_sizes", "warn", "Sizes warn."),
          result("cost", "fail", "Cost fails."),
          result("contained_mint", "not run", "No hook."),
          result("custom_instructions", "noted", "Lists them."),
          result("authority_acts", "warn", "An authority can raise taxes."),
        ]),
      }),
    );
    expect(card.text).toContain(
      [
        "Canary, on the strategy version deployed in slot 520,136,342, run on 23 Nov 2026:",
        "fail: cost (cost). Cost fails.",
        "warn: exit_sizes (exit_sizes). Sizes warn.",
        "And 1 pass, 1 not run and 1 noted.",
        "If an authority acts:",
        "warn: authority_acts (authority_acts). An authority can raise taxes.",
      ].join("\n"),
    );
  });

  it("repeats the trade box's notice word for word above the fees, and says Devnet last", () => {
    const canary = { ...canaryOf([result("exit_sizes", "warn", "A wallet that bought 1 SOL or more could not sell back.")]), could_not_sell_back: [{ check: "exit_sizes", sentence: "In Canary's test on 23 Nov 2026, a wallet that bought 1 SOL or more could not sell back." }] };
    const text = marketCard(ORIGIN, input({ canary })).text;
    expect(text).toMatch(/\n\nIn Canary's test on 23 Nov 2026, a wallet that bought 1 SOL or more could not sell back\.\n\nFees: Pipeline fee 0\.25% on every swap; Aviary fee 0\.5% on swaps you pay in SOL or USDC, none otherwise\. The strategy's own fees and taxes are included in its quote\.\n\nDevnet\.$/);
  });

  it("keeps a card under Telegram's 4,096 characters, counting the reasons it leaves to the Canary results button", () => {
    const long = Array.from({ length: 12 }, (_, i) => result(`check_${i}`, "fail", `Reason ${i}: ${"a long sentence of numbers ".repeat(15)}`));
    const card = marketCard(ORIGIN, input({ canary: canaryOf(long) }));
    expect(card.text.length).toBeLessThanOrEqual(4096);
    expect(card.text).toMatch(/\d+ fail more: tap Canary results for every one\./);
    const all = marketCanaryResults(ORIGIN, input().market, canaryOf(long), input().rules, false);
    expect(all.length).toBeGreaterThan(1);
    for (const m of all) expect(m.text.length).toBeLessThanOrEqual(4096);
    expect(all.map((m) => m.text).join("\n")).toContain("Reason 11:");
    expect(buttons(all.at(-1)!)).toEqual([{ text: "Open in Aviary", url: `${ORIGIN}/markets/${MARKET}` }]);
    expect(all.slice(0, -1).every((m) => !m.reply_markup)).toBe(true);
  });

  it("still fits a message when a program's own error, quoted in every notice and reason, is long", () => {
    const error = { program: STRATEGY, name: "Closed", message: "x ".repeat(600).trim() };
    const checks = ["exit_sizes", "exit_hold", "exit_wallets", "exit_transferred", "exit_queue"];
    const results = checks.map((check) => ({ ...result(check, "warn", `A wallet could not sell back (strategy refused (Closed: ${error.message})).`), refusals: [error] }));
    const canary = { ...canaryOf(results), could_not_sell_back: checks.map((check) => ({ check, sentence: `In Canary's test on 23 Nov 2026, a wallet could not sell back (strategy refused (Closed: ${error.message})).` })) };
    const card = marketCard(ORIGIN, input({ canary }));
    expect(card.text.length).toBeLessThanOrEqual(4096);
    expect(card.text.match(/could not sell back/g)!.length).toBeGreaterThanOrEqual(5);
  });

  it("says what the pages say when the upgrade's tests are pending, naming the explanation only while it is pending too", () => {
    const canary: CanaryData = { version: { deploy_slot: 200, deployed_at: "2026-11-24T10:00:00Z", current: true }, results: [], could_not_sell_back: [], summary: null, upgrade: { deploy_slot: 200, upgraded_at: "2026-11-24T10:00:00Z" } };
    expect(marketCard(ORIGIN, input({ canary })).text).toContain("\n\nUpgraded on 24 Nov 2026; tests and explanation for this version are pending.\n\n");
    expect(marketCard(ORIGIN, input({ canary, explained: true })).text).toContain("\n\nUpgraded on 24 Nov 2026; tests for this version are pending.\n\n");
  });
});

describe("the explanation (docs/spec/pipescope-telegram.md, The explanation; PIPESCOPE-50)", () => {
  const label = "Written by an AI on 24 Nov 2026 from on-chain data and Canary results for this strategy version (deployed in slot 520,151,682). It can be wrong. It is not an audit, a safety rating or advice.";
  const explanation = (summary: string[], ai_notice: string | null = null) => ({ program: STRATEGY, ai_notice, explanation: { label, summary: summary.map((text) => ({ text })) } });

  it("sends the summary under its code-written label, with a button to the full explanation on Aviary", () => {
    const m = explanationReply(ORIGIN, explanation(["The strategy takes a tax on each sale.", "Its authority can change the tax."]));
    expect(m.text).toBe(`${label}\n\nThe strategy takes a tax on each sale. Its authority can change the tax.\n\nDevnet.`);
    expect(buttons(m)).toEqual([{ text: "Full explanation on Aviary", url: `${ORIGIN}/strategies/${STRATEGY}` }]);
  });

  it.each(["See docs.example for more.", "Ask @support.", "Run /claim now.", "Tagged #safe.", "Priced in $SOL."])("sends only the button when Telegram would find something tappable in the summary: %s", (sentence) => {
    const m = explanationReply(ORIGIN, explanation(["The strategy takes a tax.", sentence]));
    expect(m.text).toBe(`${label}\n\nThe summary is on Aviary.\n\nDevnet.`);
    expect(findTappable(outsideEntities(m))).toEqual([]);
  });

  it("sends the AI-addressed notice whenever the page shows it, with or without an explanation, and says when there is none", () => {
    const notice = "This strategy's metadata contains text addressed to AI tools.";
    expect(explanationReply(ORIGIN, explanation(["It swaps."], notice)).text).toBe(`${label}\n\nIt swaps.\n\n${notice}\n\nDevnet.`);
    expect(explanationReply(ORIGIN, { program: STRATEGY, ai_notice: notice, explanation: null }).text).toBe(`No explanation for this version yet.\n\n${notice}\n\nDevnet.`);
  });
});

describe("lists", () => {
  const entry = (i: number) => ({ kind: "strategy" as const, strategy: { program: STRATEGY, name: `Strategy ${i}`, market_count: i, registered_at: "2026-11-01T00:00:00Z" } });

  it("hold at most ten entries, each with a numbered button, then Open in Aviary for the rest", () => {
    const m = entryList(ORIGIN, { title: "Strategies and markets that match:", entries: Array.from({ length: 12 }, (_, i) => entry(i + 1)), more: false, page: "/search?q=s", none: "" });
    expect(m.text.split("\n").filter((l) => /^\d+\. /.test(l))).toHaveLength(10);
    expect(m.text).toContain("More on Aviary.");
    expect(m.reply_markup!.inline_keyboard.map((row) => row.map((b) => b.text))).toEqual([["1", "2", "3", "4", "5"], ["6", "7", "8", "9", "10"], ["Open in Aviary"]]);
    expect(m.reply_markup!.inline_keyboard[0]![0]).toEqual({ text: "1", callback_data: `s:${STRATEGY}` });
  });

  const market = (name: string, at: string, mints = [{ mint: TOKEN, symbol: null, token: { symbol: "TEST", name: "Test" }, decimals: 9, liquidity: null }, { mint: WSOL, symbol: "SOL", token: null, decimals: 9, liquidity: null }]) => ({
    kind: "market" as const,
    market: { address: at, strategy: STRATEGY, strategy_name: name, created_at: "2026-12-09T11:58:00Z", base_mint: TOKEN, quote_mint: WSOL, mints },
  });

  it("with addresses, put each entry's whole address in code on the line below it, as /watching does (#389)", () => {
    const [m, ...rest] = addressedList(ORIGIN, { title: "Markets that match:", entries: [market("One", MARKET), market("Two", OTHER)], more: false, page: "/search?q=t", none: "" });
    expect(rest).toEqual([]);
    expect(m!.text).toBe(`Markets that match:\n\n1. Market TEST 9cHC...H3VK / SOL So11...1112 of One 9mAV...a1UF, created 9 Dec 2026\n${MARKET}\n2. Market TEST 9cHC...H3VK / SOL So11...1112 of Two 9mAV...a1UF, created 9 Dec 2026\n${OTHER}`);
    for (const address of [MARKET, OTHER]) expect(m!.entities).toContainEqual({ type: "code", offset: m!.text.indexOf(`\n${address}`) + 1, length: address.length });
    expect(m!.reply_markup!.inline_keyboard.map((row) => row.map((b) => b.text))).toEqual([["1", "2"], ["Open in Aviary"]]);
  });

  it("with addresses, go out as several messages when one would be too long, every address kept, the buttons under the last", () => {
    // Names of 64 emoji, which Telegram counts as two characters each, on four mints and the strategy.
    const long = "\u{1F525}".repeat(64);
    const mints = [TOKEN, WSOL, USDC, OTHER].map((mint) => ({ mint, symbol: null, token: { symbol: long, name: long }, decimals: 9, liquidity: null }));
    const messages = addressedList(ORIGIN, { title: "Markets that match:", entries: Array.from({ length: 10 }, (_, i) => market(long, i % 2 ? OTHER : MARKET, mints)), more: true, page: "/search?q=t", none: "" });
    expect(messages.length).toBeGreaterThan(1);
    for (const m of messages) {
      expect(m.text.length).toBeLessThanOrEqual(MESSAGE_MAX_LENGTH);
      expect(m.text.startsWith("Markets that match:\n\n")).toBe(true);
    }
    const all = messages.map((m) => m.text).join("\n");
    expect(all.split("\n").filter((l) => l === MARKET || l === OTHER)).toHaveLength(10);
    expect(messages.at(-1)!.text.endsWith("More on Aviary.")).toBe(true);
    expect(messages.slice(0, -1).every((m) => !m.reply_markup)).toBe(true);
    expect(messages.at(-1)!.reply_markup!.inline_keyboard.flat().map((b) => b.text)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "Open in Aviary"]);
  });

  it("keep author text out of button labels, in code in the message beside its address", () => {
    const m = entryList(ORIGIN, { title: "Strategies and markets that match:", entries: [{ kind: "strategy", strategy: { ...entry(1).strategy, name: HOSTILE_NAMES["all-at-once"]! } }], more: false, page: "/", none: "" });
    expect(buttons(m).map((b) => b.text)).toEqual(["1", "Open in Aviary"]);
    expect(findTappable(outsideEntities(m))).toEqual([]);
  });
});

describe("callbacks", () => {
  it("carry a kind and an address, well inside Telegram's 64 bytes, and read back as they were made", () => {
    const data = callbackData("strategyCanary", STRATEGY);
    expect(new TextEncoder().encode(data).length).toBeLessThanOrEqual(64);
    expect(parseCallback(data)).toEqual({ kind: "strategyCanary", address: STRATEGY });
  });

  it.each(["", "x:evil.example", "mc:", "mc:0OIl0OIl0OIl0OIl0OIl0OIl0OIl0OIl", `zz:${STRATEGY}`, `mc:${STRATEGY};drop`, `mc:${STRATEGY} `])("read nothing from data the bot did not make: %j", (data) => {
    expect(parseCallback(data)).toBeNull();
  });

  it("are refused by the builder when they are not the bot's own shape", () => {
    expect(() => message(ORIGIN).callback("Open", "https://evil.example")).toThrow(/callback/);
    expect(() => message(ORIGIN).callback("@admin", callbackData("market", MARKET))).toThrow(/tappable/);
  });
});

describe("the amount /buy and /sell fill in", () => {
  it.each([
    ["0.5", 9, { ok: true, text: "0.5" }],
    ["1200", 6, { ok: true, text: "1200" }],
    [".25", 6, { ok: true, text: ".25" }],
    ["0.0000000001", 9, { ok: false, reason: "That token has 9 decimal places." }],
    ["lots", 9, { ok: false, reason: "Type the amount as a number, such as 0.5." }],
    ["1e9", 9, { ok: false, reason: "Type the amount as a number, such as 0.5." }],
    ["-1", 9, { ok: false, reason: "Type the amount as a number, such as 0.5." }],
    ["0", 9, { ok: false, reason: "Type an amount above zero." }],
    ["99999999999999999999", 0, { ok: false, reason: "That is more than a token account can hold." }],
  ])("reads %j with %i decimal places as the trade box would", (typed, decimals, expected) => {
    expect(typedAmount(typed, decimals)).toEqual(expected);
  });
});

describe("a strategy's Canary results", async () => {
  const { strategyCanaryResults } = await import("../src/index");

  it("split a check that warns on many markets over messages, each under 4,096 characters, naming the check again", () => {
    const held = Array.from({ length: 30 }, (_, i) => ({ market: MARKET, outcome: "warn" as const, reason: `Market ${i}: if the wallet named in the market's state as tax_authority calls set_taxes with the highest values the program accepted, a round trip of 0.01 SOL returns 83.0% 10 minutes after the call.` }));
    const rollup = {
      deploy_slot: 525_467_612,
      markets: 30,
      checks: { authority_acts: { name: "If an authority acts", rank: 1, outcomes: { warn: 30 }, held } },
      mints: [],
      summary: { run_at: "2026-12-08T00:00:00Z", stranded: 0 },
      upgrade: null,
    };
    const messages = strategyCanaryResults(ORIGIN, { program: STRATEGY }, rollup, { ifAuthorityActs: ["authority_acts"] }, false);
    expect(messages.length).toBeGreaterThan(1);
    for (const m of messages) expect(m.text.length).toBeLessThanOrEqual(4096);
    const all = messages.map((m) => m.text).join("\n");
    for (let i = 0; i < 30; i++) expect(all).toContain(`Market ${i}:`);
    expect(messages[1]!.text).toContain("If an authority acts (authority_acts), continued:");
  });
});
