// The market card (docs/spec/pipescope-telegram.md, The market card, "Buy, Sell and Trade" and "What
// the card says before the link"; PIPESCOPE-47, PIPESCOPE-74): the spec's eight parts in its order,
// read from the same API answers as the market page, and its buttons.
import { callbackData } from "../callbacks";
import { MESSAGE_MAX_LENGTH } from "../config";
import { formatAge, formatDayOf, formatInteger, formatTokenAmount } from "../format";
import { message, type Message } from "../message";
import type { CanaryData, CanaryRules, FeesData, FlagFact, MarketData, MarketMint, StrategyData, TradeData } from "./data";
import { CANARY_PENDING, canaryPart, deployedWords, feesLine, lines, PAGES, quotedIn, upgradeWords, type Builder } from "./parts";

/** A trade link's parameters (docs/spec/pipescope-telegram.md, The trade link): the market page's `in`, `out` and `amount`. */
export function tradeLink(market: string, input: string, output: string, amount?: string): string {
  const params = new URLSearchParams({ in: input, out: output });
  if (amount !== undefined) params.set("amount", amount);
  return `${PAGES.market(market)}?${params}`;
}

/**
 * Which trade buttons a market's card has: Buy, paying with the fee mint, and Sell, paying with the other,
 * in a two-mint market where exactly one mint is a fee mint and the API quotes the market in it
 * (`quote_mint`, PIPESCOPE-74), so chat and page never disagree; any other market gets one Trade button.
 */
export function tradeButtons(market: Pick<MarketData, "mints" | "quote_mint" | "base_mint">, fees: Pick<FeesData, "fee_mints">): "buy-sell" | "trade" {
  const feeMints = new Set(fees.fee_mints.map((m) => m.mint));
  const paying = market.mints.filter((m) => feeMints.has(m.mint));
  return market.mints.length === 2 && paying.length === 1 && paying[0]!.mint === market.quote_mint ? "buy-sell" : "trade";
}

export type MarketCardInput = {
  market: MarketData;
  strategy: StrategyData;
  /** The fixed description of every flag the market has, its strategy's and its mints'. */
  flagFacts: FlagFact[];
  canary: CanaryData;
  latestTrade: TradeData | null;
  fees: FeesData;
  /** Whether the strategy's current version has its explanation, which words the upgrade notice as the pages do. */
  explained: boolean;
  rules: CanaryRules;
  /** `/buy` or `/sell` with an amount: filled into that button's link. */
  amount?: { side: "buy" | "sell"; amount: string };
  now: Date;
  /** An alert's opening line, the bot's own words saying what happened (ALERT_HEADINGS, #133), above the card's parts. */
  heading?: string;
};

/** The market's mints in the pair's order, the base mint first, as the pages list them. */
const inPairOrder = (market: MarketData): MarketMint[] => {
  const base = market.mints.find((m) => m.mint === market.base_mint);
  const quote = market.mints.find((m) => m.mint === market.quote_mint);
  return [base, quote, ...market.mints.filter((m) => m !== base && m !== quote)].filter((m): m is MarketMint => !!m);
};

/** An amount of one of the market's mints, with the mint as the pages label it. */
function amountOf(b: Builder, market: MarketData, mint: string, raw: string): Builder {
  const m = market.mints.find((x) => x.mint === mint)!;
  return b.text(m.decimals === null ? `${formatInteger(BigInt(raw))} base units of ` : `${formatTokenAmount(raw, m.decimals)} `).mint(m, market.mints);
}

/** Whether the market is stranded: its strategy's current version cannot read it, as its latest `readable` result says. */
const isStranded = (canary: CanaryData) => canary.summary?.stranded != null;

/** Whether the market is a launch cancelled before it opened, which never takes a swap (#457). */
const isCancelled = (market: Pick<MarketData, "launch">) => market.launch?.stage === "cancelled";

/** Whether the market is a launch whose program no longer reads its curve, as the indexer reads it, whatever Canary has seen yet (#471). */
const isStrandedLaunch = (market: Pick<MarketData, "launch">) => market.launch?.stranded === true;

/** Whether the market cannot be traded at all, so its card has no trade button, as its page has no trade box. */
export const cannotTrade = (market: Pick<MarketData, "launch">, canary: CanaryData) => isStranded(canary) || isCancelled(market) || isStrandedLaunch(market);

export function marketCard(origin: string, input: MarketCardInput): Message {
  // A card longer than a message keeps its first reasons and counts the rest (the Canary results button has every one).
  for (let reasons = input.canary.results.length; ; reasons--) {
    const b = marketCardText(message(origin), input, reasons);
    if (b.length <= MESSAGE_MAX_LENGTH || reasons === 0) return marketButtons(b, input).build();
  }
}

