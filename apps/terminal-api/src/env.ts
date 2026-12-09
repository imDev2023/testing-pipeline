// Adapted from Top-pad b833a7b, apps/api/src/env.ts; owned here since.
// The bindings `wrangler.jsonc` gives `terminal-api`. Per-environment values (the cluster, the rate
// limits) live there; policy values the code uses live in ./config.
import type { BotFullInfo } from "grammy/types";
import type { AlertQueueMessage } from "./bot/alertFeed";
import type { CanaryContainer } from "./canaryContainer";
import type { CanaryRun } from "./canaryRun";
import type { Indexer } from "./indexer";
import type { LiveRoom } from "./liveRoom";
import type { SharedAnswer } from "./sharedAnswerObject";

/** The Workers rate-limiting binding: one call per request, counted per key over the binding's period. */
export type RateLimiter = { limit(options: { key: string }): Promise<{ success: boolean }> };

export type Bindings = TelegramBindings & {
  /** The cluster this deployment reads; Aviary runs on devnet only until Pipeline's router is on mainnet. */
  CLUSTER: string;
  /** Postgres: Hyperdrive in front of Neon when deployed, the Docker Postgres in the local run. */
  HYPERDRIVE: Hyperdrive;
  /** The Solana RPC, a Helius devnet URL that carries its key: a secret, never shown or logged. */
  RPC_URL: string;
  /** The version of the code this Worker runs, which the indexer later checks against its own (Top-pad's `wake`). */
  CF_VERSION_METADATA: WorkerVersionMetadata;
  /**
   * Per-IP limits (PIPESCOPE-90): reads; quotes, prepares and trade signatures; "This is wrong" reports; and of
   * the reads, those Postgres answers for one reader alone (#304).
   */
  READS: RateLimiter;
  TRADES: RateLimiter;
  REPORTS: RateLimiter;
  DATABASE_READS: RateLimiter;
  /** The Telegram bot's lookups a minute a chat (PIPESCOPE-64), keyed by the chat's id (src/bot/webhook.ts). */
  TELEGRAM_LOOKUPS: RateLimiter;
  /** The copies of token images (PIPESCOPE-88) and the keeper runner's newest heartbeats (SUITE-57). */
  TERMINAL_CACHE: KVNamespace;
  /** The indexer, one instance (docs/spec/pipescope-architecture.md, Indexer). */
  INDEXER: DurableObjectNamespace<Indexer>;
  /** The live rooms, one per market and one for the feed, by name (docs/spec/pipescope-architecture.md, Live rooms). */
  LIVE_ROOMS: DurableObjectNamespace<LiveRoom>;
  /**
   * Aviary's own address lookup table (PIPESCOPE-167): a frozen table of addresses every market shares,
   * which shortens a transaction that would not fit otherwise, such as a tax market's launch. Empty
   * for none; `apps/terminal-api/scripts/lookup-table.ts` makes one on a cluster.
   */
  AVIARY_LOOKUP_TABLE: string;
  /** The keeper runner's wallet (docs/spec/keeper-runner.md, "The keeper wallet"): the keeper page shows it, and only its signed heartbeats are kept. */
  KEEPER_WALLET: string;
  /**
   * The integrator fee (PIPESCOPE-10 to PIPESCOPE-13): its rate in basis points, the fee wallet Aviary
   * knows only by address, and that wallet's token account for each fee mint, whose keys are the fee
   * mints. A var per environment, so it changes by a configuration deploy (./trading/fees reads it).
   */
  INTEGRATOR_FEE: IntegratorFeeVar;
  /**
   * The official Telegram bot's and channel's handles (docs/spec/pipescope-telegram.md, "One place for
   * every value"), per environment and empty until each exists, so no page links to a handle nobody
   * holds (#130, PIPESCOPE-84); ./telegram checks them.
   */
  TELEGRAM_BOT_HANDLE: string;
  TELEGRAM_CHANNEL_HANDLE: string;
  /**
   * Only in the end-to-end tests (tests/terminal-e2e): the fixture server's address, through which
   * the metadata fetcher reads recorded documents instead of the web, as the API reads recorded RPC
   * answers there (PIPESCOPE-102). Never set in a deployment.
   */
  TEST_METADATA_FIXTURES?: string;
  /** Canary's runs, one per strategy version, by `<program>:<deploy slot>` (docs/spec/pipescope-architecture.md, "Canary runner"). */
  CANARY_RUNS: DurableObjectNamespace<CanaryRun>;
  /** Canary's one container, by the name `canary`. */
  CANARY_CONTAINER: DurableObjectNamespace<CanaryContainer>;
  /**
   * Only in a local run started with `--enable-containers=false` (the Playwright suite, the devnet
   * tests that run no Canary): `scripts/dev.ts` and `tests/devnet`'s LocalApi set it with that flag,
   * so the `CanaryRun` objects hold no runs rather than construct a container the runtime refuses
   * (#255). Only "true" counts. Never set in a deployment.
   */
  CANARY_CONTAINER_OFF?: string;
  /**
   * The operator wallet, whose signed requests alone re-run Canary (`pnpm canary:rerun`), and the
   * authority of the credential Canary's attestations are written under (CANARY-56).
   */
  CANARY_OPERATOR: string;
  /**
   * Canary's attester (PIPESCOPE-37, CANARY-56): a secret, the keypair bytes as a JSON array, of the one
   * signer the operator's credential authorizes, which pays each attestation's fee and rent and can do
   * nothing else. Unset in a local run and the tests, which then write no attestation.
   */
  CANARY_ATTESTER?: string;
  /**
   * Verified builds (PIPESCOPE-37, PIPESCOPE-282): a secret, a fine-grained GitHub token for this
   * repository with Actions read and write and nothing else, with which `terminal-api` dispatches
   * verify-build.yml and reads its runs. Unset in a local run and the tests, which then verify nothing.
   */
  GH_ACTIONS_TOKEN?: string;
  /**
   * The shared answers (#283, ./sharedAnswers): one object per public answer every page reads, named by its
   * canonical path. wrangler.jsonc declares it in every environment; only the unit tests' bindings
   * leave it out, and their answers are then read for each request.
   */
  SHARED_ANSWERS?: DurableObjectNamespace<SharedAnswer>;
  /** Set only on the env a `SharedAnswer` object reads its answer with, so that read is neither shared again nor counted against a reader. Never a var. */
  SHARED_ANSWER_INNER?: string;
};

