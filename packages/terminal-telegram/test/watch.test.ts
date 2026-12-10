import { describe, expect, it } from "vitest";
import {
  ALERT_HEADINGS,
  ANSWERED,
  callbackData,
  findTappable,
  forChannel,
  marketCard,
  MESSAGE_MAX_LENGTH,
  outcomeChanged,
  parseCallback,
  parseWatchingPage,
  strategyCard,
  unwatchReply,
  upgradeResults,
  watchFull,
  watchingReply,
  watchReply,
  withWatchButton,
  type ListEntry,
  type MarketCardInput,
  type Message,
  type OutcomeChangeInput,
  type UpgradeResultsInput,
} from "../src/index";
import { HOSTILE_NAMES } from "./hostile";

// The watch list (docs/spec/pipescope-telegram.md, Commands, "A chat's own alerts", "What is sent";
// PIPESCOPE-44, PIPESCOPE-56, PIPESCOPE-57; #134): the Watch button under every card, the replies of
// /watch, /unwatch and /watching, an upgrade's results naming only the markets a chat watches, and a
// watched market's changed Canary outcome.
const ORIGIN = "https://terminal-web-devnet.rc-labs.workers.dev";
const WSOL = "So11111111111111111111111111111111111111112";
const TOKEN = "9cHCWqcMhg8sZetwAF4MJJPQqVjqR72U7EhEQTa6H3VK";
const MARKET = "2u5ep2aLFzp2SACkG5ZLUrAkEY7vCzm2vL56Q6YiQxb9";
const MARKET_2 = "FPEhxW7cDfXjmFqFQxuRWSUamGMe7VabgdWCr3vZhh4n";
const STRATEGY = "9mAV3pMKXx67poy98jHizWM6TEeKJ5g48ZeD83xFa1UF";
const RULES = { ifAuthorityActs: ["authority_acts", "token_authorities"] };
const MINTS = [
  { mint: TOKEN, symbol: null, token: { symbol: "TEST", name: "Test" } },
  { mint: WSOL, symbol: "SOL", token: null },
];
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
const MARKET_DATA = {
  address: MARKET,
  strategy: STRATEGY,
  created_at: "2026-12-09T11:58:00Z",
  created_by: TOKEN,
  fee_mint: null,
  supports_exact_out: true,
  mints: MINTS.map((m) => ({ ...m, decimals: 9, liquidity: "1000000000" })),
  quote_mint: WSOL,
  base_mint: TOKEN,
  stats_24h: { trades: 0, volume_quote: "0" },
  strategy_name: "Outside builder",
  strategy_metadata: "valid",
  flags: [],
};
const marketInput = (extra: Partial<MarketCardInput> = {}): MarketCardInput => ({
  market: MARKET_DATA,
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
const buttons = (m: Message) => (m.reply_markup?.inline_keyboard ?? []).map((row) => row.map((b) => b.text));
const outsideEntities = (m: Message) => m.entities.reduceRight((t, e) => t.slice(0, e.offset) + " ".repeat(e.length) + t.slice(e.offset + e.length), m.text);
const commandsIn = (m: Message) => m.entities.filter((e) => e.type === "bot_command").map((e) => m.text.slice(e.offset, e.offset + e.length));
const marketEntry: ListEntry = { kind: "market", market: MARKET_DATA };
const strategyEntry: ListEntry = { kind: "strategy", strategy: STRATEGY_DATA };

describe("the Watch button", () => {
  it("is a callback the bot reads back, with Unwatch beside it, and nothing else of that shape", () => {
    expect(callbackData("watch", MARKET)).toBe(`w:${MARKET}`);
    expect(callbackData("unwatch", STRATEGY)).toBe(`u:${STRATEGY}`);
    expect(parseCallback(`w:${MARKET}`)).toEqual({ kind: "watch", address: MARKET });
    expect(parseCallback(`u:${MARKET}`)).toEqual({ kind: "unwatch", address: MARKET });
    expect(parseCallback("w:not-an-address")).toBeNull();
  });

  it("sits under a market's card and a strategy's, beside Open in Aviary, and the channel's copy drops it", () => {
    const market = marketCard(ORIGIN, marketInput());
    expect(buttons(market)).toEqual([["Buy", "Sell"], ["Canary results", "Facts", "Explanation"], ["Watch", "Open in Aviary"]]);
    expect(market.reply_markup!.inline_keyboard[2]![0]).toEqual({ text: "Watch", callback_data: `w:${MARKET}` });
    const strategy = strategyCard(ORIGIN, { strategy: STRATEGY_DATA, rollup: null, explained: false, rules: RULES });
    expect(buttons(strategy)).toEqual([["Markets", "Canary results"], ["Facts", "Explanation"], ["Watch", "Open in Aviary"]]);
    expect(strategy.reply_markup!.inline_keyboard[2]![0]).toEqual({ text: "Watch", callback_data: `w:${STRATEGY}` });
    expect(buttons(forChannel(market))).toEqual([["Buy", "Sell"], ["Open in Aviary"]]);
    expect(buttons(forChannel(strategy))).toEqual([["Open in Aviary"]]);
  });
});

describe("a pressed Watch or Unwatch button", () => {
  it("becomes the other on the message it was pressed on, leaving every other button as it was", () => {
    const card = marketCard(ORIGIN, marketInput());
    const watching = withWatchButton(card.reply_markup, MARKET, true)!;
    expect(watching.inline_keyboard.map((row) => row.map((b) => b.text))).toEqual([["Buy", "Sell"], ["Canary results", "Facts", "Explanation"], ["Unwatch", "Open in Aviary"]]);
    expect(watching.inline_keyboard[2]![0]).toEqual({ text: "Unwatch", callback_data: `u:${MARKET}` });
    expect(withWatchButton(watching, MARKET, false)).toEqual(card.reply_markup);
  });

  it("changes nothing on a message without that address's button, or already showing what it should", () => {
    const card = marketCard(ORIGIN, marketInput());
    expect(withWatchButton(card.reply_markup, MARKET_2, true)).toBeNull();
    expect(withWatchButton(card.reply_markup, MARKET, false)).toBeNull();
    expect(withWatchButton(undefined, MARKET, true)).toBeNull();
  });
});

describe("the watch list's commands", () => {
  it("are answered, and listed by /start, /help and the command menu", () => {
    expect(ANSWERED.map((c) => c.name)).toEqual(expect.arrayContaining(["watch", "unwatch", "watching"]));
  });

  it("read a page of /watching, from 1, and nothing else", () => {
    expect(parseWatchingPage("")).toBe(1);
    expect(parseWatchingPage("2")).toBe(2);
    expect(parseWatchingPage("10")).toBe(10);
    for (const bad of ["0", "-1", "two", "1.5", "2 3", "99999999999"]) expect(parseWatchingPage(bad)).toBeNull();
  });
});

describe("/watch's reply", () => {
  it("names a market now watched, what it sends, and how many the chat watches, with Unwatch and Open in Aviary", () => {
    const m = watchReply(ORIGIN, { entry: marketEntry, status: "added", count: 3 });
    expect(m.text).toMatchInlineSnapshot(`
      "This chat now watches:
      Market TEST 9cHC...H3VK / SOL So11...1112 of Outside builder 9mAV...a1UF, created 9 Dec 2026
      2u5ep2aLFzp2SACkG5ZLUrAkEY7vCzm2vL56Q6YiQxb9

      It gets an alert when the market's strategy is upgraded, with the new version's Canary results for this market, and when one of its Canary outcomes changes.

      Watching 3 of 100. Press Unwatch, or send /unwatch with the address above, to stop; send /watching for the list.

      Devnet."
    `);
    expect(commandsIn(m)).toEqual(["/unwatch", "/watching"]);
    expect(m.entities).toContainEqual({ type: "code", offset: m.text.indexOf(MARKET), length: MARKET.length });
    expect(m.reply_markup!.inline_keyboard).toEqual([[{ text: "Unwatch", callback_data: `u:${MARKET}` }, { text: "Open in Aviary", url: `${ORIGIN}/markets/${MARKET}` }]]);
  });

  it("says what a watched strategy sends, and that one watched before still is", () => {
    const m = watchReply(ORIGIN, { entry: strategyEntry, status: "already", count: 1 });
    expect(m.text.startsWith(`This chat already watches:\nStrategy Outside builder 9mAV...a1UF, 2 markets, registered 1 Nov 2026\n${STRATEGY}\n\n`)).toBe(true);
    expect(m.text).toContain("It gets an alert when the strategy is upgraded, with the new version's Canary results, and for each new market of it.");
    expect(m.text).toContain("Watching 1 of 100.");
    expect(m.reply_markup!.inline_keyboard[0]![1]).toEqual({ text: "Open in Aviary", url: `${ORIGIN}/strategies/${STRATEGY}` });
  });

  it("refuses a 101st with how to make room", () => {
    const m = watchFull(ORIGIN);
    expect(m.text).toBe("This chat watches 100 strategies and markets, the most it may. Send /watching for the list and each one's address, then /unwatch with one of them to make room.");
    expect(commandsIn(m)).toEqual(["/watching", "/unwatch"]);
  });

  it("keeps a hostile name in code", () => {
    for (const name of Object.values(HOSTILE_NAMES)) {
      const entry: ListEntry = { kind: "market", market: { ...MARKET_DATA, strategy_name: name, mints: MINTS.map((x) => ({ ...x, token: { symbol: name, name }, decimals: 9, liquidity: null })) } };
      expect(findTappable(outsideEntities(watchReply(ORIGIN, { entry, status: "added", count: 1 })))).toEqual([]);
    }
  });
});

describe("/unwatch's reply", () => {
  it("names what the chat no longer watches, with Watch to undo it", () => {
    const m = unwatchReply(ORIGIN, { address: MARKET, kind: "market" });
    expect(m.text).toBe(`This chat no longer watches the market ${MARKET}.`);
    expect(m.reply_markup!.inline_keyboard).toEqual([[{ text: "Watch", callback_data: `w:${MARKET}` }]]);
    expect(unwatchReply(ORIGIN, { address: STRATEGY, kind: "strategy" }).text).toBe(`This chat no longer watches the strategy ${STRATEGY}.`);
  });

  it("says when the chat did not watch it", () => {
    const m = unwatchReply(ORIGIN, { address: MARKET, kind: null });
    expect(m.text).toBe(`This chat does not watch ${MARKET}. Send /watching for what it watches.`);
    expect(m.reply_markup).toBeUndefined();
  });
});

describe("/watching's reply", () => {
  it("lists a page of what the chat watches, each with a numbered button that opens its card", () => {
    const m = watchingReply(ORIGIN, { entries: [strategyEntry, marketEntry, { kind: "gone", address: MARKET_2, watched: "market" }], page: 1, total: 3 });
    expect(m.text).toMatchInlineSnapshot(`
      "This chat watches 3 of at most 100 strategies and markets:

      1. Strategy Outside builder 9mAV...a1UF, 2 markets, registered 1 Nov 2026
      9mAV3pMKXx67poy98jHizWM6TEeKJ5g48ZeD83xFa1UF

      2. Market TEST 9cHC...H3VK / SOL So11...1112 of Outside builder 9mAV...a1UF, created 9 Dec 2026
      2u5ep2aLFzp2SACkG5ZLUrAkEY7vCzm2vL56Q6YiQxb9

      3. A market Aviary no longer knows
      FPEhxW7cDfXjmFqFQxuRWSUamGMe7VabgdWCr3vZhh4n

      Tap an address to copy it, then send /unwatch with it to stop watching that one."
    `);
    // Each entry's whole address is in a code entity of its own, so a tap copies exactly what /unwatch takes.
    for (const address of [STRATEGY, MARKET, MARKET_2]) expect(m.entities).toContainEqual({ type: "code", offset: m.text.indexOf(`\n${address}\n`) + 1, length: address.length });
    expect(commandsIn(m)).toEqual(["/unwatch"]);
    expect(findTappable(outsideEntities(m))).toEqual([]);
    expect(m.reply_markup!.inline_keyboard).toEqual([
      [
        { text: "1", callback_data: `s:${STRATEGY}` },
        { text: "2", callback_data: `m:${MARKET}` },
        { text: "3", callback_data: `m:${MARKET_2}` },
      ],
    ]);
  });

  it("numbers a later page on, and names the next page", () => {
    const entries = Array.from({ length: 10 }, () => marketEntry);
    const m = watchingReply(ORIGIN, { entries, page: 2, total: 25 });
    expect(m.text.startsWith("This chat watches 25 of at most 100 strategies and markets. Page 2 of 3:\n\n11. Market ")).toBe(true);
    expect(m.text).toContain("\n20. Market ");
    expect(m.text).toContain("Tap an address to copy it, then send /unwatch with it to stop watching that one. Send /watching 3 for the next page.");
    expect(m.text.split("\n").filter((l) => l === MARKET)).toHaveLength(10);
    expect(m.reply_markup!.inline_keyboard.flat().map((b) => b.text)).toEqual(["11", "12", "13", "14", "15", "16", "17", "18", "19", "20"]);
  });

  it("fits one message for a full page of the longest hostile names, every name and address in code", () => {
    for (const name of Object.values(HOSTILE_NAMES)) {
      const long = name.padEnd(400, "W");
      const market: ListEntry = { kind: "market", market: { ...MARKET_DATA, strategy_name: long, mints: MINTS.map((x) => ({ ...x, symbol: null, token: { symbol: long, name: long }, decimals: 9, liquidity: null })) } };
      const strategy: ListEntry = { kind: "strategy", strategy: { ...STRATEGY_DATA, name: long } };
      const m = watchingReply(ORIGIN, { entries: Array.from({ length: 10 }, (_, i) => (i % 2 ? market : strategy)), page: 1, total: 100 });
      expect(m.text.length).toBeLessThanOrEqual(MESSAGE_MAX_LENGTH);
      expect(findTappable(outsideEntities(m))).toEqual([]);
      expect(m.entities.filter((e) => e.type === "code" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(m.text.slice(e.offset, e.offset + e.length)))).toHaveLength(10);
    }
  });

  it("drops the names, keeping each entry's number, kind and whole address, when a page of them would be too long for one message", () => {
    const long = "N".repeat(400);
    const mints = Array.from({ length: 4 }, (_, i) => ({ mint: [TOKEN, WSOL, MARKET_2, STRATEGY][i]!, symbol: null, token: { symbol: long, name: long }, decimals: 9, liquidity: null }));
    const market: ListEntry = { kind: "market", market: { ...MARKET_DATA, strategy_name: long, mints } };
    const m = watchingReply(ORIGIN, { entries: [...Array.from({ length: 9 }, () => market), { kind: "gone", address: MARKET_2, watched: "strategy" }], page: 1, total: 10 });
    expect(m.text.length).toBeLessThanOrEqual(MESSAGE_MAX_LENGTH);
    expect(m.text).toContain(`\n\n1. Market\n${MARKET}\n\n2. Market\n`);
    expect(m.text).toContain(`\n\n10. A strategy Aviary no longer knows\n${MARKET_2}\n\n`);
    expect(m.text).not.toContain("NNN");
    expect(m.text).toContain("Tap an address to copy it, then send /unwatch with it to stop watching that one. Press an entry's number for its card.");
    expect(m.reply_markup!.inline_keyboard.flat().map((b) => b.text)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"]);
  });

  it("says how to watch when the chat watches nothing, and how many pages there are past the last", () => {
    const none = watchingReply(ORIGIN, { entries: [], page: 1, total: 0 });
    expect(none.text).toBe("This chat watches nothing. Send /watch with a market's or a strategy's address, or press Watch under its card.");
    expect(commandsIn(none)).toEqual(["/watch"]);
    expect(watchingReply(ORIGIN, { entries: [], page: 4, total: 25 }).text).toBe("This chat's watch list has 3 pages. Send /watching 3 for the last.");
    expect(watchingReply(ORIGIN, { entries: [], page: 2, total: 1 }).text).toBe("This chat's watch list has 1 page. Send /watching 1 for the last.");
    expect(watchingReply(ORIGIN, { entries: [marketEntry], page: 1, total: 1 }).text.startsWith("This chat watches 1 of at most 100 strategies and markets:\n")).toBe(true);
  });
});

describe("an upgrade's results for a chat watching markets alone", () => {
  const input = (extra: Partial<UpgradeResultsInput> = {}): UpgradeResultsInput => ({
    strategy: { program: STRATEGY, name: "Outside builder" },
    version: { deploy_slot: 530_000_000, deployed_at: "2026-12-09T12:00:00Z" },
    previousSlot: 520_136_342,
    markets: 40,
    failed: 3,
    changes: [],
    ...extra,
  });

  it("names each watched market, what changed on it or that nothing did, and leaves the rest of the strategy's markets out", () => {
    const m = upgradeResults(
      ORIGIN,
      input({
        watched: [
          { market: MARKET, mints: MINTS, state: "changed", checks: [{ check: "readable", name: "Readable", from: "pass", to: "fail" }] },
          { market: MARKET_2, mints: [], state: "same", checks: [] },
          { market: "7Vh9qtYfzaiu4nYwQGaBBZ4JpB1cXM4MoJakjXcpVLcz", mints: [], state: "first", checks: [] },
          { market: "8nYk3Wf3Ekf2s5u1nB9ypuS3wTo7hdyJW8vLbQNgT5bA", mints: [], state: "not run", checks: [] },
        ],
      }),
    );
    expect(m.text).toMatchInlineSnapshot(`
      "Canary finished on the new version of Outside builder 9mAV...a1UF, deployed in slot 530,000,000 on 9 Dec 2026.

      The markets this chat watches, against the version deployed in slot 520,136,342:
      TEST 9cHC...H3VK / SOL So11...1112, market 2u5e...Qxb9:
      Readable (readable): pass, now fail. Its strategy's new version cannot read it: the market is stranded.
      Market FPEh...hh4n:
      No outcome changed.
      Market 7Vh9...VLcz:
      The previous version never ran it, so there is nothing to compare.
      Market 8nYk...T5bA:
      Aviary could not run it on the new version.

      Devnet."
    `);
    expect(m.reply_markup!.inline_keyboard.flat()).toEqual([{ text: "Open in Aviary", url: `${ORIGIN}/strategies/${STRATEGY}` }]);
  });

  it("fits one message for a hundred watched markets, counting those it leaves out", () => {
    const watched = Array.from({ length: 100 }, () => ({ market: MARKET, mints: MINTS, state: "changed" as const, checks: [{ check: "exit_sizes", name: "Selling back each size", from: "pass" as const, to: "warn" as const }, { check: "cost", name: "The cost of an ordinary trade", from: "pass" as const, to: "fail" as const }] }));
    const m = upgradeResults(ORIGIN, input({ watched }));
    expect(m.text.length).toBeLessThanOrEqual(MESSAGE_MAX_LENGTH);
    expect(m.text).toMatch(/And \d+ more watched markets: every result is on Aviary\./);
  });
});

describe("a watched market's changed outcome", () => {
  const ran = "Run on 9 Dec 2026, 12:00 UTC at slot 530,000,100, on the strategy version deployed in slot 520,136,342.";
  const input = (extra: Partial<OutcomeChangeInput> = {}): OutcomeChangeInput => ({
    market: { address: MARKET, mints: MINTS, strategy: STRATEGY, strategy_name: "Outside builder" },
    changes: [{ from: "pass", result: { check: "exit_sizes", outcome: "warn", reason: "A buyer of 1 SOL could not sell back.", name: "Selling back each size", ran, run_at: "2026-12-09T12:00:00Z", refusals: [] } }],
    ...extra,
  });

  it("says which outcome changed, from what to what, with its reason, its version and when it ran", () => {
    const [m, ...more] = outcomeChanged(ORIGIN, input());
    expect(more).toEqual([]);
    expect(m!.text).toMatchInlineSnapshot(`
      "Canary outcome changed on a market this chat watches.

      TEST 9cHC...H3VK / SOL So11...1112, market 2u5e...Qxb9, of strategy Outside builder 9mAV...a1UF:

      Selling back each size (exit_sizes): pass, now warn. A buyer of 1 SOL could not sell back.
      Run on 9 Dec 2026, 12:00 UTC at slot 530,000,100, on the strategy version deployed in slot 520,136,342.

      Devnet."
    `);
    expect(m!.text.startsWith(ALERT_HEADINGS.outcomeChanged)).toBe(true);
    expect(m!.reply_markup!.inline_keyboard).toEqual([
      [
        { text: "Canary results", callback_data: `mc:${MARKET}` },
        { text: "Unwatch", callback_data: `u:${MARKET}` },
      ],
      [{ text: "Open in Aviary", url: `${ORIGIN}/markets/${MARKET}` }],
    ]);
  });

  it("says a market that its strategy's version can no longer read is stranded", () => {
    const [m] = outcomeChanged(ORIGIN, input({ changes: [{ from: "pass", result: { check: "readable", outcome: "fail", reason: "The strategy could not read the market state.", name: "Readable", ran, run_at: "2026-12-09T12:00:00Z", refusals: [] } }] }));
    expect(m!.text).toContain("Readable (readable): pass, now fail. The strategy could not read the market state.\n");
    expect(m!.text).toContain("Its strategy's current version cannot read it: the market is stranded, and cannot be quoted or traded through Pipeline.");
  });

  it("goes out as several messages rather than one too long, and keeps author text in code", () => {
    const long = "A refusal that goes on at length about what the strategy did. ".repeat(10);
    const changes = Array.from({ length: 12 }, (_, i) => ({ from: "pass" as const, result: { check: `check_${i}`, outcome: "fail" as const, reason: long, name: `Check ${i}`, ran, run_at: "2026-12-09T12:00:00Z", refusals: [] } }));
    const messages = outcomeChanged(ORIGIN, input({ changes }));
    expect(messages.length).toBeGreaterThan(1);
    for (const m of messages) expect(m.text.length).toBeLessThanOrEqual(MESSAGE_MAX_LENGTH);
    expect(messages.at(-1)!.reply_markup).toBeDefined();
    for (const name of Object.values(HOSTILE_NAMES)) {
      for (const m of outcomeChanged(ORIGIN, input({ market: { address: MARKET, mints: [{ mint: TOKEN, symbol: null, token: { symbol: name, name } }], strategy: STRATEGY, strategy_name: name } }))) expect(findTappable(outsideEntities(m))).toEqual([]);
    }
  });
});