function marketCardText(b: Builder, input: MarketCardInput, reasons: number): Builder {
  const { market, strategy, canary, latestTrade, fees, now } = input;
  const ordered = inPairOrder(market);
  const parts: ((b: Builder) => void)[] = [];
  if (input.heading) parts.push((b) => b.text(input.heading!));

  // 1. The mints; 2. the market, its strategy and the strategy version.
  parts.push((b) =>
    lines(b, [
      (b) => ordered.forEach((m, i) => (i ? b.text(" / ") : b).mint(m, market.mints)),
      (b) => b.text("Market ").address(market.address),
      (b) => {
        b.text("Strategy ");
        if (market.strategy_name) b.author(market.strategy_name, market.strategy, { short: true });
        else b.shortAddress(market.strategy).text(" (metadata unavailable)");
        b.text(strategy.current_version ? `, version ${deployedWords(strategy.current_version)}` : ", version not read yet");
      },
    ]),
  );

  // 3. The latest trade, liquidity, volume and age, in the market's own mints.
  parts.push((b) =>
    lines(b, [
      (b) => {
        if (!latestTrade) return void b.text("No trade yet.");
        b.text(`Latest trade: ${latestTrade.side === "buy" ? "bought" : "sold"} `);
        const [got, gave] = latestTrade.side === "buy" ? [latestTrade.output_mint, latestTrade.input_mint] : [latestTrade.input_mint, latestTrade.output_mint];
        const [gotAmount, gaveAmount] = latestTrade.side === "buy" ? [latestTrade.received, latestTrade.net_sent] : [latestTrade.net_sent, latestTrade.received];
        amountOf(b, market, got, gotAmount).text(" for ");
        amountOf(b, market, gave, gaveAmount);
        b.text(latestTrade.block_time ? `, ${formatAge(new Date(latestTrade.block_time), now)}.` : ".");
      },
      (b) => {
        b.text("Liquidity: ");
        ordered.forEach((m, i) => {
          if (i) b.text(i === ordered.length - 1 ? " and " : ", ");
          if (m.liquidity === null) b.text("not read for ").mint(m, market.mints);
          else amountOf(b, market, m.mint, m.liquidity);
        });
        b.text(".");
      },
      (b) => {
        b.text("Volume in 24 hours: ");
        amountOf(b, market, market.quote_mint, market.stats_24h.volume_quote).text(` in ${formatInteger(market.stats_24h.trades)} trade${market.stats_24h.trades === 1 ? "" : "s"}.`);
      },
      (b) => b.text(`Created ${formatAge(new Date(market.created_at), now)}, on ${formatDayOf(new Date(market.created_at))}.`),
    ]),
  );

  // 4. The trust flags present, in Pipeline's fixed wording.
  const flags = market.flags.map((flag) => input.flagFacts.find((f) => f.flag === flag) ?? { flag, description: "" });
  parts.push((b) => (flags.length ? lines(b, [(b) => b.text("Trust flags:"), ...flags.map((f) => (b: Builder) => b.text(f.description ? `${f.flag}: ${f.description}` : f.flag))]) : b.text("No trust flags.")));

  // 5. Canary's results for the current strategy version, or why there are none; a stranded market says so.
  parts.push((b) => {
    if (canary.summary && canary.version) canaryPart(b, canary, market.mints, input.rules, reasons);
    else if (canary.upgrade) b.text(upgradeWords(canary.upgrade, input.explained));
    else b.text(canary.version ? "Canary has not run on this market yet." : CANARY_PENDING);
  });
  if (isStranded(canary)) {
    const version = canary.version!;
    const leftBehind = version.deployed_at !== null && new Date(market.created_at) < new Date(version.deployed_at);
    parts.push((b) =>
      b.text(
        `This market cannot be traded through Pipeline. The current version of its strategy, deployed in slot ${formatInteger(version.deploy_slot)}, cannot read this market's state, so it can give no quote and take no swap.${leftBehind ? " The market was left behind by an upgrade of the strategy." : ""}`,
      ),
    );
  }

  if (isCancelled(market)) parts.push((b) => b.text("This launch was cancelled before it opened, so its market cannot be traded."));
  else if (isStrandedLaunch(market) && market.launch?.stage !== "graduated" && !isStranded(canary))
    parts.push((b) => b.text("This launch's curve was written by an earlier version of its strategy, which the current one cannot read: the market is stranded, and its launch can no longer be traded, graduated or redeemed."));

  // 6. The "could not sell back" notice, word for word as the trade box shows it.
  // A sentence is its result's reason after the day, so it quotes the same program's error, set as code as there.
  const quotedFor = (check: string) => quotedIn(canary.results.find((r) => r.check === check)?.refusals ?? []);
  if (canary.could_not_sell_back.length)
    parts.push((b) => lines(b, canary.could_not_sell_back.map((n) => (b: Builder) => void b.sentence(n.sentence, { mints: market.mints, quoted: quotedFor(n.check) }))));

  // 7. The fees; 8. "Devnet."
  parts.push((b) => feesLine(b, fees));
  parts.push((b) => b.text("Devnet."));

  parts.forEach((fill, i) => {
    if (i) b.line().line();
    fill(b);
  });
  return b;
}

/** Buy and Sell, or Trade, unless the market cannot be traded; then Canary results, Facts and Explanation; then Watch (#134) and Open in Aviary. */
function marketButtons(b: Builder, input: MarketCardInput): Builder {
  const { market, fees, canary, amount } = input;
  if (!cannotTrade(market, canary)) {
    if (tradeButtons(market, fees) === "buy-sell") {
      b.link("Buy", tradeLink(market.address, market.quote_mint, market.base_mint, amount?.side === "buy" ? amount.amount : undefined));
      b.link("Sell", tradeLink(market.address, market.base_mint, market.quote_mint, amount?.side === "sell" ? amount.amount : undefined));
    } else b.link("Trade", PAGES.market(market.address));
    b.row();
  }
  b.callback("Canary results", callbackData("marketCanary", market.address)).callback("Facts", callbackData("marketFacts", market.address)).callback("Explanation", callbackData("explanation", market.strategy)).row();
  return b.callback("Watch", callbackData("watch", market.address)).link("Open in Aviary", PAGES.market(market.address));
}
