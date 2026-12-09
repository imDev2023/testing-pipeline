// What a card's buttons send (docs/spec/pipescope-telegram.md, The market card, The strategy card and
// The explanation): every Canary result, the whole facts panel and the explanation's summary, each
// split over as many messages as Telegram's 4,096 characters need.
import { formatDayOf, formatInteger, formatTokenAmount } from "../format";
import { findTappable } from "../tappable";
import { message, type Message, type NamedMint } from "../message";
import type { CanaryData, CanaryRollupData, CanaryRules, ExplanationData, FlagFact, MarketFactsData, StrategyData } from "./data";
import { CANARY_PENDING, deployedWords, inMessages, inRuns, lines, PAGES, resultLine, upgradeWords, type Builder } from "./parts";

/** The most characters one run of a check's held markets takes, leaving room in its message for the head and the check's own line. */
const HELD_RUN_BUDGET = 3_500;

/** Every Canary result of a market's current strategy version, one per check, in the checks' order, the If an authority acts part last. */
export function marketCanaryResults(origin: string, market: { address: string; mints: NamedMint[] }, canary: CanaryData, rules: CanaryRules, explained: boolean): Message[] {
  const open = (b: Builder) => b.button("Open in Aviary", PAGES.market(market.address));
  const head = (b: Builder) => b.text("Canary results for market ").address(market.address);
  if (!canary.summary || !canary.version) {
    const why = canary.upgrade ? upgradeWords(canary.upgrade, explained) : canary.version ? "Canary has not run on this market yet." : CANARY_PENDING;
    return inMessages(origin, head, [(b) => b.text(why)], open);
  }
  const acting = (check: string) => rules.ifAuthorityActs.includes(check);
  const asItIs = canary.results.filter((r) => !acting(r.check));
  const authority = canary.results.filter((r) => acting(r.check));
  const result = (r: CanaryData["results"][number]) => (b: Builder) => void lines(b, [(b) => resultLine(b, r, market.mints), (b) => b.text(r.ran)]);
  return inMessages(
    origin,
    (b) => void head(b).text(`, on the strategy version deployed in slot ${formatInteger(canary.version!.deploy_slot)}:`),
    [...asItIs.map(result), ...(authority.length ? [(b: Builder) => void b.text("If an authority acts: what happens if a power over the market is used, never what the market is.")] : []), ...authority.map(result)],
    open,
  );
}

/** A strategy version's roll-up in full: for each check, how many markets got each outcome, and every market that warns or fails with its reason. */
export function strategyCanaryResults(origin: string, strategy: Pick<StrategyData, "program">, rollup: CanaryRollupData | null, rules: CanaryRules, explained: boolean): Message[] {
  const open = (b: Builder) => b.button("Open in Aviary", PAGES.strategy(strategy.program));
  const head = (b: Builder) => b.text("Canary results for strategy ").address(strategy.program);
  if (!rollup || rollup.markets === 0) return inMessages(origin, head, [(b) => b.text(rollup?.upgrade ? upgradeWords(rollup.upgrade, explained) : "Canary has not run on this version's markets yet.")], open);
  const checks = Object.entries(rollup.checks).sort(([, a], [, b]) => a.rank - b.rank);
  const acting = (check: string) => rules.ifAuthorityActs.includes(check);
  const heldLine = (b: Builder, h: CanaryRollupData["checks"][string]["held"][number]) => b.text(`${h.outcome} on market `).shortAddress(h.market).text(": ").sentence(h.reason, { mints: rollup.mints });
  // A check that warns or fails on many markets goes out in runs that each fit a message, the check named again on each.
  const blocks = ([check, line]: (typeof checks)[number]) =>
    inRuns(origin, line.held, heldLine, HELD_RUN_BUDGET).map(
      (run, i) => (b: Builder) =>
        void lines(b, [(b) => (i === 0 ? rollupLine(b, check, line) : b.text(`${line.name} (`).sentence(`\`${check}\``).text("), continued:")), ...run.map((h) => (b: Builder) => void heldLine(b, h))]),
    );
  const authority = checks.filter(([check]) => acting(check));
  return inMessages(
    origin,
    (b) => void head(b).text(`, on the version deployed in slot ${formatInteger(rollup.deploy_slot)}, over ${formatInteger(rollup.markets)} market${rollup.markets === 1 ? "" : "s"}:`),
    [
      ...checks.filter(([check]) => !acting(check)).flatMap(blocks),
      ...(authority.length ? [(b: Builder) => void b.text("If an authority acts: what happens if a power over the market is used, never what the market is.")] : []),
      ...authority.flatMap(blocks),
    ],
    open,
  );
}

