// The test "Against Telegram itself" (docs/spec/pipescope-telegram.md, Tests; #131): sends each hostile
// name, built by the one message builder, through the working bot to the private working channel, and
// checks that the message Telegram returns carries exactly the entities the bot set and no other. As a
// control, the same author text is also sent as plain text with no entities, which shows what Telegram
// would have added, and that findTappable finds at least as much. Every message is deleted afterwards.
//
//   TELEGRAM_BOT_TOKEN=... TELEGRAM_CHANNEL_ID=... AVIARY_ORIGIN=https://... pnpm --filter terminal-telegram against-telegram
//
// Free (Telegram's Bot API); the token is read from the environment and never printed.
import { authorText } from "terminal-explainer";
import { AUTHOR_NAME_CAP, findTappable, message, type Entity } from "../src/index";
import { HOSTILE_NAMES } from "../test/hostile";

const token = process.env.TELEGRAM_BOT_TOKEN;
const chat = process.env.TELEGRAM_CHANNEL_ID;
const origin = process.env.AVIARY_ORIGIN ?? "https://terminal-web-devnet.rc-labs.workers.dev";
if (!token || !chat) throw new Error("Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHANNEL_ID (the project's .env).");

/** An address the names stand beside: the tax AMM's program on devnet. */
const ADDRESS = "J4sA9oSJcXWbWnU6CtnAW3pHG6Z5XyM6BRw41dQaHcyb";

type Sent = { message_id: number; text: string; entities?: { type: string; offset: number; length: number }[] };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One Bot API call; a 429 is retried after the wait Telegram names, and sends are paced under a channel's 20 a minute. */
async function call<T>(method: string, body: object): Promise<T> {
  for (;;) {
    if (method === "sendMessage") await sleep(3_100);
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const json = (await res.json()) as { ok: boolean; result: T; description?: string; error_code?: number; parameters?: { retry_after?: number } };
    if (json.ok) return json.result;
    if (json.error_code === 429) {
      await sleep(((json.parameters?.retry_after ?? 30) + 1) * 1000);
      continue;
    }
    throw new Error(`${method} failed: ${json.error_code} ${json.description}`);
  }
}

const key = (e: { type: string; offset: number; length: number }) => `${e.type}@${e.offset}+${e.length}`;

let failed = 0;
const report: object[] = [];
for (const [name, value] of Object.entries(HOSTILE_NAMES)) {
  const built = message(origin).text("Strategy ").author(value, ADDRESS).text(" (a hostile name check on devnet)").build();
  const sent = await call<Sent>("sendMessage", { chat_id: chat, ...built });
  const set = new Set(built.entities.map(key));
  const returned = (sent.entities ?? []).map(key);
  const extra = returned.filter((k) => !set.has(k));
  const missing = [...set].filter((k) => !returned.includes(k));
  const sameText = sent.text === built.text;

  const plainText = authorText(value, AUTHOR_NAME_CAP).text;
  const control = await call<Sent>("sendMessage", { chat_id: chat, text: plainText, link_preview_options: { is_disabled: true } });
  const telegramAdds = (control.entities ?? []).map((e) => `${e.type}:${control.text.slice(e.offset, e.offset + e.length)}`);
  const ours = findTappable(plainText);
  // Every entity Telegram adds to the plain text starts inside something findTappable found.
  const uncovered = (control.entities ?? []).filter((e) => !ours.some((t) => e.offset >= t.index && e.offset < t.index + t.text.length));

  for (const id of [sent.message_id, control.message_id]) await call("deleteMessage", { chat_id: chat, message_id: id });
  const ok = extra.length === 0 && missing.length === 0 && sameText && uncovered.length === 0;
  if (!ok) failed++;
  report.push({ name, ok, set: built.entities.map((e: Entity) => e.type), extra, missing, sameText, plainTextWouldGet: telegramAdds, uncoveredByFindTappable: uncovered.map((e) => e.type) });
}

console.log(JSON.stringify(report, null, 2));
console.log(failed ? `${failed} of ${report.length} names came back with entities the bot did not set (or findTappable missed one)` : `all ${report.length} names came back with only the entities the bot set`);
process.exit(failed ? 1 : 0);
