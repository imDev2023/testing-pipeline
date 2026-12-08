// Registers Aviary's Telegram bot with Telegram (docs/spec/pipescope-telegram.md, "Where it runs" and
// "Safety against impersonation"; #131): the webhook on the API's origin with the secret token Telegram
// is to send with every update and only the update types the bot uses, the command menu of the commands
// it answers, and a profile that links Aviary's site, so each proves the other. It first checks that the
// bot behind the token is the one terminal-api presets (the TELEGRAM_BOT var), so the description the
// Worker trusts is true. Used by `pnpm terminal:deploy --set-telegram` and by
// `pnpm --filter terminal-api telegram:webhook <API origin>`; free (Telegram's Bot API), and the token and
// the secret are read from the environment and never printed.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "jsonc-parser";
import { ALLOWED_UPDATES, ANSWERED, WEBHOOK_SECRET_SHAPE } from "terminal-telegram";
import { TELEGRAM_WEBHOOK_PATH } from "../src/bot/webhook.ts";

type Vars = { TELEGRAM_BOT: { id: number; username: string }; AVIARY_ORIGIN: string };

/** The devnet deployment's Telegram vars, from wrangler.jsonc. */
export function devnetTelegramVars(): Vars {
  const config = parse(readFileSync(resolve(import.meta.dirname, "../wrangler.jsonc"), "utf8")) as { env: { devnet: { vars: Vars } } };
  return config.env.devnet.vars;
}

async function call<T>(token: string, method: string, body: object): Promise<T> {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
  const json = (await res.json()) as { ok: boolean; result: T; description?: string; error_code?: number };
  if (!json.ok) throw new Error(`Telegram refused ${method}: ${json.error_code} ${json.description}`);
  return json.result;
}

/**
 * Checks the secrets before anything is stored or registered: the webhook secret's shape, and that the
 * token's bot is the one wrangler.jsonc's TELEGRAM_BOT presets, without which the Worker takes no update.
 */
export async function checkTelegramSecrets({ token, secret }: { token: string; secret: string }) {
  if (!WEBHOOK_SECRET_SHAPE.test(secret)) throw new Error("TELEGRAM_WEBHOOK_SECRET must be 32 to 256 letters, digits, _ and - (WEBHOOK_SECRET_SHAPE in terminal-telegram's config).");
  const vars = devnetTelegramVars();
  const me = await call<{ id: number; username: string }>(token, "getMe", {});
  if (me.id !== vars.TELEGRAM_BOT.id || me.username !== vars.TELEGRAM_BOT.username) {
    throw new Error(`The token is @${me.username}'s, but wrangler.jsonc's TELEGRAM_BOT presets @${vars.TELEGRAM_BOT.username}: change the var with the token.`);
  }
  return { me, vars };
}

/** Points the bot at `apiUrl`'s webhook and sets its commands and profile; returns what Telegram then reports. */
export async function registerTelegramWebhook({ token, secret, apiUrl }: { token: string; secret: string; apiUrl: string }) {
  const { me, vars } = await checkTelegramSecrets({ token, secret });
  const url = new URL(TELEGRAM_WEBHOOK_PATH, apiUrl).href;
  await call(token, "setWebhook", { url, secret_token: secret, allowed_updates: ALLOWED_UPDATES, drop_pending_updates: true });
  await call(token, "setMyCommands", { commands: ANSWERED.map((c) => ({ command: c.name, description: c.description })) });
  await call(token, "setMyShortDescription", { short_description: `Facts and Canary results for Pipeline's markets, on devnet. ${vars.AVIARY_ORIGIN}` });
  await call(token, "setMyDescription", {
    description: `Aviary's bot, on devnet. It never asks for a private key, a seed phrase or a wallet address, never holds funds and never messages first. Aviary's site: ${vars.AVIARY_ORIGIN}`,
  });
  const info = await call<{ url: string; allowed_updates?: string[]; pending_update_count: number; last_error_message?: string }>(token, "getWebhookInfo", {});
  return { username: me.username, url: info.url, allowedUpdates: info.allowed_updates ?? [], pending: info.pending_update_count };
}

if (import.meta.main) {
  // `--check` only checks the secrets, as `pnpm terminal:deploy --set-telegram` does before it stores them.
  const check = process.argv[2] === "--check";
  const apiUrl = process.argv[2];
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET?.trim();
  if (!apiUrl || !token || !secret) {
    console.error("Usage: TELEGRAM_BOT_TOKEN=... TELEGRAM_WEBHOOK_SECRET=... pnpm --filter terminal-api telegram:webhook <API origin> | --check (the project's .env holds both)");
    process.exit(1);
  }
  if (check) {
    const { me } = await checkTelegramSecrets({ token, secret });
    console.log(`The token is @${me.username}'s, the bot TELEGRAM_BOT presets, and the webhook secret has its shape.`);
  } else {
    console.log(JSON.stringify(await registerTelegramWebhook({ token, secret, apiUrl })));
  }
}