const OUTCOMES = ["pass", "warn", "fail", "not run", "noted"] as const;

/** "Buy, then sell straight back (`exit_sizes`): 15 pass and 2 warn" */
export function rollupLine(b: Builder, check: string, line: CanaryRollupData["checks"][string]): Builder {
  const counts = OUTCOMES.flatMap((o) => (line.outcomes[o] ? [`${formatInteger(line.outcomes[o])} ${o}`] : []));
  return b
    .text(`${line.name} (`)
    .sentence(`\`${check}\``)
    .text(`): ${counts.length < 2 ? counts.join("") : `${counts.slice(0, -1).join(", ")} and ${counts.at(-1)}`}`);
}

/** A list of flags with their fixed descriptions, or that there are none. */
const flagLines = (b: Builder, flags: readonly FlagFact[]) => (flags.length ? lines(b, flags.map((f) => (b: Builder) => b.text(`${f.flag}: ${f.description}`))) : b.text("No trust flags."));

/** A strategy's own part of the facts: its program, who can upgrade it, its version, its verified build, its metadata and its flags. */
export function strategyFactsBlock(b: Builder, strategy: StrategyData): Builder {
  return lines(b, [
    (b) => {
      b.text("Strategy ");
      if (strategy.name) b.author(strategy.name, strategy.program);
      else b.address(strategy.program);
    },
    (b) => (strategy.upgrade_authority ? b.text("Can be upgraded by ").address(strategy.upgrade_authority).text(".") : b.text(strategy.flags.includes("frozen") ? "Frozen: no one can upgrade it." : "Who can upgrade it is not read yet.")),
    (b) => b.text(strategy.current_version ? `Its version in force was ${deployedWords(strategy.current_version)}.` : "Its version in force is not read yet."),
    (b) => (strategy.verified_build ? b.text("Verified build: rebuilt from ").sentence(`\`${strategy.verified_build.repository}\``).text(` at commit ${strategy.verified_build.commit.slice(0, 12)}, matching the deployed bytes.`) : b.text("No verified build matches this version.")),
    (b) => b.text(`Metadata: ${METADATA_WORDS[strategy.metadata.status] ?? strategy.metadata.status}.`),
    (b) => b.text(`Registered on ${formatDayOf(new Date(strategy.registered_at))}; ${formatInteger(strategy.market_count)} market${strategy.market_count === 1 ? "" : "s"}.`),
    (b) => flagLines(b, strategy.flag_facts ?? []),
  ]);
}

const METADATA_WORDS: Record<string, string> = {
  valid: "valid",
  missing: "missing (the strategy names no metadata)",
  unreachable: "unavailable (it could not be fetched)",
  invalid: "invalid (Pipeline's validator refused it)",
  "not-fetched": "not fetched yet",
};

