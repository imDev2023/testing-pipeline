// The bot's lookups (docs/spec/pipescope-telegram.md, Lookups and "Trading from Telegram"; #132): what
// each command and button answers, read through the API's own routes (./reads) and worded by
// terminal-telegram's renderers, so a card and a page say the same.
import {
  ALERT_HEADINGS,
  addressedList,
  cannotTrade,
  entryList,
  explanationReply,
  feesReply,
  LIST_ENTRIES,
  MessageRefused,
  newestFirst,
  PAGES,
  replies,
  strategyCard,
  tradeButtons,
  typedAmount,
  type ListEntry,
  marketCanaryResults,
  marketCard,
  marketFacts,
  strategyCanaryResults,
  strategyFacts,
  type CallbackKind,
  type Message,
} from "terminal-telegram";
import { IF_AUTHORITY_ACTS } from "../config";
import type { Market, Strategy } from "../contract";
import type { ApiReads } from "./reads";

/** A whole Solana address, which a lookup reads directly before it searches. */
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** `/buy` or `/sell` with the amount as typed. */
export type TypedTrade = { side: "buy" | "sell"; typed: string };

const RULES = { ifAuthorityActs: IF_AUTHORITY_ACTS };

export function lookups(reads: ApiReads, origin: string, now: () => Date = () => new Date()) {
  const r = replies(origin);
  const explained = async (program: string) => (await reads.explanation(program)).explanation !== null;

  /**
   * A market's card, or null when Aviary knows no market at `address`. With `/buy` or `/sell`'s amount, that
   * button's link carries it once it reads as an amount of the mint it pays with; an amount that does not
   * is answered with why, and a market with no Buy and Sell buttons is answered with its card and a line saying so.
   * As a new market's alert (#133), the card opens with the line that says whether Canary's first results are in it.
   */
  async function marketCardOf(address: string, trade?: TypedTrade, alert = false): Promise<Message[] | null> {
    const facts = await reads.facts(address);
    if (!facts) return null;
    const { market, strategy, mints } = facts;
    const [canary, latestTrade, fees, isExplained] = await Promise.all([reads.canary(address), reads.latestTrade(address), reads.fees(), explained(market.strategy)]);
    let amount: { side: "buy" | "sell"; amount: string } | undefined;
    const before: Message[] = [];
    if (trade) {
      if (cannotTrade(market, canary)) before.push(r.cannotTrade());
      else if (tradeButtons(market, fees) !== "buy-sell") before.push(r.noBuySell());
      else {
        const paying = market.mints.find((m) => m.mint === (trade.side === "buy" ? market.quote_mint : market.base_mint))!;
        const typed = paying.decimals === null ? ({ ok: false, reason: "Aviary has not read that token's decimal places yet." } as const) : typedAmount(trade.typed, paying.decimals);
        if (!typed.ok) return [r.badAmount(typed.reason)];
        amount = { side: trade.side, amount: typed.text };
      }
    }
    const card = marketCard(origin, {
      market,
      strategy,
      flagFacts: [...strategy.flag_facts, ...mints.flatMap((m) => m.flags)],
      canary,
      latestTrade,
      fees,
      explained: isExplained,
      rules: RULES,
      ...(amount ? { amount } : {}),
      ...(alert ? { heading: canary.summary ? ALERT_HEADINGS.newMarket : ALERT_HEADINGS.newMarketPending } : {}),
      now: now(),
    });
    return [...before, card];
  }

  /** What a press of a card's button sends, or null when Aviary knows nothing at its address. */
  async function pressed(kind: Exclude<CallbackKind, "market" | "strategy" | "strategyMarkets" | "watch" | "unwatch">, address: string): Promise<Message[] | null> {
    switch (kind) {
      case "marketCanary": {
        const market = await reads.market(address);
        if (!market) return null;
        const [canary, isExplained] = await Promise.all([reads.canary(address), explained(market.strategy)]);
        return marketCanaryResults(origin, market, canary, RULES, isExplained);
      }
      case "marketFacts": {
        const facts = await reads.facts(address);
        return facts && marketFacts(origin, facts);
      }
      case "explanation": {
        if (!(await reads.strategy(address))) return null;
        return [explanationReply(origin, await reads.explanation(address))];
      }
      case "strategyCanary": {
        const strategy = await reads.strategy(address);
        if (!strategy) return null;
        const [rollup, isExplained] = await Promise.all([strategy.current_version ? reads.rollup(address, strategy.current_version.deploy_slot) : null, explained(address)]);
        return strategyCanaryResults(origin, strategy, rollup, RULES, isExplained);
      }
      case "strategyFacts": {
        const strategy = await reads.strategy(address);
        return strategy && strategyFacts(origin, strategy);
      }
    }
  }

  /** A strategy's card, or null when Aviary knows no strategy at `program`; opened by `heading` as a new strategy's or an upgrade's alert (#133). */
  async function strategyCardOf(program: string, heading?: string): Promise<Message | null> {
    const strategy = await reads.strategy(program);
    if (!strategy) return null;
    const [rollup, isExplained] = await Promise.all([strategy.current_version ? reads.rollup(program, strategy.current_version.deploy_slot) : null, explained(program)]);
    return strategyCard(origin, { strategy, rollup, explained: isExplained, rules: RULES, ...(heading ? { heading } : {}) });
  }

  /**
   * What `text` names, as Aviary's search page finds it (PIPESCOPE-81): strategies by name or address,
   * markets by their address or their market state's, and the markets of each mint matched by its
   * name, symbol or address; at most a list's worth of each, and whether more match.
   */
  async function matches(text: string): Promise<{ strategies: Strategy[]; markets: Market[]; moreStrategies: boolean; moreMarkets: boolean }> {
    const found = await reads.search(text, LIST_ENTRIES);
    const markets = [...found.markets.results];
    const byMint = [...new Set(found.mints.results.flatMap((m) => m.markets))].filter((a) => !markets.some((m) => m.address === a));
    const wanted = byMint.slice(0, Math.max(0, LIST_ENTRIES - markets.length));
    for (const m of await Promise.all(wanted.map((a) => reads.market(a)))) if (m) markets.push(m);
    // Whether more match than were read, for each group alone: one strategy matching is a card whatever markets match.
    const moreStrategies = found.strategies.total > found.strategies.results.length;
    const moreMarkets = found.markets.total > found.markets.results.length || found.mints.total > found.mints.results.length || byMint.length > wanted.length;
    return { strategies: found.strategies.results, markets, moreStrategies, moreMarkets };
  }

  const marketEntry = (market: Market): ListEntry => ({ kind: "market", market });
  const strategyEntry = (strategy: Strategy): ListEntry => ({ kind: "strategy", strategy });

  /** `/market`: the card of the market at an address, or of the one market a name matches; else a list of those it matches, or null for none. */
  async function findMarket(text: string, trade?: TypedTrade): Promise<Message[] | null> {
    if (ADDRESS.test(text)) {
      const card = await marketCardOf(text, trade);
      if (card) return card;
    }
    const { markets, moreMarkets: more } = await matches(text);
    if (!markets.length) return null;
    if (markets.length === 1 && !more) return marketCardOf(markets[0]!.address, trade);
    const input = { title: "Markets that match:", entries: markets.map(marketEntry), more, page: PAGES.search(text), none: "" };
    // A list's cards carry no amount, so `/buy` and `/sell` say so rather than drop it unseen, and list each market's address to send back (#389).
    return trade ? [r.pickOne(trade.side), ...addressedList(origin, input)] : [entryList(origin, input)];
  }

  /** `/strategy`: the card of the strategy at an address, or of the one strategy a name matches; else a list, or null for none. */
  async function findStrategy(text: string): Promise<Message | null> {
    if (ADDRESS.test(text)) {
      const card = await strategyCardOf(text);
      if (card) return card;
    }
    const { strategies, moreStrategies: more } = await matches(text);
    if (!strategies.length) return null;
    if (strategies.length === 1 && !more) return strategyCardOf(strategies[0]!.program);
    return entryList(origin, { title: "Strategies that match:", entries: strategies.map(strategyEntry), more, page: PAGES.search(text), none: "" });
  }

  /** `/search`, and a private chat's text: strategies first, then markets, as the search page lists them. */
  async function search(text: string): Promise<Message> {
    const { strategies, markets, moreStrategies, moreMarkets } = await matches(text);
    const more = moreStrategies || moreMarkets;
    const entries = [...strategies.map(strategyEntry), ...markets.map(marketEntry)];
    return entryList(origin, { title: "Strategies and markets that match:", entries, more: more || entries.length > LIST_ENTRIES, page: PAGES.search(text), none: "Nothing on Aviary matches that." });
  }

  /** `/new`: the newest ten strategies and markets, as the feed lists them with every filter off. */
  async function newest(): Promise<Message> {
    const [page, { strategies }] = await Promise.all([reads.markets(LIST_ENTRIES), reads.strategies()]);
    const entries = newestFirst([...page.markets.map(marketEntry), ...strategies.map(strategyEntry)]);
    return entryList(origin, { title: "The newest strategies and markets on Pipeline:", entries, more: page.next !== null || entries.length > LIST_ENTRIES, page: PAGES.home, none: "Pipeline has no strategy or market yet." });
  }

  /** A strategy's markets, newest first, from its card's Markets button. */
  async function strategyMarkets(program: string): Promise<Message | null> {
    const strategy = await reads.strategy(program);
    if (!strategy) return null;
    const page = await reads.markets(LIST_ENTRIES, program);
    return entryList(origin, {
      title: `Markets of strategy `,
      head: (b) => void (strategy.name ? b.author(strategy.name, program) : b.address(program)).text(`, ${page.total} in all, newest first:`),
      entries: page.markets.map(marketEntry),
      more: page.next !== null,
      page: PAGES.strategy(program),
      none: "It has no market yet.",
    });
  }

  const fees = async () => feesReply(origin, await reads.fees());

  /** `/start` with an address: that market's card, or that strategy's (Get alerts in Telegram on the pages opens the bot so). */
  async function cardAt(address: string): Promise<Message[] | null> {
    const market = await marketCardOf(address);
    if (market) return market;
    const strategy = await strategyCardOf(address);
    return strategy && [strategy];
  }

  /**
   * `work`'s messages, as a list, or, when one is too long for Telegram even after it was shortened, a line
   * saying it is all on `page`: an answer given once, since Telegram delivering the update again would get the same.
   */
  const orTooLong =
    <F extends (...args: never[]) => Promise<Message | Message[] | null>>(page: (...args: Parameters<F>) => string, work: F) =>
    async (...args: Parameters<F>): Promise<Message[] | null> => {
      try {
        const out = await work(...args);
        return out === null ? null : Array.isArray(out) ? out : [out];
      } catch (e) {
        if (e instanceof MessageRefused) return [r.cannotShow(page(...args))];
        throw e;
      }
    };
  const marketPage = (address: string) => PAGES.market(address);
  const strategyPage = (program: string) => PAGES.strategy(program);
  const searchPage = (text: string) => (ADDRESS.test(text) ? PAGES.market(text) : PAGES.search(text));

  return {
    marketCardOf: orTooLong(marketPage, marketCardOf),
    strategyCardOf: orTooLong(strategyPage, strategyCardOf),
    findMarket: orTooLong(searchPage, findMarket),
    findStrategy: orTooLong((text: string) => (ADDRESS.test(text) ? PAGES.strategy(text) : PAGES.search(text)), findStrategy),
    search: orTooLong((text: string) => PAGES.search(text), search),
    newest: orTooLong(() => PAGES.home, newest),
    strategyMarkets: orTooLong(strategyPage, strategyMarkets),
    fees: orTooLong(() => PAGES.fees, fees),
    pressed: orTooLong((kind: Parameters<typeof pressed>[0], address: string) => (kind === "marketCanary" || kind === "marketFacts" ? PAGES.market(address) : PAGES.strategy(address)), pressed),
    cardAt: orTooLong(marketPage, cardAt),
  };
}
