// The hosted devnet deployment, `terminal-api-devnet` (docs/spec/pipescope-architecture.md,
// Environments; #192). Wrangler carries no binding or var into an environment, so `env.devnet` names
// every one again; this keeps it the local run's twin, so each value still has one place, the
// top level, and a binding added there is never missing from the deployment.
import { readFileSync } from "node:fs";
import { parse, type ParseError } from "jsonc-parser";
import { describe, expect, it } from "vitest";

type Config = Record<string, unknown> & { env: { devnet: Record<string, unknown> } };
// jsonc-parser reads past a mistake rather than refuse it, so its errors are collected and must be none.
const parseErrors: ParseError[] = [];
const config = parse(readFileSync(`${import.meta.dirname}/../wrangler.jsonc`, "utf8"), parseErrors) as Config;
const devnet = config.env.devnet;

/**
 * What the deployment holds apart from the local run: its own name, the ids of the resources made for
 * it, and the secrets it requires, which leave out Canary's optional attester (checked below).
 */
const OWN = ["name", "workers_dev", "hyperdrive", "kv_namespaces", "queues", "secrets"];

describe("terminal-api's devnet environment", () => {
  it("is read from a wrangler.jsonc that wrangler can read, with no parse error", () => {
    expect(parseErrors).toEqual([]);
  });

  it("is terminal-api-devnet on workers.dev", () => {
    expect(devnet).toMatchObject({ name: "terminal-api-devnet", workers_dev: true });
  });

  it("names again every binding, var, trigger and container of the local run, with the same values", () => {
    for (const key of Object.keys(config)) {
      if (["$schema", "name", "main", "compatibility_date", "compatibility_flags", "observability", "env", "migrations", ...OWN].includes(key)) continue;
      expect(devnet[key], key).toEqual(config[key]);
    }
  });

  it("reaches Postgres through the Hyperdrive made for it, under the local run's binding", () => {
    const [local] = config.hyperdrive as { binding: string; id: string }[];
    const [hosted] = devnet.hyperdrive as { binding: string; id: string }[];
    expect(hosted!.binding).toBe(local!.binding);
    expect(hosted!.id).toMatch(/^[0-9a-f]{32}$/);
    expect(hosted!.id).not.toBe(local!.id);
  });

  it("keeps its caches in the KV namespace made for it, under the local run's binding", () => {
    const [local] = config.kv_namespaces as { binding: string }[];
    const [hosted] = devnet.kv_namespaces as { binding: string; id: string }[];
    expect(hosted).toEqual({ binding: local!.binding, id: expect.stringMatching(/^[0-9a-f]{32}$/) });
  });

  it("puts the Telegram bot's alerts on the queue made for it, consumed as the local run's is (#133)", () => {
    type Queues = { producers: { binding: string; queue: string }[]; consumers: ({ queue: string } & Record<string, unknown>)[] };
    const local = config.queues as Queues;
    const hosted = devnet.queues as Queues;
    expect(hosted.producers).toEqual([{ binding: "TELEGRAM_ALERTS", queue: "terminal-telegram-alerts-devnet" }]);
    expect(local.producers).toEqual([{ binding: "TELEGRAM_ALERTS", queue: "terminal-telegram-alerts" }]);
    // The same consumer settings, on each one's own queue: one batch at a time keeps the sending ceilings in one place.
    expect(hosted.consumers.map(({ queue, ...rest }) => ({ queue, rest }))).toEqual(local.consumers.map(({ queue: _, ...rest }) => ({ queue: "terminal-telegram-alerts-devnet", rest })));
    expect(local.consumers[0]).toMatchObject({ max_concurrency: 1 });
  });

  it("asks for RPC_URL, Canary's attester, the verified builds' GitHub token and the Telegram bot's token and webhook secret as secrets, and holds no other wallet's key or an LLM key (PIPESCOPE-37, CANARY-56)", () => {
    // The attester, the GitHub token and the bot's secrets are optional on the deployment, so a deploy without them still goes; a local run declares them to carry them from the environment.
    expect(devnet.secrets).toEqual({ required: ["RPC_URL"] });
    expect(config.secrets).toEqual({ required: ["RPC_URL", "CANARY_ATTESTER", "GH_ACTIONS_TOKEN", "TELEGRAM_BOT_TOKEN", "TELEGRAM_WEBHOOK_SECRET"] });
    expect(JSON.stringify(devnet)).not.toMatch(/ANTHROPIC|OPENAI|LLM_|_API_KEY|PRIVATE|SECRET_KEY|KEYPAIR/);
  });

  it("binds the shared answers' objects (#283), SQLite-backed, so every environment's pages share their reads", () => {
    const bound = (config.durable_objects as { bindings: { name: string; class_name: string }[] }).bindings;
    expect(bound).toContainEqual({ name: "SHARED_ANSWERS", class_name: "SharedAnswer" });
    expect((config.migrations as { new_sqlite_classes?: string[] }[]).flatMap((m) => m.new_sqlite_classes ?? [])).toContain("SharedAnswer");
  });
});