/** A market's whole facts panel: the market, its strategy and its mints, in the market's order. */
export function marketFacts(origin: string, facts: MarketFactsData): Message[] {
  const { market, strategy, mints } = facts;
  const named = market.mints;
  const mintBlock = (m: MarketFactsData["mints"][number]) => (b: Builder) =>
    void lines(b, [
      (b) => {
        b.text("Mint ");
        const own = m.token?.symbol || m.token?.name;
        if (m.symbol) b.text(`${m.symbol} `).address(m.mint);
        else if (own) b.author(own, m.mint);
        else b.address(m.mint);
      },
      (b) => (m.readable ? b.text(`${m.token_program} mint, ${m.decimals} decimals, supply ${m.supply === null || m.decimals === null ? "unknown" : formatTokenAmount(m.supply, m.decimals)}.`) : b.text("Not a mint Aviary can read.")),
      (b) => (m.mint_authority ? b.text("Mint authority ").address(m.mint_authority).text(".") : b.text("No mint authority.")),
      (b) => (m.freeze_authority ? b.text("Freeze authority ").address(m.freeze_authority).text(".") : b.text("No freeze authority.")),
      ...m.extensions.map((x) => (b: Builder) => {
        b.text("Extension: ").sentence(x.detail ? `${x.name}, ${x.detail}` : x.name);
        if (x.address) b.text(", ").address(x.address);
        if (x.authority) b.text(", changed by ").address(x.authority);
        b.text(".");
      }),
      (b) =>
        m.vault_amount === null || m.decimals === null
          ? b.text("What this market holds of it is not read yet.")
          : b.text(`This market's vault holds ${formatTokenAmount(m.vault_amount, m.decimals)} of it${m.vault_share_percent === null ? "" : `, ${Number(m.vault_share_percent.toPrecision(3))}% of the supply`}.`),
      (b) => flagLines(b, m.flags),
    ]);
  return inMessages(
    origin,
    (b) => void b.text("Facts for market ").address(market.address),
    [
      (b) =>
        void lines(b, [
          (b) => b.text("Created by ").address(market.created_by).text(` on ${formatDayOf(new Date(market.created_at))}.`),
          (b) => (market.fee_mint ? b.text("Pipeline takes its fee in ").mint(named.find((m) => m.mint === market.fee_mint) ?? { mint: market.fee_mint, symbol: null, token: null }, named).text(" when it is one side of a trade.") : b.text("Pipeline takes its fee from what goes into the market.")),
          (b) => b.text(market.supports_exact_out === null ? "Whether it takes exact-out swaps is not read yet." : market.supports_exact_out ? "It takes exact-out swaps." : "It takes exact-in swaps only."),
        ]),
      (b) => void strategyFactsBlock(b, strategy),
      ...mints.map(mintBlock),
      (b) => void b.text("Devnet."),
    ],
    (b) => b.button("Open in Aviary", PAGES.market(market.address)),
  );
}

/** A strategy's facts: its own part of the facts panel. */
export function strategyFacts(origin: string, strategy: StrategyData): Message[] {
  return inMessages(origin, (b) => void b.text("Facts for strategy ").address(strategy.program), [(b) => void strategyFactsBlock(b, strategy), (b) => void b.text("Devnet.")], (b) => b.button("Open in Aviary", PAGES.strategy(strategy.program)));
}

/** The explanation's summary for the current version under its code-written label, when Telegram would find nothing tappable in it, or only the button to it; and the AI-addressed notice whenever the page shows it. */
export function explanationReply(origin: string, e: ExplanationData): Message {
  const b = message(origin);
  const parts: ((b: Builder) => void)[] = [];
  if (!e.explanation) parts.push((b) => b.text("No explanation for this version yet."));
  else {
    const summary = e.explanation.summary.map((s) => s.text).join(" ");
    parts.push((b) => b.sentence(e.explanation!.label));
    // Model text the validator held to plain text; if Telegram would still find anything tappable in it, only the button goes.
    if (findTappable(summary).length === 0) parts.push((b) => b.modelText(summary));
    else parts.push((b) => b.text("The summary is on Aviary."));
  }
  if (e.ai_notice) parts.push((b) => b.text(e.ai_notice!));
  parts.push((b) => b.text("Devnet."));
  parts.forEach((fill, i) => {
    if (i) b.line().line();
    fill(b);
  });
  return b.button(e.explanation ? "Full explanation on Aviary" : "Open in Aviary", PAGES.strategy(e.program)).build();
}