export type TelegramBindings = {
  /**
   * The Telegram bot's token (docs/spec/pipescope-telegram.md, "Where it runs"; PIPESCOPE-62): a secret,
   * which can only send messages as the bot; never in the repo, never logged. A deployment without it,
   * or without TELEGRAM_WEBHOOK_SECRET, takes no update (src/bot/webhook.ts).
   */
  TELEGRAM_BOT_TOKEN?: string;
  /** The secret token Telegram was given with the webhook and sends with every update: a secret. */
  TELEGRAM_WEBHOOK_SECRET?: string;
  /** The bot's own description as `getMe` gives it, preset so no update starts with a call to Telegram: a var per environment. */
  TELEGRAM_BOT: BotFullInfo;
  /** The bot's channel, which alerts go to unfiltered (#133): a var per environment. */
  TELEGRAM_CHANNEL_ID: string;
  /** Aviary's own site, the only origin a message's buttons may link to (PIPESCOPE-60): a var per environment. */
  AVIARY_ORIGIN: string;
  /** Only in the unit tests and the local alert checks: a Bot API that answers as Telegram does. Never set in a deployment. */
  TELEGRAM_API_ROOT?: string;
  /**
   * The bot's alerts' queue (docs/spec/pipescope-telegram.md, "Where it runs"; #133): fed by the indexer from
   * the outbox (./bot/alertFeed), consumed by this Worker's `queue` handler (./bot/alertQueue).
   */
  TELEGRAM_ALERTS: Queue<AlertQueueMessage>;
};

export type IntegratorFeeVar = { bps: number; wallet: string; accounts: Record<string, string> };
