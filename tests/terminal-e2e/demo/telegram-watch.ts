// The Telegram watch list on a local validator (#134, the ticket's local run): Aviary's API in
// `wrangler dev` with Canary's container and the bot's webhook, reading a local validator that runs
// devnet's router, and sending to a Bot API this script plays, so no message reaches Telegram.
//
// 1. A strategy (Pipeline's Apache-2.0 test-strategy-cp at a fresh local address) is deployed and
//    registered, and two markets are created on it; each gets its first Canary results.
// 2. Three chats send the bot their commands through the webhook, as Telegram would: one watches
//    both markets, one the strategy, one nothing.
// 3. The strategy is upgraded: the watching chats get the upgrade alert at once, before the new
//    version's run ends, and its results as a reply once it does: one message for the chat
//    watching both markets, naming both.
// 4. A swap moves the first market's numbers and Canary runs it again: no outcome word changes, so
//    nothing is sent.
// 5. The second market's creator gives up minting its tokens, and Canary runs it again: the outcome
//    word of token_authorities changes, and the chat watching it gets one alert, the strategy's
//    watcher none. (Swapping most of one side out of a constant-product market changes no outcome.)
//
//   node tests/terminal-e2e/demo/telegram-watch.ts
//
// Before it, from the repo's root (each long-running one in a shell of its own):
//   tests/terminal-e2e/demo/build-test-strategy.sh fixtures/watch-demo
//   solana-keygen new --no-bip39-passphrase --outfile fixtures/watch-demo/authority.json
//   SKIP_PROGRAMS="<every program of programs/Cargo.toml>" scripts/local-validator.sh fixtures/test-ledger-watch \
//     --rpc-port 8862 --faucet-port 9962 --gossip-port 8960 --dynamic-port-range 8600-8660
//   (apps/terminal-api) RPC_URL=http://127.0.0.1:8862 DATABASE_URL=<a migrated database> TERMINAL_API_PORT=8861 \
//     TERMINAL_API_TELEGRAM=1 TELEGRAM_BOT_TOKEN=<the working bot's id>:<anything> TELEGRAM_WEBHOOK_SECRET=<32+ letters> \
//     node scripts/dev.ts --var TELEGRAM_API_ROOT:http://127.0.0.1:8865 --var CANARY_OPERATOR:<authority.json's address>
//
// The token's id must be the working bot's (`TELEGRAM_BOT` in wrangler.jsonc), and nothing else of it
// is real: every call goes to this script's Bot API. Environment: DEMO_RPC (http://127.0.0.1:8862),
// DEMO_API (http://localhost:8861), DEMO_BOT_API_PORT (8865), TELEGRAM_WEBHOOK_SECRET (the API's),
// DATABASE_URL (the API's database), DEMO_DIR (fixtures/watch-demo), DEMO_REPORT (a JSON file the
// run's evidence is written to). The keys are throwaway local ones; nothing goes to devnet or to
// Telegram. The demo plays Cloudflare's part too: it fires the API's every-minute cron at each minute.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as pipeline from "@pipeline-sol/sdk";
import { AuthorityType, findAssociatedTokenPda, getSetAuthorityInstruction, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { createKeyPairSignerFromBytes, createSolanaRpc, getBase58Decoder, getBase64Encoder, lamports, signBytes, type Address, type KeyPairSigner } from "@solana/kit";
import { and, eq, gt } from "drizzle-orm";
import { canaryResults, canaryRuns, createDb, outboxEvents } from "terminal-db";
import { CanaryResults, StrategyVersions, canaryRerunMessage } from "terminal-api/contract";
import { createCpMarket, sendAndConfirm } from "terminal-devnet/cpMarket";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const RPC = process.env.DEMO_RPC ?? "http://127.0.0.1:8862";
const API = process.env.DEMO_API ?? "http://localhost:8861";
const BOT_API_PORT = Number(process.env.DEMO_BOT_API_PORT ?? 8865);
const DIR = process.env.DEMO_DIR ?? join(ROOT, "fixtures/watch-demo");
const REPORT = process.env.DEMO_REPORT;
const SECRET = process.env.TELEGRAM_WEBHOOK_SECRET;
const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) throw new Error("DATABASE_URL is not set: name the database the demo's API writes to.");
if (!SECRET) throw new Error("TELEGRAM_WEBHOOK_SECRET is not set: give the demo the API's webhook secret.");

