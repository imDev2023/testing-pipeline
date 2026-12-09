// The lookups against Telegram itself (docs/spec/pipescope-telegram.md, Tests; #132): builds every reply
// the bot's lookups make (each strategy's card, its Canary results, facts, explanation and markets; the card,
// Canary results and facts of each strategy's newest market; /search, /new, /fees and /buy) from a
// deployment's API answers on devnet, through the same lookups code the webhook runs, with its reads sent
// over the network instead of inside the Worker. Each is sent through the working bot to the private working
// channel, and checked: Telegram returns exactly the text and the entities the bot set, the keyboard is
// taken as sent, every link stays on Aviary's origin and nothing outside the entities is tappable. Every
// message is deleted afterwards.
//
//   TELEGRAM_BOT_TOKEN=... TELEGRAM_CHANNEL_ID=... pnpm --filter terminal-api exec tsx scripts/telegramLookupsCheck.ts [API origin] [web origin]
//
// Free (Telegram's Bot API, and the deployment's public API); the token is read from the environment and never printed.
import { findTappable, type Message } from "terminal-telegram";
import { lookups } from "../src/bot/lookups.ts";
import { apiReads } from "../src/bot/reads.ts";

const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
const chat = process.env.TELEGRAM_CHANNEL_ID?.trim();
const api = process.argv[2] ?? "https://terminal-api-devnet.rc-labs.workers.dev";
const origin = process.argv[3] ?? "https://terminal-web-devnet.rc-labs.workers.dev";
if (!token || !chat) throw new Error("Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHANNEL_ID (the project's .env).");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One Bot API call; a 429 is retried after the wait Telegram names, and sends are paced under a channel's 20 a minute. */
async function call<T>(method: string, body: object): Promise<T> {
  for (;;) {
    if (method === "sendMessage") await sleep(3_100);
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
    const json = (await res.json()) as { ok: boolean; result: T; description?: string; error_code?: number; parameters?: { retry_after?: number } };
    if (json.ok) return json.result;
    if (json.error_code === 429) {
      await sleep(((json.parameters?.retry_after ?? 30) + 1) * 1000);
      continue;
    }
    throw new Error(`${method} failed: ${json.error_code} ${json.description}`);
  }
}

type Sent = { message_id: number; text: string; entities?: { type: string; offset: number; length: number }[]; reply_markup?: Message["reply_markup"] };
const key = (e: { type: string; offset: number; length: number }) => `${e.type}@${e.offset}+${e.length}`;

/** The deployment's API, read over the network, as the reads inside the Worker read it. */
const reads = apiReads((path) => fetch(new URL(path, api), { signal: AbortSignal.timeout(60_000) }));
const look = lookups(reads, origin);

let failed = 0;
let checked = 0;
async function check(label: string, messages: Message[] | Message | null) {
  if (!messages) {
    console.log(`FAIL ${label}: nothing to send`);
    failed++;
    return;
  }
  for (const [i, m] of (Array.isArray(messages) ? messages : [messages]).entries()) {
    const sent = await call<Sent>("sendMessage", { chat_id: chat, ...m });
    const set = new Set(m.entities.map(key));
    const returned = (sent.entities ?? []).map(key);
    const extra = returned.filter((k) => !set.has(k));
    const missing = [...set].filter((k) => !returned.includes(k));
    const outside = m.entities.reduceRight((t, e) => t.slice(0, e.offset) + " ".repeat(e.length) + t.slice(e.offset + e.length), m.text);
    const links = (m.reply_markup?.inline_keyboard ?? []).flat().flatMap((b) => ("url" in b ? [b.url] : []));
    const problems = [
      sent.text !== m.text && "text changed",
      extra.length && `entities Telegram added: ${extra.join(", ")}`,
      missing.length && `entities Telegram dropped: ${missing.join(", ")}`,
      JSON.stringify(sent.reply_markup ?? null) !== JSON.stringify(m.reply_markup ?? null) && "keyboard changed",
      links.some((u) => !u.startsWith(`${origin}/`)) && "a link leaves Aviary's origin",
      findTappable(outside).length && "something tappable outside the entities",
      m.text.length > 4096 && "over 4,096 characters",
    ].filter(Boolean);
    await call("deleteMessage", { chat_id: chat, message_id: sent.message_id });
    checked++;
    if (problems.length) failed++;
    console.log(`${problems.length ? "FAIL" : "PASS"} ${label}${Array.isArray(messages) && messages.length > 1 ? ` (${i + 1} of ${messages.length})` : ""}: ${m.text.length} characters, ${m.entities.length} entities${problems.length ? `: ${problems.join("; ")}` : ""}`);
  }
}

const { strategies } = await reads.strategies();
for (const s of strategies) {
  const short = `${s.program.slice(0, 4)}...${s.program.slice(-4)}`;
  await check(`strategy card ${short}`, await look.strategyCardOf(s.program));
  for (const kind of ["strategyCanary", "strategyFacts", "explanation"] as const) await check(`${kind} ${short}`, await look.pressed(kind, s.program));
  await check(`strategy markets ${short}`, await look.strategyMarkets(s.program));
  const [newest] = (await reads.markets(1, s.program)).markets;
  if (!newest) continue;
  const m = `${newest.address.slice(0, 4)}...${newest.address.slice(-4)}`;
  await check(`market card ${m}`, await look.marketCardOf(newest.address));
  for (const kind of ["marketCanary", "marketFacts"] as const) await check(`${kind} ${m}`, await look.pressed(kind, newest.address));
}
await check("/search Aviary", await look.search("Aviary"));
await check("/new", await look.newest());
await check("/fees", await look.fees());
const [first] = (await reads.markets(1)).markets;
if (first) await check("/buy 0.5", await look.findMarket(first.address, { side: "buy", typed: "0.5" }));

console.log(failed ? `${failed} of ${checked} messages failed` : `all ${checked} messages came back exactly as the bot sent them`);
process.exit(failed ? 1 : 0);
