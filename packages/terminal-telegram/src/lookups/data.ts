// What the lookups' renderers are given (docs/spec/pipescope-telegram.md, "Where it runs": API data in;
// text, entities and buttons out). Each type is the part of a terminal-api answer a card reads, field
// for field as the API's contract names it, so terminal-api hands its answers over as they are and its
// type check proves they fit; this package stays free of terminal-api, which depends on it.
import type { NamedMint } from "../message";

export type Outcome = "pass" | "warn" | "fail" | "not run" | "noted";

/** A flag of Pipeline's with its fixed description, as Pipeline's SDK words it. */
export type FlagFact = { flag: string; description: string };

/** A market's mint (`MarketMint`). */
export type MarketMint = NamedMint & { decimals: number | null; liquidity: string | null };

/** A market (`Market`). */
export type MarketData = {
  address: string;
  strategy: string;
  created_at: string;
  created_by: string;
  fee_mint: string | null;
  supports_exact_out: boolean | null;
  mints: MarketMint[];
  quote_mint: string;
  base_mint: string;
  stats_24h: { trades: number; volume_quote: string };
  strategy_name: string | null;
  strategy_metadata: string;
  flags: string[];
  /** Its curve launch's stage and whether its program no longer reads its curve (#471), or null for a market that is no launch Aviary can read. */
  launch?: { stage: string; stranded?: boolean | null } | null;
};

/** A strategy (`Strategy`, `StrategyDetail`). */
export type StrategyData = {
  program: string;
  name: string | null;
  market_count: number;
  registered_at: string;
  metadata: { status: string; uri: string; errors: string[] };
  flags: string[];
  upgrade_authority: string | null;
  current_version: { deploy_slot: number; deployed_at: string | null } | null;
  verified_build: { repository: string; commit: string } | null;
  flag_facts?: FlagFact[];
};

/** A mint as the facts panel shows it (`MintFacts`). */
export type MintFactsData = NamedMint & {
  readable: boolean;
  token_program: string | null;
  decimals: number | null;
  supply: string | null;
  mint_authority: string | null;
  freeze_authority: string | null;
  extensions: { name: string; detail: string | null; address: string | null; authority: string | null }[];
  vault_amount: string | null;
  vault_share_percent: number | null;
  flags: FlagFact[];
};

/** The facts panel's three parts (`MarketFacts`). */
export type MarketFactsData = { market: MarketData; strategy: StrategyData; mints: MintFactsData[] };

/** A step Canary saw refused (`CanaryRefusal`): the program's own error name and message are author text. */
export type CanaryRefusal = { program: string | null; name: string | null; message: string | null };

/** One Canary result (`CanaryResult`), with the sentences code wrote for it. */
export type CanaryResult = { check: string; outcome: Outcome; reason: string; name: string; ran: string; run_at: string; refusals: CanaryRefusal[] };

/** A market's Canary results (`CanaryResults`). */
export type CanaryData = {
  version: { deploy_slot: number; deployed_at: string | null; current: boolean } | null;
  results: CanaryResult[];
  could_not_sell_back: { check: string; sentence: string }[];
  summary: { run_at: string; stranded: CanaryRefusal | null } | null;
  upgrade: { deploy_slot: number; upgraded_at: string } | null;
};

/** A strategy version's Canary roll-up (`CanaryRollup`). */
export type CanaryRollupData = {
  deploy_slot: number;
  markets: number;
  checks: Record<string, { name: string; rank: number; outcomes: Partial<Record<Outcome, number>>; held: { market: string; outcome: "warn" | "fail"; reason: string }[] }>;
  mints: NamedMint[];
  /** What the strategy's row says of this version: when its markets' latest results ran, and how many it cannot read. */
  summary: { run_at: string; stranded: number } | null;
  upgrade: { deploy_slot: number; upgraded_at: string } | null;
};

/** A trade (`Trade`). */
export type TradeData = { input_mint: string; output_mint: string; net_sent: string; received: string; block_time: string | null; side: "buy" | "sell" };

/** The rates (`Fees`). */
export type FeesData = { pipeline_fee_bps: number; integrator_fee_bps: number; fee_mints: { mint: string; symbol: string }[]; network_fee_per_signature: number };

/** A strategy's explanation (`StrategyExplanation`). */
export type ExplanationData = { program: string; ai_notice: string | null; explanation: { label: string; summary: { text: string }[] } | null };

/** What every Canary part needs from terminal-api's config: the checks of the If an authority acts part (CANARY-72). */
export type CanaryRules = { ifAuthorityActs: readonly string[] };