/** The chats: one watching both markets, one the strategy, one nothing; new ids each run (DEMO_CHAT_BASE), so a rerun on the same API starts them empty. */
const CHAT_BASE = Number(process.env.DEMO_CHAT_BASE ?? 7_000_000_000);
const MARKETS_CHAT = CHAT_BASE + 1;
const STRATEGY_CHAT = CHAT_BASE + 2;
const IDLE_CHAT = CHAT_BASE + 3;

const rpc = createSolanaRpc(RPC);
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const started = Date.now();
const report: Record<string, unknown> = {};
const log = (line: string) => console.log(`${new Date().toISOString().slice(11, 19)} +${((Date.now() - started) / 1000).toFixed(0)}s ${line}`);
const keypair = async (file: string) => createKeyPairSignerFromBytes(Uint8Array.from(JSON.parse(readFileSync(file, "utf8")) as number[]));

async function until<T>(what: string, check: () => Promise<T | null | undefined | false>, ms: number, everyMs = 1_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check().catch((e: unknown) => (log(`  (${what}: ${String(e)})`), null));
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out after ${ms / 1000} s waiting for ${what}`);
    await sleep(everyMs);
  }
}

function deploy(so: string, programId: string, authority: string): void {
  execFileSync("solana", ["program", "deploy", "--url", RPC, "--keypair", authority, "--upgrade-authority", authority, "--program-id", programId, so], { stdio: ["ignore", "inherit", "inherit"] });
}

const getJson = async (path: string) => {
  const response = await fetch(`${API}${path}`);
  if (!response.ok) throw new Error(`GET ${path} answered ${response.status}`);
  return response.json();
};

function cronTicker(): () => void {
  let timer: ReturnType<typeof setTimeout>;
  const tick = () => {
    timer = setTimeout(async () => {
      await fetch(`${API}/__scheduled?cron=${encodeURIComponent("* * * * *")}`).catch((e: unknown) => log(`cron failed: ${String(e)}`));
      tick();
    }, 60_000 - (Date.now() % 60_000) + 500);
  };
  tick();
  return () => clearTimeout(timer);
}

// ---- The Bot API, as Telegram answers it, recording every message the bot sends ----

type Sent = { at: number; chat: number; messageId: number; text: string; replyTo: number | null; buttons: string[] };
const sent: Sent[] = [];
let nextMessageId = 100;
const botApi = createServer((req, res) => {
  let body = "";
  req.on("data", (c: Buffer) => (body += c.toString()));
  req.on("end", () => {
    const method = req.url!.split("/").pop()!;
    const payload = body ? (JSON.parse(body) as Record<string, unknown>) : {};
    const answer = (json: object) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(json));
    };
    if (method === "sendMessage") {
      const messageId = nextMessageId++;
      const keyboard = (payload.reply_markup as { inline_keyboard?: { text: string }[][] } | undefined)?.inline_keyboard ?? [];
      sent.push({ at: Date.now(), chat: payload.chat_id as number, messageId, text: payload.text as string, replyTo: (payload.reply_parameters as { message_id?: number } | undefined)?.message_id ?? null, buttons: keyboard.flat().map((b) => b.text) });
      return answer({ ok: true, result: { message_id: messageId, date: Math.floor(Date.now() / 1000), chat: { id: payload.chat_id, type: "private" }, text: payload.text } });
    }
    return answer({ ok: true, result: true });
  });
});
await new Promise<void>((done) => botApi.listen(BOT_API_PORT, "127.0.0.1", () => done()));
const to = (chat: number) => sent.filter((m) => m.chat === chat);

let updateId = 1;
/** A command from a private chat, posted to the webhook as Telegram posts an update. */
async function command(chat: number, text: string): Promise<void> {
  const update = { update_id: updateId++, message: { message_id: updateId, date: Math.floor(Date.now() / 1000), chat: { id: chat, type: "private", first_name: "Demo" }, from: { id: chat, is_bot: false, first_name: "Demo" }, text } };
  const response = await fetch(`${API}/telegram/webhook`, { method: "POST", headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": SECRET! }, body: JSON.stringify(update) });
  if (!response.ok) throw new Error(`the webhook answered ${response.status} to ${text}`);
}

// ---- Trades and re-runs ----

/** One exact-in swap on a cp market through the router, of `amount` of its mint `inputIndex`. */
async function swap(payer: KeyPairSigner, strategy: Address, market: Address, inputIndex: number, amount: bigint): Promise<string> {
  const account = (await rpc.getAccountInfo(market, { encoding: "base64" }).send()).value!;
  const decoded = pipeline.decodeMarket(new Uint8Array(getBase64Encoder().encode(account.data[0])))!;
  const view = pipeline.marketViewFromMarket(market, decoded, [TOKEN_PROGRAM_ADDRESS, TOKEN_PROGRAM_ADDRESS]);
  const outputIndex = 1 - inputIndex;
  const trade = { mode: pipeline.TradeMode.ExactIn, inputIndex, outputIndex, amount, trader: payer.address, extra: new Uint8Array() };
  const simulation = { commitment: "confirmed" } as const;
  const strategyAccounts = await pipeline.resolveAccounts(rpc, view, trade, payer.address, simulation);
  const { quote } = await pipeline.quoteStrategy(rpc, view, trade, strategyAccounts, payer.address, simulation);
  const ata = async (mint: Address) => (await findAssociatedTokenPda({ owner: payer.address, mint, tokenProgram: TOKEN_PROGRAM_ADDRESS }))[0];
  const feeSide = pipeline.feeSideOf(decoded, view.mints[outputIndex]!);
  const minAmountOut = feeSide === "output" ? pipeline.keptAfterOutputFee(quote.amountOut) : quote.amountOut;
  const instruction = await pipeline.swap(
    {
      trader: payer.address,
      strategyProgram: strategy,
      marketState: decoded.marketState,
      traderInput: await ata(view.mints[inputIndex]!),
      traderOutput: await ata(view.mints[outputIndex]!),
      inputVault: view.vaults[inputIndex]!,
      inputMint: view.mints[inputIndex]!,
      outputMint: view.mints[outputIndex]!,
      inputTokenProgram: TOKEN_PROGRAM_ADDRESS,
      outputTokenProgram: TOKEN_PROGRAM_ADDRESS,
      strategyAccounts,
    },
    { mode: pipeline.TradeMode.ExactIn, amountIn: amount, amountOut: 0n, minAmountOut, integratorFeeBps: 0, extra: new Uint8Array() },
    feeSide,
  );
  return sendAndConfirm(rpc, payer, [instruction]);
}

/** Asks the API for a Canary re-run of `market`, signed by the operator wallet the API was started with. */
async function rerun(operator: KeyPairSigner, market: Address): Promise<void> {
  const payload = JSON.stringify({ market, wallet: operator.address, at: new Date().toISOString() });
  const signature = getBase58Decoder().decode(await signBytes(operator.keyPair.privateKey, canaryRerunMessage(payload)));
  const response = await fetch(`${API}/v1/canary/reruns`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ payload, signature }) });
  if (response.status !== 202) throw new Error(`the re-run was refused (${response.status}): ${await response.text()}`);
}

const { db, close } = createDb(DATABASE_URL);

/** The latest run of `program` with `trigger` that started after `after`, once it has finished. */
async function finishedRun(program: string, trigger: string, after: Date) {
  const [run] = await db.select().from(canaryRuns).where(and(eq(canaryRuns.program, program), eq(canaryRuns.trigger, trigger), gt(canaryRuns.startedAt, after)));
  return run?.finishedAt ? run : null;
}

/** A market's latest Canary results under `deploySlot`: each check's outcome and numbers. */
async function latest(market: string, deploySlot: bigint) {
  const rows = await db.select({ check: canaryResults.check, outcome: canaryResults.outcome, record: canaryResults.record, runId: canaryResults.runId }).from(canaryResults).where(and(eq(canaryResults.market, market), eq(canaryResults.deploySlot, deploySlot), eq(canaryResults.latest, true)));
  return new Map(rows.map((r) => [r.check, { outcome: r.outcome, numbers: JSON.stringify((r.record as { numbers?: unknown }).numbers ?? null), runId: r.runId }]));
}

const outcomeWords = (m: Map<string, { outcome: string }>) => [...m].map(([check, r]) => `${check} ${r.outcome}`).join(", ");

const authorityFile = join(DIR, "authority.json");
const authority = await keypair(authorityFile);
const strategy = await keypair(join(DIR, "strategy-keypair.json"));
const stopCron = cronTicker();
try {
  // 1. A strategy and two markets on it, each run by Canary once the indexer has seen it.
  const { value: balance } = await rpc.getBalance(authority.address).send();
  if (balance < 50_000_000_000n) await until("the airdrop", async () => (await rpc.requestAirdrop(authority.address, lamports(100_000_000_000n)).send()) && (await rpc.getBalance(authority.address).send()).value > balance, 60_000);
  if (!(await rpc.getAccountInfo(strategy.address, { encoding: "base64" }).send()).value) deploy(join(DIR, "v1.so"), join(DIR, "strategy-keypair.json"), authorityFile);
  if (!(await rpc.getAccountInfo(await pipeline.strategyPda(strategy.address), { encoding: "base64" }).send()).value) {
    const { value: configAccount } = await rpc.getAccountInfo(await pipeline.configPda(), { encoding: "base64" }).send();
    const config = pipeline.decodeConfig(Uint8Array.from(Buffer.from(configAccount!.data[0], "base64")))!;
    await sendAndConfirm(rpc, authority, [
      await pipeline.registerStrategy({ payer: authority.address, registrar: authority.address, strategyProgram: strategy.address, listingFeeRecipient: config.listingFeeRecipient, metadataUri: "https://example.org/aviary-watch-demo.json", maxListingFeeLamports: config.listingFeeLamports }),
    ]);
  }
  const [a, b] = [(await createCpMarket(rpc, authority, strategy.address)).market, (await createCpMarket(rpc, authority, strategy.address)).market];
  log(`strategy ${strategy.address}; markets ${a}, ${b}`);
  const v1 = await until("version 1 recorded", async () => StrategyVersions.parse(await getJson(`/v1/strategies/${strategy.address}/versions`)).versions[0], 180_000, 5_000);
  for (const market of [a, b]) {
    const results = await until(`the first results of ${market}`, async () => {
      const r = CanaryResults.parse(await getJson(`/v1/markets/${market}/canary`));
      return r.version?.deploy_slot === v1.deploy_slot && r.results.length > 0 && r;
    }, 300_000, 2_000);
    log(`${market}: first results on version ${v1.deploy_slot}: ${results.results.map((r) => `${r.check} ${r.outcome}`).join(", ")}`);
  }

  // 2. The chats' commands, through the webhook.
  await command(MARKETS_CHAT, `/watch ${a}`);
  await command(MARKETS_CHAT, `/watch ${b}`);
  await command(STRATEGY_CHAT, `/watch ${strategy.address}`);
  await command(IDLE_CHAT, "/watching");
  await command(MARKETS_CHAT, "/watching");
  for (const m of sent) log(`reply to ${m.chat}: ${m.text.split("\n")[0]} [${m.buttons.join(", ")}]`);
  report.commands = sent.map((m) => ({ chat: m.chat, text: m.text, buttons: m.buttons }));
  if (!to(MARKETS_CHAT)[2]?.text.startsWith("This chat watches 2 of at most 100 strategies and markets")) throw new Error("/watching does not list the two markets");
  const repliesBefore = sent.length;

  // 3. The upgrade: the alert at once, the results as a reply once the new version's run ends.
  const upgradedAt = new Date();
  deploy(join(DIR, "v2.so"), strategy.address, authorityFile);
  log("upgraded; waiting for the upgrade alerts");
  const alerts = await until("the upgrade alert in both watching chats", async () => {
    const upgrades = sent.slice(repliesBefore).filter((m) => m.text.startsWith("Strategy upgraded: a new version is deployed."));
    return upgrades.some((m) => m.chat === MARKETS_CHAT) && upgrades.some((m) => m.chat === STRATEGY_CHAT) && upgrades;
  }, 240_000, 500);
  // This upgrade's run, not an earlier one of the same strategy (a rerun of the demo on the same API).
  const ended = await finishedRun(strategy.address, "strategy_version", upgradedAt);
  for (const m of alerts) log(`upgrade alert to ${m.chat} (message ${m.messageId}) ${((m.at - upgradedAt.getTime()) / 1000).toFixed(0)} s after the upgrade; the version's run had ${ended ? "already ended" : "not ended"}`);
  const finished = await until("the new version's run to end", () => finishedRun(strategy.address, "strategy_version", upgradedAt), 600_000, 2_000);
  const v2 = finished.deploySlot;
  log(`run ${finished.id} of version ${v2} ended ${((finished.finishedAt!.getTime() - upgradedAt.getTime()) / 1000).toFixed(0)} s after the upgrade`);
  const results = await until("the results in both watching chats", async () => {
    const r = sent.filter((m) => m.text.startsWith("Canary finished on the new version"));
    return r.some((m) => m.chat === MARKETS_CHAT) && r.some((m) => m.chat === STRATEGY_CHAT) && r;
  }, 240_000, 500);
  for (const m of results) {
    const alert = alerts.find((x) => x.chat === m.chat)!;
    log(`results to ${m.chat} (message ${m.messageId}) as a reply to ${m.replyTo} (its upgrade alert ${alert.messageId}), ${((m.at - finished.finishedAt!.getTime()) / 1000).toFixed(0)} s after the run ended:\n${m.text}`);
    if (m.replyTo !== alert.messageId) throw new Error(`the results to ${m.chat} do not reply to its upgrade alert`);
  }
  await sleep(5_000);
  const upgradeMessages = (chat: number) => sent.slice(repliesBefore).filter((m) => m.chat === chat).length;
  log(`messages since the upgrade: ${upgradeMessages(MARKETS_CHAT)} to the chat watching both markets, ${upgradeMessages(STRATEGY_CHAT)} to the strategy's watcher, ${upgradeMessages(IDLE_CHAT)} to the idle chat`);
  const marketsResults = results.find((m) => m.chat === MARKETS_CHAT)!.text;
  if (upgradeMessages(MARKETS_CHAT) !== 2 || upgradeMessages(STRATEGY_CHAT) !== 2 || upgradeMessages(IDLE_CHAT) !== 0) throw new Error("a chat got other than one upgrade alert and one results message");
  for (const market of [a, b]) if (!marketsResults.includes(`${market.slice(0, 4)}...${market.slice(-4)}`)) throw new Error(`the results message does not name ${market}`);
  report.upgrade = { strategy: strategy.address, v1: v1.deploy_slot, v2: String(v2), run: String(finished.id), alerts, results };

  // 4. A swap moves a's numbers; Canary runs it again; no outcome word changes, so nothing is sent.
  const beforeSwap = await latest(a, v2);
  const swapped = await swap(authority, strategy.address, a, 0, 1_000_000_000n);
  log(`swap ${swapped} on ${a}; re-running Canary on it`);
  const sentBefore = sent.length;
  const rerunAt = new Date();
  await rerun(authority, a);
  const sameRun = await until("the re-run of a to end", () => finishedRun(strategy.address, "rerun", rerunAt), 600_000, 2_000);
  const afterSwap = await latest(a, v2);
  const moved = [...afterSwap].filter(([check, r]) => beforeSwap.get(check)?.numbers !== r.numbers).map(([check]) => check);
  const changedWords = [...afterSwap].filter(([check, r]) => beforeSwap.get(check)?.outcome !== r.outcome).map(([check]) => check);
  log(`re-run ${sameRun.id}: numbers moved on ${moved.join(", ") || "nothing"}; outcome words changed on ${changedWords.join(", ") || "nothing"}`);
  // Wait for a drain after the run, then a minute more, for anything that would be sent.
  await sleep(75_000);
  const changeEvents = await db.select({ payload: outboxEvents.payload }).from(outboxEvents).where(and(eq(outboxEvents.kind, "canary_outcome_changed"), eq(outboxEvents.subject, a)));
  log(`after the re-run: ${changeEvents.length} changed-outcome events for a, ${sent.length - sentBefore} messages sent`);
  if (!moved.length || changedWords.length) throw new Error("the swap did not move a number within the same outcome words; this step shows nothing");
  if (sent.length !== sentBefore) throw new Error("a message was sent for numbers that moved within the same outcome");
  report.sameOutcome = { swap: swapped, run: String(sameRun.id), moved, before: outcomeWords(beforeSwap), after: outcomeWords(afterSwap), sent: sent.length - sentBefore };

  // 5. b's creator gives up minting both its tokens; Canary runs it again; token_authorities's outcome word changes.
  const beforeDrain = await latest(b, v2);
  const bAccount = (await rpc.getAccountInfo(b, { encoding: "base64" }).send()).value!;
  const bMints = pipeline.marketViewFromMarket(b, pipeline.decodeMarket(new Uint8Array(getBase64Encoder().encode(bAccount.data[0])))!, [TOKEN_PROGRAM_ADDRESS, TOKEN_PROGRAM_ADDRESS]).mints;
  const drained = await sendAndConfirm(rpc, authority, bMints.map((mint) => getSetAuthorityInstruction({ owned: mint, owner: authority, authorityType: AuthorityType.MintTokens, newAuthority: null })));
  log(`mint authority of ${bMints.join(", ")} given up in ${drained}; re-running Canary on ${b}`);
  const sentBeforeChange = sent.length;
  const changeAt = new Date();
  await rerun(authority, b);
  const changeRun = await until("the re-run of b to end", () => finishedRun(strategy.address, "rerun", changeAt), 600_000, 2_000);
  const afterDrain = await latest(b, v2);
  const changed = [...afterDrain].filter(([check, r]) => beforeDrain.get(check)?.outcome !== r.outcome).map(([check, r]) => `${check} ${beforeDrain.get(check)?.outcome} -> ${r.outcome}`);
  log(`re-run ${changeRun.id}: outcome words changed on ${changed.join(", ") || "nothing"}`);
  if (!changed.filter((c) => !c.startsWith("custom_instructions")).length) throw new Error("giving up the mint authority changed no outcome word; this step shows nothing");
  const alert = await until("the changed-outcome alert", async () => sent.slice(sentBeforeChange).find((m) => m.text.startsWith("Canary outcome changed")), 240_000, 500);
  await sleep(75_000);
  const after = sent.slice(sentBeforeChange);
  log(`changed-outcome alert to ${alert.chat}, ${((alert.at - changeRun.finishedAt!.getTime()) / 1000).toFixed(0)} s after the run ended:\n${alert.text}\n[${alert.buttons.join(", ")}]`);
  log(`messages after the re-run: ${after.map((m) => m.chat).join(", ")}`);
  if (after.length !== 1 || alert.chat !== MARKETS_CHAT) throw new Error("other than one alert, to the chat watching b, was sent");
  report.changedOutcome = { setAuthority: drained, run: String(changeRun.id), changed, alert };
  log("done");
} finally {
  stopCron();
  if (REPORT) writeFileSync(REPORT, JSON.stringify(report, (_, v) => (typeof v === "bigint" ? String(v) : v), 2));
  botApi.close();
  await close();
}
