// The strategy card (docs/spec/pipescope-telegram.md, The strategy card): its name, program, who can
// upgrade it, its version, verified build, metadata and markets, then the Canary roll-up of its current
// version, read from the same API answers as the strategy page.
import { callbackData } from "../callbacks";
import { formatDayOf, formatInteger } from "../format";
import { message, type Message } from "../message";
import type { CanaryRollupData, CanaryRules, StrategyData } from "./data";
import { rollupLine } from "./details";
import { deployedWords, lines, PAGES, upgradeWords, type Builder } from "./parts";

export type StrategyCardInput = {
  strategy: StrategyData;
  rollup: CanaryRollupData | null;
  explained: boolean;
  rules: CanaryRules;
  /** An alert's opening line, the bot's own words saying what happened (ALERT_HEADINGS, #133), above the card's parts. */
  heading?: string;
};

const METADATA: Record<string, string> = { valid: "valid", missing: "missing", unreachable: "unavailable", invalid: "invalid", "not-fetched": "not fetched yet" };

export function strategyCard(origin: string, input: StrategyCardInput): Message {
  const { strategy, rollup, explained, rules } = input;
  const b = message(origin);
  const parts: ((b: Builder) => void)[] = [
    ...(input.heading ? [(b: Builder) => void b.text(input.heading!)] : []),
    (b) =>
      void lines(b, [
        (b) => (strategy.name ? b.text("Strategy ").author(strategy.name, strategy.program, { short: true }) : b.text("Strategy (metadata unavailable)")),
        (b) => b.text("Program ").address(strategy.program),
        (b) => (strategy.upgrade_authority ? b.text("Can be upgraded by ").address(strategy.upgrade_authority) : b.text(strategy.flags.includes("frozen") ? "Frozen: no one can upgrade it." : "Who can upgrade it is not read yet.")),
        (b) => b.text(strategy.current_version ? `Version ${deployedWords(strategy.current_version)}.` : "Version not read yet."),
        (b) => b.text(strategy.verified_build ? "Verified build: matches its deployed bytes." : "Verified build: none matches this version."),
        (b) => b.text(`Metadata: ${METADATA[strategy.metadata.status] ?? strategy.metadata.status}.`),
        (b) => b.text(`Markets: ${formatInteger(strategy.market_count)}.`),
      ]),
    (b) => {
      if (!rollup || rollup.markets === 0) return void b.text(rollup?.upgrade ? upgradeWords(rollup.upgrade, explained) : "Canary has not run on this version's markets yet.");
      const ran = rollup.summary?.run_at;
      const checks = Object.entries(rollup.checks).sort(([, a], [, b]) => a.rank - b.rank);
      // The If an authority acts part last, apart from the version's other checks, as the strategy page shows it (CANARY-72).
      const asItIs = checks.filter(([check]) => !rules.ifAuthorityActs.includes(check));
      const acting = checks.filter(([check]) => rules.ifAuthorityActs.includes(check));
      lines(b, [
        (b) => b.text(`Canary, on the version deployed in slot ${formatInteger(rollup.deploy_slot)}, over ${formatInteger(rollup.markets)} market${rollup.markets === 1 ? "" : "s"}${ran ? `, run on ${formatDayOf(new Date(ran))}` : ""}:`),
        ...asItIs.map(([check, line]) => (b: Builder) => void rollupLine(b, check, line)),
        ...(acting.length ? [(b: Builder) => void b.text("If an authority acts:"), ...acting.map(([check, line]) => (b: Builder) => void rollupLine(b, check, line))] : []),
        (b) => {
          const stranded = rollup.summary?.stranded ?? 0;
          b.text(stranded ? `Stranded: ${formatInteger(stranded)} market${stranded === 1 ? "" : "s"} this version cannot read.` : "Stranded: none this version cannot read.");
        },
      ]);
    },
    (b) => void b.text("Devnet."),
  ];
  parts.forEach((fill, i) => {
    if (i) b.line().line();
    fill(b);
  });
  return b
    .callback("Markets", callbackData("strategyMarkets", strategy.program))
    .callback("Canary results", callbackData("strategyCanary", strategy.program))
    .row()
    .callback("Facts", callbackData("strategyFacts", strategy.program))
    .callback("Explanation", callbackData("explanation", strategy.program))
    .row()
    .callback("Watch", callbackData("watch", strategy.program))
    .link("Open in Aviary", PAGES.strategy(strategy.program))
    .build();
}
